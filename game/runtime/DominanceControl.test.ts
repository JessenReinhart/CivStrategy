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
  getData(key: string): unknown;
};

function createBuilding(
  owner: 0 | 1,
  type: BuildingType,
  x: number,
  y: number,
  territoryRadius?: number,
): TestBuilding {
  const data: Record<string, unknown> = {
    owner,
    hp: 100,
    def: { type, territoryRadius },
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
});
