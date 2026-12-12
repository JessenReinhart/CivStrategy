import { Season } from '../../types';

export type CaravanCargoKind = 'food' | 'wood' | 'goods' | 'military';

export interface CaravanEnvironmentProfile {
  readonly speedMultiplier: number;
  readonly dustAlpha: number;
  readonly dustIntervalMs: number;
  readonly isPaved: boolean;
  readonly isNight: boolean;
}

/**
 * Road speed multiplier at or above which the surface is treated as a paved Roman stone road
 * (matches `DUST_ROAD_MAX_MULTIPLIER = 1.2` and `RoadTier.PAVED_ROAD = 1.22`).
 */
export const PAVED_ROAD_MULTIPLIER_THRESHOLD = 1.2;

export const CARAVAN_BASE_DUST_ALPHA = 0.42;
export const CARAVAN_BASE_DUST_INTERVAL_MS = 240;

const MIN_ENV_SPEED_MULT = 0.55;
const MAX_ENV_SPEED_MULT = 1.25;
const MAX_DUST_ALPHA = 0.65;

const DAWN_START_HOUR = 5.5;
const DAWN_END_HOUR = 7.0;
const DUSK_START_HOUR = 17.5;
const DUSK_END_HOUR = 20.0;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const span = edge1 - edge0;
  if (span <= 0) return x >= edge1 ? 1 : 0;
  const t = Math.min(1, Math.max(0, (x - edge0) / span));
  return t * t * (3 - 2 * t);
}

function normalizeHour(hour: number): number {
  return ((hour % 24) + 24) % 24;
}

/**
 * Computes a continuous `[0, 1]` daylight weight where `1` is full daytime (`07:00–17:30`)
 * and `0` is full night (`20:00–05:30`), with smooth dawn and dusk ramps.
 */
export function resolveCaravanDaylightWeight(hour: number | undefined): number {
  if (typeof hour !== 'number' || !Number.isFinite(hour)) {
    return 1;
  }
  const h = normalizeHour(hour);
  if (h >= DAWN_END_HOUR && h <= DUSK_START_HOUR) {
    return 1;
  }
  if (h >= DAWN_START_HOUR && h < DAWN_END_HOUR) {
    return smoothstep(DAWN_START_HOUR, DAWN_END_HOUR, h);
  }
  if (h > DUSK_START_HOUR && h <= DUSK_END_HOUR) {
    return 1 - smoothstep(DUSK_START_HOUR, DUSK_END_HOUR, h);
  }
  return 0;
}

/**
 * Pure scalar seasonal speed multiplier for supply caravans.
 * Paved stone roads resist Spring thaw mud and Winter snowdrifts, while Autumn
 * grants a harvest-rush boost to food convoys. Missing season defaults to neutral `1.0`.
 */
export function resolveSeasonalCaravanSpeedFactor(
  season: Season | undefined,
  roadMult: number,
  cargo?: CaravanCargoKind,
): number {
  if (!season) return 1.0;
  const isPaved = Number.isFinite(roadMult) && roadMult >= PAVED_ROAD_MULTIPLIER_THRESHOLD;

  switch (season) {
    case Season.SPRING:
      return isPaved ? 1.0 : 0.88;
    case Season.SUMMER:
      return isPaved ? 1.04 : 1.03;
    case Season.AUTUMN:
      return cargo === 'food' ? 1.08 : 1.02;
    case Season.WINTER:
      return isPaved ? 0.94 : 0.78;
    default:
      return 1.0;
  }
}

/**
 * Pure scalar diurnal speed multiplier for supply caravans.
 * At night, caravans ease to a cautious pace (`0.84x` unpaved, `0.92x` on lit paved roads).
 * Missing/non-finite hour defaults to neutral `1.0`.
 */
export function resolveDiurnalCaravanSpeedFactor(
  hour: number | undefined,
  roadMult: number,
): number {
  if (typeof hour !== 'number' || !Number.isFinite(hour)) {
    return 1.0;
  }
  const isPaved = Number.isFinite(roadMult) && roadMult >= PAVED_ROAD_MULTIPLIER_THRESHOLD;
  const nightFloor = isPaved ? 0.92 : 0.84;
  const daylight = resolveCaravanDaylightWeight(hour);
  return nightFloor + (1.0 - nightFloor) * daylight;
}

/**
 * Combined zero-allocation caravan speed multiplier from season, time of day, road surface, and cargo.
 */
export function resolveCaravanSpeedMultiplier(
  season: Season | undefined,
  hour: number | undefined,
  roadMult: number,
  cargo?: CaravanCargoKind,
): number {
  const seasonal = resolveSeasonalCaravanSpeedFactor(season, roadMult, cargo);
  const diurnal = resolveDiurnalCaravanSpeedFactor(hour, roadMult);
  return Math.min(MAX_ENV_SPEED_MULT, Math.max(MIN_ENV_SPEED_MULT, seasonal * diurnal));
}

/**
 * Pure scalar dust alpha for cart wheel puffs.
 * Returns `0` on paved stone roads or in frozen/snowy Winter (suppressing dry dirt dust).
 * Damp Spring soil attenuates dust; dry Summer intensifies it; lighter empty return carts kick up less dust.
 */
export function resolveCaravanDustAlpha(
  season: Season | undefined,
  hour: number | undefined,
  roadMult: number,
  returning: boolean,
  baseAlpha = CARAVAN_BASE_DUST_ALPHA,
): number {
  if (!Number.isFinite(baseAlpha) || baseAlpha <= 0) return 0;
  if (Number.isFinite(roadMult) && roadMult >= PAVED_ROAD_MULTIPLIER_THRESHOLD) return 0;
  if (season === Season.WINTER) return 0;

  let seasonScale = 1.0;
  if (season === Season.SPRING) {
    seasonScale = 0.55;
  } else if (season === Season.SUMMER) {
    seasonScale = 1.15;
  } else if (season === Season.AUTUMN) {
    seasonScale = 0.95;
  }

  const loadScale = returning ? 0.72 : 1.0;
  const daylight = resolveCaravanDaylightWeight(hour);
  const nightScale = 0.8 + 0.2 * daylight;

  return Math.min(MAX_DUST_ALPHA, baseAlpha * seasonScale * loadScale * nightScale);
}

/**
 * Pure scalar dust emission interval in milliseconds.
 * Returns `Infinity` when dust is suppressed (paved roads or Winter).
 */
export function resolveCaravanDustIntervalMs(
  season: Season | undefined,
  roadMult: number,
  baseIntervalMs = CARAVAN_BASE_DUST_INTERVAL_MS,
): number {
  if (!Number.isFinite(baseIntervalMs) || baseIntervalMs <= 0) {
    return Number.POSITIVE_INFINITY;
  }
  if (Number.isFinite(roadMult) && roadMult >= PAVED_ROAD_MULTIPLIER_THRESHOLD) {
    return Number.POSITIVE_INFINITY;
  }
  if (season === Season.WINTER) {
    return Number.POSITIVE_INFINITY;
  }
  if (season === Season.SUMMER) {
    return Math.round(baseIntervalMs * 0.85);
  }
  if (season === Season.SPRING) {
    return Math.round(baseIntervalMs * 1.45);
  }
  return baseIntervalMs;
}

/**
 * Convenience profile builder for diagnostics and tests (not needed in per-cart hot loops).
 */
export function resolveCaravanEnvironmentProfile(
  season: Season | undefined,
  hour: number | undefined,
  roadMult: number,
  cargo?: CaravanCargoKind,
  returning = false,
): CaravanEnvironmentProfile {
  const isPaved = Number.isFinite(roadMult) && roadMult >= PAVED_ROAD_MULTIPLIER_THRESHOLD;
  const daylight = resolveCaravanDaylightWeight(hour);
  return {
    speedMultiplier: resolveCaravanSpeedMultiplier(season, hour, roadMult, cargo),
    dustAlpha: resolveCaravanDustAlpha(season, hour, roadMult, returning),
    dustIntervalMs: resolveCaravanDustIntervalMs(season, roadMult),
    isPaved,
    isNight: daylight < 0.5,
  };
}
