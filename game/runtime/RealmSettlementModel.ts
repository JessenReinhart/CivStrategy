import { BuildingType } from '../../types';

export type SettlementRole =
  | 'capital'
  | 'satellite_village'
  | 'farming_settlement'
  | 'mining_settlement'
  | 'fort'
  | 'port';

export type SettlementStatus = 'connected' | 'raided' | 'under_attack' | 'isolated';

export type RegionalCargoType = 'food' | 'wood' | 'goods' | 'military';

export interface RealmBuildingInput {
  readonly type: BuildingType;
  readonly x: number;
  readonly y: number;
  readonly owner: number;
  readonly active?: boolean;
  readonly hp?: number;
  readonly maxHp?: number;
}

export interface RealmUnitInput {
  readonly x: number;
  readonly y: number;
  readonly owner: number;
  readonly active?: boolean;
  readonly hp?: number;
  readonly isMilitary?: boolean;
}

export interface RealmSettlement {
  readonly id: string;
  readonly owner: number;
  readonly role: SettlementRole;
  readonly name: string;
  readonly defaultName?: string;
  readonly isCustomNamed?: boolean;
  readonly centroid: { readonly x: number; readonly y: number };
  readonly anchor: { readonly x: number; readonly y: number };
  readonly radius: number;
  readonly buildingCount: number;
  readonly militaryGarrison: number;
  readonly status: SettlementStatus;
}

export interface InterSettlementRoute {
  readonly id: string;
  readonly owner: number;
  readonly fromSettlementId: string;
  readonly toSettlementId: string;
  readonly fromName: string;
  readonly toName: string;
  readonly cargo: RegionalCargoType;
  readonly fromX: number;
  readonly fromY: number;
  readonly toX: number;
  readonly toY: number;
  readonly distance: number;
  readonly disrupted: boolean;
}

export interface RealmOverview {
  readonly settlements: readonly RealmSettlement[];
  readonly regionalRoutes: readonly InterSettlementRoute[];
  readonly satelliteCount: number;
  readonly connectedSatellites: number;
  readonly raidedRoutes: number;
}

export interface RealmDetectionOptions {
  readonly owner?: number;
  readonly clusterRadius?: number;
  readonly maxRouteDistance?: number;
  readonly threatRadius?: number;
  readonly coastalProbeRadius?: number;
  readonly isWaterAt?: (x: number, y: number) => boolean;
  readonly disruptedRouteIds?: ReadonlySet<string>;
  readonly previousSettlements?: readonly RealmSettlement[];
  readonly customSettlementNames?: ReadonlyMap<string, string>;
}

export const SETTLEMENT_CLUSTER_RADIUS = 560;
export const REGIONAL_ROUTE_MAX_DISTANCE = 2600;
export const SETTLEMENT_THREAT_RADIUS = 260;
export const COASTAL_PROBE_RADIUS = 220;

const ROLE_DISPLAY_NAME: Record<SettlementRole, string> = {
  capital: 'Capital',
  satellite_village: 'Satellite Village',
  farming_settlement: 'Farming Settlement',
  mining_settlement: 'Mining Outpost',
  fort: 'Border Fort',
  port: 'Harbor Port',
};

const HUB_PRIORITY: Partial<Record<BuildingType, number>> = {
  [BuildingType.TOWN_CENTER]: 10,
  [BuildingType.MARKET]: 8,
  [BuildingType.CASTLE]: 7,
  [BuildingType.BARRACKS]: 6,
  [BuildingType.LUMBER_CAMP]: 5,
  [BuildingType.FARM]: 4,
  [BuildingType.HUNTERS_LODGE]: 4,
  [BuildingType.HOUSE]: 3,
};

function isStandaloneOutpostBuilding(type: BuildingType): boolean {
  return (
    type === BuildingType.TOWN_CENTER
    || type === BuildingType.CASTLE
    || type === BuildingType.BARRACKS
    || type === BuildingType.MARKET
    || type === BuildingType.LUMBER_CAMP
  );
}

function compassDirection(dx: number, dy: number): string {
  if (Math.hypot(dx, dy) < 180) return '';
  if (Math.abs(dy) >= Math.abs(dx)) {
    return dy < 0 ? 'North ' : 'South ';
  }
  return dx < 0 ? 'West ' : 'East ';
}

function isClusterCoastal(
  cx: number,
  cy: number,
  probeRadius: number,
  isWaterAt?: (x: number, y: number) => boolean,
): boolean {
  if (!isWaterAt) return false;
  for (let i = 0; i < 8; i++) {
    const angle = (i * Math.PI) / 4;
    if (isWaterAt(cx + Math.cos(angle) * probeRadius, cy + Math.sin(angle) * probeRadius)) {
      return true;
    }
  }
  return false;
}

function classifySatelliteRole(
  cluster: readonly RealmBuildingInput[],
  coastal: boolean,
): SettlementRole {
  let military = 0;
  let farming = 0;
  let mining = 0;
  let residential = 0;
  let hasPortAnchor = false;

  for (let i = 0; i < cluster.length; i++) {
    const type = cluster[i].type;
    if (type === BuildingType.CASTLE) military += 3.5;
    else if (type === BuildingType.BARRACKS) military += 2.5;
    else if (type === BuildingType.WALL) military += 0.6;
    else if (type === BuildingType.FARM || type === BuildingType.HUNTERS_LODGE) farming += 2.2;
    else if (type === BuildingType.LUMBER_CAMP) {
      mining += 2.4;
      hasPortAnchor = true;
    } else if (type === BuildingType.MARKET) {
      mining += 1.6;
      residential += 1.2;
      hasPortAnchor = true;
    } else if (type === BuildingType.HOUSE || type === BuildingType.TOWN_CENTER) {
      residential += 2.0;
      hasPortAnchor = true;
    } else if (
      type === BuildingType.CATHEDRAL
      || type === BuildingType.AMPHITHEATER
      || type === BuildingType.BATHHOUSE
      || type === BuildingType.TAVERN
      || type === BuildingType.SMALL_PARK
      || type === BuildingType.BONFIRE
    ) {
      residential += 1.2;
    }
  }

  if (coastal && hasPortAnchor && military <= Math.max(residential, mining) + 1) {
    return 'port';
  }
  if (military > 0 && military >= farming && military >= mining && military >= residential) {
    return 'fort';
  }
  if (farming > 0 && farming >= mining && farming >= residential) {
    return 'farming_settlement';
  }
  if (mining > 0 && mining >= residential) {
    return 'mining_settlement';
  }
  return 'satellite_village';
}

function pickAnchorBuilding(cluster: readonly RealmBuildingInput[]): { x: number; y: number } {
  let best = cluster[0];
  let bestPriority = HUB_PRIORITY[best.type] ?? 0;

  for (let i = 1; i < cluster.length; i++) {
    const b = cluster[i];
    const prio = HUB_PRIORITY[b.type] ?? 0;
    if (
      prio > bestPriority
      || (prio === bestPriority && (b.x < best.x || (b.x === best.x && b.y < best.y)))
    ) {
      best = b;
      bestPriority = prio;
    }
  }
  return { x: best.x, y: best.y };
}

function cargoForSatellite(
  role: SettlementRole,
  cluster: readonly RealmBuildingInput[],
): RegionalCargoType {
  if (role === 'fort') return 'military';
  if (role === 'farming_settlement') return 'food';
  if (role === 'mining_settlement') {
    for (let i = 0; i < cluster.length; i++) {
      if (cluster[i].type === BuildingType.LUMBER_CAMP) return 'wood';
    }
    return 'goods';
  }
  return 'goods';
}

export function makeRegionalRouteId(
  owner: number,
  cargo: RegionalCargoType,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
): string {
  return `regional:${owner}:${cargo}:${Math.round(fromX)},${Math.round(fromY)}->${Math.round(toX)},${Math.round(toY)}`;
}

/**
 * Pure deterministic realm-scale settlement detector (EPIC #116 Phase 7).
 *
 * Groups a faction's buildings at macro settlement scale (`560px`) into a Capital
 * plus detached Satellite Settlements (villages, farming/mining outposts, forts,
 * and coastal ports), derives inter-settlement regional supply routes, and tracks
 * garrison presence and route disruption state.
 */
export function detectRealmOverview(
  buildings: readonly RealmBuildingInput[],
  units: readonly RealmUnitInput[] = [],
  options: RealmDetectionOptions = {},
): RealmOverview {
  const owner = options.owner ?? 0;
  const clusterRadius =
    typeof options.clusterRadius === 'number' && Number.isFinite(options.clusterRadius) && options.clusterRadius > 0
      ? options.clusterRadius
      : SETTLEMENT_CLUSTER_RADIUS;
  const maxRouteDistance =
    typeof options.maxRouteDistance === 'number' && Number.isFinite(options.maxRouteDistance) && options.maxRouteDistance > 0
      ? options.maxRouteDistance
      : REGIONAL_ROUTE_MAX_DISTANCE;
  const threatRadius =
    typeof options.threatRadius === 'number' && Number.isFinite(options.threatRadius) && options.threatRadius >= 0
      ? options.threatRadius
      : SETTLEMENT_THREAT_RADIUS;
  const coastalProbeRadius =
    typeof options.coastalProbeRadius === 'number' && Number.isFinite(options.coastalProbeRadius) && options.coastalProbeRadius > 0
      ? options.coastalProbeRadius
      : COASTAL_PROBE_RADIUS;
  const disruptedRouteIds = options.disruptedRouteIds;

  const ownedBuildings: RealmBuildingInput[] = [];
  for (let i = 0; i < buildings.length; i++) {
    const b = buildings[i];
    if (b.active === false || b.owner !== owner) continue;
    if (!Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;
    if (b.hp !== undefined && (!Number.isFinite(b.hp) || b.hp <= 0)) continue;
    ownedBuildings.push(b);
  }

  if (ownedBuildings.length === 0) {
    return {
      settlements: [],
      regionalRoutes: [],
      satelliteCount: 0,
      connectedSatellites: 0,
      raidedRoutes: 0,
    };
  }

  // Deterministic ordering so clustering & capital tie-breaks are reproducible.
  ownedBuildings.sort((a, b) => (a.x - b.x) || (a.y - b.y) || a.type.localeCompare(b.type));

  const visited = new Uint8Array(ownedBuildings.length);
  const r2 = clusterRadius * clusterRadius;
  const clusters: RealmBuildingInput[][] = [];

  for (let i = 0; i < ownedBuildings.length; i++) {
    if (visited[i]) continue;
    visited[i] = 1;
    const queue = [i];
    const cluster: RealmBuildingInput[] = [];

    while (queue.length > 0) {
      const idx = queue.pop()!;
      const curr = ownedBuildings[idx];
      cluster.push(curr);

      for (let j = 0; j < ownedBuildings.length; j++) {
        if (visited[j]) continue;
        const other = ownedBuildings[j];
        const dx = curr.x - other.x;
        const dy = curr.y - other.y;
        if (dx * dx + dy * dy <= r2) {
          visited[j] = 1;
          queue.push(j);
        }
      }
    }

    if (cluster.length >= 2 || isStandaloneOutpostBuilding(cluster[0].type)) {
      clusters.push(cluster);
    }
  }

  if (clusters.length === 0) {
    return {
      settlements: [],
      regionalRoutes: [],
      satelliteCount: 0,
      connectedSatellites: 0,
      raidedRoutes: 0,
    };
  }

  // Select the Capital: cluster containing a Town Center with the most buildings,
  // or the largest cluster overall if no Town Center exists.
  let capitalIdx = 0;
  let capitalHasTc = clusters[0].some((b) => b.type === BuildingType.TOWN_CENTER);
  for (let i = 1; i < clusters.length; i++) {
    const hasTc = clusters[i].some((b) => b.type === BuildingType.TOWN_CENTER);
    if (
      (hasTc && !capitalHasTc)
      || (hasTc === capitalHasTc && clusters[i].length > clusters[capitalIdx].length)
    ) {
      capitalIdx = i;
      capitalHasTc = hasTc;
    }
  }

  // Filter active units once for friendly garrison & hostile raid checks.
  const friendlyMilitary: RealmUnitInput[] = [];
  const hostileUnits: RealmUnitInput[] = [];
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (u.active === false) continue;
    if (!Number.isFinite(u.x) || !Number.isFinite(u.y)) continue;
    if (u.hp !== undefined && (!Number.isFinite(u.hp) || u.hp <= 0)) continue;
    if (u.owner === owner) {
      if (u.isMilitary !== false) friendlyMilitary.push(u);
    } else if (u.owner >= 0) {
      hostileUnits.push(u);
    }
  }

  const rawSummaries = clusters.map((cluster, idx) => {
    let sumX = 0;
    let sumY = 0;
    for (let i = 0; i < cluster.length; i++) {
      sumX += cluster[i].x;
      sumY += cluster[i].y;
    }
    const cx = Math.round(sumX / cluster.length);
    const cy = Math.round(sumY / cluster.length);
    let maxDist = 0;
    for (let i = 0; i < cluster.length; i++) {
      const d = Math.hypot(cluster[i].x - cx, cluster[i].y - cy);
      if (d > maxDist) maxDist = d;
    }
    const radius = Math.round(Math.max(110, maxDist + 70));
    const anchor = pickAnchorBuilding(cluster);
    const isCapital = idx === capitalIdx;
    const coastal = !isCapital && isClusterCoastal(cx, cy, coastalProbeRadius, options.isWaterAt);
    const role: SettlementRole = isCapital ? 'capital' : classifySatelliteRole(cluster, coastal);

    const garrisonR2 = (radius + 220) * (radius + 220);
    let militaryGarrison = 0;
    for (let i = 0; i < friendlyMilitary.length; i++) {
      const dx = friendlyMilitary[i].x - cx;
      const dy = friendlyMilitary[i].y - cy;
      if (dx * dx + dy * dy <= garrisonR2) militaryGarrison++;
    }

    const threatR2 = (radius + threatRadius) * (radius + threatRadius);
    let underAttack = false;
    for (let i = 0; i < hostileUnits.length; i++) {
      const dx = hostileUnits[i].x - cx;
      const dy = hostileUnits[i].y - cy;
      if (dx * dx + dy * dy <= threatR2) {
        underAttack = true;
        break;
      }
    }

    const id = `settlement_${owner}_${role}_${Math.round(cx / 250)}_${Math.round(cy / 250)}`;
    return {
      id,
      cluster,
      isCapital,
      role,
      cx,
      cy,
      anchor,
      radius,
      buildingCount: cluster.length,
      militaryGarrison,
      underAttack,
    };
  });

  // Preserve stable settlement IDs across recomputes so custom names, alert
  // history and "settlement founded" announcements stick as settlements grow.
  // A settlement's role can change when new buildings are added (for example
  // a Barracks + Castle turns a satellite village into a Border Fort), so
  // role is intentionally not part of the match: the nearest previous
  // settlement of the same capital/satellite kind keeps its id across a role
  // change. Capital status itself must still match.
  const previousSettlements = options.previousSettlements ?? [];
  const claimedPrevIds = new Set<string>();
  const stabilizedSummaries = rawSummaries.map((item) => {
    let bestPrev: RealmSettlement | null = null;
    let bestDistSq = clusterRadius * clusterRadius;
    for (let i = 0; i < previousSettlements.length; i++) {
      const prev = previousSettlements[i];
      if (prev.owner !== owner || claimedPrevIds.has(prev.id)) continue;
      if (!Number.isFinite(prev.centroid.x) || !Number.isFinite(prev.centroid.y)) continue;
      const prevIsCapital = prev.role === 'capital';
      if (item.isCapital !== prevIsCapital) continue;
      const dx = prev.centroid.x - item.cx;
      const dy = prev.centroid.y - item.cy;
      const dSq = dx * dx + dy * dy;
      if (dSq <= bestDistSq) {
        bestDistSq = dSq;
        bestPrev = prev;
      }
    }
    if (bestPrev) {
      claimedPrevIds.add(bestPrev.id);
      return { ...item, id: bestPrev.id };
    }
    return item;
  });

  // Sort Capital first, then largest satellites deterministically.
  stabilizedSummaries.sort((a, b) => (
    (a.isCapital === b.isCapital ? 0 : a.isCapital ? -1 : 1)
    || b.buildingCount - a.buildingCount
    || a.cx - b.cx
    || a.cy - b.cy
  ));

  const capital = stabilizedSummaries[0];
  const usedNames = new Map<string, number>();
  const customNames = options.customSettlementNames;
  const namedSummaries = stabilizedSummaries.map((item) => {
    const prefix = item.isCapital ? '' : compassDirection(item.cx - capital.cx, item.cy - capital.cy);
    const baseName = `${prefix}${ROLE_DISPLAY_NAME[item.role]}`;
    const count = usedNames.get(baseName) ?? 0;
    usedNames.set(baseName, count + 1);
    const defaultName = count === 0 ? baseName : `${baseName} ${count + 1}`;
    const rawCustom = customNames?.get(item.id)?.trim().slice(0, 32);
    const name = rawCustom && rawCustom.length > 0 ? rawCustom : defaultName;
    return { ...item, name, defaultName, isCustomNamed: Boolean(rawCustom && rawCustom.length > 0) };
  });

  const namedCapital = namedSummaries[0];
  const regionalRoutes: InterSettlementRoute[] = [];
  const routeBySettlementId = new Map<string, InterSettlementRoute>();

  for (let i = 1; i < namedSummaries.length; i++) {
    const sat = namedSummaries[i];
    const distance = Math.hypot(sat.anchor.x - namedCapital.anchor.x, sat.anchor.y - namedCapital.anchor.y);
    if (distance < 120 || distance > maxRouteDistance) continue;

    const cargo = cargoForSatellite(sat.role, sat.cluster);
    // Forts receive military supplies from the capital; economic satellites ship goods to the capital.
    const fromSettlement = sat.role === 'fort' ? namedCapital : sat;
    const toSettlement = sat.role === 'fort' ? sat : namedCapital;
    const routeId = makeRegionalRouteId(
      owner,
      cargo,
      fromSettlement.anchor.x,
      fromSettlement.anchor.y,
      toSettlement.anchor.x,
      toSettlement.anchor.y,
    );
    const disrupted = Boolean(disruptedRouteIds?.has(routeId));

    const route: InterSettlementRoute = {
      id: routeId,
      owner,
      fromSettlementId: fromSettlement.id,
      toSettlementId: toSettlement.id,
      fromName: fromSettlement.name,
      toName: toSettlement.name,
      cargo,
      fromX: fromSettlement.anchor.x,
      fromY: fromSettlement.anchor.y,
      toX: toSettlement.anchor.x,
      toY: toSettlement.anchor.y,
      distance,
      disrupted,
    };
    regionalRoutes.push(route);
    routeBySettlementId.set(sat.id, route);
  }

  let connectedSatellites = 0;
  let raidedRoutes = 0;

  const settlements: RealmSettlement[] = namedSummaries.map((item) => {
    let status: SettlementStatus = 'connected';
    if (item.underAttack) {
      status = 'under_attack';
    } else if (!item.isCapital) {
      const route = routeBySettlementId.get(item.id);
      if (!route) {
        status = 'isolated';
      } else if (route.disrupted) {
        status = 'raided';
      } else {
        connectedSatellites++;
      }
    }

    return {
      id: item.id,
      owner,
      role: item.role,
      name: item.name,
      defaultName: item.defaultName,
      isCustomNamed: item.isCustomNamed,
      centroid: { x: item.cx, y: item.cy },
      anchor: item.anchor,
      radius: item.radius,
      buildingCount: item.buildingCount,
      militaryGarrison: item.militaryGarrison,
      status,
    };
  });

  for (let i = 0; i < regionalRoutes.length; i++) {
    if (regionalRoutes[i].disrupted) raidedRoutes++;
  }

  return {
    settlements,
    regionalRoutes,
    satelliteCount: Math.max(0, settlements.length - 1),
    connectedSatellites,
    raidedRoutes,
  };
}

export interface RealmSatelliteBonuses {
  readonly activeSatelliteCount: number;
  readonly disruptedSatelliteCount: number;
  readonly foodBonusPerTick: number;
  readonly woodBonusPerTick: number;
  readonly goldBonusPerTick: number;
  readonly happinessBonus: number;
  readonly trainingSpeedMultiplier: number;
  readonly suppliedFortCount: number;
}

export interface FortTerritoryProjection {
  readonly settlementId: string;
  readonly owner: number;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
}

export const REALM_FARMING_FOOD_PER_SATELLITE = 2;
export const REALM_FARMING_FOOD_CAP = 6;
export const REALM_MINING_WOOD_PER_SATELLITE = 1;
export const REALM_MINING_WOOD_CAP = 3;
export const REALM_MINING_GOLD_PER_SATELLITE = 1;
export const REALM_MINING_GOLD_CAP = 3;
export const REALM_PORT_GOLD_PER_SATELLITE = 2;
export const REALM_PORT_GOLD_CAP = 6;
export const REALM_VILLAGE_HAPPINESS_PER_SATELLITE = 1;
export const REALM_VILLAGE_HAPPINESS_CAP = 2;
export const REALM_VILLAGE_FOOD_PER_SATELLITE = 1;
export const REALM_VILLAGE_FOOD_CAP = 3;
export const REALM_FORT_TRAINING_STEP = 0.1;
export const REALM_FORT_TRAINING_CAP = 1.2;
export const REALM_FORT_TERRITORY_PROJECTION_BONUS = 140;
export const REALM_FORT_MIN_TERRITORY_RADIUS = 380;

export const EMPTY_REALM_SATELLITE_BONUSES: RealmSatelliteBonuses = {
  activeSatelliteCount: 0,
  disruptedSatelliteCount: 0,
  foodBonusPerTick: 0,
  woodBonusPerTick: 0,
  goldBonusPerTick: 0,
  happinessBonus: 0,
  trainingSpeedMultiplier: 1.0,
  suppliedFortCount: 0,
};

const SETTLEMENT_ROLE_EFFECT_LABEL: Record<SettlementRole, string> = {
  capital: 'Realm Seat',
  farming_settlement: `+${REALM_FARMING_FOOD_PER_SATELLITE} Food/s`,
  mining_settlement: `+${REALM_MINING_WOOD_PER_SATELLITE} Wood/s, +${REALM_MINING_GOLD_PER_SATELLITE} Gold/s`,
  port: `+${REALM_PORT_GOLD_PER_SATELLITE} Gold/s Maritime Trade`,
  satellite_village: `+${REALM_VILLAGE_FOOD_PER_SATELLITE} Food/s, +${REALM_VILLAGE_HAPPINESS_PER_SATELLITE} Happiness`,
  fort: `+${Math.round(REALM_FORT_TRAINING_STEP * 100)}% Training & Frontier Control`,
};

/**
 * Concise HUD copy describing what a supplied satellite settlement contributes.
 */
export function getSettlementRoleEffectLabel(role: SettlementRole): string {
  return SETTLEMENT_ROLE_EFFECT_LABEL[role];
}

/**
 * Pure deterministic evaluator translating supplied satellite settlements into
 * bounded realm-wide economic, morale, and training bonuses (EPIC #116 Phase 7).
 *
 * Only `connected` satellites contribute bonuses; `raided`, `under_attack`, and
 * `isolated` satellites immediately suspend their effects until supply resumes.
 */
export function evaluateRealmSatelliteBonuses(
  overview: RealmOverview,
): RealmSatelliteBonuses {
  const { settlements } = overview;
  if (settlements.length <= 1) {
    return EMPTY_REALM_SATELLITE_BONUSES;
  }

  let activeSatelliteCount = 0;
  let disruptedSatelliteCount = 0;
  let farmingFood = 0;
  let villageFood = 0;
  let miningWood = 0;
  let miningGold = 0;
  let portGold = 0;
  let villageHappiness = 0;
  let fortTrainingBonus = 0;
  let suppliedFortCount = 0;

  for (let i = 0; i < settlements.length; i++) {
    const s = settlements[i];
    if (s.role === 'capital') continue;
    if (s.status === 'raided' || s.status === 'under_attack') {
      disruptedSatelliteCount++;
      continue;
    }
    if (s.status !== 'connected') {
      continue;
    }

    activeSatelliteCount++;
    switch (s.role) {
      case 'farming_settlement':
        farmingFood += REALM_FARMING_FOOD_PER_SATELLITE;
        break;
      case 'mining_settlement':
        miningWood += REALM_MINING_WOOD_PER_SATELLITE;
        miningGold += REALM_MINING_GOLD_PER_SATELLITE;
        break;
      case 'port':
        portGold += REALM_PORT_GOLD_PER_SATELLITE;
        break;
      case 'satellite_village':
        villageFood += REALM_VILLAGE_FOOD_PER_SATELLITE;
        villageHappiness += REALM_VILLAGE_HAPPINESS_PER_SATELLITE;
        break;
      case 'fort':
        fortTrainingBonus += REALM_FORT_TRAINING_STEP;
        if (s.militaryGarrison > 0) {
          suppliedFortCount++;
        }
        break;
    }
  }

  if (activeSatelliteCount === 0 && disruptedSatelliteCount === 0) {
    return EMPTY_REALM_SATELLITE_BONUSES;
  }

  const foodBonusPerTick =
    Math.min(REALM_FARMING_FOOD_CAP, farmingFood)
    + Math.min(REALM_VILLAGE_FOOD_CAP, villageFood);
  const woodBonusPerTick = Math.min(REALM_MINING_WOOD_CAP, miningWood);
  const goldBonusPerTick =
    Math.min(REALM_MINING_GOLD_CAP, miningGold)
    + Math.min(REALM_PORT_GOLD_CAP, portGold);
  const happinessBonus = Math.min(REALM_VILLAGE_HAPPINESS_CAP, villageHappiness);
  const trainingSpeedMultiplier =
    Math.round(Math.min(REALM_FORT_TRAINING_CAP, 1.0 + fortTrainingBonus) * 100) / 100;

  return {
    activeSatelliteCount,
    disruptedSatelliteCount,
    foodBonusPerTick,
    woodBonusPerTick,
    goldBonusPerTick,
    happinessBonus,
    trainingSpeedMultiplier,
    suppliedFortCount,
  };
}

/**
 * Returns expanded frontier territory circles projected by connected, garrisoned
 * Border Forts. Cutting a fort's regional supply route or pulling its garrison
 * immediately removes the extra projection.
 */
export function getSuppliedFortTerritoryProjections(
  overview: RealmOverview,
): FortTerritoryProjection[] {
  const projections: FortTerritoryProjection[] = [];
  for (let i = 0; i < overview.settlements.length; i++) {
    const s = overview.settlements[i];
    if (
      s.role !== 'fort'
      || s.status !== 'connected'
      || !Number.isFinite(s.militaryGarrison)
      || s.militaryGarrison <= 0
      || !Number.isFinite(s.anchor.x)
      || !Number.isFinite(s.anchor.y)
    ) {
      continue;
    }
    const baseRadius = Number.isFinite(s.radius) && s.radius > 0 ? s.radius : 0;
    projections.push({
      settlementId: s.id,
      owner: s.owner,
      x: s.anchor.x,
      y: s.anchor.y,
      radius: Math.max(baseRadius + REALM_FORT_TERRITORY_PROJECTION_BONUS, REALM_FORT_MIN_TERRITORY_RADIUS),
    });
  }
  return projections;
}
