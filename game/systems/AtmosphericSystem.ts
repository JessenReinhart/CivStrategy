import Phaser from 'phaser';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { BuildingDef, BuildingType, Season } from '../../types';
import { toIsoElevInto, type Point2D } from '../utils/iso';
import {
    MAX_SEASONAL_MOTES,
    resolveDiurnalHearthCadenceInto,
    resolveProsperityHearthProfile,
    resolveSeasonalMoteProfile,
    tintHearthSmokeColor,
    type MutableHearthCadence,
    type SeasonalMoteMode,
} from '../runtime/SeasonalAtmosphereModel';
import {
    applyCalibratedColorGrade,
    BLOOM_BLUR_STRENGTH,
    BLOOM_COLOR,
    BLOOM_STEPS,
    resolveBloomParametersInto,
    TILT_SHIFT_NEUTRAL_CONTRAST,
    VIGNETTE_CONFIG,
    type PostFXQualityPreset,
    type ResolvedBloomParameters,
} from '../runtime/PostFXCalibrationModel';

const TILT_SHIFT_CONTRAST = TILT_SHIFT_NEUTRAL_CONTRAST;
const TILT_SHIFT_MAX_BLUR = 2.0;
const TILT_SHIFT_EPSILON = 0.0001;

const MAX_HEARTH_PUFFS = 48;
const MAX_DAMAGE_SMOKE_PUFFS = 24;
const MAX_EMBER_SPARKS = 24;
const HEARTH_MIN_ZOOM = 0.45;
const HEARTH_VIEW_PAD = 96;
const HEARTH_DAMAGE_THRESHOLD = 0.5;
const CRITICAL_FIRE_HP_RATIO = 0.28;
const DAMAGE_SMOKE_INTERVAL_MS = 160;
const EMBER_SPARK_INTERVAL_MS = 140;
const HEARTH_MAX_DELTA_MS = 250;

interface HearthSmokeProfile {
    offsetX: number;
    offsetY: number;
    baseAlpha: number;
    scaleStart: number;
    scaleEnd: number;
    riseSpeed: number;
    tint: number;
}

interface HearthSmokePuff {
    sprite: Phaser.GameObjects.Sprite;
    active: boolean;
    age: number;
    lifespan: number;
    baseAlpha: number;
    scaleStart: number;
    scaleEnd: number;
    riseSpeed: number;
    rotation: number;
}

interface HearthCandidate {
    isoX: number;
    isoY: number;
    depth: number;
    profile: HearthSmokeProfile;
}

interface DamageSmokeCandidate {
    isoX: number;
    isoY: number;
    depth: number;
    offsetY: number;
    critical: boolean;
}

interface EmberSpark {
    sprite: Phaser.GameObjects.Sprite;
    active: boolean;
    age: number;
    lifespan: number;
    riseSpeed: number;
    driftX: number;
    baseAlpha: number;
    scaleStart: number;
}

interface SeasonalMote {
    sprite: Phaser.GameObjects.Sprite;
    active: boolean;
    age: number;
    lifespan: number;
    fallSpeed: number;
    driftSpeed: number;
    swayAmplitude: number;
    swayFrequency: number;
    phase: number;
    baseAlpha: number;
    scaleX: number;
    scaleY: number;
    rotation: number;
    spinSpeed: number;
    pulseSpeed: number;
}

const HEARTH_SMOKE_PROFILES: Readonly<Partial<Record<BuildingType, Readonly<HearthSmokeProfile>>>> = Object.freeze({
    [BuildingType.HOUSE]: {
        offsetX: 8,
        offsetY: -32,
        baseAlpha: 0.34,
        scaleStart: 0.35,
        scaleEnd: 1.05,
        riseSpeed: 18,
        tint: 0xe6e2dc,
    },
    [BuildingType.TOWN_CENTER]: {
        offsetX: 14,
        offsetY: -54,
        baseAlpha: 0.40,
        scaleStart: 0.45,
        scaleEnd: 1.35,
        riseSpeed: 21,
        tint: 0xe2ddd4,
    },
    [BuildingType.LUMBER_CAMP]: {
        offsetX: -10,
        offsetY: -28,
        baseAlpha: 0.32,
        scaleStart: 0.38,
        scaleEnd: 1.15,
        riseSpeed: 19,
        tint: 0xd9d4cc,
    },
    [BuildingType.HUNTERS_LODGE]: {
        offsetX: 8,
        offsetY: -28,
        baseAlpha: 0.30,
        scaleStart: 0.32,
        scaleEnd: 0.98,
        riseSpeed: 17,
        tint: 0xe5dfd6,
    },
    [BuildingType.BARRACKS]: {
        offsetX: -12,
        offsetY: -40,
        baseAlpha: 0.38,
        scaleStart: 0.42,
        scaleEnd: 1.25,
        riseSpeed: 20,
        tint: 0xcfcac2,
    },
    [BuildingType.CASTLE]: {
        offsetX: 16,
        offsetY: -60,
        baseAlpha: 0.42,
        scaleStart: 0.48,
        scaleEnd: 1.45,
        riseSpeed: 22,
        tint: 0xd6d2cc,
    },
    [BuildingType.BONFIRE]: {
        offsetX: 0,
        offsetY: -22,
        baseAlpha: 0.46,
        scaleStart: 0.40,
        scaleEnd: 1.30,
        riseSpeed: 24,
        tint: 0xf0dfca,
    },
    [BuildingType.MARKET]: {
        offsetX: -6,
        offsetY: -34,
        baseAlpha: 0.28,
        scaleStart: 0.34,
        scaleEnd: 1.05,
        riseSpeed: 17,
        tint: 0xeae4da,
    },
    [BuildingType.TAVERN]: {
        offsetX: 10,
        offsetY: -36,
        baseAlpha: 0.36,
        scaleStart: 0.38,
        scaleEnd: 1.15,
        riseSpeed: 19,
        tint: 0xe8dfd3,
    },
    [BuildingType.BATHHOUSE]: {
        offsetX: 0,
        offsetY: -34,
        baseAlpha: 0.32,
        scaleStart: 0.42,
        scaleEnd: 1.28,
        riseSpeed: 15,
        tint: 0xedf4fa,
    },
    [BuildingType.AMPHITHEATER]: {
        offsetX: 0,
        offsetY: -44,
        baseAlpha: 0.30,
        scaleStart: 0.40,
        scaleEnd: 1.20,
        riseSpeed: 18,
        tint: 0xe5ddd2,
    },
});
for (const profile of Object.values(HEARTH_SMOKE_PROFILES)) {
    if (profile) Object.freeze(profile);
}

function getHearthSmokeProfile(type: BuildingType): Readonly<HearthSmokeProfile> | undefined {
    return Object.prototype.hasOwnProperty.call(HEARTH_SMOKE_PROFILES, type)
        ? HEARTH_SMOKE_PROFILES[type]
        : undefined;
}

export class AtmosphericSystem {
    private readonly context: GameContext<MainScene>;
    public clouds: Phaser.GameObjects.Sprite[] = [];

    private bloomEffect: Phaser.FX.Bloom | null = null;
    private colorGradeEffect: Phaser.FX.ColorMatrix | null = null;
    private tiltShiftEffect: Phaser.FX.Bokeh | null = null;
    private tiltShiftController: Phaser.FX.Controller | null = null;
    private tiltShiftEnabled: boolean = false;
    private userTiltShiftBlur: number = 1.0;
    // Last zoom/blur values written into the bokeh uniforms — per-frame writes are gated on these.
    private lastTiltShiftZoom: number | null = null;
    private lastTiltShiftUserBlur: number = Number.NaN;
    
    private vignetteEffect: Phaser.FX.Vignette | null = null;
    private cloudTextureKey = 'cloud-puff';
    private cloudCount = 0;

    // Pooled Living City hearth & workshop chimney smoke
    private readonly hearthSmokeTextureKey = 'hearth-smoke-puff';
    private hearthSmokePool: HearthSmokePuff[] = [];
    private activeHearthSmokeCount = 0;
    private hearthCandidateScratch: HearthCandidate[] = [];
    private hearthCandidateCount = 0;
    private hearthEmitAccumulator: number = 0;
    private hearthEmitIndex: number = 0;
    // Pooled battlefield damage smoke & rising ember sparks for raided buildings
    private readonly emberSparkTextureKey = 'raid-ember-spark';
    private damageSmokePool: HearthSmokePuff[] = [];
    private activeDamageSmokeCount = 0;
    private emberSparkPool: EmberSpark[] = [];
    private activeEmberSparkCount = 0;
    private damageCandidateScratch: DamageSmokeCandidate[] = [];
    private damageCandidateCount = 0;
    private damageSmokeEmitAccumulator: number = 0;
    private emberEmitAccumulator: number = 0;
    private damageSmokeEmitIndex: number = 0;
    private emberEmitIndex: number = 0;
    private buildingCandidatesCollectedThisFrame = false;
    private currentSeason: Season = Season.SPRING;
    // Pooled Living City seasonal ambient weather motes (blossoms, pollen, fireflies, leaves, snow)
    private readonly seasonalMoteTextureKey = 'seasonal-weather-mote';
    private seasonalMotePool: SeasonalMote[] = [];
    private activeSeasonalMoteCount = 0;
    private seasonalMoteEmitAccumulator: number = 0;
    private currentSeasonalMoteMode: SeasonalMoteMode = 'blossom';

    // Store user's desired bloom multiplier so adaptive logic doesn't overwrite it
    private userBloomMultiplier: number = 1.0;
    private qualityPreset: PostFXQualityPreset = 'high';
    // PostFX enabled/disabled toggle (user performance setting)
    private postFXEnabled: boolean = true;
    // Seasonal cloud speed multiplier (1.0 = default)
    private cloudSpeedMult: number = 1.0;
    // Seasonal terrain tint overlay
    private seasonalTint: Phaser.GameObjects.Graphics | null = null;
    private seasonalTintTarget = { color: 0x000000, alpha: 0 };
    private seasonalTintCurrent = { color: 0x000000, alpha: 0 };
    // Track whether seasonal tint needs redraw to avoid full-screen Graphics clear/fill every frame
    private seasonalTintDirty: boolean = true;
    // Reusable scratch structures to eliminate 60Hz per-frame allocations
    private readonly bloomScratch: ResolvedBloomParameters = {
        active: false,
        strength: 0,
        blurStrength: BLOOM_BLUR_STRENGTH,
        offsetX: 0,
        offsetY: 0,
    };
    private readonly hearthCadenceScratch: MutableHearthCadence = {
        intervalMs: 270,
        alphaMult: 1.0,
    };
    private readonly isoScratch: Point2D = { x: 0, y: 0 };
    private destroyed = false;

    constructor(ctx: GameContext<MainScene> | MainScene) {
        this.context = normalizeGameContext(ctx);
        this.createCloudTexture();
        this.createHearthSmokeTexture();
        this.createEmberSparkTexture();
        this.createSeasonalMoteTexture();
        this.createClouds();
        this.setupBloom();
        this.createSeasonalTint();
    }
    // Scalar camera-track values used for seasonal tint redraw comparisons (R33:
    // avoids allocating/cloning a Phaser.Geom.Rectangle every frame).
    private prevViewX = Number.NaN;
    private prevViewY = Number.NaN;
    private prevViewW = Number.NaN;
    private prevViewH = Number.NaN;
    private seasonalTintHasDraw = false;

    private createSeasonalTint() {
        this.seasonalTint = this.context.scene.add.graphics();
        this.seasonalTint.setDepth(8930);
        this.context.scene.worldLayer?.add(this.seasonalTint);
        this.context.events.once(Phaser.Scenes.Events.SHUTDOWN, this.destroy, this);
    }
    private createCloudTexture() {
        if (!this.context.scene?.textures?.createCanvas || this.context.scene.textures.exists?.(this.cloudTextureKey)) return;
        const size = 128;
        const canvas = this.context.scene.textures.createCanvas(this.cloudTextureKey, size, size);
        if (!canvas) return;

        const ctx = canvas.context ?? canvas.getContext?.();
        if (!ctx) return;

        // Keep cloud shade broad and feathered. The sprite is stretched along
        // the solar axis at runtime, so this gradient must not read as a dark
        // circular spotlight when viewed from above.
        const grd = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
        grd.addColorStop(0, 'rgba(0, 0, 0, 0.55)');
        grd.addColorStop(0.35, 'rgba(0, 0, 0, 0.24)');
        grd.addColorStop(1, 'rgba(0, 0, 0, 0)');

        ctx.fillStyle = grd;
        ctx.fillRect(0, 0, size, size);

        canvas.refresh();
    }

    private createHearthSmokeTexture() {
        if (!this.context.scene?.textures?.createCanvas || this.context.scene.textures.exists?.(this.hearthSmokeTextureKey)) return;
        const size = 32;
        const canvas = this.context.scene.textures.createCanvas(this.hearthSmokeTextureKey, size, size);
        if (!canvas) return;

        const ctx = canvas.context ?? canvas.getContext?.();
        if (!ctx) return;
        const grd = ctx.createRadialGradient(size / 2, size / 2, 1, size / 2, size / 2, size / 2);
        grd.addColorStop(0, 'rgba(255, 250, 242, 0.85)');
        grd.addColorStop(0.45, 'rgba(232, 226, 218, 0.42)');
        grd.addColorStop(1, 'rgba(220, 216, 210, 0)');

        ctx.fillStyle = grd;
        ctx.fillRect(0, 0, size, size);

        canvas.refresh();
    }

    private createEmberSparkTexture() {
        if (!this.context.scene?.textures?.createCanvas || this.context.scene.textures.exists?.(this.emberSparkTextureKey)) return;
        const size = 12;
        const canvas = this.context.scene.textures.createCanvas(this.emberSparkTextureKey, size, size);
        if (!canvas) return;

        const ctx = canvas.context ?? canvas.getContext?.();
        if (!ctx) return;
        const grd = ctx.createRadialGradient(size / 2, size / 2, 0.5, size / 2, size / 2, size / 2);
        grd.addColorStop(0, 'rgba(255, 245, 200, 1)');
        grd.addColorStop(0.45, 'rgba(255, 148, 42, 0.85)');
        grd.addColorStop(1, 'rgba(255, 72, 16, 0)');

        ctx.fillStyle = grd;
        ctx.fillRect(0, 0, size, size);

        canvas.refresh();
    }

    private createSeasonalMoteTexture() {
        if (!this.context.scene?.textures?.createCanvas || this.context.scene.textures.exists?.(this.seasonalMoteTextureKey)) return;
        const size = 12;
        const canvas = this.context.scene.textures.createCanvas(this.seasonalMoteTextureKey, size, size);
        if (!canvas) return;

        const ctx = canvas.context ?? canvas.getContext?.();
        if (!ctx) return;
        const grd = ctx.createRadialGradient(size / 2, size / 2, 0.5, size / 2, size / 2, size / 2);
        grd.addColorStop(0, 'rgba(255, 255, 255, 0.96)');
        grd.addColorStop(0.55, 'rgba(255, 255, 255, 0.58)');
        grd.addColorStop(1, 'rgba(255, 255, 255, 0)');

        ctx.fillStyle = grd;
        ctx.fillRect(0, 0, size, size);

        canvas.refresh();
    }

    private createClouds() {
        // Clear old if any
        this.clouds.forEach(c => c.destroy());
        this.clouds = [];

        const bounds = this.getSpawnBounds();

        for (let i = 0; i < this.cloudCount; i++) {
            const x = Phaser.Math.Between(bounds.left, bounds.right);
            const y = Phaser.Math.Between(bounds.top, bounds.bottom);

            const cloud = this.context.scene.add.sprite(x, y, this.cloudTextureKey);
            if (this.context.scene.worldLayer) this.context.scene.worldLayer.add(cloud);
            cloud.setDepth(15000 + i); // Stagger depth slightly so they layer
            cloud.setAlpha(Phaser.Math.FloatBetween(0.008, 0.018));
            cloud.setScale(
                Phaser.Math.FloatBetween(7.0, 12.0),
                Phaser.Math.FloatBetween(2.2, 3.8),
            );

            // Similar headings make them read as distant wisps instead of a
            // field of unrelated round stains.
            cloud.setRotation(Phaser.Math.FloatBetween(-0.65, -0.35));

            this.clouds.push(cloud);
        }
    }

    private getSpawnBounds() {
        // We want clouds to cover a large area around the camera
        // Since the map can be large, we'll just spawn them around the map "working area"
        // or relative to the initial camera view.
        // For now, let's cover a reasonable 4096x4096 area (MapSize.LARGE)
        return {
            left: -1000,
            right: 5000,
            top: -1000,
            bottom: 5000
        };
    }

    private resolveCameraZoom(): number {
        const rawZoom = this.context.scene.cameras?.main?.zoom;
        return typeof rawZoom === 'number' && Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1.0;
    }

    private applyBloomNow(timeMs?: number): void {
        if (!this.bloomEffect) return;
        const zoom = this.resolveCameraZoom();
        const params = resolveBloomParametersInto(
            this.userBloomMultiplier,
            zoom,
            timeMs,
            this.qualityPreset,
            this.bloomScratch,
        );
        this.bloomEffect.active = params.active;
        this.bloomEffect.blurStrength = params.blurStrength;
        this.bloomEffect.offsetX = params.offsetX;
        this.bloomEffect.offsetY = params.offsetY;
        this.bloomEffect.strength = params.strength;
    }

    private setupBloom() {
      const target = this.context.scene.worldLayer ? this.context.scene.worldLayer.postFX : this.context.scene.cameras?.main?.postFX;
      if (!target) return;
      if (!this.bloomEffect) {
        const zoom = this.resolveCameraZoom();
        const initialBloom = resolveBloomParametersInto(
          this.userBloomMultiplier,
          zoom,
          undefined,
          this.qualityPreset,
          this.bloomScratch,
        );

        this.bloomEffect = target.addBloom(
          BLOOM_COLOR,
          initialBloom.offsetX || 1.25,
          initialBloom.offsetY || 1.25,
          BLOOM_BLUR_STRENGTH,
          initialBloom.strength,
          BLOOM_STEPS,
        );
        if (this.bloomEffect) {
          this.bloomEffect.active = initialBloom.active;
        }
      }
      if (!this.vignetteEffect) {
        this.vignetteEffect = target.addVignette(
          VIGNETTE_CONFIG.x,
          VIGNETTE_CONFIG.y,
          VIGNETTE_CONFIG.radius,
          VIGNETTE_CONFIG.strength,
        );
      }
      if (!this.colorGradeEffect) {
        this.colorGradeEffect = target.addColorMatrix();
        applyCalibratedColorGrade(this.colorGradeEffect);
      }
    }

    public setBloomIntensity(intensity: number) {
        if (this.destroyed) return;
        // Store user preference as a multiplier (range 0.0 to 3.0) and apply immediately
        this.userBloomMultiplier = Math.max(0, Number.isFinite(intensity) ? intensity : 1.0);
        if (this.postFXEnabled) {
            this.applyBloomNow();
        }
    }

    public setTiltShiftEnabled(enabled: boolean): void {
        if (this.destroyed) return;
        this.tiltShiftEnabled = enabled;
        if (!this.postFXEnabled) return;

        try {
            if (enabled) {
                if (!this.tiltShiftEffect) {
                    const target = this.context.scene.cameras?.main?.postFX;
                    if (target && typeof target.addTiltShift === 'function') {
                        this.tiltShiftEffect = target.addTiltShift(0.5, 1, TILT_SHIFT_CONTRAST, 1, 1, 1);
                        this.tiltShiftController = target as unknown as Phaser.FX.Controller;
                        this.lastTiltShiftZoom = null;
                        this.lastTiltShiftUserBlur = Number.NaN;
                        if (this.context.scene.cameras?.main) {
                            this.updateTiltShift(this.context.scene.cameras.main, true);
                        }
                    }
                }
            } else {
                if (this.tiltShiftEffect) {
                    const target = this.tiltShiftController ?? this.context.scene.cameras?.main?.postFX;
                    (target as unknown as { remove: (controller: Phaser.FX.Controller) => void }).remove(this.tiltShiftEffect as unknown as Phaser.FX.Controller);
                    this.tiltShiftEffect.destroy();
                    this.tiltShiftEffect = null;
                    this.tiltShiftController = null;
                    this.lastTiltShiftZoom = null;
                    this.lastTiltShiftUserBlur = Number.NaN;
                }
            }
        } catch (err) {
            console.warn('[AtmosphericSystem] Tilt-shift toggle error:', err);
        }
    }

    public setTiltShiftBlur(blur: number): void {
        if (this.destroyed) return;
        this.userTiltShiftBlur = Math.max(0, Number.isFinite(blur) ? blur : 1.0);
        const cam = this.context.scene.cameras?.main;
        if (this.tiltShiftEffect && cam) {
            this.updateTiltShift(cam);
        }
    }

    public isTiltShiftEnabled(): boolean {
        return this.tiltShiftEnabled;
    }

    public getTiltShiftBlur(): number {
        return this.userTiltShiftBlur;
    }

    public getActiveHearthSmokeCount(): number {
        return this.activeHearthSmokeCount;
    }

    public getHearthSmokePoolSize(): number {
        return this.hearthSmokePool.length;
    }

    public getActiveDamageSmokeCount(): number {
        return this.activeDamageSmokeCount;
    }

    public getDamageSmokePoolSize(): number {
        return this.damageSmokePool.length;
    }

    public getActiveEmberSparkCount(): number {
        return this.activeEmberSparkCount;
    }

    public getEmberSparkPoolSize(): number {
        return this.emberSparkPool.length;
    }

    public getActiveSeasonalMoteCount(): number {
        return this.activeSeasonalMoteCount;
    }

    public getSeasonalMotePoolSize(): number {
        return this.seasonalMotePool.length;
    }

    public getCurrentSeasonalMoteMode(): SeasonalMoteMode {
        return this.currentSeasonalMoteMode;
    }

    /** Toggle PostFX (bloom/vignette) — full-screen GPU passes that dominate frame cost on iGPU. */
    public setPostFXEnabled(enabled: boolean): void {
        if (this.destroyed) return;
        this.postFXEnabled = enabled;
        if (!enabled) {
            const target = this.context.scene?.worldLayer
                ? this.context.scene.worldLayer.postFX
                : this.context.scene?.cameras?.main?.postFX;
            if (this.bloomEffect) {
                target?.remove?.(this.bloomEffect);
                this.bloomEffect.destroy?.();
                this.bloomEffect = null;
            }
            if (this.vignetteEffect) {
                target?.remove?.(this.vignetteEffect);
                this.vignetteEffect.destroy?.();
                this.vignetteEffect = null;
            }
            if (this.tiltShiftEffect) {
                const tiltTarget = this.tiltShiftController ?? this.context.scene?.cameras?.main?.postFX ?? target;
                (tiltTarget as unknown as { remove?: (controller: Phaser.FX.Controller) => void } | undefined)
                    ?.remove?.(this.tiltShiftEffect as unknown as Phaser.FX.Controller);
                this.tiltShiftEffect.destroy?.();
                this.tiltShiftEffect = null;
                this.tiltShiftController = null;
                this.lastTiltShiftZoom = null;
                this.lastTiltShiftUserBlur = Number.NaN;
            }
            if (this.colorGradeEffect) {
                // Phaser's runtime ColorMatrix is an FX controller, but its
                // declaration omits that inheritance from the remove() input.
                target?.remove?.(this.colorGradeEffect as unknown as Phaser.FX.Controller);
                (this.colorGradeEffect as unknown as Phaser.FX.Controller).destroy?.();
                this.colorGradeEffect = null;
            }
            // Hide clouds & hearth smoke when PostFX disabled to save CPU/fillrate
            this.clouds.forEach(c => c.setVisible(false));
            this.hideAllHearthSmoke();
            this.hideAllDamageAtmosphere();
            this.hideAllSeasonalMotes();
        } else {
            if (!this.bloomEffect || !this.vignetteEffect || !this.colorGradeEffect) {
                this.setupBloom();
            }
            if (this.tiltShiftEnabled && !this.tiltShiftEffect) {
                try {
                    const target = this.context.scene.cameras?.main?.postFX;
                    if (target && typeof target.addTiltShift === 'function') {
                        this.tiltShiftEffect = target.addTiltShift(0.5, 1, TILT_SHIFT_CONTRAST, 1, 1, 1);
                        this.tiltShiftController = target as unknown as Phaser.FX.Controller;
                        this.lastTiltShiftZoom = null;
                        this.lastTiltShiftUserBlur = Number.NaN;
                        if (this.context.scene.cameras?.main) {
                            this.updateTiltShift(this.context.scene.cameras.main, true);
                        }
                    }
                } catch (err) {
                    console.warn('[AtmosphericSystem] Tilt-shift restore error:', err);
                }
            }
            // Show clouds when PostFX re-enabled
            this.clouds.forEach(c => c.setVisible(true));
            // Mark tint dirty to ensure it redraws
            this.seasonalTintDirty = true;
        }
    }

    /**
     * R15: Tiered PostFX presets.
     * LOW drops TiltShift and halves bloom strength to save iGPU fillrate.
     */
    public setQualityPreset(preset: 'low' | 'medium' | 'high'): void {
        if (this.destroyed) return;
        if (preset !== 'low' && preset !== 'medium' && preset !== 'high') return;
        this.qualityPreset = preset;
        if (preset === 'low') {
            this.setTiltShiftEnabled(false);
        } else if (preset === 'medium') {
            this.setTiltShiftEnabled(false);
        } else {
            this.setTiltShiftEnabled(true);
        }
        if (this.postFXEnabled) {
            this.applyBloomNow();
        }
    }

    private updateTiltShift(cam: Phaser.Cameras.Scene2D.Camera, force: boolean = false): void {
        if (!this.tiltShiftEffect || !Number.isFinite(cam.zoom) || cam.zoom <= 0) return;
        const zoom = Phaser.Math.Clamp(cam.zoom, 0.3, 2.5);
        
        if (!force &&
            this.lastTiltShiftZoom !== null &&
            Math.abs(zoom - this.lastTiltShiftZoom) < TILT_SHIFT_EPSILON &&
            Math.abs(this.userTiltShiftBlur - this.lastTiltShiftUserBlur) < TILT_SHIFT_EPSILON) {
            return;
        }

        this.lastTiltShiftZoom = zoom;
        this.lastTiltShiftUserBlur = this.userTiltShiftBlur;

        // Tilt-shift blur and focus radius scale with zoom
        const blurFactor = (1 / zoom) * this.userTiltShiftBlur;
        this.tiltShiftEffect.blurX = Phaser.Math.Clamp(blurFactor * 1.2, 0, TILT_SHIFT_MAX_BLUR);
        this.tiltShiftEffect.blurY = Phaser.Math.Clamp(blurFactor * 1.2, 0, TILT_SHIFT_MAX_BLUR);
        this.tiltShiftEffect.radius = Phaser.Math.Clamp(0.35 * zoom, 0.1, 1.5);
    }

    public update(time: number, delta: number) {
        if (this.destroyed || !Number.isFinite(time) || !Number.isFinite(delta) || delta < 0) return;
        const cam = this.context.scene.cameras?.main;
        if (!cam) return;
        const viewRect = cam.worldView;
        if (!viewRect) return;

        // Track camera position for seasonal tint redraw using scalars (R33)
        const viewX = viewRect.x;
        const viewY = viewRect.y;
        const viewW = viewRect.width;
        const viewH = viewRect.height;
        if (!Number.isFinite(viewX) || !Number.isFinite(viewY) || !Number.isFinite(viewW) || !Number.isFinite(viewH)) {
            return;
        }
        const cameraMoved =
            this.prevViewX !== viewX ||
            this.prevViewY !== viewY ||
            this.prevViewW !== viewW ||
            this.prevViewH !== viewH;
        if (cameraMoved) {
            this.seasonalTintDirty = true;
        }
        this.prevViewX = viewX;
        this.prevViewY = viewY;
        this.prevViewW = viewW;
        this.prevViewH = viewH;

        // Calibrated bloom update — disables controller at 0% so LinearBlend never halves white level
        if (this.postFXEnabled && this.bloomEffect) {
            const params = resolveBloomParametersInto(
                this.userBloomMultiplier,
                this.resolveCameraZoom(),
                time,
                this.qualityPreset,
                this.bloomScratch,
            );
            const wasInactive = !this.bloomEffect.active;
            this.bloomEffect.active = params.active;
            if (params.active) {
                this.bloomEffect.blurStrength = params.blurStrength;
                this.bloomEffect.offsetX = params.offsetX;
                this.bloomEffect.offsetY = params.offsetY;
                // Snap when re-enabling from 0% so the frame never briefly dips through low LinearBlend strength
                this.bloomEffect.strength = (wasInactive || this.bloomEffect.strength <= 0.01)
                    ? params.strength
                    : Phaser.Math.Linear(this.bloomEffect.strength, params.strength, 0.15);
            } else {
                this.bloomEffect.strength = 0;
            }
        }

        if (this.postFXEnabled && this.tiltShiftEnabled && this.tiltShiftEffect) {
            this.updateTiltShift(cam);
        }

        // Smoothly interpolate seasonal tint, only redraw when changed
        if (this.seasonalTint) {
            const t = 0.03; // ~30 frames to settle
            const prevAlpha = this.seasonalTintCurrent.alpha;
            this.seasonalTintCurrent.alpha = Phaser.Math.Linear(this.seasonalTintCurrent.alpha, this.seasonalTintTarget.alpha, t);
            this.seasonalTintCurrent.color = this.seasonalTintTarget.color;

            // Only clear/fill when alpha is changing (settling), camera moved, or marked dirty.
            // At 5000 units, skipping the per-frame clear/fill saves ~0.5ms on iGPU.
            const alphaChanged = Math.abs(this.seasonalTintCurrent.alpha - prevAlpha) > 0.001;
            if (this.seasonalTintDirty || alphaChanged) {
                if (this.seasonalTintCurrent.alpha > 0.005) {
                    this.seasonalTint.clear();
                    this.seasonalTint.fillStyle(this.seasonalTintCurrent.color, this.seasonalTintCurrent.alpha);
                    this.seasonalTint.fillRect(viewX - 100, viewY - 100, viewW + 200, viewH + 200);
                    this.seasonalTintHasDraw = true;
                } else if (this.seasonalTintHasDraw) {
                    this.seasonalTint.clear();
                    this.seasonalTintHasDraw = false;
                }
                // Mark clean once settled and camera stable
                if (!alphaChanged && !cameraMoved) {
                    this.seasonalTintDirty = false;
                }
            }
        }

        // --- Cloud & Hearth Chimney Smoke Logic (skipped when postFX disabled — no overhead) ---
        if (this.postFXEnabled) {
            if (this.clouds.length > 0) {
                // Expand wrap bounds well beyond the camera view to avoid popping
                const pad = 500;
                const left = viewX - pad;
                const right = viewX + viewW + pad;
                const top = viewY - pad;
                const bottom = viewY + viewH + pad;
                const cloudDelta = Math.min(delta, HEARTH_MAX_DELTA_MS);
                const speed = 2 * this.cloudSpeedMult * (cloudDelta / 16.6);

                for (let i = 0; i < this.clouds.length; i++) {
                    const cloud = this.clouds[i];
                    cloud.x += speed * (cloud.scaleX * 0.5);
                    if (cloud.x > right) {
                        cloud.x = left;
                        cloud.y = Phaser.Math.Between(top, bottom);
                    }
                    if (cloud.y > bottom) {
                        cloud.y = top;
                    } else if (cloud.y < top) {
                        cloud.y = bottom;
                    }
                }
            }

            const suppressWorldParticles =
                !Number.isFinite(cam.zoom)
                || cam.zoom < HEARTH_MIN_ZOOM
                || Boolean((this.context.scene as { stressTestConfig?: unknown } | undefined)?.stressTestConfig);
            if (suppressWorldParticles) {
                this.hideAllHearthSmoke();
                this.hideAllDamageAtmosphere();
                this.hideAllSeasonalMotes();
                return;
            }

            const clampedDelta = Math.min(Math.max(delta, 0), HEARTH_MAX_DELTA_MS);
            const dtSec = clampedDelta / 1000;
            this.buildingCandidatesCollectedThisFrame = false;
            const currentHour = this.getCurrentHour();
            this.updateHearthSmoke(time, clampedDelta, dtSec, viewX, viewY, viewW, viewH, currentHour);
            this.updateDamageAtmosphere(time, clampedDelta, dtSec, viewX, viewY, viewW, viewH);
            this.updateSeasonalMotes(time, clampedDelta, dtSec, viewX, viewY, viewW, viewH, currentHour);
        }
    }

    private getCurrentHour(): number | undefined {
        return this.context.systems?.getDayNightSystem?.()?.getState?.().hour;
    }

    private getSettlementHappiness(): number | undefined {
        const sceneHappiness = (this.context.scene as { happiness?: number } | undefined)?.happiness;
        if (typeof sceneHappiness === 'number' && Number.isFinite(sceneHappiness)) {
            return sceneHappiness;
        }
        return this.context.state?.getSnapshot?.().happiness;
    }

    private getUnderAttackDistrictCount(): number {
        const livingScene = this.context.scene as unknown as {
            emergentDistrictSystem?: { getDistricts?: () => readonly { status?: string }[] };
            systems?: { emergentDistrictSystem?: { getDistricts?: () => readonly { status?: string }[] } };
        } | undefined;
        const districts =
            this.context.systems?.getEmergentDistrictSystem?.()?.getDistricts?.()
            ?? livingScene?.emergentDistrictSystem?.getDistricts?.()
            ?? livingScene?.systems?.emergentDistrictSystem?.getDistricts?.();
        if (!districts || districts.length === 0) return 0;
        let count = 0;
        for (let i = 0; i < districts.length; i++) {
            if (districts[i]?.status === 'under_attack') count++;
        }
        return count;
    }

    private updateHearthSmoke(
        time: number,
        clampedDelta: number,
        dtSec: number,
        viewX: number,
        viewY: number,
        viewW: number,
        viewH: number,
        currentHour: number | undefined,
    ): void {

        // 1. Advance active pooled puffs
        if (this.activeHearthSmokeCount > 0) {
            for (let i = 0; i < this.hearthSmokePool.length; i++) {
                const puff = this.hearthSmokePool[i];
                if (!puff.active) continue;

                puff.age += clampedDelta;
                if (puff.age >= puff.lifespan) {
                    puff.active = false;
                    this.activeHearthSmokeCount--;
                    puff.sprite.setVisible(false);
                    continue;
                }

                const progress = puff.age / puff.lifespan;
                const sway = this.getWindSway(puff.sprite.x, puff.sprite.y, time);
                puff.sprite.y -= puff.riseSpeed * dtSec;
                puff.sprite.x += (12 * this.cloudSpeedMult + sway * 90) * dtSec;

                const fadeIn = Math.min(1, progress / 0.18);
                const fadeOut = Math.max(0, 1 - Math.max(0, progress - 0.25) / 0.75);
                puff.sprite.setAlpha(puff.baseAlpha * fadeIn * fadeOut);

                const scale = Phaser.Math.Linear(puff.scaleStart, puff.scaleEnd, progress);
                puff.sprite.setScale(scale, scale * 0.85);
                puff.sprite.setRotation(puff.rotation + sway * 1.5);
            }
        }

        // 2. Throttled emission from healthy in-view hearth/workshop buildings
        const happiness = this.getSettlementHappiness();
        const cadence = resolveDiurnalHearthCadenceInto(
            this.currentSeason,
            currentHour,
            happiness,
            this.getUnderAttackDistrictCount(),
            this.hearthCadenceScratch,
        );
        const intervalMs = cadence.intervalMs;
        const alphaMult = cadence.alphaMult;
        this.hearthEmitAccumulator += clampedDelta;
        if (this.hearthEmitAccumulator < intervalMs) return;

        this.hearthEmitAccumulator = Math.min(this.hearthEmitAccumulator - intervalMs, intervalMs);
        this.ensureBuildingCandidatesCollected(viewX, viewY, viewW, viewH);
        const candidateCount = this.hearthCandidateCount;
        if (candidateCount === 0) return;

        const candidate = this.hearthCandidateScratch[this.hearthEmitIndex % candidateCount];
        this.hearthEmitIndex = (this.hearthEmitIndex + 1) % candidateCount;

        const puff = this.acquireHearthSmokePuff();
        if (!puff) return;

        const jitterX = Phaser.Math.FloatBetween(-3, 3);
        const jitterY = Phaser.Math.FloatBetween(-2, 2);
        const spawnX = candidate.isoX + candidate.profile.offsetX + jitterX;
        const spawnY = candidate.isoY + candidate.profile.offsetY + jitterY;

        const prosperity = resolveProsperityHearthProfile(happiness);
        const smokeTint = tintHearthSmokeColor(candidate.profile.tint, currentHour, happiness);

        puff.active = true;
        this.activeHearthSmokeCount++;
        puff.age = 0;
        puff.lifespan = Phaser.Math.FloatBetween(2200, 3200);
        puff.baseAlpha = Phaser.Math.Clamp(candidate.profile.baseAlpha * alphaMult, 0.08, 0.65);
        puff.scaleStart = candidate.profile.scaleStart * prosperity.scaleMult;
        puff.scaleEnd = candidate.profile.scaleEnd * prosperity.scaleMult;
        puff.riseSpeed = candidate.profile.riseSpeed * Phaser.Math.FloatBetween(0.9, 1.12);
        puff.rotation = Phaser.Math.FloatBetween(-0.4, 0.4);

        puff.sprite.x = spawnX;
        puff.sprite.y = spawnY;
        puff.sprite.setDepth(candidate.depth + 2);
        puff.sprite.setAlpha(0.01);
        puff.sprite.setScale(puff.scaleStart, puff.scaleStart * 0.85);
        puff.sprite.setRotation(puff.rotation);
        puff.sprite.setTint?.(smokeTint);
        puff.sprite.setVisible(true);
    }

    private ensureBuildingCandidatesCollected(
        viewX: number,
        viewY: number,
        viewW: number,
        viewH: number,
    ): void {
        if (this.buildingCandidatesCollectedThisFrame) return;
        this.buildingCandidatesCollectedThisFrame = true;
        this.hearthCandidateCount = 0;
        this.damageCandidateCount = 0;

        const buildings = this.context.entities?.getBuildings?.()?.getChildren?.();
        if (!buildings || buildings.length === 0) return;

        const terrain = this.context.systems?.getTerrainSystem?.();
        const minX = viewX - HEARTH_VIEW_PAD;
        const maxX = viewX + viewW + HEARTH_VIEW_PAD;
        const minY = viewY - HEARTH_VIEW_PAD;
        const maxY = viewY + viewH + HEARTH_VIEW_PAD;

        for (let i = 0; i < buildings.length; i++) {
            const b = buildings[i] as Phaser.GameObjects.Image | undefined;
            if (!b || b.active === false) continue;
            if (b.getData?.('_dead') === true) continue;
            if (b.getData?.('constructionComplete') === false) continue;

            const def = b.getData?.('def') as BuildingDef | undefined;
            if (!def?.type) continue;

            const rawMaxHp = (b.getData?.('maxHp') as number | undefined) ?? def.maxHp ?? 100;
            const maxHp = Number.isFinite(rawMaxHp) ? rawMaxHp : 100;
            const rawHp = (b.getData?.('hp') as number | undefined) ?? maxHp;
            const hp = Number.isFinite(rawHp) ? rawHp : maxHp;
            if (hp <= 0) continue;
            const isDamaged = maxHp > 0 && hp / maxHp <= HEARTH_DAMAGE_THRESHOLD;
            const hearthProfile = getHearthSmokeProfile(def.type);
            if (isDamaged) {
                if (def.type === BuildingType.SMALL_PARK) continue;
            } else if (!hearthProfile) {
                continue;
            }

            const visual = b.getData?.('visual') as { x?: number; y?: number; depth?: number; visible?: boolean } | undefined;
            if (visual && visual.visible === false) continue;

            let isoX: number;
            let isoY: number;
            let depth: number;
            if (visual && typeof visual.x === 'number' && typeof visual.y === 'number') {
                if (!Number.isFinite(visual.x) || !Number.isFinite(visual.y)) continue;
                isoX = visual.x;
                isoY = visual.y;
                depth = typeof visual.depth === 'number' && Number.isFinite(visual.depth) ? visual.depth : isoY + 80;
            } else {
                if (typeof b.x !== 'number' || typeof b.y !== 'number' || !Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;
                const rawIsoX = b.x - b.y;
                if (rawIsoX < minX || rawIsoX > maxX) continue;
                const rawHeight = terrain?.getHeightAt?.(b.x, b.y) ?? 0;
                toIsoElevInto(this.isoScratch, b.x, b.y, Number.isFinite(rawHeight) ? rawHeight : 0);
                isoX = this.isoScratch.x;
                isoY = this.isoScratch.y;
                depth = isoY + 80;
            }

            if (!Number.isFinite(isoX) || !Number.isFinite(isoY) || isoX < minX || isoX > maxX || isoY < minY || isoY > maxY) continue;

            if (isDamaged) {
                const idx = this.damageCandidateCount++;
                const offsetY = hearthProfile ? hearthProfile.offsetY + 6 : -24;
                const critical = hp / maxHp <= CRITICAL_FIRE_HP_RATIO;
                const existing = this.damageCandidateScratch[idx];
                if (existing) {
                    existing.isoX = isoX;
                    existing.isoY = isoY;
                    existing.depth = depth;
                    existing.offsetY = offsetY;
                    existing.critical = critical;
                } else {
                    this.damageCandidateScratch.push({ isoX, isoY, depth, offsetY, critical });
                }
            } else if (hearthProfile) {
                const idx = this.hearthCandidateCount++;
                const existing = this.hearthCandidateScratch[idx];
                if (existing) {
                    existing.isoX = isoX;
                    existing.isoY = isoY;
                    existing.depth = depth;
                    existing.profile = hearthProfile;
                } else {
                    this.hearthCandidateScratch.push({ isoX, isoY, depth, profile: hearthProfile });
                }
            }
        }
    }

    private acquireHearthSmokePuff(): HearthSmokePuff | null {
        for (let i = 0; i < this.hearthSmokePool.length; i++) {
            if (!this.hearthSmokePool[i].active) {
                return this.hearthSmokePool[i];
            }
        }
        if (this.hearthSmokePool.length >= MAX_HEARTH_PUFFS) {
            return null;
        }
        const sprite = this.context.scene.add.sprite(0, 0, this.hearthSmokeTextureKey);
        this.context.scene.worldLayer?.add(sprite);
        sprite.setVisible(false);
        const puff: HearthSmokePuff = {
            sprite,
            active: false,
            age: 0,
            lifespan: 2600,
            baseAlpha: 0.34,
            scaleStart: 0.35,
            scaleEnd: 1.05,
            riseSpeed: 18,
            rotation: 0,
        };
        this.hearthSmokePool.push(puff);
        return puff;
    }

    private hideAllHearthSmoke(): void {
        if (this.activeHearthSmokeCount === 0) return;
        for (let i = 0; i < this.hearthSmokePool.length; i++) {
            const puff = this.hearthSmokePool[i];
            if (puff.active) {
                puff.active = false;
                puff.sprite.setVisible(false);
            }
        }
        this.activeHearthSmokeCount = 0;
    }

    private destroyHearthSmokePool(): void {
        for (let i = 0; i < this.hearthSmokePool.length; i++) {
            this.hearthSmokePool[i].sprite?.destroy?.();
        }
        this.hearthSmokePool = [];
        this.activeHearthSmokeCount = 0;
        this.hearthCandidateScratch.length = 0;
        this.hearthCandidateCount = 0;
    }

    private updateDamageAtmosphere(
        time: number,
        clampedDelta: number,
        dtSec: number,
        viewX: number,
        viewY: number,
        viewW: number,
        viewH: number,
    ): void {

        // 1. Advance active dark battle-damage smoke puffs
        if (this.activeDamageSmokeCount > 0) {
            for (let i = 0; i < this.damageSmokePool.length; i++) {
                const puff = this.damageSmokePool[i];
                if (!puff.active) continue;

                puff.age += clampedDelta;
                if (puff.age >= puff.lifespan) {
                    puff.active = false;
                    this.activeDamageSmokeCount--;
                    puff.sprite.setVisible(false);
                    continue;
                }

                const progress = puff.age / puff.lifespan;
                const sway = this.getWindSway(puff.sprite.x, puff.sprite.y, time);
                puff.sprite.y -= puff.riseSpeed * dtSec;
                puff.sprite.x += (14 * this.cloudSpeedMult + sway * 95) * dtSec;

                const fadeIn = Math.min(1, progress / 0.14);
                const fadeOut = Math.max(0, 1 - Math.max(0, progress - 0.30) / 0.70);
                puff.sprite.setAlpha(puff.baseAlpha * fadeIn * fadeOut);

                const scale = Phaser.Math.Linear(puff.scaleStart, puff.scaleEnd, progress);
                puff.sprite.setScale(scale, scale * 0.88);
                puff.sprite.setRotation(puff.rotation + sway * 1.8);
            }
        }

        // 2. Advance active rising ember sparks
        if (this.activeEmberSparkCount > 0) {
            for (let i = 0; i < this.emberSparkPool.length; i++) {
                const spark = this.emberSparkPool[i];
                if (!spark.active) continue;

                spark.age += clampedDelta;
                if (spark.age >= spark.lifespan) {
                    spark.active = false;
                    this.activeEmberSparkCount--;
                    spark.sprite.setVisible(false);
                    continue;
                }

                const progress = spark.age / spark.lifespan;
                const sway = this.getWindSway(spark.sprite.x, spark.sprite.y, time);
                spark.sprite.y -= spark.riseSpeed * dtSec;
                spark.sprite.x += (spark.driftX + sway * 130) * dtSec;

                const flicker = 0.75 + 0.25 * Math.sin(time * 0.03 + i * 2.1);
                const fadeOut = Math.max(0, 1 - progress * progress);
                spark.sprite.setAlpha(spark.baseAlpha * fadeOut * flicker);
                const scale = Math.max(0.2, spark.scaleStart * (1 - progress * 0.55));
                spark.sprite.setScale(scale, scale);
            }
        }

        this.damageSmokeEmitAccumulator += clampedDelta;
        this.emberEmitAccumulator += clampedDelta;
        const shouldEmitSmoke = this.damageSmokeEmitAccumulator >= DAMAGE_SMOKE_INTERVAL_MS;
        const shouldEmitEmber = this.emberEmitAccumulator >= EMBER_SPARK_INTERVAL_MS;
        if (!shouldEmitSmoke && !shouldEmitEmber) return;

        this.ensureBuildingCandidatesCollected(viewX, viewY, viewW, viewH);
        const candidateCount = this.damageCandidateCount;
        if (candidateCount === 0) {
            if (shouldEmitSmoke) this.damageSmokeEmitAccumulator = 0;
            if (shouldEmitEmber) this.emberEmitAccumulator = 0;
            return;
        }

        if (shouldEmitSmoke) {
            this.damageSmokeEmitAccumulator = Math.min(
                this.damageSmokeEmitAccumulator - DAMAGE_SMOKE_INTERVAL_MS,
                DAMAGE_SMOKE_INTERVAL_MS,
            );
            const candidate = this.damageCandidateScratch[this.damageSmokeEmitIndex % candidateCount];
            this.damageSmokeEmitIndex = (this.damageSmokeEmitIndex + 1) % candidateCount;

            const puff = this.acquireDamageSmokePuff();
            if (puff) {
                const jitterX = Phaser.Math.FloatBetween(-10, 10);
                const jitterY = Phaser.Math.FloatBetween(-4, 4);
                puff.active = true;
                this.activeDamageSmokeCount++;
                puff.age = 0;
                puff.lifespan = candidate.critical
                    ? Phaser.Math.FloatBetween(2400, 3400)
                    : Phaser.Math.FloatBetween(2000, 2900);
                puff.baseAlpha = candidate.critical ? 0.58 : 0.46;
                puff.scaleStart = candidate.critical ? 0.55 : 0.46;
                puff.scaleEnd = candidate.critical ? 1.75 : 1.42;
                puff.riseSpeed = (candidate.critical ? 28 : 23) * Phaser.Math.FloatBetween(0.9, 1.12);
                puff.rotation = Phaser.Math.FloatBetween(-0.5, 0.5);

                puff.sprite.x = candidate.isoX + jitterX;
                puff.sprite.y = candidate.isoY + candidate.offsetY + jitterY;
                puff.sprite.setDepth(candidate.depth + 3);
                puff.sprite.setAlpha(0.01);
                puff.sprite.setScale(puff.scaleStart, puff.scaleStart * 0.88);
                puff.sprite.setRotation(puff.rotation);
                puff.sprite.setTint?.(candidate.critical ? 0x24201e : 0x3a3634);
                puff.sprite.setVisible(true);
            }
        }

        if (shouldEmitEmber) {
            this.emberEmitAccumulator = Math.min(
                this.emberEmitAccumulator - EMBER_SPARK_INTERVAL_MS,
                EMBER_SPARK_INTERVAL_MS,
            );
            let criticalCandidate: DamageSmokeCandidate | null = null;
            for (let step = 0; step < candidateCount; step++) {
                const idx = (this.emberEmitIndex + step) % candidateCount;
                if (this.damageCandidateScratch[idx].critical) {
                    criticalCandidate = this.damageCandidateScratch[idx];
                    this.emberEmitIndex = (idx + 1) % candidateCount;
                    break;
                }
            }
            if (criticalCandidate) {
                const spark = this.acquireEmberSpark();
                if (spark) {
                    const jitterX = Phaser.Math.FloatBetween(-14, 14);
                    const jitterY = Phaser.Math.FloatBetween(-4, 6);
                    spark.active = true;
                    this.activeEmberSparkCount++;
                    spark.age = 0;
                    spark.lifespan = Phaser.Math.FloatBetween(750, 1250);
                    spark.riseSpeed = Phaser.Math.FloatBetween(34, 48);
                    spark.driftX = Phaser.Math.FloatBetween(-8, 18) * this.cloudSpeedMult;
                    spark.baseAlpha = Phaser.Math.FloatBetween(0.82, 1.0);
                    spark.scaleStart = Phaser.Math.FloatBetween(0.45, 0.85);

                    spark.sprite.x = criticalCandidate.isoX + jitterX;
                    spark.sprite.y = criticalCandidate.isoY + criticalCandidate.offsetY + jitterY;
                    spark.sprite.setDepth(criticalCandidate.depth + 4);
                    spark.sprite.setAlpha(spark.baseAlpha);
                    spark.sprite.setScale(spark.scaleStart, spark.scaleStart);
                    spark.sprite.setTint?.(Math.random() < 0.5 ? 0xff8c2b : 0xffc857);
                    spark.sprite.setVisible(true);
                }
            }
        }
    }

    private acquireDamageSmokePuff(): HearthSmokePuff | null {
        for (let i = 0; i < this.damageSmokePool.length; i++) {
            if (!this.damageSmokePool[i].active) {
                return this.damageSmokePool[i];
            }
        }
        if (this.damageSmokePool.length >= MAX_DAMAGE_SMOKE_PUFFS) {
            return null;
        }
        const sprite = this.context.scene.add.sprite(0, 0, this.hearthSmokeTextureKey);
        this.context.scene.worldLayer?.add(sprite);
        sprite.setVisible(false);
        const puff: HearthSmokePuff = {
            sprite,
            active: false,
            age: 0,
            lifespan: 2600,
            baseAlpha: 0.46,
            scaleStart: 0.46,
            scaleEnd: 1.42,
            riseSpeed: 23,
            rotation: 0,
        };
        this.damageSmokePool.push(puff);
        return puff;
    }

    private acquireEmberSpark(): EmberSpark | null {
        for (let i = 0; i < this.emberSparkPool.length; i++) {
            if (!this.emberSparkPool[i].active) {
                return this.emberSparkPool[i];
            }
        }
        if (this.emberSparkPool.length >= MAX_EMBER_SPARKS) {
            return null;
        }
        const sprite = this.context.scene.add.sprite(0, 0, this.emberSparkTextureKey);
        this.context.scene.worldLayer?.add(sprite);
        sprite.setBlendMode?.(Phaser.BlendModes?.ADD ?? 1);
        sprite.setVisible(false);
        const spark: EmberSpark = {
            sprite,
            active: false,
            age: 0,
            lifespan: 950,
            riseSpeed: 40,
            driftX: 8,
            baseAlpha: 0.9,
            scaleStart: 0.65,
        };
        this.emberSparkPool.push(spark);
        return spark;
    }

    private hideAllDamageAtmosphere(): void {
        if (this.activeDamageSmokeCount > 0) {
            for (let i = 0; i < this.damageSmokePool.length; i++) {
                const puff = this.damageSmokePool[i];
                if (puff.active) {
                    puff.active = false;
                    puff.sprite.setVisible(false);
                }
            }
            this.activeDamageSmokeCount = 0;
        }
        if (this.activeEmberSparkCount > 0) {
            for (let i = 0; i < this.emberSparkPool.length; i++) {
                const spark = this.emberSparkPool[i];
                if (spark.active) {
                    spark.active = false;
                    spark.sprite.setVisible(false);
                }
            }
            this.activeEmberSparkCount = 0;
        }
    }

    private destroyDamageAtmospherePools(): void {
        for (let i = 0; i < this.damageSmokePool.length; i++) {
            this.damageSmokePool[i].sprite?.destroy?.();
        }
        this.damageSmokePool = [];
        this.activeDamageSmokeCount = 0;
        for (let i = 0; i < this.emberSparkPool.length; i++) {
            this.emberSparkPool[i].sprite?.destroy?.();
        }
        this.emberSparkPool = [];
        this.activeEmberSparkCount = 0;
        this.damageCandidateScratch.length = 0;
        this.damageCandidateCount = 0;
    }

    private updateSeasonalMotes(
        time: number,
        clampedDelta: number,
        dtSec: number,
        viewX: number,
        viewY: number,
        viewW: number,
        viewH: number,
        currentHour: number | undefined,
    ): void {
        const profile = resolveSeasonalMoteProfile(this.currentSeason, currentHour);
        this.currentSeasonalMoteMode = profile.mode;

        if (this.activeSeasonalMoteCount > 0) {
            const margin = 80;
            const minX = viewX - margin;
            const maxX = viewX + viewW + margin;
            const minY = viewY - margin;
            const maxY = viewY + viewH + margin;

            for (let i = 0; i < this.seasonalMotePool.length; i++) {
                const mote = this.seasonalMotePool[i];
                if (!mote.active) continue;

                mote.age += clampedDelta;
                if (mote.age >= mote.lifespan) {
                    mote.active = false;
                    this.activeSeasonalMoteCount--;
                    mote.sprite.setVisible(false);
                    continue;
                }

                const sway = Math.sin(time * mote.swayFrequency + mote.phase) * mote.swayAmplitude;
                mote.sprite.x += (mote.driftSpeed * this.cloudSpeedMult + sway) * dtSec;
                mote.sprite.y += mote.fallSpeed * dtSec;

                if (
                    !Number.isFinite(mote.sprite.x)
                    || !Number.isFinite(mote.sprite.y)
                    || mote.sprite.x < minX
                    || mote.sprite.x > maxX
                    || mote.sprite.y < minY
                    || mote.sprite.y > maxY
                ) {
                    mote.active = false;
                    this.activeSeasonalMoteCount--;
                    mote.sprite.setVisible(false);
                    continue;
                }

                const progress = mote.age / mote.lifespan;
                const fadeIn = Math.min(1, progress / 0.16);
                const fadeOut = Math.max(0, 1 - Math.max(0, progress - 0.72) / 0.28);
                const pulse = mote.pulseSpeed > 0
                    ? 0.55 + 0.45 * Math.sin(time * mote.pulseSpeed + mote.phase)
                    : 1;
                mote.sprite.setAlpha(mote.baseAlpha * fadeIn * fadeOut * pulse);
                if (mote.spinSpeed !== 0) {
                    mote.rotation += mote.spinSpeed * dtSec;
                    mote.sprite.setRotation(mote.rotation);
                }
            }
        }

        this.seasonalMoteEmitAccumulator += clampedDelta;
        if (this.seasonalMoteEmitAccumulator < profile.emitIntervalMs) return;

        this.seasonalMoteEmitAccumulator = Math.min(
            this.seasonalMoteEmitAccumulator - profile.emitIntervalMs,
            profile.emitIntervalMs,
        );
        if (this.activeSeasonalMoteCount >= profile.maxActive || viewW <= 0 || viewH <= 0) return;

        const mote = this.acquireSeasonalMote();
        if (!mote) return;

        const isFalling = profile.fallSpeedMax > 10;
        const spawnX = viewX + Phaser.Math.FloatBetween(-24, viewW + 24);
        const spawnY = isFalling
            ? viewY + Phaser.Math.FloatBetween(-24, viewH * 0.45)
            : viewY + Phaser.Math.FloatBetween(0, viewH);
        const scaleX = Phaser.Math.FloatBetween(profile.scaleXMin, profile.scaleXMax);
        const scaleY = scaleX * profile.scaleYRatio;
        const tint = profile.tints[Math.floor(Math.random() * profile.tints.length)] ?? 0xffffff;

        mote.active = true;
        this.activeSeasonalMoteCount++;
        mote.age = 0;
        mote.lifespan = Phaser.Math.FloatBetween(profile.lifespanMinMs, profile.lifespanMaxMs);
        mote.fallSpeed = Phaser.Math.FloatBetween(profile.fallSpeedMin, profile.fallSpeedMax);
        mote.driftSpeed = Phaser.Math.FloatBetween(profile.driftSpeedMin, profile.driftSpeedMax);
        mote.swayAmplitude = profile.swayAmplitude;
        mote.swayFrequency = profile.swayFrequency;
        mote.phase = Phaser.Math.FloatBetween(0, Math.PI * 2);
        mote.baseAlpha = Phaser.Math.FloatBetween(profile.baseAlphaMin, profile.baseAlphaMax);
        mote.scaleX = scaleX;
        mote.scaleY = scaleY;
        mote.rotation = Phaser.Math.FloatBetween(-Math.PI, Math.PI);
        mote.spinSpeed = profile.scaleYRatio < 1 ? Phaser.Math.FloatBetween(-1.6, 1.6) : 0;
        mote.pulseSpeed = profile.pulseSpeed;

        mote.sprite.x = spawnX;
        mote.sprite.y = spawnY;
        mote.sprite.setDepth(8925);
        mote.sprite.setAlpha(0.01);
        mote.sprite.setScale(scaleX, scaleY);
        mote.sprite.setRotation(mote.rotation);
        mote.sprite.setTint?.(tint);
        const blendMode = profile.additive
            ? (Phaser.BlendModes?.ADD ?? 1)
            : (Phaser.BlendModes?.NORMAL ?? 0);
        mote.sprite.setBlendMode?.(blendMode);
        mote.sprite.setVisible(true);
    }

    private acquireSeasonalMote(): SeasonalMote | null {
        for (let i = 0; i < this.seasonalMotePool.length; i++) {
            if (!this.seasonalMotePool[i].active) {
                return this.seasonalMotePool[i];
            }
        }
        if (this.seasonalMotePool.length >= MAX_SEASONAL_MOTES) {
            return null;
        }
        const sprite = this.context.scene.add.sprite(0, 0, this.seasonalMoteTextureKey);
        this.context.scene.worldLayer?.add(sprite);
        sprite.setVisible(false);
        const mote: SeasonalMote = {
            sprite,
            active: false,
            age: 0,
            lifespan: 4500,
            fallSpeed: 16,
            driftSpeed: 12,
            swayAmplitude: 14,
            swayFrequency: 0.002,
            phase: 0,
            baseAlpha: 0.5,
            scaleX: 0.6,
            scaleY: 0.6,
            rotation: 0,
            spinSpeed: 0,
            pulseSpeed: 0,
        };
        this.seasonalMotePool.push(mote);
        return mote;
    }

    private hideAllSeasonalMotes(): void {
        if (this.activeSeasonalMoteCount === 0) return;
        for (let i = 0; i < this.seasonalMotePool.length; i++) {
            const mote = this.seasonalMotePool[i];
            if (mote.active) {
                mote.active = false;
                mote.sprite.setVisible(false);
            }
        }
        this.activeSeasonalMoteCount = 0;
    }

    private destroySeasonalMotePool(): void {
        for (let i = 0; i < this.seasonalMotePool.length; i++) {
            this.seasonalMotePool[i].sprite?.destroy?.();
        }
        this.seasonalMotePool = [];
        this.activeSeasonalMoteCount = 0;
    }

    public applySeasonalTint(season: Season): void {
        if (this.destroyed) return;
        switch (season) {
            case Season.SPRING:
                this.seasonalTintTarget.color = 0x88CC88;
                this.seasonalTintTarget.alpha = 0.04;
                this.cloudSpeedMult = 0.9;
                break;
            case Season.SUMMER:
                this.seasonalTintTarget.color = 0xFFDD88;
                this.seasonalTintTarget.alpha = 0.03;
                this.cloudSpeedMult = 0.7;
                break;
            case Season.AUTUMN:
                this.seasonalTintTarget.color = 0xCC8833;
                this.seasonalTintTarget.alpha = 0.08;
                this.cloudSpeedMult = 1.3;
                break;
            case Season.WINTER:
                this.seasonalTintTarget.color = 0x8899CC;
                this.seasonalTintTarget.alpha = 0.10;
                this.cloudSpeedMult = 1.6;
                break;
            default:
                return;
        }
        this.currentSeason = season;
        // Mark tint dirty so it redraws with new target on next update
        this.seasonalTintDirty = true;
    }

    public getSeasonalWindMultiplier(): number {
        return this.cloudSpeedMult;
    }

    public getWindSway(x: number, y: number, time: number): number {
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(time)) return 0;
        // Use Perlin-like noise (sine combination) for wind
        // Low frequency base sway
        const base = Math.sin(time * 0.0005 + x * 0.002 + y * 0.002);

        // High frequency gusts (more variation), modulated by seasonal wind speed
        const gust = Math.sin(time * 0.002 * this.cloudSpeedMult + x * 0.01 + y * 0.01) * (0.3 * this.cloudSpeedMult);

        // Combine and scale with seasonal wind envelope (1.0 at default cloudSpeedMult = 1.0)
        // Return a rotation value in radians (small amplitude)
        return (base + gust) * 0.05 * (0.7 + 0.3 * this.cloudSpeedMult); // +/- 0.05 - 0.08 radians (approx 3-5 degrees)
    }

    /**
     * R16: Teardown of this system's Phaser camera post-FX pipeline and timers.
     * Safe to call after scene shutdown; no-ops when already torn down.
     */
    public destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.context.events?.off?.(Phaser.Scenes.Events.SHUTDOWN, this.destroy, this);

        const worldTarget = this.context.scene?.worldLayer
            ? this.context.scene.worldLayer.postFX
            : this.context.scene?.cameras?.main?.postFX;
        if (worldTarget) {
            if (this.bloomEffect) {
                worldTarget.remove(this.bloomEffect);
                this.bloomEffect.destroy?.();
            }
            if (this.vignetteEffect) {
                worldTarget.remove(this.vignetteEffect);
                this.vignetteEffect.destroy?.();
            }
            if (this.colorGradeEffect) {
                worldTarget.remove(this.colorGradeEffect as unknown as Phaser.FX.Controller);
                (this.colorGradeEffect as unknown as Phaser.FX.Controller).destroy?.();
            }
        }
        if (this.tiltShiftEffect) {
            const tiltTarget = this.tiltShiftController ?? this.context.scene?.cameras?.main?.postFX ?? worldTarget;
            (tiltTarget as unknown as { remove?: (controller: Phaser.FX.Controller) => void } | undefined)
                ?.remove?.(this.tiltShiftEffect as unknown as Phaser.FX.Controller);
            this.tiltShiftEffect.destroy?.();
        }
        this.bloomEffect = null;
        this.vignetteEffect = null;
        this.tiltShiftEffect = null;
        this.tiltShiftController = null;
        this.colorGradeEffect = null;
        this.seasonalTint?.destroy?.();
        this.seasonalTint = null;
        for (let i = 0; i < this.clouds.length; i++) {
            this.clouds[i]?.destroy?.();
        }
        this.clouds = [];
        this.destroyHearthSmokePool();
        this.destroyDamageAtmospherePools();
        this.destroySeasonalMotePool();
        this.prevViewX = Number.NaN;
        this.prevViewY = Number.NaN;
        this.prevViewW = Number.NaN;
        this.prevViewH = Number.NaN;
        this.lastTiltShiftZoom = null;
        this.lastTiltShiftUserBlur = Number.NaN;
        this.seasonalTintDirty = false;
        this.seasonalTintHasDraw = false;
        this.hearthEmitAccumulator = 0;
        this.damageSmokeEmitAccumulator = 0;
        this.emberEmitAccumulator = 0;
        this.seasonalMoteEmitAccumulator = 0;
        this.buildingCandidatesCollectedThisFrame = false;
    }
}
