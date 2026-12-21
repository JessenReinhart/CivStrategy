import { UnitType } from '../../types';
import { getResourceShortfall } from './resourceShortfall';

/**
 * Barracks production queue rules. Pure data + functions so the pacing,
 * refund and housing invariants are testable without Phaser. The scene owns
 * the per-building storage (`trainQueue` data key) and spawning.
 */

export interface TrainJob {
  type: UnitType;
  /** Game-time ms left; follows pause and game speed because it is fed sim dt. */
  remainingMs: number;
}

export const TRAIN_QUEUE_LIMIT = 5;

export const UNIT_TRAIN_COST: Record<UnitType, { food: number; gold: number }> = {
  [UnitType.PIKESMAN]: { food: 100, gold: 50 },
  [UnitType.ARCHER]: { food: 80, gold: 40 },
  [UnitType.CAVALRY]: { food: 150, gold: 100 },
  [UnitType.VILLAGER]: { food: 0, gold: 0 },
  [UnitType.LEGION]: { food: 500, gold: 300 },
  [UnitType.ANIMAL]: { food: 0, gold: 0 },
  [UnitType.SLINGER]: { food: 40, gold: 20 },
  [UnitType.AXEMAN]: { food: 120, gold: 60 },
  [UnitType.HOPLITE]: { food: 200, gold: 150 },
  [UnitType.CHARIOT]: { food: 250, gold: 200 },
  [UnitType.RAM]: { food: 100, gold: 80 },
};

/** Cheap skirmishers are fast; heavy and mounted units cost real time. */
export const UNIT_TRAIN_TIME_MS: Record<UnitType, number> = {
  [UnitType.SLINGER]: 6_000,
  [UnitType.PIKESMAN]: 8_000,
  [UnitType.ARCHER]: 8_000,
  [UnitType.AXEMAN]: 9_000,
  [UnitType.CAVALRY]: 12_000,
  [UnitType.HOPLITE]: 12_000,
  [UnitType.CHARIOT]: 15_000,
  [UnitType.RAM]: 16_000,
  [UnitType.LEGION]: 20_000,
  [UnitType.VILLAGER]: 0,
  [UnitType.ANIMAL]: 0,
};

const INV_SQRT2 = Math.SQRT1_2;
const SPAWN_SEARCH_RADII = [24, 48, 72, 96, 128] as const;
const SPAWN_UNIT_DIRECTIONS: readonly (readonly [number, number])[] = [
  [INV_SQRT2, INV_SQRT2],
  [1, 0],
  [0, 1],
  [-INV_SQRT2, INV_SQRT2],
  [INV_SQRT2, -INV_SQRT2],
  [-1, 0],
  [0, -1],
  [-INV_SQRT2, -INV_SQRT2],
];

function getTrainTimeMs(type: unknown): number | undefined {
  return typeof type === 'string' && Object.prototype.hasOwnProperty.call(UNIT_TRAIN_TIME_MS, type)
    ? UNIT_TRAIN_TIME_MS[type as UnitType]
    : undefined;
}

function getTrainCost(type: unknown): { food: number; gold: number } | undefined {
  return typeof type === 'string' && Object.prototype.hasOwnProperty.call(UNIT_TRAIN_COST, type)
    ? UNIT_TRAIN_COST[type as UnitType]
    : undefined;
}

export function enqueueTrain(queue: TrainJob[], type: UnitType): boolean {
  if (queue.length >= TRAIN_QUEUE_LIMIT) return false;
  const trainTimeMs = getTrainTimeMs(type);
  if (typeof trainTimeMs !== 'number' || trainTimeMs <= 0) return false;
  queue.push({ type, remainingMs: trainTimeMs });
  return true;
}

/** Removes the newest job (never the one already progressing unless it is alone). */
export function cancelLastTrain(queue: TrainJob[]): TrainJob | undefined {
  return queue.pop();
}

/**
 * Drains all unspawned jobs from a Barracks queue and returns their full
 * escrowed food and gold cost. Mutating the queue in-place guarantees
 * idempotency if teardown runs more than once.
 */
export function drainTrainQueueRefund(queue: TrainJob[]): { food: number; gold: number } {
  let food = 0;
  let gold = 0;
  while (queue.length > 0) {
    const job = queue.pop()!;
    const cost = getTrainCost(job?.type);
    if (cost) {
      food += cost.food;
      gold += cost.gold;
    }
  }
  return { food, gold };
}

/**
 * Advances only the head job (FIFO). A finished job stays at 0 until
 * `trySpawn` accepts it, so lost housing stalls production instead of
 * overflowing the population cap. Returns how many units were produced.
 */
export function advanceTrainQueue(
  queue: TrainJob[],
  dtMs: number,
  trySpawn: (type: UnitType) => boolean,
): number {
  if (!Number.isFinite(dtMs)) return 0;
  let budget = Math.max(0, dtMs);
  let produced = 0;
  while (queue.length > 0) {
    const head = queue[0];
    const trainTimeMs = getTrainTimeMs(head?.type);
    if (!head || typeof trainTimeMs !== 'number' || trainTimeMs <= 0) {
      queue.shift();
      continue;
    }
    if (!Number.isFinite(head.remainingMs)) {
      head.remainingMs = trainTimeMs;
    }
    const spent = Math.min(budget, Math.max(0, head.remainingMs));
    head.remainingMs -= spent;
    budget -= spent;
    if (head.remainingMs > 0) break;
    if (!trySpawn(head.type)) break;
    queue.shift();
    produced++;
  }
  return produced;
}

/**
 * Names what the player is missing for a unit, so a refused train click says
 * exactly how far short the stockpile is instead of failing silently.
 * Returns null when the cost is covered.
 */
export function getTrainShortfall(
  type: UnitType,
  resources: { food: number; gold: number },
): { food: number; gold: number; message: string } | null {
  const cost = getTrainCost(type);
  if (!cost) return null;
  const shortfall = getResourceShortfall(cost, resources);
  if (!shortfall) return null;
  return { food: shortfall.food, gold: shortfall.gold, message: shortfall.message };
}

export function isTrainBlocked(queue: readonly TrainJob[]): boolean {
  return queue.length > 0 && queue[0].remainingMs <= 0;
}

export function countQueuedByType(queue: readonly TrainJob[]): Partial<Record<UnitType, number>> {
  const counts: Partial<Record<UnitType, number>> = {};
  for (const job of queue) {
    const trainTimeMs = getTrainTimeMs(job?.type);
    if (typeof trainTimeMs !== 'number' || trainTimeMs <= 0) continue;
    counts[job.type] = (counts[job.type] ?? 0) + 1;
  }
  return counts;
}

/** Save data is untrusted: drop unknown types, clamp time into the valid range. */
export function sanitizeTrainQueue(raw: unknown): TrainJob[] {
  if (!Array.isArray(raw)) return [];
  const jobs: TrainJob[] = [];
  for (const entry of raw) {
    if (jobs.length >= TRAIN_QUEUE_LIMIT) break;
    const type = (entry as TrainJob | null)?.type;
    const remaining = (entry as TrainJob | null)?.remainingMs;
    const trainTimeMs = getTrainTimeMs(type);
    if (typeof trainTimeMs !== 'number' || trainTimeMs <= 0) continue;
    if (typeof remaining !== 'number' || !Number.isFinite(remaining)) continue;
    jobs.push({ type: type as UnitType, remainingMs: Math.min(trainTimeMs, Math.max(0, remaining)) });
  }
  return jobs;
}

/**
 * Finds the nearest unblocked walkable spawn point around `(x, y)`. Returns
 * `(x, y)` unchanged when already walkable; otherwise searches outward in rings
 * so units trained beside water, cliffs, or buildings never spawn trapped.
 */
export function resolveWalkableSpawnPoint(
  x: number,
  y: number,
  isBlocked: (cx: number, cy: number) => boolean,
): { x: number; y: number } {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return { x: 0, y: 0 };
  if (!isBlocked(x, y)) return { x, y };

  for (let rIdx = 0; rIdx < SPAWN_SEARCH_RADII.length; rIdx++) {
    const r = SPAWN_SEARCH_RADII[rIdx];
    for (let dIdx = 0; dIdx < SPAWN_UNIT_DIRECTIONS.length; dIdx++) {
      const dir = SPAWN_UNIT_DIRECTIONS[dIdx];
      const cx = Math.round(x + dir[0] * r);
      const cy = Math.round(y + dir[1] * r);
      if (!isBlocked(cx, cy)) return { x: cx, y: cy };
    }
  }
  return { x, y };
}
