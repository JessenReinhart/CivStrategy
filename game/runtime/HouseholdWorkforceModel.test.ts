import { describe, expect, it } from 'vitest';
import { Age, BuildingType, Occupation } from '../../types';
import {
  DEFAULT_WORKING_AGE_RATIO,
  HouseholdWorkforceModel,
} from './HouseholdWorkforceModel';

describe('HouseholdWorkforceModel', () => {
  describe('Statistical households', () => {
    it('returns zero households for empty settlement', () => {
      const model = new HouseholdWorkforceModel();
      const stats = model.calculate({
        population: 0,
        maxPopulation: 10,
        militaryPersonnel: 0,
        happiness: 60,
        foodStock: 100,
      });

      expect(stats.households).toBe(0);
      expect(stats.workingAgePopulation).toBe(0);
      expect(stats.dependents).toBe(0);
      expect(stats.availableWorkforce).toBe(0);
    });

    it('derives households based on hearth size', () => {
      const model = new HouseholdWorkforceModel({ householdSize: 4 });

      // 1-4 people = 1 household
      expect(model.calculate({
        population: 1,
        maxPopulation: 10,
        militaryPersonnel: 0,
        happiness: 50,
        foodStock: 50,
      }).households).toBe(1);

      expect(model.calculate({
        population: 4,
        maxPopulation: 10,
        militaryPersonnel: 0,
        happiness: 50,
        foodStock: 50,
      }).households).toBe(1);

      // 5 people = 2 households
      expect(model.calculate({
        population: 5,
        maxPopulation: 10,
        militaryPersonnel: 0,
        happiness: 50,
        foodStock: 50,
      }).households).toBe(2);

      // 20 people = 5 households
      expect(model.calculate({
        population: 20,
        maxPopulation: 50,
        militaryPersonnel: 0,
        happiness: 50,
        foodStock: 100,
      }).households).toBe(5);
    });

    it('respects custom household size configuration', () => {
      const model = new HouseholdWorkforceModel({ householdSize: 5 });
      const stats = model.calculate({
        population: 12,
        maxPopulation: 30,
        militaryPersonnel: 0,
        happiness: 50,
        foodStock: 50,
      });
      // 12 / 5 = ceil(2.4) = 3 households
      expect(stats.households).toBe(3);
    });
  });

  describe('Workforce availability & dependents', () => {
    it('partitions population into working age and dependents with exact sum invariant', () => {
      const model = new HouseholdWorkforceModel({ workingAgeRatio: DEFAULT_WORKING_AGE_RATIO }); // 0.65

      const testPopulations = [1, 2, 5, 10, 25, 47, 100, 200];
      for (const pop of testPopulations) {
        const stats = model.calculate({
          population: pop,
          maxPopulation: pop * 2,
          militaryPersonnel: 0,
          happiness: 60,
          foodStock: 500,
        });

        expect(stats.workingAgePopulation + stats.dependents).toBe(pop);
        expect(stats.workingAgePopulation).toBe(Math.round(pop * 0.65));
        expect(stats.dependents).toBe(pop - Math.round(pop * 0.65));
      }
    });

    it('handles edge case of population = 1', () => {
      const model = new HouseholdWorkforceModel();
      const stats = model.calculate({
        population: 1,
        maxPopulation: 10,
        militaryPersonnel: 0,
        happiness: 50,
        foodStock: 10,
      });

      expect(stats.workingAgePopulation).toBe(1);
      expect(stats.dependents).toBe(0);
      expect(stats.availableWorkforce).toBe(1);
    });
  });

  describe('Military manpower trade-off', () => {
    it('reduces available civilian workforce 1-to-1 when soldiers are fielded', () => {
      const model = new HouseholdWorkforceModel();
      // pop 20 -> workingAge = round(20 * 0.65) = 13
      const baseStats = model.calculate({
        population: 20,
        maxPopulation: 30,
        militaryPersonnel: 0,
        happiness: 50,
        foodStock: 100,
      });
      expect(baseStats.workingAgePopulation).toBe(13);
      expect(baseStats.availableWorkforce).toBe(13);

      // Mobilize 4 soldiers -> available workforce drops to 9
      const mobilizedStats = model.calculate({
        population: 20,
        maxPopulation: 30,
        militaryPersonnel: 4,
        happiness: 50,
        foodStock: 100,
      });
      expect(mobilizedStats.militaryPersonnel).toBe(4);
      expect(mobilizedStats.availableWorkforce).toBe(9);
    });

    it('clamps available workforce to 0 when over-mobilized', () => {
      const model = new HouseholdWorkforceModel();
      // pop 10 -> workingAge = 7, but 10 soldiers fielded
      const stats = model.calculate({
        population: 10,
        maxPopulation: 20,
        militaryPersonnel: 10,
        happiness: 50,
        foodStock: 50,
      });

      expect(stats.workingAgePopulation).toBe(7);
      expect(stats.militaryPersonnel).toBe(10);
      expect(stats.availableWorkforce).toBe(0);
    });

    it('reports workforce availability rate dropping as mobilization increases', () => {
      const model = new HouseholdWorkforceModel();
      const statsNoArmy = model.calculate({
        population: 100,
        maxPopulation: 150,
        militaryPersonnel: 0,
        happiness: 60,
        foodStock: 300,
      });
      expect(model.getWorkforceAvailabilityRate(statsNoArmy)).toBe(1.0);

      const statsHalfArmy = model.calculate({
        population: 100,
        maxPopulation: 150,
        militaryPersonnel: 32, // out of 65 working age
        happiness: 60,
        foodStock: 300,
      });
      // 33 / 65 = 0.51
      expect(model.getWorkforceAvailabilityRate(statsHalfArmy)).toBeCloseTo(0.51, 2);
    });
  });

  describe('Occupation distribution', () => {
    it('allocates according to job demands and priority order during workforce scarcity', () => {
      const model = new HouseholdWorkforceModel();
      // pop 10 -> workingAge = 7. 0 military -> available = 7.
      // Demands: FARMER: 4, LABORER: 3, MERCHANT: 2, ARTISAN: 2, SPECIALIST: 1 (Total demand = 12)
      const stats = model.calculate({
        population: 10,
        maxPopulation: 20,
        militaryPersonnel: 0,
        happiness: 50,
        foodStock: 100,
        jobDemands: {
          [Occupation.FARMER]: 4,
          [Occupation.LABORER]: 3,
          [Occupation.MERCHANT]: 2,
          [Occupation.ARTISAN]: 2,
          [Occupation.SPECIALIST]: 1,
        },
      });

      expect(stats.availableWorkforce).toBe(7);
      expect(stats.employedWorkforce).toBe(7);
      // Priority: FARMER gets 4, LABORER gets remaining 3.
      expect(stats.occupationDistribution[Occupation.FARMER]).toBe(4);
      expect(stats.occupationDistribution[Occupation.LABORER]).toBe(3);
      // Lower priority receive zero because labor was exhausted
      expect(stats.occupationDistribution[Occupation.MERCHANT]).toBe(0);
      expect(stats.occupationDistribution[Occupation.ARTISAN]).toBe(0);
      expect(stats.occupationDistribution[Occupation.SPECIALIST]).toBe(0);

      // Shortfall: 12 total demand - 7 employed = 5
      expect(stats.laborShortfall).toBe(5);
      expect(stats.unemployedWorkforce).toBe(0);
    });

    it('reports unemployed workforce when available labor exceeds job demands', () => {
      const model = new HouseholdWorkforceModel();
      // pop 20 -> workingAge = 13.
      // Demands: FARMER: 2, LABORER: 2 (total = 4)
      const stats = model.calculate({
        population: 20,
        maxPopulation: 40,
        militaryPersonnel: 0,
        happiness: 60,
        foodStock: 100,
        jobDemands: {
          [Occupation.FARMER]: 2,
          [Occupation.LABORER]: 2,
        },
      });

      expect(stats.availableWorkforce).toBe(13);
      expect(stats.employedWorkforce).toBe(4);
      expect(stats.unemployedWorkforce).toBe(9);
      expect(stats.laborShortfall).toBe(0);
      expect(stats.occupationDistribution[Occupation.FARMER]).toBe(2);
      expect(stats.occupationDistribution[Occupation.LABORER]).toBe(2);
    });

    it('uses normative distribution across occupations when jobDemands is not provided', () => {
      const model = new HouseholdWorkforceModel();
      const statsVillage = model.calculate({
        population: 50,
        maxPopulation: 100,
        militaryPersonnel: 5,
        happiness: 70,
        foodStock: 200,
        currentAge: Age.VILLAGE,
      });

      // workingAge = round(50 * 0.65) = 33. Available = 33 - 5 = 28.
      expect(statsVillage.availableWorkforce).toBe(28);
      expect(statsVillage.employedWorkforce).toBe(28);

      const dist = statsVillage.occupationDistribution;
      const sum = dist[Occupation.FARMER] +
        dist[Occupation.LABORER] +
        dist[Occupation.ARTISAN] +
        dist[Occupation.MERCHANT] +
        dist[Occupation.SPECIALIST];

      // Exact sum invariant
      expect(sum).toBe(28);
      // Village age should be predominantly farmers and laborers
      expect(dist[Occupation.FARMER]).toBeGreaterThan(dist[Occupation.ARTISAN]);
      expect(dist[Occupation.LABORER]).toBeGreaterThan(dist[Occupation.SPECIALIST]);
    });

    it('derives building job demands only from buildings with real worker slots', () => {
      const model = new HouseholdWorkforceModel();
      const buildings = [
        { type: BuildingType.FARM, owner: 0, active: true },
        { type: BuildingType.FARM, owner: 0, active: true },
        { type: BuildingType.LUMBER_CAMP, owner: 0, active: true },
        { type: BuildingType.HUNTERS_LODGE, owner: 0, active: true },
        { type: BuildingType.TOWN_CENTER, owner: 0, active: true },
        { type: BuildingType.MARKET, owner: 0, active: true },
        { type: BuildingType.BARRACKS, owner: 0, active: true },
        { type: BuildingType.CASTLE, owner: 0, active: true },
        { type: BuildingType.CATHEDRAL, owner: 0, active: true },
        { type: BuildingType.TAVERN, owner: 0, active: true },
        { type: BuildingType.BATHHOUSE, owner: 0, active: true },
        { type: BuildingType.AMPHITHEATER, owner: 0, active: true },
        { type: BuildingType.FARM, owner: 1, active: true }, // AI building - ignored
        { type: BuildingType.FARM, owner: 0, active: false }, // Inactive building - ignored
      ];

      const demands = model.deriveBuildingJobDemands(buildings);
      // Only FARM/HUNTERS_LODGE (farmer), LUMBER_CAMP (laborer) and TOWN_CENTER
      // (one gold slot) are staffed in the game; service buildings add no jobs.
      expect(demands[Occupation.FARMER]).toBe(3);
      expect(demands[Occupation.LABORER]).toBe(1);
      expect(demands[Occupation.MERCHANT]).toBe(1);
      expect(demands[Occupation.ARTISAN]).toBe(0);
      expect(demands[Occupation.SPECIALIST]).toBe(0);
    });

    it('reports no labor shortfall or phantom merchant jobs for an unstaffed market', () => {
      const model = new HouseholdWorkforceModel();
      const demands = model.deriveBuildingJobDemands([
        { type: BuildingType.MARKET, owner: 0, active: true },
        { type: BuildingType.MARKET, owner: 0, active: true },
      ]);
      const stats = model.calculate({
        population: 12,
        maxPopulation: 30,
        militaryPersonnel: 0,
        happiness: 60,
        foodStock: 100,
        jobDemands: demands,
        currentAge: Age.VILLAGE,
      });

      expect(stats.employedWorkforce).toBe(0);
      expect(stats.laborShortfall).toBe(0);
      expect(stats.occupationDistribution[Occupation.MERCHANT]).toBe(0);
    });
  });

  describe('Migration pressure and growth inputs', () => {
    it('produces positive migration pressure and boosted growth for prosperous settlements', () => {
      const model = new HouseholdWorkforceModel();
      const stats = model.calculate({
        population: 15,
        maxPopulation: 50, // Plenty of room
        militaryPersonnel: 0,
        happiness: 85, // Joyful
        foodStock: 500, // Rich food
      });

      expect(stats.migrationPressure).toBeGreaterThan(0);
      const growthMult = model.getGrowthMultiplier(stats);
      expect(growthMult).toBeGreaterThan(1.0);
    });

    it('produces negative migration pressure and throttled growth when starving or unhappy', () => {
      const model = new HouseholdWorkforceModel();
      const stats = model.calculate({
        population: 40,
        maxPopulation: 40,
        militaryPersonnel: 0,
        happiness: 20, // Miserable
        foodStock: 0, // Starving
      });

      expect(stats.migrationPressure).toBeLessThan(0);
      const growthMult = model.getGrowthMultiplier(stats);
      expect(growthMult).toBeLessThan(1.0);
    });

    it('penalizes migration pressure when settlement is heavily militarized', () => {
      const model = new HouseholdWorkforceModel();
      const peacefulStats = model.calculate({
        population: 50,
        maxPopulation: 100,
        militaryPersonnel: 0,
        happiness: 65,
        foodStock: 200,
      });

      const militarizedStats = model.calculate({
        population: 50,
        maxPopulation: 100,
        militaryPersonnel: 25, // 25 out of ~33 working age (~75% mobilization)
        happiness: 65,
        foodStock: 200,
      });

      expect(militarizedStats.migrationPressure).toBeLessThan(peacefulStats.migrationPressure);
    });

    it('caches and retrieves lastSnapshot', () => {
      const model = new HouseholdWorkforceModel();
      expect(model.getLastSnapshot()).toBeNull();

      const computed = model.calculate({
        population: 20,
        maxPopulation: 40,
        militaryPersonnel: 2,
        happiness: 60,
        foodStock: 100,
      });

      expect(model.getLastSnapshot()).toEqual(computed);
    });
  });

  describe('War exhaustion and military casualty economics', () => {
    it('keeps peaceful settlements at zero war exhaustion and full commerce efficiency', () => {
      const model = new HouseholdWorkforceModel();
      const stats = model.calculate({
        population: 20,
        maxPopulation: 40,
        militaryPersonnel: 2,
        happiness: 70,
        foodStock: 200,
        recentMilitaryCasualties: 0,
      });

      expect(stats.warExhaustion).toBe(0);
      expect(stats.commerceEfficiency).toBe(1);
    });

    it('reduces commerce efficiency and migration pressure under sustained military casualties', () => {
      const model = new HouseholdWorkforceModel();
      const baseline = model.calculate({
        population: 24,
        maxPopulation: 40,
        militaryPersonnel: 6,
        happiness: 70,
        foodStock: 200,
        recentMilitaryCasualties: 0,
      });
      const battered = model.calculate({
        population: 24,
        maxPopulation: 40,
        militaryPersonnel: 6,
        happiness: 70,
        foodStock: 200,
        recentMilitaryCasualties: 8,
      });

      expect(battered.warExhaustion).toBeGreaterThan(0.4);
      expect(battered.commerceEfficiency).toBeLessThan(1);
      expect(battered.commerceEfficiency).toBeGreaterThanOrEqual(0.65);
      expect(battered.migrationPressure).toBeLessThan(baseline.migrationPressure);
    });
  });

  describe('Civilian raid panic commerce disruption', () => {
    it('ignores minor isolated scares below threshold and penalizes commerce during widespread panic/sheltering', () => {
      const model = new HouseholdWorkforceModel();
      const base = {
        population: 24,
        maxPopulation: 40,
        militaryPersonnel: 4,
        happiness: 75,
        foodStock: 200,
      };

      const minorScare = model.calculate({
        ...base,
        activeAmbientCivilians: 20,
        panickingCivilians: 2,
        shelteredCivilians: 0,
      });
      expect(minorScare.civilianPanicRatio).toBe(0.1);
      expect(minorScare.commerceEfficiency).toBe(1);

      const activeRaid = model.calculate({
        ...base,
        activeAmbientCivilians: 20,
        panickingCivilians: 6,
        shelteredCivilians: 10,
      });
      expect(activeRaid.panickingCivilians).toBe(6);
      expect(activeRaid.shelteredCivilians).toBe(10);
      expect(activeRaid.civilianPanicRatio).toBe(0.8);
      expect(activeRaid.commerceEfficiency).toBeLessThan(0.85);
      expect(activeRaid.commerceEfficiency).toBeGreaterThanOrEqual(0.65);
      expect(activeRaid.migrationPressure).toBeLessThan(minorScare.migrationPressure);

      const recovered = model.calculate({
        ...base,
        activeAmbientCivilians: 20,
        panickingCivilians: 0,
        shelteredCivilians: 0,
      });
      expect(recovered.civilianPanicRatio).toBe(0);
      expect(recovered.commerceEfficiency).toBe(1);
    });

    it('respects the 0.65 commerce floor even when raid panic stacks with war exhaustion', () => {
      const model = new HouseholdWorkforceModel();
      const severe = model.calculate({
        population: 24,
        maxPopulation: 40,
        militaryPersonnel: 12,
        happiness: 45,
        foodStock: 100,
        recentMilitaryCasualties: 12,
        activeAmbientCivilians: 12,
        panickingCivilians: 4,
        shelteredCivilians: 8,
      });

      expect(severe.civilianPanicRatio).toBe(1);
      expect(severe.commerceEfficiency).toBe(0.65);
    });
  });

  describe('Input resilience and prototype-key guards', () => {
    it('falls back safely on non-finite constructor config, inputs, and Object.prototype keys', () => {
      const model = new HouseholdWorkforceModel({
        householdSize: Number.NaN,
        workingAgeRatio: Number.POSITIVE_INFINITY,
      });

      const demands = model.deriveBuildingJobDemands([
        { type: 'toString' as never, owner: 0, active: true },
        { type: 'constructor' as never, owner: 0, active: true },
        { type: BuildingType.FARM, owner: 0, active: true },
      ]);
      expect(demands).toEqual({
        [Occupation.FARMER]: 1,
        [Occupation.LABORER]: 0,
        [Occupation.ARTISAN]: 0,
        [Occupation.MERCHANT]: 0,
        [Occupation.SPECIALIST]: 0,
      });

      const snap = model.calculate({
        population: Number.NaN,
        maxPopulation: Number.POSITIVE_INFINITY,
        militaryPersonnel: Number.NaN,
        happiness: Number.NaN,
        foodStock: Number.NaN,
        foodDemand: Number.NaN,
        currentAge: 'toString' as never,
        activeAmbientCivilians: Number.NaN,
        panickingCivilians: Number.POSITIVE_INFINITY,
        shelteredCivilians: Number.NaN,
      });
      expect(snap.households).toBe(0);
      expect(snap.workingAgePopulation).toBe(0);
      expect(snap.migrationPressure).toBeGreaterThanOrEqual(-1);
      expect(snap.migrationPressure).toBeLessThanOrEqual(1);
      expect(Number.isFinite(snap.commerceEfficiency)).toBe(true);
      expect(Number.isFinite(model.getGrowthMultiplier(snap))).toBe(true);
      expect(model.getGrowthMultiplier({ ...snap, migrationPressure: Number.NaN })).toBe(1.0);
      expect(model.getWorkforceAvailabilityRate({ ...snap, workingAgePopulation: Number.NaN })).toBe(0);

      const protoAgeSnap = model.calculate({
        population: 20,
        maxPopulation: 30,
        militaryPersonnel: 2,
        happiness: 70,
        foodStock: 100,
        currentAge: 'constructor' as never,
      });
      const occTotal = Object.values(protoAgeSnap.occupationDistribution).reduce((sum, n) => sum + n, 0);
      expect(occTotal).toBe(protoAgeSnap.employedWorkforce);
      expect(Number.isFinite(protoAgeSnap.migrationPressure)).toBe(true);
    });
  });
});
