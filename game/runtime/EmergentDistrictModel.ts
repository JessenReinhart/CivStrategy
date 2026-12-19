import { BuildingType } from '../../types';

export type DistrictArchetype =
  | 'civic'
  | 'market'
  | 'craftsmen'
  | 'farmlands'
  | 'residential'
  | 'military';

export type DistrictStatus = 'thriving' | 'stable' | 'damaged' | 'under_attack';

export interface DistrictBuildingInput {
  readonly id?: string;
  readonly type: BuildingType;
  readonly x: number;
  readonly y: number;
  readonly owner: number;
  readonly active?: boolean;
  readonly hp: number;
  readonly maxHp: number;
  readonly hasWorker?: boolean;
}

export interface DistrictEnemyInput {
  readonly x: number;
  readonly y: number;
  readonly owner: number;
  readonly active?: boolean;
  readonly hp?: number;
}

export interface EmergentDistrict {
  readonly id: string;
  readonly archetype: DistrictArchetype;
  readonly defaultName: string;
  readonly name: string;
  readonly isCustomNamed: boolean;
  readonly centroid: { readonly x: number; readonly y: number };
  readonly radius: number;
  readonly buildingCount: number;
  readonly avgHpRatio: number;
  readonly prosperity: number;
  readonly status: DistrictStatus;
}

export interface DistrictDetectionOptions {
  readonly clusterRadius?: number;
  readonly minBuildings?: number;
  readonly threatRadius?: number;
  readonly compassThreshold?: number;
  readonly previousDistricts?: readonly EmergentDistrict[];
  readonly customNames?: ReadonlyMap<string, string>;
}

export const DISTRICT_CLUSTER_RADIUS = 320;
export const DISTRICT_MIN_BUILDINGS = 2;
export const DISTRICT_THREAT_RADIUS = 240;
export const DISTRICT_COMPASS_THRESHOLD = 220;

const ARCHETYPE_BASE_NAME: Record<DistrictArchetype, string> = {
  civic: 'Civic Quarter',
  market: 'Market District',
  craftsmen: 'Craftsmen Quarter',
  farmlands: 'Farmlands',
  residential: 'Old Quarter',
  military: 'Military Quarter',
};

const ARCHETYPE_WEIGHT: Partial<Record<BuildingType, { archetype: DistrictArchetype; weight: number }>> = {
  [BuildingType.TOWN_CENTER]: { archetype: 'civic', weight: 4.0 },
  [BuildingType.CATHEDRAL]: { archetype: 'civic', weight: 3.0 },
  [BuildingType.AMPHITHEATER]: { archetype: 'civic', weight: 3.2 },
  [BuildingType.BATHHOUSE]: { archetype: 'civic', weight: 2.4 },
  [BuildingType.TAVERN]: { archetype: 'civic', weight: 1.8 },
  [BuildingType.SMALL_PARK]: { archetype: 'civic', weight: 1.5 },
  [BuildingType.BONFIRE]: { archetype: 'civic', weight: 1.2 },
  [BuildingType.MARKET]: { archetype: 'market', weight: 3.2 },
  [BuildingType.LUMBER_CAMP]: { archetype: 'craftsmen', weight: 2.2 },
  [BuildingType.FARM]: { archetype: 'farmlands', weight: 2.2 },
  [BuildingType.HUNTERS_LODGE]: { archetype: 'farmlands', weight: 2.0 },
  [BuildingType.HOUSE]: { archetype: 'residential', weight: 1.6 },
  [BuildingType.BARRACKS]: { archetype: 'military', weight: 2.8 },
  [BuildingType.CASTLE]: { archetype: 'military', weight: 3.5 },
  [BuildingType.WALL]: { archetype: 'military', weight: 0.9 },
};

const ARCHETYPE_PRIORITY: readonly DistrictArchetype[] = [
  'civic',
  'market',
  'military',
  'craftsmen',
  'farmlands',
  'residential',
];

function classifyCluster(cluster: readonly DistrictBuildingInput[]): DistrictArchetype {
  const scores: Record<DistrictArchetype, number> = {
    civic: 0,
    market: 0,
    craftsmen: 0,
    farmlands: 0,
    residential: 0,
    military: 0,
  };

  let hasTownCenter = false;
  for (let i = 0; i < cluster.length; i++) {
    const b = cluster[i];
    if (b.type === BuildingType.TOWN_CENTER) hasTownCenter = true;
    const entry = ARCHETYPE_WEIGHT[b.type];
    if (entry) {
      scores[entry.archetype] += entry.weight;
    }
  }

  // A cluster anchored by the Town Center remains the Civic Quarter unless
  // heavily specialized by another archetype (e.g., 3+ markets/barracks).
  if (hasTownCenter) {
    scores.civic += 1.5;
  }

  let best: DistrictArchetype = 'residential';
  let bestScore = -1;
  for (const archetype of ARCHETYPE_PRIORITY) {
    if (scores[archetype] > bestScore) {
      bestScore = scores[archetype];
      best = archetype;
    }
  }
  return best;
}

function compassPrefix(
  cx: number,
  cy: number,
  anchorX: number,
  anchorY: number,
  threshold: number,
): string {
  const dx = cx - anchorX;
  const dy = cy - anchorY;
  const dist = Math.hypot(dx, dy);
  if (dist < threshold) return '';

  // In CivStrategy's isometric projection, -y/-x trends north-west and +y/+x south-east,
  // while cartesian axes still provide clear cardinal labels relative to the town center.
  if (Math.abs(dy) >= Math.abs(dx)) {
    return dy < 0 ? 'North ' : 'South ';
  }
  return dx < 0 ? 'West ' : 'East ';
}

function makeStableId(archetype: DistrictArchetype, cx: number, cy: number): string {
  // Quantize to 200px grid cells for deterministic fallback IDs across reloads.
  const gx = Math.round(cx / 200);
  const gy = Math.round(cy / 200);
  return `district_${archetype}_${gx}_${gy}`;
}

/**
 * Pure deterministic district detector (EPIC #116 Phase 6).
 *
 * Groups active player buildings into emergent spatial districts, classifies
 * each cluster by functional identity, assigns stable IDs so player renames
 * survive incremental expansion, and computes prosperity & combat status.
 */
export function detectEmergentDistricts(
  buildings: readonly DistrictBuildingInput[],
  enemies: readonly DistrictEnemyInput[] = [],
  options: DistrictDetectionOptions = {},
): EmergentDistrict[] {
  const clusterRadius =
    typeof options.clusterRadius === 'number' && Number.isFinite(options.clusterRadius) && options.clusterRadius > 0
      ? options.clusterRadius
      : DISTRICT_CLUSTER_RADIUS;
  const minBuildings =
    typeof options.minBuildings === 'number' && Number.isFinite(options.minBuildings) && options.minBuildings >= 1
      ? Math.floor(options.minBuildings)
      : DISTRICT_MIN_BUILDINGS;
  const threatRadius =
    typeof options.threatRadius === 'number' && Number.isFinite(options.threatRadius) && options.threatRadius >= 0
      ? options.threatRadius
      : DISTRICT_THREAT_RADIUS;
  const compassThreshold =
    typeof options.compassThreshold === 'number' && Number.isFinite(options.compassThreshold) && options.compassThreshold >= 0
      ? options.compassThreshold
      : DISTRICT_COMPASS_THRESHOLD;
  const previousDistricts = options.previousDistricts ?? [];
  const customNames = options.customNames;

  const activePlayerBuildings: DistrictBuildingInput[] = [];
  for (let i = 0; i < buildings.length; i++) {
    const b = buildings[i];
    if (b.active === false || b.owner !== 0) continue;
    if (!Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;
    activePlayerBuildings.push(b);
  }

  if (activePlayerBuildings.length < minBuildings) {
    return [];
  }

  // Anchor for compass naming: player's first Town Center, or settlement centroid.
  let anchorX = 0;
  let anchorY = 0;
  const townCenter = activePlayerBuildings.find((b) => b.type === BuildingType.TOWN_CENTER);
  if (townCenter) {
    anchorX = townCenter.x;
    anchorY = townCenter.y;
  } else {
    for (let i = 0; i < activePlayerBuildings.length; i++) {
      anchorX += activePlayerBuildings[i].x;
      anchorY += activePlayerBuildings[i].y;
    }
    anchorX /= activePlayerBuildings.length;
    anchorY /= activePlayerBuildings.length;
  }

  // Deterministic connected-component clustering within clusterRadius.
  const visited = new Uint8Array(activePlayerBuildings.length);
  const r2 = clusterRadius * clusterRadius;
  const rawClusters: DistrictBuildingInput[][] = [];

  for (let i = 0; i < activePlayerBuildings.length; i++) {
    if (visited[i]) continue;
    visited[i] = 1;
    const queue = [i];
    const cluster: DistrictBuildingInput[] = [];

    while (queue.length > 0) {
      const idx = queue.pop()!;
      const curr = activePlayerBuildings[idx];
      cluster.push(curr);

      for (let j = 0; j < activePlayerBuildings.length; j++) {
        if (visited[j]) continue;
        const other = activePlayerBuildings[j];
        const dx = curr.x - other.x;
        const dy = curr.y - other.y;
        if (dx * dx + dy * dy <= r2) {
          visited[j] = 1;
          queue.push(j);
        }
      }
    }

    if (cluster.length >= minBuildings) {
      rawClusters.push(cluster);
    }
  }

  // Collect active hostile units once for threat checks.
  const activeEnemies: DistrictEnemyInput[] = [];
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    if (e.active === false || e.owner === 0 || e.owner < 0) continue;
    if (!Number.isFinite(e.x) || !Number.isFinite(e.y)) continue;
    if (e.hp !== undefined && (!Number.isFinite(e.hp) || e.hp <= 0)) continue;
    activeEnemies.push(e);
  }

  // Sort clusters deterministically (largest first, then top-left to bottom-right)
  // so naming and ID matching are completely reproducible.
  const analyzed = rawClusters.map((cluster) => {
    let sumX = 0;
    let sumY = 0;
    let hpRatioSum = 0;
    let staffedCount = 0;
    let amenityBonus = 0;

    for (let i = 0; i < cluster.length; i++) {
      const b = cluster[i];
      sumX += b.x;
      sumY += b.y;
      const ratio =
        Number.isFinite(b.maxHp) && b.maxHp > 0 && Number.isFinite(b.hp)
          ? Math.max(0, Math.min(1, b.hp / b.maxHp))
          : 1;
      hpRatioSum += ratio;
      if (b.hasWorker) staffedCount++;
      if (
        b.type === BuildingType.SMALL_PARK
        || b.type === BuildingType.TAVERN
        || b.type === BuildingType.BATHHOUSE
        || b.type === BuildingType.AMPHITHEATER
        || b.type === BuildingType.CATHEDRAL
        || b.type === BuildingType.BONFIRE
        || b.type === BuildingType.MARKET
      ) {
        amenityBonus += 8;
      }
    }

    const cx = Math.round(sumX / cluster.length);
    const cy = Math.round(sumY / cluster.length);
    let maxDist = 0;
    for (let i = 0; i < cluster.length; i++) {
      const d = Math.hypot(cluster[i].x - cx, cluster[i].y - cy);
      if (d > maxDist) maxDist = d;
    }
    const radius = Math.round(Math.max(90, maxDist + 60));
    const avgHpRatio = Math.round((hpRatioSum / cluster.length) * 100) / 100;
    const archetype = classifyCluster(cluster);

    // Threat check: any enemy within radius + threatRadius of district centroid.
    const effectiveThreatR2 = (radius + threatRadius) * (radius + threatRadius);
    let underAttack = false;
    for (let i = 0; i < activeEnemies.length; i++) {
      const dx = activeEnemies[i].x - cx;
      const dy = activeEnemies[i].y - cy;
      if (dx * dx + dy * dy <= effectiveThreatR2) {
        underAttack = true;
        break;
      }
    }

    const densityBonus = Math.min(20, (cluster.length - 1) * 5);
    const workerBonus = Math.min(15, staffedCount * 5);
    const threatPenalty = underAttack ? 28 : 0;
    const rawProsperity = Math.round(
      avgHpRatio * 65 + densityBonus + workerBonus + Math.min(16, amenityBonus) - threatPenalty,
    );
    const prosperity = Math.max(0, Math.min(100, rawProsperity));

    let status: DistrictStatus = 'stable';
    if (underAttack) {
      status = 'under_attack';
    } else if (avgHpRatio < 0.75) {
      status = 'damaged';
    } else if (prosperity >= 75 && cluster.length >= 3) {
      status = 'thriving';
    }

    return {
      archetype,
      cx,
      cy,
      radius,
      buildingCount: cluster.length,
      avgHpRatio,
      prosperity,
      status,
    };
  });

  analyzed.sort((a, b) => (
    b.buildingCount - a.buildingCount
    || a.cx - b.cx
    || a.cy - b.cy
  ));

  const usedPreviousIds = new Set<string>();
  const usedDefaultNames = new Map<string, number>();

  return analyzed.map((item) => {
    // Match closest unclaimed previous district within 260px so custom names & IDs stick.
    let matchedId: string | null = null;
    let bestPrevDistSq = 260 * 260;
    for (let i = 0; i < previousDistricts.length; i++) {
      const prev = previousDistricts[i];
      if (usedPreviousIds.has(prev.id)) continue;
      if (!Number.isFinite(prev.centroid.x) || !Number.isFinite(prev.centroid.y)) continue;
      const dx = prev.centroid.x - item.cx;
      const dy = prev.centroid.y - item.cy;
      const dSq = dx * dx + dy * dy;
      if (dSq < bestPrevDistSq) {
        bestPrevDistSq = dSq;
        matchedId = prev.id;
      }
    }

    const id = matchedId ?? makeStableId(item.archetype, item.cx, item.cy);
    usedPreviousIds.add(id);

    const prefix = item.archetype === 'civic'
      ? ''
      : compassPrefix(item.cx, item.cy, anchorX, anchorY, compassThreshold);
    const baseDefault = `${prefix}${ARCHETYPE_BASE_NAME[item.archetype]}`;
    const seenCount = usedDefaultNames.get(baseDefault) ?? 0;
    usedDefaultNames.set(baseDefault, seenCount + 1);
    const defaultName = seenCount === 0 ? baseDefault : `${baseDefault} ${seenCount + 1}`;

    const custom = customNames?.get(id)?.trim();
    const isCustomNamed = Boolean(custom);
    const name = isCustomNamed ? custom! : defaultName;

    return {
      id,
      archetype: item.archetype,
      defaultName,
      name,
      isCustomNamed,
      centroid: { x: item.cx, y: item.cy },
      radius: item.radius,
      buildingCount: item.buildingCount,
      avgHpRatio: item.avgHpRatio,
      prosperity: item.prosperity,
      status: item.status,
    };
  });
}

/**
 * Finds the emergent district covering cartesian (x, y), if any.
 * Used by combat/attack alerts and event notifications.
 */
export function findDistrictAt(
  districts: readonly EmergentDistrict[],
  x: number,
  y: number,
  margin = 140,
): EmergentDistrict | null {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const safeMargin = Number.isFinite(margin) && margin >= 0 ? margin : 140;
  let best: EmergentDistrict | null = null;
  let bestDistSq = Infinity;

  for (let i = 0; i < districts.length; i++) {
    const d = districts[i];
    if (
      !Number.isFinite(d.centroid.x)
      || !Number.isFinite(d.centroid.y)
      || !Number.isFinite(d.radius)
      || d.radius < 0
    ) {
      continue;
    }
    const maxR = d.radius + safeMargin;
    const dx = x - d.centroid.x;
    const dy = y - d.centroid.y;
    const distSq = dx * dx + dy * dy;
    if (distSq <= maxR * maxR && distSq < bestDistSq) {
      bestDistSq = distSq;
      best = d;
    }
  }
  return best;
}

export interface DistrictBonusSummary {
  readonly thrivingCount: number;
  readonly disruptedCount: number;
  readonly foodBonusPerTick: number;
  readonly woodBonusPerTick: number;
  readonly goldBonusPerTick: number;
  readonly happinessBonus: number;
  readonly trainingSpeedMultiplier: number;
}

export const DISTRICT_MARKET_GOLD_PER_THRIVING = 2;
export const DISTRICT_MARKET_GOLD_CAP = 6;
export const DISTRICT_FARMLANDS_FOOD_PER_THRIVING = 2;
export const DISTRICT_FARMLANDS_FOOD_CAP = 6;
export const DISTRICT_CRAFTSMEN_WOOD_PER_THRIVING = 2;
export const DISTRICT_CRAFTSMEN_WOOD_CAP = 6;
export const DISTRICT_CIVIC_HAPPINESS_PER_THRIVING = 1;
export const DISTRICT_CIVIC_HAPPINESS_CAP = 2;
export const DISTRICT_MILITARY_TRAINING_STEP = 0.1;
export const DISTRICT_MILITARY_TRAINING_CAP = 1.2;

export const EMPTY_DISTRICT_BONUS_SUMMARY: DistrictBonusSummary = {
  thrivingCount: 0,
  disruptedCount: 0,
  foodBonusPerTick: 0,
  woodBonusPerTick: 0,
  goldBonusPerTick: 0,
  happinessBonus: 0,
  trainingSpeedMultiplier: 1.0,
};

const ARCHETYPE_EFFECT_LABEL: Record<DistrictArchetype, string> = {
  market: `+${DISTRICT_MARKET_GOLD_PER_THRIVING} Gold/s`,
  farmlands: `+${DISTRICT_FARMLANDS_FOOD_PER_THRIVING} Food/s`,
  craftsmen: `+${DISTRICT_CRAFTSMEN_WOOD_PER_THRIVING} Wood/s`,
  civic: `+${DISTRICT_CIVIC_HAPPINESS_PER_THRIVING} Happiness`,
  residential: `+${DISTRICT_CIVIC_HAPPINESS_PER_THRIVING} Happiness`,
  military: `+${Math.round(DISTRICT_MILITARY_TRAINING_STEP * 100)}% Training`,
};

/**
 * Single source of truth for concise HUD copy describing what a thriving
 * emergent district of the given archetype contributes to the settlement.
 */
export function getDistrictArchetypeEffectLabel(archetype: DistrictArchetype): string {
  return ARCHETYPE_EFFECT_LABEL[archetype];
}

/**
 * Pure deterministic evaluator translating emergent district prosperity & combat
 * state into bounded settlement bonuses (EPIC #116 Phase 6 & Core Rule 4).
 *
 * Only `thriving` districts grant bonuses; `damaged` or `under_attack` districts
 * immediately pause their bonus until repaired and secured.
 */
export function evaluateDistrictBonuses(
  districts: readonly EmergentDistrict[],
): DistrictBonusSummary {
  if (districts.length === 0) {
    return EMPTY_DISTRICT_BONUS_SUMMARY;
  }

  let thrivingCount = 0;
  let disruptedCount = 0;
  let foodBonus = 0;
  let woodBonus = 0;
  let goldBonus = 0;
  let happinessBonus = 0;
  let trainingBonus = 0;

  for (let i = 0; i < districts.length; i++) {
    const d = districts[i];
    if (d.status === 'damaged' || d.status === 'under_attack') {
      disruptedCount++;
      continue;
    }
    if (d.status !== 'thriving') {
      continue;
    }
    thrivingCount++;
    switch (d.archetype) {
      case 'market':
        goldBonus += DISTRICT_MARKET_GOLD_PER_THRIVING;
        break;
      case 'farmlands':
        foodBonus += DISTRICT_FARMLANDS_FOOD_PER_THRIVING;
        break;
      case 'craftsmen':
        woodBonus += DISTRICT_CRAFTSMEN_WOOD_PER_THRIVING;
        break;
      case 'civic':
      case 'residential':
        happinessBonus += DISTRICT_CIVIC_HAPPINESS_PER_THRIVING;
        break;
      case 'military':
        trainingBonus += DISTRICT_MILITARY_TRAINING_STEP;
        break;
    }
  }

  if (thrivingCount === 0 && disruptedCount === 0) {
    return EMPTY_DISTRICT_BONUS_SUMMARY;
  }

  const trainingSpeedMultiplier =
    Math.round(Math.min(DISTRICT_MILITARY_TRAINING_CAP, 1.0 + trainingBonus) * 100) / 100;

  return {
    thrivingCount,
    disruptedCount,
    foodBonusPerTick: Math.min(DISTRICT_FARMLANDS_FOOD_CAP, foodBonus),
    woodBonusPerTick: Math.min(DISTRICT_CRAFTSMEN_WOOD_CAP, woodBonus),
    goldBonusPerTick: Math.min(DISTRICT_MARKET_GOLD_CAP, goldBonus),
    happinessBonus: Math.min(DISTRICT_CIVIC_HAPPINESS_CAP, happinessBonus),
    trainingSpeedMultiplier,
  };
}

export interface DistrictCombatModifiers {
  readonly districtId: string | null;
  readonly districtName: string | null;
  readonly archetype: DistrictArchetype | null;
  /** Fractional incoming damage reduction for friendly defenders (0 to 0.25). */
  readonly defenseBonus: number;
  /** Short HUD/tactical label describing the active defense aura, or null if none. */
  readonly label: string | null;
}

export const DISTRICT_TACTICAL_MIN_HP_RATIO = 0.75;
export const DISTRICT_MILITARY_DEFENSE_BONUS = 0.20;
export const DISTRICT_CIVIC_DEFENSE_BONUS = 0.12;
export const DISTRICT_URBAN_DEFENSE_BONUS = 0.08;

export const NEUTRAL_DISTRICT_COMBAT_MODIFIERS: DistrictCombatModifiers = Object.freeze({
  districtId: null,
  districtName: null,
  archetype: null,
  defenseBonus: 0,
  label: null,
});

const ARCHETYPE_TACTICAL_LABEL: Record<DistrictArchetype, string> = {
  military: `+${Math.round(DISTRICT_MILITARY_DEFENSE_BONUS * 100)}% DEF`,
  civic: `+${Math.round(DISTRICT_CIVIC_DEFENSE_BONUS * 100)}% DEF`,
  market: `+${Math.round(DISTRICT_URBAN_DEFENSE_BONUS * 100)}% DEF`,
  craftsmen: `+${Math.round(DISTRICT_URBAN_DEFENSE_BONUS * 100)}% DEF`,
  farmlands: `+${Math.round(DISTRICT_URBAN_DEFENSE_BONUS * 100)}% DEF`,
  residential: `+${Math.round(DISTRICT_URBAN_DEFENSE_BONUS * 100)}% DEF`,
};

/**
 * Single source of truth for concise tactical cover copy shown in the District HUD.
 */
export function getDistrictTacticalLabel(archetype: DistrictArchetype): string {
  return ARCHETYPE_TACTICAL_LABEL[archetype];
}

/**
 * Pure deterministic urban battle-line evaluator (EPIC #116 Core Rule 6 / Phase 6).
 *
 * Friendly defenders (owner === 0) fighting inside their own intact emergent district
 * (avgHpRatio >= 0.75, including while under_attack) gain bounded tactical defense:
 * - Military Quarter: +20% DEF (fortified garrison aura)
 * - Civic Quarter:    +12% DEF (town square civic rally)
 * - Other districts:  +8% DEF  (familiar streets / urban cover)
 *
 * Heavy structural damage (avgHpRatio < 0.75) breaks the district's tactical cover,
 * rewarding siege play and giving repair an immediate battlefield impact.
 */
export function evaluateDistrictCombatModifiers(
  districts: readonly EmergentDistrict[],
  x: number,
  y: number,
  owner: number,
): DistrictCombatModifiers {
  if (owner !== 0 || districts.length === 0) {
    return NEUTRAL_DISTRICT_COMBAT_MODIFIERS;
  }

  const district = findDistrictAt(districts, x, y);
  if (!district || district.avgHpRatio < DISTRICT_TACTICAL_MIN_HP_RATIO) {
    return NEUTRAL_DISTRICT_COMBAT_MODIFIERS;
  }

  const defenseBonus =
    district.archetype === 'military'
      ? DISTRICT_MILITARY_DEFENSE_BONUS
      : district.archetype === 'civic'
        ? DISTRICT_CIVIC_DEFENSE_BONUS
        : DISTRICT_URBAN_DEFENSE_BONUS;

  return {
    districtId: district.id,
    districtName: district.name,
    archetype: district.archetype,
    defenseBonus,
    label: ARCHETYPE_TACTICAL_LABEL[district.archetype],
  };
}
