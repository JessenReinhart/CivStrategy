import { AnimalSpecies, Season } from '../../types';

export interface WildlifeEcologyModifiers {
  readonly speedMult: number;
  readonly wanderChanceMult: number;
  readonly huntRangeMult: number;
  readonly fearRangeMult: number;
  readonly isNocturnalActive: boolean;
}

export interface DistrictZoneFootprint {
  readonly centroid: { readonly x: number; readonly y: number };
  readonly radius: number;
}

export const DEFAULT_URBAN_WILDLIFE_BUFFER = 72;

const NIGHT_START_HOUR = 19.0;
const NIGHT_END_HOUR = 6.0;

function isNightHour(hour?: number): boolean {
  if (typeof hour !== 'number' || !Number.isFinite(hour)) return false;
  const h = ((hour % 24) + 24) % 24;
  return h >= NIGHT_START_HOUR || h < NIGHT_END_HOUR;
}

// Pre-allocated frozen profiles (zero per-frame allocations)
const WOLF_DAY: WildlifeEcologyModifiers = Object.freeze({
  speedMult: 1.0,
  wanderChanceMult: 1.0,
  huntRangeMult: 1.0,
  fearRangeMult: 1.0,
  isNocturnalActive: false,
});

const WOLF_NIGHT: WildlifeEcologyModifiers = Object.freeze({
  speedMult: 1.15,
  wanderChanceMult: 1.35,
  huntRangeMult: 1.30,
  fearRangeMult: 1.0,
  isNocturnalActive: true,
});

const WOLF_WINTER_DAY: WildlifeEcologyModifiers = Object.freeze({
  speedMult: 1.12,
  wanderChanceMult: 1.25,
  huntRangeMult: 1.35,
  fearRangeMult: 1.0,
  isNocturnalActive: false,
});

const WOLF_WINTER_NIGHT: WildlifeEcologyModifiers = Object.freeze({
  speedMult: 1.20,
  wanderChanceMult: 1.45,
  huntRangeMult: 1.50,
  fearRangeMult: 1.0,
  isNocturnalActive: true,
});

const PREY_WARM_DAY: WildlifeEcologyModifiers = Object.freeze({
  speedMult: 1.0,
  wanderChanceMult: 1.15,
  huntRangeMult: 1.0,
  fearRangeMult: 1.0,
  isNocturnalActive: false,
});

const PREY_AUTUMN_DAY: WildlifeEcologyModifiers = Object.freeze({
  speedMult: 1.0,
  wanderChanceMult: 1.0,
  huntRangeMult: 1.0,
  fearRangeMult: 1.05,
  isNocturnalActive: false,
});

const PREY_WINTER_DAY: WildlifeEcologyModifiers = Object.freeze({
  speedMult: 0.90,
  wanderChanceMult: 0.60,
  huntRangeMult: 1.0,
  fearRangeMult: 1.10,
  isNocturnalActive: false,
});

const PREY_NIGHT: WildlifeEcologyModifiers = Object.freeze({
  speedMult: 0.92,
  wanderChanceMult: 0.45,
  huntRangeMult: 1.0,
  fearRangeMult: 1.20,
  isNocturnalActive: false,
});

const BOAR_DEFAULT: WildlifeEcologyModifiers = Object.freeze({
  speedMult: 1.0,
  wanderChanceMult: 1.0,
  huntRangeMult: 1.0,
  fearRangeMult: 1.0,
  isNocturnalActive: false,
});

const BOAR_AUTUMN: WildlifeEcologyModifiers = Object.freeze({
  speedMult: 1.05,
  wanderChanceMult: 1.20,
  huntRangeMult: 1.10,
  fearRangeMult: 1.0,
  isNocturnalActive: false,
});

const BOAR_WINTER: WildlifeEcologyModifiers = Object.freeze({
  speedMult: 0.88,
  wanderChanceMult: 0.72,
  huntRangeMult: 1.0,
  fearRangeMult: 1.0,
  isNocturnalActive: false,
});

/**
 * Returns a pre-allocated, frozen seasonal & diurnal ecology modifier profile for the given species.
 */
export function resolveWildlifeEcology(
  species: AnimalSpecies,
  season?: Season,
  hour?: number,
): WildlifeEcologyModifiers {
  const activeSeason = season ?? Season.SPRING;
  const night = isNightHour(hour);

  if (species === AnimalSpecies.WOLF) {
    if (activeSeason === Season.WINTER) {
      return night ? WOLF_WINTER_NIGHT : WOLF_WINTER_DAY;
    }
    return night ? WOLF_NIGHT : WOLF_DAY;
  }

  if (species === AnimalSpecies.BOAR) {
    if (activeSeason === Season.WINTER) return BOAR_WINTER;
    if (activeSeason === Season.AUTUMN) return BOAR_AUTUMN;
    return BOAR_DEFAULT;
  }

  // Prey (DEER, RABBIT): diurnal grazers that rest cautiously at night & conserve energy in Winter
  if (night) return PREY_NIGHT;
  if (activeSeason === Season.WINTER) return PREY_WINTER_DAY;
  if (activeSeason === Season.AUTUMN) return PREY_AUTUMN_DAY;
  return PREY_WARM_DAY;
}

/**
 * Returns true if (x, y) falls inside any emergent urban district footprint plus buffer.
 */
export function isInsideUrbanDistrict(
  x: number,
  y: number,
  districts: readonly DistrictZoneFootprint[] | undefined,
  buffer = DEFAULT_URBAN_WILDLIFE_BUFFER,
): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !districts || districts.length === 0) {
    return false;
  }
  const safeBuffer = Number.isFinite(buffer) ? Math.max(0, buffer) : DEFAULT_URBAN_WILDLIFE_BUFFER;
  for (let i = 0; i < districts.length; i++) {
    const d = districts[i];
    if (!d || !d.centroid || !Number.isFinite(d.centroid.x) || !Number.isFinite(d.centroid.y)) {
      continue;
    }
    const safeRadius = Number.isFinite(d.radius) ? Math.max(0, d.radius) : 0;
    const r = safeRadius + safeBuffer;
    const dx = x - d.centroid.x;
    const dy = y - d.centroid.y;
    if (dx * dx + dy * dy <= r * r) {
      return true;
    }
  }
  return false;
}

/**
 * Computes a normalized outward avoidance vector when (x, y) is inside an urban district's
 * buffer zone, or null if safely outside all urban districts.
 */
export function computeUrbanAvoidanceVector(
  x: number,
  y: number,
  districts: readonly DistrictZoneFootprint[] | undefined,
  buffer = DEFAULT_URBAN_WILDLIFE_BUFFER,
): { dx: number; dy: number } | null {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !districts || districts.length === 0) {
    return null;
  }

  const safeBuffer = Number.isFinite(buffer) ? Math.max(0, buffer) : DEFAULT_URBAN_WILDLIFE_BUFFER;
  let pushX = 0;
  let pushY = 0;
  let insideAny = false;

  for (let i = 0; i < districts.length; i++) {
    const d = districts[i];
    if (!d || !d.centroid || !Number.isFinite(d.centroid.x) || !Number.isFinite(d.centroid.y)) {
      continue;
    }
    const safeRadius = Number.isFinite(d.radius) ? Math.max(0, d.radius) : 0;
    const r = safeRadius + safeBuffer;
    const dx = x - d.centroid.x;
    const dy = y - d.centroid.y;
    const distSq = dx * dx + dy * dy;
    if (distSq > r * r) continue;

    insideAny = true;
    if (distSq < 1e-6) {
      pushX += 1;
    } else {
      const dist = Math.sqrt(distSq);
      pushX += dx / dist;
      pushY += dy / dist;
    }
  }

  if (!insideAny) return null;
  const mag = Math.hypot(pushX, pushY);
  if (mag < 1e-6) return { dx: 1, dy: 0 };
  return { dx: pushX / mag, dy: pushY / mag };
}
