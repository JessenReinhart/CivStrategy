import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Math: {
      Vector2: class {
        constructor(public x = 0, public y = 0) {}
      },
    },
  },
}));

import {
  Age,
  BuildingType,
  FactionType,
  FormationType,
  GameResult,
  MapMode,
  MapPreset,
  MapSize,
  Season,
  UnitStance,
  UnitState,
  UnitType,
  VictoryType,
  type SaveGame,
} from '../../types';
import { deserializeGame, isCurrentSaveShape, serializeGame } from './SaveSystem';

function makeDataBag(initial: Record<string, unknown> = {}) {
  const map = new Map<string, unknown>(Object.entries(initial));
  return {
    getData: (key: string) => map.get(key),
    setData: (key: string, value: unknown) => {
      map.set(key, value);
    },
  };
}

function makeBaseSave(overrides: Partial<SaveGame> = {}): SaveGame {
  return {
    version: 1,
    timestamp: 1_700_000_000_000,
    faction: FactionType.ROMANS,
    enemyFaction: FactionType.GAULS,
    mapMode: MapMode.FIXED,
    mapSize: MapSize.MEDIUM,
    fowEnabled: true,
    peacefulMode: false,
    treatyLength: 0,
    aiDisabled: false,
    mapSeed: 42,
    mapPreset: MapPreset.STANDARD,
    gameTime: 12_000,
    currentAge: Age.VILLAGE,
    ageProgress: 0,
    isAdvancing: false,
    nextAge: null,
    currentSeason: Season.SUMMER,
    seasonTimer: 0,
    resources: { wood: 250, food: 250, gold: 150 },
    population: 1,
    happiness: 80,
    gameSpeed: 1,
    taxRate: 0,
    bloomIntensity: 1,
    units: [],
    buildings: [],
    research: {
      completedPlayer: [],
      activePlayer: null,
      completedAI: [],
      activeAI: null,
    },
    aiState: {
      personality: 'balanced',
      currentAge: Age.VILLAGE,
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
      aiCurrentAge: Age.VILLAGE,
      aiAgeProgress: 0,
      aiIsAdvancing: false,
    },
    dominanceProgress: 0,
    playerTerritoryPercent: 10,
    gameResult: GameResult.PLAYING,
    victoryType: VictoryType.CONQUEST,
    ...overrides,
  };
}

function makeMockScene(options: {
  units?: unknown[];
  buildings?: unknown[];
  trees?: unknown[];
  villagers?: unknown[];
} = {}) {
  const unitList = [...(options.units ?? [])];
  const buildingList = [...(options.buildings ?? [])];
  const treeList = [...(options.trees ?? [])];
  const villagerList = [...(options.villagers ?? [])];

  const squadSystem = {
    destroySquad: vi.fn(),
    syncPositions: vi.fn(),
    applyFormation: vi.fn(),
  };
  const unitSpatialHash = { remove: vi.fn() };
  const buildingsSpatialHash = { remove: vi.fn() };
  const pathfinder = {
    markGrid: vi.fn(),
    updateTerrainCosts: vi.fn(),
  };

  const scene = {
    faction: FactionType.ROMANS,
    enemyFaction: FactionType.GAULS,
    mapMode: MapMode.FIXED,
    mapWidth: 2048,
    mapHeight: 2048,
    isFowEnabled: true,
    peacefulMode: false,
    treatyLength: 0,
    aiDisabled: false,
    mapSeed: 42,
    mapPreset: MapPreset.STANDARD,
    gameTime: 10_000,
    currentAge: Age.VILLAGE,
    ageProgress: 0,
    isAdvancing: false,
    nextAge: null,
    currentSeason: Season.SUMMER,
    seasonTimer: 0,
    resources: { wood: 100, food: 100, gold: 100 },
    population: 0,
    maxPopulation: 8,
    happiness: 80,
    gameSpeed: 1,
    taxRate: 0,
    bloomIntensity: 1,
    dominanceProgress: 0,
    playerTerritoryPercent: 10,
    gameResult: GameResult.PLAYING,
    victoryType: '',
    units: {
      getChildren: () => unitList,
      remove: vi.fn((u: unknown) => {
        const idx = unitList.indexOf(u);
        if (idx >= 0) unitList.splice(idx, 1);
      }),
    },
    buildings: {
      getChildren: () => buildingList,
      remove: vi.fn((b: unknown) => {
        const idx = buildingList.indexOf(b);
        if (idx >= 0) buildingList.splice(idx, 1);
      }),
    },
    trees: {
      getChildren: () => treeList,
    },
    villagerSystem: {
      getAllVillagers: () => villagerList,
      destroyVillager: vi.fn((v: unknown) => {
        const idx = villagerList.indexOf(v);
        if (idx >= 0) villagerList.splice(idx, 1);
      }),
      spawnVillager: vi.fn((x: number, y: number, owner: number) => {
        const v = {
          x,
          y,
          owner,
          state: UnitState.IDLE,
          carryAmount: 0,
          carryType: null,
          jobBuilding: null,
        };
        villagerList.push(v);
        return v;
      }),
      isTownBellActive: () => false,
      setTownBellActive: vi.fn(),
    },
    entityFactory: {
      spawnBuilding: vi.fn((type: BuildingType, x: number, y: number, owner: number) => {
        const b = {
          x,
          y,
          active: true,
          visual: { destroy: vi.fn(), getData: vi.fn(() => null) },
          ...makeDataBag({ def: { type, width: 32, height: 32 }, owner, hp: 100, maxHp: 100 }),
        };
        buildingList.push(b);
        return b;
      }),
      spawnUnit: vi.fn((type: UnitType, x: number, y: number, owner: number) => {
        const u = {
          x,
          y,
          active: true,
          visual: { destroy: vi.fn(), getData: vi.fn(() => null) },
          ...makeDataBag({ unitType: type, owner, hp: 100, maxHp: 100 }),
        };
        unitList.push(u);
        return u;
      }),
    },
    squadSystem,
    unitSpatialHash,
    buildingsSpatialHash,
    pathfinder,
    economySystem: {
      assignJobs: vi.fn(),
      updateStats: vi.fn(),
      setRecentMilitaryCasualties: vi.fn(),
      getRecentMilitaryCasualties: () => 0,
    },
    researchManager: {
      getSnapshot: () => ({ completed: [], active: null }),
      getActive: () => null,
      setCompleted: vi.fn(),
      clearActiveResearch: vi.fn(),
      setActiveResearch: vi.fn(),
      rebuildSnapshotPublic: vi.fn(),
    },
    enemyAI: {
      serializeState: () => makeBaseSave().aiState,
      restoreState: vi.fn(),
    },
    inputManager: {
      clearSelection: vi.fn(),
      deselectBuilding: vi.fn(),
      restoreControlGroups: vi.fn(),
      getControlGroupEntries: () => [],
    },
    buildingManager: {
      cancelBuildMode: vi.fn(),
      isDemolishMode: false,
      toggleDemolishMode: vi.fn(),
      markTerritoryDirty: vi.fn(),
    },
    cameras: {
      main: { scrollX: 0, scrollY: 0, width: 800, height: 600, zoom: 1, centerOn: vi.fn(), setZoom: vi.fn() },
    },
    terrainSystem: {},
  };

  return { scene, squadSystem, unitSpatialHash, buildingsSpatialHash, pathfinder };
}

describe('SaveSystem reload teardown cleanup & lookup optimization', () => {
  it('destroys SquadSystem squads, attached unit/building visuals, tweens, and buildingsSpatialHash entries on load', () => {
    const unitVisualDestroy = vi.fn();
    const unitGlowStop = vi.fn();
    const unitOverlayDestroy = vi.fn();
    const vehicleStackDestroy = vi.fn();

    const preLoadUnit = {
      x: 100,
      y: 120,
      active: true,
      visual: { destroy: unitVisualDestroy },
      ...makeDataBag({
        unitType: UnitType.RAM,
        owner: 0,
        hp: 150,
        maxHp: 150,
        glowTween: { stop: unitGlowStop },
        glowOverlays: [{ destroy: unitOverlayDestroy }],
        vehicleStack: { destroy: vehicleStackDestroy },
      }),
    };

    const bldVisualDestroy = vi.fn();
    const vacantIconDestroy = vi.fn();
    const noResIconDestroy = vi.fn();
    const wallStackDestroy = vi.fn();
    const bonfireStop = vi.fn();
    const bldGlowStop = vi.fn();
    const bldOverlayDestroy = vi.fn();

    const preLoadBuilding = {
      x: 240,
      y: 260,
      active: true,
      visual: { destroy: bldVisualDestroy },
      ...makeDataBag({
        def: { type: BuildingType.LUMBER_CAMP, width: 32, height: 32 },
        owner: 0,
        hp: 200,
        maxHp: 200,
        vacantIcon: { destroy: vacantIconDestroy },
        noResIcon: { destroy: noResIconDestroy },
        wallStack: { destroy: wallStackDestroy },
        bonfireTween: { stop: bonfireStop },
        glowTween: { stop: bldGlowStop },
        glowOverlays: [{ destroy: bldOverlayDestroy }],
      }),
    };

    const { scene, squadSystem, unitSpatialHash, buildingsSpatialHash, pathfinder } = makeMockScene({
      units: [preLoadUnit],
      buildings: [preLoadBuilding],
    });

    deserializeGame(scene as never, makeBaseSave());

    expect(squadSystem.destroySquad).toHaveBeenCalledTimes(1);
    expect(squadSystem.destroySquad).toHaveBeenCalledWith(preLoadUnit);
    expect(vehicleStackDestroy).toHaveBeenCalledTimes(1);
    expect(unitGlowStop).toHaveBeenCalledTimes(1);
    expect(unitOverlayDestroy).toHaveBeenCalledTimes(1);
    expect(unitVisualDestroy).toHaveBeenCalledTimes(1);
    expect(unitSpatialHash.remove).toHaveBeenCalledWith(preLoadUnit);
    expect(preLoadUnit.getData('vehicleStack')).toBeNull();
    expect(preLoadUnit.getData('glowTween')).toBeNull();
    expect(preLoadUnit.getData('glowOverlays')).toBeNull();

    expect(pathfinder.markGrid).toHaveBeenCalledWith(240, 260, 32, 32, false);
    expect(buildingsSpatialHash.remove).toHaveBeenCalledWith(preLoadBuilding);
    expect(vacantIconDestroy).toHaveBeenCalledTimes(1);
    expect(noResIconDestroy).toHaveBeenCalledTimes(1);
    expect(wallStackDestroy).toHaveBeenCalledTimes(1);
    expect(bonfireStop).toHaveBeenCalledTimes(1);
    expect(bldGlowStop).toHaveBeenCalledTimes(1);
    expect(bldOverlayDestroy).toHaveBeenCalledTimes(1);
    expect(bldVisualDestroy).toHaveBeenCalledTimes(1);
    expect(preLoadBuilding.getData('vacantIcon')).toBeNull();
    expect(preLoadBuilding.getData('noResIcon')).toBeNull();
    expect(preLoadBuilding.getData('wallStack')).toBeNull();
    expect(preLoadBuilding.getData('bonfireTween')).toBeNull();
  });

  it('skips inactive (active === false) units and buildings during serialization even if HP is positive', () => {
    const activeUnit = {
      x: 50,
      y: 60,
      active: true,
      state: UnitState.IDLE,
      ...makeDataBag({ unitType: UnitType.PIKESMAN, owner: 0, hp: 100, maxHp: 100 }),
    };
    const inactiveUnit = {
      x: 80,
      y: 90,
      active: false,
      state: UnitState.IDLE,
      ...makeDataBag({ unitType: UnitType.ARCHER, owner: 0, hp: 80, maxHp: 80 }),
    };
    const activeBuilding = {
      x: 200,
      y: 220,
      active: true,
      ...makeDataBag({ def: { type: BuildingType.HOUSE, width: 32, height: 32 }, owner: 0, hp: 150, maxHp: 150 }),
    };
    const inactiveBuilding = {
      x: 300,
      y: 320,
      active: false,
      ...makeDataBag({ def: { type: BuildingType.BARRACKS, width: 32, height: 32 }, owner: 0, hp: 300, maxHp: 300 }),
    };

    const { scene } = makeMockScene({
      units: [activeUnit, inactiveUnit],
      buildings: [activeBuilding, inactiveBuilding],
    });

    const save = serializeGame(scene as never);

    expect(save.units).toHaveLength(1);
    expect(save.units[0].type).toBe(UnitType.PIKESMAN);
    expect(save.buildings).toHaveLength(1);
    expect(save.buildings[0].type).toBe(BuildingType.HOUSE);
  });

  it('matches resource nodes and villager jobs across integer rounding boundaries within 0.5px tolerance', () => {
    // 100.4 rounds to 100 while 100.6 rounds to 101, yet |100.4 - 100.6| = 0.2 <= 0.5.
    const liveMine = {
      x: 100.4,
      y: 200.6,
      active: true,
      ...makeDataBag({ isGoldMine: true, goldRemaining: 500, isDepleted: false, isChopped: false }),
    };
    const farMine = {
      x: 101.1,
      y: 200.6,
      active: true,
      ...makeDataBag({ isGoldMine: true, goldRemaining: 500, isDepleted: false, isChopped: false }),
    };

    const { scene } = makeMockScene({ trees: [liveMine, farMine] });

    const save = makeBaseSave({
      buildings: [
        {
          type: BuildingType.LUMBER_CAMP,
          owner: 0,
          x: 300.4,
          y: 400.6,
          hp: 100,
          maxHp: 100,
          workers: 1,
        },
      ],
      units: [
        {
          type: UnitType.VILLAGER,
          owner: 0,
          x: 102,
          y: 202,
          hp: 100,
          maxHp: 100,
          state: UnitState.WORKING,
          stance: UnitStance.HOLD,
          jobGoldMine: { x: 100.6, y: 200.4 },
        } as never,
        {
          type: UnitType.VILLAGER,
          owner: 0,
          x: 302,
          y: 402,
          hp: 100,
          maxHp: 100,
          state: UnitState.WORKING,
          stance: UnitStance.HOLD,
          jobBuilding: { type: BuildingType.LUMBER_CAMP, x: 300.6, y: 400.4 },
        } as never,
      ],
    }) as SaveGame & { resourceNodes: { goldMines: Array<{ x: number; y: number; goldRemaining: number; isDepleted: boolean; isChopped: boolean }> } };
    save.resourceNodes = {
      goldMines: [
        { x: 100.6, y: 200.4, goldRemaining: 125, isDepleted: false, isChopped: false },
      ],
    };

    deserializeGame(scene as never, save);

    expect(liveMine.getData('goldRemaining')).toBe(125);
    expect(farMine.getData('goldRemaining')).toBe(500);

    const restoredVillagers = scene.villagerSystem.getAllVillagers() as Array<{ jobBuilding: unknown; state: UnitState }>;
    expect(restoredVillagers).toHaveLength(2);
    expect(restoredVillagers[0].jobBuilding).toBe(liveMine);
    expect(restoredVillagers[0].state).toBe(UnitState.WORKING);
    expect(restoredVillagers[1].jobBuilding).toBe(scene.buildings.getChildren()[0]);
    expect(restoredVillagers[1].state).toBe(UnitState.WORKING);
  });

  it('validates unit, building, formation, and stance enums accurately with precomputed sets', () => {
    const validSave = makeBaseSave({
      currentFormation: FormationType.LINE,
      currentStance: UnitStance.AGGRESSIVE,
      units: [
        {
          type: UnitType.ARCHER,
          owner: 0,
          x: 10,
          y: 20,
          hp: 50,
          maxHp: 50,
          state: UnitState.IDLE,
          stance: UnitStance.DEFENSIVE,
          formation: FormationType.WEDGE,
        },
      ],
      buildings: [
        {
          type: BuildingType.CASTLE,
          owner: 0,
          x: 100,
          y: 100,
          hp: 1000,
          maxHp: 1000,
          workers: 0,
        },
      ],
    });
    expect(isCurrentSaveShape(validSave)).toBe(true);

    const animalUnitSave = makeBaseSave({
      units: [
        {
          type: UnitType.ANIMAL,
          owner: 0,
          x: 10,
          y: 20,
          hp: 50,
          maxHp: 50,
          state: UnitState.IDLE,
          stance: UnitStance.HOLD,
        },
      ],
    });
    expect(isCurrentSaveShape(animalUnitSave)).toBe(false);

    const invalidBuildingSave = makeBaseSave({
      buildings: [
        {
          type: 'INVALID_BUILDING' as BuildingType,
          owner: 0,
          x: 100,
          y: 100,
          hp: 100,
          maxHp: 100,
          workers: 0,
        },
      ],
    });
    expect(isCurrentSaveShape(invalidBuildingSave)).toBe(false);
  });
});
