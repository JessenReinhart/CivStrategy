import { describe, expect, it } from 'vitest';

import { Age, BuildingType } from '../../types';
import {
  generateBuildSearchOffsets,
  getBuildSearchOffsetDistances,
  isBuildingUnlockedForAI,
  prioritizeExpansionPool,
  scoreBuildSiteTerrain,
} from './EnemyAIBuildRules';

describe('EnemyAIBuildRules', () => {
  it('keeps cached search offsets and precomputed distances aligned', () => {
    const offsets = generateBuildSearchOffsets();
    const distances = getBuildSearchOffsetDistances();

    expect(offsets.length).toBeGreaterThan(0);
    expect(distances.length).toBe(offsets.length);
    expect(offsets[0]).toEqual({ x: 0, y: 0 });
    expect(distances[0]).toBe(0);
  });

  it('scores terrain suitability consistently and guards non-finite height or offsets', () => {
    const valleyFarm = scoreBuildSiteTerrain(BuildingType.FARM, 0.4, 48, 0, 48);
    const hillFarm = scoreBuildSiteTerrain(BuildingType.FARM, 0.75, 48, 0, 48);
    expect(valleyFarm).toBeLessThan(hillFarm);

    const highBarracks = scoreBuildSiteTerrain(BuildingType.BARRACKS, 0.8, 48, 0, 48);
    const lowBarracks = scoreBuildSiteTerrain(BuildingType.BARRACKS, 0.4, 48, 0, 48);
    expect(highBarracks).toBeLessThan(lowBarracks);

    // Non-finite height falls back to neutral elevation (0.5) instead of propagating NaN
    const nanHeightScore = scoreBuildSiteTerrain(BuildingType.FARM, Number.NaN, 48, 0, 48);
    const neutralHeightScore = scoreBuildSiteTerrain(BuildingType.FARM, 0.5, 48, 0, 48);
    expect(Number.isFinite(nanHeightScore)).toBe(true);
    expect(nanHeightScore).toBe(neutralHeightScore);

    // Non-finite precomputedDistance falls back to finite offsetX/offsetY
    const fallbackDistScore = scoreBuildSiteTerrain(BuildingType.BARRACKS, 0.7, 30, 40, Number.NaN);
    expect(fallbackDistScore).toBe(scoreBuildSiteTerrain(BuildingType.BARRACKS, 0.7, 30, 40, 50));

    // Non-finite coordinates without a valid precomputed distance return Infinity (worst score)
    expect(scoreBuildSiteTerrain(BuildingType.HOUSE, 0.5, Number.NaN, 0)).toBe(Number.POSITIVE_INFINITY);
    expect(scoreBuildSiteTerrain(BuildingType.HOUSE, 0.5, 0, Number.POSITIVE_INFINITY)).toBe(Number.POSITIVE_INFINITY);
  });

  it('scores farms by the real biome yield table when a biome is known', () => {
    const distance = 48;
    const grassFarm = scoreBuildSiteTerrain(BuildingType.FARM, 0.5, 48, 0, distance, 'grass');
    const jungleFarm = scoreBuildSiteTerrain(BuildingType.FARM, 0.5, 48, 0, distance, 'jungle');
    const forestFarm = scoreBuildSiteTerrain(BuildingType.FARM, 0.5, 48, 0, distance, 'forest');
    const swampFarm = scoreBuildSiteTerrain(BuildingType.FARM, 0.5, 48, 0, distance, 'swamp');
    const sandFarm = scoreBuildSiteTerrain(BuildingType.FARM, 0.5, 48, 0, distance, 'sand');
    const tundraFarm = scoreBuildSiteTerrain(BuildingType.FARM, 0.5, 48, 0, distance, 'tundra');

    // Grass (1.3x) > jungle (1.1x) > forest (1.0x); low-yield biomes get no farm bonus.
    expect(grassFarm).toBeLessThan(jungleFarm);
    expect(jungleFarm).toBeLessThan(forestFarm);
    expect(forestFarm).toBeLessThan(swampFarm);
    expect(swampFarm).toBe(sandFarm);
    expect(sandFarm).toBe(tundraFarm);

    // A grass site slightly farther out beats a swamp site at the spawn point.
    const nearSwamp = scoreBuildSiteTerrain(BuildingType.FARM, 0.5, 0, 0, 0, 'swamp');
    expect(grassFarm).toBeLessThan(nearSwamp);

    // Unknown or prototype biome keys fall back to the elevation rule instead of NaN.
    const fallback = scoreBuildSiteTerrain(BuildingType.FARM, 0.5, 48, 0, distance);
    expect(scoreBuildSiteTerrain(BuildingType.FARM, 0.5, 48, 0, distance, 'toString')).toBe(fallback);
    expect(scoreBuildSiteTerrain(BuildingType.FARM, 0.5, 48, 0, distance, 'unknown-biome')).toBe(fallback);
  });

  it('prioritizes underrepresented buildings and guards fractional or non-finite offsets and counts', () => {
    const pool = [
      BuildingType.HOUSE,
      BuildingType.FARM,
      BuildingType.BARRACKS,
    ] as const;

    expect(prioritizeExpansionPool(pool, { [BuildingType.HOUSE]: 2, [BuildingType.FARM]: 1 }, 0)).toEqual([
      BuildingType.BARRACKS,
      BuildingType.FARM,
      BuildingType.HOUSE,
    ]);

    // Fractional, negative, and non-finite startOffset never produce undefined entries
    expect(prioritizeExpansionPool(pool, {}, 1.9)).toEqual([
      BuildingType.FARM,
      BuildingType.BARRACKS,
      BuildingType.HOUSE,
    ]);
    expect(prioritizeExpansionPool(pool, {}, -1)).toEqual([
      BuildingType.BARRACKS,
      BuildingType.HOUSE,
      BuildingType.FARM,
    ]);
    expect(prioritizeExpansionPool(pool, {}, Number.NaN)).toEqual([
      BuildingType.HOUSE,
      BuildingType.FARM,
      BuildingType.BARRACKS,
    ]);
    expect(prioritizeExpansionPool(pool, {}, Number.POSITIVE_INFINITY)).toEqual([
      BuildingType.HOUSE,
      BuildingType.FARM,
      BuildingType.BARRACKS,
    ]);

    // Non-finite existingCounts default to 0 rather than producing NaN comparator ties
    expect(
      prioritizeExpansionPool(
        pool,
        { [BuildingType.HOUSE]: Number.NaN, [BuildingType.FARM]: 2, [BuildingType.BARRACKS]: Number.POSITIVE_INFINITY },
        0,
      ),
    ).toEqual([
      BuildingType.HOUSE,
      BuildingType.BARRACKS,
      BuildingType.FARM,
    ]);
  });

  it('gates AI building unlocks by age', () => {
    expect(isBuildingUnlockedForAI(BuildingType.HOUSE, Age.VILLAGE)).toBe(true);
    expect(isBuildingUnlockedForAI(BuildingType.MARKET, Age.VILLAGE)).toBe(false);
    expect(isBuildingUnlockedForAI(BuildingType.MARKET, Age.TOWN)).toBe(true);
  });
});
