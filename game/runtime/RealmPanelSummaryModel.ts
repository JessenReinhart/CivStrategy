import type {
  DistrictBonusSummary,
  DistrictStatus,
  EmergentDistrict,
} from './EmergentDistrictModel';
import type {
  InterSettlementRoute,
  RealmOverview,
  RealmSatelliteBonuses,
  RealmSettlement,
  RegionalCargoType,
  SettlementStatus,
} from './RealmSettlementModel';

export type RealmYieldTone = 'food' | 'wood' | 'gold' | 'happiness' | 'military' | 'fort';

export interface RealmYieldChip {
  readonly id: string;
  readonly label: string;
  readonly tone: RealmYieldTone;
}

export interface CombinedRealmYieldSummary {
  readonly foodPerTick: number;
  readonly woodPerTick: number;
  readonly goldPerTick: number;
  readonly happinessBonus: number;
  readonly trainingSpeedBonusPct: number;
  readonly suppliedFortCount: number;
  readonly thrivingDistrictCount: number;
  readonly activeSatelliteCount: number;
  readonly disruptedCount: number;
  readonly chips: readonly RealmYieldChip[];
  readonly hasAnySignal: boolean;
}

export interface RealmAlertBadge {
  readonly kind: 'none' | 'raid' | 'route_raid';
  readonly label: string;
  readonly title: string;
  readonly count: number;
}

export interface RouteMidpoint {
  readonly x: number;
  readonly y: number;
}

const CARGO_LABEL: Record<RegionalCargoType, string> = {
  food: 'Food',
  wood: 'Wood',
  goods: 'Goods',
  military: 'Military',
};

const DISTRICT_URGENCY_RANK: Record<DistrictStatus, number> = {
  under_attack: 0,
  damaged: 1,
  thriving: 2,
  stable: 3,
};

const SATELLITE_URGENCY_RANK: Record<SettlementStatus, number> = {
  under_attack: 0,
  raided: 1,
  connected: 2,
  isolated: 3,
};

/**
 * Human-readable cargo label for a regional inter-settlement supply route.
 */
export function getRegionalCargoLabel(cargo: RegionalCargoType): string {
  return CARGO_LABEL[cargo] ?? 'Goods';
}

/**
 * Computes the world-space midpoint of a regional supply route so the camera
 * can pan directly to the convoy corridor (or ambush zone when raided).
 */
export function resolveRouteMidpoint(
  route: Pick<InterSettlementRoute, 'fromX' | 'fromY' | 'toX' | 'toY'>,
): RouteMidpoint {
  return {
    x: (route.fromX + route.toX) / 2,
    y: (route.fromY + route.toY) / 2,
  };
}

/**
 * Aggregates thriving district bonuses and supplied satellite settlement bonuses
 * into a single concise yield summary for the Realm & Districts HUD panel.
 */
export function buildCombinedRealmYieldSummary(
  districtBonuses?: DistrictBonusSummary,
  realmBonuses?: RealmSatelliteBonuses,
): CombinedRealmYieldSummary {
  const foodPerTick = (districtBonuses?.foodBonusPerTick ?? 0) + (realmBonuses?.foodBonusPerTick ?? 0);
  const woodPerTick = (districtBonuses?.woodBonusPerTick ?? 0) + (realmBonuses?.woodBonusPerTick ?? 0);
  const goldPerTick = (districtBonuses?.goldBonusPerTick ?? 0) + (realmBonuses?.goldBonusPerTick ?? 0);
  const happinessBonus = (districtBonuses?.happinessBonus ?? 0) + (realmBonuses?.happinessBonus ?? 0);

  const districtTrainingMult = districtBonuses?.trainingSpeedMultiplier ?? 1.0;
  const realmTrainingMult = realmBonuses?.trainingSpeedMultiplier ?? 1.0;
  const combinedTrainingMult = Math.max(1.0, districtTrainingMult * realmTrainingMult);
  const trainingSpeedBonusPct = Math.round((combinedTrainingMult - 1.0) * 100);

  const suppliedFortCount = realmBonuses?.suppliedFortCount ?? 0;
  const thrivingDistrictCount = districtBonuses?.thrivingCount ?? 0;
  const activeSatelliteCount = realmBonuses?.activeSatelliteCount ?? 0;
  const disruptedCount =
    (districtBonuses?.disruptedCount ?? 0) + (realmBonuses?.disruptedSatelliteCount ?? 0);

  const chips: RealmYieldChip[] = [];
  if (foodPerTick > 0) {
    chips.push({ id: 'food', label: `+${foodPerTick} Food/s`, tone: 'food' });
  }
  if (woodPerTick > 0) {
    chips.push({ id: 'wood', label: `+${woodPerTick} Wood/s`, tone: 'wood' });
  }
  if (goldPerTick > 0) {
    chips.push({ id: 'gold', label: `+${goldPerTick} Gold/s`, tone: 'gold' });
  }
  if (happinessBonus > 0) {
    chips.push({ id: 'happiness', label: `+${happinessBonus} Happiness`, tone: 'happiness' });
  }
  if (trainingSpeedBonusPct > 0) {
    chips.push({ id: 'training', label: `+${trainingSpeedBonusPct}% Training`, tone: 'military' });
  }
  if (suppliedFortCount > 0) {
    chips.push({
      id: 'forts',
      label: `${suppliedFortCount} ${suppliedFortCount === 1 ? 'Fort' : 'Forts'}`,
      tone: 'fort',
    });
  }

  return {
    foodPerTick,
    woodPerTick,
    goldPerTick,
    happinessBonus,
    trainingSpeedBonusPct,
    suppliedFortCount,
    thrivingDistrictCount,
    activeSatelliteCount,
    disruptedCount,
    chips,
    hasAnySignal: chips.length > 0 || disruptedCount > 0,
  };
}

/**
 * Orders districts by operational urgency (Under Attack -> Damaged -> Thriving -> Stable)
 * while preserving deterministic relative order within the same status.
 */
export function sortDistrictsByUrgency(
  districts: readonly EmergentDistrict[],
): EmergentDistrict[] {
  return districts
    .map((district, index) => ({ district, index }))
    .sort((a, b) => {
      const rankDelta =
        DISTRICT_URGENCY_RANK[a.district.status] - DISTRICT_URGENCY_RANK[b.district.status];
      if (rankDelta !== 0) return rankDelta;
      return a.index - b.index;
    })
    .map((entry) => entry.district);
}

/**
 * Keeps the Capital anchored first (unless another settlement is under direct attack)
 * and sorts satellite settlements by operational urgency (Under Attack -> Raided -> Supplied -> Isolated).
 */
export function sortSettlementsByUrgency(
  settlements: readonly RealmSettlement[],
): RealmSettlement[] {
  return settlements
    .map((settlement, index) => ({ settlement, index }))
    .sort((a, b) => {
      const aCapital = a.settlement.role === 'capital';
      const bCapital = b.settlement.role === 'capital';
      if (aCapital !== bCapital) {
        if (aCapital && b.settlement.status !== 'under_attack') return -1;
        if (bCapital && a.settlement.status !== 'under_attack') return 1;
      }
      const rankDelta =
        SATELLITE_URGENCY_RANK[a.settlement.status] - SATELLITE_URGENCY_RANK[b.settlement.status];
      if (rankDelta !== 0) return rankDelta;
      return a.index - b.index;
    })
    .map((entry) => entry.settlement);
}

/**
 * Orders regional supply routes so raided corridors always surface first for
 * immediate player intervention, preserving deterministic order otherwise.
 */
export function sortRegionalRoutesByUrgency(
  routes: readonly InterSettlementRoute[],
): InterSettlementRoute[] {
  return routes
    .map((route, index) => ({ route, index }))
    .sort((a, b) => {
      if (a.route.disrupted !== b.route.disrupted) {
        return a.route.disrupted ? -1 : 1;
      }
      return a.index - b.index;
    })
    .map((entry) => entry.route);
}

/**
 * Resolves the compact alert badge for the collapsed `[N] Realm` HUD button,
 * distinguishing direct settlement/district attacks from raided supply routes.
 */
export function resolveRealmAlertBadge(
  districts: readonly EmergentDistrict[],
  realm?: RealmOverview,
): RealmAlertBadge {
  const underAttackDistricts = districts.filter((d) => d.status === 'under_attack').length;
  const underAttackSettlements = (realm?.settlements ?? []).filter(
    (s) => s.status === 'under_attack',
  ).length;
  const raidedRoutes = realm?.raidedRoutes ?? 0;

  const directAttackCount = underAttackDistricts + underAttackSettlements;
  if (directAttackCount > 0) {
    const routeSuffix =
      raidedRoutes > 0
        ? ` and ${raidedRoutes} raided supply ${raidedRoutes === 1 ? 'route' : 'routes'}`
        : '';
    return {
      kind: 'raid',
      label: `${directAttackCount} RAID`,
      title: `${directAttackCount} ${directAttackCount === 1 ? 'location' : 'locations'} under attack${routeSuffix}`,
      count: directAttackCount,
    };
  }

  if (raidedRoutes > 0) {
    return {
      kind: 'route_raid',
      label: `${raidedRoutes} ROUTE`,
      title: `${raidedRoutes} regional supply ${raidedRoutes === 1 ? 'route is' : 'routes are'} raided`,
      count: raidedRoutes,
    };
  }

  return {
    kind: 'none',
    label: '',
    title: '',
    count: 0,
  };
}
