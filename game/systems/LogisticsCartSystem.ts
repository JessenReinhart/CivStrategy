import Phaser from 'phaser';

import { BuildingType, type ProductionChainSummary, type SerializedLogisticsState } from '../../types';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { isoElevDepth } from '../utils/iso';
import { applyNearestTextureFilter, disableCanvasAntialiasing } from '../utils/crispSpriteTexture';
import { detectRealmOverview } from '../runtime/RealmSettlementModel';
import { evaluateProductionChains, type SupplyRouteStatus } from './ProductionChainSystem';
import {
  PAVED_ROAD_MULTIPLIER_THRESHOLD,
  resolveCaravanDustAlpha,
  resolveCaravanDustIntervalMs,
  resolveCaravanSpeedMultiplier,
} from '../runtime/CaravanConditionsModel';
import {
  CONVOY_AMBUSH_SMOKE_INTERVAL_MS,
  resolveConvoyAmbushMarkerStyle,
  resolveConvoyEscortAuraStyle,
  resolveConvoyTacticalPosture,
} from '../runtime/ConvoyStatusVisualModel';
import { evaluateCartTownBellMode } from '../runtime/TownBellCivicResponseModel';
import { getCartStackSpec, worldVectorToIsoAngle } from '../runtime/SpriteStackModel';
import { createSpriteStack, type SpriteStackInstance } from './SpriteStackRenderer';
import {
  LOGISTICS_CART_ATLAS_DATA_URI,
  LOGISTICS_CART_ATLAS_META,
} from '../../assets/textures/generated/logisticsCartAtlasData';

export type SupplyCargoType = 'food' | 'wood' | 'goods' | 'military';

export interface SupplyBuildingNode {
  readonly x: number;
  readonly y: number;
  readonly owner: number;
  readonly type: BuildingType;
  /** Optional street-facing doorway/loading apron point; falls back to `(x, y)` when absent. */
  readonly entranceX?: number;
  readonly entranceY?: number;
}

export interface SupplyRoute {
  readonly id: string;
  readonly owner: number;
  readonly cargo: SupplyCargoType;
  readonly fromX: number;
  readonly fromY: number;
  readonly toX: number;
  readonly toY: number;
  readonly distance: number;
  readonly isRegional?: boolean;
  readonly routeLabel?: string;
}

export interface LogisticsStats {
  readonly activeRoutes: number;
  readonly activeCarts: number;
  readonly disruptedRoutes: number;
  readonly shelteredCarts: number;
  readonly totalDeliveries: number;
  readonly totalRaids: number;
  readonly totalEscortSaves: number;
  readonly productionChains: ProductionChainSummary;
}

export interface ActiveCartSnapshot {
  readonly routeId: string;
  readonly owner: number;
  readonly cargo: SupplyCargoType;
  readonly x: number;
  readonly y: number;
  readonly progress: number;
  readonly returning: boolean;
  readonly escorted: boolean;
  readonly escortCount: number;
}

interface MutableActiveCartSnapshot {
  routeId: string;
  owner: number;
  cargo: SupplyCargoType;
  x: number;
  y: number;
  progress: number;
  returning: boolean;
  escorted: boolean;
  escortCount: number;
}

export interface ConvoyAmbushSiteSnapshot {
  readonly routeId: string;
  readonly owner: number;
  readonly x: number;
  readonly y: number;
  readonly isRegional: boolean;
  readonly remainingMs: number;
}

interface MutableConvoyAmbushSiteSnapshot {
  routeId: string;
  owner: number;
  x: number;
  y: number;
  isRegional: boolean;
  remainingMs: number;
}

const EMPTY_ACTIVE_CART_SNAPSHOTS: readonly ActiveCartSnapshot[] = Object.freeze([]);
const EMPTY_AMBUSH_SITES: readonly ConvoyAmbushSiteSnapshot[] = Object.freeze([]);
const EMPTY_DISRUPTED_ROUTE_IDS: ReadonlySet<string> = new Set<string>();

interface ConvoyAmbushSite {
  routeId: string;
  owner: number;
  x: number;
  y: number;
  isoX: number;
  cachedIsoY: number | null;
  isRegional: boolean;
  untilMs: number;
  smokeAccumulatorMs: number;
}

interface CartAgent {
  routeId: string;
  owner: number;
  cargo: SupplyCargoType;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  distance: number;
  dx: number;
  dy: number;
  perpUnitX: number;
  perpUnitY: number;
  facingLeftOutbound: boolean;
  facingLeftReturn: boolean;
  isRegional: boolean;
  routeLabel?: string;
  progress: number;
  returning: boolean;
  x: number;
  y: number;
  lateralRoadOffset: number;
  active: boolean;
  frameKey: string;
  dustAccumulatorMs: number;
  escortCount: number;
  nearbyRaiderCount: number;
  sheltered: boolean;
  bob: Phaser.GameObjects.Bob;
  stack: SpriteStackInstance | null;
}

interface CartDustPuff {
  bob: Phaser.GameObjects.Bob;
  active: boolean;
  ageMs: number;
  lifespanMs: number;
  isoX: number;
  isoY: number;
  vx: number;
  vy: number;
  baseAlpha: number;
}

interface RaiderUnitPoint {
  x: number;
  y: number;
  owner: number;
}

export const MAX_LOGISTICS_CARTS = 24;
export const ROUTE_MIN_DISTANCE = 48;
export const ROUTE_MAX_DISTANCE = 1100;
export const ROUTE_SYNC_INTERVAL_MS = 1500;
export const RAID_SCAN_INTERVAL_MS = 400;
export const ROAD_STAMP_INTERVAL_MS = 900;
export const ROUTE_DISRUPTION_MS = 18_000;
export const RAID_RADIUS = 64;
export const RAID_RADIUS_SQ = RAID_RADIUS * RAID_RADIUS;
export const ESCORT_PROTECTION_RADIUS = 96;
export const ESCORT_PROTECTION_RADIUS_SQ = ESCORT_PROTECTION_RADIUS * ESCORT_PROTECTION_RADIUS;
export const ESCORT_FEEDBACK_COOLDOWN_MS = 3500;
export const CART_ROAD_PROBE_DISTANCE = 32;
export const CART_ROAD_STEER_STRENGTH = 24;
export const CART_ROAD_MIN_GAIN = 0.04;
export const CART_ROAD_SMOOTHING_RATE = 4.5;

export interface ConvoyRaidOutcome {
  readonly raided: boolean;
  readonly raiderOwner: number | null;
  readonly escortRepelled: boolean;
  readonly raiderCount: number;
  readonly escortCount: number;
}
export const CART_OUTBOUND_SPEED = 34;
export const CART_RETURN_SPEED = 42;
export const CART_ROAD_TRAFFIC_HEAT = 0.65;
export const CART_DELIVERY_BONUS = 1;
export const REGIONAL_CART_DELIVERY_BONUS = 3;
export const CART_RAID_PLUNDER = 3;
export const REGIONAL_CART_RAID_PLUNDER = 6;
export const MAX_CART_DUST_PUFFS = 32;
export const CART_DUST_INTERVAL_MS = 240;
export const CART_DUST_LIFESPAN_MS = 550;
export const DUST_ROAD_MAX_MULTIPLIER = 1.2;
export const DELIVERY_FEEDBACK_COOLDOWN_MS = 1800;
export const CART_DUST_FRAME = 'cart.dust';

const OFFSCREEN_POS = -100000;
const VIEW_PADDING = 96;
const FAR_LOD_ZOOM_THRESHOLD = 0.45;
const LANE_OFFSET_PX = 8;
const TEXTURE_KEY = '_logistics_cart_atlas';

const CARGO_ORDER: readonly SupplyCargoType[] = ['food', 'wood', 'goods', 'military'];
const WORLD_CART_W = LOGISTICS_CART_ATLAS_META.worldWidth;
const WORLD_CART_H = LOGISTICS_CART_ATLAS_META.worldHeight;
const FAR_BADGE_SIZE = LOGISTICS_CART_ATLAS_META.farSize;
const ATLAS_CANVAS_W = WORLD_CART_W * CARGO_ORDER.length;
const ATLAS_CANVAS_H = WORLD_CART_H * 2 + FAR_BADGE_SIZE;

const CARGO_FRAME_NEAR_RIGHT: Readonly<Record<SupplyCargoType, string>> = Object.freeze({
  food: 'cart.food.near',
  wood: 'cart.wood.near',
  goods: 'cart.goods.near',
  military: 'cart.military.near',
});

const CARGO_FRAME_NEAR_LEFT: Readonly<Record<SupplyCargoType, string>> = Object.freeze({
  food: 'cart.food.near.left',
  wood: 'cart.wood.near.left',
  goods: 'cart.goods.near.left',
  military: 'cart.military.near.left',
});

const CARGO_FRAME_FAR: Readonly<Record<SupplyCargoType, string>> = Object.freeze({
  food: 'cart.food.far',
  wood: 'cart.wood.far',
  goods: 'cart.goods.far',
  military: 'cart.military.far',
});

/**
 * Pure directional helper: determines whether a cart is traveling left in isometric
 * screen space (`isoX = x - y`), flipping when returning along the same corridor.
 */
export function isCartFacingLeft(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  returning: boolean,
): boolean {
  const isoDx = (toX - fromX) - (toY - fromY);
  const travelIsoDx = returning ? -isoDx : isoDx;
  return travelIsoDx < -0.01;
}

/**
 * Pure frame selector for near directional frames vs. far-LOD badges.
 */
export function resolveCartFrame(
  cargo: SupplyCargoType,
  useFarLod: boolean,
  facingLeft: boolean,
): string {
  const safeCargo: SupplyCargoType = Object.prototype.hasOwnProperty.call(CARGO_FRAME_FAR, cargo) ? cargo : 'food';
  if (useFarLod) return CARGO_FRAME_FAR[safeCargo];
  return facingLeft ? CARGO_FRAME_NEAR_LEFT[safeCargo] : CARGO_FRAME_NEAR_RIGHT[safeCargo];
}

/**
 * Pure O(1) lateral road-corridor steering helper for logistics carts.
 * Probes left and right of the straight-line corridor for an adjacent higher-tier
 * emergent road and returns a smoothly endpoint-tapered lateral world offset
 * (`sin(pi * routeT)` so carts always depart and arrive cleanly at building doors).
 */
function computeRoadLateralOffsetFromSamples(
  rawCenter: number,
  rawLeft: number,
  rawRight: number,
  routeT: number,
): number {
  if (!Number.isFinite(routeT)) return 0;
  const clampedT = Math.max(0, Math.min(1, routeT));
  const envelope = Math.sin(Math.PI * clampedT);
  if (envelope < 0.05) return 0;

  const centerMult = Number.isFinite(rawCenter) ? rawCenter : 1.0;
  const leftMult = Number.isFinite(rawLeft) ? rawLeft : 1.0;
  const rightMult = Number.isFinite(rawRight) ? rawRight : 1.0;

  const leftGain = leftMult - centerMult;
  const rightGain = rightMult - centerMult;
  const bestGain = Math.max(leftGain, rightGain);

  if (bestGain < CART_ROAD_MIN_GAIN || Math.abs(rightGain - leftGain) < 1e-4) {
    return 0;
  }

  const direction = rightGain > leftGain ? 1 : -1;
  const strength = Math.min(1, bestGain / 0.25) * CART_ROAD_STEER_STRENGTH * envelope;
  return direction * strength;
}

export function computeTargetRoadLateralOffset(
  baseX: number,
  baseY: number,
  perpUnitX: number,
  perpUnitY: number,
  routeT: number,
  sampleRoadMultiplier: (x: number, y: number) => number,
): number {
  if (
    !Number.isFinite(baseX) ||
    !Number.isFinite(baseY) ||
    !Number.isFinite(perpUnitX) ||
    !Number.isFinite(perpUnitY) ||
    !Number.isFinite(routeT)
  ) {
    return 0;
  }
  const clampedT = Math.max(0, Math.min(1, routeT));
  if (Math.sin(Math.PI * clampedT) < 0.05) return 0;

  return computeRoadLateralOffsetFromSamples(
    sampleRoadMultiplier(baseX, baseY),
    sampleRoadMultiplier(
      baseX - perpUnitX * CART_ROAD_PROBE_DISTANCE,
      baseY - perpUnitY * CART_ROAD_PROBE_DISTANCE,
    ),
    sampleRoadMultiplier(
      baseX + perpUnitX * CART_ROAD_PROBE_DISTANCE,
      baseY + perpUnitY * CART_ROAD_PROBE_DISTANCE,
    ),
    clampedT,
  );
}

/**
 * Pure convoy raid & escort evaluator.
 * Hostile military units within `RAID_RADIUS` attempt to raid the convoy;
 * friendly military escorts within `ESCORT_PROTECTION_RADIUS` repel the raid
 * whenever they match or outnumber nearby raiders.
 */
export function evaluateConvoyRaidOutcome(
  cartX: number,
  cartY: number,
  cartOwner: number,
  units: readonly RaiderUnitPoint[],
): ConvoyRaidOutcome {
  if (!Number.isFinite(cartX) || !Number.isFinite(cartY) || !Number.isFinite(cartOwner)) {
    return {
      raided: false,
      raiderOwner: null,
      escortRepelled: false,
      raiderCount: 0,
      escortCount: 0,
    };
  }
  let raiderCount = 0;
  let escortCount = 0;
  let nearestRaiderOwner: number | null = null;
  let nearestRaiderDistSq = Infinity;

  for (let i = 0; i < units.length; i++) {
    const unit = units[i];
    if (!unit || !Number.isFinite(unit.x) || !Number.isFinite(unit.y) || !Number.isFinite(unit.owner)) continue;
    const dx = unit.x - cartX;
    const dy = unit.y - cartY;
    const distSq = dx * dx + dy * dy;

    if (unit.owner === cartOwner) {
      if (distSq <= ESCORT_PROTECTION_RADIUS_SQ) {
        escortCount++;
      }
    } else if (distSq <= RAID_RADIUS_SQ) {
      raiderCount++;
      if (distSq < nearestRaiderDistSq) {
        nearestRaiderDistSq = distSq;
        nearestRaiderOwner = unit.owner;
      }
    }
  }

  if (raiderCount === 0) {
    return {
      raided: false,
      raiderOwner: null,
      escortRepelled: false,
      raiderCount: 0,
      escortCount,
    };
  }

  if (escortCount >= raiderCount) {
    return {
      raided: false,
      raiderOwner: nearestRaiderOwner,
      escortRepelled: true,
      raiderCount,
      escortCount,
    };
  }

  return {
    raided: true,
    raiderOwner: nearestRaiderOwner,
    escortRepelled: false,
    raiderCount,
    escortCount,
  };
}

const CARGO_COLORS: Readonly<Record<SupplyCargoType, Readonly<{ fill: string; highlight: string; resource: 'food' | 'wood' | 'gold'; label: string }>>> = Object.freeze({
  food: Object.freeze({ fill: '#eab308', highlight: '#fef08a', resource: 'food' as const, label: 'Food' }),
  wood: Object.freeze({ fill: '#92400e', highlight: '#d97706', resource: 'wood' as const, label: 'Wood' }),
  goods: Object.freeze({ fill: '#b91c1c', highlight: '#facc15', resource: 'gold' as const, label: 'Gold' }),
  military: Object.freeze({ fill: '#475569', highlight: '#94a3b8', resource: 'gold' as const, label: 'Gold' }),
});

function dist(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(bx - ax, by - ay);
}

function findNearestNode(
  origin: SupplyBuildingNode,
  candidates: readonly SupplyBuildingNode[],
): { node: SupplyBuildingNode; distance: number } | null {
  let best: SupplyBuildingNode | null = null;
  let bestDist = Infinity;
  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    if (cand === origin) continue;
    const d = dist(origin.x, origin.y, cand.x, cand.y);
    if (d < ROUTE_MIN_DISTANCE || d > ROUTE_MAX_DISTANCE) continue;
    if (
      d < bestDist
      || (Math.abs(d - bestDist) < 0.01 && best && (cand.x < best.x || (cand.x === best.x && cand.y < best.y)))
    ) {
      bestDist = d;
      best = cand;
    }
  }
  return best ? { node: best, distance: bestDist } : null;
}

function findNearestNodeFromTwo(
  origin: SupplyBuildingNode,
  primary: readonly SupplyBuildingNode[],
  secondary: readonly SupplyBuildingNode[],
): { node: SupplyBuildingNode; distance: number } | null {
  let best: SupplyBuildingNode | null = null;
  let bestDist = Infinity;
  for (let listIdx = 0; listIdx < 2; listIdx++) {
    const candidates = listIdx === 0 ? primary : secondary;
    for (let i = 0; i < candidates.length; i++) {
      const cand = candidates[i];
      if (cand === origin) continue;
      const d = dist(origin.x, origin.y, cand.x, cand.y);
      if (d < ROUTE_MIN_DISTANCE || d > ROUTE_MAX_DISTANCE) continue;
      if (
        d < bestDist
        || (Math.abs(d - bestDist) < 0.01 && best && (cand.x < best.x || (cand.x === best.x && cand.y < best.y)))
      ) {
        bestDist = d;
        best = cand;
      }
    }
  }
  return best ? { node: best, distance: bestDist } : null;
}

/**
 * Pure deterministic supply-chain route derivation from live settlement buildings.
 *
 * Chains modeled (EPIC #116 Phase 5):
 * - Food:     Farm / Hunter's Lodge -> Market (preferred if nearby) or Town Center
 * - Timber:   Lumber Camp           -> Town Center or Barracks
 * - Trade:    Market                -> Town Center or Cathedral
 * - Military: Town Center / Market  -> Barracks or Castle
 */
export function deriveSupplyRoutes(
  buildings: readonly SupplyBuildingNode[],
  maxRoutes = MAX_LOGISTICS_CARTS,
): SupplyRoute[] {
  if (buildings.length < 2 || !Number.isFinite(maxRoutes) || maxRoutes <= 0) return [];

  const byOwner = new Map<number, SupplyBuildingNode[]>();
  for (let i = 0; i < buildings.length; i++) {
    const b = buildings[i];
    if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y) || !Number.isFinite(b.owner)) continue;
    const list = byOwner.get(b.owner);
    if (list) list.push(b);
    else byOwner.set(b.owner, [b]);
  }

  const owners = Array.from(byOwner.keys()).sort((a, b) => a - b);
  const perOwnerRoutes: SupplyRoute[][] = [];

  for (const owner of owners) {
    const owned = byOwner.get(owner)!;
    owned.sort((a, b) => (a.x - b.x) || (a.y - b.y) || a.type.localeCompare(b.type));

    const townCenters: SupplyBuildingNode[] = [];
    const markets: SupplyBuildingNode[] = [];
    const cathedrals: SupplyBuildingNode[] = [];
    const barracks: SupplyBuildingNode[] = [];
    const castles: SupplyBuildingNode[] = [];
    const farmsAndHunters: SupplyBuildingNode[] = [];
    const lumberCamps: SupplyBuildingNode[] = [];

    for (let i = 0; i < owned.length; i++) {
      const b = owned[i];
      switch (b.type) {
        case BuildingType.TOWN_CENTER:
          townCenters.push(b);
          break;
        case BuildingType.MARKET:
          markets.push(b);
          break;
        case BuildingType.CATHEDRAL:
          cathedrals.push(b);
          break;
        case BuildingType.BARRACKS:
          barracks.push(b);
          break;
        case BuildingType.CASTLE:
          castles.push(b);
          break;
        case BuildingType.FARM:
        case BuildingType.HUNTERS_LODGE:
          farmsAndHunters.push(b);
          break;
        case BuildingType.LUMBER_CAMP:
          lumberCamps.push(b);
          break;
        default:
          break;
      }
    }

    if (townCenters.length === 0 && markets.length === 0) continue;

    const seen = new Set<string>();
    const routes: SupplyRoute[] = [];

    const resolveEndpoint = (node: SupplyBuildingNode): { x: number; y: number } => ({
      x: typeof node.entranceX === 'number' && Number.isFinite(node.entranceX) ? node.entranceX : node.x,
      y: typeof node.entranceY === 'number' && Number.isFinite(node.entranceY) ? node.entranceY : node.y,
    });

    const resolveAnchorEntrance = (anchorX: number, anchorY: number): { x: number; y: number } => {
      for (let i = 0; i < owned.length; i++) {
        const b = owned[i];
        if (Math.abs(b.x - anchorX) < 1 && Math.abs(b.y - anchorY) < 1) {
          return resolveEndpoint(b);
        }
      }
      return { x: anchorX, y: anchorY };
    };

    const pushRoute = (cargo: SupplyCargoType, from: SupplyBuildingNode, to: SupplyBuildingNode, fallbackDistance: number) => {
      const id = `${owner}:${cargo}:${Math.round(from.x)},${Math.round(from.y)}->${Math.round(to.x)},${Math.round(to.y)}`;
      if (seen.has(id)) return;
      seen.add(id);
      const fromPt = resolveEndpoint(from);
      const toPt = resolveEndpoint(to);
      const entranceDist = dist(fromPt.x, fromPt.y, toPt.x, toPt.y);
      routes.push({
        id,
        owner,
        cargo,
        fromX: fromPt.x,
        fromY: fromPt.y,
        toX: toPt.x,
        toY: toPt.y,
        distance: entranceDist >= 1 ? entranceDist : fallbackDistance,
      });
    };

    // 1. Food chain: Farm / Hunter's Lodge -> Market (preferred if within 1.25x of TC) or Town Center
    for (const producer of farmsAndHunters) {
      const nearestMarket = findNearestNode(producer, markets);
      const nearestTc = findNearestNode(producer, townCenters);
      let target = nearestTc;
      if (nearestMarket && (!nearestTc || nearestMarket.distance <= nearestTc.distance * 1.25)) {
        target = nearestMarket;
      }
      if (target) pushRoute('food', producer, target.node, target.distance);
    }

    // 2. Timber chain: Lumber Camp -> Town Center or Barracks
    for (const camp of lumberCamps) {
      const target = findNearestNodeFromTwo(camp, townCenters, barracks);
      if (target) pushRoute('wood', camp, target.node, target.distance);
    }

    // 3. Trade goods chain: Market -> Town Center or Cathedral
    for (const market of markets) {
      const target = findNearestNodeFromTwo(market, townCenters, cathedrals);
      if (target) pushRoute('goods', market, target.node, target.distance);
    }

    // 4. Military supply chain: Town Center / Market -> Barracks / Castle
    for (const garrison of barracks) {
      const source = findNearestNodeFromTwo(garrison, townCenters, markets);
      if (source) pushRoute('military', source.node, garrison, source.distance);
    }
    for (const garrison of castles) {
      const source = findNearestNodeFromTwo(garrison, townCenters, markets);
      if (source) pushRoute('military', source.node, garrison, source.distance);
    }

    // 5. Inter-settlement regional supply routes (EPIC #116 Phase 7):
    // Connect detached satellite settlements (villages, farms, mining outposts, forts, ports)
    // to the capital up to REGIONAL_ROUTE_MAX_DISTANCE (2600px).
    const realm = detectRealmOverview(owned, [], { owner });
    for (const regional of realm.regionalRoutes) {
      if (seen.has(regional.id)) continue;
      seen.add(regional.id);
      const fromPt = resolveAnchorEntrance(regional.fromX, regional.fromY);
      const toPt = resolveAnchorEntrance(regional.toX, regional.toY);
      const regionalEntranceDist = dist(fromPt.x, fromPt.y, toPt.x, toPt.y);
      routes.push({
        id: regional.id,
        owner,
        cargo: regional.cargo,
        fromX: fromPt.x,
        fromY: fromPt.y,
        toX: toPt.x,
        toY: toPt.y,
        distance: regionalEntranceDist >= 1 ? regionalEntranceDist : regional.distance,
        isRegional: true,
        routeLabel: `${regional.fromName} → ${regional.toName}`,
      });
    }

    if (routes.length > 0) {
      perOwnerRoutes.push(routes);
    }
  }

  // Fair round-robin selection across owners up to maxRoutes
  const result: SupplyRoute[] = [];
  let cursor = 0;
  let added = true;
  while (result.length < maxRoutes && added) {
    added = false;
    for (let i = 0; i < perOwnerRoutes.length && result.length < maxRoutes; i++) {
      const bucket = perOwnerRoutes[i];
      if (cursor < bucket.length) {
        result.push(bucket[cursor]);
        added = true;
      }
    }
    cursor++;
  }

  return result;
}

/**
 * Living City Phase 5 — Pooled, culled, LODed logistics cart system.
 *
 * Visually communicates short production and supply chains across the city,
 * interacts with emergent roads (speed bonus + light road heat stamping),
 * credits modest delivery throughput, and exposes convoys to hostile raids.
 *
 * Performance guardrails:
 * - Bounded Blitter bob pool (no Arcade bodies, no spatial hash, no pathfinder calls).
 * - Viewport-culled with near/far zoom LOD.
 * - Throttled route sync, road heat stamping, and raid scans.
 */
export class LogisticsCartSystem {
  private readonly context: GameContext<MainScene>;
  private readonly blitter: Phaser.GameObjects.Blitter | null;
  private readonly tacticalOverlay: Phaser.GameObjects.Graphics | null;
  private readonly carts: CartAgent[] = [];
  private readonly disruptedUntil = new Map<string, number>();
  private readonly ambushSites = new Map<string, ConvoyAmbushSite>();
  private readonly lastDeliveryFeedbackByDest = new Map<string, number>();
  private readonly lastEscortFeedbackByRoute = new Map<string, number>();
  private readonly dustPuffs: CartDustPuff[] = [];
  private readonly raiders: RaiderUnitPoint[] = [];
  private readonly raiderPool: RaiderUnitPoint[] = [];
  private readonly syncExistingById = new Map<string, CartAgent>();
  private readonly syncNextRouteIds = new Set<string>();
  private readonly activeCartSnapshotScratch: MutableActiveCartSnapshot[] = [];
  private readonly activeCartSnapshotPool: MutableActiveCartSnapshot[] = [];
  private readonly activeAmbushSnapshotScratch: MutableConvoyAmbushSiteSnapshot[] = [];
  private readonly activeAmbushSnapshotPool: MutableConvoyAmbushSiteSnapshot[] = [];
  private readonly activeDisruptedRouteIdScratch = new Set<string>();
  private readonly bellEvalInput = {
    townBellActive: false,
    escortCount: 0,
    isDisrupted: false,
  };
  private tacticalOverlayDirty = false;

  private lastRouteSyncMs = -Infinity;
  private lastRaidScanMs = -Infinity;
  private lastRoadStampMs = -Infinity;
  private totalDeliveries = 0;
  private totalRaids = 0;
  private totalEscortSaves = 0;
  private pendingAtlasImage: HTMLImageElement | null = null;
  private destroyed = false;

  constructor(ctx: GameContext<MainScene> | MainScene) {
    this.context = normalizeGameContext(ctx);
    const scene = this.context.scene;

    this.ensureTextures();
    if (scene?.add?.blitter) {
      this.blitter = scene.add.blitter(0, 0, TEXTURE_KEY);
      this.blitter.setDepth(-9997);
      scene.worldLayer?.add(this.blitter);
    } else {
      this.blitter = null;
    }
    if (scene?.add?.graphics) {
      this.tacticalOverlay = scene.add.graphics();
      this.tacticalOverlay.setDepth(-9998);
      scene.worldLayer?.add(this.tacticalOverlay);
    } else {
      this.tacticalOverlay = null;
    }

    scene?.events?.on?.(Phaser.Scenes.Events.UPDATE, this.handleUpdate, this);
    scene?.events?.once?.(Phaser.Scenes.Events.SHUTDOWN, this.destroy, this);
  }

  private get scene(): MainScene {
    return this.context.scene;
  }

  public getRouteStatuses(nowMs?: number): SupplyRouteStatus[] {
    const now = this.resolveNowMs(nowMs);
    const terrain = this.context.systems?.getTerrainSystem?.();
    const statuses: SupplyRouteStatus[] = [];
    for (let i = 0; i < this.carts.length; i++) {
      const c = this.carts[i];
      if (!c.active) continue;
      const midRoadMult =
        terrain?.getRoadSpeedMultiplierAt?.((c.fromX + c.toX) * 0.5, (c.fromY + c.toY) * 0.5) ?? 1.0;
      statuses.push({
        owner: c.owner,
        cargo: c.cargo,
        disrupted: (this.disruptedUntil.get(c.routeId) ?? 0) > now,
        isRegional: c.isRegional,
        isPaved: midRoadMult >= PAVED_ROAD_MULTIPLIER_THRESHOLD,
      });
    }
    return statuses;
  }

  public getProductionChains(owner = 0, nowMs?: number): ProductionChainSummary {
    const season = this.context.state?.getSnapshot?.()?.currentSeason;
    return evaluateProductionChains(this.getRouteStatuses(nowMs), owner, season);
  }

  public getStats(): LogisticsStats {
    const now = this.getSimulationTimeMs();
    let activeCarts = 0;
    let disruptedRoutes = 0;
    let shelteredCarts = 0;
    for (let i = 0; i < this.carts.length; i++) {
      const c = this.carts[i];
      if (!c.active) continue;
      if ((this.disruptedUntil.get(c.routeId) ?? 0) > now) {
        disruptedRoutes++;
      } else if (c.sheltered) {
        shelteredCarts++;
      } else {
        activeCarts++;
      }
    }
    return {
      activeRoutes: activeCarts + disruptedRoutes + shelteredCarts,
      activeCarts,
      disruptedRoutes,
      shelteredCarts,
      totalDeliveries: this.totalDeliveries,
      totalRaids: this.totalRaids,
      totalEscortSaves: this.totalEscortSaves,
      productionChains: this.getProductionChains(0, now),
    };
  }

  public getActiveDustPuffCount(): number {
    let count = 0;
    for (let i = 0; i < this.dustPuffs.length; i++) {
      if (this.dustPuffs[i].active) count++;
    }
    return count;
  }

  public getDustPoolSize(): number {
    return this.dustPuffs.length;
  }

  public getActiveCartSnapshots(): ReadonlyArray<ActiveCartSnapshot> {
    if (this.carts.length === 0) return EMPTY_ACTIVE_CART_SNAPSHOTS;
    const now = this.getSimulationTimeMs();
    const out = this.activeCartSnapshotScratch;
    const pool = this.activeCartSnapshotPool;
    out.length = 0;
    let count = 0;
    for (let i = 0; i < this.carts.length; i++) {
      const c = this.carts[i];
      if (!c.active) continue;
      if ((this.disruptedUntil.get(c.routeId) ?? 0) > now) continue;
      if (c.sheltered) continue;
      let entry = pool[count];
      if (!entry) {
        entry = {
          routeId: c.routeId,
          owner: c.owner,
          cargo: c.cargo,
          x: c.x,
          y: c.y,
          progress: c.progress,
          returning: c.returning,
          escorted: c.escortCount > 0,
          escortCount: c.escortCount,
        };
        pool.push(entry);
      } else {
        entry.routeId = c.routeId;
        entry.owner = c.owner;
        entry.cargo = c.cargo;
        entry.x = c.x;
        entry.y = c.y;
        entry.progress = c.progress;
        entry.returning = c.returning;
        entry.escorted = c.escortCount > 0;
        entry.escortCount = c.escortCount;
      }
      out[count++] = entry;
    }
    return count === 0 ? EMPTY_ACTIVE_CART_SNAPSHOTS : out;
  }

  public getActiveAmbushSites(nowMs?: number): ReadonlyArray<ConvoyAmbushSiteSnapshot> {
    if (this.ambushSites.size === 0) return EMPTY_AMBUSH_SITES;
    const now = this.resolveNowMs(nowMs);
    const out = this.activeAmbushSnapshotScratch;
    const pool = this.activeAmbushSnapshotPool;
    out.length = 0;
    let count = 0;
    for (const site of this.ambushSites.values()) {
      const remainingMs = site.untilMs - now;
      if (remainingMs <= 0) continue;
      let entry = pool[count];
      if (!entry) {
        entry = {
          routeId: site.routeId,
          owner: site.owner,
          x: site.x,
          y: site.y,
          isRegional: site.isRegional,
          remainingMs,
        };
        pool.push(entry);
      } else {
        entry.routeId = site.routeId;
        entry.owner = site.owner;
        entry.x = site.x;
        entry.y = site.y;
        entry.isRegional = site.isRegional;
        entry.remainingMs = remainingMs;
      }
      out[count++] = entry;
    }
    return count === 0 ? EMPTY_AMBUSH_SITES : out;
  }

  private getSimulationTimeMs(): number {
    const snap = this.context.state?.getSnapshot?.();
    if (typeof snap?.gameTime === 'number' && Number.isFinite(snap.gameTime)) {
      return snap.gameTime;
    }
    const sceneTime = (this.scene as { gameTime?: number } | undefined)?.gameTime;
    return typeof sceneTime === 'number' && Number.isFinite(sceneTime) ? sceneTime : 0;
  }

  private resolveNowMs(nowMs?: number): number {
    return typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : this.getSimulationTimeMs();
  }

  private registerCartFrames(tex: Phaser.Textures.Texture | Phaser.Textures.CanvasTexture): void {
    const farY = WORLD_CART_H * 2;
    for (let i = 0; i < CARGO_ORDER.length; i++) {
      const cargo = CARGO_ORDER[i];
      const ox = i * WORLD_CART_W;
      tex.add(CARGO_FRAME_NEAR_RIGHT[cargo], 0, ox, 0, WORLD_CART_W, WORLD_CART_H);
      tex.add(CARGO_FRAME_NEAR_LEFT[cargo], 0, ox, WORLD_CART_H, WORLD_CART_W, WORLD_CART_H);
      tex.add(CARGO_FRAME_FAR[cargo], 0, ox, farY, FAR_BADGE_SIZE, FAR_BADGE_SIZE);
    }
    tex.add(CART_DUST_FRAME, 0, FAR_BADGE_SIZE + 4, farY, FAR_BADGE_SIZE, FAR_BADGE_SIZE);
  }

  private drawFarLodBadges(ctx: CanvasRenderingContext2D): void {
    const farY = WORLD_CART_H * 2;
    for (let i = 0; i < CARGO_ORDER.length; i++) {
      const cargo = CARGO_ORDER[i];
      const colors = CARGO_COLORS[cargo];
      const ox = i * WORLD_CART_W;
      ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
      ctx.fillRect(ox + 1, farY + 1, 6, 6);
      ctx.fillStyle = colors.fill;
      ctx.fillRect(ox + 2, farY + 2, 4, 4);
    }
    // Soft warm-ochre wheel dust puff in the spare far-LOD atlas strip
    const dustCx = FAR_BADGE_SIZE + 4 + FAR_BADGE_SIZE * 0.5;
    const dustCy = farY + FAR_BADGE_SIZE * 0.5;
    ctx.fillStyle = 'rgba(205, 184, 148, 0.35)';
    ctx.beginPath();
    ctx.ellipse(dustCx, dustCy, 3.6, 2.8, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(228, 212, 182, 0.70)';
    ctx.beginPath();
    ctx.ellipse(dustCx, dustCy, 2.0, 1.5, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  private ensureTextures(): void {
    const textures = this.scene?.textures;
    if (!textures || typeof textures.exists !== 'function' || textures.exists(TEXTURE_KEY)) return;
    if (typeof textures.createCanvas !== 'function') return;

    // Synchronous procedural fallback so frame 0 and headless tests render immediately.
    const canvasTex = textures.createCanvas(TEXTURE_KEY, ATLAS_CANVAS_W, ATLAS_CANVAS_H);
    if (!canvasTex) return;
    const ctx = canvasTex.getContext();
    if (!ctx) return;

    const drawProceduralCart = (ox: number, oy: number, cargo: SupplyCargoType, mirror: boolean): void => {
      const colors = CARGO_COLORS[cargo];
      ctx.save();
      if (mirror) {
        ctx.translate(ox + WORLD_CART_W, oy);
        ctx.scale(-1, 1);
      } else {
        ctx.translate(ox, oy);
      }
      // Ground contact shadow
      ctx.fillStyle = 'rgba(0, 0, 0, 0.32)';
      ctx.beginPath();
      ctx.ellipse(20, 26, 13, 5, 0, 0, Math.PI * 2);
      ctx.fill();
      // Wheels
      ctx.fillStyle = '#3f2a1d';
      ctx.fillRect(10, 21, 5, 6);
      ctx.fillRect(25, 21, 5, 6);
      // Wooden cart bed
      ctx.fillStyle = '#78350f';
      ctx.fillRect(8, 15, 24, 8);
      ctx.fillStyle = '#a16207';
      ctx.fillRect(10, 16, 20, 3);
      // Cargo mound
      ctx.fillStyle = colors.fill;
      ctx.fillRect(11, 8, 18, 8);
      ctx.fillStyle = colors.highlight;
      ctx.fillRect(13, 8, 14, 3);
      ctx.restore();
    };

    for (let i = 0; i < CARGO_ORDER.length; i++) {
      const cargo = CARGO_ORDER[i];
      const ox = i * WORLD_CART_W;
      drawProceduralCart(ox, 0, cargo, false);
      drawProceduralCart(ox, WORLD_CART_H, cargo, true);
    }
    disableCanvasAntialiasing(ctx);
    this.drawFarLodBadges(ctx);
    applyNearestTextureFilter(canvasTex);
    this.registerCartFrames(canvasTex);
    canvasTex.refresh();

    this.loadPaintedAtlasAsync();
  }

  private buildPaintedAtlasTexture(source: CanvasImageSource & { width: number; height: number }): boolean {
    const textures = this.scene?.textures;
    if (!textures || typeof document === 'undefined' || source.width <= 0 || source.height <= 0) {
      return false;
    }

    const canvas = document.createElement('canvas');
    canvas.width = ATLAS_CANVAS_W;
    canvas.height = ATLAS_CANVAS_H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;

    disableCanvasAntialiasing(ctx);

    const srcFrameW = source.width / CARGO_ORDER.length;
    const srcFrameH = source.height;

    for (let i = 0; i < CARGO_ORDER.length; i++) {
      const sx = i * srcFrameW;
      const ox = i * WORLD_CART_W;
      // Row 0: right-facing painted Roman cart (downsampled from 4x supersampled WebP)
      ctx.drawImage(source, sx, 0, srcFrameW, srcFrameH, ox, 0, WORLD_CART_W, WORLD_CART_H);
      // Row 1: pre-mirrored left-facing painted Roman cart
      ctx.save();
      ctx.translate(ox + WORLD_CART_W, WORLD_CART_H);
      ctx.scale(-1, 1);
      ctx.drawImage(source, sx, 0, srcFrameW, srcFrameH, 0, 0, WORLD_CART_W, WORLD_CART_H);
      ctx.restore();
    }

    this.drawFarLodBadges(ctx);

    if (typeof textures.remove === 'function' && textures.exists(TEXTURE_KEY)) {
      textures.remove(TEXTURE_KEY);
    }
    if (typeof textures.addCanvas !== 'function') return false;
    const paintedTex = textures.addCanvas(TEXTURE_KEY, canvas);
    if (!paintedTex) return false;
    applyNearestTextureFilter(paintedTex);
    this.registerCartFrames(paintedTex);
    return true;
  }

  private loadPaintedAtlasAsync(): void {
    if (
      typeof Image === 'undefined'
      || typeof LOGISTICS_CART_ATLAS_DATA_URI !== 'string'
      || !LOGISTICS_CART_ATLAS_DATA_URI
    ) {
      return;
    }
    const img = new Image();
    this.pendingAtlasImage = img;
    img.onload = () => {
      if (this.pendingAtlasImage === img) {
        this.pendingAtlasImage = null;
      }
      if (this.destroyed || !this.scene?.textures) return;
      if (!this.buildPaintedAtlasTexture(img)) return;
      this.blitter?.setTexture?.(TEXTURE_KEY);
      for (let i = 0; i < this.carts.length; i++) {
        const cart = this.carts[i];
        const frame = this.blitter?.texture?.get?.(cart.frameKey);
        if (frame && typeof cart.bob.setFrame === 'function') {
          cart.bob.setFrame(frame);
        }
      }
      const dustFrame = this.blitter?.texture?.get?.(CART_DUST_FRAME);
      if (dustFrame) {
        for (let i = 0; i < this.dustPuffs.length; i++) {
          const puff = this.dustPuffs[i];
          if (typeof puff.bob.setFrame === 'function') {
            puff.bob.setFrame(dustFrame);
          }
        }
      }
    };
    img.src = LOGISTICS_CART_ATLAS_DATA_URI;
  }

  private collectBuildingNodes(): SupplyBuildingNode[] {
    const group = this.context.entities?.getBuildings?.();
    const children = group?.getChildren?.() ?? [];
    const nodes: SupplyBuildingNode[] = [];

    for (let i = 0; i < children.length; i++) {
      const b = children[i] as Phaser.GameObjects.GameObject & { x?: number; y?: number };
      if (!b?.active) continue;
      const hp = b.getData?.('hp') as number | undefined;
      if (typeof hp === 'number' && (!Number.isFinite(hp) || hp <= 0)) continue;
      const def = b.getData?.('def') as { type?: BuildingType } | undefined;
      const owner = b.getData?.('owner') as number | undefined;
      if (!def?.type || typeof owner !== 'number' || !Number.isFinite(owner)) continue;
      if (typeof b.x !== 'number' || !Number.isFinite(b.x) || typeof b.y !== 'number' || !Number.isFinite(b.y)) continue;
      const entrance = b.getData?.('entrancePoint') as { x?: number; y?: number } | undefined;
      const hasEntrance =
        entrance != null &&
        typeof entrance.x === 'number' &&
        typeof entrance.y === 'number' &&
        Number.isFinite(entrance.x) &&
        Number.isFinite(entrance.y);
      nodes.push(
        hasEntrance
          ? { x: b.x, y: b.y, owner, type: def.type, entranceX: entrance.x, entranceY: entrance.y }
          : { x: b.x, y: b.y, owner, type: def.type },
      );
    }

    return nodes;
  }

  public syncRoutes(nowMs?: number): void {
    const now = this.resolveNowMs(nowMs);
    this.lastRouteSyncMs = now;

    // Prune expired or clock-rewound disruption cooldowns
    for (const [routeId, until] of this.disruptedUntil) {
      if (until <= now || until - now > ROUTE_DISRUPTION_MS) this.disruptedUntil.delete(routeId);
    }

    const routes = deriveSupplyRoutes(this.collectBuildingNodes(), MAX_LOGISTICS_CARTS);
    const existingById = this.syncExistingById;
    existingById.clear();
    for (let i = 0; i < this.carts.length; i++) {
      const c = this.carts[i];
      if (c.active) existingById.set(c.routeId, c);
    }

    // Deactivate carts whose routes no longer exist
    const nextRouteIds = this.syncNextRouteIds;
    nextRouteIds.clear();
    for (let i = 0; i < routes.length; i++) {
      nextRouteIds.add(routes[i].id);
    }
    for (let i = 0; i < this.carts.length; i++) {
      const c = this.carts[i];
      if (c.active && !nextRouteIds.has(c.routeId)) {
        c.active = false;
        c.bob.x = OFFSCREEN_POS;
        c.bob.y = OFFSCREEN_POS;
        c.stack?.setVisible(false);
      }
    }

    const useStacks = this.shouldUseSpriteStacks();

    // Activate or preserve carts for each derived route
    for (let i = 0; i < routes.length; i++) {
      const route = routes[i];
      if (existingById.has(route.id)) continue;

      let slot: CartAgent | undefined;
      for (let j = 0; j < this.carts.length; j++) {
        if (!this.carts[j].active) {
          slot = this.carts[j];
          break;
        }
      }

      const routeDx = route.toX - route.fromX;
      const routeDy = route.toY - route.fromY;
      const invDist = route.distance > 0 ? 1 / route.distance : 0;
      const perpUnitX = -routeDy * invDist;
      const perpUnitY = routeDx * invDist;
      const facingLeftOutbound = isCartFacingLeft(route.fromX, route.fromY, route.toX, route.toY, false);
      const facingLeftReturn = isCartFacingLeft(route.fromX, route.fromY, route.toX, route.toY, true);

      if (!slot && this.carts.length < MAX_LOGISTICS_CARTS) {
        const initialFrame = resolveCartFrame(route.cargo, false, facingLeftOutbound);
        const bob = this.blitter
          ? this.blitter.create(OFFSCREEN_POS, OFFSCREEN_POS, initialFrame)
          : ({ x: OFFSCREEN_POS, y: OFFSCREEN_POS, alpha: 1, setFrame: () => {} } as unknown as Phaser.GameObjects.Bob);
        slot = {
          routeId: route.id,
          owner: route.owner,
          cargo: route.cargo,
          fromX: route.fromX,
          fromY: route.fromY,
          toX: route.toX,
          toY: route.toY,
          distance: route.distance,
          dx: routeDx,
          dy: routeDy,
          perpUnitX,
          perpUnitY,
          facingLeftOutbound,
          facingLeftReturn,
          isRegional: Boolean(route.isRegional),
          routeLabel: route.routeLabel,
          progress: (i * 0.37) % 1, // deterministic phase stagger
          returning: false,
          x: route.fromX,
          y: route.fromY,
          lateralRoadOffset: 0,
          active: true,
          frameKey: initialFrame,
          dustAccumulatorMs: 0,
          escortCount: 0,
          nearbyRaiderCount: 0,
          sheltered: false,
          bob,
          stack: useStacks
            ? createSpriteStack(this.scene, getCartStackSpec(route.cargo), {
                initialIsoAngle: worldVectorToIsoAngle(routeDx, routeDy) ?? 0,
              })
            : null,
        };
        slot.stack?.setVisible(false);
        this.carts.push(slot);
      } else if (slot) {
        slot.routeId = route.id;
        slot.owner = route.owner;
        slot.cargo = route.cargo;
        slot.fromX = route.fromX;
        slot.fromY = route.fromY;
        slot.toX = route.toX;
        slot.toY = route.toY;
        slot.distance = route.distance;
        slot.dx = routeDx;
        slot.dy = routeDy;
        slot.perpUnitX = perpUnitX;
        slot.perpUnitY = perpUnitY;
        slot.facingLeftOutbound = facingLeftOutbound;
        slot.facingLeftReturn = facingLeftReturn;
        slot.isRegional = Boolean(route.isRegional);
        slot.routeLabel = route.routeLabel;
        slot.progress = (i * 0.37) % 1;
        slot.returning = false;
        slot.lateralRoadOffset = 0;
        slot.active = true;
        slot.dustAccumulatorMs = 0;
        slot.escortCount = 0;
        slot.nearbyRaiderCount = 0;
        slot.sheltered = false;
        slot.frameKey = resolveCartFrame(route.cargo, false, facingLeftOutbound);
        const routeAngle = worldVectorToIsoAngle(routeDx, routeDy) ?? 0;
        if (slot.stack) {
          slot.stack.setSpec(getCartStackSpec(route.cargo));
          slot.stack.setHeading(routeAngle);
          slot.stack.setVisible(false);
        } else if (useStacks) {
          slot.stack = createSpriteStack(this.scene, getCartStackSpec(route.cargo), {
            initialIsoAngle: routeAngle,
          });
          slot.stack?.setVisible(false);
        }
      }

      if (slot) {
        this.updateCartPosition(slot);
      }
    }

    existingById.clear();
    nextRouteIds.clear();
  }

  private shouldUseSpriteStacks(): boolean {
    const qualityLevel = (
      this.scene as unknown as { graphicsQuality?: { getStatus?: () => { level?: string } } }
    )?.graphicsQuality?.getStatus?.()?.level;
    return qualityLevel !== 'low';
  }

  private updateCartPosition(
    cart: CartAgent,
    dtSec = 0,
    terrain?: { getRoadSpeedMultiplierAt?: (x: number, y: number) => number },
  ): void {
    const t = cart.returning ? 1 - cart.progress : cart.progress;
    const perpUnitX = cart.perpUnitX;
    const perpUnitY = cart.perpUnitY;
    // Slight perpendicular lane offset so outbound/return carts pass cleanly
    const laneSign = cart.returning ? -1 : 1;
    const baseX = cart.fromX + cart.dx * t + perpUnitX * LANE_OFFSET_PX * laneSign;
    const baseY = cart.fromY + cart.dy * t + perpUnitY * LANE_OFFSET_PX * laneSign;

    if (dtSec > 0 && cart.distance > 0 && typeof terrain?.getRoadSpeedMultiplierAt === 'function') {
      const clampedT = Math.max(0, Math.min(1, t));
      let targetOffset = 0;
      if (Math.sin(Math.PI * clampedT) >= 0.05) {
        targetOffset = computeRoadLateralOffsetFromSamples(
          terrain.getRoadSpeedMultiplierAt(baseX, baseY),
          terrain.getRoadSpeedMultiplierAt(
            baseX - perpUnitX * CART_ROAD_PROBE_DISTANCE,
            baseY - perpUnitY * CART_ROAD_PROBE_DISTANCE,
          ),
          terrain.getRoadSpeedMultiplierAt(
            baseX + perpUnitX * CART_ROAD_PROBE_DISTANCE,
            baseY + perpUnitY * CART_ROAD_PROBE_DISTANCE,
          ),
          clampedT,
        );
      }
      const blend = Math.min(1, dtSec * CART_ROAD_SMOOTHING_RATE);
      cart.lateralRoadOffset += (targetOffset - cart.lateralRoadOffset) * blend;
    }

    cart.x = baseX + perpUnitX * cart.lateralRoadOffset;
    cart.y = baseY + perpUnitY * cart.lateralRoadOffset;
  }

  private handleDelivery(
    cart: CartAgent,
    nowMs: number,
    view: Phaser.Geom.Rectangle | undefined,
    terrain: { getHeightAt?: (x: number, y: number) => number } | undefined,
  ): void {
    this.totalDeliveries++;
    const info = CARGO_COLORS[cart.cargo];
    const bonus = cart.isRegional ? REGIONAL_CART_DELIVERY_BONUS : CART_DELIVERY_BONUS;

    if (cart.owner === 0) {
      this.context.state?.addResources?.({ [info.resource]: bonus });
      let inView = !view;
      if (view) {
        const destIsoX = cart.toX - cart.toY;
        if (destIsoX >= view.x - VIEW_PADDING && destIsoX <= view.x + view.width + VIEW_PADDING) {
          const elev = terrain?.getHeightAt?.(cart.toX, cart.toY) ?? 0;
          const destIsoY = isoElevDepth(cart.toX, cart.toY, Number.isFinite(elev) ? elev : 0);
          inView = destIsoY >= view.y - VIEW_PADDING && destIsoY <= view.y + view.height + VIEW_PADDING;
        }
      }
      if (inView) {
        const destKey = `${Math.round(cart.toX)}:${Math.round(cart.toY)}:${info.resource}`;
        const lastShown = this.lastDeliveryFeedbackByDest.get(destKey) ?? Number.NEGATIVE_INFINITY;
        if (nowMs - lastShown >= DELIVERY_FEEDBACK_COOLDOWN_MS || lastShown > nowMs) {
          this.lastDeliveryFeedbackByDest.set(destKey, nowMs);
          this.context.systems?.getFeedbackSystem?.()?.showFloatingResource?.(
            cart.toX,
            cart.toY,
            bonus,
            info.label,
          );
        }
      }
    } else if (cart.owner === 1) {
      const enemyAI = this.context.systems?.getEnemyAI?.();
      if (enemyAI?.resources) {
        enemyAI.resources[info.resource] += bonus;
      }
    }
  }

  private emitDustPuff(isoX: number, isoY: number, facingLeft: boolean, baseAlpha = 0.42): void {
    if (!this.blitter) return;
    let puff: CartDustPuff | null = null;
    for (let i = 0; i < this.dustPuffs.length; i++) {
      if (!this.dustPuffs[i].active) {
        puff = this.dustPuffs[i];
        break;
      }
    }
    if (!puff) {
      if (this.dustPuffs.length >= MAX_CART_DUST_PUFFS) return;
      const bob = this.blitter.create(OFFSCREEN_POS, OFFSCREEN_POS, CART_DUST_FRAME);
      puff = {
        bob,
        active: false,
        ageMs: 0,
        lifespanMs: CART_DUST_LIFESPAN_MS,
        isoX: OFFSCREEN_POS,
        isoY: OFFSCREEN_POS,
        vx: 0,
        vy: -8,
        baseAlpha: 0.42,
      };
      this.dustPuffs.push(puff);
    }
    const trailOffsetX = facingLeft ? 8 : -8;
    puff.active = true;
    puff.ageMs = 0;
    puff.lifespanMs = CART_DUST_LIFESPAN_MS;
    puff.isoX = isoX + trailOffsetX;
    puff.isoY = isoY - 2;
    puff.vx = facingLeft ? 5 : -5;
    puff.vy = -9;
    puff.baseAlpha = baseAlpha;
    puff.bob.x = puff.isoX - FAR_BADGE_SIZE * 0.5;
    puff.bob.y = puff.isoY - FAR_BADGE_SIZE * 0.5;
    puff.bob.alpha = puff.baseAlpha;
  }

  private updateDustPuffs(deltaMs: number, useFarLod: boolean): void {
    if (this.dustPuffs.length === 0) return;
    if (useFarLod) {
      this.hideAllDustPuffs();
      return;
    }
    const dtSec = Math.max(0, deltaMs) / 1000;
    for (let i = 0; i < this.dustPuffs.length; i++) {
      const puff = this.dustPuffs[i];
      if (!puff.active) continue;
      puff.ageMs += deltaMs;
      if (puff.ageMs >= puff.lifespanMs) {
        puff.active = false;
        puff.bob.x = OFFSCREEN_POS;
        puff.bob.y = OFFSCREEN_POS;
        puff.bob.alpha = 0;
        continue;
      }
      puff.isoX += puff.vx * dtSec;
      puff.isoY += puff.vy * dtSec;
      const progress = puff.ageMs / puff.lifespanMs;
      puff.bob.x = puff.isoX - FAR_BADGE_SIZE * 0.5;
      puff.bob.y = puff.isoY - FAR_BADGE_SIZE * 0.5;
      puff.bob.alpha = puff.baseAlpha * (1 - progress);
    }
  }

  private hideAllDustPuffs(): void {
    for (let i = 0; i < this.dustPuffs.length; i++) {
      const puff = this.dustPuffs[i];
      if (puff.active) {
        puff.active = false;
        puff.bob.x = OFFSCREEN_POS;
        puff.bob.y = OFFSCREEN_POS;
        puff.bob.alpha = 0;
      }
    }
  }

  private scanForRaids(nowMs: number): void {
    this.lastRaidScanMs = nowMs;
    const unitsGroup = this.context.entities?.getUnits?.();
    const children = unitsGroup?.getChildren?.();

    let raiderCount = 0;
    if (children && children.length > 0) {
      for (let i = 0; i < children.length; i++) {
        const u = children[i] as Phaser.GameObjects.GameObject & { x?: number; y?: number };
        if (!u?.active) continue;
        if (u.getData?.('_dead')) continue;
        const hp = u.getData?.('hp') as number | undefined;
        if (typeof hp === 'number' && (!Number.isFinite(hp) || hp <= 0)) continue;
        const owner = u.getData?.('owner') as number | undefined;
        if (typeof owner !== 'number' || !Number.isFinite(owner) || owner < 0) continue;
        const unitType = (u.getData?.('unitType') ?? (u as unknown as { unitType?: string }).unitType) as string | undefined;
        if (!unitType || unitType === 'Villager' || unitType === 'Animal') continue;
        if (typeof u.x !== 'number' || !Number.isFinite(u.x) || typeof u.y !== 'number' || !Number.isFinite(u.y)) continue;
        let slot = this.raiderPool[raiderCount];
        if (!slot) {
          slot = { x: u.x, y: u.y, owner };
          this.raiderPool.push(slot);
        } else {
          slot.x = u.x;
          slot.y = u.y;
          slot.owner = owner;
        }
        this.raiders[raiderCount] = slot;
        raiderCount++;
      }
    }
    this.raiders.length = raiderCount;

    if (raiderCount === 0) {
      for (let i = 0; i < this.carts.length; i++) {
        this.carts[i].escortCount = 0;
        this.carts[i].nearbyRaiderCount = 0;
      }
      return;
    }

    const playerTownBellActive = this.isTownBellActive(0);
    let enemyTownBellActive: boolean | undefined;

    for (let i = 0; i < this.carts.length; i++) {
      const cart = this.carts[i];
      if (!cart.active || (this.disruptedUntil.get(cart.routeId) ?? 0) > nowMs) {
        cart.escortCount = 0;
        cart.nearbyRaiderCount = 0;
        continue;
      }

      const outcome = evaluateConvoyRaidOutcome(cart.x, cart.y, cart.owner, this.raiders);
      cart.escortCount = outcome.escortCount;
      cart.nearbyRaiderCount = outcome.raiderCount;

      let townBellActive: boolean;
      if (cart.owner === 0) {
        townBellActive = playerTownBellActive;
      } else if (cart.owner === 1) {
        if (enemyTownBellActive === undefined) {
          enemyTownBellActive = this.isTownBellActive(1);
        }
        townBellActive = enemyTownBellActive;
      } else {
        townBellActive = this.isTownBellActive(cart.owner);
      }
      this.bellEvalInput.townBellActive = townBellActive;
      this.bellEvalInput.escortCount = outcome.escortCount;
      this.bellEvalInput.isDisrupted = false;
      const bellMode = evaluateCartTownBellMode(this.bellEvalInput);
      if (bellMode === 'sheltered_in_depot') {
        cart.sheltered = true;
        continue;
      }

      if (cart.returning) continue;
      if (outcome.raided && outcome.raiderOwner !== null) {
        this.handleRaid(cart, outcome.raiderOwner, nowMs);
      } else if (outcome.escortRepelled) {
        this.handleEscortRepel(cart, nowMs);
      }
    }
  }

  private handleEscortRepel(cart: CartAgent, nowMs: number): void {
    const lastShown = this.lastEscortFeedbackByRoute.get(cart.routeId) ?? Number.NEGATIVE_INFINITY;
    if (nowMs - lastShown < ESCORT_FEEDBACK_COOLDOWN_MS && lastShown <= nowMs) {
      return;
    }
    this.lastEscortFeedbackByRoute.set(cart.routeId, nowMs);
    this.totalEscortSaves++;
    if (cart.owner === 0) {
      this.context.systems?.getFeedbackSystem?.()?.showFloatingText?.(
        cart.x,
        cart.y - 16,
        'Escort repelled raid!',
        '#38bdf8',
      );
    }
  }

  private handleRaid(cart: CartAgent, raiderOwner: number, nowMs: number): void {
    this.totalRaids++;
    const disruptedUntilMs = nowMs + ROUTE_DISRUPTION_MS;
    this.disruptedUntil.set(cart.routeId, disruptedUntilMs);
    this.ambushSites.set(cart.routeId, {
      routeId: cart.routeId,
      owner: cart.owner,
      x: cart.x,
      y: cart.y,
      isoX: cart.x - cart.y,
      cachedIsoY: null,
      isRegional: cart.isRegional,
      untilMs: disruptedUntilMs,
      smokeAccumulatorMs: 0,
    });
    cart.progress = 0;
    cart.returning = false;
    cart.lateralRoadOffset = 0;
    cart.escortCount = 0;
    cart.nearbyRaiderCount = 0;
    cart.bob.x = OFFSCREEN_POS;
    cart.bob.y = OFFSCREEN_POS;
    cart.stack?.setVisible(false);

    const info = CARGO_COLORS[cart.cargo];
    const feedback = this.context.systems?.getFeedbackSystem?.();

    const plunder = cart.isRegional ? REGIONAL_CART_RAID_PLUNDER : CART_RAID_PLUNDER;
    if (raiderOwner === 0) {
      this.context.state?.addResources?.({ [info.resource]: plunder });
      feedback?.showFloatingResource?.(cart.x, cart.y, plunder, info.label);
    } else if (raiderOwner === 1) {
      const enemyAI = this.context.systems?.getEnemyAI?.();
      if (enemyAI?.resources) {
        enemyAI.resources[info.resource] += plunder;
      }
    }

    if (cart.owner === 0) {
      const alertLabel = cart.isRegional
        ? (cart.routeLabel ? `Regional Convoy (${cart.routeLabel})` : 'Regional Convoy')
        : 'Supply Cart';
      feedback?.showFloatingText?.(cart.x, cart.y - 16, cart.isRegional ? 'Convoy raided!' : 'Supply raided!', '#f87171');
      feedback?.reportPlayerUnderAttack?.('building', cart.x, cart.y, alertLabel);
    }
  }

  private readonly handleUpdate = (_time: number, delta: number): void => {
    if (this.destroyed) return;
    const scene = this.scene as { isPaused?: boolean; gameSpeed?: number } | undefined;
    if (scene?.isPaused) return;
    const speed = typeof scene?.gameSpeed === 'number' && Number.isFinite(scene.gameSpeed)
      ? Math.max(0, scene.gameSpeed)
      : 1;
    if (speed === 0) return;

    const safeDelta = Number.isFinite(delta) ? delta : 0;
    const clampedDeltaMs = Math.min(100, Math.max(0, safeDelta)) * speed;
    this.step(clampedDeltaMs, this.getSimulationTimeMs());
  };

  /**
   * Deterministic simulation & render step (callable directly in tests).
   */
  public step(deltaMs: number, nowMs: number): void {
    if (this.destroyed) return;
    const safeDeltaMs = Number.isFinite(deltaMs) ? Math.max(0, deltaMs) : 0;
    const safeNowMs = this.resolveNowMs(nowMs);

    if (safeNowMs - this.lastRouteSyncMs >= ROUTE_SYNC_INTERVAL_MS || this.lastRouteSyncMs > safeNowMs) {
      this.syncRoutes(safeNowMs);
    }

    const dtSec = safeDeltaMs / 1000;
    const terrain = this.context.systems?.getTerrainSystem?.();
    const shouldStampRoad = safeNowMs - this.lastRoadStampMs >= ROAD_STAMP_INTERVAL_MS || this.lastRoadStampMs > safeNowMs;
    if (shouldStampRoad) {
      this.lastRoadStampMs = safeNowMs;
    }

    const cam = this.scene?.cameras?.main;
    const rawView = cam?.worldView;
    const view =
      rawView &&
      Number.isFinite(rawView.x) &&
      Number.isFinite(rawView.y) &&
      Number.isFinite(rawView.width) &&
      Number.isFinite(rawView.height)
        ? rawView
        : undefined;
    const viewLeft = view ? view.x - VIEW_PADDING : -Infinity;
    const viewRight = view ? view.x + view.width + VIEW_PADDING : Infinity;
    const viewTop = view ? view.y - VIEW_PADDING : -Infinity;
    const viewBottom = view ? view.y + view.height + VIEW_PADDING : Infinity;
    const useFarLod = typeof cam?.zoom === 'number' && Number.isFinite(cam.zoom) && cam.zoom < FAR_LOD_ZOOM_THRESHOLD;
    const allowSpriteStacks = !useFarLod && this.shouldUseSpriteStacks();
    const currentSeason = this.context.state?.getSnapshot?.().currentSeason;
    const currentHour = this.context.systems?.getDayNightSystem?.()?.getState?.().hour;
    const playerTownBellActive = this.isTownBellActive(0);
    let enemyTownBellActive: boolean | undefined;
    if (this.tacticalOverlayDirty) {
      this.tacticalOverlay?.clear();
      this.tacticalOverlayDirty = false;
    }

    for (let i = 0; i < this.carts.length; i++) {
      const cart = this.carts[i];
      if (!cart.active) continue;

      const isDisrupted = (this.disruptedUntil.get(cart.routeId) ?? 0) > safeNowMs;
      let townBellActive: boolean;
      if (cart.owner === 0) {
        townBellActive = playerTownBellActive;
      } else if (cart.owner === 1) {
        if (enemyTownBellActive === undefined) {
          enemyTownBellActive = this.isTownBellActive(1);
        }
        townBellActive = enemyTownBellActive;
      } else {
        townBellActive = this.isTownBellActive(cart.owner);
      }
      this.bellEvalInput.townBellActive = townBellActive;
      this.bellEvalInput.escortCount = cart.escortCount;
      this.bellEvalInput.isDisrupted = isDisrupted;
      const bellMode = evaluateCartTownBellMode(this.bellEvalInput);

      if (bellMode === 'disrupted') {
        cart.sheltered = false;
        cart.bob.x = OFFSCREEN_POS;
        cart.bob.y = OFFSCREEN_POS;
        cart.stack?.setVisible(false);
        continue;
      }

      if (bellMode === 'sheltered_in_depot') {
        cart.sheltered = true;
        cart.bob.x = OFFSCREEN_POS;
        cart.bob.y = OFFSCREEN_POS;
        cart.stack?.setVisible(false);
        cart.dustAccumulatorMs = 0;
        continue;
      }

      cart.sheltered = false;

      const rawRoadMult = terrain?.getRoadSpeedMultiplierAt?.(cart.x, cart.y);
      const roadMult = typeof rawRoadMult === 'number' && Number.isFinite(rawRoadMult) && rawRoadMult > 0 ? rawRoadMult : 1.0;
      const rawEnvSpeedMult = resolveCaravanSpeedMultiplier(currentSeason, currentHour, roadMult, cart.cargo);
      const envSpeedMult = Number.isFinite(rawEnvSpeedMult) && rawEnvSpeedMult > 0 ? rawEnvSpeedMult : 1.0;
      const baseSpeed = cart.returning ? CART_RETURN_SPEED : CART_OUTBOUND_SPEED;
      const stepDist = baseSpeed * roadMult * envSpeedMult * dtSec;
      cart.progress += cart.distance > 0 ? stepDist / cart.distance : 0;

      if (cart.progress >= 1) {
        cart.progress %= 1;
        if (!cart.returning) {
          this.handleDelivery(cart, safeNowMs, view, terrain);
          cart.returning = true;
        } else {
          cart.returning = false;
        }
      }

      const prevX = cart.x;
      const prevY = cart.y;
      this.updateCartPosition(cart, dtSec, terrain);

      if (shouldStampRoad && terrain?.emergentRoads?.recordTrafficAt) {
        terrain.emergentRoads.recordTrafficAt(cart.x, cart.y, CART_ROAD_TRAFFIC_HEAT);
      }

      // Elevation-invariant horizontal frustum reject before terrain height lookup
      const isoX = cart.x - cart.y;
      if (view && (isoX < viewLeft || isoX > viewRight)) {
        cart.bob.x = OFFSCREEN_POS;
        cart.bob.y = OFFSCREEN_POS;
        cart.stack?.setVisible(false);
        continue;
      }

      const elev = terrain?.getHeightAt?.(cart.x, cart.y) ?? 0;
      const isoY = isoElevDepth(cart.x, cart.y, Number.isFinite(elev) ? elev : 0);

      if (view && (isoY < viewTop || isoY > viewBottom)) {
        cart.bob.x = OFFSCREEN_POS;
        cart.bob.y = OFFSCREEN_POS;
        cart.stack?.setVisible(false);
        continue;
      }

      const facingLeft = cart.returning ? cart.facingLeftReturn : cart.facingLeftOutbound;
      const targetFrame = resolveCartFrame(cart.cargo, useFarLod, facingLeft);
      if (cart.frameKey !== targetFrame) {
        cart.frameKey = targetFrame;
        if (typeof cart.bob.setFrame === 'function') {
          cart.bob.setFrame(targetFrame);
        }
      }
      const rollBounce = useFarLod ? 0 : Math.sin(cart.progress * cart.distance * 0.14) * 0.8;
      if (allowSpriteStacks && cart.stack) {
        // Near-LOD pseudo-3D sprite stack rotating smoothly along actual travel vector
        cart.bob.x = OFFSCREEN_POS;
        cart.bob.y = OFFSCREEN_POS;
        const moveDx = cart.x - prevX;
        const moveDy = cart.y - prevY;
        const hasMoveHeading = moveDx * moveDx + moveDy * moveDy > 0.0025;
        const headingDx = hasMoveHeading
          ? moveDx
          : (cart.returning ? -cart.dx : cart.dx);
        const headingDy = hasMoveHeading
          ? moveDy
          : (cart.returning ? -cart.dy : cart.dy);
        const maxTurnStep = Math.max(0.18, dtSec * 8);
        cart.stack.smoothTurnToWorldHeading(headingDx, headingDy, maxTurnStep);
        cart.stack.setPosition(isoX, isoY + rollBounce);
        cart.stack.setDepth(isoY + 4);
        cart.stack.setVisible(true);
      } else {
        cart.stack?.setVisible(false);
        cart.bob.alpha = 1.0;
        cart.bob.x = isoX - (useFarLod ? FAR_BADGE_SIZE * 0.5 : WORLD_CART_W * 0.5);
        cart.bob.y = isoY - (useFarLod ? FAR_BADGE_SIZE * 0.5 : WORLD_CART_H * 0.75) + rollBounce;
      }

      if (!useFarLod && this.tacticalOverlay && cart.owner === 0 && cart.escortCount > 0) {
        const posture = resolveConvoyTacticalPosture(cart.escortCount, cart.nearbyRaiderCount, false);
        const aura = resolveConvoyEscortAuraStyle(cart.owner, posture, cart.isRegional);
        if (aura.visible) {
          this.tacticalOverlay.fillStyle(aura.fillColor, aura.fillAlpha);
          this.tacticalOverlay.fillEllipse(isoX, isoY + 2, aura.radiusX * 2, aura.radiusY * 2);
          this.tacticalOverlay.lineStyle(aura.lineWidth, aura.ringColor, aura.ringAlpha);
          this.tacticalOverlay.strokeEllipse(isoX, isoY + 2, aura.radiusX * 2, aura.radiusY * 2);
          this.tacticalOverlayDirty = true;
        }
      }

      const dustAlpha = !useFarLod && safeDeltaMs > 0
        ? resolveCaravanDustAlpha(currentSeason, currentHour, roadMult, cart.returning)
        : 0;
      if (dustAlpha > 0) {
        const dustIntervalMs = resolveCaravanDustIntervalMs(currentSeason, roadMult, CART_DUST_INTERVAL_MS);
        cart.dustAccumulatorMs += safeDeltaMs;
        if (cart.dustAccumulatorMs >= dustIntervalMs) {
          cart.dustAccumulatorMs %= dustIntervalMs;
          this.emitDustPuff(isoX, isoY, facingLeft, dustAlpha);
        }
      } else {
        cart.dustAccumulatorMs = 0;
      }
    }

    this.updateAmbushSites(safeDeltaMs, safeNowMs, view, viewLeft, viewRight, viewTop, viewBottom, useFarLod, terrain);
    this.updateDustPuffs(safeDeltaMs, useFarLod);

    if (safeNowMs - this.lastRaidScanMs >= RAID_SCAN_INTERVAL_MS || this.lastRaidScanMs > safeNowMs) {
      this.scanForRaids(safeNowMs);
    }
  }

  private updateAmbushSites(
    deltaMs: number,
    nowMs: number,
    view: Phaser.Geom.Rectangle | undefined,
    viewLeft: number,
    viewRight: number,
    viewTop: number,
    viewBottom: number,
    useFarLod: boolean,
    terrain: { getHeightAt?: (x: number, y: number) => number } | undefined,
  ): void {
    if (this.ambushSites.size === 0) return;

    for (const [routeId, site] of this.ambushSites) {
      const remainingMs = site.untilMs - nowMs;
      if (remainingMs <= 0 || remainingMs > ROUTE_DISRUPTION_MS) {
        this.ambushSites.delete(routeId);
        continue;
      }
      if (useFarLod) continue;

      const isoX = site.isoX;
      if (view && (isoX < viewLeft || isoX > viewRight)) {
        continue;
      }

      let isoY = site.cachedIsoY;
      if (isoY === null) {
        const elev = terrain?.getHeightAt?.(site.x, site.y) ?? 0;
        isoY = isoElevDepth(site.x, site.y, Number.isFinite(elev) ? elev : 0);
        site.cachedIsoY = isoY;
      }
      if (view && (isoY < viewTop || isoY > viewBottom)) {
        continue;
      }

      const marker = resolveConvoyAmbushMarkerStyle(
        remainingMs,
        ROUTE_DISRUPTION_MS,
        nowMs,
        site.isRegional,
      );
      if (!marker.visible) continue;

      if (this.tacticalOverlay) {
        this.tacticalOverlay.fillStyle(marker.fillColor, marker.fillAlpha);
        this.tacticalOverlay.fillEllipse(isoX, isoY + 2, marker.radiusX * 2, marker.radiusY * 2);
        this.tacticalOverlay.lineStyle(1.75, marker.ringColor, marker.ringAlpha);
        this.tacticalOverlay.strokeEllipse(
          isoX,
          isoY + 2,
          (marker.radiusX + marker.pulseRadiusAdd) * 2,
          (marker.radiusY + marker.pulseRadiusAdd * 0.55) * 2,
        );
        this.tacticalOverlayDirty = true;
      }

      if (deltaMs > 0) {
        site.smokeAccumulatorMs += deltaMs;
        if (site.smokeAccumulatorMs >= CONVOY_AMBUSH_SMOKE_INTERVAL_MS) {
          site.smokeAccumulatorMs %= CONVOY_AMBUSH_SMOKE_INTERVAL_MS;
          this.emitDustPuff(isoX, isoY - 3, false, marker.smokeAlpha);
        }
      }
    }
  }

  /**
   * Read-only summary of active supply routes with an endpoint near (x, y) for
   * the selected building inspector (O(active carts), zero per-frame work).
   */
  public getRouteSummaryNear(
    x: number,
    y: number,
    owner: number,
    radius = 96,
    nowMs?: number,
  ): { connected: number; raided: number; regional: number } {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(owner) || !Number.isFinite(radius) || radius < 0) {
      return { connected: 0, raided: 0, regional: 0 };
    }
    const now = this.resolveNowMs(nowMs);
    const radiusSq = radius * radius;
    let connected = 0;
    let raided = 0;
    let regional = 0;

    for (let i = 0; i < this.carts.length; i++) {
      const cart = this.carts[i];
      if (!cart.active || cart.owner !== owner) continue;
      const dxFrom = cart.fromX - x;
      const dyFrom = cart.fromY - y;
      const dxTo = cart.toX - x;
      const dyTo = cart.toY - y;
      if (dxFrom * dxFrom + dyFrom * dyFrom <= radiusSq || dxTo * dxTo + dyTo * dyTo <= radiusSq) {
        connected++;
        if (cart.isRegional) regional++;
        if ((this.disruptedUntil.get(cart.routeId) ?? 0) > now) raided++;
      }
    }

    return { connected, raided, regional };
  }

  public getDisruptedRouteIds(nowMs?: number): ReadonlySet<string> {
    if (this.disruptedUntil.size === 0) return EMPTY_DISRUPTED_ROUTE_IDS;
    const now = this.resolveNowMs(nowMs);
    const activeIds = this.activeDisruptedRouteIdScratch;
    activeIds.clear();
    for (const [routeId, until] of this.disruptedUntil) {
      if (until > now) activeIds.add(routeId);
    }
    return activeIds.size === 0 ? EMPTY_DISRUPTED_ROUTE_IDS : activeIds;
  }

  public serializeState(nowMs?: number): SerializedLogisticsState {
    const now = this.resolveNowMs(nowMs);
    const disruptedRoutes: Array<{ routeId: string; remainingMs: number }> = [];
    for (const [routeId, until] of this.disruptedUntil) {
      if (until > now) {
        disruptedRoutes.push({
          routeId,
          remainingMs: Math.min(ROUTE_DISRUPTION_MS, Math.round(until - now)),
        });
      }
    }
    return {
      totalDeliveries: this.totalDeliveries,
      totalRaids: this.totalRaids,
      disruptedRoutes,
    };
  }

  public restoreState(state: SerializedLogisticsState | undefined, nowMs?: number): void {
    const now = this.resolveNowMs(nowMs);
    this.disruptedUntil.clear();
    this.ambushSites.clear();
    this.tacticalOverlay?.clear();
    this.tacticalOverlayDirty = false;
    this.lastDeliveryFeedbackByDest.clear();
    this.lastEscortFeedbackByRoute.clear();
    this.totalEscortSaves = 0;
    this.hideAllDustPuffs();
    this.lastRouteSyncMs = -ROUTE_SYNC_INTERVAL_MS;
    this.lastRaidScanMs = now;

    if (state) {
      this.totalDeliveries = typeof state.totalDeliveries === 'number'
        && Number.isFinite(state.totalDeliveries)
        && state.totalDeliveries > 0
        ? Math.floor(state.totalDeliveries)
        : 0;
      this.totalRaids = typeof state.totalRaids === 'number'
        && Number.isFinite(state.totalRaids)
        && state.totalRaids > 0
        ? Math.floor(state.totalRaids)
        : 0;

      if (Array.isArray(state.disruptedRoutes)) {
        for (const entry of state.disruptedRoutes) {
          if (
            entry
            && typeof entry.routeId === 'string'
            && entry.routeId.length > 0
            && typeof entry.remainingMs === 'number'
            && Number.isFinite(entry.remainingMs)
            && entry.remainingMs > 0
          ) {
            this.disruptedUntil.set(entry.routeId, now + Math.min(ROUTE_DISRUPTION_MS, entry.remainingMs));
          }
        }
      }
    } else {
      this.totalDeliveries = 0;
      this.totalRaids = 0;
    }

    this.syncRoutes(now);
  }

  private isTownBellActive(owner: number): boolean {
    const contextVillagers = this.context.systems?.getVillagerSystem?.() as
      | { isTownBellActive?: (owner?: number) => boolean }
      | undefined;
    if (typeof contextVillagers?.isTownBellActive === 'function') {
      return contextVillagers.isTownBellActive(owner) === true;
    }
    const sceneVillagers = (
      this.scene as MainScene & {
        villagerSystem?: { isTownBellActive?: (owner?: number) => boolean };
      }
    )?.villagerSystem;
    return sceneVillagers?.isTownBellActive?.(owner) === true;
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.scene?.events?.off?.(Phaser.Scenes.Events.UPDATE, this.handleUpdate, this);
    this.scene?.events?.off?.(Phaser.Scenes.Events.SHUTDOWN, this.destroy, this);
    if (this.pendingAtlasImage) {
      this.pendingAtlasImage.onload = null;
      this.pendingAtlasImage = null;
    }
    for (let i = 0; i < this.carts.length; i++) {
      this.carts[i].stack?.destroy();
    }
    this.blitter?.destroy();
    this.tacticalOverlay?.destroy();
    this.carts.length = 0;
    this.dustPuffs.length = 0;
    this.raiders.length = 0;
    this.raiderPool.length = 0;
    this.syncExistingById.clear();
    this.syncNextRouteIds.clear();
    this.activeCartSnapshotScratch.length = 0;
    this.activeCartSnapshotPool.length = 0;
    this.activeAmbushSnapshotScratch.length = 0;
    this.activeAmbushSnapshotPool.length = 0;
    this.activeDisruptedRouteIdScratch.clear();
    this.disruptedUntil.clear();
    this.ambushSites.clear();
    this.lastDeliveryFeedbackByDest.clear();
    this.lastEscortFeedbackByRoute.clear();
    this.tacticalOverlayDirty = false;
  }
}
