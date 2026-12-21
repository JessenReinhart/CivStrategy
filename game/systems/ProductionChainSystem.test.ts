import { describe, expect, it } from 'vitest';

import { Season } from '../../types';
import {
  ARMAMENTS_TRAINING_SPEED_MULTIPLIER,
  AUTUMN_HARVEST_PROVISIONS_BONUS,
  CRAFTED_GOODS_GOLD_CAP,
  CRAFTED_GOODS_GOLD_PER_LINK,
  EMPTY_PRODUCTION_CHAIN_SUMMARY,
  evaluateProductionChains,
  MAX_ARMAMENTS_TRAINING_SPEED_MULTIPLIER,
  PAVED_ROAD_ARMAMENTS_TRAINING_BONUS,
  PAVED_ROAD_CRAFTED_GOODS_GOLD_BONUS,
  PAVED_ROAD_PROVISIONS_FOOD_BONUS,
  PROVISIONS_FOOD_CAP,
  PROVISIONS_FOOD_PER_LINK,
  PROVISIONS_HAPPINESS_BONUS,
  REGIONAL_ARMAMENTS_TRAINING_SPEED_MULTIPLIER,
  REGIONAL_PROVISIONS_HAPPINESS_BONUS,
  REGIONAL_ROUTE_LINK_WEIGHT,
  WINTER_UNPAVED_PROVISIONS_PENALTY,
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

  it('rewards active regional satellite convoys and drops regional bonuses when raided', () => {
    const regionalRoutes: SupplyRouteStatus[] = [
      { owner: 0, cargo: 'food', disrupted: false, isRegional: true },
      { owner: 0, cargo: 'wood', disrupted: false, isRegional: true },
      { owner: 0, cargo: 'goods', disrupted: false },
      { owner: 0, cargo: 'military', disrupted: false, isRegional: true },
    ];

    const boosted = evaluateProductionChains(regionalRoutes, 0);
    expect(boosted.foodBonusPerTick).toBe(REGIONAL_ROUTE_LINK_WEIGHT * PROVISIONS_FOOD_PER_LINK);
    expect(boosted.goldBonusPerTick).toBe(REGIONAL_ROUTE_LINK_WEIGHT * CRAFTED_GOODS_GOLD_PER_LINK);
    expect(boosted.happinessBonus).toBe(REGIONAL_PROVISIONS_HAPPINESS_BONUS);
    expect(boosted.trainingSpeedMultiplier).toBe(REGIONAL_ARMAMENTS_TRAINING_SPEED_MULTIPLIER);

    // Raiding the regional convoys while local routes remain falls back cleanly to local-only bonuses
    const regionalRaidedWithLocalFallback: SupplyRouteStatus[] = [
      { owner: 0, cargo: 'food', disrupted: true, isRegional: true },
      { owner: 0, cargo: 'food', disrupted: false },
      { owner: 0, cargo: 'wood', disrupted: true, isRegional: true },
      { owner: 0, cargo: 'wood', disrupted: false },
      { owner: 0, cargo: 'goods', disrupted: false },
      { owner: 0, cargo: 'military', disrupted: true, isRegional: true },
      { owner: 0, cargo: 'military', disrupted: false },
    ];

    const fallback = evaluateProductionChains(regionalRaidedWithLocalFallback, 0);
    expect(fallback.foodBonusPerTick).toBe(PROVISIONS_FOOD_PER_LINK);
    expect(fallback.goldBonusPerTick).toBe(CRAFTED_GOODS_GOLD_PER_LINK);
    expect(fallback.happinessBonus).toBe(PROVISIONS_HAPPINESS_BONUS);
    expect(fallback.trainingSpeedMultiplier).toBe(ARMAMENTS_TRAINING_SPEED_MULTIPLIER);
  });

  it('rewards paved Roman stone supply corridors across all three chains within caps', () => {
    const pavedLocal: SupplyRouteStatus[] = [
      { owner: 0, cargo: 'food', disrupted: false, isPaved: true },
      { owner: 0, cargo: 'wood', disrupted: false, isPaved: true },
      { owner: 0, cargo: 'goods', disrupted: false },
      { owner: 0, cargo: 'military', disrupted: false, isPaved: true },
    ];

    const summary = evaluateProductionChains(pavedLocal, 0, Season.SUMMER);
    expect(summary.foodBonusPerTick).toBe(PROVISIONS_FOOD_PER_LINK + PAVED_ROAD_PROVISIONS_FOOD_BONUS);
    expect(summary.goldBonusPerTick).toBe(CRAFTED_GOODS_GOLD_PER_LINK + PAVED_ROAD_CRAFTED_GOODS_GOLD_BONUS);
    expect(summary.trainingSpeedMultiplier).toBeCloseTo(
      ARMAMENTS_TRAINING_SPEED_MULTIPLIER + PAVED_ROAD_ARMAMENTS_TRAINING_BONUS,
      5,
    );

    // Regional + paved armaments reaches cap cleanly
    const pavedRegional: SupplyRouteStatus[] = [
      { owner: 0, cargo: 'military', disrupted: false, isRegional: true, isPaved: true },
    ];
    expect(evaluateProductionChains(pavedRegional, 0).trainingSpeedMultiplier).toBe(
      MAX_ARMAMENTS_TRAINING_SPEED_MULTIPLIER,
    );
  });

  it('applies Autumn harvest surplus and Winter unpaved frost drag shielded by paved or regional routes', () => {
    const unpavedLocal: SupplyRouteStatus[] = [
      { owner: 0, cargo: 'food', disrupted: false },
      { owner: 0, cargo: 'goods', disrupted: false },
    ];

    const spring = evaluateProductionChains(unpavedLocal, 0, Season.SPRING);
    const summer = evaluateProductionChains(unpavedLocal, 0, Season.SUMMER);
    const autumn = evaluateProductionChains(unpavedLocal, 0, Season.AUTUMN);
    const winterUnpaved = evaluateProductionChains(unpavedLocal, 0, Season.WINTER);

    expect(spring.foodBonusPerTick).toBe(PROVISIONS_FOOD_PER_LINK);
    expect(summer.foodBonusPerTick).toBe(PROVISIONS_FOOD_PER_LINK);
    expect(autumn.foodBonusPerTick).toBe(PROVISIONS_FOOD_PER_LINK + AUTUMN_HARVEST_PROVISIONS_BONUS);
    expect(winterUnpaved.foodBonusPerTick).toBe(PROVISIONS_FOOD_PER_LINK - WINTER_UNPAVED_PROVISIONS_PENALTY);

    // Paved Roman road shields Provisions from Winter frost drag and preserves its paved bonus
    const pavedLocal: SupplyRouteStatus[] = [
      { owner: 0, cargo: 'food', disrupted: false, isPaved: true },
      { owner: 0, cargo: 'goods', disrupted: false },
    ];
    const winterPaved = evaluateProductionChains(pavedLocal, 0, Season.WINTER);
    expect(winterPaved.foodBonusPerTick).toBe(PROVISIONS_FOOD_PER_LINK + PAVED_ROAD_PROVISIONS_FOOD_BONUS);

    // Regional convoy also shields Provisions from Winter frost drag
    const regionalWinter: SupplyRouteStatus[] = [
      { owner: 0, cargo: 'food', disrupted: false, isRegional: true },
      { owner: 0, cargo: 'goods', disrupted: false },
    ];
    expect(evaluateProductionChains(regionalWinter, 0, Season.WINTER).foodBonusPerTick).toBe(
      REGIONAL_ROUTE_LINK_WEIGHT * PROVISIONS_FOOD_PER_LINK,
    );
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

  it('returns the shared EMPTY_PRODUCTION_CHAIN_SUMMARY without allocating when no routes match owner or owner is non-finite', () => {
    const enemyOnly: SupplyRouteStatus[] = [
      { owner: 1, cargo: 'food', disrupted: false },
      { owner: 1, cargo: 'goods', disrupted: false },
    ];

    expect(evaluateProductionChains(enemyOnly, 0)).toBe(EMPTY_PRODUCTION_CHAIN_SUMMARY);
    expect(evaluateProductionChains(enemyOnly, Number.NaN)).toBe(EMPTY_PRODUCTION_CHAIN_SUMMARY);
  });

  it('freezes EMPTY_PRODUCTION_CHAIN_SUMMARY and ignores non-array routes or unrecognized cargo keys', () => {
    expect(Object.isFrozen(EMPTY_PRODUCTION_CHAIN_SUMMARY)).toBe(true);
    expect(Object.isFrozen(EMPTY_PRODUCTION_CHAIN_SUMMARY.chains)).toBe(true);
    for (const chain of EMPTY_PRODUCTION_CHAIN_SUMMARY.chains) {
      expect(Object.isFrozen(chain)).toBe(true);
    }

    expect(
      evaluateProductionChains(null as unknown as SupplyRouteStatus[], 0),
    ).toBe(EMPTY_PRODUCTION_CHAIN_SUMMARY);
    expect(
      evaluateProductionChains(
        [{ owner: 0, cargo: 'toString' as unknown as SupplyRouteStatus['cargo'], disrupted: false }],
        0,
      ),
    ).toBe(EMPTY_PRODUCTION_CHAIN_SUMMARY);
  });
});
