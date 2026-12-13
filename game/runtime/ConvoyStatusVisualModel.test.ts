import { describe, expect, it } from 'vitest';
import {
  CONVOY_AMBUSH_PULSE_PERIOD_MS,
  resolveConvoyAmbushMarkerStyle,
  resolveConvoyEscortAuraStyle,
  resolveConvoyTacticalPosture,
} from './ConvoyStatusVisualModel';

describe('ConvoyStatusVisualModel', () => {
  it('classifies convoy tactical posture deterministically across escort, screening, and raided states', () => {
    expect(resolveConvoyTacticalPosture(0, 0, false)).toBe('unescorted');
    expect(resolveConvoyTacticalPosture(2, 0, false)).toBe('escorted');
    expect(resolveConvoyTacticalPosture(2, 1, false)).toBe('screening');
    expect(resolveConvoyTacticalPosture(2, 1, true)).toBe('raided');
    expect(resolveConvoyTacticalPosture(-3, Number.NaN, false)).toBe('unescorted');
  });

  it('returns frozen pre-allocated escort auras only for escorted or screening player convoys', () => {
    const unescorted = resolveConvoyEscortAuraStyle(0, 'unescorted', false);
    const localEscorted = resolveConvoyEscortAuraStyle(0, 'escorted', false);
    const regionalEscorted = resolveConvoyEscortAuraStyle(0, 'escorted', true);
    const screening = resolveConvoyEscortAuraStyle(0, 'screening', false);
    const enemyEscorted = resolveConvoyEscortAuraStyle(1, 'escorted', true);

    expect(unescorted.visible).toBe(false);
    expect(enemyEscorted.visible).toBe(false);
    expect(enemyEscorted).toBe(unescorted);

    expect(Object.isFrozen(localEscorted)).toBe(true);
    expect(resolveConvoyEscortAuraStyle(0, 'escorted', false)).toBe(localEscorted);
    expect(localEscorted.visible).toBe(true);
    expect(regionalEscorted.visible).toBe(true);
    expect(regionalEscorted.radiusX).toBeGreaterThan(localEscorted.radiusX);
    expect(regionalEscorted.ringAlpha).toBeGreaterThan(localEscorted.ringAlpha);

    expect(screening.visible).toBe(true);
    expect(screening.ringAlpha).toBeGreaterThan(regionalEscorted.ringAlpha);
    expect(screening.lineWidth).toBeGreaterThan(regionalEscorted.lineWidth);
  });

  it('computes fading ambush marker styles for active raids and hides expired or invalid markers', () => {
    const expired = resolveConvoyAmbushMarkerStyle(0, 18_000, 1000, true);
    const invalid = resolveConvoyAmbushMarkerStyle(5000, 0, 1000, false);
    expect(expired.visible).toBe(false);
    expect(invalid.visible).toBe(false);
    expect(expired).toBe(invalid);

    const freshRegional = resolveConvoyAmbushMarkerStyle(18_000, 18_000, 0, true);
    const lateRegional = resolveConvoyAmbushMarkerStyle(2_000, 18_000, 0, true);
    const midPulse = resolveConvoyAmbushMarkerStyle(
      18_000,
      18_000,
      CONVOY_AMBUSH_PULSE_PERIOD_MS * 0.5,
      true,
    );
    const freshLocal = resolveConvoyAmbushMarkerStyle(18_000, 18_000, 0, false);

    expect(freshRegional.visible).toBe(true);
    expect(freshRegional.remainingRatio).toBe(1);
    expect(lateRegional.remainingRatio).toBeCloseTo(2 / 18, 4);
    expect(freshRegional.fillAlpha).toBeGreaterThan(lateRegional.fillAlpha);
    expect(freshRegional.smokeAlpha).toBeGreaterThan(lateRegional.smokeAlpha);
    expect(midPulse.pulseRadiusAdd).toBeGreaterThan(freshRegional.pulseRadiusAdd);
    expect(freshRegional.ringColor).toBe(0xef4444);
    expect(freshLocal.ringColor).toBe(0xf97316);
    expect(freshRegional.radiusX).toBeGreaterThan(freshLocal.radiusX);
  });
});
