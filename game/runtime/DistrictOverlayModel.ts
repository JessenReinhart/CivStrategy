import type { DistrictArchetype, DistrictStatus, EmergentDistrict } from './EmergentDistrictModel';
import type {
  InterSettlementRoute,
  RealmOverview,
  RealmSettlement,
  RegionalCargoType,
  SettlementRole,
  SettlementStatus,
} from './RealmSettlementModel';

/**
 * Ground overlay depth: sits cleanly above baked terrain (-10000) and emergent
 * roads (-9998.5) while staying beneath contextual props (-9998.2), buildings,
 * units, and floating banners.
 */
export const TERRITORY_OVERLAY_DEPTH = -9998.35;

/**
 * Throttled redraw cadence (ms) when at least one district, settlement, or
 * supply route is actively pulsing from a raid or battle.
 */
export const OVERLAY_PULSE_INTERVAL_MS = 100;

const MIN_WORLD_RADIUS = 48;
const MAX_WORLD_RADIUS = 900;
const DEFAULT_WORLD_RADIUS = 140;
const MAX_DASH_SEGMENTS = 128;

export interface IsoEllipseRadii {
  readonly isoRadiusX: number;
  readonly isoRadiusY: number;
}

export interface DistrictRingStyle extends IsoEllipseRadii {
  readonly strokeColor: number;
  readonly fillColor: number;
  readonly strokeAlpha: number;
  readonly fillAlpha: number;
  readonly lineWidth: number;
  readonly accentInnerRing: boolean;
}

export interface SettlementRingStyle extends IsoEllipseRadii {
  readonly strokeColor: number;
  readonly fillColor: number;
  readonly strokeAlpha: number;
  readonly fillAlpha: number;
  readonly lineWidth: number;
}

export interface RegionalRouteStyle {
  readonly strokeColor: number;
  readonly strokeAlpha: number;
  readonly lineWidth: number;
  readonly dashLength: number;
  readonly gapLength: number;
  readonly phaseOffset: number;
  readonly disrupted: boolean;
}

export interface DashedSegment {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

const ARCHETYPE_RING_COLOR: Record<DistrictArchetype, number> = {
  civic: 0xeab308,
  market: 0xf59e0b,
  craftsmen: 0xd97706,
  farmlands: 0x84cc16,
  residential: 0xd6d3d1,
  military: 0x94a3b8,
};

const SETTLEMENT_ROLE_RING_COLOR: Record<SettlementRole, number> = {
  capital: 0xf59e0b,
  fort: 0x93c5fd,
  port: 0x38bdf8,
  mining_settlement: 0xfbbf24,
  farming_settlement: 0xa3e635,
  satellite_village: 0xfde68a,
};

const CARGO_ROUTE_COLOR: Record<RegionalCargoType, number> = {
  food: 0xd9f99d,
  wood: 0xd97706,
  goods: 0xfcd34d,
  military: 0xf87171,
};

const STATUS_UNDER_ATTACK_COLOR = 0xef4444;
const STATUS_DAMAGED_OR_RAIDED_COLOR = 0xf97316;
const STATUS_ISOLATED_COLOR = 0x94a3b8;
const THRIVING_GOLD_COLOR = 0xfbbf24;

function normalizeWave(pulsePhase: number): number {
  const safePhase = Number.isFinite(pulsePhase) ? pulsePhase : 0;
  return 0.5 + 0.5 * Math.sin(safePhase);
}

/**
 * Projects a world-space circle radius into isometric semi-axes matching
 * `toIso(x, y) = (x - y, (x + y) * 0.5)`:
 * a world circle of radius R becomes an ellipse with rx = R * sqrt(2) and
 * ry = R * sqrt(2) * 0.5.
 */
export function projectWorldRadiusToIsoEllipse(worldRadius: number): IsoEllipseRadii {
  const safeRadius = Number.isFinite(worldRadius) ? worldRadius : DEFAULT_WORLD_RADIUS;
  const clamped = Math.min(MAX_WORLD_RADIUS, Math.max(MIN_WORLD_RADIUS, safeRadius));
  const isoRadiusX = clamped * Math.SQRT2;
  return {
    isoRadiusX,
    isoRadiusY: isoRadiusX * 0.5,
  };
}

/**
 * Computes global overlay opacity from camera zoom and user visibility toggle.
 * Crisp at strategic overview zoom, subtle during standard RTS play, and softly
 * receded when zoomed tight for street-level micro.
 */
export function resolveOverlayZoomOpacity(zoom: number, visible: boolean): number {
  if (!visible) return 0;
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  if (z <= 0.72) return 0.95;
  if (z <= 1.2) {
    const t = (z - 0.72) / (1.2 - 0.72);
    return 0.95 + (0.58 - 0.95) * t;
  }
  if (z <= 1.55) {
    const t = (z - 1.2) / (1.55 - 1.2);
    return 0.58 + (0.14 - 0.58) * t;
  }
  return 0.14;
}

/**
 * Resolves diegetic ground-ring styling for an emergent district based on its
 * archetype, operational status, prosperity, and current pulse phase.
 */
export function resolveDistrictRingStyle(
  district: Pick<EmergentDistrict, 'archetype' | 'status' | 'radius' | 'prosperity'>,
  pulsePhase = 0,
): DistrictRingStyle {
  const { isoRadiusX, isoRadiusY } = projectWorldRadiusToIsoEllipse(district.radius);
  const baseColor = ARCHETYPE_RING_COLOR[district.archetype] ?? ARCHETYPE_RING_COLOR.residential;
  const status: DistrictStatus = district.status;
  const wave = normalizeWave(pulsePhase);

  if (status === 'under_attack') {
    return {
      isoRadiusX,
      isoRadiusY,
      strokeColor: STATUS_UNDER_ATTACK_COLOR,
      fillColor: STATUS_UNDER_ATTACK_COLOR,
      strokeAlpha: 0.52 + 0.34 * wave,
      fillAlpha: 0.1 + 0.08 * wave,
      lineWidth: 2.6,
      accentInnerRing: true,
    };
  }

  if (status === 'damaged') {
    return {
      isoRadiusX,
      isoRadiusY,
      strokeColor: STATUS_DAMAGED_OR_RAIDED_COLOR,
      fillColor: STATUS_DAMAGED_OR_RAIDED_COLOR,
      strokeAlpha: 0.4 + 0.16 * wave,
      fillAlpha: 0.07,
      lineWidth: 2.1,
      accentInnerRing: false,
    };
  }

  if (status === 'thriving') {
    const highlightColor =
      district.archetype === 'civic' || district.archetype === 'market'
        ? THRIVING_GOLD_COLOR
        : baseColor;
    // EmergentDistrictModel reports prosperity on a 0..100 scale.
    const prosperityPercent = Number.isFinite(district.prosperity)
      ? Math.max(0, Math.min(100, district.prosperity))
      : 0;
    const prosperityBoost = Math.min(0.06, Math.max(0, (prosperityPercent / 100 - 0.7) * 0.2));
    return {
      isoRadiusX,
      isoRadiusY,
      strokeColor: highlightColor,
      fillColor: highlightColor,
      strokeAlpha: 0.44 + prosperityBoost,
      fillAlpha: 0.075,
      lineWidth: 2.0,
      accentInnerRing: true,
    };
  }

  return {
    isoRadiusX,
    isoRadiusY,
    strokeColor: baseColor,
    fillColor: baseColor,
    strokeAlpha: 0.3,
    fillAlpha: 0.045,
    lineWidth: 1.5,
    accentInnerRing: false,
  };
}

/**
 * Resolves strategic territory/control ring styling for a satellite settlement
 * (or fort/port) derived from its role and live security status.
 */
export function resolveSettlementControlRingStyle(
  settlement: Pick<RealmSettlement, 'role' | 'status' | 'radius'>,
  pulsePhase = 0,
): SettlementRingStyle {
  const { isoRadiusX, isoRadiusY } = projectWorldRadiusToIsoEllipse(settlement.radius);
  const roleColor = SETTLEMENT_ROLE_RING_COLOR[settlement.role] ?? SETTLEMENT_ROLE_RING_COLOR.satellite_village;
  const status: SettlementStatus = settlement.status;
  const wave = normalizeWave(pulsePhase);

  if (status === 'under_attack') {
    return {
      isoRadiusX,
      isoRadiusY,
      strokeColor: STATUS_UNDER_ATTACK_COLOR,
      fillColor: STATUS_UNDER_ATTACK_COLOR,
      strokeAlpha: 0.55 + 0.35 * wave,
      fillAlpha: 0.09 + 0.07 * wave,
      lineWidth: 2.8,
    };
  }

  if (status === 'raided') {
    return {
      isoRadiusX,
      isoRadiusY,
      strokeColor: STATUS_DAMAGED_OR_RAIDED_COLOR,
      fillColor: STATUS_DAMAGED_OR_RAIDED_COLOR,
      strokeAlpha: 0.46 + 0.24 * wave,
      fillAlpha: 0.07,
      lineWidth: 2.3,
    };
  }

  if (status === 'isolated') {
    return {
      isoRadiusX,
      isoRadiusY,
      strokeColor: STATUS_ISOLATED_COLOR,
      fillColor: STATUS_ISOLATED_COLOR,
      strokeAlpha: 0.28,
      fillAlpha: 0.03,
      lineWidth: 1.6,
    };
  }

  return {
    isoRadiusX,
    isoRadiusY,
    strokeColor: roleColor,
    fillColor: roleColor,
    strokeAlpha: 0.42,
    fillAlpha: 0.055,
    lineWidth: 2.0,
  };
}

/**
 * Resolves dashed corridor styling for an inter-settlement supply route.
 */
export function resolveRegionalRouteStyle(
  route: Pick<InterSettlementRoute, 'cargo' | 'disrupted'>,
  pulsePhase = 0,
): RegionalRouteStyle {
  const wave = normalizeWave(pulsePhase);
  if (route.disrupted) {
    const safePhase = Number.isFinite(pulsePhase) ? Math.abs(pulsePhase) : 0;
    return {
      strokeColor: STATUS_UNDER_ATTACK_COLOR,
      strokeAlpha: 0.5 + 0.32 * wave,
      lineWidth: 2.4,
      dashLength: 10,
      gapLength: 10,
      phaseOffset: (safePhase * 12) % 20,
      disrupted: true,
    };
  }

  return {
    strokeColor: CARGO_ROUTE_COLOR[route.cargo] ?? CARGO_ROUTE_COLOR.goods,
    strokeAlpha: 0.38,
    lineWidth: 1.75,
    dashLength: 14,
    gapLength: 10,
    phaseOffset: 0,
    disrupted: false,
  };
}

/**
 * Returns true only when at least one district, satellite settlement, or
 * regional supply route needs animated warning pulse redraws. When false,
 * peaceful frames incur zero overlay redraw cost.
 */
export function needsOverlayPulse(
  districts: readonly Pick<EmergentDistrict, 'status'>[],
  realm: Pick<RealmOverview, 'settlements' | 'regionalRoutes'>,
): boolean {
  for (let i = 0; i < districts.length; i++) {
    const status = districts[i].status;
    if (status === 'under_attack' || status === 'damaged') return true;
  }
  for (let i = 0; i < realm.settlements.length; i++) {
    const s = realm.settlements[i];
    if (s.role === 'capital') continue;
    if (s.status === 'under_attack' || s.status === 'raided') return true;
  }
  for (let i = 0; i < realm.regionalRoutes.length; i++) {
    if (realm.regionalRoutes[i].disrupted) return true;
  }
  return false;
}

/**
 * Samples deterministic dashed line segments along an isometric polyline
 * between `(fromX, fromY)` and `(toX, toY)`.
 */
export function sampleDashedIsoPolyline(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  dashLength: number,
  gapLength: number,
  phaseOffset = 0,
): DashedSegment[] {
  if (
    !Number.isFinite(fromX) ||
    !Number.isFinite(fromY) ||
    !Number.isFinite(toX) ||
    !Number.isFinite(toY) ||
    !Number.isFinite(dashLength) ||
    !Number.isFinite(gapLength) ||
    dashLength <= 0 ||
    gapLength < 0
  ) {
    return [];
  }

  const dx = toX - fromX;
  const dy = toY - fromY;
  const totalLen = Math.hypot(dx, dy);
  if (totalLen < 1) return [];

  const ux = dx / totalLen;
  const uy = dy / totalLen;
  const period = dashLength + gapLength;
  const safeOffset = Number.isFinite(phaseOffset) ? ((phaseOffset % period) + period) % period : 0;

  const segments: DashedSegment[] = [];
  let cursor = -safeOffset;

  while (cursor < totalLen && segments.length < MAX_DASH_SEGMENTS) {
    const start = Math.max(0, cursor);
    const end = Math.min(totalLen, cursor + dashLength);
    if (end - start > 0.5) {
      segments.push({
        x1: fromX + ux * start,
        y1: fromY + uy * start,
        x2: fromX + ux * end,
        y2: fromY + uy * end,
      });
    }
    cursor += period;
  }

  return segments;
}
