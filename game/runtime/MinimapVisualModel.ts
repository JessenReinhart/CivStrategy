import { Season } from '../../types';
import type { DistrictArchetype, DistrictStatus } from './EmergentDistrictModel';
import type { SettlementStatus } from './RealmSettlementModel';

export interface MinimapSeasonPalette {
  readonly groundColor: number;
  readonly fertileColor: number;
  readonly fertileAlpha: number;
  readonly treeColor: number;
  readonly treeAlpha: number;
}

export interface MinimapDistrictStyle {
  readonly fillColor: number;
  readonly fillAlpha: number;
  readonly strokeColor: number;
  readonly strokeAlpha: number;
  readonly strokeWidth: number;
  readonly pulseAlert: boolean;
}

export interface MinimapCaravanStyle {
  readonly color: number;
  readonly radius: number;
  readonly alpha: number;
  readonly escortRingColor?: number;
  readonly escortRingRadius?: number;
  readonly escortRingAlpha?: number;
}

export interface MinimapAlertPulseStyle {
  readonly pulseAlert: boolean;
  readonly color: number;
  readonly baseRadius: number;
  readonly expandRadius: number;
  readonly lineWidth: number;
  readonly maxAlpha: number;
  readonly periodMs: number;
}

export interface MinimapMovePingStyle {
  readonly color: number;
  readonly innerColor: number;
  readonly startRadius: number;
  readonly endRadius: number;
  readonly lineWidth: number;
  readonly maxAlpha: number;
  readonly durationMs: number;
}

const SPRING_PALETTE: MinimapSeasonPalette = Object.freeze({
  groundColor: 0x064e3b,
  fertileColor: 0x451a03,
  fertileAlpha: 0.5,
  treeColor: 0x022c22,
  treeAlpha: 0.8,
});

const SUMMER_PALETTE: MinimapSeasonPalette = Object.freeze({
  groundColor: 0x14532d,
  fertileColor: 0x713f12,
  fertileAlpha: 0.48,
  treeColor: 0x052e16,
  treeAlpha: 0.82,
});

const AUTUMN_PALETTE: MinimapSeasonPalette = Object.freeze({
  groundColor: 0x3f3a1e,
  fertileColor: 0x78350f,
  fertileAlpha: 0.48,
  treeColor: 0xb45309,
  treeAlpha: 0.8,
});

const WINTER_PALETTE: MinimapSeasonPalette = Object.freeze({
  groundColor: 0x94a3b8,
  fertileColor: 0x64748b,
  fertileAlpha: 0.45,
  treeColor: 0x334155,
  treeAlpha: 0.82,
});

const ARCHETYPE_COLORS: Readonly<Record<DistrictArchetype, number>> = Object.freeze({
  civic: 0xfbbf24,
  market: 0xf59e0b,
  craftsmen: 0xea580c,
  farmlands: 0x84cc16,
  residential: 0x38bdf8,
  military: 0x818cf8,
});

const STATUS_STYLE_TABLE: Readonly<Record<DistrictArchetype, Readonly<Record<DistrictStatus, MinimapDistrictStyle>>>> =
  Object.freeze(
    (Object.keys(ARCHETYPE_COLORS) as DistrictArchetype[]).reduce(
      (acc, archetype) => {
        const baseColor = ARCHETYPE_COLORS[archetype];
        acc[archetype] = Object.freeze({
          thriving: Object.freeze({
            fillColor: baseColor,
            fillAlpha: 0.22,
            strokeColor: baseColor,
            strokeAlpha: 0.82,
            strokeWidth: 1.25,
            pulseAlert: false,
          }),
          stable: Object.freeze({
            fillColor: baseColor,
            fillAlpha: 0.14,
            strokeColor: baseColor,
            strokeAlpha: 0.58,
            strokeWidth: 1.0,
            pulseAlert: false,
          }),
          damaged: Object.freeze({
            fillColor: baseColor,
            fillAlpha: 0.14,
            strokeColor: 0xf97316,
            strokeAlpha: 0.88,
            strokeWidth: 1.4,
            pulseAlert: false,
          }),
          under_attack: Object.freeze({
            fillColor: 0xef4444,
            fillAlpha: 0.24,
            strokeColor: 0xef4444,
            strokeAlpha: 0.96,
            strokeWidth: 1.75,
            pulseAlert: true,
          }),
        });
        return acc;
      },
      {} as Record<DistrictArchetype, Readonly<Record<DistrictStatus, MinimapDistrictStyle>>>,
    ),
  );

const CARAVAN_DISRUPTED: MinimapCaravanStyle = Object.freeze({
  color: 0xef4444,
  radius: 2.2,
  alpha: 1.0,
});

const CARAVAN_PLAYER: MinimapCaravanStyle = Object.freeze({
  color: 0xfde047,
  radius: 1.8,
  alpha: 0.95,
});

const CARAVAN_PLAYER_ESCORTED: MinimapCaravanStyle = Object.freeze({
  color: 0xfde047,
  radius: 1.8,
  alpha: 0.98,
  escortRingColor: 0x38bdf8,
  escortRingRadius: 3.6,
  escortRingAlpha: 0.92,
});

const CARAVAN_OTHER: MinimapCaravanStyle = Object.freeze({
  color: 0xfdba74,
  radius: 1.6,
  alpha: 0.85,
});

const NO_ALERT_PULSE: MinimapAlertPulseStyle = Object.freeze({
  pulseAlert: false,
  color: 0x000000,
  baseRadius: 0,
  expandRadius: 0,
  lineWidth: 0,
  maxAlpha: 0,
  periodMs: 1400,
});

const SETTLEMENT_UNDER_ATTACK_PULSE: MinimapAlertPulseStyle = Object.freeze({
  pulseAlert: true,
  color: 0xef4444,
  baseRadius: 5.5,
  expandRadius: 8.5,
  lineWidth: 2,
  maxAlpha: 0.95,
  periodMs: 1100,
});

const SETTLEMENT_RAIDED_PULSE: MinimapAlertPulseStyle = Object.freeze({
  pulseAlert: true,
  color: 0xf59e0b,
  baseRadius: 5.0,
  expandRadius: 6.5,
  lineWidth: 1.75,
  maxAlpha: 0.88,
  periodMs: 1500,
});

const AMBUSH_REGIONAL_PULSE: MinimapAlertPulseStyle = Object.freeze({
  pulseAlert: true,
  color: 0xef4444,
  baseRadius: 3.5,
  expandRadius: 7.5,
  lineWidth: 1.8,
  maxAlpha: 0.94,
  periodMs: 1150,
});

const AMBUSH_LOCAL_PULSE: MinimapAlertPulseStyle = Object.freeze({
  pulseAlert: true,
  color: 0xf97316,
  baseRadius: 3.0,
  expandRadius: 5.5,
  lineWidth: 1.5,
  maxAlpha: 0.86,
  periodMs: 1350,
});

const TOWN_BELL_PULSE: MinimapAlertPulseStyle = Object.freeze({
  pulseAlert: true,
  color: 0xfbbf24,
  baseRadius: 6.5,
  expandRadius: 9.5,
  lineWidth: 2,
  maxAlpha: 0.92,
  periodMs: 1250,
});

const MOVE_ORDER_PING: MinimapMovePingStyle = Object.freeze({
  color: 0x4ade80,
  innerColor: 0xffffff,
  startRadius: 11,
  endRadius: 2.5,
  lineWidth: 2,
  maxAlpha: 0.95,
  durationMs: 700,
});

const QUEUED_MOVE_ORDER_PING: MinimapMovePingStyle = Object.freeze({
  color: 0xfacc15,
  innerColor: 0xffffff,
  startRadius: 10,
  endRadius: 2.5,
  lineWidth: 1.75,
  maxAlpha: 0.92,
  durationMs: 700,
});

/**
 * Returns a pre-allocated, frozen minimap terrain/canopy palette for the active season.
 * Spring preserves the exact original baseline colors.
 */
export function resolveMinimapSeasonPalette(season?: Season): MinimapSeasonPalette {
  switch (season) {
    case Season.SUMMER:
      return SUMMER_PALETTE;
    case Season.AUTUMN:
      return AUTUMN_PALETTE;
    case Season.WINTER:
      return WINTER_PALETTE;
    case Season.SPRING:
    default:
      return SPRING_PALETTE;
  }
}

/**
 * Returns a pre-allocated, frozen minimap footprint & ring style for an emergent district.
 */
export function resolveDistrictMinimapStyle(
  archetype: DistrictArchetype,
  status: DistrictStatus,
): MinimapDistrictStyle {
  const byArchetype =
    typeof archetype === 'string' && Object.prototype.hasOwnProperty.call(STATUS_STYLE_TABLE, archetype)
      ? STATUS_STYLE_TABLE[archetype]
      : STATUS_STYLE_TABLE.civic;
  return typeof status === 'string' && Object.prototype.hasOwnProperty.call(byArchetype, status)
    ? byArchetype[status]
    : byArchetype.stable;
}

/**
 * Returns a pre-allocated, frozen minimap dot style for an active logistics caravan.
 * Escorted player convoys receive a cyan shield ring so escort coverage is legible at realm scale.
 */
export function resolveCaravanMinimapStyle(
  owner: number,
  disrupted: boolean,
  escorted = false,
): MinimapCaravanStyle {
  if (disrupted) return CARAVAN_DISRUPTED;
  if (owner === 0) {
    return escorted ? CARAVAN_PLAYER_ESCORTED : CARAVAN_PLAYER;
  }
  return CARAVAN_OTHER;
}

/**
 * Returns a pre-allocated, frozen live-overlay pulse style for a realm settlement.
 * Only `under_attack` and `raided` settlements emit alert pulses.
 */
export function resolveSettlementPulseStyle(status: SettlementStatus): MinimapAlertPulseStyle {
  if (status === 'under_attack') return SETTLEMENT_UNDER_ATTACK_PULSE;
  if (status === 'raided') return SETTLEMENT_RAIDED_PULSE;
  return NO_ALERT_PULSE;
}

/**
 * Returns a pre-allocated, frozen live-overlay pulse style for an active convoy ambush site.
 */
export function resolveAmbushPulseStyle(isRegional: boolean): MinimapAlertPulseStyle {
  return isRegional ? AMBUSH_REGIONAL_PULSE : AMBUSH_LOCAL_PULSE;
}

/**
 * Returns a pre-allocated, frozen live-overlay pulse style for the player's Town Bell shelter alarm.
 */
export function resolveTownBellPulseStyle(active: boolean): MinimapAlertPulseStyle {
  return active ? TOWN_BELL_PULSE : NO_ALERT_PULSE;
}

/**
 * Returns a pre-allocated, frozen confirmation-ring style for a minimap move order.
 * Shift-queued waypoints use a distinct gold ring versus emerald for immediate march orders.
 */
export function resolveMoveOrderPingStyle(queued: boolean): MinimapMovePingStyle {
  return queued ? QUEUED_MOVE_ORDER_PING : MOVE_ORDER_PING;
}
