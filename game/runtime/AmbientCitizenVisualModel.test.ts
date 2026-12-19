import { describe, expect, it } from 'vitest';

import { BuildingType } from '../../types';
import {
  NEUTRAL_PROSPERITY_PROFILE,
  resolveCitizenIsoFacingFlip,
  resolveCitizenStrideRotation,
  resolveCitizenStrideScaleY,
  resolveProsperityAnchorMultiplier,
  resolveProsperityCrowdProfile,
} from './AmbientCitizenVisualModel';

describe('AmbientCitizenVisualModel (Living City Phase 1 #585)', () => {
  it('returns the exact neutral singleton when happiness is undefined, non-finite, or in 45..74', () => {
    expect(resolveProsperityCrowdProfile(undefined)).toBe(NEUTRAL_PROSPERITY_PROFILE);
    expect(resolveProsperityCrowdProfile(Number.NaN)).toBe(NEUTRAL_PROSPERITY_PROFILE);
    expect(resolveProsperityCrowdProfile(45)).toBe(NEUTRAL_PROSPERITY_PROFILE);
    expect(resolveProsperityCrowdProfile(60)).toBe(NEUTRAL_PROSPERITY_PROFILE);
    expect(resolveProsperityCrowdProfile(74.9)).toBe(NEUTRAL_PROSPERITY_PROFILE);
  });

  it('boosts street density, tempo, and leisure anchors in thriving settlements (>= 75 happiness)', () => {
    const thriving = resolveProsperityCrowdProfile(100);
    expect(thriving.densityMultiplier).toBeCloseTo(1.18, 5);
    expect(thriving.speedMultiplier).toBeCloseTo(1.08, 5);
    expect(thriving.pauseBonus).toBeLessThan(0);
    expect(resolveProsperityAnchorMultiplier(BuildingType.MARKET, 100)).toBeCloseTo(1.25, 5);
    expect(resolveProsperityAnchorMultiplier(BuildingType.AMPHITHEATER, 100)).toBeCloseTo(1.25, 5);
    expect(resolveProsperityAnchorMultiplier(BuildingType.HOUSE, 100)).toBe(1.0);
  });

  it('subdues outdoor leisure and favors hearths/houses in distressed settlements (< 45 happiness)', () => {
    const distressed = resolveProsperityCrowdProfile(0);
    expect(distressed.densityMultiplier).toBeCloseTo(0.72, 5);
    expect(distressed.speedMultiplier).toBeCloseTo(0.86, 5);
    expect(distressed.pauseBonus).toBeCloseTo(0.10, 5);
    expect(resolveProsperityAnchorMultiplier(BuildingType.SMALL_PARK, 0)).toBeCloseTo(0.65, 5);
    expect(resolveProsperityAnchorMultiplier(BuildingType.HOUSE, 0)).toBeCloseTo(1.30, 5);
    expect(resolveProsperityAnchorMultiplier(BuildingType.BONFIRE, 0)).toBeCloseTo(1.30, 5);
    expect(resolveProsperityAnchorMultiplier(BuildingType.FARM, 0)).toBe(1.0);
  });

  it('gates foot-anchored stride rotation and scaleY by LOD tier, motion state, and panic urgency', () => {
    const peakPhase = Math.PI / 2;
    expect(resolveCitizenStrideRotation(peakPhase, 0, false, false)).toBe(0);
    expect(resolveCitizenStrideRotation(peakPhase, 2, false, true)).toBe(0);
    expect(resolveCitizenStrideRotation(peakPhase, 2, true, true)).toBe(0);
    expect(resolveCitizenStrideScaleY(peakPhase, 0, false, false)).toBe(1.0);
    expect(resolveCitizenStrideScaleY(peakPhase, 2, true, true)).toBe(1.0);

    const nearCalmRot = resolveCitizenStrideRotation(peakPhase, 0, false, true);
    const nearPanicRot = resolveCitizenStrideRotation(peakPhase, 0, true, true);
    const midCalmRot = resolveCitizenStrideRotation(peakPhase, 1, false, true);
    const nearCalmScale = resolveCitizenStrideScaleY(peakPhase, 0, false, true);
    const nearPanicScale = resolveCitizenStrideScaleY(peakPhase, 0, true, true);

    expect(nearCalmRot).toBeCloseTo(0.07, 5);
    expect(nearPanicRot).toBeCloseTo(0.15, 5);
    expect(midCalmRot).toBeCloseTo(0.035, 5);
    expect(nearCalmScale).toBeCloseTo(1.07, 5);
    expect(nearPanicScale).toBeCloseTo(1.13, 5);
    expect(nearPanicRot).toBeGreaterThan(nearCalmRot);
    expect(nearCalmRot).toBeGreaterThan(midCalmRot);
  });

  it('resolves isometric left/right facing with a vertical deadzone to prevent flip flicker', () => {
    // Moving +X in world space moves right in isometric screen space (isoDx = +1)
    expect(resolveCitizenIsoFacingFlip(1, 0)).toBe(false);
    // Moving +Y in world space moves left in isometric screen space (isoDx = -1)
    expect(resolveCitizenIsoFacingFlip(0, 1)).toBe(true);
    // Moving pure diagonal (+X, +Y) is pure vertical in isometric screen space (isoDx = 0)
    expect(resolveCitizenIsoFacingFlip(0.707, 0.707)).toBeNull();
  });

  it('guards non-finite LOD tiers and non-finite movement vectors', () => {
    const peakPhase = Math.PI / 2;
    expect(resolveCitizenStrideRotation(peakPhase, Number.NaN, true, true)).toBe(0);
    expect(resolveCitizenStrideRotation(peakPhase, -1, false, true)).toBe(0);
    expect(resolveCitizenStrideScaleY(peakPhase, Number.NaN, true, true)).toBe(1.0);
    expect(resolveCitizenStrideScaleY(peakPhase, -1, false, true)).toBe(1.0);
    expect(resolveCitizenIsoFacingFlip(Number.NaN, 0)).toBeNull();
    expect(resolveCitizenIsoFacingFlip(Number.POSITIVE_INFINITY, 0)).toBeNull();
  });
});
