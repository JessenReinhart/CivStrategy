import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scenes: {
      Events: {
        UPDATE: 'update',
        SHUTDOWN: 'shutdown',
      },
    },
    Math: {
      Clamp: (value: number, min: number, max: number) => Math.min(max, Math.max(min, value)),
      Distance: {
        Between: (x1: number, y1: number, x2: number, y2: number) => Math.hypot(x2 - x1, y2 - y1),
      },
    },
  },
}));

vi.mock('../MainScene', () => ({ MainScene: class {} }));

import { BuildingType, Season } from '../../types';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { EconomySystem } from './EconomySystem';
import { LogisticsCartSystem } from './LogisticsCartSystem';

function makeBuildingObj(x: number, y: number, owner: number, type: BuildingType) {
  const data = new Map<string, unknown>([
    ['owner', owner],
    ['hp', 300],
    ['def', { type }],
  ]);
  return {
    x,
    y,
    active: true,
    getData: (k: string) => data.get(k),
    setData: (k: string, v: unknown) => data.set(k, v),
  };
}

function makeLogisticsContext(opts: {
  buildings: ReturnType<typeof makeBuildingObj>[];
  currentSeason: Season;
  roadMultiplier: number;
}): GameContext<MainScene> {
  const scene = {
    gameTime: 0,
    currentSeason: opts.currentSeason,
    buildings: { getChildren: () => opts.buildings },
    units: { getChildren: () => [] },
    cameras: { main: { zoom: 1, worldView: { x: -1000, y: -1000, width: 3000, height: 3000 } } },
    events: { on: vi.fn(), once: vi.fn(), off: vi.fn() },
    textures: { exists: vi.fn(() => false), addCanvas: vi.fn() },
  } as unknown as MainScene;

  return {
    scene,
    state: {
      getSnapshot: () => ({
        gameTime: scene.gameTime,
        currentSeason: opts.currentSeason,
        currentAge: 'Town',
        peacefulMode: false,
      }),
      addResources: vi.fn(),
    },
    entities: {
      getBuildings: () => ({ getChildren: () => opts.buildings }),
      getUnits: () => ({ getChildren: () => [] }),
    },
    systems: {
      getTerrainSystem: () => ({
        getHeightAt: () => 0.4,
        getRoadSpeedMultiplierAt: () => opts.roadMultiplier,
        emergentRoads: { recordTrafficAt: vi.fn() },
      }),
      getDayNightSystem: () => ({ getState: () => ({ hour: 12 }) }),
      getFeedbackSystem: () => ({ showFloatingResource: vi.fn() }),
    },
    events: { on: vi.fn(), once: vi.fn(), off: vi.fn(), emit: vi.fn() },
  } as unknown as GameContext<MainScene>;
}

describe('Living City Phase 5 production-chain road, seasonal & alert integration (#579)', () => {
  it('forwards midpoint paved-road status and current season from LogisticsCartSystem into production chains', () => {
    const buildings = [
      makeBuildingObj(100, 100, 0, BuildingType.TOWN_CENTER),
      makeBuildingObj(320, 100, 0, BuildingType.MARKET),
      makeBuildingObj(500, 100, 0, BuildingType.FARM),
      makeBuildingObj(100, 320, 0, BuildingType.LUMBER_CAMP),
      makeBuildingObj(320, 320, 0, BuildingType.BARRACKS),
    ];

    const unpavedWinter = new LogisticsCartSystem(
      makeLogisticsContext({ buildings, currentSeason: Season.WINTER, roadMultiplier: 1.0 }),
    );
    const pavedWinter = new LogisticsCartSystem(
      makeLogisticsContext({ buildings, currentSeason: Season.WINTER, roadMultiplier: 1.22 }),
    );
    const unpavedAutumn = new LogisticsCartSystem(
      makeLogisticsContext({ buildings, currentSeason: Season.AUTUMN, roadMultiplier: 1.0 }),
    );

    unpavedWinter.step(16, 1000);
    pavedWinter.step(16, 1000);
    unpavedAutumn.step(16, 1000);

    const winterUnpavedStatuses = unpavedWinter.getRouteStatuses(1000);
    const winterPavedStatuses = pavedWinter.getRouteStatuses(1000);
    expect(winterUnpavedStatuses.length).toBeGreaterThan(0);
    expect(winterUnpavedStatuses.every((s) => s.isPaved === false)).toBe(true);
    expect(winterPavedStatuses.every((s) => s.isPaved === true)).toBe(true);

    const winterUnpavedChains = unpavedWinter.getProductionChains(0, 1000);
    const winterPavedChains = pavedWinter.getProductionChains(0, 1000);
    const autumnUnpavedChains = unpavedAutumn.getProductionChains(0, 1000);

    expect(winterPavedChains.foodBonusPerTick).toBeGreaterThan(winterUnpavedChains.foodBonusPerTick);
    expect(winterPavedChains.goldBonusPerTick).toBeGreaterThan(winterUnpavedChains.goldBonusPerTick);
    expect(winterPavedChains.trainingSpeedMultiplier).toBeGreaterThan(winterUnpavedChains.trainingSpeedMultiplier);
    expect(autumnUnpavedChains.foodBonusPerTick).toBeGreaterThan(winterUnpavedChains.foodBonusPerTick);

    unpavedWinter.destroy();
    pavedWinter.destroy();
    unpavedAutumn.destroy();
  });

  it('emits cooldown-gated disruption warnings and restoration notices in EconomySystem when chains flip', () => {
    const tc = makeBuildingObj(0, 0, 0, BuildingType.TOWN_CENTER);
    let chainSummary: {
      chains: Array<{
        id: 'provisions' | 'crafted_goods' | 'armaments';
        label: string;
        status: 'active' | 'disrupted' | 'inactive';
        activeLinks: number;
        disruptedLinks: number;
      }>;
      foodBonusPerTick: number;
      goldBonusPerTick: number;
      happinessBonus: number;
      trainingSpeedMultiplier: number;
    } = {
      chains: [
        { id: 'provisions', label: 'Provisions', status: 'active', activeLinks: 1, disruptedLinks: 0 },
        { id: 'crafted_goods', label: 'Goods', status: 'active', activeLinks: 1, disruptedLinks: 0 },
        { id: 'armaments', label: 'Armaments', status: 'inactive', activeLinks: 0, disruptedLinks: 0 },
      ],
      foodBonusPerTick: 2,
      goldBonusPerTick: 3,
      happinessBonus: 1,
      trainingSpeedMultiplier: 1.0,
    };
    const addNotification = vi.fn();
    const scene = {
      population: 6,
      maxPopulation: 20,
      happiness: 80,
      taxRate: 1,
      gameTime: 1000,
      peacefulMode: false,
      treatyLength: 0,
      faction: 'Romans',
      enemyFaction: 'Gauls',
      resources: { wood: 100, food: 100, gold: 0 },
      buildings: { getChildren: () => [tc] },
      units: { getChildren: () => [] },
      logisticsCartSystem: {
        getProductionChains: () => chainSummary,
        getStats: () => ({
          activeRoutes: 2,
          activeCarts: 2,
          disruptedRoutes: 0,
          totalDeliveries: 0,
          totalRaids: 0,
          productionChains: chainSummary,
        }),
      },
      feedbackSystem: {
        showFloatingResource: vi.fn(),
        notifyHappinessCritical: vi.fn(),
        notifyEnemyApproaching: vi.fn(),
        addNotification,
        getNotifications: () => [],
      },
      unitSystem: { currentFormation: 'box', currentStance: 'hold' },
      game: { events: { emit: vi.fn() } },
    } as unknown as MainScene;

    const economy = new EconomySystem(scene);
    economy.tickEconomy();
    expect(addNotification).not.toHaveBeenCalled();

    // Raid disrupts Provisions and Goods -> warning notifications emitted
    chainSummary = {
      ...chainSummary,
      chains: [
        { id: 'provisions', label: 'Provisions', status: 'disrupted', activeLinks: 0, disruptedLinks: 1 },
        { id: 'crafted_goods', label: 'Goods', status: 'disrupted', activeLinks: 0, disruptedLinks: 1 },
        { id: 'armaments', label: 'Armaments', status: 'inactive', activeLinks: 0, disruptedLinks: 0 },
      ],
      foodBonusPerTick: 0,
      goldBonusPerTick: 0,
      happinessBonus: 0,
    };
    scene.gameTime = 2000;
    economy.tickEconomy();
    expect(addNotification).toHaveBeenCalledTimes(2);
    expect(addNotification).toHaveBeenCalledWith(
      'Provisions supply chain disrupted — food convoy raided!',
      'warning',
      4500,
    );
    expect(addNotification).toHaveBeenCalledWith(
      'Crafted Goods supply chain disrupted — commerce slowed!',
      'warning',
      4500,
    );

    // Route recovers after 18s -> restoration info notifications fire even within 20s of disruption
    chainSummary = {
      ...chainSummary,
      chains: [
        { id: 'provisions', label: 'Provisions', status: 'active', activeLinks: 1, disruptedLinks: 0 },
        { id: 'crafted_goods', label: 'Goods', status: 'active', activeLinks: 1, disruptedLinks: 0 },
        { id: 'armaments', label: 'Armaments', status: 'inactive', activeLinks: 0, disruptedLinks: 0 },
      ],
      foodBonusPerTick: 2,
      goldBonusPerTick: 3,
      happinessBonus: 1,
    };
    scene.gameTime = 20_000;
    economy.tickEconomy();
    expect(addNotification).toHaveBeenCalledTimes(4);
    expect(addNotification).toHaveBeenCalledWith('Provisions supply chain restored', 'info', 3500);
    expect(addNotification).toHaveBeenCalledWith('Goods supply chain restored', 'info', 3500);

    // Immediate re-disruption within 20s cooldown is suppressed
    chainSummary = {
      ...chainSummary,
      chains: [
        { id: 'provisions', label: 'Provisions', status: 'disrupted', activeLinks: 0, disruptedLinks: 1 },
        { id: 'crafted_goods', label: 'Goods', status: 'active', activeLinks: 1, disruptedLinks: 0 },
        { id: 'armaments', label: 'Armaments', status: 'inactive', activeLinks: 0, disruptedLinks: 0 },
      ],
    };
    scene.gameTime = 21_000;
    economy.tickEconomy();
    expect(addNotification).toHaveBeenCalledTimes(4);
  });
});
