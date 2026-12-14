import { BuildingType, UnitType } from '../../types';

/**
 * Resource cost to equip one emergency civic militia squad from settlement stores.
 * Uses only local rations and timber (no gold) so towns can muster defenders in a raid.
 */
export const MILITIA_LEVY_FOOD_COST = 30;
export const MILITIA_LEVY_WOOD_COST = 20;

/** Game-time cooldown (ms) between militia levies so mobilization cannot be spammed. */
export const MILITIA_LEVY_COOLDOWN_MS = 45_000;

/** Minimum civilian villagers retained so a levy can never soft-lock the economy. */
export const MILITIA_LEVY_MIN_CIVILIAN_RESERVE = 2;

/** Civic happiness cost applied when drafting working townsfolk into battle. */
export const MILITIA_LEVY_HAPPINESS_PENALTY = 4;

/** Default defender archetype raised by an emergency civic levy. */
export const MILITIA_LEVY_UNIT_TYPE = UnitType.PIKESMAN;

export type MilitiaLevyBlockReason =
  | 'cooldown'
  | 'no_stronghold'
  | 'insufficient_workers'
  | 'insufficient_resources';

export interface MilitiaLevyStatus {
  readonly available: boolean;
  readonly cooldownRemainingMs: number;
  readonly foodCost: number;
  readonly woodCost: number;
  readonly happinessPenalty: number;
  readonly unitType: UnitType;
  readonly reason?: MilitiaLevyBlockReason;
}

export interface MilitiaLevyEvaluationInput {
  readonly villagerCount: number;
  readonly food: number;
  readonly wood: number;
  readonly hasStronghold: boolean;
  readonly gameTimeMs: number;
  readonly lastLevyAtMs: number;
}

export interface MilitiaStrongholdCandidate<T = unknown> {
  readonly building: T;
  readonly type: BuildingType;
  readonly x: number;
  readonly y: number;
}

export interface MilitiaRecruitCandidate<T = unknown> {
  readonly villager: T;
  readonly isIdle: boolean;
  /** Higher priority score means a more critical workplace; lower-priority workers are drafted first. */
  readonly workplacePriorityScore: number;
}

/**
 * Evaluates whether the player's settlement can currently raise an emergency
 * civic militia levy, returning deterministic cooldown and blocking reason.
 */
export function evaluateMilitiaLevyStatus(
  input: MilitiaLevyEvaluationInput,
): MilitiaLevyStatus {
  const gameTimeMs = Number.isFinite(input.gameTimeMs) ? Math.max(0, input.gameTimeMs) : 0;
  const elapsedSinceLast = Number.isFinite(input.lastLevyAtMs)
    ? gameTimeMs - input.lastLevyAtMs
    : Number.POSITIVE_INFINITY;
  const cooldownRemainingMs = elapsedSinceLast < MILITIA_LEVY_COOLDOWN_MS
    ? Math.max(0, Math.ceil(MILITIA_LEVY_COOLDOWN_MS - Math.max(0, elapsedSinceLast)))
    : 0;

  let reason: MilitiaLevyBlockReason | undefined;
  if (cooldownRemainingMs > 0) {
    reason = 'cooldown';
  } else if (!input.hasStronghold) {
    reason = 'no_stronghold';
  } else if (input.villagerCount <= MILITIA_LEVY_MIN_CIVILIAN_RESERVE) {
    reason = 'insufficient_workers';
  } else if (input.food < MILITIA_LEVY_FOOD_COST || input.wood < MILITIA_LEVY_WOOD_COST) {
    reason = 'insufficient_resources';
  }

  return {
    available: reason === undefined,
    cooldownRemainingMs,
    foodCost: MILITIA_LEVY_FOOD_COST,
    woodCost: MILITIA_LEVY_WOOD_COST,
    happinessPenalty: MILITIA_LEVY_HAPPINESS_PENALTY,
    unitType: MILITIA_LEVY_UNIT_TYPE,
    ...(reason ? { reason } : {}),
  };
}

/**
 * Selects the muster stronghold for a militia levy: prefers the Town Center
 * (civic heart), falling back to a Castle when no Town Center stands.
 */
export function selectMilitiaStronghold<T>(
  candidates: readonly MilitiaStrongholdCandidate<T>[],
): MilitiaStrongholdCandidate<T> | null {
  let castleFallback: MilitiaStrongholdCandidate<T> | null = null;
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    if (candidate.type === BuildingType.TOWN_CENTER) {
      return candidate;
    }
    if (!castleFallback && candidate.type === BuildingType.CASTLE) {
      castleFallback = candidate;
    }
  }
  return castleFallback;
}

/**
 * Picks which villager to mobilize into the militia levy:
 * 1. Idle villagers first (lowest immediate economic disruption).
 * 2. Otherwise the worker assigned to the lowest-priority workplace.
 * Preserves input order on ties for deterministic behavior.
 */
export function selectMilitiaRecruit<T>(
  candidates: readonly MilitiaRecruitCandidate<T>[],
): T | null {
  if (candidates.length === 0) return null;

  let best: MilitiaRecruitCandidate<T> | null = null;
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    if (candidate.isIdle) {
      return candidate.villager;
    }
    if (!best || candidate.workplacePriorityScore < best.workplacePriorityScore) {
      best = candidate;
    }
  }
  return best ? best.villager : null;
}

/**
 * Computes a short, human-readable explanation for why Militia Levy is disabled.
 */
export function formatMilitiaLevyBlockReason(status: MilitiaLevyStatus): string {
  switch (status.reason) {
    case 'cooldown': {
      const secs = Math.max(1, Math.ceil(status.cooldownRemainingMs / 1000));
      return `Muster ready in ${secs}s`;
    }
    case 'no_stronghold':
      return 'Requires a Town Center or Castle';
    case 'insufficient_workers':
      return `Keep at least ${MILITIA_LEVY_MIN_CIVILIAN_RESERVE} civilians (need ${MILITIA_LEVY_MIN_CIVILIAN_RESERVE + 1}+)`;
    case 'insufficient_resources':
      return `Need ${status.foodCost} food & ${status.woodCost} wood`;
    default:
      return `Mobilize 1 worker into a defensive Pikeman (-${status.happinessPenalty} happiness)`;
  }
}
