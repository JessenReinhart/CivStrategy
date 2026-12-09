import { describe, expect, it } from 'vitest';
import { UnitType } from '../../types';
import {
  advanceTrainQueue, cancelLastTrain, enqueueTrain, getTrainShortfall, isTrainBlocked, resolveWalkableSpawnPoint, sanitizeTrainQueue,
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
});

describe('Barracks training affordability feedback', () => {
  it('reports exactly which resources are short, and nothing when affordable', () => {
    // Pikesman: 100 food, 50 gold.
    expect(getTrainShortfall(UnitType.PIKESMAN, { food: 100, gold: 50 })).toBeNull();
    expect(getTrainShortfall(UnitType.PIKESMAN, { food: 60, gold: 50 })?.message).toBe('Need 40 food more');
    expect(getTrainShortfall(UnitType.PIKESMAN, { food: 100, gold: 10 })?.message).toBe('Need 40 gold more');
    expect(getTrainShortfall(UnitType.PIKESMAN, { food: 0, gold: 0 })?.message).toBe('Need 100 food and 50 gold more');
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
});
