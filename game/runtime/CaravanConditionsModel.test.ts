import { describe, expect, it } from 'vitest';
import { Season } from '../../types';
import {
  CARAVAN_BASE_DUST_ALPHA,
  CARAVAN_BASE_DUST_INTERVAL_MS,
  resolveCaravanDaylightWeight,
  resolveCaravanDustAlpha,
  resolveCaravanDustIntervalMs,
  resolveCaravanEnvironmentProfile,
  resolveCaravanSpeedMultiplier,
  resolveDiurnalCaravanSpeedFactor,
  resolveSeasonalCaravanSpeedFactor,
} from './CaravanConditionsModel';

describe('CaravanConditionsModel', () => {
  it('returns neutral 1.0 speed and baseline dust when season and hour are absent', () => {
    expect(resolveCaravanSpeedMultiplier(undefined, undefined, 1.0, 'food')).toBe(1.0);
    expect(resolveCaravanDustAlpha(undefined, undefined, 1.0, false)).toBeCloseTo(CARAVAN_BASE_DUST_ALPHA, 5);
    expect(resolveCaravanDustIntervalMs(undefined, 1.0)).toBe(CARAVAN_BASE_DUST_INTERVAL_MS);
  });

  it('gives paved Roman stone roads a clear speed advantage in Spring mud and Winter snow', () => {
    const springUnpaved = resolveSeasonalCaravanSpeedFactor(Season.SPRING, 1.05, 'goods');
    const springPaved = resolveSeasonalCaravanSpeedFactor(Season.SPRING, 1.22, 'goods');
    expect(springUnpaved).toBeLessThan(1.0);
    expect(springPaved).toBe(1.0);
    expect(springPaved).toBeGreaterThan(springUnpaved);

    const winterUnpaved = resolveSeasonalCaravanSpeedFactor(Season.WINTER, 1.0, 'wood');
    const winterPaved = resolveSeasonalCaravanSpeedFactor(Season.WINTER, 1.22, 'wood');
    expect(winterUnpaved).toBeLessThan(0.85);
    expect(winterPaved).toBeGreaterThan(winterUnpaved);
    expect(winterPaved).toBeGreaterThan(0.9);
  });

  it('applies an Autumn harvest-rush boost to food convoys over non-food cargo', () => {
    const autumnFood = resolveSeasonalCaravanSpeedFactor(Season.AUTUMN, 1.12, 'food');
    const autumnWood = resolveSeasonalCaravanSpeedFactor(Season.AUTUMN, 1.12, 'wood');
    expect(autumnFood).toBeGreaterThan(autumnWood);
    expect(autumnFood).toBeGreaterThan(1.05);
  });

  it('ramps diurnal caravan speed smoothly across dawn, day, dusk, and night with paved night resilience', () => {
    expect(resolveCaravanDaylightWeight(12)).toBe(1);
    expect(resolveCaravanDaylightWeight(2)).toBe(0);
    expect(resolveCaravanDaylightWeight(22)).toBe(0);

    const dawnMid = resolveCaravanDaylightWeight(6.25);
    expect(dawnMid).toBeGreaterThan(0.1);
    expect(dawnMid).toBeLessThan(0.9);

    const duskMid = resolveCaravanDaylightWeight(18.75);
    expect(duskMid).toBeGreaterThan(0.1);
    expect(duskMid).toBeLessThan(0.9);

    const nightUnpaved = resolveDiurnalCaravanSpeedFactor(23, 1.0);
    const nightPaved = resolveDiurnalCaravanSpeedFactor(23, 1.22);
    const dayUnpaved = resolveDiurnalCaravanSpeedFactor(12, 1.0);
    expect(nightUnpaved).toBeLessThan(nightPaved);
    expect(nightPaved).toBeLessThan(dayUnpaved);
    expect(dayUnpaved).toBe(1.0);
  });

  it('handles wrapped and non-finite hours safely', () => {
    expect(resolveCaravanDaylightWeight(NaN)).toBe(1);
    expect(resolveCaravanDaylightWeight(Number.POSITIVE_INFINITY)).toBe(1);
    expect(resolveDiurnalCaravanSpeedFactor(-1, 1.0)).toBeCloseTo(resolveDiurnalCaravanSpeedFactor(23, 1.0), 5);
    expect(resolveDiurnalCaravanSpeedFactor(36, 1.0)).toBeCloseTo(resolveDiurnalCaravanSpeedFactor(12, 1.0), 5);
  });

  it('suppresses dust on paved roads and in Winter, boosts Summer dust, and attenuates return-trip dust', () => {
    expect(resolveCaravanDustAlpha(Season.SUMMER, 12, 1.22, false)).toBe(0);
    expect(resolveCaravanDustIntervalMs(Season.SUMMER, 1.22)).toBe(Number.POSITIVE_INFINITY);

    expect(resolveCaravanDustAlpha(Season.WINTER, 12, 1.0, false)).toBe(0);
    expect(resolveCaravanDustIntervalMs(Season.WINTER, 1.0)).toBe(Number.POSITIVE_INFINITY);

    const summerOutbound = resolveCaravanDustAlpha(Season.SUMMER, 12, 1.0, false);
    const summerReturn = resolveCaravanDustAlpha(Season.SUMMER, 12, 1.0, true);
    const springOutbound = resolveCaravanDustAlpha(Season.SPRING, 12, 1.0, false);

    expect(summerOutbound).toBeGreaterThan(CARAVAN_BASE_DUST_ALPHA);
    expect(summerReturn).toBeLessThan(summerOutbound);
    expect(springOutbound).toBeLessThan(CARAVAN_BASE_DUST_ALPHA);
    expect(resolveCaravanDustIntervalMs(Season.SUMMER, 1.0)).toBeLessThan(CARAVAN_BASE_DUST_INTERVAL_MS);
    expect(resolveCaravanDustIntervalMs(Season.SPRING, 1.0)).toBeGreaterThan(CARAVAN_BASE_DUST_INTERVAL_MS);
  });

  it('builds a coherent environment profile summary', () => {
    const profile = resolveCaravanEnvironmentProfile(Season.WINTER, 22, 1.22, 'military', false);
    expect(profile.isPaved).toBe(true);
    expect(profile.isNight).toBe(true);
    expect(profile.dustAlpha).toBe(0);
    expect(profile.dustIntervalMs).toBe(Number.POSITIVE_INFINITY);
    expect(profile.speedMultiplier).toBeCloseTo(0.94 * 0.92, 4);
  });
});
