import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({ default: {} }));
vi.mock('../MainScene', () => ({ MainScene: class {} }));

import {
  deserializeGame,
  hasSave,
  loadFromLocalStorage,
  SAVE_KEY,
  serializeGame,
} from './SaveSystem';
import { FormationType, UnitStance, UnitState, UnitType } from '../../types';
import type { MainScene } from '../MainScene';
import type { SaveGame } from '../../types';

type SavedUnitWithToggles = SaveGame['units'][number] & {
  holdGround?: boolean;
  skirmishMode?: boolean;
  guardMode?: boolean;
  runMode?: boolean;
};
type SavedGameWithToggles = SaveGame & {
  formationLocked?: boolean;
  runModeDefault?: boolean;
};

function createSave(units: SaveGame['units'] = []): SaveGame {
  return {
    gameTime: 12_000,
    currentAge: 'Village',
    ageProgress: 0,
    isAdvancing: false,
    nextAge: null,
    currentSeason: 'Spring',
    seasonTimer: 500,
    resources: { wood: 100, food: 100, gold: 100 },
    population: units.length,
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
    buildings: [],
    units,
  } as unknown as SaveGame;
}

function createScene(overrides: Record<string, unknown> = {}): MainScene {
  return {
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
    entityFactory: { spawnBuilding: vi.fn(), spawnUnit: vi.fn() },
    economySystem: { assignJobs: vi.fn(), updateStats: vi.fn() },
    cameras: { main: { centerOn: vi.fn() } },
    mapWidth: 1024,
    mapHeight: 1024,
    maxPopulation: 8,
    happiness: 100,
    ...overrides,
  } as unknown as MainScene;
}

function makeRestoredUnit() {
  const restoredData = new Map<string, unknown>();
  return {
    restoredData,
    unit: {
      setData: vi.fn((k: string, v: unknown) => { restoredData.set(k, v); }),
      getData: (k: string) => restoredData.get(k),
    },
  };
}

describe('SaveSystem unit command toggles', () => {
  it('round-trips per-unit command toggles and army command modes across save and reload', () => {
    const savedUnitData = new Map<string, unknown>([
      ['unitType', UnitType.ARCHER],
      ['owner', 0],
      ['hp', 60],
      ['maxHp', 60],
      ['stance', UnitStance.HOLD],
      ['formation', FormationType.LINE],
      ['holdGround', true],
      ['skirmishMode', true],
      ['guardMode', true],
      ['runMode', true],
    ]);
    const sourceUnit = {
      x: 320,
      y: 280,
      state: UnitState.IDLE,
      getData: (k: string) => savedUnitData.get(k),
    };
    const saveScene = createScene({
      units: { getChildren: () => [sourceUnit] },
      unitSystem: {
        currentFormation: FormationType.LINE,
        currentStance: UnitStance.HOLD,
        formationLocked: true,
        runModeDefault: true,
      },
    });

    const save = serializeGame(saveScene) as SavedGameWithToggles;
    const savedUnit = save.units[0] as SavedUnitWithToggles;
    expect(savedUnit).toMatchObject({
      holdGround: true,
      skirmishMode: true,
      guardMode: true,
      runMode: true,
    });
    expect(save.formationLocked).toBe(true);
    expect(save.runModeDefault).toBe(true);

    const { restoredData, unit: restoredUnit } = makeRestoredUnit();
    const loadScene = createScene({
      entityFactory: { spawnBuilding: vi.fn(), spawnUnit: vi.fn(() => restoredUnit) },
      squadSystem: { applyFormation: vi.fn(), syncPositions: vi.fn() },
      unitSystem: {
        currentFormation: FormationType.BOX,
        currentStance: UnitStance.AGGRESSIVE,
        formationLocked: false,
        runModeDefault: false,
      },
    });

    deserializeGame(loadScene, save);

    expect(restoredData.get('holdGround')).toBe(true);
    expect(restoredData.get('holdPosition')).toEqual({ x: 320, y: 280 });
    expect(restoredData.get('skirmishMode')).toBe(true);
    expect(restoredData.get('guardMode')).toBe(true);
    expect(restoredData.get('runMode')).toBe(true);
    expect(loadScene.unitSystem.formationLocked).toBe(true);
    expect(loadScene.unitSystem.runModeDefault).toBe(true);
  });

  it('omits inactive command toggles and resets stale army modes when loading a legacy save', () => {
    const savedUnitData = new Map<string, unknown>([
      ['unitType', UnitType.ARCHER],
      ['owner', 0],
      ['hp', 60],
      ['maxHp', 60],
      ['stance', UnitStance.AGGRESSIVE],
      ['formation', FormationType.LINE],
    ]);
    const sourceUnit = {
      x: 200,
      y: 200,
      state: UnitState.IDLE,
      getData: (k: string) => savedUnitData.get(k),
    };
    const saveScene = createScene({
      units: { getChildren: () => [sourceUnit] },
      unitSystem: { currentFormation: FormationType.LINE, currentStance: UnitStance.AGGRESSIVE },
    });

    const save = serializeGame(saveScene) as SavedGameWithToggles;
    const savedUnit = save.units[0] as SavedUnitWithToggles;
    expect(savedUnit.holdGround).toBeUndefined();
    expect(savedUnit.skirmishMode).toBeUndefined();
    expect(savedUnit.guardMode).toBeUndefined();
    expect(savedUnit.runMode).toBeUndefined();
    expect(save.formationLocked).toBeUndefined();
    expect(save.runModeDefault).toBeUndefined();

    const { restoredData, unit: restoredUnit } = makeRestoredUnit();
    const loadScene = createScene({
      entityFactory: { spawnBuilding: vi.fn(), spawnUnit: vi.fn(() => restoredUnit) },
      squadSystem: { applyFormation: vi.fn(), syncPositions: vi.fn() },
      unitSystem: {
        currentFormation: FormationType.BOX,
        currentStance: UnitStance.HOLD,
        formationLocked: true,
        runModeDefault: true,
      },
    });
    const legacySave = createSave([
      {
        type: UnitType.ARCHER,
        owner: 0,
        x: 200,
        y: 200,
        hp: 60,
        maxHp: 60,
        state: UnitState.IDLE,
        stance: UnitStance.AGGRESSIVE,
      },
    ]);

    deserializeGame(loadScene, legacySave);

    expect(restoredData.get('holdGround')).toBeUndefined();
    expect(restoredData.get('holdPosition')).toBeUndefined();
    expect(restoredData.get('skirmishMode')).toBeUndefined();
    expect(restoredData.get('guardMode')).toBeUndefined();
    expect(restoredData.get('runMode')).toBeUndefined();
    expect(loadScene.unitSystem.formationLocked).toBe(false);
    expect(loadScene.unitSystem.runModeDefault).toBe(false);
  });
});

describe('SaveSystem command toggle validation', () => {
  const storage = new Map<string, string>();
  const save = {
    version: 1,
    timestamp: 123,
    faction: 'Romans',
    enemyFaction: 'Gauls',
    mapMode: 'Fixed Map',
    mapSize: 'Medium',
    fowEnabled: true,
    peacefulMode: false,
    treatyLength: 10,
    aiDisabled: false,
    mapSeed: 42,
    mapPreset: 'standard',
    gameTime: 0,
    currentAge: 'Village',
    ageProgress: 0,
    isAdvancing: false,
    nextAge: null,
    currentSeason: 'spring',
    seasonTimer: 0,
    resources: { wood: 500, food: 500, gold: 500 },
    population: 4,
    happiness: 100,
    gameSpeed: 1,
    units: [],
    buildings: [],
    research: { completedPlayer: [], activePlayer: null, completedAI: [] },
    aiState: {
      personality: 'balanced',
      currentAge: 'Village',
      ageProgress: 0,
      resources: { wood: 500, food: 500, gold: 500 },
      baseX: 200,
      baseY: 200,
      buildIndex: 0,
      selectedBlueprint: [],
      nextAttackTime: 0,
      lastEconomyTick: 0,
      lastBuildTick: 0,
      lastRecruitTick: 0,
      lastDefenseTick: 0,
      lastThreatCheck: 0,
      lastAttackTick: 0,
      lastTauntTime: 0,
      hasSpawnedStartingForest: false,
      personalityBonusBuildings: 0,
      aiCurrentAge: 'Village',
      aiAgeProgress: 0,
      aiIsAdvancing: false,
    },
    dominanceProgress: 0,
    playerTerritoryPercent: 0,
    gameResult: 'ongoing',
    victoryType: 'none',
  } as unknown as SaveGame;

  beforeEach(() => {
    storage.clear();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('accepts valid unit command toggles and rejects malformed ones before Continue', () => {
    const unit = {
      type: 'Archer', owner: 0, x: 12, y: 14, hp: 60, maxHp: 60,
      state: 'idle', stance: 'Hold', holdGround: true, skirmishMode: true, guardMode: true, runMode: true,
    };
    storage.set(SAVE_KEY, JSON.stringify({ ...save, units: [unit], formationLocked: true, runModeDefault: true }));
    expect(hasSave()).toBe(true);

    for (const field of ['holdGround', 'skirmishMode', 'guardMode', 'runMode'] as const) {
      storage.set(SAVE_KEY, JSON.stringify({ ...save, units: [{ ...unit, [field]: 'yes' }] }));
      expect(hasSave()).toBe(false);
      expect(loadFromLocalStorage()).toBeNull();
    }
  });

  it.each([
    ['formationLocked', 'yes'],
    ['runModeDefault', 1],
  ] as const)('rejects malformed optional army command flag %s before Continue', (field, malformed) => {
    storage.set(SAVE_KEY, JSON.stringify({ ...save, [field]: malformed }));
    expect(hasSave()).toBe(false);
    expect(loadFromLocalStorage()).toBeNull();
  });
});
