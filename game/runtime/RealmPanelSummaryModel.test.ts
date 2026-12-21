import { describe, expect, it } from 'vitest';

import type { DistrictBonusSummary, EmergentDistrict } from './EmergentDistrictModel';
import type {
  InterSettlementRoute,
  RealmOverview,
  RealmSatelliteBonuses,
  RealmSettlement,
} from './RealmSettlementModel';
import {
  buildCombinedRealmYieldSummary,
  getRegionalCargoLabel,
  buildConvoyLogisticsSummary,
  resolveRealmAlertBadge,
  resolveRouteFocusTarget,
  resolveRouteSecurityStatus,
  resolveRouteMidpoint,
  sortDistrictsByUrgency,
  sortRegionalRoutesByUrgency,
  sortSettlementsByUrgency,
} from './RealmPanelSummaryModel';

function makeDistrict(
  id: string,
  status: EmergentDistrict['status'],
): EmergentDistrict {
  return {
    id,
    archetype: 'civic',
    defaultName: id,
    name: id,
    isCustomNamed: false,
    centroid: { x: 400, y: 400 },
    radius: 140,
    buildingCount: 3,
    avgHpRatio: status === 'damaged' ? 0.6 : 1,
    prosperity: status === 'thriving' ? 88 : 55,
    status,
  };
}

function makeSettlement(
  id: string,
  role: RealmSettlement['role'],
  status: RealmSettlement['status'],
): RealmSettlement {
  return {
    id,
    owner: 0,
    role,
    name: id,
    centroid: { x: 400, y: 400 },
    anchor: { x: 400, y: 400 },
    radius: 160,
    buildingCount: 3,
    militaryGarrison: role === 'fort' ? 2 : 0,
    status,
  };
}

function makeRoute(id: string, disrupted: boolean): InterSettlementRoute {
  return {
    id,
    owner: 0,
    fromSettlementId: 'sat-1',
    toSettlementId: 'cap',
    fromName: 'North Farms',
    toName: 'Capital',
    cargo: 'food',
    fromX: 200,
    fromY: 100,
    toX: 800,
    toY: 500,
    distance: 721,
    disrupted,
  };
}

describe('RealmPanelSummaryModel (Living City Phase 6 #629)', () => {
  it('aggregates district and satellite yields into compact HUD chips and tracks disrupted bonuses', () => {
    const districtBonuses: DistrictBonusSummary = {
      thrivingCount: 2,
      disruptedCount: 1,
      foodBonusPerTick: 2,
      woodBonusPerTick: 2,
      goldBonusPerTick: 0,
      happinessBonus: 1,
      trainingSpeedMultiplier: 1.1,
    };
    const realmBonuses: RealmSatelliteBonuses = {
      activeSatelliteCount: 2,
      disruptedSatelliteCount: 1,
      foodBonusPerTick: 2,
      woodBonusPerTick: 1,
      goldBonusPerTick: 2,
      happinessBonus: 1,
      trainingSpeedMultiplier: 1.1,
      suppliedFortCount: 1,
    };

    const summary = buildCombinedRealmYieldSummary(districtBonuses, realmBonuses);

    expect(summary.foodPerTick).toBe(4);
    expect(summary.woodPerTick).toBe(3);
    expect(summary.goldPerTick).toBe(2);
    expect(summary.happinessBonus).toBe(2);
    // EconomySystem adds each source's bonus (+10% district, +10% forts) -> +20% Training
    expect(summary.trainingSpeedBonusPct).toBe(20);
    expect(summary.suppliedFortCount).toBe(1);
    expect(summary.disruptedCount).toBe(2);
    expect(summary.hasAnySignal).toBe(true);
    expect(summary.chips.map((c) => c.label)).toEqual([
      '+4 Food/s',
      '+3 Wood/s',
      '+2 Gold/s',
      '+2 Happiness',
      '+20% Training',
      '1 Fort',
    ]);
  });

  it('adds district and fort training bonuses like EconomySystem instead of multiplying them', () => {
    const summary = buildCombinedRealmYieldSummary(
      {
        thrivingCount: 1,
        disruptedCount: 0,
        foodBonusPerTick: 0,
        woodBonusPerTick: 0,
        goldBonusPerTick: 0,
        happinessBonus: 0,
        trainingSpeedMultiplier: 1.15,
      },
      {
        activeSatelliteCount: 1,
        disruptedSatelliteCount: 0,
        foodBonusPerTick: 0,
        woodBonusPerTick: 0,
        goldBonusPerTick: 0,
        happinessBonus: 0,
        trainingSpeedMultiplier: 1.2,
        suppliedFortCount: 1,
      },
    );

    // +15% Military Quarter and +20% supplied Fort stack to +35% speed, not 1.15 * 1.2 = +38%.
    expect(summary.trainingSpeedBonusPct).toBe(35);
    expect(summary.chips.map((c) => c.label)).toContain('+35% Training');
  });

  it('ignores a missing training multiplier and never reports a negative bonus', () => {
    const summary = buildCombinedRealmYieldSummary(
      {
        thrivingCount: 1,
        disruptedCount: 0,
        foodBonusPerTick: 0,
        woodBonusPerTick: 0,
        goldBonusPerTick: 0,
        happinessBonus: 0,
        trainingSpeedMultiplier: 1.3,
      },
      undefined,
    );

    expect(summary.trainingSpeedBonusPct).toBe(30);
  });

  it('reports hasAnySignal=false when no active or disrupted bonuses exist', () => {
    const summary = buildCombinedRealmYieldSummary(undefined, undefined);
    expect(summary.hasAnySignal).toBe(false);
    expect(summary.chips).toEqual([]);
  });

  it('sorts districts by urgency (under_attack -> damaged -> thriving -> stable) without mutating input', () => {
    const input = [
      makeDistrict('stable-1', 'stable'),
      makeDistrict('thriving-1', 'thriving'),
      makeDistrict('damaged-1', 'damaged'),
      makeDistrict('attack-1', 'under_attack'),
      makeDistrict('stable-2', 'stable'),
    ];
    const sorted = sortDistrictsByUrgency(input);

    expect(sorted.map((d) => d.id)).toEqual([
      'attack-1',
      'damaged-1',
      'thriving-1',
      'stable-1',
      'stable-2',
    ]);
    // Input array untouched
    expect(input[0].id).toBe('stable-1');
  });

  it('anchors Capital above non-attacked satellites while surfacing attacked or raided satellites first', () => {
    const settlements = [
      makeSettlement('iso-1', 'satellite_village', 'isolated'),
      makeSettlement('cap', 'capital', 'connected'),
      makeSettlement('raided-1', 'farming_settlement', 'raided'),
      makeSettlement('conn-1', 'mining_settlement', 'connected'),
      makeSettlement('attacked-fort', 'fort', 'under_attack'),
    ];
    const sorted = sortSettlementsByUrgency(settlements);

    expect(sorted.map((s) => s.id)).toEqual([
      'attacked-fort',
      'cap',
      'raided-1',
      'conn-1',
      'iso-1',
    ]);
  });

  it('orders raided regional routes ahead of active ones and computes midpoint coordinates', () => {
    const routes = [
      makeRoute('r-active-1', false),
      makeRoute('r-raided-1', true),
      makeRoute('r-active-2', false),
      makeRoute('r-raided-2', true),
    ];

    const sorted = sortRegionalRoutesByUrgency(routes);
    expect(sorted.map((r) => r.id)).toEqual([
      'r-raided-1',
      'r-raided-2',
      'r-active-1',
      'r-active-2',
    ]);

    expect(resolveRouteMidpoint(routes[0])).toEqual({ x: 500, y: 300 });
    expect(getRegionalCargoLabel('food')).toBe('Food');
    expect(getRegionalCargoLabel('military')).toBe('Military');
  });

  it('resolves collapsed HUD alert badges distinguishing direct raids from supply route raids', () => {
    const calmRealm: RealmOverview = {
      settlements: [makeSettlement('cap', 'capital', 'connected')],
      regionalRoutes: [],
      satelliteCount: 0,
      connectedSatellites: 0,
      raidedRoutes: 0,
    };
    expect(resolveRealmAlertBadge([makeDistrict('d1', 'thriving')], calmRealm).kind).toBe('none');

    const routeRaidedRealm: RealmOverview = {
      ...calmRealm,
      raidedRoutes: 2,
    };
    const routeAlert = resolveRealmAlertBadge([makeDistrict('d1', 'thriving')], routeRaidedRealm);
    expect(routeAlert.kind).toBe('route_raid');
    expect(routeAlert.label).toBe('2 ROUTE');

    const directRaidRealm: RealmOverview = {
      settlements: [
        makeSettlement('cap', 'capital', 'connected'),
        makeSettlement('fort', 'fort', 'under_attack'),
      ],
      regionalRoutes: [],
      satelliteCount: 1,
      connectedSatellites: 0,
      raidedRoutes: 1,
    };
    const raidAlert = resolveRealmAlertBadge([makeDistrict('d1', 'under_attack')], directRaidRealm);
    expect(raidAlert.kind).toBe('raid');
    expect(raidAlert.label).toBe('2 RAID');
    expect(raidAlert.title).toContain('1 raided supply route');
  });

  it('classifies route security, resolves ambush focus targets, summarizes convoy escorts, and raises ambush alert badges', () => {
    const route = makeRoute('r_farm', false);
    const raidedRoute = makeRoute('r_mine', true);
    const security = {
      activeConvoys: 3,
      escortedConvoys: 2,
      escortedRouteIds: ['r_farm'],
      activeAmbushes: [
        { routeId: 'r_mine', x: 777, y: 555, isRegional: true, remainingMs: 4000 },
      ],
    };

    expect(resolveRouteSecurityStatus(route, security)).toBe('escorted');
    expect(resolveRouteSecurityStatus(raidedRoute, security)).toBe('ambushed');
    expect(resolveRouteSecurityStatus(makeRoute('r_plain', false), security)).toBe('unescorted');

    expect(resolveRouteFocusTarget(raidedRoute, security)).toEqual({ x: 777, y: 555, isAmbush: true });
    expect(resolveRouteFocusTarget(route, security)).toEqual({ x: 500, y: 300, isAmbush: false });

    const ambushSummary = buildConvoyLogisticsSummary(security);
    expect(ambushSummary?.tone).toBe('danger');
    expect(ambushSummary?.label).toBe('1 Ambush');

    const escortedSummary = buildConvoyLogisticsSummary({
      ...security,
      activeAmbushes: [],
    });
    expect(escortedSummary?.tone).toBe('escorted');
    expect(escortedSummary?.label).toBe('2/3 Escorted');

    const calmRealm: RealmOverview = {
      settlements: [makeSettlement('cap', 'capital', 'connected')],
      regionalRoutes: [],
      satelliteCount: 0,
      connectedSatellites: 0,
      raidedRoutes: 0,
    };
    const ambushBadge = resolveRealmAlertBadge([makeDistrict('d1', 'thriving')], calmRealm, security);
    expect(ambushBadge.kind).toBe('route_raid');
    expect(ambushBadge.label).toBe('1 AMBUSH');
  });

  it('guards non-finite yield bonuses, route midpoints, ambush coordinates, convoy counts, and raided routes', () => {
    const summary = buildCombinedRealmYieldSummary(
      {
        thrivingCount: Number.NaN,
        disruptedCount: Number.NaN,
        foodBonusPerTick: Number.NaN,
        woodBonusPerTick: Number.POSITIVE_INFINITY,
        goldBonusPerTick: -4,
        happinessBonus: Number.NaN,
        trainingSpeedMultiplier: Number.NaN,
      },
      {
        activeSatelliteCount: 1,
        disruptedSatelliteCount: 0,
        foodBonusPerTick: 2,
        woodBonusPerTick: 0,
        goldBonusPerTick: 0,
        happinessBonus: 0,
        trainingSpeedMultiplier: 1.15,
        suppliedFortCount: Number.NaN,
      },
    );

    expect(summary.foodPerTick).toBe(2);
    expect(summary.woodPerTick).toBe(0);
    expect(summary.goldPerTick).toBe(0);
    expect(summary.trainingSpeedBonusPct).toBe(15);
    expect(summary.suppliedFortCount).toBe(0);
    expect(summary.chips.map((c) => c.label)).toEqual(['+2 Food/s', '+15% Training']);

    // Non-finite midpoint axis falls back to the finite endpoint or 0
    expect(
      resolveRouteMidpoint({ fromX: Number.NaN, fromY: 120, toX: 800, toY: Number.POSITIVE_INFINITY }),
    ).toEqual({ x: 800, y: 120 });
    expect(
      resolveRouteMidpoint({ fromX: Number.NaN, fromY: Number.NaN, toX: Number.NaN, toY: Number.NaN }),
    ).toEqual({ x: 0, y: 0 });

    // Non-finite ambush coordinates fall back cleanly to route midpoint
    const route = makeRoute('r-1', true);
    expect(
      resolveRouteFocusTarget(route, {
        activeConvoys: 1,
        escortedConvoys: 0,
        escortedRouteIds: [],
        activeAmbushes: [{ routeId: 'r-1', x: Number.NaN, y: 200, isRegional: true, remainingMs: 5000 }],
      }),
    ).toEqual({ x: 500, y: 300, isAmbush: false });

    // Non-finite convoy counts return null cleanly rather than emitting NaN pills
    expect(
      buildConvoyLogisticsSummary({
        activeConvoys: Number.NaN,
        escortedConvoys: Number.NaN,
        escortedRouteIds: [],
        activeAmbushes: [],
      }),
    ).toBeNull();

    // Non-finite raidedRoutes does not produce a NaN ROUTE alert badge
    const badge = resolveRealmAlertBadge([], {
      settlements: [],
      regionalRoutes: [],
      satelliteCount: 0,
      connectedSatellites: 0,
      raidedRoutes: Number.NaN,
    });
    expect(badge.kind).toBe('none');
  });
});
