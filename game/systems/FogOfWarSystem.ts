import Phaser from 'phaser';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { UNIT_VISION } from '../../constants';
import { UnitType, AnimalSpecies, Season } from '../../types';
import {
    CARAVAN_VISION_RADIUS,
    resolveEffectiveVisionRadius,
    resolveFogAtmosphere,
} from '../runtime/FogAtmosphereModel';
import { Noise } from '../utils/Noise';
import {
    computeExploredMaskLayout,
    decodeExploredMemory,
    encodeExploredMemory,
    markExploredDisk,
    type ExploredMaskLayout,
    type SerializedExploredMemory,
} from '../utils/fogExploredMemory';

const TWO_PI = Math.PI * 2;
const EMPTY_ARRAY: readonly never[] = [];
// Coarse 24px isometric cell deduplication for live fog reveal stamps: eliminates
// redundant WebGL erase/noise/explored-disk work when dense armies or crowds stack,
// while still allowing larger-radius scouts or buildings in the same cell to expand vision.
const VISION_DEDUP_CELL_SIZE = 24;
const VISION_CELL_OFFSET = 0x100000;
const VISION_CELL_STRIDE = 0x200000;
const DEFAULT_UNIT_VISION = 150;
const DEFAULT_BUILDING_VISION = 200;

function resolveUnitVision(unitType: unknown): number {
    if (typeof unitType === 'string' && Object.prototype.hasOwnProperty.call(UNIT_VISION, unitType)) {
        const range = UNIT_VISION[unitType as UnitType];
        if (typeof range === 'number' && Number.isFinite(range) && range > 0) {
            return range;
        }
    }
    return DEFAULT_UNIT_VISION;
}

function resolvePositiveFinite(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** Snapshot of internal FogOfWarSystem profiling for the last update() call. */
export interface FogProfSnapshot {
    totalMs: number;
    clearFillMs: number;
    unitsMs: number;
    animalsMs: number;
    buildingsMs: number;
    eraseCalls: number;
    exploredStamps: number;
    exploredRefreshed: boolean;
}

export class FogOfWarSystem {
    private readonly context: GameContext<MainScene>;
    public screenRT!: Phaser.GameObjects.RenderTexture;

    private visionBrush: Phaser.GameObjects.Image;
    private fogCloudLayer: Phaser.GameObjects.TileSprite;
    private isVisible: boolean = true;
    private destroyed = false;

    // Explored memory. The screen fog above is rebuilt from live vision only, so
    // an area the player already scouted would snap back to full unknown shroud
    // the moment the scout walked away. This coarse world-space mask keeps what
    // has been seen and lifts most of the shroud there.
    private exploredTexture!: Phaser.Textures.CanvasTexture;
    private exploredImage!: Phaser.GameObjects.Image;
    private exploredLayout!: ExploredMaskLayout;
    private exploredCells!: Uint8Array;
    private exploredDirty = false;
    private _exploredBatchActive = false;
    private _exploredStampsThisUpdate = 0;
    private readonly EXPLORED_LIFT_ALPHA = 0.55;
    private readonly EXPLORED_TEXTURE_KEY = 'fog-explored-mask';

    // Low res for performance
    private readonly RES_SCALE = 0.25;

    // Procedural ink-wash brush. The fixed seed keeps the fog silhouette stable
    // between redraws while the small rotation drift below gives it subtle motion.
    private readonly VISION_BRUSH_RADIUS = 96;
    private readonly INV_VISION_BRUSH_RADIUS = 1 / 96;
    private readonly fogNoise = new Noise(2718);
    private fogMotionPhase = 0;
    private _lastFogCloudTint = -1;
    private _lastFogCloudAlpha = -1;
    private _lastFogCloudWidth = -1;
    private _lastFogCloudHeight = -1;
    private _lastRtScale = Number.NaN;
    private _lastRtOffsetX = Number.NaN;
    private _lastRtOffsetY = Number.NaN;

    // Reusable per-update map of packed 24px iso cell -> max vision radius already stamped.
    private readonly visionCellMaxRadius = new Map<number, number>();
    // Static player-building vision cache to avoid per-frame getData('def') and isForestAt() lookups.
    private readonly buildingVisionCache = new WeakMap<object, { x: number; y: number; range: number }>();

    // Cached camera/RT state for drawVision (set each update)
    private _topLeftX = 0;
    private _topLeftY = 0;
    private _globalScale = 0;
    private _viewLeft = 0;
    private _viewRight = 0;
    private _viewTop = 0;
    private _viewBottom = 0;

    // Last camera transform that the screen-space fog texture was rendered against.
    // MainScene intentionally throttles regular fog redraws, so camera motion must
    // force a same-frame refresh or the fog holes visibly lag behind the world.
    private _lastCameraScrollX = Number.NaN;
    private _lastCameraScrollY = Number.NaN;
    private _lastCameraZoom = Number.NaN;
    private _lastCameraWidth = Number.NaN;
    private _lastCameraHeight = Number.NaN;

    // Internal profiling counters (reused in place per update to avoid 60Hz allocations)
    private readonly _profileSnapshot: FogProfSnapshot = {
        totalMs: 0,
        clearFillMs: 0,
        unitsMs: 0,
        animalsMs: 0,
        buildingsMs: 0,
        eraseCalls: 0,
        exploredStamps: 0,
        exploredRefreshed: false,
    };

    constructor(ctx: GameContext<MainScene> | MainScene) {
        this.context = normalizeGameContext(ctx);

        // 1. Create an organic ink-wash reveal brush instead of a perfectly
        // circular radial gradient. The reference look relies on an irregular,
        // hand-painted boundary that still reads clearly as unexplored space.
        const key = 'vision-brush-ink';
        this.createInkBrush(key);

        this.visionBrush = this.context.scene.make.image({ key, add: false });
        this.visionBrush.setOrigin(0.5);

        // 2. Use a procedurally generated seamless texture as the fog material.
        // Generated in-process from the shared Noise instance, so the shroud has
        // no external network dependency and cannot fall back to the missing
        // texture placeholder (the green grid) when offline.
        this.createFogCloudsTexture('fog-clouds');
        this.fogCloudLayer = this.context.scene.make.tileSprite({
            x: 0,
            y: 0,
            width: 1,
            height: 1,
            key: 'fog-clouds',
            add: false,
        });
        this.fogCloudLayer.setOrigin(0, 0);
        this.fogCloudLayer.setTint(0x5a5c54);
        this.fogCloudLayer.setAlpha(0.92);
        this.fogCloudLayer.setTileScale(0.82, 0.82);

        // 3. Initialize Render Texture
        this.createRenderTexture();
        this.createExploredMask();
        this.context.scene.scale.on('resize', this.handleResize, this);

        // Camera input is processed during MainScene.update(). Running this check
        // at POST_UPDATE lets camera-bound fog catch up in the same frame, before
        // Phaser renders, while idle fog updates can remain throttled in MainScene.
        this.context.events.on(Phaser.Scenes.Events.POST_UPDATE, this.syncCameraOnPostUpdate, this);
        this.context.events.once?.(Phaser.Scenes?.Events?.SHUTDOWN ?? 'shutdown', this.destroy, this);
    }

    private createRenderTexture() {
        if (this.screenRT) this.screenRT.destroy?.();

        const rawWidth = Number.isFinite(this.context.scene.scale.width) ? this.context.scene.scale.width : 0;
        const rawHeight = Number.isFinite(this.context.scene.scale.height) ? this.context.scene.scale.height : 0;
        const width = Math.max(1, Math.ceil(rawWidth * this.RES_SCALE));
        const height = Math.max(1, Math.ceil(rawHeight * this.RES_SCALE));

        this.screenRT = this.context.scene.add.renderTexture(0, 0, width, height);
        this.fogCloudLayer.setSize(width, height);
        this._lastFogCloudWidth = width;
        this._lastFogCloudHeight = height;
        this.screenRT.setOrigin(0, 0);
        this.screenRT.setScrollFactor(0);
        // Initial scale, will be updated in update() loop when zoom changes
        const initialScale = 1 / this.RES_SCALE;
        this.screenRT.setScale(initialScale);
        this.screenRT.setDepth(10000);
        this._lastRtScale = initialScale;
        this._lastRtOffsetX = 0;
        this._lastRtOffsetY = 0;
        // Force the next POST_UPDATE sync to repaint the freshly allocated RT
        this._lastCameraZoom = Number.NaN;
    }

    private handleResize() {
        if (this.destroyed) return;
        this.createRenderTexture();
    }

    private createExploredMask(): void {
        const scene = this.context.scene;
        this.exploredLayout = computeExploredMaskLayout(scene.mapWidth, scene.mapHeight);
        this.exploredCells = new Uint8Array(this.exploredLayout.width * this.exploredLayout.height);

        // A canvas texture is the erase source: the fog render texture only
        // accepts plain images/graphics as erase brushes, not another render
        // texture.
        if (scene.textures.exists(this.EXPLORED_TEXTURE_KEY)) {
            scene.textures.remove(this.EXPLORED_TEXTURE_KEY);
        }
        const texture = scene.textures.createCanvas(
            this.EXPLORED_TEXTURE_KEY,
            this.exploredLayout.width,
            this.exploredLayout.height,
        );
        if (!texture) return;

        this.exploredTexture = texture;
        texture.context.clearRect(0, 0, this.exploredLayout.width, this.exploredLayout.height);
        texture.refresh();

        this.exploredImage = scene.make.image({ key: this.EXPLORED_TEXTURE_KEY }, false);
        this.exploredImage.setOrigin(0, 0);
        this.exploredImage.setAlpha(this.EXPLORED_LIFT_ALPHA);
    }

    /** Record one vision stamp into the persistent explored mask only if new texels are revealed. */
    private stampExplored(isoX: number, isoY: number, worldRadius: number): void {
        const layout = this.exploredLayout;
        if (!this.exploredTexture || !this.exploredCells || layout.scale <= 0) return;
        if (!markExploredDisk(this.exploredCells, layout, isoX, isoY, worldRadius)) {
            return;
        }

        const px = (isoX - layout.isoMinX) * layout.scale;
        const py = (isoY - layout.isoMinY) * layout.scale;
        const radius = worldRadius * layout.scale;
        const ctx = this.exploredTexture.context;

        // Batch composite/fill state once per update pass instead of per-entity save/restore.
        if (!this._exploredBatchActive) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.fillStyle = '#ffffff';
            this._exploredBatchActive = true;
        }
        ctx.beginPath();
        ctx.arc(px, py, Math.max(0.5, radius), 0, TWO_PI);
        ctx.fill();
        this.exploredDirty = true;
        this._exploredStampsThisUpdate++;
    }

    /** Lift the shroud over already explored terrain for the current camera view. */
    private drawExploredLift(): boolean {
        if (this._exploredBatchActive) {
            this.exploredTexture?.context.restore();
            this._exploredBatchActive = false;
        }
        if (!this.exploredImage) return false;

        let refreshed = false;
        if (this.exploredDirty) {
            this.exploredTexture.refresh();
            this.exploredDirty = false;
            refreshed = true;
        }

        const layout = this.exploredLayout;
        const globalScale = this._globalScale;
        const scale = layout.scale > 0 ? globalScale / layout.scale : globalScale;
        this.exploredImage.setScale(scale);
        this.exploredImage.setPosition(
            (layout.isoMinX - this._topLeftX) * globalScale,
            (layout.isoMinY - this._topLeftY) * globalScale,
        );
        this.screenRT.erase(this.exploredImage);
        return refreshed;
    }

    /** Read-only geometry of the explored mask, for tests and live inspection. */
    public getExploredMaskInfo(): { width: number; height: number; scale: number } {
        return {
            width: this.exploredLayout.width,
            height: this.exploredLayout.height,
            scale: this.exploredLayout.scale,
        };
    }

    public update() {
        if (this.destroyed || !this.screenRT || !this.isVisible) return;

        const cam = this.context.scene.cameras?.main;
        if (
            !cam
            || !Number.isFinite(cam.zoom)
            || cam.zoom <= 0
            || !Number.isFinite(cam.scrollX)
            || !Number.isFinite(cam.scrollY)
            || !Number.isFinite(cam.width)
            || !Number.isFinite(cam.height)
            || cam.width <= 0
            || cam.height <= 0
        ) {
            return;
        }

        const perfStart = performance.now();
        this._exploredStampsThisUpdate = 0;
        this.visionCellMaxRadius.clear();

        const season = this.context.state?.getSnapshot?.().currentSeason ?? this.context.scene.currentSeason ?? Season.SPRING;
        const timeOfDay = this.context.systems?.getDayNightSystem?.()?.getState?.()?.hour ?? 12;
        const atmosphere = resolveFogAtmosphere(season, timeOfDay);

        // Clear and fill fog (measured separately)
        const clearStart = performance.now();
        this.screenRT.clear();
        // Dense seasonal/diurnal base underneath the supplied texture so the
        // shroud stays opaque while matching the Living City atmosphere.
        this.screenRT.fill(atmosphere.baseFillColor, atmosphere.baseFillAlpha);
        if (
            this.screenRT.width !== this._lastFogCloudWidth
            || this.screenRT.height !== this._lastFogCloudHeight
        ) {
            this.fogCloudLayer.setSize(this.screenRT.width, this.screenRT.height);
            this._lastFogCloudWidth = this.screenRT.width;
            this._lastFogCloudHeight = this.screenRT.height;
        }
        if (atmosphere.cloudTint !== this._lastFogCloudTint) {
            this.fogCloudLayer.setTint(atmosphere.cloudTint);
            this._lastFogCloudTint = atmosphere.cloudTint;
        }
        if (atmosphere.cloudAlpha !== this._lastFogCloudAlpha) {
            this.fogCloudLayer.setAlpha(atmosphere.cloudAlpha);
            this._lastFogCloudAlpha = atmosphere.cloudAlpha;
        }
        const clearFillMs = performance.now() - clearStart;

        const zoom = cam.zoom;
        const width = cam.width;
        const height = cam.height;
        this.captureCameraTransform(cam);

        // --- FIX FOR ZOOM SCALING ---
        // We want the Fog RT to always cover the screen exactly, regardless of zoom.
        // Since the camera applies zoom to all objects (even scrollFactor 0),
        // we must counter-scale and counter-position the RT only when zoom/viewport changes.

        // 1. Counter-Scale: If zoom is 0.5 (smaller), we scale RT up by 2.
        const invZoom = 1 / zoom;
        const targetScale = (1 / this.RES_SCALE) * invZoom;
        if (targetScale !== this._lastRtScale) {
            this.screenRT.setScale(targetScale);
            this._lastRtScale = targetScale;
        }

        // 2. Counter-Position: Keep top-left at (0,0) on screen.
        // Camera Zoom pivots around center.
        // Formula to keep Top-Left (0,0) fixed: Center * (1 - 1/Zoom)
        const offsetX = (width * 0.5) * (1 - invZoom);
        const offsetY = (height * 0.5) * (1 - invZoom);
        if (offsetX !== this._lastRtOffsetX || offsetY !== this._lastRtOffsetY) {
            this.screenRT.setPosition(offsetX, offsetY);
            this._lastRtOffsetX = offsetX;
            this._lastRtOffsetY = offsetY;
        }

        // --- Prepare cached state for drawVision ---
        // POST_UPDATE runs before Phaser refreshes camera matrices/worldView for the
        // render pass. Derive the live view directly from scroll + zoom so a zoom
        // performed in MainScene.update() cannot leave vision holes one frame behind.
        const visibleWidth = width * invZoom;
        const visibleHeight = height * invZoom;
        const topLeftX = cam.scrollX + (width - visibleWidth) * 0.5;
        const topLeftY = cam.scrollY + (height - visibleHeight) * 0.5;
        this._topLeftX = topLeftX;
        this._topLeftY = topLeftY;
        this._globalScale = zoom * this.RES_SCALE;

        const padding = 1000 * invZoom;
        const viewLeft = topLeftX - padding;
        const viewRight = topLeftX + visibleWidth + padding;
        const viewTop = topLeftY - padding;
        const viewBottom = topLeftY + visibleHeight + padding;
        this._viewLeft = viewLeft;
        this._viewRight = viewRight;
        this._viewTop = viewTop;
        this._viewBottom = viewBottom;

        // Reset erase counter and advance the subtle ink-edge motion used by
        // each brush stamp. This remains deterministic for a given world point.
        let eraseCalls = 0;
        this.fogMotionPhase = (perfStart * 0.00008) % TWO_PI;

        // Keep the seamless material aligned to world movement while it drifts
        // slowly enough to feel like a living fog layer.
        this.fogCloudLayer.setTilePosition(
            topLeftX * 0.012 + this.fogMotionPhase * 8 * atmosphere.driftSpeedMultiplier,
            topLeftY * 0.012 + this.fogMotionPhase * 5 * atmosphere.driftSpeedMultiplier,
        );
        this.screenRT.draw(this.fogCloudLayer, 0, 0);

        // Local references hoisted outside entity loops for speed
        const terrainSystem = this.context.systems.getTerrainSystem?.();

        // 2. Process Units
        const unitsStart = performance.now();
        const units = this.context.entities.getUnits().getChildren();
        for (let i = 0; i < units.length; i++) {
            const u = units[i] as Phaser.GameObjects.Sprite | null | undefined;
            if (!u || u.active === false) continue;
            const uType = (u as Phaser.GameObjects.Sprite & { unitType?: UnitType }).unitType;
            if (uType === UnitType.ANIMAL) continue; // handled below via AnimalSystem
            if (u.getData('owner') !== 0) continue;
            if (!Number.isFinite(u.x) || !Number.isFinite(u.y)) continue;

            // Inline toIso: isoX = x - y; isoY = (x + y) * 0.5
            const isoX = u.x - u.y;
            const isoY = (u.x + u.y) * 0.5;

            const range = resolveUnitVision(uType);
            const inForest = terrainSystem?.isForestAt(u.x, u.y) ?? false;
            const effectiveRange = resolveEffectiveVisionRadius(range, inForest, atmosphere.unitVisionMultiplier);
            // Explored memory is world state, not a view artifact: a unit that
            // scouts off-screen must still leave its trail behind.
            if (this.revealVision(isoX, isoY, effectiveRange, viewLeft, viewRight, viewTop, viewBottom)) {
                eraseCalls++;
            }
        }
        // Villagers are gameplay agents, but VillagerSystem owns their visuals
        // outside the units group, so they need their own vision pass. Without it
        // the worker economy neither reveals the map nor leaves explored memory.
        const villagers = this.context.systems.getVillagerSystem()?.getAllVillagers?.() ?? EMPTY_ARRAY;
        const villagerVision = resolveUnitVision(UnitType.VILLAGER);
        const effectiveVillagerRange = resolveEffectiveVisionRadius(villagerVision, false, atmosphere.unitVisionMultiplier);
        for (let i = 0; i < villagers.length; i++) {
            const v = villagers[i] as {
                owner?: number;
                hp?: number;
                visual?: Phaser.GameObjects.GameObject & { x: number; y: number; active: boolean };
            } | null | undefined;
            if (!v || v.owner !== 0) continue;
            if (v.hp !== undefined && v.hp <= 0) continue;
            if (!v.visual || !v.visual.active) continue;

            if (this.revealVision(v.visual.x, v.visual.y, effectiveVillagerRange, viewLeft, viewRight, viewTop, viewBottom)) {
                eraseCalls++;
            }
        }
        const unitsMs = performance.now() - unitsStart;

        // 2b. Herbivore animals reveal fog (deer, rabbit move through world)
        const animalsStart = performance.now();
        const animals = this.context.systems.getAnimalSystem?.()?.getAnimals?.() ?? EMPTY_ARRAY;
        for (let i = 0; i < animals.length; i++) {
            const animal = animals[i];
            if (!animal) continue;
            if (animal.species !== AnimalSpecies.DEER && animal.species !== AnimalSpecies.RABBIT) continue;
            if (animal.hp <= 0) continue;
            if (!animal.visual || !animal.visual.visible) continue;
            if (!Number.isFinite(animal.x) || !Number.isFinite(animal.y)) continue;

            const aIsoX = animal.x - animal.y;
            const aIsoY = (animal.x + animal.y) * 0.5;

            // Forest concealment: reduce vision in forests (same 0.7x as units)
            const animalInForest = terrainSystem?.isForestAt(animal.x, animal.y) ?? false;
            const animalRange = animalInForest ? 70 : 100; // 100 * 0.7
            if (this.revealVision(aIsoX, aIsoY, animalRange, viewLeft, viewRight, viewTop, viewBottom)) {
                eraseCalls++;
            }
        }
        const animalsMs = performance.now() - animalsStart;

        // 2c. Player logistics caravans reveal a lantern-sized corridor along trade routes
        const caravans = this.context.systems.getLogisticsCartSystem?.()?.getActiveCartSnapshots?.() ?? EMPTY_ARRAY;
        for (let i = 0; i < caravans.length; i++) {
            const cart = caravans[i];
            if (!cart || cart.owner !== 0) continue;
            if (!Number.isFinite(cart.x) || !Number.isFinite(cart.y)) continue;

            const cIsoX = cart.x - cart.y;
            const cIsoY = (cart.x + cart.y) * 0.5;
            const cartInForest = terrainSystem?.isForestAt(cart.x, cart.y) ?? false;
            const cartRange = resolveEffectiveVisionRadius(CARAVAN_VISION_RADIUS, cartInForest, atmosphere.unitVisionMultiplier);
            if (this.revealVision(cIsoX, cIsoY, cartRange, viewLeft, viewRight, viewTop, viewBottom)) {
                eraseCalls++;
            }
        }

        // 3. Process Buildings
        const buildingsStart = performance.now();
        const buildings = this.context.entities.getBuildings().getChildren();
        for (let i = 0; i < buildings.length; i++) {
            const b = buildings[i] as Phaser.GameObjects.Image | null | undefined;
            if (!b || b.active === false) continue;

            // Fix: Enemy buildings do not reveal fog
            if (b.getData('owner') !== 0) continue;
            if (!Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;

            const bIsoX = b.x - b.y;
            const bIsoY = (b.x + b.y) * 0.5;

            let cached = this.buildingVisionCache.get(b);
            if (!cached || cached.x !== b.x || cached.y !== b.y) {
                const def = b.getData('def');
                const range = resolvePositiveFinite(def?.territoryRadius)
                    ?? resolvePositiveFinite(def?.visionRadius)
                    ?? DEFAULT_BUILDING_VISION;
                const buildingInForest = terrainSystem?.isForestAt(b.x, b.y) ?? false;
                const effectiveRange = resolveEffectiveVisionRadius(range, buildingInForest, 1);
                cached = { x: b.x, y: b.y, range: effectiveRange };
                this.buildingVisionCache.set(b, cached);
            }
            if (this.revealVision(bIsoX, bIsoY, cached.range, viewLeft, viewRight, viewTop, viewBottom)) {
                eraseCalls++;
            }
        }
        const buildingsMs = performance.now() - buildingsStart;

        const exploredRefreshed = this.drawExploredLift();

        // Update reusable profiling snapshot in place (zero allocation per update)
        const snap = this._profileSnapshot;
        snap.totalMs = performance.now() - perfStart;
        snap.clearFillMs = clearFillMs;
        snap.unitsMs = unitsMs;
        snap.animalsMs = animalsMs;
        snap.buildingsMs = buildingsMs;
        snap.eraseCalls = eraseCalls;
        snap.exploredStamps = this._exploredStampsThisUpdate;
        snap.exploredRefreshed = exploredRefreshed;
    }

    private captureCameraTransform(cam: Phaser.Cameras.Scene2D.Camera): void {
        this._lastCameraScrollX = cam.scrollX;
        this._lastCameraScrollY = cam.scrollY;
        this._lastCameraZoom = cam.zoom;
        this._lastCameraWidth = cam.width;
        this._lastCameraHeight = cam.height;
    }

    private hasCameraTransformChanged(cam: Phaser.Cameras.Scene2D.Camera): boolean {
        const epsilon = 0.001;
        return !Number.isFinite(this._lastCameraZoom)
            || Math.abs(cam.scrollX - this._lastCameraScrollX) > epsilon
            || Math.abs(cam.scrollY - this._lastCameraScrollY) > epsilon
            || Math.abs(cam.zoom - this._lastCameraZoom) > epsilon
            || cam.width !== this._lastCameraWidth
            || cam.height !== this._lastCameraHeight;
    }

    private syncCameraOnPostUpdate(): void {
        if (this.destroyed || !this.screenRT || !this.isVisible || this.context.scene.stressTestConfig) return;
        const cam = this.context.scene.cameras?.main;
        if (!cam) return;
        if (this.hasCameraTransformChanged(cam)) {
            this.update();
        }
    }

    /**
     * Build the soft, irregular reveal texture used to erase the fog.
     *
     * The centre stays readable so vision remains crisp, while the edge is
     * warped by two scales of Perlin noise to create an ink-wash silhouette.
     */
    /**
     * Generates a seamless cloud/stone material tile in-process. `Noise.perlin2`
     * is periodic with period 256 in both axes, and the canvas samples exactly
     * [0, 256), so the four edges wrap cleanly when the TileSprite tiles it.
     */
    private createFogCloudsTexture(key: string): void {
        if (this.context.scene.textures.exists(key)) return;

        const size = 256;
        const canvas = this.context.scene.textures.createCanvas(key, size, size);
        if (!canvas) return;

        const ctx = canvas.context;
        const image = ctx.createImageData(size, size);
        const data = image.data;

        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                const coarse = (this.fogNoise.perlin2(x * 0.055, y * 0.055) + 1) * 0.5;
                const fine = (this.fogNoise.perlin2(x * 0.19 + 31, y * 0.19 - 11) + 1) * 0.5;
                // Keep the material light enough that the tint (0x5a5c54) reads
                // as the shroud colour while the mottling remains visible.
                const shade = Math.round((0.52 + (coarse * 0.7 + fine * 0.3) * 0.48) * 255);
                const idx = (y * size + x) * 4;
                data[idx] = shade;
                data[idx + 1] = shade;
                data[idx + 2] = shade;
                data[idx + 3] = 255;
            }
        }

        ctx.putImageData(image, 0, 0);
        canvas.refresh();
    }

    private createInkBrush(key: string): void {
        if (this.context.scene.textures.exists(key)) return;

        const radius = this.VISION_BRUSH_RADIUS;
        const size = radius * 2;
        const canvas = this.context.scene.textures.createCanvas(key, size, size);
        if (!canvas) return;

        const ctx = canvas.context;
        const image = ctx.createImageData(size, size);
        const data = image.data;

        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                const nx = (x - radius) / radius;
                const ny = (y - radius) / radius;
                const distance = Math.hypot(nx, ny);

                if (distance > 1.15) continue;

                const coarse = (this.fogNoise.perlin2(nx * 2.8 + 12, ny * 2.8 - 7) + 1) * 0.5;
                const fine = (this.fogNoise.perlin2(nx * 8.5 - 3, ny * 8.5 + 5) + 1) * 0.5;
                const warpedDistance = distance + (coarse - 0.5) * 0.18;

                const coreRadius = 0.54;
                const edgeRadius = 0.84 + fine * 0.22;
                let alpha = 1;

                if (warpedDistance > coreRadius) {
                    alpha = 1 - (warpedDistance - coreRadius) / Math.max(0.001, edgeRadius - coreRadius);
                    alpha = Math.max(0, Math.min(1, alpha));
                    alpha = alpha * alpha * (3 - 2 * alpha);
                }

                // A little fine-grain variation keeps the edge from looking like
                // a smooth computer-generated blur, without making the centre noisy.
                alpha *= warpedDistance < 0.68 ? 1 : 0.9 + fine * 0.1;

                if (warpedDistance > 1) {
                    alpha *= Math.max(0, Math.min(1, (1.15 - warpedDistance) / 0.15));
                }

                const index = (y * size + x) * 4;
                data[index] = 255;
                data[index + 1] = 255;
                data[index + 2] = 255;
                data[index + 3] = Math.round(alpha * 255);
            }
        }

        ctx.putImageData(image, 0, 0);
        canvas.refresh();
    }

    /**
     * Deduplicate vision stamps per 24px isometric cell during a single update pass:
     * skips redundant explored-mask and WebGL erase calls for tightly stacked entities
     * while allowing larger-radius scouts or buildings in the same cell to expand vision.
     */
    private revealVision(
        isoX: number,
        isoY: number,
        worldRadius: number,
        viewLeft: number,
        viewRight: number,
        viewTop: number,
        viewBottom: number,
    ): boolean {
        if (!Number.isFinite(isoX) || !Number.isFinite(isoY) || !Number.isFinite(worldRadius) || worldRadius <= 0) {
            return false;
        }
        const cellX = Math.floor(isoX / VISION_DEDUP_CELL_SIZE);
        const cellY = Math.floor(isoY / VISION_DEDUP_CELL_SIZE);
        if (
            cellX >= -VISION_CELL_OFFSET
            && cellX < VISION_CELL_OFFSET
            && cellY >= -VISION_CELL_OFFSET
            && cellY < VISION_CELL_OFFSET
        ) {
            const cellKey = (cellX + VISION_CELL_OFFSET) * VISION_CELL_STRIDE + (cellY + VISION_CELL_OFFSET);
            const prevRadius = this.visionCellMaxRadius.get(cellKey);
            if (prevRadius !== undefined && prevRadius >= worldRadius) {
                return false;
            }
            this.visionCellMaxRadius.set(cellKey, worldRadius);
        }
        this.stampExplored(isoX, isoY, worldRadius);

        if (isoX < viewLeft || isoX > viewRight || isoY < viewTop || isoY > viewBottom) {
            return false;
        }
        this.drawVision(isoX, isoY, worldRadius);
        return true;
    }

    /** Draw a single vision hole at world (iso) coordinates */
    private drawVision(worldX: number, worldY: number, worldRadius: number) {
        // 1. Calculate World Delta from Camera Top-Left
        const relWorldX = worldX - this._topLeftX;
        const relWorldY = worldY - this._topLeftY;

        // 2. Convert to RT Coordinates
        const drawX = relWorldX * this._globalScale;
        const drawY = relWorldY * this._globalScale;

        // 3. Calculate Brush Scale
        // Visual Radius on Screen = WorldRadius * Zoom
        // Radius in RT Pixels = ScreenRadius * RES_SCALE
        const rtRadius = worldRadius * this._globalScale;

        // Brush texture is 192x192 (Radius 96)
        const brushScale = rtRadius * this.INV_VISION_BRUSH_RADIUS;

        // Slightly vary the stamp per world point. Combined with the procedural
        // edge this prevents repeated reveals from looking like identical stamps.
        const localNoise = (this.fogNoise.perlin2(worldX * 0.003, worldY * 0.003) + 1) * 0.5;
        const localScale = 0.94 + localNoise * 0.12;
        const localRotation = (worldX * 0.0017 + worldY * 0.0011 + this.fogMotionPhase) % TWO_PI;

        // Apply isometric distortion (2:1 ratio) + extra size for fade.
        const scaleY = brushScale * 1.25 * localScale;
        this.visionBrush.setScale(scaleY * 2, scaleY);
        this.visionBrush.setRotation(localRotation);
        this.visionBrush.setPosition(drawX, drawY);

        this.screenRT.erase(this.visionBrush);
    }

    /** Returns internal profiling snapshot for the last update() call */
    public getProfileSnapshot(): FogProfSnapshot {
        return this._profileSnapshot;
    }

    public destroy() {
        if (this.destroyed) return;
        this.destroyed = true;
        if (this.screenRT) this.screenRT.destroy?.();
        if (this.exploredTexture) this.exploredTexture.destroy?.();
        if (this.visionBrush) this.visionBrush.destroy?.();
        if (this.fogCloudLayer) this.fogCloudLayer.destroy?.();
        if (this.exploredImage) this.exploredImage.destroy?.();
        this.visionCellMaxRadius.clear();
        this.exploredDirty = false;
        this._exploredBatchActive = false;
        this.context.scene.scale.off?.('resize', this.handleResize, this);
        this.context.events.off?.(Phaser.Scenes.Events.POST_UPDATE, this.syncCameraOnPostUpdate, this);
        this.context.events.off?.(Phaser.Scenes?.Events?.SHUTDOWN ?? 'shutdown', this.destroy, this);
    }
    /**
     * Capture the explored memory for a save. The lifted shroud is durable
     * player knowledge: without it a reload drops the player back into a fully
     * unknown map and every scouted mine, forest, and enemy camp is lost.
     */
    public serializeExplored(): SerializedExploredMemory | null {
        if (!this.exploredCells || !this.exploredLayout) return null;
        const { width, height } = this.exploredLayout;
        if (width <= 0 || height <= 0) return null;

        return encodeExploredMemory(this.exploredCells, width, height);
    }

    /** Repaint the explored mask from a save. Returns false for a missing or unusable payload. */
    public restoreExplored(raw: unknown): boolean {
        if (this.destroyed || !this.exploredTexture || !this.exploredLayout) return false;
        const { width, height } = this.exploredLayout;
        const explored = decodeExploredMemory(raw, width, height);
        if (!explored) return false;

        this.exploredCells = explored;
        const image = this.exploredTexture.context.createImageData(width, height);
        for (let i = 0; i < explored.length; i++) {
            if (!explored[i]) continue;
            const pixel = i * 4;
            image.data[pixel] = 255;
            image.data[pixel + 1] = 255;
            image.data[pixel + 2] = 255;
            image.data[pixel + 3] = 255;
        }
        this.exploredTexture.context.putImageData(image, 0, 0);
        this.exploredTexture.refresh();
        this.exploredDirty = false;
        return true;
    }

}
