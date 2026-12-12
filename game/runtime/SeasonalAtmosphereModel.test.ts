import { describe, expect, it } from 'vitest';
import { Season } from '../../types';
import {
  MAX_SEASONAL_MOTES,
  resolveDiurnalHearthCadence,
  resolveSeasonalMoteProfile,
} from './SeasonalAtmosphereModel';

describe('SeasonalAtmosphereModel', () => {
  it('returns frozen pre-allocated mote profiles for all seasons and switches Summer to fireflies at dusk/night', () => {
    const spring = resolveSeasonalMoteProfile(Season.SPRING, 12);
    const summerDay = resolveSeasonalMoteProfile(Season.SUMMER, 12);
    const summerNight = resolveSeasonalMoteProfile(Season.SUMMER, 21);
    const summerPreDawn = resolveSeasonalMoteProfile(Season.SUMMER, 4.5);
    const autumn = resolveSeasonalMoteProfile(Season.AUTUMN, 15);
    const winter = resolveSeasonalMoteProfile(Season.WINTER, 10);

    expect(spring.mode).toBe('blossom');
    expect(summerDay.mode).toBe('pollen');
    expect(summerNight.mode).toBe('firefly');
    expect(summerPreDawn).toBe(summerNight);
    expect(autumn.mode).toBe('leaf');
    expect(winter.mode).toBe('snow');

    // Zero-allocation frozen references & bounded active caps
    expect(Object.isFrozen(spring)).toBe(true);
    expect(resolveSeasonalMoteProfile(Season.WINTER, 2)).toBe(winter);
    expect(winter.maxActive).toBeLessThanOrEqual(MAX_SEASONAL_MOTES);
    expect(summerNight.additive).toBe(true);
    expect(summerNight.pulseSpeed).toBeGreaterThan(0);
    expect(summerDay.additive).toBe(false);
    expect(winter.emitIntervalMs).toBeLessThan(summerDay.emitIntervalMs);
  });

  it('handles missing or non-finite hours safely without throwing', () => {
    expect(resolveSeasonalMoteProfile(Season.SUMMER).mode).toBe('pollen');
    expect(resolveSeasonalMoteProfile(Season.SUMMER, Number.NaN).mode).toBe('pollen');
    expect(resolveSeasonalMoteProfile(Season.SUMMER, -2).mode).toBe('firefly'); // wraps to 22:00
    expect(resolveSeasonalMoteProfile(Season.SUMMER, 36).mode).toBe('pollen'); // wraps to 12:00
  });

  it('preserves exact seasonal hearth baseline when hour is absent and modulates dusk/night vs midday', () => {
    expect(resolveDiurnalHearthCadence(Season.WINTER)).toEqual({ intervalMs: 170, alphaMult: 1.25 });
    expect(resolveDiurnalHearthCadence(Season.SPRING)).toEqual({ intervalMs: 270, alphaMult: 1.0 });

    const summerMidday = resolveDiurnalHearthCadence(Season.SUMMER, 13);
    const summerNight = resolveDiurnalHearthCadence(Season.SUMMER, 21);
    expect(summerNight.intervalMs).toBeLessThan(summerMidday.intervalMs);
    expect(summerNight.alphaMult).toBeGreaterThan(summerMidday.alphaMult);

    // Winter hearths stay stoked even at midday (no warm-midday reduction)
    const winterMidday = resolveDiurnalHearthCadence(Season.WINTER, 13);
    expect(winterMidday).toEqual({ intervalMs: 170, alphaMult: 1.25 });
  });
});
