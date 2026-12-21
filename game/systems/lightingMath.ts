import { Season } from '../../types';

const clamp01 = (value: number): number =>
  (Number.isNaN(value) ? 0 : Math.min(1, Math.max(0, value)));
const finiteOr = (value: number, fallback: number): number =>
  (Number.isFinite(value) ? value : fallback);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export interface SeasonalLightingProfile {
  readonly onsetBias: number;
  readonly settlementAlphaMult: number;
  readonly brazierAlphaMult: number;
  readonly warmthColor: number;
  readonly warmthMix: number;
}

export interface ProsperityLightingProfile {
  readonly settlementAlphaMult: number;
  readonly brazierAlphaMult: number;
  readonly warmthColor: number;
  readonly warmthMix: number;
}

export const NEUTRAL_SEASONAL_LIGHTING_PROFILE: SeasonalLightingProfile = Object.freeze({
  onsetBias: 0,
  settlementAlphaMult: 1.0,
  brazierAlphaMult: 1.0,
  warmthColor: 0xffffff,
  warmthMix: 0,
});

export const NEUTRAL_PROSPERITY_LIGHTING_PROFILE: ProsperityLightingProfile = Object.freeze({
  settlementAlphaMult: 1.0,
  brazierAlphaMult: 1.0,
  warmthColor: 0xffffff,
  warmthMix: 0,
});

const WINTER_LIGHTING_PROFILE: SeasonalLightingProfile = Object.freeze({
  onsetBias: 0.03,
  settlementAlphaMult: 1.20,
  brazierAlphaMult: 1.18,
  warmthColor: 0xffa84c,
  warmthMix: 0.28,
});

const AUTUMN_LIGHTING_PROFILE: SeasonalLightingProfile = Object.freeze({
  onsetBias: 0.015,
  settlementAlphaMult: 1.10,
  brazierAlphaMult: 1.08,
  warmthColor: 0xffb347,
  warmthMix: 0.16,
});

const SUMMER_LIGHTING_PROFILE: SeasonalLightingProfile = Object.freeze({
  onsetBias: -0.015,
  settlementAlphaMult: 0.92,
  brazierAlphaMult: 0.94,
  warmthColor: 0xffe4a8,
  warmthMix: 0.10,
});

interface LightColorKeyframe {
  readonly hour: number;
  readonly color: number;
}

export interface SunlightStyle {
  readonly color: number;
  readonly directionalAlpha: number;
  readonly shadeAlpha: number;
}

const SUNLIGHT_COLORS: readonly LightColorKeyframe[] = [
  { hour: 6, color: 0xff843d },
  { hour: 8.5, color: 0xffb13f },
  { hour: 12, color: 0xffe0a0 },
  { hour: 15.5, color: 0xffb94f },
  { hour: 18, color: 0xff7438 },
];

function lerpColor(a: number, b: number, t: number): number {
  const safeA = Number.isFinite(a) ? (Math.trunc(a) & 0xffffff) : 0;
  const safeB = Number.isFinite(b) ? (Math.trunc(b) & 0xffffff) : 0;
  const safeT = clamp01(t);
  const ar = (safeA >> 16) & 0xff;
  const ag = (safeA >> 8) & 0xff;
  const ab = safeA & 0xff;
  const br = (safeB >> 16) & 0xff;
  const bg = (safeB >> 8) & 0xff;
  const bb = safeB & 0xff;

  const red = Math.round(lerp(ar, br, safeT));
  const green = Math.round(lerp(ag, bg, safeT));
  const blue = Math.round(lerp(ab, bb, safeT));
  return (red << 16) | (green << 8) | blue;
}

/**
 * Seasonal modulation for settlement night illumination, road braziers, and hearth
 * color temperature. Returns exact neutral singleton when omitted or in Spring.
 */
export function resolveSeasonalLightingProfile(season?: Season): SeasonalLightingProfile {
  switch (season) {
    case Season.WINTER:
      return WINTER_LIGHTING_PROFILE;
    case Season.AUTUMN:
      return AUTUMN_LIGHTING_PROFILE;
    case Season.SUMMER:
      return SUMMER_LIGHTING_PROFILE;
    case Season.SPRING:
    default:
      return NEUTRAL_SEASONAL_LIGHTING_PROFILE;
  }
}

/**
 * Translates settlement happiness (0-100) into night illumination radiance and
 * festive vs. subdued color temperature. Returns exact neutral singleton when
 * omitted, non-finite, or within the neutral band (`45..74`).
 */
export function resolveProsperityLightingProfile(happiness?: number): ProsperityLightingProfile {
  if (typeof happiness !== 'number' || !Number.isFinite(happiness)) {
    return NEUTRAL_PROSPERITY_LIGHTING_PROFILE;
  }
  const h = Math.min(100, Math.max(0, happiness));
  if (h >= 45 && h < 75) {
    return NEUTRAL_PROSPERITY_LIGHTING_PROFILE;
  }
  if (h >= 75) {
    const t = (h - 75) / 25;
    return {
      settlementAlphaMult: 1 + t * 0.20,
      brazierAlphaMult: 1 + t * 0.18,
      warmthColor: 0xffd275,
      warmthMix: t * 0.18,
    };
  }
  const t = (45 - h) / 45;
  return {
    settlementAlphaMult: 1 - t * 0.32,
    brazierAlphaMult: 1 - t * 0.28,
    warmthColor: 0xc2b8a3,
    warmthMix: t * 0.22,
  };
}

/**
 * Blends a base settlement or road-brazier RGB tint with seasonal hearth warmth
 * and prosperity tone. Returns `baseTint` unchanged when both profiles are neutral.
 */
export function tintSettlementLightColor(
  baseTint: number,
  season?: Season,
  happiness?: number,
): number {
  const seasonal = resolveSeasonalLightingProfile(season);
  const prosperity = resolveProsperityLightingProfile(happiness);
  let tint = Number.isFinite(baseTint) ? (Math.trunc(baseTint) & 0xffffff) : 0xffffff;
  if (seasonal.warmthMix > 0) {
    tint = lerpColor(tint, seasonal.warmthColor, seasonal.warmthMix);
  }
  if (prosperity.warmthMix > 0) {
    tint = lerpColor(tint, prosperity.warmthColor, prosperity.warmthMix);
  }
  return tint;
}

function sunlightColorForHour(hour: number): number {
  const safeHour = finiteOr(hour, 12);
  if (safeHour <= SUNLIGHT_COLORS[0].hour) return SUNLIGHT_COLORS[0].color;

  for (let index = 0; index < SUNLIGHT_COLORS.length - 1; index++) {
    const current = SUNLIGHT_COLORS[index];
    const next = SUNLIGHT_COLORS[index + 1];
    if (safeHour < current.hour || safeHour > next.hour) continue;

    const span = next.hour - current.hour || 1;
    return lerpColor(current.color, next.color, clamp01((safeHour - current.hour) / span));
  }

  return SUNLIGHT_COLORS[SUNLIGHT_COLORS.length - 1].color;
}

/**
 * Art-directed sunlight for broad world-space light shafts. Because the bright
 * mask covers only part of the viewport, it can be much more visible than the
 * previous edge wash without lifting the average exposure of the entire scene.
 */
export function calculateSunlightStyle(
  hour: number,
  sunIntensity: number,
  sunElevation: number,
): SunlightStyle {
  const intensity = clamp01(sunIntensity);
  const elevation = clamp01(sunElevation);
  if (intensity <= 0.001) {
    return {
      color: sunlightColorForHour(hour),
      directionalAlpha: 0,
      shadeAlpha: 0,
    };
  }

  const horizonWarmth = 1 - elevation;
  return {
    color: sunlightColorForHour(hour),
    directionalAlpha: clamp01(intensity * (0.08 + horizonWarmth * 0.16)),
    shadeAlpha: Math.min(0.62, intensity * (0.32 + horizonWarmth * 0.95)),
  };
}

/**
 * Local emissives should barely register at noon but become scene-defining once
 * the ambient pass moves into dusk/night values.
 */
export function calculateLocalLightAlpha(
  sunIntensity: number,
  ambientAlpha: number,
): number {
  const darkness = clamp01((ambientAlpha - 0.14) / 0.42);
  const solarSuppression = 1 - clamp01(sunIntensity) * 0.35;
  return clamp01((0.025 + darkness * 0.34) * solarSuppression);
}

/**
 * Settlement window and lantern glow stays completely off during bright daytime
 * (O(1) daytime skip) and smoothly illuminates inhabited towns as dusk settles,
 * modulated by active season and settlement prosperity.
 */
export function calculateSettlementLightAlpha(
  sunIntensity: number,
  ambientAlpha: number,
  season?: Season,
  happiness?: number,
): number {
  const seasonal = resolveSeasonalLightingProfile(season);
  const prosperity = resolveProsperityLightingProfile(happiness);
  const darkness = clamp01((ambientAlpha - (0.16 - seasonal.onsetBias)) / 0.38);
  if (darkness <= 0.001) return 0;
  const solarSuppression = 1 - clamp01(sunIntensity) * 0.45;
  return clamp01(
    darkness * 0.38 * solarSuppression * seasonal.settlementAlphaMult * prosperity.settlementAlphaMult,
  );
}

export interface TorchFlickerState {
  readonly scale: number;
  readonly alpha: number;
  readonly tint: number;
}

/**
 * Multi-harmonic hearth/bonfire flicker model for warm night settlement glow.
 * Combines primary flame oscillation, secondary wind draft, and subtle ember-to-gold
 * color temperature shift so multiple bonfires breathe organically out of phase.
 */
export function calculateTorchFlicker(timeMs: number, seed: number): TorchFlickerState {
  const safeTime = finiteOr(timeMs, 0);
  const safeSeed = finiteOr(seed, 0);
  const phase = safeTime * 0.012 + safeSeed;
  const scale = 1
    + Math.sin(phase) * 0.035
    + Math.sin(safeTime * 0.029 + safeSeed * 1.7) * 0.018;
  const alpha = 0.92 + Math.sin(safeTime * 0.021 + safeSeed) * 0.08;
  const warmthT = clamp01(0.5 + 0.5 * Math.sin(safeTime * 0.017 + safeSeed * 1.3));
  const tint = lerpColor(0xff8c3b, 0xffb866, warmthT);
  return { scale, alpha, tint };
}

export interface LanternGlowState {
  readonly scale: number;
  readonly alpha: number;
}

/**
 * Calm, organic breathing modulation for inhabited settlement lanterns and hearth windows.
 * Uses slower harmonics and smaller amplitude than open bonfires so dense towns shimmer
 * warmly at dusk without strobing.
 */
export function calculateLanternGlow(
  timeMs: number,
  seed: number,
  flickerAmplitude = 0.35,
): LanternGlowState {
  const safeTime = finiteOr(timeMs, 0);
  const safeSeed = finiteOr(seed, 0);
  const amp = clamp01(flickerAmplitude);
  const slowWave = Math.sin(safeTime * 0.0035 + safeSeed);
  const draftWave = Math.sin(safeTime * 0.0085 + safeSeed * 1.61);
  const scale = 1 + (slowWave * 0.022 + draftWave * 0.012) * amp;
  const alpha = 1 - 0.06 * amp + (slowWave * 0.04 + draftWave * 0.02) * amp;
  return { scale, alpha: clamp01(alpha) };
}

export interface WaterSpecularShimmer {
  readonly shimmerAlpha: number;
  readonly shimmerColor: number;
  readonly crestPulse: number;
}

/**
 * Coastal shoreline & water surface specular shimmer across the day-night cycle.
 * Low solar elevation warms the water glint toward amber gold, midday shifts toward
 * crisp aqua-white highlights, and night settles into a subtle moonlit silver pulse.
 */
export function calculateWaterSpecularShimmer(
  hour: number,
  sunIntensity: number,
  sunElevation: number,
  timeMs = 0,
): WaterSpecularShimmer {
  const safeTime = finiteOr(timeMs, 0);
  const intensity = clamp01(sunIntensity);
  const elevation = clamp01(sunElevation);
  const crestPulse = clamp01(
    0.5 + 0.35 * Math.sin(safeTime * 0.0032) + 0.15 * Math.cos(safeTime * 0.0051 + 0.8),
  );

  if (intensity <= 0.001) {
    return {
      shimmerAlpha: Math.round((0.025 + crestPulse * 0.02) * 10000) / 10000,
      shimmerColor: 0x7aa8d6,
      crestPulse,
    };
  }

  const horizonWarmth = 1 - elevation;
  const baseSolarColor = sunlightColorForHour(hour);
  const shimmerColor = lerpColor(0xd8f6ff, baseSolarColor, clamp01(horizonWarmth * 0.85));
  const baseAlpha = intensity * (0.06 + horizonWarmth * 0.09);
  const shimmerAlpha = clamp01(baseAlpha * (0.82 + crestPulse * 0.36));

  return {
    shimmerAlpha,
    shimmerColor,
    crestPulse,
  };
}

/**
 * Burning / raided building firelight intensity across dusk and night.
 * Returns 0 for healthy buildings (> 50% HP), destroyed buildings (<= 0 HP),
 * or bright midday (ambientAlpha <= 0.10), then scales smoothly with both
 * ambient darkness and damage severity.
 */
export function calculateRaidFirelightAlpha(
  sunIntensity: number,
  ambientAlpha: number,
  hpRatio: number,
): number {
  if (!Number.isFinite(hpRatio) || hpRatio <= 0 || hpRatio > 0.5) return 0;
  const darkness = clamp01((ambientAlpha - 0.10) / 0.44);
  if (darkness <= 0.001) return 0;
  const damageSeverity = clamp01((0.5 - hpRatio) / 0.5);
  const severityBoost = 0.55 + damageSeverity * 0.45;
  const solarSuppression = 1 - clamp01(sunIntensity) * 0.40;
  return clamp01(darkness * 0.46 * severityBoost * solarSuppression);
}

/**
 * Urgent multi-harmonic flame flicker for burning / raided structures.
 * Shifts between deep crimson-orange and fiery amber; critical damage
 * widens the pulse so raided districts read immediately in the dark.
 */
export function calculateRaidFireFlicker(
  timeMs: number,
  seed: number,
  critical: boolean,
): TorchFlickerState {
  const safeTime = finiteOr(timeMs, 0);
  const safeSeed = finiteOr(seed, 0);
  const amp = critical ? 1.0 : 0.72;
  const fastWave = Math.sin(safeTime * 0.019 + safeSeed);
  const gustWave = Math.sin(safeTime * 0.041 + safeSeed * 1.9);
  const scale = 1 + (fastWave * 0.055 + gustWave * 0.028) * amp;
  const alpha = clamp01(0.88 + (fastWave * 0.08 + gustWave * 0.04) * amp);
  const heatT = clamp01(0.5 + 0.5 * Math.sin(safeTime * 0.027 + safeSeed * 1.4));
  const tint = critical
    ? lerpColor(0xff471a, 0xff8b3d, heatT)
    : lerpColor(0xff6b26, 0xffa64d, heatT);
  return { scale, alpha, tint };
}

export interface RoadBrazierCandidate {
  readonly wx: number;
  readonly wy: number;
  readonly isoX: number;
  readonly isoY: number;
  readonly underAttack?: boolean;
}

/**
 * Paved-road street brazier glow stays completely off during bright daytime
 * (O(1) daytime skip) and warms stone avenues at dusk/night, modulated by season
 * and prosperity. When a district is under attack, street braziers dim sharply
 * so crimson raid firelight dominates.
 */
export function calculateRoadBrazierAlpha(
  sunIntensity: number,
  ambientAlpha: number,
  underAttack = false,
  season?: Season,
  happiness?: number,
): number {
  const seasonal = resolveSeasonalLightingProfile(season);
  const prosperity = resolveProsperityLightingProfile(happiness);
  const darkness = clamp01((ambientAlpha - (0.16 - seasonal.onsetBias)) / 0.38);
  if (darkness <= 0.001) return 0;
  const solarSuppression = 1 - clamp01(sunIntensity) * 0.45;
  const base = clamp01(
    darkness * 0.30 * solarSuppression * seasonal.brazierAlphaMult * prosperity.brazierAlphaMult,
  );
  return underAttack ? base * 0.25 : base;
}

/**
 * Moving logistics caravan lantern glow stays off in bright daylight and casts
 * a warm amber pool along supply routes at dusk and night.
 */
export function calculateCaravanLanternAlpha(
  sunIntensity: number,
  ambientAlpha: number,
): number {
  const darkness = clamp01((ambientAlpha - 0.16) / 0.38);
  if (darkness <= 0.001) return 0;
  const solarSuppression = 1 - clamp01(sunIntensity) * 0.45;
  return clamp01(darkness * 0.34 * solarSuppression);
}

/**
 * Deterministically picks evenly spaced paved-road brazier positions from raw
 * road-cell candidates so dense paved plazas glow cohesively without stacking
 * overlapping additive halos on every 48px cell.
 */
export function selectSpacedRoadBrazierCells<T extends RoadBrazierCandidate>(
  candidates: ReadonlyArray<T>,
  minSpacingPx = 136,
  maxCount = 24,
): T[] {
  if (!Array.isArray(candidates) || candidates.length === 0 || !Number.isFinite(maxCount)) return [];
  const safeMaxCount = Math.floor(maxCount);
  if (safeMaxCount <= 0) return [];

  const sorted = candidates
    .filter(
      (candidate) =>
        candidate != null
        && Number.isFinite(candidate.wx)
        && Number.isFinite(candidate.wy)
        && Number.isFinite(candidate.isoX)
        && Number.isFinite(candidate.isoY),
    )
    .sort((a, b) => a.wx - b.wx || a.wy - b.wy);
  const safeSpacing = Number.isFinite(minSpacingPx) ? Math.max(0, minSpacingPx) : 136;
  const minDistSq = safeSpacing * safeSpacing;
  const selected: T[] = [];

  for (let i = 0; i < sorted.length && selected.length < safeMaxCount; i++) {
    const candidate = sorted[i];
    let tooClose = false;

    for (let j = 0; j < selected.length; j++) {
      const dx = candidate.wx - selected[j].wx;
      const dy = candidate.wy - selected[j].wy;
      if (dx * dx + dy * dy < minDistSq) {
        tooClose = true;
        break;
      }
    }

    if (!tooClose) {
      selected.push(candidate);
    }
  }

  return selected;
}
