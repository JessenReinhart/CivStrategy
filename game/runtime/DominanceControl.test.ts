import { describe, expect, it, vi } from 'vitest';
import { DOMINANCE_MIN_BUILDINGS } from '../../constants';
import {
  BuildingType,
  GameResult,
  MapMode,
  MapPreset,
} from '../../types';
import type { MainScene } from '../MainScene';
import { checkSpatialDominance } from './DominanceControl';

type TestBuilding = {
  x: number;
  y: number;
  active?: boolean;
  getData(key: string): unknown;
};

function createBuilding(
  owner: 0 | 1,
  type: BuildingType,
  x: number,
  y: number,
  territoryRadius?: number,
  constructionComplete?: boolean,
): TestBuilding {
  const data: Record<string, unknown> = {
    owner,
    hp: 100,
    def: { type, territoryRadius },
    ...(constructionComplete === undefined ? {} : { constructionComplete }),
  };
  return {
    x,
    y,
    getData: (key: string) => data[key],
  };
}

type TestUnit = {
  x: number;
  y: number;
  active?: boolean;
  getData(key: string): unknown;
};

function createScene(
  buildings: TestBuilding[],
  overrides: { mapWidth?: number; mapHeight?: number; units?: TestUnit[] } = {},
): MainScene {
  return {
    gameResult: GameResult.PLAYING,
    victoryType: null,
    mapMode: MapMode.FIXED,
    mapPreset: MapPreset.STANDARD,
    mapWidth: overrides.mapWidth ?? 256,
    mapHeight: overrides.mapHeight ?? 256,
    dominanceProgress: 0,
    playerTerritoryPercent: 0,
    buildings: {
      getChildren: () => buildings,
    },
    ...(overrides.units ? { units: { getChildren: () => overrides.units } } : {}),
    terrainSystem: {
      getHeightAt: () => 1,
    },
    feedbackSystem: {
      addNotification: vi.fn(),
    },
  } as unknown as MainScene;
}

describe('DominanceControl player expansion gate', () => {
  it('does not let enemy expansion unlock player dominance progress', () => {
    const playerTownCenter = createBuilding(
      0,
      BuildingType.TOWN_CENTER,
      128,
      128,
      600,
    );
    const enemyExpansion = Array.from(
      { length: DOMINANCE_MIN_BUILDINGS },
      (_, index) => createBuilding(1, BuildingType.HOUSE, 10_000 + index * 64, 10_000),
    );
    const scene = createScene([playerTownCenter, ...enemyExpansion]);

    checkSpatialDominance(scene);

    expect(scene.dominanceProgress).toBe(0);
    expect(scene.playerTerritoryPercent).toBe(0);
    expect(scene.gameResult).toBe(GameResult.PLAYING);
  });

  it('starts dominance progress after the player meets the expansion gate', () => {
    const playerTownCenter = createBuilding(
      0,
      BuildingType.TOWN_CENTER,
      128,
      128,
      600,
    );
    const playerExpansion = Array.from(
      { length: DOMINANCE_MIN_BUILDINGS },
      (_, index) => createBuilding(0, BuildingType.HOUSE, 96 + index * 8, 96),
    );
    const scene = createScene([playerTownCenter, ...playerExpansion]);

    checkSpatialDominance(scene);

    expect(scene.playerTerritoryPercent).toBeGreaterThanOrEqual(0.6);
    expect(scene.dominanceProgress).toBe(1000);
    expect(scene.gameResult).toBe(GameResult.PLAYING);
    expect(scene.victoryType).toBeNull();
  });

  it('does not count houses still under construction toward territory or the expansion gate', () => {
    const playerTownCenter = createBuilding(0, BuildingType.TOWN_CENTER, 128, 128, 600);
    const unfinishedHouses = Array.from(
      { length: DOMINANCE_MIN_BUILDINGS },
      (_, index) => createBuilding(0, BuildingType.HOUSE, 96 + index * 8, 96, undefined, false),
    );
    const unfinishedScene = createScene([playerTownCenter, ...unfinishedHouses]);

    checkSpatialDominance(unfinishedScene);

    expect(unfinishedScene.playerTerritoryPercent).toBe(0);
    expect(unfinishedScene.dominanceProgress).toBe(0);

    const finishedScene = createScene([
      playerTownCenter,
      ...unfinishedHouses.map((_, index) =>
        createBuilding(0, BuildingType.HOUSE, 96 + index * 8, 96, undefined, true)),
    ]);
    checkSpatialDominance(finishedScene);

    expect(finishedScene.playerTerritoryPercent).toBeGreaterThan(0);
    expect(finishedScene.dominanceProgress).toBe(1000);
  });

  it('lets active military units claim frontier land and lets enemy armies contest undefended territory', () => {
    const playerTownCenter = createBuilding(0, BuildingType.TOWN_CENTER, 64, 64, 200);
    const playerExpansion = Array.from(
      { length: DOMINANCE_MIN_BUILDINGS },
      (_, index) => createBuilding(0, BuildingType.HOUSE, 56 + index * 8, 56, 120),
    );
    const baseScene = createScene([playerTownCenter, ...playerExpansion], {
      mapWidth: 512,
      mapHeight: 512,
    });

    checkSpatialDominance(baseScene);
    const buildingOnlyPct = baseScene.playerTerritoryPercent;

    const frontierScene = createScene([playerTownCenter, ...playerExpansion], {
      mapWidth: 512,
      mapHeight: 512,
      units: [
        {
          x: 420,
          y: 420,
          active: true,
          getData: (k: string) => ({ owner: 0, hp: 100, unitType: 'Soldier' }[k]),
        },
      ],
    });
    checkSpatialDominance(frontierScene);
    expect(frontierScene.playerTerritoryPercent).toBeGreaterThan(buildingOnlyPct);

    const contestedScene = createScene([playerTownCenter, ...playerExpansion], {
      mapWidth: 512,
      mapHeight: 512,
      units: [
        {
          x: 64,
          y: 64,
          active: true,
          getData: (k: string) => ({ owner: 1, hp: 100, unitType: 'Knight' }[k]),
        },
      ],
    });
    checkSpatialDominance(contestedScene);
    expect(contestedScene.playerTerritoryPercent).toBeLessThan(buildingOnlyPct);
  });

  it('expands frontier territory around a supplied garrisoned Border Fort and collapses it when raided or ungarrisoned', () => {
    const playerTownCenter = createBuilding(0, BuildingType.TOWN_CENTER, 64, 64, 200);
    const playerExpansion = Array.from(
      { length: DOMINANCE_MIN_BUILDINGS },
      (_, index) => createBuilding(0, BuildingType.HOUSE, 56 + index * 8, 56, 120),
    );
    const fortCastle = createBuilding(0, BuildingType.CASTLE, 640, 640, 180);

    const baseScene = createScene([playerTownCenter, ...playerExpansion, fortCastle], {
      mapWidth: 1024,
      mapHeight: 1024,
    });
    checkSpatialDominance(baseScene);
    const baselinePct = baseScene.playerTerritoryPercent;

    const makeRealmScene = (status: 'connected' | 'raided', militaryGarrison: number) => {
      const scene = createScene([playerTownCenter, ...playerExpansion, fortCastle], {
        mapWidth: 1024,
        mapHeight: 1024,
      });
      (scene as unknown as { emergentDistrictSystem: { getRealmOverview: () => unknown } }).emergentDistrictSystem = {
        getRealmOverview: () => ({
          settlements: [
            {
              id: 'settlement_0_fort_3_3',
              owner: 0,
              role: 'fort',
              name: 'South Border Fort',
              centroid: { x: 640, y: 640 },
              anchor: { x: 640, y: 640 },
              radius: 260,
              buildingCount: 1,
              militaryGarrison,
              status,
            },
          ],
          regionalRoutes: [],
          satelliteCount: 1,
          connectedSatellites: status === 'connected' ? 1 : 0,
          raidedRoutes: status === 'raided' ? 1 : 0,
        }),
      };
      return scene;
    };

    const suppliedGarrisoned = makeRealmScene('connected', 3);
    checkSpatialDominance(suppliedGarrisoned);
    expect(suppliedGarrisoned.playerTerritoryPercent).toBeGreaterThan(baselinePct);

    const raidedFort = makeRealmScene('raided', 3);
    checkSpatialDominance(raidedFort);
    expect(raidedFort.playerTerritoryPercent).toBeCloseTo(baselinePct, 6);

    const ungarrisonedFort = makeRealmScene('connected', 0);
    checkSpatialDominance(ungarrisonedFort);
    expect(ungarrisonedFort.playerTerritoryPercent).toBeCloseTo(baselinePct, 6);
  });

  it('guards non-finite map dimensions, entity coordinates, radii, and dominanceProgress without throwing or propagating NaN', () => {
    const playerExpansion = Array.from(
      { length: DOMINANCE_MIN_BUILDINGS },
      (_, index) => createBuilding(0, BuildingType.HOUSE, 96 + index * 8, 96, Number.NaN),
    );
    const badBuilding = createBuilding(0, BuildingType.CASTLE, Number.NaN, 128, Number.POSITIVE_INFINITY);
    const inactiveBuilding = {
      ...createBuilding(1, BuildingType.CASTLE, 128, 128, 600),
      active: false,
    };

    const invalidMapScene = createScene(playerExpansion, {
      mapWidth: Number.POSITIVE_INFINITY,
      mapHeight: 256,
    });
    invalidMapScene.dominanceProgress = 5000;
    expect(() => checkSpatialDominance(invalidMapScene)).not.toThrow();
    expect(invalidMapScene.dominanceProgress).toBe(0);
    expect(invalidMapScene.playerTerritoryPercent).toBe(0);

    const validScene = createScene([...playerExpansion, badBuilding, inactiveBuilding], {
      mapWidth: 256,
      mapHeight: 256,
      units: [
        {
          x: Number.NaN,
          y: 64,
          active: true,
          getData: (k: string) => ({ owner: 1, hp: 100, unitType: 'Knight' }[k]),
        },
      ],
    });
    validScene.dominanceProgress = Number.NaN;

    checkSpatialDominance(validScene);

    expect(Number.isFinite(validScene.playerTerritoryPercent)).toBe(true);
    expect(validScene.playerTerritoryPercent).toBeGreaterThanOrEqual(0.6);
    expect(validScene.dominanceProgress).toBe(1000);
  });

  it('produces identical results across repeated ticks when reusing pooled scratch buffers across changing map sizes', () => {
    const playerExpansion = Array.from(
      { length: DOMINANCE_MIN_BUILDINGS },
      (_, index) => createBuilding(0, BuildingType.HOUSE, 96 + index * 8, 96, 200),
    );
    const largeScene = createScene(playerExpansion, { mapWidth: 1024, mapHeight: 1024 });
    const smallScene = createScene(playerExpansion, { mapWidth: 256, mapHeight: 256 });

    checkSpatialDominance(largeScene);
    const firstLargePct = largeScene.playerTerritoryPercent;

    checkSpatialDominance(smallScene);
    const smallPct = smallScene.playerTerritoryPercent;

    checkSpatialDominance(largeScene);
    expect(largeScene.playerTerritoryPercent).toBe(firstLargePct);
    expect(smallPct).toBeGreaterThan(firstLargePct);
  });
});
