import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Math: {
      Between: vi.fn(() => 0),
      Distance: {
        Between: (x1: number, y1: number, x2: number, y2: number) => Math.hypot(x2 - x1, y2 - y1),
      },
      Vector2: class Vector2 {
        public x: number;
        public y: number;
        constructor(x = 0, y = 0) {
          this.x = x;
          this.y = y;
        }
      },
    },
  },
}));

vi.mock('../MainScene', () => ({ MainScene: class {} }));

import { BuildingType, MapMode, Season, UnitStance, UnitState, UnitType } from '../../types';
import { EnemyAISystem } from './EnemyAISystem';
import type { GameContext } from '../runtime/GameContext';
import type { MainScene } from '../MainScene';

interface MockUnit {
  x: number;
  y: number;
  state: UnitState;
  unitType: UnitType;
  data: Record<string, unknown>;
  getData: (key: string) => unknown;
  setData: (key: string, value: unknown) => void;
}

function makeMockUnit(
  owner: number,
  unitType: UnitType,
  x: number,
  y: number,
  state: UnitState = UnitState.IDLE,
): MockUnit {
  const data: Record<string, unknown> = {
    owner,
    unitType,
    hp: 100,
    stance: UnitStance.HOLD,
  };
  return {
    x,
    y,
    state,
    unitType,
    data,
    getData: (key: string) => data[key],
    setData: (key: string, value: unknown) => {
      data[key] = value;
    },
  };
}

function makeMockBuilding(owner: number, type: BuildingType, x: number, y: number) {
  const data: Record<string, unknown> = {
    owner,
    def: { type },
    hp: 300,
  };
  return {
    active: true,
    scene: {},
    x,
    y,
    getData: (key: string) => data[key],
    setData: (key: string, value: unknown) => {
      data[key] = value;
    },
  };
}

function createHarness(options: {
  peacefulMode?: boolean;
  gameTime?: number;
  treatyLength?: number;
  units?: MockUnit[];
  buildings?: ReturnType<typeof makeMockBuilding>[];
  convoys?: Array<{ routeId: string; owner: number; cargo: 'food' | 'wood' | 'goods' | 'military'; x: number; y: number; progress: number; returning: boolean }>;
  settlements?: Array<{ id: string; name: string; role: string; status: string; militaryGarrison: number; buildingCount: number; centroid: { x: number; y: number } }>;
  districts?: Array<{ id: string; name: string; archetype: string; status: 'thriving' | 'stable' | 'damaged' | 'under_attack'; buildingCount: number; centroid: { x: number; y: number } }>;
}) {
  const commandMove = vi.fn();
  const commandAttackMove = vi.fn();
  const commandAttack = vi.fn();
  const addNotification = vi.fn();
  const notifyAITaunt = vi.fn();

  const ctx = {
    state: {
      getSnapshot: () => ({
        mapMode: MapMode.FIXED,
        mapWidth: 3200,
        mapHeight: 3200,
        aiDisabled: false,
        peacefulMode: options.peacefulMode ?? false,
        gameTime: options.gameTime ?? 180_000,
        treatyLength: options.treatyLength ?? 60_000,
        currentSeason: Season.SPRING,
      }),
    },
    entities: {
      getUnits: () => ({ getChildren: () => options.units ?? [] }),
      getBuildings: () => ({ getChildren: () => options.buildings ?? [] }),
    },
    systems: {
      getUnitSystem: () => ({ commandMove, commandAttackMove, commandAttack }),
      getFeedbackSystem: () => ({ addNotification, notifyAITaunt, notifyEnemyApproaching: vi.fn() }),
      getLogisticsCartSystem: () => ({ getActiveCartSnapshots: () => options.convoys ?? [] }),
      getEmergentDistrictSystem: () => ({
        getRealmOverview: () => ({ settlements: options.settlements ?? [] }),
        getDistricts: () => options.districts ?? [],
      }),
    },
    events: { emit: vi.fn(), on: vi.fn(), off: vi.fn() },
    scene: {},
  } as unknown as GameContext<MainScene>;

  const ai = new EnemyAISystem(ctx);
  const internals = ai as unknown as {
    personality: 'balanced';
    baseX: number;
    baseY: number;
    refreshMilitaryCache: () => void;
  };
  internals.personality = 'balanced';
  internals.baseX = 2400;
  internals.baseY = 2400;
  internals.refreshMilitaryCache();

  return { ai, commandAttackMove, commandAttack, addNotification };
}

describe('EnemyAISystem Living City tactical raiding', () => {
  it('dispatches fast raiders via commandAttackMove to intercept an active player logistics convoy', () => {
    const units = [
      makeMockUnit(1, UnitType.PIKESMAN, 2380, 2380),
      makeMockUnit(1, UnitType.PIKESMAN, 2390, 2390),
      makeMockUnit(1, UnitType.RAM, 2400, 2400),
      makeMockUnit(1, UnitType.CAVALRY, 2410, 2410),
      makeMockUnit(1, UnitType.ARCHER, 2420, 2420),
      makeMockUnit(1, UnitType.CAVALRY, 2430, 2430),
    ];
    const buildings = [makeMockBuilding(0, BuildingType.TOWN_CENTER, 600, 600)];

    const { ai, commandAttackMove, commandAttack, addNotification } = createHarness({
      units,
      buildings,
      convoys: [
        { routeId: 'route-goods-1', owner: 0, cargo: 'goods', x: 1500, y: 1500, progress: 0.5, returning: false },
      ],
    });

    const plan = ai.tickLivingCityRaid(200_000);
    expect(plan).not.toBeNull();
    expect(plan?.kind).toBe('convoy');
    expect(commandAttack).not.toHaveBeenCalled();
    expect(commandAttackMove).toHaveBeenCalledTimes(1);

    const [dispatchedUnits, targetVec] = commandAttackMove.mock.calls[0];
    expect(dispatchedUnits).toHaveLength(3);
    expect(dispatchedUnits.map((u: MockUnit) => u.unitType)).toEqual([
      UnitType.CAVALRY,
      UnitType.CAVALRY,
      UnitType.ARCHER,
    ]);
    expect(targetVec.x).toBe(1500);
    expect(targetVec.y).toBe(1500);
    expect(addNotification).toHaveBeenCalledWith(
      expect.stringContaining('supply convoy'),
      'warning',
      4500,
    );
  });

  it('dispatches raiders via commandAttack against a vulnerable player satellite settlement building', () => {
    const units = [
      makeMockUnit(1, UnitType.PIKESMAN, 2380, 2380),
      makeMockUnit(1, UnitType.PIKESMAN, 2390, 2390),
      makeMockUnit(1, UnitType.PIKESMAN, 2400, 2400),
      makeMockUnit(1, UnitType.CAVALRY, 2410, 2410),
      makeMockUnit(1, UnitType.ARCHER, 2420, 2420),
    ];
    const outpostStorehouse = makeMockBuilding(0, BuildingType.MARKET, 1620, 1610);
    const buildings = [
      makeMockBuilding(0, BuildingType.TOWN_CENTER, 600, 600),
      outpostStorehouse,
    ];

    const { ai, commandAttack, addNotification } = createHarness({
      units,
      buildings,
      settlements: [
        {
          id: 'sat-1',
          name: 'River Outpost',
          role: 'farming_settlement',
          status: 'isolated',
          militaryGarrison: 0,
          buildingCount: 3,
          centroid: { x: 1600, y: 1600 },
        },
      ],
    });

    const plan = ai.tickLivingCityRaid(200_000);
    expect(plan).not.toBeNull();
    expect(plan?.kind).toBe('satellite');
    expect(commandAttack).toHaveBeenCalledTimes(1);
    expect(commandAttack.mock.calls[0][1]).toBe(outpostStorehouse);
    expect(addNotification).toHaveBeenCalledWith(
      'Enemy raiders advancing on River Outpost!',
      'warning',
      4500,
    );
  });

  it('aborts raids when the AI base is under threat or peacefulMode is enabled', () => {
    const units = [
      makeMockUnit(1, UnitType.CAVALRY, 2400, 2400),
      makeMockUnit(1, UnitType.CAVALRY, 2410, 2410),
      makeMockUnit(1, UnitType.ARCHER, 2420, 2420),
      makeMockUnit(1, UnitType.PIKESMAN, 2430, 2430),
      makeMockUnit(1, UnitType.PIKESMAN, 2440, 2440),
      makeMockUnit(0, UnitType.CAVALRY, 2350, 2350),
    ];
    const convoys = [
      { routeId: 'route-1', owner: 0, cargo: 'goods' as const, x: 1500, y: 1500, progress: 0.5, returning: false },
    ];

    const underThreat = createHarness({ units, convoys });
    expect(underThreat.ai.tickLivingCityRaid(200_000)).toBeNull();
    expect(underThreat.commandAttackMove).not.toHaveBeenCalled();

    const peaceful = createHarness({
      peacefulMode: true,
      units: units.slice(0, 5),
      convoys,
    });
    expect(peaceful.ai.tickLivingCityRaid(200_000)).toBeNull();
    expect(peaceful.commandAttackMove).not.toHaveBeenCalled();
  });
});
