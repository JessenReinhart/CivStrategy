import {
  BuildingType,
  type SelectedBuildingInfo,
  type StorageContribution,
} from '../../types';
import {
  getDistrictArchetypeEffectLabel,
  type EmergentDistrict,
} from './EmergentDistrictModel';
import type { RealmSettlement } from './RealmSettlementModel';
import type { MarketExchangeQuote } from './MarketExchangeModel';
import type { ReconstructionPace } from './CivicReconstructionModel';

export type RoadTier = 0 | 1 | 2 | 3;

export const ROAD_TIER_LABELS: Record<Exclude<RoadTier, 0>, string> = {
  1: 'Trail',
  2: 'Dirt Road',
  3: 'Paved Road',
};

export interface NearbySupplyRouteInput {
  readonly connected: number;
  readonly raided: number;
  readonly regional?: number;
}

export interface SelectedBuildingContextInput {
  readonly buildingType: BuildingType;
  readonly workerNeeds?: boolean;
  readonly district?: EmergentDistrict | null;
  readonly settlement?: RealmSettlement | null;
  readonly roadTier?: number;
  readonly supplyRoutes?: NearbySupplyRouteInput | null;
  readonly terrainYield?: number;
  readonly trainingSpeedMultiplier?: number;
  readonly marketExchangeQuotes?: {
    readonly wood: MarketExchangeQuote;
    readonly food: MarketExchangeQuote;
  } | null;
  readonly isDamaged?: boolean;
  readonly reconstructionPace?: ReconstructionPace | null;
}

export type SelectedBuildingContext = Pick<
  SelectedBuildingInfo,
  | 'requiresWorker'
  | 'district'
  | 'settlement'
  | 'roadTier'
  | 'supplyRoutes'
  | 'terrainYieldPercent'
  | 'armamentsBonusPercent'
  | 'marketExchange'
  | 'reconstruction'
>;

const SETTLEMENT_LOOKUP_PADDING = 56;
const SETTLEMENT_MIN_LOOKUP_RADIUS = 140;
const DEFAULT_ROAD_PROBE_OFFSET = 40;

/**
 * Finds the player settlement containing (x, y), choosing the closest matching
 * settlement centroid when radii overlap.
 */
export function findSettlementAt(
  settlements: readonly RealmSettlement[] | undefined,
  x: number,
  y: number,
): RealmSettlement | null {
  if (!settlements || settlements.length === 0) return null;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;

  let best: RealmSettlement | null = null;
  let bestDistSq = Infinity;

  for (let i = 0; i < settlements.length; i++) {
    const s = settlements[i];
    if (!s || !s.centroid || !Number.isFinite(s.centroid.x) || !Number.isFinite(s.centroid.y)) {
      continue;
    }
    const dx = x - s.centroid.x;
    const dy = y - s.centroid.y;
    const distSq = dx * dx + dy * dy;
    const safeRadius = Number.isFinite(s.radius) ? Math.max(0, s.radius) : 0;
    const maxRadius = Math.max(safeRadius + SETTLEMENT_LOOKUP_PADDING, SETTLEMENT_MIN_LOOKUP_RADIUS);
    if (distSq <= maxRadius * maxRadius && distSq < bestDistSq) {
      bestDistSq = distSq;
      best = s;
    }
  }

  return best;
}

function clampRoadTier(raw: number | undefined): RoadTier {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 1) return 0;
  if (raw >= 3) return 3;
  if (raw >= 2) return 2;
  return 1;
}

/**
 * Samples the highest emergent road tier at or immediately adjacent to a
 * building footprint (up to 5 O(1) probes, zero allocations, short-circuiting on tier 3).
 */
export function sampleAdjacentRoadTier(
  x: number,
  y: number,
  getRoadTierAt?: (sampleX: number, sampleY: number) => number,
  probeOffset = DEFAULT_ROAD_PROBE_OFFSET,
): RoadTier {
  if (!getRoadTierAt || !Number.isFinite(x) || !Number.isFinite(y)) return 0;

  let best: RoadTier = clampRoadTier(getRoadTierAt(x, y));
  if (best === 3) return 3;

  const d = Number.isFinite(probeOffset) ? Math.max(8, probeOffset) : DEFAULT_ROAD_PROBE_OFFSET;

  const east = clampRoadTier(getRoadTierAt(x + d, y));
  if (east === 3) return 3;
  if (east > best) best = east;

  const west = clampRoadTier(getRoadTierAt(x - d, y));
  if (west === 3) return 3;
  if (west > best) best = west;

  const south = clampRoadTier(getRoadTierAt(x, y + d));
  if (south === 3) return 3;
  if (south > best) best = south;

  const north = clampRoadTier(getRoadTierAt(x, y - d));
  if (north > best) best = north;

  return best;
}

/**
 * Formats a building's storage capacity bonus into a compact HUD label,
 * returning null when the building does not add storage capacity.
 */
export function formatStorageSummary(storage: StorageContribution | undefined): string | null {
  if (!storage) return null;
  const parts: string[] = [];
  if (Number.isFinite(storage.wood) && storage.wood > 0) parts.push(`+${storage.wood}W`);
  if (Number.isFinite(storage.food) && storage.food > 0) parts.push(`+${storage.food}F`);
  if (Number.isFinite(storage.gold) && storage.gold > 0) parts.push(`+${storage.gold}G`);
  return parts.length > 0 ? parts.join(' ') : null;
}

/**
 * Resolves compact Living City inspector context for a selected player building.
 */
export function resolveSelectedBuildingContext(
  input: SelectedBuildingContextInput,
): SelectedBuildingContext {
  const requiresWorker = Boolean(input.workerNeeds);

  let district: SelectedBuildingInfo['district'];
  if (input.district) {
    const effectLabel =
      input.district.status === 'thriving'
        ? getDistrictArchetypeEffectLabel(input.district.archetype)
        : undefined;
    district = {
      name: input.district.name,
      archetype: input.district.archetype,
      status: input.district.status,
      ...(effectLabel ? { effectLabel } : {}),
    };
  }

  let settlement: SelectedBuildingInfo['settlement'];
  if (input.settlement && input.settlement.role !== 'capital') {
    settlement = {
      name: input.settlement.name,
      role: input.settlement.role,
      status: input.settlement.status,
    };
  }

  const clampedRoadTier = clampRoadTier(input.roadTier);
  const roadTier = clampedRoadTier > 0 ? clampedRoadTier : undefined;

  let supplyRoutes: SelectedBuildingInfo['supplyRoutes'];
  if (
    input.supplyRoutes
    && Number.isFinite(input.supplyRoutes.connected)
    && input.supplyRoutes.connected > 0
  ) {
    const safeRaided = Number.isFinite(input.supplyRoutes.raided) ? input.supplyRoutes.raided : 0;
    const rawRegional = input.supplyRoutes.regional;
    const safeRegional = typeof rawRegional === 'number' && Number.isFinite(rawRegional) ? rawRegional : 0;
    supplyRoutes = {
      connected: Math.floor(input.supplyRoutes.connected),
      raided: Math.max(0, Math.floor(safeRaided)),
      regional: Math.max(0, Math.floor(safeRegional)),
    };
  }

  let terrainYieldPercent: number | undefined;
  if (
    input.buildingType === BuildingType.FARM
    && typeof input.terrainYield === 'number'
    && Number.isFinite(input.terrainYield)
    && input.terrainYield > 0
  ) {
    terrainYieldPercent = Math.round(input.terrainYield * 100);
  }

  let armamentsBonusPercent: number | undefined;
  if (
    input.buildingType === BuildingType.BARRACKS
    && typeof input.trainingSpeedMultiplier === 'number'
    && Number.isFinite(input.trainingSpeedMultiplier)
    && input.trainingSpeedMultiplier > 1.005
  ) {
    armamentsBonusPercent = Math.round((input.trainingSpeedMultiplier - 1) * 100);
  }

  let marketExchange: SelectedBuildingInfo['marketExchange'];
  if (input.buildingType === BuildingType.MARKET && input.marketExchangeQuotes) {
    const { wood, food } = input.marketExchangeQuotes;
    const preferredSign = wood.isDisrupted ? -1 : 1;
    const prioritized = [...wood.factors]
      .filter((f) => (preferredSign < 0 ? f.delta < 0 : f.delta > 0))
      .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
      .slice(0, 2);
    const factorLabels = (prioritized.length > 0 ? prioritized : wood.factors.slice(0, 2))
      .map((f) => f.label);

    marketExchange = {
      amount: wood.amount,
      woodBuyPrice: wood.buyPrice,
      woodSellPrice: wood.sellPrice,
      foodBuyPrice: food.buyPrice,
      foodSellPrice: food.sellPrice,
      percentDelta: wood.percentDelta,
      isFavorable: wood.isFavorable,
      isDisrupted: wood.isDisrupted,
      factorLabels,
    };
  }

  let reconstruction: SelectedBuildingInfo['reconstruction'];
  if (
    input.isDamaged
    && input.reconstructionPace
    && (input.reconstructionPace.isAccelerated || input.reconstructionPace.isSlowed)
  ) {
    const pace = input.reconstructionPace;
    const preferredSign = pace.isSlowed ? -1 : 1;
    const prioritized = [...pace.factors]
      .filter((f) => (preferredSign < 0 ? f.delta < 0 : f.delta > 0))
      .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
      .slice(0, 2);
    const factorLabels = (prioritized.length > 0 ? prioritized : pace.factors.slice(0, 2))
      .map((f) => f.label);

    reconstruction = {
      percentDelta: pace.percentDelta,
      isAccelerated: pace.isAccelerated,
      isSlowed: pace.isSlowed,
      factorLabels,
    };
  }

  return {
    requiresWorker,
    ...(district ? { district } : {}),
    ...(settlement ? { settlement } : {}),
    ...(roadTier ? { roadTier } : {}),
    ...(supplyRoutes ? { supplyRoutes } : {}),
    ...(terrainYieldPercent !== undefined ? { terrainYieldPercent } : {}),
    ...(armamentsBonusPercent !== undefined ? { armamentsBonusPercent } : {}),
    ...(marketExchange ? { marketExchange } : {}),
    ...(reconstruction ? { reconstruction } : {}),
  };
}
