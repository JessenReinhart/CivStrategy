import { TERRAIN_CONFIG } from '../../constants';
import { isTerrainValid } from '../utils/terrain';

export interface InfiniteTerrainProbe {
  readonly getHeightAt: (x: number, y: number) => number;
  readonly getBiomeAt: (x: number, y: number) => string;
  readonly getSlopeAt?: (x: number, y: number) => { readonly isBuildable: boolean };
}

export interface InfiniteMeadowLayer {
  readonly color: number;
  readonly alpha: number;
  readonly width: number;
  readonly height: number;
}

export const INFINITE_GOLD_MIN_CHUNK_DIST = 2;
export const INFINITE_GOLD_CHUNK_CHANCE = 0.1;

const NON_ARABLE_BIOMES = new Set<string>(['deep', 'sand', 'stone', 'tundra']);

/**
 * Validates that an Infinite Mode wildlife spawn lands on dry, valid terrain
 * rather than deep water or NaN/out-of-range terrain samples.
 */
export function isInfiniteWildlifeSpotValid(
  x: number,
  y: number,
  terrain: InfiniteTerrainProbe,
): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  const height = terrain.getHeightAt(x, y);
  if (!isTerrainValid(height) || height < TERRAIN_CONFIG.WATER_LEVEL) return false;
  return terrain.getBiomeAt(x, y) !== 'deep';
}

/**
 * Validates that an Infinite Mode fertile meadow sits on arable, buildable land
 * above water level rather than deep water, sandbars, bare stone, tundra, or steep cliffs.
 */
export function isInfiniteFertileSpotValid(
  x: number,
  y: number,
  terrain: InfiniteTerrainProbe,
): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  const height = terrain.getHeightAt(x, y);
  if (!isTerrainValid(height) || height < TERRAIN_CONFIG.WATER_LEVEL) return false;
  const biome = terrain.getBiomeAt(x, y);
  if (NON_ARABLE_BIOMES.has(biome)) return false;
  if (terrain.getSlopeAt && !terrain.getSlopeAt(x, y).isBuildable) return false;
  return true;
}

/**
 * Validates that an Infinite Mode frontier gold mine sits on buildable land
 * above water level and outside deep water or bare stone peaks.
 */
export function isInfiniteGoldMineSpotValid(
  x: number,
  y: number,
  terrain: InfiniteTerrainProbe,
): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  const height = terrain.getHeightAt(x, y);
  if (!isTerrainValid(height) || height < TERRAIN_CONFIG.WATER_LEVEL) return false;
  const biome = terrain.getBiomeAt(x, y);
  if (biome === 'deep' || biome === 'stone') return false;
  if (terrain.getSlopeAt && !terrain.getSlopeAt(x, y).isBuildable) return false;
  return true;
}

/**
 * Warm two-tier organic meadow ellipse layers so Infinite Mode fertile valleys
 * read naturally on terrain without flat dark circles.
 */
export function computeInfiniteMeadowLayers(radius: number): readonly [InfiniteMeadowLayer, InfiniteMeadowLayer] {
  const r = Number.isFinite(radius) ? Math.max(24, radius) : 24;
  return [
    {
      color: 0x6b7c3a,
      alpha: 0.055,
      width: r * 2.15,
      height: r * 1.08,
    },
    {
      color: 0x5d4037,
      alpha: 0.045,
      width: r * 1.45,
      height: r * 0.72,
    },
  ];
}

/**
 * Deterministically decides whether an outer chunk beyond the starting capital
 * radius should seed a frontier gold deposit for Phase 7 satellite mining outposts.
 */
export function shouldGenerateChunkGoldDeposit(
  chunkX: number,
  chunkY: number,
  roll: number,
): boolean {
  if (!Number.isFinite(chunkX) || !Number.isFinite(chunkY) || !Number.isFinite(roll)) return false;
  if (Math.hypot(chunkX, chunkY) < INFINITE_GOLD_MIN_CHUNK_DIST) return false;
  return roll >= 0 && roll < INFINITE_GOLD_CHUNK_CHANCE;
}
