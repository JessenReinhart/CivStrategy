import { describe, expect, it } from 'vitest';

import { BuildingType } from '../../types';
import {
  detectEmergentDistricts,
  findDistrictAt,
  type DistrictBuildingInput,
} from './EmergentDistrictModel';

function bld(
  type: BuildingType,
  x: number,
  y: number,
  overrides: Partial<DistrictBuildingInput> = {},
): DistrictBuildingInput {
  return {
    type,
    x,
    y,
    owner: 0,
    active: true,
    hp: 100,
    maxHp: 100,
    hasWorker: true,
    ...overrides,
  };
}

describe('EmergentDistrictModel (Living City Phase 6 #458)', () => {
  it('clusters nearby player buildings into functional districts and ignores enemy/inactive structures', () => {
    const buildings: DistrictBuildingInput[] = [
      // Central civic cluster
      bld(BuildingType.TOWN_CENTER, 500, 500),
      bld(BuildingType.HOUSE, 580, 520),
      bld(BuildingType.SMALL_PARK, 540, 560),
      // Northern farming cluster (>320px away from civic cluster)
      bld(BuildingType.FARM, 500, 100),
      bld(BuildingType.FARM, 580, 120),
      bld(BuildingType.HUNTERS_LODGE, 540, 80),
      // Eastern market cluster
      bld(BuildingType.MARKET, 1020, 500),
      bld(BuildingType.MARKET, 1100, 520),
      // Enemy & inactive buildings should be ignored
      bld(BuildingType.BARRACKS, 100, 100, { owner: 1 }),
      bld(BuildingType.BARRACKS, 140, 100, { owner: 1 }),
      bld(BuildingType.CASTLE, 1050, 510, { active: false }),
    ];

    const districts = detectEmergentDistricts(buildings);
    expect(districts).toHaveLength(3);

    const civic = districts.find((d) => d.archetype === 'civic');
    const farmlands = districts.find((d) => d.archetype === 'farmlands');
    const market = districts.find((d) => d.archetype === 'market');

    expect(civic?.name).toBe('Civic Quarter');
    expect(civic?.buildingCount).toBe(3);
    expect(civic?.status).toBe('thriving');

    expect(farmlands?.name).toBe('North Farmlands');
    expect(farmlands?.buildingCount).toBe(3);

    expect(market?.name).toBe('East Market District');
    expect(market?.buildingCount).toBe(2);
  });

  it('preserves stable district IDs and player custom names as clusters expand', () => {
    const initial = detectEmergentDistricts([
      bld(BuildingType.TOWN_CENTER, 500, 500),
      bld(BuildingType.HOUSE, 560, 520),
      bld(BuildingType.BARRACKS, 500, 950),
      bld(BuildingType.CASTLE, 560, 960),
    ]);

    const military = initial.find((d) => d.archetype === 'military')!;
    expect(military.name).toBe('South Military Quarter');

    const customNames = new Map<string, string>([[military.id, 'Iron Citadel']]);
    const expanded = detectEmergentDistricts(
      [
        bld(BuildingType.TOWN_CENTER, 500, 500),
        bld(BuildingType.HOUSE, 560, 520),
        bld(BuildingType.BARRACKS, 500, 950),
        bld(BuildingType.CASTLE, 560, 960),
        bld(BuildingType.BARRACKS, 610, 990),
      ],
      [],
      { previousDistricts: initial, customNames },
    );

    const renamedMilitary = expanded.find((d) => d.id === military.id);
    expect(renamedMilitary).toBeDefined();
    expect(renamedMilitary?.name).toBe('Iron Citadel');
    expect(renamedMilitary?.isCustomNamed).toBe(true);
    expect(renamedMilitary?.buildingCount).toBe(3);
  });

  it('transitions district status to damaged and under_attack with reduced prosperity', () => {
    const cluster = [
      bld(BuildingType.LUMBER_CAMP, 500, 500, { hp: 50, maxHp: 100 }),
      bld(BuildingType.LUMBER_CAMP, 560, 500, { hp: 60, maxHp: 100 }),
    ];

    const damaged = detectEmergentDistricts(cluster);
    expect(damaged).toHaveLength(1);
    expect(damaged[0].archetype).toBe('craftsmen');
    expect(damaged[0].status).toBe('damaged');
    expect(damaged[0].avgHpRatio).toBe(0.55);

    const underAttack = detectEmergentDistricts(cluster, [
      { x: 580, y: 520, owner: 1, active: true, hp: 80 },
    ]);
    expect(underAttack[0].status).toBe('under_attack');
    expect(underAttack[0].prosperity).toBeLessThan(damaged[0].prosperity);
  });

  it('resolves the covering district via findDistrictAt for combat notifications', () => {
    const districts = detectEmergentDistricts([
      bld(BuildingType.TOWN_CENTER, 500, 500),
      bld(BuildingType.HOUSE, 560, 520),
      bld(BuildingType.MARKET, 1100, 500),
      bld(BuildingType.MARKET, 1180, 520),
    ]);

    expect(findDistrictAt(districts, 1130, 510)?.name).toBe('East Market District');
    expect(findDistrictAt(districts, 520, 510)?.name).toBe('Civic Quarter');
    expect(findDistrictAt(districts, 2400, 2400)).toBeNull();
  });
});
