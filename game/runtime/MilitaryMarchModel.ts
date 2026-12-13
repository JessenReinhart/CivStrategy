import { Season, UnitType } from '../../types';

/**
 * Minimum interval (ms) between emergent road traffic stamps per marching unit.
 * Keeps campaign road wear smooth while capping writes during large army moves.
 */
export const MILITARY_ROAD_STAMP_INTERVAL_MS = 700;

/**
 * Road speed multiplier at or above which the surface is treated as a paved
 * Roman stone road (aligned with `RoadTier.PAVED_ROAD = 1.22` and
 * `PAVED_ROAD_MULTIPLIER_THRESHOLD = 1.2`).
 */
export const MILITARY_PAVED_ROAD_THRESHOLD = 1.2;

export const MILITARY_INFANTRY_TRAFFIC_HEAT = 0.24;
export const MILITARY_MOUNTED_TRAFFIC_HEAT = 0.42;
export const MILITARY_SIEGE_TRAFFIC_HEAT = 0.55;

/**
 * Returns emergent road traffic heat stamped by a marching military unit.
 * Heavy siege engines and mounted cavalry/chariots carve campaign roads faster
 * than infantry, while non-military entities (villagers/animals) return 0
 * because their own systems govern their traffic.
 */
export function resolveMilitaryRoadTrafficHeat(unitType: UnitType | undefined): number {
  switch (unitType) {
    case UnitType.RAM:
      return MILITARY_SIEGE_TRAFFIC_HEAT;
    case UnitType.CAVALRY:
    case UnitType.CHARIOT:
      return MILITARY_MOUNTED_TRAFFIC_HEAT;
    case UnitType.PIKESMAN:
    case UnitType.LEGION:
    case UnitType.ARCHER:
    case UnitType.SLINGER:
    case UnitType.AXEMAN:
    case UnitType.HOPLITE:
      return MILITARY_INFANTRY_TRAFFIC_HEAT;
    default:
      return 0;
  }
}

/**
 * Pure zero-allocation seasonal marching speed multiplier.
 *
 * Preserves an exact `1.0x` baseline when `season` is absent, Summer, or Autumn
 * so standard combat balance and deterministic tests remain unchanged. In
 * Spring thaw mud and Winter snowdrifts, unpaved terrain slows marching
 * formations (especially heavy siege and mounted troops), while mature paved
 * Roman stone roads preserve rapid strategic mobilization.
 */
export function resolveMilitaryWeatherSpeedMultiplier(
  season: Season | undefined,
  roadSpeedMult: number,
  unitType?: UnitType,
): number {
  if (!season || season === Season.SUMMER || season === Season.AUTUMN) {
    return 1.0;
  }

  const isPaved = Number.isFinite(roadSpeedMult) && roadSpeedMult >= MILITARY_PAVED_ROAD_THRESHOLD;
  const isSiege = unitType === UnitType.RAM;
  const isMounted = unitType === UnitType.CAVALRY || unitType === UnitType.CHARIOT;

  if (season === Season.SPRING) {
    if (isPaved) return 1.0;
    return isSiege ? 0.90 : 0.95;
  }

  if (season === Season.WINTER) {
    if (isPaved) return 0.97;
    if (isSiege) return 0.84;
    if (isMounted) return 0.88;
    return 0.90;
  }

  return 1.0;
}
