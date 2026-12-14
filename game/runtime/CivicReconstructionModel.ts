import { REPAIR_DURATION_MS } from '../buildingRepair';
import type { ProductionChainSummary } from '../../types';
import type { DistrictArchetype, DistrictStatus } from './EmergentDistrictModel';
import type { RoadTier } from './SelectedBuildingContextModel';

export const CRAFTSMEN_REPAIR_SPEED_BONUS = 0.35;
export const PAVED_ROAD_REPAIR_SPEED_BONUS = 0.25;
export const DIRT_ROAD_REPAIR_SPEED_BONUS = 0.10;
export const CRAFTED_GOODS_REPAIR_SPEED_BONUS = 0.15;
export const UNDER_RAID_REPAIR_SPEED_PENALTY = 0.30;

export const MIN_RECONSTRUCTION_SPEED_MULTIPLIER = 0.50;
export const MAX_RECONSTRUCTION_SPEED_MULTIPLIER = 1.75;

export type ReconstructionFactorId =
  | 'craftsmen_quarter'
  | 'paved_road'
  | 'dirt_road'
  | 'crafted_goods'
  | 'under_raid';

export interface ReconstructionFactor {
  readonly id: ReconstructionFactorId;
  readonly label: string;
  readonly delta: number;
}

export interface ReconstructionContext {
  readonly districtArchetype?: DistrictArchetype | null;
  readonly districtStatus?: DistrictStatus | null;
  readonly districtName?: string | null;
  readonly roadTier?: RoadTier | number;
  readonly craftedGoodsActive?: boolean;
  readonly isUnderAttack?: boolean;
  readonly baseDurationMs?: number;
}

export interface ReconstructionPace {
  readonly speedMultiplier: number;
  readonly effectiveDurationMs: number;
  readonly percentDelta: number;
  readonly isAccelerated: boolean;
  readonly isSlowed: boolean;
  readonly factors: readonly ReconstructionFactor[];
  readonly districtName: string | null;
}

export interface ReconstructionCue {
  readonly text: string;
  readonly color: string;
}

/**
 * Returns true when the player's Crafted Goods production chain is currently
 * active (Lumber/Mine -> Smithy -> Market/Castle logistics running).
 */
export function hasActiveCraftedGoodsChain(
  summary?: ProductionChainSummary | null,
): boolean {
  if (!summary?.chains) return false;
  for (let i = 0; i < summary.chains.length; i++) {
    const chain = summary.chains[i];
    if (chain.id === 'crafted_goods' && chain.status === 'active') {
      return true;
    }
  }
  return false;
}

function normalizeRoadTier(raw: RoadTier | number | undefined): RoadTier {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 1) return 0;
  if (raw >= 3) return 3;
  if (raw >= 2) return 2;
  return 1;
}

/**
 * Evaluates Living City urban reconstruction pace from local Craftsmen Quarter
 * coverage, adjacent emergent road tier, active Crafted Goods logistics, and
 * whether the area is currently under raid.
 *
 * Pure function with zero Phaser dependencies. When no Living City modifiers
 * apply, returns an exact 1.0x multiplier and unmodified `baseDurationMs`.
 */
export function evaluateReconstructionPace(
  ctx: ReconstructionContext = {},
): ReconstructionPace {
  const baseDurationMs =
    typeof ctx.baseDurationMs === 'number' &&
    Number.isFinite(ctx.baseDurationMs) &&
    ctx.baseDurationMs > 0
      ? ctx.baseDurationMs
      : REPAIR_DURATION_MS;

  const underRaid =
    ctx.isUnderAttack === true || ctx.districtStatus === 'under_attack';
  const roadTier = normalizeRoadTier(ctx.roadTier);
  const factors: ReconstructionFactor[] = [];

  if (ctx.districtArchetype === 'craftsmen' && !underRaid) {
    factors.push({
      id: 'craftsmen_quarter',
      label: 'Craftsmen',
      delta: CRAFTSMEN_REPAIR_SPEED_BONUS,
    });
  }

  if (roadTier >= 3) {
    factors.push({
      id: 'paved_road',
      label: 'Paved Road',
      delta: PAVED_ROAD_REPAIR_SPEED_BONUS,
    });
  } else if (roadTier === 2) {
    factors.push({
      id: 'dirt_road',
      label: 'Dirt Road',
      delta: DIRT_ROAD_REPAIR_SPEED_BONUS,
    });
  }

  if (ctx.craftedGoodsActive === true) {
    factors.push({
      id: 'crafted_goods',
      label: 'Crafted Goods',
      delta: CRAFTED_GOODS_REPAIR_SPEED_BONUS,
    });
  }

  if (underRaid) {
    factors.push({
      id: 'under_raid',
      label: 'Under Raid',
      delta: -UNDER_RAID_REPAIR_SPEED_PENALTY,
    });
  }

  let rawMultiplier = 1;
  for (let i = 0; i < factors.length; i++) {
    rawMultiplier += factors[i].delta;
  }

  const clamped = Math.max(
    MIN_RECONSTRUCTION_SPEED_MULTIPLIER,
    Math.min(MAX_RECONSTRUCTION_SPEED_MULTIPLIER, rawMultiplier),
  );
  const speedMultiplier = Math.round(clamped * 10_000) / 10_000;
  const effectiveDurationMs =
    speedMultiplier === 1
      ? baseDurationMs
      : Math.round(baseDurationMs / speedMultiplier);
  const percentDelta = Math.round((speedMultiplier - 1) * 100);

  return {
    speedMultiplier,
    effectiveDurationMs,
    percentDelta,
    isAccelerated: percentDelta > 0,
    isSlowed: percentDelta < 0,
    factors,
    districtName: ctx.districtName ?? null,
  };
}

/**
 * Formats a concise floating world-space cue when a repair is accelerated or
 * slowed by Living City infrastructure or raid pressure. Returns `null` for
 * neutral 1.0x repairs so baseline repairs emit zero extra visual noise.
 */
export function formatReconstructionCue(
  pace: ReconstructionPace,
): ReconstructionCue | null {
  if (!pace.isAccelerated && !pace.isSlowed) return null;

  const preferredSign = pace.isSlowed ? -1 : 1;
  const prioritized = [...pace.factors]
    .filter((f) => (preferredSign < 0 ? f.delta < 0 : f.delta > 0))
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
    .slice(0, 2);

  const labels = (prioritized.length > 0 ? prioritized : pace.factors.slice(0, 2))
    .map((f) => f.label);

  const sign = pace.percentDelta > 0 ? `+${pace.percentDelta}%` : `${pace.percentDelta}%`;
  const suffix = labels.length > 0 ? ` · ${labels.join(' · ')}` : '';

  return {
    text: `Rebuilding ${sign}${suffix}`,
    color: pace.isSlowed ? '#fca5a5' : '#6ee7b7',
  };
}
