import { describe, expect, it } from 'vitest';
import { Age, Occupation } from '../../types';
import { HouseholdWorkforceModel } from './HouseholdWorkforceModel';

const OCCUPATIONS = Object.values(Occupation);

describe('HouseholdWorkforceModel normative occupation distribution sum', () => {
  it('never allocates more workers than the employed workforce for any age', () => {
    const model = new HouseholdWorkforceModel();
    for (const currentAge of [Age.VILLAGE, Age.TOWN, Age.CITY_STATE]) {
      for (let employedCivilians = 0; employedCivilians <= 40; employedCivilians++) {
        const stats = model.calculate({
          population: 100,
          maxPopulation: 200,
          militaryPersonnel: 0,
          happiness: 60,
          foodStock: 500,
          employedCivilians,
          currentAge,
        });

        expect(stats.employedWorkforce).toBe(employedCivilians);
        const total = OCCUPATIONS.reduce(
          (sum, occ) => sum + stats.occupationDistribution[occ],
          0,
        );
        expect(total, `${currentAge} employed=${employedCivilians}`).toBe(employedCivilians);
        for (const occ of OCCUPATIONS) {
          expect(stats.occupationDistribution[occ]).toBeGreaterThanOrEqual(0);
        }
      }
    }
  });
});
