/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Math: {
      Distance: { Between: () => 0 },
      Between: (min: number) => min,
    },
  },
}));

import { BUILDINGS, MARKET_TRADE_AMOUNT } from '../../constants';
import { Age, BuildingType, type GameStats } from '../../types';
import { EVENTS } from '../../constants';
import type { EmergentDistrict } from '../runtime/EmergentDistrictModel';
import { EconomySystem } from './EconomySystem';

function makeMarketBuilding(x: number, y: number) {
  return {
    active: true,
    x,
    y,
    getData: (k: string) => {
      if (k === 'owner') return 0;
      if (k === 'hp') return 400;
      if (k === 'def') return BUILDINGS[BuildingType.MARKET];
      return undefined;
    },
  };
}

function makeLivingCityMarketScene(opts: {
  wood?: number;
  food?: number;
  gold?: number;
  markets?: Array<{ x: number; y: number }>;
  getDistrictAt?: (x: number, y: number) => Partial<EmergentDistrict> | null;
  getRoadTierAt?: (x: number, y: number) => number;
  connectedSatellites?: number;
  raidedRoutes?: number;
} = {}) {
  const resources = {
    wood: opts.wood ?? 200,
    food: opts.food ?? 200,
    gold: opts.gold ?? 200,
  };
  const markets = (opts.markets ?? [{ x: 400, y: 300 }]).map((m) => makeMarketBuilding(m.x, m.y));
  const floatingTexts: Array<{ x: number; y: number; text: string; color: string }> = [];
  const floatingResources: Array<{ x: number; y: number; amount: number; label: string }> = [];

  const scene: any = {
    resources,
    population: 12,
    maxPopulation: 20,
    happiness: 70,
    taxRate: 10,
    currentAge: Age.TOWN,
    buildings: { getChildren: () => markets },
    units: { getChildren: () => [] },
    villagerSystem: { getAllVillagers: () => [] },
    animalSystem: { getAnimals: () => [] },
    emergentDistrictSystem: {
      getDistrictAt: (x: number, y: number) => {
        const partial = opts.getDistrictAt?.(x, y);
        if (!partial) return null;
        return {
          id: 'dist-mkt',
          archetype: 'market',
          defaultName: 'Market District',
          name: 'Grand Bazaar',
          isCustomNamed: false,
          centroid: { x, y },
          radius: 220,
          buildingCount: 4,
          avgHpRatio: 1,
          prosperity: 85,
          status: 'thriving',
          ...partial,
        };
      },
      getRealmOverview: () => ({
        settlements: [],
        regionalRoutes: [],
        satelliteCount: opts.connectedSatellites ?? 0,
        connectedSatellites: opts.connectedSatellites ?? 0,
        raidedRoutes: opts.raidedRoutes ?? 0,
      }),
    },
    terrainSystem: opts.getRoadTierAt
      ? { getRoadTierAt: opts.getRoadTierAt }
      : undefined,
    feedbackSystem: {
      showFloatingResource: (x: number, y: number, amount: number, label: string) => {
        floatingResources.push({ x, y, amount, label });
      },
      getNotifications: () => [],
      showFloatingText: (x: number, y: number, text: string, color: string) => {
        floatingTexts.push({ x, y, text, color });
      },
    },
    game: { events: { emit: vi.fn() } },
    events: { emit: vi.fn() },
  };

  return { scene, resources, floatingTexts, floatingResources };
}

describe('EconomySystem Living City dynamic Market Exchange', () => {
  it('applies Market District + Paved Road + Regional Trade discounts/bonuses and emits emerald cue', () => {
    const { scene, resources, floatingTexts } = makeLivingCityMarketScene({
      wood: 100,
      gold: 200,
      getDistrictAt: () => ({ archetype: 'market', status: 'thriving' }),
      getRoadTierAt: () => 3,
      connectedSatellites: 2,
      raidedRoutes: 0,
    });
    const eco = new EconomySystem(scene);
    vi.spyOn(eco, 'updateStats').mockImplementation(() => {});

    const quote = eco.getMarketExchangeQuote('wood', MARKET_TRADE_AMOUNT);
    expect(quote).not.toBeNull();
    expect(quote!.buyPrice).toBe(49);
    expect(quote!.sellPrice).toBe(47);
    expect(quote!.percentDelta).toBe(18);

    expect(eco.executeMarketTrade({ action: 'buy', resource: 'wood' })).toBe(true);
    expect(resources.gold).toBe(200 - 49);
    expect(resources.wood).toBe(100 + MARKET_TRADE_AMOUNT);
    expect(floatingTexts).toContainEqual({
      x: 400,
      y: 266,
      text: 'Trade +18% · Market District · Paved Road',
      color: '#6ee7b7',
    });

    expect(eco.executeMarketTrade({ action: 'sell', resource: 'wood' })).toBe(true);
    expect(resources.gold).toBe(200 - 49 + 47);
    expect(resources.wood).toBe(100);
  });

  it('selects the most advantaged active Market when multiple Markets exist', () => {
    const { scene } = makeLivingCityMarketScene({
      markets: [
        { x: 100, y: 100 }, // remote unimproved market
        { x: 500, y: 500 }, // thriving Market District + paved road
      ],
      getDistrictAt: (x) => (x >= 450 ? { archetype: 'market', status: 'thriving' } : null),
      getRoadTierAt: (x) => (x >= 450 ? 3 : 0),
    });
    const eco = new EconomySystem(scene);

    const quote = eco.getMarketExchangeQuote('food');
    expect(quote?.percentDelta).toBe(15);
    expect(quote?.buyPrice).toBe(51);
    expect(quote?.sellPrice).toBe(46);
  });

  it('applies Raid Tariff penalty and emits soft-red cue when the Market district is under attack', () => {
    const { scene, resources, floatingTexts } = makeLivingCityMarketScene({
      food: 100,
      gold: 100,
      getDistrictAt: () => ({ archetype: 'market', status: 'under_attack' }),
    });
    const eco = new EconomySystem(scene);
    vi.spyOn(eco, 'updateStats').mockImplementation(() => {});

    expect(eco.executeMarketTrade({ action: 'buy', resource: 'food' })).toBe(true);
    expect(resources.gold).toBe(100 - 69);
    expect(floatingTexts).toContainEqual({
      x: 400,
      y: 266,
      text: 'Trade -15% · Raid Tariff',
      color: '#fca5a5',
    });
  });

  it('returns null quote when the player has no active Market', () => {
    const { scene } = makeLivingCityMarketScene({ markets: [] });
    const eco = new EconomySystem(scene);
    expect(eco.getMarketExchangeQuote('wood')).toBeNull();
  });

  it('publishes live marketExchange and reconstruction summaries on selectedBuildingInfo', () => {
    const { scene } = makeLivingCityMarketScene({
      wood: 100,
      food: 100,
      gold: 200,
      getDistrictAt: () => ({ archetype: 'market', status: 'thriving' }),
      getRoadTierAt: () => 3,
      connectedSatellites: 1,
      raidedRoutes: 0,
    });
    const damagedMarket = {
      active: true,
      x: 400,
      y: 300,
      getData: (k: string) => {
        if (k === 'owner') return 0;
        if (k === 'hp') return 200;
        if (k === 'def') return BUILDINGS[BuildingType.MARKET];
        return undefined;
      },
    };
    scene.buildings = { getChildren: () => [damagedMarket] };
    scene.selectedBuilding = damagedMarket;
    scene.buildingManager = {
      getSelectedBuilding: () => damagedMarket,
      isRepairing: () => false,
    };
    scene.inputManager = { selectedBuilding: damagedMarket };
    scene.atmosphericSystem = { isTiltShiftEnabled: () => false, getTiltShiftBlur: () => 0 };
    scene.unitSystem = { currentFormation: 0, currentStance: 0 };
    scene.dayNightSystem = { getCurrentSeason: () => 0 };
    scene.researchManager = { getActive: () => null, getSnapshot: () => ({ completed: [] }) };
    scene.notifications = [];
    scene.time = { now: 1000 };

    let emitted = null as GameStats | null;
    scene.game.events.emit = (ev: string, payload: GameStats) => {
      if (ev === EVENTS.UPDATE_STATS) emitted = payload;
    };

    const eco = new EconomySystem(scene);
    eco.updateStats();

    const woodQuote = eco.getMarketExchangeQuote('wood', MARKET_TRADE_AMOUNT)!;
    const foodQuote = eco.getMarketExchangeQuote('food', MARKET_TRADE_AMOUNT)!;
    expect(emitted?.selectedBuildingInfo?.marketExchange).toEqual({
      amount: MARKET_TRADE_AMOUNT,
      woodBuyPrice: woodQuote.buyPrice,
      woodSellPrice: woodQuote.sellPrice,
      foodBuyPrice: foodQuote.buyPrice,
      foodSellPrice: foodQuote.sellPrice,
      percentDelta: woodQuote.percentDelta,
      isFavorable: true,
      isDisrupted: false,
      factorLabels: ['Market District', 'Paved Road'],
    });
    expect(emitted?.selectedBuildingInfo?.reconstruction).toEqual({
      percentDelta: 25,
      isAccelerated: true,
      isSlowed: false,
      factorLabels: ['Paved Road'],
    });
  });
});
