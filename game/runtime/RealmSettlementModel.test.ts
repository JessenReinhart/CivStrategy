import { describe, expect, it } from 'vitest';

import { BuildingType } from '../../types';
import {
  detectRealmOverview,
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
});
