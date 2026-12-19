import { describe, expect, it } from 'vitest';

import { BuildingType } from '../../types';
import {
  detectEmergentDistricts,
  DISTRICT_CIVIC_DEFENSE_BONUS,
  DISTRICT_CRAFTSMEN_WOOD_CAP,
  DISTRICT_FARMLANDS_FOOD_CAP,
  DISTRICT_MARKET_GOLD_CAP,
  DISTRICT_MILITARY_DEFENSE_BONUS,
  DISTRICT_MILITARY_TRAINING_CAP,
  DISTRICT_URBAN_DEFENSE_BONUS,
  evaluateDistrictBonuses,
  evaluateDistrictCombatModifiers,
  findDistrictAt,
  getDistrictArchetypeEffectLabel,
  getDistrictTacticalLabel,
  NEUTRAL_DISTRICT_COMBAT_MODIFIERS,
  type DistrictArchetype,
  type DistrictBuildingInput,
  type EmergentDistrict,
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

describe('evaluateDistrictBonuses (Living City Phase 6 #517)', () => {
  function makeDistrict(
    id: string,
    archetype: DistrictArchetype,
    status: EmergentDistrict['status'],
  ): EmergentDistrict {
    return {
      id,
      archetype,
      defaultName: id,
      name: id,
      isCustomNamed: false,
      centroid: { x: 400, y: 400 },
      radius: 140,
      buildingCount: 3,
      avgHpRatio: status === 'damaged' ? 0.6 : 1,
      prosperity: status === 'thriving' ? 85 : status === 'stable' ? 70 : 40,
      status,
    };
  }

  it('rewards every thriving district archetype and pauses bonuses on stable, damaged, or raided districts', () => {
    const summary = evaluateDistrictBonuses([
      makeDistrict('d1', 'market', 'thriving'),
      makeDistrict('d2', 'farmlands', 'thriving'),
      makeDistrict('d3', 'craftsmen', 'thriving'),
      makeDistrict('d4', 'civic', 'thriving'),
      makeDistrict('d5', 'military', 'thriving'),
      makeDistrict('d6', 'market', 'under_attack'),
      makeDistrict('d7', 'farmlands', 'damaged'),
      makeDistrict('d8', 'craftsmen', 'stable'),
    ]);

    expect(summary.thrivingCount).toBe(5);
    expect(summary.disruptedCount).toBe(2);
    expect(summary.goldBonusPerTick).toBe(2);
    expect(summary.foodBonusPerTick).toBe(2);
    expect(summary.woodBonusPerTick).toBe(2);
    expect(summary.happinessBonus).toBe(1);
    expect(summary.trainingSpeedMultiplier).toBe(1.1);
  });

  it('enforces anti-inflation caps across many thriving districts', () => {
    const summary = evaluateDistrictBonuses([
      makeDistrict('m1', 'market', 'thriving'),
      makeDistrict('m2', 'market', 'thriving'),
      makeDistrict('m3', 'market', 'thriving'),
      makeDistrict('m4', 'market', 'thriving'),
      makeDistrict('f1', 'farmlands', 'thriving'),
      makeDistrict('f2', 'farmlands', 'thriving'),
      makeDistrict('f3', 'farmlands', 'thriving'),
      makeDistrict('f4', 'farmlands', 'thriving'),
      makeDistrict('c1', 'craftsmen', 'thriving'),
      makeDistrict('c2', 'craftsmen', 'thriving'),
      makeDistrict('c3', 'craftsmen', 'thriving'),
      makeDistrict('c4', 'craftsmen', 'thriving'),
      makeDistrict('v1', 'civic', 'thriving'),
      makeDistrict('v2', 'residential', 'thriving'),
      makeDistrict('v3', 'civic', 'thriving'),
      makeDistrict('q1', 'military', 'thriving'),
      makeDistrict('q2', 'military', 'thriving'),
      makeDistrict('q3', 'military', 'thriving'),
    ]);

    expect(summary.goldBonusPerTick).toBe(DISTRICT_MARKET_GOLD_CAP);
    expect(summary.foodBonusPerTick).toBe(DISTRICT_FARMLANDS_FOOD_CAP);
    expect(summary.woodBonusPerTick).toBe(DISTRICT_CRAFTSMEN_WOOD_CAP);
    expect(summary.happinessBonus).toBe(2);
    expect(summary.trainingSpeedMultiplier).toBe(DISTRICT_MILITARY_TRAINING_CAP);
  });

  it('returns readable effect labels for every district archetype', () => {
    const archetypes: DistrictArchetype[] = [
      'market', 'farmlands', 'craftsmen', 'civic', 'residential', 'military',
    ];
    for (const archetype of archetypes) {
      expect(getDistrictArchetypeEffectLabel(archetype).length).toBeGreaterThan(0);
      expect(getDistrictTacticalLabel(archetype).length).toBeGreaterThan(0);
    }
  });
});

describe('evaluateDistrictCombatModifiers (EPIC #116 Core Rule 6)', () => {
  const makeTestDistrict = (
    id: string,
    archetype: DistrictArchetype,
    overrides: Partial<EmergentDistrict> = {},
  ): EmergentDistrict => ({
    id,
    archetype,
    defaultName: id,
    name: id,
    isCustomNamed: false,
    centroid: { x: 400, y: 400 },
    radius: 160,
    buildingCount: 3,
    avgHpRatio: 1.0,
    prosperity: 85,
    status: 'thriving',
    ...overrides,
  });

  it('grants fortified garrison defense & attack rally in intact Military Quarter even while under_attack', () => {
    const districts = [makeTestDistrict('mil_1', 'military', { status: 'under_attack', avgHpRatio: 0.8 })];
    const mods = evaluateDistrictCombatModifiers(districts, 420, 410, 0);

    expect(mods.archetype).toBe('military');
    expect(mods.defenseBonus).toBe(DISTRICT_MILITARY_DEFENSE_BONUS);
    expect(mods.label).toBe(getDistrictTacticalLabel('military'));
  });

  it('grants Civic Rally defense in intact Civic Quarter and Urban Cover in other intact districts', () => {
    const civic = [makeTestDistrict('civ_1', 'civic', { status: 'stable', avgHpRatio: 0.9 })];
    const civicMods = evaluateDistrictCombatModifiers(civic, 400, 400, 0);
    expect(civicMods.defenseBonus).toBe(DISTRICT_CIVIC_DEFENSE_BONUS);

    const market = [makeTestDistrict('mkt_1', 'market', { status: 'thriving', avgHpRatio: 1.0 })];
    const marketMods = evaluateDistrictCombatModifiers(market, 400, 400, 0);
    expect(marketMods.defenseBonus).toBe(DISTRICT_URBAN_DEFENSE_BONUS);
  });

  it('returns the neutral singleton when damaged below 75% HP, outside districts, or for non-player owners', () => {
    const damaged = [makeTestDistrict('mil_dmg', 'military', { status: 'under_attack', avgHpRatio: 0.74 })];
    expect(evaluateDistrictCombatModifiers(damaged, 400, 400, 0)).toBe(NEUTRAL_DISTRICT_COMBAT_MODIFIERS);

    const intact = [makeTestDistrict('mil_ok', 'military', { status: 'thriving', avgHpRatio: 1.0 })];
    expect(evaluateDistrictCombatModifiers(intact, 400, 400, 1)).toBe(NEUTRAL_DISTRICT_COMBAT_MODIFIERS);
    expect(evaluateDistrictCombatModifiers(intact, 2000, 2000, 0)).toBe(NEUTRAL_DISTRICT_COMBAT_MODIFIERS);
    expect(evaluateDistrictCombatModifiers([], 400, 400, 0)).toBe(NEUTRAL_DISTRICT_COMBAT_MODIFIERS);
  });

  it('guards non-finite building/enemy coordinates, hp, options, and findDistrictAt queries without NaN propagation', () => {
    const districts = detectEmergentDistricts(
      [
        { type: BuildingType.TOWN_CENTER, x: 400, y: 400, owner: 0, hp: Number.NaN, maxHp: 500 },
        { type: BuildingType.HOUSE, x: 480, y: 420, owner: 0, hp: 100, maxHp: Number.POSITIVE_INFINITY },
        { type: BuildingType.MARKET, x: Number.NaN, y: 400, owner: 0, hp: 100, maxHp: 100 },
      ],
      [
        { x: Number.NaN, y: 400, owner: 1, hp: 100 },
        { x: 410, y: 410, owner: 1, hp: Number.NaN },
      ],
      {
        clusterRadius: Number.NaN,
        minBuildings: Number.NaN,
        threatRadius: -50,
        compassThreshold: Number.NaN,
      },
    );

    expect(districts).toHaveLength(1);
    expect(Number.isFinite(districts[0].centroid.x)).toBe(true);
    expect(Number.isFinite(districts[0].centroid.y)).toBe(true);
    expect(Number.isFinite(districts[0].avgHpRatio)).toBe(true);
    expect(Number.isFinite(districts[0].prosperity)).toBe(true);
    expect(districts[0].status).not.toBe('under_attack');

    expect(findDistrictAt(districts, Number.NaN, 400)).toBeNull();
    expect(findDistrictAt(districts, 440, 410, Number.NaN)?.id).toBe(districts[0].id);
  });
});
