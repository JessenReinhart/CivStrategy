import { describe, expect, it } from 'vitest';
import { BuildingType } from '../../types';
import { getDistrictArchetypeEffectLabel, type EmergentDistrict } from './EmergentDistrictModel';
import { evaluateMarketExchangeQuote } from './MarketExchangeModel';
import { evaluateReconstructionPace } from './CivicReconstructionModel';
import type { RealmSettlement } from './RealmSettlementModel';
import {
  findSettlementAt,
  formatStorageSummary,
  resolveSelectedBuildingContext,
  sampleAdjacentRoadTier,
} from './SelectedBuildingContextModel';

const makeDistrict = (overrides: Partial<EmergentDistrict> = {}): EmergentDistrict => ({
  id: 'district-market-1',
  archetype: 'market',
  defaultName: 'Market District',
  name: 'Grand Bazaar',
  isCustomNamed: true,
  centroid: { x: 200, y: 200 },
  radius: 180,
  buildingCount: 4,
  avgHpRatio: 1,
  prosperity: 0.9,
  status: 'thriving',
  ...overrides,
});

const makeSettlement = (overrides: Partial<RealmSettlement> = {}): RealmSettlement => ({
  id: 'settlement-1',
  owner: 0,
  role: 'farming_settlement',
  name: 'North Farmstead',
  centroid: { x: 800, y: 200 },
  anchor: { x: 800, y: 200 },
  radius: 180,
  buildingCount: 3,
  militaryGarrison: 2,
  status: 'connected',
  ...overrides,
});

describe('SelectedBuildingContextModel', () => {
  it('distinguishes worker-driven structures from non-worker buildings', () => {
    const houseCtx = resolveSelectedBuildingContext({
      buildingType: BuildingType.HOUSE,
      workerNeeds: false,
    });
    const farmCtx = resolveSelectedBuildingContext({
      buildingType: BuildingType.FARM,
      workerNeeds: true,
      terrainYield: 1.25,
    });

    expect(houseCtx.requiresWorker).toBe(false);
    expect(farmCtx.requiresWorker).toBe(true);
    expect(farmCtx.terrainYieldPercent).toBe(125);
  });

  it('includes district attribution with archetype effect and omits capital settlement redundancy', () => {
    const capital = makeSettlement({ id: 'cap', role: 'capital', name: 'Capital' });
    const ctx = resolveSelectedBuildingContext({
      buildingType: BuildingType.MARKET,
      workerNeeds: false,
      district: makeDistrict(),
      settlement: capital,
      roadTier: 3,
      supplyRoutes: { connected: 2, raided: 1, regional: 1 },
    });

    expect(ctx.district).toEqual({
      name: 'Grand Bazaar',
      archetype: 'market',
      status: 'thriving',
      effectLabel: getDistrictArchetypeEffectLabel('market'),
    });
    expect(ctx.settlement).toBeUndefined();
    expect(ctx.roadTier).toBe(3);
    expect(ctx.supplyRoutes).toEqual({ connected: 2, raided: 1, regional: 1 });
  });

  it('surfaces non-capital satellite settlements and barracks armaments training boost', () => {
    const fort = makeSettlement({
      id: 'fort-1',
      role: 'fort',
      name: 'Eastern Bastion',
      status: 'under_attack',
    });
    const ctx = resolveSelectedBuildingContext({
      buildingType: BuildingType.BARRACKS,
      workerNeeds: false,
      settlement: fort,
      trainingSpeedMultiplier: 1.15,
    });

    expect(ctx.settlement).toEqual({
      name: 'Eastern Bastion',
      role: 'fort',
      status: 'under_attack',
    });
    expect(ctx.armamentsBonusPercent).toBe(15);
  });

  it('omits armaments bonus for non-barracks buildings and zero-route summaries', () => {
    const ctx = resolveSelectedBuildingContext({
      buildingType: BuildingType.HOUSE,
      workerNeeds: false,
      trainingSpeedMultiplier: 1.15,
      supplyRoutes: { connected: 0, raided: 0, regional: 0 },
      roadTier: 0,
    });

    expect(ctx.armamentsBonusPercent).toBeUndefined();
    expect(ctx.supplyRoutes).toBeUndefined();
    expect(ctx.roadTier).toBeUndefined();
  });

  it('samples the highest road tier at or adjacent to a building footprint', () => {
    const tier = sampleAdjacentRoadTier(100, 100, (x, y) => {
      if (x === 140 && y === 100) return 2;
      if (x === 100 && y === 60) return 1;
      return 0;
    });
    expect(tier).toBe(2);

    const paved = sampleAdjacentRoadTier(100, 100, (x, y) => (x === 100 && y === 100 ? 3 : 0));
    expect(paved).toBe(3);
  });

  it('finds the nearest containing settlement at a world position', () => {
    const settlements = [
      makeSettlement({ id: 'cap', role: 'capital', name: 'Capital', centroid: { x: 0, y: 0 }, radius: 220 }),
      makeSettlement({ id: 'sat', role: 'farming_settlement', name: 'East Granary', centroid: { x: 900, y: 0 }, radius: 180 }),
    ];

    expect(findSettlementAt(settlements, 960, 40)?.name).toBe('East Granary');
    expect(findSettlementAt(settlements, 2000, 2000)).toBeNull();
  });

  it('formats storage capacity contributions compactly', () => {
    expect(formatStorageSummary({ wood: 150, food: 150, gold: 100, isDropsite: true })).toBe('+150W +150F +100G');
    expect(formatStorageSummary({ wood: 0, food: 250, gold: 0, isDropsite: true })).toBe('+250F');
    expect(formatStorageSummary({ wood: 0, food: 0, gold: 0, isDropsite: false })).toBeNull();
  });

  it('resolves live marketExchange quotes and prioritized factors for Market buildings only', () => {
    const wood = evaluateMarketExchangeQuote('wood', 100, {
      districtArchetype: 'market',
      districtStatus: 'thriving',
      roadTier: 3,
      connectedSatellites: 1,
    });
    const food = evaluateMarketExchangeQuote('food', 100, {
      districtArchetype: 'market',
      districtStatus: 'thriving',
      roadTier: 3,
      connectedSatellites: 1,
    });

    const marketCtx = resolveSelectedBuildingContext({
      buildingType: BuildingType.MARKET,
      workerNeeds: false,
      marketExchangeQuotes: { wood, food },
    });
    expect(marketCtx.marketExchange).toEqual({
      amount: 100,
      woodBuyPrice: wood.buyPrice,
      woodSellPrice: wood.sellPrice,
      foodBuyPrice: food.buyPrice,
      foodSellPrice: food.sellPrice,
      percentDelta: wood.percentDelta,
      isFavorable: true,
      isDisrupted: false,
      factorLabels: ['Market District', 'Paved Road'],
    });

    const houseCtx = resolveSelectedBuildingContext({
      buildingType: BuildingType.HOUSE,
      workerNeeds: false,
      marketExchangeQuotes: { wood, food },
    });
    expect(houseCtx.marketExchange).toBeUndefined();
  });

  it('resolves non-neutral reconstruction pace only for damaged buildings', () => {
    const accelerated = evaluateReconstructionPace({
      districtArchetype: 'craftsmen',
      districtStatus: 'thriving',
      roadTier: 3,
      craftedGoodsActive: true,
    });
    const damagedCtx = resolveSelectedBuildingContext({
      buildingType: BuildingType.HOUSE,
      workerNeeds: false,
      isDamaged: true,
      reconstructionPace: accelerated,
    });
    expect(damagedCtx.reconstruction).toEqual({
      percentDelta: accelerated.percentDelta,
      isAccelerated: true,
      isSlowed: false,
      factorLabels: ['Craftsmen', 'Paved Road'],
    });

    const healthyCtx = resolveSelectedBuildingContext({
      buildingType: BuildingType.HOUSE,
      workerNeeds: false,
      isDamaged: false,
      reconstructionPace: accelerated,
    });
    expect(healthyCtx.reconstruction).toBeUndefined();

    const neutral = evaluateReconstructionPace({});
    const neutralDamagedCtx = resolveSelectedBuildingContext({
      buildingType: BuildingType.HOUSE,
      workerNeeds: false,
      isDamaged: true,
      reconstructionPace: neutral,
    });
    expect(neutralDamagedCtx.reconstruction).toBeUndefined();
  });

  it('guards malformed settlements, non-finite probe offsets, storage values, and supply route counts', () => {
    const malformed = [
      null as unknown as RealmSettlement,
      makeSettlement({ id: 'bad', centroid: { x: Number.NaN, y: 0 }, radius: 500 }),
      makeSettlement({ id: 'good', name: 'Safe Hamlet', centroid: { x: 500, y: 500 }, radius: Number.NaN }),
    ];
    expect(findSettlementAt(malformed, 520, 500)?.name).toBe('Safe Hamlet');

    let probeCalls = 0;
    const tier = sampleAdjacentRoadTier(
      100,
      100,
      (x, y) => {
        probeCalls += 1;
        return x === 140 && y === 100 ? 3 : 0;
      },
      Number.NaN,
    );
    expect(tier).toBe(3);
    // Center + East hit tier 3 and short-circuits before probing West/South/North
    expect(probeCalls).toBe(2);

    expect(
      formatStorageSummary({ wood: Number.POSITIVE_INFINITY, food: 100, gold: Number.NaN, isDropsite: true }),
    ).toBe('+100F');

    const ctx = resolveSelectedBuildingContext({
      buildingType: BuildingType.MARKET,
      supplyRoutes: { connected: 2, raided: Number.NaN, regional: Number.POSITIVE_INFINITY },
    });
    expect(ctx.supplyRoutes).toEqual({ connected: 2, raided: 0, regional: 0 });
  });
});
