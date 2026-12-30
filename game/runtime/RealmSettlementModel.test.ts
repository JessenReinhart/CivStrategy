import { describe, expect, it } from 'vitest';

import { BuildingType } from '../../types';
import {
  detectRealmOverview,
  evaluateRealmSatelliteBonuses,
  getSettlementRoleEffectLabel,
  getSuppliedFortTerritoryProjections,
  type RealmBuildingInput,
} from './RealmSettlementModel';

function bld(
  type: BuildingType,
  x: number,
  y: number,
  overrides: Partial<RealmBuildingInput> = {},
): RealmBuildingInput {
  return {
    type,
    x,
    y,
    owner: 0,
    active: true,
    hp: 100,
    maxHp: 100,
    ...overrides,
  };
}

describe('RealmSettlementModel (Living City Phase 7)', () => {
  it('classifies Capital plus detached farming, mining, fort, port, and village satellites with regional routes', () => {
    const buildings: RealmBuildingInput[] = [
      // Capital at center
      bld(BuildingType.TOWN_CENTER, 1500, 1500),
      bld(BuildingType.HOUSE, 1560, 1520),
      bld(BuildingType.MARKET, 1620, 1500),
      // Northern farming settlement (>560px away)
      bld(BuildingType.FARM, 1500, 700),
      bld(BuildingType.FARM, 1570, 720),
      bld(BuildingType.HUNTERS_LODGE, 1530, 660),
      // Eastern mining/timber outpost
      bld(BuildingType.LUMBER_CAMP, 2350, 1500),
      bld(BuildingType.LUMBER_CAMP, 2410, 1520),
      // Southern border fort (standalone Castle qualifies)
      bld(BuildingType.CASTLE, 1500, 2320),
      // Western coastal harbor port
      bld(BuildingType.MARKET, 650, 1500),
      bld(BuildingType.HOUSE, 710, 1520),
      // Enemy buildings ignored for player overview
      bld(BuildingType.TOWN_CENTER, 300, 300, { owner: 1 }),
    ];

    const overview = detectRealmOverview(buildings, [
      { x: 1510, y: 2310, owner: 0, hp: 100, isMilitary: true },
      { x: 1520, y: 2330, owner: 0, hp: 100, isMilitary: true },
    ], {
      isWaterAt: (x) => x < 500,
    });

    expect(overview.settlements).toHaveLength(5);
    expect(overview.satelliteCount).toBe(4);
    expect(overview.connectedSatellites).toBe(4);
    expect(overview.regionalRoutes).toHaveLength(4);

    const capital = overview.settlements[0];
    expect(capital.role).toBe('capital');
    expect(capital.name).toBe('Capital');

    const farming = overview.settlements.find((s) => s.role === 'farming_settlement');
    const mining = overview.settlements.find((s) => s.role === 'mining_settlement');
    const fort = overview.settlements.find((s) => s.role === 'fort');
    const port = overview.settlements.find((s) => s.role === 'port');

    expect(farming?.name).toBe('North Farming Settlement');
    expect(mining?.name).toBe('East Mining Outpost');
    expect(fort?.name).toBe('South Border Fort');
    expect(fort?.militaryGarrison).toBe(2);
    expect(port?.name).toBe('West Harbor Port');

    // Verify regional cargo directions: economic satellites ship to Capital, Capital supplies Fort.
    const fortRoute = overview.regionalRoutes.find((r) => r.cargo === 'military');
    expect(fortRoute?.fromSettlementId).toBe(capital.id);
    expect(fortRoute?.toSettlementId).toBe(fort?.id);

    const foodRoute = overview.regionalRoutes.find((r) => r.cargo === 'food');
    expect(foodRoute?.fromSettlementId).toBe(farming?.id);
    expect(foodRoute?.toSettlementId).toBe(capital.id);
  });

  it('tracks raided regional routes, isolated outposts, and under_attack status', () => {
    const buildings: RealmBuildingInput[] = [
      bld(BuildingType.TOWN_CENTER, 500, 500),
      bld(BuildingType.HOUSE, 560, 520),
      // Connected eastern satellite village
      bld(BuildingType.HOUSE, 1400, 500),
      bld(BuildingType.HOUSE, 1460, 510),
      // Too-far frontier fort (>2600px) -> isolated
      bld(BuildingType.CASTLE, 3800, 500),
    ];

    const baseline = detectRealmOverview(buildings);
    const villageRoute = baseline.regionalRoutes[0];
    expect(villageRoute).toBeDefined();

    const disrupted = detectRealmOverview(
      buildings,
      [{ x: 3820, y: 510, owner: 1, hp: 100, isMilitary: true }],
      { disruptedRouteIds: new Set([villageRoute.id]) },
    );

    const village = disrupted.settlements.find((s) => s.role === 'satellite_village');
    const fort = disrupted.settlements.find((s) => s.role === 'fort');

    expect(village?.status).toBe('raided');
    expect(disrupted.raidedRoutes).toBe(1);
    expect(disrupted.connectedSatellites).toBe(0);
    expect(fort?.status).toBe('under_attack');
  });

  it('evaluates bounded role-specific bonuses for connected satellites and suspends them when raided, attacked, or isolated', () => {
    const buildings: RealmBuildingInput[] = [
      bld(BuildingType.TOWN_CENTER, 1000, 1000),
      bld(BuildingType.HOUSE, 1060, 1020),
      // Farming settlement (+2 food)
      bld(BuildingType.FARM, 200, 1000),
      bld(BuildingType.FARM, 260, 1020),
      // Mining outpost (+1 wood, +1 gold)
      bld(BuildingType.LUMBER_CAMP, 1000, 200),
      // Coastal port (+2 gold)
      bld(BuildingType.MARKET, 1800, 1000),
      // Satellite village (+1 food, +1 happiness)
      bld(BuildingType.HOUSE, 1000, 1800),
      bld(BuildingType.HOUSE, 1060, 1820),
      // Garrisoned Border Fort (+10% training & frontier projection)
      bld(BuildingType.CASTLE, 1800, 1800),
      // Far isolated outpost (>2600px) -> must contribute 0
      bld(BuildingType.LUMBER_CAMP, 4200, 1000),
    ];

    const overview = detectRealmOverview(
      buildings,
      [{ x: 1810, y: 1810, owner: 0, hp: 100, isMilitary: true }],
      { isWaterAt: (x) => x >= 1950 },
    );

    const bonuses = evaluateRealmSatelliteBonuses(overview);
    expect(bonuses.activeSatelliteCount).toBe(5);
    expect(bonuses.disruptedSatelliteCount).toBe(0);
    expect(bonuses.foodBonusPerTick).toBe(3); // 2 farming + 1 village
    expect(bonuses.woodBonusPerTick).toBe(1); // 1 mining
    expect(bonuses.goldBonusPerTick).toBe(3); // 1 mining + 2 port
    expect(bonuses.happinessBonus).toBe(1); // 1 village
    expect(bonuses.trainingSpeedMultiplier).toBe(1.1); // 1 fort
    expect(bonuses.suppliedFortCount).toBe(1);

    const fortProjections = getSuppliedFortTerritoryProjections(overview);
    expect(fortProjections).toHaveLength(1);
    expect(fortProjections[0].radius).toBeGreaterThanOrEqual(380);

    // Disrupt the fort route and attack the port -> both immediately stop contributing
    const fortRoute = overview.regionalRoutes.find((r) => r.cargo === 'military');
    expect(fortRoute).toBeDefined();
    const disrupted = detectRealmOverview(
      buildings,
      [
        { x: 1810, y: 1810, owner: 0, hp: 100, isMilitary: true },
        { x: 1820, y: 1010, owner: 1, hp: 100, isMilitary: true },
      ],
      {
        isWaterAt: (x) => x >= 1950,
        disruptedRouteIds: new Set([fortRoute!.id]),
      },
    );

    const disruptedBonuses = evaluateRealmSatelliteBonuses(disrupted);
    expect(disruptedBonuses.activeSatelliteCount).toBe(3);
    expect(disruptedBonuses.disruptedSatelliteCount).toBe(2);
    expect(disruptedBonuses.goldBonusPerTick).toBe(1); // port suspended, mining remains
    expect(disruptedBonuses.trainingSpeedMultiplier).toBe(1.0); // fort suspended
    expect(disruptedBonuses.suppliedFortCount).toBe(0);
    expect(getSuppliedFortTerritoryProjections(disrupted)).toHaveLength(0);
    expect(getSettlementRoleEffectLabel('port')).toContain('Gold/s');
  });

  it('guards non-finite building/unit coordinates, hp, options, and fort projections without NaN propagation', () => {
    const overview = detectRealmOverview(
      [
        { type: BuildingType.TOWN_CENTER, x: 400, y: 400, owner: 0, hp: 500 },
        { type: BuildingType.HOUSE, x: 460, y: 420, owner: 0, hp: 100 },
        { type: BuildingType.CASTLE, x: Number.NaN, y: 400, owner: 0, hp: 300 },
        { type: BuildingType.CASTLE, x: 1400, y: 400, owner: 0, hp: 400 },
      ],
      [
        { x: Number.NaN, y: 400, owner: 1, hp: 100, isMilitary: true },
        { x: 1410, y: 410, owner: 1, hp: Number.NaN, isMilitary: true },
        { x: 1410, y: 410, owner: 0, hp: 100, isMilitary: true },
      ],
      {
        clusterRadius: Number.NaN,
        maxRouteDistance: -10,
        threatRadius: Number.NaN,
        coastalProbeRadius: 0,
      },
    );

    expect(overview.settlements).toHaveLength(2);
    for (const s of overview.settlements) {
      expect(Number.isFinite(s.centroid.x)).toBe(true);
      expect(Number.isFinite(s.centroid.y)).toBe(true);
      expect(s.status).not.toBe('under_attack');
    }

    const projections = getSuppliedFortTerritoryProjections({
      ...overview,
      settlements: [
        ...overview.settlements,
        {
          id: 'bad_fort',
          owner: 0,
          role: 'fort',
          name: 'Broken Fort',
          centroid: { x: 100, y: 100 },
          anchor: { x: Number.NaN, y: 100 },
          radius: Number.NaN,
          buildingCount: 1,
          militaryGarrison: 2,
          status: 'connected',
        },
      ],
    });
    expect(projections).toHaveLength(1);
    expect(Number.isFinite(projections[0].radius)).toBe(true);
  });

  it('keeps a satellite settlement id and its custom name when growth changes its role', () => {
    const capital = [
      bld(BuildingType.TOWN_CENTER, 500, 500),
      bld(BuildingType.HOUSE, 560, 520),
      bld(BuildingType.HOUSE, 620, 500),
      bld(BuildingType.HOUSE, 500, 560),
      bld(BuildingType.HOUSE, 440, 520),
    ];
    const village = [
      bld(BuildingType.TOWN_CENTER, 1500, 500),
      bld(BuildingType.HOUSE, 1560, 510),
    ];

    const before = detectRealmOverview([...capital, ...village]);
    const villageBefore = before.settlements.find((s) => s.role !== 'capital');
    expect(villageBefore?.role).toBe('satellite_village');
    expect(before.settlements[0].role).toBe('capital');

    const customName = 'New Troy';
    const named = detectRealmOverview([...capital, ...village], [], {
      previousSettlements: before.settlements,
      customSettlementNames: new Map([[villageBefore!.id, customName]]),
    });
    const villageNamed = named.settlements.find((s) => s.id === villageBefore!.id);
    expect(villageNamed?.name).toBe(customName);
    expect(villageNamed?.isCustomNamed).toBe(true);

    // The player adds a Barracks (military 2.5) and a Castle (military 3.5):
    // military 6.0 >= residential 4.0, so the satellite becomes a Border Fort.
    const grew = [...capital, ...village, bld(BuildingType.BARRACKS, 1530, 520), bld(BuildingType.CASTLE, 1530, 480)];
    const after = detectRealmOverview(grew, [], {
      previousSettlements: named.settlements,
      customSettlementNames: new Map([[villageBefore!.id, customName]]),
    });
    const villageAfter = after.settlements.find((s) => s.role !== 'capital');
    expect(villageAfter?.role).toBe('fort');
    expect(villageAfter?.id).toBe(villageBefore!.id);
    expect(villageAfter?.name).toBe(customName);
    expect(villageAfter?.isCustomNamed).toBe(true);
    expect(villageAfter?.defaultName?.endsWith('Border Fort')).toBe(true);
    expect(after.settlements[0].id).toBe(before.settlements[0].id);
  });
});
