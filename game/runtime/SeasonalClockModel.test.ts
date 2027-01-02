import { describe, expect, it } from 'vitest';
import { SEASON_CONFIG, SEASON_DURATION_MS } from '../../constants';
import { Season } from '../../types';
import {
  buildSeasonalClockViewModel,
  describeSeasonModifiers,
  formatGameClock,
  formatSeasonCountdown,
  getDaypart,
  getNextSeason,
  WINTER_APPROACHING_PROGRESS_THRESHOLD,
} from './SeasonalClockModel';

describe('SeasonalClockModel', () => {
  it('formats diurnal clock and classifies dayparts across 24 hours', () => {
    expect(formatGameClock(8.5)).toBe('08:30');
    expect(formatGameClock(8.3)).toBe('08:18');
    expect(formatGameClock(9.3)).toBe('09:18');
    expect(formatGameClock(23.999)).toBe('23:59');
    expect(formatGameClock(-1)).toBe('23:00');
    expect(formatGameClock(24.25)).toBe('00:15');

    expect(getDaypart(5.5)).toBe('Dawn');
    expect(getDaypart(9)).toBe('Morning');
    expect(getDaypart(12.5)).toBe('Midday');
    expect(getDaypart(16)).toBe('Afternoon');
    expect(getDaypart(18.5)).toBe('Dusk');
    expect(getDaypart(22)).toBe('Night');
    expect(getDaypart(2)).toBe('Night');
  });

  it('cycles seasons cleanly including Winter wrapping to Spring', () => {
    expect(getNextSeason(Season.SPRING)).toBe(Season.SUMMER);
    expect(getNextSeason(Season.SUMMER)).toBe(Season.AUTUMN);
    expect(getNextSeason(Season.AUTUMN)).toBe(Season.WINTER);
    expect(getNextSeason(Season.WINTER)).toBe(Season.SPRING);
  });

  it('computes year, seasonal progress, and countdown deterministically', () => {
    const vm = buildSeasonalClockViewModel({
      hour: 10,
      sunElevation: 0.72,
      sunIntensity: 0.85,
      season: Season.SPRING,
      seasonTimerMs: SEASON_DURATION_MS * 0.5,
      gameTimeMs: SEASON_DURATION_MS * 4 + 10_000,
    });

    expect(vm.year).toBe(2);
    expect(vm.season).toBe(Season.SPRING);
    expect(vm.seasonLabel).toBe(SEASON_CONFIG[Season.SPRING].label);
    expect(vm.nextSeason).toBe(Season.SUMMER);
    expect(vm.seasonProgress).toBeCloseTo(0.5, 5);
    expect(vm.remainingSeasonSeconds).toBe(Math.ceil((SEASON_DURATION_MS * 0.5) / 1000));
    expect(vm.formattedSeasonRemaining).toBe('4m 00s');
    expect(vm.seasonProgressValueText).toBe('Spring 50%, Summer in 4m 00s');
    expect(vm.winterApproaching).toBe(false);
    expect(vm.seasonCue).toBe('Farms +25%');
  });

  it('derives seasonal modifier cues directly from SEASON_CONFIG', () => {
    expect(describeSeasonModifiers(Season.SPRING, false)).toBe('Farms +25%');
    expect(describeSeasonModifiers(Season.SUMMER, false)).toBe('Steady harvest');
    expect(describeSeasonModifiers(Season.AUTUMN, false)).toBe('Farms -15%');
    expect(describeSeasonModifiers(Season.AUTUMN, true)).toBe('Winter soon · Farms -15%');
    expect(describeSeasonModifiers(Season.WINTER, false)).toBe('Farms -50% · Slow march');
  });

  it('triggers winterApproaching only in late Autumn at or above threshold', () => {
    const earlyAutumn = buildSeasonalClockViewModel({
      hour: 14,
      sunElevation: 0.5,
      sunIntensity: 0.6,
      season: Season.AUTUMN,
      seasonTimerMs: SEASON_DURATION_MS * (WINTER_APPROACHING_PROGRESS_THRESHOLD - 0.05),
      gameTimeMs: SEASON_DURATION_MS * 2,
    });
    expect(earlyAutumn.winterApproaching).toBe(false);
    expect(earlyAutumn.seasonCue).toBe('Farms -15%');

    const lateAutumn = buildSeasonalClockViewModel({
      hour: 14,
      sunElevation: 0.5,
      sunIntensity: 0.6,
      season: Season.AUTUMN,
      seasonTimerMs: SEASON_DURATION_MS * WINTER_APPROACHING_PROGRESS_THRESHOLD,
      gameTimeMs: SEASON_DURATION_MS * 2.8,
    });
    expect(lateAutumn.winterApproaching).toBe(true);
    expect(lateAutumn.seasonCue).toContain('Winter soon');
    expect(lateAutumn.nextSeason).toBe(Season.WINTER);
    expect(lateAutumn.seasonProgressValueText).toBe('Autumn 75%, Winter in 2m 00s');
  });

  it('clamps out-of-range and non-finite inputs safely', () => {
    const vm = buildSeasonalClockViewModel({
      hour: Number.NaN,
      sunElevation: 2.4,
      sunIntensity: -0.5,
      season: undefined,
      seasonTimerMs: SEASON_DURATION_MS * 3,
      gameTimeMs: -5000,
    });

    expect(vm.year).toBe(1);
    expect(vm.season).toBe(Season.SUMMER);
    expect(vm.seasonProgress).toBe(1);
    expect(vm.remainingSeasonSeconds).toBe(0);
    expect(vm.formattedSeasonRemaining).toBe('0s');
    expect(vm.seasonProgressValueText).toBe('Summer 100%, Autumn in 0s');
    expect(vm.elevationPercent).toBe(100);
    expect(vm.sunPercent).toBe(0);
    expect(formatSeasonCountdown(45)).toBe('45s');
    expect(formatSeasonCountdown(65)).toBe('1m 05s');
  });
});
