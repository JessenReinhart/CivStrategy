import { Age, BuildingType, Season } from '../../types';
import type { DistrictArchetype, DistrictStatus } from './EmergentDistrictModel';

export type PropKind = 'barrel' | 'cart' | 'crate' | 'fence' | 'garden' | 'hay' | 'sack';
export type BuildingHealthTier = 'healthy' | 'damaged' | 'critical';
export type SettlementProsperityTier = 'struggling' | 'steady' | 'thriving';
export type StockpileBand = 'scarce' | 'steady' | 'abundant';
export type PropTimeBand = 'day' | 'dusk' | 'night';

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
  readonly season?: Season;
}

export interface PropAtmosphereStyle {
  readonly tint: number;
  readonly alpha: number;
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

const AUTUMN_HARVEST_BUILDINGS = new Set<BuildingType>([
  BuildingType.FARM,
  BuildingType.MARKET,
  BuildingType.TOWN_CENTER,
  BuildingType.TAVERN,
]);

const WINTER_DORMANT_BUILDINGS = new Set<BuildingType>([
  BuildingType.FARM,
  BuildingType.SMALL_PARK,
  BuildingType.AMPHITHEATER,
  BuildingType.BATHHOUSE,
]);

const LANTERN_LIT_PROP_BUILDINGS = new Set<BuildingType>([
  BuildingType.TAVERN,
  BuildingType.MARKET,
  BuildingType.TOWN_CENTER,
  BuildingType.CATHEDRAL,
]);

const DISTRICT_SIGNATURE_PROPS: Record<DistrictArchetype, readonly PropKind[]> = {
  market: ['cart', 'crate', 'sack'],
  farmlands: ['hay', 'fence', 'garden'],
  craftsmen: ['crate', 'barrel', 'cart'],
  military: ['crate', 'barrel', 'fence'],
  civic: ['garden', 'barrel', 'cart'],
  residential: ['garden', 'fence', 'barrel'],
};

/**
 * Pre-allocated frozen seasonal & diurnal prop atmosphere profiles so
 * `ContextualPropSystem` incurs zero heap allocations during rendering.
 */
const DAY_PROP_ATMOSPHERE: Record<Season, PropAtmosphereStyle> = {
  [Season.SPRING]: Object.freeze({ tint: 0xffffff, alpha: 1.0 }),
  [Season.SUMMER]: Object.freeze({ tint: 0xfff8ea, alpha: 1.0 }),
  [Season.AUTUMN]: Object.freeze({ tint: 0xf4dec4, alpha: 1.0 }),
  [Season.WINTER]: Object.freeze({ tint: 0xdbe8f5, alpha: 1.0 }),
};

const DUSK_PROP_ATMOSPHERE: Record<Season, PropAtmosphereStyle> = {
  [Season.SPRING]: Object.freeze({ tint: 0xe8c9a8, alpha: 0.96 }),
  [Season.SUMMER]: Object.freeze({ tint: 0xf0cfa8, alpha: 0.96 }),
  [Season.AUTUMN]: Object.freeze({ tint: 0xe6be9a, alpha: 0.96 }),
  [Season.WINTER]: Object.freeze({ tint: 0xbccce0, alpha: 0.96 }),
};

const NIGHT_PROP_ATMOSPHERE: Record<Season, PropAtmosphereStyle> = {
  [Season.SPRING]: Object.freeze({ tint: 0x8ea0ba, alpha: 0.92 }),
  [Season.SUMMER]: Object.freeze({ tint: 0x94a4bc, alpha: 0.92 }),
  [Season.AUTUMN]: Object.freeze({ tint: 0x929cb0, alpha: 0.92 }),
  [Season.WINTER]: Object.freeze({ tint: 0x869db8, alpha: 0.92 }),
};

const DUSK_LANTERN_TINTS: Record<Season, number> = {
  [Season.SPRING]: 0xf7dbb8,
  [Season.SUMMER]: 0xfbe0be,
  [Season.AUTUMN]: 0xf4cfa4,
  [Season.WINTER]: 0xdce4ee,
};

const NIGHT_LANTERN_TINTS: Record<Season, number> = {
  [Season.SPRING]: 0xd4b994,
  [Season.SUMMER]: 0xd9be98,
  [Season.AUTUMN]: 0xd2b38c,
  [Season.WINTER]: 0xc2c8d4,
};

function resolveSafeSeason(season: Season | undefined): Season {
  if (
    season === Season.SPRING ||
    season === Season.SUMMER ||
    season === Season.AUTUMN ||
    season === Season.WINTER
  ) {
    return season;
  }
  return Season.SPRING;
}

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
      let abundantCount = 0;
      let scarceCount = 0;
      if (stockpile.food === 'abundant') abundantCount++;
      else if (stockpile.food === 'scarce') scarceCount++;
      if (stockpile.wood === 'abundant') abundantCount++;
      else if (stockpile.wood === 'scarce') scarceCount++;
      if (stockpile.gold === 'abundant') abundantCount++;
      else if (stockpile.gold === 'scarce') scarceCount++;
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

/**
 * Seasonal yard density modifier: Autumn harvests overflow around farms,
 * markets, taverns, and town centers; Winter thins exposed outdoor clutter
 * around dormant farms and open-air civic spaces.
 */
export function getSeasonPropDelta(
  season: Season | undefined,
  buildingType: BuildingType,
): number {
  if (season === Season.AUTUMN && AUTUMN_HARVEST_BUILDINGS.has(buildingType)) {
    return 1;
  }
  if (season === Season.WINTER && WINTER_DORMANT_BUILDINGS.has(buildingType)) {
    return -1;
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
  let count = Number.isFinite(baseCount) ? Math.max(0, Math.floor(baseCount)) : 0;
  if (prosperityTier === 'thriving' && PROSPERITY_BONUS_BUILDINGS.has(buildingType)) {
    count += 1;
  } else if (prosperityTier === 'struggling' && count > 1) {
    count -= 1;
  }

  if (modifiers) {
    count += getAgePropBonus(modifiers.age, buildingType);
    count += getStockpilePropDelta(modifiers.stockpile, buildingType);
    count += getDistrictPropDelta(modifiers.district, buildingType);
    count += getSeasonPropDelta(modifiers.season, buildingType);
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
 * its emergent district archetype, stockpile abundance, and active season,
 * returning the original `baseKinds` reference unchanged when no shift applies.
 */
export function resolveContextualPropKinds(
  baseKinds: readonly PropKind[],
  buildingType: BuildingType,
  modifiers?: PropEvolutionModifiers,
): readonly PropKind[] {
  if (!modifiers) return baseKinds;

  const district = modifiers.district;
  const stockpile = modifiers.stockpile;
  const season = modifiers.season;
  const hasDistrictShift = Boolean(district && DISTRICT_ADAPTIVE_BUILDINGS.has(buildingType));
  const hasFoodAbundance =
    stockpile?.food === 'abundant' &&
    (buildingType === BuildingType.FARM || buildingType === BuildingType.MARKET);
  const hasWoodAbundance =
    stockpile?.wood === 'abundant' && buildingType === BuildingType.LUMBER_CAMP;
  const hasGoldAbundance =
    stockpile?.gold === 'abundant' &&
    (buildingType === BuildingType.MARKET || buildingType === BuildingType.TOWN_CENTER);
  const hasAutumnHarvest =
    season === Season.AUTUMN && AUTUMN_HARVEST_BUILDINGS.has(buildingType);
  const hasWinterShift = season === Season.WINTER && baseKinds.includes('garden');

  if (
    !hasDistrictShift &&
    !hasFoodAbundance &&
    !hasWoodAbundance &&
    !hasGoldAbundance &&
    !hasAutumnHarvest &&
    !hasWinterShift
  ) {
    return baseKinds;
  }

  const palette: PropKind[] = [...baseKinds];
  if (hasDistrictShift && district) {
    const sig = DISTRICT_SIGNATURE_PROPS[district.archetype];
    if (sig) {
      for (let i = 0; i < sig.length; i++) {
        palette.push(sig[i]);
      }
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
  if (hasAutumnHarvest) {
    if (buildingType === BuildingType.FARM) {
      palette.push('hay', 'sack');
    } else if (buildingType === BuildingType.TAVERN) {
      palette.push('barrel', 'crate');
    } else {
      palette.push('sack', 'barrel');
    }
  }

  // Winter swaps blooming garden beds for sheltered winter stores so snowy
  // settlements never show lush summer foliage around buildings.
  if (season === Season.WINTER) {
    const winterReplacement: PropKind =
      buildingType === BuildingType.FARM
        ? 'hay'
        : buildingType === BuildingType.SMALL_PARK
          ? 'barrel'
          : 'crate';
    for (let i = 0; i < palette.length; i++) {
      if (palette[i] === 'garden') {
        palette[i] = winterReplacement;
      }
    }
  }

  return palette;
}

/**
 * Classifies a 24-hour clock value into day, dawn/dusk twilight, or night.
 * Wraps out-of-range values modulo 24 and falls back to midday for non-finite inputs.
 */
export function resolvePropTimeBand(timeOfDayHours: number): PropTimeBand {
  if (!Number.isFinite(timeOfDayHours)) return 'day';
  const hour = ((timeOfDayHours % 24) + 24) % 24;
  if (hour >= 20 || hour < 5) return 'night';
  if ((hour >= 5 && hour < 7) || (hour >= 18 && hour < 20)) return 'dusk';
  return 'day';
}

/**
 * Returns the pre-allocated frozen seasonal & diurnal prop atmosphere style.
 */
export function resolvePropAtmosphere(
  season: Season | undefined,
  timeOfDayHours: number,
): PropAtmosphereStyle {
  const safeSeason = resolveSafeSeason(season);
  const band = resolvePropTimeBand(timeOfDayHours);
  if (band === 'night') return NIGHT_PROP_ATMOSPHERE[safeSeason];
  if (band === 'dusk') return DUSK_PROP_ATMOSPHERE[safeSeason];
  return DAY_PROP_ATMOSPHERE[safeSeason];
}

/**
 * Resolves the per-bob tint for a prop, preserving warm lantern-lit highlights
 * around taverns, markets, town centers, and cathedrals at dusk and night.
 */
export function resolvePropBobTint(
  season: Season | undefined,
  timeOfDayHours: number,
  buildingType: BuildingType,
): number {
  const safeSeason = resolveSafeSeason(season);
  const band = resolvePropTimeBand(timeOfDayHours);
  if (band === 'night') {
    return LANTERN_LIT_PROP_BUILDINGS.has(buildingType)
      ? NIGHT_LANTERN_TINTS[safeSeason]
      : NIGHT_PROP_ATMOSPHERE[safeSeason].tint;
  }
  if (band === 'dusk') {
    return LANTERN_LIT_PROP_BUILDINGS.has(buildingType)
      ? DUSK_LANTERN_TINTS[safeSeason]
      : DUSK_PROP_ATMOSPHERE[safeSeason].tint;
  }
  return DAY_PROP_ATMOSPHERE[safeSeason].tint;
}
