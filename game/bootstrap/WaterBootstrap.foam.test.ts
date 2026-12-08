import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({ default: {} }));
vi.mock('../MainScene', () => ({ MainScene: class {} }));

import type { MainScene } from '../MainScene';
import { computeFoamAlpha, computeFoamStride, WaterBootstrap } from './WaterBootstrap';

describe('computeFoamAlpha', () => {
  it('returns the raw luminance at the sprite center', () => {
    expect(computeFoamAlpha(200, 0)).toBe(200);
    expect(computeFoamAlpha(200, 0.35)).toBe(200);
    expect(computeFoamAlpha(255, 0.1)).toBe(255);
  });

  it('is fully transparent at and beyond the edge', () => {
    expect(computeFoamAlpha(255, 0.5)).toBe(0);
    expect(computeFoamAlpha(255, 0.75)).toBe(0);
    expect(computeFoamAlpha(255, 1)).toBe(0);
  });

  it('is monotonic non-increasing as the radius grows', () => {
    let prev = Infinity;
    for (let r = 0; r <= 0.6; r += 0.01) {
      const a = computeFoamAlpha(180, r);
      expect(a).toBeLessThanOrEqual(prev);
      prev = a;
    }
  });

  it('fades smoothly inside the falloff band and clamps to 0-255', () => {
    const mid = computeFoamAlpha(200, 0.425);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(200);
    expect(computeFoamAlpha(400, 0)).toBe(255);
    expect(computeFoamAlpha(-10, 0)).toBe(0);
  });

  it('is zero for black pixels regardless of radius', () => {
    expect(computeFoamAlpha(0, 0)).toBe(0);
    expect(computeFoamAlpha(0, 0.3)).toBe(0);
  });
});

describe('computeFoamStride', () => {
  const BASE_STEP = 14;
  const MAX_SPRITES = 400;

  it('returns the base step when the shoreline is small', () => {
    expect(computeFoamStride(0, BASE_STEP, MAX_SPRITES)).toBe(BASE_STEP);
    expect(computeFoamStride(100, BASE_STEP, MAX_SPRITES)).toBe(BASE_STEP);
    expect(computeFoamStride(MAX_SPRITES * BASE_STEP, BASE_STEP, MAX_SPRITES)).toBe(BASE_STEP);
  });

  it('never exceeds the sprite cap', () => {
    for (const total of [401, 5600, 5601, 12000, 50000]) {
      const stride = computeFoamStride(total, BASE_STEP, MAX_SPRITES);
      expect(Math.ceil(total / stride)).toBeLessThanOrEqual(MAX_SPRITES);
    }
  });

  it('is always at least the base step', () => {
    for (const total of [1, 13, 14, 999, 100000]) {
      expect(computeFoamStride(total, BASE_STEP, MAX_SPRITES)).toBeGreaterThanOrEqual(BASE_STEP);
    }
  });

  it('widens the stride proportionally on huge shorelines', () => {
    expect(computeFoamStride(5600, BASE_STEP, MAX_SPRITES)).toBe(14);
    expect(computeFoamStride(8000, BASE_STEP, MAX_SPRITES)).toBe(20);
    expect(computeFoamStride(16000, BASE_STEP, MAX_SPRITES)).toBe(40);
  });

  it('falls back to the base step for non-positive inputs', () => {
    expect(computeFoamStride(-5, BASE_STEP, MAX_SPRITES)).toBe(BASE_STEP);
    expect(computeFoamStride(1000, BASE_STEP, 0)).toBe(BASE_STEP);
  });
});

interface FoamInternals {
  foamSprites: { destroy: () => void }[];
  foamTweens: { stop: () => void }[];
  foamMaskSprite: { destroy: () => void } | null;
  waveMaskSprite: { destroy: () => void } | null;
  disposeFoam: () => void;
}

describe('WaterBootstrap.disposeFoam', () => {
  it('stops and removes tracked counter tweens, destroys foam sprites and mask sprite', () => {
    const remove = vi.fn();
    const fakeScene = { tweens: { remove } } as unknown as MainScene;
    const wb = new WaterBootstrap(fakeScene);
    const internals = wb as unknown as FoamInternals;

    const tw1 = { stop: vi.fn() };
    const tw2 = { stop: vi.fn() };
    const sp1 = { destroy: vi.fn() };
    const sp2 = { destroy: vi.fn() };
    const mask = { destroy: vi.fn() };
    const waveMask = { destroy: vi.fn() };

    internals.foamTweens = [tw1, tw2];
    internals.foamSprites = [sp1, sp2];
    internals.foamMaskSprite = mask;
    internals.waveMaskSprite = waveMask;

    internals.disposeFoam();

    expect(tw1.stop).toHaveBeenCalledTimes(1);
    expect(tw2.stop).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(2);
    expect(remove).toHaveBeenNthCalledWith(1, tw1);
    expect(remove).toHaveBeenNthCalledWith(2, tw2);
    expect(sp1.destroy).toHaveBeenCalledTimes(1);
    expect(sp2.destroy).toHaveBeenCalledTimes(1);
    expect(mask.destroy).toHaveBeenCalledTimes(1);
    expect(waveMask.destroy).toHaveBeenCalledTimes(1);
    expect(internals.foamTweens).toEqual([]);
    expect(internals.foamSprites).toEqual([]);
    expect(internals.foamMaskSprite).toBeNull();
    expect(internals.waveMaskSprite).toBeNull();

    // Idempotent on repeat call
    internals.disposeFoam();
    expect(tw1.stop).toHaveBeenCalledTimes(1);
    expect(mask.destroy).toHaveBeenCalledTimes(1);
    expect(waveMask.destroy).toHaveBeenCalledTimes(1);
  });

  it('guards against undefined scene.tweens during shutdown', () => {
    const fakeScene = { tweens: undefined } as unknown as MainScene;
    const wb = new WaterBootstrap(fakeScene);
    const internals = wb as unknown as FoamInternals;

    const tw = { stop: vi.fn() };
    const sp = { destroy: vi.fn() };
    const mask = { destroy: vi.fn() };
    internals.foamTweens = [tw];
    internals.foamSprites = [sp];
    internals.foamMaskSprite = mask;

    expect(() => internals.disposeFoam()).not.toThrow();
    expect(tw.stop).toHaveBeenCalledTimes(1);
    expect(sp.destroy).toHaveBeenCalledTimes(1);
    expect(mask.destroy).toHaveBeenCalledTimes(1);
    expect(internals.foamTweens).toEqual([]);
    expect(internals.foamSprites).toEqual([]);
    expect(internals.foamMaskSprite).toBeNull();
  });
});
