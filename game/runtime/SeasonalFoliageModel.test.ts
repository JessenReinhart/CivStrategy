import { describe, expect, it } from 'vitest';

import { Season } from '../../types';
import {
  computeTreeSwayPhaseIndex,
  computeTreeSwayRotation,
  resolveTreeSeasonalTint,
} from './SeasonalFoliageModel';

describe('resolveTreeSeasonalTint', () => {
  it('returns deterministic seasonal canopy tints for living trees', () => {
    const first = resolveTreeSeasonalTint({ season: Season.AUTUMN, x: 420, y: 185 });
    const repeat = resolveTreeSeasonalTint({ season: Season.AUTUMN, x: 420, y: 185 });
    const spring = resolveTreeSeasonalTint({ season: Season.SPRING, x: 420, y: 185 });
    const winter = resolveTreeSeasonalTint({ season: Season.WINTER, x: 420, y: 185 });

    expect(first).toBe(repeat);
    expect(first).not.toBe(0xffffff);
    expect(winter).not.toBe(first);
    expect(spring).not.toBe(winter);
  });

  it('produces multi-tone woodland variation across Autumn forest coordinates', () => {
    const tints = new Set<number>();
    for (let x = 0; x < 30; x++) {
      tints.add(resolveTreeSeasonalTint({ season: Season.AUTUMN, x: x * 37, y: x * 19 }));
    }
    expect(tints.size).toBeGreaterThanOrEqual(4);
  });

  it('falls back to neutral white when season is omitted', () => {
    expect(resolveTreeSeasonalTint({ x: 100, y: 200 })).toBe(0xffffff);
  });

  it('strictly preserves gold mines, stumps, chopped trees, and custom tints', () => {
    expect(
      resolveTreeSeasonalTint({
        season: Season.AUTUMN,
        x: 120,
        y: 240,
        visualTexture: 'mine',
        baseTint: 0xffd700,
      }),
    ).toBe(0xffd700);

    expect(
      resolveTreeSeasonalTint({
        season: Season.WINTER,
        x: 120,
        y: 240,
        visualTexture: 'stump',
      }),
    ).toBe(0xffffff);

    expect(
      resolveTreeSeasonalTint({
        season: Season.WINTER,
        x: 120,
        y: 240,
        visualTexture: 'tree',
        isChopped: true,
      }),
    ).toBe(0xffffff);

    expect(
      resolveTreeSeasonalTint({
        season: Season.AUTUMN,
        x: 120,
        y: 240,
        visualTexture: 'tree',
        baseTint: 0x99ccff,
      }),
    ).toBe(0x99ccff);
  });
});

describe('rolling wind sway math', () => {
  it('advances phase index smoothly over time and varies across coordinates', () => {
    const t0a = computeTreeSwayPhaseIndex(100, 200, 0, 1.0, 256);
    const t0b = computeTreeSwayPhaseIndex(240, 310, 0, 1.0, 256);
    const tLater = computeTreeSwayPhaseIndex(100, 200, 1000, 1.0, 256);

    expect(t0a).not.toBe(t0b);
    expect(tLater).not.toBe(t0a);
    expect(tLater).toBeGreaterThanOrEqual(0);
    expect(tLater).toBeLessThan(256);
  });

  it('clamps extreme sway rotations to safe visual bounds', () => {
    expect(computeTreeSwayRotation(2.0, 2.0, 3.0)).toBe(0.14);
    expect(computeTreeSwayRotation(-2.0, -2.0, 3.0)).toBe(-0.14);
    expect(Math.abs(computeTreeSwayRotation(0.03, 0.02, 1.0))).toBeLessThan(0.1);
  });

  it('guards non-finite tableSize against returning NaN sway index', () => {
    expect(computeTreeSwayPhaseIndex(100, 200, 1000, 1.0, Number.NaN)).toBe(0);
    expect(computeTreeSwayPhaseIndex(100, 200, 1000, 1.0, Number.POSITIVE_INFINITY)).toBe(0);
  });
});
