import { describe, expect, it } from 'vitest';
import { Season } from '../../types';
import {
  ACTIVE_RAID_HEARTH_DAMPENING,
  MAX_SEASONAL_MOTES,
  NEUTRAL_PROSPERITY_HEARTH_PROFILE,
  NEUTRAL_RAID_HEARTH_DAMPENING,
  resolveDiurnalHearthCadence,
  resolveProsperityHearthProfile,
  resolveRaidHearthDampening,
  resolveSeasonalMoteProfile,
  STRAINED_PROSPERITY_HEARTH_PROFILE,
  THRIVING_PROSPERITY_HEARTH_PROFILE,
  tintHearthSmokeColor,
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

  it('returns frozen zero-allocation prosperity hearth profiles with neutral-band invariance (#591)', () => {
    expect(resolveProsperityHearthProfile()).toBe(NEUTRAL_PROSPERITY_HEARTH_PROFILE);
    expect(resolveProsperityHearthProfile(Number.NaN)).toBe(NEUTRAL_PROSPERITY_HEARTH_PROFILE);
    expect(resolveProsperityHearthProfile(45)).toBe(NEUTRAL_PROSPERITY_HEARTH_PROFILE);
    expect(resolveProsperityHearthProfile(60)).toBe(NEUTRAL_PROSPERITY_HEARTH_PROFILE);
    expect(resolveProsperityHearthProfile(74.9)).toBe(NEUTRAL_PROSPERITY_HEARTH_PROFILE);

    const thriving = resolveProsperityHearthProfile(85);
    const strained = resolveProsperityHearthProfile(30);
    expect(thriving).toBe(THRIVING_PROSPERITY_HEARTH_PROFILE);
    expect(strained).toBe(STRAINED_PROSPERITY_HEARTH_PROFILE);
    expect(Object.isFrozen(thriving)).toBe(true);
    expect(Object.isFrozen(strained)).toBe(true);

    expect(thriving.intervalMult).toBeLessThan(1.0);
    expect(thriving.alphaMult).toBeGreaterThan(1.0);
    expect(thriving.scaleMult).toBeGreaterThan(1.0);

    expect(strained.intervalMult).toBeGreaterThan(1.0);
    expect(strained.alphaMult).toBeLessThan(1.0);
    expect(strained.scaleMult).toBeLessThan(1.0);
  });

  it('returns frozen raid dampening only when player districts are actively under attack (#591)', () => {
    expect(resolveRaidHearthDampening()).toBe(NEUTRAL_RAID_HEARTH_DAMPENING);
    expect(resolveRaidHearthDampening(0)).toBe(NEUTRAL_RAID_HEARTH_DAMPENING);
    expect(resolveRaidHearthDampening(-1)).toBe(NEUTRAL_RAID_HEARTH_DAMPENING);
    expect(resolveRaidHearthDampening(Number.NaN)).toBe(NEUTRAL_RAID_HEARTH_DAMPENING);

    const raided = resolveRaidHearthDampening(1);
    expect(raided).toBe(ACTIVE_RAID_HEARTH_DAMPENING);
    expect(Object.isFrozen(raided)).toBe(true);
    expect(raided.active).toBe(true);
    expect(raided.intervalMult).toBeGreaterThan(1.0);
    expect(raided.alphaMult).toBeLessThan(1.0);
  });

  it('modulates hearth cadence by prosperity and raid state while preserving neutral exactness (#591)', () => {
    const neutral = resolveDiurnalHearthCadence(Season.SPRING, 12, 60, 0);
    expect(neutral).toEqual(resolveDiurnalHearthCadence(Season.SPRING, 12));

    const thriving = resolveDiurnalHearthCadence(Season.SPRING, 12, 85, 0);
    const strained = resolveDiurnalHearthCadence(Season.SPRING, 12, 25, 0);
    const underAttack = resolveDiurnalHearthCadence(Season.SPRING, 12, 85, 2);

    expect(thriving.intervalMs).toBeLessThan(neutral.intervalMs);
    expect(thriving.alphaMult).toBeGreaterThan(neutral.alphaMult);

    expect(strained.intervalMs).toBeGreaterThan(neutral.intervalMs);
    expect(strained.alphaMult).toBeLessThan(neutral.alphaMult);

    expect(underAttack.intervalMs).toBeGreaterThan(thriving.intervalMs);
    expect(underAttack.alphaMult).toBeLessThan(thriving.alphaMult);
  });

  it('tints hearth smoke warm at dawn/evening or when thriving, cool at deep night or when strained (#591)', () => {
    const base = 0xe6e2dc;
    // Neutral midday & neutral/omitted happiness preserves exact base tint
    expect(tintHearthSmokeColor(base)).toBe(base);
    expect(tintHearthSmokeColor(base, 12, 60)).toBe(base);

    const eveningWarm = tintHearthSmokeColor(base, 19.5, 60);
    const dawnWarm = tintHearthSmokeColor(base, 6.5, 60);
    const deepNightCool = tintHearthSmokeColor(base, 23.0, 60);
    const thrivingWarm = tintHearthSmokeColor(base, 12, 85);
    const strainedAsh = tintHearthSmokeColor(base, 12, 25);

    expect(eveningWarm).toBe(dawnWarm);
    expect(eveningWarm).not.toBe(base);
    expect(deepNightCool).not.toBe(base);
    expect(thrivingWarm).not.toBe(base);
    expect(strainedAsh).not.toBe(base);

    // Warm evening smoke has higher red-to-blue warmth than cool moonlit deep-night smoke
    const warmRed = (eveningWarm >> 16) & 0xff;
    const warmBlue = eveningWarm & 0xff;
    const nightRed = (deepNightCool >> 16) & 0xff;
    const nightBlue = deepNightCool & 0xff;
    expect(warmRed - warmBlue).toBeGreaterThan(nightRed - nightBlue);

    // Thriving smoke is brighter and warmer than strained ash smoke
    const thrivingRed = (thrivingWarm >> 16) & 0xff;
    const strainedRed = (strainedAsh >> 16) & 0xff;
    expect(thrivingRed).toBeGreaterThan(strainedRed);
  });
});
