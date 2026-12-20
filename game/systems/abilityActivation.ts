import { ABILITY_CONFIG } from '../../constants';
import { UnitAbility } from '../../types';

/**
 * Rules for spending a unit ability cooldown.
 *
 * The cooldown is a resource the player owns, so an activation must be proven
 * possible *before* the stamp is written. Area abilities can fail after the
 * cooldown is spent if their target area is empty; a press for them must be
 * refused instead of silently consumed.
 */

export type AbilityBlockReason = 'cooldown' | 'no-targets';

export interface AbilityReadiness {
  ok: boolean;
  reason?: AbilityBlockReason;
  /** Player-facing line shown at the unit; empty when ready. */
  message?: string;
  cooldownRemainingMs?: number;
}

export interface AbilityReadinessInput {
  now: number;
  /** Cooldown stamp, or null/undefined when the unit never used the ability. */
  lastUsedAt: number | null | undefined;
  /**
   * Whether the ability's effect has at least one valid target right now.
   * Ignored for abilities that do not need targets.
   */
  hasTargets: boolean;
}

/** Milliseconds left on the cooldown at `now`; 0 when ready. Tolerates bad save data. */
export function getAbilityCooldownRemainingMs(
  lastUsedAt: number | null | undefined,
  now: number,
  cooldownMs: number,
): number {
  if (typeof lastUsedAt !== 'number' || !Number.isFinite(lastUsedAt) || !Number.isFinite(now) || !Number.isFinite(cooldownMs) || cooldownMs <= 0) {
    return 0;
  }
  return Math.max(0, lastUsedAt + cooldownMs - now);
}

/** Abilities whose effect can be a no-op on an empty area. */
export function abilityNeedsTargets(ability: UnitAbility | undefined): boolean {
  return ability === UnitAbility.RAIN_FIRE;
}

export function formatAbilityBlockedMessage(
  reason: AbilityBlockReason,
  cooldownRemainingMs: number,
): string {
  if (reason === 'no-targets') return 'No enemies in range';
  const safeRemaining = Number.isFinite(cooldownRemainingMs) ? Math.max(0, cooldownRemainingMs) : 0;
  const seconds = Math.max(1, Math.ceil(safeRemaining / 1000));
  return `Ability ready in ${seconds}s`;
}

/**
 * Decides whether a press may activate the ability now. Does not mutate any
 * cooldown state; the caller writes the stamp only when this returns `ok`.
 */
export function evaluateAbilityReadiness(
  ability: UnitAbility | undefined,
  input: AbilityReadinessInput,
): AbilityReadiness {
  if (typeof ability !== 'string' || !Object.prototype.hasOwnProperty.call(ABILITY_CONFIG, ability)) {
    return { ok: false, reason: 'no-targets', message: 'No ability' };
  }

  const config = ABILITY_CONFIG[ability];
  const cooldownRemainingMs = getAbilityCooldownRemainingMs(input.lastUsedAt, input.now, config.cooldown);
  if (cooldownRemainingMs > 0) {
    return {
      ok: false,
      reason: 'cooldown',
      message: formatAbilityBlockedMessage('cooldown', cooldownRemainingMs),
      cooldownRemainingMs,
    };
  }
  if (abilityNeedsTargets(ability) && !input.hasTargets) {
    return { ok: false, reason: 'no-targets', message: formatAbilityBlockedMessage('no-targets', 0) };
  }
  return { ok: true };
}
