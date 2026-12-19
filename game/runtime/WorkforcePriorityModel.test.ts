import { describe, expect, it } from 'vitest';

import { BuildingType, Season } from '../../types';
import {
  evaluateWorkplacePriority,
  isWorkforceFocusPolicy,
  matchWorkplaceDistrict,
} from './WorkforcePriorityModel';

describe('evaluateWorkplacePriority', () => {
  it('defers hiring for workplaces under attack, in an under_attack district, or critically damaged', () => {
    const raidedDistrict = evaluateWorkplacePriority({
      buildingType: BuildingType.FARM,
      hpRatio: 1,
      existingWorkers: 0,
      targetWorkers: 2,
      districtStatus: 'under_attack',
    });
    const burning = evaluateWorkplacePriority({
      buildingType: BuildingType.LUMBER_CAMP,
      hpRatio: 0.25,
      existingWorkers: 0,
      targetWorkers: 2,
    });
    const directAttack = evaluateWorkplacePriority({
      buildingType: BuildingType.MARKET,
      hpRatio: 0.8,
      existingWorkers: 0,
      targetWorkers: 1,
      isUnderAttack: true,
    });

    for (const decision of [raidedDistrict, burning, directAttack]) {
      expect(decision.deferHiring).toBe(true);
      expect(decision.tier).toBe('deferred');
      expect(decision.reason).toBe('under_attack');
      expect(decision.priorityScore).toBeLessThan(0);
    }
  });

  it('elevates food workplaces to critical during a food crisis', () => {
    const farm = evaluateWorkplacePriority(
      {
        buildingType: BuildingType.FARM,
        hpRatio: 1,
        existingWorkers: 0,
        targetWorkers: 2,
      },
      { season: Season.SUMMER, foodStockpile: 40, populationCount: 15 },
    );
    const market = evaluateWorkplacePriority(
      {
        buildingType: BuildingType.MARKET,
        hpRatio: 1,
        existingWorkers: 0,
        targetWorkers: 2,
      },
      { season: Season.SUMMER, foodStockpile: 40, populationCount: 15 },
    );

    expect(farm.tier).toBe('critical');
    expect(farm.reason).toBe('food_crisis');
    expect(farm.priorityScore).toBeGreaterThan(market.priorityScore);
  });

  it('boosts food and lumber workplaces in Winter even without an immediate food crisis', () => {
    const hunters = evaluateWorkplacePriority(
      {
        buildingType: BuildingType.HUNTERS_LODGE,
        hpRatio: 1,
        existingWorkers: 0,
        targetWorkers: 1,
      },
      { season: Season.WINTER, foodStockpile: 500, populationCount: 10 },
    );
    const lumber = evaluateWorkplacePriority(
      {
        buildingType: BuildingType.LUMBER_CAMP,
        hpRatio: 1,
        existingWorkers: 0,
        targetWorkers: 2,
      },
      { season: Season.WINTER, foodStockpile: 500, populationCount: 10 },
    );
    const market = evaluateWorkplacePriority(
      {
        buildingType: BuildingType.MARKET,
        hpRatio: 1,
        existingWorkers: 0,
        targetWorkers: 1,
      },
      { season: Season.WINTER, foodStockpile: 500, populationCount: 10 },
    );

    expect(hunters.tier).toBe('high');
    expect(hunters.reason).toBe('winter_food');
    expect(lumber.tier).toBe('high');
    expect(hunters.priorityScore).toBeGreaterThan(lumber.priorityScore);
    expect(lumber.priorityScore).toBeGreaterThan(market.priorityScore);
  });

  it('prefers unstaffed workplaces over partially staffed ones of the same type', () => {
    const emptyFarm = evaluateWorkplacePriority({
      buildingType: BuildingType.FARM,
      hpRatio: 1,
      existingWorkers: 0,
      targetWorkers: 2,
    });
    const partialFarm = evaluateWorkplacePriority({
      buildingType: BuildingType.FARM,
      hpRatio: 1,
      existingWorkers: 1,
      targetWorkers: 2,
    });

    expect(emptyFarm.priorityScore).toBeGreaterThan(partialFarm.priorityScore);
  });
  it('boosts matching sector workplaces under Harvest, Timber, and Commerce focus decrees while keeping Balanced unchanged', () => {
    const farm = {
      buildingType: BuildingType.FARM,
      hpRatio: 1,
      existingWorkers: 0,
      targetWorkers: 2,
    };
    const lumber = {
      buildingType: BuildingType.LUMBER_CAMP,
      hpRatio: 1,
      existingWorkers: 0,
      targetWorkers: 2,
    };
    const market = {
      buildingType: BuildingType.MARKET,
      hpRatio: 1,
      existingWorkers: 0,
      targetWorkers: 2,
    };
    const baseCtx = { season: Season.SUMMER, foodStockpile: 500, populationCount: 10 };

    // Balanced matches omitted focusPolicy
    expect(evaluateWorkplacePriority(market, { ...baseCtx, focusPolicy: 'balanced' })).toEqual(
      evaluateWorkplacePriority(market, baseCtx),
    );

    // Timber focus lifts Lumber Camp ahead of Farm and Market
    const timberLumber = evaluateWorkplacePriority(lumber, { ...baseCtx, focusPolicy: 'timber' });
    const timberFarm = evaluateWorkplacePriority(farm, { ...baseCtx, focusPolicy: 'timber' });
    expect(timberLumber.tier).toBe('high');
    expect(timberLumber.reason).toBe('policy_focus');
    expect(timberLumber.priorityScore).toBeGreaterThan(timberFarm.priorityScore);

    // Commerce focus lifts Market ahead of Farm and Lumber Camp
    const commerceMarket = evaluateWorkplacePriority(market, { ...baseCtx, focusPolicy: 'commerce' });
    const commerceFarm = evaluateWorkplacePriority(farm, { ...baseCtx, focusPolicy: 'commerce' });
    expect(commerceMarket.tier).toBe('high');
    expect(commerceMarket.reason).toBe('policy_focus');
    expect(commerceMarket.priorityScore).toBeGreaterThan(commerceFarm.priorityScore);

    // Harvest focus lifts Farm ahead of Lumber Camp
    const harvestFarm = evaluateWorkplacePriority(farm, { ...baseCtx, focusPolicy: 'harvest' });
    const harvestLumber = evaluateWorkplacePriority(lumber, { ...baseCtx, focusPolicy: 'harvest' });
    expect(harvestFarm.tier).toBe('high');
    expect(harvestFarm.reason).toBe('policy_focus');
    expect(harvestFarm.priorityScore).toBeGreaterThan(harvestLumber.priorityScore);
  });

  it('preserves raid deferral and food crisis precedence over policy focus', () => {
    const raidedMarket = evaluateWorkplacePriority(
      {
        buildingType: BuildingType.MARKET,
        hpRatio: 1,
        existingWorkers: 0,
        targetWorkers: 2,
        districtStatus: 'under_attack',
      },
      { season: Season.SUMMER, foodStockpile: 500, populationCount: 10, focusPolicy: 'commerce' },
    );
    expect(raidedMarket.deferHiring).toBe(true);
    expect(raidedMarket.tier).toBe('deferred');
    expect(raidedMarket.reason).toBe('under_attack');

    const crisisFarm = evaluateWorkplacePriority(
      {
        buildingType: BuildingType.FARM,
        hpRatio: 1,
        existingWorkers: 0,
        targetWorkers: 2,
      },
      { season: Season.SUMMER, foodStockpile: 30, populationCount: 15, focusPolicy: 'commerce' },
    );
    const focusedMarket = evaluateWorkplacePriority(
      {
        buildingType: BuildingType.MARKET,
        hpRatio: 1,
        existingWorkers: 0,
        targetWorkers: 2,
      },
      { season: Season.SUMMER, foodStockpile: 30, populationCount: 15, focusPolicy: 'commerce' },
    );
    expect(crisisFarm.tier).toBe('critical');
    expect(crisisFarm.reason).toBe('food_crisis');
    expect(crisisFarm.priorityScore).toBeGreaterThan(focusedMarket.priorityScore);
  });

  it('validates WorkforceFocusPolicy values via isWorkforceFocusPolicy', () => {
    expect(isWorkforceFocusPolicy('balanced')).toBe(true);
    expect(isWorkforceFocusPolicy('harvest')).toBe(true);
    expect(isWorkforceFocusPolicy('timber')).toBe(true);
    expect(isWorkforceFocusPolicy('commerce')).toBe(true);
    expect(isWorkforceFocusPolicy('military')).toBe(false);
    expect(isWorkforceFocusPolicy(null)).toBe(false);
    expect(isWorkforceFocusPolicy(42)).toBe(false);
  });
});

describe('matchWorkplaceDistrict', () => {
  it('returns the closest enclosing district within radius plus margin', () => {
    const districts = [
      { id: 'd1', name: 'North Farmlands', centroid: { x: 100, y: 100 }, radius: 120, status: 'thriving' },
      { id: 'd2', name: 'Market Quarter', centroid: { x: 500, y: 500 }, radius: 140, status: 'under_attack' },
    ];

    expect(matchWorkplaceDistrict(140, 120, districts)?.name).toBe('North Farmlands');
    expect(matchWorkplaceDistrict(520, 480, districts)?.status).toBe('under_attack');
    expect(matchWorkplaceDistrict(1200, 1200, districts)).toBeUndefined();
  });

  it('guards non-finite coordinates, malformed centroids, and NaN district radii', () => {
    const districts = [
      null as unknown as { id: string; name: string; centroid: { x: number; y: number }; radius: number },
      { id: 'bad', name: 'Bad', centroid: { x: Number.NaN, y: 100 }, radius: 200 },
      { id: 'nan-r', name: 'Fallback Radius', centroid: { x: 100, y: 100 }, radius: Number.NaN },
    ];
    expect(matchWorkplaceDistrict(Number.NaN, 100, districts)).toBeUndefined();
    expect(matchWorkplaceDistrict(100, Number.POSITIVE_INFINITY, districts)).toBeUndefined();
    expect(matchWorkplaceDistrict(120, 100, districts)?.id).toBe('nan-r');
    expect(matchWorkplaceDistrict(180, 100, districts)).toBeUndefined();
  });
});
