import { Season } from '../../types';
import type { DistrictArchetype } from './EmergentDistrictModel';

export type DistrictDefenseTier = 'military' | 'civic' | 'urban';

export interface DistrictDefenseAuraStyle {
  readonly tier: DistrictDefenseTier;
  readonly strokeColor: number;
  readonly accentColor: number;
  readonly fillColor: number;
  readonly fillAlpha: number;
  readonly strokeAlpha: number;
  readonly lineWidth: number;
  readonly radiusX: number;
  readonly radiusY: number;
  readonly showBastionTicks: boolean;
  readonly pulseAmplitude: number;
}

export interface RoadMarchCueStyle {
  readonly chevronColor: number;
  readonly chevronAlpha: number;
  readonly lineWidth: number;
  readonly wingLength: number;
  readonly trailOffset: number;
  readonly pulseAmplitude: number;
}

/** Minimum camera zoom for rendering world-space urban warfare ground cues. */
export const URBAN_TACTICAL_MIN_ZOOM = 0.45;
/** World-view padding (px) for camera frustum culling of ground cues. */
export const URBAN_TACTICAL_VIEW_PADDING = 64;
/** Hard cap on rendered urban warfare cues per frame to protect 60 FPS battles. */
export const MAX_URBAN_TACTICAL_CUES = 96;
/** Road tier threshold matching RoadTier.PAVED_ROAD without circular imports. */
export const PAVED_ROAD_CUE_TIER = 3;

const MILITARY_CALM_STYLE: DistrictDefenseAuraStyle = Object.freeze({
  tier: 'military',
  strokeColor: 0xf59e0b,
  accentColor: 0xfde68a,
  fillColor: 0xf59e0b,
  fillAlpha: 0.08,
  strokeAlpha: 0.56,
  lineWidth: 1.75,
  radiusX: 16,
  radiusY: 9.5,
  showBastionTicks: true,
  pulseAmplitude: 0.08,
});

const MILITARY_COMBAT_STYLE: DistrictDefenseAuraStyle = Object.freeze({
  tier: 'military',
  strokeColor: 0xfbbf24,
  accentColor: 0xfef3c7,
  fillColor: 0xf59e0b,
  fillAlpha: 0.14,
  strokeAlpha: 0.84,
  lineWidth: 2.25,
  radiusX: 17,
  radiusY: 10,
  showBastionTicks: true,
  pulseAmplitude: 0.14,
});

const CIVIC_CALM_STYLE: DistrictDefenseAuraStyle = Object.freeze({
  tier: 'civic',
  strokeColor: 0x38bdf8,
  accentColor: 0xbae6fd,
  fillColor: 0x38bdf8,
  fillAlpha: 0.07,
  strokeAlpha: 0.50,
  lineWidth: 1.5,
  radiusX: 15,
  radiusY: 9,
  showBastionTicks: false,
  pulseAmplitude: 0.07,
});

const CIVIC_COMBAT_STYLE: DistrictDefenseAuraStyle = Object.freeze({
  tier: 'civic',
  strokeColor: 0x7dd3fc,
  accentColor: 0xe0f2fe,
  fillColor: 0x38bdf8,
  fillAlpha: 0.13,
  strokeAlpha: 0.78,
  lineWidth: 2.0,
  radiusX: 16,
  radiusY: 9.5,
  showBastionTicks: false,
  pulseAmplitude: 0.13,
});

const URBAN_CALM_STYLE: DistrictDefenseAuraStyle = Object.freeze({
  tier: 'urban',
  strokeColor: 0xd97706,
  accentColor: 0xfcd34d,
  fillColor: 0xd97706,
  fillAlpha: 0.06,
  strokeAlpha: 0.44,
  lineWidth: 1.4,
  radiusX: 14.5,
  radiusY: 8.5,
  showBastionTicks: false,
  pulseAmplitude: 0.06,
});

const URBAN_COMBAT_STYLE: DistrictDefenseAuraStyle = Object.freeze({
  tier: 'urban',
  strokeColor: 0xf59e0b,
  accentColor: 0xfde68a,
  fillColor: 0xd97706,
  fillAlpha: 0.11,
  strokeAlpha: 0.72,
  lineWidth: 1.85,
  radiusX: 15.5,
  radiusY: 9,
  showBastionTicks: false,
  pulseAmplitude: 0.12,
});

const PAVED_MARCH_STYLE: RoadMarchCueStyle = Object.freeze({
  chevronColor: 0xfbbf24,
  chevronAlpha: 0.62,
  lineWidth: 1.75,
  wingLength: 6,
  trailOffset: 10,
  pulseAmplitude: 0.14,
});

const PAVED_MARCH_WEATHER_STYLE: RoadMarchCueStyle = Object.freeze({
  chevronColor: 0xfde68a,
  chevronAlpha: 0.76,
  lineWidth: 2.0,
  wingLength: 7,
  trailOffset: 10.5,
  pulseAmplitude: 0.18,
});

/**
 * Resolves the pre-allocated, zero-allocation world-space bastion aura style
 * for a player military unit benefiting from a friendly intact district.
 */
export function resolveDistrictDefenseAuraStyle(
  owner: number,
  defenseBonus: number,
  archetype: DistrictArchetype | null | undefined,
  inCombat: boolean,
): DistrictDefenseAuraStyle | null {
  if (owner !== 0 || !Number.isFinite(defenseBonus) || defenseBonus <= 0) {
    return null;
  }

  if (archetype === 'military' || defenseBonus >= 0.19) {
    return inCombat ? MILITARY_COMBAT_STYLE : MILITARY_CALM_STYLE;
  }

  if (archetype === 'civic' || defenseBonus >= 0.14) {
    return inCombat ? CIVIC_COMBAT_STYLE : CIVIC_CALM_STYLE;
  }

  return inCombat ? URBAN_COMBAT_STYLE : URBAN_CALM_STYLE;
}

/**
 * Resolves the pre-allocated world-space paved-road march pace chevron style
 * for an actively moving player military unit on a paved Roman road corridor.
 */
export function resolveRoadMarchCueStyle(
  owner: number,
  roadTier: number,
  isMoving: boolean,
  season?: Season,
): RoadMarchCueStyle | null {
  if (owner !== 0 || !isMoving || !Number.isFinite(roadTier) || roadTier < PAVED_ROAD_CUE_TIER) {
    return null;
  }
  if (season === Season.WINTER || season === Season.SPRING) {
    return PAVED_MARCH_WEATHER_STYLE;
  }
  return PAVED_MARCH_STYLE;
}

/**
 * Evaluates a bounded deterministic pulse alpha in `[0, 1]` without allocations.
 */
export function computeUrbanCuePulseAlpha(
  baseAlpha: number,
  pulseAmplitude: number,
  timeMs: number,
  phaseSeed: number,
): number {
  const safeBase = Number.isFinite(baseAlpha) ? baseAlpha : 0;
  const safeAmp = Number.isFinite(pulseAmplitude) ? pulseAmplitude : 0;
  const safeTime = Number.isFinite(timeMs) ? timeMs : 0;
  const safeSeed = Number.isFinite(phaseSeed) ? phaseSeed : 0;
  const wave = Math.sin(safeTime * 0.005 + safeSeed * 0.37);
  return Math.max(0, Math.min(1, safeBase + wave * safeAmp));
}
