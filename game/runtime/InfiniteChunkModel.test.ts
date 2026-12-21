import { describe, expect, it } from 'vitest';
import { TERRAIN_CONFIG } from '../../constants';
import {
  computeInfiniteMeadowLayers,
  INFINITE_GOLD_CHUNK_CHANCE,
  INFINITE_GOLD_MIN_CHUNK_DIST,
  isInfiniteFertileSpotValid,
  isInfiniteGoldMineSpotValid,
  isInfiniteWildlifeSpotValid,
  shouldGenerateChunkGoldDeposit,
  type InfiniteTerrainProbe,
} from './InfiniteChunkModel';

function makeTerrain(overrides: Partial<InfiniteTerrainProbe> = {}): InfiniteTerrainProbe {
  return {
    getHeightAt: () => TERRAIN_CONFIG.WATER_LEVEL + 0.25,
    getBiomeAt: () => 'grass',
    getSlopeAt: () => ({ isBuildable: true }),
    ...overrides,
  };
}

describe('InfiniteChunkModel', () => {
  describe('isInfiniteWildlifeSpotValid', () => {
    it('accepts dry non-deep terrain', () => {
      expect(isInfiniteWildlifeSpotValid(100, 100, makeTerrain())).toBe(true);
      expect(isInfiniteWildlifeSpotValid(100, 100, makeTerrain({ getBiomeAt: () => 'forest' }))).toBe(true);
    });

    it('rejects water level, NaN/infinite heights, and deep biome', () => {
      expect(
        isInfiniteWildlifeSpotValid(100, 100, makeTerrain({ getHeightAt: () => TERRAIN_CONFIG.WATER_LEVEL - 0.05 })),
      ).toBe(false);
      expect(isInfiniteWildlifeSpotValid(100, 100, makeTerrain({ getHeightAt: () => Number.NaN }))).toBe(false);
      expect(isInfiniteWildlifeSpotValid(100, 100, makeTerrain({ getBiomeAt: () => 'deep' }))).toBe(false);
    });
  });

  describe('isInfiniteFertileSpotValid', () => {
    it('accepts buildable grass and forest land above water level', () => {
      expect(isInfiniteFertileSpotValid(500, 500, makeTerrain({ getBiomeAt: () => 'grass' }))).toBe(true);
      expect(isInfiniteFertileSpotValid(500, 500, makeTerrain({ getBiomeAt: () => 'forest' }))).toBe(true);
    });

    it('rejects water, non-arable biomes, and steep non-buildable slopes', () => {
      expect(
        isInfiniteFertileSpotValid(500, 500, makeTerrain({ getHeightAt: () => TERRAIN_CONFIG.WATER_LEVEL - 0.01 })),
      ).toBe(false);
      for (const biome of ['deep', 'sand', 'stone', 'tundra']) {
        expect(isInfiniteFertileSpotValid(500, 500, makeTerrain({ getBiomeAt: () => biome }))).toBe(false);
      }
      expect(
        isInfiniteFertileSpotValid(500, 500, makeTerrain({ getSlopeAt: () => ({ isBuildable: false }) })),
      ).toBe(false);
    });

    it('still accepts arable land when terrain probe omits getSlopeAt', () => {
      const terrain: InfiniteTerrainProbe = {
        getHeightAt: () => TERRAIN_CONFIG.WATER_LEVEL + 0.2,
        getBiomeAt: () => 'grass',
      };
      expect(isInfiniteFertileSpotValid(200, 200, terrain)).toBe(true);
    });
  });

  describe('isInfiniteGoldMineSpotValid', () => {
    it('accepts buildable grass, forest, sand, and tundra above water', () => {
      for (const biome of ['grass', 'forest', 'sand', 'tundra']) {
        expect(isInfiniteGoldMineSpotValid(900, 900, makeTerrain({ getBiomeAt: () => biome }))).toBe(true);
      }
    });

    it('rejects water, deep biome, stone peaks, and unbuildable slopes', () => {
      expect(
        isInfiniteGoldMineSpotValid(900, 900, makeTerrain({ getHeightAt: () => TERRAIN_CONFIG.WATER_LEVEL - 0.1 })),
      ).toBe(false);
      expect(isInfiniteGoldMineSpotValid(900, 900, makeTerrain({ getBiomeAt: () => 'deep' }))).toBe(false);
      expect(isInfiniteGoldMineSpotValid(900, 900, makeTerrain({ getBiomeAt: () => 'stone' }))).toBe(false);
      expect(
        isInfiniteGoldMineSpotValid(900, 900, makeTerrain({ getSlopeAt: () => ({ isBuildable: false }) })),
      ).toBe(false);
    });
  });

  describe('computeInfiniteMeadowLayers', () => {
    it('returns a warm outer grass-tint layer and an inner loam layer scaled by radius', () => {
      const [outer, inner] = computeInfiniteMeadowLayers(100);
      expect(outer.width).toBeCloseTo(215);
      expect(outer.height).toBeCloseTo(108);
      expect(inner.width).toBeCloseTo(145);
      expect(inner.height).toBeCloseTo(72);
      expect(outer.width).toBeGreaterThan(inner.width);
      expect(outer.alpha).toBeGreaterThan(0);
      expect(inner.alpha).toBeGreaterThan(0);
    });

    it('clamps tiny, negative, and non-finite radii to the 24px minimum', () => {
      const [outerSmall] = computeInfiniteMeadowLayers(5);
      const [outerFloor] = computeInfiniteMeadowLayers(24);
      const [outerNan, innerNan] = computeInfiniteMeadowLayers(Number.NaN);
      const [outerInf, innerInf] = computeInfiniteMeadowLayers(Number.POSITIVE_INFINITY);
      expect(outerSmall).toEqual(outerFloor);
      expect(outerNan).toEqual(outerFloor);
      expect(outerInf).toEqual(outerFloor);
      expect(Number.isFinite(innerNan.width)).toBe(true);
      expect(Number.isFinite(innerInf.height)).toBe(true);
    });

    it('rejects non-finite coordinates before probing terrain across all spot validators', () => {
      const terrain = makeTerrain();
      expect(isInfiniteWildlifeSpotValid(Number.NaN, 100, terrain)).toBe(false);
      expect(isInfiniteWildlifeSpotValid(100, Number.POSITIVE_INFINITY, terrain)).toBe(false);
      expect(isInfiniteFertileSpotValid(Number.NaN, 500, terrain)).toBe(false);
      expect(isInfiniteFertileSpotValid(500, Number.NEGATIVE_INFINITY, terrain)).toBe(false);
      expect(isInfiniteGoldMineSpotValid(Number.NaN, 900, terrain)).toBe(false);
      expect(isInfiniteGoldMineSpotValid(900, Number.POSITIVE_INFINITY, terrain)).toBe(false);
    });
  });

  describe('shouldGenerateChunkGoldDeposit', () => {
    it('blocks inner capital chunks within INFINITE_GOLD_MIN_CHUNK_DIST', () => {
      expect(shouldGenerateChunkGoldDeposit(0, 0, 0.01)).toBe(false);
      expect(shouldGenerateChunkGoldDeposit(1, 0, 0.01)).toBe(false);
      expect(shouldGenerateChunkGoldDeposit(1, 1, 0.01)).toBe(false);
    });

    it('allows outer chunks at or beyond INFINITE_GOLD_MIN_CHUNK_DIST when roll is within chance', () => {
      expect(shouldGenerateChunkGoldDeposit(INFINITE_GOLD_MIN_CHUNK_DIST, 0, 0)).toBe(true);
      expect(shouldGenerateChunkGoldDeposit(-2, -1, INFINITE_GOLD_CHUNK_CHANCE - 0.001)).toBe(true);
      expect(shouldGenerateChunkGoldDeposit(2, 0, INFINITE_GOLD_CHUNK_CHANCE)).toBe(false);
      expect(shouldGenerateChunkGoldDeposit(3, 4, -0.1)).toBe(false);
      expect(shouldGenerateChunkGoldDeposit(Number.NaN, 3, 0.01)).toBe(false);
    });
  });
});
