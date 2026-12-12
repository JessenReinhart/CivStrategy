import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scenes: {
      Events: {
        UPDATE: 'update',
        SHUTDOWN: 'shutdown',
      },
    },
  },
}));

import { Age, BuildingType, FactionType, MapMode, MapPreset, Season } from '../../types';

function makeEventBus() {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  return {
    on(event: string, fn: (...args: unknown[]) => void) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(fn);
    },
    once(event: string, fn: (...args: unknown[]) => void) {
      const wrapped = (...args: unknown[]) => {
        this.off(event, wrapped);
        fn(...args);
      };
      this.on(event, wrapped);
    },
    off(event: string, fn: (...args: unknown[]) => void) {
      listeners.get(event)?.delete(fn);
    },
    emit(event: string, ...args: unknown[]) {
      listeners.get(event)?.forEach((fn) => fn(...args));
    },
  };
}
import { detectRealmOverview } from '../runtime/RealmSettlementModel';
import { DISTRICT_EVENTS, EmergentDistrictSystem } from './EmergentDistrictSystem';
import { deserializeGame, serializeGame } from './SaveSystem';

function makeBuildingObj(type: BuildingType, x: number, y: number, hp = 100, maxHp = 100, hasWorker = true) {
  const data = new Map<string, unknown>([
    ['owner', 0],
    ['def', { type, maxHp }],
    ['hp', hp],
    ['maxHp', maxHp],
    ['assignedWorker', hasWorker ? { id: 'w1' } : null],
  ]);
  return {
    x,
    y,
    active: true,
    getData: (key: string) => data.get(key),
    setData: (key: string, value: unknown) => data.set(key, value),
  };
}

function makeEnemyUnit(x: number, y: number) {
  const data = new Map<string, unknown>([
    ['owner', 1],
    ['hp', 80],
    ['unitType', 'Soldier'],
  ]);
  return {
    x,
    y,
    active: true,
    getData: (key: string) => data.get(key),
  };
}

function makeMockScene(buildings: ReturnType<typeof makeBuildingObj>[], units: ReturnType<typeof makeEnemyUnit>[] = [], initialGameTime = 10_000) {
  const sceneEvents = makeEventBus();
  const gameEvents = makeEventBus();
  const notifications: Array<{ msg: string; type: string; duration: number }> = [];
  let gameTime = initialGameTime;

  const createdTexts: Array<{ text: string; visible: boolean; setText: (t: string) => void; setVisible: (v: boolean) => void; setPosition: () => void; setColor: () => void; setAlpha: () => void; setDepth: () => void; setOrigin: () => void; setScrollFactor: () => void; destroy: () => void }> = [];

  const scene = {
    events: sceneEvents,
    game: { events: gameEvents },
    cameras: { main: { zoom: 1, centerOn: vi.fn() } },
    add: {
      text: vi.fn((_x: number, _y: number, initialText: string) => {
        const obj = {
          text: initialText,
          visible: true,
          setText(t: string) { this.text = t; return this; },
          setVisible(v: boolean) { this.visible = v; return this; },
          setPosition() { return this; },
          setColor() { return this; },
          setAlpha() { return this; },
          setDepth() { return this; },
          setOrigin() { return this; },
          setScrollFactor() { return this; },
          destroy() {},
        };
        createdTexts.push(obj);
        return obj;
      }),
      graphics: vi.fn(() => ({
        clear: vi.fn(),
        setDepth: vi.fn(),
        setAlpha: vi.fn(),
        setVisible: vi.fn(),
        lineStyle: vi.fn(),
        fillStyle: vi.fn(),
        strokeEllipse: vi.fn(),
        fillEllipse: vi.fn(),
        lineBetween: vi.fn(),
        destroy: vi.fn(),
      })),
    },
    buildings: { getChildren: () => buildings },
    units: { getChildren: () => units },
    feedbackSystem: {
      addNotification: (msg: string, type: string, duration: number) => {
        notifications.push({ msg, type, duration });
      },
    },
    gameState: {
      getSnapshot: () => ({
        gameTime,
        mapPreset: MapPreset.STANDARD,
      }),
    },
  };

  return {
    scene: scene as unknown as import('../MainScene').MainScene,
    gameEvents,
    notifications,
    createdTexts,
    setGameTime: (t: number) => { gameTime = t; },
  };
}

describe('Realm settlement custom naming, persistence, and district thriving alerts (#581)', () => {
  it('stabilizes settlement IDs across growth and applies custom names to settlements and regional routes', () => {
    const baseBuildings = [
      { type: BuildingType.TOWN_CENTER, x: 400, y: 400, owner: 0 },
      { type: BuildingType.HOUSE, x: 460, y: 420, owner: 0 },
      { type: BuildingType.CASTLE, x: 1300, y: 400, owner: 0 },
    ];

    const initial = detectRealmOverview(baseBuildings, [], { owner: 0 });
    const capital = initial.settlements.find((s) => s.role === 'capital')!;
    const fort = initial.settlements.find((s) => s.role === 'fort')!;
    expect(capital.defaultName).toBe('Capital');
    expect(capital.isCustomNamed).toBe(false);
    expect(fort.defaultName).toBe('East Border Fort');

    const customNames = new Map<string, string>([
      [capital.id, 'Roma'],
      [fort.id, 'Castra Orientis'],
    ]);

    // Grow the fort so its centroid shifts across the 250px ID bucket boundary
    const grownBuildings = [
      ...baseBuildings,
      { type: BuildingType.BARRACKS, x: 1560, y: 400, owner: 0 },
      { type: BuildingType.WALL, x: 1620, y: 420, owner: 0 },
    ];

    const afterGrowth = detectRealmOverview(grownBuildings, [], {
      owner: 0,
      previousSettlements: initial.settlements,
      customSettlementNames: customNames,
    });

    const grownFort = afterGrowth.settlements.find((s) => s.role === 'fort')!;
    expect(grownFort.id).toBe(fort.id);
    expect(grownFort.name).toBe('Castra Orientis');
    expect(grownFort.defaultName).toBe('East Border Fort');
    expect(grownFort.isCustomNamed).toBe(true);

    expect(afterGrowth.regionalRoutes).toHaveLength(1);
    expect(afterGrowth.regionalRoutes[0].fromName).toBe('Roma');
    expect(afterGrowth.regionalRoutes[0].toName).toBe('Castra Orientis');
  });

  it('renames settlements via EmergentDistrictSystem, updates routes/world banners/raid alerts, and reverts on empty name', () => {
    const buildings = [
      makeBuildingObj(BuildingType.TOWN_CENTER, 400, 400),
      makeBuildingObj(BuildingType.HOUSE, 460, 420),
      makeBuildingObj(BuildingType.CASTLE, 1300, 400),
    ];
    const units: ReturnType<typeof makeEnemyUnit>[] = [];
    const env = makeMockScene(buildings, units, 10_000);
    const system = new EmergentDistrictSystem(env.scene);
    system.recompute();

    const fort = system.getRealmOverview().settlements.find((s) => s.role === 'fort')!;
    type SnapShape = { realm?: { settlements: readonly { id: string; name: string }[]; regionalRoutes: readonly { toName: string }[] } };
    const snapshots: SnapShape[] = [];
    env.gameEvents.on(DISTRICT_EVENTS.SNAPSHOT, (snap) => snapshots.push(snap as SnapShape));

    env.gameEvents.emit(DISTRICT_EVENTS.RENAME_SETTLEMENT, { id: fort.id, name: '  Castra Borealis  ' });

    expect(system.getCustomSettlementNames()).toEqual({ [fort.id]: 'Castra Borealis' });
    expect(system.getRealmOverview().settlements.find((s) => s.id === fort.id)?.name).toBe('Castra Borealis');
    expect(system.getRealmOverview().regionalRoutes[0].toName).toBe('Castra Borealis');
    expect(snapshots[snapshots.length - 1]?.realm?.settlements.find((s) => s.id === fort.id)?.name).toBe('Castra Borealis');
    expect(env.createdTexts.some((t) => t.visible && t.text.includes('Castra Borealis'))).toBe(true);

    // Enemy attacks the renamed fort -> notification uses custom name
    env.setGameTime(25_000);
    units.push(makeEnemyUnit(1320, 410));
    system.recompute();
    expect(env.notifications.some((n) => n.msg === 'Castra Borealis is under attack!')).toBe(true);

    // Clearing the name reverts to defaultName
    expect(system.renameSettlement(fort.id, '   ')).toBe(true);
    expect(system.getCustomSettlementNames()).toEqual({});
    expect(system.getRealmOverview().settlements.find((s) => s.id === fort.id)?.name).toBe(fort.defaultName);

    // Restore custom settlement names and clear on undefined (legacy save)
    system.restoreCustomSettlementNames({ [fort.id]: 'Ostia' });
    expect(system.getRealmOverview().settlements.find((s) => s.id === fort.id)?.name).toBe('Ostia');
    system.restoreCustomSettlementNames(undefined);
    expect(system.getRealmOverview().settlements.find((s) => s.id === fort.id)?.name).toBe(fort.defaultName);

    system.destroy();
  });

  it('emits cooldown-gated district thriving notifications after baseline without startup spam or flapping', () => {
    // Start with a damaged 3-building Market District (status = damaged, not thriving)
    const m1 = makeBuildingObj(BuildingType.MARKET, 500, 500, 60, 100);
    const m2 = makeBuildingObj(BuildingType.MARKET, 560, 520, 60, 100);
    const m3 = makeBuildingObj(BuildingType.MARKET, 530, 550, 60, 100);
    const buildings = [m1, m2, m3];
    const env = makeMockScene(buildings, [], 10_000);
    const system = new EmergentDistrictSystem(env.scene);

    // Baseline recompute never spams notifications
    system.recompute();
    expect(env.notifications).toHaveLength(0);

    // Repair buildings so district transitions damaged -> thriving
    m1.setData('hp', 100);
    m2.setData('hp', 100);
    m3.setData('hp', 100);
    env.setGameTime(15_000);
    system.recompute();

    const thrivingNotices = env.notifications.filter((n) => n.msg.includes('is thriving —'));
    expect(thrivingNotices).toHaveLength(1);
    expect(thrivingNotices[0].type).toBe('info');

    // Dip to damaged and recover within 20s cooldown -> suppressed
    m1.setData('hp', 40);
    m2.setData('hp', 40);
    env.setGameTime(20_000);
    system.recompute();
    m1.setData('hp', 100);
    m2.setData('hp', 100);
    env.setGameTime(25_000);
    system.recompute();
    expect(env.notifications.filter((n) => n.msg.includes('is thriving —'))).toHaveLength(1);

    // Dip and recover after 20s cooldown expires -> notifies again
    m1.setData('hp', 40);
    m2.setData('hp', 40);
    env.setGameTime(36_000);
    system.recompute();
    m1.setData('hp', 100);
    m2.setData('hp', 100);
    env.setGameTime(37_000);
    system.recompute();
    expect(env.notifications.filter((n) => n.msg.includes('is thriving —'))).toHaveLength(2);

    system.destroy();
  });

  it('round-trips settlementCustomNames through SaveSystem serializeGame and deserializeGame', () => {
    const settlementNames = { settlement_0_fort_5_2: 'Castra Borealis' };
    const restoreSettlementNames = vi.fn();
    const restoreDistrictNames = vi.fn();

    const saveScene = {
      faction: FactionType.ROMANS,
      enemyFaction: FactionType.CARTHAGE,
      mapMode: MapMode.FIXED,
      mapWidth: 2048,
      mapHeight: 2048,
      isFowEnabled: true,
      peacefulMode: false,
      treatyLength: 0,
      aiDisabled: false,
      mapSeed: 42,
      mapPreset: MapPreset.STANDARD,
      gameTime: 25_000,
      currentAge: Age.VILLAGE,
      ageProgress: 0,
      isAdvancing: false,
      nextAge: null,
      currentSeason: Season.SPRING,
      seasonTimer: 0,
      resources: { wood: 100, food: 100, gold: 100 },
      population: 5,
      happiness: 80,
      gameSpeed: 1,
      taxRate: 1,
      bloomIntensity: 1,
      units: { getChildren: () => [] },
      buildings: { getChildren: () => [] },
      villagerSystem: { getAllVillagers: () => [] },
      systems: {
        emergentDistrictSystem: {
          getCustomNames: () => ({}),
          getCustomSettlementNames: () => settlementNames,
        },
      },
      researchManager: { getSnapshot: () => ({ completed: [] }), getActive: () => null },
      enemyAI: undefined,
      dominanceProgress: 0,
      playerTerritoryPercent: 10,
      gameResult: null,
      victoryType: null,
    } as unknown as import('../MainScene').MainScene;

    const save = serializeGame(saveScene);
    expect(save.settlementCustomNames).toEqual(settlementNames);

    const loadScene = {
      units: { getChildren: () => [], clear: vi.fn() },
      buildings: { getChildren: () => [], clear: vi.fn() },
      villagerSystem: { clearAll: vi.fn(), getAllVillagers: () => [] },
      economySystem: { assignJobs: vi.fn(), setRecentMilitaryCasualties: vi.fn(), updateStats: vi.fn() },
      systems: {
        emergentDistrictSystem: {
          restoreCustomNames: restoreDistrictNames,
          restoreCustomSettlementNames: restoreSettlementNames,
        },
      },
      events: { emit: vi.fn() },
      game: { events: { emit: vi.fn() } },
      updateMaxPopulation: vi.fn(),
      updatePopulationCount: vi.fn(),
    } as unknown as import('../MainScene').MainScene;

    deserializeGame(loadScene, save);
    expect(restoreSettlementNames).toHaveBeenCalledWith(settlementNames);

    // Legacy save without settlementCustomNames clears prior custom names
    restoreSettlementNames.mockClear();
    const legacySave = { ...save };
    delete legacySave.settlementCustomNames;
    deserializeGame(loadScene, legacySave);
    expect(restoreSettlementNames).toHaveBeenCalledWith(undefined);
  });
});
