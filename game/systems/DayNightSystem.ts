import Phaser from 'phaser';

import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { BuildingDef, type GameUnit, Season } from '../../types';
import {
  BUILDING_SPRITE_VISUALS,
  getBuildingSpriteVisual,
  type BuildingSpriteVisualConfig,
} from './BuildingSpriteVisuals';
import {
  calculateDayNightState,
  DayNightState,
  SHADOW_REFRESH_INTERVAL_MS,
  shouldRefreshDayNightShadows,
} from './dayNightMath';
import {
  detectShadowEmitterProfile,
  type ShadowEmitterProfile,
} from './shadowEmitterMath';
import { calculateShadowProjection } from './shadowProjectionMath';

const STATE_PUBLISH_INTERVAL_MS = 250;
const SHADOW_CROSSFADE_MS = SHADOW_REFRESH_INTERVAL_MS;
const SHADOW_DEPTH = -1800;
const AMBIENT_DEPTH = 8940;
const SHADOW_BUFFER_PADDING_PX = 192;
const SHADOW_BUFFER_RESOLUTION = 0.5;
const MIN_VISIBLE_SHADOW_ALPHA = 0.005;
const BUILDING_CONTACT_ALPHA = 0.20;
const TREE_CONTACT_ALPHA = 0.11;
const TREE_PROJECTED_ALPHA_SCALE = 0.68;
const TREE_SHADOW_HEIGHT_SCALE = 0.90;
const UNIT_PROJECTED_ALPHA_SCALE = 0.78;
const UNIT_SHADOW_HEIGHT_SCALE = 0.68;
const AMBIENT_CITIZEN_ALPHA_SCALE = 0.42;
const AMBIENT_CITIZEN_HEIGHT_SCALE = 0.46;
const CONTACT_SHADOW_KEY = 'day-night-contact-shadow';
const SHADOW_BUFFER_PREFIX = 'day-night-shadow-buffer-';
const SHADOW_RGB = '8, 12, 18';
const SHADOW_SOLID_FILL = `rgb(${SHADOW_RGB})`;
const SHADOW_GRAD_STOP_0 = `rgba(${SHADOW_RGB}, 1)`;
const SHADOW_GRAD_STOP_MID = `rgba(${SHADOW_RGB}, 0.64)`;
const SHADOW_GRAD_STOP_END = `rgba(${SHADOW_RGB}, 0)`;

type BuildingWithVisual = Phaser.GameObjects.GameObject & {
  visual?: Phaser.GameObjects.Container;
};

interface ShadowBufferLayout {
  left: number;
  top: number;
  right: number;
  bottom: number;
  pixelsPerWorld: number;
}

interface ShadowBuffer {
  image: Phaser.GameObjects.Image;
  texture: Phaser.Textures.CanvasTexture;
}

interface ShadowPoint {
  x: number;
  y: number;
}

interface BuildingShadowBase {
  startA: ShadowPoint;
  startB: ShadowPoint;
  centerX: number;
  centerY: number;
  contactWidth: number;
  contactHeight: number;
}

export interface DayNightDiagnostics {
  readonly enabled: boolean;
  readonly shadowRefreshMs: number;
  readonly shadowRefreshCount: number;
  readonly totalShadowRenderMs: number;
  readonly averageShadowRenderMs: number;
  readonly lastShadowRenderMs: number;
  readonly maxShadowRenderMs: number;
  readonly minShadowRefreshGapMs: number;
  readonly lastShadowRefreshGapMs: number;
  readonly lastScannedBuildings: number;
  /** Number of buildings with a daylight cast shadow on the latest refresh. */
  readonly lastDrawnBuildings: number;
  readonly lastStampedBuildingSilhouettes: number;
  readonly lastStampedBuildingContacts: number;
  readonly lastScannedTreeVisuals: number;
  readonly lastStampedTreeContacts: number;
  readonly lastStampedTreeProjections: number;
  readonly lastStampedUnitContacts: number;
  readonly lastStampedUnitProjections: number;
  readonly shadowBufferWidth: number;
  readonly shadowBufferHeight: number;
  readonly shadowBufferResolution: number;
  readonly lastShadowAngleRad: number;
  readonly lastShadowLength: number;
  readonly ambientColor: number;
  readonly ambientAlpha: number;
  readonly state: Readonly<DayNightState>;
  readonly uiCameraIgnoresAmbient: boolean;
  readonly uiCameraIgnoresShadows: boolean;
}

/**
 * Render-only day/night lighting for the isometric world.
 *
 * Each building texture is alpha-scanned once to find the widest useful row in
 * its ground-facing band. That asymmetric row becomes the fixed emitter line;
 * only the far edge moves with the solar projection. This matches the painted
 * sprite instead of assuming the shadow starts at centerX or at the PNG bottom.
 */
export class DayNightSystem {
  private readonly context: GameContext<MainScene>;
  private get scene(): MainScene {
    return this.context.scene;
  }
  private readonly shadowBuffers: readonly [ShadowBuffer, ShadowBuffer];
  private readonly ambientOverlay: Phaser.GameObjects.Rectangle;
  private readonly generatedTextureKeys: string[] = [];
  private readonly shadowEmitterProfiles = new Map<string, ShadowEmitterProfile>();
  private readonly shadowEmitterProfilesByConfig = new Map<BuildingSpriteVisualConfig, Map<string, ShadowEmitterProfile>>();
  private readonly buildingProjectionCache = new Map<number, ReturnType<typeof calculateShadowProjection>>();
  private lastProjectionAngleRad = Number.NaN;
  private lastProjectionLength = Number.NaN;
  private cachedTreeProjection: ReturnType<typeof calculateShadowProjection> | null = null;
  private cachedUnitProjection: ReturnType<typeof calculateShadowProjection> | null = null;
  private cachedAmbientProjection: ReturnType<typeof calculateShadowProjection> | null = null;
  private lastBlobRotation = Number.NaN;
  private lastBlobCos = 1;
  private lastBlobSin = 0;
  private currentBufferIndex = 0;
  private previousBufferIndex = 1;
  private crossfadeStartedAt = Number.NEGATIVE_INFINITY;
  private lastCrossfadeProgress = Number.NaN;
  private ambientShadowBuffer: ShadowBuffer | null = null;
  private ambientShadowLayout: ShadowBufferLayout | null = null;
  private ambientShadowProjection: ReturnType<typeof calculateShadowProjection> | null = null;
  private ambientShadowAlphaScale = 0;
  private readonly boundStampAmbientCitizenShadow = (x: number, y: number, alpha: number): void => {
    const buffer = this.ambientShadowBuffer;
    const layout = this.ambientShadowLayout;
    const projection = this.ambientShadowProjection;
    if (!buffer || !layout || !projection) return;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(alpha) || alpha <= 0) return;
    if (!this.contains(layout, x, y)) return;
    this.stampUnitProjection(
      buffer,
      layout,
      x,
      y + 1,
      2.5,
      projection,
      this.ambientShadowAlphaScale * alpha,
    );
  };
  private hasRenderedShadows = false;
  private lastShadowRefresh = Number.NEGATIVE_INFINITY;
  private lastStatePublish = Number.NEGATIVE_INFINITY;
  private currentState: Readonly<DayNightState>;
  private lastAppliedSeason: Season | undefined;
  private shadowRefreshCount = 0;
  private totalShadowRenderMs = 0;
  private lastShadowRenderMs = 0;
  private maxShadowRenderMs = 0;
  private minShadowRefreshGapMs = 0;
  private lastShadowRefreshGapMs = 0;
  private lastScannedBuildings = 0;
  private lastDrawnBuildings = 0;
  private lastStampedBuildingSilhouettes = 0;
  private lastStampedBuildingContacts = 0;
  private lastScannedTreeVisuals = 0;
  private lastStampedTreeContacts = 0;
  private lastStampedTreeProjections = 0;
  private lastStampedUnitContacts = 0;
  private lastStampedUnitProjections = 0;
  private shadowBufferWidth = 2;
  private shadowBufferHeight = 2;
  private visualsVisible = true;
  private lastStateGameTimeMs = Number.NaN;
  private lastAmbientX = Number.NaN;
  private lastAmbientY = Number.NaN;
  private lastAmbientWidth = Number.NaN;
  private lastAmbientHeight = Number.NaN;
  private lastAmbientColor = -1;
  private lastAmbientAlpha = Number.NaN;
  private readonly shadowBufferLayout: ShadowBufferLayout = {
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    pixelsPerWorld: 1,
  };
  private readonly buildingShadowBase: BuildingShadowBase = {
    startA: { x: 0, y: 0 },
    startB: { x: 0, y: 0 },
    centerX: 0,
    centerY: 0,
    contactWidth: 0,
    contactHeight: 0,
  };
  private contactShadowSource: HTMLImageElement | HTMLCanvasElement | null = null;
  private destroyed = false;

  constructor(ctx: GameContext<MainScene> | MainScene) {
    this.context = normalizeGameContext(ctx);
    this.lastAppliedSeason = this.getActiveSeason();
    const initialGameTimeMs = this.context.state.getSnapshot().gameTime;
    this.lastStateGameTimeMs = initialGameTimeMs;
    this.currentState = this.createStateSnapshot(
      initialGameTimeMs,
      this.lastAppliedSeason,
    );
    this.createContactShadowTexture();
    this.primeShadowEmitterProfiles();

    const firstBuffer = this.createShadowBuffer(0);
    const secondBuffer = this.createShadowBuffer(1);
    this.shadowBuffers = [firstBuffer, secondBuffer];

    this.ambientOverlay = this.context.scene.add
      .rectangle(0, 0, 1, 1, this.currentState.ambientColor, this.currentState.ambientAlpha)
      .setOrigin(0, 0)
      .setScrollFactor(1)
      .setBlendMode(Phaser.BlendModes.MULTIPLY)
      .setDepth(AMBIENT_DEPTH);

    this.context.scene.worldLayer.add(firstBuffer.image);
    this.context.scene.worldLayer.add(secondBuffer.image);
    this.context.scene.worldLayer.add(this.ambientOverlay);

    const enabled = !this.context.scene.stressTestConfig;
    this.visualsVisible = enabled;
    firstBuffer.image.setVisible(enabled);
    secondBuffer.image.setVisible(enabled);
    this.ambientOverlay.setVisible(enabled);

    this.context.scene.data.set('dayNightSystem', this);
    this.publishSnapshots();
    this.context.events.once(Phaser.Scenes.Events.SHUTDOWN, this.destroy, this);
  }

  public getState(): Readonly<DayNightState> {
    return this.currentState;
  }

  public getDiagnostics(): Readonly<DayNightDiagnostics> {
    const uiCamera = this.scene.uiCamera;
    const worldLayerIgnored = Boolean(
      uiCamera && (this.scene.worldLayer.cameraFilter & uiCamera.id) !== 0,
    );
    const ambientIgnored = worldLayerIgnored || Boolean(
      uiCamera && (this.ambientOverlay.cameraFilter & uiCamera.id) !== 0,
    );
    const shadowsIgnored = worldLayerIgnored || Boolean(
      uiCamera && this.shadowBuffers.every(buffer => (buffer.image.cameraFilter & uiCamera.id) !== 0),
    );

    return Object.freeze({
      enabled: !this.scene.stressTestConfig,
      shadowRefreshMs: SHADOW_REFRESH_INTERVAL_MS,
      shadowRefreshCount: this.shadowRefreshCount,
      totalShadowRenderMs: this.totalShadowRenderMs,
      averageShadowRenderMs: this.shadowRefreshCount > 0
        ? this.totalShadowRenderMs / this.shadowRefreshCount
        : 0,
      lastShadowRenderMs: this.lastShadowRenderMs,
      maxShadowRenderMs: this.maxShadowRenderMs,
      minShadowRefreshGapMs: this.minShadowRefreshGapMs,
      lastShadowRefreshGapMs: this.lastShadowRefreshGapMs,
      lastScannedBuildings: this.lastScannedBuildings,
      lastDrawnBuildings: this.lastDrawnBuildings,
      lastStampedBuildingSilhouettes: this.lastStampedBuildingSilhouettes,
      lastStampedBuildingContacts: this.lastStampedBuildingContacts,
      lastScannedTreeVisuals: this.lastScannedTreeVisuals,
      lastStampedTreeContacts: this.lastStampedTreeContacts,
      lastStampedTreeProjections: this.lastStampedTreeProjections,
      lastStampedUnitContacts: this.lastStampedUnitContacts,
      lastStampedUnitProjections: this.lastStampedUnitProjections,
      shadowBufferWidth: this.shadowBufferWidth,
      shadowBufferHeight: this.shadowBufferHeight,
      shadowBufferResolution: SHADOW_BUFFER_RESOLUTION,
      lastShadowAngleRad: this.currentState.shadowAngleRad,
      lastShadowLength: this.currentState.shadowLength,
      ambientColor: this.currentState.ambientColor,
      ambientAlpha: this.currentState.ambientAlpha,
      state: this.getState(),
      uiCameraIgnoresAmbient: ambientIgnored,
      uiCameraIgnoresShadows: shadowsIgnored,
    });
  }

  /** Called by MainScene after serialized game time advances. */
  public update(sceneTimeMs: number, gameTimeMs: number): void {
    if (this.destroyed || !Number.isFinite(sceneTimeMs)) return;

    if (this.scene.stressTestConfig) {
      this.setVisualsVisible(false);
      return;
    }

    this.setVisualsVisible(true);
    const activeSeason = this.getActiveSeason();
    const seasonChanged = activeSeason !== this.lastAppliedSeason;
    this.lastAppliedSeason = activeSeason;
    const safeGameTimeMs = Number.isFinite(gameTimeMs)
      ? gameTimeMs
      : (Number.isFinite(this.lastStateGameTimeMs) ? this.lastStateGameTimeMs : 0);
    if (seasonChanged || safeGameTimeMs !== this.lastStateGameTimeMs) {
      this.lastStateGameTimeMs = safeGameTimeMs;
      this.currentState = this.createStateSnapshot(safeGameTimeMs, activeSeason);
    }
    this.updateAmbientOverlay(this.currentState);
    this.updateShadowCrossfade(sceneTimeMs);

    if (seasonChanged || shouldRefreshDayNightShadows(sceneTimeMs, this.lastShadowRefresh)) {
      if (!seasonChanged) {
        this.recordRefreshGap(sceneTimeMs);
      }
      this.lastShadowRefresh = sceneTimeMs;
      this.redrawShadows(this.currentState, sceneTimeMs);
    }

    if (
      seasonChanged
      || this.lastStatePublish === Number.NEGATIVE_INFINITY
      || sceneTimeMs - this.lastStatePublish >= STATE_PUBLISH_INTERVAL_MS
    ) {
      this.lastStatePublish = sceneTimeMs;
      this.publishSnapshots();
    }
  }

  private getActiveSeason(): Season | undefined {
    const snapshotSeason = this.context.state.getSnapshot().currentSeason;
    return snapshotSeason ?? this.scene.currentSeason;
  }

  private createStateSnapshot(
    gameTimeMs: number,
    season: Season | undefined = this.getActiveSeason(),
  ): Readonly<DayNightState> {
    return Object.freeze(
      calculateDayNightState(gameTimeMs, undefined, undefined, season),
    );
  }

  private emitterCacheKey(config: BuildingSpriteVisualConfig, textureKey: string = config.key): string {
    const band = config.shadowEmitterScanBand;
    return `${textureKey}:${band.minYNorm}:${band.maxYNorm}`;
  }

  private primeShadowEmitterProfiles(): void {
    for (const config of Object.values(BUILDING_SPRITE_VISUALS)) {
      this.getShadowEmitterProfile(config);
    }
  }

  private getShadowEmitterProfile(
    config: BuildingSpriteVisualConfig,
    textureKey: string = config.key,
  ): ShadowEmitterProfile {
    if (config.shadowEmitterOverride) return config.shadowEmitterOverride;

    let configCache = this.shadowEmitterProfilesByConfig.get(config);
    if (configCache) {
      const fastHit = configCache.get(textureKey);
      if (fastHit) return fastHit;
    }

    const cacheKey = this.emitterCacheKey(config, textureKey);
    let profile = this.shadowEmitterProfiles.get(cacheKey);
    if (!profile) {
      const detected = this.detectEmitterFromTexture(config, textureKey);
      profile = detected ?? this.createEmitterFallback(config);
      this.shadowEmitterProfiles.set(cacheKey, profile);
    }
    if (!configCache) {
      configCache = new Map<string, ShadowEmitterProfile>();
      this.shadowEmitterProfilesByConfig.set(config, configCache);
    }
    configCache.set(textureKey, profile);
    return profile;
  }

  private detectEmitterFromTexture(
    config: BuildingSpriteVisualConfig,
    textureKey: string = config.key,
  ): ShadowEmitterProfile | null {
    if (!this.scene.textures.exists(textureKey)) return null;

    const texture = this.scene.textures.get(textureKey);
    const frame = texture.get();
    const width = Math.max(1, Math.round(frame.cutWidth));
    const height = Math.max(1, Math.round(frame.cutHeight));
    const source = frame.source.image as CanvasImageSource;

    try {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) return null;

      context.clearRect(0, 0, width, height);
      context.drawImage(
        source,
        frame.cutX,
        frame.cutY,
        frame.cutWidth,
        frame.cutHeight,
        0,
        0,
        width,
        height,
      );
      const rgba = context.getImageData(0, 0, width, height).data;
      return detectShadowEmitterProfile(rgba, width, height, {
        ...config.shadowEmitterScanBand,
        alphaThreshold: 24,
        minSpanNorm: 0.18,
      });
    } catch {
      return null;
    }
  }

  private createEmitterFallback(config: BuildingSpriteVisualConfig): ShadowEmitterProfile {
    const { minYNorm, maxYNorm } = config.shadowEmitterScanBand;
    return {
      leftNorm: 0.02,
      rightNorm: 0.98,
      yNorm: (minYNorm + maxYNorm) * 0.5,
    };
  }

  private createShadowBuffer(index: number): ShadowBuffer {
    const key = `${SHADOW_BUFFER_PREFIX}${index}`;
    if (this.scene.textures.exists(key)) this.scene.textures.remove(key);
    const texture = this.scene.textures.createCanvas(key, 2, 2);
    if (!texture) throw new Error(`Unable to create shadow buffer texture: ${key}`);
    this.generatedTextureKeys.push(key);

    const image = this.scene.add.image(0, 0, key)
      .setOrigin(0, 0)
      .setDepth(SHADOW_DEPTH)
      .setBlendMode(Phaser.BlendModes.NORMAL)
      .setAlpha(0);

    return { image, texture };
  }

  private createContactShadowTexture(): void {
    if (this.scene.textures.exists(CONTACT_SHADOW_KEY)) {
      this.contactShadowSource = this.scene.textures
        .get(CONTACT_SHADOW_KEY)
        .getSourceImage() as HTMLImageElement | HTMLCanvasElement;
      return;
    }

    const width = 128;
    const height = 64;
    const canvas = this.scene.textures.createCanvas(CONTACT_SHADOW_KEY, width, height);
    if (!canvas) return;

    const ctx = canvas.context;
    const gradient = ctx.createRadialGradient(width / 2, height / 2, 2, width / 2, height / 2, width / 2);
    gradient.addColorStop(0, 'rgba(8, 12, 18, 0.88)');
    gradient.addColorStop(0.42, 'rgba(8, 12, 18, 0.46)');
    gradient.addColorStop(1, 'rgba(8, 12, 18, 0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);
    canvas.refresh();
    this.contactShadowSource = canvas.getSourceImage() as HTMLImageElement | HTMLCanvasElement;
    this.generatedTextureKeys.push(CONTACT_SHADOW_KEY);
  }

  private setVisualsVisible(visible: boolean): void {
    if (this.visualsVisible === visible) return;
    this.visualsVisible = visible;
    this.ambientOverlay.setVisible(visible);
    this.shadowBuffers[0].image.setVisible(visible);
    this.shadowBuffers[1].image.setVisible(visible);
  }

  private updateAmbientOverlay(state: Readonly<DayNightState>): void {
    const camera = this.scene.cameras?.main;
    const worldView = camera?.worldView;
    if (
      !camera
      || !worldView
      || !Number.isFinite(camera.zoom)
      || camera.zoom <= 0
      || !Number.isFinite(worldView.left)
      || !Number.isFinite(worldView.top)
      || !Number.isFinite(worldView.width)
      || !Number.isFinite(worldView.height)
    ) {
      return;
    }
    const zoom = Math.max(0.01, camera.zoom);
    const padding = 4 / zoom;
    const x = worldView.left - padding;
    const y = worldView.top - padding;
    const width = worldView.width + padding * 2;
    const height = worldView.height + padding * 2;

    if (x !== this.lastAmbientX || y !== this.lastAmbientY) {
      this.ambientOverlay.setPosition(x, y);
      this.lastAmbientX = x;
      this.lastAmbientY = y;
    }

    if (width !== this.lastAmbientWidth || height !== this.lastAmbientHeight) {
      this.ambientOverlay.setDisplaySize(width, height);
      this.lastAmbientWidth = width;
      this.lastAmbientHeight = height;
    }

    if (
      state.ambientColor !== this.lastAmbientColor
      || state.ambientAlpha !== this.lastAmbientAlpha
    ) {
      this.ambientOverlay.setFillStyle(state.ambientColor, state.ambientAlpha);
      this.lastAmbientColor = state.ambientColor;
      this.lastAmbientAlpha = state.ambientAlpha;
    }
  }

  private updateShadowCrossfade(sceneTimeMs: number): void {
    if (!this.hasRenderedShadows || this.crossfadeStartedAt === Number.NEGATIVE_INFINITY) return;

    const progress = Phaser.Math.Clamp(
      (sceneTimeMs - this.crossfadeStartedAt) / SHADOW_CROSSFADE_MS,
      0,
      1,
    );
    if (progress === this.lastCrossfadeProgress) return;
    this.lastCrossfadeProgress = progress;

    this.shadowBuffers[this.currentBufferIndex].image.setAlpha(progress);
    this.shadowBuffers[this.previousBufferIndex].image.setAlpha(1 - progress);

    if (progress >= 1) {
      this.shadowBuffers[this.previousBufferIndex].image.setAlpha(0);
      this.crossfadeStartedAt = Number.NEGATIVE_INFINITY;
      this.lastCrossfadeProgress = Number.NaN;
    }
  }

  private syncProjectionCache(state: Readonly<DayNightState>): void {
    if (
      state.shadowAngleRad === this.lastProjectionAngleRad &&
      state.shadowLength === this.lastProjectionLength
    ) {
      return;
    }
    this.lastProjectionAngleRad = state.shadowAngleRad;
    this.lastProjectionLength = state.shadowLength;
    this.buildingProjectionCache.clear();
    this.cachedTreeProjection = null;
    this.cachedUnitProjection = null;
    this.cachedAmbientProjection = null;
  }

  private recordRefreshGap(sceneTimeMs: number): void {
    if (this.lastShadowRefresh === Number.NEGATIVE_INFINITY) return;
    const gap = sceneTimeMs - this.lastShadowRefresh;
    this.lastShadowRefreshGapMs = gap;
    this.minShadowRefreshGapMs = this.minShadowRefreshGapMs === 0
      ? gap
      : Math.min(this.minShadowRefreshGapMs, gap);
  }

  private redrawShadows(state: Readonly<DayNightState>, sceneTimeMs: number): void {
    const startedAt = performance.now();
    const nextBufferIndex = this.hasRenderedShadows ? 1 - this.currentBufferIndex : this.currentBufferIndex;
    const nextBuffer = this.shadowBuffers[nextBufferIndex];
    const layout = this.layoutShadowBuffer(nextBuffer);
    if (!layout) return;
    const ctx = nextBuffer.texture.context;

    ctx.save();
    ctx.globalCompositeOperation = 'copy';
    ctx.fillStyle = 'rgba(0, 0, 0, 0)';
    ctx.fillRect(0, 0, nextBuffer.texture.width, nextBuffer.texture.height);
    ctx.restore();

    this.syncProjectionCache(state);
    this.lastScannedBuildings = this.scene.buildings?.getLength?.() ?? 0;
    this.lastDrawnBuildings = 0;
    this.lastStampedBuildingSilhouettes = 0;
    this.lastStampedBuildingContacts = 0;
    this.lastScannedTreeVisuals = 0;
    this.lastStampedTreeContacts = 0;
    this.lastStampedTreeProjections = 0;
    this.lastStampedUnitContacts = 0;
    this.lastStampedUnitProjections = 0;

    this.drawBuildingShadows(nextBuffer, layout, state);
    this.drawTreeShadows(nextBuffer, layout, state);
    this.drawUnitShadows(nextBuffer, layout, state);
    nextBuffer.texture.refresh();

    this.shadowRefreshCount++;
    const elapsed = performance.now() - startedAt;
    this.lastShadowRenderMs = elapsed;
    this.totalShadowRenderMs += elapsed;
    this.maxShadowRenderMs = Math.max(this.maxShadowRenderMs, elapsed);

    if (!this.hasRenderedShadows) {
      this.hasRenderedShadows = true;
      this.currentBufferIndex = nextBufferIndex;
      this.previousBufferIndex = 1 - nextBufferIndex;
      nextBuffer.image.setAlpha(1);
      this.shadowBuffers[this.previousBufferIndex].image.setAlpha(0);
      return;
    }

    this.previousBufferIndex = this.currentBufferIndex;
    this.currentBufferIndex = nextBufferIndex;
    this.shadowBuffers[this.currentBufferIndex].image.setAlpha(0);
    this.shadowBuffers[this.previousBufferIndex].image.setAlpha(1);
    this.crossfadeStartedAt = sceneTimeMs;
    this.lastCrossfadeProgress = Number.NaN;
  }

  private layoutShadowBuffer(buffer: ShadowBuffer): ShadowBufferLayout | null {
    const camera = this.scene.cameras?.main;
    const worldView = camera?.worldView;
    if (
      !camera
      || !worldView
      || !Number.isFinite(camera.zoom)
      || camera.zoom <= 0
      || !Number.isFinite(camera.width)
      || !Number.isFinite(camera.height)
      || camera.width <= 0
      || camera.height <= 0
      || !Number.isFinite(worldView.left)
      || !Number.isFinite(worldView.top)
    ) {
      return null;
    }
    const zoom = Math.max(0.01, camera.zoom);
    const worldPadding = SHADOW_BUFFER_PADDING_PX / zoom;
    const worldWidth = camera.width / zoom + worldPadding * 2;
    const worldHeight = camera.height / zoom + worldPadding * 2;
    const width = Math.max(
      2,
      Math.ceil((camera.width + SHADOW_BUFFER_PADDING_PX * 2) * SHADOW_BUFFER_RESOLUTION),
    );
    const height = Math.max(
      2,
      Math.ceil((camera.height + SHADOW_BUFFER_PADDING_PX * 2) * SHADOW_BUFFER_RESOLUTION),
    );

    if (buffer.texture.width !== width || buffer.texture.height !== height) {
      buffer.texture.setSize(width, height);
    }

    const left = camera.worldView.left - worldPadding;
    const top = camera.worldView.top - worldPadding;
    buffer.image.setPosition(left, top).setDisplaySize(worldWidth, worldHeight);
    this.shadowBufferWidth = width;
    this.shadowBufferHeight = height;

    const layout = this.shadowBufferLayout;
    layout.left = left;
    layout.top = top;
    layout.right = left + worldWidth;
    layout.bottom = top + worldHeight;
    layout.pixelsPerWorld = zoom * SHADOW_BUFFER_RESOLUTION;
    return layout;
  }

  private drawBuildingShadows(
    buffer: ShadowBuffer,
    layout: ShadowBufferLayout,
    state: Readonly<DayNightState>,
  ): void {
    const buildings = this.scene.buildings?.getChildren?.();
    if (!buildings || buildings.length === 0) return;
    const canProjectBuildings =
      state.shadowAlpha > MIN_VISIBLE_SHADOW_ALPHA && state.shadowLength > 0;
    for (const building of buildings) {
      if (!building || !building.active || building.getData('hp') <= 0) continue;

      const visual = (building as BuildingWithVisual).visual;
      if (!visual?.active || !visual.visible || !Number.isFinite(visual.alpha) || visual.alpha <= 0.01) continue;
      if (!this.contains(layout, visual.x, visual.y)) continue;

      const def = building.getData('def') as BuildingDef | undefined;
      if (!def) continue;

      const config = getBuildingSpriteVisual(def.type);
      if (!config) continue;
      const sprite = this.findBuildingSprite(visual, config.key);
      if (!sprite) continue;

      const profile = this.getShadowEmitterProfile(config, sprite.texture.key);
      const shadowBase = this.resolveBuildingShadowBase(visual, sprite, profile);

      this.stampContact(
        buffer,
        layout,
        shadowBase.centerX,
        shadowBase.centerY + 2,
        shadowBase.contactWidth,
        shadowBase.contactHeight,
        BUILDING_CONTACT_ALPHA * visual.alpha,
      );
      this.lastStampedBuildingContacts++;

      if (!canProjectBuildings) continue;

      let projection = this.buildingProjectionCache.get(config.shadowHeightScale);
      if (!projection) {
        projection = calculateShadowProjection({
          shadowAngleRad: state.shadowAngleRad,
          shadowLength: state.shadowLength,
          shadowHeightScale: config.shadowHeightScale,
        });
        this.buildingProjectionCache.set(config.shadowHeightScale, projection);
      }

      this.stampBuildingProjection(
        buffer,
        layout,
        shadowBase,
        projection,
        state.shadowAlpha * visual.alpha,
        config.shadowEndWidthScale,
      );
      this.lastStampedBuildingSilhouettes++;
      this.lastDrawnBuildings++;
    }
  }

  private findBuildingSprite(
    visual: Phaser.GameObjects.Container,
    textureKey: string,
  ): Phaser.GameObjects.Image | null {
    const tagged = visual.getData?.('buildingSprite');
    if (tagged instanceof Phaser.GameObjects.Image) {
      return tagged;
    }
    for (const child of visual.list) {
      if (child instanceof Phaser.GameObjects.Image && child.texture.key === textureKey) {
        return child;
      }
    }
    return null;
  }

  private resolveBuildingShadowBase(
    visual: Phaser.GameObjects.Container,
    sprite: Phaser.GameObjects.Image,
    profile: ShadowEmitterProfile,
  ): BuildingShadowBase {
    let leftNorm = profile.leftNorm;
    let rightNorm = profile.rightNorm;
    if (sprite.flipX) {
      leftNorm = 1 - profile.rightNorm;
      rightNorm = 1 - profile.leftNorm;
    }

    const displayWidth = Math.abs(sprite.displayWidth);
    const displayHeight = Math.abs(sprite.displayHeight);
    const localLeft = sprite.x - displayWidth * sprite.originX;
    const localTop = sprite.y - displayHeight * sprite.originY;
    const emitterY = visual.y + localTop + profile.yNorm * displayHeight;
    const startAX = visual.x + localLeft + leftNorm * displayWidth;
    const startBX = visual.x + localLeft + rightNorm * displayWidth;
    const minX = Math.min(startAX, startBX);
    const maxX = Math.max(startAX, startBX);
    const base = this.buildingShadowBase;
    base.startA.x = minX;
    base.startA.y = emitterY;
    base.startB.x = maxX;
    base.startB.y = emitterY;
    base.centerX = (minX + maxX) * 0.5;
    base.centerY = emitterY;
    base.contactWidth = Math.max(8, maxX - minX);
    base.contactHeight = Math.max(5, displayHeight * 0.055);
    return base;
  }

  private drawTreeShadows(
    buffer: ShadowBuffer,
    layout: ShadowBufferLayout,
    state: Readonly<DayNightState>,
  ): void {
    const visuals = this.scene.treeVisuals?.getChildren?.() as Phaser.GameObjects.Image[] | undefined;
    if (!visuals || visuals.length === 0) return;
    const canProjectTrees =
      state.shadowAlpha > MIN_VISIBLE_SHADOW_ALPHA && state.shadowLength > 0;
    let projection: ReturnType<typeof calculateShadowProjection> | null = null;
    if (canProjectTrees) {
      if (!this.cachedTreeProjection) {
        this.cachedTreeProjection = calculateShadowProjection({
          shadowAngleRad: state.shadowAngleRad,
          shadowLength: state.shadowLength,
          shadowHeightScale: TREE_SHADOW_HEIGHT_SCALE,
        });
      }
      projection = this.cachedTreeProjection;
    }

    for (const visual of visuals) {
      this.lastScannedTreeVisuals++;
      if (!visual || !visual.active || !visual.visible || !Number.isFinite(visual.alpha) || visual.alpha <= 0.01) continue;
      if (visual.texture?.key !== 'tree' && visual.texture?.key !== 'stump') continue;
      if (!this.contains(layout, visual.x, visual.y)) continue;

      const safeDisplayWidth = Number.isFinite(visual.displayWidth) ? Math.abs(visual.displayWidth) : 0;
      const width = Math.max(12, safeDisplayWidth * 0.65);
      this.stampContact(
        buffer,
        layout,
        visual.x,
        visual.y + 2,
        width,
        width * 0.24,
        TREE_CONTACT_ALPHA * visual.alpha,
      );
      this.lastStampedTreeContacts++;

      if (!projection || visual.texture.key !== 'tree') {
        continue;
      }

      this.stampTreeProjection(
        buffer,
        layout,
        visual,
        projection,
        state.shadowAlpha * visual.alpha * TREE_PROJECTED_ALPHA_SCALE,
      );
      this.lastStampedTreeProjections++;
    }
  }

  private stampTreeProjection(
    buffer: ShadowBuffer,
    layout: ShadowBufferLayout,
    visual: Phaser.GameObjects.Image,
    projection: ReturnType<typeof calculateShadowProjection>,
    alpha: number,
  ): void {
    if (!Number.isFinite(projection.length) || projection.length <= 0 || !Number.isFinite(alpha) || alpha <= 0) return;

    const baseX = visual.x;
    const baseY = visual.y + 2;
    const displayWidth = Math.abs(visual.displayWidth);
    const trunkHalfWidth = Math.max(1.5, displayWidth * 0.027);
    const trunkEndHalfWidth = Math.max(2.5, displayWidth * 0.055);
    const trunkEndX = baseX + projection.directionX * projection.length * 0.68;
    const trunkEndY = baseY + projection.directionY * projection.length * 0.68;
    const basePerpX = projection.perpendicularX * trunkHalfWidth;
    const basePerpY = projection.perpendicularY * trunkHalfWidth;
    const endPerpX = projection.perpendicularX * trunkEndHalfWidth;
    const endPerpY = projection.perpendicularY * trunkEndHalfWidth;

    this.fillFlatGroundQuad(
      buffer,
      layout,
      baseX - basePerpX,
      baseY - basePerpY,
      baseX + basePerpX,
      baseY + basePerpY,
      trunkEndX + endPerpX,
      trunkEndY + endPerpY,
      trunkEndX - endPerpX,
      trunkEndY - endPerpY,
      alpha * 0.78,
    );

    const canopyCenterX = baseX + projection.directionX * projection.length * 0.77;
    const canopyCenterY = baseY + projection.directionY * projection.length * 0.77;
    const canopyWidth = Math.max(18, displayWidth * 0.76);
    const canopyLength = Math.max(canopyWidth * 0.38, projection.length * 0.42);

    this.stampProjectedBlob(
      buffer,
      layout,
      canopyCenterX,
      canopyCenterY,
      canopyWidth,
      canopyLength,
      projection.rotation,
      alpha * 0.58,
    );
    this.stampProjectedBlob(
      buffer,
      layout,
      canopyCenterX - projection.directionX * canopyLength * 0.08,
      canopyCenterY - projection.directionY * canopyLength * 0.08,
      canopyWidth * 0.72,
      canopyLength * 0.72,
      projection.rotation,
      alpha * 0.24,
    );
  }

  private drawUnitShadows(
    buffer: ShadowBuffer,
    layout: ShadowBufferLayout,
    state: Readonly<DayNightState>,
  ): void {
    if (state.shadowAlpha <= MIN_VISIBLE_SHADOW_ALPHA || state.shadowLength <= 0) return;

    if (!this.cachedUnitProjection) {
      this.cachedUnitProjection = calculateShadowProjection({
        shadowAngleRad: state.shadowAngleRad,
        shadowLength: state.shadowLength,
        shadowHeightScale: UNIT_SHADOW_HEIGHT_SCALE,
      });
    }
    const unitProjection = this.cachedUnitProjection;

    const villagers = this.scene.villagerSystem?.getAllVillagers();
    if (villagers) {
      for (const villager of villagers) {
        if (!villager) continue;
        const villagerLike = villager as { active?: boolean; hp?: number; getData?: (key: string) => unknown };
        if (villagerLike.active === false) continue;
        const villagerHp = typeof villagerLike.hp === 'number'
          ? villagerLike.hp
          : (typeof villagerLike.getData === 'function' ? villagerLike.getData('hp') : undefined);
        if (typeof villagerHp === 'number' && villagerHp <= 0) continue;
        const visual = villager.visual;
        if (!visual?.active || !visual.visible || visual.alpha <= 0.01) continue;
        if (!this.contains(layout, visual.x, visual.y)) continue;
        const sprite = visual.getData('villagerSprite') as Phaser.GameObjects.Image | undefined;
        const rootWidth = Phaser.Math.Clamp(Math.abs(sprite?.displayWidth ?? 28) * 0.13, 3, 7);
        this.stampUnitProjection(
          buffer,
          layout,
          visual.x,
          visual.y + 2,
          rootWidth,
          unitProjection,
          state.shadowAlpha * visual.alpha * UNIT_PROJECTED_ALPHA_SCALE,
        );
      }
    }

    const units = this.scene.units?.getChildren?.();
    if (units) {
      for (const unitObject of units) {
        const unit = unitObject as unknown as GameUnit;
        if (!unit || !unit.active) continue;
        const unitHp = typeof unit.getData === 'function' ? unit.getData('hp') : undefined;
        if (typeof unitHp === 'number' && unitHp <= 0) continue;

        const container = typeof unit.getData === 'function'
          ? (unit.getData('squadContainer') as Phaser.GameObjects.Container | undefined)
          : undefined;
        const soldierSprites = typeof unit.getData === 'function'
          ? (unit.getData('soldierSprites') as Phaser.GameObjects.Sprite[] | undefined)
          : undefined;
        if (soldierSprites?.length) {
          if (!container?.active || !container.visible || container.alpha <= 0.01) {
            continue;
          }
          for (const sprite of soldierSprites) {
            if (!sprite.active || !sprite.visible || sprite.alpha <= 0.01) continue;
            const worldX = container.x + sprite.x;
            const worldY = container.y + sprite.y + 2;
            if (!this.contains(layout, worldX, worldY)) continue;
            const rootWidth = Phaser.Math.Clamp(Math.abs(sprite.displayWidth) * 0.12, 3, 10);
            this.stampUnitProjection(
              buffer,
              layout,
              worldX,
              worldY,
              rootWidth,
              unitProjection,
              state.shadowAlpha * container.alpha * sprite.alpha * UNIT_PROJECTED_ALPHA_SCALE,
            );
          }
          continue;
        }

        const visual = unit.visual;
        if (!visual?.active || !visual.visible || visual.alpha <= 0.01) continue;
        if (!this.contains(layout, visual.x, visual.y)) continue;
        this.stampUnitProjection(
          buffer,
          layout,
          visual.x,
          visual.y + 2,
          4,
          unitProjection,
          state.shadowAlpha * visual.alpha * UNIT_PROJECTED_ALPHA_SCALE,
        );
      }
    }

    if (this.scene.ambientSystem) {
      if (!this.cachedAmbientProjection) {
        this.cachedAmbientProjection = calculateShadowProjection({
          shadowAngleRad: state.shadowAngleRad,
          shadowLength: state.shadowLength,
          shadowHeightScale: AMBIENT_CITIZEN_HEIGHT_SCALE,
        });
      }
      this.ambientShadowBuffer = buffer;
      this.ambientShadowLayout = layout;
      this.ambientShadowProjection = this.cachedAmbientProjection;
      this.ambientShadowAlphaScale = state.shadowAlpha * AMBIENT_CITIZEN_ALPHA_SCALE;
      this.scene.ambientSystem.forEachVisibleCitizen(this.boundStampAmbientCitizenShadow);
      this.ambientShadowBuffer = null;
      this.ambientShadowLayout = null;
      this.ambientShadowProjection = null;
      this.ambientShadowAlphaScale = 0;
    }
  }

  private stampUnitProjection(
    buffer: ShadowBuffer,
    layout: ShadowBufferLayout,
    rootX: number,
    rootY: number,
    rootWidth: number,
    projection: ReturnType<typeof calculateShadowProjection>,
    alpha: number,
  ): void {
    if (!Number.isFinite(projection.length) || projection.length <= 0 || !Number.isFinite(alpha) || alpha <= 0) return;

    const contactWidth = rootWidth * 2.4;
    this.stampContact(
      buffer,
      layout,
      rootX,
      rootY,
      contactWidth,
      Math.max(2.5, rootWidth * 0.72),
      Math.min(0.13, alpha * 0.46),
    );
    this.lastStampedUnitContacts++;

    const endX = rootX + projection.directionX * projection.length;
    const endY = rootY + projection.directionY * projection.length;
    const rootHalfWidth = rootWidth * 0.52;
    const endHalfWidth = rootWidth * 0.34;
    const rootPerpX = projection.perpendicularX * rootHalfWidth;
    const rootPerpY = projection.perpendicularY * rootHalfWidth;
    const endPerpX = projection.perpendicularX * endHalfWidth;
    const endPerpY = projection.perpendicularY * endHalfWidth;
    this.fillFlatGroundQuad(
      buffer,
      layout,
      rootX - rootPerpX,
      rootY - rootPerpY,
      rootX + rootPerpX,
      rootY + rootPerpY,
      endX + endPerpX,
      endY + endPerpY,
      endX - endPerpX,
      endY - endPerpY,
      alpha,
    );
    this.stampProjectedBlob(
      buffer,
      layout,
      endX - projection.directionX * rootWidth * 0.55,
      endY - projection.directionY * rootWidth * 0.55,
      rootWidth * 1.55,
      rootWidth * 2.15,
      projection.rotation,
      alpha * 0.42,
    );
    this.lastStampedUnitProjections++;
  }

  private stampBuildingProjection(
    buffer: ShadowBuffer,
    layout: ShadowBufferLayout,
    shadowBase: BuildingShadowBase,
    projection: ReturnType<typeof calculateShadowProjection>,
    alpha: number,
    endWidthScale: number,
  ): void {
    if (!Number.isFinite(projection.length) || projection.length <= 0 || !Number.isFinite(alpha) || alpha <= 0) return;

    const endCenterX = shadowBase.centerX + projection.directionX * projection.length;
    const endCenterY = shadowBase.centerY + projection.directionY * projection.length;
    const edgeDx = shadowBase.startB.x - shadowBase.startA.x;
    const edgeDy = shadowBase.startB.y - shadowBase.startA.y;
    const endHalfDx = edgeDx * 0.5 * endWidthScale;
    const endHalfDy = edgeDy * 0.5 * endWidthScale;
    const endAX = endCenterX - endHalfDx;
    const endAY = endCenterY - endHalfDy;
    const endBX = endCenterX + endHalfDx;
    const endBY = endCenterY + endHalfDy;
    const penumbraSpread = Math.max(2, shadowBase.contactHeight * 0.65);
    const softEndHalfDx = endHalfDx * 1.16;
    const softEndHalfDy = endHalfDy * 1.16;

    for (let side = -1; side <= 1; side += 2) {
      const rootOffsetX = projection.perpendicularX * penumbraSpread * side * 0.18;
      const rootOffsetY = projection.perpendicularY * penumbraSpread * side * 0.18;
      const endOffsetX = projection.perpendicularX * penumbraSpread * side;
      const endOffsetY = projection.perpendicularY * penumbraSpread * side;
      this.fillFlatGroundQuad(
        buffer,
        layout,
        shadowBase.startA.x + rootOffsetX,
        shadowBase.startA.y + rootOffsetY,
        shadowBase.startB.x + rootOffsetX,
        shadowBase.startB.y + rootOffsetY,
        endCenterX + softEndHalfDx + endOffsetX,
        endCenterY + softEndHalfDy + endOffsetY,
        endCenterX - softEndHalfDx + endOffsetX,
        endCenterY - softEndHalfDy + endOffsetY,
        alpha * 0.08,
      );
    }

    this.stampProjectedBlob(
      buffer,
      layout,
      endCenterX - projection.directionX * shadowBase.contactHeight,
      endCenterY - projection.directionY * shadowBase.contactHeight,
      Math.max(shadowBase.contactWidth, Math.hypot(endHalfDx, endHalfDy) * 2) * 1.08,
      Math.max(shadowBase.contactHeight * 2.4, projection.length * 0.14),
      projection.rotation,
      alpha * 0.18,
    );

    this.fillGradientGroundQuad(
      buffer,
      layout,
      shadowBase.startA.x,
      shadowBase.startA.y,
      shadowBase.startB.x,
      shadowBase.startB.y,
      endBX,
      endBY,
      endAX,
      endAY,
      shadowBase.centerX,
      shadowBase.centerY,
      endCenterX,
      endCenterY,
      alpha,
    );
  }

  private fillFlatGroundQuad(
    buffer: ShadowBuffer,
    layout: ShadowBufferLayout,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    x3: number,
    y3: number,
    alpha: number,
  ): void {
    if (!Number.isFinite(alpha) || alpha <= 0) return;

    const ctx = buffer.texture.context;
    const scale = layout.pixelsPerWorld;
    const left = layout.left;
    const top = layout.top;
    const fillAlpha = Phaser.Math.Clamp(alpha * 0.88, 0, 0.65);

    ctx.globalAlpha = fillAlpha;
    ctx.fillStyle = SHADOW_SOLID_FILL;
    ctx.beginPath();
    ctx.moveTo((x0 - left) * scale, (y0 - top) * scale);
    ctx.lineTo((x1 - left) * scale, (y1 - top) * scale);
    ctx.lineTo((x2 - left) * scale, (y2 - top) * scale);
    ctx.lineTo((x3 - left) * scale, (y3 - top) * scale);
    ctx.closePath();
    ctx.fill();
  }

  private fillGradientGroundQuad(
    buffer: ShadowBuffer,
    layout: ShadowBufferLayout,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    x3: number,
    y3: number,
    gradStartX: number,
    gradStartY: number,
    gradEndX: number,
    gradEndY: number,
    alpha: number,
  ): void {
    if (!Number.isFinite(alpha) || alpha <= 0) return;

    const ctx = buffer.texture.context;
    const scale = layout.pixelsPerWorld;
    const left = layout.left;
    const top = layout.top;
    const startX = (gradStartX - left) * scale;
    const startY = (gradStartY - top) * scale;
    const endX = (gradEndX - left) * scale;
    const endY = (gradEndY - top) * scale;
    const rootAlpha = Phaser.Math.Clamp(alpha * 1.45, 0, 0.72);
    const dx = endX - startX;
    const dy = endY - startY;
    const gradientLength2 = dx * dx + dy * dy;

    ctx.globalAlpha = rootAlpha;

    if (gradientLength2 > 0.001) {
      const gradient = ctx.createLinearGradient(startX, startY, endX, endY);
      gradient.addColorStop(0, SHADOW_GRAD_STOP_0);
      gradient.addColorStop(0.55, SHADOW_GRAD_STOP_MID);
      gradient.addColorStop(1, SHADOW_GRAD_STOP_END);
      ctx.fillStyle = gradient;
    } else {
      ctx.fillStyle = SHADOW_SOLID_FILL;
    }

    ctx.beginPath();
    ctx.moveTo((x0 - left) * scale, (y0 - top) * scale);
    ctx.lineTo((x1 - left) * scale, (y1 - top) * scale);
    ctx.lineTo((x2 - left) * scale, (y2 - top) * scale);
    ctx.lineTo((x3 - left) * scale, (y3 - top) * scale);
    ctx.closePath();
    ctx.fill();
  }

  private getContactShadowSource(): HTMLImageElement | HTMLCanvasElement | null {
    if (this.contactShadowSource) return this.contactShadowSource;
    if (!this.scene.textures.exists(CONTACT_SHADOW_KEY)) return null;
    this.contactShadowSource = this.scene.textures
      .get(CONTACT_SHADOW_KEY)
      .getSourceImage() as HTMLImageElement | HTMLCanvasElement;
    return this.contactShadowSource;
  }

  private stampContact(
    buffer: ShadowBuffer,
    layout: ShadowBufferLayout,
    worldX: number,
    worldY: number,
    width: number,
    height: number,
    alpha: number,
  ): void {
    if (!Number.isFinite(alpha) || alpha <= 0) return;
    const source = this.getContactShadowSource();
    if (!source) return;

    const ctx = buffer.texture.context;
    const scale = layout.pixelsPerWorld;
    const drawW = width * scale;
    const drawH = height * scale;
    const cx = (worldX - layout.left) * scale;
    const cy = (worldY - layout.top) * scale;

    ctx.globalAlpha = alpha;
    ctx.drawImage(source, cx - drawW * 0.5, cy - drawH * 0.5, drawW, drawH);
  }

  private stampProjectedBlob(
    buffer: ShadowBuffer,
    layout: ShadowBufferLayout,
    worldX: number,
    worldY: number,
    width: number,
    height: number,
    rotation: number,
    alpha: number,
  ): void {
    if (!Number.isFinite(alpha) || alpha <= 0) return;
    const source = this.getContactShadowSource();
    if (!source) return;

    const ctx = buffer.texture.context;
    const scale = layout.pixelsPerWorld;
    const drawW = width * scale;
    const drawH = height * scale;
    const cx = (worldX - layout.left) * scale;
    const cy = (worldY - layout.top) * scale;
    if (rotation !== this.lastBlobRotation) {
      this.lastBlobRotation = rotation;
      this.lastBlobCos = Math.cos(rotation);
      this.lastBlobSin = Math.sin(rotation);
    }
    const cos = this.lastBlobCos;
    const sin = this.lastBlobSin;

    ctx.globalAlpha = alpha;
    ctx.setTransform(cos, sin, -sin, cos, cx, cy);
    ctx.drawImage(source, -drawW * 0.5, -drawH * 0.5, drawW, drawH);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  private contains(layout: ShadowBufferLayout, x: number, y: number): boolean {
    return x >= layout.left && x <= layout.right && y >= layout.top && y <= layout.bottom;
  }

  private publishSnapshots(): void {
    this.scene.data.set('dayNightState', this.getState());
    this.scene.data.set('dayNightDiagnostics', this.getDiagnostics());
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.scene.events.off(Phaser.Scenes.Events.SHUTDOWN, this.destroy, this);
    this.shadowBuffers[0].image.destroy();
    this.shadowBuffers[1].image.destroy();
    this.ambientOverlay.destroy();
    this.contactShadowSource = null;
    this.ambientShadowBuffer = null;
    this.ambientShadowLayout = null;
    this.ambientShadowProjection = null;
    this.ambientShadowAlphaScale = 0;
    this.cachedTreeProjection = null;
    this.cachedUnitProjection = null;
    this.cachedAmbientProjection = null;
    this.lastProjectionAngleRad = Number.NaN;
    this.lastProjectionLength = Number.NaN;
    this.lastBlobRotation = Number.NaN;
    this.hasRenderedShadows = false;
    this.crossfadeStartedAt = Number.NEGATIVE_INFINITY;
    this.lastCrossfadeProgress = Number.NaN;
    this.visualsVisible = false;
    this.shadowEmitterProfiles.clear();
    this.shadowEmitterProfilesByConfig.clear();
    this.buildingProjectionCache.clear();

    for (const textureKey of this.generatedTextureKeys) {
      if (this.scene.textures.exists(textureKey)) this.scene.textures.remove(textureKey);
    }
    this.generatedTextureKeys.length = 0;

    if (this.scene.data.get('dayNightSystem') === this) {
      this.scene.data.remove('dayNightSystem');
      this.scene.data.remove('dayNightState');
      this.scene.data.remove('dayNightDiagnostics');
    }
  }
}
