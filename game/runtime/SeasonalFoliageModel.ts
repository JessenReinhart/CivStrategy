import { Season } from '../../types';

export interface TreeSeasonalTintInput {
  readonly season?: Season;
  readonly x: number;
  readonly y: number;
  readonly visualTexture?: string;
  readonly baseTint?: number;
  readonly isChopped?: boolean;
}

const DEFAULT_TINT = 0xffffff;
const MAX_SWAY_RAD = 0.14;

// Pre-allocated frozen seasonal canopy tint palettes (zero per-frame allocations).
const SPRING_FOLIAGE_TINTS: readonly number[] = Object.freeze([
  0xf4ffe8,
  0xeaffd8,
  0xf8fff0,
  0xfceef2,
]);

const SUMMER_FOLIAGE_TINTS: readonly number[] = Object.freeze([
  0xffffff,
  0xf8fff2,
  0xf2fbe8,
  0xfffdf2,
]);

const AUTUMN_FOLIAGE_TINTS: readonly number[] = Object.freeze([
  0xffcf78,
  0xf2a65a,
  0xe38b4f,
  0xffe094,
  0xd97b4a,
]);

const WINTER_FOLIAGE_TINTS: readonly number[] = Object.freeze([
  0xcfe0f2,
  0xdbe8f5,
  0xc2d5e8,
  0xe4eef7,
]);

function hashTreeCoords(x: number, y: number): number {
  const ix = Number.isFinite(x) ? Math.floor(x) : 0;
  const iy = Number.isFinite(y) ? Math.floor(y) : 0;
  let h = (ix * 374761393 + iy * 668265263) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function getPaletteForSeason(season?: Season): readonly number[] | null {
  switch (season) {
    case Season.SPRING:
      return SPRING_FOLIAGE_TINTS;
    case Season.SUMMER:
      return SUMMER_FOLIAGE_TINTS;
    case Season.AUTUMN:
      return AUTUMN_FOLIAGE_TINTS;
    case Season.WINTER:
      return WINTER_FOLIAGE_TINTS;
    default:
      return null;
  }
}

/**
 * Resolves a deterministic per-tree seasonal canopy tint while strictly
 * preserving stumps, mines, chopped trees, and explicit non-white custom tints.
 */
export function resolveTreeSeasonalTint(input: TreeSeasonalTintInput): number {
  const customTint =
    typeof input.baseTint === 'number' && Number.isFinite(input.baseTint) && input.baseTint !== 0
      ? input.baseTint
      : DEFAULT_TINT;

  if (input.isChopped) return customTint;

  const texture = input.visualTexture || 'tree';
  if (texture !== 'tree') return customTint;

  // Preserve explicit non-white tints (e.g., 0xFFD700 gold mines or special overlays).
  if (customTint !== DEFAULT_TINT) return customTint;

  const palette = getPaletteForSeason(input.season);
  if (!palette) return DEFAULT_TINT;

  const hash = hashTreeCoords(input.x, input.y);
  return palette[hash % palette.length];
}

/**
 * Computes a rolling wind-wave index into the precomputed sway table so trees
 * sway organically out-of-phase in gusts without per-tree trig calls.
 */
export function computeTreeSwayPhaseIndex(
  x: number,
  y: number,
  timeMs: number,
  windMult: number,
  tableSize: number,
): number {
  const safeSize = Number.isFinite(tableSize) ? Math.max(1, Math.floor(tableSize)) : 1;
  const safeTime = Number.isFinite(timeMs) ? timeMs : 0;
  const safeWind = Number.isFinite(windMult) ? Math.max(0.2, windMult) : 1;
  const spatialPhase = hashTreeCoords(x, y) % safeSize;
  const waveAdvance = Math.floor(safeTime * 0.018 * safeWind);
  return (((spatialPhase + waveAdvance) % safeSize) + safeSize) % safeSize;
}

/**
 * Blends global gust sway with per-tree out-of-phase table motion and clamps
 * rotation to safe visual bounds.
 */
export function computeTreeSwayRotation(
  frameSway: number,
  phaseValue: number,
  windMult: number,
): number {
  const safeFrame = Number.isFinite(frameSway) ? frameSway : 0;
  const safePhase = Number.isFinite(phaseValue) ? phaseValue : 0;
  const safeWind = Number.isFinite(windMult) ? Math.max(0.2, windMult) : 1;
  const raw = safeFrame * 0.65 + safePhase * (0.65 + 0.35 * safeWind);
  return Math.max(-MAX_SWAY_RAD, Math.min(MAX_SWAY_RAD, raw));
}
