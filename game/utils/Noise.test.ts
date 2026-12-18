import { describe, expect, it } from 'vitest';
import { Noise } from './Noise';

describe('Noise', () => {
  it('is deterministic for the same seed and differs across seeds', () => {
    const a = new Noise(1337);
    const b = new Noise(1337);
    const c = new Noise(7331);

    const coords: Array<[number, number]> = [
      [0.15, 0.85],
      [12.34, 56.78],
      [-4.25, -19.75],
      [-256.3, 511.9],
      [1024.5, -1024.5],
    ];

    for (const [x, y] of coords) {
      expect(a.perlin2(x, y)).toBe(b.perlin2(x, y));
    }

    const differs = coords.some(([x, y]) => a.perlin2(x, y) !== c.perlin2(x, y));
    expect(differs).toBe(true);
  });

  it('produces finite, smooth values in [-1, 1] across positive and negative coordinates', () => {
    const noise = new Noise(999);
    for (let x = -300.5; x <= 300.5; x += 17.3) {
      for (let y = -300.5; y <= 300.5; y += 19.7) {
        const val = noise.perlin2(x, y);
        expect(Number.isFinite(val)).toBe(true);
        expect(val).toBeGreaterThanOrEqual(-1);
        expect(val).toBeLessThanOrEqual(1);
      }
    }

    // Continuity across negative integer boundary
    const left = noise.perlin2(-1.0001, 2.5);
    const right = noise.perlin2(-0.9999, 2.5);
    expect(Math.abs(left - right)).toBeLessThan(0.01);
  });

  it('guards non-finite coordinates and non-finite seeds without returning NaN', () => {
    const noise = new Noise(Number.NaN);
    const fallback = new Noise(1);
    expect(noise.perlin2(3.25, 7.75)).toBe(fallback.perlin2(3.25, 7.75));

    expect(noise.perlin2(Number.NaN, 1.5)).toBe(0);
    expect(noise.perlin2(1.5, Number.POSITIVE_INFINITY)).toBe(0);
    expect(noise.perlin2(Number.NEGATIVE_INFINITY, Number.NaN)).toBe(0);
  });
});
