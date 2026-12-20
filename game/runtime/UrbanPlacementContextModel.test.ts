import { describe, expect, it } from 'vitest';
import { BuildingType } from '../../types';
import type { EmergentDistrict } from './EmergentDistrictModel';
import { SETTLEMENT_CLUSTER_RADIUS, type RealmSettlement } from './RealmSettlementModel';
import {
  evaluateUrbanPlacementContext,
  resolveBuildingArchetype,
} from './UrbanPlacementContextModel';

function makeDistrict(overrides: Partial<EmergentDistrict> = {}): EmergentDistrict {
  return {
    id: 'district_1',
    archetype: 'market',
    defaultName: 'Market District',
    name: 'Market District',
    isCustomNamed: false,
    centroid: { x: 400, y: 400 },
    radius: 160,
    buildingCount: 3,
    avgHpRatio: 1,
    prosperity: 0.8,
    status: 'thriving',
    ...overrides,
  };
}

function makeSettlement(overrides: Partial<RealmSettlement> = {}): RealmSettlement {
  return {
    id: 'settlement_capital',
    owner: 0,
    role: 'capital',
    name: 'Imperial Capital',
    centroid: { x: 400, y: 400 },
    anchor: { x: 400, y: 400 },
    radius: 260,
    buildingCount: 8,
    militaryGarrison: 4,
    status: 'connected',
    ...overrides,
  };
}

describe('UrbanPlacementContextModel', () => {
  it('maps core Living City building types to their matching district archetypes', () => {
    expect(resolveBuildingArchetype(BuildingType.MARKET)).toBe('market');
    expect(resolveBuildingArchetype(BuildingType.BARRACKS)).toBe('military');
    expect(resolveBuildingArchetype(BuildingType.FARM)).toBe('farmlands');
    expect(resolveBuildingArchetype(BuildingType.LUMBER_CAMP)).toBe('craftsmen');
    expect(resolveBuildingArchetype(BuildingType.HOUSE)).toBe('residential');
    expect(resolveBuildingArchetype(BuildingType.TOWN_CENTER)).toBe('civic');
  });

  it('detects district membership and archetype synergy for matching buildings', () => {
    const marketDistrict = makeDistrict({ archetype: 'market', name: 'Grand Bazaar' });

    const synergy = evaluateUrbanPlacementContext({
      x: 450,
      y: 420,
      buildingType: BuildingType.MARKET,
      districts: [marketDistrict],
    });
    expect(synergy.hasSynergy).toBe(true);
    expect(synergy.ringTone).toBe('synergy');
    expect(synergy.districtName).toBe('Grand Bazaar');
    expect(synergy.label).toBe('In Grand Bazaar · District synergy');

    const nonSynergy = evaluateUrbanPlacementContext({
      x: 450,
      y: 420,
      buildingType: BuildingType.BARRACKS,
      districts: [marketDistrict],
    });
    expect(nonSynergy.hasSynergy).toBe(false);
    expect(nonSynergy.ringTone).toBe('none');
    expect(nonSynergy.label).toBe('In Grand Bazaar');
  });

  it('prioritizes under-attack warning and danger ring over synergy in raided districts', () => {
    const raidedMilitary = makeDistrict({
      archetype: 'military',
      name: 'Northern Garrison',
      status: 'under_attack',
    });

    const result = evaluateUrbanPlacementContext({
      x: 410,
      y: 390,
      buildingType: BuildingType.WALL,
      districts: [raidedMilitary],
    });
    expect(result.underAttack).toBe(true);
    expect(result.ringTone).toBe('danger');
    expect(result.label).toBe('In Northern Garrison · Under attack');
  });

  it('reports satellite settlement membership when outside districts but within settlement radius', () => {
    const capital = makeSettlement({ name: 'Roma Nova', centroid: { x: 400, y: 400 } });

    const result = evaluateUrbanPlacementContext({
      x: 750,
      y: 400,
      buildingType: BuildingType.HOUSE,
      districts: [],
      settlements: [capital],
    });
    expect(result.settlementName).toBe('Roma Nova');
    expect(result.foundsOutpost).toBe(false);
    expect(result.ringTone).toBe('none');
    expect(result.label).toBe('In Roma Nova');
  });

  it('classifies distant placements beyond SETTLEMENT_CLUSTER_RADIUS as outpost founders or frontier sites', () => {
    const capital = makeSettlement({ centroid: { x: 400, y: 400 } });
    const distantX = 400 + SETTLEMENT_CLUSTER_RADIUS + 200;

    const fort = evaluateUrbanPlacementContext({
      x: distantX,
      y: 400,
      buildingType: BuildingType.CASTLE,
      settlements: [capital],
    });
    expect(fort.foundsOutpost).toBe(true);
    expect(fort.ringTone).toBe('outpost');
    expect(fort.label).toBe('Founds Border Fort');

    const timber = evaluateUrbanPlacementContext({
      x: distantX,
      y: 400,
      buildingType: BuildingType.LUMBER_CAMP,
      settlements: [capital],
    });
    expect(timber.foundsOutpost).toBe(true);
    expect(timber.ringTone).toBe('outpost');
    expect(timber.label).toBe('Founds Timber Outpost');

    const market = evaluateUrbanPlacementContext({
      x: distantX,
      y: 400,
      buildingType: BuildingType.MARKET,
      settlements: [capital],
    });
    expect(market.foundsOutpost).toBe(true);
    // A lone inland Market forms a mining_settlement cluster, so the preview
    // must name the role and bonus the player will actually receive.
    expect(market.label).toBe('Founds Mining Outpost');

    const townCenter = evaluateUrbanPlacementContext({
      x: distantX,
      y: 400,
      buildingType: BuildingType.TOWN_CENTER,
      settlements: [capital],
    });
    expect(townCenter.foundsOutpost).toBe(true);
    expect(townCenter.label).toBe('Founds Satellite Village');

    const frontierHouse = evaluateUrbanPlacementContext({
      x: distantX,
      y: 400,
      buildingType: BuildingType.HOUSE,
      settlements: [capital],
    });
    expect(frontierHouse.foundsOutpost).toBe(false);
    expect(frontierHouse.ringTone).toBe('none');
    expect(frontierHouse.label).toBe('Frontier site');
  });

  it('returns an empty neutral context when no districts or settlements exist yet', () => {
    const result = evaluateUrbanPlacementContext({
      x: 500,
      y: 500,
      buildingType: BuildingType.HOUSE,
    });
    expect(result.label).toBeUndefined();
    expect(result.ringTone).toBe('none');
    expect(result.hasSynergy).toBe(false);
    expect(result.underAttack).toBe(false);
    expect(result.foundsOutpost).toBe(false);
  });

  it('guards non-finite placement coordinates, clusterRadius, and malformed entries', () => {
    const nanInput = evaluateUrbanPlacementContext({
      x: Number.NaN,
      y: 500,
      buildingType: BuildingType.MARKET,
      districts: [makeDistrict()],
      settlements: [makeSettlement()],
    });
    expect(nanInput.ringTone).toBe('none');
    expect(nanInput.label).toBeUndefined();

    const valid = evaluateUrbanPlacementContext({
      x: 420,
      y: 410,
      buildingType: BuildingType.MARKET,
      clusterRadius: Number.NaN,
      districts: [
        makeDistrict({ id: 'bad', centroid: { x: Number.NaN, y: 400 }, radius: 500 }),
        makeDistrict({ id: 'good', name: 'Safe Bazaar', centroid: { x: 400, y: 400 }, radius: 120 }),
      ],
    });
    expect(valid.districtName).toBe('Safe Bazaar');
    expect(valid.hasSynergy).toBe(true);
  });

  it('guards resolveBuildingArchetype against Object.prototype keys and freezes neutral context', () => {
    for (const badKey of ['toString', 'constructor', 'valueOf', '__proto__', 'unknown'] as const) {
      expect(resolveBuildingArchetype(badKey as never)).toBeNull();
    }

    const neutral = evaluateUrbanPlacementContext({
      x: 500,
      y: 500,
      buildingType: BuildingType.HOUSE,
    });
    expect(Object.isFrozen(neutral)).toBe(true);
  });
});
