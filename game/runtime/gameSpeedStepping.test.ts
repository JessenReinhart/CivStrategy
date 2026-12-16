import { describe, expect, it } from 'vitest';
import { GAME_SPEED_LADDER, resolveSteppedGameSpeed } from './gameSpeedStepping';

describe('resolveSteppedGameSpeed', () => {
  it('steps from the preset ladder speeds in both directions', () => {
    expect(resolveSteppedGameSpeed(1, 1)).toBe(1.5);
    expect(resolveSteppedGameSpeed(1, -1)).toBe(0.75);
    expect(resolveSteppedGameSpeed(0.75, 1)).toBe(1);
    expect(resolveSteppedGameSpeed(2, 1)).toBe(2.5);
    expect(resolveSteppedGameSpeed(2, -1)).toBe(1.5);
  });

  it('steps off the HUD half-stop speeds 1.5x and 2.5x instead of stalling', () => {
    expect(resolveSteppedGameSpeed(1.5, 1)).toBe(2);
    expect(resolveSteppedGameSpeed(1.5, -1)).toBe(1);
    expect(resolveSteppedGameSpeed(2.5, 1)).toBe(3);
    expect(resolveSteppedGameSpeed(2.5, -1)).toBe(2);
  });

  it('walks the whole ladder faster and back to the slowest rung', () => {
    const forward: number[] = [];
    let speed = GAME_SPEED_LADDER[0];
    for (let next = resolveSteppedGameSpeed(speed, 1); next !== null; next = resolveSteppedGameSpeed(speed, 1)) {
      speed = next;
      forward.push(speed);
    }
    expect(forward).toEqual([0.75, 1, 1.5, 2, 2.5, 3]);

    const backward: number[] = [];
    speed = GAME_SPEED_LADDER[GAME_SPEED_LADDER.length - 1];
    for (let next = resolveSteppedGameSpeed(speed, -1); next !== null; next = resolveSteppedGameSpeed(speed, -1)) {
      speed = next;
      backward.push(speed);
    }
    expect(backward).toEqual([2.5, 2, 1.5, 1, 0.75, 0.5]);
  });

  it('returns null at the ladder ends so a held key never moves past them', () => {
    expect(resolveSteppedGameSpeed(3, 1)).toBeNull();
    expect(resolveSteppedGameSpeed(0.5, -1)).toBeNull();
  });

  it('recovers from restored save speeds that sit between ladder rungs', () => {
    expect(resolveSteppedGameSpeed(1.2, 1)).toBe(1.5);
    expect(resolveSteppedGameSpeed(1.2, -1)).toBe(1);
    expect(resolveSteppedGameSpeed(0.4, 1)).toBe(0.5);
    expect(resolveSteppedGameSpeed(0.4, -1)).toBeNull();
    expect(resolveSteppedGameSpeed(3.4, 1)).toBeNull();
    expect(resolveSteppedGameSpeed(3.4, -1)).toBe(3);
  });

  it('returns null for invalid speeds', () => {
    expect(resolveSteppedGameSpeed(Number.NaN, 1)).toBeNull();
    expect(resolveSteppedGameSpeed(Number.POSITIVE_INFINITY, -1)).toBeNull();
  });
});
