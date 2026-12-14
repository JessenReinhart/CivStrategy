import { BuildingType, Season } from '../../types';
import type { DistrictArchetype } from './EmergentDistrictModel';

export type DistrictDefenseTier = 'military' | 'civic' | 'urban';
export type ReconstructionPaceTier = 'accelerated' | 'standard' | 'slowed';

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

export interface TownBellBeaconStyle {
  readonly ringColor: number;
  readonly waveColor: number;
  readonly fillColor: number;
  readonly fillAlpha: number;
  readonly baseStrokeAlpha: number;
  readonly waveMaxAlpha: number;
  readonly lineWidth: number;
  readonly radiusX: number;
  readonly radiusY: number;
  readonly waveExpansion: number;
}

export interface ReconstructionOverlayStyle {
  readonly tier: ReconstructionPaceTier;
  readonly ringColor: number;
  readonly barFillColor: number;
  readonly barTrackColor: number;
  readonly fillColor: number;
  readonly fillAlpha: number;
  readonly strokeAlpha: number;
  readonly lineWidth: number;
  readonly pulseAmplitude: number;
  readonly showDoubleRing: boolean;
}

/** Minimum camera zoom for rendering world-space urban warfare ground cues. */
export const URBAN_TACTICAL_MIN_ZOOM = 0.45;
/** World-view padding (px) for camera frustum culling of ground cues. */
export const URBAN_TACTICAL_VIEW_PADDING = 64;
/** Hard cap on rendered urban warfare unit cues per frame to protect 60 FPS battles. */
export const MAX_URBAN_TACTICAL_CUES = 96;
/** Hard cap on rendered civic building cues (Town Bell + reconstruction) per frame. */
export const MAX_CIVIC_BUILDING_CUES = 32;
/** Road tier threshold matching RoadTier.PAVED_ROAD without circular imports. */
export const PAVED_ROAD_CUE_TIER = 3;
/** Expansion period (ms) for Town Bell civic alarm ground waves. */
export const TOWN_BELL_WAVE_PERIOD_MS = 1800;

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

const TOWN_CENTER_BELL_STYLE: TownBellBeaconStyle = Object.freeze({
  ringColor: 0xf59e0b,
  waveColor: 0xf87171,
  fillColor: 0xef4444,
  fillAlpha: 0.09,
  baseStrokeAlpha: 0.72,
  waveMaxAlpha: 0.65,
  lineWidth: 2.2,
  radiusX: 52,
  radiusY: 30,
  waveExpansion: 28,
});

const CASTLE_BELL_STYLE: TownBellBeaconStyle = Object.freeze({
  ringColor: 0xfbbf24,
  waveColor: 0xef4444,
  fillColor: 0xdc2626,
  fillAlpha: 0.10,
  baseStrokeAlpha: 0.78,
  waveMaxAlpha: 0.70,
  lineWidth: 2.4,
  radiusX: 60,
  radiusY: 35,
  waveExpansion: 32,
});

const RECONSTRUCTION_ACCELERATED_STYLE: ReconstructionOverlayStyle = Object.freeze({
  tier: 'accelerated',
  ringColor: 0x34d399,
  barFillColor: 0x6ee7b7,
  barTrackColor: 0x064e3b,
  fillColor: 0x10b981,
  fillAlpha: 0.08,
  strokeAlpha: 0.76,
  lineWidth: 2.0,
  pulseAmplitude: 0.14,
  showDoubleRing: true,
});

const RECONSTRUCTION_STANDARD_STYLE: ReconstructionOverlayStyle = Object.freeze({
  tier: 'standard',
  ringColor: 0x38bdf8,
  barFillColor: 0x7dd3fc,
  barTrackColor: 0x0c4a6e,
  fillColor: 0x0ea5e9,
  fillAlpha: 0.07,
  strokeAlpha: 0.66,
  lineWidth: 1.75,
  pulseAmplitude: 0.10,
  showDoubleRing: false,
});

const RECONSTRUCTION_SLOWED_STYLE: ReconstructionOverlayStyle = Object.freeze({
  tier: 'slowed',
  ringColor: 0xf87171,
  barFillColor: 0xfca5a5,
  barTrackColor: 0x7f1d1d,
  fillColor: 0xef4444,
  fillAlpha: 0.09,
  strokeAlpha: 0.78,
  lineWidth: 2.0,
  pulseAmplitude: 0.16,
  showDoubleRing: false,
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
 * Resolves the pre-allocated world-space Town Bell civic alarm beacon style
 * for a player stronghold (Town Center or Castle) while the alarm is active.
 */
export function resolveTownBellBeaconStyle(
  owner: number,
  buildingType: BuildingType | string | undefined,
  townBellActive: boolean,
): TownBellBeaconStyle | null {
  if (owner !== 0 || !townBellActive) {
    return null;
  }
  if (buildingType === BuildingType.TOWN_CENTER) {
    return TOWN_CENTER_BELL_STYLE;
  }
  if (buildingType === BuildingType.CASTLE) {
    return CASTLE_BELL_STYLE;
  }
  return null;
}

/**
 * Resolves the pre-allocated world-space urban reconstruction overlay style
 * for an actively repairing, damaged player building.
 */
export function resolveReconstructionOverlayStyle(
  owner: number,
  isRepairing: boolean,
  hp: number,
  maxHp: number,
  pace?: { readonly isAccelerated?: boolean; readonly isSlowed?: boolean } | null,
): ReconstructionOverlayStyle | null {
  if (
    owner !== 0 ||
    !isRepairing ||
    !Number.isFinite(hp) ||
    !Number.isFinite(maxHp) ||
    maxHp <= 0 ||
    hp >= maxHp
  ) {
    return null;
  }
  if (pace?.isSlowed) {
    return RECONSTRUCTION_SLOWED_STYLE;
  }
  if (pace?.isAccelerated) {
    return RECONSTRUCTION_ACCELERATED_STYLE;
  }
  return RECONSTRUCTION_STANDARD_STYLE;
}

/**
 * Computes a clamped `[0, 1]` repair completion ratio for a repairing building.
 */
export function computeReconstructionProgressRatio(hp: number, maxHp: number): number {
  if (!Number.isFinite(hp) || !Number.isFinite(maxHp) || maxHp <= 0) {
    return 0;
  }
  return Math.max(0, Math.min(1, hp / maxHp));
}

/**
 * Evaluates a deterministic expanding wave progress in `[0, 1)` for Town Bell beacons.
 */
export function computeTownBellWaveProgress(timeMs: number, phaseSeed: number): number {
  const safeTime = Number.isFinite(timeMs) ? timeMs : 0;
  const safeSeed = Number.isFinite(phaseSeed) ? phaseSeed : 0;
  const raw = (safeTime + safeSeed * 240) % TOWN_BELL_WAVE_PERIOD_MS;
  const normalized = raw < 0 ? raw + TOWN_BELL_WAVE_PERIOD_MS : raw;
  return normalized / TOWN_BELL_WAVE_PERIOD_MS;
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
