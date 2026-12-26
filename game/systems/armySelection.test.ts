import { afterEach, describe, expect, it, vi } from 'vitest';
import { UnitType } from '../../types';
import {
  currentArmyCount,
  formatArmyButtonLabel,
  isMilitaryUnitType,
  isWholeArmySelected,
  MILITARY_UNIT_TYPES,
  publishArmyCount,
  subscribeArmyCount,
} from './armySelection';

describe('armySelection', () => {
  afterEach(() => {
    publishArmyCount(0);
  });

  it('identifies military unit types and excludes civilians and undefined', () => {
    for (const type of MILITARY_UNIT_TYPES) {
      expect(isMilitaryUnitType(type)).toBe(true);
    }
    expect(isMilitaryUnitType(UnitType.VILLAGER)).toBe(false);
    expect(isMilitaryUnitType('unknown')).toBe(false);
    expect(isMilitaryUnitType(undefined)).toBe(false);
  });

  it('detects whole-army selection accurately across empty, single, partial, and superset selections', () => {
    const u1 = { id: 1 };
    const u2 = { id: 2 };
    const villager = { id: 3 };

    expect(isWholeArmySelected([], [])).toBe(false);
    expect(isWholeArmySelected([u1], [])).toBe(false);
    expect(isWholeArmySelected([], [u1])).toBe(false);
    expect(isWholeArmySelected([u1], [u1])).toBe(true);
    expect(isWholeArmySelected([u1, villager], [u1])).toBe(true);
    expect(isWholeArmySelected([u1], [u1, u2])).toBe(false);
    expect(isWholeArmySelected([u2, u1], [u1, u2])).toBe(true);
    expect(isWholeArmySelected([u1, u2, villager], [u1, u2])).toBe(true);
  });

  it('formats the HUD Army button label with the count and a safe fallback', () => {
    expect(formatArmyButtonLabel(3)).toBe('Select the whole army (3 military units)');
    expect(formatArmyButtonLabel(1)).toBe('Select the whole army (1 military unit)');
    expect(formatArmyButtonLabel(2.9)).toBe('Select the whole army (2 military units)');
    expect(formatArmyButtonLabel(0)).toBe('Select the whole army');
    expect(formatArmyButtonLabel(-4)).toBe('Select the whole army');
    expect(formatArmyButtonLabel(Number.NaN)).toBe('Select the whole army');
  });

  it('deduplicates published army counts and clamps non-finite, negative, or fractional values', () => {
    publishArmyCount(0);
    const listener = vi.fn();
    const unsubscribe = subscribeArmyCount(listener);

    // NaN / negative / zero when already 0 should not fire listeners
    publishArmyCount(Number.NaN);
    publishArmyCount(-5);
    publishArmyCount(0);
    expect(listener).not.toHaveBeenCalled();
    expect(currentArmyCount()).toBe(0);

    // Fractional values floor to whole units
    publishArmyCount(4.9);
    expect(currentArmyCount()).toBe(4);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenLastCalledWith(4);

    // Equivalent floored repeat is deduplicated
    publishArmyCount(4.1);
    expect(listener).toHaveBeenCalledTimes(1);

    // Non-finite resets cleanly to 0 once
    publishArmyCount(Number.POSITIVE_INFINITY);
    expect(currentArmyCount()).toBe(0);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenLastCalledWith(0);

    unsubscribe();
    publishArmyCount(7);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(currentArmyCount()).toBe(7);
  });
});
