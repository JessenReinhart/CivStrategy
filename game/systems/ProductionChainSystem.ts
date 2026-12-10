import type {
  ProductionChainId,
  ProductionChainState,
  ProductionChainStatus,
  ProductionChainSummary,
} from '../../types';

export type ProductionChainCargo = 'food' | 'wood' | 'goods' | 'military';

export interface SupplyRouteStatus {
  readonly owner: number;
  readonly cargo: ProductionChainCargo;
  readonly disrupted: boolean;
  readonly isRegional?: boolean;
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

export const EMPTY_PRODUCTION_CHAIN_SUMMARY: ProductionChainSummary = {
  chains: [
    { id: 'provisions', label: 'Provisions', status: 'inactive', activeLinks: 0, disruptedLinks: 0 },
    { id: 'crafted_goods', label: 'Goods', status: 'inactive', activeLinks: 0, disruptedLinks: 0 },
    { id: 'armaments', label: 'Armaments', status: 'inactive', activeLinks: 0, disruptedLinks: 0 },
  ],
  foodBonusPerTick: 0,
  goldBonusPerTick: 0,
  happinessBonus: 0,
  trainingSpeedMultiplier: 1.0,
};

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
 *   (elevated when fed by active regional satellite convoys).
 * - Goods (Lumber -> Market/Town -> Commerce): domestic gold income even during active war
 *   (regional convoys count for double throughput up to the anti-inflation cap).
 * - Armaments (Hub -> Barracks/Castle): faster Barracks unit training
 *   (enhanced further when regional frontier military convoys remain intact).
 */
export function evaluateProductionChains(
  routes: readonly SupplyRouteStatus[],
  owner = 0,
): ProductionChainSummary {
  if (routes.length === 0) {
    return EMPTY_PRODUCTION_CHAIN_SUMMARY;
  }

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

  for (let i = 0; i < routes.length; i++) {
    const route = routes[i];
    if (route.owner !== owner) continue;
    const linkWeight = route.isRegional ? REGIONAL_ROUTE_LINK_WEIGHT : 1;
    switch (route.cargo) {
      case 'food':
        if (route.disrupted) {
          foodDisrupted++;
        } else {
          foodActive += linkWeight;
          if (route.isRegional) regionalFoodOrGoodsActive = true;
        }
        break;
      case 'wood':
        if (route.disrupted) {
          woodDisrupted++;
        } else {
          woodActive += linkWeight;
        }
        break;
      case 'goods':
        if (route.disrupted) {
          goodsDisrupted++;
        } else {
          goodsActive += linkWeight;
          if (route.isRegional) regionalFoodOrGoodsActive = true;
        }
        break;
      case 'military':
        if (route.disrupted) {
          militaryDisrupted++;
        } else {
          militaryActive += linkWeight;
          if (route.isRegional) regionalMilitaryActive = true;
        }
        break;
    }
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

  const foodBonusPerTick = provisions.status === 'active'
    ? Math.min(PROVISIONS_FOOD_CAP, provisions.activeLinks * PROVISIONS_FOOD_PER_LINK)
    : 0;
  const happinessBonus = provisions.status === 'active'
    ? (regionalFoodOrGoodsActive ? REGIONAL_PROVISIONS_HAPPINESS_BONUS : PROVISIONS_HAPPINESS_BONUS)
    : 0;
  const goldBonusPerTick = craftedGoods.status === 'active'
    ? Math.min(CRAFTED_GOODS_GOLD_CAP, craftedGoods.activeLinks * CRAFTED_GOODS_GOLD_PER_LINK)
    : 0;
  const trainingSpeedMultiplier = armaments.status === 'active'
    ? (regionalMilitaryActive ? REGIONAL_ARMAMENTS_TRAINING_SPEED_MULTIPLIER : ARMAMENTS_TRAINING_SPEED_MULTIPLIER)
    : 1.0;

  return {
    chains: [provisions, craftedGoods, armaments],
    foodBonusPerTick,
    goldBonusPerTick,
    happinessBonus,
    trainingSpeedMultiplier,
  };
}
