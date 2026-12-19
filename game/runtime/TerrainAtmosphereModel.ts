import { Season } from '../../types';

export interface TerrainRgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface TerrainVisualTintInput {
  readonly fromSeason: Season;
  readonly toSeason: Season;
  /** Blend factor from `fromSeason` (0) to `toSeason` (1). */
  readonly seasonBlend: number;
  /** Normalized day progress in [0, 1), where 0 = midnight, 0.25 = 06:00, 0.5 = noon, 0.75 = 18:00. */
  readonly normalizedDay: number;
}

/** Smooth transition duration when a season changes (ms of game time). */
export const TERRAIN_SEASON_TRANSITION_MS = 4000;

/** Minimum interval between diurnal terrain tint refreshes (ms of game time). */
export const TERRAIN_VISUAL_REFRESH_INTERVAL_MS = 250;

/**
 * Winter frozen-river crossing multiplier. Eases the standard 0.5 river penalty
 * to 0.78 when rivers crust over in winter, rewarding seasonal tactical timing.
 */
export const WINTER_RIVER_CROSSING_SPEED_MULT = 0.78;

/**
 * Gentle off-road winter snow/mud drag applied only when a unit is NOT on an
 * emergent road (`roadTier === 0`). Worn, dirt, and paved roads bypass it.
 */
export const WINTER_OFF_ROAD_SPEED_MULT = 0.92;

/**
 * Calibrated seasonal ground-albedo tints applied as an O(1) GPU sprite tint
 * on `_terrainTint`. Kept high-luminance so baked elevation shading, cliffs,
 * rivers, and emergent roads stay crisp and legible across all four seasons.
 */
export const SEASON_TERRAIN_TINTS: Readonly<Record<Season, TerrainRgb>> = {
  [Season.SPRING]: { r: 246, g: 253, b: 243 },
  [Season.SUMMER]: { r: 255, g: 248, b: 233 },
  [Season.AUTUMN]: { r: 243, g: 221, b: 194 },
  [Season.WINTER]: { r: 218, g: 231, b: 245 },
};

const clamp01 = (value: number): number => {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
};

const smoothstep01 = (t: number): number => {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
};

const clampByte = (value: number): number => {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value);
  return rounded <= 0 ? 0 : rounded >= 255 ? 255 : rounded;
};

/**
 * Computes a subtle diurnal ground multiplier from `normalizedDay` in [0, 1).
 *
 * Restrained by design because `DayNightSystem` already applies a full-screen
 * twilight/night color grade:
 * - Midday (`0.35..0.65`): neutral `{1, 1, 1}`
 * - Dawn (`~0.25`) & Dusk (`~0.75`): subtle warm golden-hour lift
 * - Night (`0.85..0.15`): cool slate grounding (`~0.86..0.98`) so torches,
 *   braziers, and lit windows pop without crushing terrain legibility.
 */
export function computeDiurnalTerrainMultiplier(normalizedDay: number): TerrainRgb {
  const wrapped = Number.isFinite(normalizedDay) ? ((normalizedDay % 1) + 1) % 1 : 0.5;
  const hour = wrapped * 24;

  // Golden-hour bell curves centered around dawn (06:30) and dusk (18:00).
  const dawnDelta = Math.abs(hour - 6.5);
  const duskDelta = Math.abs(hour - 18.0);
  const goldenHour = Math.max(
    Math.max(0, 1 - dawnDelta / 2.2),
    Math.max(0, 1 - duskDelta / 2.2),
  );
  const goldenWeight = smoothstep01(goldenHour);

  // Night factor: 0 during full daylight (08:00..16:30), 1 deep at night (21:00..04:30).
  let nightWeight = 0;
  if (hour <= 4.5 || hour >= 21.0) {
    nightWeight = 1;
  } else if (hour > 4.5 && hour < 8.0) {
    nightWeight = 1 - smoothstep01((hour - 4.5) / 3.5);
  } else if (hour > 16.5 && hour < 21.0) {
    nightWeight = smoothstep01((hour - 16.5) / 4.5);
  }

  // Start from neutral midday, layer cool night grounding, then golden-hour warmth.
  let r = 1.0 - nightWeight * 0.14 + goldenWeight * 0.03;
  let g = 1.0 - nightWeight * 0.10 - goldenWeight * 0.02;
  let b = 1.0 - nightWeight * 0.02 - goldenWeight * 0.08;

  // Keep multipliers safely bounded.
  r = Math.min(1.04, Math.max(0.75, r));
  g = Math.min(1.02, Math.max(0.78, g));
  b = Math.min(1.02, Math.max(0.82, b));

  return { r, g, b };
}

/**
 * Computes the packed 24-bit RGB tint (`0xRRGGBB`) for `TerrainSystem.visualSprite`
 * by smoothly blending the active seasonal ground palettes and applying the
 * subtle diurnal ground modulation.
 */
export function computeTerrainTintColor(input: TerrainVisualTintInput): number {
  const fromRgb = SEASON_TERRAIN_TINTS[input.fromSeason] ?? SEASON_TERRAIN_TINTS[Season.SPRING];
  const toRgb = SEASON_TERRAIN_TINTS[input.toSeason] ?? SEASON_TERRAIN_TINTS[Season.SPRING];
  const blend = smoothstep01(input.seasonBlend);

  const baseR = fromRgb.r + (toRgb.r - fromRgb.r) * blend;
  const baseG = fromRgb.g + (toRgb.g - fromRgb.g) * blend;
  const baseB = fromRgb.b + (toRgb.b - fromRgb.b) * blend;

  const diurnal = computeDiurnalTerrainMultiplier(input.normalizedDay);
  const r = clampByte(baseR * diurnal.r);
  const g = clampByte(baseG * diurnal.g);
  const b = clampByte(baseB * diurnal.b);

  return (r << 16) | (g << 8) | b;
}

/**
 * Returns the river-crossing speed multiplier for the active season.
 * In Winter, frozen/crusted river surfaces ease the crossing penalty from
 * `basePenalty` (0.5) up to `WINTER_RIVER_CROSSING_SPEED_MULT` (0.78).
 */
export function computeSeasonalRiverCrossingMultiplier(
  season: Season,
  basePenalty: number,
): number {
  const safeBase = Number.isFinite(basePenalty) ? Math.min(1, Math.max(0.1, basePenalty)) : 0.5;
  if (season === Season.WINTER) {
    return Math.min(1, Math.max(safeBase, WINTER_RIVER_CROSSING_SPEED_MULT));
  }
  return safeBase;
}

/**
 * Returns the seasonal surface multiplier for land movement.
 * Off-road winter terrain (`roadTier <= 0` or non-finite) applies gentle snow drag (0.92),
 * while any emergent road (`roadTier > 0`) bypasses it completely.
 */
export function computeSeasonalOffRoadMultiplier(
  season: Season,
  roadTier: number,
): number {
  const safeTier = Number.isFinite(roadTier) ? roadTier : 0;
  if (season === Season.WINTER && safeTier <= 0) {
    return WINTER_OFF_ROAD_SPEED_MULT;
  }
  return 1.0;
}
