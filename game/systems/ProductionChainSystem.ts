import {
  Season,
  type ProductionChainId,
  type ProductionChainState,
  type ProductionChainStatus,
  type ProductionChainSummary,
} from '../../types';

export type ProductionChainCargo = 'food' | 'wood' | 'goods' | 'military';

export interface SupplyRouteStatus {
  readonly owner: number;
  readonly cargo: ProductionChainCargo;
  readonly disrupted: boolean;
  readonly isRegional?: boolean;
  /** True when the supply corridor runs along an upgraded paved Roman stone road. */
  readonly isPaved?: boolean;
}

export const REGIONAL_ROUTE_LINK_WEIGHT = 2;

export const PROVISIONS_FOOD_PER_LINK = 2;
export const PROVISIONS_MAX_LINKS = 4;
export const PROVISIONS_FOOD_CAP = PROVISIONS_FOOD_PER_LINK * PROVISIONS_MAX_LINKS;
export const PROVISIONS_HAPPINESS_BONUS = 1;
export const REGIONAL_PROVISIONS_HAPPINESS_BONUS = 2;

export const CRAFTED_GOODS_GOLD_PER_LINK = 3;
export const CRAFTED_GOODS_MAX_LINKS = 4;
export const CRAFTED_GOODS_GOLD_CAP = CRAFTED_GOODS_GOLD_PER_LINK * CRAFTED_GOODS_MAX_LINKS;

export const ARMAMENTS_TRAINING_SPEED_MULTIPLIER = 1.2;
export const REGIONAL_ARMAMENTS_TRAINING_SPEED_MULTIPLIER = 1.3;

export const PAVED_ROAD_PROVISIONS_FOOD_BONUS = 1;
export const PAVED_ROAD_CRAFTED_GOODS_GOLD_BONUS = 1;
export const PAVED_ROAD_ARMAMENTS_TRAINING_BONUS = 0.05;
export const MAX_ARMAMENTS_TRAINING_SPEED_MULTIPLIER = 1.35;

export const AUTUMN_HARVEST_PROVISIONS_BONUS = 1;
export const WINTER_UNPAVED_PROVISIONS_PENALTY = 1;

export const EMPTY_PRODUCTION_CHAIN_SUMMARY: ProductionChainSummary = Object.freeze({
  chains: Object.freeze([
    Object.freeze({ id: 'provisions', label: 'Provisions', status: 'inactive', activeLinks: 0, disruptedLinks: 0 }),
    Object.freeze({ id: 'crafted_goods', label: 'Goods', status: 'inactive', activeLinks: 0, disruptedLinks: 0 }),
    Object.freeze({ id: 'armaments', label: 'Armaments', status: 'inactive', activeLinks: 0, disruptedLinks: 0 }),
  ]),
  foodBonusPerTick: 0,
  goldBonusPerTick: 0,
  happinessBonus: 0,
  trainingSpeedMultiplier: 1.0,
});

function resolveTwoLegChain(
  id: ProductionChainId,
  label: string,
  primaryActive: number,
  primaryDisrupted: number,
  hubActive: number,
  hubDisrupted: number,
  maxLinks: number,
): ProductionChainState {
  const totalPrimary = primaryActive + primaryDisrupted;
  const totalHub = hubActive + hubDisrupted;
  if (totalPrimary === 0 || totalHub === 0) {
    return { id, label, status: 'inactive', activeLinks: 0, disruptedLinks: 0 };
  }

  const disruptedLinks = primaryDisrupted + hubDisrupted;
  if (primaryActive > 0 && hubActive > 0) {
    return {
      id,
      label,
      status: 'active',
      activeLinks: Math.min(primaryActive, maxLinks),
      disruptedLinks,
    };
  }

  return {
    id,
    label,
    status: 'disrupted',
    activeLinks: 0,
    disruptedLinks,
  };
}

function resolveSingleLegChain(
  id: ProductionChainId,
  label: string,
  active: number,
  disrupted: number,
): ProductionChainState {
  if (active + disrupted === 0) {
    return { id, label, status: 'inactive', activeLinks: 0, disruptedLinks: 0 };
  }
  const status: ProductionChainStatus = active > 0 ? 'active' : 'disrupted';
  return {
    id,
    label,
    status,
    activeLinks: active,
    disruptedLinks: disrupted,
  };
}

/**
 * Pure deterministic evaluator for Living City Phase 5 & Phase 7 short production chains.
 *
 * Translates active vs. raided local and regional supply routes into three readable settlement chains:
 * - Provisions (Farm/Lodge -> Market -> Town): bonus food throughput + happiness stability
 *   (boosted by Autumn harvest, paved Roman stone roads, and regional satellite convoys;
 *   unpaved local-only chains suffer mild Winter frost drag while paved/regional corridors stay resilient).
 * - Goods (Lumber -> Market/Town -> Commerce): domestic gold income even during active war
 *   (elevated by paved Roman roads and regional convoys up to the anti-inflation cap).
 * - Armaments (Hub -> Barracks/Castle): faster Barracks unit training
 *   (enhanced further by paved Roman roads and intact regional frontier military convoys).
 */
export function evaluateProductionChains(
  routes: readonly SupplyRouteStatus[],
  owner = 0,
  season?: Season,
): ProductionChainSummary {
  if (!Array.isArray(routes) || routes.length === 0 || !Number.isFinite(owner)) {
    return EMPTY_PRODUCTION_CHAIN_SUMMARY;
  }

  let matchedRoutes = 0;
  let foodActive = 0;
  let foodDisrupted = 0;
  let woodActive = 0;
  let woodDisrupted = 0;
  let goodsActive = 0;
  let goodsDisrupted = 0;
  let militaryActive = 0;
  let militaryDisrupted = 0;
  let regionalFoodOrGoodsActive = false;
  let regionalMilitaryActive = false;
  let pavedFoodOrGoodsActive = false;
  let pavedWoodOrGoodsActive = false;
  let pavedMilitaryActive = false;

  for (let i = 0; i < routes.length; i++) {
    const route = routes[i];
    if (!route || route.owner !== owner) continue;
    const linkWeight = route.isRegional ? REGIONAL_ROUTE_LINK_WEIGHT : 1;
    switch (route.cargo) {
      case 'food':
        matchedRoutes++;
        if (route.disrupted) {
          foodDisrupted++;
        } else {
          foodActive += linkWeight;
          if (route.isRegional) regionalFoodOrGoodsActive = true;
          if (route.isPaved) pavedFoodOrGoodsActive = true;
        }
        break;
      case 'wood':
        matchedRoutes++;
        if (route.disrupted) {
          woodDisrupted++;
        } else {
          woodActive += linkWeight;
          if (route.isPaved) pavedWoodOrGoodsActive = true;
        }
        break;
      case 'goods':
        matchedRoutes++;
        if (route.disrupted) {
          goodsDisrupted++;
        } else {
          goodsActive += linkWeight;
          if (route.isRegional) regionalFoodOrGoodsActive = true;
          if (route.isPaved) {
            pavedFoodOrGoodsActive = true;
            pavedWoodOrGoodsActive = true;
          }
        }
        break;
      case 'military':
        matchedRoutes++;
        if (route.disrupted) {
          militaryDisrupted++;
        } else {
          militaryActive += linkWeight;
          if (route.isRegional) regionalMilitaryActive = true;
          if (route.isPaved) pavedMilitaryActive = true;
        }
        break;
    }
  }

  if (matchedRoutes === 0) {
    return EMPTY_PRODUCTION_CHAIN_SUMMARY;
  }

  const provisions = resolveTwoLegChain(
    'provisions',
    'Provisions',
    foodActive,
    foodDisrupted,
    goodsActive,
    goodsDisrupted,
    PROVISIONS_MAX_LINKS,
  );
  const craftedGoods = resolveTwoLegChain(
    'crafted_goods',
    'Goods',
    woodActive,
    woodDisrupted,
    goodsActive,
    goodsDisrupted,
    CRAFTED_GOODS_MAX_LINKS,
  );
  const armaments = resolveSingleLegChain(
    'armaments',
    'Armaments',
    militaryActive,
    militaryDisrupted,
  );

  let foodBonusPerTick = 0;
  if (provisions.status === 'active') {
    let rawFood = provisions.activeLinks * PROVISIONS_FOOD_PER_LINK;
    if (pavedFoodOrGoodsActive) {
      rawFood += PAVED_ROAD_PROVISIONS_FOOD_BONUS;
    }
    if (season === Season.AUTUMN) {
      rawFood += AUTUMN_HARVEST_PROVISIONS_BONUS;
    } else if (season === Season.WINTER && !pavedFoodOrGoodsActive && !regionalFoodOrGoodsActive) {
      rawFood = Math.max(1, rawFood - WINTER_UNPAVED_PROVISIONS_PENALTY);
    }
    foodBonusPerTick = Math.min(PROVISIONS_FOOD_CAP, rawFood);
  }

  const happinessBonus = provisions.status === 'active'
    ? (regionalFoodOrGoodsActive ? REGIONAL_PROVISIONS_HAPPINESS_BONUS : PROVISIONS_HAPPINESS_BONUS)
    : 0;

  let goldBonusPerTick = 0;
  if (craftedGoods.status === 'active') {
    let rawGold = craftedGoods.activeLinks * CRAFTED_GOODS_GOLD_PER_LINK;
    if (pavedWoodOrGoodsActive) {
      rawGold += PAVED_ROAD_CRAFTED_GOODS_GOLD_BONUS;
    }
    goldBonusPerTick = Math.min(CRAFTED_GOODS_GOLD_CAP, rawGold);
  }

  let trainingSpeedMultiplier = 1.0;
  if (armaments.status === 'active') {
    let rawMult = regionalMilitaryActive
      ? REGIONAL_ARMAMENTS_TRAINING_SPEED_MULTIPLIER
      : ARMAMENTS_TRAINING_SPEED_MULTIPLIER;
    if (pavedMilitaryActive) {
      rawMult += PAVED_ROAD_ARMAMENTS_TRAINING_BONUS;
    }
    trainingSpeedMultiplier =
      Math.round(Math.min(MAX_ARMAMENTS_TRAINING_SPEED_MULTIPLIER, rawMult) * 100) / 100;
  }

  return {
    chains: [provisions, craftedGoods, armaments],
    foodBonusPerTick,
    goldBonusPerTick,
    happinessBonus,
    trainingSpeedMultiplier,
  };
}
