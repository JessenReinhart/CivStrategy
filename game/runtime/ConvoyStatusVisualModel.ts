export type ConvoyTacticalPosture = 'unescorted' | 'escorted' | 'screening' | 'raided';

export interface ConvoyEscortAuraStyle {
  readonly visible: boolean;
  readonly ringColor: number;
  readonly ringAlpha: number;
  readonly fillColor: number;
  readonly fillAlpha: number;
  readonly radiusX: number;
  readonly radiusY: number;
  readonly lineWidth: number;
}

export interface ConvoyAmbushMarkerStyle {
  readonly visible: boolean;
  readonly remainingRatio: number;
  readonly ringColor: number;
  readonly ringAlpha: number;
  readonly fillColor: number;
  readonly fillAlpha: number;
  readonly radiusX: number;
  readonly radiusY: number;
  readonly pulseRadiusAdd: number;
  readonly smokeAlpha: number;
}

export const CONVOY_AMBUSH_PULSE_PERIOD_MS = 1200;
export const CONVOY_AMBUSH_SMOKE_INTERVAL_MS = 520;

const NO_AURA: ConvoyEscortAuraStyle = Object.freeze({
  visible: false,
  ringColor: 0x000000,
  ringAlpha: 0,
  fillColor: 0x000000,
  fillAlpha: 0,
  radiusX: 0,
  radiusY: 0,
  lineWidth: 0,
});

const LOCAL_ESCORT_AURA: ConvoyEscortAuraStyle = Object.freeze({
  visible: true,
  ringColor: 0x38bdf8,
  ringAlpha: 0.62,
  fillColor: 0x0ea5e9,
  fillAlpha: 0.12,
  radiusX: 18,
  radiusY: 10,
  lineWidth: 1.5,
});

const REGIONAL_ESCORT_AURA: ConvoyEscortAuraStyle = Object.freeze({
  visible: true,
  ringColor: 0x38bdf8,
  ringAlpha: 0.78,
  fillColor: 0x0284c7,
  fillAlpha: 0.16,
  radiusX: 22,
  radiusY: 12,
  lineWidth: 1.75,
});

const SCREENING_ESCORT_AURA: ConvoyEscortAuraStyle = Object.freeze({
  visible: true,
  ringColor: 0x7dd3fc,
  ringAlpha: 0.94,
  fillColor: 0x38bdf8,
  fillAlpha: 0.24,
  radiusX: 24,
  radiusY: 13,
  lineWidth: 2.25,
});

const NO_AMBUSH_MARKER: ConvoyAmbushMarkerStyle = Object.freeze({
  visible: false,
  remainingRatio: 0,
  ringColor: 0x000000,
  ringAlpha: 0,
  fillColor: 0x000000,
  fillAlpha: 0,
  radiusX: 0,
  radiusY: 0,
  pulseRadiusAdd: 0,
  smokeAlpha: 0,
});

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/**
 * Classifies a supply convoy's live tactical posture from raid disruption and
 * nearby escort/raider counts.
 */
export function resolveConvoyTacticalPosture(
  escortCount: number,
  raiderCount: number,
  disrupted: boolean,
): ConvoyTacticalPosture {
  if (disrupted) return 'raided';
  const escorts = Number.isFinite(escortCount) ? Math.max(0, Math.floor(escortCount)) : 0;
  const raiders = Number.isFinite(raiderCount) ? Math.max(0, Math.floor(raiderCount)) : 0;
  if (escorts > 0 && raiders > 0) return 'screening';
  if (escorts > 0) return 'escorted';
  return 'unescorted';
}

/**
 * Returns a pre-allocated, frozen world-space escort aura style for a player
 * supply convoy. Only player convoys (`owner === 0`) display friendly escort
 * halos so enemy carts do not create visual clutter.
 */
export function resolveConvoyEscortAuraStyle(
  owner: number,
  posture: ConvoyTacticalPosture,
  isRegional: boolean,
): ConvoyEscortAuraStyle {
  if (owner !== 0) return NO_AURA;
  if (posture === 'screening') return SCREENING_ESCORT_AURA;
  if (posture === 'escorted') {
    return isRegional ? REGIONAL_ESCORT_AURA : LOCAL_ESCORT_AURA;
  }
  return NO_AURA;
}

/**
 * Computes the fading world-space ambush marker parameters for a raided convoy
 * site until its route disruption timer expires.
 */
export function resolveConvoyAmbushMarkerStyle(
  remainingMs: number,
  totalDisruptionMs: number,
  nowMs: number,
  isRegional: boolean,
): ConvoyAmbushMarkerStyle {
  if (
    !Number.isFinite(remainingMs)
    || !Number.isFinite(totalDisruptionMs)
    || remainingMs <= 0
    || totalDisruptionMs <= 0
  ) {
    return NO_AMBUSH_MARKER;
  }

  const remainingRatio = clamp01(remainingMs / totalDisruptionMs);
  const safeNow = Number.isFinite(nowMs) ? nowMs : 0;
  const phase = (((safeNow % CONVOY_AMBUSH_PULSE_PERIOD_MS) + CONVOY_AMBUSH_PULSE_PERIOD_MS) % CONVOY_AMBUSH_PULSE_PERIOD_MS)
    / CONVOY_AMBUSH_PULSE_PERIOD_MS;

  // Fade gently over the disruption window, holding readable visibility through most of recovery.
  const fade = 0.3 + 0.7 * remainingRatio;

  return {
    visible: true,
    remainingRatio,
    ringColor: isRegional ? 0xef4444 : 0xf97316,
    ringAlpha: Number((fade * (1 - phase * 0.45)).toFixed(3)),
    fillColor: isRegional ? 0x991b1b : 0x9a3412,
    fillAlpha: Number((0.24 * fade).toFixed(3)),
    radiusX: isRegional ? 22 : 17,
    radiusY: isRegional ? 12 : 9.5,
    pulseRadiusAdd: Number((phase * (isRegional ? 10 : 7)).toFixed(2)),
    smokeAlpha: Number((0.46 * fade).toFixed(3)),
  };
}
