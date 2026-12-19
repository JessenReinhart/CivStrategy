import { describe, expect, it } from 'vitest';
import { createSeededRandom, randomBetween } from './seededRandom';

describe('seededRandom', () => {
  it('produces identical deterministic sequences for the same seed and differs across seeds', () => {
    const a = createSeededRandom(42);
    const b = createSeededRandom(42);
    const c = createSeededRandom(43);

    const seqA = Array.from({ length: 32 }, () => a());
    const seqB = Array.from({ length: 32 }, () => b());
    const seqC = Array.from({ length: 32 }, () => c());

    expect(seqA).toEqual(seqB);
    expect(seqA).not.toEqual(seqC);
  });

  it('always returns finite numbers strictly in [0, 1) with healthy distribution', () => {
    const rng = createSeededRandom(123456789);
    let lowCount = 0;
    let highCount = 0;
    for (let i = 0; i < 10_000; i++) {
      const value = rng();
      expect(Number.isFinite(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
      if (value < 0.5) lowCount++;
      else highCount++;
    }
    // Sanity check: both halves should be well populated (not degenerate)
    expect(lowCount).toBeGreaterThan(4_500);
    expect(highCount).toBeGreaterThan(4_500);
  });

  it('normalizes zero and non-finite seeds deterministically to seed 1', () => {
    const one = createSeededRandom(1);
    const zero = createSeededRandom(0);
    const nan = createSeededRandom(Number.NaN);
    const inf = createSeededRandom(Number.POSITIVE_INFINITY);

    for (let i = 0; i < 8; i++) {
      const expected = one();
      expect(zero()).toBe(expected);
      expect(nan()).toBe(expected);
      expect(inf()).toBe(expected);
    }
  });

  it('keeps randomBetween within [min, max] even for boundary/out-of-range RNG outputs or reversed bounds', () => {
    expect(randomBetween(() => 0, 5, 10)).toBe(5);
    expect(randomBetween(() => 1, 5, 10)).toBe(10);
    expect(randomBetween(() => 2.5, 5, 10)).toBe(10);
    expect(randomBetween(() => -0.5, 5, 10)).toBe(5);
    expect(randomBetween(() => Number.NaN, 5, 10)).toBe(5);
    expect(randomBetween(() => 0.999999, 10, 5)).toBe(10);
    expect(randomBetween(() => 0.5, 7, 7)).toBe(7);
    expect(randomBetween(() => 0.5, Number.NaN, 10)).toBe(0);
  });
});
