import { isStorageDropsite } from '../runtime/SettlementStorageModel';
import {
    VILLAGER_ALL_CLEAR_RADIUS,
    VILLAGER_FLEE_SPEED_MULTIPLIER,
    VILLAGER_MANUAL_COMMAND_GRACE_MS,
    VILLAGER_PANIC_TINT,
    VILLAGER_THREAT_RADIUS,
    VILLAGER_THREAT_SCAN_INTERVAL_MS,
    computeEmergencyFleePoint,
    findNearestHostileThreat,
    isVillagerShelterBuilding,
    selectBestVillagerShelter,
    selectTownBellShelter,
    shouldAutoResumeFromShelter,
    TOWN_BELL_EVENTS,
    type TownBellSnapshot,
    type HostileMilitaryPoint,
    type ShelterBuildingCandidate,
} from '../runtime/VillagerShelterModel';
import Phaser from 'phaser';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { UnitState, VillagerData, BuildingType, Season } from '../../types';
import { VILLAGER_SPEED, VILLAGER_CARRY_CAPACITY, VILLAGER_GATHER_RATE_MS, GOLD_MINE_SEARCH_RADIUS } from '../../constants';
import { toIsoElevInto, type Point2D } from '../utils/iso';

// ── Carry-bar colors by resource type ─────────────────────────────────
const CARRY_COLORS: Record<string, number> = {
    wood: 0x8B4513,
    food: 0xFACC15,
    gold: 0xFFD700,
};

const TREE_SEARCH_RADIUS = 300;
const PATH_ARRIVAL_TOLERANCE = 64;
const CARRY_PATH_RETRY_MS = 500;

// Resource jobs share the same 2.5s gather cadence, but their per-tick output
// is tuned separately so permanent infrastructure is worth building.
const WOOD_GATHER_AMOUNT_PER_TICK = 2;
const FARM_FOOD_GATHER_AMOUNT_PER_TICK = 3;
const WOOD_CARRY_CAPACITY = 20;

type PathResult = 'moving' | 'arrived' | 'unreachable';
interface VillagerShelterState {
    status: 'fleeing' | 'sheltered';
    shelterBuilding?: Phaser.GameObjects.GameObject;
    resumeJobBuilding?: Phaser.GameObjects.GameObject;
    calmElapsedMs: number;
}
type VillagerFacing = 'north' | 'south' | 'east' | 'west';

const VILLAGER_FACING_TEXTURES: Record<VillagerFacing, string> = {
    north: 'villager_north',
    south: 'villager_south',
    east: 'villager_east',
    west: 'villager_west',
};

export function facingFromMovement(dx: number, dy: number): VillagerFacing {
    if (Math.abs(dx) > Math.abs(dy)) return dx >= 0 ? 'east' : 'west';
    return dy >= 0 ? 'south' : 'north';
}

export const VILLAGER_ROAD_STAMP_INTERVAL_MS = 650;
export const VILLAGER_WALK_TRAFFIC_HEAT = 0.18;
export const VILLAGER_CARRY_TRAFFIC_HEAT = 0.34;

export interface VillagerWorkCadence {
    readonly moveSpeedMultiplier: number;
    readonly gatherRateMultiplier: number;
}

export interface WorkerMotionPose {
    readonly offsetY: number;
    readonly rotation: number;
}

/**
 * Resolves the street-facing doorway/loading apron for a building when present,
 * falling back to its world center so workers, carts, and townsfolk converge
 * cleanly on the same building frontage.
 */
interface VillagerVisualSprite {
    setY?: (y: number) => unknown;
    setRotation?: (r: number) => unknown;
    setTexture?: (key: string) => unknown;
    setTint?: (tint: number) => unknown;
    clearTint?: () => unknown;
}

interface MutableShelterCandidate {
    building: Phaser.GameObjects.GameObject;
    type: BuildingType;
    x: number;
    y: number;
}

interface VillagerVisualCache {
    sprite?: VillagerVisualSprite;
    lastFacing?: VillagerFacing;
    phaseOffset?: number;
    lastOffsetY: number;
    lastRotation: number;
    hasPose: boolean;
}

function resolveBuildingApproachPointInto(
    out: Point2D,
    building: Phaser.GameObjects.GameObject,
): Point2D {
    const b = building as Phaser.GameObjects.Image;
    const entrance = b.getData?.('entrancePoint') as { x?: number; y?: number } | undefined;
    if (
        entrance &&
        typeof entrance.x === 'number' &&
        Number.isFinite(entrance.x) &&
        typeof entrance.y === 'number' &&
        Number.isFinite(entrance.y)
    ) {
        out.x = entrance.x;
        out.y = entrance.y;
        return out;
    }
    out.x = b.x;
    out.y = b.y;
    return out;
}

export function resolveBuildingApproachPoint(
    building: Phaser.GameObjects.GameObject,
): { x: number; y: number } {
    return resolveBuildingApproachPointInto({ x: 0, y: 0 }, building);
}

/**
 * Computes seasonal and diurnal work-cadence multipliers for settlement workers.
 * Preserves a 1.0x baseline in daylight Summer (or when season/lighting data is
 * absent), boosts Autumn farm harvests, and gently slows Winter/nocturnal pace.
 */
export function resolveVillagerWorkCadence(options: {
    carryType?: 'wood' | 'food' | 'gold' | null;
    season?: Season;
    sunIntensity?: number;
}): VillagerWorkCadence {
    let diurnalMove = 1.0;
    let diurnalGather = 1.0;
    if (typeof options.sunIntensity === 'number' && Number.isFinite(options.sunIntensity)) {
        const sun = Math.max(0, Math.min(1, options.sunIntensity));
        if (sun < 0.6) {
            const nightFactor = (0.6 - sun) / 0.6;
            diurnalMove = 1 - nightFactor * 0.10;
            diurnalGather = 1 - nightFactor * 0.12;
        }
    }

    const seasonMove = options.season === Season.WINTER ? 0.94 : 1.0;

    let seasonGather = 1.0;
    if (options.carryType === 'food') {
        switch (options.season) {
            case Season.AUTUMN:
                seasonGather = 1.15;
                break;
            case Season.SPRING:
                seasonGather = 1.05;
                break;
            case Season.WINTER:
                seasonGather = 0.85;
                break;
            case Season.SUMMER:
            default:
                seasonGather = 1.0;
                break;
        }
    }

    return {
        moveSpeedMultiplier: diurnalMove * seasonMove,
        gatherRateMultiplier: diurnalGather * seasonGather,
    };
}

/**
 * Deterministic child-sprite pose for worker walk bobbing and rhythmic
 * chopping/harvesting sway without allocating extra GameObjects.
 */
export function computeWorkerMotionPose(
    mode: 'walk' | 'gather' | 'idle',
    phaseMs: number,
    isCarrying: boolean,
): WorkerMotionPose {
    if (mode === 'walk') {
        const freq = isCarrying ? 0.0085 : 0.0115;
        const wave = Math.sin(phaseMs * freq);
        return {
            offsetY: -Math.abs(wave) * (isCarrying ? 1.5 : 2.2),
            rotation: wave * (isCarrying ? 0.035 : 0.05),
        };
    }
    if (mode === 'gather') {
        const swing = Math.sin(phaseMs * 0.009);
        return {
            offsetY: -Math.max(0, swing) * 1.4,
            rotation: swing * 0.14,
        };
    }
    return { offsetY: 0, rotation: 0 };
}

export class VillagerSystem {
    private readonly context: GameContext<MainScene>;
    private villagers: VillagerData[] = [];
    private nextId: number = 0;
    private roadStampAccumulatorMs = 0;
    private motionClockMs = 0;
    private threatScanAccumulatorMs = 0;

    /** Pre-allocated scan buffer and object pool for active military units during throttled raid checks */
    private readonly hostileUnits: HostileMilitaryPoint[] = [];
    private readonly hostileUnitPool: Array<{ x: number; y: number; owner: number }> = [];
    /** Reusable scratch point for zero-allocation isometric projection in 60Hz visual sync */
    private readonly isoScratch: Point2D = { x: 0, y: 0 };
    /** Reusable scratch point for zero-allocation building approach lookups */
    private readonly approachScratch: Point2D = { x: 0, y: 0 };
    /** Per-visual cached sprite/facing/motion state to avoid repeated 60Hz getData() lookups */
    private readonly visualCache = new WeakMap<object, VillagerVisualCache>();
    /** Cached dropsite per gold-carrying villager to avoid 60Hz full-building scans */
    private readonly carryDropsiteByVillager: Map<string, Phaser.GameObjects.GameObject> = new Map();
    /** Pooled shelter building candidates reused across Town Bell & raid threat scans */
    private readonly shelterCandidatePool: MutableShelterCandidate[] = [];
    private readonly shelterCandidatesByOwner: Map<number, MutableShelterCandidate[]> = new Map();
    private readonly shelterOwnerListsPool: MutableShelterCandidate[][] = [];
    private readonly shelterSingleOwnerScratch: MutableShelterCandidate[] = [];
    /** Transient raid-evasion & shelter state keyed by villager id */
    private readonly shelterStates: Map<string, VillagerShelterState> = new Map();
    /** Grace window (motionClockMs) where explicit player commands override auto-shelter */
    private readonly manualCommandGraceUntil: Map<string, number> = new Map();
    /** Faction owners with an active Town Bell civic alarm */
    private readonly townBellOwners: Set<number> = new Set();

    /** Carry-bar rectangles keyed by villager id */
    private carryVisuals: Map<string, Phaser.GameObjects.Rectangle> = new Map();

    private destroyed = false;
    private readonly onToggleTownBell: (payload?: { owner?: number; active?: boolean }) => void;
    private readonly onRequestTownBellSnapshot: () => void;
    private readonly onSceneShutdown: () => void;

    constructor(ctx: GameContext<MainScene> | MainScene) {
        this.context = normalizeGameContext(ctx);
        this.onToggleTownBell = (payload) => {
            const owner = typeof payload?.owner === 'number' ? payload.owner : 0;
            if (typeof payload?.active === 'boolean') {
                this.setTownBellActive(payload.active, owner);
            } else {
                this.toggleTownBell(owner);
            }
        };
        this.onRequestTownBellSnapshot = () => this.emitTownBellSnapshot();
        this.onSceneShutdown = () => this.destroy();

        const shutdownEvent = Phaser.Scenes?.Events?.SHUTDOWN ?? 'shutdown';
        this.context.scene?.events?.once?.(shutdownEvent, this.onSceneShutdown);
        this.context.scene?.game?.events?.on?.(TOWN_BELL_EVENTS.TOGGLE, this.onToggleTownBell);
        this.context.scene?.game?.events?.on?.(TOWN_BELL_EVENTS.REQUEST_SNAPSHOT, this.onRequestTownBellSnapshot);
    }

    public destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        const shutdownEvent = Phaser.Scenes?.Events?.SHUTDOWN ?? 'shutdown';
        this.context.scene?.events?.off?.(shutdownEvent, this.onSceneShutdown);
        this.context.scene?.game?.events?.off?.(TOWN_BELL_EVENTS.TOGGLE, this.onToggleTownBell);
        this.context.scene?.game?.events?.off?.(TOWN_BELL_EVENTS.REQUEST_SNAPSHOT, this.onRequestTownBellSnapshot);
        for (const rect of this.carryVisuals.values()) {
            rect.destroy();
        }
        this.carryVisuals.clear();
        this.shelterStates.clear();
        this.manualCommandGraceUntil.clear();
        this.townBellOwners.clear();
        this.carryDropsiteByVillager.clear();
        this.hostileUnits.length = 0;
        this.hostileUnitPool.length = 0;
        this.releaseShelterCandidatesByOwner();
        this.shelterSingleOwnerScratch.length = 0;
        this.shelterOwnerListsPool.length = 0;
        this.shelterCandidatePool.length = 0;
        this.villagers.length = 0;
    }

    // ──────────────────────────────────────────────────────────────────────
    //  SPAWN
    // ──────────────────────────────────────────────────────────────────────

    public spawnVillager(x: number, y: number, owner: number = 0): VillagerData {
        const id = `villager_${this.nextId++}`;

        const visual = this.context.scene.add.container(0, 0);
        this.context.entities.getWorldVisuals().add(visual);
        if (this.context.scene.worldLayer) this.context.scene.worldLayer.add(visual);
        if (this.context.scene.uiCamera) this.context.scene.uiCamera.ignore(visual);

        const primaryColor = this.context.scene.getFactionColor(owner);
        const shadow = this.context.scene.add.graphics();
        shadow.fillStyle(primaryColor, 0.35).fillEllipse(0, 0, 12, 6);
        const sprite = this.context.scene.add.image(0, 0, VILLAGER_FACING_TEXTURES.south)
            .setOrigin(0.5, 0.91)
            .setScale(0.22);
        visual.add([
            shadow,
            sprite,
        ]);
        visual.setData('villagerSprite', sprite);
        visual.setData('villagerFacing', 'south');
        this.visualCache.set(visual, {
            sprite: sprite as VillagerVisualSprite,
            lastFacing: 'south',
            lastOffsetY: 0,
            lastRotation: 0,
            hasPose: false,
        });

        if (!this.context.scene.worldLayer) this.context.scene.add.existing(visual);

        const iso = toIsoElevInto(this.isoScratch, x, y, this.context.systems.getTerrainSystem().getHeightAt(x, y));
        visual.setPosition(iso.x, iso.y).setDepth(iso.y);

        const villager: VillagerData = {
            id,
            x,
            y,
            owner,
            state: UnitState.IDLE,
            visual,
            path: undefined,
            pathStep: 0,
            jobBuilding: undefined,
            // Spatial economy carry state
            carryAmount: 0,
            carryType: null,
            gatherTimer: 0,
            targetResource: undefined,
        };

        this.villagers.push(villager);

        if (owner === 0) {
            this.context.state.setPopulation(this.context.state.getSnapshot().population + 1);
        }

        return villager;
    }

    // ──────────────────────────────────────────────────────────────────────
    //  UPDATE LOOP
    // ──────────────────────────────────────────────────────────────────────

    public update(_time: number, delta: number): void {
        if (this.destroyed) return;
        const clampedDelta = Math.max(0, delta);
        this.motionClockMs += clampedDelta;
        this.roadStampAccumulatorMs += clampedDelta;
        const shouldStampRoad = this.roadStampAccumulatorMs >= VILLAGER_ROAD_STAMP_INTERVAL_MS;
        if (shouldStampRoad) {
            this.roadStampAccumulatorMs %= VILLAGER_ROAD_STAMP_INTERVAL_MS;
        }

        this.threatScanAccumulatorMs += clampedDelta;
        if (this.threatScanAccumulatorMs >= VILLAGER_THREAT_SCAN_INTERVAL_MS) {
            const scanElapsedMs = this.threatScanAccumulatorMs;
            this.threatScanAccumulatorMs %= VILLAGER_THREAT_SCAN_INTERVAL_MS;
            this.scanRaidThreats(scanElapsedMs);
        }

        const season = this.context.state?.getSnapshot?.()?.currentSeason;
        const sunIntensity = (
            this.context.scene as MainScene & {
                dayNightSystem?: { getState?: () => { sunIntensity: number } };
            }
        )?.dayNightSystem?.getState?.()?.sunIntensity;

        let diurnalMove = 1.0;
        let diurnalGather = 1.0;
        if (typeof sunIntensity === 'number' && Number.isFinite(sunIntensity)) {
            const sun = Math.max(0, Math.min(1, sunIntensity));
            if (sun < 0.6) {
                const nightFactor = (0.6 - sun) / 0.6;
                diurnalMove = 1 - nightFactor * 0.10;
                diurnalGather = 1 - nightFactor * 0.12;
            }
        }
        const moveSpeedMultiplier = diurnalMove * (season === Season.WINTER ? 0.94 : 1.0);
        const baseGatherRateMultiplier = diurnalGather;
        let foodSeasonGather = 1.0;
        if (season === Season.AUTUMN) foodSeasonGather = 1.15;
        else if (season === Season.SPRING) foodSeasonGather = 1.05;
        else if (season === Season.WINTER) foodSeasonGather = 0.85;
        const foodGatherRateMultiplier = diurnalGather * foodSeasonGather;
        const terrain = this.context.systems.getTerrainSystem?.();

        for (let i = 0; i < this.villagers.length; i++) {
            this.updateVillagerLogic(
                this.villagers[i],
                delta,
                moveSpeedMultiplier,
                baseGatherRateMultiplier,
                foodGatherRateMultiplier,
                terrain,
                shouldStampRoad,
            );
        }
    }

    private updateVillagerLogic(
        villager: VillagerData,
        delta: number,
        moveSpeedMultiplier: number,
        baseGatherRateMultiplier: number,
        foodGatherRateMultiplier: number,
        terrain: ReturnType<GameContext<MainScene>['systems']['getTerrainSystem']> | undefined,
        shouldStampRoad: boolean,
    ): void {
        if (villager.state === UnitState.CARRYING && villager.jobBuilding) {
            if (this.isGoldMineObject(villager.jobBuilding)) {
                const dropsite = this.resolveDropsite(villager);
                if (!dropsite || !dropsite.active) {
                    this.recoverCarryFromDestroyedDropsite(villager);
                    return;
                }
            } else if (!villager.jobBuilding.active) {
                this.recoverCarryFromDestroyedDropsite(villager);
                return;
            }
        }

        // ── PATH FOLLOWING ──
        if (villager.path && villager.path.length > 0) {
            if (villager.pathStep !== undefined && villager.pathStep >= villager.path.length) {
                const arrivedState = villager.state;
                villager.path = undefined;
                villager.pathStep = 0;

                const shelterState = this.shelterStates.get(villager.id);
                if (shelterState?.status === 'fleeing') {
                    this.onArrivedAtShelter(villager, shelterState);
                    return;
                }

                switch (arrivedState) {
                    case UnitState.MOVING_TO_WORK:
                        this.startWorking(villager);
                        break;
                    case UnitState.CARRYING:
                        this.depositCarry(villager);
                        break;
                    case UnitState.GATHERING:
                        // Arrived at resource — reset timer, gathering starts next tick
                        villager.gatherTimer = 0;
                        break;
                    case UnitState.MOVING_TO_RALLY:
                        villager.state = UnitState.IDLE;
                        villager.rallyPoint = undefined; // Arrived — allow future rally moves if pushed far away again
                        break;
                }
                return;
            }

            const next = villager.path[villager.pathStep!];
            const dx = next.x - villager.x;
            const dy = next.y - villager.y;
            const distSq = dx * dx + dy * dy;
            if (distSq < 16) {
                villager.pathStep!++;
            } else {
                const dt = delta / 1000;
                const dist = Math.sqrt(distSq);
                this.updateFacing(villager, dx, dy);
                const roadSpeedMult = terrain?.getRoadSpeedMultiplierAt?.(villager.x, villager.y) ?? 1.0;
                const isFleeing = this.shelterStates.get(villager.id)?.status === 'fleeing';
                const fleeMult = isFleeing ? VILLAGER_FLEE_SPEED_MULTIPLIER : 1.0;
                const step = VILLAGER_SPEED * roadSpeedMult * moveSpeedMultiplier * fleeMult * dt;
                villager.x += (dx / dist) * step;
                villager.y += (dy / dist) * step;
                if (shouldStampRoad && dt > 0 && terrain?.emergentRoads?.recordTrafficAt) {
                    const heat = villager.state === UnitState.CARRYING
                        ? VILLAGER_CARRY_TRAFFIC_HEAT
                        : VILLAGER_WALK_TRAFFIC_HEAT;
                    terrain.emergentRoads.recordTrafficAt(villager.x, villager.y, heat);
                }
                this.syncVisual(villager, terrain);
                this.applyWorkerMotionVisual(villager, 'walk');
            }
            return; // Don't run state logic while following a path
        }

        // ── STATE MACHINE (no active path) ──
        switch (villager.state) {
            case UnitState.WORKING:
                this.startWorking(villager);
                break;
            case UnitState.GATHERING:
                this.processGathering(
                    villager,
                    delta,
                    villager.carryType === 'food' ? foodGatherRateMultiplier : baseGatherRateMultiplier,
                );
                break;
            case UnitState.CARRYING:
                // A blocked return route must not turn the worker into reusable idle labor
                // or teleport the load. Retry the same dropsite at a bounded cadence.
                this.applyWorkerMotionVisual(villager, 'idle');
                villager.gatherTimer += delta;
                if (villager.gatherTimer >= CARRY_PATH_RETRY_MS) {
                    villager.gatherTimer = 0;
                    this.resumeCarryToDropsite(villager);
                }
                break;
            default:
                this.applyWorkerMotionVisual(villager, 'idle');
                break;
            // IDLE and MOVING_TO_RALLY wait for external assignment.
            // MOVING_TO_WORK should always own a path; assignJob resolves the
            // adjacent/unreachable one-point cases before entering this loop.
        }
    }

    private getVisualCache(visual: Phaser.GameObjects.Container): VillagerVisualCache {
        let cache = this.visualCache.get(visual);
        if (!cache) {
            const getData = typeof visual.getData === 'function' ? visual.getData.bind(visual) : undefined;
            cache = {
                sprite: getData?.('villagerSprite') as VillagerVisualSprite | undefined,
                lastFacing: getData?.('villagerFacing') as VillagerFacing | undefined,
                lastOffsetY: 0,
                lastRotation: 0,
                hasPose: false,
            };
            this.visualCache.set(visual, cache);
        } else if (!cache.sprite && typeof visual.getData === 'function') {
            cache.sprite = visual.getData('villagerSprite') as VillagerVisualSprite | undefined;
        }
        return cache;
    }

    private updateFacing(villager: VillagerData, dx: number, dy: number): void {
        const visual = villager.visual;
        if (!visual) return;

        const facing = facingFromMovement(dx, dy);
        const cache = this.getVisualCache(visual);
        if (cache.lastFacing === facing) return;

        const sprite = cache.sprite;
        if (!sprite) return;
        sprite.setTexture?.(VILLAGER_FACING_TEXTURES[facing]);
        cache.lastFacing = facing;
        visual.setData?.('villagerFacing', facing);
    }

    // ──────────────────────────────────────────────────────────────────────
    //  STATE: WORKING — dispatch by building type
    // ──────────────────────────────────────────────────────────────────────

    private startWorking(villager: VillagerData): void {
        const bld = villager.jobBuilding;
        if (!bld) { this.clearJobBuilding(villager); villager.state = UnitState.IDLE; return; }

        const def = (bld as Phaser.GameObjects.Image).getData('def') as { type: BuildingType } | undefined;
        // Gold mine resource nodes have no building def — route directly to gold loop
        if (!def && this.isGoldMineObject(bld)) {
            this.beginGoldLoop(villager, bld as Phaser.GameObjects.Image);
            return;
        }
        if (!def) { this.clearJobBuilding(villager); villager.state = UnitState.IDLE; return; }
        if (def.type === BuildingType.TOWN_CENTER) {
            this.beginGoldLoop(villager);
            return;
        }
        switch (def.type) {
            case BuildingType.LUMBER_CAMP:
                this.beginLumberLoop(villager);
                break;
            case BuildingType.FARM:
                this.beginFarmLoop(villager);
                break;
            case BuildingType.HUNTERS_LODGE:
                // Passive income remains assigned; worker is considered working.
                villager.state = UnitState.WORKING;
                break;
            default:
                this.clearJobBuilding(villager);
                villager.state = UnitState.IDLE;
        }
    }

    // ──────────────────────────────────────────────────────────────────────
    //  LUMBER CAMP carry loop
    // ──────────────────────────────────────────────────────────────────────

    private beginLumberLoop(villager: VillagerData): void {
        const tree = this.findNearestTree(villager.x, villager.y);
        if (!tree) { this.clearJobBuilding(villager); villager.state = UnitState.IDLE; return; }

        villager.targetResource = tree;
        villager.carryType = 'wood';
        villager.gatherTimer = 0;
        villager.state = UnitState.GATHERING;
        if (this.pathTo(villager, tree.x, tree.y) === 'unreachable') {
            this.abortJob(villager);
        }
    }

    // ──────────────────────────────────────────────────────────────────────
    //  FARM carry loop
    // ──────────────────────────────────────────────────────────────────────

    private beginFarmLoop(villager: VillagerData): void {
        villager.carryType = 'food';
        villager.gatherTimer = 0;
        villager.targetResource = villager.jobBuilding; // farm IS the resource
        villager.state = UnitState.GATHERING;
        // Already at farm — no path needed
    }

    // ──────────────────────────────────────────────────────────────────────
    //  GOLD MINE carry loop
    // ──────────────────────────────────────────────────────────────────────

    private beginGoldLoop(villager: VillagerData, preferredMine?: Phaser.GameObjects.Image): void {
        const mine = (preferredMine && preferredMine.active && !preferredMine.getData('isDepleted'))
            ? preferredMine
            : this.findNearestGoldMine(villager.x, villager.y);
        if (!mine) { this.clearJobBuilding(villager); villager.state = UnitState.IDLE; return; }

        villager.targetResource = mine;
        villager.carryType = 'gold';
        villager.gatherTimer = 0;
        villager.state = UnitState.GATHERING;
        if (this.pathTo(villager, mine.x, mine.y) === 'unreachable') {
            this.abortJob(villager);
        }
    }

    // ──────────────────────────────────────────────────────────────────────
    //  STATE: GATHERING
    // ──────────────────────────────────────────────────────────────────────

    private processGathering(
        villager: VillagerData,
        delta: number,
        gatherRateMultiplier: number,
    ): void {
        // Validate resource
        if (villager.carryType === 'wood') {
            const tree = villager.targetResource;
            if (!tree || !(tree as Phaser.GameObjects.Image).active ||
                (tree as Phaser.GameObjects.Image).getData('isChopped')) {
                if (villager.carryAmount > 0) {
                    this.returnPartialCarry(villager);
                    return;
                }
                // Tree gone — find another or go idle
                const next = this.findNearestTree(villager.x, villager.y);
                if (!next) {
                    this.abortJob(villager);
                    return;
                }
                villager.targetResource = next;
                if (this.pathTo(villager, next.x, next.y) === 'unreachable') {
                    this.abortJob(villager);
                }
                return;
            }
        }

        // Validate gold mine resource
        if (villager.carryType === 'gold') {
            const mine = villager.targetResource;
            if (!mine || !(mine as Phaser.GameObjects.Image).active ||
                (mine as Phaser.GameObjects.Image).getData('isDepleted')) {
                if (villager.carryAmount > 0) {
                    this.returnPartialCarry(villager);
                    return;
                }
                const next = this.findNearestGoldMine(villager.x, villager.y);
                if (!next) {
                    this.abortJob(villager);
                    return;
                }
                villager.targetResource = next;
                if (this.pathTo(villager, next.x, next.y) === 'unreachable') {
                    this.abortJob(villager);
                }
                return;
            }
        }

        // Accumulate gather time scaled by precomputed seasonal & diurnal work cadence
        villager.gatherTimer += delta * gatherRateMultiplier;
        this.applyWorkerMotionVisual(villager, 'gather');

        if (villager.gatherTimer >= VILLAGER_GATHER_RATE_MS) {
            villager.gatherTimer -= VILLAGER_GATHER_RATE_MS;
            const cap = villager.carryType === 'wood'
                ? WOOD_CARRY_CAPACITY
                : VILLAGER_CARRY_CAPACITY[villager.carryType!] ?? 5;
            const gatherAmount = villager.carryType === 'wood'
                ? WOOD_GATHER_AMOUNT_PER_TICK
                : villager.carryType === 'food'
                  ? FARM_FOOD_GATHER_AMOUNT_PER_TICK
                  : 1;
            villager.carryAmount = Math.min(cap, villager.carryAmount + gatherAmount);
            // Play resource gather sound
            this.context.systems.getProceduralSound().playResourceGather(villager.x, villager.y);

            // Decrement gold mine remaining when gathering gold
            if (villager.carryType === 'gold' && villager.targetResource) {
                const mine = villager.targetResource as Phaser.GameObjects.Image;
                const remaining = mine.getData('goldRemaining') ?? 0;
                const newRemaining = remaining - 1;
                mine.setData('goldRemaining', newRemaining);
                if (newRemaining <= 0) {
                    mine.setData('isDepleted', true);
                    mine.setData('depletedAt', this.context.state.getSnapshot().gameTime);
                    mine.setData('isChopped', true);
                    // Update visual to stump-like
                    mine.setData('visualTexture', 'stump');
                    mine.setData('visualTint', 0xffffff);
                    mine.setData('visualScale', 0.075);
                    const vis = (mine as any).visual; // eslint-disable-line @typescript-eslint/no-explicit-any
                    if (vis && vis.active) {
                        vis.setTexture('stump');
                        vis.setTint(0xffffff);
                        vis.setScale(0.075);
                    }
                }
            }

            if (villager.carryAmount >= cap) {
                // Full — transition to CARRYING. The assigned dropsite remains
                // authoritative even when its route is temporarily unavailable.
                villager.state = UnitState.CARRYING;
                villager.gatherTimer = 0;
                this.showCarryVisual(villager);
                this.resumeCarryToDropsite(villager);
            }
        }
    }

    // ──────────────────────────────────────────────────────────────────────
    //  STATE: CARRYING → deposit and restart loop
    // ──────────────────────────────────────────────────────────────────────

    private returnPartialCarry(villager: VillagerData): void {
        villager.targetResource = undefined;
        villager.state = UnitState.CARRYING;
        villager.gatherTimer = 0;
        this.showCarryVisual(villager);
        this.resumeCarryToDropsite(villager);
    }

    private recoverCarryFromDestroyedDropsite(villager: VillagerData): void {
        // A destroyed dropsite can never recover like a temporarily blocked route.
        // Preserve already-gathered resources, drop the stale assignment, and make
        // the worker reusable instead of retrying a dead destination forever.
        this.carryDropsiteByVillager.delete(villager.id);
        villager.jobBuilding = undefined;
        villager.path = undefined;
        villager.pathStep = 0;
        villager.targetResource = undefined;
        this.depositCarry(villager);
    }

    private isGoldMineObject(obj: Phaser.GameObjects.GameObject | undefined): boolean {
        return Boolean(obj && (obj as Phaser.GameObjects.Image).getData?.('isGoldMine'));
    }

    private findNearestTownCenter(x: number, y: number, owner: number): Phaser.GameObjects.Image | null {
        const buildings = this.context.entities.getBuildings?.()?.getChildren?.() ?? [];
        let best: Phaser.GameObjects.Image | null = null;
        let bestDistSq = Infinity;

        for (let i = 0; i < buildings.length; i++) {
            const b = buildings[i] as Phaser.GameObjects.Image;
            if (!b.active || b.getData?.('owner') !== owner) continue;
            const def = b.getData?.('def') as { type?: BuildingType } | undefined;
            if (!isStorageDropsite(def?.type)) continue;
            const dx = b.x - x;
            const dy = b.y - y;
            const dSq = dx * dx + dy * dy;
            if (dSq < bestDistSq) {
                bestDistSq = dSq;
                best = b;
            }
        }
        return best;
    }

    private resolveDropsite(villager: VillagerData): Phaser.GameObjects.GameObject | null {
        const bld = villager.jobBuilding;
        if (!bld) return null;
        if (this.isGoldMineObject(bld)) {
            const cached = this.carryDropsiteByVillager.get(villager.id);
            if (cached && cached.active) {
                return cached;
            }
            const nearest = this.findNearestTownCenter(villager.x, villager.y, villager.owner);
            if (nearest) {
                this.carryDropsiteByVillager.set(villager.id, nearest);
            } else {
                this.carryDropsiteByVillager.delete(villager.id);
            }
            return nearest;
        }
        return bld;
    }

    private resumeCarryToDropsite(villager: VillagerData): void {
        const bld = villager.jobBuilding;
        if (!bld) {
            // Preserve the existing fallback for orphaned carry state. Normal
            // gather loops keep their assignment, while save/load reconnects it.
            this.depositCarry(villager);
            return;
        }

        const dropsite = this.resolveDropsite(villager);
        if (!dropsite || !dropsite.active) {
            this.recoverCarryFromDestroyedDropsite(villager);
            return;
        }

        const b = dropsite as Phaser.GameObjects.Image;
        const target = resolveBuildingApproachPointInto(this.approachScratch, dropsite);
        const ex = target.x - villager.x;
        const ey = target.y - villager.y;
        const cx = b.x - villager.x;
        const cy = b.y - villager.y;
        if (ex * ex + ey * ey < 400 || cx * cx + cy * cy < 400) {
            this.depositCarry(villager);
            return;
        }

        const result = this.pathToBuilding(villager, dropsite);
        if (result === 'arrived') {
            this.depositCarry(villager);
        }
        // A moving result owns a path. An unreachable result deliberately keeps
        // the CARRYING state and building reservation so later retries resume the
        // same load instead of exposing it to ordinary idle-worker assignment.
    }

    private depositCarry(villager: VillagerData): void {
        const dropsite = this.resolveDropsite(villager);
        this.carryDropsiteByVillager.delete(villager.id);
        if (villager.carryAmount > 0 && villager.carryType) {
            this.context.systems.getEconomySystem().depositResource(
                villager.owner,
                villager.carryType,
                villager.carryAmount,
                dropsite ?? undefined,
            );
        }

        // Reset carry state
        villager.carryAmount = 0;
        villager.gatherTimer = 0;
        this.removeCarryVisual(villager);

        const bld = villager.jobBuilding;
        if (!bld) { villager.carryType = null; villager.state = UnitState.IDLE; return; }

        if (this.isGoldMineObject(bld)) {
            const mine = bld as Phaser.GameObjects.Image;
            if (mine.active && !mine.getData('isDepleted')) {
                this.beginGoldLoop(villager, mine);
            } else {
                // An exhausted mine must not strand its miner: relay to the next
                // live node, mirroring how the lumber loop picks the next tree.
                this.clearJobBuilding(villager);
                const next = this.findNearestGoldMine(villager.x, villager.y);
                if (next) {
                    villager.jobBuilding = next;
                    next.setData('assignedWorker', villager);
                    this.beginGoldLoop(villager, next);
                } else {
                    villager.carryType = null;
                    villager.state = UnitState.IDLE;
                }
            }
            return;
        }

        const def = (bld as Phaser.GameObjects.Image).getData('def') as { type: BuildingType } | undefined;
        if (!def) { this.clearJobBuilding(villager); villager.carryType = null; villager.state = UnitState.IDLE; return; }
        if (def?.type === BuildingType.LUMBER_CAMP) {
            this.beginLumberLoop(villager);
        } else if (def?.type === BuildingType.FARM) {
            this.beginFarmLoop(villager);
        } else if (def?.type === BuildingType.TOWN_CENTER) {
            this.beginGoldLoop(villager);
        } else {
            villager.carryType = null;
            villager.state = UnitState.IDLE;
        }
    }

    // ──────────────────────────────────────────────────────────────────────
    //  RESOURCE FINDING
    // ──────────────────────────────────────────────────────────────────────

    private findNearestTree(x: number, y: number): Phaser.GameObjects.Image | null {
        const candidates = this.context.entities.getTreeSpatialHash().query(x, y, TREE_SEARCH_RADIUS) as Phaser.GameObjects.Image[];
        let best: Phaser.GameObjects.Image | null = null;
        let bestDistSq = Infinity;

        for (let i = 0; i < candidates.length; i++) {
            const t = candidates[i];
            if (!t.active || t.getData('isChopped') || t.getData('isGoldMine')) continue;
            const dx = t.x - x;
            const dy = t.y - y;
            const dSq = dx * dx + dy * dy;
            if (dSq < bestDistSq) {
                bestDistSq = dSq;
                best = t;
            }
        }
        return best;
    }

    private findNearestGoldMine(x: number, y: number): Phaser.GameObjects.Image | null {
        const candidates = this.context.entities.getTreeSpatialHash().query(x, y, GOLD_MINE_SEARCH_RADIUS) as Phaser.GameObjects.Image[];
        let best: Phaser.GameObjects.Image | null = null;
        let bestDistSq = Infinity;

        for (let i = 0; i < candidates.length; i++) {
            const t = candidates[i];
            if (!t.active || !t.getData('isGoldMine') || t.getData('isDepleted')) continue;
            const dx = t.x - x;
            const dy = t.y - y;
            const dSq = dx * dx + dy * dy;
            if (dSq < bestDistSq) {
                bestDistSq = dSq;
                best = t;
            }
        }
        return best;
    }

    // ──────────────────────────────────────────────────────────────────────
    //  PATH HELPERS
    // ──────────────────────────────────────────────────────────────────────

    private pathTo(villager: VillagerData, tx: number, ty: number): PathResult {
        // Never leave a stale path behind when a job retargets.
        villager.path = undefined;
        villager.pathStep = 0;

        const path = this.context.systems.getPathfinder().findPath(
            new Phaser.Math.Vector2(villager.x, villager.y),
            new Phaser.Math.Vector2(tx, ty),
        );
        if (path && path.length > 1) {
            villager.path = path;
            return 'moving';
        }

        // Pathfinder intentionally returns a one-point path both when the
        // target is already reached/adjacent and when no route exists. Treat
        // it as arrival only when that returned point is actually near target.
        if (path && path.length === 1) {
            const point = path[0];
            if (Phaser.Math.Distance.Between(point.x, point.y, tx, ty) <= PATH_ARRIVAL_TOLERANCE) {
                return 'arrived';
            }
        }
        return 'unreachable';
    }

    private pathToBuilding(villager: VillagerData, building: Phaser.GameObjects.GameObject): PathResult {
        const b = building as Phaser.GameObjects.Image;
        const target = resolveBuildingApproachPointInto(this.approachScratch, building);
        const targetX = target.x;
        const targetY = target.y;
        const result = this.pathTo(villager, targetX, targetY);
        if (result === 'unreachable' && (targetX !== b.x || targetY !== b.y)) {
            return this.pathTo(villager, b.x, b.y);
        }
        return result;
    }

    // ──────────────────────────────────────────────────────────────────────
    //  VISUAL HELPERS
    // ──────────────────────────────────────────────────────────────────────

    private syncVisual(
        villager: VillagerData,
        terrain?: ReturnType<GameContext<MainScene>['systems']['getTerrainSystem']>,
    ): void {
        if (villager.visual) {
            const terrainSys = terrain ?? this.context.systems.getTerrainSystem();
            const iso = toIsoElevInto(this.isoScratch, villager.x, villager.y, terrainSys.getHeightAt(villager.x, villager.y));
            villager.visual.setPosition(iso.x, iso.y);
            villager.visual.setDepth(iso.y);
        }
    }

    private applyWorkerMotionVisual(villager: VillagerData, mode: 'walk' | 'gather' | 'idle'): void {
        const visual = villager.visual;
        if (!visual) return;
        const cache = this.getVisualCache(visual);
        const sprite = cache.sprite;
        if (!sprite) return;

        let offsetY = 0;
        let rotation = 0;
        if (mode !== 'idle') {
            // Stable per-villager phase offset avoids robotic synchronized bobbing across crowds.
            let phaseOffset = cache.phaseOffset;
            if (typeof phaseOffset !== 'number') {
                phaseOffset = 0;
                for (let i = 0; i < villager.id.length; i++) {
                    phaseOffset = (phaseOffset * 31 + villager.id.charCodeAt(i)) % 4096;
                }
                cache.phaseOffset = phaseOffset;
            }

            if (mode === 'walk') {
                const isCarrying = villager.state === UnitState.CARRYING;
                const wave = Math.sin((this.motionClockMs + phaseOffset) * (isCarrying ? 0.0085 : 0.0115));
                offsetY = -Math.abs(wave) * (isCarrying ? 1.5 : 2.2);
                rotation = wave * (isCarrying ? 0.035 : 0.05);
            } else {
                const swing = Math.sin((villager.gatherTimer + phaseOffset) * 0.009);
                offsetY = -Math.max(0, swing) * 1.4;
                rotation = swing * 0.14;
            }
        }

        if (!cache.hasPose) {
            cache.hasPose = true;
            cache.lastOffsetY = offsetY;
            cache.lastRotation = rotation;
            sprite.setY?.(offsetY);
            sprite.setRotation?.(rotation);
            return;
        }
        if (offsetY !== cache.lastOffsetY) {
            cache.lastOffsetY = offsetY;
            sprite.setY?.(offsetY);
        }
        if (rotation !== cache.lastRotation) {
            cache.lastRotation = rotation;
            sprite.setRotation?.(rotation);
        }
    }

    private showCarryVisual(villager: VillagerData): void {
        if (!villager.visual || !villager.carryType) return;
        this.removeCarryVisual(villager);
        const color = CARRY_COLORS[villager.carryType] ?? 0xffffff;
        const rect = this.context.scene.add.rectangle(0, -18, 8, 4, color);
        villager.visual.add(rect);
        this.carryVisuals.set(villager.id, rect);
    }

    private removeCarryVisual(villager: VillagerData): void {
        const existing = this.carryVisuals.get(villager.id);
        if (existing) {
            existing.destroy();
            this.carryVisuals.delete(villager.id);
        }
    }

    // ──────────────────────────────────────────────────────────────────────
    //  PUBLIC API
    // ──────────────────────────────────────────────────────────────────────
    // Clear any previous building assignment to avoid stale reservations
    private clearJobBuilding(villager: VillagerData): void {
        this.carryDropsiteByVillager.delete(villager.id);
        if (villager.jobBuilding) {
            villager.jobBuilding.setData('assignedWorker', undefined);
            villager.jobBuilding = undefined;
        }
    }

    private abortJob(villager: VillagerData): void {
        this.clearJobBuilding(villager);
        villager.path = undefined;
        villager.pathStep = 0;
        villager.targetResource = undefined;
        villager.carryType = null;
        villager.carryAmount = 0;
        villager.gatherTimer = 0;
        villager.state = UnitState.IDLE;
        this.removeCarryVisual(villager);
    }

    // ──────────────────────────────────────────────────────────────────────
    //  RAID EVASION & SHELTER-SEEKING (EPIC #116 PHASE 6)
    // ──────────────────────────────────────────────────────────────────────

    private scanRaidThreats(elapsedMs: number): void {
        if (this.villagers.length === 0) return;

        let hostileCount = 0;
        const unitsGroup = this.context.entities?.getUnits?.();
        const children = unitsGroup?.getChildren?.();
        if (children && children.length > 0) {
            for (let i = 0; i < children.length; i++) {
                const u = children[i] as Phaser.GameObjects.GameObject & { x?: number; y?: number };
                if (!u?.active) continue;
                const hp = u.getData?.('hp') as number | undefined;
                if (typeof hp === 'number' && hp <= 0) continue;
                const owner = u.getData?.('owner') as number | undefined;
                if (typeof owner !== 'number' || owner < 0) continue;
                const unitType = (u.getData?.('unitType') ?? (u as unknown as { unitType?: string }).unitType) as string | undefined;
                if (!unitType || unitType === 'Villager' || unitType === 'Animal') continue;
                if (typeof u.x !== 'number' || typeof u.y !== 'number' || !Number.isFinite(u.x) || !Number.isFinite(u.y)) continue;
                let entry = this.hostileUnitPool[hostileCount];
                if (!entry) {
                    entry = { x: u.x, y: u.y, owner };
                    this.hostileUnitPool.push(entry);
                } else {
                    entry.x = u.x;
                    entry.y = u.y;
                    entry.owner = owner;
                }
                this.hostileUnits[hostileCount++] = entry;
            }
        }
        this.hostileUnits.length = hostileCount;

        if (this.hostileUnits.length === 0 && this.shelterStates.size === 0 && this.townBellOwners.size === 0) return;

        let sheltersCollected = false;
        let playerShelterChanged = false;
        const getOwnerShelters = (owner: number): readonly ShelterBuildingCandidate<Phaser.GameObjects.GameObject>[] => {
            if (!sheltersCollected) {
                this.collectShelterCandidatesByOwner();
                sheltersCollected = true;
            }
            return this.shelterCandidatesByOwner.get(owner) ?? [];
        };

        try {
            for (let i = 0; i < this.villagers.length; i++) {
                const villager = this.villagers[i];
                const bellActive = this.townBellOwners.has(villager.owner);
                const shelterState = this.shelterStates.get(villager.id);

                if (shelterState) {
                    if (shelterState.status === 'fleeing') {
                        // If the target shelter was destroyed mid-flight, re-route to another shelter.
                        if (shelterState.shelterBuilding && !shelterState.shelterBuilding.active) {
                            const threat = findNearestHostileThreat(
                                villager.x,
                                villager.y,
                                villager.owner,
                                this.hostileUnits,
                                VILLAGER_ALL_CLEAR_RADIUS,
                            );
                            if (threat) {
                                if (this.evacuateVillagerToShelter(villager, threat.x, threat.y, getOwnerShelters(villager.owner), true) && villager.owner === 0) {
                                    playerShelterChanged = true;
                                }
                            } else if (bellActive) {
                                if (this.evacuateVillagerForTownBell(villager, getOwnerShelters(villager.owner)) && villager.owner === 0) {
                                    playerShelterChanged = true;
                                }
                            } else {
                                this.resumeFromShelter(villager, true);
                                if (villager.owner === 0) playerShelterChanged = true;
                            }
                        }
                        continue;
                    }

                    // Sheltered: wait until threats clear beyond hysteresis radius for calm window,
                    // or hold safely inside while the player's Town Bell alarm remains active.
                    const nearbyThreat = findNearestHostileThreat(
                        villager.x,
                        villager.y,
                        villager.owner,
                        this.hostileUnits,
                        VILLAGER_ALL_CLEAR_RADIUS,
                    );
                    if (nearbyThreat) {
                        shelterState.calmElapsedMs = 0;
                        if (shelterState.shelterBuilding && !shelterState.shelterBuilding.active) {
                            if (this.evacuateVillagerToShelter(villager, nearbyThreat.x, nearbyThreat.y, getOwnerShelters(villager.owner), true) && villager.owner === 0) {
                                playerShelterChanged = true;
                            }
                        }
                    } else {
                        if (bellActive && shelterState.shelterBuilding && !shelterState.shelterBuilding.active) {
                            if (this.evacuateVillagerForTownBell(villager, getOwnerShelters(villager.owner)) && villager.owner === 0) {
                                playerShelterChanged = true;
                            }
                            continue;
                        }
                        shelterState.calmElapsedMs += elapsedMs;
                        if (shouldAutoResumeFromShelter(bellActive, villager.x, villager.y, villager.owner, this.hostileUnits, shelterState.calmElapsedMs)) {
                            this.resumeFromShelter(villager, true);
                            if (villager.owner === 0) playerShelterChanged = true;
                        }
                    }
                    continue;
                }

                const graceUntil = this.manualCommandGraceUntil.get(villager.id) ?? 0;
                if (this.motionClockMs < graceUntil) continue;

                const threat = findNearestHostileThreat(
                    villager.x,
                    villager.y,
                    villager.owner,
                    this.hostileUnits,
                    VILLAGER_THREAT_RADIUS,
                );
                if (threat) {
                    if (this.evacuateVillagerToShelter(villager, threat.x, threat.y, getOwnerShelters(villager.owner), true) && villager.owner === 0) {
                        playerShelterChanged = true;
                    }
                } else if (bellActive) {
                    if (this.evacuateVillagerForTownBell(villager, getOwnerShelters(villager.owner)) && villager.owner === 0) {
                        playerShelterChanged = true;
                    }
                }
            }
        } finally {
            if (sheltersCollected) {
                this.releaseShelterCandidatesByOwner();
            }
        }

        if (playerShelterChanged) {
            this.emitTownBellSnapshot();
        }
    }

    private acquireShelterCandidate(
        index: number,
        building: Phaser.GameObjects.GameObject,
        type: BuildingType,
        x: number,
        y: number,
    ): MutableShelterCandidate {
        let entry = this.shelterCandidatePool[index];
        if (!entry) {
            entry = { building, type, x, y };
            this.shelterCandidatePool.push(entry);
        } else {
            entry.building = building;
            entry.type = type;
            entry.x = x;
            entry.y = y;
        }
        return entry;
    }

    private collectShelterCandidatesByOwner(): void {
        this.releaseShelterCandidatesByOwner();
        const buildings = this.context.entities?.getBuildings?.()?.getChildren?.() ?? [];
        let poolIndex = 0;
        for (let i = 0; i < buildings.length; i++) {
            const b = buildings[i] as Phaser.GameObjects.Image;
            if (!b?.active) continue;
            const owner = b.getData?.('owner') as number | undefined;
            if (typeof owner !== 'number') continue;
            const def = b.getData?.('def') as { type?: BuildingType } | undefined;
            if (!isVillagerShelterBuilding(def?.type)) continue;
            if (typeof b.x !== 'number' || typeof b.y !== 'number') continue;

            let list = this.shelterCandidatesByOwner.get(owner);
            if (!list) {
                list = this.shelterOwnerListsPool.pop() ?? [];
                this.shelterCandidatesByOwner.set(owner, list);
            }
            list.push(this.acquireShelterCandidate(poolIndex++, b, def!.type!, b.x, b.y));
        }
    }

    private releaseShelterCandidatesByOwner(): void {
        for (const list of this.shelterCandidatesByOwner.values()) {
            list.length = 0;
            this.shelterOwnerListsPool.push(list);
        }
        this.shelterCandidatesByOwner.clear();
    }

    private collectShelterCandidatesForOwner(owner: number): readonly ShelterBuildingCandidate<Phaser.GameObjects.GameObject>[] {
        const out = this.shelterSingleOwnerScratch;
        out.length = 0;
        const buildings = this.context.entities?.getBuildings?.()?.getChildren?.() ?? [];
        let poolIndex = 0;
        for (let i = 0; i < buildings.length; i++) {
            const b = buildings[i] as Phaser.GameObjects.Image;
            if (!b?.active || b.getData?.('owner') !== owner) continue;
            const def = b.getData?.('def') as { type?: BuildingType } | undefined;
            if (!isVillagerShelterBuilding(def?.type)) continue;
            if (typeof b.x !== 'number' || typeof b.y !== 'number') continue;
            out.push(this.acquireShelterCandidate(poolIndex++, b, def!.type!, b.x, b.y));
        }
        return out;
    }

    private evacuateVillagerToShelter(
        villager: VillagerData,
        threatX: number,
        threatY: number,
        precomputedCandidates?: readonly ShelterBuildingCandidate<Phaser.GameObjects.GameObject>[],
        deferSnapshot = false,
    ): boolean {
        const existingState = this.shelterStates.get(villager.id);
        const resumeJobBuilding = existingState?.resumeJobBuilding ?? villager.jobBuilding;

        const candidates = precomputedCandidates ?? this.collectShelterCandidatesForOwner(villager.owner);
        const chosen = selectBestVillagerShelter(villager.x, villager.y, threatX, threatY, candidates);
        if (!precomputedCandidates) {
            this.shelterSingleOwnerScratch.length = 0;
        }
        const previousPath = villager.path;
        const previousPathStep = villager.pathStep;
        const previousState = villager.state;

        let result: PathResult = 'unreachable';
        let shelterBuilding: Phaser.GameObjects.GameObject | undefined;

        if (chosen) {
            result = this.pathToBuilding(villager, chosen.building);
            if (result !== 'unreachable') {
                shelterBuilding = chosen.building;
            }
        }

        if (result === 'unreachable') {
            const mapWidth = (this.context.scene as MainScene & { mapWidth?: number })?.mapWidth ?? 2048;
            const mapHeight = (this.context.scene as MainScene & { mapHeight?: number })?.mapHeight ?? 2048;
            const fallback = computeEmergencyFleePoint(villager.x, villager.y, threatX, threatY, mapWidth, mapHeight);
            result = this.pathTo(villager, fallback.x, fallback.y);
            shelterBuilding = undefined;
        }

        if (result === 'unreachable') {
            villager.path = previousPath;
            villager.pathStep = previousPathStep;
            villager.state = previousState;
            return false;
        }

        const nextShelterState: VillagerShelterState = {
            status: result === 'arrived' ? 'sheltered' : 'fleeing',
            shelterBuilding,
            resumeJobBuilding,
            calmElapsedMs: 0,
        };
        this.shelterStates.set(villager.id, nextShelterState);
        this.setPanicVisual(villager, true);

        if (result === 'arrived') {
            this.onArrivedAtShelter(villager, nextShelterState);
        } else {
            villager.state = UnitState.MOVING_TO_RALLY;
        }
        if (!deferSnapshot && villager.owner === 0) {
            this.emitTownBellSnapshot();
        }
        return true;
    }

    private onArrivedAtShelter(villager: VillagerData, shelterState: VillagerShelterState): void {
        shelterState.status = 'sheltered';
        shelterState.calmElapsedMs = 0;
        villager.state = UnitState.IDLE;

        // Deposit carried cargo safely if the villager reached a dropsite stronghold (Town Center / Castle).
        const shelter = shelterState.shelterBuilding;
        if (villager.carryAmount > 0 && villager.carryType && shelter?.active) {
            const def = (shelter as Phaser.GameObjects.Image).getData?.('def') as { type?: BuildingType } | undefined;
            if (isStorageDropsite(def?.type)) {
                this.context.systems?.getEconomySystem?.()?.depositResource?.(
                    villager.owner,
                    villager.carryType,
                    villager.carryAmount,
                    shelter,
                );
                villager.carryAmount = 0;
                villager.carryType = null;
                villager.gatherTimer = 0;
                this.removeCarryVisual(villager);
            }
        }
    }

    private resumeFromShelter(villager: VillagerData, deferSnapshot = false): void {
        const shelterState = this.shelterStates.get(villager.id);
        this.shelterStates.delete(villager.id);
        this.setPanicVisual(villager, false);

        if (!deferSnapshot && villager.owner === 0) {
            this.emitTownBellSnapshot();
        }

        const resumeBuilding = shelterState?.resumeJobBuilding;
        if (resumeBuilding && resumeBuilding.active) {
            this.assignJobInternal(villager, resumeBuilding, false);
            return;
        }

        this.clearJobBuilding(villager);
        villager.state = UnitState.IDLE;
    }

    private setPanicVisual(villager: VillagerData, panicked: boolean): void {
        const visual = villager.visual;
        if (!visual) return;
        const sprite = this.getVisualCache(visual).sprite;
        if (!sprite) return;
        if (panicked) {
            sprite.setTint?.(VILLAGER_PANIC_TINT);
        } else {
            sprite.clearTint?.();
        }
    }

    public isVillagerSeekingShelter(villagerId: string): boolean {
        return this.shelterStates.has(villagerId);
    }

    public getShelteredVillagerCount(owner?: number): number {
        if (owner === undefined) return this.shelterStates.size;
        let count = 0;
        for (let i = 0; i < this.villagers.length; i++) {
            const v = this.villagers[i];
            if (v.owner === owner && this.shelterStates.has(v.id)) {
                count++;
            }
        }
        return count;
    }

    public isTownBellActive(owner: number = 0): boolean {
        return this.townBellOwners.has(owner);
    }

    public toggleTownBell(owner: number = 0): boolean {
        if (this.destroyed) return false;
        return this.setTownBellActive(!this.townBellOwners.has(owner), owner);
    }

    public setTownBellActive(
        active: boolean,
        owner: number = 0,
        options?: { silent?: boolean },
    ): boolean {
        if (this.destroyed) return false;
        const wasActive = this.townBellOwners.has(owner);
        const anchor = this.findCivicBellAnchor(owner);

        if (active) {
            this.townBellOwners.add(owner);
            const ownerShelters = this.collectShelterCandidatesForOwner(owner);
            try {
                for (let i = 0; i < this.villagers.length; i++) {
                    const villager = this.villagers[i];
                    if (villager.owner !== owner) continue;
                    this.manualCommandGraceUntil.delete(villager.id);
                    const existing = this.shelterStates.get(villager.id);
                    if (!existing || (existing.shelterBuilding && !existing.shelterBuilding.active)) {
                        this.evacuateVillagerForTownBell(villager, ownerShelters);
                    }
                }
            } finally {
                this.shelterSingleOwnerScratch.length = 0;
            }
            if (!wasActive && !options?.silent && owner === 0) {
                const sound = (this.context.scene as MainScene & { soundSystem?: { playCivicBell?: (x: number, y: number, mode: 'dawn' | 'dusk' | 'alarm') => void } })?.soundSystem;
                if (anchor) {
                    sound?.playCivicBell?.(anchor.x, anchor.y, 'alarm');
                }
                this.context.systems?.getFeedbackSystem?.()?.addNotification?.(
                    'Town Bell rung — villagers seeking shelter!',
                    'warning',
                    4500,
                    undefined,
                    undefined,
                    anchor ?? undefined,
                );
            }
        } else {
            this.townBellOwners.delete(owner);
            for (let i = 0; i < this.villagers.length; i++) {
                const villager = this.villagers[i];
                if (villager.owner !== owner) continue;
                if (this.shelterStates.has(villager.id)) {
                    this.resumeFromShelter(villager, true);
                }
            }
            if (wasActive && !options?.silent && owner === 0) {
                const sound = (this.context.scene as MainScene & { soundSystem?: { playCivicBell?: (x: number, y: number, mode: 'dawn' | 'dusk' | 'alarm') => void } })?.soundSystem;
                if (anchor) {
                    sound?.playCivicBell?.(anchor.x, anchor.y, 'dawn');
                }
                this.context.systems?.getFeedbackSystem?.()?.addNotification?.(
                    'All Clear — villagers returning to work.',
                    'info',
                    4000,
                    undefined,
                    undefined,
                    anchor ?? undefined,
                );
            }
        }

        this.emitTownBellSnapshot();
        if (!options?.silent) {
            this.context.systems?.getEconomySystem?.()?.updateStats?.();
        }
        return this.townBellOwners.has(owner);
    }

    public getTownBellSnapshot(owner: number = 0): TownBellSnapshot {
        return {
            active: this.townBellOwners.has(owner),
            shelteredCount: this.getShelteredVillagerCount(owner),
            hasStronghold: this.findCivicBellAnchor(owner) !== null,
        };
    }

    private emitTownBellSnapshot(): void {
        if (this.destroyed) return;
        this.context.scene?.game?.events?.emit?.(TOWN_BELL_EVENTS.SNAPSHOT, this.getTownBellSnapshot(0));
    }

    private findCivicBellAnchor(owner: number): { x: number; y: number } | null {
        const buildings = this.context.entities?.getBuildings?.()?.getChildren?.() ?? [];
        let fallback: { x: number; y: number } | null = null;
        for (let i = 0; i < buildings.length; i++) {
            const b = buildings[i] as Phaser.GameObjects.Image;
            if (!b?.active || b.getData?.('owner') !== owner) continue;
            if (typeof b.x !== 'number' || typeof b.y !== 'number') continue;
            const def = b.getData?.('def') as { type?: BuildingType } | undefined;
            if (def?.type === BuildingType.TOWN_CENTER) {
                return { x: b.x, y: b.y };
            }
            if (!fallback && def?.type === BuildingType.CASTLE) {
                fallback = { x: b.x, y: b.y };
            }
        }
        return fallback;
    }

    private evacuateVillagerForTownBell(
        villager: VillagerData,
        precomputedCandidates?: readonly ShelterBuildingCandidate<Phaser.GameObjects.GameObject>[],
    ): boolean {
        const existingState = this.shelterStates.get(villager.id);
        const resumeJobBuilding = existingState?.resumeJobBuilding ?? villager.jobBuilding;

        const candidates = precomputedCandidates ?? this.collectShelterCandidatesForOwner(villager.owner);
        const nearbyThreat = findNearestHostileThreat(
            villager.x,
            villager.y,
            villager.owner,
            this.hostileUnits,
            VILLAGER_ALL_CLEAR_RADIUS,
        );
        const chosen = selectTownBellShelter(villager.x, villager.y, candidates, nearbyThreat);
        if (!precomputedCandidates) {
            this.shelterSingleOwnerScratch.length = 0;
        }
        if (!chosen) return false;

        const previousPath = villager.path;
        const previousPathStep = villager.pathStep;
        const previousState = villager.state;

        const result = this.pathToBuilding(villager, chosen.building);
        if (result === 'unreachable') {
            villager.path = previousPath;
            villager.pathStep = previousPathStep;
            villager.state = previousState;
            return false;
        }

        const nextShelterState: VillagerShelterState = {
            status: result === 'arrived' ? 'sheltered' : 'fleeing',
            shelterBuilding: chosen.building,
            resumeJobBuilding,
            calmElapsedMs: 0,
        };
        this.shelterStates.set(villager.id, nextShelterState);
        this.setPanicVisual(villager, true);

        if (result === 'arrived') {
            this.onArrivedAtShelter(villager, nextShelterState);
        } else {
            villager.state = UnitState.MOVING_TO_RALLY;
        }
        return true;
    }

    public assignJob(villager: VillagerData, building: Phaser.GameObjects.GameObject): void {
        this.assignJobInternal(villager, building, true);
    }

    private assignJobInternal(
        villager: VillagerData,
        building: Phaser.GameObjects.GameObject,
        isManualCommand: boolean,
    ): void {
        if (isManualCommand) {
            const wasSheltered = this.shelterStates.delete(villager.id);
            this.setPanicVisual(villager, false);
            this.manualCommandGraceUntil.set(villager.id, this.motionClockMs + VILLAGER_MANUAL_COMMAND_GRACE_MS);
            if (wasSheltered && villager.owner === 0) {
                this.emitTownBellSnapshot();
            }
        }

        this.clearJobBuilding(villager);
        villager.state = UnitState.MOVING_TO_WORK;
        villager.jobBuilding = building;
        building.setData('assignedWorker', villager);

        const result = this.pathToBuilding(villager, building);
        if (result === 'arrived') {
            this.startWorking(villager);
        } else if (result === 'unreachable') {
            this.abortJob(villager);
        }
    }

    /**
     * Release a villager when their assigned building is demolished or destroyed.
     * Preserves any already-gathered carry load, removes the carry visual, and
     * resets stale job/path state so the villager returns to the idle pool cleanly.
     */
    public releaseWorkerFromBuilding(villager: VillagerData): void {
        const shelterState = this.shelterStates.get(villager.id);
        if (shelterState) {
            if (shelterState.resumeJobBuilding === villager.jobBuilding) {
                shelterState.resumeJobBuilding = undefined;
            }
            if (shelterState.status === 'fleeing') {
                // Keep active evacuation route intact so a destroyed workplace mid-raid never freezes fleeing workers.
                villager.jobBuilding = undefined;
                villager.targetResource = undefined;
                return;
            }
        }
        villager.jobBuilding = undefined;
        villager.path = undefined;
        villager.pathStep = 0;
        villager.targetResource = undefined;
        (villager as { body?: { setVelocity?(x: number, y: number): void } }).body?.setVelocity?.(0, 0);

        if (villager.carryAmount > 0 && villager.carryType) {
            this.depositCarry(villager);
            return;
        }

        villager.carryAmount = 0;
        villager.carryType = null;
        villager.gatherTimer = 0;
        this.removeCarryVisual(villager);
        villager.state = UnitState.IDLE;
    }

    public getIdleVillagers(owner: number): VillagerData[] {
        return this.villagers.filter(v =>
            v.owner === owner &&
            !v.jobBuilding &&
            !this.shelterStates.has(v.id) &&
            (v.state === UnitState.IDLE || v.state === UnitState.MOVING_TO_RALLY),
        );
    }

    public getVillagersByOwner(owner: number): VillagerData[] {
        return this.villagers.filter(v => v.owner === owner);
    }

    public getAllVillagers(): VillagerData[] {
        return [...this.villagers];
    }

    public destroyVillager(villager: VillagerData): void {
        const wasSheltered = this.shelterStates.delete(villager.id);
        this.manualCommandGraceUntil.delete(villager.id);
        this.carryDropsiteByVillager.delete(villager.id);
        this.clearJobBuilding(villager);
        this.removeCarryVisual(villager);

        const index = this.villagers.indexOf(villager);
        if (index !== -1) {
            this.villagers.splice(index, 1);
            if (villager.owner === 0) {
                this.context.state.setPopulation(Math.max(0, this.context.state.getSnapshot().population - 1));
            }
        }

        if (villager.visual) {
            villager.visual.destroy();
        }

        if (wasSheltered && villager.owner === 0) {
            this.emitTownBellSnapshot();
        }
    }

    public sendToRallyPoint(villager: VillagerData, rallyX: number, rallyY: number): void {
        // A rejected command must be non-destructive. `pathTo` owns path mutation,
        // so keep the last valid route/state until the replacement route is known.
        const previousPath = villager.path;
        const previousPathStep = villager.pathStep;
        const previousState = villager.state;
        const previousRallyPoint = villager.rallyPoint;

        const result = this.pathTo(villager, rallyX, rallyY);
        if (result === 'unreachable') {
            villager.path = previousPath;
            villager.pathStep = previousPathStep;
            villager.state = previousState;
            villager.rallyPoint = previousRallyPoint;
            return;
        }

        // Explicit player/AI movement command overrides auto-shelter with grace window.
        const wasSheltered = this.shelterStates.delete(villager.id);
        this.setPanicVisual(villager, false);
        this.manualCommandGraceUntil.set(villager.id, this.motionClockMs + VILLAGER_MANUAL_COMMAND_GRACE_MS);
        if (wasSheltered && villager.owner === 0) {
            this.emitTownBellSnapshot();
        }

        // Only an accepted movement command supersedes productive work.
        this.clearJobBuilding(villager);
        if (result === 'moving') {
            villager.state = UnitState.MOVING_TO_RALLY;
            return;
        }

        villager.state = UnitState.IDLE;
        villager.rallyPoint = undefined;
    }
}
