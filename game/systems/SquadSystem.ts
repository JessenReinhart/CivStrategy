import Phaser from 'phaser';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { UnitType, FormationType, UnitState, GameUnit, SoldierSteeringMode } from '../../types';
import { UNIT_STATS, STRESS_RENDER_INTERVAL, FRONT_RANK_RADIUS, CROWD_PUSH_SCALE, COMBAT_JITTER_AMPLITUDE, COMBAT_JITTER_PERIOD_MS, CHARGE_THRUST_RATIO, CROWD_PUSH_FORWARD_RATIO, CHARGE_TIMER_DECAY_MS, CHARGE_IMPULSE_DURATION_MS } from '../../constants';
import { isoElevDepth } from '../utils/iso';
import { getVehicleStackSpecForUnit, worldAngleToIsoAngle, worldVectorToIsoAngle } from '../runtime/SpriteStackModel';
import { createSpriteStack, type SpriteStackInstance } from './SpriteStackRenderer';
import { WORLD_CHARACTER_SCALE } from '../worldScale';
import { FormationSystem } from './FormationSystem';

/**
 * SquadSystem - Optimized for Annihilation-scale (thousands+ units).
 * 
 * Key optimizations:
 * - LOD: Distant squads render fewer soldiers
 * - Early-out: Skip invisible/culled units immediately
 * - Reduced per-frame lerp for distant squads
 * - Soldier state recycling (no garbage generation)
 * - Simplified drawing for LOD_DOT (single circle)
 * - Sprite-based rendering for LOD_FULL/MEDIUM (replaces Graphics draw calls)
 */

// LOD constants based on camera distance (dynamic scaling at 400u: 0.7x, 800u: 0.5x)
const LOD_FULL = 0;       // 0-800px: render all soldiers (400px at 800u)
const LOD_MEDIUM = 1;     // 800-1500px: render half the soldiers (750px at 800u)
const LOD_LOW = 2;        // 1500-3000px: Blitter rect bobs (1500px at 800u)
const LOD_DOT = 3;        // >3000px: single dot bob (Blitter)

const LOD_THRESHOLDS: Record<number, number> = {
    [LOD_FULL]: 800,
    [LOD_MEDIUM]: 1500,
    [LOD_LOW]: 3000,
};
// Maximum squads to process per frame (beyond this, skip update)
const MAX_SQUADS_PER_FRAME = 200;

// Simplify drawing at distance
const LOD_FACTORS: Record<number, number> = {
    [LOD_FULL]: 1,        // All soldiers
    [LOD_MEDIUM]: 2,      // Every 2nd soldier
    [LOD_LOW]: 4,         // Every 4th soldier
    [LOD_DOT]: Infinity,  // Just a dot
};

// Hysteresis margin (in screen px) applied to LOD thresholds. A squad that just
// crossed a threshold must move a further 50px before switching back, preventing
// violent sprite popping when the camera hovers or zooms near a boundary.
const LOD_HYSTERESIS_PX = 50;

// Per-second exponential-decay rates for frame-rate independent lerping.
// t = 1 - exp(-lambda * dtSec) reproduces the prior per-frame factors at 60 Hz:
//   0.15 (moving)      -> lambda 9.7
//   0.10 (idle/low)    -> lambda 6.3
//   0.20 (medium/z)    -> lambda 13.3
// At any refresh rate (30/60/144 Hz) the smoothed approach is identical because
// the rate is expressed per-second rather than per-frame.
const SOLDIER_LERP_RATE = 9.7;
const SOLDIER_LERP_RATE_IDLE = 6.3;
const SOLDIER_LERP_RATE_MEDIUM = 13.3;
const SOLDIER_Z_LERP_RATE = 13.3;

// Squad formation-angle turn rate expressed in radians-per-second. The previous
// hard-coded 0.1-radian step assumed a 60 Hz frame; scaling by dtSec keeps the
// same effective turn speed at any refresh rate.
const SQUAD_TURN_RATE = 6.0; // 0.1 rad/frame at 60 Hz => 6.0 rad/s

// UnitType → Phaser texture key (textures loaded in MainScene.load())
const TEXTURE_KEY_MAP: Record<string, string> = {
    [UnitType.VILLAGER]: 'unit_villager',
    [UnitType.PIKESMAN]: 'unit_pikesman',
    [UnitType.CAVALRY]: 'unit_cavalry',
    [UnitType.LEGION]: 'unit_legion',
    [UnitType.ARCHER]: 'unit_archer',
    [UnitType.SLINGER]: 'unit_slinger',
    [UnitType.AXEMAN]: 'unit_axeman',
    [UnitType.HOPLITE]: 'unit_hoplite',
    [UnitType.CHARIOT]: 'unit_chariot',
    [UnitType.RAM]: 'unit_ram',
};

const UNIT_ICON_FRAME: Partial<Record<UnitType, number>> = {
    [UnitType.PIKESMAN]: 0,
    [UnitType.CAVALRY]: 1,
    [UnitType.LEGION]: 2,
    [UnitType.ARCHER]: 3,
    [UnitType.SLINGER]: 4,
    [UnitType.AXEMAN]: 5,
    [UnitType.HOPLITE]: 6,
    [UnitType.CHARIOT]: 7,
    [UnitType.RAM]: 8,
};

const POOL_INITIAL_SIZE = 200;
const SOLDIER_SPRITE_SCALE = 0.5 * WORLD_CHARACTER_SCALE;
const OVERHEAD_ICON_SCREEN_SIZE = 36;
const OVERHEAD_ICON_SOURCE_SIZE = 48;
// Clear cavalry, pikes, and dense formation footprints at close zoom as well.
const OVERHEAD_ICON_SCREEN_OFFSET = 72;

const FRONT_RANK_RADIUS_SQ = FRONT_RANK_RADIUS * FRONT_RANK_RADIUS;
const MOVING_SPEED_SQ_THRESHOLD = 100; // 10^2

const MAX_UPDATE_DT_MS = 250;

function getUnitStats(type: unknown): (typeof UNIT_STATS)[UnitType] | undefined {
    if (typeof type !== 'string') return undefined;
    return Object.prototype.hasOwnProperty.call(UNIT_STATS, type)
        ? UNIT_STATS[type as UnitType]
        : undefined;
}

function getTextureKey(type: unknown): string {
    if (typeof type === 'string' && Object.prototype.hasOwnProperty.call(TEXTURE_KEY_MAP, type)) {
        return TEXTURE_KEY_MAP[type];
    }
    return 'unit_pikesman';
}

function getUnitIconFrame(type: unknown): number {
    if (typeof type === 'string' && Object.prototype.hasOwnProperty.call(UNIT_ICON_FRAME, type)) {
        return UNIT_ICON_FRAME[type as UnitType] ?? 0;
    }
    return 0;
}

function isAliveFiniteUnit(unit: GameUnit | undefined | null): unit is GameUnit {
    return Boolean(
        unit &&
        unit.active !== false &&
        unit.getData?.('_dead') !== true &&
        Number.isFinite(unit.x) &&
        Number.isFinite(unit.y),
    );
}

function squaredZoomThreshold(threshold: number, zoom: number): number {
    if (threshold < 0) return -1;
    const scaled = threshold * zoom;
    return scaled * scaled;
}

/**
 * Compute visible soldier count for a squad from HP/maxHP, safely bounded to [1, squadSize].
 * Prevents OOM loops when maxHp <= 0 or non-finite, and clamps healing overshoot.
 */
export function computeSquadTargetCount(hp: number, maxHp: number, squadSize: number): number {
    if (!Number.isFinite(squadSize) || squadSize <= 1) return 1;
    const maxCount = Math.floor(squadSize);
    if (!Number.isFinite(hp) || !Number.isFinite(maxHp) || maxHp <= 0) return maxCount;
    if (hp <= 0) return 1;
    const ratio = Math.min(1, hp / maxHp);
    return Math.max(1, Math.min(maxCount, Math.ceil(ratio * maxCount)));
}

export interface SoldierState {
    x: number;
    y: number;
    z: number;
    offset: { x: number; y: number };
    mode?: SoldierSteeringMode;
    chargeTimer?: number;
    crowdPush?: number;
    phase?: number;
    cachedElevX?: number;
    cachedElevY?: number;
    cachedElevH?: number;
}

interface SyncPositionCache {
    x: number;
    y: number;
    isoX: number;
    isoY: number;
}

interface SquadRenderCache {
    lastLod: number;
    lastOwnerColor: number;
    lastRingColor: number;
    lastRingAlpha: number;
    lastSelected: boolean;
    lastSoldierCount: number;
    lastCommanderIsoX: number;
    lastCommanderIsoY: number;
    lastFlipped: boolean | undefined;
    gfxDrawn: boolean;
}

export class SquadSystem {
    private readonly context: GameContext<MainScene>;
    private frameIndex: number = 0;
    private destroyed: boolean = false;
    // Stress mode: soldier sprites are hidden exactly once at startup (they never
    // re-render — stress forces LOD_DOT). Avoids re-issuing setVisible(false) on
    // ~10 children × 5000 units every frame.
    private stressSpritesHidden: boolean = false;
    // Public: MainScene.setupStressTest pre-allocates persistent bobs here
    public lodDotBlitter!: Phaser.GameObjects.Blitter;
    private lodRectBlitter!: Phaser.GameObjects.Blitter;
    // Sprite pool keyed by texture key (e.g. 'unit_pikesman')
    private spritePool: Map<string, Phaser.GameObjects.Sprite[]>;
    // Reusable scratch structures to eliminate 60Hz per-frame allocations
    private readonly camCenterScratch = new Phaser.Math.Vector2();
    private readonly syncCache = new WeakMap<GameUnit, SyncPositionCache>();
    private readonly renderCache = new WeakMap<GameUnit, SquadRenderCache>();
    private readonly scratchEllipseX: number[] = [];
    private readonly scratchEllipseY: number[] = [];
    private readonly scratchEllipseVehicle: number[] = [];

    constructor(ctx: GameContext<MainScene> | MainScene) {
        this.context = normalizeGameContext(ctx);
        this.spritePool = new Map();
        // Blitters for batched LOD rendering — each Blitter = 1 GPU draw call for all bobs
        this.lodDotBlitter = this.context.scene.add.blitter(0, 0, 'lod_dot');
        this.lodRectBlitter = this.context.scene.add.blitter(0, 0, 'lod_rect');
        // Set blitter depths once at construction instead of re-applying every frame
        this.lodDotBlitter.setDepth(-10000);
        this.lodRectBlitter.setDepth(-9999);
        if (this.context.scene.worldLayer) {
            this.context.scene.worldLayer.add(this.lodDotBlitter);
            this.context.scene.worldLayer.add(this.lodRectBlitter);
        }
        const shutdownEvent = Phaser.Scenes?.Events?.SHUTDOWN ?? 'shutdown';
        this.context.events?.once?.(shutdownEvent, this.destroy, this);
    }

    public destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;

        const shutdownEvent = Phaser.Scenes?.Events?.SHUTDOWN ?? 'shutdown';
        this.context.events?.off?.(shutdownEvent, this.destroy, this);

        this.lodDotBlitter?.destroy?.();
        this.lodRectBlitter?.destroy?.();

        for (const pool of this.spritePool.values()) {
            for (let i = 0; i < pool.length; i++) {
                pool[i]?.destroy?.();
            }
            pool.length = 0;
        }
        this.spritePool.clear();
        this.scratchEllipseX.length = 0;
        this.scratchEllipseY.length = 0;
        this.scratchEllipseVehicle.length = 0;
        this.frameIndex = 0;
        this.stressSpritesHidden = false;
    }

    /**
     * Get (or lazily create) the sprite pool for a given texture key.
     */
    private getPool(textureKey: string): Phaser.GameObjects.Sprite[] {
        let pool = this.spritePool.get(textureKey);
        if (!pool) {
            pool = [];
            for (let i = 0; i < POOL_INITIAL_SIZE; i++) {
                const sprite = this.context.scene.add.sprite(0, 0, textureKey)
                    .setOrigin(0.5, 1)
                    .setScale(SOLDIER_SPRITE_SCALE)
                    .setVisible(false)
                    .setActive(false);
                this.context.scene.worldLayer?.add(sprite);
                this.context.scene.uiCamera?.ignore(sprite);
                pool.push(sprite);
            }
            this.spritePool.set(textureKey, pool);
        }
        return pool;
    }

    /**
     * Acquire a sprite from the pool. Grows pool if exhausted.
     */
    private acquireSprite(textureKey: string): Phaser.GameObjects.Sprite {
        const pool = this.getPool(textureKey);
        const sprite = pool.pop();
        if (sprite) {
            sprite.setActive(true).setVisible(true);
            return sprite;
        }
        // Pool exhausted — create one more
        const extra = this.context.scene.add.sprite(0, 0, textureKey)
            .setOrigin(0.5, 1)
            .setScale(SOLDIER_SPRITE_SCALE);
        this.context.scene.worldLayer?.add(extra);
        this.context.scene.uiCamera?.ignore(extra);
        return extra;
    }

    /**
     * Return a sprite to the pool for reuse.
     */
    private releaseSprite(sprite: Phaser.GameObjects.Sprite): void {
        if (!sprite) return;
        if (this.destroyed) {
            sprite.destroy?.();
            return;
        }
        sprite.setVisible(false).setActive(false).clearTint();
        const key = sprite.texture?.key;
        if (!key) {
            sprite.destroy?.();
            return;
        }
        let pool = this.spritePool.get(key);
        if (!pool) {
            pool = [];
            this.spritePool.set(key, pool);
        }
        pool.push(sprite);
    }

    public createSquad(unit: Phaser.GameObjects.GameObject, type: UnitType, _owner: number): void {
        if (this.destroyed || !unit) return;
        const stats = getUnitStats(type);
        if (!stats || stats.squadSize <= 1) return;

        const container = this.context.scene.add.container(0, 0);
        this.context.entities.getWorldVisuals().add(container);
        if (this.context.scene.worldLayer) this.context.scene.worldLayer.add(container);
        if (this.context.scene.uiCamera) this.context.scene.uiCamera.ignore(container);

        // Acquire soldier sprites (or pseudo-3D stacked vehicle instances for chariots)
        const textureKey = getTextureKey(type);
        const soldierSprites: Phaser.GameObjects.Sprite[] = [];
        const vehicleSpec = getVehicleStackSpecForUnit(type);
        const vehicleStacks: SpriteStackInstance[] = [];
        const factionColor = typeof this.context.scene.getFactionColor === 'function'
            ? this.context.scene.getFactionColor(_owner)
            : undefined;
        if (vehicleSpec) {
            for (let i = 0; i < stats.squadSize; i++) {
                const stack = createSpriteStack(this.context.scene, vehicleSpec, {
                    parentContainer: container,
                    factionAccentColor: factionColor,
                });
                if (!stack) {
                    for (let j = 0; j < vehicleStacks.length; j++) vehicleStacks[j].destroy();
                    vehicleStacks.length = 0;
                    break;
                }
                vehicleStacks.push(stack);
            }
        }
        if (vehicleStacks.length === 0) {
            for (let i = 0; i < stats.squadSize; i++) {
                const sprite = this.acquireSprite(textureKey);
                soldierSprites.push(sprite);
                container.add(sprite);
            }
        }
        if (vehicleStacks.length > 0) {
            unit.setData('vehicleStacks', vehicleStacks);
        }

        const roleIcon = this.context.scene.add.image(0, -OVERHEAD_ICON_SCREEN_OFFSET, 'unit-icons', getUnitIconFrame(type))
            .setScale(OVERHEAD_ICON_SCREEN_SIZE / OVERHEAD_ICON_SOURCE_SIZE)
            .setVisible(true);
        container.add(roleIcon);

        // Graphics overlay for selection circle only (drawn on top of sprites)
        const gfx = this.context.scene.add.graphics();
        container.add(gfx);

        unit.setData('squadContainer', container);
        unit.setData('squadCurrentCount', stats.squadSize);
        unit.setData('squadMaxCount', stats.squadSize);
        unit.setData('formationAngle', 0);
        unit.setData('squadTextureKey', textureKey);
        unit.setData('soldierSprites', soldierSprites);
        unit.setData('squadRoleIcon', roleIcon);

        this.initializeSoldiers(unit, stats.squadSize, type);

        if (!this.context.scene.worldLayer) this.context.scene.add.existing(container);
    }

    private initializeSoldiers(unit: Phaser.GameObjects.GameObject, count: number, _type: UnitType): void {
        const soldiers: SoldierState[] = [];
        const u = unit as Phaser.GameObjects.Container;

        for (let i = 0; i < count; i++) {
            soldiers.push({
                x: u.x,
                y: u.y,
                z: 0,
                offset: { x: 0, y: 0 },
                mode: SoldierSteeringMode.FORMATION,
                chargeTimer: 0,
                crowdPush: 0
            });
        }
        unit.setData('soldierStates', soldiers);
        this.applyFormation(unit, FormationType.BOX);
    }

    /**
     * Sync squad container positions for ALL units every frame.
     * This is the CHEAP pass — just re-positioning containers based on physics body x/y.
     * Without this, containers hold stale positions from whenever their bucket last ran,
     * causing visual stutter (physics moves the body every frame, container only snaps
     * when SquadSystem's render bucket reaches it).
     */
    public syncPositions(): void {
        if (this.destroyed) return;
        const allUnits = this.context.entities.getUnits().getChildren();
        const unitCount = allUnits.length;
        if (unitCount === 0) return;

        // Stress mode: skip per-unit container repositioning since DOT uses unit.x/y directly
        if (this.context.scene.stressTestConfig) {
            return;
        }

        const terrainSystem = this.context.systems.getTerrainSystem();

        for (let i = 0; i < unitCount; i++) {
            const unit = allUnits[i] as unknown as GameUnit;
            if (!isAliveFiniteUnit(unit)) continue;
            const container = unit.getData('squadContainer') as Phaser.GameObjects.Container | undefined;
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const visual = (unit as any).visual as Phaser.GameObjects.Container | undefined;
            if (!container && !visual) continue;

            let cached = this.syncCache.get(unit);
            let commanderIsoX: number;
            let commanderIsoY: number;
            if (cached && cached.x === unit.x && cached.y === unit.y) {
                commanderIsoX = cached.isoX;
                commanderIsoY = cached.isoY;
            } else {
                const rawH = terrainSystem?.getHeightInterpolated?.(unit.x, unit.y);
                const h = typeof rawH === 'number' && Number.isFinite(rawH) ? rawH : 0;
                commanderIsoX = unit.x - unit.y;
                commanderIsoY = isoElevDepth(unit.x, unit.y, h);
                if (cached) {
                    cached.x = unit.x;
                    cached.y = unit.y;
                    cached.isoX = commanderIsoX;
                    cached.isoY = commanderIsoY;
                } else {
                    cached = { x: unit.x, y: unit.y, isoX: commanderIsoX, isoY: commanderIsoY };
                    this.syncCache.set(unit, cached);
                }
            }

            if (container) {
                if (container.x !== commanderIsoX || container.y !== commanderIsoY) {
                    container.setPosition(commanderIsoX, commanderIsoY);
                }
                if (container.depth !== commanderIsoY) {
                    container.setDepth(commanderIsoY);
                }
            }

            // The interactive commander visual must follow the authoritative unit even
            // while culling hides the rendered squad. Single-entity vehicles (e.g. RAM)
            // also sync their container position and pseudo-3D stack heading here.
            if (visual) {
                if (visual.x !== commanderIsoX || visual.y !== commanderIsoY) {
                    visual.setPosition(commanderIsoX, commanderIsoY);
                }
                if (visual.depth !== commanderIsoY) {
                    visual.setDepth(commanderIsoY);
                }
                const vehicleStack = visual.getData?.('vehicleStack') as SpriteStackInstance | undefined;
                if (vehicleStack && !vehicleStack.isDestroyed()) {
                    const body = unit.body as Phaser.Physics.Arcade.Body | undefined;
                    if (
                        body &&
                        Number.isFinite(body.velocity.x) &&
                        Number.isFinite(body.velocity.y) &&
                        (body.velocity.x * body.velocity.x + body.velocity.y * body.velocity.y) > 16
                    ) {
                        vehicleStack.smoothTurnToWorldHeading(body.velocity.x, body.velocity.y, 0.16);
                    } else if (
                        unit.target &&
                        typeof unit.target.x === 'number' &&
                        typeof unit.target.y === 'number' &&
                        Number.isFinite(unit.target.x) &&
                        Number.isFinite(unit.target.y)
                    ) {
                        vehicleStack.smoothTurnToWorldHeading(unit.target.x - unit.x, unit.target.y - unit.y, 0.16);
                    }
                }
            }
        }
    }

    /**
     * Main squad update - batched and LOD-optimized.
     * Only handles the expensive work: angle transitions, soldier count,
     * and rendering. Position sync is done in syncPositions() above.
     */
    public update(dt?: number): void {
        if (this.destroyed) return;
        // Frame-rate independent time step: falls back to 60 Hz (16.6ms) when dt
        // is absent/non-finite/non-positive and clamps tab-switch spikes to MAX_UPDATE_DT_MS.
        // All lerp factors and turn steps below derive from dtSec so soldiers move identically
        // at 30, 60, or 144 Hz.
        const safeDtMs = typeof dt === 'number' && Number.isFinite(dt) && dt > 0
            ? Math.min(dt, MAX_UPDATE_DT_MS)
            : 16.6;
        const dtSec = safeDtMs / 1000;
        const allUnits = this.context.entities.getUnits().getChildren();
        const unitCount = allUnits.length;
        if (unitCount === 0) return;

        // Stress benchmarks need a complete visible frame, not a bucket of dots
        // that disappears when the blitter is cleared. Normal games retain the
        // budgeted bucket path to spread sprite work across frames.
        const stressMode = !!this.context.scene.stressTestConfig;
        const budget = stressMode
            ? unitCount
            : (unitCount > 800 ? 200 : MAX_SQUADS_PER_FRAME);

        const bucketSize = stressMode
            ? unitCount
            : Math.max(1, Math.ceil(unitCount / Math.ceil(unitCount / budget)));
        const start = stressMode ? 0 : this.frameIndex;
        const end = stressMode ? unitCount : Math.min(start + bucketSize, unitCount);

        const cam = this.context.scene.cameras?.main;
        if (!cam) return;
        const camCenter = cam.getWorldPoint(cam.width / 2, cam.height / 2, this.camCenterScratch) ?? this.camCenterScratch;
        if (!Number.isFinite(camCenter.x) || !Number.isFinite(camCenter.y)) return;
        const zoom = Number.isFinite(cam.zoom) && cam.zoom > 0 ? cam.zoom : 1;
        const inverseZoom = 1 / Math.max(0.1, zoom);
        const roleIconScale = (OVERHEAD_ICON_SCREEN_SIZE / OVERHEAD_ICON_SOURCE_SIZE) * inverseZoom;
        const roleIconY = -OVERHEAD_ICON_SCREEN_OFFSET * inverseZoom;
        const showRoleIcon = !stressMode;
        const terrainSystem = this.context.systems.getTerrainSystem();
        // Scale rotation step by dtSec to keep turn rate frame-rate independent
        const rotationStep = SQUAD_TURN_RATE * dtSec;
        // Frame-rate independent exponential decay for LOD_LOW soldier positions
        const tLow = 1.0 - Math.exp(-SOLDIER_LERP_RATE_IDLE * dtSec);
        // In budgeted mode, only clear blitters at the beginning of a full bucket cycle (start === 0)
        // or when processing all units in a single frame, preventing bobs from disappearing on partial passes (E2).
        const isFullPass = bucketSize >= unitCount;
        if (isFullPass || start === 0) {
            if (!stressMode) this.lodDotBlitter.clear();
            this.lodRectBlitter.clear();
        }

        // Dynamic LOD thresholds: tighten with more units; STRESS MODE forces everything to DOT.
        // Pre-square zoomed thresholds once per frame so per-squad LOD avoids Math.sqrt().
        const lodScale = stressMode ? 0.01 : (unitCount > 800 ? 0.5 : unitCount > 400 ? 0.7 : 1.0);
        const lodFull = LOD_THRESHOLDS[LOD_FULL] * lodScale;
        const lodMed = LOD_THRESHOLDS[LOD_MEDIUM] * lodScale;
        const lodLow = LOD_THRESHOLDS[LOD_LOW] * lodScale;
        const lodFullSq = squaredZoomThreshold(lodFull, zoom);
        const lodMedSq = squaredZoomThreshold(lodMed, zoom);
        const lodLowSq = squaredZoomThreshold(lodLow, zoom);
        const lodFullPlusSq = squaredZoomThreshold(lodFull + LOD_HYSTERESIS_PX, zoom);
        const lodMedPlusSq = squaredZoomThreshold(lodMed + LOD_HYSTERESIS_PX, zoom);
        const lodLowPlusSq = squaredZoomThreshold(lodLow + LOD_HYSTERESIS_PX, zoom);
        const lodFullMinusSq = squaredZoomThreshold(lodFull - LOD_HYSTERESIS_PX, zoom);
        const lodMedMinusSq = squaredZoomThreshold(lodMed - LOD_HYSTERESIS_PX, zoom);
        const lodLowMinusSq = squaredZoomThreshold(lodLow - LOD_HYSTERESIS_PX, zoom);

        // Stress mode forces every squad to LOD_DOT, rendering only every Nth unit.
        // Step the loop by STRESS_RENDER_INTERVAL instead of visiting all 5,000
        // units and skipping 4,750 of them — identical output, ~20x less work.
        const loopStep = stressMode ? STRESS_RENDER_INTERVAL : 1;
        // Stress mode: hide all soldier sprites once, unhide on exit
        if (stressMode && !this.stressSpritesHidden) {
            for (let i = 0; i < allUnits.length; i++) {
                this.hideSquadDetailVisuals(allUnits[i]);
            }
            this.stressSpritesHidden = true;
        } else if (!stressMode && this.stressSpritesHidden) {
            // Exiting stress mode: restore soldier sprites for normal LOD rendering
            this.showAllSoldierSprites();
            this.stressSpritesHidden = false;
        }
        for (let i = start; i < end; i += loopStep) {
            const unit = allUnits[i] as unknown as GameUnit;
            if (!isAliveFiniteUnit(unit)) continue;
            const container = unit.getData('squadContainer') as Phaser.GameObjects.Container;
            if (!container) continue;
            if (!container.visible && !stressMode) continue;

            const dxCam = unit.x - camCenter.x;
            const dyCam = unit.y - camCenter.y;
            // Stress-mode culling avoids updating bobs well outside the camera.
            if (stressMode) {
                if (Math.abs(dxCam) > cam.width * 2 || Math.abs(dyCam) > cam.height * 2) continue;
            }

            // LOD with hysteresis: once a squad crosses a threshold it must move
            // an additional LOD_HYSTERESIS_PX before switching back, preventing
            // violent sprite-popping when camera hovers near a boundary.
            const prevLod = stressMode ? undefined : (unit.getData('squadLod') as number | undefined);
            let lod: number;
            if (stressMode) {
                lod = LOD_DOT;
            } else {
                const distSq = dxCam * dxCam + dyCam * dyCam;
                if (prevLod === undefined) {
                    // First frame: use raw thresholds
                    lod = distSq > lodLowSq ? LOD_DOT
                        : distSq > lodMedSq ? LOD_LOW
                        : distSq > lodFullSq ? LOD_MEDIUM : LOD_FULL;
                } else if (prevLod === LOD_FULL) {
                    lod = distSq > lodLowPlusSq ? LOD_DOT
                        : distSq > lodMedPlusSq ? LOD_LOW
                        : distSq > lodFullPlusSq ? LOD_MEDIUM : LOD_FULL;
                } else if (prevLod === LOD_MEDIUM) {
                    if (distSq < lodFullMinusSq) lod = LOD_FULL;
                    else if (distSq > lodLowPlusSq) lod = LOD_DOT;
                    else if (distSq > lodMedPlusSq) lod = LOD_LOW;
                    else lod = LOD_MEDIUM;
                } else if (prevLod === LOD_LOW) {
                    if (distSq < lodFullMinusSq) lod = LOD_FULL;
                    else if (distSq < lodMedMinusSq) lod = LOD_MEDIUM;
                    else if (distSq > lodLowPlusSq) lod = LOD_DOT;
                    else lod = LOD_LOW;
                } else {
                    // LOD_DOT
                    if (distSq < lodFullMinusSq) lod = LOD_FULL;
                    else if (distSq < lodMedMinusSq) lod = LOD_MEDIUM;
                    else if (distSq < lodLowMinusSq) lod = LOD_LOW;
                    else lod = LOD_DOT;
                }
                if (lod !== prevLod) {
                    unit.setData('squadLod', lod);
                }
            }

            const roleIcon = unit.getData('squadRoleIcon') as Phaser.GameObjects.Image | undefined;
            if (roleIcon) {
                if (roleIcon.scaleX !== roleIconScale || roleIcon.scaleY !== roleIconScale) {
                    roleIcon.setScale(roleIconScale);
                }
                if (roleIcon.y !== roleIconY) {
                    roleIcon.setY(roleIconY);
                }
                if (roleIcon.visible !== showRoleIcon) {
                    roleIcon.setVisible(showRoleIcon);
                }
            }

            const stats = getUnitStats(unit.unitType);
            if (!stats || stats.squadSize <= 1) continue;

            // Stress terrain is intentionally flat; avoid 5,000 height lookups per frame.
            // Reuse commander iso coordinates cached by syncPositions() when unit (x, y) is unchanged.
            let commanderIsoX: number;
            let commanderIsoY: number;
            if (stressMode) {
                commanderIsoX = unit.x;
                commanderIsoY = unit.y;
            } else {
                const cachedSync = this.syncCache.get(unit);
                if (cachedSync && cachedSync.x === unit.x && cachedSync.y === unit.y) {
                    commanderIsoX = cachedSync.isoX;
                    commanderIsoY = cachedSync.isoY;
                } else {
                    const rawH = terrainSystem?.getHeightInterpolated?.(unit.x, unit.y);
                    const h = typeof rawH === 'number' && Number.isFinite(rawH) ? rawH : 0;
                    commanderIsoX = unit.x - unit.y;
                    commanderIsoY = isoElevDepth(unit.x, unit.y, h);
                    if (cachedSync) {
                        cachedSync.x = unit.x;
                        cachedSync.y = unit.y;
                        cachedSync.isoX = commanderIsoX;
                        cachedSync.isoY = commanderIsoY;
                    } else {
                        this.syncCache.set(unit, { x: unit.x, y: unit.y, isoX: commanderIsoX, isoY: commanderIsoY });
                    }
                }
            }

            // LOD_DOT: one bob per squad on dot Blitter (1 draw call for ALL distant squads)
            if (lod === LOD_DOT) {
                const owner = unit.getData('owner') as number;
                const color = this.context.scene.getFactionColor(owner);
                const bob = (stressMode ? unit.getData('stressBob') : undefined) as Phaser.GameObjects.Bob | undefined
                    ?? this.lodDotBlitter.create(commanderIsoX, commanderIsoY);
                bob.x = commanderIsoX;
                bob.y = commanderIsoY;
                bob.tint = color;
                // Soldier state bookkeeping is not part of the stress render benchmark.
                if (!stressMode) {
                    if (prevLod === undefined || prevLod < LOD_LOW) {
                        this.hideSquadDetailVisuals(unit);
                    }
                    const hp = unit.getData('hp') as number;
                    const maxHp = unit.getData('maxHp') as number;
                    const soldiers = unit.getData('soldierStates') as SoldierState[];
                    if (soldiers) {
                        const targetCount = computeSquadTargetCount(hp, maxHp, stats.squadSize);
                        if (soldiers.length > targetCount) soldiers.length = targetCount;
                        else while (soldiers.length < targetCount) soldiers.push({ x: unit.x, y: unit.y, z: 0, offset: { x: (Math.random() - 0.5) * 10, y: (Math.random() - 0.5) * 10 } });
                    }
                }
                continue;
            }

            // LOD_LOW: one bob per visible soldier on rect Blitter
            if (lod === LOD_LOW) {
                const owner = unit.getData('owner') as number;
                const color = this.context.scene.getFactionColor(owner);
                const body = unit.body as Phaser.Physics.Arcade.Body;
                let angle = unit.getData('formationAngle') as number || 0;
                const hasFiniteVel = Boolean(body && Number.isFinite(body.velocity.x) && Number.isFinite(body.velocity.y));
                const isMoving = Boolean(
                    hasFiniteVel && body && (body.velocity.x * body.velocity.x + body.velocity.y * body.velocity.y) > MOVING_SPEED_SQ_THRESHOLD,
                );
                if (isMoving && body) {
                    // Isometric screen-space horizontal velocity: screenVx = vx - vy
                    const screenVx = body.velocity.x - body.velocity.y;
                    unit.setData('screenVx', screenVx);
                    const velAngle = body.velocity.angle();
                    if (Number.isFinite(velAngle)) {
                        angle = Phaser.Math.Angle.RotateTo(angle, velAngle, rotationStep);
                        unit.setData('formationAngle', angle);
                    }
                } else if ((unit.state === UnitState.ATTACKING || unit.state === UnitState.CHASING) && unit.target) {
                    const tgt = unit.target as Phaser.GameObjects.Image;
                    if (Number.isFinite(tgt.x) && Number.isFinite(tgt.y)) {
                        const targetAngle = Phaser.Math.Angle.Between(unit.x, unit.y, tgt.x, tgt.y);
                        const screenVx = (tgt.x - unit.x) - (tgt.y - unit.y);
                        unit.setData('screenVx', screenVx);
                        if (Number.isFinite(targetAngle)) {
                            angle = Phaser.Math.Angle.RotateTo(angle, targetAngle, rotationStep);
                            unit.setData('formationAngle', angle);
                        }
                    }
                }
                const hp = unit.getData('hp') as number;
                const maxHp = unit.getData('maxHp') as number;
                const soldiers = unit.getData('soldierStates') as SoldierState[];
                if (!soldiers) continue;
                const targetCount = computeSquadTargetCount(hp, maxHp, stats.squadSize);
                if (soldiers.length > targetCount) soldiers.length = targetCount;
                else while (soldiers.length < targetCount) soldiers.push({ x: unit.x, y: unit.y, z: 0, offset: { x: (Math.random() - 0.5) * 10, y: (Math.random() - 0.5) * 10 } });
                const cos = Math.cos(angle);
                const sin = Math.sin(angle);
                const step = LOD_FACTORS[LOD_LOW];
                for (let j = 0; j < soldiers.length; j += step) {
                    const soldier = soldiers[j];
                    const sdx = soldier.offset.x * cos - soldier.offset.y * sin;
                    const sdy = soldier.offset.x * sin + soldier.offset.y * cos;
                    const targetSX = unit.x + sdx;
                    const targetSY = unit.y + sdy;
                    soldier.x = Number.isFinite(soldier.x) ? Phaser.Math.Linear(soldier.x, targetSX, tLow) : targetSX;
                    soldier.y = Number.isFinite(soldier.y) ? Phaser.Math.Linear(soldier.y, targetSY, tLow) : targetSY;
                    soldier.z = 0;
                    let sh: number;
                    if (soldier.cachedElevH !== undefined && soldier.cachedElevX === soldier.x && soldier.cachedElevY === soldier.y) {
                        sh = soldier.cachedElevH;
                    } else {
                        const rawSh = terrainSystem?.getHeightInterpolated?.(soldier.x, soldier.y);
                        sh = typeof rawSh === 'number' && Number.isFinite(rawSh) ? rawSh : 0;
                        soldier.cachedElevX = soldier.x;
                        soldier.cachedElevY = soldier.y;
                        soldier.cachedElevH = sh;
                    }
                    const bob = this.lodRectBlitter.create(soldier.x - soldier.y, isoElevDepth(soldier.x, soldier.y, sh));
                    if (bob) {
                        bob.tint = color;
                    }
                }
                // Hide close-range visuals once when transitioning into LOW LOD
                if (prevLod === undefined || prevLod < LOD_LOW) {
                    this.hideSquadDetailVisuals(unit);
                }
                continue;
            }

            // LOD_FULL/MEDIUM: sprite-based soldier rendering
            const body = unit.body as Phaser.Physics.Arcade.Body;
            let angle = unit.getData('formationAngle') as number || 0;
            const hasFiniteVel = Boolean(body && Number.isFinite(body.velocity.x) && Number.isFinite(body.velocity.y));
            const isMoving = Boolean(
                hasFiniteVel && body && (body.velocity.x * body.velocity.x + body.velocity.y * body.velocity.y) > MOVING_SPEED_SQ_THRESHOLD,
            );
            if (isMoving && body) {
                // Isometric screen-space horizontal velocity: screenVx = vx - vy
                const screenVx = body.velocity.x - body.velocity.y;
                unit.setData('screenVx', screenVx);
                const targetAngle = body.velocity.angle();
                if (Number.isFinite(targetAngle)) {
                    angle = Phaser.Math.Angle.RotateTo(angle, targetAngle, rotationStep);
                    unit.setData('formationAngle', angle);
                }
            } else if ((unit.state === UnitState.ATTACKING || unit.state === UnitState.CHASING) && unit.target) {
                const tgt = unit.target as Phaser.GameObjects.Image;
                if (Number.isFinite(tgt.x) && Number.isFinite(tgt.y)) {
                    const targetAngle = Phaser.Math.Angle.Between(unit.x, unit.y, tgt.x, tgt.y);
                    const screenVx = (tgt.x - unit.x) - (tgt.y - unit.y);
                    unit.setData('screenVx', screenVx);
                    if (Number.isFinite(targetAngle)) {
                        angle = Phaser.Math.Angle.RotateTo(angle, targetAngle, rotationStep);
                        unit.setData('formationAngle', angle);
                    }
                }
            }
            const hp = unit.getData('hp') as number;
            const maxHp = unit.getData('maxHp') as number;
            const targetCount = computeSquadTargetCount(hp, maxHp, stats.squadSize);
            const soldiers = unit.getData('soldierStates') as SoldierState[] | undefined;
            if (!soldiers) continue;
            if (soldiers.length !== targetCount) {
                if (soldiers.length > targetCount) soldiers.length = targetCount;
                else while (soldiers.length < targetCount) soldiers.push({ x: unit.x, y: unit.y, z: 0, offset: { x: (Math.random() - 0.5) * 10, y: (Math.random() - 0.5) * 10 } });
            }
            this.updateSoldierModes(unit);
            this.renderSquad(unit, soldiers, angle, isMoving, lod, commanderIsoX, commanderIsoY, dtSec, terrainSystem);
        }

        // Advance frame bucket
        this.frameIndex += bucketSize;
        if (this.frameIndex >= allUnits.length) {
            this.frameIndex = 0;
        }
    }

    /**
     * Hide all soldier sprites for a unit (when using Blitter LODs).
     */
    private hideSoldierSprites(unit: GameUnit | Phaser.GameObjects.GameObject): void {
        const sprites = unit.getData('soldierSprites') as Phaser.GameObjects.Sprite[] | undefined;
        if (sprites) {
            for (let i = 0; i < sprites.length; i++) {
                if (sprites[i].visible !== false) {
                    sprites[i].setVisible(false);
                }
            }
        }
        const stacks = unit.getData('vehicleStacks') as SpriteStackInstance[] | undefined;
        if (stacks) {
            for (let i = 0; i < stacks.length; i++) {
                stacks[i].setVisible(false);
            }
        }
    }

    /**
     * Hide close-range squad visuals (soldier sprites, vehicle stacks, and the
     * container's Graphics overlay) when transitioning into Blitter LODs.
     */
    private hideSquadDetailVisuals(unit: GameUnit | Phaser.GameObjects.GameObject): void {
        this.hideSoldierSprites(unit);
        const container = unit.getData('squadContainer') as Phaser.GameObjects.Container | undefined;
        if (container && container.length > 0) {
            const gfx = container.getAt(container.length - 1) as Phaser.GameObjects.Graphics | undefined;
            gfx?.clear?.();
        }
        const rCache = this.renderCache.get(unit as GameUnit);
        if (rCache) {
            rCache.gfxDrawn = false;
        }
    }

    /**
     * One-shot restore of live soldier sprites and vehicle stacks when exiting stress mode.
     * Bounds visibility to current soldierStates.length and invalidates cached LOD/Graphics state.
     */
    private showAllSoldierSprites(): void {
        const allUnits = this.context.entities.getUnits().getChildren();
        for (let i = 0; i < allUnits.length; i++) {
            const unit = allUnits[i] as unknown as GameUnit;
            const soldiers = unit.getData('soldierStates') as SoldierState[] | undefined;
            const liveCount = soldiers ? soldiers.length : Number.POSITIVE_INFINITY;
            const sprites = unit.getData('soldierSprites') as Phaser.GameObjects.Sprite[] | undefined;
            if (sprites) {
                const showLimit = Math.min(sprites.length, liveCount);
                for (let j = 0; j < sprites.length; j++) {
                    const shouldShow = j < showLimit;
                    if (sprites[j].visible !== shouldShow) {
                        sprites[j].setVisible(shouldShow);
                    }
                }
            }
            const stacks = unit.getData('vehicleStacks') as SpriteStackInstance[] | undefined;
            if (stacks) {
                const showLimit = Math.min(stacks.length, liveCount);
                for (let j = 0; j < stacks.length; j++) {
                    stacks[j].setVisible(j < showLimit);
                }
            }
            unit.setData('squadLod', undefined);
            const rCache = this.renderCache.get(unit);
            if (rCache) {
                rCache.gfxDrawn = false;
            }
        }
    }

    /**
     * Render a squad with LOD-specific optimizations.
     * LOD_FULL/MEDIUM now use Sprite-based soldier rendering instead of Graphics draw calls.
     */
    private renderSquad(
        unit: GameUnit,
        soldiers: SoldierState[],
        angle: number,
        isMoving: boolean,
        lod: number,
        commanderIsoX: number,
        commanderIsoY: number,
        dtSec: number = 0.0166,
        terrainSystem = this.context.systems.getTerrainSystem()
    ): void {
        const isStress = !!this.context.scene.stressTestConfig;

        // Stress-mode cache: when squads are stationary, avoid redundant redraws
        // Stress-mode cache: when squads are stationary, avoid redundant redraws.
        // Include modifiedOffset in signature so liquid combat deformation triggers redraws.
        if (isStress && !isMoving) {
            const angleKey = Math.round((angle / Math.PI) * 16);
            const owner = unit.getData('owner') as number;
            const mo = unit.modifiedOffset;
            const deformKey = mo ? `${Math.round(mo.x)}|${Math.round(mo.y)}` : '0|0';
            const sig = `${lod}|${angleKey}|${soldiers.length}|${owner}|${deformKey}`;
            const lastSig = unit.getData('stressSquadSig') as string | undefined;
            if (lastSig === sig) {
                return;
            }
            unit.setData('stressSquadSig', sig);
        }

        const owner = unit.getData('owner') as number;
        const color = this.context.scene.getFactionColor(owner);
        const soldierSprites = unit.getData('soldierSprites') as Phaser.GameObjects.Sprite[] | undefined;
        const vehicleStacks = unit.getData('vehicleStacks') as SpriteStackInstance[] | undefined;

        // Selection circle & owner marker Graphics overlay (redraw only when visual state changes)
        const container = unit.getData('squadContainer') as Phaser.GameObjects.Container;
        const gfx = container.length > 0
            ? (container.getAt(container.length - 1) as Phaser.GameObjects.Graphics | undefined)
            : undefined;
        let ringColor = 0xffffff;
        let ringAlpha = 0.8;
        const state = unit.state as UnitState;
        const inContact = state === UnitState.ATTACKING || state === UnitState.CHASING || state === UnitState.ATTACK_MOVE;
        if (inContact) {
            ringColor = 0xef4444;
            ringAlpha = 0.9;
        } else if (unit.path && unit.pathStep < unit.path.length) {
            ringColor = 0xf59e0b;
            ringAlpha = 0.8;
        }
        const isSelected = Boolean(unit.isSelected);

        let rCache = this.renderCache.get(unit);
        if (!rCache) {
            rCache = {
                lastLod: -1,
                lastOwnerColor: -1,
                lastRingColor: -1,
                lastRingAlpha: -1,
                lastSelected: false,
                lastSoldierCount: -1,
                lastCommanderIsoX: Number.NaN,
                lastCommanderIsoY: Number.NaN,
                lastFlipped: undefined,
                gfxDrawn: false,
            };
            this.renderCache.set(unit, rCache);
        }

        // Hoist squad-invariant values outside the per-soldier loop
        const step = LOD_FACTORS[lod];
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const rawMo = unit.modifiedOffset;
        const mo = rawMo && Number.isFinite(rawMo.x) && Number.isFinite(rawMo.y) ? rawMo : undefined;
        const fLen = mo ? Math.sqrt(mo.x * mo.x + mo.y * mo.y) : 0;
        const rawNow = this.context.scene.time.now;
        const now = Number.isFinite(rawNow) ? rawNow : 0;
        // Frame-rate independent exponential decay: t = 1.0 - Math.exp(-lambda * dtSec)
        // Ensures smooth soldier motion at 30, 60, or 144 Hz without frame-rate dependency.
        const lambda = lod === LOD_MEDIUM ? SOLDIER_LERP_RATE_MEDIUM : (isMoving ? SOLDIER_LERP_RATE : SOLDIER_LERP_RATE_IDLE);
        const t = 1.0 - Math.exp(-lambda * dtSec);
        const zT = (lod === LOD_FULL && !isMoving) ? (1.0 - Math.exp(-SOLDIER_Z_LERP_RATE * dtSec)) : 0;
        const body = unit.body as Phaser.Physics.Arcade.Body | undefined;

        let vehicleTargetIsoAngle = 0;
        let vehicleTurnRate = 0;
        if (vehicleStacks && vehicleStacks.length > 0) {
            const velIsoAngle = (body && isMoving)
                ? worldVectorToIsoAngle(body.velocity.x, body.velocity.y)
                : null;
            vehicleTargetIsoAngle = velIsoAngle ?? worldAngleToIsoAngle(angle);
            vehicleTurnRate = Math.max(0.2, dtSec * 10);
        }

        // Isometric screen-space horizontal velocity: screenVx = vx - vy (or screen dir from angle)
        // In 2:1 isometric diamond projection, screenX = cartX - cartY. Checking screenVx < 0
        // rather than Cartesian vx < 0 prevents units moonwalking diagonally backwards.
        let isFlipped: boolean;
        if (body && isMoving && (body.velocity.x !== 0 || body.velocity.y !== 0)) {
            isFlipped = (body.velocity.x - body.velocity.y) < 0;
        } else {
            const screenVx = unit.getData('screenVx') as number | undefined;
            if (screenVx !== undefined && screenVx !== 0) {
                isFlipped = screenVx < 0;
            } else {
                // Direction from Cartesian angle projected into isometric screen space
                isFlipped = (cos - sin) < 0;
            }
        }

        const flipChanged = rCache.lastFlipped !== isFlipped;
        let gfxDirty =
            !rCache.gfxDrawn ||
            rCache.lastLod !== lod ||
            rCache.lastOwnerColor !== color ||
            rCache.lastRingColor !== ringColor ||
            rCache.lastRingAlpha !== ringAlpha ||
            rCache.lastSelected !== isSelected ||
            rCache.lastSoldierCount !== soldiers.length ||
            rCache.lastCommanderIsoX !== commanderIsoX ||
            rCache.lastCommanderIsoY !== commanderIsoY;

        let ellipseCount = 0;
        const ellipseX = this.scratchEllipseX;
        const ellipseY = this.scratchEllipseY;
        const ellipseVehicle = this.scratchEllipseVehicle;

        // Position soldier sprites
        for (let i = 0; i < soldiers.length; i++) {
            const soldier = soldiers[i];
            const prevX = soldier.x;
            const prevY = soldier.y;
            const prevZ = soldier.z;

            // Base formation offset + liquid combat deformation (projected per-soldier)
            let deformX = 0;
            let deformY = 0;
            if (mo) {
                // World-space soldier offset from formation origin
                const sox = soldier.offset.x * cos - soldier.offset.y * sin;
                const soy = soldier.offset.x * sin + soldier.offset.y * cos;
                const soLen = Math.sqrt(sox * sox + soy * soy);
                if (soLen > 1 && fLen > 1) {
                    // Front-rank soldiers (offset aligned with force) deform most
                    const weight = 0.5 + 0.5 * Math.max(-1, Math.min(1, (sox * mo.x + soy * mo.y) / (soLen * fLen)));
                    deformX = mo.x * weight;
                    deformY = mo.y * weight;
                } else {
                    deformX = mo.x;
                    deformY = mo.y;
                }
            }

            // Soldier-melee deformation: charge impulse, crowd-push, combat clustering
            let meleeDeformX = 0;
            let meleeDeformY = 0;
            let spacingScale = 1.0;
            const mode = soldier.mode ?? SoldierSteeringMode.FORMATION;
            if (mode === SoldierSteeringMode.COMBAT) {
                // Combat clustering: tighter spacing
                spacingScale = 0.5;
                // Charge impulse surge: forward along contact direction
                if (soldier.chargeTimer && soldier.chargeTimer > 0) {
                    const chargeRatio = soldier.chargeTimer / CHARGE_IMPULSE_DURATION_MS;
                    meleeDeformX = deformX * chargeRatio * CHARGE_THRUST_RATIO;
                    meleeDeformY = deformY * chargeRatio * CHARGE_THRUST_RATIO;
                    soldier.chargeTimer = Math.max(0, soldier.chargeTimer - CHARGE_TIMER_DECAY_MS);
                }
                // Per-soldier sinusoidal jitter (chaos) – only when no external deformation
                if (deformX === 0 && deformY === 0) {
                    const phase = soldier.phase ?? Math.random() * Math.PI * 2;
                    soldier.phase = phase;
                    const jitter = Math.sin(now / COMBAT_JITTER_PERIOD_MS + phase) * COMBAT_JITTER_AMPLITUDE;
                    meleeDeformX += jitter * 0.5;
                    meleeDeformY += jitter * 0.5;
                }
            } else {
                // Formation mode: crowd-push from rear ranks
                if (soldier.crowdPush && soldier.crowdPush > 0) {
                    meleeDeformX = cos * soldier.crowdPush * CROWD_PUSH_FORWARD_RATIO;
                    meleeDeformY = sin * soldier.crowdPush * CROWD_PUSH_FORWARD_RATIO;
                }
            }

            const baseX = soldier.offset.x * spacingScale + deformX + meleeDeformX;
            const baseY = soldier.offset.y * spacingScale + deformY + meleeDeformY;
            const dx = baseX * cos - baseY * sin;
            const dy = baseX * sin + baseY * cos;
            const targetX = unit.x + dx;
            const targetY = unit.y + dy;

            if (!Number.isFinite(soldier.x) || !Number.isFinite(soldier.y)) {
                soldier.x = targetX;
                soldier.y = targetY;
            } else {
                const dtx = targetX - soldier.x;
                const dty = targetY - soldier.y;
                if (!isMoving && (dtx * dtx + dty * dty) < 0.0025) {
                    // Convergence: snap to exact target so idle soldiers stop shimmering
                    soldier.x = targetX;
                    soldier.y = targetY;
                } else {
                    soldier.x = Phaser.Math.Linear(soldier.x, targetX, t);
                    soldier.y = Phaser.Math.Linear(soldier.y, targetY, t);
                }
            }

            // Walking animation (skip for low LOD)
            if (lod === LOD_FULL && isMoving) {
                soldier.z = Math.abs(Math.sin((now / 150) + i)) * 3;
            } else if (lod === LOD_FULL) {
                if (Number.isFinite(soldier.z) && soldier.z > 0.001) {
                    soldier.z = Phaser.Math.Linear(soldier.z, 0, zT);
                } else {
                    soldier.z = 0;
                }
            } else {
                soldier.z = 0; // No bounce for distant squads
            }

            if (soldier.x !== prevX || soldier.y !== prevY || soldier.z !== prevZ) {
                gfxDirty = true;
            }

            // Determine visibility based on LOD step
            const visible = (i % step === 0);
            const vehicleStack = vehicleStacks?.[i];
            if (vehicleStack) {
                if (!visible) {
                    vehicleStack.setVisible(false);
                    continue;
                }
                let sh: number;
                if (soldier.cachedElevH !== undefined && soldier.cachedElevX === soldier.x && soldier.cachedElevY === soldier.y) {
                    sh = soldier.cachedElevH;
                } else {
                    const rawSh = terrainSystem?.getHeightInterpolated?.(soldier.x, soldier.y);
                    sh = typeof rawSh === 'number' && Number.isFinite(rawSh) ? rawSh : 0;
                    soldier.cachedElevX = soldier.x;
                    soldier.cachedElevY = soldier.y;
                    soldier.cachedElevH = sh;
                }
                const relX = (soldier.x - soldier.y) - commanderIsoX;
                const relY = isoElevDepth(soldier.x, soldier.y, sh) - commanderIsoY - soldier.z * 0.5;
                vehicleStack.setPosition(relX, relY);
                vehicleStack.smoothTurnToIsoAngle(vehicleTargetIsoAngle, vehicleTurnRate);
                vehicleStack.setVisible(true);
                ellipseX[ellipseCount] = relX;
                ellipseY[ellipseCount] = relY + 6;
                ellipseVehicle[ellipseCount] = 1;
                ellipseCount++;
                continue;
            }

            const sprite = soldierSprites?.[i];
            if (!sprite) continue;

            if (!visible) {
                if (sprite.visible !== false) {
                    sprite.setVisible(false);
                    gfxDirty = true;
                }
                continue;
            }

            // Position sprite relative to container (container is at commanderIso)
            // Use getHeightInterpolated (cached per stationary soldier) to eliminate 8px tile popping
            let sh: number;
            if (soldier.cachedElevH !== undefined && soldier.cachedElevX === soldier.x && soldier.cachedElevY === soldier.y) {
                sh = soldier.cachedElevH;
            } else {
                const rawSh = terrainSystem?.getHeightInterpolated?.(soldier.x, soldier.y);
                sh = typeof rawSh === 'number' && Number.isFinite(rawSh) ? rawSh : 0;
                soldier.cachedElevX = soldier.x;
                soldier.cachedElevY = soldier.y;
                soldier.cachedElevH = sh;
            }
            const relX = (soldier.x - soldier.y) - commanderIsoX;
            const relY = isoElevDepth(soldier.x, soldier.y, sh) - commanderIsoY - soldier.z;
            if (sprite.x !== relX || sprite.y !== relY) {
                sprite.setPosition(relX, relY);
                gfxDirty = true;
            }
            if (flipChanged || sprite.flipX !== isFlipped) {
                sprite.setFlipX(isFlipped);
            }
            // Depth controlled by container depth (set in syncPositions); no per-child setDepth needed
            // Detailed painted sprites must keep their material colors: tinting the whole
            // texture multiplies skin and shadow pixels into near-black. A small owner-
            // colored marker at the soldier's feet carries faction identity instead.
            if (sprite.isTinted) {
                sprite.clearTint();
            }
            if (sprite.visible !== true) {
                sprite.setVisible(true);
                gfxDirty = true;
            }
            ellipseX[ellipseCount] = relX;
            ellipseY[ellipseCount] = relY + 4;
            ellipseVehicle[ellipseCount] = 0;
            ellipseCount++;
        }

        // Hide extra sprites beyond current soldier count
        if (soldierSprites) {
            for (let i = soldiers.length; i < soldierSprites.length; i++) {
                if (soldierSprites[i].visible !== false) {
                    soldierSprites[i].setVisible(false);
                    gfxDirty = true;
                }
            }
        }
        if (vehicleStacks) {
            for (let i = soldiers.length; i < vehicleStacks.length; i++) {
                vehicleStacks[i].setVisible(false);
            }
        }

        rCache.lastFlipped = isFlipped;

        if (gfxDirty && gfx) {
            gfx.clear();
            if (isSelected) {
                const stats = getUnitStats(unit.unitType);
                if (stats) {
                    gfx.lineStyle(2, ringColor, ringAlpha);
                    const radius = Math.sqrt(stats.squadSize) * (stats.squadSpacing || 10) * 0.7 * WORLD_CHARACTER_SCALE;
                    gfx.strokeEllipse(0, 0, radius * 2.5, radius * 1.5);
                }
            }
            if (ellipseCount > 0) {
                gfx.fillStyle(color, 0.9);
                for (let k = 0; k < ellipseCount; k++) {
                    if (ellipseVehicle[k] === 1) {
                        gfx.fillEllipse(ellipseX[k], ellipseY[k], 6, 3);
                    } else {
                        gfx.fillEllipse(ellipseX[k], ellipseY[k], 4, 2);
                    }
                }
            }
            rCache.lastLod = lod;
            rCache.lastOwnerColor = color;
            rCache.lastRingColor = ringColor;
            rCache.lastRingAlpha = ringAlpha;
            rCache.lastSelected = isSelected;
            rCache.lastSoldierCount = soldiers.length;
            rCache.lastCommanderIsoX = commanderIsoX;
            rCache.lastCommanderIsoY = commanderIsoY;
            rCache.gfxDrawn = true;
        }
    }

    public destroySquad(unit: Phaser.GameObjects.GameObject): void {
        if (!unit) return;
        this.syncCache.delete(unit as unknown as GameUnit);
        this.renderCache.delete(unit as unknown as GameUnit);
        const soldierSprites = unit.getData('soldierSprites') as Phaser.GameObjects.Sprite[] | undefined;
        const container = unit.getData('squadContainer') as Phaser.GameObjects.Container | undefined;
        if (soldierSprites) {
            for (const sprite of soldierSprites) {
                container?.remove(sprite);
                this.releaseSprite(sprite);
            }
            unit.setData('soldierSprites', null);
        }
        const vehicleStacks = unit.getData('vehicleStacks') as SpriteStackInstance[] | undefined;
        if (vehicleStacks) {
            for (const stack of vehicleStacks) {
                stack.destroy();
            }
            unit.setData('vehicleStacks', null);
        }
        if (container) {
            container.destroy();
            unit.setData('squadContainer', null);
        }
        unit.setData('squadRoleIcon', null);
        unit.setData('soldierStates', null);
        unit.setData('squadLod', undefined);
        const uiIndicator = unit.getData('uiIndicatorContainer') as Phaser.GameObjects.Container | undefined;
        if (uiIndicator) {
            uiIndicator.destroy();
            unit.setData('uiIndicatorContainer', null);
        }
    }

    public applyFormation(unit: GameUnit | Phaser.GameObjects.GameObject, formationType: FormationType): void {
        if (!unit) return;
        const soldiers = unit.getData('soldierStates') as SoldierState[];
        if (!soldiers || soldiers.length === 0) return;

        const count = soldiers.length;
        const stats = getUnitStats(unit.getData('unitType'));
        const spacing = (stats?.squadSpacing || 10) * WORLD_CHARACTER_SCALE;

        const offsets = FormationSystem.getFormationOffsets(formationType, count, spacing);

        for (let i = 0; i < count; i++) {
            if (i < offsets.length) {
                const offset = soldiers[i].offset;
                if (offset) {
                    offset.x = offsets[i].x;
                    offset.y = offsets[i].y;
                } else {
                    soldiers[i].offset = { x: offsets[i].x, y: offsets[i].y };
                }
            }
        }
    }

    /**
     * Update per-soldier steering mode based on combat state and front rank.
     */
    public updateSoldierModes(unit: GameUnit): void {
        if (!unit) return;
        const soldiers = unit.getData('soldierStates') as SoldierState[];
        if (!soldiers) return;
        const target = unit.target as Phaser.GameObjects.Image | null;
        if (!target) {
            // No target – all soldiers stay in formation mode with zero residual crowd push.
            for (let i = 0; i < soldiers.length; i++) {
                soldiers[i].mode = SoldierSteeringMode.FORMATION;
                soldiers[i].crowdPush = 0;
            }
            return;
        }
        const dirX = target.x - unit.x;
        const dirY = target.y - unit.y;
        const lenSq = dirX * dirX + dirY * dirY;
        if (!Number.isFinite(lenSq)) {
            for (let i = 0; i < soldiers.length; i++) {
                soldiers[i].mode = SoldierSteeringMode.FORMATION;
                soldiers[i].crowdPush = 0;
            }
            return;
        }
        const invLen = lenSq > 0 ? 1 / Math.sqrt(lenSq) : 0;
        const normX = dirX * invLen;
        const normY = dirY * invLen;

        const formationAngle = (unit.getData('formationAngle') as number | undefined) || 0;
        const cos = Math.cos(formationAngle);
        const sin = Math.sin(formationAngle);
        for (let i = 0; i < soldiers.length; i++) {
            const s = soldiers[i];
            // Rotate soldier offset into world space
            const wx = s.offset.x * cos - s.offset.y * sin;
            const wy = s.offset.x * sin + s.offset.y * cos;
            const distSq = wx * wx + wy * wy;
            if (distSq >= FRONT_RANK_RADIUS_SQ) {
                s.mode = SoldierSteeringMode.FORMATION;
                s.crowdPush = 0;
                continue;
            }
            const dot = wx * normX + wy * normY;
            if (dot > 0) {
                s.mode = SoldierSteeringMode.COMBAT;
                s.crowdPush = 0;
            } else {
                s.mode = SoldierSteeringMode.FORMATION;
                // Crowd-push weight: rear ranks push forward through front line
                s.crowdPush = (FRONT_RANK_RADIUS - Math.sqrt(distSq)) * CROWD_PUSH_SCALE;
            }
        }
    }
}
