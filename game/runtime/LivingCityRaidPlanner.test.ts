import { describe, expect, it } from 'vitest';
import { Season, UnitType } from '../../types';
import {
  computeRaidCooldownMs,
  planLivingCityRaid,
  selectRaidSquad,
  type LivingCityRaidInputs,
  type RaidUnitCandidate,
} from './LivingCityRaidPlanner';

function makeCandidate(
  index: number,
  unitType: UnitType,
  isIdle = true,
): RaidUnitCandidate {
  return { index, unitType, x: 2000, y: 2000, isIdle };
}

function makeBaseInputs(overrides: Partial<LivingCityRaidInputs> = {}): LivingCityRaidInputs {
  return {
    personality: 'balanced',
    season: Season.SPRING,
    peacefulMode: false,
    gameTime: 180_000,
    treatyLength: 60_000,
    baseUnderThreat: false,
    aiBase: { x: 2400, y: 2400 },
    playerCapital: { x: 600, y: 600 },
    totalMilitaryCount: 7,
    idleMilitaryCandidates: [
      makeCandidate(0, UnitType.PIKESMAN),
      makeCandidate(1, UnitType.ARCHER),
      makeCandidate(2, UnitType.CAVALRY),
      makeCandidate(3, UnitType.RAM),
      makeCandidate(4, UnitType.CHARIOT),
      makeCandidate(5, UnitType.HOPLITE),
    ],
    activeConvoys: [],
    settlements: [],
    districts: [],
    ...overrides,
  };
}

describe('LivingCityRaidPlanner', () => {
  it('selects fastest skirmish units first, excludes RAMs, and protects home garrison reserve', () => {
    const candidates = [
      makeCandidate(0, UnitType.RAM),
      makeCandidate(1, UnitType.PIKESMAN),
      makeCandidate(2, UnitType.ARCHER),
      makeCandidate(3, UnitType.CAVALRY),
      makeCandidate(4, UnitType.CHARIOT),
      makeCandidate(5, UnitType.CAVALRY, false), // busy
    ];

    expect(selectRaidSquad(candidates, 6, 'balanced')).toEqual([3, 4, 2]);
    expect(selectRaidSquad(candidates, 4, 'balanced')).toEqual([]);
    expect(selectRaidSquad(candidates, 5, 'defender')).toEqual([]);
    expect(selectRaidSquad(candidates, 6, 'aggressor')).toEqual([3, 4, 2, 1]);
    expect(selectRaidSquad(candidates, Number.NaN, 'balanced')).toEqual([]);
    expect(selectRaidSquad(candidates, Number.POSITIVE_INFINITY, 'balanced')).toEqual([]);
  });

  it('aborts raids during peaceful mode, active treaty, non-finite clock/base, or when AI base is under threat', () => {
    const convoy = [{ routeId: 'r1', owner: 0, cargo: 'goods' as const, x: 1500, y: 1500 }];

    expect(planLivingCityRaid(makeBaseInputs({ peacefulMode: true, activeConvoys: convoy }))).toBeNull();
    expect(planLivingCityRaid(makeBaseInputs({ gameTime: 30_000, treatyLength: 60_000, activeConvoys: convoy }))).toBeNull();
    expect(planLivingCityRaid(makeBaseInputs({ gameTime: Number.NaN, treatyLength: 60_000, activeConvoys: convoy }))).toBeNull();
    expect(planLivingCityRaid(makeBaseInputs({ gameTime: 180_000, treatyLength: Number.NaN, activeConvoys: convoy }))).toBeNull();
    expect(planLivingCityRaid(makeBaseInputs({ aiBase: { x: Number.NaN, y: 2400 }, activeConvoys: convoy }))).toBeNull();
    expect(planLivingCityRaid(makeBaseInputs({ baseUnderThreat: true, activeConvoys: convoy }))).toBeNull();
  });

  it('targets exposed player logistics convoys and ignores AI-owned or non-finite convoys', () => {
    const plan = planLivingCityRaid(
      makeBaseInputs({
        activeConvoys: [
          { routeId: 'bad-convoy', owner: 0, cargo: 'goods', x: Number.NaN, y: 1500 },
          { routeId: 'ai-convoy', owner: 1, cargo: 'goods', x: 2300, y: 2300 },
          { routeId: 'player-wood', owner: 0, cargo: 'wood', x: 1500, y: 1500 },
          { routeId: 'player-goods', owner: 0, cargo: 'goods', x: 1550, y: 1550 },
        ],
      }),
    );

    expect(plan).not.toBeNull();
    expect(plan?.kind).toBe('convoy');
    expect(plan?.targetId).toBe('player-goods');
    expect(plan?.squadIndices).toEqual([2, 4, 1]);
  });

  it('prefers lightly garrisoned satellite settlements over fortified forts and ignores capital', () => {
    const plan = planLivingCityRaid(
      makeBaseInputs({
        settlements: [
          {
            id: 'cap-0',
            name: 'Capital',
            role: 'capital',
            status: 'connected',
            militaryGarrison: 0,
            buildingCount: 12,
            centroid: { x: 600, y: 600 },
          },
          {
            id: 'fort-1',
            name: 'Border Fort',
            role: 'fort',
            status: 'connected',
            militaryGarrison: 4,
            buildingCount: 4,
            centroid: { x: 1800, y: 1800 },
          },
          {
            id: 'sat-1',
            name: 'River Outpost',
            role: 'farming_settlement',
            status: 'isolated',
            militaryGarrison: Number.NaN,
            buildingCount: 3,
            centroid: { x: 1650, y: 1650 },
          },
        ],
      }),
    );

    expect(plan).not.toBeNull();
    expect(plan?.kind).toBe('satellite');
    expect(plan?.targetId).toBe('sat-1');
    expect(plan?.targetLabel).toBe('River Outpost');
    expect(Number.isFinite(plan?.score)).toBe(true);
  });

  it('targets exposed economic districts outside the capital core and skips civic/capital-core districts', () => {
    const plan = planLivingCityRaid(
      makeBaseInputs({
        districts: [
          {
            id: 'd-civic',
            name: 'Civic Forum',
            archetype: 'civic',
            status: 'thriving',
            buildingCount: 6,
            centroid: { x: 1700, y: 1700 },
          },
          {
            id: 'd-inner-farm',
            name: 'Inner Fields',
            archetype: 'farmlands',
            status: 'thriving',
            buildingCount: 5,
            centroid: { x: 680, y: 650 },
          },
          {
            id: 'd-outer-market',
            name: 'East Bazaar',
            archetype: 'market',
            status: 'thriving',
            buildingCount: 4,
            centroid: { x: 1450, y: 1400 },
          },
        ],
      }),
    );

    expect(plan).not.toBeNull();
    expect(plan?.kind).toBe('district');
    expect(plan?.targetId).toBe('d-outer-market');
    expect(plan?.targetLabel).toBe('East Bazaar');
  });

  it('breaks tied raid target scores deterministically by targetId', () => {
    const plan = planLivingCityRaid(
      makeBaseInputs({
        activeConvoys: [
          { routeId: 'convoy-b', owner: 0, cargo: 'goods', x: 1500, y: 1500 },
          { routeId: 'convoy-a', owner: 0, cargo: 'goods', x: 1500, y: 1500 },
        ],
      }),
    );
    expect(plan?.targetId).toBe('convoy-a');
  });

  it('scales raid cooldown by personality and season', () => {
    expect(computeRaidCooldownMs('aggressor', Season.AUTUMN)).toBeLessThan(
      computeRaidCooldownMs('aggressor', Season.SPRING),
    );
    expect(computeRaidCooldownMs('balanced', Season.WINTER)).toBeGreaterThan(
      computeRaidCooldownMs('balanced', Season.SPRING),
    );
    expect(computeRaidCooldownMs('defender', Season.SPRING)).toBeGreaterThan(
      computeRaidCooldownMs('aggressor', Season.SPRING),
    );
  });

  it('guards personality, unitType, and cargo lookups against Object.prototype keys', () => {
    const balancedCooldown = computeRaidCooldownMs('balanced', Season.SPRING);
    expect(computeRaidCooldownMs('toString' as never, Season.SPRING)).toBe(balancedCooldown);
    expect(computeRaidCooldownMs('constructor' as never, Season.SPRING)).toBe(balancedCooldown);

    const plan = planLivingCityRaid(
      makeBaseInputs({
        personality: 'toString' as never,
        idleMilitaryCandidates: [
          { index: 1, unitType: 'toString' as never, x: 2000, y: 2000, isIdle: true },
          { index: 2, unitType: UnitType.CAVALRY, x: 2000, y: 2000, isIdle: true },
          { index: 3, unitType: UnitType.ARCHER, x: 2000, y: 2000, isIdle: true },
        ],
        activeConvoys: [
          { routeId: 'convoy-proto', owner: 0, cargo: 'toString' as never, x: 1500, y: 1500 },
        ],
      }),
    );

    expect(plan).not.toBeNull();
    expect(plan?.kind).toBe('convoy');
    expect(plan?.squadIndices).toEqual([2, 3]);
    expect(Number.isFinite(plan?.score)).toBe(true);
    expect(plan?.cooldownMs).toBe(balancedCooldown);
  });
});
