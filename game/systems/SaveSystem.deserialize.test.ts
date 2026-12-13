import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({ default: {} }));
vi.mock('../MainScene', () => ({ MainScene: class {} }));

import { deserializeGame, sanitizeCameraViewport, serializeGame, type SerializedCameraViewport } from './SaveSystem';
import { BuildingManager } from './BuildingManager';
import { REPAIR_DURATION_MS } from '../buildingRepair';
import { BuildingType, FormationType, UnitStance, UnitState, UnitType } from '../../types';
import {
  ControlGroupRegistry,
  currentControlGroupSummaries,
  publishControlGroupSummaries,
  sanitizeControlGroups,
  type ControlGroupMember,
} from './controlGroups';
import type { MainScene } from '../MainScene';
import type { SaveGame } from '../../types';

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
    entityFactory: { spawnBuilding: vi.fn(), spawnUnit: vi.fn() },
    economySystem: { assignJobs: vi.fn(), updateStats: vi.fn() },
    cameras: { main: { centerOn: vi.fn() } },
    mapWidth: 1024,
    mapHeight: 1024,
    maxPopulation: 8,
    happiness: 100,
    ...overrides,
  };

  return scene as unknown as MainScene;
}

describe('SaveSystem load continuity', () => {
  it('rebuilds worker assignments after villagers respawn and before stats publish', () => {
    const villager = { state: UnitState.IDLE, carryAmount: 0, carryType: null };
    const spawnVillager = vi.fn(() => villager);
    const assignJobs = vi.fn();
    const updateStats = vi.fn();
    const scene = createScene({
      villagerSystem: {
        getAllVillagers: () => [],
        destroyVillager: vi.fn(),
        spawnVillager,
      },
      economySystem: { assignJobs, updateStats },
    });

    const save = createSave([{
      type: UnitType.VILLAGER,
      owner: 0,
      x: 120,
      y: 140,
      hp: 100,
      maxHp: 100,
      state: UnitState.WORKING,
    } as SaveGame['units'][number]]);

    deserializeGame(scene, save);

    expect(spawnVillager).toHaveBeenCalledTimes(1);
    expect(villager.state).toBe(UnitState.IDLE);
    expect(assignJobs).toHaveBeenCalledTimes(1);
    expect(updateStats).toHaveBeenCalledTimes(1);
    expect(spawnVillager.mock.invocationCallOrder[0]).toBeLessThan(assignJobs.mock.invocationCallOrder[0]);
    expect(assignJobs.mock.invocationCallOrder[0]).toBeLessThan(updateStats.mock.invocationCallOrder[0]);
  });

  it('restores saved game speed across simulation, physics, and tween clocks', () => {
    const physics = { world: { timeScale: 1 / 0.75 } };
    const tweens = { timeScale: 0.75 };
    const scene = createScene({ gameSpeed: 0.75, physics, tweens });
    const save = createSave();
    save.gameSpeed = 2;

    deserializeGame(scene, save);

    expect(scene.gameSpeed).toBe(2);
    expect(physics.world.timeScale).toBe(0.5);
    expect(tweens.timeScale).toBe(2);
  });

  it('round-trips gathered villager carry without exposing it to job reassignment first', () => {
    const sourceVillager = {
      owner: 0,
      x: 180,
      y: 220,
      state: UnitState.GATHERING,
      carryAmount: 7,
      carryType: 'wood' as const,
    };
    const sourceScene = createScene({
      faction: 'Romans',
      enemyFaction: 'Gauls',
      mapMode: 'Fixed Map',
      isFowEnabled: true,
      peacefulMode: false,
      treatyLength: 300_000,
      aiDisabled: false,
      mapSeed: 42,
      mapPreset: 'standard',
      gameTime: 12_000,
      currentAge: 'Village',
      ageProgress: 0,
      isAdvancing: false,
      nextAge: null,
      currentSeason: 'Spring',
      seasonTimer: 500,
      resources: { wood: 100, food: 100, gold: 100 },
      population: 1,
      happiness: 70,
      gameSpeed: 1,
      taxRate: 0,
      bloomIntensity: 1,
      dominanceProgress: 0,
      playerTerritoryPercent: 0,
      gameResult: null,
      victoryType: null,
      villagerSystem: {
        getAllVillagers: () => [sourceVillager],
        destroyVillager: vi.fn(),
        spawnVillager: vi.fn(),
      },
    });

    const save = serializeGame(sourceScene);
    const savedVillager = save.units.find((unit) => unit.type === UnitType.VILLAGER) as SaveGame['units'][number] & {
      carryAmount?: number;
      carryType?: 'wood' | 'food' | 'gold' | null;
    };
    expect(savedVillager).toMatchObject({
      state: UnitState.CARRYING,
      carryAmount: 7,
      carryType: 'wood',
    });

    const restoredVillager = { state: UnitState.IDLE, carryAmount: 0, carryType: null as 'wood' | 'food' | 'gold' | null };
    const spawnVillager = vi.fn(() => restoredVillager);
    const assignJobs = vi.fn();
    const loadScene = createScene({
      villagerSystem: {
        getAllVillagers: () => [],
        destroyVillager: vi.fn(),
        spawnVillager,
      },
      economySystem: { assignJobs, updateStats: vi.fn() },
    });

    deserializeGame(loadScene, save);

    expect(restoredVillager).toMatchObject({
      state: UnitState.CARRYING,
      carryAmount: 7,
      carryType: 'wood',
    });
    expect(assignJobs).toHaveBeenCalledTimes(1);
  });

  it('keeps older version-1 villager saves without carry fields backward-compatible', () => {
    const restoredVillager = { state: UnitState.IDLE, carryAmount: 0, carryType: null };
    const scene = createScene({
      villagerSystem: {
        getAllVillagers: () => [],
        destroyVillager: vi.fn(),
        spawnVillager: vi.fn(() => restoredVillager),
      },
    });
    const oldSave = createSave([{
      type: UnitType.VILLAGER,
      owner: 0,
      x: 120,
      y: 140,
      hp: 100,
      maxHp: 100,
      state: UnitState.CARRYING,
    } as SaveGame['units'][number]]);

    deserializeGame(scene, oldSave);

    expect(restoredVillager).toEqual({
      state: UnitState.IDLE,
      carryAmount: 0,
      carryType: null,
    });
  });

  it('clears player selection before destroying entities from the current world', () => {
    const clearSelection = vi.fn();
    const deselectBuilding = vi.fn();
    const removeUnit = vi.fn();
    const removeBuilding = vi.fn();
    const oldUnit = { getData: vi.fn(), visual: undefined };
    const oldBuilding = { getData: vi.fn(() => undefined), visual: undefined };

    const scene = createScene({
      inputManager: { clearSelection, deselectBuilding },
      units: { getChildren: () => [oldUnit], remove: removeUnit },
      buildings: { getChildren: () => [oldBuilding], remove: removeBuilding },
    });

    deserializeGame(scene, createSave());

    expect(clearSelection).toHaveBeenCalledTimes(1);
    expect(deselectBuilding).toHaveBeenCalledTimes(1);
    expect(removeUnit).toHaveBeenCalledTimes(1);
    expect(removeBuilding).toHaveBeenCalledTimes(1);
    expect(clearSelection.mock.invocationCallOrder[0]).toBeLessThan(removeUnit.mock.invocationCallOrder[0]);
    expect(deselectBuilding.mock.invocationCallOrder[0]).toBeLessThan(removeBuilding.mock.invocationCallOrder[0]);
  });

  it('round-trips partial and depleted finite gold mines without replenishing them', () => {
    const partialData: Record<string, unknown> = {
      isGoldMine: true,
      goldRemaining: 37,
      isDepleted: false,
      isChopped: false,
    };
    const depletedData: Record<string, unknown> = {
      isGoldMine: true,
      goldRemaining: 0,
      isDepleted: true,
      isChopped: true,
      depletedAt: 8_000,
    };
    const sourceMines = [
      { x: 240, y: 360, getData: (key: string) => partialData[key] },
      { x: 640, y: 480, getData: (key: string) => depletedData[key] },
    ];
    const sourceScene = createScene({
      faction: 'Romans',
      enemyFaction: 'Gauls',
      mapMode: 'Fixed Map',
      isFowEnabled: true,
      peacefulMode: false,
      treatyLength: 300_000,
      aiDisabled: false,
      mapSeed: 42,
      mapPreset: 'standard',
      gameTime: 12_000,
      currentAge: 'Village',
      ageProgress: 0,
      isAdvancing: false,
      nextAge: null,
      currentSeason: 'Spring',
      seasonTimer: 500,
      resources: { wood: 100, food: 100, gold: 163 },
      population: 1,
      happiness: 70,
      gameSpeed: 1,
      taxRate: 0,
      bloomIntensity: 1,
      dominanceProgress: 0,
      playerTerritoryPercent: 0,
      gameResult: null,
      victoryType: null,
      trees: { getChildren: () => sourceMines },
    });

    const save = serializeGame(sourceScene) as SaveGame & {
      resourceNodes?: {
        goldMines: Array<{
          x: number;
          y: number;
          goldRemaining: number;
          isDepleted: boolean;
          isChopped: boolean;
          depletedAt?: number;
        }>;
      };
    };
    expect(save.resourceNodes?.goldMines).toEqual([
      { x: 240, y: 360, goldRemaining: 37, isDepleted: false, isChopped: false, depletedAt: undefined },
      { x: 640, y: 480, goldRemaining: 0, isDepleted: true, isChopped: true, depletedAt: 8_000 },
    ]);

    const partialSetData = vi.fn();
    const depletedSetData = vi.fn();
    const setTexture = vi.fn();
    const setTint = vi.fn();
    const setScale = vi.fn();
    const restoredMines = [
      {
        x: 240,
        y: 360,
        getData: (key: string) => key === 'isGoldMine',
        setData: partialSetData,
      },
      {
        x: 640,
        y: 480,
        getData: (key: string) => key === 'isGoldMine',
        setData: depletedSetData,
        visual: { active: true, setTexture, setTint, setScale },
      },
    ];
    const loadScene = createScene({ trees: { getChildren: () => restoredMines } });

    deserializeGame(loadScene, save);

    expect(partialSetData).toHaveBeenCalledWith('goldRemaining', 37);
    expect(partialSetData).toHaveBeenCalledWith('isDepleted', false);
    expect(partialSetData).toHaveBeenCalledWith('isChopped', false);
    expect(depletedSetData).toHaveBeenCalledWith('goldRemaining', 0);
    expect(depletedSetData).toHaveBeenCalledWith('isDepleted', true);
    expect(depletedSetData).toHaveBeenCalledWith('isChopped', true);
    expect(depletedSetData).toHaveBeenCalledWith('depletedAt', 8_000);
    expect(setTexture).toHaveBeenCalledWith('stump');
    expect(setTint).toHaveBeenCalledWith(0xffffff);
    expect(setScale).toHaveBeenCalledWith(0.075);
  });

  it('keeps older version-1 saves without resource-node state backward-compatible', () => {
    const setData = vi.fn();
    const scene = createScene({
      trees: {
        getChildren: () => [{
          x: 240,
          y: 360,
          getData: (key: string) => key === 'isGoldMine',
          setData,
        }],
      },
    });

    deserializeGame(scene, createSave());

    expect(setData).not.toHaveBeenCalled();
  });

  it('preserves a Barracks rally waypoint through a save/load round trip', () => {
    const waypoint = { x: 640, y: 720 };
    const sourceBarracks = {
      x: 300,
      y: 320,
      getData: vi.fn((key: string) => ({
        def: { type: BuildingType.BARRACKS },
        owner: 0,
        hp: 500,
        maxHp: 500,
        workers: 0,
        waypoint,
      })[key]),
    };
    const sourceScene = createScene({
      faction: 'Romans',
      enemyFaction: 'Gauls',
      mapMode: 'Fixed Map',
      isFowEnabled: true,
      peacefulMode: false,
      treatyLength: 300_000,
      aiDisabled: false,
      mapSeed: 42,
      mapPreset: 'standard',
      gameTime: 12_000,
      currentAge: 'Village',
      ageProgress: 0,
      isAdvancing: false,
      nextAge: null,
      currentSeason: 'Spring',
      seasonTimer: 500,
      resources: { wood: 100, food: 100, gold: 100 },
      population: 4,
      happiness: 70,
      gameSpeed: 1,
      taxRate: 0,
      bloomIntensity: 1,
      dominanceProgress: 0,
      playerTerritoryPercent: 0,
      gameResult: null,
      victoryType: null,
      buildings: { getChildren: () => [sourceBarracks], remove: vi.fn() },
    });

    const save = serializeGame(sourceScene);
    const savedBarracks = save.buildings[0] as SaveGame['buildings'][number] & {
      waypoint?: { x: number; y: number };
    };
    expect(savedBarracks.waypoint).toEqual(waypoint);

    const setData = vi.fn();
    const setWaypoint = vi.fn();
    const restoredBarracks = { setData, setWaypoint };
    const loadScene = createScene({
      entityFactory: {
        spawnBuilding: vi.fn(() => restoredBarracks),
        spawnUnit: vi.fn(),
      },
    });

    deserializeGame(loadScene, save);

    expect(setData).toHaveBeenCalledWith('waypoint', waypoint);
    // The rally flag is a projection of the saved data: it must be redrawn silently after reload.
    expect(setWaypoint).toHaveBeenCalledWith(waypoint.x, waypoint.y, true);
  });

  describe('building damage and repair', () => {
    function makeLiveBuilding(initial: Record<string, unknown>) {
      const data = new Map<string, unknown>(Object.entries(initial));
      const barFill = { scaleX: 1, fillColor: 0x22c55e };
      const hpBar = { visible: false, setVisible: vi.fn(function (this: { visible: boolean }, v: boolean) { this.visible = v; }), getByName: () => barFill };
      return {
        x: 300,
        y: 320,
        barFill,
        hpBar,
        visual: { getData: (key: string) => (key === 'hpBar' ? hpBar : undefined) },
        getData: (key: string) => data.get(key),
        setData: vi.fn((key: string, value: unknown) => { data.set(key, value); return value; }),
      };
    }

    const houseDef = { type: BuildingType.HOUSE, name: 'House', cost: { wood: 100, food: 0, gold: 0 }, maxHp: 200 };

    function saveSceneWith(building: ReturnType<typeof makeLiveBuilding>, gameTime: number) {
      return createScene({
        faction: 'Romans', enemyFaction: 'Gauls', mapMode: 'Fixed Map', isFowEnabled: true,
        peacefulMode: false, treatyLength: 0, aiDisabled: true, mapSeed: 42, mapPreset: 'standard',
        gameTime, currentAge: 'Village', ageProgress: 0, isAdvancing: false, nextAge: null,
        currentSeason: 'Spring', seasonTimer: 0, resources: { wood: 500, food: 500, gold: 500 },
        population: 0, happiness: 70, gameSpeed: 1, taxRate: 0, bloomIntensity: 1,
        dominanceProgress: 0, playerTerritoryPercent: 0, gameResult: null, victoryType: null,
        buildings: { getChildren: () => [building], remove: vi.fn() },
      });
    }

    function loadInto(save: SaveGame) {
      const restored = makeLiveBuilding({ def: houseDef, owner: 0, constructionComplete: true });
      const live: unknown[] = [];
      const scene = createScene({
        entityFactory: { spawnBuilding: vi.fn(() => { live.push(restored); return restored; }), spawnUnit: vi.fn() },
        buildings: { getChildren: () => live, remove: vi.fn() },
        feedbackSystem: { notifyBuildingRepaired: vi.fn() },
      });
      deserializeGame(scene, save);
      return { restored, scene };
    }

    it('keeps a Barracks training queue and its progress across save and reload', () => {
      const barracksDef = { type: BuildingType.BARRACKS, name: 'Barracks', cost: { wood: 150, food: 0, gold: 50 }, maxHp: 400 };
      const queue = [
        { type: 'Pikesman', remainingMs: 3_500 },
        { type: 'Archer', remainingMs: 8_000 },
      ];
      const source = makeLiveBuilding({ def: barracksDef, owner: 0, hp: 400, maxHp: 400, trainQueue: queue });
      const save = serializeGame(saveSceneWith(source, 10_000));

      const restored = makeLiveBuilding({ def: barracksDef, owner: 0 });
      const live: unknown[] = [];
      const scene = createScene({
        entityFactory: { spawnBuilding: vi.fn(() => { live.push(restored); return restored; }), spawnUnit: vi.fn() },
        buildings: { getChildren: () => live, remove: vi.fn() },
        feedbackSystem: { notifyBuildingRepaired: vi.fn() },
      });
      deserializeGame(scene, save);
      expect(restored.getData('trainQueue')).toEqual(queue);
    });

    it('resumes an active repair on the loaded simulation clock without crediting time spent outside the game', () => {
      const source = makeLiveBuilding({
        def: houseDef, owner: 0, hp: 50, maxHp: 200, workers: 0,
        constructionComplete: true, repairing: true, repairLastTick: 39_000,
      });
      const save = serializeGame(saveSceneWith(source, 40_000));
      expect((save.buildings[0] as { repairing?: boolean }).repairing).toBe(true);

      const { restored, scene } = loadInto(save);
      expect(restored.getData('hp')).toBe(50);
      expect(restored.getData('repairing')).toBe(true);
      expect(restored.getData('repairLastTick')).toBe(40_000);

      // Damage is visible immediately after load, not only after the next hit.
      expect(restored.barFill.scaleX).toBeCloseTo(0.25, 5);
      expect(restored.barFill.fillColor).toBe(0xef4444);
      expect(restored.hpBar.setVisible).toHaveBeenLastCalledWith(true);

      // Drive the real repair system on the restored building: the first tick
      // at the loaded clock grants nothing, then progress tracks simulated time.
      const manager = Object.create(BuildingManager.prototype) as BuildingManager;
      Object.assign(manager as unknown as Record<string, unknown>, { scene });
      const tick = () => (manager as unknown as { updateRepairs(): void }).updateRepairs();
      tick();
      expect(restored.getData('hp')).toBe(50);
      expect((scene as unknown as { resources: { wood: number } }).resources.wood).toBe(500);

      (scene as unknown as { gameTime: number }).gameTime = 40_000 + REPAIR_DURATION_MS / 4;
      tick();
      expect(restored.getData('hp')).toBeCloseTo(100, 5);
      expect((scene as unknown as { resources: { wood: number } }).resources.wood).toBeCloseTo(475, 5);
      expect(restored.barFill.scaleX).toBeCloseTo(0.5, 5);
    });

    it('keeps the damage-warning latch armed for a badly damaged building so reload does not re-announce it', () => {
      const source = makeLiveBuilding({ def: houseDef, owner: 0, hp: 60, maxHp: 200, workers: 0, constructionComplete: true });
      const { restored } = loadInto(serializeGame(saveSceneWith(source, 40_000)));
      expect(restored.getData('_healthWarned')).toBe(true);
      expect(restored.getData('repairing')).toBeUndefined();
    });

    it('loads older saves without repair fields with repair inactive and full-HP bars hidden', () => {
      const save = createSave();
      save.buildings = [{ type: BuildingType.HOUSE, owner: 0, x: 300, y: 320, hp: 200, maxHp: 200, workers: 0 }];
      const { restored } = loadInto(save);
      expect(restored.getData('repairing')).toBeUndefined();
      expect(restored.getData('_healthWarned')).toBeUndefined();
      expect(restored.barFill.scaleX).toBe(1);
      expect(restored.hpBar.setVisible).toHaveBeenLastCalledWith(false);
    });

    it('does not resume repair on an enemy building or a building already at full HP', () => {
      const enemySave = createSave();
      enemySave.buildings = [{ type: BuildingType.HOUSE, owner: 1, x: 300, y: 320, hp: 50, maxHp: 200, workers: 0, repairing: true } as SaveGame['buildings'][number]];
      expect(loadInto(enemySave).restored.getData('repairing')).toBeUndefined();

      const fullSave = createSave();
      fullSave.buildings = [{ type: BuildingType.HOUSE, owner: 0, x: 300, y: 320, hp: 200, maxHp: 200, workers: 0, repairing: true } as SaveGame['buildings'][number]];
      expect(loadInto(fullSave).restored.getData('repairing')).toBeUndefined();
    });
  });

  describe('control group save/load continuity', () => {
    interface FakeMilitaryUnit extends ControlGroupMember {
      x: number;
      y: number;
      owner: number;
      unitType: UnitType;
      active: boolean;
      state: UnitState;
      getData: (key: string) => unknown;
      setData: (key: string, value: unknown) => void;
    }

    function makeMilitaryUnit(type: UnitType, owner: number, x: number, y: number): FakeMilitaryUnit {
      const data = new Map<string, unknown>([
        ['unitType', type],
        ['owner', owner],
        ['hp', 100],
        ['maxHp', 100],
        ['stance', UnitStance.HOLD],
      ]);
      return {
        x,
        y,
        owner,
        unitType: type,
        active: true,
        state: UnitState.IDLE,
        visual: { x, y, getData: () => undefined } as unknown as { x: number; y: number },
        getData: (key: string) => data.get(key),
        setData: (key: string, value: unknown) => {
          data.set(key, value);
        },
      };
    }

    function makeControlGroupInputManager() {
      const registry = new ControlGroupRegistry<FakeMilitaryUnit>();
      return {
        registry,
        clearSelection: vi.fn(),
        deselectBuilding: vi.fn(),
        getControlGroupEntries: () => registry.entries(),
        restoreControlGroups: (entries: ReadonlyArray<{ slot: number; members: readonly FakeMilitaryUnit[] }>) => {
          registry.clear();
          for (const { slot, members } of entries) {
            registry.assign(slot, members);
          }
          publishControlGroupSummaries(registry.summaries());
        },
      };
    }

    it('preserves player control groups and multi-group memberships across save and reload', () => {
      const pikesman = makeMilitaryUnit(UnitType.PIKESMAN, 0, 120, 160);
      const archer = makeMilitaryUnit(UnitType.ARCHER, 0, 150, 180);
      const enemy = makeMilitaryUnit(UnitType.PIKESMAN, 1, 500, 500);
      const sourceInput = makeControlGroupInputManager();
      sourceInput.registry.assign(1, [pikesman, archer]);
      sourceInput.registry.assign(3, [archer]);

      const saveScene = createScene({
        faction: 'Rome', enemyFaction: 'Carthage',
        mapMode: 'fixed', mapWidth: 2048, mapHeight: 2048, isFowEnabled: false,
        peacefulMode: false, treatyLength: 0, aiDisabled: true, mapSeed: 42, mapPreset: 'standard',
        gameTime: 15_000, currentAge: 'Village', ageProgress: 0, isAdvancing: false, nextAge: null,
        currentSeason: 'Spring', seasonTimer: 0, resources: { wood: 200, food: 200, gold: 200 },
        population: 3, happiness: 70, gameSpeed: 1, taxRate: 0, bloomIntensity: 1,
        dominanceProgress: 0, playerTerritoryPercent: 0, gameResult: null, victoryType: null,
        units: { getChildren: () => [pikesman, archer, enemy], remove: vi.fn() },
        villagerSystem: {
          getAllVillagers: () => [{ x: 200, y: 200, owner: 0, state: UnitState.IDLE, carryAmount: 0, carryType: null }],
          destroyVillager: vi.fn(),
          spawnVillager: vi.fn(),
        },
        inputManager: sourceInput,
      });

      const save = serializeGame(saveScene);
      expect((save as SaveGame & { controlGroups?: unknown }).controlGroups).toEqual([
        { slot: 1, unitIndices: [0, 1] },
        { slot: 3, unitIndices: [1] },
      ]);

      const spawned: FakeMilitaryUnit[] = [];
      const targetInput = makeControlGroupInputManager();
      const loadScene = createScene({
        entityFactory: {
          spawnBuilding: vi.fn(),
          spawnUnit: vi.fn((type: UnitType, x: number, y: number, owner: number) => {
            const unit = makeMilitaryUnit(type, owner, x, y);
            spawned.push(unit);
            return unit;
          }),
        },
        villagerSystem: {
          getAllVillagers: () => [],
          destroyVillager: vi.fn(),
          spawnVillager: vi.fn((x: number, y: number, owner: number) => ({ x, y, owner, state: UnitState.IDLE })),
        },
        inputManager: targetInput,
      });

      deserializeGame(loadScene, save);

      expect(targetInput.registry.recall(1, 100)?.units).toEqual([spawned[0], spawned[1]]);
      expect(targetInput.registry.recall(3, 200)?.units).toEqual([spawned[1]]);
      expect(currentControlGroupSummaries()).toEqual([
        { slot: 1, count: 2, leadType: UnitType.PIKESMAN },
        { slot: 3, count: 1, leadType: UnitType.ARCHER },
      ]);
    });

    it('clears stale control groups when loading a legacy save without controlGroups', () => {
      const targetInput = makeControlGroupInputManager();
      targetInput.registry.assign(1, [makeMilitaryUnit(UnitType.PIKESMAN, 0, 10, 10)]);
      publishControlGroupSummaries(targetInput.registry.summaries());
      expect(currentControlGroupSummaries()).toHaveLength(1);

      const legacySave = createSave();
      const loadScene = createScene({ inputManager: targetInput });
      deserializeGame(loadScene, legacySave);

      expect(targetInput.registry.has(1)).toBe(false);
      expect(currentControlGroupSummaries()).toEqual([]);
    });

    it('drops invalid slots, out-of-range indices, enemy units, and villagers during restore', () => {
      expect(sanitizeControlGroups([
        { slot: 0, unitIndices: [0] },
        { slot: 10, unitIndices: [0] },
        { slot: 2, unitIndices: [-1, 1.5, 99, 0, 0] },
        { slot: 2, unitIndices: [1] },
      ], 3)).toEqual([
        { slot: 2, unitIndices: [0] },
      ]);

      const save = createSave() as SaveGame & { controlGroups?: Array<{ slot: number; unitIndices: number[] }> };
      save.units = [
        { type: UnitType.PIKESMAN, owner: 0, x: 100, y: 100, hp: 100, maxHp: 100, state: UnitState.IDLE, stance: UnitStance.HOLD },
        { type: UnitType.PIKESMAN, owner: 1, x: 200, y: 200, hp: 100, maxHp: 100, state: UnitState.IDLE, stance: UnitStance.HOLD },
        { type: UnitType.VILLAGER, owner: 0, x: 150, y: 150, hp: 100, maxHp: 100, state: UnitState.IDLE, stance: UnitStance.HOLD },
      ];
      save.controlGroups = [
        { slot: 1, unitIndices: [0, 1, 2, 99] },
        { slot: 4, unitIndices: [1, 2] },
      ];

      const spawned: FakeMilitaryUnit[] = [];
      const targetInput = makeControlGroupInputManager();
      const loadScene = createScene({
        entityFactory: {
          spawnBuilding: vi.fn(),
          spawnUnit: vi.fn((type: UnitType, x: number, y: number, owner: number) => {
            const unit = makeMilitaryUnit(type, owner, x, y);
            spawned.push(unit);
            return unit;
          }),
        },
        villagerSystem: {
          getAllVillagers: () => [],
          destroyVillager: vi.fn(),
          spawnVillager: vi.fn((x: number, y: number, owner: number) => ({ x, y, owner, state: UnitState.IDLE })),
        },
        inputManager: targetInput,
      });

      deserializeGame(loadScene, save);

      expect(targetInput.registry.recall(1, 100)?.units).toEqual([spawned[0]]);
      expect(targetInput.registry.has(4)).toBe(false);
    });
  });

  describe('camera viewport persistence', () => {
    it('preserves camera center and zoom across save and reload and syncs uiCamera', () => {
      const saveScene = createScene({
        faction: 'Rome', enemyFaction: 'Carthage',
        mapMode: 'fixed', mapWidth: 2048, mapHeight: 2048, isFowEnabled: false,
        peacefulMode: false, treatyLength: 0, aiDisabled: true, mapSeed: 42, mapPreset: 'standard',
        gameTime: 25_000, currentAge: 'Village', ageProgress: 0, isAdvancing: false, nextAge: null,
        currentSeason: 'Spring', seasonTimer: 0, resources: { wood: 200, food: 200, gold: 200 },
        population: 2, happiness: 70, gameSpeed: 1, taxRate: 0, bloomIntensity: 1,
        dominanceProgress: 0, playerTerritoryPercent: 0, gameResult: null, victoryType: null,
        cameras: {
          main: {
            scrollX: 420,
            scrollY: 180,
            width: 1280,
            height: 720,
            zoom: 1.5,
            centerOn: vi.fn(),
            setZoom: vi.fn(),
          },
        },
      });

      const save = serializeGame(saveScene) as SaveGame & { camera?: SerializedCameraViewport };
      expect(save.camera).toEqual({ x: 1060, y: 540, zoom: 1.5 });

      const loadMainCam = {
        scrollX: 0,
        scrollY: 0,
        width: 1280,
        height: 720,
        zoom: 1,
        setZoom: vi.fn(function (this: { zoom: number }, z: number) { this.zoom = z; }),
        centerOn: vi.fn(function (this: { scrollX: number; scrollY: number; width: number; height: number }, x: number, y: number) {
          this.scrollX = x - this.width * 0.5;
          this.scrollY = y - this.height * 0.5;
        }),
      };
      const loadUiCam = { scrollX: 0, scrollY: 0, zoom: 1 };
      const loadScene = createScene({
        cameras: { main: loadMainCam },
        uiCamera: loadUiCam,
      });

      deserializeGame(loadScene, save);

      expect(loadMainCam.setZoom).toHaveBeenCalledWith(1.5);
      expect(loadMainCam.centerOn).toHaveBeenCalledWith(1060, 540);
      expect(loadUiCam.zoom).toBe(1.5);
      expect(loadUiCam.scrollX).toBe(420);
      expect(loadUiCam.scrollY).toBe(180);
    });

    it('clamps extreme zoom values and falls back to map center for legacy or malformed camera payloads', () => {
      expect(sanitizeCameraViewport({ x: 100, y: 200, zoom: 0.1 })).toEqual({ x: 100, y: 200, zoom: 0.5 });
      expect(sanitizeCameraViewport({ x: 100, y: 200, zoom: 8 })).toEqual({ x: 100, y: 200, zoom: 2 });
      expect(sanitizeCameraViewport({ x: Number.NaN, y: 200, zoom: 1 })).toBeNull();
      expect(sanitizeCameraViewport({ x: 100, y: 200, zoom: 0 })).toBeNull();
      expect(sanitizeCameraViewport(undefined)).toBeNull();

      const legacySave = createSave();
      const legacyCam = { centerOn: vi.fn(), setZoom: vi.fn() };
      deserializeGame(createScene({ mapWidth: 2048, mapHeight: 2048, cameras: { main: legacyCam } }), legacySave);
      expect(legacyCam.setZoom).not.toHaveBeenCalled();
      expect(legacyCam.centerOn).toHaveBeenCalledWith(0, 1024);

      const malformedSave = createSave() as SaveGame & { camera?: unknown };
      malformedSave.camera = { x: 100, y: Number.POSITIVE_INFINITY, zoom: -2 };
      const fallbackCam = { centerOn: vi.fn(), setZoom: vi.fn() };
      deserializeGame(createScene({ mapWidth: 2048, mapHeight: 2048, cameras: { main: fallbackCam } }), malformedSave);
      expect(fallbackCam.setZoom).not.toHaveBeenCalled();
      expect(fallbackCam.centerOn).toHaveBeenCalledWith(0, 1024);
    });
  });

  describe('gold mine worker save/load continuity', () => {
    function makeGoldMine(x: number, y: number, goldRemaining: number, isDepleted = false) {
      const data = new Map<string, unknown>([
        ['isGoldMine', true],
        ['goldRemaining', goldRemaining],
        ['isDepleted', isDepleted],
        ['isChopped', isDepleted],
        ['depletedAt', isDepleted ? 12_000 : 0],
      ]);
      return {
        x,
        y,
        active: true,
        getData: (key: string) => data.get(key),
        setData: (key: string, value: unknown) => {
          data.set(key, value);
        },
      };
    }

    function makeTownCenter(x: number, y: number, owner = 0) {
      const data = new Map<string, unknown>([
        ['def', { type: BuildingType.TOWN_CENTER, width: 4, height: 4 }],
        ['owner', owner],
        ['hp', 1200],
        ['maxHp', 1200],
      ]);
      return {
        x,
        y,
        active: true,
        getData: (key: string) => data.get(key),
        setData: (key: string, value: unknown) => {
          data.set(key, value);
        },
      };
    }

    it('preserves active and carrying gold mine worker assignments across save and reload', () => {
      const sourceMineA = makeGoldMine(320, 410, 120, false);
      const sourceMineB = makeGoldMine(520, 460, 80, false);
      const minerActive = {
        owner: 0,
        x: 325,
        y: 412,
        state: UnitState.GATHERING,
        carryAmount: 0,
        carryType: 'gold' as const,
        jobBuilding: sourceMineA,
      };
      const minerCarrying = {
        owner: 0,
        x: 420,
        y: 380,
        state: UnitState.CARRYING,
        carryAmount: 4,
        carryType: 'gold' as const,
        jobBuilding: sourceMineB,
      };
      sourceMineA.setData('assignedWorker', minerActive);
      sourceMineB.setData('assignedWorker', minerCarrying);

      const saveScene = createScene({
        faction: 'Romans',
        enemyFaction: 'Gauls',
        mapMode: 'Fixed Map',
        isFowEnabled: false,
        peacefulMode: false,
        treatyLength: 0,
        aiDisabled: true,
        mapSeed: 42,
        mapPreset: 'standard',
        gameTime: 24_000,
        currentAge: 'Village',
        ageProgress: 0,
        isAdvancing: false,
        nextAge: null,
        currentSeason: 'Spring',
        seasonTimer: 0,
        resources: { wood: 200, food: 200, gold: 150 },
        population: 2,
        happiness: 70,
        gameSpeed: 1,
        taxRate: 0,
        bloomIntensity: 1,
        dominanceProgress: 0,
        playerTerritoryPercent: 0,
        gameResult: null,
        victoryType: null,
        trees: { getChildren: () => [sourceMineA, sourceMineB] },
        villagerSystem: {
          getAllVillagers: () => [minerActive, minerCarrying],
          destroyVillager: vi.fn(),
          spawnVillager: vi.fn(),
        },
      });

      const save = serializeGame(saveScene);

      const loadMineA = makeGoldMine(320, 410, 200, false);
      const loadMineB = makeGoldMine(520, 460, 200, false);
      // Simulate a stale reservation left on a mine prior to reload
      loadMineA.setData('assignedWorker', { stale: true });

      const restoredVillagers: Array<Record<string, unknown>> = [];
      const loadScene = createScene({
        trees: { getChildren: () => [loadMineA, loadMineB] },
        villagerSystem: {
          getAllVillagers: () => [],
          destroyVillager: vi.fn(),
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
            restoredVillagers.push(v);
            return v;
          }),
        },
      });

      deserializeGame(loadScene, save);

      expect(restoredVillagers).toHaveLength(2);
      expect(restoredVillagers[0]).toMatchObject({
        state: UnitState.WORKING,
        carryAmount: 0,
        jobBuilding: loadMineA,
      });
      expect(loadMineA.getData('assignedWorker')).toBe(restoredVillagers[0]);
      expect(loadMineA.getData('goldRemaining')).toBe(120);

      expect(restoredVillagers[1]).toMatchObject({
        state: UnitState.CARRYING,
        carryAmount: 4,
        carryType: 'gold',
        jobBuilding: loadMineB,
      });
      expect(loadMineB.getData('assignedWorker')).toBe(restoredVillagers[1]);
      expect(loadMineB.getData('goldRemaining')).toBe(80);
    });

    it('reconnects a depleted mine only while the villager is hauling its final gold load', () => {
      const depletedMineCarry = makeGoldMine(300, 300, 0, true);
      const depletedMineEmpty = makeGoldMine(450, 300, 0, true);
      const villagerFinalLoad = {
        owner: 0,
        x: 280,
        y: 300,
        state: UnitState.CARRYING,
        carryAmount: 2,
        carryType: 'gold' as const,
        jobBuilding: depletedMineCarry,
      };
      const villagerNoCarry = {
        owner: 0,
        x: 455,
        y: 300,
        state: UnitState.WORKING,
        carryAmount: 0,
        carryType: null,
        jobBuilding: depletedMineEmpty,
      };

      const saveScene = createScene({
        faction: 'Romans',
        enemyFaction: 'Gauls',
        mapMode: 'Fixed Map',
        isFowEnabled: false,
        peacefulMode: false,
        treatyLength: 0,
        aiDisabled: true,
        mapSeed: 42,
        mapPreset: 'standard',
        gameTime: 30_000,
        currentAge: 'Village',
        ageProgress: 0,
        isAdvancing: false,
        nextAge: null,
        currentSeason: 'Spring',
        seasonTimer: 0,
        resources: { wood: 200, food: 200, gold: 150 },
        population: 2,
        happiness: 70,
        gameSpeed: 1,
        taxRate: 0,
        bloomIntensity: 1,
        dominanceProgress: 0,
        playerTerritoryPercent: 0,
        gameResult: null,
        victoryType: null,
        trees: { getChildren: () => [depletedMineCarry, depletedMineEmpty] },
        villagerSystem: {
          getAllVillagers: () => [villagerFinalLoad, villagerNoCarry],
          destroyVillager: vi.fn(),
          spawnVillager: vi.fn(),
        },
      });

      const save = serializeGame(saveScene);

      const loadMineCarry = makeGoldMine(300, 300, 200, false);
      const loadMineEmpty = makeGoldMine(450, 300, 200, false);
      const restoredVillagers: Array<Record<string, unknown>> = [];
      const loadScene = createScene({
        trees: { getChildren: () => [loadMineCarry, loadMineEmpty] },
        villagerSystem: {
          getAllVillagers: () => [],
          destroyVillager: vi.fn(),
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
            restoredVillagers.push(v);
            return v;
          }),
        },
      });

      deserializeGame(loadScene, save);

      expect(restoredVillagers[0]).toMatchObject({
        state: UnitState.CARRYING,
        carryAmount: 2,
        carryType: 'gold',
        jobBuilding: loadMineCarry,
      });
      expect(loadMineCarry.getData('assignedWorker')).toBe(restoredVillagers[0]);

      expect(restoredVillagers[1]).toMatchObject({
        state: UnitState.IDLE,
        carryAmount: 0,
        jobBuilding: null,
      });
      expect(loadMineEmpty.getData('assignedWorker')).toBeUndefined();
    });

    it('lets multiple legacy gold-carrying villagers share the owned Town Center dropsite without reserving it', () => {
      const tc = makeTownCenter(200, 200, 0);
      const restoredVillagers: Array<Record<string, unknown>> = [];
      const loadScene = createScene({
        buildings: {
          getChildren: () => [tc],
          remove: vi.fn(),
        },
        villagerSystem: {
          getAllVillagers: () => [],
          destroyVillager: vi.fn(),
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
            restoredVillagers.push(v);
            return v;
          }),
        },
      });

      const legacySave = createSave([
        {
          type: UnitType.VILLAGER,
          owner: 0,
          x: 260,
          y: 220,
          hp: 100,
          maxHp: 100,
          state: UnitState.CARRYING,
          stance: UnitStance.HOLD,
          carryAmount: 4,
          carryType: 'gold',
        } as SaveGame['units'][number],
        {
          type: UnitType.VILLAGER,
          owner: 0,
          x: 280,
          y: 240,
          hp: 100,
          maxHp: 100,
          state: UnitState.CARRYING,
          stance: UnitStance.HOLD,
          carryAmount: 3,
          carryType: 'gold',
        } as SaveGame['units'][number],
      ]);

      deserializeGame(loadScene, legacySave);

      expect(restoredVillagers).toHaveLength(2);
      expect(restoredVillagers[0]).toMatchObject({
        state: UnitState.CARRYING,
        carryAmount: 4,
        carryType: 'gold',
        jobBuilding: tc,
      });
      expect(restoredVillagers[1]).toMatchObject({
        state: UnitState.CARRYING,
        carryAmount: 3,
        carryType: 'gold',
        jobBuilding: tc,
      });
      expect(tc.getData('assignedWorker')).toBeUndefined();
    });
  });

  describe('in-session reload world sync', () => {
    it('cancels active build and demolish modes before replacing world entities', () => {
      const cancelBuildMode = vi.fn();
      const toggleDemolishMode = vi.fn();
      const destroyVillager = vi.fn();
      const scene = createScene({
        buildingManager: {
          isDemolishMode: true,
          cancelBuildMode,
          toggleDemolishMode,
          markTerritoryDirty: vi.fn(),
        },
        villagerSystem: {
          getAllVillagers: () => [{ id: 'old-v' }],
          destroyVillager,
          spawnVillager: vi.fn(),
        },
      });

      deserializeGame(scene, createSave());

      expect(cancelBuildMode).toHaveBeenCalledTimes(1);
      expect(toggleDemolishMode).toHaveBeenCalledWith(false);
      expect(cancelBuildMode.mock.invocationCallOrder[0]).toBeLessThan(destroyVillager.mock.invocationCallOrder[0]);
      expect(toggleDemolishMode.mock.invocationCallOrder[0]).toBeLessThan(destroyVillager.mock.invocationCallOrder[0]);
    });

    it('does not toggle demolish mode when it is already inactive on reload', () => {
      const toggleDemolishMode = vi.fn();
      const scene = createScene({
        buildingManager: {
          isDemolishMode: false,
          cancelBuildMode: vi.fn(),
          toggleDemolishMode,
          markTerritoryDirty: vi.fn(),
        },
      });

      deserializeGame(scene, createSave());

      expect(toggleDemolishMode).not.toHaveBeenCalled();
    });

    it('marks territory dirty after respawning buildings and syncs seasonal tint and wind', () => {
      const spawnBuilding = vi.fn(() => ({
        x: 200,
        y: 200,
        setData: vi.fn(),
        getData: vi.fn(),
      }));
      const markTerritoryDirty = vi.fn();
      const applySeasonalTint = vi.fn();
      const setBloomIntensity = vi.fn();
      const setSeasonalWind = vi.fn();
      const updateTerrainCosts = vi.fn();

      const scene = createScene({
        entityFactory: { spawnBuilding, spawnUnit: vi.fn() },
        buildingManager: {
          isDemolishMode: false,
          cancelBuildMode: vi.fn(),
          toggleDemolishMode: vi.fn(),
          markTerritoryDirty,
        },
        pathfinder: { markGrid: vi.fn(), updateTerrainCosts },
        atmosphericSystem: { applySeasonalTint, setBloomIntensity },
        proceduralSound: { setSeasonalWind },
      });

      const save = createSave();
      save.currentSeason = 'Winter' as SaveGame['currentSeason'];
      save.bloomIntensity = 1.75;
      save.buildings = [{
        type: BuildingType.TOWN_CENTER,
        owner: 0,
        x: 200,
        y: 200,
        hp: 1000,
        maxHp: 1000,
        workers: 0,
      }];

      deserializeGame(scene, save);

      expect(markTerritoryDirty).toHaveBeenCalledTimes(1);
      expect(spawnBuilding.mock.invocationCallOrder[0]).toBeLessThan(markTerritoryDirty.mock.invocationCallOrder[0]);
      expect(updateTerrainCosts).toHaveBeenCalledWith(scene.terrainSystem, 'Winter');
      expect(applySeasonalTint).toHaveBeenCalledWith('Winter');
      expect(setBloomIntensity).toHaveBeenCalledWith(1.75);
      expect(setSeasonalWind).toHaveBeenCalledWith('Winter');
    });

    it('round-trips per-unit formation and unitSystem formation/stance across save and reload', () => {
      const savedUnitData = new Map<string, unknown>([
        ['unitType', UnitType.PIKESMAN],
        ['owner', 0],
        ['hp', 85],
        ['maxHp', 100],
        ['stance', UnitStance.AGGRESSIVE],
        ['formation', FormationType.WEDGE],
      ]);
      const sourceUnit = {
        x: 320,
        y: 280,
        state: UnitState.IDLE,
        getData: (k: string) => savedUnitData.get(k),
      };
      const saveScene = createScene({
        units: { getChildren: () => [sourceUnit] },
        unitSystem: { currentFormation: FormationType.WEDGE, currentStance: UnitStance.AGGRESSIVE },
      });

      const save = serializeGame(saveScene);
      expect(save.currentFormation).toBe(FormationType.WEDGE);
      expect(save.currentStance).toBe(UnitStance.AGGRESSIVE);
      expect(save.units[0].formation).toBe(FormationType.WEDGE);

      const restoredData = new Map<string, unknown>();
      const restoredUnit = {
        setData: vi.fn((k: string, v: unknown) => { restoredData.set(k, v); }),
        getData: (k: string) => restoredData.get(k),
      };
      const applyFormation = vi.fn();
      const loadScene = createScene({
        entityFactory: { spawnBuilding: vi.fn(), spawnUnit: vi.fn(() => restoredUnit) },
        squadSystem: { applyFormation, syncPositions: vi.fn() },
        unitSystem: { currentFormation: FormationType.BOX, currentStance: UnitStance.HOLD },
      });

      deserializeGame(loadScene, save);

      expect(restoredData.get('formation')).toBe(FormationType.WEDGE);
      expect(restoredData.get('stance')).toBe(UnitStance.AGGRESSIVE);
      expect(applyFormation).toHaveBeenCalledWith(restoredUnit, FormationType.WEDGE);
      expect(loadScene.unitSystem.currentFormation).toBe(FormationType.WEDGE);
      expect(loadScene.unitSystem.currentStance).toBe(UnitStance.AGGRESSIVE);
    });

    it('resets stale unitSystem formation and stance to defaults when loading a legacy save', () => {
      const restoredData = new Map<string, unknown>();
      const restoredUnit = {
        setData: vi.fn((k: string, v: unknown) => { restoredData.set(k, v); }),
        getData: (k: string) => restoredData.get(k),
      };
      const applyFormation = vi.fn();
      const loadScene = createScene({
        entityFactory: { spawnBuilding: vi.fn(), spawnUnit: vi.fn(() => restoredUnit) },
        squadSystem: { applyFormation, syncPositions: vi.fn() },
        unitSystem: { currentFormation: FormationType.CIRCLE, currentStance: UnitStance.AGGRESSIVE },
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
          stance: UnitStance.DEFENSIVE,
        },
      ]);

      deserializeGame(loadScene, legacySave);

      expect(restoredData.get('formation')).toBe(FormationType.BOX);
      expect(restoredData.get('stance')).toBe(UnitStance.DEFENSIVE);
      expect(applyFormation).toHaveBeenCalledWith(restoredUnit, FormationType.BOX);
      expect(loadScene.unitSystem.currentFormation).toBe(FormationType.BOX);
      expect(loadScene.unitSystem.currentStance).toBe(UnitStance.HOLD);
    });
  });

  describe('Living City save/reload continuity (Acceptance Scenario 10)', () => {
    it('round-trips emergent roads, logistics disruptions, demographic casualties, and district names in deterministic order', () => {
      const roadPayload = { cellSize: 48, cols: 22, rows: 22, cells: [[12, 26.5] as [number, number]] };
      const logisticsPayload = {
        totalDeliveries: 7,
        totalRaids: 2,
        disruptedRoutes: [{ routeId: 'regional:0:food:1800,400->400,400', remainingMs: 14_000 }],
      };
      const districtNames = { district_0_civic_2_2: 'Imperial Forum' };

      const saveScene = createScene({
        gameTime: 45_000,
        terrainSystem: {
          emergentRoads: { serializeState: () => roadPayload },
        },
        logisticsCartSystem: {
          serializeState: vi.fn(() => logisticsPayload),
        },
        emergentDistrictSystem: {
          getCustomNames: () => districtNames,
        },
        economySystem: {
          assignJobs: vi.fn(),
          updateStats: vi.fn(),
          getRecentMilitaryCasualties: () => 4.5,
        },
      });

      const save = serializeGame(saveScene);
      expect(save.emergentRoads).toEqual(roadPayload);
      expect(save.logisticsState).toEqual(logisticsPayload);
      expect(save.recentMilitaryCasualties).toBe(4.5);
      expect(save.districtCustomNames).toEqual(districtNames);

      const callOrder: string[] = [];
      const updateEmergentRoads = vi.fn(() => { callOrder.push('updateEmergentRoads'); });
      const restoreRoads = vi.fn(() => { callOrder.push('restoreRoads'); return true; });
      const restoreLogistics = vi.fn(() => { callOrder.push('restoreLogistics'); });
      const restoreDistricts = vi.fn(() => { callOrder.push('restoreDistricts'); });
      const setCasualties = vi.fn(() => { callOrder.push('setCasualties'); });
      const updateStats = vi.fn(() => { callOrder.push('updateStats'); });

      const loadScene = createScene({
        terrainSystem: {
          emergentRoads: { restoreState: restoreRoads },
          updateEmergentRoads,
        },
        logisticsCartSystem: { restoreState: restoreLogistics },
        emergentDistrictSystem: { restoreCustomNames: restoreDistricts },
        economySystem: {
          assignJobs: vi.fn(),
          setRecentMilitaryCasualties: setCasualties,
          updateStats,
        },
      });

      deserializeGame(loadScene, save);

      expect(restoreRoads).toHaveBeenCalledWith(roadPayload, save.currentAge);
      expect(updateEmergentRoads).not.toHaveBeenCalled();
      expect(restoreLogistics).toHaveBeenCalledWith(logisticsPayload, 45_000);
      expect(restoreDistricts).toHaveBeenCalledWith(districtNames);
      expect(setCasualties).toHaveBeenCalledWith(4.5);
      expect(callOrder.indexOf('restoreLogistics')).toBeLessThan(callOrder.indexOf('restoreDistricts'));
      expect(callOrder.indexOf('setCasualties')).toBeLessThan(callOrder.indexOf('updateStats'));
    });

    it('clears stale Living City state and falls back to desire-path seeding on legacy saves', () => {
      const updateEmergentRoads = vi.fn();
      const restoreRoads = vi.fn(() => false);
      const restoreLogistics = vi.fn();
      const restoreDistricts = vi.fn();
      const setCasualties = vi.fn();

      const loadScene = createScene({
        terrainSystem: {
          emergentRoads: { restoreState: restoreRoads },
          updateEmergentRoads,
        },
        logisticsCartSystem: { restoreState: restoreLogistics },
        emergentDistrictSystem: { restoreCustomNames: restoreDistricts },
        economySystem: {
          assignJobs: vi.fn(),
          setRecentMilitaryCasualties: setCasualties,
          updateStats: vi.fn(),
        },
      });

      const legacySave = createSave([]);
      deserializeGame(loadScene, legacySave);

      expect(restoreRoads).toHaveBeenCalledWith(undefined, legacySave.currentAge);
      expect(updateEmergentRoads).toHaveBeenCalledWith(legacySave.gameTime);
      expect(restoreLogistics).toHaveBeenCalledWith(undefined, legacySave.gameTime);
      expect(restoreDistricts).toHaveBeenCalledWith(undefined);
      expect(setCasualties).toHaveBeenCalledWith(0);
    });
  });
});

describe('SaveSystem explored fog memory', () => {
  it('captures explored fog memory so a save keeps the scouted map', () => {
    const fogExplored = { bits: 'AQ==', width: 1, height: 1 };
    const scene = createScene({ fogOfWar: { serializeExplored: () => fogExplored } });

    const save = serializeGame(scene);

    expect((save as SaveGame & { fogExplored?: unknown }).fogExplored).toEqual(fogExplored);
  });

  it('repaints saved explored fog when the game is loaded', () => {
    const restoreExplored = vi.fn(() => true);
    const scene = createScene({ fogOfWar: { restoreExplored } });
    const save = createSave();
    const fogExplored = { bits: 'AQ==', width: 1, height: 1 };
    (save as SaveGame & { fogExplored?: unknown }).fogExplored = fogExplored;

    deserializeGame(scene, save);

    expect(restoreExplored).toHaveBeenCalledWith(fogExplored);
  });

  it('leaves the fog system alone for saves without explored memory', () => {
    const restoreExplored = vi.fn(() => true);
    const scene = createScene({ fogOfWar: { restoreExplored } });

    deserializeGame(scene, createSave());

    expect(restoreExplored).not.toHaveBeenCalled();
  });
});

describe('SaveSystem workforce focus persistence', () => {
  it('serializes non-balanced workforceFocus and restores it on deserialize', () => {
    const saveScene = createScene({
      workforceSystem: {
        getWorkforceFocus: () => 'timber',
        setWorkforceFocus: vi.fn(),
      },
    });

    const save = serializeGame(saveScene) as SaveGame & { workforceFocus?: string };
    expect(save.workforceFocus).toBe('timber');

    const callOrder: string[] = [];
    const setWorkforceFocus = vi.fn(() => {
      callOrder.push('setWorkforceFocus');
    });
    const loadScene = createScene({
      workforceSystem: {
        getWorkforceFocus: () => 'balanced',
        setWorkforceFocus,
      },
    });
    const originalAssignJobs = loadScene.economySystem.assignJobs;
    loadScene.economySystem.assignJobs = vi.fn(() => {
      callOrder.push('assignJobs');
      originalAssignJobs?.();
    });

    deserializeGame(loadScene, save);
    expect(setWorkforceFocus).toHaveBeenCalledWith('timber', { reconcile: false });
    expect(callOrder).toEqual(['setWorkforceFocus', 'assignJobs']);
  });

  it('omits workforceFocus when balanced and falls back to balanced on legacy or invalid saves', () => {
    const balancedScene = createScene({
      workforceSystem: {
        getWorkforceFocus: () => 'balanced',
        setWorkforceFocus: vi.fn(),
      },
    });
    const balancedSave = serializeGame(balancedScene) as SaveGame & { workforceFocus?: string };
    expect(balancedSave.workforceFocus).toBeUndefined();

    const setWorkforceFocusLegacy = vi.fn();
    deserializeGame(
      createScene({ workforceSystem: { getWorkforceFocus: () => 'harvest', setWorkforceFocus: setWorkforceFocusLegacy } }),
      createSave(),
    );
    expect(setWorkforceFocusLegacy).toHaveBeenCalledWith('balanced', { reconcile: false });

    const setWorkforceFocusInvalid = vi.fn();
    const invalidSave = createSave() as SaveGame & { workforceFocus?: unknown };
    invalidSave.workforceFocus = 'bogus_policy';
    deserializeGame(
      createScene({ workforceSystem: { getWorkforceFocus: () => 'harvest', setWorkforceFocus: setWorkforceFocusInvalid } }),
      invalidSave,
    );
    expect(setWorkforceFocusInvalid).toHaveBeenCalledWith('balanced', { reconcile: false });
  });
});
