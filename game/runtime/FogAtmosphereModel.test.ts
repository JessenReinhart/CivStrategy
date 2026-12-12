import { describe, expect, it } from 'vitest';
import { Season } from '../../types';
import {
  CARAVAN_VISION_RADIUS,
  resolveEffectiveVisionRadius,
  resolveFogAtmosphere,
  resolveFogTimeBand,
} from './FogAtmosphereModel';

describe('FogAtmosphereModel', () => {
  it('classifies 24-hour clock values into day, dusk, and night with safe wrapping', () => {
    expect(resolveFogTimeBand(12)).toBe('day');
    expect(resolveFogTimeBand(6)).toBe('dusk');
    expect(resolveFogTimeBand(19)).toBe('dusk');
    expect(resolveFogTimeBand(22)).toBe('night');
    expect(resolveFogTimeBand(3)).toBe('night');
    expect(resolveFogTimeBand(26)).toBe('night'); // wraps to 02:00
    expect(resolveFogTimeBand(-2)).toBe('night'); // wraps to 22:00
    expect(resolveFogTimeBand(Number.NaN)).toBe('day');
  });

  it('returns pre-allocated frozen profiles across seasons and diurnal bands', () => {
    const springDayA = resolveFogAtmosphere(Season.SPRING, 12);
    const springDayB = resolveFogAtmosphere(Season.SPRING, 14);
    const winterDay = resolveFogAtmosphere(Season.WINTER, 12);
    const autumnDay = resolveFogAtmosphere(Season.AUTUMN, 12);
    const winterNight = resolveFogAtmosphere(Season.WINTER, 23);

    // Zero-allocation identity check
    expect(springDayA).toBe(springDayB);
    expect(Object.isFrozen(springDayA)).toBe(true);
    expect(Object.isFrozen(winterNight)).toBe(true);

    // Distinct seasonal & diurnal palettes
    expect(winterDay.cloudTint).not.toBe(springDayA.cloudTint);
    expect(autumnDay.cloudTint).not.toBe(springDayA.cloudTint);
    expect(winterDay.driftSpeedMultiplier).toBeGreaterThan(springDayA.driftSpeedMultiplier);

    // Night & winter mist attenuate outdoor scouting subtly while keeping gameplay readable
    expect(winterNight.unitVisionMultiplier).toBeLessThan(winterDay.unitVisionMultiplier);
    expect(winterDay.unitVisionMultiplier).toBeLessThan(springDayA.unitVisionMultiplier);
    expect(winterNight.unitVisionMultiplier).toBeGreaterThanOrEqual(0.8);
  });

  it('computes forest concealment and diurnal/seasonal vision scaling with a readable floor', () => {
    expect(resolveEffectiveVisionRadius(200, false, 1)).toBe(200);
    expect(resolveEffectiveVisionRadius(200, true, 1)).toBe(140);
    expect(resolveEffectiveVisionRadius(200, false, 0.88)).toBe(176);
    expect(resolveEffectiveVisionRadius(CARAVAN_VISION_RADIUS, true, 1)).toBe(81);
    expect(resolveEffectiveVisionRadius(20, true, 0.5)).toBe(36); // clamped floor
  });
});
