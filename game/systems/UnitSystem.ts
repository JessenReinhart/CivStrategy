import Phaser from 'phaser';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { UnitType, UnitState, FormationType, UnitStance, GameUnit, DamageableTarget, AnimalData, DamageType, DamageProfile, ArmorProfile, UnitAbility, BuildingType } from '../../types';
import { UNIT_SPEED, UNIT_STATS, UNIT_VISION, FORMATION_BONUSES, STANCE_TETHER_RADIUS, computeDamage, scaleDamageProfile, FACTION_BONUSES, TERRAIN_CONFIG, ABILITY_CONFIG, UNIT_ABILITIES, WALL_DEFENSE_BONUS, WALL_MELEE_PENALTY, WALL_PROXIMITY_RADIUS, RAM_VS_WALL_MULTIPLIER, SEP_COMBAT, CHARGE_IMPULSE, CHARGE_IMPULSE_DURATION_MS, ATTACK_MOVE_SCAN_INTERVAL } from '../../constants';

import { toIso, toIsoElev } from '../utils/iso';
import { releaseToBoundedPool } from '../utils/boundedPool';
import { SoldierState } from './SquadSystem';
import { FormationSystem, type DragFormationPlan } from './FormationSystem';
import {
    clampPhysicsDtSec,
    computeArriveVelocity,
    computeDirectionalCombat,
    computePriorityAvoidance,
    computeSkirmishRetreatVector,
    getUnitPhysicsProfile,
    resolveChargeImpact,
    rotateAngleToward,
    stepKinematicVelocity,
    updateChargeMomentum,
    type Vec2Out,
} from './UnitPhysicsEngine';
import { evaluateAbilityReadiness } from './abilityActivation';
import {
  findResumePathStep,
  shouldRepathChase,
  stalePathAction,
  pathEndNearTarget,
} from '../utils/combatPath';

/**
 * UnitSystem - Optimized for Annihilation-scale (thousands+ units).
 * 
 * Key optimizations:
 * - SpatialHash for O(1) neighbor queries instead of O(n²) iteration
 * - Bucket-based update scheduling: units spread across frames
 * - Scan throttling: combat units scan every 16 ticks, non-combat less frequently
 * - Simplified distant-unit logic (LOD for game logic)
 * - Batch path recalculation using spatial coherence
 */

const SCAN_INTERVAL_COMBAT = 500;   // ms between target scans for combat units
const _SCAN_INTERVAL_IDLE = 1000;     // ms between scans for idle units
const _PATH_RECALC_INTERVAL = 2000;   // ms between path recalculations
const SEPARATION_INTERVAL = 3;       // frames between separation checks
const STALE_PATH_LIFETIME = 5000;    // ms before a path is considered stale

/** All trainable military unit types — used for combat eligibility, targeting, selection, path viz. */
const COMBAT_UNIT_TYPES: UnitType[] = [
    UnitType.PIKESMAN, UnitType.ARCHER, UnitType.CAVALRY, UnitType.LEGION,
    UnitType.SLINGER, UnitType.AXEMAN, UnitType.HOPLITE, UnitType.CHARIOT, UnitType.RAM,
];
const COMBAT_UNIT_TYPE_SET: ReadonlySet<UnitType> = new Set(COMBAT_UNIT_TYPES);
const FLOW_FIELD_THRESHOLD = 12;     // min units to trigger flow field instead of individual paths
const FLOW_STEER_INTERVAL = 32;    // ms between flow direction updates per unit (snappy 30Hz)
const MAX_ENGAGE_PER_TARGET = 3;    // max friendly units engaging the same enemy before spread kicks in

/**
 * Safety ceiling for liquid-combat velocity clamping. Raised above 200 so fast
 * cavalry/chariots in Wedge formation retain their paved-road corridor bonus
 * while runaway separation/pressure impulses remain bounded.
 */
export const MAX_LIQUID_UNIT_SPEED = 260;

export function computeUnitMoveSpeed(
    baseSpeed: number,
    formationMultiplier: number,
    terrainModifier: number,
    researchMoveMult: number,
): number {
    const safeBase = Number.isFinite(baseSpeed) && baseSpeed > 0 ? baseSpeed : 100;
    const safeFormation = Number.isFinite(formationMultiplier) && formationMultiplier > 0 ? formationMultiplier : 1;
    const safeTerrain = Number.isFinite(terrainModifier) && terrainModifier > 0 ? terrainModifier : 1;
    const safeResearch = Number.isFinite(researchMoveMult) && researchMoveMult > 0 ? researchMoveMult : 1;
    return safeBase * safeFormation * safeTerrain * safeResearch;
}

/**
 * Diegetic movement-path tint: emergent road corridors read warm gold so
 * players can immediately see when an army route uses Living City streets.
 */
export function resolvePathOverlayColor(maxRoadTier: number): number {
    if (maxRoadTier >= 2) return 0xfbbf24;
    if (maxRoadTier >= 1) return 0xfde68a;
    return 0xffffff;
}

interface StressEmitter extends Phaser.GameObjects.GameObject {
    start?: () => void;
    stop?: () => void;
    setPosition?: (x: number, y: number) => void;
    setVisible?: (visible: boolean) => StressEmitter;
    setDepth?: (depth: number) => StressEmitter;
}

interface StressProjectile {
    arrow: Phaser.GameObjects.Rectangle;
    emitter: StressEmitter;

    originX: number;
    originY: number;
    targetX: number;
    targetY: number;

    // Quadratic bezier points in iso-screen space (2D)
    p0x: number; p0y: number;
    p1x: number; p1y: number;
    p2x: number; p2y: number;

    startAt: number; // ms in simulation time
    duration: number; // ms

    dmg: number;
    takeDamage: (amt: number) => void;

    started: boolean;
    finished: boolean;
}

interface StressLunge {
    visual: Phaser.GameObjects.GameObject;
    startX: number;
    startY: number;
    endX: number;
    endY: number;

    startAt: number;
    duration: number;
    unitRef: GameUnit;
}

interface SpatialHashQueryLike {
    query: (x: number, y: number, radius: number) => unknown[];
    queryInto?: <T = unknown>(x: number, y: number, radius: number, out: T[]) => T[];
}

export class UnitSystem {
    private _context?: GameContext<MainScene>;
    private get context(): GameContext<MainScene> {
        if (!this._context) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const legacyScene = (this as any).scene;
            this._context = normalizeGameContext(legacyScene ?? {});
        }
        return this._context;
    }
    private set context(ctx: GameContext<MainScene>) {
        this._context = ctx;
    }
    private pathGraphics: Phaser.GameObjects.Graphics;
    private debugGraphics: Phaser.GameObjects.Graphics;

    private activeStressProjectiles: StressProjectile[] = [];
    private activeStressLunges: StressLunge[] = [];

    private arrowPool: Phaser.GameObjects.Rectangle[] = [];
    private emitterPool: StressEmitter[] = [];

    private projectilePoolMax: number = 600;
    private lungeDurationMs: number = 100;

    public currentFormation: FormationType = FormationType.BOX;
    public currentStance: UnitStance = UnitStance.HOLD;
    public formationLocked: boolean = false;
    public runModeDefault: boolean = false;

    // Per-frame update budget
    private maxUnitsPerFrame: number = 300;
    private updateIndex: number = 0;
    private separationFrame: number = 0;
    private currentDtSec: number = 1 / 60;
    // Monotonic order priority token for reciprocal collision avoidance
    private nextOrderSeq: number = 1;
    // E4: monotonic token for stale async path-request cancellation.
    private nextPendingPathId: number = 1;
    // Zero-allocation scratch vectors for kinematic physics & avoidance
    private readonly arriveVelScratch: Vec2Out = { x: 0, y: 0 };
    private readonly nextVelScratch: Vec2Out = { x: 0, y: 0 };
    private readonly avoidForceScratch: Vec2Out = { x: 0, y: 0 };
    private readonly skirmishDirScratch: Vec2Out = { x: 0, y: 0 };
    // Reusable snapshot and spatial-query scratch buffers for 60Hz hot paths.
    private readonly unitSnapshotScratch: GameUnit[] = [];
    private readonly separationQueryScratch: GameUnit[] = [];
    private readonly scanQueryScratch: Phaser.GameObjects.GameObject[] = [];
    private pathGraphicsDirty = false;
    private debugGraphicsDirty = false;
    private readonly shutdownEventName: string;
    private readonly onShutdownBound: () => void;
    private destroyed = false;

    constructor(ctx: GameContext<MainScene> | MainScene) {
        this.context = normalizeGameContext(ctx) as unknown as GameContext<MainScene>;
        this.pathGraphics = this.context.scene.add.graphics().setDepth(-4000);
        this.debugGraphics = this.context.scene.add.graphics().setDepth(100000);
        this.shutdownEventName = Phaser.Scenes?.Events?.SHUTDOWN ?? 'shutdown';
        this.onShutdownBound = () => this.destroy();
        this.context.events?.once?.(this.shutdownEventName, this.onShutdownBound);
    }

    /** Release graphics, pooled stress VFX, retained caches, and scene shutdown listener. */
    public destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.context.events?.off?.(this.shutdownEventName, this.onShutdownBound);

        this.pathGraphics?.destroy?.();
        this.debugGraphics?.destroy?.();
        this.pathGraphicsDirty = false;
        this.debugGraphicsDirty = false;

        for (let i = 0; i < this.activeStressProjectiles.length; i++) {
            const p = this.activeStressProjectiles[i];
            p.finished = true;
            try { p.emitter.stop?.(); } catch { /* ignore */ }
            p.arrow?.destroy?.();
            p.emitter?.destroy?.();
        }
        this.activeStressProjectiles.length = 0;

        for (let i = 0; i < this.arrowPool.length; i++) {
            this.arrowPool[i]?.destroy?.();
        }
        this.arrowPool.length = 0;

        for (let i = 0; i < this.emitterPool.length; i++) {
            try { this.emitterPool[i]?.stop?.(); } catch { /* ignore */ }
            this.emitterPool[i]?.destroy?.();
        }
        this.emitterPool.length = 0;

        this.activeStressLunges.length = 0;
        this.unitSnapshotScratch.length = 0;
        this.separationQueryScratch.length = 0;
        this.scanQueryScratch.length = 0;
        for (const map of this._engageCaches.values()) {
            map.clear();
        }
        this._engageCaches.clear();
        this._engageCacheFrames.clear();
    }
    private updateSelectionRingColor(unit: GameUnit): void {
        const visual = unit.visual as Phaser.GameObjects.Container;
        if (!visual) return;
        const unitVisualCache = unit as unknown as {
            _lastHpBarVisible?: boolean;
            _lastRingColor?: number;
            _lastRingAlpha?: number;
            _lastAnimState?: UnitState;
            _lastAnimWalking?: boolean;
        };
        const ring = visual.getData('selectionRing') as Phaser.GameObjects.Ellipse | undefined;
        const owner = unit.getData('owner') as number;
        const state = unit.state as UnitState;
        const inContact = state === UnitState.ATTACKING || state === UnitState.CHASING || state === UnitState.ATTACK_MOVE;
        const hp = unit.getData('hp') as number;
        const maxHp = unit.getData('maxHp') as number;
        const hpBar = visual.getData('hpBar') as Phaser.GameObjects.Container | undefined;
        if (hpBar) {
            const showHpBar = Boolean(unit.isSelected || hp < maxHp || inContact);
            if (unitVisualCache._lastHpBarVisible !== showHpBar) {
                unitVisualCache._lastHpBarVisible = showHpBar;
                hpBar.setVisible(showHpBar);
            }
        }
        if (!ring) return;
        const hasActivePath = Boolean(unit.path && unit.pathStep < unit.path.length);
        let color: number;
        if (inContact) {
            color = 0xEF4444;
        } else if (hasActivePath) {
            color = 0xF59E0B;
        } else {
            color = owner === 0 ? 0x4ADE80 : 0xEF4444;
        }
        const alpha = inContact ? 0.8 : 0.5;
        if (unitVisualCache._lastRingColor !== color || unitVisualCache._lastRingAlpha !== alpha) {
            unitVisualCache._lastRingColor = color;
            unitVisualCache._lastRingAlpha = alpha;
            ring.setFillStyle(color, alpha);
        }
        // Cycle 5 — walk/attack state animation: a lightweight bob + tilt on
        // the visual container driven off UnitState, zero new game objects.
        // Stress-mode units skip this (batched DOT blitter owns them).
        const vel = (unit.body as { velocity?: { x: number; y: number } } | null)?.velocity;
        const speedSq = vel ? vel.x * vel.x + vel.y * vel.y : 0;
        const walking = speedSq > 144 || hasActivePath;
        if (unitVisualCache._lastAnimState !== state || unitVisualCache._lastAnimWalking !== walking) {
          unitVisualCache._lastAnimState = state;
          unitVisualCache._lastAnimWalking = walking;
          const sprite = (visual?.list as Phaser.GameObjects.GameObject[] | undefined)?.find(
            (g) => (g as Phaser.GameObjects.Image).texture !== undefined && g.type === 'Image',
          ) as Phaser.GameObjects.Image | undefined;
          // Kill any previous state tween first so dash/attack/walk never stack.
          if (sprite && this.context.scene.tweens) {
            this.context.scene.tweens.killTweensOf(sprite);
            const baseY = (sprite.getData('baseY') as number | undefined) ?? 0;
            if ((sprite.getData('baseY') as number | undefined) === undefined && baseY === 0) {
              sprite.setData('baseY', sprite.y);
            }
            if (state === UnitState.ATTACKING) {
              // One punch per ATTACKING entry (animKey guards re-entry spam).
              this.context.scene.tweens.add({
                targets: sprite,
                scaleX: sprite.scaleX * 1.18,
                scaleY: sprite.scaleY * 0.92,
                duration: 90,
                yoyo: true,
                repeat: 1,
              });
            } else if (walking) {
              // Absolute y target: no cumulative -= drift across walk restarts.
              const by = (sprite.getData('baseY') as number) ?? 0;
              this.context.scene.tweens.add({
                targets: sprite,
                y: by - 2,
                duration: 160,
                yoyo: true,
                repeat: -1,
              });
            } else {
              sprite.y = (sprite.getData('baseY') as number | undefined) ?? 0;
            }
          }
        }
    }


    // ─── Main Update ──────────────────────────────────────────────────────
    public update(time: number, delta: number): void {
        if (this.destroyed) return;
        this.currentDtSec = clampPhysicsDtSec(delta);
        // E7: copy into a reusable snapshot buffer so unit deaths/removals during the
        // bucket loop cannot shift indices or grow `updateIndex` past the array, with
        // zero per-frame array allocation.
        const rawUnits = this.context.entities.getUnits().getChildren();
        const unitCount = rawUnits.length;
        if (this.updateIndex >= unitCount) this.updateIndex = 0;
        if (unitCount === 0) {
            this.unitSnapshotScratch.length = 0;
            if (this.pathGraphicsDirty) {
                this.pathGraphics.clear();
                this.pathGraphicsDirty = false;
            }
            if (this.debugGraphicsDirty) {
                this.debugGraphics.clear();
                this.debugGraphicsDirty = false;
            }
            return;
        }
        const allUnits = this.unitSnapshotScratch;
        allUnits.length = unitCount;
        for (let i = 0; i < unitCount; i++) {
            allUnits[i] = rawUnits[i] as unknown as GameUnit;
        }
        const snapshot = this.context.state.getSnapshot();


        if (this.context.scene.stressTestConfig) {
            this.updateStressProjectiles(time);
            this.updateStressLunges(time);
        }
        // Active stress benchmark: orbital paths ONLY in peaceful mode (no combat).
        // In combat stress mode, units use normal physics/pathfinding/liquid steering.
        if (this.context.scene.stressTestConfig && !this.context.scene.stressTestConfig.enableEnemies) {
            const centerX = snapshot.mapWidth * 0.5;
            const centerY = snapshot.mapHeight * 0.5;
            const phaseTime = time * 0.00035;
            for (let i = 0; i < unitCount; i++) {
                const unit = allUnits[i];
                const body = unit.body as Phaser.Physics.Arcade.Body | null;
                if (body && !body.enable) continue;
                const phase = (unit.getData('stressPhase') as number | undefined) ?? (i * 0.017);
                if (unit.getData('stressPhase') === undefined) {
                    unit.setData('stressPhase', phase);
                }
                const radius = 260 + (i % 23) * 2;
                const x = centerX + Math.cos(phaseTime + phase) * radius;
                const y = centerY + Math.sin(phaseTime + phase) * radius * 0.62;
                unit.setPosition?.(x, y);
            }
        }

        if (this.context.scene.stressTestConfig && !this.context.scene.stressTestConfig.enableEnemies) {
            // Peaceful stress units are stationary: skip path queue + mass flow pass.
        } else {
            // Process pathfinding queue with strict count + wall-clock ms budget
            const pathfinder = this.context.systems.getPathfinder();
            if (unitCount < 1000) {
                pathfinder.processQueueBudgeted(20, 2.0);
            } else {
                pathfinder.processQueueBudgeted(16, 1.5);
            }

            // Flow field steering is O(1) per unit — throttle makes expensive part rare
            for (let i = 0; i < unitCount; i++) {
                const unit = allUnits[i];
                if (!unit || !unit.scene) continue;
                this.updateSelectionRingColor(unit);
                if (unit.flowTarget && unit.state !== UnitState.CHASING && unit.state !== UnitState.ATTACKING) {
                    this.moveAlongFlowField(unit, time);
                }
            }
        }

        // Adaptive per-frame budget: scale with total units but cap sanity
        const budget = this.context.scene.stressTestConfig ? Math.min(600, unitCount) : this.maxUnitsPerFrame;
        const bucketSize = Math.max(1, Math.ceil(unitCount / Math.ceil(unitCount / budget)));
        const start = this.updateIndex;
        const end = Math.min(start + bucketSize, unitCount);

        const peacefulStress = !!this.context.scene.stressTestConfig && !this.context.scene.stressTestConfig.enableEnemies;
        const peacefulMode = snapshot.peacefulMode === true;
        if (!peacefulStress) {
            for (let i = start; i < end; i++) {
                const unit = allUnits[i];
                if (!unit) continue;
                this.updateUnitLogicTimed(unit, time, peacefulMode);
                this.applyLiquidSteering(unit, time);
            }
        }

        // Advance or wrap bucket index
        this.updateIndex += bucketSize;
        if (this.updateIndex >= unitCount) {
            this.updateIndex = 0;
        }

        if (!peacefulStress) {
            // Dynamic separation interval: less frequent for dense groups
            const sepInterval = unitCount > 2000 ? 60 : (unitCount > 1000 ? 30 : (unitCount > 500 ? 15 : SEPARATION_INTERVAL));
            this.separationFrame++;
            if (this.separationFrame >= sepInterval) {
                this.separationFrame = 0;
                this.applySeparation();
            }
        }

        // Path rendering: only for small groups (<500) or debug mode
        // Fix 1: Gate drawUnitPaths to prevent O(n) iteration waste
        if (!peacefulStress && (unitCount < 500 || snapshot.debugMode)) {
            this.drawUnitPaths(time);
        } else if (this.pathGraphicsDirty) {
            this.pathGraphics.clear();
            this.pathGraphicsDirty = false;
        }
        if (snapshot.debugMode) {
            this.drawDebugLines();
        } else if (this.debugGraphicsDirty) {
            this.debugGraphics.clear();
            this.debugGraphicsDirty = false;
        }
    }

    /**
     * Update a single unit's logic with time-based throttling.
     */
    private updateUnitLogicTimed(unit: GameUnit, time: number, peacefulMode?: boolean): void {
        const body = unit.body as Phaser.Physics.Arcade.Body;
        if (!body || !body.velocity) return;

        // Skip villagers and animals (managed by their own systems)
        if (unit.unitType === UnitType.VILLAGER || unit.unitType === UnitType.ANIMAL) return;

        // Skip plain flow-field move units — handled in the synchronous mass pass above.
        // Flow-field ATTACK_MOVE units still run target scanning & combat transitions here.
        if (unit.flowTarget && unit.state !== UnitState.ATTACK_MOVE && unit.state !== UnitState.CHASING && unit.state !== UnitState.ATTACKING) return;

        // Failsafe: peaceful mode forces enemy units to stop
        const isPeaceful = peacefulMode ?? (this.context.state.getSnapshot().peacefulMode === true);
        if (isPeaceful && unit.getData('owner') !== 0) {
            if (unit.state === UnitState.CHASING || unit.state === UnitState.ATTACKING) {
                unit.state = UnitState.IDLE;
                unit.target = null;
                body.setVelocity(0, 0);
            }
        }

        // Combat state handling
        if (unit.getData('holdGround') === true) {
            const holdPos = unit.getData('holdPosition') as { x: number; y: number } | undefined;
            if (holdPos) {
                unit.x = holdPos.x;
                unit.y = holdPos.y;
            }
            body.setVelocity(0, 0);
            unit.path = null;

            this.scanForTargets(unit, time);

            if (unit.target && unit.target.scene) {
                const target = unit.target as Phaser.GameObjects.Image;
                let effectiveDist = Math.hypot(unit.x - target.x, unit.y - target.y);
                const def = target.getData('def') as { width: number; height: number } | undefined;
                if (def) {
                    const halfW = def.width / 2;
                    const halfH = def.height / 2;
                    const closestX = Math.max(target.x - halfW, Math.min(unit.x, target.x + halfW));
                    const closestY = Math.max(target.y - halfH, Math.min(unit.y, target.y + halfH));
                    effectiveDist = Math.hypot(unit.x - closestX, unit.y - closestY);
                }

                const range = (unit.getData('range') as number) || 40;
                if (effectiveDist <= range) {
                    unit.state = UnitState.ATTACKING;
                    const attackSpeed = (unit.getData('attackSpeed') as number) || 1000;
                    const now = time;
                    const last = unit.lastAttackTime || 0;
                    if (now - last > attackSpeed) {
                        unit.lastAttackTime = now;
                        this.performAttack(unit, target);
                    }
                } else {
                    unit.target = null;
                    unit.state = UnitState.IDLE;
                }
            } else {
                unit.target = null;
                unit.state = UnitState.IDLE;
            }
        }
        else if (unit.state === UnitState.CHASING || unit.state === UnitState.ATTACKING) {
            this.handleCombatState(unit, time);
        }
        // Attack-move scans while advancing, then yields to its combat state immediately.
        else if (unit.state === UnitState.ATTACK_MOVE) {
            this.updateAttackMove(unit, time);
        }

        // Path following
        else if (unit.path && unit.path.length > 0) {
            this.moveAlongPath(unit);
        }
        // Idle: smooth braking, wheeling to ordered Total War facing, & auto-target scan
        else if (unit.state === UnitState.IDLE) {
            const profile = getUnitPhysicsProfile(unit.unitType);
            const curSpeedSq = body.velocity.x * body.velocity.x + body.velocity.y * body.velocity.y;
            if (curSpeedSq > 1) {
                stepKinematicVelocity(
                    body.velocity.x,
                    body.velocity.y,
                    0,
                    0,
                    0,
                    profile,
                    this.currentDtSec,
                    this.nextVelScratch,
                );
                body.setVelocity(this.nextVelScratch.x, this.nextVelScratch.y);
            } else if (curSpeedSq > 0) {
                body.setVelocity(0, 0);
            }
            const curMom = (unit.getData('chargeMomentum') as number | undefined) ?? 0;
            if (curMom > 0) {
                unit.setData('chargeMomentum', Math.max(0, curMom - this.currentDtSec * 2.0));
            }
            // Wheel regiment smoothly toward ordered formation facing angle
            const desiredFacing = unit.getData('targetFacingAngle') as number | undefined;
            if (typeof desiredFacing === 'number' && Number.isFinite(desiredFacing)) {
                const curFacing = (unit.getData('formationAngle') as number | undefined) ?? desiredFacing;
                const nextFacing = rotateAngleToward(curFacing, desiredFacing, profile.turnRateRadPerSec * this.currentDtSec);
                unit.setData('formationAngle', nextFacing);
            }
            // Skirmish Mode: ranged units kite away if hostile melee gets too close
            if (profile.isRanged && unit.getData('skirmishMode') === true) {
                this.trySkirmishKite(unit);
            }
            this.scanForTargets(unit, time);
        }

        // Fallback: stop any residual velocity smoothly
        else {
            if (body.velocity.length() > 0) body.setVelocity(0, 0);
        }
    }

    // ─── Priority-Weighted Reciprocal Avoidance (O(n) using SpatialHash) ──
    private applySeparation(): void {
        const units = this.context.entities.getUnits().getChildren() as unknown as GameUnit[];
        if (units.length < 2) return;

        // Scale avoidance impulse by actual elapsed step across separation intervals
        const dtScale = Math.min(0.12, this.currentDtSec * SEPARATION_INTERVAL);
        const queryRadius = 28;
        const spatialHash = this.context.entities.getUnitSpatialHash() as unknown as SpatialHashQueryLike | null;

        if (spatialHash) {
            const useQueryInto = typeof spatialHash.queryInto === 'function';
            for (let i = 0; i < units.length; i++) {
                const unit = units[i];
                if (!unit || unit.active === false) continue;
                if (unit.getData('holdGround') === true || unit.getData('shieldWall') === true) continue;

                const body = unit.body as Phaser.Physics.Arcade.Body;
                if (!body || body.enable === false) continue;

                // Skip flow-field units (handled by flow steering) and stationary IDLE units
                if (unit.flowTarget) continue;
                if (unit.state === UnitState.IDLE && !unit.path) continue;
                const speedSq = body.velocity.x * body.velocity.x + body.velocity.y * body.velocity.y;
                if (speedSq < 1) continue;

                const neighbors = useQueryInto
                    ? spatialHash.queryInto!<GameUnit>(unit.x, unit.y, queryRadius, this.separationQueryScratch)
                    : (spatialHash.query(unit.x, unit.y, queryRadius) as GameUnit[]);
                const isCombat = unit.state === UnitState.CHASING || unit.state === UnitState.ATTACKING;
                computePriorityAvoidance(unit, body.velocity.x, body.velocity.y, neighbors, isCombat, this.avoidForceScratch);
                const sepScale = isCombat ? SEP_COMBAT : 1.0;
                body.velocity.x += this.avoidForceScratch.x * dtScale * sepScale;
                body.velocity.y += this.avoidForceScratch.y * dtScale * sepScale;
            }
            if (useQueryInto) {
                this.separationQueryScratch.length = 0;
            }
        } else {
            // Fallback: brute force for very small unit counts
            for (let i = 0; i < units.length; i++) {
                const unit = units[i];
                if (!unit || unit.active === false) continue;
                const body = unit.body as Phaser.Physics.Arcade.Body;
                if (!body || (body.velocity.x * body.velocity.x + body.velocity.y * body.velocity.y) < 1) continue;
                const isCombat = unit.state === UnitState.CHASING || unit.state === UnitState.ATTACKING;
                computePriorityAvoidance(unit, body.velocity.x, body.velocity.y, units, isCombat, this.avoidForceScratch);
                const sepScale = isCombat ? SEP_COMBAT : 1.0;
                body.velocity.x += this.avoidForceScratch.x * dtScale * sepScale;
                body.velocity.y += this.avoidForceScratch.y * dtScale * sepScale;
            }
        }
    }

    /**
     * Total War Skirmish Mode: if hostile melee units enter danger radius of a
     * ranged unit, smoothly kite away while preserving line of fire.
     */
    private trySkirmishKite(unit: GameUnit): boolean {
        const body = unit.body as Phaser.Physics.Arcade.Body | undefined;
        if (!body || body.enable === false) return false;
        const spatialHash = this.context.entities.getUnitSpatialHash?.() as unknown as SpatialHashQueryLike | null;
        if (!spatialHash) return false;
        const owner = (unit.getData('owner') as number | undefined) ?? -1;
        if (owner < 0) return false;

        const dangerRadius = 85;
        const neighbors = typeof spatialHash.queryInto === 'function'
            ? spatialHash.queryInto<GameUnit>(unit.x, unit.y, dangerRadius, this.separationQueryScratch)
            : (spatialHash.query(unit.x, unit.y, dangerRadius) as GameUnit[]);

        const shouldFlee = computeSkirmishRetreatVector(
            unit.x,
            unit.y,
            owner,
            neighbors,
            dangerRadius,
            this.skirmishDirScratch,
        );
        if (typeof spatialHash.queryInto === 'function') {
            this.separationQueryScratch.length = 0;
        }
        if (!shouldFlee) return false;

        const speed = this.resolveUnitMaxSpeed(unit, true);
        const profile = getUnitPhysicsProfile(unit.unitType);
        const desVx = this.skirmishDirScratch.x * speed;
        const desVy = this.skirmishDirScratch.y * speed;
        stepKinematicVelocity(body.velocity.x, body.velocity.y, desVx, desVy, speed, profile, this.currentDtSec, this.nextVelScratch);
        body.setVelocity(this.nextVelScratch.x, this.nextVelScratch.y);
        return true;
    }

    /** Compute effective unit movement speed including formation, terrain, research, and run mode. */
    private resolveUnitMaxSpeed(unit: GameUnit, forceRun: boolean = false): number {
        const baseSpeed = UNIT_SPEED[unit.unitType as UnitType] || 100;
        const formation = (unit.getData('formation') as FormationType) || FormationType.BOX;
        const formationMultiplier = FORMATION_BONUSES[formation]?.speed || 1.0;
        const terrainModifier = this.context.systems.getTerrainSystem?.()?.getMovementModifier?.(unit.x, unit.y) ?? 1;
        const moveMult = this.context.systems.getResearchManager?.()?.getSnapshot?.(unit.getData('owner') as number)?.movementSpeedMult ?? 1;
        const isRunning = forceRun || unit.getData('runMode') === true;
        const runMult = isRunning ? getUnitPhysicsProfile(unit.unitType).runSpeedMult : 1.0;
        return computeUnitMoveSpeed(baseSpeed, formationMultiplier, terrainModifier, moveMult) * runMult;
    }


    // ─── Liquid Combat Steering ───────────────────────────────────────────
    /**
     * Apply fluid combat forces to a single unit: pressure + contact-line + velocity alignment.
     * Called inside the rotating bucket pass (update()) so every unit gets forces over time.
     * Skips civilians, flow-field units, and units without physics bodies.
     */
    private applyLiquidSteering(unit: GameUnit, _time: number): void {
        const liquidCombat = this.context.systems.getLiquidCombat();
        if (!liquidCombat || !liquidCombat.enabled) return;

        // Skip civilians (villagers, animals)
        if (unit.unitType === UnitType.VILLAGER || unit.unitType === UnitType.ANIMAL) return;

        // Skip IDLE units — they should not receive combat steering forces
        if (unit.state === UnitState.IDLE) return;

        // Skip flow-field units — mass steering already handles spacing for them
        if (unit.flowTarget) return;

        const body = unit.body as Phaser.Physics.Arcade.Body;
        if (!body || !body.enable) return;

        // Accumulate total combat force for visual deformation (per-soldier in renderSquad)
        let forceX = 0;
        let forceY = 0;

        // 1. Pressure force — outward push from dense cell
        const cellKey = unit.getData('spatialKey') as string;
        if (cellKey) {
            const pressure = liquidCombat.getPressure(cellKey);
            if (pressure && pressure.force > 0) {
                const px = pressure.dirX * pressure.force;
                const py = pressure.dirY * pressure.force;
                body.velocity.x += px;
                body.velocity.y += py;
                forceX += px;
                forceY += py;
            }
        }

        // 2. Contact-line force — backward push + lateral flow at enemy boundary
        const owner = unit.getData('owner') as number;
        if (owner >= 0) {
            const contact = liquidCombat.getContactForce(unit.x, unit.y, owner);
            if (contact.bx !== 0 || contact.by !== 0 || contact.lx !== 0 || contact.ly !== 0) {
                const cx = contact.bx + contact.lx;
                const cy = contact.by + contact.ly;
                body.velocity.x += cx;
                body.velocity.y += cy;
                forceX += cx;
                forceY += cy;
            }
        }

        // Store force for SquadSystem per-soldier deformation (scaled to px offset)
        // Divide by force scale to convert velocity-space force to visual displacement
        const DEFORMATION_SCALE = 0.15;
        const offsetX = forceX * DEFORMATION_SCALE;
        const offsetY = forceY * DEFORMATION_SCALE;
        if (unit.modifiedOffset) {
            unit.modifiedOffset.x = offsetX;
            unit.modifiedOffset.y = offsetY;
        } else {
            unit.modifiedOffset = { x: offsetX, y: offsetY };
        }

        // 3. Velocity alignment — smooth toward neighbor average.
        // Previously gated on `this.separationFrame === 0`, which starved alignment
        // to once every 60 frames in large armies (1.6% of frames).
        // Now runs on a fixed 3-frame throttle independent of army-size separation scaling.
        if (this.separationFrame % 3 === 0) {
            liquidCombat.applyAlignment(unit);
        }

        // Cap velocity to prevent runaway acceleration while preserving road-corridor charges
        const MAX_SPEED = MAX_LIQUID_UNIT_SPEED;
        const vx = body.velocity.x;
        const vy = body.velocity.y;
        const speedSq = vx * vx + vy * vy;
        if (speedSq > MAX_SPEED * MAX_SPEED) {
            const scale = MAX_SPEED / Math.sqrt(speedSq);
            body.velocity.x = vx * scale;
            body.velocity.y = vy * scale;
        }
    }

    // ─── Movement Commands ─────────────────────────────────────────────────
    /**
     * Clears transient order flags owned by a prior command so a replacement
     * order cannot be hijacked by a superseded flow-field, attack-move, or hold state.
     */
    private clearTransientCommandState(unit: GameUnit): void {
        unit.flowTarget = undefined;
        unit.setData('_flowField', undefined);
        unit.setData('attackMove', false);
        unit.setData('attackMovePath', undefined);
        unit.setData('attackMoveFlowTarget', undefined);
        unit.setData('attackMoveFlowField', undefined);
        unit.setData('attackMoveEngaging', false);
        unit.setData('explicitTarget', false);
        unit.setData('holdGround', false);
    }

    public commandMove(
        units: Phaser.GameObjects.GameObject[],
        target: Phaser.Math.Vector2,
        queue: boolean = false,
        forceIndividualPaths: boolean = false,
        options?: { run?: boolean; facingAngle?: number },
    ): void {
        if (!units || units.length === 0) return;

        // Attack-move needs resumable per-unit routes; ordinary mass moves retain flow-field scaling.
        if (units.length >= FLOW_FIELD_THRESHOLD && !queue && !forceIndividualPaths && !this.formationLocked) {
            this.commandMoveFlowField(units, target, options);
            return;
        }

        const typedUnits = units as unknown as GameUnit[];
        const orderSeq = this.nextOrderSeq++;
        const runFlag = options?.run ?? this.runModeDefault;

        // Compute group centroid & natural march facing
        let sumX = 0;
        let sumY = 0;
        for (let i = 0; i < typedUnits.length; i++) {
            sumX += typedUnits[i].x;
            sumY += typedUnits[i].y;
        }
        const avgX = sumX / typedUnits.length;
        const avgY = sumY / typedUnits.length;
        const marchAngle = typeof options?.facingAngle === 'number' && Number.isFinite(options.facingAngle)
            ? options.facingAngle
            : Math.atan2(target.y - avgY, target.x - avgX);

        let assignedTargets: Phaser.Math.Vector2[];
        if (this.formationLocked && typedUnits.length > 1 && !queue) {
            assignedTargets = FormationSystem.computeLockedFormationTargets(typedUnits, target, options?.facingAngle).targets;
        } else {
            const spacing = 18;
            const groupOffsets = FormationSystem.getFormationOffsets(this.currentFormation, typedUnits.length, spacing);
            const rotationAngle = (this.currentFormation === FormationType.LINE || this.currentFormation === FormationType.WEDGE)
                ? marchAngle + Math.PI / 2
                : 0;
            const cosRot = Math.cos(rotationAngle);
            const sinRot = Math.sin(rotationAngle);
            const worldSlots = new Array<Phaser.Math.Vector2>(typedUnits.length);
            for (let i = 0; i < typedUnits.length; i++) {
                const o = groupOffsets[i];
                worldSlots[i] = new Phaser.Math.Vector2(
                    target.x + (o.x * cosRot - o.y * sinRot),
                    target.y + (o.x * sinRot + o.y * cosRot),
                );
            }
            // Distance-minimizing slot assignment prevents unit path crossing & tangles
            assignedTargets = FormationSystem.assignUnitsToSlots(typedUnits, worldSlots, marchAngle, false);
        }

        const squadSystem = this.context.systems.getSquadSystem();
        const pathfinder = this.context.systems.getPathfinder();
        const nowGameTime = this.context.state.getSnapshot().gameTime;

        for (let index = 0; index < typedUnits.length; index++) {
            const unit = typedUnits[index];
            const unitTarget = assignedTargets[index] ?? target;

            squadSystem.applyFormation(unit as unknown as Phaser.GameObjects.GameObject, this.currentFormation);
            unit.setData('formation', this.currentFormation);

            const startPos = (queue && unit.path && unit.path.length > 0)
                ? unit.path[unit.path.length - 1]
                : new Phaser.Math.Vector2(unit.x, unit.y);

            const path = pathfinder.findPath(startPos, unitTarget);
            // Stay-put ([start] only) means no route — do not assign fake path
            if (path && path.length > 1) {
                if (queue && unit.path) {
                    unit.path = unit.path.concat(path);
                } else {
                    this.clearTransientCommandState(unit);
                    unit.path = path;
                    unit.pathStep = 0;
                    unit.pathCreatedAt = nowGameTime;
                    unit.state = UnitState.IDLE;
                    unit.target = null;
                    unit.setData('orderSeq', orderSeq);
                    unit.setData('runMode', runFlag);
                    unit.setData('targetFacingAngle', marchAngle);
                    unit.setData('anchor', { x: unitTarget.x, y: unitTarget.y });
                    // Zero-latency steering kick: do NOT body.reset() (preserves momentum!)
                    this.kickInitialVelocity(unit, path[1] ?? unitTarget);
                }
            }

            // Per-unit path memory cleanup: cap path length for long queues
            if (unit.path && unit.path.length > 200) {
                unit.path = unit.path.slice(unit.pathStep);
                unit.pathStep = 0;
            }
        }

        // Visual feedback (golden double-pulse when Running/Charging)
        this.spawnMoveFeedback(target.x, target.y, queue ? 0xffff00 : (runFlag ? 0xfbbf24 : 0xffffff), runFlag);
    }

    /**
     * Total War Right-Click + Drag tactical formation deployment.
     * Assigns selected units to the dragged rank-and-file slots with zero path crossing,
     * role-sorted battle lines (infantry front, ranged rear), and exact facing alignment.
     */
    public commandFormationMove(
        units: Phaser.GameObjects.GameObject[],
        plan: DragFormationPlan,
        options?: { queue?: boolean; run?: boolean },
    ): void {
        if (!units || units.length === 0 || !plan || plan.slots.length === 0) return;

        const typedUnits = units as unknown as GameUnit[];
        const queue = options?.queue === true;
        const runFlag = options?.run ?? this.runModeDefault;
        const orderSeq = this.nextOrderSeq++;

        const assignedSlots = FormationSystem.assignUnitsToSlots(
            typedUnits,
            plan.slots,
            plan.facingAngle,
            true, // Role-sort mixed armies: melee front, ranged rear
        );

        const squadSystem = this.context.systems.getSquadSystem();
        const pathfinder = this.context.systems.getPathfinder();
        const nowGameTime = this.context.state.getSnapshot().gameTime;

        for (let i = 0; i < typedUnits.length; i++) {
            const unit = typedUnits[i];
            const slot = assignedSlots[i] ?? plan.center;

            squadSystem.applyFormation(unit as unknown as Phaser.GameObjects.GameObject, this.currentFormation);
            unit.setData('formation', this.currentFormation);

            const startPos = (queue && unit.path && unit.path.length > 0)
                ? unit.path[unit.path.length - 1]
                : new Phaser.Math.Vector2(unit.x, unit.y);

            const path = pathfinder.findPath(startPos, slot);
            if (path && path.length > 1) {
                if (queue && unit.path) {
                    unit.path = unit.path.concat(path);
                } else {
                    this.clearTransientCommandState(unit);
                    unit.path = path;
                    unit.pathStep = 0;
                    unit.pathCreatedAt = nowGameTime;
                    unit.state = UnitState.IDLE;
                    unit.target = null;
                    unit.setData('orderSeq', orderSeq);
                    unit.setData('runMode', runFlag);
                    unit.setData('targetFacingAngle', plan.facingAngle);
                    unit.setData('anchor', { x: slot.x, y: slot.y });
                    this.kickInitialVelocity(unit, path[1] ?? slot);
                }
            } else if (!queue) {
                // Already standing on slot: wheel immediately to face dragged direction
                unit.setData('targetFacingAngle', plan.facingAngle);
                unit.setData('orderSeq', orderSeq);
            }

            if (unit.path && unit.path.length > 200) {
                unit.path = unit.path.slice(unit.pathStep);
                unit.pathStep = 0;
            }
        }

        this.spawnMoveFeedback(plan.center.x, plan.center.y, runFlag ? 0xfbbf24 : 0x34d399, runFlag);
    }

    /** Instant initial velocity nudge on command issue so units respond on frame 0 without stalling. */
    private kickInitialVelocity(unit: GameUnit, nextTarget: { x: number; y: number }): void {
        const body = unit.body as Phaser.Physics.Arcade.Body | undefined;
        if (!body || !body.velocity) return;
        if (body.enable === false) body.enable = true;
        const dx = nextTarget.x - unit.x;
        const dy = nextTarget.y - unit.y;
        const dist = Math.hypot(dx, dy);
        if (dist < 1) return;
        const speed = this.resolveUnitMaxSpeed(unit);
        const kickSpeed = Math.min(speed, Math.max(speed * 0.45, Math.hypot(body.velocity.x, body.velocity.y)));
        const targetVx = (dx / dist) * kickSpeed;
        const targetVy = (dy / dist) * kickSpeed;
        if (typeof body.setVelocity === 'function' && body.velocity) {
            body.setVelocity(
                body.velocity.x * 0.35 + targetVx * 0.65,
                body.velocity.y * 0.35 + targetVy * 0.65,
            );
        }
    }

    private spawnMoveFeedback(x: number, y: number, color: number, doubleRing: boolean = false): void {
        const iso = toIso(x, y);
        const circle = this.context.scene.add?.circle?.(iso.x, iso.y, doubleRing ? 8 : 5, color);
        if (!circle) return;
        circle.setScale(1, 0.5);
        circle.setDepth(iso.y);
        this.context.scene.tweens?.add?.({
            targets: circle,
            scaleX: 0, scaleY: 0, alpha: 0,
            duration: doubleRing ? 600 : 500,
            onComplete: () => circle.destroy(),
        });
    }

    /**
     * Issue a classic RTS attack-move: units advance on the normal formation path,
     * acquire enemies on that route, then resume their remaining route after combat.
     */
    public commandAttackMove(units: Phaser.GameObjects.GameObject[], target: Phaser.Math.Vector2, queue: boolean = false): void {
        if (units.length >= FLOW_FIELD_THRESHOLD && !queue) {
            this.commandMoveFlowField(units, target);

            for (const unitObj of units) {
                const unit = unitObj as unknown as GameUnit;
                if (!COMBAT_UNIT_TYPE_SET.has(unit.unitType) || !unit.flowTarget) continue;
                unit.setData('attackMoveFlowTarget', { x: unit.flowTarget.x, y: unit.flowTarget.y });
                unit.setData('attackMoveFlowField', unit.getData('_flowField'));
                unit.setData('attackMove', true);
                unit.setData('_lastScan', 0);
                unit.state = UnitState.ATTACK_MOVE;
            }
        } else {
            this.commandMove(units, target, queue, true);

            for (const unitObj of units) {
                const unit = unitObj as unknown as GameUnit;
                if (!COMBAT_UNIT_TYPE_SET.has(unit.unitType) || !unit.path || unit.path.length < 2) continue;
                unit.setData('attackMovePath', unit.path.map((point) => new Phaser.Math.Vector2(point.x, point.y)));
                unit.setData('attackMove', true);
                unit.setData('_lastScan', 0);
                unit.state = UnitState.ATTACK_MOVE;
            }
        }

        const iso = toIso(target.x, target.y);
        const marker = this.context.scene.add.circle(iso.x, iso.y, 9, 0xef4444, 0.15)
            .setStrokeStyle(2, 0xff6b6b, 0.9)
            .setScale(1, 0.5)
            .setDepth(iso.y);
        const cross = this.context.scene.add.graphics().setDepth(iso.y + 1);
        cross.lineStyle(2, 0xff6b6b, 0.9);
        cross.lineBetween(iso.x - 5, iso.y - 3, iso.x + 5, iso.y + 3);
        cross.lineBetween(iso.x + 5, iso.y - 3, iso.x - 5, iso.y + 3);
        this.context.scene.tweens.add({
            targets: [marker, cross],
            alpha: 0,
            duration: 650,
            onComplete: () => { marker.destroy(); cross.destroy(); },
        });
    }

    /**
     * Mass movement using flow fields.
     * Computes one flow field for the target, assigns it to all units.
     */
    private commandMoveFlowField(
        units: Phaser.GameObjects.GameObject[],
        target: Phaser.Math.Vector2,
        options?: { run?: boolean; facingAngle?: number },
    ): void {
        const flowField = this.context.systems.getPathfinder().generateFlowField(target.x, target.y);
        const typedUnits = units as unknown as GameUnit[];
        const spacing = 18;
        const groupOffsets = FormationSystem.getFormationOffsets(this.currentFormation, typedUnits.length, spacing);
        const orderSeq = this.nextOrderSeq++;
        const runFlag = options?.run ?? this.runModeDefault;

        let sumX = 0, sumY = 0;
        for (let i = 0; i < typedUnits.length; i++) {
            sumX += typedUnits[i].x;
            sumY += typedUnits[i].y;
        }
        const avgX = sumX / typedUnits.length;
        const avgY = sumY / typedUnits.length;
        const marchAngle = typeof options?.facingAngle === 'number' && Number.isFinite(options.facingAngle)
            ? options.facingAngle
            : Math.atan2(target.y - avgY, target.x - avgX);

        const rotationAngle = (this.currentFormation === FormationType.LINE || this.currentFormation === FormationType.WEDGE)
            ? marchAngle + Math.PI / 2
            : 0;
        const cosRot = Math.cos(rotationAngle);
        const sinRot = Math.sin(rotationAngle);

        const worldSlots = new Array<Phaser.Math.Vector2>(typedUnits.length);
        for (let i = 0; i < typedUnits.length; i++) {
            const baseOffset = groupOffsets[i];
            worldSlots[i] = new Phaser.Math.Vector2(
                target.x + (baseOffset.x * cosRot - baseOffset.y * sinRot),
                target.y + (baseOffset.x * sinRot + baseOffset.y * cosRot),
            );
        }
        const assignedSlots = FormationSystem.assignUnitsToSlots(typedUnits, worldSlots, marchAngle, false);

        const squadSystem = this.context.systems.getSquadSystem();
        const nowGameTime = this.context.state.getSnapshot().gameTime;

        for (let index = 0; index < typedUnits.length; index++) {
            const unit = typedUnits[index];
            const slot = assignedSlots[index] ?? target;

            squadSystem.applyFormation(unit as unknown as Phaser.GameObjects.GameObject, this.currentFormation);
            unit.setData('formation', this.currentFormation);

            this.clearTransientCommandState(unit);
            unit.flowTarget = { x: slot.x, y: slot.y };
            unit.path = null;
            unit.state = UnitState.IDLE;
            unit.target = null;
            unit.pathCreatedAt = nowGameTime;
            unit.setData('orderSeq', orderSeq);
            unit.setData('runMode', runFlag);
            unit.setData('targetFacingAngle', marchAngle);
            unit.setData('_lastFlowSteer', 0);
            unit.setData('_flowField', flowField);
            unit.setData('anchor', { x: slot.x, y: slot.y });
            this.kickInitialVelocity(unit, slot);
        }

        this.spawnMoveFeedback(target.x, target.y, runFlag ? 0xfbbf24 : 0xffffff, runFlag);
    }

    /**
     * Steer unit using cached flow field (O(1) per unit per steer interval).
     */
    private moveAlongFlowField(unit: GameUnit, _time: number): void {
        if (!unit.flowTarget) return;
        // Shield Wall: immobile
        if (unit.getData('shieldWall')) {
            const body = unit.body as Phaser.Physics.Arcade.Body;
            if (body) body.setVelocity(0, 0);
            return;
        }

        const flowField = unit.getData('_flowField') as { dirX: Int8Array | Float32Array | Float64Array; dirY: Int8Array | Float32Array | Float64Array; cols: number; rows: number } | undefined;
        if (!flowField) return;

        const dx = unit.x - unit.flowTarget.x;
        const dy = unit.y - unit.flowTarget.y;
        const dist = Math.sqrt(dx * dx + dy * dy);

        // Arrived at destination
        if (dist < 8) {
            const body = unit.body as Phaser.Physics.Arcade.Body;
            if (body) {
                body.setVelocity(0, 0);
                // Fully disable physics body for stationary units in stress test
                // This prevents Arcade physics from processing idle bodies (massive saving)
                if (this.context.scene.stressTestConfig) {
                    body.enable = false;
                }
            }
            unit.flowTarget = undefined;
            unit.setData('_flowField', undefined);
            if (unit.getData('attackMove') === true) {
                unit.setData('attackMove', false);
                unit.setData('attackMoveFlowTarget', undefined);
                unit.setData('attackMoveFlowField', undefined);
                unit.state = UnitState.IDLE;
            }
            return;
        }

        // Re-enable body if it was disabled (unit has started moving again)
        const body = unit.body as Phaser.Physics.Arcade.Body;
        if (body && !body.enable) body.enable = true;

        const lastSteer = unit.getData('_lastFlowSteer') as number || 0;
        if (this.context.scene.time.now - lastSteer < FLOW_STEER_INTERVAL) return;
        unit.setData('_lastFlowSteer', this.context.scene.time.now);

        const dir = this.context.systems.getPathfinder().getFlowDirection(flowField, unit.x, unit.y);
        const speed = this.resolveUnitMaxSpeed(unit);
        const profile = getUnitPhysicsProfile(unit.unitType);
        const steerDt = Math.max(this.currentDtSec, FLOW_STEER_INTERVAL / 1000);

        if (!dir || (dir.x === 0 && dir.y === 0)) {
            if (dist > 8 && !this.context.systems.getPathfinder().isBlocked(unit.flowTarget.x, unit.flowTarget.y)) {
                computeArriveVelocity(
                    unit.x,
                    unit.y,
                    unit.flowTarget.x,
                    unit.flowTarget.y,
                    speed,
                    profile.deceleration,
                    true,
                    this.arriveVelScratch,
                );
                if (body) {
                    stepKinematicVelocity(
                        body.velocity.x,
                        body.velocity.y,
                        this.arriveVelScratch.x,
                        this.arriveVelScratch.y,
                        speed,
                        profile,
                        steerDt,
                        this.nextVelScratch,
                    );
                    body.setVelocity(this.nextVelScratch.x, this.nextVelScratch.y);
                }
                return;
            }
            if (body) body.setVelocity(0, 0);
            return;
        }
        // Blend flow (70%) + direct slot bias (30%) with arrival braking near destination
        const toTargetLen = dist;
        let biasX = 0;
        let biasY = 0;
        if (toTargetLen > 1) {
            biasX = -dx / toTargetLen;
            biasY = -dy / toTargetLen;
            if (this.context.systems.getPathfinder().isBlocked(unit.x + biasX * 24, unit.y + biasY * 24)) {
                biasX = 0;
                biasY = 0;
            }
        }
        const blendX = dir.x * 0.7 + biasX * 0.3;
        const blendY = dir.y * 0.7 + biasY * 0.3;
        const blendLen = Math.sqrt(blendX * blendX + blendY * blendY);

        if (body && blendLen > 0.001) {
            const slowRadius = Math.max(16, Math.min(48, (speed * speed) / (2 * Math.max(100, profile.deceleration))));
            const targetSpeed = dist < slowRadius ? Math.max(20, speed * (dist / slowRadius)) : speed;
            const desVx = (blendX / blendLen) * targetSpeed;
            const desVy = (blendY / blendLen) * targetSpeed;
            const curSpeedSq = body.velocity.x * body.velocity.x + body.velocity.y * body.velocity.y;
            if (curSpeedSq < 1) {
                this.nextVelScratch.x = desVx;
                this.nextVelScratch.y = desVy;
            } else {
                stepKinematicVelocity(
                    body.velocity.x,
                    body.velocity.y,
                    desVx,
                    desVy,
                    speed,
                    profile,
                    steerDt,
                    this.nextVelScratch,
                );
            }
            body.setVelocity(this.nextVelScratch.x, this.nextVelScratch.y);
            const curSpeed = Math.hypot(this.nextVelScratch.x, this.nextVelScratch.y);
            const prevMom = (unit.getData('chargeMomentum') as number | undefined) ?? 0;
            unit.setData('chargeMomentum', updateChargeMomentum(prevMom, curSpeed, speed, profile, steerDt));
        }
    }

    public commandFollowPath(units: Phaser.GameObjects.GameObject[], pathPoints: Phaser.Math.Vector2[], queue: boolean = false): void {
        if (pathPoints.length < 2) return;

        for (const unitObj of units) {
            const unit = unitObj as unknown as GameUnit;
            let fullPath: Phaser.Math.Vector2[] = [];

            const startPos = (queue && unit.path && unit.path.length > 0)
                ? unit.path[unit.path.length - 1]
                : new Phaser.Math.Vector2(unit.x, unit.y);

            const startPath = this.context.systems.getPathfinder().findPath(startPos, pathPoints[0]);
            // Stay-put ([start] only) means no route — seed with current pos only
            if (startPath && startPath.length > 1) {
                fullPath = startPath;
            } else {
                fullPath = [new Phaser.Math.Vector2(startPos.x, startPos.y)];
            }

            for (let i = 0; i < pathPoints.length - 1; i++) {
                const segment = this.context.systems.getPathfinder().findPath(pathPoints[i], pathPoints[i + 1]);
                if (segment && segment.length > 1) {
                    const lastPoint = fullPath[fullPath.length - 1];
                    const startIdx = (lastPoint && Phaser.Math.Distance.Between(lastPoint.x, lastPoint.y, segment[0].x, segment[0].y) < 2) ? 1 : 0;
                    for (let j = startIdx; j < segment.length; j++) {
                        fullPath.push(segment[j]);
                    }
                }
            }

            if (fullPath.length > 0) {
                if (queue && unit.path) {
                    unit.path = unit.path.concat(fullPath);
                } else {
                    this.clearTransientCommandState(unit);
                    unit.path = fullPath;
                    unit.pathStep = 0;
                    unit.pathCreatedAt = this.context.state.getSnapshot().gameTime;
                    unit.state = UnitState.IDLE;
                    unit.target = null;
                    (unit.body as Phaser.Physics.Arcade.Body).reset(unit.x, unit.y);
                }
            }

            // Cap path length
            if (unit.path && unit.path.length > 200) {
                unit.path = unit.path.slice(unit.pathStep);
                unit.pathStep = 0;
            }
        }

        // Visual feedback at destination
        const lastPoint = pathPoints[pathPoints.length - 1];
        const iso = toIso(lastPoint.x, lastPoint.y);
        const color = queue ? 0x00ffff : 0x00ff00;
        const circle = this.context.scene.add.circle(iso.x, iso.y, 5, color);
        circle.setScale(1, 0.5);
        circle.setDepth(iso.y);
        this.context.scene.tweens.add({
            targets: circle,
            scaleX: 0, scaleY: 0, alpha: 0,
            duration: 500,
            onComplete: () => circle.destroy()
        });
    }

    // ─── Stance / Formation ───────────────────────────────────────────────
    public setStance(stance: UnitStance): void {
        this.currentStance = stance;
        const selected = this.context.systems.getInputManager().selectedUnits;
        if (selected && selected.length > 0) {
            for (const obj of selected) {
                const u = obj as unknown as GameUnit;
                u.setData('stance', stance);
                if (stance === UnitStance.HOLD && u.state === UnitState.CHASING) {
                    u.state = UnitState.IDLE;
                    u.target = null;
                    const body = u.body as Phaser.Physics.Arcade.Body;
                    if (body) body.setVelocity(0, 0);
                }
                u.setData('anchor', { x: u.x, y: u.y });
            }
        }
    }

    public commandStop(units: Phaser.GameObjects.GameObject[]): void {
        for (const unitObj of units) {
            const unit = unitObj as unknown as GameUnit;
            this.clearTransientCommandState(unit);
            unit.path = null;
            unit.pathStep = 0;
            unit.target = null;
            unit.setData('anchor', { x: unit.x, y: unit.y });
            unit.state = UnitState.IDLE;
            const body = unit.body as Phaser.Physics.Arcade.Body;
            if (body) {
                body.setVelocity(0, 0);
                body.reset(unit.x, unit.y);
            }
        }
    }

    public commandHoldPosition(units: Phaser.GameObjects.GameObject[]): void {
        for (const unitObj of units) {
            const unit = unitObj as unknown as GameUnit;
            this.clearTransientCommandState(unit);
            unit.path = null;
            unit.pathStep = 0;
            unit.target = null;
            unit.setData('holdGround', true);
            unit.setData('holdPosition', { x: unit.x, y: unit.y });
            unit.setData('anchor', { x: unit.x, y: unit.y });
            unit.setData('stance', UnitStance.HOLD);
            unit.state = UnitState.IDLE;
            const body = unit.body as Phaser.Physics.Arcade.Body;
            if (body) {
                body.setVelocity(0, 0);
                body.reset(unit.x, unit.y);
            }
        }
    }

    public setFormation(type: FormationType): void {
        this.currentFormation = type;
        const selected = this.context.systems.getInputManager?.()?.selectedUnits;
        if (!selected || selected.length === 0) return;

        const squadSystem = this.context.systems.getSquadSystem?.();
        for (const obj of selected) {
            const u = obj as unknown as GameUnit;
            if (u.active === false) continue;
            const unitType = (u.getData?.('unitType') as UnitType | undefined) ?? u.unitType;
            if (!COMBAT_UNIT_TYPE_SET.has(unitType)) continue;
            u.setData('formation', type);
            squadSystem?.applyFormation?.(obj, type);
        }
    }

    /** Toggle Total War Guard Mode on selected units (hold cohesion, brace, never break line to chase). */
    public toggleGuardMode(units: Phaser.GameObjects.GameObject[]): boolean {
        if (!units || units.length === 0) return false;
        const typed = units as unknown as GameUnit[];
        const nextGuard = !typed.every((u) => u.getData('guardMode') === true);
        for (let i = 0; i < typed.length; i++) {
            const u = typed[i];
            if (u.active === false) continue;
            u.setData('guardMode', nextGuard);
            u.setData('anchor', { x: u.x, y: u.y });
            if (nextGuard && u.state === UnitState.CHASING) {
                u.state = UnitState.IDLE;
                u.target = null;
                const body = u.body as Phaser.Physics.Arcade.Body | undefined;
                if (body) body.setVelocity(0, 0);
            }
        }
        return nextGuard;
    }

    /** Toggle Total War Skirmish Mode on selected ranged units (auto-kite closing enemy melee). */
    public toggleSkirmishMode(units: Phaser.GameObjects.GameObject[]): boolean {
        if (!units || units.length === 0) return false;
        const typed = units as unknown as GameUnit[];
        const ranged = typed.filter((u) => u.active !== false && getUnitPhysicsProfile(u.unitType).isRanged);
        if (ranged.length === 0) return false;
        const nextSkirmish = !ranged.every((u) => u.getData('skirmishMode') === true);
        for (let i = 0; i < ranged.length; i++) {
            ranged[i].setData('skirmishMode', nextSkirmish);
        }
        return nextSkirmish;
    }

    /** Toggle Total War Run / Walk pace on selected units. */
    public toggleRunMode(units: Phaser.GameObjects.GameObject[]): boolean {
        if (!units || units.length === 0) {
            this.runModeDefault = !this.runModeDefault;
            return this.runModeDefault;
        }
        const typed = units as unknown as GameUnit[];
        const nextRun = !typed.every((u) => u.getData('runMode') === true);
        this.runModeDefault = nextRun;
        for (let i = 0; i < typed.length; i++) {
            if (typed[i].active === false) continue;
            typed[i].setData('runMode', nextRun);
        }
        return nextRun;
    }

    /** Toggle Total War Locked Formation (preserves exact relative battle line on move). */
    public toggleFormationLock(): boolean {
        this.formationLocked = !this.formationLocked;
        return this.formationLocked;
    }

    // ─── Attack Commands ───────────────────────────────────────────────────
    public commandAttack(
        units: Phaser.GameObjects.GameObject[],
        target: Phaser.GameObjects.GameObject,
        options?: { charge?: boolean },
    ): void {
        const snap = this.context.state.getSnapshot();
        const orderSeq = this.nextOrderSeq++;
        const chargeRun = options?.charge ?? true;
        for (const unitObj of units) {
            const unit = unitObj as unknown as GameUnit;

            if (snap.peacefulMode && unit.getData('owner') !== 0) {
                if (snap.debugMode) {
                    const iso = toIso(unit.x, unit.y);
                    const x = this.context.scene.add.text(iso.x, iso.y, "X", { color: '#ff0000', fontSize: '20px' });
                    x.setOrigin(0.5);
                    this.context.scene.tweens.add({ targets: x, y: iso.y - 20, alpha: 0, duration: 500, onComplete: () => x.destroy() });
                }
                return;
            }


            if (COMBAT_UNIT_TYPE_SET.has(unit.unitType)) {
                this.clearTransientCommandState(unit);
                unit.target = target as Phaser.GameObjects.Image;
                unit.state = UnitState.CHASING;
                unit.setData('orderSeq', orderSeq);
                unit.setData('runMode', chargeRun);
                unit.path = null;
                unit.setData('explicitTarget', true);
                unit.setData('_lastPathRecalc', 0);
                unit.setData('_chaseTargetPos', undefined);
                (unit.body as Phaser.Physics.Arcade.Body).reset(unit.x, unit.y);
            }
        }

        // Visual Feedback
        const targetVisual = (target as unknown as GameUnit).visual;
        if (targetVisual) {
            this.context.scene.tweens.add({
                targets: targetVisual,
                alpha: 0.5, yoyo: true, duration: 100, repeat: 2
            });
        }
    }

    // ─── Target Scanning (SpatialHash optimized, spread targeting) ───────
    /**
     * E6: Owner-partitioned per-frame engagement cache:
     * owner -> (enemy -> number of friendly units targeting it).
     * Prevents cross-owner pollution when player and AI scan within the same frame.
     */
    private _engageCaches: Map<number, Map<Phaser.GameObjects.GameObject, number>> = new Map();
    private _engageCacheFrames: Map<number, number> = new Map();

    /**
     * Build (or reuse) a per-frame map of enemy → how many of `owner`'s units are targeting it.
     * Cached per frame and partitioned per owner so it's O(n) per frame without cross-talk.
     */
    private _buildEngagementMap(owner: number): Map<Phaser.GameObjects.GameObject, number> {
        const frame = this.context.scene.game.loop.frame;
        if (this._engageCacheFrames.get(owner) === frame) {
            return this._engageCaches.get(owner) ?? new Map();
        }

        let cache = this._engageCaches.get(owner);
        if (!cache) {
            cache = new Map();
            this._engageCaches.set(owner, cache);
        } else {
            cache.clear();
        }

        const children = this.context.entities.getUnits().getChildren();
        for (let i = 0, len = children.length; i < len; i++) {
            const u = children[i] as unknown as GameUnit;
            if (u.getData('owner') !== owner) continue;
            if ((u.getData('hp') as number) <= 0) continue;
            const tgt = u.target;
            if (!tgt) continue;
            cache.set(tgt as Phaser.GameObjects.Image, (cache.get(tgt as Phaser.GameObjects.Image) || 0) + 1);
        }
        this._engageCacheFrames.set(owner, frame);
        return cache;
    }

    private scanForTargets(unit: GameUnit, _time: number): void {
        // Attack-move deliberately scans twice as often as passive idle acquisition.
        const interval = unit.state === UnitState.ATTACK_MOVE ? ATTACK_MOVE_SCAN_INTERVAL : SCAN_INTERVAL_COMBAT;
        const lastScan = unit.getData('_lastScan') as number || 0;
        if (this.context.scene.time.now - lastScan < interval) return;
        unit.setData('_lastScan', this.context.scene.time.now);


        const isCombatUnit = COMBAT_UNIT_TYPE_SET.has(unit.unitType);
        if (!isCombatUnit) return;

        const stance = unit.getData('stance') as UnitStance || UnitStance.DEFENSIVE;
        const visionRange = UNIT_VISION[unit.unitType] || 250;
        const myOwner = unit.getData('owner') as number;
        // Siege units (RAM) only target buildings, not units
        const isSiegeUnit = unit.unitType === UnitType.RAM;

        let closest: Phaser.GameObjects.GameObject | null = null;
        let closestDist = visionRange;

        // Siege units skip unit targeting — go straight to buildings
        if (!isSiegeUnit) {
            const spatialHash = this.context.entities.getUnitSpatialHash() as unknown as SpatialHashQueryLike | null;
            const useQueryInto = Boolean(spatialHash && typeof spatialHash.queryInto === 'function');
            let candidates: Phaser.GameObjects.GameObject[];

            if (spatialHash) {
                candidates = useQueryInto
                    ? spatialHash.queryInto!<Phaser.GameObjects.GameObject>(unit.x, unit.y, visionRange, this.scanQueryScratch)
                    : (spatialHash.query(unit.x, unit.y, visionRange) as Phaser.GameObjects.GameObject[]);
            } else {
                candidates = this.context.entities.getUnits().getChildren();
            }

            const engageCount = this._buildEngagementMap(myOwner);
            const visionRangeSq = visionRange * visionRange;

            let best: Phaser.GameObjects.GameObject | null = null;
            let bestDist = visionRange;
            let fallback: Phaser.GameObjects.GameObject | null = null;
            let fallbackDist = visionRange;

            for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
                const other = candidates[cIdx];
                if (other === (unit as unknown as Phaser.GameObjects.GameObject)) continue;
                const otherOwner = other.getData('owner') as number;
                if (otherOwner === myOwner) continue;
                const hp = other.getData('hp') as number;
                if (hp <= 0) continue;

                const otherType = other.getData('unitType') || (other as unknown as GameUnit).unitType;
                if (otherType === UnitType.ANIMAL) continue;

                const otherImg = other as Phaser.GameObjects.Image;
                const dx = unit.x - otherImg.x;
                const dy = unit.y - otherImg.y;
                const distSq = dx * dx + dy * dy;
                // Hysteresis only applies to current target (0.78x); non-targets outside visionRange cannot win.
                const isCurrentTarget = other === (unit.target as unknown as Phaser.GameObjects.GameObject);
                if (!isCurrentTarget && distSq >= visionRangeSq) continue;
                const dist = Math.sqrt(distSq);

                if (dist < fallbackDist) {
                    fallback = other;
                    fallbackDist = dist;
                }
                // Subtract this unit's own targeting from the engagement count so it
                // never disqualifies its current target, preventing flip-flop oscillation.
                const selfEngaged = isCurrentTarget ? 1 : 0;
                const currentEngagers = (engageCount.get(other) || 0) - selfEngaged;
                // Hysteresis: prefer the current target by discounting its distance,
                // so a slightly nearer candidate doesn't steal engagement every scan.
                const scoredDist = isCurrentTarget ? dist * 0.78 : dist;
                if (scoredDist < bestDist && currentEngagers < MAX_ENGAGE_PER_TARGET) {
                    best = other;
                    bestDist = scoredDist;
                }
            }
            if (useQueryInto) {
                this.scanQueryScratch.length = 0;
            }

            closest = best || fallback;
            closestDist = best ? bestDist : fallbackDist;
        }

        // Scan buildings: always for siege, fallback for regular units
        if (!closest || isSiegeUnit) {
            for (const b of this.context.entities.getBuildings().getChildren()) {
                const bOwner = b.getData('owner') as number;
                if (bOwner === myOwner) continue;
                const bhp = b.getData('hp') as number;
                if (bhp <= 0) continue;

                const bImg = b as Phaser.GameObjects.Image;
                const dx = unit.x - bImg.x;
                const dy = unit.y - bImg.y;
                const dist = Math.sqrt(dx * dx + dy * dy);
                if (dist < closestDist) {
                    closest = b;
                    closestDist = dist;
                }
            }
        }

        if (closest) {
            const range = unit.getData('range') as number || 40;
            const attackMoving = unit.getData('attackMove') === true;
            if (stance === UnitStance.HOLD && !attackMoving && closestDist > range) {
                return;
            }

            unit.target = closest as Phaser.GameObjects.Image;
            unit.setData('explicitTarget', false);
            unit.setData('attackMoveEngaging', unit.getData('attackMove') === true);

            unit.state = UnitState.CHASING;
        }
    }

    // ─── Combat State Machine ─────────────────────────────────────────────
    private handleCombatState(unit: GameUnit, time: number): void {
        const target = unit.target as Phaser.GameObjects.Image;
        const body = unit.body as Phaser.Physics.Arcade.Body;

        if (!target || !target.scene) {
            if (unit.getData('attackMove') === true) {
                this.resumeAttackMove(unit);
            } else {
                unit.state = UnitState.IDLE;
                unit.target = null;
                if (body) body.setVelocity(0, 0);
            }
            return;
        }

        const dx = unit.x - target.x;
        const dy = unit.y - target.y;
        const rawDist = Math.sqrt(dx * dx + dy * dy);
        const baseRange = unit.getData('range') as number || 40;

        // Adjust for building size: if target is a building, compute effective distance
        // to its nearest edge instead of center. This prevents endless chasing because
        // the unit cannot reach the center (it's inside solid collision).
        let effectiveDist = rawDist;
        let chaseTargetX = target.x;
        let chaseTargetY = target.y;
        const def = target.getData('def') as { width: number; height: number } | undefined;
        if (def) {
            const halfW = def.width / 2;
            const halfH = def.height / 2;
            // Clamp unit position to building edge rectangle to get closest approach
            const closestX = Math.max(target.x - halfW, Math.min(unit.x, target.x + halfW));
            const closestY = Math.max(target.y - halfH, Math.min(unit.y, target.y + halfH));
            effectiveDist = Math.hypot(unit.x - closestX, unit.y - closestY);
            // Chase toward the edge point, not center
            chaseTargetX = closestX;
            chaseTargetY = closestY;
        }

        const range = baseRange;
        const attackSpeed = unit.getData('attackSpeed') as number || 1000;
        const stance = unit.getData('stance') as UnitStance || UnitStance.DEFENSIVE;
        const anchor = (unit.getData('anchor') as { x: number; y: number } | undefined) || { x: unit.x, y: unit.y };
        const explicitTarget = unit.getData('explicitTarget') === true;

        // Stance constraint checks
        // An attack-move order is aggressive by definition: it overrides stance tether/hold
        // gates for the duration of the order, exactly like an explicitly clicked target.
        if (!explicitTarget && unit.getData('attackMove') !== true) {
            if (stance === UnitStance.DEFENSIVE) {
                const tetherDist = Phaser.Math.Distance.Between(unit.x, unit.y, anchor.x, anchor.y);
                if (tetherDist > STANCE_TETHER_RADIUS) {
                    unit.target = null;
                    unit.state = UnitState.IDLE;
                    // Spread return-to-anchor paths across frames via async queue
                    const pathRequestId = this.nextPendingPathId++;
                    unit.setData('pendingPathId', pathRequestId);
                    this.context.systems.getPathfinder().requestPath(
                        new Phaser.Math.Vector2(unit.x, unit.y),
                        new Phaser.Math.Vector2(anchor.x, anchor.y),
                        (path) => {
                            if (!unit.scene) return;
                            if (unit.getData('pendingPathId') !== pathRequestId) return;
                            if (unit.state !== UnitState.IDLE) return;
                            if (path && path.length > 1) {
                                unit.path = path;
                                unit.pathStep = 0;
                                unit.pathCreatedAt = time;
                            }
                        }
                    );
                    return;
                }
            } else if (stance === UnitStance.HOLD || unit.getData('guardMode') === true) {
                if (effectiveDist > range) {
                    body.setVelocity(0, 0);
                    unit.target = null;
                    unit.state = UnitState.IDLE;
                    return;
                }
            }
        } else if (unit.getData('guardMode') === true && getUnitPhysicsProfile(unit.unitType).isRanged && effectiveDist > range * 1.15) {
            // Total War Guard Mode for ranged troops: never march into melee if target leaves range
            body.setVelocity(0, 0);
            unit.target = null;
            unit.state = UnitState.IDLE;
            return;
        }

        // Attack or chase
        // Range hysteresis: once ATTACKING, stay engaged up to 125% of nominal range
        // so separation pushback or tiny target jitter doesn't drop us back to CHASING
        // every frame (the classic "range dance").
        const attackRange = unit.state === UnitState.ATTACKING ? range * 1.25 : range;

        if (effectiveDist <= attackRange) {
            const wasChasing = unit.state === UnitState.CHASING;
            const enteringAttack = unit.state !== UnitState.ATTACKING;
            unit.state = UnitState.ATTACKING;

            // Don't discard the path on entry: keep it so a momentary push outside
            // range resumes pursuit without a fresh pathfinder round-trip. Clearing it
            // every frame was forcing fallback moveTo + one-frame re-pathing stalls.
            if (enteringAttack) {
                body.setVelocity(0, 0);

                // Total War Charge Impact: momentum-scaled bonus, mass knockback, & spear/pike bracing
                if (wasChasing && rawDist > 0.001) {
                    const chargeDirX = -dx / rawDist;
                    const chargeDirY = -dy / rawDist;
                    const momentum = Math.max(0.35, (unit.getData('chargeMomentum') as number | undefined) ?? 0);
                    const targetUnit = target as unknown as GameUnit;
                    const isBuildingTarget = Boolean(target.getData('def'));
                    const defenderType = (targetUnit.unitType ?? UnitType.PIKESMAN) as UnitType;
                    const defenderFacing = target.getData('formationAngle') as number | undefined;
                    const dirCombat = computeDirectionalCombat(unit.x, unit.y, target.x, target.y, defenderFacing);
                    const targetBody = targetUnit.body as Phaser.Physics.Arcade.Body | undefined;
                    const targetSpeedSq = targetBody
                        ? targetBody.velocity.x * targetBody.velocity.x + targetBody.velocity.y * targetBody.velocity.y
                        : 0;
                    const defenderBracing = !isBuildingTarget
                        && targetSpeedSq < 25
                        && (target.getData('holdGround') === true
                            || target.getData('guardMode') === true
                            || target.getData('shieldWall') === true
                            || targetUnit.state === UnitState.IDLE);

                    const impact = resolveChargeImpact(
                        unit.unitType,
                        momentum,
                        defenderType,
                        defenderBracing,
                        dirCombat.arc,
                    );

                    if (impact.braced) {
                        // Braced infantry halt the charge and deal counter-charge damage to cavalry
                        body.setVelocity(0, 0);
                        unit.setData('chargeMomentum', 0);
                        unit.setData('activeChargeMult', 1.0);
                        if (impact.counterChargeReflectRatio > 0 && unit.takeDamage) {
                            const baseAtk = (unit.getData('attack') as number | undefined) ?? 12;
                            unit.takeDamage(Math.max(1, Math.round(baseAtk * impact.counterChargeReflectRatio)));
                        }
                    } else {
                        const impulseScale = 0.5 + 0.5 * momentum;
                        body.velocity.x += chargeDirX * CHARGE_IMPULSE * impulseScale;
                        body.velocity.y += chargeDirY * CHARGE_IMPULSE * impulseScale;
                        unit.setData('chargeTimer', CHARGE_IMPULSE_DURATION_MS);
                        unit.setData('activeChargeMult', impact.attackerDamageMult);
                        unit.setData('chargeMomentum', 0);

                        // Apply mass-ratio knockback to non-building defenders
                        if (!isBuildingTarget && targetBody && targetBody.enable !== false && impact.knockbackSpeed > 0) {
                            targetBody.velocity.x += chargeDirX * impact.knockbackSpeed;
                            targetBody.velocity.y += chargeDirY * impact.knockbackSpeed;
                        }
                    }
                }

                // Track attacker index on target for front-rank lock / flank wrap.
                // Only register once per engagement, not every frame (which leaked
                // attackerCount to hundreds over a few seconds).
                if (target && target instanceof Phaser.GameObjects.Image) {
                    const attackerCount = (target.getData('attackerCount') as number) || 0;
                    target.setData('attackerCount', attackerCount + 1);
                    unit.setData('attackerIndex', attackerCount); // 0 = first, 1 = second, etc.
                }

                // Propagate chargeTimer to soldier states for render
                const soldiers = unit.getData('soldierStates') as SoldierState[];
                if (soldiers && soldiers.length > 0) {
                    const timer = unit.getData('chargeTimer') as number;
                    for (const s of soldiers) {
                        s.chargeTimer = timer || 0;
                    }
                }
            }

            const now = time;
            const last = unit.lastAttackTime || 0;
            if (now - last > attackSpeed) {
                unit.lastAttackTime = now;
                this.performAttack(unit, target);
            }
        } else {
            unit.state = UnitState.CHASING;

            // Stable chase path: repath only when needed; never reset pathStep to 0
            // (that walked units back to the start cell → back-and-forth thrash).
            const nowMs = this.context.scene.time.now;
            const lastRecalc = (unit.getData('_lastPathRecalc') as number) || 0;
            const lastTarget = unit.getData('_chaseTargetPos') as { x: number; y: number } | undefined;
            const targetMoved = lastTarget
              ? Math.hypot(target.x - lastTarget.x, target.y - lastTarget.y)
              : Number.POSITIVE_INFINITY;

            const needRepath = shouldRepathChase({
              path: unit.path,
              pathStep: unit.pathStep ?? 0,
              timeSinceRecalc: nowMs - lastRecalc,
              targetMoved: Number.isFinite(targetMoved) ? targetMoved : 9999,
              distToTarget: effectiveDist,
              range,
            });

            const endStale = !!(
              unit.path
              && unit.path.length > 1
              && !pathEndNearTarget(unit.path, chaseTargetX, chaseTargetY)
              && (nowMs - lastRecalc) >= 450
            );

            if (needRepath || endStale) {
              unit.setData('_lastPathRecalc', nowMs);
              const tx = chaseTargetX, ty = chaseTargetY;
              unit.setData('_chaseTargetPos', { x: tx, y: ty });
              const chaseRequestId = this.nextPendingPathId++;
              unit.setData('pendingPathId', chaseRequestId);
              this.context.systems.getPathfinder().requestPath(
                new Phaser.Math.Vector2(unit.x, unit.y),
                new Phaser.Math.Vector2(tx, ty),
                (path) => {
                  // Validate: unit alive, token matches, still chasing same-ish target, hasn't left CHASING
                  if (!unit.scene) return;
                  if (unit.getData('pendingPathId') !== chaseRequestId) return;
                  const t = unit.target as Phaser.GameObjects.Image;
                  if (!t || !t.scene || unit.state !== UnitState.CHASING) return;
                  const chased = unit.getData('_chaseTargetPos') as { x: number; y: number } | undefined;
                  if (!chased || Math.hypot(t.x - chased.x, t.y - chased.y) > range + 30) return;
                  if (path && path.length > 1) {
                    unit.path = path;
                    unit.pathStep = findResumePathStep(path, unit.x, unit.y);
                    unit.pathCreatedAt = this.context.state.getSnapshot().gameTime;
                  } else if (!unit.path || unit.path.length <= 1) {
                    unit.path = null;
                  }
                }
              );
            } else if (!lastTarget) {
              unit.setData('_chaseTargetPos', { x: chaseTargetX, y: chaseTargetY });
            }

            if (unit.path && unit.path.length > 1 && (unit.pathStep ?? 0) < unit.path.length) {
              this.moveAlongPath(unit);
            } else {
              // A terminal/one-point path can end at a walkable cell center short of a blocked target.
              // Keep closing directly until the attack-range check transitions to ATTACKING.
              const finalSpeed = UNIT_SPEED[unit.unitType as UnitType] || 100;
              const formation = unit.getData('formation') as FormationType || FormationType.BOX;
              const formationMultiplier = FORMATION_BONUSES[formation]?.speed || 1.0;
              const terrainModifier = this.context.systems.getTerrainSystem().getMovementModifier(unit.x, unit.y);
              const moveMult = this.context.systems.getResearchManager()?.getSnapshot(unit.getData('owner') as number).movementSpeedMult ?? 1;
              const speed = finalSpeed * formationMultiplier * terrainModifier * moveMult;
              this.context.scene.physics.moveTo(unit as unknown as Phaser.GameObjects.GameObject, chaseTargetX, chaseTargetY, speed);
              if (unit.pathStep >= (unit.path?.length ?? 0)) unit.path = null;
            }
        }
    }

    /** One tick of ATTACK_MOVE: acquire, fight, or keep advancing along the ordered route. */
    private updateAttackMove(unit: GameUnit, time: number): void {
        this.scanForTargets(unit, time);
        const state = unit.state as UnitState;
        if (state === UnitState.CHASING || state === UnitState.ATTACKING) {
            this.handleCombatState(unit, time);
        } else if (unit.path && unit.path.length > 0) {
            this.moveAlongPath(unit);
        } else if (unit.flowTarget) {
            // Mass attack-move advances via shared flow-field steering in update().
        } else {
            unit.setData('attackMove', false);
            unit.setData('attackMoveFlowTarget', undefined);
            unit.setData('attackMoveFlowField', undefined);
            unit.state = UnitState.IDLE;
        }
    }

    private resumeAttackMove(unit: GameUnit): void {
        const route = unit.getData('attackMovePath') as Phaser.Math.Vector2[] | undefined;
        unit.target = null;
        unit.setData('explicitTarget', false);
        unit.setData('attackMoveEngaging', false);
        if (route && route.length >= 2) {
            unit.path = route;
            unit.pathStep = findResumePathStep(route, unit.x, unit.y);
            if (unit.pathStep >= route.length) {
                unit.path = null;
                unit.setData('attackMove', false);
                unit.state = UnitState.IDLE;
                return;
            }
            unit.state = UnitState.ATTACK_MOVE;
            return;
        }

        const flowTarget = unit.getData('attackMoveFlowTarget') as { x: number; y: number } | undefined;
        const flowField = unit.getData('attackMoveFlowField');
        if (flowTarget && flowField) {
            if (Math.hypot(unit.x - flowTarget.x, unit.y - flowTarget.y) < 12) {
                unit.flowTarget = undefined;
                unit.setData('_flowField', undefined);
                unit.setData('attackMove', false);
                unit.setData('attackMoveFlowTarget', undefined);
                unit.setData('attackMoveFlowField', undefined);
                unit.state = UnitState.IDLE;
                return;
            }
            unit.path = null;
            unit.flowTarget = { x: flowTarget.x, y: flowTarget.y };
            unit.setData('_flowField', flowField);
            unit.setData('_lastFlowSteer', 0);
            unit.state = UnitState.ATTACK_MOVE;
            return;
        }

        unit.setData('attackMove', false);
        unit.state = UnitState.IDLE;
    }

    // ─── Path Following ────────────────────────────────────────────────────
    private moveAlongPath(unit: GameUnit): void {
        if (!unit.path || unit.path.length === 0) return;

        if (unit.pathStep >= unit.path.length) {
            const body = unit.body as Phaser.Physics.Arcade.Body;
            if (body) body.setVelocity(0, 0);
            unit.path = null;
            unit.pathStep = 0;
            if (unit.getData('attackMove') === true) {
                unit.setData('attackMove', false);
                unit.state = UnitState.IDLE;
            }
            return;
        }

        const finalSpeed = this.resolveUnitMaxSpeed(unit);
        const profile = getUnitPhysicsProfile(unit.unitType);
        const dtSec = this.currentDtSec;

        // Velocity-scaled arrival radius using real frame dt so units never overshoot waypoints
        const arrivalRadius = Math.max(8, finalSpeed * dtSec * 1.35);

        let nextPoint = unit.path[unit.pathStep];
        let dx = unit.x - nextPoint.x;
        let dy = unit.y - nextPoint.y;
        let dist = Math.sqrt(dx * dx + dy * dy);

        // Advance past near waypoints smoothly in the same frame
        while (dist < arrivalRadius && unit.pathStep < unit.path.length - 1) {
            unit.pathStep++;
            nextPoint = unit.path[unit.pathStep];
            dx = unit.x - nextPoint.x;
            dy = unit.y - nextPoint.y;
            dist = Math.sqrt(dx * dx + dy * dy);
        }

        const isFinal = unit.pathStep >= unit.path.length - 1;
        if (dist < arrivalRadius && isFinal) {
            // Arrived cleanly at final formation slot
            const body = unit.body as Phaser.Physics.Arcade.Body;
            if (body) body.setVelocity(0, 0);
            unit.path = null;
            unit.pathStep = 0;
            if (unit.getData('attackMove') === true) {
                unit.setData('attackMove', false);
                unit.state = UnitState.IDLE;
            }
            return;
        }

        if (dist > 0.0001) {
            computeArriveVelocity(
                unit.x,
                unit.y,
                nextPoint.x,
                nextPoint.y,
                finalSpeed,
                profile.deceleration,
                isFinal,
                this.arriveVelScratch,
            );
            const body = unit.body as Phaser.Physics.Arcade.Body;
            if (body) {
                stepKinematicVelocity(
                    body.velocity.x,
                    body.velocity.y,
                    this.arriveVelScratch.x,
                    this.arriveVelScratch.y,
                    finalSpeed,
                    profile,
                    dtSec,
                    this.nextVelScratch,
                );
                body.setVelocity(this.nextVelScratch.x, this.nextVelScratch.y);
                const curSpeed = Math.hypot(this.nextVelScratch.x, this.nextVelScratch.y);
                const prevMom = (unit.getData('chargeMomentum') as number | undefined) ?? 0;
                unit.setData('chargeMomentum', updateChargeMomentum(prevMom, curSpeed, finalSpeed, profile, dtSec));
            }
        }

        // Stale path: mid-chase clear+repath next tick (stay CHASING).
        // Non-combat still drops to IDLE so idle scan can take over.
        if (unit.pathCreatedAt && unit.path) {
            const age = this.context.state.getSnapshot().gameTime - unit.pathCreatedAt;
            const inCombat =
              unit.state === UnitState.CHASING || unit.state === UnitState.ATTACKING;
            const action = stalePathAction(age, STALE_PATH_LIFETIME, inCombat);
            if (action === 'clear_repath') {
                unit.path = null;
                // Force repath on next combat tick; attack-move retains its original route.
                unit.setData('_lastPathRecalc', 0);
            } else if (action === 'clear_idle') {
                unit.path = null;
                if (unit.getData('attackMove') === true) {
                    unit.setData('attackMove', false);
                }
                unit.state = UnitState.IDLE;
            }

        }
    }

    // ─── Combat Resolution ─────────────────────────────────────────────────
    /**
     * Projectile visuals use soldier-level positions, but those are updated by the
     * render/LOD bucket and can legitimately lag behind an off-screen marching squad.
     * Never let a stale render coordinate become a gameplay projectile origin.
     */
    private projectToIso(x: number, y: number): { x: number; y: number } {
        const terrainHeight = this.context.systems.getTerrainSystem()?.getHeightAt?.(x, y);
        return Number.isFinite(terrainHeight)
            ? toIsoElev(x, y, terrainHeight as number)
            : toIso(x, y);
    }

    private resolveProjectileOrigin(unit: GameUnit, soldier?: SoldierState): { x: number; y: number } {
        if (!soldier || !Number.isFinite(soldier.x) || !Number.isFinite(soldier.y)) {
            return { x: unit.x, y: unit.y };
        }

        if (soldier.offset && Number.isFinite(soldier.offset.x) && Number.isFinite(soldier.offset.y)) {
            const angle = (unit.getData?.('formationAngle') as number | undefined) || 0;
            const cos = Math.cos(angle);
            const sin = Math.sin(angle);
            const slotX = unit.x + (soldier.offset.x * cos - soldier.offset.y * sin);
            const slotY = unit.y + (soldier.offset.x * sin + soldier.offset.y * cos);
            if (Math.hypot(soldier.x - slotX, soldier.y - slotY) > 16) {
                return { x: slotX, y: slotY };
            }
        }

        const stats = UNIT_STATS[unit.unitType];
        const squadRadius = Math.sqrt(stats?.squadSize ?? 1) * (stats?.squadSpacing ?? 8) * 2;
        const maxOriginDrift = Math.max(96, squadRadius);
        const drift = Math.hypot(soldier.x - unit.x, soldier.y - unit.y);

        return drift <= maxOriginDrift
            ? { x: soldier.x, y: soldier.y }
            : { x: unit.x, y: unit.y };
    }

    /** Revalidate attack range at the instant a delayed ranged volley actually launches. */
    private isTargetWithinAttackRange(unit: GameUnit, target: DamageableTarget): boolean {
        if (!unit.scene || !target.scene) return false;

        const range = (unit.getData('range') as number | undefined) ?? 40;
        const def = target.getData('def') as { width?: number; height?: number } | undefined;

        if (def && Number.isFinite(def.width) && Number.isFinite(def.height)) {
            const halfW = (def.width as number) / 2;
            const halfH = (def.height as number) / 2;
            const closestX = Math.max(target.x - halfW, Math.min(unit.x, target.x + halfW));
            const closestY = Math.max(target.y - halfH, Math.min(unit.y, target.y + halfH));
            return Math.hypot(unit.x - closestX, unit.y - closestY) <= range;
        }

        return Math.hypot(unit.x - target.x, unit.y - target.y) <= range;
    }

    private performAttack(
        unit: GameUnit,
        target: DamageableTarget,
    ): void {
        const isStress = !!this.context.scene.stressTestConfig;

        // Build the attacker's per-type damage profile (fall back to legacy flat attack)
        let profile: DamageProfile = (unit.getData('damage') as DamageProfile) || {};
        if (!profile || Object.keys(profile).length === 0) {
            profile = { [DamageType.HACK]: (unit.getData('attack') as number) || 10 };
        }

        const formation = unit.getData('formation') as FormationType || FormationType.BOX;
        const attackMult = FORMATION_BONUSES[formation]?.attack || 1.0;

        // Apply terrain-based combat modifiers
        const combatMods = this.context.systems.getTerrainSystem().getCombatModifiers(unit.x, unit.y, target.x, target.y);
        const heightAttackMult = 1 + combatMods.attackBonus;

        // River crossing combat penalty — fighting in rivers is harder
        const riverPenalty = this.context.systems.getTerrainSystem().isRiverAt(unit.x, unit.y) 
          ? TERRAIN_CONFIG.RIVER_COMBAT_PENALTY : 0;
        const riverAttackMult = 1 - riverPenalty;

        // Axeman: bonus damage vs buildings
        const bonusVsBuilding = unit.getData('bonusVsBuilding') as number | undefined;
        if (bonusVsBuilding && target.getData('def')) {
            profile = scaleDamageProfile(profile, bonusVsBuilding);
        }

        // Hoplite: defensive bonus (reduces incoming damage, stacks with per-type armor)
        const defensiveBonus = target.getData('defensiveBonus') as number | undefined;
        if (defensiveBonus) {
            profile = scaleDamageProfile(profile, 1 - defensiveBonus);
        }

        // Note (E11 single-point application): formation defense is NOT scaled
        // into profile here. It is applied exactly once in EntityFactory.handleDamage
        // to prevent double-application across ranged and melee attacks.

        // Formation attack bonus + high-ground attack bonus + faction melee bonus
        const factionMeleeMult = unit.getData('factionMeleeMult') as number ?? 1;
        profile = scaleDamageProfile(profile, attackMult * heightAttackMult * riverAttackMult * factionMeleeMult);

        // Apply the target's per-type armor via the smooth reduction formula
        const targetArmor = (target.getData('armor') as ArmorProfile) || {};
        const effective = computeDamage(profile, targetArmor);
        const dmg = effective;

        // Ranged units have range >= 180 (ARCHER=200, SLINGER=180, CHARIOT=180), melee units have range <= 40
        if ((unit.getData('range') as number | undefined ?? 0) > 60) {
            // Ranged volley
            const maxHp = unit.getData('maxHp') as number;
            const currentHp = unit.getData('hp') as number;
            const squadSize = UNIT_STATS[unit.unitType]?.squadSize ?? 1;
            const soldiers = (unit.getData('soldierStates') as SoldierState[] | undefined) || [];

            const arrowCount = Math.max(1, Math.ceil((currentHp / maxHp) * squadSize));
            // A volley is one attack split into visual projectiles. Preserve
            // fractional damage and share flat armor/minimum damage across it.
            const damageMult = this.context.systems.getResearchManager()?.getSnapshot(unit.getData('owner') as number).damageMult ?? 1;
            const defMods = this.context.systems.getTerrainSystem().getCombatModifiers(target.x, target.y, unit.x, unit.y);
            const targetOwner = target.getData('owner') as number;
            const targetFaction = targetOwner === 0 ? this.context.state.getSnapshot().faction : this.context.state.getSnapshot().enemyFaction;
            const rangedArmorMult = FACTION_BONUSES[targetFaction]?.rangedArmorMult ?? 1;
            const forestMult = this.context.systems.getTerrainSystem().isForestAt(target.x, target.y) ? 0.7 : 1;
            const wallDefMult = this.context.systems.getBuildingManager().getWallsNear(target.x, target.y, WALL_PROXIMITY_RADIUS).length > 0
                ? (1 - WALL_DEFENSE_BONUS) : 1;
            const damagePerArrow = dmg * damageMult * (1 - defMods.defenseBonus)
                * rangedArmorMult * forestMult * wallDefMult / arrowCount;

            for (let i = 0; i < arrowCount; i++) {
                const delay = Phaser.Math.Between(0, 300);
                const spread = 15;
                const soldierIndex = soldiers.length > 0 ? i % soldiers.length : -1;
                const makeTarget = () => ({
                    x: target.x + Phaser.Math.Between(-spread, spread),
                    y: target.y + Phaser.Math.Between(-spread, spread),
                    scene: target.scene,
                    takeDamage: (amt: number) => { if (target && target.takeDamage) target.takeDamage(amt, 1 / arrowCount); }
                });

                if (isStress) {
                    const origin = this.resolveProjectileOrigin(
                        unit,
                        soldierIndex >= 0 ? soldiers[soldierIndex] : undefined,
                    );
                    this.scheduleProjectile(origin, makeTarget(), damagePerArrow, delay);
                } else {
                    this.context.scene.time.delayedCall(delay, () => {
                        // The attack was in range when queued, but the target can move during
                        // the per-arrow release delay. Do not create a fresh impossible shot.
                        if (!this.isTargetWithinAttackRange(unit, target)) return;

                        const liveSoldiers = (unit.getData('soldierStates') as SoldierState[] | undefined) ?? [];
                        const origin = this.resolveProjectileOrigin(
                            unit,
                            soldierIndex >= 0 ? liveSoldiers[soldierIndex] : undefined,
                        );
                        const targetVaried = makeTarget();
                        this.context.systems.getProceduralSound().playBowRelease(origin.x, origin.y);
                        this.fireProjectile(origin, targetVaried, damagePerArrow);
                    });
                }
            }
        } else {
            // Melee: lunge animation
            const visual = unit.visual;
            if (visual) {
                if (isStress) {
                    this.startLunge(visual, unit, target);
                } else {
                    const angle = Phaser.Math.Angle.Between(unit.x, unit.y, target.x, target.y);
                    const ox = visual.x;
                    const oy = visual.y;
                    // Project displacement vector to isometric screen space
                    const cartDx = Math.cos(angle) * 10;
                    const cartDy = Math.sin(angle) * 10;
                    const lungeX = ox + (cartDx - cartDy);
                    const lungeY = oy + (cartDx + cartDy) * 0.5;

                    this.context.scene.tweens.add({
                        targets: visual,
                        x: lungeX, y: lungeY,
                        duration: 100, yoyo: true,
                        onComplete: () => {
                            const iso = this.projectToIso(unit.x, unit.y);
                            visual.setPosition(iso.x, iso.y);
                        }
                    });
                }
            }

            if (target.takeDamage) {
                const unitOwner = unit.getData('owner') as number;
                const targetOwner = target.getData('owner') as number;
                const isOpposingFactions = unitOwner !== targetOwner && unitOwner >= 0 && targetOwner >= 0;
                
                const defCombatMods = this.context.systems.getTerrainSystem().getCombatModifiers(target.x, target.y, unit.x, unit.y);
                const heightDefenseMult = 1 - defCombatMods.defenseBonus;
                const snap = this.context.systems.getResearchManager()?.getSnapshot(unitOwner);
                const dmgMult = snap?.damageMult ?? 1;
                // Siege Engineering: +25% damage for siege units vs buildings
                const siegeMult = (unit.unitType === UnitType.RAM && target.getData('def'))
                    ? (snap?.siegeBuildingDmgMult ?? 1) : 1;
                // RAM vs Wall: 3x bonus damage — battering rams shred walls
                const isRamVsWall = unit.unitType === UnitType.RAM && (target.getData('def') as { type?: BuildingType } | undefined)?.type === BuildingType.WALL;
                const ramWallMult = isRamVsWall ? RAM_VS_WALL_MULTIPLIER : 1;
                // Forest defense bonus — trees block projectiles (Design Pillar 5: terrain matters)
                const forestMult = this.context.systems.getTerrainSystem().isForestAt(target.x, target.y) ? 0.7 : 1.0;
                // Cavalry Ability Charge (2x) + Total War momentum charge bonus (consumed on first hit)
                const abilityChargeMult = unit.getData('charging') ? 2 : 1;
                if (abilityChargeMult > 1) {
                    unit.setData('charging', false); // Consume ability charge
                    if (unit.visual) (unit.visual as unknown as Phaser.GameObjects.Image).clearTint();
                }
                const momentumChargeMult = (unit.getData('activeChargeMult') as number | undefined) ?? 1;
                if (momentumChargeMult > 1) {
                    unit.setData('activeChargeMult', 1); // Consume impact charge bonus
                }
                const chargeMult = Math.max(abilityChargeMult, momentumChargeMult);

                // Total War directional flanking (+30% flank, +60% rear) against non-building targets
                const isBuildingTarget = Boolean(target.getData('def'));
                const directional = isBuildingTarget
                    ? { arc: 'front' as const, damageMultiplier: 1.0 }
                    : computeDirectionalCombat(
                        unit.x,
                        unit.y,
                        target.x,
                        target.y,
                        target.getData('formationAngle') as number | undefined,
                    );

                // Wall proximity defense: units near a wall take less damage
                const nearWall = this.context.systems.getBuildingManager().getWallsNear(target.x, target.y, WALL_PROXIMITY_RADIUS).length > 0;
                const wallDefenseMult = nearWall ? (1 - WALL_DEFENSE_BONUS) : 1;
                // Melee penalty: non-ram melee attackers deal reduced damage to targets behind walls
                const wallMeleeMult = (nearWall && unit.unitType !== UnitType.RAM) ? WALL_MELEE_PENALTY : 1;
                const finalDmg = Math.round(
                    dmg
                    * heightDefenseMult
                    * dmgMult
                    * siegeMult
                    * ramWallMult
                    * forestMult
                    * chargeMult
                    * directional.damageMultiplier
                    * wallDefenseMult
                    * wallMeleeMult
                );

                if (isOpposingFactions) {
                    // Show floating damage number for melee hits on units and animals (buildings handled by EntityFactory)
                    if (!target.getData('def')) {
                        const primaryType = Object.entries(profile).reduce((a, b) => (b[1] > (a[1] ?? 0) ? b : a), ['', 0])[0];
                        this.context.systems.getFeedbackSystem().showDamageNumber(target.x, target.y, finalDmg, primaryType || undefined);
                        this.context.systems.getFeedbackSystem().showHitSpark(target.x, target.y, primaryType || undefined);
                        this.context.systems.getFeedbackSystem().showHitFlash(target.x, target.y);

                    }
                    const isRamVsBuilding = unit.unitType === UnitType.RAM && target.getData('def');
                    if (isRamVsBuilding) {
                        this.context.systems.getProceduralSound().playSiegeImpact(target.x, target.y);
                    } else {
                        const primaryType = Object.entries(profile).reduce((a, b) => (b[1] > (a[1] ?? 0) ? b : a), ['', 0])[0];
                        this.context.systems.getProceduralSound().playAttackImpact(target.x, target.y, primaryType || undefined);
                    }
                }

                // Route to AnimalSystem if target is an animal container
                const targetType = target.getData('type') as string | undefined;
                if (targetType === 'animal') {
                    const animalData = target.getData('data') as AnimalData | undefined;
                    if (animalData && this.context.systems.getAnimalSystem()) {
                        this.context.systems.getAnimalSystem().takeDamage(animalData, finalDmg);
                    }
                } else {
                    target.takeDamage(finalDmg);
                }
            }
        }
    }

    // ─── Stress projectile scheduling / pooling ─────────────────────────────────
    private scheduleProjectile(
        origin: { x: number; y: number },
        target: { x: number; y: number; scene?: Phaser.Scene; takeDamage: (amt: number) => void },
        dmg: number,
        delayMs: number
    ): void {
        const startIso = this.projectToIso(origin.x, origin.y);
        const endIso = this.projectToIso(target.x, target.y);

        const midX = (startIso.x + endIso.x) / 2;
        const midY = (startIso.y + endIso.y) / 2 - 50;

        // Match curve points from the non-pooled fireProjectile()
        const p0x = startIso.x;
        const p0y = startIso.y - 15;

        const p1x = midX;
        const p1y = midY - 50;

        const p2x = endIso.x;
        const p2y = endIso.y - 10;

        const arrow = this.getPooledArrow(startIso.x, startIso.y - 20);
        const emitter = this.getPooledEmitter();

        // Start hidden until delay elapses (still pooled to avoid allocations)
        arrow.setVisible(false);
        arrow.setActive(false);
        emitter.setVisible?.(false);


        this.activeStressProjectiles.push({
            arrow,
            emitter,
            originX: origin.x,
            originY: origin.y,
            targetX: target.x,
            targetY: target.y,
            p0x, p0y,
            p1x, p1y,
            p2x, p2y,
            startAt: this.context.state.getSnapshot().gameTime + delayMs,
            duration: 800,
            dmg,
            takeDamage: target.takeDamage,
            started: false,
            finished: false
        });

        // Hard cap to avoid unbounded growth if something goes wrong
        if (this.activeStressProjectiles.length > this.projectilePoolMax * 2) {
            // Drop the oldest unstarted projectile and mark finished so it cannot relaunch or double-recycle.
            for (let i = 0; i < this.activeStressProjectiles.length; i++) {
                const candidate = this.activeStressProjectiles[i];
                if (!candidate.finished && !candidate.started) {
                    candidate.finished = true;
                    this.recycleStressProjectile(candidate);
                    break;
                }
            }
        }
    }

    private updateStressProjectiles(time: number): void {
        if (this.activeStressProjectiles.length === 0) return;

        for (let i = this.activeStressProjectiles.length - 1; i >= 0; i--) {
            const p = this.activeStressProjectiles[i];
            if (p.finished) {
                const lastIdx = this.activeStressProjectiles.length - 1;
                if (i !== lastIdx) {
                    this.activeStressProjectiles[i] = this.activeStressProjectiles[lastIdx];
                }
                this.activeStressProjectiles.pop();
                continue;
            }

            if (!p.started) {
                if (time < p.startAt) continue;
                p.started = true;

                // Match non-stress behavior: bow release sound triggers when projectile spawns
                this.context.systems.getProceduralSound().playBowRelease(p.originX, p.originY);

                p.arrow.setVisible(true);
                p.arrow.setActive(true);
                p.emitter.setVisible?.(true);


                // Place at curve start
                p.arrow.setPosition(p.p0x, p.p0y);

                if (p.emitter.setPosition) {
                    p.emitter.setPosition(p.arrow.x, p.arrow.y);
                }

                if (p.emitter.start) p.emitter.start();

                // Keep depth consistent with non-pooled version
                p.emitter.setDepth?.(Number.MAX_VALUE - 100);
                p.arrow.setDepth(p.p0y + 100);

                continue;
            }

            const elapsed = time - p.startAt;
            const t = Math.min(1, Math.max(0, elapsed / p.duration));

            const omt = 1 - t;

            const x = omt * omt * p.p0x + 2 * omt * t * p.p1x + t * t * p.p2x;
            const y = omt * omt * p.p0y + 2 * omt * t * p.p1y + t * t * p.p2y;

            // Tangent for rotation (derivative of quadratic bezier)
            const dx = 2 * omt * (p.p1x - p.p0x) + 2 * t * (p.p2x - p.p1x);
            const dy = 2 * omt * (p.p1y - p.p0y) + 2 * t * (p.p2y - p.p1y);
            const angle = Math.atan2(dy, dx);

            p.arrow.setPosition(x, y);
            p.arrow.setRotation(angle);

            if (p.emitter.setPosition) {
                p.emitter.setPosition(x, y);
            }

            if (t >= 1) {
                // End
                p.finished = true;
                this.recycleStressProjectile(p);
                const lastIdx = this.activeStressProjectiles.length - 1;
                if (i !== lastIdx) {
                    this.activeStressProjectiles[i] = this.activeStressProjectiles[lastIdx];
                }
                this.activeStressProjectiles.pop();
                p.takeDamage(p.dmg);
                this.context.systems.getProceduralSound().playAttackImpact(p.targetX, p.targetY, 'Pierce');
            }
        }
    }

    private recycleStressProjectile(p: StressProjectile): void {
        // Stop emitter and return to pools
        try {
            p.emitter.stop?.();
        } catch {
            // ignore
        }

        p.arrow.setVisible(false);
        p.arrow.setActive(false);
        p.emitter.setVisible?.(false);

        releaseToBoundedPool(this.arrowPool, p.arrow, this.projectilePoolMax);
        releaseToBoundedPool(this.emitterPool, p.emitter, this.projectilePoolMax);
    }

    private getPooledArrow(x: number, y: number): Phaser.GameObjects.Rectangle {
        const arrow = this.arrowPool.pop();
        if (arrow) {
            arrow.setPosition(x, y);
            arrow.setVisible(true);
            arrow.setActive(true);
            return arrow;
        }

        const newArrow = this.context.scene.add.rectangle(x, y, 10, 1, 0xffffff);
        if (this.context.scene.worldLayer) this.context.scene.worldLayer.add(newArrow);
        newArrow.setDepth(y + 120);
        return newArrow;
    }

    private getPooledEmitter(): StressEmitter {
        const pooled = this.emitterPool.pop();
        if (pooled) return pooled;

        const emitter = this.context.scene.add.particles(0, 0, 'white_flare', {
            speed: 0,
            scale: { start: 0.2, end: 0 },
            alpha: { start: 0.8, end: 0 },
            lifespan: 500,
            tint: 0xffffff,
            blendMode: 'ADD',
            frequency: 10,
            emitting: false
        });

        if (this.context.scene.worldLayer) this.context.scene.worldLayer.add(emitter);
        emitter.setDepth?.(Number.MAX_VALUE - 100);
        return emitter;
    }

    // ─── Stress melee lunge (manual animation, no tweens) ─────────────────────
    private startLunge(visual: Phaser.GameObjects.GameObject, unit: GameUnit, target: DamageableTarget): void {
        const angle = Phaser.Math.Angle.Between(unit.x, unit.y, target.x, target.y);
        const v = visual as unknown as { x: number; y: number };
        const startX = v.x;
        const startY = v.y;
        // Lunge in world space, then project onto 2:1 isometric screen space so
        // soldiers lunge exactly toward the enemy visually (not skewed up to 30° off).
        const cartDx = Math.cos(angle) * 10;
        const cartDy = Math.sin(angle) * 10;
        const isoDx = cartDx - cartDy;
        const isoDy = (cartDx + cartDy) * 0.5;
        const endX = startX + isoDx;
        const endY = startY + isoDy;
        const startAt = this.context.state.getSnapshot().gameTime;

        // If this visual already has a lunge, update it in place (zero allocation, no stacking).
        for (let i = 0; i < this.activeStressLunges.length; i++) {
            const existing = this.activeStressLunges[i];
            if (existing.visual === visual) {
                existing.startX = startX;
                existing.startY = startY;
                existing.endX = endX;
                existing.endY = endY;
                existing.startAt = startAt;
                existing.duration = this.lungeDurationMs;
                existing.unitRef = unit;
                return;
            }
        }

        this.activeStressLunges.push({
            visual,
            startX,
            startY,
            endX,
            endY,
            startAt,
            duration: this.lungeDurationMs,
            unitRef: unit
        });
    }

    private updateStressLunges(time: number): void {
        if (this.activeStressLunges.length === 0) return;

        for (let i = this.activeStressLunges.length - 1; i >= 0; i--) {
            const l = this.activeStressLunges[i];
            const visual = l.visual;
            if (!visual || !visual.scene) {
                const lastIdx = this.activeStressLunges.length - 1;
                if (i !== lastIdx) {
                    this.activeStressLunges[i] = this.activeStressLunges[lastIdx];
                }
                this.activeStressLunges.pop();
                continue;
            }
            const elapsed = time - l.startAt;
            const t = elapsed / l.duration;

            if (t >= 1) {
                const iso = toIsoElev(l.unitRef.x, l.unitRef.y, this.context.systems.getTerrainSystem().getHeightAt(l.unitRef.x, l.unitRef.y));
                const v = visual as unknown as { setPosition?: (x: number, y: number) => void };
                if (v.setPosition) {
                    v.setPosition(iso.x, iso.y);
                }
                const lastIdx = this.activeStressLunges.length - 1;
                if (i !== lastIdx) {
                    this.activeStressLunges[i] = this.activeStressLunges[lastIdx];
                }
                this.activeStressLunges.pop();
                continue;
            }

            const half = 0.5;
            let k: number;
            let x: number;
            let y: number;
            if (t < half) {
                k = t / half;
                x = Phaser.Math.Linear(l.startX, l.endX, k);
                y = Phaser.Math.Linear(l.startY, l.endY, k);
            } else {
                k = (t - half) / half;
                x = Phaser.Math.Linear(l.endX, l.startX, k);
                y = Phaser.Math.Linear(l.endY, l.startY, k);
            }

            const v = visual as unknown as { setPosition?: (x: number, y: number) => void };
            if (v.setPosition) {
                v.setPosition(x, y);
            }
        }
    }

    // ─── Projectile ────────────────────────────────────────────────────────
    /** Render a projectile arc and impact feedback without applying damage. */
    public showProjectile(origin: { x: number; y: number }, target: { x: number; y: number; scene: Phaser.Scene }): void {
        this.fireProjectile(origin, { ...target, takeDamage: () => {} }, 0);
    }
    private fireProjectile(origin: { x: number; y: number }, target: { x: number; y: number; scene?: Phaser.Scene; takeDamage: (amt: number) => void }, dmg: number): void {
        const startIso = this.projectToIso(origin.x, origin.y);
        const endIso = this.projectToIso(target.x, target.y);

        const arrow = this.getPooledArrow(startIso.x, startIso.y - 20);
        const emitter = this.getPooledEmitter();
        emitter.setPosition?.(arrow.x, arrow.y);
        emitter.start?.();
        arrow.setDepth(startIso.y + 100);
        emitter.setDepth?.(Number.MAX_VALUE - 100);

        const midX = (startIso.x + endIso.x) / 2;
        const midY = (startIso.y + endIso.y) / 2 - 50;

        const curve = new Phaser.Curves.QuadraticBezier(
            new Phaser.Math.Vector2(startIso.x, startIso.y - 15),
            new Phaser.Math.Vector2(midX, midY - 50),
            new Phaser.Math.Vector2(endIso.x, endIso.y - 10)
        );

        const projectileObj = { t: 0, vec: new Phaser.Math.Vector2() };

        // Dynamic flight duration based on screen-space distance: a nearby target
        // should be hit in ~200ms, not the same 800ms as a far one. This removes the
        // jarring "arrow hangs in the air" feel at close range.
        const flightDist = Phaser.Math.Distance.Between(startIso.x, startIso.y, endIso.x, endIso.y);
        const ARROW_SPEED_PX_PER_SEC = 420;
        const flightDuration = Math.max(200, Math.min(900, (flightDist / ARROW_SPEED_PX_PER_SEC) * 1000));

        this.context.scene.tweens.add({
            targets: projectileObj,
            t: 1,
            duration: flightDuration,
            onUpdate: () => {
                curve.getPoint(projectileObj.t, projectileObj.vec);
                arrow.setPosition(projectileObj.vec.x, projectileObj.vec.y);
                const tangent = curve.getTangent(projectileObj.t);
                arrow.setRotation(tangent.angle());
                emitter.setPosition?.(projectileObj.vec.x, projectileObj.vec.y);
            },
            onComplete: () => {
                this.recycleStressProjectile({
                    arrow,
                    emitter,
                    originX: origin.x,
                    originY: origin.y,
                    targetX: target.x,
                    targetY: target.y,
                    p0x: startIso.x,
                    p0y: startIso.y - 15,
                    p1x: midX,
                    p1y: midY - 50,
                    p2x: endIso.x,
                    p2y: endIso.y - 10,
                    startAt: 0,
                    duration: 800,
                    dmg,
                    takeDamage: target.takeDamage,
                    started: true,
                    finished: true,
                });
                if (target.takeDamage) {
                    target.takeDamage(dmg);
                    this.context.systems.getFeedbackSystem().showHitSpark(target.x, target.y, 'Pierce');
                    if (dmg > 0) this.context.systems.getFeedbackSystem().showHitFlash(target.x, target.y);

                    if (dmg > 0) this.context.systems.getFeedbackSystem().showDamageNumber(target.x, target.y, Math.round(dmg), 'Pierce');
                    this.context.systems.getProceduralSound().playAttackImpact(target.x, target.y, 'Pierce');
                }
            }
        });
    }


    // ─── Debug Rendering ───────────────────────────────────────────────────
    private drawDebugLines(): void {
        if (this.debugGraphicsDirty) {
            this.debugGraphics.clear();
        }
        let drewAny = false;
        const terrain = this.context.systems.getTerrainSystem();
        const units = this.context.entities.getUnits().getChildren() as unknown as GameUnit[];
        for (let i = 0; i < units.length; i++) {
            const u = units[i];
            const hasTarget = Boolean(u.target && u.target.scene);
            const hasPath = Boolean(u.path && u.path.length > 0);
            if (!hasTarget && !hasPath) continue;

            const startIso = toIsoElev(u.x, u.y, terrain.getHeightAt(u.x, u.y));
            if (hasTarget) {
                const tgt = u.target as Phaser.GameObjects.Image;
                const endIso = toIsoElev(tgt.x, tgt.y, terrain.getHeightAt(tgt.x, tgt.y));
                this.debugGraphics.lineStyle(2, 0xff0000, 0.7);
                this.debugGraphics.beginPath();
                this.debugGraphics.moveTo(startIso.x, startIso.y);
                this.debugGraphics.lineTo(endIso.x, endIso.y);
                this.debugGraphics.strokePath();
                drewAny = true;
            }

            if (hasPath) {
                const dest = u.path![u.path!.length - 1];
                const endIso = toIsoElev(dest.x, dest.y, terrain.getHeightAt(dest.x, dest.y));
                this.debugGraphics.lineStyle(1, 0xffffff, 0.5);
                this.debugGraphics.beginPath();
                this.debugGraphics.moveTo(startIso.x, startIso.y);
                this.debugGraphics.lineTo(endIso.x, endIso.y);
                this.debugGraphics.strokePath();
                drewAny = true;
            }
        }
        this.debugGraphicsDirty = drewAny;
    }

    private drawUnitPaths(time: number): void {
        const units = this.context.entities.getUnits().getChildren() as unknown as GameUnit[];
        let terrain: ReturnType<NonNullable<typeof this.context.systems.getTerrainSystem>> | undefined;
        let drewAny = false;
        const fadeDuration = 1500;
        for (let idx = 0; idx < units.length; idx++) {
            const u = units[idx];
            if (!u.path || !u.pathCreatedAt) continue;
            const age = time - u.pathCreatedAt;
            if (age >= fadeDuration || u.path.length <= u.pathStep) continue;
            if (u.getData('owner') !== 0) continue;
            if (!COMBAT_UNIT_TYPE_SET.has(u.unitType)) continue;

            if (!drewAny) {
                if (this.pathGraphicsDirty) {
                    this.pathGraphics.clear();
                }
                terrain = this.context.systems.getTerrainSystem?.();
                drewAny = true;
            }
            const alpha = Phaser.Math.Clamp(1 - (age / fadeDuration), 0, 1);
            let maxRoadTier = terrain?.getRoadTierAt?.(u.x, u.y) ?? 0;
            this.pathGraphics.beginPath();
            const startIso = toIsoElev(u.x, u.y, terrain?.getHeightAt(u.x, u.y) ?? 0);
            this.pathGraphics.moveTo(startIso.x, startIso.y);
            for (let i = u.pathStep; i < u.path.length; i++) {
                const pt = u.path[i];
                const ptRoadTier = terrain?.getRoadTierAt?.(pt.x, pt.y) ?? 0;
                if (ptRoadTier > maxRoadTier) maxRoadTier = ptRoadTier;
                const iso = toIsoElev(pt.x, pt.y, terrain?.getHeightAt(pt.x, pt.y) ?? 0);
                this.pathGraphics.lineTo(iso.x, iso.y);
            }
            const pathColor = resolvePathOverlayColor(maxRoadTier);
            this.pathGraphics.lineStyle(2, pathColor, alpha);
            this.pathGraphics.strokePath();
            this.pathGraphics.lineStyle(6, pathColor, alpha * 0.3);
            this.pathGraphics.strokePath();
        }
        if (!drewAny && this.pathGraphicsDirty) {
            this.pathGraphics.clear();
        }
        this.pathGraphicsDirty = drewAny;
    }

    // ─── Unit Abilities ─────────────────────────────────────────────────────
    /** One blocked-ability line per window, so a multi-unit Q press explains itself once. */
    private lastAbilityBlockedFeedbackAt = Number.NEGATIVE_INFINITY;
    private static readonly ABILITY_BLOCKED_FEEDBACK_MS = 1500;

    /** Enemies inside the volley area centred on the unit's current target (or itself). */
    private collectVolleyTargets(unit: GameUnit): GameUnit[] {
        const targetX = unit.target ? unit.target.x : unit.x;
        const targetY = unit.target ? unit.target.y : unit.y;
        const owner = unit.getData('owner') as number;
        const areaRadius = 100;
        return this.context.entities.getUnits().getChildren().filter((e) => {
            if (e.getData('owner') === owner) return false;
            const img = e as Phaser.GameObjects.Image;
            const dx = img.x - targetX;
            const dy = img.y - targetY;
            return Math.sqrt(dx * dx + dy * dy) <= areaRadius;
        }) as unknown as GameUnit[];
    }

    private warnAbilityBlocked(unit: GameUnit, message: string): void {
        const now = this.context.scene.time?.now ?? 0;
        if (now - this.lastAbilityBlockedFeedbackAt < UnitSystem.ABILITY_BLOCKED_FEEDBACK_MS) return;
        this.lastAbilityBlockedFeedbackAt = now;
        this.context.systems.getFeedbackSystem?.()?.showFloatingText?.(unit.x, unit.y - 40, message, '#fca5a5');
    }

    public activateAbility(unit: GameUnit): boolean {
        const ability = UNIT_ABILITIES[unit.unitType];
        if (!ability) return false;

        const now = this.context.state.getSnapshot().gameTime;
        const lastUsed = unit.getData('abilityCooldown') as number | undefined;
        const config = ABILITY_CONFIG[ability];
        const volleyTargets = ability === UnitAbility.RAIN_FIRE ? this.collectVolleyTargets(unit) : null;
        const readiness = evaluateAbilityReadiness(ability, {
            now,
            // No stamp means the ability was never used, so it is ready at once.
            lastUsedAt: typeof lastUsed === 'number' ? lastUsed : null,
            hasTargets: volleyTargets === null || volleyTargets.length > 0,
        });
        // A refused press must not spend the cooldown the player is waiting on.
        if (!readiness.ok) {
            this.warnAbilityBlocked(unit, readiness.message ?? 'Ability not ready');
            return false;
        }

        unit.setData('abilityCooldown', now);

        switch (ability) {
            case UnitAbility.SHIELD_WALL: {
                // +50% armor for 5s, immobile
                unit.setData('shieldWall', true);
                const baseArmor = unit.getData('armor') as ArmorProfile || {};
                const boostedArmor: ArmorProfile = {};
                for (const [key, val] of Object.entries(baseArmor)) {
                    boostedArmor[key as DamageType] = (val ?? 0) * 1.5;
                }
                unit.setData('shieldWallOriginalArmor', baseArmor);
                unit.setData('armor', boostedArmor);
                // Stop movement
                const body = unit.body as Phaser.Physics.Arcade.Body;
                if (body) body.setVelocity(0, 0);
                unit.flowTarget = undefined;
                // Visual feedback
                if (unit.visual) {
                    unit.visual.setAlpha(0.8);
                }
                // Remove after duration
                this.context.scene.time.delayedCall(config.duration, () => {
                    if (unit.scene) {
                        unit.setData('shieldWall', false);
                        unit.setData('armor', baseArmor);
                        if (unit.visual) unit.visual.setAlpha(1);
                    }
                });
                this.context.systems.getFeedbackSystem().showDamageNumber(unit.x, unit.y - 20, 0, 'Hack'); // Visual indicator
                return true;
            }
            case UnitAbility.RAIN_FIRE: {
                // Area volley: hit all enemies within 100px of unit's target or position.
                // The readiness check above already proved the area is not empty.
                const enemies = volleyTargets ?? [];

                // Deal 50% damage to each
                const profile: DamageProfile = (unit.getData('damage') as DamageProfile) || { [DamageType.PIERCE]: 10 };
                const halfDmgProfile = scaleDamageProfile(profile, 0.5);

                const soldiers = (unit.getData('soldierStates') as SoldierState[] | undefined) ?? [];
                for (let i = 0; i < enemies.length; i++) {
                    const enemy = enemies[i];
                    const enemyArmor = (enemy.getData('armor') as ArmorProfile) || {};
                    const finalDmg = computeDamage(halfDmgProfile, enemyArmor);
                    if (enemy.takeDamage) {
                        enemy.takeDamage(Math.round(finalDmg));
                    }
                    // Show damage number
                    this.context.systems.getFeedbackSystem().showDamageNumber(enemy.x, enemy.y, Math.round(finalDmg), 'Pierce');
                    // Fire visual arrow
                    const origin = this.resolveProjectileOrigin(
                        unit,
                        soldiers.length > 0 ? soldiers[i % soldiers.length] : undefined,
                    );
                    this.fireProjectile(
                        origin,
                        { x: enemy.x, y: enemy.y, scene: enemy.scene, takeDamage: () => {} },
                        0 // Visual only, damage already applied
                    );
                }
                return true;
            }
            case UnitAbility.CHARGE: {
                // 2x damage on first hit after sprinting
                unit.setData('charging', true);
                // Visual feedback
                if (unit.visual) {
                    (unit.visual as unknown as Phaser.GameObjects.Image).setTint(0xff8800);
                }
                // Remove after duration
                this.context.scene.time.delayedCall(config.duration, () => {
                    if (unit.scene) {
                        unit.setData('charging', false);
                        if (unit.visual) (unit.visual as unknown as Phaser.GameObjects.Image).clearTint();
                    }
                });
                return true;
            }
        }
        return false;
    }

}
