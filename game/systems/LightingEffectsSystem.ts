import Phaser from 'phaser';

import { BuildingType, Season } from '../../types';
import { MainScene } from '../MainScene';
import { toIsoElevInto, type Point2D } from '../utils/iso';
import { RoadTier } from './EmergentRoadSystem';
import {
  calculateCaravanLanternAlpha,
  calculateLanternGlow,
  calculateLocalLightAlpha,
  calculateRaidFireFlicker,
  calculateRaidFirelightAlpha,
  calculateRoadBrazierAlpha,
  calculateSettlementLightAlpha,
  calculateSunlightStyle,
  calculateTorchFlicker,
  calculateWaterSpecularShimmer,
  selectSpacedRoadBrazierCells,
  tintSettlementLightColor,
  type RoadBrazierCandidate,
  type TorchFlickerState,
} from './lightingMath';

// Fog composites at depth 10000. Keep every light below it so unexplored terrain
// stays dark instead of being re-exposed by the SCREEN pass.
const SUN_SHADE_DEPTH = 8950;
const SUNLIGHT_DEPTH = 8960;
const SUN_GLARE_DEPTH = 8945;
const LOCAL_LIGHT_DEPTH = 8970;
const LIGHT_GLOW_KEY = 'day-night-light-glow';
const BONFIRE_SYNC_INTERVAL_MS = 250;
const SUN_SHADE_COLOR = 0x343a31;

const SUN_RAY_OFFSETS = [-0.018, 0.035] as const;
const SUN_RAY_CENTER_SCALES = [0.43, 0.50] as const;
const SUN_RAY_LENGTH_SCALES = [1, 1.18] as const;
const SUN_RAY_THICKNESS_SCALES = [0.09, 0.20] as const;
const SUN_RAY_ANGLE_OFFSETS = [0, -0.035] as const;
const SUN_RAY_PRIMARY_TINT = 0xffdda6;

const MAX_SETTLEMENT_LIGHTS = 40;
const MAX_RAID_FIRELIGHTS = 16;
const MAX_ROAD_BRAZIERS = 24;
const ROAD_BRAZIER_MIN_SPACING_PX = 136;
const ROAD_BRAZIER_WIDTH = 128;
const ROAD_BRAZIER_HEIGHT = 80;
const ROAD_BRAZIER_OFFSET_Y = -8;
const ROAD_BRAZIER_PEACEFUL_TINT = 0xffb85c;
const ROAD_BRAZIER_RAID_TINT = 0xff7b3a;

const MAX_CARAVAN_LANTERNS = 12;
const CARAVAN_LANTERN_WIDTH = 96;
const CARAVAN_LANTERN_HEIGHT = 60;
const CARAVAN_LANTERN_OFFSET_Y = -10;
const CARAVAN_LANTERN_TRADE_TINT = 0xffc46b;
const CARAVAN_LANTERN_MILITARY_TINT = 0xffaa55;

const SETTLEMENT_LIGHT_VIEW_PAD = 140;
const SETTLEMENT_LIGHT_DAMAGE_THRESHOLD = 0.35;
const SETTLEMENT_LIGHT_MIN_ALPHA = 0.004;
const RAID_FIRELIGHT_HP_RATIO = 0.50;
const RAID_FIRELIGHT_CRITICAL_RATIO = 0.28;
const RAID_FIRELIGHT_MIN_AMBIENT = 0.10;

type BuildingWithVisual = Phaser.GameObjects.GameObject & {
  visual?: Phaser.GameObjects.Container;
};

interface BonfireLight {
  readonly image: Phaser.GameObjects.Image;
  readonly seed: number;
  sprite: Phaser.GameObjects.Image | null;
}

export interface SettlementLightProfile {
  readonly width: number;
  readonly height: number;
  readonly alphaScale: number;
  readonly tint: number;
  readonly offsetY: number;
  readonly flicker: number;
  readonly priority: number;
}

interface SettlementLightTarget {
  readonly building: Phaser.GameObjects.GameObject;
  readonly visual: Phaser.GameObjects.Container;
  readonly profile: SettlementLightProfile;
  readonly seed: number;
}

interface RaidFirelightTarget {
  readonly building: Phaser.GameObjects.GameObject;
  readonly visual: Phaser.GameObjects.Container;
  readonly hpRatio: number;
  readonly critical: boolean;
  readonly width: number;
  readonly height: number;
  readonly offsetY: number;
  readonly seed: number;
}

interface RoadBrazierTarget extends RoadBrazierCandidate {
  readonly seed: number;
}

const MAX_ROUTE_SEED_CACHE = 256;

function hashRouteSeedBase(routeId: string): number {
  let hash = 0;
  for (let i = 0; i < routeId.length; i++) {
    hash = ((hash << 5) - hash + routeId.charCodeAt(i)) | 0;
  }
  return (Math.abs(hash) % 1000) * 0.017;
}

export const SETTLEMENT_LIGHT_PROFILES: Readonly<Partial<Record<BuildingType, SettlementLightProfile>>> = Object.freeze({
  [BuildingType.TOWN_CENTER]: {
    width: 240,
    height: 145,
    alphaScale: 0.95,
    tint: 0xffc66e,
    offsetY: -22,
    flicker: 0.35,
    priority: 10,
  },
  [BuildingType.CASTLE]: {
    width: 250,
    height: 150,
    alphaScale: 0.90,
    tint: 0xffb85c,
    offsetY: -28,
    flicker: 0.45,
    priority: 9,
  },
  [BuildingType.CATHEDRAL]: {
    width: 230,
    height: 140,
    alphaScale: 0.85,
    tint: 0xffd78a,
    offsetY: -26,
    flicker: 0.20,
    priority: 8,
  },
  [BuildingType.AMPHITHEATER]: {
    width: 245,
    height: 150,
    alphaScale: 0.92,
    tint: 0xffa84c,
    offsetY: -24,
    flicker: 0.45,
    priority: 8,
  },
  [BuildingType.TAVERN]: {
    width: 190,
    height: 118,
    alphaScale: 0.90,
    tint: 0xffb347,
    offsetY: -18,
    flicker: 0.50,
    priority: 8,
  },
  [BuildingType.BATHHOUSE]: {
    width: 185,
    height: 115,
    alphaScale: 0.82,
    tint: 0xffd28c,
    offsetY: -16,
    flicker: 0.25,
    priority: 7,
  },
  [BuildingType.MARKET]: {
    width: 195,
    height: 120,
    alphaScale: 0.88,
    tint: 0xffbf66,
    offsetY: -16,
    flicker: 0.40,
    priority: 7,
  },
  [BuildingType.BARRACKS]: {
    width: 185,
    height: 112,
    alphaScale: 0.80,
    tint: 0xff9a4a,
    offsetY: -18,
    flicker: 0.60,
    priority: 6,
  },
  [BuildingType.HOUSE]: {
    width: 135,
    height: 84,
    alphaScale: 0.68,
    tint: 0xffb964,
    offsetY: -12,
    flicker: 0.30,
    priority: 4,
  },
  [BuildingType.HUNTERS_LODGE]: {
    width: 125,
    height: 78,
    alphaScale: 0.62,
    tint: 0xffb35c,
    offsetY: -12,
    flicker: 0.35,
    priority: 3,
  },
  [BuildingType.LUMBER_CAMP]: {
    width: 125,
    height: 78,
    alphaScale: 0.58,
    tint: 0xffad54,
    offsetY: -12,
    flicker: 0.35,
    priority: 3,
  },
});

export function getSettlementLightProfile(type: unknown): SettlementLightProfile | undefined {
  if (typeof type !== 'string') return undefined;
  return Object.prototype.hasOwnProperty.call(SETTLEMENT_LIGHT_PROFILES, type)
    ? SETTLEMENT_LIGHT_PROFILES[type as BuildingType]
    : undefined;
}

/**
 * Cheap art-directed world lighting layered after ambient + cast shadows.
 *
 * Direct sun and shade are two oversized opposing radial fields. Their centers
 * follow the serialized solar azimuth, producing one coherent light source
 * instead of a camera-centered stripe pattern. Terrain, vegetation, units and
 * buildings are graded together without a full-screen exposure wash.
 */
export class LightingEffectsSystem {
  private readonly scene: MainScene;
  private readonly directionalLight: Phaser.GameObjects.Image;
  private readonly directionalShade: Phaser.GameObjects.Image;
  private readonly sunFlare: Phaser.GameObjects.Image;
  private readonly sunRays: readonly Phaser.GameObjects.Image[];
  private readonly bonfireLights = new Map<Phaser.GameObjects.GameObject, BonfireLight>();
  private readonly scratchActiveBonfires = new Set<Phaser.GameObjects.GameObject>();
  private readonly settlementLightPool: Phaser.GameObjects.Image[] = [];
  private readonly visibleSettlementTargets: SettlementLightTarget[] = [];
  private activeSettlementLightCount = 0;
  private readonly raidFirelightPool: Phaser.GameObjects.Image[] = [];
  private readonly visibleRaidFireTargets: RaidFirelightTarget[] = [];
  private activeRaidFirelightCount = 0;
  private readonly roadBrazierPool: Phaser.GameObjects.Image[] = [];
  private readonly visibleRoadBraziers: RoadBrazierTarget[] = [];
  private readonly scratchRoadBrazierCandidates: RoadBrazierCandidate[] = [];
  private activeRoadBrazierCount = 0;
  private readonly caravanLanternPool: Phaser.GameObjects.Image[] = [];
  private activeCaravanLanternCount = 0;
  private readonly generatedTextureKeys: string[] = [];
  private readonly isoScratch: Point2D = { x: 0, y: 0 };
  private readonly settlementTintCache = new Map<number, number>();
  private lastTintSeason: Season | undefined = undefined;
  private lastTintHappiness: number | undefined = undefined;
  private hasTintCacheKey = false;
  private readonly routeSeedCache = new Map<string, number>();
  private lastSunViewLeft = Number.NaN;
  private lastSunViewTop = Number.NaN;
  private lastSunViewWidth = Number.NaN;
  private lastSunViewHeight = Number.NaN;
  private lastSunHour = Number.NaN;
  private lastSunIntensity = Number.NaN;
  private lastSunElevation = Number.NaN;
  private lastSunAzimuthRad = Number.NaN;
  private cachedHorizonEnergy = 0;
  private lastBonfireSync = Number.NEGATIVE_INFINITY;
  private masterVisible = true;
  private destroyed = false;

  constructor(scene: MainScene) {
    this.scene = scene;
    this.createGlowTexture();

    this.directionalShade = scene.add
      .image(0, 0, LIGHT_GLOW_KEY)
      .setBlendMode(Phaser.BlendModes.MULTIPLY)
      .setDepth(SUN_SHADE_DEPTH)
      .setTint(SUN_SHADE_COLOR)
      .setAlpha(0);

    this.directionalLight = scene.add
      .image(0, 0, LIGHT_GLOW_KEY)
      .setBlendMode(Phaser.BlendModes.SCREEN)
      .setDepth(SUNLIGHT_DEPTH)
      .setAlpha(0);

    this.sunRays = [0, 1].map(() => scene.add
      .image(0, 0, LIGHT_GLOW_KEY)
      .setBlendMode(Phaser.BlendModes.SCREEN)
      .setDepth(SUN_GLARE_DEPTH)
      .setAlpha(0));

    this.sunFlare = scene.add
      .image(0, 0, LIGHT_GLOW_KEY)
      .setBlendMode(Phaser.BlendModes.SCREEN)
      .setDepth(SUN_GLARE_DEPTH)
      .setAlpha(0);

    scene.worldLayer.add(this.directionalShade);
    scene.worldLayer.add(this.directionalLight);
    for (const ray of this.sunRays) scene.worldLayer.add(ray);
    scene.worldLayer.add(this.sunFlare);

    scene.events.on(Phaser.Scenes.Events.UPDATE, this.update, this);
    scene.events.once(Phaser.Scenes.Events.SHUTDOWN, this.destroy, this);
  }

  public getActiveSettlementLightCount(): number {
    return this.activeSettlementLightCount;
  }

  public getSettlementLightPoolSize(): number {
    return this.settlementLightPool.length;
  }

  public getActiveRaidFirelightCount(): number {
    return this.activeRaidFirelightCount;
  }

  public getRaidFirelightPoolSize(): number {
    return this.raidFirelightPool.length;
  }

  public getActiveRoadBrazierCount(): number {
    return this.activeRoadBrazierCount;
  }

  public getRoadBrazierPoolSize(): number {
    return this.roadBrazierPool.length;
  }

  public getActiveCaravanLanternCount(): number {
    return this.activeCaravanLanternCount;
  }

  public getCaravanLanternPoolSize(): number {
    return this.caravanLanternPool.length;
  }

  private createGlowTexture(): void {
    if (this.scene.textures.exists(LIGHT_GLOW_KEY)) return;

    const size = 256;
    const canvas = this.scene.textures.createCanvas(LIGHT_GLOW_KEY, size, size);
    if (!canvas) throw new Error(`Unable to create lighting texture: ${LIGHT_GLOW_KEY}`);

    const ctx = canvas.context;
    const center = size * 0.5;
    const gradient = ctx.createRadialGradient(center, center, 0, center, center, center);
    gradient.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
    gradient.addColorStop(0.22, 'rgba(255, 255, 255, 0.78)');
    gradient.addColorStop(0.55, 'rgba(255, 255, 255, 0.36)');
    gradient.addColorStop(0.82, 'rgba(255, 255, 255, 0.10)');
    gradient.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
    canvas.refresh();
    this.generatedTextureKeys.push(LIGHT_GLOW_KEY);
  }

  private getValidWorldView(): Phaser.Geom.Rectangle | null {
    const view = this.scene.cameras?.main?.worldView;
    if (
      !view
      || !Number.isFinite(view.left)
      || !Number.isFinite(view.top)
      || !Number.isFinite(view.width)
      || !Number.isFinite(view.height)
      || view.width <= 0
      || view.height <= 0
    ) {
      return null;
    }
    return view;
  }

  private update(timeMs: number): void {
    if (this.destroyed || !Number.isFinite(timeMs)) return;

    if (this.scene.stressTestConfig) {
      this.setVisible(false);
      return;
    }

    this.setVisible(true);
    const state = this.scene.dayNightSystem?.getState?.();
    if (!state) return;
    this.updateSunlight(state, timeMs);

    const season = (this.scene as { currentSeason?: Season }).currentSeason;
    const rawHappiness = (this.scene as { happiness?: number }).happiness;
    const happiness = typeof rawHappiness === 'number' && Number.isFinite(rawHappiness)
      ? rawHappiness
      : undefined;
    const settlementAlpha = calculateSettlementLightAlpha(state.sunIntensity, state.ambientAlpha, season, happiness);
    const shouldSync =
      this.lastBonfireSync === Number.NEGATIVE_INFINITY
      || timeMs - this.lastBonfireSync >= BONFIRE_SYNC_INTERVAL_MS;

    if (shouldSync && this.getValidWorldView()) {
      this.lastBonfireSync = timeMs;
      const needSettlements = Number.isFinite(settlementAlpha) && settlementAlpha > SETTLEMENT_LIGHT_MIN_ALPHA;
      const needRaidFire = Number.isFinite(state.ambientAlpha) && state.ambientAlpha > RAID_FIRELIGHT_MIN_AMBIENT;
      this.syncBuildingLights(needSettlements, needRaidFire);
      if (needSettlements) {
        this.syncRoadBraziers();
      } else {
        this.visibleRoadBraziers.length = 0;
      }
    }

    this.updateBonfireLights(timeMs, state.sunIntensity, state.ambientAlpha);
    this.updateSettlementLights(timeMs, settlementAlpha, season, happiness);
    this.updateRaidFirelights(timeMs, state.sunIntensity, state.ambientAlpha);
    this.updateRoadBraziers(timeMs, state.sunIntensity, state.ambientAlpha, season, happiness);
    this.updateCaravanLanterns(timeMs, state.sunIntensity, state.ambientAlpha);
  }

  private updateSunlight(
    state: ReturnType<MainScene['dayNightSystem']['getState']>,
    timeMs = 0,
  ): void {
    const view = this.getValidWorldView();
    if (
      !view
      || !Number.isFinite(state.hour)
      || !Number.isFinite(state.sunIntensity)
      || !Number.isFinite(state.sunElevation)
      || !Number.isFinite(state.sunAzimuthRad)
    ) {
      return;
    }
    const sunChanged =
      view.left !== this.lastSunViewLeft
      || view.top !== this.lastSunViewTop
      || view.width !== this.lastSunViewWidth
      || view.height !== this.lastSunViewHeight
      || state.hour !== this.lastSunHour
      || state.sunIntensity !== this.lastSunIntensity
      || state.sunElevation !== this.lastSunElevation
      || state.sunAzimuthRad !== this.lastSunAzimuthRad;

    if (!sunChanged) {
      if (state.sunIntensity <= 0.001) return;
      const secondaryRay = this.sunRays[1];
      if (secondaryRay) {
        const waterShimmer = calculateWaterSpecularShimmer(
          state.hour,
          state.sunIntensity,
          state.sunElevation,
          timeMs,
        );
        const secondaryRayAlpha = Math.min(
          0.045,
          this.cachedHorizonEnergy * 0.11 + waterShimmer.shimmerAlpha * 0.12,
        );
        secondaryRay
          .setTint(waterShimmer.shimmerColor)
          .setAlpha(secondaryRayAlpha);
      }
      return;
    }

    this.lastSunViewLeft = view.left;
    this.lastSunViewTop = view.top;
    this.lastSunViewWidth = view.width;
    this.lastSunViewHeight = view.height;
    this.lastSunHour = state.hour;
    this.lastSunIntensity = state.sunIntensity;
    this.lastSunElevation = state.sunElevation;
    this.lastSunAzimuthRad = state.sunAzimuthRad;

    const style = calculateSunlightStyle(state.hour, state.sunIntensity, state.sunElevation);
    const centerX = view.left + view.width * 0.5;
    const centerY = view.top + view.height * 0.5;
    const diagonal = Math.max(1, Math.hypot(view.width, view.height));
    const sunDirectionX = Math.cos(state.sunAzimuthRad);
    const sunDirectionY = Math.sin(state.sunAzimuthRad);
    const fieldSize = diagonal * 1.34;
    const fieldRotation = state.sunAzimuthRad + Math.PI * 0.5;
    const lightOffset = diagonal * 0.38;
    const shadeOffset = diagonal * 0.35;

    this.directionalLight
      .setPosition(
        centerX + sunDirectionX * lightOffset,
        centerY + sunDirectionY * lightOffset,
      )
      .setDisplaySize(fieldSize * 1.08, fieldSize * 0.82)
      .setRotation(fieldRotation)
      .setTint(style.color)
      .setAlpha(style.directionalAlpha);

    this.directionalShade
      .setPosition(
        centerX - sunDirectionX * shadeOffset,
        centerY - sunDirectionY * shadeOffset,
      )
      .setDisplaySize(fieldSize * 1.18, fieldSize * 0.94)
      .setRotation(fieldRotation)
      .setTint(SUN_SHADE_COLOR)
      .setAlpha(style.shadeAlpha);

    this.updateSunGlare(
      state,
      centerX,
      centerY,
      diagonal,
      sunDirectionX,
      sunDirectionY,
      timeMs,
    );
  }

  private updateSunGlare(
    state: ReturnType<MainScene['dayNightSystem']['getState']>,
    centerX: number,
    centerY: number,
    diagonal: number,
    sunDirectionX: number,
    sunDirectionY: number,
    timeMs = 0,
  ): void {
    if (state.sunIntensity <= 0.001) {
      this.cachedHorizonEnergy = 0;
      if (this.sunFlare.alpha !== 0) this.sunFlare.setAlpha(0);
      for (const ray of this.sunRays) {
        if (ray.alpha !== 0) ray.setAlpha(0);
      }
      return;
    }

    const horizonWarmth = 1 - Phaser.Math.Clamp(state.sunElevation, 0, 1);
    const horizonEnergy = state.sunIntensity * horizonWarmth;
    this.cachedHorizonEnergy = horizonEnergy;
    const flareDistance = diagonal * 0.47;
    const flareX = centerX + sunDirectionX * flareDistance;
    const flareY = centerY + sunDirectionY * flareDistance;
    const inwardX = -sunDirectionX;
    const inwardY = -sunDirectionY;
    const inwardAngle = Math.atan2(inwardY, inwardX);
    const perpendicularX = sunDirectionY;
    const perpendicularY = -sunDirectionX;
    const flareAlpha = Math.min(0.13, horizonEnergy * 0.42);

    this.sunFlare
      .setPosition(flareX, flareY)
      .setDisplaySize(diagonal * 0.68, diagonal * 0.48)
      .setRotation(inwardAngle)
      .setTint(0xffd39a)
      .setAlpha(flareAlpha);

    const waterShimmer = calculateWaterSpecularShimmer(
      state.hour,
      state.sunIntensity,
      state.sunElevation,
      timeMs,
    );
    const primaryRayAlpha = Math.min(0.075, horizonEnergy * 0.24);
    const secondaryRayAlpha = Math.min(0.045, horizonEnergy * 0.11 + waterShimmer.shimmerAlpha * 0.12);

    for (let index = 0; index < this.sunRays.length; index++) {
      const offset = diagonal * SUN_RAY_OFFSETS[index];
      const centerDistance = diagonal * SUN_RAY_CENTER_SCALES[index];
      const rayAlpha = index === 0 ? primaryRayAlpha : secondaryRayAlpha;
      const rayTint = index === 0 ? SUN_RAY_PRIMARY_TINT : waterShimmer.shimmerColor;
      this.sunRays[index]
        .setPosition(
          flareX + inwardX * centerDistance + perpendicularX * offset,
          flareY + inwardY * centerDistance + perpendicularY * offset,
        )
        .setDisplaySize(
          diagonal * SUN_RAY_LENGTH_SCALES[index],
          diagonal * SUN_RAY_THICKNESS_SCALES[index],
        )
        .setRotation(inwardAngle + SUN_RAY_ANGLE_OFFSETS[index])
        .setTint(rayTint)
        .setAlpha(rayAlpha);
    }
  }

  private getBuildingVisual(
    building: Phaser.GameObjects.GameObject,
  ): Phaser.GameObjects.Container | undefined {
    return (building as BuildingWithVisual).visual
      ?? (building.getData?.('visual') as Phaser.GameObjects.Container | undefined);
  }

  private syncBuildingLights(needSettlements: boolean, needRaidFire: boolean): void {
    this.scratchActiveBonfires.clear();
    this.visibleSettlementTargets.length = 0;
    this.visibleRaidFireTargets.length = 0;

    const view = this.getValidWorldView();
    if (!view) return;

    const buildings = this.scene.buildings?.getChildren?.();
    if (buildings && buildings.length > 0) {
      const minX = view.left - SETTLEMENT_LIGHT_VIEW_PAD;
      const maxX = view.left + view.width + SETTLEMENT_LIGHT_VIEW_PAD;
      const minY = view.top - SETTLEMENT_LIGHT_VIEW_PAD;
      const maxY = view.top + view.height + SETTLEMENT_LIGHT_VIEW_PAD;

      for (let i = 0; i < buildings.length; i++) {
        const building = buildings[i];
        if (!building || !building.active) continue;

        const def = building.getData('def') as { type?: BuildingType; maxHp?: number } | undefined;
        const rawMaxHp = (building.getData('maxHp') as number | undefined) ?? def?.maxHp ?? 100;
        const maxHp = Number.isFinite(rawMaxHp) ? rawMaxHp : 100;
        const hp = (building.getData('hp') as number | undefined) ?? maxHp;
        if (!Number.isFinite(hp) || hp <= 0) continue;

        if (def?.type === BuildingType.BONFIRE) {
          this.scratchActiveBonfires.add(building);
          if (!this.bonfireLights.has(building)) {
            const visual = this.getBuildingVisual(building);
            const hasFinitePos = Boolean(visual && Number.isFinite(visual.x) && Number.isFinite(visual.y));
            const seed = hasFinitePos && visual
              ? visual.x * 0.017 + visual.y * 0.011
              : this.bonfireLights.size * 1.73;
            const image = this.scene.add
              .image(0, 0, LIGHT_GLOW_KEY)
              .setBlendMode(Phaser.BlendModes.ADD)
              .setDepth(LOCAL_LIGHT_DEPTH)
              .setTint(0xff9b4d)
              .setAlpha(0)
              .setVisible(false);

            this.scene.worldLayer.add(image);
            this.bonfireLights.set(building, {
              image,
              seed,
              sprite: visual ? this.findBonfireSprite(visual) : null,
            });
          }
        }

        if (!needSettlements && !needRaidFire) continue;
        if (building.getData('constructionComplete') === false) continue;
        if (!def?.type) continue;

        const visual = this.getBuildingVisual(building);
        if (
          !visual?.active
          || !visual.visible
          || !Number.isFinite(visual.alpha)
          || visual.alpha <= 0.01
          || !Number.isFinite(visual.x)
          || !Number.isFinite(visual.y)
        ) {
          continue;
        }
        if (visual.x < minX || visual.x > maxX || visual.y < minY || visual.y > maxY) continue;

        const profile = getSettlementLightProfile(def.type);
        if (needSettlements && profile && (maxHp <= 0 || hp / maxHp > SETTLEMENT_LIGHT_DAMAGE_THRESHOLD)) {
          this.visibleSettlementTargets.push({
            building,
            visual,
            profile,
            seed: visual.x * 0.013 + visual.y * 0.019,
          });
        }

        if (needRaidFire && def.type !== BuildingType.SMALL_PARK && maxHp > 0) {
          const hpRatio = hp / maxHp;
          if (hpRatio <= RAID_FIRELIGHT_HP_RATIO) {
            const critical = hpRatio <= RAID_FIRELIGHT_CRITICAL_RATIO;
            const baseWidth = profile?.width ?? 145;
            const baseHeight = profile?.height ?? 90;
            const scaleBoost = critical ? 1.15 : 0.92;

            this.visibleRaidFireTargets.push({
              building,
              visual,
              hpRatio,
              critical,
              width: baseWidth * scaleBoost,
              height: baseHeight * scaleBoost,
              offsetY: (profile?.offsetY ?? -14) - (critical ? 4 : 0),
              seed: visual.x * 0.023 + visual.y * 0.017,
            });
          }
        }
      }
    }

    for (const [building, light] of this.bonfireLights) {
      if (this.scratchActiveBonfires.has(building)) continue;
      light.image.destroy();
      this.bonfireLights.delete(building);
    }
    this.scratchActiveBonfires.clear();

    if (this.visibleSettlementTargets.length > MAX_SETTLEMENT_LIGHTS) {
      this.visibleSettlementTargets.sort((a, b) => b.profile.priority - a.profile.priority);
      this.visibleSettlementTargets.length = MAX_SETTLEMENT_LIGHTS;
    }

    if (this.visibleRaidFireTargets.length > MAX_RAID_FIRELIGHTS) {
      // Prioritize most critically burning buildings first
      this.visibleRaidFireTargets.sort((a, b) => a.hpRatio - b.hpRatio);
      this.visibleRaidFireTargets.length = MAX_RAID_FIRELIGHTS;
    }
  }

  private getOrCreateSettlementLight(index: number): Phaser.GameObjects.Image {
    const existing = this.settlementLightPool[index];
    if (existing) return existing;

    const image = this.scene.add
      .image(0, 0, LIGHT_GLOW_KEY)
      .setBlendMode(Phaser.BlendModes.ADD)
      .setDepth(LOCAL_LIGHT_DEPTH)
      .setAlpha(0)
      .setVisible(false);
    this.scene.worldLayer.add(image);
    this.settlementLightPool[index] = image;
    return image;
  }

  private updateSettlementLights(
    timeMs: number,
    baseAlpha: number,
    season?: Season,
    happiness?: number,
  ): void {
    if (!Number.isFinite(baseAlpha) || baseAlpha <= SETTLEMENT_LIGHT_MIN_ALPHA || this.visibleSettlementTargets.length === 0) {
      this.hideAllSettlementLights();
      return;
    }

    let activeCount = 0;
    const count = Math.min(this.visibleSettlementTargets.length, MAX_SETTLEMENT_LIGHTS);

    for (let i = 0; i < count; i++) {
      const target = this.visibleSettlementTargets[i];
      if (
        !target.building.active
        || !target.visual.active
        || !target.visual.visible
        || !Number.isFinite(target.visual.alpha)
        || target.visual.alpha <= 0.01
        || !Number.isFinite(target.visual.x)
        || !Number.isFinite(target.visual.y)
      ) {
        continue;
      }

      const glow = calculateLanternGlow(timeMs, target.seed, target.profile.flicker);
      const image = this.getOrCreateSettlementLight(activeCount);
      if (!image.visible) image.setVisible(true);
      image
        .setPosition(target.visual.x, target.visual.y + target.profile.offsetY)
        .setDisplaySize(target.profile.width * glow.scale, target.profile.height * glow.scale)
        .setTint(this.getTintedSettlementColor(target.profile.tint, season, happiness))
        .setAlpha(baseAlpha * target.profile.alphaScale * glow.alpha * target.visual.alpha);
      activeCount++;
    }

    for (let i = activeCount; i < this.activeSettlementLightCount; i++) {
      this.settlementLightPool[i].setVisible(false);
    }
    this.activeSettlementLightCount = activeCount;
  }

  private hideAllSettlementLights(): void {
    if (this.activeSettlementLightCount === 0) return;
    for (let i = 0; i < this.activeSettlementLightCount; i++) {
      this.settlementLightPool[i].setVisible(false);
    }
    this.activeSettlementLightCount = 0;
  }

  private getOrCreateRaidFirelight(index: number): Phaser.GameObjects.Image {
    const existing = this.raidFirelightPool[index];
    if (existing) return existing;

    const image = this.scene.add
      .image(0, 0, LIGHT_GLOW_KEY)
      .setBlendMode(Phaser.BlendModes.ADD)
      .setDepth(LOCAL_LIGHT_DEPTH)
      .setAlpha(0)
      .setVisible(false);
    this.scene.worldLayer.add(image);
    this.raidFirelightPool[index] = image;
    return image;
  }

  private updateRaidFirelights(timeMs: number, sunIntensity: number, ambientAlpha: number): void {
    if (
      !Number.isFinite(sunIntensity)
      || !Number.isFinite(ambientAlpha)
      || ambientAlpha <= RAID_FIRELIGHT_MIN_AMBIENT
      || this.visibleRaidFireTargets.length === 0
    ) {
      this.hideAllRaidFirelights();
      return;
    }

    let activeCount = 0;
    const count = Math.min(this.visibleRaidFireTargets.length, MAX_RAID_FIRELIGHTS);

    for (let i = 0; i < count; i++) {
      const target = this.visibleRaidFireTargets[i];
      if (
        !target.building.active
        || !target.visual.active
        || !target.visual.visible
        || !Number.isFinite(target.visual.alpha)
        || target.visual.alpha <= 0.01
        || !Number.isFinite(target.visual.x)
        || !Number.isFinite(target.visual.y)
      ) {
        continue;
      }

      const fireAlpha = calculateRaidFirelightAlpha(sunIntensity, ambientAlpha, target.hpRatio);
      if (fireAlpha <= SETTLEMENT_LIGHT_MIN_ALPHA) continue;

      const flicker = calculateRaidFireFlicker(timeMs, target.seed, target.critical);
      const image = this.getOrCreateRaidFirelight(activeCount);
      if (!image.visible) image.setVisible(true);
      image
        .setPosition(target.visual.x, target.visual.y + target.offsetY)
        .setDisplaySize(target.width * flicker.scale, target.height * flicker.scale)
        .setTint(flicker.tint)
        .setAlpha(fireAlpha * flicker.alpha * target.visual.alpha);
      activeCount++;
    }

    for (let i = activeCount; i < this.activeRaidFirelightCount; i++) {
      this.raidFirelightPool[i].setVisible(false);
    }
    this.activeRaidFirelightCount = activeCount;
  }

  private hideAllRaidFirelights(): void {
    if (this.activeRaidFirelightCount === 0) return;
    for (let i = 0; i < this.activeRaidFirelightCount; i++) {
      this.raidFirelightPool[i].setVisible(false);
    }
    this.activeRaidFirelightCount = 0;
  }

  private syncRoadBraziers(): void {
    this.visibleRoadBraziers.length = 0;
    const emergentRoads = this.scene.terrainSystem?.emergentRoads;
    if (!emergentRoads?.forEachActiveRoadCell) return;

    const view = this.getValidWorldView();
    if (!view) return;
    const minX = view.left - SETTLEMENT_LIGHT_VIEW_PAD;
    const maxX = view.left + view.width + SETTLEMENT_LIGHT_VIEW_PAD;
    const minY = view.top - SETTLEMENT_LIGHT_VIEW_PAD;
    const maxY = view.top + view.height + SETTLEMENT_LIGHT_VIEW_PAD;

    const terrainSystem = this.scene.terrainSystem;
    const districtSystem = this.scene.getGameContext?.()?.systems?.getEmergentDistrictSystem?.();
    const candidates = this.scratchRoadBrazierCandidates;
    candidates.length = 0;

    emergentRoads.forEachActiveRoadCell((wx, wy) => {
      if (!Number.isFinite(wx) || !Number.isFinite(wy)) return;
      // isoX = wx - wy is elevation-invariant; reject horizontally off-screen cells before probing terrain.
      const rawIsoX = wx - wy;
      if (rawIsoX < minX || rawIsoX > maxX) return;

      const rawH = terrainSystem?.getHeightAt?.(wx, wy);
      const h = typeof rawH === 'number' && Number.isFinite(rawH) ? rawH : 0;
      const iso = toIsoElevInto(this.isoScratch, wx, wy, h);
      if (iso.x < minX || iso.x > maxX || iso.y < minY || iso.y > maxY) return;

      const underAttack = districtSystem?.getDistrictAt?.(wx, wy)?.status === 'under_attack';
      candidates.push({
        wx,
        wy,
        isoX: iso.x,
        isoY: iso.y,
        underAttack,
      });
    }, RoadTier.PAVED_ROAD);

    const selected = selectSpacedRoadBrazierCells(
      candidates,
      ROAD_BRAZIER_MIN_SPACING_PX,
      MAX_ROAD_BRAZIERS,
    );
    candidates.length = 0;

    for (let i = 0; i < selected.length; i++) {
      const cell = selected[i];
      this.visibleRoadBraziers.push({
        ...cell,
        seed: cell.wx * 0.019 + cell.wy * 0.013,
      });
    }
  }

  private getOrCreateRoadBrazier(index: number): Phaser.GameObjects.Image {
    const existing = this.roadBrazierPool[index];
    if (existing) return existing;

    const image = this.scene.add
      .image(0, 0, LIGHT_GLOW_KEY)
      .setBlendMode(Phaser.BlendModes.ADD)
      .setDepth(LOCAL_LIGHT_DEPTH)
      .setAlpha(0)
      .setVisible(false);
    this.scene.worldLayer.add(image);
    this.roadBrazierPool[index] = image;
    return image;
  }

  private updateRoadBraziers(
    timeMs: number,
    sunIntensity: number,
    ambientAlpha: number,
    season?: Season,
    happiness?: number,
  ): void {
    const peacefulAlpha = calculateRoadBrazierAlpha(sunIntensity, ambientAlpha, false, season, happiness);
    if (peacefulAlpha <= SETTLEMENT_LIGHT_MIN_ALPHA || this.visibleRoadBraziers.length === 0) {
      this.hideAllRoadBraziers();
      return;
    }

    let raidAlpha: number | undefined;
    const peacefulTint = this.getTintedSettlementColor(ROAD_BRAZIER_PEACEFUL_TINT, season, happiness);
    let activeCount = 0;
    const count = Math.min(this.visibleRoadBraziers.length, MAX_ROAD_BRAZIERS);

    for (let i = 0; i < count; i++) {
      const target = this.visibleRoadBraziers[i];
      let baseAlpha = peacefulAlpha;
      if (target.underAttack) {
        if (raidAlpha === undefined) {
          raidAlpha = calculateRoadBrazierAlpha(sunIntensity, ambientAlpha, true, season, happiness);
        }
        baseAlpha = raidAlpha;
      }
      if (baseAlpha <= SETTLEMENT_LIGHT_MIN_ALPHA) continue;

      const glow = calculateLanternGlow(timeMs, target.seed, target.underAttack ? 0.65 : 0.40);
      const image = this.getOrCreateRoadBrazier(activeCount);
      if (!image.visible) image.setVisible(true);
      image
        .setPosition(target.isoX, target.isoY + ROAD_BRAZIER_OFFSET_Y)
        .setDisplaySize(ROAD_BRAZIER_WIDTH * glow.scale, ROAD_BRAZIER_HEIGHT * glow.scale)
        .setTint(target.underAttack ? ROAD_BRAZIER_RAID_TINT : peacefulTint)
        .setAlpha(baseAlpha * glow.alpha);
      activeCount++;
    }

    for (let i = activeCount; i < this.activeRoadBrazierCount; i++) {
      this.roadBrazierPool[i].setVisible(false);
    }
    this.activeRoadBrazierCount = activeCount;
  }

  private hideAllRoadBraziers(): void {
    if (this.activeRoadBrazierCount === 0) return;
    for (let i = 0; i < this.activeRoadBrazierCount; i++) {
      this.roadBrazierPool[i].setVisible(false);
    }
    this.activeRoadBrazierCount = 0;
  }

  private getOrCreateCaravanLantern(index: number): Phaser.GameObjects.Image {
    const existing = this.caravanLanternPool[index];
    if (existing) return existing;

    const image = this.scene.add
      .image(0, 0, LIGHT_GLOW_KEY)
      .setBlendMode(Phaser.BlendModes.ADD)
      .setDepth(LOCAL_LIGHT_DEPTH)
      .setAlpha(0)
      .setVisible(false);
    this.scene.worldLayer.add(image);
    this.caravanLanternPool[index] = image;
    return image;
  }

  private updateCaravanLanterns(timeMs: number, sunIntensity: number, ambientAlpha: number): void {
    const baseAlpha = calculateCaravanLanternAlpha(sunIntensity, ambientAlpha);
    if (!Number.isFinite(baseAlpha) || baseAlpha <= SETTLEMENT_LIGHT_MIN_ALPHA) {
      this.hideAllCaravanLanterns();
      return;
    }

    const carts = this.scene.getGameContext?.()?.systems?.getLogisticsCartSystem?.()?.getActiveCartSnapshots?.();
    if (!carts || carts.length === 0) {
      this.hideAllCaravanLanterns();
      return;
    }

    const view = this.getValidWorldView();
    if (!view) {
      this.hideAllCaravanLanterns();
      return;
    }
    const minX = view.left - SETTLEMENT_LIGHT_VIEW_PAD;
    const maxX = view.left + view.width + SETTLEMENT_LIGHT_VIEW_PAD;
    const minY = view.top - SETTLEMENT_LIGHT_VIEW_PAD;
    const maxY = view.top + view.height + SETTLEMENT_LIGHT_VIEW_PAD;
    const terrainSystem = this.scene.terrainSystem;

    let activeCount = 0;

    for (let i = 0; i < carts.length && activeCount < MAX_CARAVAN_LANTERNS; i++) {
      const cart = carts[i];
      if (!cart || !Number.isFinite(cart.x) || !Number.isFinite(cart.y)) continue;
      // isoX = cart.x - cart.y is elevation-invariant; reject horizontally off-screen carts before terrain height lookup.
      const rawIsoX = cart.x - cart.y;
      if (rawIsoX < minX || rawIsoX > maxX) continue;

      const rawH = terrainSystem?.getHeightAt?.(cart.x, cart.y);
      const h = typeof rawH === 'number' && Number.isFinite(rawH) ? rawH : 0;
      const iso = toIsoElevInto(this.isoScratch, cart.x, cart.y, h);
      if (iso.x < minX || iso.x > maxX || iso.y < minY || iso.y > maxY) continue;

      const seed = this.getCachedRouteSeed(cart.routeId, i);
      const glow = calculateLanternGlow(timeMs, seed, 0.45);
      const tint = cart.cargo === 'military'
        ? CARAVAN_LANTERN_MILITARY_TINT
        : CARAVAN_LANTERN_TRADE_TINT;

      const image = this.getOrCreateCaravanLantern(activeCount);
      if (!image.visible) image.setVisible(true);
      image
        .setPosition(iso.x, iso.y + CARAVAN_LANTERN_OFFSET_Y)
        .setDisplaySize(CARAVAN_LANTERN_WIDTH * glow.scale, CARAVAN_LANTERN_HEIGHT * glow.scale)
        .setTint(tint)
        .setAlpha(baseAlpha * glow.alpha);
      activeCount++;
    }

    for (let i = activeCount; i < this.activeCaravanLanternCount; i++) {
      this.caravanLanternPool[i].setVisible(false);
    }
    this.activeCaravanLanternCount = activeCount;
  }

  private hideAllCaravanLanterns(): void {
    if (this.activeCaravanLanternCount === 0) return;
    for (let i = 0; i < this.activeCaravanLanternCount; i++) {
      this.caravanLanternPool[i].setVisible(false);
    }
    this.activeCaravanLanternCount = 0;
  }

  private updateBonfireLights(timeMs: number, sunIntensity: number, ambientAlpha: number): void {
    if (this.bonfireLights.size === 0) return;

    const view = this.getValidWorldView();
    if (!view) return;
    const baseAlpha = calculateLocalLightAlpha(sunIntensity, ambientAlpha);
    if (!Number.isFinite(baseAlpha)) return;
    const minX = view.left - SETTLEMENT_LIGHT_VIEW_PAD;
    const maxX = view.left + view.width + SETTLEMENT_LIGHT_VIEW_PAD;
    const minY = view.top - SETTLEMENT_LIGHT_VIEW_PAD;
    const maxY = view.top + view.height + SETTLEMENT_LIGHT_VIEW_PAD;

    for (const [building, light] of this.bonfireLights) {
      const visual = this.getBuildingVisual(building);
      if (
        !building.active
        || !visual?.active
        || !visual.visible
        || !Number.isFinite(visual.alpha)
        || visual.alpha <= 0.01
        || !Number.isFinite(visual.x)
        || !Number.isFinite(visual.y)
        || visual.x < minX
        || visual.x > maxX
        || visual.y < minY
        || visual.y > maxY
      ) {
        if (light.image.visible) light.image.setVisible(false);
        continue;
      }

      let sprite = light.sprite;
      if (!sprite || sprite.active === false) {
        sprite = this.findBonfireSprite(visual);
        light.sprite = sprite;
      }
      if (
        !sprite
        || !Number.isFinite(sprite.x)
        || !Number.isFinite(sprite.y)
        || !Number.isFinite(sprite.displayWidth)
        || !Number.isFinite(sprite.displayHeight)
      ) {
        if (light.image.visible) light.image.setVisible(false);
        continue;
      }

      const fireX = visual.x + sprite.x;
      const fireY = visual.y + sprite.y - Math.abs(sprite.displayHeight) * 0.23;
      const torch: TorchFlickerState = calculateTorchFlicker(timeMs, light.seed);
      const width = Math.max(170, Math.abs(sprite.displayWidth) * 2.35) * torch.scale;
      const height = Math.max(105, Math.abs(sprite.displayHeight) * 1.25) * torch.scale;

      if (!light.image.visible) light.image.setVisible(true);
      light.image
        .setPosition(fireX, fireY)
        .setDisplaySize(width, height)
        .setTint(torch.tint)
        .setAlpha(baseAlpha * torch.alpha * visual.alpha);
    }
  }

  private getTintedSettlementColor(
    baseTint: number,
    season?: Season,
    happiness?: number,
  ): number {
    const safeHappiness = typeof happiness === 'number' && Number.isFinite(happiness)
      ? happiness
      : undefined;
    if (
      !this.hasTintCacheKey
      || this.lastTintSeason !== season
      || this.lastTintHappiness !== safeHappiness
    ) {
      this.settlementTintCache.clear();
      this.lastTintSeason = season;
      this.lastTintHappiness = safeHappiness;
      this.hasTintCacheKey = true;
    }
    const cached = this.settlementTintCache.get(baseTint);
    if (cached !== undefined) return cached;
    const tinted = tintSettlementLightColor(baseTint, season, safeHappiness);
    this.settlementTintCache.set(baseTint, tinted);
    return tinted;
  }

  private getCachedRouteSeed(routeId: string, fallbackIndex: number): number {
    let base = this.routeSeedCache.get(routeId);
    if (base === undefined) {
      if (this.routeSeedCache.size >= MAX_ROUTE_SEED_CACHE) {
        this.routeSeedCache.clear();
      }
      base = hashRouteSeedBase(routeId);
      this.routeSeedCache.set(routeId, base);
    }
    return base + fallbackIndex * 0.13;
  }

  private findBonfireSprite(
    visual: Phaser.GameObjects.Container,
  ): Phaser.GameObjects.Image | null {
    for (const child of visual.list) {
      if (child instanceof Phaser.GameObjects.Image && child.texture.key === 'bonfire') {
        return child;
      }
    }
    return null;
  }

  private setVisible(visible: boolean): void {
    if (this.masterVisible === visible) return;
    this.masterVisible = visible;
    this.directionalLight.setVisible(visible);
    this.directionalShade.setVisible(visible);
    this.sunFlare.setVisible(visible);
    for (const ray of this.sunRays) ray.setVisible(visible);
    if (!visible) {
      for (const light of this.bonfireLights.values()) light.image.setVisible(false);
      this.hideAllSettlementLights();
      this.hideAllRaidFirelights();
      this.hideAllRoadBraziers();
      this.hideAllCaravanLanterns();
    }
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.scene.events.off(Phaser.Scenes.Events.UPDATE, this.update, this);
    this.scene.events.off(Phaser.Scenes.Events.SHUTDOWN, this.destroy, this);

    this.directionalLight.destroy();
    this.directionalShade.destroy();
    this.sunFlare.destroy();
    for (const ray of this.sunRays) ray.destroy();
    for (const light of this.bonfireLights.values()) light.image.destroy();
    this.bonfireLights.clear();
    this.scratchActiveBonfires.clear();
    for (const light of this.settlementLightPool) light.destroy();
    this.settlementLightPool.length = 0;
    this.visibleSettlementTargets.length = 0;
    this.activeSettlementLightCount = 0;
    for (const light of this.raidFirelightPool) light.destroy();
    this.raidFirelightPool.length = 0;
    this.visibleRaidFireTargets.length = 0;
    this.activeRaidFirelightCount = 0;
    for (const light of this.roadBrazierPool) light.destroy();
    this.roadBrazierPool.length = 0;
    this.visibleRoadBraziers.length = 0;
    this.scratchRoadBrazierCandidates.length = 0;
    this.activeRoadBrazierCount = 0;
    for (const light of this.caravanLanternPool) light.destroy();
    this.caravanLanternPool.length = 0;
    this.activeCaravanLanternCount = 0;
    this.settlementTintCache.clear();
    this.routeSeedCache.clear();

    for (const textureKey of this.generatedTextureKeys) {
      if (this.scene.textures.exists(textureKey)) this.scene.textures.remove(textureKey);
    }
    this.generatedTextureKeys.length = 0;
    this.lastBonfireSync = Number.NEGATIVE_INFINITY;
    this.hasTintCacheKey = false;
    this.lastTintSeason = undefined;
    this.lastTintHappiness = undefined;
    this.masterVisible = false;
  }
}
