/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Math: {
      Distance: { Between: () => 0 },
      Between: (min: number) => min,
    },
  },
}));

import { EconomySystem } from './EconomySystem';
import { BuildingType, Age } from '../../types';
import {
  BUILDINGS,
  AGE_CONFIGS,
  MARKET_TRADE_AMOUNT,
  MARKET_BUY_PRICES,
  MARKET_SELL_PRICES,
} from '../../constants';
import { BUILDING_SPRITE_VISUALS } from './BuildingSpriteVisuals';

function makeMarketScene(opts: {
  wood?: number;
  food?: number;
  gold?: number;
  hasMarket?: boolean;
} = {}) {
  const resources = {
    wood: opts.wood ?? 200,
    food: opts.food ?? 200,
    gold: opts.gold ?? 150,
  };
  const marketBuilding = {
    active: true,
    x: 420,
    y: 360,
    getData: (k: string) => {
      if (k === 'owner') return 0;
      if (k === 'hp') return 400;
      if (k === 'def') return BUILDINGS[BuildingType.MARKET];
      return undefined;
    },
  };
  const buildingsList = opts.hasMarket === false ? [] : [marketBuilding];
  const floatingResources: Array<{ x: number; y: number; amount: number; label: string }> = [];
  const floatingTexts: Array<{ text: string }> = [];
  const emittedEvents: string[] = [];

  const scene: any = {
    resources,
    population: 5,
    maxPopulation: 10,
    happiness: 60,
    taxRate: 10,
    currentAge: Age.TOWN,
    buildings: { getChildren: () => buildingsList },
    units: { getChildren: () => [] },
    villagerSystem: { getAllVillagers: () => [] },
    animalSystem: { getAnimals: () => [] },
    feedbackSystem: {
      showFloatingResource: (x: number, y: number, amount: number, label: string) => {
        floatingResources.push({ x, y, amount, label });
      },
      showFloatingText: (_x: number, _y: number, text: string) => {
        floatingTexts.push({ text });
      },
    },
    game: {
      events: {
        emit: (evt: string) => emittedEvents.push(evt),
      },
    },
    events: { emit: vi.fn() },
  };

  return { scene, resources, floatingResources, floatingTexts, emittedEvents };
}

describe('Civic buildings & Market resource trading', () => {
  it('defines Tavern (Village), Bathhouse (Town), and Amphitheater (City-State) with civic bonuses and sprites', () => {
    expect(BUILDINGS[BuildingType.TAVERN]).toMatchObject({
      happinessBonus: 6,
      populationBonus: 2,
    });
    expect(BUILDINGS[BuildingType.BATHHOUSE]).toMatchObject({
      happinessBonus: 10,
      populationBonus: 4,
    });
    expect(BUILDINGS[BuildingType.AMPHITHEATER]).toMatchObject({
      happinessBonus: 14,
      populationBonus: 6,
    });

    expect(AGE_CONFIGS[Age.TOWN].unlocksBuildings).toContain(BuildingType.BATHHOUSE);
    expect(AGE_CONFIGS[Age.CITY_STATE].unlocksBuildings).toContain(BuildingType.AMPHITHEATER);

    expect(BUILDING_SPRITE_VISUALS[BuildingType.TAVERN].key).toBe('tavern');
    expect(BUILDING_SPRITE_VISUALS[BuildingType.BATHHOUSE].key).toBe('bathhouse');
    expect(BUILDING_SPRITE_VISUALS[BuildingType.AMPHITHEATER].key).toBe('amphitheater');
  });

  it('allows buying Wood and Food with Gold when the player owns an active Market', () => {
    const { scene, resources, floatingResources } = makeMarketScene({ wood: 100, food: 100, gold: 150 });
    const eco = new EconomySystem(scene);
    vi.spyOn(eco, 'updateStats').mockImplementation(() => {});

    expect(eco.executeMarketTrade({ action: 'buy', resource: 'wood' })).toBe(true);
    expect(resources.wood).toBe(100 + MARKET_TRADE_AMOUNT);
    expect(resources.gold).toBe(150 - MARKET_BUY_PRICES.wood);

    expect(eco.executeMarketTrade({ action: 'buy', resource: 'food' })).toBe(true);
    expect(resources.food).toBe(100 + MARKET_TRADE_AMOUNT);
    expect(resources.gold).toBe(150 - MARKET_BUY_PRICES.wood - MARKET_BUY_PRICES.food);
    expect(floatingResources).toHaveLength(2);
  });

  it('allows selling Wood and Food for Gold and rejects trades without sufficient funds or Market', () => {
    const { scene, resources, floatingTexts } = makeMarketScene({ wood: 120, food: 40, gold: 20 });
    const eco = new EconomySystem(scene);
    vi.spyOn(eco, 'updateStats').mockImplementation(() => {});

    // Insufficient gold to buy
    expect(eco.executeMarketTrade({ action: 'buy', resource: 'wood' })).toBe(false);
    expect(resources.gold).toBe(20);
    expect(floatingTexts.length).toBeGreaterThan(0);

    // Sell wood succeeds
    expect(eco.executeMarketTrade({ action: 'sell', resource: 'wood' })).toBe(true);
    expect(resources.wood).toBe(120 - MARKET_TRADE_AMOUNT);
    expect(resources.gold).toBe(20 + MARKET_SELL_PRICES.wood);

    // Sell food fails when below trade amount
    expect(eco.executeMarketTrade({ action: 'sell', resource: 'food' })).toBe(false);
    expect(resources.food).toBe(40);

    // No active Market -> rejected
    const noMarket = makeMarketScene({ wood: 500, food: 500, gold: 500, hasMarket: false });
    const noMarketEco = new EconomySystem(noMarket.scene);
    expect(noMarketEco.executeMarketTrade({ action: 'buy', resource: 'wood' })).toBe(false);
  });
});
