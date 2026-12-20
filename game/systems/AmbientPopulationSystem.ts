import Phaser from 'phaser';

import { AmbientRole, BuildingType, MapMode, Season, UnitType } from '../../types';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { toIsoElevInto, toIsoInto, type Point2D } from '../utils/iso';
import { WORLD_CHARACTER_SCALE } from '../worldScale';
import { applyNearestTextureFilter, disableCanvasAntialiasing } from '../utils/crispSpriteTexture';
import { CIVILIAN_ATLAS_DATA_URI, CIVILIAN_ATLAS_META } from '../../assets/textures/generated/civilianAtlasData';
import {
  AMBIENT_CALM_STRIDE_RATE,
  AMBIENT_PANIC_STRIDE_RATE,
  resolveCitizenIsoFacingFlip,
  resolveCitizenStrideRotation,
  resolveCitizenStrideScaleY,
  resolveProsperityAnchorMultiplier,
  resolveProsperityCrowdProfile,
} from '../runtime/AmbientCitizenVisualModel';
import {
  AMBIENT_BELL_RETARGET_INTERVAL_MS,
  AMBIENT_BELL_SHELTER_DURATION_MS,
  evaluateAmbientTownBellAction,
  selectBellShelterAnchorIndex,
} from '../runtime/TownBellCivicResponseModel';

const MAX_CITIZENS = 220;
const MIN_CITIZENS = 8;
const DENSITY_FACTOR = 0.75;
const ANCHOR_REFRESH_MS = 1000;
const OFFSCREEN_POS = -100000;
const VIEW_PADDING = 96;
const NEARBY_ANCHOR_DISTANCE = 320;
const LOD_NEAR_DISTANCE = 900;
const LOD_NEAR_DISTANCE_SQ = LOD_NEAR_DISTANCE * LOD_NEAR_DISTANCE;
const LOD_MID_DISTANCE = 1800;
const LOD_MID_DISTANCE_SQ = LOD_MID_DISTANCE * LOD_MID_DISTANCE;
const THREAT_SCAN_MS = 400;
const THREAT_RADIUS = 220;
const THREAT_RADIUS_SQ = THREAT_RADIUS * THREAT_RADIUS;
const ALL_CLEAR_RADIUS = 300;
const ALL_CLEAR_RADIUS_SQ = ALL_CLEAR_RADIUS * ALL_CLEAR_RADIUS;
const PANIC_SPEED_MULTIPLIER = 1.9;
const SHELTER_ARRIVAL_RADIUS_SQ = 24 * 24;
const SHELTER_MIN_DURATION_MS = 4500;
const SHELTER_MAX_DURATION_MS = 8500;
const FLEE_FALLBACK_DISTANCE = 180;
export const AMBIENT_ROAD_STEER_LOOKAHEAD = 20;
export const AMBIENT_ROAD_STEER_BLEND = 0.55;
export const AMBIENT_FOOT_TRAFFIC_HEAT = 0.14;
export const AMBIENT_FOOT_TRAFFIC_INTERVAL_MS = 1200;
const ROAD_STEER_ANGLE_RAD = Math.PI / 5.5;
const ROAD_STEER_COS = Math.cos(ROAD_STEER_ANGLE_RAD);
const ROAD_STEER_SIN = Math.sin(ROAD_STEER_ANGLE_RAD);
const THREAT_CELL_SIZE = 300;
const SCENE_UPDATE_EVENT = Phaser.Scenes?.Events?.UPDATE ?? 'update';
const SCENE_SHUTDOWN_EVENT = Phaser.Scenes?.Events?.SHUTDOWN ?? 'shutdown';

function packThreatCellKey(cx: number, cy: number): number {
  return ((cx + 32768) << 16) | ((cy + 32768) & 0xffff);
}

const SOURCE_TEXTURE_KEY = 'civilian-atlas';
const TEXTURE_KEY = 'civilian-atlas-world-scale';
const FRAME_NEAR = 'civilian.near';

interface AmbientAnchor {
  x: number;
  y: number;
  owner: number;
  weight: number;
  radius: number;
  type: BuildingType;
}

interface ActivityProfile {
  jitterRadius: number;
  pauseChance: number;
  retargetMs: [number, number];
}

interface ThreatPoint {
  x: number;
  y: number;
  owner: number;
}

interface AmbientCitizen {
  x: number;
  y: number;
  targetX: number;
  targetY: number;
  speed: number;
  owner: number;
  anchorIndex: number;
  retargetAt: number;
  active: boolean;
  sprite: Phaser.GameObjects.Image;
  role: AmbientRole;
  tier: number;
  frameKey: string;
  panicking: boolean;
  shelteredUntil: number;
  shelterAnchorIndex: number;
  walkPhase: number;
  facingLeft: boolean;
  isMoving: boolean;
  lastStrideRot: number;
  lastStrideScaleY: number;
  positionDirty: boolean;
}

interface AnchorConfig {
  weight: number;
  radius: number;
  profile: ActivityProfile;
}

// Subtle warm sunlit variations so painted Roman sprites retain full detail under multiplicative tinting.
const ROLE_TINTS: Readonly<Record<AmbientRole, readonly number[]>> = Object.freeze({
  [AmbientRole.CIVILIAN]: Object.freeze([0xffffff, 0xfbf3e6, 0xf3e8d8, 0xece6dc, 0xf7eee2, 0xf0e4d2]),
  [AmbientRole.WORKER]: Object.freeze([0xffffff, 0xf7efe4, 0xeee4d6, 0xf3eadc]),
  [AmbientRole.MERCHANT]: Object.freeze([0xffffff, 0xfaf0ea, 0xf2eaf2, 0xf6eee4]),
  [AmbientRole.FARMER]: Object.freeze([0xffffff, 0xf4f6e8, 0xedf2e2, 0xf8f3e4]),
});

const SEASONAL_TEMPO_WINTER = Object.freeze({ speedMultiplier: 0.86, pauseBonus: 0.08 });
const SEASONAL_TEMPO_AUTUMN = Object.freeze({ speedMultiplier: 1.05, pauseBonus: -0.02 });
const SEASONAL_TEMPO_SPRING = Object.freeze({ speedMultiplier: 1.02, pauseBonus: 0 });
const SEASONAL_TEMPO_DEFAULT = Object.freeze({ speedMultiplier: 1.0, pauseBonus: 0 });

const ANCHOR_CONFIGS: Readonly<Partial<Record<BuildingType, AnchorConfig>>> = Object.freeze({
  [BuildingType.TOWN_CENTER]: Object.freeze<AnchorConfig>({ weight: 18, radius: 92, profile: { jitterRadius: 70, pauseChance: 0.18, retargetMs: [2400, 5000] } }),
  [BuildingType.HOUSE]: Object.freeze<AnchorConfig>({ weight: 8, radius: 54, profile: { jitterRadius: 50, pauseChance: 0.15, retargetMs: [2000, 4200] } }),
  [BuildingType.MARKET]: Object.freeze<AnchorConfig>({ weight: 18, radius: 100, profile: { jitterRadius: 34, pauseChance: 0.25, retargetMs: [900, 2200] } }),
  [BuildingType.SMALL_PARK]: Object.freeze<AnchorConfig>({ weight: 10, radius: 78, profile: { jitterRadius: 50, pauseChance: 0.15, retargetMs: [2000, 4200] } }),
  [BuildingType.TAVERN]: Object.freeze<AnchorConfig>({ weight: 12, radius: 76, profile: { jitterRadius: 46, pauseChance: 0.22, retargetMs: [1600, 3600] } }),
  [BuildingType.BATHHOUSE]: Object.freeze<AnchorConfig>({ weight: 13, radius: 88, profile: { jitterRadius: 56, pauseChance: 0.20, retargetMs: [2000, 4400] } }),
  [BuildingType.AMPHITHEATER]: Object.freeze<AnchorConfig>({ weight: 16, radius: 104, profile: { jitterRadius: 68, pauseChance: 0.20, retargetMs: [2200, 4800] } }),
  [BuildingType.BONFIRE]: Object.freeze<AnchorConfig>({ weight: 8, radius: 64, profile: { jitterRadius: 50, pauseChance: 0.15, retargetMs: [2000, 4200] } }),
  [BuildingType.CATHEDRAL]: Object.freeze<AnchorConfig>({ weight: 14, radius: 96, profile: { jitterRadius: 70, pauseChance: 0.18, retargetMs: [2400, 5000] } }),
  [BuildingType.CASTLE]: Object.freeze<AnchorConfig>({ weight: 6, radius: 112, profile: { jitterRadius: 50, pauseChance: 0.15, retargetMs: [2000, 4200] } }),
  [BuildingType.BARRACKS]: Object.freeze<AnchorConfig>({ weight: 5, radius: 76, profile: { jitterRadius: 42, pauseChance: 0.12, retargetMs: [1600, 3600] } }),
  [BuildingType.FARM]: Object.freeze<AnchorConfig>({ weight: 3, radius: 72, profile: { jitterRadius: 60, pauseChance: 0.05, retargetMs: [2600, 5200] } }),
  [BuildingType.LUMBER_CAMP]: Object.freeze<AnchorConfig>({ weight: 4, radius: 68, profile: { jitterRadius: 42, pauseChance: 0.12, retargetMs: [1600, 3600] } }),
  [BuildingType.HUNTERS_LODGE]: Object.freeze<AnchorConfig>({ weight: 4, radius: 68, profile: { jitterRadius: 42, pauseChance: 0.12, retargetMs: [1600, 3600] } }),
});

/**
 * O(1) local road-corridor steering for decorative civilians (zero pathfinder cost).
 * Probes ahead and ±32.7° flanks; if a flank sits on a higher emergent road tier
 * than straight ahead, blends toward that corridor while preserving forward progress.
 */
export function computeRoadAwareStepDirection(
  x: number,
  y: number,
  dirX: number,
  dirY: number,
  getRoadTierAt: (wx: number, wy: number) => number,
  out: { x: number; y: number } = { x: 0, y: 0 },
): { x: number; y: number } {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(dirX) || !Number.isFinite(dirY)) {
    out.x = Number.isFinite(dirX) ? dirX : 0;
    out.y = Number.isFinite(dirY) ? dirY : 0;
    return out;
  }
  const rawAheadTier = getRoadTierAt(
    x + dirX * AMBIENT_ROAD_STEER_LOOKAHEAD,
    y + dirY * AMBIENT_ROAD_STEER_LOOKAHEAD,
  );
  const aheadTier = Number.isFinite(rawAheadTier) ? rawAheadTier : 0;
  if (aheadTier >= 3) {
    out.x = dirX;
    out.y = dirY;
    return out;
  }

  const leftDirX = dirX * ROAD_STEER_COS - dirY * ROAD_STEER_SIN;
  const leftDirY = dirX * ROAD_STEER_SIN + dirY * ROAD_STEER_COS;
  const rawLeftTier = getRoadTierAt(
    x + leftDirX * AMBIENT_ROAD_STEER_LOOKAHEAD,
    y + leftDirY * AMBIENT_ROAD_STEER_LOOKAHEAD,
  );
  const leftTier = Number.isFinite(rawLeftTier) ? rawLeftTier : 0;

  const rightDirX = dirX * ROAD_STEER_COS + dirY * ROAD_STEER_SIN;
  const rightDirY = -dirX * ROAD_STEER_SIN + dirY * ROAD_STEER_COS;
  const rawRightTier = getRoadTierAt(
    x + rightDirX * AMBIENT_ROAD_STEER_LOOKAHEAD,
    y + rightDirY * AMBIENT_ROAD_STEER_LOOKAHEAD,
  );
  const rightTier = Number.isFinite(rawRightTier) ? rawRightTier : 0;

  let bestFlankX = 0;
  let bestFlankY = 0;
  let bestTier = aheadTier;

  if (leftTier > bestTier) {
    bestTier = leftTier;
    bestFlankX = leftDirX;
    bestFlankY = leftDirY;
  }
  if (rightTier > bestTier) {
    bestTier = rightTier;
    bestFlankX = rightDirX;
    bestFlankY = rightDirY;
  }

  if (bestTier <= aheadTier) {
    out.x = dirX;
    out.y = dirY;
    return out;
  }

  const bx = dirX * (1 - AMBIENT_ROAD_STEER_BLEND) + bestFlankX * AMBIENT_ROAD_STEER_BLEND;
  const by = dirY * (1 - AMBIENT_ROAD_STEER_BLEND) + bestFlankY * AMBIENT_ROAD_STEER_BLEND;
  const len = Math.hypot(bx, by);
  if (len > 0.0001) {
    out.x = bx / len;
    out.y = by / len;
  } else {
    out.x = dirX;
    out.y = dirY;
  }
  return out;
}

/**
 * Computes effective anchor weight for ambient citizen destination selection
 * given the current solar intensity (0 = night, 1 = noon) and season.
 *
 * - Dusk/Night: outdoor work/parks/markets quiet down while taverns, bonfires,
 *   houses, bathhouses, and town centers become warm evening gathering hubs.
 * - Seasons: autumn boosts harvest & markets; spring/summer favor outdoor
 *   plazas; winter draws townsfolk toward hearths and sheltered civic venues.
 */
export function computeContextualAnchorWeight(
  type: BuildingType,
  baseWeight: number,
  sunIntensity: number,
  season?: Season,
  happiness?: number,
): number {
  if (!Number.isFinite(baseWeight) || baseWeight <= 0) return 0;

  const sun = Number.isFinite(sunIntensity) ? Math.min(1, Math.max(0, sunIntensity)) : 1;
  const nightFactor = sun >= 0.5 ? 0 : (0.5 - sun) / 0.5;

  let diurnalDelta = 0;
  switch (type) {
    case BuildingType.BONFIRE:
      diurnalDelta = 1.10;
      break;
    case BuildingType.TAVERN:
      diurnalDelta = 0.85;
      break;
    case BuildingType.HOUSE:
      diurnalDelta = 0.55;
      break;
    case BuildingType.BATHHOUSE:
      diurnalDelta = 0.30;
      break;
    case BuildingType.TOWN_CENTER:
      diurnalDelta = 0.25;
      break;
    case BuildingType.FARM:
      diurnalDelta = -0.78;
      break;
    case BuildingType.LUMBER_CAMP:
    case BuildingType.HUNTERS_LODGE:
      diurnalDelta = -0.72;
      break;
    case BuildingType.SMALL_PARK:
      diurnalDelta = -0.68;
      break;
    case BuildingType.MARKET:
      diurnalDelta = -0.58;
      break;
    case BuildingType.AMPHITHEATER:
      diurnalDelta = -0.35;
      break;
    default:
      diurnalDelta = 0;
      break;
  }

  let seasonMult = 1.0;
  if (season === Season.WINTER) {
    switch (type) {
      case BuildingType.BONFIRE:
        seasonMult = 1.60;
        break;
      case BuildingType.TAVERN:
        seasonMult = 1.45;
        break;
      case BuildingType.BATHHOUSE:
        seasonMult = 1.35;
        break;
      case BuildingType.HOUSE:
        seasonMult = 1.30;
        break;
      case BuildingType.TOWN_CENTER:
        seasonMult = 1.15;
        break;
      case BuildingType.SMALL_PARK:
        seasonMult = 0.40;
        break;
      case BuildingType.FARM:
        seasonMult = 0.45;
        break;
      case BuildingType.AMPHITHEATER:
        seasonMult = 0.60;
        break;
      case BuildingType.MARKET:
        seasonMult = 0.85;
        break;
      default:
        seasonMult = 1.0;
        break;
    }
  } else if (season === Season.AUTUMN) {
    switch (type) {
      case BuildingType.FARM:
        seasonMult = 1.45;
        break;
      case BuildingType.MARKET:
        seasonMult = 1.25;
        break;
      case BuildingType.TAVERN:
        seasonMult = 1.15;
        break;
      default:
        seasonMult = 1.0;
        break;
    }
  } else if (season === Season.SPRING) {
    switch (type) {
      case BuildingType.SMALL_PARK:
        seasonMult = 1.25;
        break;
      case BuildingType.FARM:
        seasonMult = 1.20;
        break;
      case BuildingType.AMPHITHEATER:
        seasonMult = 1.15;
        break;
      default:
        seasonMult = 1.0;
        break;
    }
  } else if (season === Season.SUMMER) {
    switch (type) {
      case BuildingType.AMPHITHEATER:
        seasonMult = 1.20;
        break;
      case BuildingType.SMALL_PARK:
        seasonMult = 1.15;
        break;
      case BuildingType.MARKET:
        seasonMult = 1.10;
        break;
      default:
        seasonMult = 1.0;
        break;
    }
  }

  const diurnalMult = Math.max(0.15, 1 + nightFactor * diurnalDelta);
  const prosperityMult = resolveProsperityAnchorMultiplier(type, happiness);
  return Math.max(0.1, baseWeight * diurnalMult * seasonMult * prosperityMult);
}

/**
 * Seasonal strolling tempo adjustment for non-panicking ambient citizens.
 * Winter eases outdoor walking speed and increases lingering pauses; autumn
 * adds subtle harvest bustle. Raid panic speed is unaffected.
 */
export function getSeasonalActivityTempo(season?: Season): {
  speedMultiplier: number;
  pauseBonus: number;
} {
  switch (season) {
    case Season.WINTER:
      return SEASONAL_TEMPO_WINTER;
    case Season.AUTUMN:
      return SEASONAL_TEMPO_AUTUMN;
    case Season.SPRING:
      return SEASONAL_TEMPO_SPRING;
    case Season.SUMMER:
    default:
      return SEASONAL_TEMPO_DEFAULT;
  }
}

/**
 * Decorative city population rendered as pooled world-layer sprites sorted by iso.y.
 *
 * These citizens are deliberately NOT gameplay entities: they have no Arcade
 * bodies, spatial-hash entries, selection state, combat state, or pathfinder
 * requests. Real workers remain VillagerSystem units; this system only creates
 * the visual impression of civilians moving through settlements.
 */
export class AmbientPopulationSystem {
  private readonly context: GameContext<MainScene>;
  private get scene(): MainScene {
    return this.context.scene;
  }
  private readonly citizens: AmbientCitizen[] = [];
  private hiddenByStress = false;
  private readonly anchorPool: AmbientAnchor[] = [];
  private anchors: AmbientAnchor[] = [];
  private readonly anchorCumulativeWeights: number[] = [];
  private anchorWeightsDirty = true;
  private cachedAnchorWeightSun = NaN;
  private cachedAnchorWeightSeason: Season | undefined = undefined;
  private cachedAnchorWeightHappiness = NaN;
  private desiredCitizenCount = 0;
  private lastAnchorRefresh = -Infinity;
  private lastThreatScan = -Infinity;
  private lastFootTrafficStamp = -Infinity;
  private readonly threats: ThreatPoint[] = [];
  private threatCount = 0;
  private threatNext = new Int32Array(64);
  private readonly threatBucketHead = new Map<number, number>();
  private threatMinX = Infinity;
  private threatMaxX = -Infinity;
  private threatMinY = Infinity;
  private threatMaxY = -Infinity;
  private wasPlayerTownBellActive = false;
  private frameCounter = 0;
  private pendingAtlasImage: HTMLImageElement | null = null;
  private destroyed = false;
  private readonly steerDir = { x: 0, y: 0 };
  private readonly isoScratch: Point2D = { x: 0, y: 0 };
  private readonly dryPointScratch: Point2D = { x: 0, y: 0 };
  private readonly townBellInput = {
    townBellActive: false,
    wasTownBellActive: false,
    isSheltered: false,
    hasLocalThreat: false,
  };
  private readonly nearbyIndexScratch: number[] = [];
  private readonly nearbyWeightScratch: number[] = [];
  private readonly sampleRoadTier = (wx: number, wy: number): number =>
    this.scene.terrainSystem?.getRoadTierAt?.(wx, wy) ?? 0;

  constructor(ctx: GameContext<MainScene> | MainScene) {
    this.context = normalizeGameContext(ctx);
    const scene = this.context.scene;
    this.ensureTextures();

    scene.events?.on?.(SCENE_UPDATE_EVENT, this.handleUpdate, this);
    scene.events?.once?.(SCENE_SHUTDOWN_EVENT, this.destroy, this);
  }

  /**
   * Read-only: number of ambient citizens the system currently wants to show.
   */
  public getDesiredCitizenCount(): number {
    return this.desiredCitizenCount;
  }

  /**
   * Read-only: number of currently active ambient citizens.
   */
  public getCitizenCount(): number {
    let count = 0;
    for (const citizen of this.citizens) {
      if (citizen.active) count++;
    }
    return count;
  }

  /**
   * Visits only active, on-screen bobs without allocating a position array.
   * DayNightSystem uses this during its budgeted 5 Hz shadow redraw.
   */
  public forEachVisibleCitizen(visitor: (x: number, y: number, alpha: number) => void): void {
    for (const citizen of this.citizens) {
      if (!citizen.active || !citizen.sprite.visible) continue;
      visitor(citizen.sprite.x, citizen.sprite.y, citizen.sprite.alpha);
    }
  }

  /**
   * Read-only: role the system would assign to a citizen tied to a given
   * building type. Exported for deterministic testing only.
   */
  public getRoleForAnchor(type: BuildingType): AmbientRole {
    return this.roleForAnchor(type);
  }

  /** Read-only activity profile for deterministic tests and telemetry. */
  public getActivityProfile(type: BuildingType): ActivityProfile | null {
    return this.getAnchorConfig(type)?.profile ?? null;
  }

  /**
   * Computes daylight-aware walking speed multiplier and pause bonus by role.
   * Bright daylight sustains brisk settlement activity; twilight and night
   * calm walking speed and lengthen social/rest pauses around anchors.
   */
  public getDaylightActivityTempo(
    sunIntensity: number,
    role: AmbientRole,
  ): { speedMultiplier: number; pauseBonus: number } {
    const sun = Number.isFinite(sunIntensity) ? Math.max(0, Math.min(1, sunIntensity)) : 1;
    if (sun >= 0.75) {
      const dayBoost = role === AmbientRole.MERCHANT || role === AmbientRole.FARMER ? 1.05 : 1.0;
      return { speedMultiplier: dayBoost, pauseBonus: 0 };
    }
    const nightFactor = (0.75 - sun) / 0.75;
    switch (role) {
      case AmbientRole.FARMER:
      case AmbientRole.WORKER:
        return {
          speedMultiplier: 1 - nightFactor * 0.32,
          pauseBonus: nightFactor * 0.18,
        };
      case AmbientRole.MERCHANT:
        return {
          speedMultiplier: 1 - nightFactor * 0.25,
          pauseBonus: nightFactor * 0.14,
        };
      case AmbientRole.CIVILIAN:
      default:
        return {
          speedMultiplier: 1 - nightFactor * 0.20,
          pauseBonus: nightFactor * 0.12,
        };
    }
  }

  /**
   * Read-only: current texture frame name for the citizen at the given index.
   * Exported for deterministic testing only.
   */
  public getCitizenFrame(i: number): string | undefined {
    return this.citizens[i]?.frameKey;
  }

  /**
   * Read-only: current LOD tier for the citizen at the given index.
   * Exported for deterministic testing only.
   */
  public getCitizenTier(i: number): number {
    return this.citizens[i]?.tier ?? 0;
  }

  /** Read-only: directional facing and stride state for deterministic tests. */
  public getCitizenVisualState(i: number): { facingLeft: boolean; walkPhase: number; isMoving: boolean } | null {
    const citizen = this.citizens[i];
    if (!citizen) return null;
    return {
      facingLeft: citizen.facingLeft,
      walkPhase: citizen.walkPhase,
      isMoving: citizen.isMoving,
    };
  }

  /** Read-only: whether the citizen at index i is currently fleeing combat. */
  public isCitizenPanicking(i: number): boolean {
    return this.citizens[i]?.panicking ?? false;
  }

  /** Read-only: whether the citizen at index i is currently sheltered indoors. */
  public isCitizenSheltered(i: number): boolean {
    return (this.citizens[i]?.shelteredUntil ?? 0) > 0;
  }

  /** Read-only: building type of the anchor currently targeted by citizen i, or null. */
  public getCitizenAnchorType(i: number): BuildingType | null {
    const citizen = this.citizens[i];
    if (!citizen || !citizen.active) return null;
    return this.anchors[citizen.anchorIndex]?.type ?? null;
  }

  /**
   * Read-only settlement panic/shelter summary for telemetry, economy disruption, and tests.
   * Pass `owner` to scope counts to a single faction (e.g. `0` for the player) so enemy
   * settlement raids do not distort player urban commerce.
   */
  public getPanicStats(owner?: number): { activeCount: number; panickingCount: number; shelteredCount: number } {
    let activeCount = 0;
    let panickingCount = 0;
    let shelteredCount = 0;
    for (const citizen of this.citizens) {
      if (!citizen.active) continue;
      if (owner !== undefined && citizen.owner !== owner) continue;
      activeCount++;
      if (citizen.panicking) panickingCount++;
      if (citizen.shelteredUntil > 0) shelteredCount++;
    }
    return { activeCount, panickingCount, shelteredCount };
  }

  /** Read-only count of active unsheltered citizens currently walking on an emergent road cell. */
  public getRoadRoutingStats(): { activeCount: number; onRoadCount: number } {
    const terrain = this.scene.terrainSystem;
    const hasRoadProbe = typeof terrain?.getRoadTierAt === 'function';
    let activeCount = 0;
    let onRoadCount = 0;
    for (let i = 0; i < this.citizens.length; i++) {
      const citizen = this.citizens[i];
      if (!citizen.active) continue;
      activeCount++;
      if (citizen.shelteredUntil <= 0 && hasRoadProbe && terrain.getRoadTierAt(citizen.x, citizen.y) >= 1) {
        onRoadCount++;
      }
    }
    return { activeCount, onRoadCount };
  }

  private ensureTextures(): void {
    if (this.scene.textures.exists(TEXTURE_KEY)) return;

    if (this.scene.textures.exists(SOURCE_TEXTURE_KEY)) {
      const sourceTexture = this.scene.textures.get(SOURCE_TEXTURE_KEY);
      const source = sourceTexture.getSourceImage() as CanvasImageSource & { width: number; height: number };
      if (source && this.buildScaledAtlasTexture(source)) {
        if (source.width < CIVILIAN_ATLAS_META.width) {
          this.loadPaintedAtlasAsync();
        }
        return;
      }
    }

    // Fallback procedural silhouettes, generated directly at world-character scale.
    const canvas = document.createElement('canvas');
    canvas.width = 12;
    canvas.height = 7;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    disableCanvasAntialiasing(ctx);

    ctx.fillStyle = 'rgba(255,255,255,0.92)';

    // Near: compact person.
    ctx.beginPath();
    ctx.arc(2.5, 1.6, 1.25, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(1.25, 2.8, 2.5, 3.8);

    // Mid: compact rounded silhouette.
    ctx.beginPath();
    ctx.arc(8.5, 1.6, 1.4, 0, Math.PI * 2);
    ctx.fill();

    // Far: tiny dot.
    ctx.fillRect(7.5, 3.8, 1.5, 1.5);

    const texture = this.scene.textures.addCanvas(TEXTURE_KEY, canvas);
    if (!texture) return;
    applyNearestTextureFilter(texture);
    for (const role of Object.values(AmbientRole)) {
      texture.add(`${role}.near`, 0, 0, 0, 5, 7);
      texture.add(`${role}.mid`, 0, 7, 0, 3, 3);
      texture.add(`${role}.far`, 0, 7, 4, 2, 2);
    }
    this.loadPaintedAtlasAsync();
  }

  private buildScaledAtlasTexture(source: CanvasImageSource & { width: number; height: number }): boolean {
    if (
      typeof document === 'undefined' ||
      !Number.isFinite(source.width) ||
      !Number.isFinite(source.height) ||
      source.width <= 0 ||
      source.height <= 0
    ) {
      return false;
    }
    // Normalize high-res painted atlases (4x supersampled 224x640) back to the canonical
    // legacy world-space footprint so bob sizes stay consistent with WORLD_CHARACTER_SCALE.
    const resolutionRatio = Math.max(1, source.width / CIVILIAN_ATLAS_META.legacyWidth);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round((source.width / resolutionRatio) * WORLD_CHARACTER_SCALE));
    canvas.height = Math.max(1, Math.round((source.height / resolutionRatio) * WORLD_CHARACTER_SCALE));
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    disableCanvasAntialiasing(ctx);
    ctx.drawImage(source, 0, 0, source.width, source.height, 0, 0, canvas.width, canvas.height);
    if (this.scene.textures.exists(TEXTURE_KEY)) {
      this.scene.textures.remove(TEXTURE_KEY);
    }
    const scaledTexture = this.scene.textures.addCanvas(TEXTURE_KEY, canvas);
    if (!scaledTexture) return false;
    applyNearestTextureFilter(scaledTexture);
    this.addCivilianFrames(scaledTexture, WORLD_CHARACTER_SCALE);
    return true;
  }

  private loadPaintedAtlasAsync(): void {
    if (typeof Image === 'undefined' || typeof CIVILIAN_ATLAS_DATA_URI !== 'string' || !CIVILIAN_ATLAS_DATA_URI) {
      return;
    }
    const img = new Image();
    this.pendingAtlasImage = img;
    img.onload = () => {
      if (this.pendingAtlasImage === img) {
        this.pendingAtlasImage = null;
      }
      if (this.destroyed || !this.scene.textures) return;
      if (!this.buildScaledAtlasTexture(img)) return;
      for (let i = 0; i < this.citizens.length; i++) {
        const citizen = this.citizens[i];
        citizen.sprite.setTexture(TEXTURE_KEY, citizen.frameKey);
      }
    };
    img.src = CIVILIAN_ATLAS_DATA_URI;
  }

  /** Register scaled LOD frames for every role in the derived citizen atlas. */
  private addCivilianFrames(texture: Phaser.Textures.Texture, scale: number): void {
    const roleOffsets: Record<AmbientRole, number> = {
      [AmbientRole.CIVILIAN]: 0,
      [AmbientRole.WORKER]: 32,
      [AmbientRole.MERCHANT]: 64,
      [AmbientRole.FARMER]: 96,
    };
    for (const [role, y] of Object.entries(roleOffsets) as Array<[AmbientRole, number]>) {
      texture.add(`${role}.near`, 0, 0, Math.round(y * scale), Math.round(32 * scale), Math.round(32 * scale));
      texture.add(`${role}.mid`, 0, Math.round(32 * scale), Math.round((y + 8) * scale), Math.round(16 * scale), Math.round(16 * scale));
      texture.add(`${role}.far`, 0, Math.round(48 * scale), Math.round((y + 12) * scale), Math.max(2, Math.round(8 * scale)), Math.max(2, Math.round(8 * scale)));
    }
  }

  private handleUpdate(_time: number, delta: number): void {
    if (this.destroyed) return;
    const stressConfig = this.scene.stressTestConfig as { city?: boolean; density?: string } | null | undefined;
    if (stressConfig && !stressConfig.city) {
      if (!this.hiddenByStress) {
        this.hiddenByStress = true;
        for (let i = 0; i < this.citizens.length; i++) {
          this.citizens[i].sprite.setVisible(false);
        }
      }
      return;
    }
    this.hiddenByStress = false;

    const now = Number.isFinite(this.scene.gameTime) ? this.scene.gameTime : 0;
    if (now - this.lastAnchorRefresh >= ANCHOR_REFRESH_MS || now < this.lastAnchorRefresh) {
      this.lastAnchorRefresh = now;
      this.refreshAnchors();
      this.reconcileCitizenCount(now);
    }
    if (now - this.lastThreatScan >= THREAT_SCAN_MS || now < this.lastThreatScan) {
      this.lastThreatScan = now;
      this.refreshThreats();
    }

    if (this.desiredCitizenCount === 0) return;

    this.frameCounter++;
    const safeDelta = Number.isFinite(delta) ? delta : 0;
    const safeSpeed = Number.isFinite(this.scene.gameSpeed) ? this.scene.gameSpeed : 0;
    const dtSeconds = Math.min(0.05, Math.max(0, safeDelta * safeSpeed) / 1000);
    const cam = this.scene.cameras?.main;
    const view = cam?.worldView;
    if (
      !view ||
      !Number.isFinite(view.left) ||
      !Number.isFinite(view.right) ||
      !Number.isFinite(view.top) ||
      !Number.isFinite(view.bottom) ||
      !Number.isFinite(view.centerX) ||
      !Number.isFinite(view.centerY)
    ) {
      return;
    }
    const cameraCenterX = view.centerX;
    const cameraCenterY = view.centerY;
    const viewLeft = view.left - VIEW_PADDING;
    const viewRight = view.right + VIEW_PADDING;
    const viewTop = view.top - VIEW_PADDING;
    const viewBottom = view.bottom + VIEW_PADDING;
    const rawSun = dtSeconds > 0
      ? (
          this.scene as MainScene & { dayNightSystem?: { getState?: () => { sunIntensity: number } } }
        ).dayNightSystem?.getState?.().sunIntensity
      : undefined;
    const hasSun = typeof rawSun === 'number' && Number.isFinite(rawSun);
    const clampedSun = hasSun ? Math.max(0, Math.min(1, rawSun)) : 1;
    const nightFactor = clampedSun >= 0.75 ? 0 : (0.75 - clampedSun) / 0.75;
    const seasonalProsperitySpeedMult =
      getSeasonalActivityTempo(this.scene.currentSeason).speedMultiplier *
      resolveProsperityCrowdProfile(this.scene.happiness).speedMultiplier;
    const civilianBaseSpeedMult =
      (hasSun ? (clampedSun >= 0.75 ? 1.0 : 1 - nightFactor * 0.20) : 1.0) * seasonalProsperitySpeedMult;
    const workerBaseSpeedMult =
      (hasSun ? (clampedSun >= 0.75 ? 1.0 : 1 - nightFactor * 0.32) : 1.0) * seasonalProsperitySpeedMult;
    const merchantBaseSpeedMult =
      (hasSun ? (clampedSun >= 0.75 ? 1.05 : 1 - nightFactor * 0.25) : 1.0) * seasonalProsperitySpeedMult;
    const farmerBaseSpeedMult =
      (hasSun ? (clampedSun >= 0.75 ? 1.05 : 1 - nightFactor * 0.32) : 1.0) * seasonalProsperitySpeedMult;
    const terrain = this.scene.terrainSystem;
    const hasRoadTierProbe = typeof terrain?.getRoadTierAt === 'function';
    const hasRoadSpeedProbe = typeof terrain?.getRoadSpeedMultiplierAt === 'function';
    const shouldStampFootTraffic =
      dtSeconds > 0
      && typeof terrain?.emergentRoads?.recordTrafficAt === 'function'
      && (now - this.lastFootTrafficStamp >= AMBIENT_FOOT_TRAFFIC_INTERVAL_MS || now < this.lastFootTrafficStamp);
    if (shouldStampFootTraffic) {
      this.lastFootTrafficStamp = now;
    }

    const playerTownBellActive = this.isTownBellActive(0);
    const prevPlayerTownBellActive = this.wasPlayerTownBellActive;
    this.wasPlayerTownBellActive = playerTownBellActive;
    let enemyTownBellActive: boolean | undefined;
    const bellInput = this.townBellInput;
    const isoScratch = this.isoScratch;
    const frameMod2 = this.frameCounter % 2;
    const frameMod4 = this.frameCounter % 4;

    for (let i = 0; i < this.desiredCitizenCount; i++) {
      const citizen = this.citizens[i];
      if (!citizen.active) continue;

      let townBellActive: boolean;
      if (citizen.owner === 0) {
        townBellActive = playerTownBellActive;
      } else if (citizen.owner === 1) {
        if (enemyTownBellActive === undefined) {
          enemyTownBellActive = this.isTownBellActive(1);
        }
        townBellActive = enemyTownBellActive;
      } else {
        townBellActive = this.isTownBellActive(citizen.owner);
      }
      const wasTownBellActive = citizen.owner === 0 ? prevPlayerTownBellActive : false;

      if (citizen.shelteredUntil > 0) {
        if (citizen.sprite.visible) {
          citizen.sprite.setVisible(false);
        }
        const hasLocalThreat =
          this.threatCount > 0
          && this.findNearestThreat(citizen.x, citizen.y, citizen.owner, ALL_CLEAR_RADIUS_SQ) !== null;
        bellInput.townBellActive = townBellActive;
        bellInput.wasTownBellActive = wasTownBellActive;
        bellInput.isSheltered = true;
        bellInput.hasLocalThreat = hasLocalThreat;
        const bellAction = evaluateAmbientTownBellAction(bellInput);
        if (bellAction === 'hold_shelter') {
          continue;
        }
        const maxShelterWindow = Math.max(AMBIENT_BELL_SHELTER_DURATION_MS, SHELTER_MAX_DURATION_MS);
        const shelterClockRewound = now < citizen.shelteredUntil - maxShelterWindow;
        if (
          bellAction === 'emerge_all_clear' ||
          ((now >= citizen.shelteredUntil || shelterClockRewound) && !hasLocalThreat)
        ) {
          citizen.shelteredUntil = 0;
          citizen.panicking = false;
          citizen.shelterAnchorIndex = -1;
          citizen.positionDirty = true;
          this.assignTarget(citizen, now);
        }
        continue;
      }

      bellInput.townBellActive = townBellActive;
      bellInput.wasTownBellActive = wasTownBellActive;
      bellInput.isSheltered = false;
      bellInput.hasLocalThreat = false;
      const unshelteredBellAction = evaluateAmbientTownBellAction(bellInput);

      if (unshelteredBellAction === 'seek_shelter') {
        const threat = this.threatCount > 0
          ? this.findNearestThreat(
            citizen.x,
            citizen.y,
            citizen.owner,
            citizen.panicking ? ALL_CLEAR_RADIUS_SQ : THREAT_RADIUS_SQ,
          )
          : null;
        if (threat) {
          if (!citizen.panicking || now >= citizen.retargetAt) {
            this.assignPanicTarget(citizen, threat, now);
          }
        } else if (!citizen.panicking || citizen.shelterAnchorIndex < 0 || now >= citizen.retargetAt) {
          this.assignBellShelterTarget(citizen, now);
        }
      } else if (this.threatCount > 0 || citizen.panicking) {
        const threat = this.findNearestThreat(
          citizen.x,
          citizen.y,
          citizen.owner,
          citizen.panicking ? ALL_CLEAR_RADIUS_SQ : THREAT_RADIUS_SQ,
        );
        if (threat) {
          if (!citizen.panicking || now >= citizen.retargetAt) {
            this.assignPanicTarget(citizen, threat, now);
          }
        } else if (citizen.panicking) {
          citizen.panicking = false;
          citizen.shelterAnchorIndex = -1;
          this.assignTarget(citizen, now);
        }
      }

      // Cull before the terrain lookup: cartesian -> iso is cheap, heightmap
      // sampling is not. Inactive/off-screen bobs live far outside the viewport.
      toIsoInto(isoScratch, citizen.x, citizen.y);
      if (
        isoScratch.x < viewLeft ||
        isoScratch.x > viewRight ||
        isoScratch.y < viewTop ||
        isoScratch.y > viewBottom
      ) {
        if (citizen.sprite.visible) {
          citizen.sprite.setVisible(false);
        }
        continue;
      }

      const camDx = isoScratch.x - cameraCenterX;
      const camDy = isoScratch.y - cameraCenterY;
      const screenDistSq = camDx * camDx + camDy * camDy;
      let tier = 2;
      if (screenDistSq < LOD_NEAR_DISTANCE_SQ) tier = 0;
      else if (screenDistSq < LOD_MID_DISTANCE_SQ) tier = 1;
      if (citizen.tier !== tier) {
        citizen.tier = tier;
        this.applyTextureForTier(citizen);
      }

      let shouldMove = true;
      if (!citizen.panicking) {
        if (tier === 1 && frameMod2 !== 0) shouldMove = false;
        if (tier === 2 && frameMod4 !== 0) shouldMove = false;
      }

      let moved = false;
      if (shouldMove) {
        const dx = citizen.targetX - citizen.x;
        const dy = citizen.targetY - citizen.y;
        const distSq = dx * dx + dy * dy;

        if (citizen.panicking && distSq <= SHELTER_ARRIVAL_RADIUS_SQ) {
          const shelter = citizen.shelterAnchorIndex >= 0 ? this.anchors[citizen.shelterAnchorIndex] : undefined;
          const shelterStillStanding = Boolean(
            shelter
            && shelter.owner === citizen.owner
            && Math.abs(shelter.x - citizen.targetX) < 1
            && Math.abs(shelter.y - citizen.targetY) < 1,
          );
          if (shelterStillStanding) {
            citizen.shelteredUntil = townBellActive
              ? now + AMBIENT_BELL_SHELTER_DURATION_MS
              : now + SHELTER_MIN_DURATION_MS + Math.random() * (SHELTER_MAX_DURATION_MS - SHELTER_MIN_DURATION_MS);
            citizen.panicking = false;
            citizen.isMoving = false;
            citizen.positionDirty = true;
            if (citizen.sprite.visible) {
              citizen.sprite.setVisible(false);
            }
            continue;
          }
          const threat = this.findNearestThreat(citizen.x, citizen.y, citizen.owner, ALL_CLEAR_RADIUS_SQ);
          if (threat) {
            this.assignPanicTarget(citizen, threat, now);
          } else if (townBellActive) {
            this.assignBellShelterTarget(citizen, now);
          } else {
            citizen.panicking = false;
            this.assignTarget(citizen, now);
          }
        } else if (!citizen.panicking && (distSq < 16 || now >= citizen.retargetAt)) {
          citizen.isMoving = false;
          this.assignTarget(citizen, now);
        } else if (dtSeconds > 0 && distSq > 0.0001) {
          let baseSpeedMult: number;
          if (citizen.panicking) {
            baseSpeedMult = PANIC_SPEED_MULTIPLIER;
          } else {
            switch (citizen.role) {
              case AmbientRole.FARMER:
                baseSpeedMult = farmerBaseSpeedMult;
                break;
              case AmbientRole.MERCHANT:
                baseSpeedMult = merchantBaseSpeedMult;
                break;
              case AmbientRole.WORKER:
                baseSpeedMult = workerBaseSpeedMult;
                break;
              case AmbientRole.CIVILIAN:
              default:
                baseSpeedMult = civilianBaseSpeedMult;
                break;
            }
          }
          const rawRoadMult = hasRoadSpeedProbe ? terrain.getRoadSpeedMultiplierAt(citizen.x, citizen.y) : 1.0;
          const roadSpeedMult = Number.isFinite(rawRoadMult) && rawRoadMult > 0 ? rawRoadMult : 1.0;
          const distance = Math.sqrt(distSq);
          let moveDirX = dx / distance;
          let moveDirY = dy / distance;
          if (!citizen.panicking && tier <= 1 && hasRoadTierProbe && distance > AMBIENT_ROAD_STEER_LOOKAHEAD) {
            const steered = computeRoadAwareStepDirection(
              citizen.x,
              citizen.y,
              moveDirX,
              moveDirY,
              this.sampleRoadTier,
              this.steerDir,
            );
            moveDirX = steered.x;
            moveDirY = steered.y;
          }
          const step = Math.min(distance, citizen.speed * baseSpeedMult * roadSpeedMult * dtSeconds);
          if (step > 0) {
            citizen.x += moveDirX * step;
            citizen.y += moveDirY * step;
            moved = true;
            citizen.positionDirty = true;
          }
          citizen.isMoving = step > 0.001;
          if (citizen.isMoving && tier <= 1) {
            const strideRate = citizen.panicking ? AMBIENT_PANIC_STRIDE_RATE : AMBIENT_CALM_STRIDE_RATE;
            citizen.walkPhase = (citizen.walkPhase + step * strideRate) % (Math.PI * 2);
            const nextFlip = resolveCitizenIsoFacingFlip(moveDirX, moveDirY);
            if (nextFlip !== null && nextFlip !== citizen.facingLeft) {
              citizen.facingLeft = nextFlip;
              citizen.sprite.setFlipX?.(nextFlip);
            }
          }
          if (shouldStampFootTraffic && !citizen.panicking && tier <= 1) {
            terrain.emergentRoads.recordTrafficAt(citizen.x, citizen.y, AMBIENT_FOOT_TRAFFIC_HEAT);
          }
        } else {
          citizen.isMoving = false;
        }
      }

      if (!citizen.panicking && tier === 2 && frameMod4 !== 0) {
        // Far tier: keep previous position, skip height sampling.
        continue;
      }

      if (moved || citizen.positionDirty || !citizen.sprite.visible) {
        const rawHeight = terrain?.getHeightAt?.(citizen.x, citizen.y);
        const height = Number.isFinite(rawHeight) ? rawHeight : 0;
        toIsoElevInto(isoScratch, citizen.x, citizen.y, height);
        citizen.sprite.setPosition(isoScratch.x, isoScratch.y);
        citizen.sprite.setDepth(isoScratch.y);
        citizen.positionDirty = false;
      }
      const strideRot = resolveCitizenStrideRotation(citizen.walkPhase, tier, citizen.panicking, citizen.isMoving);
      const strideScaleY = resolveCitizenStrideScaleY(citizen.walkPhase, tier, citizen.panicking, citizen.isMoving);
      if (Math.abs(strideRot - citizen.lastStrideRot) > 0.0005) {
        citizen.lastStrideRot = strideRot;
        citizen.sprite.setRotation?.(strideRot);
      }
      if (Math.abs(strideScaleY - citizen.lastStrideScaleY) > 0.0005) {
        citizen.lastStrideScaleY = strideScaleY;
        citizen.sprite.setScale?.(1, strideScaleY);
      }
      if (!citizen.sprite.visible) {
        citizen.sprite.setVisible(true);
      }
    }
  }

  private applyTextureForTier(citizen: AmbientCitizen): void {
    const nextFrame =
      citizen.tier === 0
        ? `${citizen.role}.near`
        : citizen.tier === 1
          ? `${citizen.role}.mid`
          : `${citizen.role}.far`;
    if (citizen.frameKey === nextFrame) return;
    citizen.frameKey = nextFrame;
    citizen.sprite.setFrame(nextFrame);
  }

  private refreshAnchors(): void {
    const anchors = this.anchors;
    const pool = this.anchorPool;
    const buildings = this.scene.buildings.getChildren();
    let count = 0;
    let anchorCapacity = 0;

    for (let i = 0; i < buildings.length; i++) {
      const building = buildings[i] as Phaser.GameObjects.Image;
      if (!building || building.active === false) continue;
      const hp = building.getData('hp') as number | undefined;
      if (typeof hp === 'number' && (!Number.isFinite(hp) || hp <= 0)) continue;

      const type = building.getData('def')?.type as BuildingType | undefined;
      if (!type) continue;
      const config = this.getAnchorConfig(type);
      if (!config || config.weight <= 0) continue;

      const entrance = building.getData?.('entrancePoint') as { x?: number; y?: number } | undefined;
      const anchorX =
        entrance && typeof entrance.x === 'number' && Number.isFinite(entrance.x)
          ? entrance.x
          : building.x;
      const anchorY =
        entrance && typeof entrance.y === 'number' && Number.isFinite(entrance.y)
          ? entrance.y
          : building.y;
      if (!Number.isFinite(anchorX) || !Number.isFinite(anchorY)) continue;
      const rawOwner = building.getData('owner') as number | undefined;
      const owner = typeof rawOwner === 'number' && Number.isFinite(rawOwner) ? rawOwner : 0;

      let entry = pool[count];
      if (!entry) {
        entry = {
          x: anchorX,
          y: anchorY,
          owner,
          weight: config.weight,
          radius: config.radius,
          type,
        };
        pool[count] = entry;
      } else {
        entry.x = anchorX;
        entry.y = anchorY;
        entry.owner = owner;
        entry.weight = config.weight;
        entry.radius = config.radius;
        entry.type = type;
      }
      anchors[count] = entry;
      anchorCapacity += config.weight;
      count++;
    }

    anchors.length = count;
    this.anchorWeightsDirty = true;
    const safePop = Number.isFinite(this.scene.population) ? Math.max(0, this.scene.population) : 0;
    const safeMaxPop = Number.isFinite(this.scene.maxPopulation) ? Math.max(1, this.scene.maxPopulation) : 1;
    const populationRatio = safePop / safeMaxPop;
    const prosperity = resolveProsperityCrowdProfile(this.scene.happiness);
    const fromPopulation = Math.min(
      MAX_CITIZENS,
      Math.max(0, Math.floor(MAX_CITIZENS * populationRatio * DENSITY_FACTOR * prosperity.densityMultiplier)),
    );
    let target = Math.min(fromPopulation, anchorCapacity);
    if (safePop <= 0) {
      target = Math.max(target, Math.min(MIN_CITIZENS, anchorCapacity));
    }
    this.desiredCitizenCount = Math.max(0, Math.min(MAX_CITIZENS, target));
  }

  private reconcileCitizenCount(now: number): void {
    while (this.citizens.length < this.desiredCitizenCount) {
      const sprite = this.scene.add.image(OFFSCREEN_POS, OFFSCREEN_POS, TEXTURE_KEY, FRAME_NEAR);
      sprite.setOrigin(0.5, 0.91);
      sprite.setVisible(false);
      this.scene.worldLayer?.add(sprite);
      const citizen: AmbientCitizen = {
        x: 0,
        y: 0,
        targetX: 0,
        targetY: 0,
        speed: 0,
        owner: 0,
        anchorIndex: -1,
        retargetAt: 0,
        active: false,
        sprite,
        role: AmbientRole.CIVILIAN,
        tier: 0,
        frameKey: FRAME_NEAR,
        panicking: false,
        shelteredUntil: 0,
        shelterAnchorIndex: -1,
        walkPhase: Math.random() * Math.PI * 2,
        facingLeft: false,
        isMoving: false,
        lastStrideRot: 0,
        lastStrideScaleY: 1,
        positionDirty: true,
      };
      this.citizens.push(citizen);
    }

    for (let i = 0; i < this.citizens.length; i++) {
      const citizen = this.citizens[i];
      const shouldBeActive = i < this.desiredCitizenCount && this.anchors.length > 0;
      if (shouldBeActive && !citizen.active) {
        citizen.active = true;
        this.resetCitizen(citizen, now);
      } else if (!shouldBeActive && citizen.active) {
        citizen.active = false;
        citizen.panicking = false;
        citizen.shelteredUntil = 0;
        citizen.shelterAnchorIndex = -1;
        citizen.isMoving = false;
        if (citizen.facingLeft) {
          citizen.facingLeft = false;
          citizen.sprite.setFlipX?.(false);
        }
        if (citizen.lastStrideRot !== 0) {
          citizen.lastStrideRot = 0;
          citizen.sprite.setRotation?.(0);
        }
        if (citizen.lastStrideScaleY !== 1) {
          citizen.lastStrideScaleY = 1;
          citizen.sprite.setScale?.(1, 1);
        }
        citizen.sprite.setVisible(false);
      }
    }
  }

  private resetCitizen(citizen: AmbientCitizen, now: number): void {
    const anchorIndex = this.pickWeightedAnchor();
    const anchor = this.anchors[anchorIndex];
    if (!anchor) return;

    citizen.owner = anchor.owner;
    citizen.anchorIndex = anchorIndex;
    citizen.panicking = false;
    citizen.shelteredUntil = 0;
    citizen.shelterAnchorIndex = -1;
    citizen.isMoving = false;
    if (citizen.facingLeft) {
      citizen.facingLeft = false;
      citizen.sprite.setFlipX?.(false);
    }
    if (citizen.lastStrideRot !== 0) {
      citizen.lastStrideRot = 0;
      citizen.sprite.setRotation?.(0);
    }
    if (citizen.lastStrideScaleY !== 1) {
      citizen.lastStrideScaleY = 1;
      citizen.sprite.setScale?.(1, 1);
    }
    citizen.walkPhase = Math.random() * Math.PI * 2;
    citizen.speed = 13 + Math.random() * 13;
    citizen.role = this.roleForAnchor(anchor.type);
    this.applyTextureForTier(citizen);
    citizen.sprite.setTint(this.pickCitizenTint(citizen.role, citizen.owner));

    const point = this.pickDryPoint(anchor);
    citizen.x = point.x;
    citizen.y = point.y;
    citizen.targetX = point.x;
    citizen.targetY = point.y;
    citizen.positionDirty = true;
    this.assignTarget(citizen, now);
  }

  private getDaylightPauseBonus(sunIntensity: number, role: AmbientRole): number {
    const sun = Number.isFinite(sunIntensity) ? Math.max(0, Math.min(1, sunIntensity)) : 1;
    if (sun >= 0.75) return 0;
    const nightFactor = (0.75 - sun) / 0.75;
    switch (role) {
      case AmbientRole.FARMER:
      case AmbientRole.WORKER:
        return nightFactor * 0.18;
      case AmbientRole.MERCHANT:
        return nightFactor * 0.14;
      case AmbientRole.CIVILIAN:
      default:
        return nightFactor * 0.12;
    }
  }

  private assignTarget(citizen: AmbientCitizen, now: number): void {
    if (this.anchors.length === 0) return;
    const safeNow = Number.isFinite(now) ? now : 0;

    let anchorIndex = citizen.anchorIndex;
    const currentAnchor =
      anchorIndex >= 0 && anchorIndex < this.anchors.length ? this.anchors[anchorIndex] : undefined;
    if (!currentAnchor || currentAnchor.owner !== citizen.owner || Math.random() < 0.18) {
      anchorIndex = this.pickNearbyAnchor(citizen);
    }

    let resolvedIndex = anchorIndex;
    if (resolvedIndex < 0 || resolvedIndex >= this.anchors.length) {
      resolvedIndex = this.pickWeightedAnchor();
    }
    const anchor = this.anchors[resolvedIndex];
    if (!anchor) return;
    citizen.anchorIndex = resolvedIndex;
    citizen.owner = anchor.owner;
    citizen.role = this.roleForAnchor(anchor.type);
    this.applyTextureForTier(citizen);

    const config = this.getAnchorConfig(anchor.type);
    const profile = config?.profile;
    const rawSun = (
      this.scene as MainScene & { dayNightSystem?: { getState?: () => { sunIntensity: number } } }
    ).dayNightSystem?.getState?.().sunIntensity;
    const daylightPause = typeof rawSun === 'number' && Number.isFinite(rawSun)
      ? this.getDaylightPauseBonus(rawSun, citizen.role)
      : 0;
    const seasonalPause = getSeasonalActivityTempo(this.scene.currentSeason).pauseBonus;
    const prosperityPause = resolveProsperityCrowdProfile(this.scene.happiness).pauseBonus;
    const pauseChance = profile
      ? Math.max(0, Math.min(0.85, profile.pauseChance + daylightPause + seasonalPause + prosperityPause))
      : 0;

    if (profile && Math.random() < pauseChance) {
      citizen.retargetAt = safeNow + 2000 + Math.random() * 3000;
      citizen.targetX = citizen.x;
      citizen.targetY = citizen.y;
      return;
    }

    const point = this.pickDryPoint(anchor);
    citizen.targetX = point.x;
    citizen.targetY = point.y;

    if (profile) {
      const [minMs, maxMs] = profile.retargetMs;
      citizen.retargetAt = safeNow + minMs + Math.random() * (maxMs - minMs);
    } else {
      citizen.retargetAt = safeNow + 1800 + Math.random() * 4200;
    }
  }

  /**
   * Budgeted scan of active military units into a reused flat buffer so
   * ambient citizens react to raids with zero per-frame allocations.
   */
  private refreshThreats(): void {
    this.threatCount = 0;
    this.threatBucketHead.clear();
    this.threatMinX = Infinity;
    this.threatMaxX = -Infinity;
    this.threatMinY = Infinity;
    this.threatMaxY = -Infinity;
    const units = this.scene.units?.getChildren?.();
    if (!units || units.length === 0) return;

    for (let i = 0; i < units.length; i++) {
      const unit = units[i] as Phaser.GameObjects.Image & { unitType?: UnitType };
      if (!unit || unit.active === false) continue;
      if (unit.getData?.('_dead')) continue;
      const hp = unit.getData?.('hp') as number | undefined;
      if (typeof hp === 'number' && (!Number.isFinite(hp) || hp <= 0)) continue;
      const unitType = (unit.getData?.('unitType') ?? unit.unitType) as UnitType | undefined;
      if (unitType === UnitType.ANIMAL || unitType === UnitType.VILLAGER) continue;
      const owner = unit.getData?.('owner') as number | undefined;
      if (typeof owner !== 'number' || !Number.isFinite(owner)) continue;
      const ux = unit.x;
      const uy = unit.y;
      if (!Number.isFinite(ux) || !Number.isFinite(uy)) continue;

      const idx = this.threatCount;
      if (idx >= this.threatNext.length) {
        const grown = new Int32Array(this.threatNext.length << 1);
        grown.set(this.threatNext);
        this.threatNext = grown;
      }
      if (idx < this.threats.length) {
        const slot = this.threats[idx];
        slot.x = ux;
        slot.y = uy;
        slot.owner = owner;
      } else {
        this.threats.push({ x: ux, y: uy, owner });
      }
      if (ux < this.threatMinX) this.threatMinX = ux;
      if (ux > this.threatMaxX) this.threatMaxX = ux;
      if (uy < this.threatMinY) this.threatMinY = uy;
      if (uy > this.threatMaxY) this.threatMaxY = uy;

      const key = packThreatCellKey(Math.floor(ux / THREAT_CELL_SIZE), Math.floor(uy / THREAT_CELL_SIZE));
      const prevHead = this.threatBucketHead.get(key);
      this.threatNext[idx] = prevHead !== undefined ? prevHead : -1;
      this.threatBucketHead.set(key, idx);
      this.threatCount = idx + 1;
    }
  }

  private findNearestThreat(x: number, y: number, citizenOwner: number, maxDistSq: number): ThreatPoint | null {
    if (this.threatCount === 0 || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(maxDistSq) || maxDistSq < 0) return null;
    const maxDist = Math.sqrt(maxDistSq);
    if (
      x < this.threatMinX - maxDist ||
      x > this.threatMaxX + maxDist ||
      y < this.threatMinY - maxDist ||
      y > this.threatMaxY + maxDist
    ) {
      return null;
    }

    const minCx = Math.floor((x - maxDist) / THREAT_CELL_SIZE);
    const maxCx = Math.floor((x + maxDist) / THREAT_CELL_SIZE);
    const minCy = Math.floor((y - maxDist) / THREAT_CELL_SIZE);
    const maxCy = Math.floor((y + maxDist) / THREAT_CELL_SIZE);

    let best: ThreatPoint | null = null;
    let bestDistSq = maxDistSq;
    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        let idx = this.threatBucketHead.get(packThreatCellKey(cx, cy));
        while (idx !== undefined && idx >= 0) {
          const threat = this.threats[idx];
          if (threat.owner !== citizenOwner) {
            const dx = threat.x - x;
            const dy = threat.y - y;
            const dSq = dx * dx + dy * dy;
            if (dSq <= bestDistSq) {
              bestDistSq = dSq;
              best = threat;
            }
          }
          idx = this.threatNext[idx];
        }
      }
    }
    return best;
  }

  private assignPanicTarget(citizen: AmbientCitizen, threat: ThreatPoint, now: number): void {
    citizen.panicking = true;
    citizen.retargetAt = now + 1200;

    const citizenThreatDx = citizen.x - threat.x;
    const citizenThreatDy = citizen.y - threat.y;
    const citizenThreatDistSq = citizenThreatDx * citizenThreatDx + citizenThreatDy * citizenThreatDy;

    let bestPrimaryIndex = -1;
    let bestPrimaryDistSq = Infinity;
    let bestFallbackIndex = -1;
    let bestFallbackSafetySq = citizenThreatDistSq;

    for (let i = 0; i < this.anchors.length; i++) {
      const anchor = this.anchors[i];
      if (anchor.owner !== citizen.owner) continue;

      const atDx = anchor.x - threat.x;
      const atDy = anchor.y - threat.y;
      const anchorThreatDistSq = atDx * atDx + atDy * atDy;

      const isStrongShelter = anchor.type === BuildingType.TOWN_CENTER || anchor.type === BuildingType.CASTLE;
      if (isStrongShelter && anchorThreatDistSq >= citizenThreatDistSq * 0.75) {
        const acDx = anchor.x - citizen.x;
        const acDy = anchor.y - citizen.y;
        const distToCitizenSq = acDx * acDx + acDy * acDy;
        if (distToCitizenSq < bestPrimaryDistSq) {
          bestPrimaryDistSq = distToCitizenSq;
          bestPrimaryIndex = i;
        }
      } else if (anchorThreatDistSq > bestFallbackSafetySq) {
        bestFallbackSafetySq = anchorThreatDistSq;
        bestFallbackIndex = i;
      }
    }

    const chosenIndex = bestPrimaryIndex >= 0 ? bestPrimaryIndex : bestFallbackIndex;
    if (chosenIndex >= 0) {
      const shelter = this.anchors[chosenIndex];
      citizen.shelterAnchorIndex = chosenIndex;
      citizen.anchorIndex = chosenIndex;
      citizen.targetX = shelter.x;
      citizen.targetY = shelter.y;
      return;
    }

    // No safer friendly building: flee directly away from the hostile unit.
    citizen.shelterAnchorIndex = -1;
    const dist = Math.sqrt(citizenThreatDistSq);
    const dirX = dist > 0.001 ? citizenThreatDx / dist : 1;
    const dirY = dist > 0.001 ? citizenThreatDy / dist : 0;
    let targetX = citizen.x + dirX * FLEE_FALLBACK_DISTANCE;
    let targetY = citizen.y + dirY * FLEE_FALLBACK_DISTANCE;
    if (
      this.scene.mapMode === MapMode.FIXED &&
      Number.isFinite(this.scene.mapWidth) &&
      this.scene.mapWidth > 32 &&
      Number.isFinite(this.scene.mapHeight) &&
      this.scene.mapHeight > 32
    ) {
      targetX = Math.max(16, Math.min(this.scene.mapWidth - 16, targetX));
      targetY = Math.max(16, Math.min(this.scene.mapHeight - 16, targetY));
    }
    citizen.targetX = targetX;
    citizen.targetY = targetY;
  }

  private isTownBellActive(owner: number): boolean {
    const villagerSystem = (
      this.scene as MainScene & {
        villagerSystem?: { isTownBellActive?: (owner?: number) => boolean };
      }
    ).villagerSystem;
    return villagerSystem?.isTownBellActive?.(owner) === true;
  }

  private assignBellShelterTarget(citizen: AmbientCitizen, now: number): void {
    citizen.panicking = true;
    citizen.retargetAt = now + AMBIENT_BELL_RETARGET_INTERVAL_MS;

    const chosenIndex = selectBellShelterAnchorIndex(
      citizen.x,
      citizen.y,
      citizen.owner,
      this.anchors,
    );
    if (chosenIndex >= 0) {
      const shelter = this.anchors[chosenIndex];
      citizen.shelterAnchorIndex = chosenIndex;
      citizen.anchorIndex = chosenIndex;
      citizen.targetX = shelter.x;
      citizen.targetY = shelter.y;
      return;
    }

    citizen.shelterAnchorIndex = -1;
  }

  private getContextualSunIntensity(): number {
    const rawSun = (
      this.scene as MainScene & { dayNightSystem?: { getState?: () => { sunIntensity: number } } }
    ).dayNightSystem?.getState?.().sunIntensity;
    return typeof rawSun === 'number' && Number.isFinite(rawSun) ? rawSun : 1;
  }

  private findNearestSameOwnerAnchor(x: number, y: number, owner: number): number {
    let bestIdx = -1;
    let bestDistSq = Infinity;
    for (let i = 0; i < this.anchors.length; i++) {
      const a = this.anchors[i];
      if (a.owner !== owner) continue;
      const dx = a.x - x;
      const dy = a.y - y;
      const dSq = dx * dx + dy * dy;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  private pickNearbyAnchor(citizen: AmbientCitizen): number {
    if (this.anchors.length === 0) return -1;
    const current =
      citizen.anchorIndex >= 0 && citizen.anchorIndex < this.anchors.length
        ? this.anchors[citizen.anchorIndex]
        : undefined;
    const currentValidForOwner = Boolean(current && current.owner === citizen.owner);
    const refX = currentValidForOwner ? current!.x : citizen.x;
    const refY = currentValidForOwner ? current!.y : citizen.y;

    const sun = this.getContextualSunIntensity();
    const season = this.scene.currentSeason;
    const maxDistSq = NEARBY_ANCHOR_DISTANCE * NEARBY_ANCHOR_DISTANCE;
    this.nearbyIndexScratch.length = 0;
    this.nearbyWeightScratch.length = 0;
    let totalWeight = 0;

    for (let attempt = 0; attempt < 8; attempt++) {
      const candidateIndex = Math.floor(Math.random() * this.anchors.length);
      const candidate = this.anchors[candidateIndex];
      if (candidate.owner !== citizen.owner) continue;
      const dx = candidate.x - refX;
      const dy = candidate.y - refY;
      if (dx * dx + dy * dy > maxDistSq) continue;
      const weight = computeContextualAnchorWeight(candidate.type, candidate.weight, sun, season, this.scene.happiness);
      if (weight <= 0) continue;
      this.nearbyIndexScratch.push(candidateIndex);
      this.nearbyWeightScratch.push(weight);
      totalWeight += weight;
    }

    if (this.nearbyIndexScratch.length === 0 || totalWeight <= 0) {
      if (currentValidForOwner) return citizen.anchorIndex;
      const fallbackSameOwner = this.findNearestSameOwnerAnchor(citizen.x, citizen.y, citizen.owner);
      return fallbackSameOwner >= 0 ? fallbackSameOwner : this.pickWeightedAnchor();
    }

    let roll = Math.random() * totalWeight;
    for (let i = 0; i < this.nearbyIndexScratch.length; i++) {
      roll -= this.nearbyWeightScratch[i];
      if (roll <= 0) return this.nearbyIndexScratch[i];
    }
    return this.nearbyIndexScratch[this.nearbyIndexScratch.length - 1];
  }

  private ensureAnchorCumulativeWeights(
    sun: number,
    season: Season | undefined,
    happiness: number | undefined,
  ): void {
    const hKey = typeof happiness === 'number' && Number.isFinite(happiness) ? happiness : NaN;
    if (
      !this.anchorWeightsDirty &&
      sun === this.cachedAnchorWeightSun &&
      season === this.cachedAnchorWeightSeason &&
      Object.is(hKey, this.cachedAnchorWeightHappiness)
    ) {
      return;
    }
    this.anchorWeightsDirty = false;
    this.cachedAnchorWeightSun = sun;
    this.cachedAnchorWeightSeason = season;
    this.cachedAnchorWeightHappiness = hKey;

    const len = this.anchors.length;
    let total = 0;
    for (let i = 0; i < len; i++) {
      const anchor = this.anchors[i];
      total += computeContextualAnchorWeight(anchor.type, anchor.weight, sun, season, happiness);
      this.anchorCumulativeWeights[i] = total;
    }
    this.anchorCumulativeWeights.length = len;
  }

  private pickWeightedAnchor(): number {
    const len = this.anchors.length;
    if (len <= 1) return 0;

    const sun = this.getContextualSunIntensity();
    const season = this.scene.currentSeason;
    this.ensureAnchorCumulativeWeights(sun, season, this.scene.happiness);

    const cumulative = this.anchorCumulativeWeights;
    const total = cumulative[len - 1];
    if (total <= 0) return 0;

    const roll = Math.random() * total;
    let lo = 0;
    let hi = len - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (cumulative[mid] >= roll) {
        hi = mid;
      } else {
        lo = mid + 1;
      }
    }
    return lo;
  }

  private pickDryPoint(anchor: AmbientAnchor): Point2D {
    const terrain = this.scene.terrainSystem;
    const rawWaterLevel = terrain?.getWaterLevel?.();
    const waterLevel = typeof rawWaterLevel === 'number' && Number.isFinite(rawWaterLevel) ? rawWaterLevel : -Infinity;
    const hasHeightProbe = typeof terrain?.getHeightAt === 'function';
    const hasRoadProbe = typeof terrain?.getRoadTierAt === 'function';
    const hasFiniteMapBounds =
      this.scene.mapMode === MapMode.FIXED &&
      Number.isFinite(this.scene.mapWidth) &&
      Number.isFinite(this.scene.mapHeight);
    const config = this.getAnchorConfig(anchor.type);
    const profile = config?.profile;
    const out = this.dryPointScratch;
    let hasFallback = false;
    let fallbackX = 0;
    let fallbackY = 0;
    let hasBestRoad = false;
    let bestRoadX = 0;
    let bestRoadY = 0;
    let bestRoadTier = 0;

    for (let attempt = 0; attempt < 6; attempt++) {
      const angle = Math.random() * Math.PI * 2;
      const radius = profile ? profile.jitterRadius : anchor.radius;
      const distance = radius * (0.45 + Math.random() * 0.55);
      const x = anchor.x + Math.cos(angle) * distance;
      const y = anchor.y + Math.sin(angle) * distance;

      if (hasFiniteMapBounds) {
        if (x < 0 || y < 0 || x > this.scene.mapWidth || y > this.scene.mapHeight) continue;
      }
      const rawHeight = hasHeightProbe ? terrain.getHeightAt(x, y) : 1;
      if (typeof rawHeight === 'number' && Number.isFinite(rawHeight) && rawHeight > waterLevel + 0.01) {
        if (!hasRoadProbe) {
          out.x = x;
          out.y = y;
          return out;
        }
        const rawRoadTier = terrain.getRoadTierAt(x, y);
        const roadTier = Number.isFinite(rawRoadTier) ? rawRoadTier : 0;
        if (roadTier >= 2) {
          out.x = x;
          out.y = y;
          return out;
        }
        if (roadTier > bestRoadTier) {
          bestRoadTier = roadTier;
          bestRoadX = x;
          bestRoadY = y;
          hasBestRoad = true;
        }
        if (!hasFallback) {
          fallbackX = x;
          fallbackY = y;
          hasFallback = true;
        }
      }
    }
    if (hasBestRoad) {
      out.x = bestRoadX;
      out.y = bestRoadY;
    } else if (hasFallback) {
      out.x = fallbackX;
      out.y = fallbackY;
    } else {
      out.x = anchor.x;
      out.y = anchor.y;
    }
    return out;
  }

  private pickCitizenTint(role: AmbientRole, owner: number): number {
    if (Math.random() < 0.2) return this.scene.getFactionColor(owner);
    const palette = Object.prototype.hasOwnProperty.call(ROLE_TINTS, role)
      ? ROLE_TINTS[role]
      : ROLE_TINTS[AmbientRole.CIVILIAN];
    return palette[Math.floor(Math.random() * palette.length)];
  }

  private roleForAnchor(type: BuildingType): AmbientRole {
    switch (type) {
      case BuildingType.FARM:
        return AmbientRole.FARMER;
      case BuildingType.MARKET:
        return AmbientRole.MERCHANT;
      case BuildingType.LUMBER_CAMP:
      case BuildingType.HUNTERS_LODGE:
      case BuildingType.BARRACKS:
        return AmbientRole.WORKER;
      default:
        return AmbientRole.CIVILIAN;
    }
  }

  private getAnchorConfig(type: BuildingType): AnchorConfig | null {
    return Object.prototype.hasOwnProperty.call(ANCHOR_CONFIGS, type) ? (ANCHOR_CONFIGS[type] ?? null) : null;
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.scene.events?.off?.(SCENE_UPDATE_EVENT, this.handleUpdate, this);
    this.scene.events?.off?.(SCENE_SHUTDOWN_EVENT, this.destroy, this);
    if (this.pendingAtlasImage) {
      this.pendingAtlasImage.onload = null;
      this.pendingAtlasImage = null;
    }
    for (let i = 0; i < this.citizens.length; i++) {
      this.citizens[i].sprite.destroy();
    }
    this.citizens.length = 0;
    this.anchors.length = 0;
    this.anchorPool.length = 0;
    this.anchorCumulativeWeights.length = 0;
    this.anchorWeightsDirty = true;
    this.threats.length = 0;
    this.threatCount = 0;
    this.threatBucketHead.clear();
    this.nearbyIndexScratch.length = 0;
    this.nearbyWeightScratch.length = 0;
    this.desiredCitizenCount = 0;
  }
}
