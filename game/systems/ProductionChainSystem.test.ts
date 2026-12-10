import { describe, expect, it } from 'vitest';

import {
  ARMAMENTS_TRAINING_SPEED_MULTIPLIER,
  CRAFTED_GOODS_GOLD_CAP,
  CRAFTED_GOODS_GOLD_PER_LINK,
  evaluateProductionChains,
  PROVISIONS_FOOD_CAP,
  PROVISIONS_FOOD_PER_LINK,
  PROVISIONS_HAPPINESS_BONUS,
  type SupplyRouteStatus,
} from './ProductionChainSystem';

describe('evaluateProductionChains', () => {
  it('keeps all chains inactive when no routes exist or two-leg chains are incomplete', () => {
    const empty = evaluateProductionChains([], 0);
    expect(empty.foodBonusPerTick).toBe(0);
    expect(empty.goldBonusPerTick).toBe(0);
    expect(empty.happinessBonus).toBe(0);
    expect(empty.trainingSpeedMultiplier).toBe(1.0);
    expect(empty.chains.every((c) => c.status === 'inactive')).toBe(true);

    // Farm and Lumber Camp without a Market goods route should not activate Provisions or Goods
    const partial = evaluateProductionChains([
      { owner: 0, cargo: 'food', disrupted: false },
      { owner: 0, cargo: 'wood', disrupted: false },
    ], 0);
    expect(partial.chains.find((c) => c.id === 'provisions')?.status).toBe('inactive');
    expect(partial.chains.find((c) => c.id === 'crafted_goods')?.status).toBe('inactive');
    expect(partial.foodBonusPerTick).toBe(0);
    expect(partial.goldBonusPerTick).toBe(0);
  });

  it('activates Provisions, Crafted Goods, and Armaments with bounded bonuses', () => {
    const routes: SupplyRouteStatus[] = [
      { owner: 0, cargo: 'food', disrupted: false },
      { owner: 0, cargo: 'food', disrupted: false },
      { owner: 0, cargo: 'wood', disrupted: false },
      { owner: 0, cargo: 'goods', disrupted: false },
      { owner: 0, cargo: 'military', disrupted: false },
    ];

    const summary = evaluateProductionChains(routes, 0);
    expect(summary.chains.map((c) => [c.id, c.status])).toEqual([
      ['provisions', 'active'],
      ['crafted_goods', 'active'],
      ['armaments', 'active'],
    ]);
    expect(summary.foodBonusPerTick).toBe(2 * PROVISIONS_FOOD_PER_LINK);
    expect(summary.happinessBonus).toBe(PROVISIONS_HAPPINESS_BONUS);
    expect(summary.goldBonusPerTick).toBe(1 * CRAFTED_GOODS_GOLD_PER_LINK);
    expect(summary.trainingSpeedMultiplier).toBe(ARMAMENTS_TRAINING_SPEED_MULTIPLIER);

    // Many parallel routes remain capped to prevent runaway late-game inflation
    const saturated: SupplyRouteStatus[] = [
      { owner: 0, cargo: 'goods', disrupted: false },
      ...Array.from({ length: 8 }, () => ({ owner: 0, cargo: 'food' as const, disrupted: false })),
      ...Array.from({ length: 8 }, () => ({ owner: 0, cargo: 'wood' as const, disrupted: false })),
    ];
    const capped = evaluateProductionChains(saturated, 0);
    expect(capped.foodBonusPerTick).toBe(PROVISIONS_FOOD_CAP);
    expect(capped.goldBonusPerTick).toBe(CRAFTED_GOODS_GOLD_CAP);
  });

  it('transitions chains to disrupted and drops bonuses immediately when a required leg is raided', () => {
    const raidedMarket: SupplyRouteStatus[] = [
      { owner: 0, cargo: 'food', disrupted: false },
      { owner: 0, cargo: 'wood', disrupted: false },
      { owner: 0, cargo: 'goods', disrupted: true },
      { owner: 0, cargo: 'military', disrupted: true },
    ];

    const summary = evaluateProductionChains(raidedMarket, 0);
    expect(summary.chains.map((c) => [c.id, c.status])).toEqual([
      ['provisions', 'disrupted'],
      ['crafted_goods', 'disrupted'],
      ['armaments', 'disrupted'],
    ]);
    expect(summary.foodBonusPerTick).toBe(0);
    expect(summary.goldBonusPerTick).toBe(0);
    expect(summary.happinessBonus).toBe(0);
    expect(summary.trainingSpeedMultiplier).toBe(1.0);
  });

  it('isolates chains per owner so enemy supply routes do not benefit the player', () => {
    const enemyOnly: SupplyRouteStatus[] = [
      { owner: 1, cargo: 'food', disrupted: false },
      { owner: 1, cargo: 'wood', disrupted: false },
      { owner: 1, cargo: 'goods', disrupted: false },
      { owner: 1, cargo: 'military', disrupted: false },
    ];

    const playerSummary = evaluateProductionChains(enemyOnly, 0);
    expect(playerSummary.chains.every((c) => c.status === 'inactive')).toBe(true);
    expect(playerSummary.trainingSpeedMultiplier).toBe(1.0);

    const enemySummary = evaluateProductionChains(enemyOnly, 1);
    expect(enemySummary.chains.every((c) => c.status === 'active')).toBe(true);
  });
});
