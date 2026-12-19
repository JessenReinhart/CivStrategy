import { describe, expect, it } from 'vitest';
import { TERRAIN_CONFIG } from '../../constants';
import {
  computeFertileMeadowVisualLayers,
  FRONTIER_MIN_CENTER_DIST,
  FRONTIER_SITE_MIN_SPACING,
  isFertileMeadowSiteValid,
  planFrontierMiningSites,
  planStartingWoodlandCluster,
  STARTING_GROVE_INNER_RADIUS,
  STARTING_GROVE_OUTER_RADIUS,
  type TerrainSiteProbe,
} from './RegionalResourceMapModel';

function makeSeededRng(seed = 12345): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}

function makeFlatTerrain(biome = 'grass', height = TERRAIN_CONFIG.WATER_LEVEL + 0.4, isBuildable = true): TerrainSiteProbe {
  return {
    getHeightAt: () => height,
    getBiomeAt: () => biome,
    getSlopeAt: () => ({ isBuildable }),
  };
}

describe('RegionalResourceMapModel', () => {
  it('validates arable meadow terrain and rejects water, bare stone, tundra, and unbuildable cliffs', () => {
    expect(isFertileMeadowSiteValid(500, 500, makeFlatTerrain('grass'))).toBe(true);
    expect(isFertileMeadowSiteValid(500, 500, makeFlatTerrain('forest'))).toBe(true);

    expect(isFertileMeadowSiteValid(500, 500, makeFlatTerrain('deep', TERRAIN_CONFIG.WATER_LEVEL - 0.1))).toBe(false);
    expect(isFertileMeadowSiteValid(500, 500, makeFlatTerrain('stone'))).toBe(false);
    expect(isFertileMeadowSiteValid(500, 500, makeFlatTerrain('sand'))).toBe(false);
    expect(isFertileMeadowSiteValid(500, 500, makeFlatTerrain('tundra'))).toBe(false);
    expect(isFertileMeadowSiteValid(500, 500, makeFlatTerrain('grass', TERRAIN_CONFIG.WATER_LEVEL + 0.3, false))).toBe(false);
  });

  it('produces a two-tier organic fertile meadow visual with outer loam halo larger than inner soil core', () => {
    const [outer, inner] = computeFertileMeadowVisualLayers(140);
    expect(outer.width).toBeGreaterThan(inner.width);
    expect(outer.height).toBeGreaterThan(inner.height);
    expect(outer.alpha).toBeGreaterThan(0);
    expect(inner.alpha).toBeGreaterThan(0);
  });

  it('guarantees minimum starting woodland timber on sparse grass starts within harvesting range', () => {
    const terrain = makeFlatTerrain('grass');
    const points = planStartingWoodlandCluster({
      cx: 1200,
      cy: 1200,
      targetCount: 20,
      minGuaranteedTrees: 6,
      mapWidth: 2400,
      mapHeight: 2400,
      isInfinite: false,
      rng: makeSeededRng(77),
      terrain,
      treeDensityByBiome: { grass: 0.15, forest: 1.0, deep: 0, stone: 0 },
    });

    expect(points.length).toBeGreaterThanOrEqual(6);
    for (const pt of points) {
      const dist = Math.hypot(pt.x - 1200, pt.y - 1200);
      expect(dist).toBeGreaterThanOrEqual(STARTING_GROVE_INNER_RADIUS - 0.01);
      expect(dist).toBeLessThanOrEqual(STARTING_GROVE_OUTER_RADIUS + 0.01);
    }
  });

  it('rejects water and stone when planning starting woodland clusters', () => {
    const waterTerrain = makeFlatTerrain('deep', TERRAIN_CONFIG.WATER_LEVEL - 0.2);
    const points = planStartingWoodlandCluster({
      cx: 1200,
      cy: 1200,
      targetCount: 20,
      mapWidth: 2400,
      mapHeight: 2400,
      isInfinite: false,
      rng: makeSeededRng(99),
      terrain: waterTerrain,
      treeDensityByBiome: { grass: 0.15, deep: 0 },
    });
    expect(points).toHaveLength(0);
  });

  it('plans spaced outer-frontier mining sites outside the capital cluster radius deterministically', () => {
    const terrain = makeFlatTerrain('grass');
    const sitesA = planFrontierMiningSites({
      mapWidth: 3200,
      mapHeight: 3200,
      resourceMultiplier: 1.0,
      rng: makeSeededRng(2026),
      terrain,
    });
    const sitesB = planFrontierMiningSites({
      mapWidth: 3200,
      mapHeight: 3200,
      resourceMultiplier: 1.0,
      rng: makeSeededRng(2026),
      terrain,
    });

    expect(sitesA).toEqual(sitesB);
    expect(sitesA.length).toBeGreaterThanOrEqual(2);

    for (let i = 0; i < sitesA.length; i++) {
      const site = sitesA[i];
      const distFromCenter = Math.hypot(site.centerX - 1600, site.centerY - 1600);
      expect(distFromCenter).toBeGreaterThanOrEqual(FRONTIER_MIN_CENTER_DIST);
      expect(site.veins.length).toBeGreaterThanOrEqual(2);

      for (let j = i + 1; j < sitesA.length; j++) {
        const other = sitesA[j];
        expect(Math.hypot(site.centerX - other.centerX, site.centerY - other.centerY)).toBeGreaterThanOrEqual(
          FRONTIER_SITE_MIN_SPACING,
        );
      }
    }
  });

  it('skips frontier mining sites on small maps without outer-frontier room', () => {
    const sites = planFrontierMiningSites({
      mapWidth: 1000,
      mapHeight: 1000,
      resourceMultiplier: 1.0,
      rng: makeSeededRng(101),
      terrain: makeFlatTerrain('grass'),
    });
    expect(sites).toHaveLength(0);
  });

  it('guards non-finite coordinates, meadow radii, map dimensions, and multipliers', () => {
    const terrain = makeFlatTerrain('grass');
    expect(isFertileMeadowSiteValid(Number.NaN, 500, terrain)).toBe(false);

    const [outer, inner] = computeFertileMeadowVisualLayers(Number.NaN);
    expect(Number.isFinite(outer.width)).toBe(true);
    expect(outer.width).toBeGreaterThan(inner.width);

    expect(
      planStartingWoodlandCluster({
        cx: Number.NaN,
        cy: 1200,
        targetCount: 12,
        mapWidth: 2400,
        mapHeight: 2400,
        isInfinite: false,
        rng: makeSeededRng(7),
        terrain,
        treeDensityByBiome: { grass: 0.5 },
      }),
    ).toHaveLength(0);

    expect(
      planFrontierMiningSites({
        mapWidth: Number.NaN,
        mapHeight: 3200,
        resourceMultiplier: 1.0,
        rng: makeSeededRng(7),
        terrain,
      }),
    ).toHaveLength(0);

    const fallbackMultSites = planFrontierMiningSites({
      mapWidth: 3200,
      mapHeight: 3200,
      resourceMultiplier: Number.NaN,
      rng: makeSeededRng(2026),
      terrain,
    });
    expect(fallbackMultSites.length).toBeGreaterThanOrEqual(2);
  });
});
