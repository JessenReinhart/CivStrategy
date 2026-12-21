import { describe, expect, it } from 'vitest';
import { Age, BuildingType, UnitType } from '../../types';
import {
  buildCityStressPlan,
  CITY_STRESS_DEFAULT_SEED,
} from './CityStressScenarioModel';

describe('CityStressScenarioModel', () => {
  it('produces identical deterministic plans for the same seed and density', () => {
    const a = buildCityStressPlan({ centerX: 1600, centerY: 1600, density: 'high', enableEnemies: true });
    const b = buildCityStressPlan({ centerX: 1600, centerY: 1600, density: 'high', enableEnemies: true });

    expect(a.seed).toBe(CITY_STRESS_DEFAULT_SEED);
    expect(a).toEqual(b);
  });

  it('scales building count, population, and villagers monotonically across low, medium, and high density', () => {
    const low = buildCityStressPlan({ centerX: 1600, centerY: 1600, density: 'low' });
    const med = buildCityStressPlan({ centerX: 1600, centerY: 1600, density: 'medium' });
    const high = buildCityStressPlan({ centerX: 1600, centerY: 1600, density: 'high' });

    expect(low.buildings.length).toBeLessThan(med.buildings.length);
    expect(med.buildings.length).toBeLessThan(high.buildings.length);
    expect(low.statisticalPopulation).toBeLessThan(med.statisticalPopulation);
    expect(med.statisticalPopulation).toBeLessThan(high.statisticalPopulation);
    expect(low.villagers.length).toBeLessThan(med.villagers.length);
    expect(med.villagers.length).toBeLessThan(high.villagers.length);
  });

  it('populates all five Living City urban quarters and pre-warmed road spokes in Town age', () => {
    const plan = buildCityStressPlan({ centerX: 1600, centerY: 1600, density: 'high' });

    expect(plan.targetAge).toBe(Age.TOWN);
    const zones = new Set(plan.buildings.map((b) => b.zone));
    expect(zones).toEqual(new Set(['civic', 'market', 'residential', 'military', 'rural']));

    const types = new Set(plan.buildings.map((b) => b.type));
    expect(types.has(BuildingType.HOUSE)).toBe(true);
    expect(types.has(BuildingType.MARKET)).toBe(true);
    expect(types.has(BuildingType.BARRACKS)).toBe(true);
    expect(types.has(BuildingType.FARM)).toBe(true);
    expect(types.has(BuildingType.LUMBER_CAMP)).toBe(true);
    expect(types.has(BuildingType.HUNTERS_LODGE)).toBe(true);
    expect(types.has(BuildingType.TAVERN)).toBe(true);
    expect(types.has(BuildingType.BONFIRE)).toBe(true);

    expect(plan.roadSpokes.length).toBeGreaterThanOrEqual(6);
    expect(plan.roadSpokes.every((s) => s.heat > 0)).toBe(true);
  });

  it('enforces layered population scale (heavyweight villagers strictly far below statistical population)', () => {
    for (const density of ['low', 'medium', 'high'] as const) {
      const plan = buildCityStressPlan({ centerX: 1600, centerY: 1600, density });
      expect(plan.villagers.length).toBeLessThanOrEqual(plan.statisticalPopulation * 0.25);
      expect(plan.statisticalPopulation).toBeLessThan(plan.maxPopulation);
    }
  });

  it('omits combat units in peaceful city stress mode and spawns balanced siege armies when enableEnemies is true', () => {
    const peaceful = buildCityStressPlan({ centerX: 1600, centerY: 1600, density: 'high', enableEnemies: false });
    expect(peaceful.combatUnits).toHaveLength(0);

    const siege = buildCityStressPlan({
      centerX: 1600,
      centerY: 1600,
      density: 'high',
      enableEnemies: true,
      combatUnitCount: 140,
    });
    expect(siege.combatUnits).toHaveLength(140);

    const defenders = siege.combatUnits.filter((u) => u.owner === 0);
    const attackers = siege.combatUnits.filter((u) => u.owner === 1);
    expect(defenders).toHaveLength(70);
    expect(attackers).toHaveLength(70);

    // Attackers spawn outside the eastern perimeter and rally inward toward the city
    const avgDefX = defenders.reduce((sum, u) => sum + u.x, 0) / defenders.length;
    const avgAtkX = attackers.reduce((sum, u) => sum + u.x, 0) / attackers.length;
    expect(avgAtkX).toBeGreaterThan(avgDefX);
    expect(attackers.every((u) => u.rallyX < u.x)).toBe(true);

    // Mixed unit roster for realistic liquid combat clashes
    const attackerTypes = new Set(attackers.map((u) => u.unitType));
    expect(attackerTypes.has(UnitType.CAVALRY)).toBe(true);
    expect(attackerTypes.has(UnitType.LEGION)).toBe(true);
    expect(attackerTypes.has(UnitType.PIKESMAN)).toBe(true);
  });

  it('guards non-finite center coordinates and unknown density strings safely', () => {
    const plan = buildCityStressPlan({
      centerX: Number.NaN,
      centerY: Number.POSITIVE_INFINITY,
      density: 'ultra' as never,
      enableEnemies: true,
      combatUnitCount: 24,
    });
    expect(plan.density).toBe('high');
    expect(plan.buildings.every((b) => Number.isFinite(b.x) && Number.isFinite(b.y))).toBe(true);
    expect(plan.villagers.every((v) => Number.isFinite(v.x) && Number.isFinite(v.y))).toBe(true);
    expect(plan.roadSpokes.every((s) => Number.isFinite(s.fromX) && Number.isFinite(s.toY))).toBe(true);
    expect(plan.combatUnits.every((u) => Number.isFinite(u.x) && Number.isFinite(u.rallyY))).toBe(true);
  });
});
