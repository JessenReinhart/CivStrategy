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

export interface RealmConvoyAmbushAlert {
  readonly routeId: string;
  readonly x: number;
  readonly y: number;
  readonly isRegional: boolean;
  readonly remainingMs: number;
}

export interface RealmConvoySecuritySnapshot {
  readonly activeConvoys: number;
  readonly escortedConvoys: number;
  readonly escortedRouteIds: readonly string[];
  readonly activeAmbushes: readonly RealmConvoyAmbushAlert[];
}

export type RouteSecurityStatus = 'ambushed' | 'raided' | 'escorted' | 'unescorted';

export interface RouteFocusTarget {
  readonly x: number;
  readonly y: number;
  readonly isAmbush: boolean;
}

export interface ConvoyLogisticsSummary {
  readonly activeConvoys: number;
  readonly escortedConvoys: number;
  readonly activeAmbushCount: number;
  readonly label: string;
  readonly tone: 'danger' | 'escorted' | 'neutral';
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
function nonNegativeFinite(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function finiteOrDefault(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function safeAxisMidpoint(a: number, b: number): number {
  const aOk = Number.isFinite(a);
  const bOk = Number.isFinite(b);
  if (aOk && bOk) return (a + b) / 2;
  if (aOk) return a;
  if (bOk) return b;
  return 0;
}

export function resolveRouteMidpoint(
  route: Pick<InterSettlementRoute, 'fromX' | 'fromY' | 'toX' | 'toY'>,
): RouteMidpoint {
  return {
    x: safeAxisMidpoint(route.fromX, route.toX),
    y: safeAxisMidpoint(route.fromY, route.toY),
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
  const foodPerTick =
    nonNegativeFinite(districtBonuses?.foodBonusPerTick) +
    nonNegativeFinite(realmBonuses?.foodBonusPerTick);
  const woodPerTick =
    nonNegativeFinite(districtBonuses?.woodBonusPerTick) +
    nonNegativeFinite(realmBonuses?.woodBonusPerTick);
  const goldPerTick =
    nonNegativeFinite(districtBonuses?.goldBonusPerTick) +
    nonNegativeFinite(realmBonuses?.goldBonusPerTick);
  const happinessBonus =
    nonNegativeFinite(districtBonuses?.happinessBonus) +
    nonNegativeFinite(realmBonuses?.happinessBonus);

  // EconomySystem adds each training source's bonus (district + fort + armaments)
  // instead of multiplying the multipliers, so mirror that additive rule here.
  const districtTrainingBonus = Math.max(
    0,
    finiteOrDefault(districtBonuses?.trainingSpeedMultiplier, 1.0) - 1.0,
  );
  const realmTrainingBonus = Math.max(
    0,
    finiteOrDefault(realmBonuses?.trainingSpeedMultiplier, 1.0) - 1.0,
  );
  const combinedTrainingMult = 1.0 + districtTrainingBonus + realmTrainingBonus;
  const trainingSpeedBonusPct = Math.round((combinedTrainingMult - 1.0) * 100);

  const suppliedFortCount = Math.round(nonNegativeFinite(realmBonuses?.suppliedFortCount));
  const thrivingDistrictCount = Math.round(nonNegativeFinite(districtBonuses?.thrivingCount));
  const activeSatelliteCount = Math.round(nonNegativeFinite(realmBonuses?.activeSatelliteCount));
  const disruptedCount =
    Math.round(nonNegativeFinite(districtBonuses?.disruptedCount)) +
    Math.round(nonNegativeFinite(realmBonuses?.disruptedSatelliteCount));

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
        (DISTRICT_URGENCY_RANK[a.district.status] ?? 99) -
        (DISTRICT_URGENCY_RANK[b.district.status] ?? 99);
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
        (SATELLITE_URGENCY_RANK[a.settlement.status] ?? 99) -
        (SATELLITE_URGENCY_RANK[b.settlement.status] ?? 99);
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
 * Classifies an inter-settlement supply route's live security posture using
 * active ambush markers, route disruption state, and live escort coverage.
 */
export function resolveRouteSecurityStatus(
  route: Pick<InterSettlementRoute, 'id' | 'disrupted'>,
  convoySecurity?: RealmConvoySecuritySnapshot,
): RouteSecurityStatus {
  if (convoySecurity?.activeAmbushes.some((site) => site.routeId === route.id)) {
    return 'ambushed';
  }
  if (route.disrupted) {
    return 'raided';
  }
  if (convoySecurity?.escortedRouteIds.includes(route.id)) {
    return 'escorted';
  }
  return 'unescorted';
}

/**
 * Resolves the best camera focus target for a regional supply route: jumps
 * directly to an active ambush skirmish when present, otherwise pans to the
 * route midpoint.
 */
export function resolveRouteFocusTarget(
  route: Pick<InterSettlementRoute, 'id' | 'fromX' | 'fromY' | 'toX' | 'toY'>,
  convoySecurity?: RealmConvoySecuritySnapshot,
): RouteFocusTarget {
  const ambush = convoySecurity?.activeAmbushes.find((site) => site.routeId === route.id);
  if (ambush && Number.isFinite(ambush.x) && Number.isFinite(ambush.y)) {
    return { x: ambush.x, y: ambush.y, isAmbush: true };
  }
  const midpoint = resolveRouteMidpoint(route);
  return { x: midpoint.x, y: midpoint.y, isAmbush: false };
}

/**
 * Summarizes live player convoy escort coverage and active ambushes into a
 * compact security pill for the Realm Supply Routes section.
 */
export function buildConvoyLogisticsSummary(
  convoySecurity?: RealmConvoySecuritySnapshot,
): ConvoyLogisticsSummary | null {
  if (!convoySecurity) return null;
  const activeConvoys = Math.round(nonNegativeFinite(convoySecurity.activeConvoys));
  const escortedConvoys = Math.min(
    activeConvoys,
    Math.round(nonNegativeFinite(convoySecurity.escortedConvoys)),
  );
  const activeAmbushCount = convoySecurity.activeAmbushes.length;
  if (activeConvoys === 0 && activeAmbushCount === 0) return null;

  if (activeAmbushCount > 0) {
    return {
      activeConvoys,
      escortedConvoys,
      activeAmbushCount,
      label: `${activeAmbushCount} ${activeAmbushCount === 1 ? 'Ambush' : 'Ambushes'}`,
      tone: 'danger',
    };
  }
  if (escortedConvoys > 0) {
    return {
      activeConvoys,
      escortedConvoys,
      activeAmbushCount: 0,
      label: `${escortedConvoys}/${activeConvoys} Escorted`,
      tone: 'escorted',
    };
  }
  return {
    activeConvoys,
    escortedConvoys: 0,
    activeAmbushCount: 0,
    label: `${activeConvoys} Unescorted`,
    tone: 'neutral',
  };
}

/**
 * Resolves the compact alert badge for the collapsed `[N] Realm` HUD button,
 * distinguishing direct settlement/district attacks from raided supply routes.
 */
export function resolveRealmAlertBadge(
  districts: readonly EmergentDistrict[],
  realm?: RealmOverview,
  convoySecurity?: RealmConvoySecuritySnapshot,
): RealmAlertBadge {
  let underAttackDistricts = 0;
  for (let i = 0; i < districts.length; i++) {
    if (districts[i].status === 'under_attack') underAttackDistricts++;
  }
  let underAttackSettlements = 0;
  const settlements = realm?.settlements;
  if (settlements) {
    for (let i = 0; i < settlements.length; i++) {
      if (settlements[i].status === 'under_attack') underAttackSettlements++;
    }
  }
  const raidedRoutes = Math.round(nonNegativeFinite(realm?.raidedRoutes));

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

  const ambushCount = convoySecurity?.activeAmbushes.length ?? 0;
  if (ambushCount > 0) {
    return {
      kind: 'route_raid',
      label: `${ambushCount} AMBUSH`,
      title: `${ambushCount} active convoy ${ambushCount === 1 ? 'ambush' : 'ambushes'}`,
      count: ambushCount,
    };
  }

  return {
    kind: 'none',
    label: '',
    title: '',
    count: 0,
  };
}
