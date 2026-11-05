import Phaser from 'phaser';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { Season } from '../../types';

const TILT_SHIFT_CONTRAST = 1.0;
const TILT_SHIFT_MAX_BLUR = 2.0;
const TILT_SHIFT_EPSILON = 0.0001;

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

    // Store user's desired bloom multiplier so adaptive logic doesn't overwrite it
    private userBloomMultiplier: number = 1.0;
    // PostFX enabled/disabled toggle (user performance setting)
    private postFXEnabled: boolean = true;
    // Seasonal cloud speed multiplier (1.0 = default)
    private cloudSpeedMult: number = 1.0;
    // Seasonal terrain tint overlay
    private seasonalTint!: Phaser.GameObjects.Graphics;
    private seasonalTintTarget = { color: 0x000000, alpha: 0 };
    private seasonalTintCurrent = { color: 0x000000, alpha: 0 };
    // Track whether seasonal tint needs redraw to avoid full-screen Graphics clear/fill every frame
    private seasonalTintDirty: boolean = true;

    constructor(ctx: GameContext<MainScene> | MainScene) {
        this.context = normalizeGameContext(ctx);
        this.createCloudTexture();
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

    private createSeasonalTint() {
        this.seasonalTint = this.context.scene.add.graphics();
        this.seasonalTint.setDepth(8930);
        this.context.scene.worldLayer?.add(this.seasonalTint);
        this.context.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
            this.seasonalTint?.destroy();
        });
    }
    private createCloudTexture() {
        const size = 128;
        const canvas = this.context.scene.textures.createCanvas(this.cloudTextureKey, size, size);
        if (!canvas) return;

        const ctx = canvas.context;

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

    private setupBloom() {
      // Low bloom + no tiltShift — both grey midtones / kill contrast.
      // Color punch lives in ground/terrain/water, not PostFX.
      const target = this.context.scene.worldLayer ? this.context.scene.worldLayer.postFX : this.context.scene.cameras.main.postFX;

      this.bloomEffect = target.addBloom(0xffffff, 1, 1, 0.12, 0.04);
      this.tiltShiftEffect = null; // drop DOF blur — greys edges
      this.vignetteEffect = target.addVignette(0.42, 0.40, 0.86, 0.20);
      this.colorGradeEffect = target.addColorMatrix();
      this.colorGradeEffect.saturate(0.60);
      this.colorGradeEffect.brightness(0.82, true);
      this.colorGradeEffect.multiply([
        1.32, 0, 0, 0, 0,
        0, 1.04, 0, 0, 0,
        0, 0, 0.78, 0, 0,
        0, 0, 0, 1, 0,
      ], true);
      // ColorMatrix translation entries are byte-space. Build a real contrast
      // pivot around 50% gray so mids deepen while highlights remain stable.
      const contrast = 1.52;
      const contrastOffset = -0.5 * (contrast - 1) * 255;
      this.colorGradeEffect.multiply([
        contrast, 0, 0, 0, contrastOffset,
        0, contrast, 0, 0, contrastOffset,
        0, 0, contrast, 0, contrastOffset,
        0, 0, 0, 1, 0,
      ], true);
    }

    public setBloomIntensity(intensity: number) {
        // Store user preference as a multiplier (range ~0.0 to 3.0)
        this.userBloomMultiplier = intensity;
    }

    public setTiltShiftEnabled(enabled: boolean): void {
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
        this.userTiltShiftBlur = blur;
        if (this.tiltShiftEffect) {
            this.updateTiltShift(this.context.scene.cameras.main);
        }
    }

    public isTiltShiftEnabled(): boolean {
        return this.tiltShiftEnabled;
    }

    public getTiltShiftBlur(): number {
        return this.userTiltShiftBlur;
    }

    /** Toggle PostFX (bloom/vignette) — full-screen GPU passes that dominate frame cost on iGPU. */
    public setPostFXEnabled(enabled: boolean): void {
        this.postFXEnabled = enabled;
        if (!enabled) {
            const target = this.context.scene.worldLayer
                ? this.context.scene.worldLayer.postFX
                : this.context.scene.cameras.main.postFX;
            if (this.bloomEffect) {
                target.remove(this.bloomEffect);
                this.bloomEffect.destroy();
                this.bloomEffect = null;
            }
            if (this.vignetteEffect) {
                target.remove(this.vignetteEffect);
                this.vignetteEffect.destroy();
                this.vignetteEffect = null;
            }
            if (this.tiltShiftEffect) {
                const tiltTarget = this.tiltShiftController ?? this.context.scene.cameras?.main?.postFX ?? target;
                (tiltTarget as unknown as { remove: (controller: Phaser.FX.Controller) => void }).remove(this.tiltShiftEffect as unknown as Phaser.FX.Controller);
                this.tiltShiftEffect.destroy();
                this.tiltShiftEffect = null;
                this.tiltShiftController = null;
                this.lastTiltShiftZoom = null;
                this.lastTiltShiftUserBlur = Number.NaN;
            }
            if (this.colorGradeEffect) {
                // Phaser's runtime ColorMatrix is an FX controller, but its
                // declaration omits that inheritance from the remove() input.
                target.remove(this.colorGradeEffect as unknown as Phaser.FX.Controller);
                (this.colorGradeEffect as unknown as Phaser.FX.Controller).destroy?.();
                this.colorGradeEffect = null;
            }
            // Hide clouds when PostFX disabled to save CPU update
            this.clouds.forEach(c => c.setVisible(false));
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
        if (preset === 'low') {
            this.setTiltShiftEnabled(false);
            if (this.bloomEffect) this.bloomEffect.strength = 0.02 * this.userBloomMultiplier;
        } else if (preset === 'medium') {
            this.setTiltShiftEnabled(false);
            if (this.bloomEffect) this.bloomEffect.strength = 0.04 * this.userBloomMultiplier;
        } else {
            this.setTiltShiftEnabled(true);
            if (this.bloomEffect) this.bloomEffect.strength = 0.04 * this.userBloomMultiplier;
        }
    }

    private updateTiltShift(cam: Phaser.Cameras.Scene2D.Camera, force: boolean = false): void {
        if (!this.tiltShiftEffect) return;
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
        const cam = this.context.scene.cameras.main;
        const viewRect = cam.worldView;

        // Track camera position for seasonal tint redraw using scalars (R33)
        const viewX = viewRect.x;
        const viewY = viewRect.y;
        const viewW = viewRect.width;
        const viewH = viewRect.height;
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

        // Bloom strength lerp only — clouds and tint run regardless of PostFX
        if (this.postFXEnabled && this.bloomEffect) {
            const zoomProgress = Phaser.Math.Clamp((cam.zoom - 0.5) / 1.5, 0, 1);
            // Mild glow only — high bloom was washing the map to grey
            const baseStrength = Phaser.Math.Linear(0.04, 0.02, zoomProgress);
            const pulse = Math.sin(time * 0.002) * 0.003;
            const dynamicTarget = Phaser.Math.Clamp(baseStrength + pulse, 0.015, 0.06);
            const target = Phaser.Math.Clamp(dynamicTarget * this.userBloomMultiplier, 0.0, 2.0);
            this.bloomEffect.strength = Phaser.Math.Linear(this.bloomEffect.strength, target, 0.08);
        }

        if (this.postFXEnabled && this.tiltShiftEnabled && this.tiltShiftEffect) {
            this.updateTiltShift(this.context.scene.cameras.main);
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
                this.seasonalTint.clear();
                if (this.seasonalTintCurrent.alpha > 0.005) {
                    this.seasonalTint.fillStyle(this.seasonalTintCurrent.color, this.seasonalTintCurrent.alpha);
                    this.seasonalTint.fillRect(viewRect.x - 100, viewRect.y - 100, viewRect.width + 200, viewRect.height + 200);
                }
                // Mark clean once settled and camera stable
                if (!alphaChanged && !cameraMoved) {
                    this.seasonalTintDirty = false;
                }
            }
        }

        // --- Cloud Logic (skipped when postFX disabled — no overhead) ---
        if (this.postFXEnabled) {
            // Expand wrap bounds well beyond the camera view to avoid popping
            const pad = 500;
            const wrapBounds = {
                left: viewRect.x - pad,
                right: viewRect.x + viewRect.width + pad,
                top: viewRect.y - pad,
                bottom: viewRect.y + viewRect.height + pad
            };
            const speed = 2 * this.cloudSpeedMult * (delta / 16.6);

            this.clouds.forEach(cloud => {
                // Move cloud
                cloud.x += speed * (cloud.scaleX * 0.5);
                // Wrap Logic: If cloud goes too far right, wrap to left
                if (cloud.x > wrapBounds.right) {
                    cloud.x = wrapBounds.left;
                    cloud.y = Phaser.Math.Between(wrapBounds.top, wrapBounds.bottom);
                }
                // Keep clouds contained in Y view too
                if (cloud.y > wrapBounds.bottom) {
                    cloud.y = wrapBounds.top;
                } else if (cloud.y < wrapBounds.top) {
                    cloud.y = wrapBounds.bottom;
                }
            });
        }
    }

    public applySeasonalTint(season: Season): void {
        switch (season) {
            case Season.SPRING:
                this.seasonalTintTarget = { color: 0x88CC88, alpha: 0.04 };
                this.cloudSpeedMult = 0.9;
                break;
            case Season.SUMMER:
                this.seasonalTintTarget = { color: 0xFFDD88, alpha: 0.03 };
                this.cloudSpeedMult = 0.7;
                break;
            case Season.AUTUMN:
                this.seasonalTintTarget = { color: 0xCC8833, alpha: 0.08 };
                this.cloudSpeedMult = 1.3;
                break;
            case Season.WINTER:
                this.seasonalTintTarget = { color: 0x8899CC, alpha: 0.10 };
                this.cloudSpeedMult = 1.6;
                break;
        }
        // Mark tint dirty so it redraws with new target on next update
        this.seasonalTintDirty = true;
    }

    public getSeasonalWindMultiplier(): number {
        return this.cloudSpeedMult;
    }

    public getWindSway(x: number, y: number, time: number): number {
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
        const target = this.context.scene?.cameras?.main?.postFX;
        if (target) {
            if (this.bloomEffect) target.remove(this.bloomEffect);
            if (this.vignetteEffect) target.remove(this.vignetteEffect);
            if (this.tiltShiftEffect) target.remove(this.tiltShiftEffect);
            if (this.colorGradeEffect) target.remove(this.colorGradeEffect as unknown as Phaser.FX.Controller);
        }
        this.bloomEffect = null;
        this.vignetteEffect = null;
        this.tiltShiftEffect = null;
        this.colorGradeEffect = null;
    }
}
