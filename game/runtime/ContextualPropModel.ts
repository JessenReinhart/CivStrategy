import { Age, BuildingType } from '../../types';
import type { DistrictArchetype, DistrictStatus } from './EmergentDistrictModel';

export type PropKind = 'barrel' | 'cart' | 'crate' | 'fence' | 'garden' | 'hay' | 'sack';
export type BuildingHealthTier = 'healthy' | 'damaged' | 'critical';
export type SettlementProsperityTier = 'struggling' | 'steady' | 'thriving';
export type StockpileBand = 'scarce' | 'steady' | 'abundant';

export interface StockpileProfile {
  readonly food: StockpileBand;
  readonly wood: StockpileBand;
  readonly gold: StockpileBand;
}

export interface DistrictPropContext {
  readonly archetype: DistrictArchetype;
  readonly status: DistrictStatus;
}

export interface PropEvolutionModifiers {
  readonly age?: Age;
  readonly stockpile?: StockpileProfile;
  readonly district?: DistrictPropContext | null;
}

export const STOCKPILE_SCARCE_THRESHOLD = 0.25;
export const STOCKPILE_ABUNDANT_THRESHOLD = 0.75;
export const MAX_PROPS_PER_BUILDING = 7;

export const STEADY_STOCKPILE_PROFILE: StockpileProfile = {
  food: 'steady',
  wood: 'steady',
  gold: 'steady',
};

const PROSPERITY_BONUS_BUILDINGS = new Set<BuildingType>([
  BuildingType.MARKET,
  BuildingType.TOWN_CENTER,
  BuildingType.HOUSE,
  BuildingType.FARM,
  BuildingType.TAVERN,
  BuildingType.BATHHOUSE,
  BuildingType.AMPHITHEATER,
]);

const TOWN_AGE_BUILDINGS = new Set<BuildingType>([
  BuildingType.TOWN_CENTER,
  BuildingType.MARKET,
  BuildingType.HOUSE,
  BuildingType.TAVERN,
  BuildingType.BARRACKS,
  BuildingType.BATHHOUSE,
  BuildingType.AMPHITHEATER,
  BuildingType.CASTLE,
  BuildingType.CATHEDRAL,
]);

const CITY_STATE_MONUMENTAL_BUILDINGS = new Set<BuildingType>([
  BuildingType.TOWN_CENTER,
  BuildingType.MARKET,
  BuildingType.AMPHITHEATER,
  BuildingType.CATHEDRAL,
  BuildingType.CASTLE,
]);

const CITY_STATE_URBAN_BUILDINGS = new Set<BuildingType>([
  BuildingType.HOUSE,
  BuildingType.TAVERN,
  BuildingType.BATHHOUSE,
  BuildingType.BARRACKS,
  BuildingType.FARM,
  BuildingType.LUMBER_CAMP,
]);

const DISTRICT_ADAPTIVE_BUILDINGS = new Set<BuildingType>([
  BuildingType.HOUSE,
  BuildingType.TOWN_CENTER,
  BuildingType.SMALL_PARK,
]);

const DISTRICT_SIGNATURE_PROPS: Record<DistrictArchetype, readonly PropKind[]> = {
  market: ['cart', 'crate', 'sack'],
  farmlands: ['hay', 'fence', 'garden'],
  craftsmen: ['crate', 'barrel', 'cart'],
  military: ['crate', 'barrel', 'fence'],
  civic: ['garden', 'barrel', 'cart'],
  residential: ['garden', 'fence', 'barrel'],
};

export function resolveBuildingHealthTier(hp?: number, maxHp?: number): BuildingHealthTier {
  if (
    typeof hp !== 'number' ||
    typeof maxHp !== 'number' ||
    !Number.isFinite(hp) ||
    !Number.isFinite(maxHp) ||
    maxHp <= 0
  ) {
    return 'healthy';
  }
  const ratio = hp / maxHp;
  if (ratio <= 0.25) return 'critical';
  if (ratio <= 0.5) return 'damaged';
  return 'healthy';
}

export function resolveProsperityTier(happiness?: number): SettlementProsperityTier {
  if (typeof happiness !== 'number' || !Number.isFinite(happiness)) {
    return 'steady';
  }
  if (happiness >= 75) return 'thriving';
  if (happiness < 40) return 'struggling';
  return 'steady';
}

/**
 * Quantizes continuous storage utilization [0..1] into 3 bands so prop
 * reconciliation only fires when a settlement crosses a visible fullness tier.
 */
export function resolveStockpileBand(utilization?: number): StockpileBand {
  if (typeof utilization !== 'number' || !Number.isFinite(utilization)) {
    return 'steady';
  }
  if (utilization < STOCKPILE_SCARCE_THRESHOLD) return 'scarce';
  if (utilization >= STOCKPILE_ABUNDANT_THRESHOLD) return 'abundant';
  return 'steady';
}

export function resolveStockpileProfile(
  utilization?: { food?: number; wood?: number; gold?: number } | null,
): StockpileProfile {
  if (!utilization) return STEADY_STOCKPILE_PROFILE;
  return {
    food: resolveStockpileBand(utilization.food),
    wood: resolveStockpileBand(utilization.wood),
    gold: resolveStockpileBand(utilization.gold),
  };
}

/**
 * Age-progressive urban density bonus (LIVING_CITY_NORTH_STAR §13):
 * advancing from Village -> Town -> City-State visibly enriches street life
 * without replacing every building footprint.
 */
export function getAgePropBonus(age: Age | undefined, buildingType: BuildingType): number {
  if (age === Age.CITY_STATE) {
    if (CITY_STATE_MONUMENTAL_BUILDINGS.has(buildingType)) return 2;
    if (CITY_STATE_URBAN_BUILDINGS.has(buildingType)) return 1;
    return 0;
  }
  if (age === Age.TOWN) {
    return TOWN_AGE_BUILDINGS.has(buildingType) ? 1 : 0;
  }
  return 0;
}

/**
 * Storage-reactive yard clutter delta (LIVING_CITY_NORTH_STAR §9):
 * brimming stockpiles overflow around farms, lumber yards, markets, and town
 * centers, while shortages visibly thin out supply yards.
 */
export function getStockpilePropDelta(
  stockpile: StockpileProfile | undefined,
  buildingType: BuildingType,
): number {
  if (!stockpile) return 0;
  switch (buildingType) {
    case BuildingType.FARM:
    case BuildingType.HUNTERS_LODGE:
      return stockpile.food === 'abundant' ? 1 : stockpile.food === 'scarce' ? -1 : 0;
    case BuildingType.LUMBER_CAMP:
      return stockpile.wood === 'abundant' ? 1 : stockpile.wood === 'scarce' ? -1 : 0;
    case BuildingType.MARKET:
      if (stockpile.gold === 'abundant' || stockpile.food === 'abundant') return 1;
      if (stockpile.gold === 'scarce' && stockpile.food === 'scarce') return -1;
      return 0;
    case BuildingType.TAVERN:
      return stockpile.gold === 'abundant' ? 1 : 0;
    case BuildingType.BARRACKS:
      return stockpile.wood === 'abundant' ? 1 : 0;
    case BuildingType.TOWN_CENTER: {
      const bands = [stockpile.food, stockpile.wood, stockpile.gold];
      const abundantCount = bands.filter((b) => b === 'abundant').length;
      const scarceCount = bands.filter((b) => b === 'scarce').length;
      if (abundantCount >= 2) return 1;
      if (scarceCount >= 2) return -1;
      return 0;
    }
    default:
      return 0;
  }
}

/**
 * Emergent district state modifier: thriving districts gain richer street
 * clutter; raided or damaged districts shed non-essential props.
 */
export function getDistrictPropDelta(
  district: DistrictPropContext | null | undefined,
  buildingType: BuildingType,
): number {
  if (!district) return 0;
  if (district.status === 'under_attack') return -2;
  if (district.status === 'damaged') return -1;
  if (district.status === 'thriving' && PROSPERITY_BONUS_BUILDINGS.has(buildingType)) {
    return 1;
  }
  return 0;
}

export function computeDesiredPropCount(
  baseCount: number,
  buildingType: BuildingType,
  healthTier: BuildingHealthTier,
  prosperityTier: SettlementProsperityTier,
  modifiers?: PropEvolutionModifiers,
): number {
  if (healthTier === 'critical') return 0;
  let count = Math.max(0, Math.floor(baseCount));
  if (prosperityTier === 'thriving' && PROSPERITY_BONUS_BUILDINGS.has(buildingType)) {
    count += 1;
  } else if (prosperityTier === 'struggling' && count > 1) {
    count -= 1;
  }

  if (modifiers) {
    count += getAgePropBonus(modifiers.age, buildingType);
    count += getStockpilePropDelta(modifiers.stockpile, buildingType);
    count += getDistrictPropDelta(modifiers.district, buildingType);
  }

  count = Math.min(MAX_PROPS_PER_BUILDING, Math.max(0, count));

  if (modifiers?.district?.status === 'under_attack') {
    return Math.floor(count * 0.5);
  }
  if (healthTier === 'damaged') {
    return count > 0 ? Math.max(1, Math.floor(count * 0.5)) : 0;
  }
  return count;
}

/**
 * Computes the effective weighted prop kind palette for a building based on
 * its emergent district archetype and stockpile abundance, returning the
 * original `baseKinds` reference unchanged when no contextual shift applies.
 */
export function resolveContextualPropKinds(
  baseKinds: readonly PropKind[],
  buildingType: BuildingType,
  modifiers?: PropEvolutionModifiers,
): readonly PropKind[] {
  if (!modifiers) return baseKinds;

  const district = modifiers.district;
  const stockpile = modifiers.stockpile;
  const hasDistrictShift = Boolean(district && DISTRICT_ADAPTIVE_BUILDINGS.has(buildingType));
  const hasFoodAbundance =
    stockpile?.food === 'abundant' &&
    (buildingType === BuildingType.FARM || buildingType === BuildingType.MARKET);
  const hasWoodAbundance =
    stockpile?.wood === 'abundant' && buildingType === BuildingType.LUMBER_CAMP;
  const hasGoldAbundance =
    stockpile?.gold === 'abundant' &&
    (buildingType === BuildingType.MARKET || buildingType === BuildingType.TOWN_CENTER);

  if (!hasDistrictShift && !hasFoodAbundance && !hasWoodAbundance && !hasGoldAbundance) {
    return baseKinds;
  }

  const palette: PropKind[] = [...baseKinds];
  if (hasDistrictShift && district) {
    const sig = DISTRICT_SIGNATURE_PROPS[district.archetype];
    for (let i = 0; i < sig.length; i++) {
      palette.push(sig[i]);
    }
  }
  if (hasFoodAbundance) {
    if (buildingType === BuildingType.FARM) {
      palette.push('hay', 'sack');
    } else {
      palette.push('sack', 'cart');
    }
  }
  if (hasWoodAbundance) {
    palette.push('crate', 'cart');
  }
  if (hasGoldAbundance) {
    palette.push('cart', 'crate');
  }
  return palette;
}
