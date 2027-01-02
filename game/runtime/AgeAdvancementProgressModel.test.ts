import { describe, expect, it } from 'vitest';
import { Age } from '../../types';
import {
  buildAgeAdvancementProgress,
  formatAgeAdvancementTime,
} from './AgeAdvancementProgressModel';

describe('age advancement progress', () => {
  it('reports nothing unless a real age with research time is advancing', () => {
    expect(buildAgeAdvancementProgress({ nextAge: null, ageProgress: 0 })).toBeNull();
    expect(buildAgeAdvancementProgress({ nextAge: undefined, ageProgress: 0 })).toBeNull();
    // Village Age has no next age and no research time.
    expect(buildAgeAdvancementProgress({ nextAge: Age.VILLAGE, ageProgress: 0.5 })).toBeNull();
    // Prototype keys and unknown saved ages must not resolve.
    expect(buildAgeAdvancementProgress({ nextAge: 'toString' as Age, ageProgress: 0.5 })).toBeNull();
    expect(buildAgeAdvancementProgress({ nextAge: 'Bronze' as Age, ageProgress: 0.5 })).toBeNull();
  });

  it('shows half of the Town Age research at one times speed', () => {
    const view = buildAgeAdvancementProgress({
      nextAge: Age.TOWN,
      ageProgress: 0.5,
      gameSpeed: 1,
    });
    expect(view).not.toBeNull();
    expect(view?.targetName).toBe('Town Age');
    expect(view?.percent).toBe(50);
    expect(view?.remainingSeconds).toBe(60);
    expect(view?.remainingLabel).toBe('1m 00s');
    expect(view?.valueText).toContain('Town Age 50%');
  });

  it('scales the remaining time by game speed', () => {
    const fast = buildAgeAdvancementProgress({
      nextAge: Age.TOWN,
      ageProgress: 0.5,
      gameSpeed: 2,
    });
    expect(fast?.remainingSeconds).toBe(30);
    expect(fast?.remainingLabel).toBe('30s');
    expect(fast?.valueText).toContain('2× speed');

    const slow = buildAgeAdvancementProgress({
      nextAge: Age.CITY_STATE,
      ageProgress: 0,
      gameSpeed: 0.5,
    });
    expect(slow?.targetName).toBe('City-State Age');
    expect(slow?.percent).toBe(0);
    expect(slow?.remainingSeconds).toBe(360);
    expect(slow?.remainingLabel).toBe('6m 00s');
  });

  it('clamps invalid progress and speed instead of showing negative or NaN values', () => {
    const nanProgress = buildAgeAdvancementProgress({
      nextAge: Age.TOWN,
      ageProgress: Number.NaN,
      gameSpeed: 1,
    });
    expect(nanProgress?.percent).toBe(0);
    expect(nanProgress?.remainingSeconds).toBe(120);

    const overProgress = buildAgeAdvancementProgress({
      nextAge: Age.TOWN,
      ageProgress: 1.5,
      gameSpeed: 0,
    });
    expect(overProgress?.percent).toBe(100);
    expect(overProgress?.remainingSeconds).toBe(0);
    expect(overProgress?.valueText).toContain('1× speed');

    const negativeProgress = buildAgeAdvancementProgress({
      nextAge: Age.TOWN,
      ageProgress: -0.4,
      gameSpeed: Number.NaN,
    });
    expect(negativeProgress?.percent).toBe(0);
    expect(negativeProgress?.remainingSeconds).toBe(120);
  });

  it('floors the percentage so 100% only appears at completion', () => {
    const nearlyDone = buildAgeAdvancementProgress({
      nextAge: Age.TOWN,
      ageProgress: 0.999,
      gameSpeed: 1,
    });
    expect(nearlyDone?.percent).toBe(99);
    expect(nearlyDone?.remainingSeconds).toBe(1);
  });

  it('formats remaining time in whole seconds and minutes', () => {
    expect(formatAgeAdvancementTime(Number.NaN)).toBe('0s');
    expect(formatAgeAdvancementTime(-5)).toBe('0s');
    expect(formatAgeAdvancementTime(0.2)).toBe('1s');
    expect(formatAgeAdvancementTime(45)).toBe('45s');
    expect(formatAgeAdvancementTime(60)).toBe('1m 00s');
    expect(formatAgeAdvancementTime(61)).toBe('1m 01s');
    expect(formatAgeAdvancementTime(600)).toBe('10m 00s');
  });
});
