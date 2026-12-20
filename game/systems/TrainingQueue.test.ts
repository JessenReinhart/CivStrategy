import { describe, expect, it } from 'vitest';
import { UnitType } from '../../types';
import { TECH_DEFS } from '../../constants';
import { getResourceShortfall } from './resourceShortfall';
import { ResearchManager } from './ResearchManager';
import {
  advanceTrainQueue, cancelLastTrain, countQueuedByType, drainTrainQueueRefund, enqueueTrain, getTrainShortfall, isTrainBlocked, resolveWalkableSpawnPoint, sanitizeTrainQueue,
  TRAIN_QUEUE_LIMIT, UNIT_TRAIN_TIME_MS, type TrainJob,
} from './TrainingQueue';

describe('Barracks training queue', () => {
  it('produces units FIFO, only the head progressing, paced by game-time dt', () => {
    const queue: TrainJob[] = [];
    enqueueTrain(queue, UnitType.PIKESMAN);
    enqueueTrain(queue, UnitType.SLINGER);
    const spawned: UnitType[] = [];
    const spawn = (t: UnitType) => { spawned.push(t); return true; };

    advanceTrainQueue(queue, UNIT_TRAIN_TIME_MS[UnitType.PIKESMAN] - 1, spawn);
    expect(spawned).toEqual([]);
    expect(queue[1].remainingMs).toBe(UNIT_TRAIN_TIME_MS[UnitType.SLINGER]);

    advanceTrainQueue(queue, 1, spawn);
    expect(spawned).toEqual([UnitType.PIKESMAN]);
    expect(queue.map((j) => j.type)).toEqual([UnitType.SLINGER]);

    advanceTrainQueue(queue, UNIT_TRAIN_TIME_MS[UnitType.SLINGER], spawn);
    expect(spawned).toEqual([UnitType.PIKESMAN, UnitType.SLINGER]);
    expect(queue).toHaveLength(0);
  });

  it('does not progress when no game time passes (pause)', () => {
    const queue: TrainJob[] = [];
    enqueueTrain(queue, UnitType.PIKESMAN);
    advanceTrainQueue(queue, 0, () => true);
    expect(queue[0].remainingMs).toBe(UNIT_TRAIN_TIME_MS[UnitType.PIKESMAN]);
  });

  it('rejects non-trainable unit types in enqueueTrain', () => {
    const queue: TrainJob[] = [];
    expect(enqueueTrain(queue, UnitType.VILLAGER)).toBe(false);
    expect(enqueueTrain(queue, UnitType.ANIMAL)).toBe(false);
    expect(enqueueTrain(queue, 'UNKNOWN' as UnitType)).toBe(false);
    expect(queue).toHaveLength(0);
  });

  it('ignores NaN/Infinity dtMs and recovers from corrupted remainingMs without instant-spawning', () => {
    const queue: TrainJob[] = [];
    enqueueTrain(queue, UnitType.PIKESMAN);
    enqueueTrain(queue, UnitType.ARCHER);
    const spawned: UnitType[] = [];
    const spawn = (t: UnitType) => { spawned.push(t); return true; };

    expect(advanceTrainQueue(queue, Number.NaN, spawn)).toBe(0);
    expect(advanceTrainQueue(queue, Number.POSITIVE_INFINITY, spawn)).toBe(0);
    expect(advanceTrainQueue(queue, -5_000, spawn)).toBe(0);
    expect(spawned).toEqual([]);
    expect(queue).toHaveLength(2);
    expect(queue[0].remainingMs).toBe(UNIT_TRAIN_TIME_MS[UnitType.PIKESMAN]);

    // Corrupted NaN remainingMs resets to full unit train time instead of instant-spawning
    queue[0].remainingMs = Number.NaN;
    expect(advanceTrainQueue(queue, 100, spawn)).toBe(0);
    expect(spawned).toEqual([]);
    expect(queue[0].remainingMs).toBe(UNIT_TRAIN_TIME_MS[UnitType.PIKESMAN] - 100);
  });

  it('caps the queue and cancel removes the newest job', () => {
    const queue: TrainJob[] = [];
    for (let i = 0; i < TRAIN_QUEUE_LIMIT; i++) expect(enqueueTrain(queue, UnitType.ARCHER)).toBe(true);
    expect(enqueueTrain(queue, UnitType.ARCHER)).toBe(false);
    queue[0].remainingMs = 10;
    expect(cancelLastTrain(queue)?.type).toBe(UnitType.ARCHER);
    expect(queue).toHaveLength(TRAIN_QUEUE_LIMIT - 1);
    expect(queue[0].remainingMs).toBe(10);
  });

  it('holds a finished unit at the barracks until housing allows the spawn', () => {
    const queue: TrainJob[] = [];
    enqueueTrain(queue, UnitType.PIKESMAN);
    let housed = false;
    const spawn = () => housed;

    advanceTrainQueue(queue, 60_000, spawn);
    expect(queue).toHaveLength(1);
    expect(queue[0].remainingMs).toBe(0);
    expect(isTrainBlocked(queue)).toBe(true);

    housed = true;
    expect(advanceTrainQueue(queue, 16, spawn)).toBe(1);
    expect(queue).toHaveLength(0);
  });

  it('sanitizes untrusted save data and survives a round trip', () => {
    const queue: TrainJob[] = [];
    enqueueTrain(queue, UnitType.CAVALRY);
    advanceTrainQueue(queue, 3_000, () => true);
    const restored = sanitizeTrainQueue(JSON.parse(JSON.stringify(queue)));
    expect(restored).toEqual(queue);

    expect(sanitizeTrainQueue([
      { type: 'Nonsense', remainingMs: 5 },
      { type: UnitType.VILLAGER, remainingMs: 5 },
      { type: UnitType.PIKESMAN, remainingMs: 'x' },
      { type: UnitType.PIKESMAN, remainingMs: 999_999 },
    ])).toEqual([{ type: UnitType.PIKESMAN, remainingMs: UNIT_TRAIN_TIME_MS[UnitType.PIKESMAN] }]);
    expect(sanitizeTrainQueue(undefined)).toEqual([]);
  });

  it('drains queued training jobs into their full food and gold refund idempotently', () => {
    const queue: TrainJob[] = [];
    enqueueTrain(queue, UnitType.PIKESMAN); // 100 food, 50 gold
    enqueueTrain(queue, UnitType.ARCHER);   // 80 food, 40 gold
    expect(drainTrainQueueRefund(queue)).toEqual({ food: 180, gold: 90 });
    expect(queue).toHaveLength(0);
    expect(drainTrainQueueRefund(queue)).toEqual({ food: 0, gold: 0 });
  });

  it('rejects Object.prototype keys across sanitize, enqueue, count, refund, shortfall, and advance', () => {
    const protoKey = 'toString' as UnitType;

    expect(enqueueTrain([], protoKey)).toBe(false);
    expect(getTrainShortfall(protoKey, { food: 0, gold: 0 })).toBeNull();
    expect(sanitizeTrainQueue([
      { type: protoKey, remainingMs: 500 },
      { type: 'constructor' as UnitType, remainingMs: 500 },
      { type: UnitType.ARCHER, remainingMs: 1_000 },
    ])).toEqual([{ type: UnitType.ARCHER, remainingMs: 1_000 }]);

    const corrupted: TrainJob[] = [
      { type: protoKey, remainingMs: Number.NaN },
      { type: UnitType.SLINGER, remainingMs: 1_000 },
    ];
    expect(countQueuedByType(corrupted)).toEqual({ [UnitType.SLINGER]: 1 });

    const spawned: UnitType[] = [];
    expect(advanceTrainQueue(corrupted, 1_000, (t) => { spawned.push(t); return true; })).toBe(1);
    expect(spawned).toEqual([UnitType.SLINGER]);
    expect(corrupted).toHaveLength(0);

    const refundQueue: TrainJob[] = [
      { type: protoKey, remainingMs: 500 },
      { type: UnitType.ARCHER, remainingMs: 500 },
    ];
    expect(drainTrainQueueRefund(refundQueue)).toEqual({ food: 80, gold: 40 });
  });
});

describe('Resource shortfall affordability feedback', () => {
  it('reports exact shortfalls across wood, food, and gold, rounding fractional deficits up', () => {
    expect(getResourceShortfall({ wood: 100, food: 50, gold: 25 }, { wood: 100, food: 50, gold: 25 })).toBeNull();
    expect(getResourceShortfall({ wood: 100 }, { wood: 69.2 })?.message).toBe('Need 31 wood more');
    expect(getResourceShortfall({ wood: 100, gold: 50 }, { wood: 70, gold: 40 })?.message).toBe('Need 30 wood and 10 gold more');
    expect(getResourceShortfall({ wood: 100, food: 80, gold: 40 }, { wood: 50, food: 20, gold: 10 })?.message)
      .toBe('Need 50 wood, 60 food, and 30 gold more');
    expect(getResourceShortfall({ wood: 100 }, { wood: Number.NaN })?.message).toBe('Need 100 wood more');
  });

  it('reports exact training shortfalls and nothing when affordable', () => {
    // Pikesman: 100 food, 50 gold.
    expect(getTrainShortfall(UnitType.PIKESMAN, { food: 100, gold: 50 })).toBeNull();
    expect(getTrainShortfall(UnitType.PIKESMAN, { food: 60, gold: 50 })?.message).toBe('Need 40 food more');
    expect(getTrainShortfall(UnitType.PIKESMAN, { food: 100, gold: 10 })?.message).toBe('Need 40 gold more');
    expect(getTrainShortfall(UnitType.PIKESMAN, { food: 0, gold: 0 })?.message).toBe('Need 100 food and 50 gold more');
    expect(getTrainShortfall('UNKNOWN' as UnitType, { food: 0, gold: 0 })).toBeNull();
  });

  it('names missing resources when ResearchManager refuses an unaffordable tech', () => {
    const tech = Object.values(TECH_DEFS).find((t) => t.prereqs.length === 0 && (t.cost.wood + t.cost.food + t.cost.gold) > 0);
    expect(tech).toBeDefined();
    const rm = new ResearchManager({
      resources: { wood: 0, food: 0, gold: 0 },
      game: { events: { emit: () => {} } },
    } as never);
    const check = rm.tryStart(0, tech!.id, tech!.requiredAge, tech!.hostBuildingTypes[0]);
    expect(check.ok).toBe(false);
    if (!check.ok) {
      expect(check.reason).toMatch(/^Need .+ more$/);
    }
  });
});

describe('Walkable unit spawn point resolution', () => {
  it('returns the requested coordinates when already walkable', () => {
    expect(resolveWalkableSpawnPoint(260, 360, () => false)).toEqual({ x: 260, y: 360 });
  });

  it('nudges to the nearest unblocked perimeter tile when the requested point is blocked', () => {
    const point = resolveWalkableSpawnPoint(260, 360, (cx, cy) => cx >= 260 && cy >= 360);
    expect(point.x < 260 || point.y < 360).toBe(true);
  });

  it('falls back to origin safely when given non-finite coordinates', () => {
    expect(resolveWalkableSpawnPoint(Number.NaN, 360, () => true)).toEqual({ x: 0, y: 0 });
  });
});
