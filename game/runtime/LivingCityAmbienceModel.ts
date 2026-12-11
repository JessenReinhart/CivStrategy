import { BuildingType } from '../../types';

export type WorkshopAudioKind = 'smithy' | 'timber';
export type CivicBellMode = 'dawn' | 'dusk' | 'alarm';

export interface AmbienceBuildingSample {
  readonly type: BuildingType;
  readonly worldX: number;
  readonly worldY: number;
  readonly isoX: number;
  readonly isoY: number;
  readonly hp: number;
  readonly maxHp: number;
  readonly underConstruction?: boolean;
}

export interface LivingCityAmbienceInput {
  readonly cameraIsoX: number;
  readonly cameraIsoY: number;
  readonly cameraWidth: number;
  readonly cameraHeight: number;
  readonly cameraZoom: number;
  readonly buildings: ReadonlyArray<AmbienceBuildingSample>;
  readonly ambientCitizenCount: number;
  readonly panicRatio: number;
  readonly hour: number;
}

export interface LivingCitySoundscapeState {
  readonly marketMurmurGain: number;
  readonly marketPan: number;
  readonly fireCrackleGain: number;
  readonly firePan: number;
  readonly workshopActivityGain: number;
  readonly workshopSource: {
    readonly worldX: number;
    readonly worldY: number;
    readonly kind: WorkshopAudioKind;
  } | null;
  readonly civicAnchor: {
    readonly worldX: number;
    readonly worldY: number;
  } | null;
  readonly burningBuildingCount: number;
  readonly nearbyUrbanWeight: number;
}

export const AMBIENCE_MIN_ZOOM = 0.35;
export const AMBIENCE_FULL_ZOOM = 0.95;
export const BURNING_HP_RATIO_THRESHOLD = 0.75;
export const RAID_ALARM_PANIC_THRESHOLD = 0.35;
export const RAID_ALARM_COOLDOWN_MS = 25_000;
export const DAWN_BELL_HOUR = 6;
export const DUSK_BELL_HOUR = 19;

const URBAN_MURMUR_WEIGHT: Partial<Record<BuildingType, number>> = {
  [BuildingType.MARKET]: 2.6,
  [BuildingType.TOWN_CENTER]: 2.0,
  [BuildingType.TAVERN]: 1.8,
  [BuildingType.AMPHITHEATER]: 1.8,
  [BuildingType.BATHHOUSE]: 1.3,
  [BuildingType.CATHEDRAL]: 1.2,
  [BuildingType.SMALL_PARK]: 0.7,
  [BuildingType.HOUSE]: 0.55,
  [BuildingType.BONFIRE]: 0.5,
};

const WORKSHOP_KIND_BY_TYPE: Partial<Record<BuildingType, WorkshopAudioKind>> = {
  [BuildingType.BARRACKS]: 'smithy',
  [BuildingType.CASTLE]: 'smithy',
  [BuildingType.LUMBER_CAMP]: 'timber',
  [BuildingType.FARM]: 'timber',
  [BuildingType.HUNTERS_LODGE]: 'timber',
};

const CIVIC_BELL_TYPES = new Set<BuildingType>([
  BuildingType.TOWN_CENTER,
  BuildingType.CATHEDRAL,
  BuildingType.MARKET,
  BuildingType.CASTLE,
]);

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/**
 * Smooth zoom attenuation factor [0..1] for street-level settlement ambience.
 * Quiet at strategic overview zoom (<= 0.35), rising smoothly as the player
 * zooms into the city (>= 0.95).
 */
export function computeZoomAmbienceFactor(cameraZoom: number): number {
  const safeZoom = Number.isFinite(cameraZoom) && cameraZoom > 0 ? cameraZoom : 1.0;
  if (safeZoom <= AMBIENCE_MIN_ZOOM) return 0;
  if (safeZoom >= AMBIENCE_FULL_ZOOM) return 1;
  return (safeZoom - AMBIENCE_MIN_ZOOM) / (AMBIENCE_FULL_ZOOM - AMBIENCE_MIN_ZOOM);
}

/**
 * Compute diurnal activity multiplier [0..1] for standard urban bustle vs.
 * evening-friendly venues (Tavern, Bonfire).
 */
export function computeDiurnalActivityFactor(hour: number, eveningFriendly = false): number {
  const h = ((Number.isFinite(hour) ? hour : 12) % 24 + 24) % 24;
  if (eveningFriendly) {
    if (h >= 17 && h <= 23.5) return 0.9;
    if (h >= 10 && h < 17) return 0.7;
    if (h >= 6 && h < 10) return 0.4;
    return 0.35;
  }
  if (h >= 7 && h <= 18.5) return 1.0;
  if (h >= 5.5 && h < 7) return 0.2 + ((h - 5.5) / 1.5) * 0.8;
  if (h > 18.5 && h <= 21) return 1.0 - ((h - 18.5) / 2.5) * 0.88;
  return 0.12;
}

/**
 * Compute pure camera-centered Living City acoustic targets from nearby
 * settlement buildings, ambient civilian density/panic, and time of day.
 */
export function computeLivingCitySoundscape(
  input: LivingCityAmbienceInput,
): LivingCitySoundscapeState {
  const safeWidth = Number.isFinite(input.cameraWidth) && input.cameraWidth > 0 ? input.cameraWidth : 800;
  const safeHeight = Number.isFinite(input.cameraHeight) && input.cameraHeight > 0 ? input.cameraHeight : 600;
  const safeZoom = Number.isFinite(input.cameraZoom) && input.cameraZoom > 0 ? input.cameraZoom : 1.0;
  const zoomFactor = computeZoomAmbienceFactor(safeZoom);
  const panic = clamp(input.panicRatio, 0, 1);

  // Hearing radius in isometric screen-world space scales inversely with zoom
  // so zooming out doesn't suddenly cut off visible city blocks, while zoomFactor
  // handles altitude attenuation.
  const hearingRadius = Math.max(safeWidth, safeHeight) * 0.78 / clamp(safeZoom, 0.4, 2.0);
  const hearingRadiusSq = hearingRadius * hearingRadius;
  const panScale = Math.max(240, safeWidth * 0.45 / clamp(safeZoom, 0.4, 2.0));

  const daylightGeneral = computeDiurnalActivityFactor(input.hour, false);
  const daylightEvening = computeDiurnalActivityFactor(input.hour, true);

  let urbanWeightSum = 0;
  let urbanPanWeighted = 0;

  let fireSeveritySum = 0;
  let firePanWeighted = 0;
  let burningBuildingCount = 0;

  let bestWorkshopScore = 0;
  let workshopSource: { worldX: number; worldY: number; kind: WorkshopAudioKind } | null = null;

  let bestCivicDistSq = Number.POSITIVE_INFINITY;
  let civicAnchor: { worldX: number; worldY: number } | null = null;

  for (let i = 0; i < input.buildings.length; i++) {
    const b = input.buildings[i];
    const dx = b.isoX - input.cameraIsoX;
    const dy = b.isoY - input.cameraIsoY;
    const distSq = dx * dx + dy * dy;
    if (distSq > hearingRadiusSq) continue;

    const dist = Math.sqrt(distSq);
    const proximity = 1 - dist / hearingRadius;
    const clampedPan = clamp(dx / panScale, -1, 1);
    const maxHp = b.maxHp > 0 ? b.maxHp : 1;
    const hpRatio = clamp(b.hp / maxHp, 0, 1);

    // 1. Burning / battle-damaged fire crackle (active at any hour)
    if (!b.underConstruction && hpRatio < BURNING_HP_RATIO_THRESHOLD && hpRatio > 0) {
      const burnSeverity = (BURNING_HP_RATIO_THRESHOLD - hpRatio) / BURNING_HP_RATIO_THRESHOLD;
      const fireContribution = (0.35 + burnSeverity * 0.65) * proximity;
      fireSeveritySum += fireContribution;
      firePanWeighted += clampedPan * fireContribution;
      burningBuildingCount++;
    }

    if (b.underConstruction) continue;

    // 2. Market / civic crowd murmur weight
    const baseMurmur = URBAN_MURMUR_WEIGHT[b.type];
    if (baseMurmur) {
      const eveningVenue = b.type === BuildingType.TAVERN || b.type === BuildingType.BONFIRE;
      const timeFactor = eveningVenue ? daylightEvening : daylightGeneral;
      const healthFactor = hpRatio < 0.5 ? 0.35 : 1.0;
      const weight = baseMurmur * proximity * timeFactor * healthFactor;
      urbanWeightSum += weight;
      urbanPanWeighted += clampedPan * weight;
    }

    // 3. Nearest intact civic bell anchor
    if (CIVIC_BELL_TYPES.has(b.type) && distSq < bestCivicDistSq) {
      bestCivicDistSq = distSq;
      civicAnchor = { worldX: b.worldX, worldY: b.worldY };
    }

    // 4. Diegetic workshop / smithy cadence source (daytime, intact buildings only)
    const workshopKind = WORKSHOP_KIND_BY_TYPE[b.type];
    if (workshopKind && hpRatio >= 0.5 && daylightGeneral > 0.3) {
      const score = proximity * daylightGeneral * (workshopKind === 'smithy' ? 1.15 : 1.0);
      if (score > bestWorkshopScore) {
        bestWorkshopScore = score;
        workshopSource = { worldX: b.worldX, worldY: b.worldY, kind: workshopKind };
      }
    }
  }

  // Scale murmur smoothly by local civilian presence (capped so massive cities
  // stay rich without clipping) and suppress during raid panic.
  const citizenDensityBoost = 0.55 + 0.45 * clamp(input.ambientCitizenCount / 40, 0, 1);
  const panicDamping = panic >= RAID_ALARM_PANIC_THRESHOLD
    ? clamp(1 - (panic - RAID_ALARM_PANIC_THRESHOLD) / (1 - RAID_ALARM_PANIC_THRESHOLD), 0.08, 1)
    : 1 - panic * 0.5;

  const rawMurmur = clamp(urbanWeightSum / 6.5, 0, 1) * citizenDensityBoost * panicDamping;
  const marketMurmurGain = clamp(rawMurmur * zoomFactor, 0, 1);
  const marketPan = urbanWeightSum > 0.001 ? clamp(urbanPanWeighted / urbanWeightSum, -1, 1) : 0;

  // Fire crackle retains a 0.35 altitude floor so burning districts remain audible
  // even when commanding from strategic zoom.
  const fireZoomFactor = 0.35 + 0.65 * zoomFactor;
  const fireCrackleGain = clamp(clamp(fireSeveritySum / 2.2, 0, 1) * fireZoomFactor, 0, 1);
  const firePan = fireSeveritySum > 0.001 ? clamp(firePanWeighted / fireSeveritySum, -1, 1) : 0;

  // Workshop activity suppresses strongly under raid panic and strategic zoom.
  const workshopPanicFactor = panic >= RAID_ALARM_PANIC_THRESHOLD ? 0 : 1 - panic * 1.4;
  const workshopActivityGain = workshopSource
    ? clamp(bestWorkshopScore * zoomFactor * clamp(workshopPanicFactor, 0, 1), 0, 1)
    : 0;

  return {
    marketMurmurGain,
    marketPan,
    fireCrackleGain,
    firePan,
    workshopActivityGain,
    workshopSource: workshopActivityGain > 0.05 ? workshopSource : null,
    civicAnchor,
    burningBuildingCount,
    nearbyUrbanWeight: urbanWeightSum,
  };
}

/**
 * Detect whether a dawn/dusk civic bell or raid panic alarm bell should toll.
 */
export function detectCivicBellTransition(params: {
  readonly prevHour: number | null;
  readonly currentHour: number;
  readonly panicRatio: number;
  readonly hasCivicAnchor: boolean;
  readonly lastAlarmAtMs: number;
  readonly nowMs: number;
}): CivicBellMode | null {
  if (!params.hasCivicAnchor) return null;

  const panic = clamp(params.panicRatio, 0, 1);
  if (
    panic >= RAID_ALARM_PANIC_THRESHOLD
    && params.nowMs - params.lastAlarmAtMs >= RAID_ALARM_COOLDOWN_MS
  ) {
    return 'alarm';
  }

  if (params.prevHour === null || panic >= RAID_ALARM_PANIC_THRESHOLD) {
    return null;
  }

  const prev = ((params.prevHour % 24) + 24) % 24;
  const curr = ((params.currentHour % 24) + 24) % 24;

  // Only fire on forward small crossings (ignore save/reload clock jumps > 3 hours)
  const delta = (curr - prev + 24) % 24;
  if (delta <= 0 || delta > 3) return null;

  if (prev < DAWN_BELL_HOUR && curr >= DAWN_BELL_HOUR) {
    return 'dawn';
  }
  if (prev < DUSK_BELL_HOUR && curr >= DUSK_BELL_HOUR) {
    return 'dusk';
  }
  return null;
}
