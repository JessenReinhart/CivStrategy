import { Season } from '../../types';

export type FogTimeBand = 'day' | 'dusk' | 'night';

/**
 * Vision radius (world units) granted by an active player logistics caravan so
 * inter-settlement trade routes stay readable and raiders ambushing supply
 * carts are revealed in real time.
 */
export const CARAVAN_VISION_RADIUS = 115;

/** Forest concealment multiplier shared across units, caravans, and buildings. */
export const FOREST_VISION_MULTIPLIER = 0.7;

const MIN_EFFECTIVE_VISION = 36;

export interface FogAtmosphereProfile {
  readonly baseFillColor: number;
  readonly baseFillAlpha: number;
  readonly cloudTint: number;
  readonly cloudAlpha: number;
  readonly driftSpeedMultiplier: number;
  readonly unitVisionMultiplier: number;
}

/**
 * Pre-allocated frozen shroud profiles so `FogOfWarSystem.update()` incurs zero
 * heap allocations on every render pass.
 */
const NIGHT_PROFILES: Record<Season, FogAtmosphereProfile> = {
  [Season.SPRING]: Object.freeze({
    baseFillColor: 0x0b0e14,
    baseFillAlpha: 0.97,
    cloudTint: 0x3c4352,
    cloudAlpha: 0.93,
    driftSpeedMultiplier: 0.9,
    unitVisionMultiplier: 0.88,
  }),
  [Season.SUMMER]: Object.freeze({
    baseFillColor: 0x0c0f15,
    baseFillAlpha: 0.96,
    cloudTint: 0x414857,
    cloudAlpha: 0.92,
    driftSpeedMultiplier: 0.88,
    unitVisionMultiplier: 0.9,
  }),
  [Season.AUTUMN]: Object.freeze({
    baseFillColor: 0x100e12,
    baseFillAlpha: 0.97,
    cloudTint: 0x4a434a,
    cloudAlpha: 0.93,
    driftSpeedMultiplier: 1.05,
    unitVisionMultiplier: 0.88,
  }),
  [Season.WINTER]: Object.freeze({
    baseFillColor: 0x0a1017,
    baseFillAlpha: 0.98,
    cloudTint: 0x435161,
    cloudAlpha: 0.95,
    driftSpeedMultiplier: 1.25,
    unitVisionMultiplier: 0.84,
  }),
};

const DUSK_PROFILES: Record<Season, FogAtmosphereProfile> = {
  [Season.SPRING]: Object.freeze({
    baseFillColor: 0x111316,
    baseFillAlpha: 0.96,
    cloudTint: 0x525558,
    cloudAlpha: 0.92,
    driftSpeedMultiplier: 0.96,
    unitVisionMultiplier: 0.95,
  }),
  [Season.SUMMER]: Object.freeze({
    baseFillColor: 0x141311,
    baseFillAlpha: 0.96,
    cloudTint: 0x5c574d,
    cloudAlpha: 0.92,
    driftSpeedMultiplier: 0.94,
    unitVisionMultiplier: 0.96,
  }),
  [Season.AUTUMN]: Object.freeze({
    baseFillColor: 0x17120e,
    baseFillAlpha: 0.96,
    cloudTint: 0x665446,
    cloudAlpha: 0.93,
    driftSpeedMultiplier: 1.08,
    unitVisionMultiplier: 0.94,
  }),
  [Season.WINTER]: Object.freeze({
    baseFillColor: 0x0e141b,
    baseFillAlpha: 0.97,
    cloudTint: 0x546270,
    cloudAlpha: 0.94,
    driftSpeedMultiplier: 1.25,
    unitVisionMultiplier: 0.9,
  }),
};

const DAY_PROFILES: Record<Season, FogAtmosphereProfile> = {
  [Season.SPRING]: Object.freeze({
    baseFillColor: 0x111411,
    baseFillAlpha: 0.96,
    cloudTint: 0x5a5c54,
    cloudAlpha: 0.92,
    driftSpeedMultiplier: 1.0,
    unitVisionMultiplier: 1.0,
  }),
  [Season.SUMMER]: Object.freeze({
    baseFillColor: 0x121410,
    baseFillAlpha: 0.95,
    cloudTint: 0x5e5e52,
    cloudAlpha: 0.91,
    driftSpeedMultiplier: 0.95,
    unitVisionMultiplier: 1.0,
  }),
  [Season.AUTUMN]: Object.freeze({
    baseFillColor: 0x16120e,
    baseFillAlpha: 0.96,
    cloudTint: 0x6b5c4d,
    cloudAlpha: 0.92,
    driftSpeedMultiplier: 1.1,
    unitVisionMultiplier: 0.98,
  }),
  [Season.WINTER]: Object.freeze({
    baseFillColor: 0x0f151b,
    baseFillAlpha: 0.97,
    cloudTint: 0x5e6c78,
    cloudAlpha: 0.94,
    driftSpeedMultiplier: 1.25,
    unitVisionMultiplier: 0.94,
  }),
};

/**
 * Classifies a 24-hour clock value into day, dawn/dusk twilight, or night.
 * Wraps out-of-range values modulo 24 and falls back to midday for non-finite inputs.
 */
export function resolveFogTimeBand(timeOfDayHours: number): FogTimeBand {
  if (!Number.isFinite(timeOfDayHours)) return 'day';
  const hour = ((timeOfDayHours % 24) + 24) % 24;
  if (hour >= 20 || hour < 5) return 'night';
  if ((hour >= 5 && hour < 7) || (hour >= 18 && hour < 20)) return 'dusk';
  return 'day';
}

/**
 * Returns a pre-allocated frozen fog atmosphere profile for the active season
 * and time of day.
 */
export function resolveFogAtmosphere(
  season: Season | undefined,
  timeOfDayHours: number,
): FogAtmosphereProfile {
  const safeSeason =
    season === Season.SPRING ||
    season === Season.SUMMER ||
    season === Season.AUTUMN ||
    season === Season.WINTER
      ? season
      : Season.SPRING;

  const band = resolveFogTimeBand(timeOfDayHours);
  if (band === 'night') return NIGHT_PROFILES[safeSeason];
  if (band === 'dusk') return DUSK_PROFILES[safeSeason];
  return DAY_PROFILES[safeSeason];
}

/**
 * Computes effective vision radius after forest concealment and optional
 * seasonal/diurnal scouting attenuation.
 */
export function resolveEffectiveVisionRadius(
  baseRadius: number,
  inForest: boolean,
  visionMultiplier = 1,
): number {
  const safeBase = Number.isFinite(baseRadius) && baseRadius > 0 ? baseRadius : 100;
  const safeMult = Number.isFinite(visionMultiplier) && visionMultiplier > 0 ? visionMultiplier : 1;
  const forestFactor = inForest ? FOREST_VISION_MULTIPLIER : 1;
  return Math.max(MIN_EFFECTIVE_VISION, Math.round(safeBase * forestFactor * safeMult));
}
