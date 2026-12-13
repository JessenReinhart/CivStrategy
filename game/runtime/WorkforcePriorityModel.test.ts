import { describe, expect, it } from 'vitest';

import { BuildingType, Season } from '../../types';
import {
  evaluateWorkplacePriority,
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
});
