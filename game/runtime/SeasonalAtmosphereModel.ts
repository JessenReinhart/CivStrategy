import { Season } from '../../types';

export type SeasonalMoteMode = 'blossom' | 'pollen' | 'firefly' | 'leaf' | 'snow';

export interface SeasonalMoteProfile {
  readonly mode: SeasonalMoteMode;
  readonly tints: readonly number[];
  readonly emitIntervalMs: number;
  readonly maxActive: number;
  readonly fallSpeedMin: number;
  readonly fallSpeedMax: number;
  readonly driftSpeedMin: number;
  readonly driftSpeedMax: number;
  readonly swayAmplitude: number;
  readonly swayFrequency: number;
  readonly baseAlphaMin: number;
  readonly baseAlphaMax: number;
  readonly scaleXMin: number;
  readonly scaleXMax: number;
  readonly scaleYRatio: number;
  readonly lifespanMinMs: number;
  readonly lifespanMaxMs: number;
  readonly additive: boolean;
  readonly pulseSpeed: number;
}

export interface HearthCadence {
  readonly intervalMs: number;
  readonly alphaMult: number;
}

export const MAX_SEASONAL_MOTES = 36;

const NIGHT_START_HOUR = 19.0;
const NIGHT_END_HOUR = 6.0;

function normalizeHour(hour: number): number {
  return ((hour % 24) + 24) % 24;
}

const BLOSSOM_PROFILE: SeasonalMoteProfile = Object.freeze({
  mode: 'blossom',
  tints: Object.freeze([0xfce7f3, 0xfbcfe8, 0xfff7ed]),
  emitIntervalMs: 190,
  maxActive: 24,
  fallSpeedMin: 12,
  fallSpeedMax: 22,
  driftSpeedMin: 14,
  driftSpeedMax: 26,
  swayAmplitude: 18,
  swayFrequency: 0.0024,
  baseAlphaMin: 0.42,
  baseAlphaMax: 0.68,
  scaleXMin: 0.55,
  scaleXMax: 0.90,
  scaleYRatio: 0.58,
  lifespanMinMs: 4200,
  lifespanMaxMs: 6200,
  additive: false,
  pulseSpeed: 0,
});

const POLLEN_PROFILE: SeasonalMoteProfile = Object.freeze({
  mode: 'pollen',
  tints: Object.freeze([0xfef9c3, 0xfde68a, 0xfffbeb]),
  emitIntervalMs: 240,
  maxActive: 18,
  fallSpeedMin: -6,
  fallSpeedMax: 5,
  driftSpeedMin: 6,
  driftSpeedMax: 14,
  swayAmplitude: 10,
  swayFrequency: 0.0016,
  baseAlphaMin: 0.24,
  baseAlphaMax: 0.44,
  scaleXMin: 0.36,
  scaleXMax: 0.58,
  scaleYRatio: 1.0,
  lifespanMinMs: 3600,
  lifespanMaxMs: 5400,
  additive: false,
  pulseSpeed: 0,
});

const FIREFLY_PROFILE: SeasonalMoteProfile = Object.freeze({
  mode: 'firefly',
  tints: Object.freeze([0xffe066, 0xd9f99d, 0xfacc15]),
  emitIntervalMs: 210,
  maxActive: 22,
  fallSpeedMin: -10,
  fallSpeedMax: 4,
  driftSpeedMin: -8,
  driftSpeedMax: 8,
  swayAmplitude: 16,
  swayFrequency: 0.0028,
  baseAlphaMin: 0.55,
  baseAlphaMax: 0.88,
  scaleXMin: 0.42,
  scaleXMax: 0.72,
  scaleYRatio: 1.0,
  lifespanMinMs: 3200,
  lifespanMaxMs: 5200,
  additive: true,
  pulseSpeed: 0.009,
});

const LEAF_PROFILE: SeasonalMoteProfile = Object.freeze({
  mode: 'leaf',
  tints: Object.freeze([0xd97706, 0xb45309, 0xea580c, 0xf59e0b]),
  emitIntervalMs: 150,
  maxActive: 28,
  fallSpeedMin: 18,
  fallSpeedMax: 32,
  driftSpeedMin: 22,
  driftSpeedMax: 38,
  swayAmplitude: 24,
  swayFrequency: 0.0030,
  baseAlphaMin: 0.48,
  baseAlphaMax: 0.74,
  scaleXMin: 0.65,
  scaleXMax: 1.05,
  scaleYRatio: 0.52,
  lifespanMinMs: 3800,
  lifespanMaxMs: 5600,
  additive: false,
  pulseSpeed: 0,
});

const SNOW_PROFILE: SeasonalMoteProfile = Object.freeze({
  mode: 'snow',
  tints: Object.freeze([0xf8fafc, 0xe2e8f0, 0xdbeafe]),
  emitIntervalMs: 110,
  maxActive: MAX_SEASONAL_MOTES,
  fallSpeedMin: 22,
  fallSpeedMax: 38,
  driftSpeedMin: 16,
  driftSpeedMax: 32,
  swayAmplitude: 14,
  swayFrequency: 0.0022,
  baseAlphaMin: 0.44,
  baseAlphaMax: 0.76,
  scaleXMin: 0.40,
  scaleXMax: 0.78,
  scaleYRatio: 1.0,
  lifespanMinMs: 4200,
  lifespanMaxMs: 6500,
  additive: false,
  pulseSpeed: 0,
});

/**
 * Returns a pre-allocated, frozen ambient weather mote profile for the active season
 * and time of day (zero per-frame allocations).
 * Summer transitions from warm sunlit pollen by day to gentle glowing fireflies at dusk/night.
 */
export function resolveSeasonalMoteProfile(
  season: Season,
  hour?: number,
): SeasonalMoteProfile {
  switch (season) {
    case Season.WINTER:
      return SNOW_PROFILE;
    case Season.AUTUMN:
      return LEAF_PROFILE;
    case Season.SUMMER: {
      if (typeof hour === 'number' && Number.isFinite(hour)) {
        const h = normalizeHour(hour);
        if (h < NIGHT_END_HOUR || h >= NIGHT_START_HOUR) {
          return FIREFLY_PROFILE;
        }
      }
      return POLLEN_PROFILE;
    }
    case Season.SPRING:
    default:
      return BLOSSOM_PROFILE;
  }
}

/**
 * Computes seasonal + diurnal hearth chimney smoke cadence.
 * Preserves exact baseline seasonal cadence when `hour` is omitted; when diurnal hour
 * is available, village hearths stoke warmer at dusk/night and ease slightly at midday
 * during non-Winter seasons.
 */
export function resolveDiurnalHearthCadence(
  season: Season,
  hour?: number,
): HearthCadence {
  let baseIntervalMs: number;
  let baseAlphaMult: number;

  switch (season) {
    case Season.WINTER:
      baseIntervalMs = 170;
      baseAlphaMult = 1.25;
      break;
    case Season.AUTUMN:
      baseIntervalMs = 220;
      baseAlphaMult = 1.10;
      break;
    case Season.SUMMER:
      baseIntervalMs = 360;
      baseAlphaMult = 0.78;
      break;
    case Season.SPRING:
    default:
      baseIntervalMs = 270;
      baseAlphaMult = 1.00;
      break;
  }

  if (typeof hour !== 'number' || !Number.isFinite(hour)) {
    return { intervalMs: baseIntervalMs, alphaMult: baseAlphaMult };
  }

  const h = normalizeHour(hour);
  const isEveningOrNight = h >= 18.5 || h < 6.5;
  const isMidday = h >= 10.0 && h <= 16.0;

  if (isEveningOrNight) {
    return {
      intervalMs: Math.round(baseIntervalMs * 0.82),
      alphaMult: Number((baseAlphaMult * 1.15).toFixed(3)),
    };
  }

  if (isMidday && season !== Season.WINTER) {
    return {
      intervalMs: Math.round(baseIntervalMs * 1.12),
      alphaMult: Number((baseAlphaMult * 0.90).toFixed(3)),
    };
  }

  return { intervalMs: baseIntervalMs, alphaMult: baseAlphaMult };
}
