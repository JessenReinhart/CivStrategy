import { describe, expect, it } from 'vitest';
import { ABILITY_CONFIG } from '../../constants';
import { UnitAbility } from '../../types';
import {
  abilityNeedsTargets,
  evaluateAbilityReadiness,
  formatAbilityBlockedMessage,
  getAbilityCooldownRemainingMs,
} from './abilityActivation';

describe('ability activation readiness', () => {
  it('keeps a cooldown stamp valid only until it elapses, ignoring corrupt values', () => {
    expect(getAbilityCooldownRemainingMs(1_000, 3_000, 5_000)).toBe(3_000);
    expect(getAbilityCooldownRemainingMs(1_000, 6_000, 5_000)).toBe(0);
    expect(getAbilityCooldownRemainingMs(1_000, 2_000, 0)).toBe(0);
    expect(getAbilityCooldownRemainingMs(Number.NaN, 2_000, 5_000)).toBe(0);
    // A unit that never used the ability has no stamp and is ready immediately.
    expect(getAbilityCooldownRemainingMs(null, 500, 20_000)).toBe(0);
    expect(getAbilityCooldownRemainingMs(undefined, 500, 20_000)).toBe(0);
  });

  it('refuses an area ability with no target instead of spending its cooldown', () => {
    const readiness = evaluateAbilityReadiness(UnitAbility.RAIN_FIRE, {
      now: 10_000,
      lastUsedAt: null,
      hasTargets: false,
    });

    expect(readiness.ok).toBe(false);
    expect(readiness.reason).toBe('no-targets');
    expect(readiness.message).toBe('No enemies in range');
  });

  it('allows an area ability only when the volley area holds an enemy', () => {
    expect(abilityNeedsTargets(UnitAbility.RAIN_FIRE)).toBe(true);
    expect(abilityNeedsTargets(UnitAbility.CHARGE)).toBe(false);
    expect(evaluateAbilityReadiness(UnitAbility.RAIN_FIRE, {
      now: 10_000,
      lastUsedAt: null,
      hasTargets: true,
    }).ok).toBe(true);
  });

  it('names the remaining recharge time and never activates during cooldown', () => {
    const readiness = evaluateAbilityReadiness(UnitAbility.SHIELD_WALL, {
      now: 2_000,
      lastUsedAt: 1_000,
      hasTargets: true,
    });

    expect(readiness.ok).toBe(false);
    expect(readiness.reason).toBe('cooldown');
    const remaining = ABILITY_CONFIG[UnitAbility.SHIELD_WALL].cooldown - 1_000;
    expect(readiness.message).toBe(`Ability ready in ${Math.ceil(remaining / 1000)}s`);
  });

  it('guards non-finite cooldown values when formatting blocked messages', () => {
    expect(formatAbilityBlockedMessage('cooldown', Number.NaN)).toBe('Ability ready in 1s');
    expect(formatAbilityBlockedMessage('cooldown', Number.POSITIVE_INFINITY)).toBe('Ability ready in 1s');
    expect(formatAbilityBlockedMessage('cooldown', -5000)).toBe('Ability ready in 1s');
  });

  it('rejects Object.prototype keys and unknown ability IDs instead of returning ok', () => {
    for (const badKey of ['toString', 'constructor', 'valueOf', '__proto__', 'unknown_ability'] as const) {
      const readiness = evaluateAbilityReadiness(badKey as never, {
        now: 10_000,
        lastUsedAt: null,
        hasTargets: true,
      });
      expect(readiness).toEqual({
        ok: false,
        reason: 'no-targets',
        message: 'No ability',
      });
    }
  });
});
