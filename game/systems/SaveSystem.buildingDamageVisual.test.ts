import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({ default: {} }));
vi.mock('../MainScene', () => ({ MainScene: class {} }));

import { deserializeGame } from './SaveSystem';
import { BuildingType, UnitState } from '../../types';
import type { MainScene } from '../MainScene';
import type { SaveGame } from '../../types';

describe('SaveSystem building damage visual restoration', () => {
  it('syncs building damage visuals immediately when restoring a damaged building from save', () => {
    const restoredData = new Map<string, unknown>([
      ['constructionComplete', true],
    ]);
    const restoredBuilding = {
      setData: vi.fn((k: string, v: unknown) => { restoredData.set(k, v); }),
      getData: (k: string) => restoredData.get(k),
      visual: undefined,
    };
    const syncBuildingDamageVisual = vi.fn();
    const scene = {
      units: { getChildren: () => [], remove: vi.fn() },
      buildings: { getChildren: () => [], remove: vi.fn() },
      trees: { getChildren: () => [] },
      villagerSystem: {
        getAllVillagers: () => [],
        destroyVillager: vi.fn(),
        spawnVillager: vi.fn(() => ({ state: UnitState.IDLE, carryAmount: 0, carryType: null })),
      },
      unitSpatialHash: { remove: vi.fn() },
      pathfinder: { markGrid: vi.fn(), updateTerrainCosts: vi.fn() },
      terrainSystem: {},
      researchManager: undefined,
      enemyAI: undefined,
      entityFactory: {
        spawnBuilding: vi.fn(() => restoredBuilding),
        spawnUnit: vi.fn(),
        syncBuildingDamageVisual,
      },
      economySystem: { assignJobs: vi.fn(), updateStats: vi.fn() },
      cameras: { main: { centerOn: vi.fn() } },
      mapWidth: 1024,
      mapHeight: 1024,
      maxPopulation: 8,
      happiness: 100,
    } as unknown as MainScene;

    const save = {
      gameTime: 12_000,
      currentAge: 'Village',
      ageProgress: 0,
      isAdvancing: false,
      nextAge: null,
      currentSeason: 'Spring',
      seasonTimer: 500,
      resources: { wood: 100, food: 100, gold: 100 },
      population: 0,
      happiness: 70,
      gameSpeed: 1,
      taxRate: 0,
      bloomIntensity: 1,
      dominanceProgress: 0,
      playerTerritoryPercent: 0,
      gameResult: null,
      victoryType: null,
      research: {
        completedPlayer: [],
        activePlayer: null,
        completedAI: [],
      },
      aiState: {},
      buildings: [{
        type: BuildingType.HOUSE,
        owner: 0,
        x: 240,
        y: 260,
        hp: 40,
        maxHp: 200,
        workers: 0,
      }],
      units: [],
    } as unknown as SaveGame;

    deserializeGame(scene, save);

    expect(syncBuildingDamageVisual).toHaveBeenCalledTimes(1);
    expect(syncBuildingDamageVisual).toHaveBeenCalledWith(restoredBuilding);
    expect(restoredData.get('hp')).toBe(40);
    expect(restoredData.get('maxHp')).toBe(200);
    expect(restoredData.get('_healthWarned')).toBe(true);
  });
});
