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

export interface MutableHearthCadence {
  intervalMs: number;
  alphaMult: number;
}

export type ProsperityHearthTier = 'thriving' | 'neutral' | 'strained';

export interface ProsperityHearthProfile {
  readonly tier: ProsperityHearthTier;
  readonly intervalMult: number;
  readonly alphaMult: number;
  readonly scaleMult: number;
  readonly tintTarget: number;
  readonly tintMix: number;
}

export interface RaidHearthDampening {
  readonly active: boolean;
  readonly intervalMult: number;
  readonly alphaMult: number;
}

export const MAX_SEASONAL_MOTES = 36;

export const PROSPERITY_HEARTH_THRIVING_MIN = 75;
export const PROSPERITY_HEARTH_STRAINED_MAX = 45;

const NIGHT_START_HOUR = 19.0;
const NIGHT_END_HOUR = 6.0;

const DAWN_TINT_START = 5.5;
const DAWN_TINT_END = 8.0;
const EVENING_TINT_START = 18.5;
const EVENING_TINT_END = 21.5;

const WARM_HEARTH_TINT = 0xffd9a0;
const WARM_HEARTH_MIX = 0.24;
const NIGHT_SLATE_TINT = 0xb8c8de;
const NIGHT_SLATE_MIX = 0.22;

export const THRIVING_PROSPERITY_HEARTH_PROFILE: ProsperityHearthProfile = Object.freeze({
  tier: 'thriving',
  intervalMult: 0.85,
  alphaMult: 1.12,
  scaleMult: 1.12,
  tintTarget: 0xffe8c2,
  tintMix: 0.22,
});

export const NEUTRAL_PROSPERITY_HEARTH_PROFILE: ProsperityHearthProfile = Object.freeze({
  tier: 'neutral',
  intervalMult: 1.0,
  alphaMult: 1.0,
  scaleMult: 1.0,
  tintTarget: 0xffffff,
  tintMix: 0,
});

export const STRAINED_PROSPERITY_HEARTH_PROFILE: ProsperityHearthProfile = Object.freeze({
  tier: 'strained',
  intervalMult: 1.4,
  alphaMult: 0.72,
  scaleMult: 0.86,
  tintTarget: 0x9aa3ad,
  tintMix: 0.28,
});

export const NEUTRAL_RAID_HEARTH_DAMPENING: RaidHearthDampening = Object.freeze({
  active: false,
  intervalMult: 1.0,
  alphaMult: 1.0,
});

export const ACTIVE_RAID_HEARTH_DAMPENING: RaidHearthDampening = Object.freeze({
  active: true,
  intervalMult: 1.45,
  alphaMult: 0.65,
});

function normalizeHour(hour: number): number {
  return ((hour % 24) + 24) % 24;
}

function mixRgbColor(baseColor: number, targetColor: number, amount: number): number {
  if (amount <= 0) return baseColor & 0xffffff;
  const t = amount >= 1 ? 1 : amount;
  const invT = 1 - t;
  const r = Math.round(((baseColor >> 16) & 0xff) * invT + ((targetColor >> 16) & 0xff) * t);
  const g = Math.round(((baseColor >> 8) & 0xff) * invT + ((targetColor >> 8) & 0xff) * t);
  const b = Math.round((baseColor & 0xff) * invT + (targetColor & 0xff) * t);
  return ((r & 0xff) << 16) | ((g & 0xff) << 8) | (b & 0xff);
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
 * Returns a frozen zero-allocation prosperity hearth profile based on settlement
 * happiness. Preserves exact `1.0x` neutral invariance when `happiness` is omitted,
 * non-finite, or within the neutral band (`45..74`).
 */
export function resolveProsperityHearthProfile(
  happiness?: number,
): ProsperityHearthProfile {
  if (typeof happiness !== 'number' || !Number.isFinite(happiness)) {
    return NEUTRAL_PROSPERITY_HEARTH_PROFILE;
  }
  if (happiness >= PROSPERITY_HEARTH_THRIVING_MIN) {
    return THRIVING_PROSPERITY_HEARTH_PROFILE;
  }
  if (happiness < PROSPERITY_HEARTH_STRAINED_MAX) {
    return STRAINED_PROSPERITY_HEARTH_PROFILE;
  }
  return NEUTRAL_PROSPERITY_HEARTH_PROFILE;
}

/**
 * Returns a frozen zero-allocation hearth dampening multiplier when one or more
 * player districts are actively under attack (citizens shelter indoors while
 * burning-structure smoke takes visual priority).
 */
export function resolveRaidHearthDampening(
  underAttackDistrictCount?: number,
): RaidHearthDampening {
  if (
    typeof underAttackDistrictCount === 'number'
    && Number.isFinite(underAttackDistrictCount)
    && underAttackDistrictCount > 0
  ) {
    return ACTIVE_RAID_HEARTH_DAMPENING;
  }
  return NEUTRAL_RAID_HEARTH_DAMPENING;
}

/**
 * Tints settlement hearth smoke to reflect time of day (warm dawn/evening hearth
 * light vs. cool moonlit late-night wisps) and settlement prosperity (warm ivory-gold
 * when thriving vs. cool muted ash when strained). Returns `baseTint` unchanged
 * when both `hour` and `happiness` are omitted or neutral.
 */
export function tintHearthSmokeColor(
  baseTint: number,
  hour?: number,
  happiness?: number,
): number {
  let tinted = baseTint & 0xffffff;

  if (typeof hour === 'number' && Number.isFinite(hour)) {
    const h = normalizeHour(hour);
    const isWarmWindow =
      (h >= DAWN_TINT_START && h < DAWN_TINT_END)
      || (h >= EVENING_TINT_START && h < EVENING_TINT_END);
    const isDeepNight = h >= EVENING_TINT_END || h < DAWN_TINT_START;

    if (isWarmWindow) {
      tinted = mixRgbColor(tinted, WARM_HEARTH_TINT, WARM_HEARTH_MIX);
    } else if (isDeepNight) {
      tinted = mixRgbColor(tinted, NIGHT_SLATE_TINT, NIGHT_SLATE_MIX);
    }
  }

  const prosperity = resolveProsperityHearthProfile(happiness);
  if (prosperity.tintMix > 0) {
    tinted = mixRgbColor(tinted, prosperity.tintTarget, prosperity.tintMix);
  }

  return tinted;
}

/**
 * Computes seasonal + diurnal + prosperity + raid-aware hearth chimney smoke cadence.
 * Preserves exact baseline seasonal cadence when optional inputs are omitted or neutral;
 * when diurnal hour, happiness, or active district raids are present, hearths stoke
 * livelier in thriving evening towns and quiet down in strained or besieged districts.
 */
/**
 * Zero-allocation variant of `resolveDiurnalHearthCadence` that writes directly
 * into a caller-owned `out` object and avoids `.toFixed()` string allocations
 * on 60Hz hot paths.
 */
export function resolveDiurnalHearthCadenceInto(
  season: Season,
  hour: number | undefined,
  happiness: number | undefined,
  underAttackDistrictCount: number | undefined,
  out: MutableHearthCadence,
): MutableHearthCadence {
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

  let intervalMs = baseIntervalMs;
  let alphaMult = baseAlphaMult;

  if (typeof hour === 'number' && Number.isFinite(hour)) {
    const h = normalizeHour(hour);
    const isEveningOrNight = h >= 18.5 || h < 6.5;
    const isMidday = h >= 10.0 && h <= 16.0;

    if (isEveningOrNight) {
      intervalMs = Math.round(baseIntervalMs * 0.82);
      alphaMult = Math.round(baseAlphaMult * 1.15 * 1000) / 1000;
    } else if (isMidday && season !== Season.WINTER) {
      intervalMs = Math.round(baseIntervalMs * 1.12);
      alphaMult = Math.round(baseAlphaMult * 0.90 * 1000) / 1000;
    }
  }

  const prosperity = resolveProsperityHearthProfile(happiness);
  const raid = resolveRaidHearthDampening(underAttackDistrictCount);

  if (prosperity.tier !== 'neutral' || raid.active) {
    intervalMs = Math.round(intervalMs * prosperity.intervalMult * raid.intervalMult);
    alphaMult = Math.round(alphaMult * prosperity.alphaMult * raid.alphaMult * 1000) / 1000;
  }

  out.intervalMs = intervalMs;
  out.alphaMult = alphaMult;
  return out;
}

export function resolveDiurnalHearthCadence(
  season: Season,
  hour?: number,
  happiness?: number,
  underAttackDistrictCount?: number,
): HearthCadence {
  return resolveDiurnalHearthCadenceInto(
    season,
    hour,
    happiness,
    underAttackDistrictCount,
    { intervalMs: 270, alphaMult: 1.0 },
  );
}
