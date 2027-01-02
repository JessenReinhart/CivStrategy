import { BuildingType, Season } from '../../types';

export type WorkshopAudioKind = 'smithy' | 'timber';
export type CivicBellMode = 'dawn' | 'dusk' | 'alarm';

export interface SeasonalAmbienceProfile {
  readonly outdoorMurmurMult: number;
  readonly eveningVenueMult: number;
  readonly workshopMult: number;
  readonly hearthWarmthMult: number;
}

export interface ProsperityAmbienceProfile {
  readonly murmurMult: number;
  readonly workshopMult: number;
  readonly cadenceSpeedMult: number;
}

export const NEUTRAL_SEASONAL_AMBIENCE_PROFILE: SeasonalAmbienceProfile = Object.freeze({
  outdoorMurmurMult: 1.0,
  eveningVenueMult: 1.0,
  workshopMult: 1.0,
  hearthWarmthMult: 1.0,
});

const SEASONAL_AMBIENCE_PROFILES: Readonly<Record<Season, SeasonalAmbienceProfile>> = {
  [Season.SPRING]: Object.freeze({ outdoorMurmurMult: 1.04, eveningVenueMult: 1.0, workshopMult: 1.02, hearthWarmthMult: 0.85 }),
  [Season.SUMMER]: Object.freeze({ outdoorMurmurMult: 1.0, eveningVenueMult: 0.95, workshopMult: 1.0, hearthWarmthMult: 0.75 }),
  [Season.AUTUMN]: Object.freeze({ outdoorMurmurMult: 1.12, eveningVenueMult: 1.05, workshopMult: 1.1, hearthWarmthMult: 1.15 }),
  [Season.WINTER]: Object.freeze({ outdoorMurmurMult: 0.72, eveningVenueMult: 1.15, workshopMult: 0.85, hearthWarmthMult: 1.45 }),
};

export const NEUTRAL_PROSPERITY_AMBIENCE_PROFILE: ProsperityAmbienceProfile = Object.freeze({
  murmurMult: 1.0,
  workshopMult: 1.0,
  cadenceSpeedMult: 1.0,
});

export interface AmbienceBuildingSample {
  readonly type: BuildingType;
  readonly worldX: number;
  readonly worldY: number;
  readonly isoX: number;
  readonly isoY: number;
  readonly hp: number;
  readonly maxHp: number;
  readonly underConstruction?: boolean;
  readonly repairing?: boolean;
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
  readonly season?: Season;
  readonly happiness?: number;
  readonly townBellActive?: boolean;
}

export interface LivingCitySoundscapeState {
  readonly marketMurmurGain: number;
  readonly marketPan: number;
  readonly fireCrackleGain: number;
  readonly hearthCrackleGain: number;
  readonly firePan: number;
  readonly workshopActivityGain: number;
  readonly workshopCadenceMultiplier: number;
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
  readonly repairingBuildingCount: number;
  readonly nearbyUrbanWeight: number;
}

export const AMBIENCE_MIN_ZOOM = 0.35;
export const AMBIENCE_FULL_ZOOM = 0.95;
export const BURNING_HP_RATIO_THRESHOLD = 0.75;
export const HEARTH_MAX_CRACKLE_GAIN = 0.34;
export const RAID_ALARM_PANIC_THRESHOLD = 0.35;
export const RAID_ALARM_COOLDOWN_MS = 25_000;
export const TOWN_BELL_MURMUR_DAMPING = 0.16;
export const RECONSTRUCTION_CADENCE_BOOST = 1.18;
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
 * Reads a building-type-keyed table without accepting inherited Object keys
 * (`constructor`, `toString`, `__proto__`). Save data can carry an unknown
 * building type, and a prototype function would otherwise be treated as a
 * murmur weight or workshop kind and poison the soundscape with NaN.
 */
function findBuildingEntry<T>(
  table: Readonly<Partial<Record<BuildingType, T>>>,
  type: BuildingType | string | undefined,
): T | undefined {
  if (typeof type !== 'string' || !Object.prototype.hasOwnProperty.call(table, type)) {
    return undefined;
  }
  return table[type as BuildingType];
}

/**
 * Seasonal acoustic modulation for outdoor plazas, evening venues, workshops,
 * and street-level hearth warmth. Returns exact `1.0` neutral when omitted or
 * outside the four seasons.
 */
export function resolveSeasonalAmbienceProfile(season?: Season): SeasonalAmbienceProfile {
  if (
    season === Season.SPRING
    || season === Season.SUMMER
    || season === Season.AUTUMN
    || season === Season.WINTER
  ) {
    return SEASONAL_AMBIENCE_PROFILES[season];
  }
  return NEUTRAL_SEASONAL_AMBIENCE_PROFILE;
}

/**
 * Translates settlement happiness (0-100) into street murmur vibrancy and
 * workshop cadence speed. Returns exact `1.0` neutral when omitted or in `45..74`.
 */
export function resolveProsperityAmbienceProfile(happiness?: number): ProsperityAmbienceProfile {
  if (typeof happiness !== 'number' || !Number.isFinite(happiness)) {
    return NEUTRAL_PROSPERITY_AMBIENCE_PROFILE;
  }
  const h = clamp(happiness, 0, 100);
  if (h >= 45 && h < 75) {
    return NEUTRAL_PROSPERITY_AMBIENCE_PROFILE;
  }
  if (h >= 75) {
    const t = (h - 75) / 25;
    return {
      murmurMult: 1 + t * 0.2,
      workshopMult: 1 + t * 0.14,
      cadenceSpeedMult: 1 + t * 0.22,
    };
  }
  const t = (45 - h) / 45;
  return {
    murmurMult: 1 - t * 0.35,
    workshopMult: 1 - t * 0.22,
    cadenceSpeedMult: 1 - t * 0.24,
  };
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
 * settlement buildings, ambient civilian density/panic, Town Bell civic alarm,
 * active urban reconstruction, time of day, season, and settlement prosperity.
 */
export function computeLivingCitySoundscape(
  input: LivingCityAmbienceInput,
): LivingCitySoundscapeState {
  const safeCamIsoX = Number.isFinite(input.cameraIsoX) ? input.cameraIsoX : 0;
  const safeCamIsoY = Number.isFinite(input.cameraIsoY) ? input.cameraIsoY : 0;
  const safeWidth = Number.isFinite(input.cameraWidth) && input.cameraWidth > 0 ? input.cameraWidth : 800;
  const safeHeight = Number.isFinite(input.cameraHeight) && input.cameraHeight > 0 ? input.cameraHeight : 600;
  const safeZoom = Number.isFinite(input.cameraZoom) && input.cameraZoom > 0 ? input.cameraZoom : 1.0;
  const zoomFactor = computeZoomAmbienceFactor(safeZoom);
  const panic = clamp(input.panicRatio, 0, 1);
  const townBellActive = input.townBellActive === true;

  const seasonal = resolveSeasonalAmbienceProfile(input.season);
  const prosperity = resolveProsperityAmbienceProfile(input.happiness);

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
  let repairingBuildingCount = 0;

  let hearthWarmthSum = 0;
  let hearthPanWeighted = 0;

  let bestWorkshopScore = 0;
  let workshopSource: { worldX: number; worldY: number; kind: WorkshopAudioKind } | null = null;

  let bestCivicDistSq = Number.POSITIVE_INFINITY;
  let civicAnchor: { worldX: number; worldY: number } | null = null;

  for (let i = 0; i < input.buildings.length; i++) {
    const b = input.buildings[i];
    if (!b || !Number.isFinite(b.isoX) || !Number.isFinite(b.isoY)) continue;
    const dx = b.isoX - safeCamIsoX;
    const dy = b.isoY - safeCamIsoY;
    const distSq = dx * dx + dy * dy;
    if (!Number.isFinite(distSq) || distSq > hearingRadiusSq) continue;

    const dist = Math.sqrt(distSq);
    const proximity = 1 - dist / hearingRadius;
    const clampedPan = clamp(dx / panScale, -1, 1);
    const maxHp = Number.isFinite(b.maxHp) && b.maxHp > 0 ? b.maxHp : 1;
    const hpRatio = clamp(b.hp / maxHp, 0, 1);
    const hasFiniteWorld = Number.isFinite(b.worldX) && Number.isFinite(b.worldY);

    // 1. Burning / battle-damaged fire crackle (active at any hour)
    if (!b.underConstruction && hpRatio < BURNING_HP_RATIO_THRESHOLD && hpRatio > 0) {
      const burnSeverity = (BURNING_HP_RATIO_THRESHOLD - hpRatio) / BURNING_HP_RATIO_THRESHOLD;
      const fireContribution = (0.35 + burnSeverity * 0.65) * proximity;
      fireSeveritySum += fireContribution;
      firePanWeighted += clampedPan * fireContribution;
      burningBuildingCount++;
    }

    if (b.underConstruction) continue;

    // 1b. Peaceful street-level hearth crackle for intact Bonfires & evening/winter Taverns
    if (hpRatio >= BURNING_HP_RATIO_THRESHOLD) {
      if (b.type === BuildingType.BONFIRE) {
        const hearthContribution = (0.4 + (1 - daylightGeneral) * 0.6) * proximity * seasonal.hearthWarmthMult;
        hearthWarmthSum += hearthContribution;
        hearthPanWeighted += clampedPan * hearthContribution;
      } else if (
        b.type === BuildingType.TAVERN
        && (daylightGeneral < 0.7 || input.season === Season.WINTER)
      ) {
        const hearthContribution = 0.42 * proximity * seasonal.hearthWarmthMult;
        hearthWarmthSum += hearthContribution;
        hearthPanWeighted += clampedPan * hearthContribution;
      }
    }

    // 2. Market / civic crowd murmur weight
    const baseMurmur = findBuildingEntry(URBAN_MURMUR_WEIGHT, b.type);
    if (baseMurmur) {
      const eveningVenue = b.type === BuildingType.TAVERN || b.type === BuildingType.BONFIRE;
      const timeFactor = eveningVenue ? daylightEvening : daylightGeneral;
      const seasonMurmurMult = eveningVenue ? seasonal.eveningVenueMult : seasonal.outdoorMurmurMult;
      const healthFactor = hpRatio < 0.5 ? 0.35 : 1.0;
      const weight = baseMurmur * proximity * timeFactor * healthFactor * seasonMurmurMult;
      urbanWeightSum += weight;
      urbanPanWeighted += clampedPan * weight;
    }

    // 3. Nearest intact civic bell anchor
    if (hasFiniteWorld && CIVIC_BELL_TYPES.has(b.type) && distSq < bestCivicDistSq) {
      bestCivicDistSq = distSq;
      civicAnchor = { worldX: b.worldX, worldY: b.worldY };
    }

    // 4. Active urban reconstruction carpentry/mallet source (day or night, even < 50% HP)
    if (b.repairing === true && hpRatio < 1 && hpRatio > 0) {
      repairingBuildingCount++;
      const repairScore = proximity * 1.25;
      if (hasFiniteWorld && repairScore > bestWorkshopScore) {
        bestWorkshopScore = repairScore;
        workshopSource = { worldX: b.worldX, worldY: b.worldY, kind: 'timber' };
      }
      continue;
    }

    // 4b. Diegetic workshop / smithy cadence source (daytime, intact buildings only)
    const workshopKind = findBuildingEntry(WORKSHOP_KIND_BY_TYPE, b.type);
    if (hasFiniteWorld && workshopKind && hpRatio >= 0.5 && daylightGeneral > 0.3) {
      const score = proximity * daylightGeneral * (workshopKind === 'smithy' ? 1.15 : 1.0);
      if (score > bestWorkshopScore) {
        bestWorkshopScore = score;
        workshopSource = { worldX: b.worldX, worldY: b.worldY, kind: workshopKind };
      }
    }
  }

  // Scale murmur smoothly by local civilian presence (capped so massive cities
  // stay rich without clipping), prosperity, raid panic, and Town Bell shelter hush.
  const citizenDensityBoost = 0.55 + 0.45 * clamp(input.ambientCitizenCount / 40, 0, 1);
  const panicDamping = panic >= RAID_ALARM_PANIC_THRESHOLD
    ? clamp(1 - (panic - RAID_ALARM_PANIC_THRESHOLD) / (1 - RAID_ALARM_PANIC_THRESHOLD), 0.08, 1)
    : 1 - panic * 0.5;
  const bellMurmurDamping = townBellActive ? TOWN_BELL_MURMUR_DAMPING : 1.0;

  const rawMurmur = clamp(urbanWeightSum / 6.5, 0, 1)
    * citizenDensityBoost
    * panicDamping
    * bellMurmurDamping
    * prosperity.murmurMult;
  const marketMurmurGain = clamp(rawMurmur * zoomFactor, 0, 1);
  const marketPan = urbanWeightSum > 0.001 ? clamp(urbanPanWeighted / urbanWeightSum, -1, 1) : 0;

  // Fire crackle retains a 0.35 altitude floor so burning districts remain audible
  // even when commanding from strategic zoom; peaceful hearth crackle stays
  // strictly street-level (zoomFactor-gated) and capped well below raid conflagrations.
  const fireZoomFactor = 0.35 + 0.65 * zoomFactor;
  const burningFireGain = clamp(clamp(fireSeveritySum / 2.2, 0, 1) * fireZoomFactor, 0, 1);
  const hearthCrackleGain = hearthWarmthSum > 0
    ? clamp(clamp(hearthWarmthSum / 2.4, 0, 1) * HEARTH_MAX_CRACKLE_GAIN * zoomFactor * (1 - panic * 0.6), 0, HEARTH_MAX_CRACKLE_GAIN)
    : 0;
  const fireCrackleGain = Math.max(burningFireGain, hearthCrackleGain);
  const firePan = fireSeveritySum > 0.001
    ? clamp(firePanWeighted / fireSeveritySum, -1, 1)
    : hearthWarmthSum > 0.001
      ? clamp(hearthPanWeighted / hearthWarmthSum, -1, 1)
      : 0;

  // Workshop activity suppresses strongly under Town Bell alarm, raid panic, and strategic zoom.
  const workshopPanicFactor = (townBellActive || panic >= RAID_ALARM_PANIC_THRESHOLD)
    ? 0
    : 1 - panic * 1.4;
  const workshopActivityGain = workshopSource
    ? clamp(bestWorkshopScore * seasonal.workshopMult * prosperity.workshopMult * zoomFactor * clamp(workshopPanicFactor, 0, 1), 0, 1)
    : 0;
  const repairCadenceBoost = (!townBellActive && repairingBuildingCount > 0)
    ? RECONSTRUCTION_CADENCE_BOOST
    : 1.0;
  const workshopCadenceMultiplier = clamp(
    seasonal.workshopMult * prosperity.cadenceSpeedMult * repairCadenceBoost,
    0.55,
    1.55,
  );

  return {
    marketMurmurGain,
    marketPan,
    fireCrackleGain,
    hearthCrackleGain,
    firePan,
    workshopActivityGain,
    workshopCadenceMultiplier,
    workshopSource: workshopActivityGain > 0.05 ? workshopSource : null,
    civicAnchor,
    burningBuildingCount,
    repairingBuildingCount,
    nearbyUrbanWeight: urbanWeightSum,
  };
}

/**
 * Detect whether a dawn/dusk civic bell or raid/Town Bell alarm should toll.
 */
export function detectCivicBellTransition(params: {
  readonly prevHour: number | null;
  readonly currentHour: number;
  readonly panicRatio: number;
  readonly hasCivicAnchor: boolean;
  readonly lastAlarmAtMs: number;
  readonly nowMs: number;
  readonly townBellActive?: boolean;
}): CivicBellMode | null {
  if (!params.hasCivicAnchor) return null;

  const panic = clamp(params.panicRatio, 0, 1);
  const alarmTriggered = params.townBellActive === true || panic >= RAID_ALARM_PANIC_THRESHOLD;
  if (alarmTriggered) {
    if (
      Number.isFinite(params.nowMs) &&
      Number.isFinite(params.lastAlarmAtMs) &&
      params.nowMs - params.lastAlarmAtMs >= RAID_ALARM_COOLDOWN_MS
    ) {
      return 'alarm';
    }
    return null;
  }

  if (params.prevHour === null || !Number.isFinite(params.prevHour) || !Number.isFinite(params.currentHour)) {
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
