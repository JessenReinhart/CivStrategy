import { BuildingType } from '../../types';

/**
 * Pure deterministic model for settlement worker raid evasion, shelter selection,
 * and post-raid automatic work recovery (EPIC #116 Phase 6 / Acceptance Scenario #6).
 *
 * Designed for throttled, zero-allocation hot-path checks in `VillagerSystem`:
 * - Hysteresis (`VILLAGER_ALL_CLEAR_RADIUS > VILLAGER_THREAT_RADIUS`) prevents
 *   oscillation at the edge of a raid zone.
 * - Shelter ranking prefers intact strongholds (Town Center, Castle) over Houses
 *   while penalizing buildings located directly behind an approaching raider.
 * - Explicit player micro overrides auto-shelter for `VILLAGER_MANUAL_COMMAND_GRACE_MS`.
 */

export const VILLAGER_THREAT_SCAN_INTERVAL_MS = 450;
export const VILLAGER_THREAT_RADIUS = 135;
export const VILLAGER_THREAT_RADIUS_SQ = VILLAGER_THREAT_RADIUS * VILLAGER_THREAT_RADIUS;
export const VILLAGER_ALL_CLEAR_RADIUS = 195;
export const VILLAGER_ALL_CLEAR_RADIUS_SQ = VILLAGER_ALL_CLEAR_RADIUS * VILLAGER_ALL_CLEAR_RADIUS;
export const VILLAGER_SHELTER_CALM_MS = 2500;
export const VILLAGER_MANUAL_COMMAND_GRACE_MS = 4500;
export const VILLAGER_FLEE_SPEED_MULTIPLIER = 1.32;
export const VILLAGER_FLEE_FALLBACK_DISTANCE = 150;
export const VILLAGER_MAX_SHELTER_SEARCH_RADIUS = 950;
export const VILLAGER_PANIC_TINT = 0xfca5a5;

/** Bonus distance allowance given to strongholds (Town Center / Castle) over Houses. */
const STRONGHOLD_PREFERENCE_BONUS = 140;
/** Penalty added when heading toward a shelter moves directly toward the raider. */
const TOWARD_THREAT_PENALTY = 260;

export interface HostileMilitaryPoint {
  readonly x: number;
  readonly y: number;
  readonly owner: number;
}

export interface HostileThreatMatch {
  readonly x: number;
  readonly y: number;
  readonly distSq: number;
}

export interface ShelterBuildingCandidate<T = unknown> {
  readonly building: T;
  readonly type: BuildingType;
  readonly x: number;
  readonly y: number;
}

/**
 * Returns true for building types that can shelter civilians during a raid.
 * Strongholds (Town Center, Castle) are preferred over Houses.
 */
export function isVillagerShelterBuilding(type: BuildingType | undefined): boolean {
  return (
    type === BuildingType.TOWN_CENTER
    || type === BuildingType.CASTLE
    || type === BuildingType.HOUSE
  );
}

/**
 * Returns true if the shelter building is a fortified stronghold (Town Center or Castle).
 */
export function isStrongholdShelter(type: BuildingType | undefined): boolean {
  return type === BuildingType.TOWN_CENTER || type === BuildingType.CASTLE;
}

/**
 * Returns true when a shelter candidate's building is still under construction
 * (`constructionComplete === false`, such as a player House that has not
 * finished its build timer). An unfinished House has no roof and gives no
 * housing yet, so villagers must not shelter inside it.
 *
 * Candidates that are not scene objects with `getData` (plain IDs in tests)
 * are treated as finished.
 */
export function isUnfinishedShelterBuilding(building: unknown): boolean {
  if (!building || typeof building !== 'object') return false;
  const getData = (building as { getData?: unknown }).getData;
  if (typeof getData !== 'function') return false;
  return getData.call(building, 'constructionComplete') === false;
}

/**
 * Finds the closest hostile military unit within `radius` of `(vx, vy)`.
 * Uses squared-distance comparisons only (no `Math.sqrt` in the scan loop).
 */
export function findNearestHostileThreat(
  vx: number,
  vy: number,
  owner: number,
  hostiles: readonly HostileMilitaryPoint[],
  radius: number = VILLAGER_THREAT_RADIUS,
): HostileThreatMatch | null {
  if (!Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(radius) || radius <= 0) {
    return null;
  }
  const radiusSq = radius * radius;
  let bestDistSq = radiusSq;
  let bestX = 0;
  let bestY = 0;
  let found = false;

  for (let i = 0; i < hostiles.length; i++) {
    const h = hostiles[i];
    if (!h || h.owner === owner) continue;
    if (!Number.isFinite(h.x) || !Number.isFinite(h.y)) continue;
    const dx = h.x - vx;
    const dy = h.y - vy;
    const dSq = dx * dx + dy * dy;
    if (dSq <= bestDistSq) {
      bestDistSq = dSq;
      bestX = h.x;
      bestY = h.y;
      found = true;
    }
  }

  return found ? { x: bestX, y: bestY, distSq: bestDistSq } : null;
}

/**
 * Evaluates whether a villager at `(vx, vy)` has been free of hostile military
 * threats within `VILLAGER_ALL_CLEAR_RADIUS` for at least `VILLAGER_SHELTER_CALM_MS`.
 */
export function isShelterSafeToResume(
  vx: number,
  vy: number,
  owner: number,
  hostiles: readonly HostileMilitaryPoint[],
  calmElapsedMs: number,
): boolean {
  if (!Number.isFinite(vx) || !Number.isFinite(vy)) {
    return false;
  }
  if (!Number.isFinite(calmElapsedMs) || calmElapsedMs < VILLAGER_SHELTER_CALM_MS) {
    return false;
  }
  return findNearestHostileThreat(vx, vy, owner, hostiles, VILLAGER_ALL_CLEAR_RADIUS) === null;
}

/**
 * Selects the safest, most accessible intact friendly shelter building for a
 * threatened villager at `(vx, vy)`.
 *
 * Scoring favors:
 * 1. Closer shelters within `VILLAGER_MAX_SHELTER_SEARCH_RADIUS`.
 * 2. Fortified strongholds (Town Center / Castle) over Houses (`STRONGHOLD_PREFERENCE_BONUS`).
 * 3. Shelters located away from the approaching raider rather than behind them.
 * Houses that are still under construction are skipped.
 */
export function selectBestVillagerShelter<T>(
  vx: number,
  vy: number,
  threatX: number,
  threatY: number,
  candidates: readonly ShelterBuildingCandidate<T>[],
  maxSearchRadius: number = VILLAGER_MAX_SHELTER_SEARCH_RADIUS,
): ShelterBuildingCandidate<T> | null {
  if (
    candidates.length === 0
    || !Number.isFinite(vx)
    || !Number.isFinite(vy)
    || !Number.isFinite(maxSearchRadius)
    || maxSearchRadius <= 0
  ) {
    return null;
  }

  const maxRadiusSq = maxSearchRadius * maxSearchRadius;
  const hasFiniteThreat = Number.isFinite(threatX) && Number.isFinite(threatY);
  const toThreatX = hasFiniteThreat ? threatX - vx : 0;
  const toThreatY = hasFiniteThreat ? threatY - vy : 0;
  const threatLen = hasFiniteThreat ? Math.hypot(toThreatX, toThreatY) : 0;
  const threatDirX = threatLen > 0.001 ? toThreatX / threatLen : 0;
  const threatDirY = threatLen > 0.001 ? toThreatY / threatLen : 0;

  let best: ShelterBuildingCandidate<T> | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    if (!candidate || !isVillagerShelterBuilding(candidate.type)) continue;
    if (isUnfinishedShelterBuilding(candidate.building)) continue;
    if (!Number.isFinite(candidate.x) || !Number.isFinite(candidate.y)) continue;

    const dx = candidate.x - vx;
    const dy = candidate.y - vy;
    const distSq = dx * dx + dy * dy;
    if (distSq > maxRadiusSq) continue;

    const dist = Math.sqrt(distSq);
    let score = dist;

    if (isStrongholdShelter(candidate.type)) {
      score -= STRONGHOLD_PREFERENCE_BONUS;
    }

    // Penalize fleeing directly toward the hostile unit unless already right beside the shelter.
    if (dist > 24 && threatLen > 0.001) {
      const alignment = (dx / dist) * threatDirX + (dy / dist) * threatDirY;
      if (alignment > 0.35) {
        score += alignment * TOWARD_THREAT_PENALTY;
      }
    }

    if (score < bestScore) {
      bestScore = score;
      best = candidate;
    }
  }

  return best;
}

/**
 * Computes a clamped emergency flee destination directly away from `(threatX, threatY)`
 * when no friendly shelter building is within reach.
 */
export function computeEmergencyFleePoint(
  vx: number,
  vy: number,
  threatX: number,
  threatY: number,
  mapWidth: number,
  mapHeight: number,
  fleeDistance: number = VILLAGER_FLEE_FALLBACK_DISTANCE,
): { x: number; y: number } {
  const safeWidth = Number.isFinite(mapWidth) && mapWidth > 64 ? mapWidth : 2048;
  const safeHeight = Number.isFinite(mapHeight) && mapHeight > 64 ? mapHeight : 2048;
  const margin = 32;

  const safeVx = Number.isFinite(vx) ? vx : safeWidth * 0.5;
  const safeVy = Number.isFinite(vy) ? vy : safeHeight * 0.5;
  const safeDistance = Number.isFinite(fleeDistance)
    ? Math.max(0, fleeDistance)
    : VILLAGER_FLEE_FALLBACK_DISTANCE;

  const hasFiniteThreat = Number.isFinite(threatX) && Number.isFinite(threatY);
  const dx = hasFiniteThreat ? safeVx - threatX : 1;
  const dy = hasFiniteThreat ? safeVy - threatY : 0;
  const len = Math.hypot(dx, dy);

  const dirX = len > 0.001 ? dx / len : 1;
  const dirY = len > 0.001 ? dy / len : 0;

  const rawX = safeVx + dirX * safeDistance;
  const rawY = safeVy + dirY * safeDistance;

  return {
    x: Math.min(safeWidth - margin, Math.max(margin, rawX)),
    y: Math.min(safeHeight - margin, Math.max(margin, rawY)),
  };
}

/**
 * Selects the best intact friendly shelter building during a player-triggered
 * Town Bell recall. When a hostile military threat is nearby, delegates to
 * `selectBestVillagerShelter` so fleeing villagers still avoid running directly
 * into raiders; when called proactively before raiders arrive, favors closer
 * fortified strongholds (Town Center / Castle) over Houses without threat bias.
 */
export function selectTownBellShelter<T>(
  vx: number,
  vy: number,
  candidates: readonly ShelterBuildingCandidate<T>[],
  threat?: HostileThreatMatch | null,
  maxSearchRadius: number = VILLAGER_MAX_SHELTER_SEARCH_RADIUS,
): ShelterBuildingCandidate<T> | null {
  if (threat) {
    return selectBestVillagerShelter(vx, vy, threat.x, threat.y, candidates, maxSearchRadius);
  }
  if (
    candidates.length === 0
    || !Number.isFinite(vx)
    || !Number.isFinite(vy)
    || !Number.isFinite(maxSearchRadius)
    || maxSearchRadius <= 0
  ) {
    return null;
  }

  const maxRadiusSq = maxSearchRadius * maxSearchRadius;
  let best: ShelterBuildingCandidate<T> | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    if (!candidate || !isVillagerShelterBuilding(candidate.type)) continue;
    if (isUnfinishedShelterBuilding(candidate.building)) continue;
    if (!Number.isFinite(candidate.x) || !Number.isFinite(candidate.y)) continue;

    const dx = candidate.x - vx;
    const dy = candidate.y - vy;
    const distSq = dx * dx + dy * dy;
    if (distSq > maxRadiusSq) continue;

    let score = Math.sqrt(distSq);
    if (isStrongholdShelter(candidate.type)) {
      score -= STRONGHOLD_PREFERENCE_BONUS;
    }

    if (score < bestScore) {
      bestScore = score;
      best = candidate;
    }
  }

  return best;
}

/**
 * Evaluates whether a sheltered villager may automatically return to work.
 * When the Town Bell civic alarm is active for the villager's faction, workers
 * stay safely indoors until the player sounds All Clear.
 */
export function shouldAutoResumeFromShelter(
  townBellActive: boolean,
  vx: number,
  vy: number,
  owner: number,
  hostiles: readonly HostileMilitaryPoint[],
  calmElapsedMs: number,
): boolean {
  if (townBellActive) {
    return false;
  }
  return isShelterSafeToResume(vx, vy, owner, hostiles, calmElapsedMs);
}

export const TOWN_BELL_EVENTS = {
  TOGGLE: 'villagers:toggle-town-bell',
  SNAPSHOT: 'villagers:town-bell-snapshot',
  REQUEST_SNAPSHOT: 'villagers:request-town-bell-snapshot',
} as const;

export interface TownBellSnapshot {
  readonly active: boolean;
  readonly shelteredCount: number;
  readonly hasStronghold: boolean;
}
