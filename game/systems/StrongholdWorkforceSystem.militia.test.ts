import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scenes: { Events: { SHUTDOWN: 'shutdown' } },
    Math: {
      Clamp: (value: number, min: number, max: number) => Math.max(min, Math.min(max, value)),
      Distance: {
        Squared: (x1: number, y1: number, x2: number, y2: number) => (x2 - x1) ** 2 + (y2 - y1) ** 2,
      },
    },
  },
}));

import { BuildingType, Season, UnitStance, UnitState, UnitType, type VillagerData } from '../../types';
import {
  MILITIA_LEVY_COOLDOWN_MS,
  MILITIA_LEVY_FOOD_COST,
  MILITIA_LEVY_HAPPINESS_PENALTY,
  MILITIA_LEVY_WOOD_COST,
} from '../runtime/MilitiaLevyModel';
import { StrongholdWorkforceSystem, WORKFORCE_EVENTS } from './StrongholdWorkforceSystem';

function makeBuilding(
  type: BuildingType,
  x: number,
  y: number,
  options?: { owner?: number; hp?: number; workerNeeds?: number },
) {
  const data = new Map<string, unknown>([
    ['owner', options?.owner ?? 0],
    ['hp', options?.hp ?? 300],
    ['maxHp', 300],
    ['def', { type, name: type, workerNeeds: options?.workerNeeds ?? 0, maxHp: 300 }],
  ]);
  return {
    active: true,
    x,
    y,
    getData: (key: string) => data.get(key),
    setData: (key: string, val: unknown) => {
      data.set(key, val);
    },
  };
}

function makeVillager(id: string, x: number, y: number, jobBuilding?: ReturnType<typeof makeBuilding>): VillagerData {
  return {
    id,
    x,
    y,
    owner: 0,
    state: jobBuilding ? UnitState.WORKING : UnitState.IDLE,
    jobBuilding: jobBuilding as never,
    carryAmount: 0,
    carryType: null,
    gatherTimer: 0,
  };
}

function createHarness(options?: {
  buildings?: ReturnType<typeof makeBuilding>[];
  villagers?: VillagerData[];
  food?: number;
  wood?: number;
  happiness?: number;
  gameTime?: number;
}) {
  const listeners = new Map<string, Array<{ fn: (...args: unknown[]) => void; ctx?: unknown }>>();
  const emitted: Array<{ event: string; payload: unknown }> = [];
  const buildings = options?.buildings ?? [
    makeBuilding(BuildingType.TOWN_CENTER, 200, 200),
    makeBuilding(BuildingType.FARM, 260, 200, { workerNeeds: 1 }),
    makeBuilding(BuildingType.LUMBER_CAMP, 140, 200, { workerNeeds: 1 }),
  ];
  const villagers = [...(options?.villagers ?? [])];
  const spawnedUnits: Array<{ type: UnitType; x: number; y: number; owner: number; data: Map<string, unknown> }> = [];

  const playCivicBell = vi.fn();
  const showFloatingText = vi.fn();
  const addNotification = vi.fn();
  const updateStats = vi.fn();

  const scene = {
    gameTime: options?.gameTime ?? 10_000,
    currentSeason: Season.SUMMER,
    resources: {
      food: options?.food ?? 100,
      wood: options?.wood ?? 100,
      gold: 50,
    },
    happiness: options?.happiness ?? 80,
    population: villagers.length,
    buildings: {
      getChildren: () => buildings,
    },
    villagerSystem: {
      getAllVillagers: () => villagers,
      getIdleVillagers: (owner: number) => villagers.filter((v) => v.owner === owner && !v.jobBuilding),
      assignJob: vi.fn((v: VillagerData, b: unknown) => {
        v.jobBuilding = b as never;
        v.state = UnitState.WORKING;
      }),
      sendToRallyPoint: vi.fn(),
      destroyVillager: vi.fn((v: VillagerData) => {
        const idx = villagers.indexOf(v);
        if (idx !== -1) villagers.splice(idx, 1);
        scene.population = Math.max(0, scene.population - 1);
      }),
    },
    entityFactory: {
      spawnUnit: vi.fn((type: UnitType, x: number, y: number, owner: number) => {
        const data = new Map<string, unknown>();
        const unit = {
          type,
          x,
          y,
          owner,
          data,
          setData: (key: string, val: unknown) => {
            data.set(key, val);
          },
          getData: (key: string) => data.get(key),
        };
        spawnedUnits.push(unit);
        scene.population += 1;
        return unit;
      }),
    },
    economySystem: {
      assignJobs: vi.fn(),
      updateStats,
    },
    soundSystem: {
      playCivicBell,
    },
    feedbackSystem: {
      showFloatingText,
      addNotification,
    },
    game: {
      events: {
        on: (event: string, fn: (...args: unknown[]) => void, ctx?: unknown) => {
          const list = listeners.get(event) ?? [];
          list.push({ fn, ctx });
          listeners.set(event, list);
        },
        off: (event: string, fn: (...args: unknown[]) => void) => {
          const list = listeners.get(event) ?? [];
          listeners.set(event, list.filter((entry) => entry.fn !== fn));
        },
        emit: (event: string, payload?: unknown) => {
          emitted.push({ event, payload });
          for (const entry of listeners.get(event) ?? []) {
            entry.fn.call(entry.ctx, payload);
          }
        },
      },
    },
    events: {
      once: vi.fn(),
    },
  };

  const system = new StrongholdWorkforceSystem(scene as never);
  return {
    scene,
    system,
    villagers,
    spawnedUnits,
    emitted,
    playCivicBell,
    showFloatingText,
    addNotification,
    updateStats,
  };
}

describe('StrongholdWorkforceSystem — Civic Militia Levy', () => {
  it('mobilizes an idle villager first into a defensive Pikeman, deducts resources & happiness, and enforces cooldown', () => {
    const farm = makeBuilding(BuildingType.FARM, 260, 200, { workerNeeds: 1 });
    const tc = makeBuilding(BuildingType.TOWN_CENTER, 200, 200);
    const workingFarmer = makeVillager('v_farm', 260, 200, farm);
    const idle1 = makeVillager('v_idle_1', 180, 180);
    const idle2 = makeVillager('v_idle_2', 190, 180);

    const h = createHarness({
      buildings: [tc, farm],
      villagers: [workingFarmer, idle1, idle2],
      food: 80,
      wood: 60,
      happiness: 75,
      gameTime: 20_000,
    });

    expect(h.system.getMilitiaLevyStatus().available).toBe(true);

    // Trigger via HUD event bus
    h.scene.game.events.emit(WORKFORCE_EVENTS.CALL_MILITIA);

    // Idle villager was drafted, leaving net population unchanged (3 -> 3)
    expect(h.scene.villagerSystem.destroyVillager).toHaveBeenCalledWith(idle1);
    expect(h.villagers.map((v) => v.id)).toEqual(['v_farm', 'v_idle_2']);
    expect(h.spawnedUnits).toHaveLength(1);
    expect(h.spawnedUnits[0].type).toBe(UnitType.PIKESMAN);
    expect(h.spawnedUnits[0].owner).toBe(0);
    expect(h.spawnedUnits[0].data.get('stance')).toBe(UnitStance.DEFENSIVE);
    expect(h.scene.population).toBe(3);

    // Real economic & civic trade-off applied
    expect(h.scene.resources.food).toBe(80 - MILITIA_LEVY_FOOD_COST);
    expect(h.scene.resources.wood).toBe(60 - MILITIA_LEVY_WOOD_COST);
    expect(h.scene.happiness).toBe(75 - MILITIA_LEVY_HAPPINESS_PENALTY);

    // Audio & clickable civic feedback fired at Town Center
    expect(h.playCivicBell).toHaveBeenCalledWith(200, 200, 'alarm');
    expect(h.showFloatingText).toHaveBeenCalledWith(200, 156, 'Militia Levy!', '#fbbf24');
    expect(h.addNotification).toHaveBeenCalledWith(
      expect.stringContaining('Militia levy raised'),
      'warning',
      4500,
      undefined,
      undefined,
      { x: 200, y: 200 },
    );

    // Immediate second levy is blocked by cooldown
    expect(h.system.callMilitiaLevy()).toBe(false);
    expect(h.system.getMilitiaLevyStatus().reason).toBe('cooldown');
    expect(h.spawnedUnits).toHaveLength(1);

    // After cooldown expires, reserve guard still blocks because only 2 civilians remain
    h.scene.gameTime = 20_000 + MILITIA_LEVY_COOLDOWN_MS;
    expect(h.system.getMilitiaLevyStatus().available).toBe(false);
    expect(h.system.getMilitiaLevyStatus().reason).toBe('insufficient_workers');
  });

  it('falls back to Castle stronghold and drafts from the lowest-priority workplace when all villagers are busy', () => {
    const castle = makeBuilding(BuildingType.CASTLE, 400, 300);
    const farm = makeBuilding(BuildingType.FARM, 260, 200, { workerNeeds: 1 });
    const lumber = makeBuilding(BuildingType.LUMBER_CAMP, 140, 200, { workerNeeds: 1 });
    const hunter = makeBuilding(BuildingType.HUNTERS_LODGE, 160, 220, { workerNeeds: 1 });

    const vFarm = makeVillager('v_farm', 260, 200, farm);
    const vLumber = makeVillager('v_lumber', 140, 200, lumber);
    const vHunter = makeVillager('v_hunter', 160, 220, hunter);

    const h = createHarness({
      buildings: [castle, farm, lumber, hunter],
      villagers: [vFarm, vLumber, vHunter],
      food: 100,
      wood: 100,
      gameTime: 50_000,
    });
    // Harvest focus boosts Farm & Hunter's Lodge above Lumber Camp
    h.system.setWorkforceFocus('harvest', { reconcile: false });

    expect(h.system.callMilitiaLevy()).toBe(true);
    expect(h.scene.villagerSystem.destroyVillager).toHaveBeenCalledWith(vLumber);
    expect(h.playCivicBell).toHaveBeenCalledWith(400, 300, 'alarm');
  });

  it('emits exactly one authoritative workforce snapshot when raising a militia levy (#808)', () => {
    const tc = makeBuilding(BuildingType.TOWN_CENTER, 200, 200);
    const farm = makeBuilding(BuildingType.FARM, 260, 200, { workerNeeds: 1 });
    const v1 = makeVillager('v1', 260, 200, farm);
    const v2 = makeVillager('v2', 180, 180);
    const v3 = makeVillager('v3', 190, 180);

    const h = createHarness({
      buildings: [tc, farm],
      villagers: [v1, v2, v3],
      food: 100,
      wood: 100,
      gameTime: 30_000,
    });

    h.emitted.length = 0;
    expect(h.system.callMilitiaLevy()).toBe(true);

    const snapshotEvents = h.emitted.filter((e) => e.event === WORKFORCE_EVENTS.SNAPSHOT);
    expect(snapshotEvents).toHaveLength(1);
    const payload = snapshotEvents[0].payload as {
      totalVillagers: number;
      militiaLevy?: { available: boolean; reason?: string };
    };
    expect(payload.totalVillagers).toBe(2);
    expect(payload.militiaLevy?.available).toBe(false);
    expect(payload.militiaLevy?.reason).toBe('cooldown');
  });
});
