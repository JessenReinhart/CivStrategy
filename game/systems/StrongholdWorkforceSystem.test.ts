import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
      },
    },
    Math: {
      Clamp: (v: number, min: number, max: number) => Math.min(max, Math.max(min, v)),
      Distance: {
        Squared: (x1: number, y1: number, x2: number, y2: number) => {
          const dx = x2 - x1;
          const dy = y2 - y1;
          return dx * dx + dy * dy;
        },
      },
    },
  },
}));

import { BuildingType, Season, UnitState, type VillagerData } from '../../types';
import { toIsoElev } from '../utils/iso';
import {
  StrongholdWorkforceSystem,
  WORKFORCE_EVENTS,
  type WorkforceSnapshot,
} from './StrongholdWorkforceSystem';

function createBuilding(
  x: number,
  y: number,
  type: BuildingType,
  opts: { workerNeeds?: number; hp?: number; maxHp?: number; owner?: number; underAttack?: boolean } = {},
) {
  const data = new Map<string, unknown>([
    ['owner', opts.owner ?? 0],
    ['hp', opts.hp ?? 200],
    ['maxHp', opts.maxHp ?? 200],
    ['underAttack', opts.underAttack ?? false],
    [
      'def',
      {
        type,
        name: type,
        workerNeeds: opts.workerNeeds ?? 2,
        maxHp: opts.maxHp ?? 200,
      },
    ],
  ]);

  return {
    x,
    y,
    getData: (key: string) => data.get(key),
    setData: (key: string, val: unknown) => data.set(key, val),
  };
}

function createVillager(id: string, x: number, y: number): VillagerData {
  return {
    id,
    owner: 0,
    x,
    y,
    state: UnitState.IDLE,
    jobBuilding: undefined,
  } as unknown as VillagerData;
}

function createMockScene(opts: {
  buildings: ReturnType<typeof createBuilding>[];
  villagers: VillagerData[];
  season?: Season;
  food?: number;
  districts?: Array<{ id: string; name: string; centroid: { x: number; y: number }; radius: number; status: string }>;
}) {
  let lastSnapshot: WorkforceSnapshot | null = null;
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();

  const emit = vi.fn((event: string, payload?: unknown) => {
    if (event === WORKFORCE_EVENTS.SNAPSHOT) {
      lastSnapshot = payload as WorkforceSnapshot;
    }
    for (const fn of listeners.get(event) ?? []) {
      fn(payload);
    }
  });

  const scene = {
    currentSeason: opts.season ?? Season.SUMMER,
    resources: { food: opts.food ?? 250 },
    buildings: {
      getChildren: () => opts.buildings,
    },
    villagerSystem: {
      getAllVillagers: () => opts.villagers,
      getIdleVillagers: (owner: number) =>
        opts.villagers.filter((v) => v.owner === owner && !v.jobBuilding),
      assignJob: vi.fn((villager: VillagerData, building: unknown) => {
        villager.jobBuilding = building as never;
        villager.state = UnitState.GATHERING;
      }),
      sendToRallyPoint: vi.fn((villager: VillagerData) => {
        villager.jobBuilding = undefined;
        villager.state = UnitState.IDLE;
      }),
    },
    economySystem: {
      assignJobs: vi.fn(),
      updateStats: vi.fn(),
    },
    emergentDistrictSystem: {
      getDistricts: () => opts.districts ?? [],
    },
    gameState: {
      getSnapshot: () => ({
        currentSeason: scene.currentSeason,
        resources: { food: scene.resources.food },
        population: opts.villagers.length,
      }),
    },
    game: {
      events: {
        on: vi.fn((event: string, fn: (...args: unknown[]) => void, ctx?: unknown) => {
          const bound = ctx ? fn.bind(ctx) : fn;
          const list = listeners.get(event) ?? [];
          list.push(bound);
          listeners.set(event, list);
        }),
        off: vi.fn(),
        emit,
      },
    },
    cameras: {
      main: {
        centerOn: vi.fn(),
      },
    },
    terrainSystem: {
      getHeightAt: vi.fn(() => 0.42),
    },
    events: {
      once: vi.fn(),
      off: vi.fn(),
    },
  };

  return {
    scene,
    getLastSnapshot: () => lastSnapshot,
  };
}

describe('StrongholdWorkforceSystem seasonal & raid-safe allocation', () => {
  it('staffs Farms ahead of Markets during a food crisis even when Market is listed first', () => {
    const market = createBuilding(100, 100, BuildingType.MARKET, { workerNeeds: 2 });
    const farm = createBuilding(300, 300, BuildingType.FARM, { workerNeeds: 2 });
    const v1 = createVillager('v1', 110, 110);
    const v2 = createVillager('v2', 120, 120);

    const { scene, getLastSnapshot } = createMockScene({
      buildings: [market, farm],
      villagers: [v1, v2],
      season: Season.SUMMER,
      food: 30,
    });

    const system = new StrongholdWorkforceSystem(scene as never);
    system.reconcile();

    expect(v1.jobBuilding).toBe(farm);
    expect(v2.jobBuilding).toBe(farm);

    const snap = getLastSnapshot();
    const farmRow = snap?.buildings.find((b) => b.type === BuildingType.FARM);
    expect(farmRow?.filled).toBe(2);
    expect(farmRow?.priorityTier).toBe('critical');
    expect(farmRow?.staffingReason).toBe('food_crisis');
  });

  it('defers hiring idle villagers into workplaces located in an under_attack district', () => {
    const raidedFarm = createBuilding(500, 500, BuildingType.FARM, { workerNeeds: 2 });
    const safeLumber = createBuilding(100, 100, BuildingType.LUMBER_CAMP, { workerNeeds: 2 });
    const v1 = createVillager('v1', 490, 490);

    const { scene, getLastSnapshot } = createMockScene({
      buildings: [raidedFarm, safeLumber],
      villagers: [v1],
      season: Season.WINTER,
      food: 40,
      districts: [
        {
          id: 'd-raided',
          name: 'South Farmlands',
          centroid: { x: 500, y: 500 },
          radius: 150,
          status: 'under_attack',
        },
      ],
    });

    const system = new StrongholdWorkforceSystem(scene as never);
    system.reconcile();

    // Even during a Winter food crisis, do not march unarmed idle villagers into a raided district
    expect(v1.jobBuilding).toBe(safeLumber);

    const snap = getLastSnapshot();
    const raidedRow = snap?.buildings.find((b) => b.type === BuildingType.FARM);
    expect(raidedRow?.districtName).toBe('South Farmlands');
    expect(raidedRow?.priorityTier).toBe('deferred');
    expect(raidedRow?.staffingReason).toBe('under_attack');
    expect(raidedRow?.filled).toBe(0);
  });

  it('releases workers cleanly when the player lowers a workplace target', () => {
    const lumber = createBuilding(100, 100, BuildingType.LUMBER_CAMP, { workerNeeds: 2 });
    const bonfire = createBuilding(150, 150, BuildingType.BONFIRE, { workerNeeds: 0 });
    const v1 = createVillager('v1', 105, 105);
    const v2 = createVillager('v2', 110, 110);

    const { scene, getLastSnapshot } = createMockScene({
      buildings: [lumber, bonfire],
      villagers: [v1, v2],
      season: Season.SPRING,
      food: 300,
    });

    const system = new StrongholdWorkforceSystem(scene as never);
    system.reconcile();
    expect(getLastSnapshot()?.filledSlots).toBe(2);

    const buildingId = getLastSnapshot()!.buildings[0].id;
    scene.game.events.emit(WORKFORCE_EVENTS.SET_TARGET, { buildingId, target: 1 });

    expect(getLastSnapshot()?.filledSlots).toBe(1);
    expect(getLastSnapshot()?.idleVillagers).toBe(1);
    expect(scene.villagerSystem.sendToRallyPoint).toHaveBeenCalledTimes(1);
  });

  it('orders snapshot workplaces by operational urgency (raid-paused -> critical -> high -> normal)', () => {
    const market = createBuilding(100, 100, BuildingType.MARKET, { workerNeeds: 2 });
    const lumber = createBuilding(150, 150, BuildingType.LUMBER_CAMP, { workerNeeds: 2 });
    const farm = createBuilding(220, 220, BuildingType.FARM, { workerNeeds: 2 });
    const raidedLodge = createBuilding(500, 500, BuildingType.HUNTERS_LODGE, {
      workerNeeds: 2,
      underAttack: true,
    });

    const { scene, getLastSnapshot } = createMockScene({
      buildings: [market, lumber, farm, raidedLodge],
      villagers: [],
      season: Season.WINTER,
      food: 20,
    });

    const system = new StrongholdWorkforceSystem(scene as never);
    system.reconcile();

    const rows = getLastSnapshot()?.buildings ?? [];
    expect(rows.map((r) => r.type)).toEqual([
      BuildingType.HUNTERS_LODGE,
      BuildingType.FARM,
      BuildingType.LUMBER_CAMP,
      BuildingType.MARKET,
    ]);
    expect(rows.map((r) => r.priorityTier)).toEqual(['deferred', 'critical', 'high', 'normal']);
  });

  it('centers the camera on a workplace via FOCUS_BUILDING and cleans up listeners on SHUTDOWN', () => {
    const farm = createBuilding(320, 240, BuildingType.FARM, { workerNeeds: 2 });
    const { scene, getLastSnapshot } = createMockScene({
      buildings: [farm],
      villagers: [],
      season: Season.SPRING,
      food: 250,
    });

    const system = new StrongholdWorkforceSystem(scene as never);
    system.reconcile();

    const buildingId = getLastSnapshot()!.buildings[0].id;
    scene.game.events.emit(WORKFORCE_EVENTS.FOCUS_BUILDING, { buildingId });

    const expectedIso = toIsoElev(320, 240, 0.42);
    expect(scene.cameras.main.centerOn).toHaveBeenCalledWith(expectedIso.x, expectedIso.y);
    expect(system.focusBuilding('nonexistent-id')).toBe(false);

    // Trigger SHUTDOWN handler and verify FOCUS_BUILDING listener is removed
    const shutdownCall = scene.events.once.mock.calls.find(([evt]) => evt === 'shutdown');
    expect(shutdownCall).toBeDefined();
    (shutdownCall![1] as () => void)();
    expect(scene.game.events.off).toHaveBeenCalledWith(
      WORKFORCE_EVENTS.FOCUS_BUILDING,
      expect.any(Function),
      system,
    );
  });

  it('applies settlement-wide Workforce Focus decrees via SET_FOCUS and updates snapshot & staffing order', () => {
    const farm = createBuilding(100, 100, BuildingType.FARM, { workerNeeds: 2 });
    const market = createBuilding(300, 300, BuildingType.MARKET, { workerNeeds: 2 });
    const v1 = createVillager('v1', 110, 110);

    const { scene, getLastSnapshot } = createMockScene({
      buildings: [farm, market],
      villagers: [v1],
      season: Season.SUMMER,
      food: 500,
    });

    const system = new StrongholdWorkforceSystem(scene as never);
    expect(system.getWorkforceFocus()).toBe('balanced');
    expect((scene as unknown as { workforceSystem?: StrongholdWorkforceSystem }).workforceSystem).toBe(system);

    scene.game.events.emit(WORKFORCE_EVENTS.SET_FOCUS, { policy: 'commerce' });

    expect(system.getWorkforceFocus()).toBe('commerce');
    expect(v1.jobBuilding).toBe(market);

    const snap = getLastSnapshot();
    expect(snap?.workforceFocus).toBe('commerce');
    const marketRow = snap?.buildings.find((b) => b.type === BuildingType.MARKET);
    expect(marketRow?.priorityTier).toBe('high');
    expect(marketRow?.staffingReason).toBe('policy_focus');

    // Restoring focus with reconcile: false updates state without triggering premature updateStats
    const updateStatsCallsBefore = scene.economySystem.updateStats.mock.calls.length;
    expect(system.setWorkforceFocus('harvest', { reconcile: false })).toBe(true);
    expect(system.getWorkforceFocus()).toBe('harvest');
    expect(scene.economySystem.updateStats.mock.calls.length).toBe(updateStatsCallsBefore);

    // Invalid policy payloads are ignored safely
    scene.game.events.emit(WORKFORCE_EVENTS.SET_FOCUS, { policy: 'invalid_policy' });
    expect(system.getWorkforceFocus()).toBe('harvest');

    // Trigger SHUTDOWN and verify SET_FOCUS listener and scene reference are cleaned up
    const shutdownCall = scene.events.once.mock.calls.find(([evt]) => evt === 'shutdown');
    expect(shutdownCall).toBeDefined();
    (shutdownCall![1] as () => void)();
    expect(scene.game.events.off).toHaveBeenCalledWith(
      WORKFORCE_EVENTS.SET_FOCUS,
      expect.any(Function),
      system,
    );
    expect((scene as unknown as { workforceSystem?: StrongholdWorkforceSystem }).workforceSystem).toBeUndefined();
  });

  it('scans buildings and villagers in a single linear pass per reconcile across large settlements (#727)', () => {
    const tc = createBuilding(200, 200, BuildingType.TOWN_CENTER, { workerNeeds: 0 });
    const bonfire = createBuilding(240, 200, BuildingType.BONFIRE, { workerNeeds: 0 });
    const workplaces = Array.from({ length: 8 }, (_, idx) =>
      createBuilding(
        100 + idx * 40,
        300 + idx * 20,
        idx % 2 === 0 ? BuildingType.FARM : BuildingType.LUMBER_CAMP,
        { workerNeeds: 2 },
      ),
    );
    const villagers = Array.from({ length: 16 }, (_, idx) =>
      createVillager(`v_${idx}`, 120 + idx * 10, 280),
    );

    const { scene, getLastSnapshot } = createMockScene({
      buildings: [tc, bonfire, ...workplaces],
      villagers,
      season: Season.SUMMER,
      food: 300,
    });
    const buildingsSpy = vi.spyOn(scene.buildings, 'getChildren');
    const villagersSpy = vi.spyOn(scene.villagerSystem, 'getAllVillagers');

    const system = new StrongholdWorkforceSystem(scene as never);
    system.reconcile();

    // Single pass over buildings and single pass over villagers (O(B + V), not O(B * V))
    expect(buildingsSpy).toHaveBeenCalledTimes(1);
    expect(villagersSpy).toHaveBeenCalledTimes(1);
    expect(getLastSnapshot()?.filledSlots).toBe(16);

    // Steady-state reconcile also performs exactly 1 building scan and 1 villager scan
    buildingsSpy.mockClear();
    villagersSpy.mockClear();
    system.reconcile();
    expect(buildingsSpy).toHaveBeenCalledTimes(1);
    expect(villagersSpy).toHaveBeenCalledTimes(1);

    // Lowering a target releases workers using the already-scanned bonfires (no extra scans during reconcile)
    const farmRow = getLastSnapshot()!.buildings.find((b) => b.type === BuildingType.FARM)!;
    buildingsSpy.mockClear();
    villagersSpy.mockClear();
    scene.game.events.emit(WORKFORCE_EVENTS.SET_TARGET, { buildingId: farmRow.id, target: 0 });
    // 1 scan in handleSetTarget to resolve buildingId + 1 scan in reconcile() = 2 total (0 extra in releaseWorker/snapshot)
    expect(buildingsSpy).toHaveBeenCalledTimes(2);
    expect(villagersSpy).toHaveBeenCalledTimes(1);
    expect(scene.villagerSystem.sendToRallyPoint).toHaveBeenCalledTimes(2);
  });

  it('deduplicates unchanged snapshots without JSON.stringify and caches acceptedResources by building type (#727)', () => {
    const farm1 = createBuilding(100, 100, BuildingType.FARM, { workerNeeds: 2 });
    const farm2 = createBuilding(180, 120, BuildingType.FARM, { workerNeeds: 2 });
    const v1 = createVillager('v1', 110, 110);

    const { scene, getLastSnapshot } = createMockScene({
      buildings: [farm1, farm2],
      villagers: [v1],
      season: Season.SPRING,
      food: 250,
    });

    const system = new StrongholdWorkforceSystem(scene as never);
    system.reconcile();

    const snapshotEmitsAfterFirst = scene.game.events.emit.mock.calls.filter(
      ([ev]) => ev === WORKFORCE_EVENTS.SNAPSHOT,
    ).length;
    expect(snapshotEmitsAfterFirst).toBe(1);

    // Cached acceptedResources array is shared across buildings of the same type
    const firstSnap = getLastSnapshot()!;
    expect(firstSnap.buildings[0].acceptedResources).toBe(firstSnap.buildings[1].acceptedResources);

    // Unchanged reconcile emits zero duplicate snapshots
    system.reconcile();
    system.reconcile();
    const snapshotEmitsAfterSteady = scene.game.events.emit.mock.calls.filter(
      ([ev]) => ev === WORKFORCE_EVENTS.SNAPSHOT,
    ).length;
    expect(snapshotEmitsAfterSteady).toBe(1);

    // Changing focus policy emits immediately
    system.setWorkforceFocus('harvest');
    const snapshotEmitsAfterPolicy = scene.game.events.emit.mock.calls.filter(
      ([ev]) => ev === WORKFORCE_EVENTS.SNAPSHOT,
    ).length;
    expect(snapshotEmitsAfterPolicy).toBe(2);
  });

  it('matches each workplace district only once per reconcile and guards post-SHUTDOWN calls (#808)', () => {
    const farm = createBuilding(500, 500, BuildingType.FARM, { workerNeeds: 2 });
    const lumber = createBuilding(520, 510, BuildingType.LUMBER_CAMP, { workerNeeds: 2 });
    const v1 = createVillager('v1', 505, 505);

    let radiusReads = 0;
    const trackedDistrict = {
      id: 'd-tracked',
      name: 'Central Basin',
      centroid: { x: 500, y: 500 },
      status: 'active',
      get radius() {
        radiusReads++;
        return 180;
      },
    };

    const { scene, getLastSnapshot } = createMockScene({
      buildings: [farm, lumber],
      villagers: [v1],
      season: Season.SPRING,
      food: 250,
      districts: [trackedDistrict],
    });
    const buildingsSpy = vi.spyOn(scene.buildings, 'getChildren');
    const villagersSpy = vi.spyOn(scene.villagerSystem, 'getAllVillagers');

    const system = new StrongholdWorkforceSystem(scene as never);
    system.reconcile();

    // 2 buildings x 1 district = 2 radius reads in reconcile(), reused in createSnapshot() (not 4)
    expect(radiusReads).toBe(2);
    expect(getLastSnapshot()?.buildings.every((b) => b.districtName === 'Central Basin')).toBe(true);

    // Trigger SHUTDOWN and verify all post-destroy calls safely no-op without scanning or emitting
    const shutdownCall = scene.events.once.mock.calls.find(([evt]) => evt === 'shutdown');
    expect(shutdownCall).toBeDefined();
    (shutdownCall![1] as () => void)();

    buildingsSpy.mockClear();
    villagersSpy.mockClear();
    scene.game.events.emit.mockClear();
    scene.cameras.main.centerOn.mockClear();

    const buildingId = getLastSnapshot()!.buildings[0].id;
    system.reconcile();
    system.publishSnapshot(true);
    expect(system.focusBuilding(buildingId)).toBe(false);
    expect(system.setWorkforceFocus('commerce')).toBe(false);
    expect(system.callMilitiaLevy()).toBe(false);

    expect(buildingsSpy).not.toHaveBeenCalled();
    expect(villagersSpy).not.toHaveBeenCalled();
    expect(scene.game.events.emit).not.toHaveBeenCalled();
    expect(scene.cameras.main.centerOn).not.toHaveBeenCalled();
  });

  it('excludes destroyed and NaN-HP buildings/bonfires and guards non-finite workerNeeds', () => {
    const deadBonfire = createBuilding(105, 105, BuildingType.BONFIRE, { workerNeeds: 0, hp: 0 });
    const liveBonfire = createBuilding(260, 260, BuildingType.BONFIRE, { workerNeeds: 0, hp: 100 });
    const nanHpFarm = createBuilding(120, 120, BuildingType.FARM, { workerNeeds: 2, hp: Number.NaN });
    const nanNeedsMine = createBuilding(140, 140, BuildingType.MARKET, { workerNeeds: Number.NaN, hp: 200 });
    const infNeedsQuarry = createBuilding(160, 160, BuildingType.HUNTERS_LODGE, {
      workerNeeds: Number.POSITIVE_INFINITY,
      hp: 200,
    });
    const liveLumber = createBuilding(100, 100, BuildingType.LUMBER_CAMP, { workerNeeds: 2, hp: 200 });
    const v1 = createVillager('v1', 102, 102);

    const { scene, getLastSnapshot } = createMockScene({
      buildings: [deadBonfire, liveBonfire, nanHpFarm, nanNeedsMine, infNeedsQuarry, liveLumber],
      villagers: [v1],
      season: Season.SPRING,
      food: 300,
    });

    const system = new StrongholdWorkforceSystem(scene as never);
    system.reconcile();

    const snap = getLastSnapshot()!;
    expect(snap.buildings.map((b) => b.type)).toEqual([BuildingType.LUMBER_CAMP]);
    expect(snap.totalSlots).toBe(2);
    expect(snap.enabledSlots).toBe(2);
    expect(snap.filledSlots).toBe(1);
    expect(v1.jobBuilding).toBe(liveLumber);

    // Releasing the worker must rally to the live bonfire, never the destroyed closer bonfire
    const lumberId = snap.buildings[0].id;
    scene.game.events.emit(WORKFORCE_EVENTS.SET_TARGET, { buildingId: lumberId, target: 0 });
    expect(scene.villagerSystem.sendToRallyPoint).toHaveBeenCalledWith(v1, 260, 260);
  });

  it('guards focusBuilding against non-finite building coordinates and terrain height', () => {
    const badCoordFarm = createBuilding(Number.NaN, 100, BuildingType.FARM, { workerNeeds: 2 });
    const goodFarm = createBuilding(320, 240, BuildingType.FARM, { workerNeeds: 2 });

    const { scene, getLastSnapshot } = createMockScene({
      buildings: [badCoordFarm, goodFarm],
      villagers: [],
      season: Season.SUMMER,
      food: 250,
    });
    scene.terrainSystem.getHeightAt.mockReturnValue(Number.NaN);

    const system = new StrongholdWorkforceSystem(scene as never);
    system.reconcile();

    const rows = getLastSnapshot()!.buildings;
    const badId = rows[0].id;
    const goodId = rows[1].id;

    expect(system.focusBuilding(badId)).toBe(false);
    expect(scene.cameras.main.centerOn).not.toHaveBeenCalled();

    expect(system.focusBuilding(goodId)).toBe(true);
    const expectedIso = toIsoElev(320, 240, 0);
    expect(scene.cameras.main.centerOn).toHaveBeenCalledWith(expectedIso.x, expectedIso.y);
  });

  it('prefers finite-coordinate idle villagers and guards militia levy against non-finite stronghold/clock data', () => {
    const nanStronghold = createBuilding(Number.NaN, 200, BuildingType.CASTLE, {
      workerNeeds: 0,
      hp: 500,
    });
    const nanHpStronghold = createBuilding(180, 180, BuildingType.TOWN_CENTER, {
      workerNeeds: 0,
      hp: Number.NaN,
    });
    const liveFarm = createBuilding(300, 300, BuildingType.FARM, { workerNeeds: 1, hp: 200 });
    const badVillager = createVillager('v-bad', Number.NaN, Number.NaN);
    const goodVillager = createVillager('v-good', 305, 305);

    const { scene, getLastSnapshot } = createMockScene({
      buildings: [nanStronghold, nanHpStronghold, liveFarm],
      villagers: [badVillager, goodVillager],
      season: Season.SUMMER,
      food: 500,
    });
    (scene as unknown as { gameTime: number }).gameTime = Number.NaN;

    const system = new StrongholdWorkforceSystem(scene as never);
    system.reconcile();

    // Finite-coordinate villager wins the single farm slot over the NaN-coordinate villager
    expect(goodVillager.jobBuilding).toBe(liveFarm);
    expect(badVillager.jobBuilding).toBeUndefined();

    // Militia levy is unavailable because neither stronghold has valid alive HP + finite coords
    expect(getLastSnapshot()?.militiaLevy?.available).toBe(false);
    const levy = system.getMilitiaLevyStatus();
    expect(levy.available).toBe(false);
    expect(system.callMilitiaLevy()).toBe(false);
  });
});
