import { describe, expect, it } from 'vitest';
import { Age, BuildingType, Season } from '../../types';
import {
  MAX_PROPS_PER_BUILDING,
  STEADY_STOCKPILE_PROFILE,
  computeDesiredPropCount,
  getAgePropBonus,
  getDistrictPropDelta,
  getSeasonPropDelta,
  getStockpilePropDelta,
  resolveBuildingHealthTier,
  resolveContextualPropKinds,
  resolvePropAtmosphere,
  resolvePropBobTint,
  resolvePropTimeBand,
  resolveProsperityTier,
  resolveStockpileBand,
  resolveStockpileProfile,
  type PropKind,
} from './ContextualPropModel';

describe('ContextualPropModel', () => {
  it('quantizes storage utilization into scarce, steady, and abundant bands', () => {
    expect(resolveStockpileBand(undefined)).toBe('steady');
    expect(resolveStockpileBand(Number.NaN)).toBe('steady');
    expect(resolveStockpileBand(0.1)).toBe('scarce');
    expect(resolveStockpileBand(0.24)).toBe('scarce');
    expect(resolveStockpileBand(0.25)).toBe('steady');
    expect(resolveStockpileBand(0.74)).toBe('steady');
    expect(resolveStockpileBand(0.75)).toBe('abundant');
    expect(resolveStockpileBand(1.0)).toBe('abundant');

    expect(resolveStockpileProfile(null)).toEqual(STEADY_STOCKPILE_PROFILE);
    expect(resolveStockpileProfile({ food: 0.9, wood: 0.15, gold: 0.5 })).toEqual({
      food: 'abundant',
      wood: 'scarce',
      gold: 'steady',
    });
  });

  it('scales urban prop density cleanly across Village, Town, and City-State ages', () => {
    expect(getAgePropBonus(Age.VILLAGE, BuildingType.MARKET)).toBe(0);
    expect(getAgePropBonus(Age.TOWN, BuildingType.MARKET)).toBe(1);
    expect(getAgePropBonus(Age.CITY_STATE, BuildingType.MARKET)).toBe(2);
    expect(getAgePropBonus(Age.TOWN, BuildingType.FARM)).toBe(0);
    expect(getAgePropBonus(Age.CITY_STATE, BuildingType.FARM)).toBe(1);

    const villageCount = computeDesiredPropCount(3, BuildingType.MARKET, 'healthy', 'steady', {
      age: Age.VILLAGE,
    });
    const townCount = computeDesiredPropCount(3, BuildingType.MARKET, 'healthy', 'steady', {
      age: Age.TOWN,
    });
    const cityStateCount = computeDesiredPropCount(3, BuildingType.MARKET, 'healthy', 'steady', {
      age: Age.CITY_STATE,
    });

    expect(villageCount).toBe(3);
    expect(townCount).toBe(4);
    expect(cityStateCount).toBe(5);
  });

  it('expands supply yards when stockpiles are abundant and thins them under scarcity', () => {
    const abundant = { food: 'abundant', wood: 'abundant', gold: 'abundant' } as const;
    const scarce = { food: 'scarce', wood: 'scarce', gold: 'scarce' } as const;

    expect(getStockpilePropDelta(abundant, BuildingType.FARM)).toBe(1);
    expect(getStockpilePropDelta(scarce, BuildingType.FARM)).toBe(-1);
    expect(getStockpilePropDelta(abundant, BuildingType.LUMBER_CAMP)).toBe(1);
    expect(getStockpilePropDelta(scarce, BuildingType.LUMBER_CAMP)).toBe(-1);
    expect(getStockpilePropDelta(abundant, BuildingType.TOWN_CENTER)).toBe(1);
    expect(getStockpilePropDelta(scarce, BuildingType.TOWN_CENTER)).toBe(-1);

    const scarceFarm = computeDesiredPropCount(3, BuildingType.FARM, 'healthy', 'steady', {
      stockpile: scarce,
    });
    const abundantFarm = computeDesiredPropCount(3, BuildingType.FARM, 'healthy', 'steady', {
      stockpile: abundant,
    });
    expect(scarceFarm).toBe(2);
    expect(abundantFarm).toBe(4);
  });

  it('rewards thriving districts, sheds props under raid attack, and enforces per-building cap', () => {
    expect(
      getDistrictPropDelta({ archetype: 'market', status: 'thriving' }, BuildingType.MARKET),
    ).toBe(1);
    expect(
      getDistrictPropDelta({ archetype: 'market', status: 'under_attack' }, BuildingType.MARKET),
    ).toBe(-2);

    const raidedMarket = computeDesiredPropCount(4, BuildingType.MARKET, 'healthy', 'steady', {
      district: { archetype: 'market', status: 'under_attack' },
    });
    expect(raidedMarket).toBe(1);

    // Stacking maximum prosperity + City-State + abundance + thriving district stays capped
    const maxStacked = computeDesiredPropCount(4, BuildingType.MARKET, 'healthy', 'thriving', {
      age: Age.CITY_STATE,
      stockpile: { food: 'abundant', wood: 'abundant', gold: 'abundant' },
      district: { archetype: 'market', status: 'thriving' },
    });
    expect(maxStacked).toBeLessThanOrEqual(MAX_PROPS_PER_BUILDING);
    expect(maxStacked).toBeGreaterThanOrEqual(6);

    // Critical building health always clears decorative props regardless of bonuses
    expect(
      computeDesiredPropCount(4, BuildingType.MARKET, 'critical', 'thriving', {
        age: Age.CITY_STATE,
        district: { archetype: 'market', status: 'thriving' },
      }),
    ).toBe(0);
  });

  it('adapts residential/civic prop palettes to emergent district archetypes and stockpile abundance', () => {
    const houseBase: readonly PropKind[] = ['garden', 'fence', 'barrel', 'sack'];
    expect(resolveContextualPropKinds(houseBase, BuildingType.HOUSE)).toBe(houseBase);

    const marketHouse = resolveContextualPropKinds(houseBase, BuildingType.HOUSE, {
      district: { archetype: 'market', status: 'thriving' },
    });
    expect(marketHouse).toContain('cart');
    expect(marketHouse).toContain('crate');

    const farmHouse = resolveContextualPropKinds(houseBase, BuildingType.HOUSE, {
      district: { archetype: 'farmlands', status: 'stable' },
    });
    expect(farmHouse).toContain('hay');

    const farmBase: readonly PropKind[] = ['hay', 'fence', 'garden', 'sack'];
    const abundantFarmPalette = resolveContextualPropKinds(farmBase, BuildingType.FARM, {
      stockpile: { food: 'abundant', wood: 'steady', gold: 'steady' },
    });
    expect(abundantFarmPalette.filter((k) => k === 'hay').length).toBeGreaterThan(1);
    expect(abundantFarmPalette.every((k) => farmBase.includes(k))).toBe(true);
  });

  it('preserves baseline health and prosperity tier resolution', () => {
    expect(resolveBuildingHealthTier(100, 100)).toBe('healthy');
    expect(resolveBuildingHealthTier(50, 100)).toBe('damaged');
    expect(resolveBuildingHealthTier(25, 100)).toBe('critical');
    expect(resolveProsperityTier(20)).toBe('struggling');
    expect(resolveProsperityTier(60)).toBe('steady');
    expect(resolveProsperityTier(80)).toBe('thriving');
  });

  it('applies autumn harvest abundance and winter dormancy deltas cleanly', () => {
    expect(getSeasonPropDelta(Season.AUTUMN, BuildingType.FARM)).toBe(1);
    expect(getSeasonPropDelta(Season.AUTUMN, BuildingType.MARKET)).toBe(1);
    expect(getSeasonPropDelta(Season.AUTUMN, BuildingType.TAVERN)).toBe(1);
    expect(getSeasonPropDelta(Season.AUTUMN, BuildingType.BARRACKS)).toBe(0);

    expect(getSeasonPropDelta(Season.WINTER, BuildingType.FARM)).toBe(-1);
    expect(getSeasonPropDelta(Season.WINTER, BuildingType.SMALL_PARK)).toBe(-1);
    expect(getSeasonPropDelta(Season.WINTER, BuildingType.AMPHITHEATER)).toBe(-1);
    expect(getSeasonPropDelta(Season.WINTER, BuildingType.BARRACKS)).toBe(0);

    expect(getSeasonPropDelta(Season.SPRING, BuildingType.FARM)).toBe(0);
    expect(getSeasonPropDelta(Season.SUMMER, BuildingType.FARM)).toBe(0);
    expect(getSeasonPropDelta(undefined, BuildingType.FARM)).toBe(0);

    const springFarm = computeDesiredPropCount(3, BuildingType.FARM, 'healthy', 'steady', {
      season: Season.SPRING,
    });
    const autumnFarm = computeDesiredPropCount(3, BuildingType.FARM, 'healthy', 'steady', {
      season: Season.AUTUMN,
    });
    const winterFarm = computeDesiredPropCount(3, BuildingType.FARM, 'healthy', 'steady', {
      season: Season.WINTER,
    });
    expect(autumnFarm).toBe(springFarm + 1);
    expect(winterFarm).toBe(springFarm - 1);
  });

  it('replaces blooming winter gardens with sheltered winter stores and weights autumn harvest yards', () => {
    const houseBase: readonly PropKind[] = ['garden', 'fence', 'barrel', 'sack'];
    expect(resolveContextualPropKinds(houseBase, BuildingType.HOUSE, { season: Season.SPRING })).toBe(houseBase);

    const winterHouse = resolveContextualPropKinds(houseBase, BuildingType.HOUSE, { season: Season.WINTER });
    expect(winterHouse).not.toContain('garden');
    expect(winterHouse).toContain('crate');

    const farmBase: readonly PropKind[] = ['hay', 'fence', 'garden', 'sack'];
    const winterFarm = resolveContextualPropKinds(farmBase, BuildingType.FARM, { season: Season.WINTER });
    expect(winterFarm).not.toContain('garden');
    expect(winterFarm.filter((k) => k === 'hay').length).toBeGreaterThan(1);

    const autumnFarm = resolveContextualPropKinds(farmBase, BuildingType.FARM, { season: Season.AUTUMN });
    expect(autumnFarm.filter((k) => k === 'hay').length).toBeGreaterThan(1);
    expect(autumnFarm.filter((k) => k === 'sack').length).toBeGreaterThan(1);
  });

  it('resolves diurnal time bands, frozen seasonal atmosphere profiles, and warm lantern hub tints', () => {
    expect(resolvePropTimeBand(12)).toBe('day');
    expect(resolvePropTimeBand(6)).toBe('dusk');
    expect(resolvePropTimeBand(18.5)).toBe('dusk');
    expect(resolvePropTimeBand(22)).toBe('night');
    expect(resolvePropTimeBand(2)).toBe('night');
    expect(resolvePropTimeBand(-2)).toBe('night');
    expect(resolvePropTimeBand(26)).toBe('night');
    expect(resolvePropTimeBand(Number.NaN)).toBe('day');

    const springDay = resolvePropAtmosphere(Season.SPRING, 12);
    expect(springDay).toBe(resolvePropAtmosphere(Season.SPRING, 14));
    expect(Object.isFrozen(springDay)).toBe(true);
    expect(springDay.tint).toBe(0xffffff);
    expect(springDay.alpha).toBe(1);

    const winterDay = resolvePropAtmosphere(Season.WINTER, 12);
    expect(winterDay.tint).not.toBe(springDay.tint);

    const springNight = resolvePropAtmosphere(Season.SPRING, 23);
    expect(springNight.alpha).toBeLessThan(1);

    const houseNightTint = resolvePropBobTint(Season.AUTUMN, 22, BuildingType.HOUSE);
    const tavernNightTint = resolvePropBobTint(Season.AUTUMN, 22, BuildingType.TAVERN);
    const marketDuskTint = resolvePropBobTint(Season.SPRING, 19, BuildingType.MARKET);
    const farmDuskTint = resolvePropBobTint(Season.SPRING, 19, BuildingType.FARM);
    expect(tavernNightTint).not.toBe(houseNightTint);
    expect(marketDuskTint).not.toBe(farmDuskTint);
  });

  it('guards computeDesiredPropCount against non-finite baseCount and resolveContextualPropKinds against unknown archetypes', () => {
    expect(computeDesiredPropCount(Number.NaN, BuildingType.HOUSE, 'healthy', 'steady')).toBe(0);
    expect(computeDesiredPropCount(Number.POSITIVE_INFINITY, BuildingType.HOUSE, 'healthy', 'steady')).toBe(0);
    expect(computeDesiredPropCount(Number.NaN, BuildingType.MARKET, 'healthy', 'thriving')).toBe(1);

    const houseBase: readonly PropKind[] = ['garden', 'fence'];
    const unknownDistrict = resolveContextualPropKinds(houseBase, BuildingType.HOUSE, {
      district: { archetype: 'unknown_archetype' as never, status: 'stable' },
    });
    expect(unknownDistrict).toEqual(houseBase);
  });
});
