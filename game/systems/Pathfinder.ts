/**
 * Create Pathfinder with actual map dimensions (dynamic size supported).
 * Pass mapWidth/mapHeight from MainScene to enable correct coordinate handling on LARGE maps.
 */
import Phaser from 'phaser';
import { MAP_WIDTH, MAP_HEIGHT, BIOME_PATH_COSTS, SEASON_CONFIG, TERRAIN_CONFIG } from '../../constants';
import { Season } from '../../types';

/**
 * Pathfinder optimized for Annihilation-scale games (thousands+ units).
 *
 * Architecture:
 * - Direct Line-of-Sight (LOS) fast path before graph search
 * - Grid-versioned LRU path cache for repeated squad/villager routes
 * - Zero-allocation iterative JPS (Jump Point Search) with flat typed-array heap
 * - Cache-friendly Int8Array Flow Field with reused scratch integration buffer
 * - O(1) head-indexed path request queue with strict wall-clock frame-time budgeting
 */

const CELL = 32; // Must match MapGenerationSystem's tree collision grid
export const PATHFINDER_COST_SCALE = 20;

const MAX_FLOW_FIELD_CACHE = 24;
const MAX_PATH_CACHE = 512;
const DEFAULT_QUEUE_TIME_BUDGET_MS = 2.5;
const INF_COST = 1e30;

/**
 * Converts an emergent road speed multiplier (>= 1.0) into a traversal-cost
 * factor (<= 1.0) so flow-field armies naturally favor trails, dirt roads,
 * and paved avenues as military movement corridors.
 */
export function computeRoadCostFactor(roadSpeedMult: number): number {
    if (!Number.isFinite(roadSpeedMult) || roadSpeedMult <= 1.0) return 1.0;
    return Math.max(0.55, 1 / Math.pow(roadSpeedMult, 1.5));
}

// ─── Zero-Allocation Primitive Min-Heap ───────────────────────────────────
class NumberMinHeap {
    private keys: Float64Array;
    private values: Int32Array;
    private length = 0;
    public lastPoppedKey = 0;

    constructor(initialCapacity = 512) {
        this.keys = new Float64Array(initialCapacity);
        this.values = new Int32Array(initialCapacity);
    }

    get size(): number { return this.length; }

    clear(): void { this.length = 0; }

    push(key: number, value: number): void {
        if (this.length === this.keys.length) {
            const nextCap = this.keys.length << 1;
            const nextKeys = new Float64Array(nextCap);
            const nextVals = new Int32Array(nextCap);
            nextKeys.set(this.keys);
            nextVals.set(this.values);
            this.keys = nextKeys;
            this.values = nextVals;
        }
        let idx = this.length++;
        const keys = this.keys;
        const values = this.values;
        while (idx > 0) {
            const parent = (idx - 1) >> 1;
            if (key >= keys[parent]) break;
            keys[idx] = keys[parent];
            values[idx] = values[parent];
            idx = parent;
        }
        keys[idx] = key;
        values[idx] = value;
    }

    pop(): number {
        if (this.length === 0) return -1;
        const keys = this.keys;
        const values = this.values;
        const topVal = values[0];
        this.lastPoppedKey = keys[0];
        const lastIdx = --this.length;
        if (lastIdx > 0) {
            const lastKey = keys[lastIdx];
            const lastVal = values[lastIdx];
            let idx = 0;
            const half = lastIdx >> 1;
            while (idx < half) {
                let child = (idx << 1) + 1;
                const right = child + 1;
                if (right < lastIdx && keys[right] < keys[child]) {
                    child = right;
                }
                if (lastKey <= keys[child]) break;
                keys[idx] = keys[child];
                values[idx] = values[child];
                idx = child;
            }
            keys[idx] = lastKey;
            values[idx] = lastVal;
        }
        return topVal;
    }
}

// ─── Math Helpers ─────────────────────────────────────────────────────────
const OCTILE_DIAG = Math.SQRT2 - 2;
const octileDistance = (ax: number, ay: number, bx: number, by: number): number => {
    const dx = Math.abs(ax - bx);
    const dy = Math.abs(ay - by);
    return (dx + dy) + OCTILE_DIAG * (dx < dy ? dx : dy);
};

// ─── Path Request Queue ───────────────────────────────────────────────────
interface PathRequest {
    id: number;
    start: Phaser.Math.Vector2;
    end: Phaser.Math.Vector2;
    callback: (path: Phaser.Math.Vector2[] | null) => void;
    cancelled: boolean;
}

const NOOP_PATH_CALLBACK: (path: Phaser.Math.Vector2[] | null) => void = () => {};

export type FlowDirectionArray = Int8Array | Float32Array | Float64Array;

export interface FlowField {
    dirX: FlowDirectionArray;
    dirY: FlowDirectionArray;
    cols: number;
    rows: number;
    targetX: number;
    targetY: number;
    version: number;
}

type FlowFieldRef = Pick<FlowField, 'dirX' | 'dirY' | 'cols' | 'rows'> & Partial<Pick<FlowField, 'targetX' | 'targetY' | 'version'>>;

export class Pathfinder {
    // Building-blocked cells (1D bit array; toggled by markGrid only)
    private blocked: Uint8Array;
    // Permanent terrain water mask — never cleared by markGrid(false)
    private waterBlocked: Uint8Array;
    // Combined passability mask (1 = walkable, 0 = building or water blocked) for single-load hot loops
    private walkable: Uint8Array;
    private gridCols: number;
    private mapWidth: number;
    private mapHeight: number;
    private gridRows: number;
    private totalCells: number;

    // Fixed-point terrain cost maps (PATHFINDER_COST_SCALE = 20 for flat grass)
    private baseTerrainCosts: Uint8Array;
    private costs: Uint8Array;

    // A* / JPS node tracking (recycled to avoid GC)
    private nodeG: Float64Array;
    private nodeParent: Int32Array;
    private nodeOpen: Uint8Array;   // 0=unvisited, 1=open, 2=closed
    private nodeVersion: Uint16Array; // Version stamp for clearing
    private currentVersion: number = 0;

    // Reusable scratch buffers for zero-allocation JPS & Flow Field
    private jpsHeap = new NumberMinHeap(512);
    private flowHeap = new NumberMinHeap(2048);
    private flowIntegration: Float64Array;
    private successorX = new Int32Array(8);
    private successorY = new Int32Array(8);
    private readonly nearestGridScratch = { gx: 0, gy: 0 };

    // Direction vectors for 8-directional movement
    private static readonly DX = [1, 1, 0, -1, -1, -1, 0, 1];
    private static readonly DY = [0, 1, 1, 1, 0, -1, -1, -1];
    private static readonly D_COST = [1, Math.SQRT2, 1, Math.SQRT2, 1, Math.SQRT2, 1, Math.SQRT2];

    // O(1) head-indexed path request queue
    private requestQueue: PathRequest[] = [];
    private requestQueueHead: number = 0;
    private activeQueueCount: number = 0;
    private nextRequestId: number = 0;
    private maxPathsPerFrame: number = 20; // Budget: paths to compute per frame

    // Flow field cache (version-stamped: rejected if gridVersion changed)
    private flowFieldCache: Map<number, FlowField> = new Map();

    // Grid-versioned LRU path cache: integer key -> intermediate pruned world coords (Float32Array) or null if unreachable
    private pathCache: Map<number, Float32Array | null> = new Map();

    // Navigation versioning: bumped on navigation-field changes so caches & active shared refs refresh
    private gridVersion = 0;

    // Queue depth cap: drop newest beyond this to prevent unbounded growth under load
    private maxQueueDepth = 500;
    private droppedRequests = 0;

    // Per-frame profiling (reset via beginFrame)
    public frameStats = { jpsCalls: 0, pathMs: 0, flowFieldRebuilds: 0, flowFieldMs: 0, queueProcessed: 0, queueDropped: 0 };
    // Cumulative totals (never reset; PERF report divides by frames)
    public totals = { jpsCalls: 0, pathMs: 0, flowFieldRebuilds: 0, flowFieldMs: 0, queueProcessed: 0, queueDropped: 0, frames: 0 };

    // Statistics
    public pathsComputed: number = 0;
    public flowFieldsGenerated: number = 0;

    constructor(mapWidth: number = MAP_WIDTH, mapHeight: number = MAP_HEIGHT) {
        const safeWidth = Number.isFinite(mapWidth) && mapWidth > 0 ? mapWidth : MAP_WIDTH;
        const safeHeight = Number.isFinite(mapHeight) && mapHeight > 0 ? mapHeight : MAP_HEIGHT;
        this.mapWidth = safeWidth;
        this.mapHeight = safeHeight;
        this.gridCols = Math.max(1, Math.ceil(safeWidth / CELL));
        this.gridRows = Math.max(1, Math.ceil(safeHeight / CELL));
        const total = this.gridCols * this.gridRows;
        this.totalCells = total;

        this.blocked = new Uint8Array(total);
        this.waterBlocked = new Uint8Array(total);
        this.walkable = new Uint8Array(total);
        this.walkable.fill(1);
        this.baseTerrainCosts = new Uint8Array(total);
        this.baseTerrainCosts.fill(PATHFINDER_COST_SCALE);
        this.costs = new Uint8Array(total);
        this.costs.fill(PATHFINDER_COST_SCALE); // Flat grass baseline

        // Recycled A* / JPS & Flow Field arrays
        this.nodeG = new Float64Array(total);
        this.nodeParent = new Int32Array(total);
        this.nodeOpen = new Uint8Array(total);
        this.nodeVersion = new Uint16Array(total);
        this.flowIntegration = new Float64Array(total);
    }

    private invalidateFlowFields(): void {
        this.gridVersion++;
        this.flowFieldCache.clear();
        this.pathCache.clear();
    }

    // ─── Terrain Cost Layer ─────────────────────────────────────────────────
    /** Recompute per-cell path costs from biome, season, river, and emergent road tiers. */
    public updateTerrainCosts(
        terrainSystem: {
            getBiomeAt(wx: number, wy: number): string;
            isRiverAt?(wx: number, wy: number): boolean;
            getRoadSpeedMultiplierAt?(wx: number, wy: number): number;
        },
        currentSeason?: Season
    ): void {
        if (!terrainSystem || typeof terrainSystem.getBiomeAt !== 'function') return;
        const halfCell = CELL / 2;
        const seasonEntry =
            currentSeason != null && Object.prototype.hasOwnProperty.call(SEASON_CONFIG, currentSeason)
                ? SEASON_CONFIG[currentSeason]
                : undefined;
        const rawSeasonMult = seasonEntry?.movementCostMult;
        const seasonMult =
            typeof rawSeasonMult === 'number' && Number.isFinite(rawSeasonMult) && rawSeasonMult > 0
                ? rawSeasonMult
                : 1.0;
        const riverPenalty =
            Number.isFinite(TERRAIN_CONFIG.RIVER_PATH_COST) && TERRAIN_CONFIG.RIVER_PATH_COST > 0
                ? TERRAIN_CONFIG.RIVER_PATH_COST
                : 1.0;
        const getRoadSpeed = typeof terrainSystem.getRoadSpeedMultiplierAt === 'function'
            ? (wx: number, wy: number) => terrainSystem.getRoadSpeedMultiplierAt!(wx, wy)
            : null;

        let changed = false;
        for (let gy = 0; gy < this.gridRows; gy++) {
            for (let gx = 0; gx < this.gridCols; gx++) {
                const wx = gx * CELL + halfCell;
                const wy = gy * CELL + halfCell;
                const biome = terrainSystem.getBiomeAt(wx, wy);
                const rawBiomeCost =
                    typeof biome === 'string' && Object.prototype.hasOwnProperty.call(BIOME_PATH_COSTS, biome)
                        ? BIOME_PATH_COSTS[biome]
                        : undefined;
                const baseCost =
                    typeof rawBiomeCost === 'number' && Number.isFinite(rawBiomeCost) && rawBiomeCost > 0
                        ? rawBiomeCost
                        : 1.0;
                // Apply river crossing penalty if terrain system supports it
                const riverMult = terrainSystem.isRiverAt?.(wx, wy) ? riverPenalty : 1.0;
                const rawBase = baseCost * seasonMult * riverMult * PATHFINDER_COST_SCALE;
                const clampedBase = Number.isFinite(rawBase)
                    ? Math.min(255, Math.max(1, Math.round(rawBase)))
                    : PATHFINDER_COST_SCALE;
                const cellIdx = this.idx(gx, gy);
                this.baseTerrainCosts[cellIdx] = clampedBase;

                const roadSpeed = getRoadSpeed ? getRoadSpeed(wx, wy) : 1.0;
                const nextCost = roadSpeed > 1.0
                    ? Math.min(255, Math.max(1, Math.round(clampedBase * computeRoadCostFactor(roadSpeed))))
                    : clampedBase;
                if (this.costs[cellIdx] !== nextCost) {
                    this.costs[cellIdx] = nextCost;
                    changed = true;
                }
            }
        }
        if (changed) {
            this.invalidateFlowFields();
        }
    }

    /**
     * Refreshes road-modulated traversal costs in place without recomputing biomes
     * or seasons. Invalidates cached flow fields only if at least one cell changed.
     */
    public syncRoadCosts(
        terrainSystem: { getRoadSpeedMultiplierAt?(wx: number, wy: number): number }
    ): boolean {
        if (!terrainSystem || typeof terrainSystem.getRoadSpeedMultiplierAt !== 'function') return false;
        const halfCell = CELL / 2;
        let changed = false;
        for (let gy = 0; gy < this.gridRows; gy++) {
            const wy = gy * CELL + halfCell;
            const rowOffset = gy * this.gridCols;
            for (let gx = 0; gx < this.gridCols; gx++) {
                const cellIdx = rowOffset + gx;
                const roadSpeed = terrainSystem.getRoadSpeedMultiplierAt(gx * CELL + halfCell, wy);
                const base = this.baseTerrainCosts[cellIdx];
                const nextCost = roadSpeed > 1.0
                    ? Math.min(255, Math.max(1, Math.round(base * computeRoadCostFactor(roadSpeed))))
                    : base;
                if (this.costs[cellIdx] !== nextCost) {
                    this.costs[cellIdx] = nextCost;
                    changed = true;
                }
            }
        }
        if (changed) {
            this.invalidateFlowFields();
        }
        return changed;
    }

    /** Returns the current fixed-point traversal cost at a world position (20 = flat grass). */
    public getCellCost(worldX: number, worldY: number): number {
        const gx = this.gridX(worldX);
        const gy = this.gridY(worldY);
        if (!this.isValid(gx, gy)) return 255;
        return this.costs[this.idx(gx, gy)];
    }

    // ─── Grid Indexing ────────────────────────────────────────────────────
    private idx(gx: number, gy: number): number {
        return gy * this.gridCols + gx;
    }

    private isValid(gx: number, gy: number): boolean {
        return gx >= 0 && gx < this.gridCols && gy >= 0 && gy < this.gridRows;
    }

    private gridX(worldX: number): number { return Math.floor(worldX / CELL); }
    private gridY(worldY: number): number { return Math.floor(worldY / CELL); }

    // ─── Blocking / Unblocking ─────────────────────────────────────────────
    public markGrid(x: number, y: number, width: number, height: number, blocked: boolean): void {
        if (
            !Number.isFinite(x) ||
            !Number.isFinite(y) ||
            !Number.isFinite(width) ||
            !Number.isFinite(height) ||
            width < 0 ||
            height < 0
        ) {
            return;
        }
        const halfW = width / 2;
        const halfH = height / 2;
        const minX = Math.max(0, this.gridX(x - halfW));
        const maxX = Math.min(this.gridCols - 1, this.gridX(x + halfW));
        const minY = Math.max(0, this.gridY(y - halfH));
        const maxY = Math.min(this.gridRows - 1, this.gridY(y + halfH));
        const nextValue = blocked ? 1 : 0;
        let changed = false;

        for (let gx = minX; gx <= maxX; gx++) {
            for (let gy = minY; gy <= maxY; gy++) {
                const i = this.idx(gx, gy);
                if (this.blocked[i] === nextValue) continue;
                this.blocked[i] = nextValue;
                this.walkable[i] = (nextValue === 0 && this.waterBlocked[i] === 0) ? 1 : 0;
                changed = true;
            }
        }
        if (changed) this.invalidateFlowFields();
    }

    /** True if building or water blocks this world position. */
    public isBlocked(x: number, y: number): boolean {
        const gx = this.gridX(x);
        const gy = this.gridY(y);
        if (!this.isValid(gx, gy)) return true;
        return this.isCellBlocked(this.idx(gx, gy));
    }

    /** Apply permanent water mask from height samples at pathfinder cell centers. */
    public applyWaterMask(getHeight: (wx: number, wy: number) => number, waterLevel: number): void {
        if (typeof getHeight !== 'function' || !Number.isFinite(waterLevel)) return;
        let changed = false;
        const halfCell = CELL / 2;
        for (let gy = 0; gy < this.gridRows; gy++) {
            const wy = gy * CELL + halfCell;
            const rowOffset = gy * this.gridCols;
            for (let gx = 0; gx < this.gridCols; gx++) {
                const i = rowOffset + gx;
                const h = getHeight(gx * CELL + halfCell, wy);
                const wb = Number.isFinite(h) && h < waterLevel ? 1 : 0;
                const nextWalkable = (wb === 0 && this.blocked[i] === 0) ? 1 : 0;
                if (this.waterBlocked[i] !== wb || this.walkable[i] !== nextWalkable) {
                    this.waterBlocked[i] = wb;
                    this.walkable[i] = nextWalkable;
                    changed = true;
                }
            }
        }
        if (changed) {
            this.invalidateFlowFields();
        }
    }

    // ─── JPS Pathfinding (Jump Point Search) ──────────────────────────────
    /**
     * Find a path using LOS fast-path + LRU cache + iterative Jump Point Search.
     * Returns array of waypoints from start to end (inclusive).
     */
    public findPath(start: Phaser.Math.Vector2, end: Phaser.Math.Vector2): Phaser.Math.Vector2[] {
        const _pfT0 = performance.now();
        if (
            !start ||
            !end ||
            !Number.isFinite(start.x) ||
            !Number.isFinite(start.y) ||
            !Number.isFinite(end.x) ||
            !Number.isFinite(end.y)
        ) {
            const _ms = performance.now() - _pfT0;
            this.frameStats.pathMs += _ms;
            this.totals.pathMs += _ms;
            return [];
        }
        const clampedStartX = Phaser.Math.Clamp(start.x, 0, this.mapWidth - 1);
        const clampedStartY = Phaser.Math.Clamp(start.y, 0, this.mapHeight - 1);
        const clampedEndX = Phaser.Math.Clamp(end.x, 0, this.mapWidth - 1);
        const clampedEndY = Phaser.Math.Clamp(end.y, 0, this.mapHeight - 1);

        let sx = this.gridX(clampedStartX);
        let sy = this.gridY(clampedStartY);
        let ex = this.gridX(clampedEndX);
        let ey = this.gridY(clampedEndY);

        let effStartX = start.x >= 0 && start.x < this.mapWidth ? start.x : clampedStartX;
        let effStartY = start.y >= 0 && start.y < this.mapHeight ? start.y : clampedStartY;
        let effEndX = end.x >= 0 && end.x < this.mapWidth ? end.x : clampedEndX;
        let effEndY = end.y >= 0 && end.y < this.mapHeight ? end.y : clampedEndY;

        // If end is blocked (building or water), resolve to nearest unblocked cell
        if (this.isCellBlocked(this.idx(ex, ey))) {
            const nearest = this.findNearestUnblockedGrid(ex, ey);
            if (!nearest) {
                const _ms = performance.now() - _pfT0;
                this.frameStats.pathMs += _ms;
                this.totals.pathMs += _ms;
                return [new Phaser.Math.Vector2(start.x, start.y)];
            }
            ex = nearest.gx;
            ey = nearest.gy;
            effEndX = ex * CELL + CELL / 2;
            effEndY = ey * CELL + CELL / 2;
        }

        // If start is blocked (building or water), resolve to nearest unblocked cell
        if (this.isCellBlocked(this.idx(sx, sy))) {
            const nearest = this.findNearestUnblockedGrid(sx, sy);
            if (!nearest) {
                const _ms = performance.now() - _pfT0;
                this.frameStats.pathMs += _ms;
                this.totals.pathMs += _ms;
                return [new Phaser.Math.Vector2(start.x, start.y)];
            }
            sx = nearest.gx;
            sy = nearest.gy;
            effStartX = sx * CELL + CELL / 2;
            effStartY = sy * CELL + CELL / 2;
        }

        // Same cell
        if (sx === ex && sy === ey) {
            const _ms = performance.now() - _pfT0;
            this.frameStats.pathMs += _ms;
            this.totals.pathMs += _ms;
            return [new Phaser.Math.Vector2(effEndX, effEndY)];
        }

        // Fast path 1: direct unobstructed Line-of-Sight skips JPS & pruning entirely
        if (this.hasLineOfSightCoords(effStartX, effStartY, effEndX, effEndY)) {
            this.pathsComputed++;
            const _ms = performance.now() - _pfT0;
            this.frameStats.pathMs += _ms;
            this.totals.pathMs += _ms;
            return [
                new Phaser.Math.Vector2(effStartX, effStartY),
                new Phaser.Math.Vector2(effEndX, effEndY),
            ];
        }

        // Fast path 2: grid-versioned LRU path cache keyed by (startCell, endCell)
        const cacheKey = this.idx(sx, sy) * this.totalCells + this.idx(ex, ey);
        const cached = this.pathCache.get(cacheKey);
        if (cached !== undefined) {
            // Promote to most-recently-used
            this.pathCache.delete(cacheKey);
            this.pathCache.set(cacheKey, cached);
            const _ms = performance.now() - _pfT0;
            this.frameStats.pathMs += _ms;
            this.totals.pathMs += _ms;
            if (cached === null) {
                return [new Phaser.Math.Vector2(effStartX, effStartY)];
            }
            this.pathsComputed++;
            const midCount = cached.length >> 1;
            const result = new Array<Phaser.Math.Vector2>(midCount + 2);
            result[0] = new Phaser.Math.Vector2(effStartX, effStartY);
            for (let i = 0; i < midCount; i++) {
                result[i + 1] = new Phaser.Math.Vector2(cached[i * 2], cached[i * 2 + 1]);
            }
            result[midCount + 1] = new Phaser.Math.Vector2(effEndX, effEndY);
            return result;
        }

        // Run zero-allocation iterative JPS
        this.frameStats.jpsCalls++;
        this.totals.jpsCalls++;
        const packedPath = this.jps(sx, sy, ex, ey);

        if (!packedPath || packedPath.length === 0) {
            this.storePathCache(cacheKey, null);
            const _ms = performance.now() - _pfT0;
            this.frameStats.pathMs += _ms;
            this.totals.pathMs += _ms;
            return [new Phaser.Math.Vector2(effStartX, effStartY)];
        }

        this.pathsComputed++;

        // Convert packed grid indices to world coords, preserving exact start/end pixels
        const cols = this.gridCols;
        const len = packedPath.length;
        const waypoints = new Array<Phaser.Math.Vector2>(len);
        for (let i = 0; i < len; i++) {
            if (i === 0) {
                waypoints[i] = new Phaser.Math.Vector2(effStartX, effStartY);
            } else if (i === len - 1) {
                waypoints[i] = new Phaser.Math.Vector2(effEndX, effEndY);
            } else {
                const cellIdx = packedPath[i];
                const gx = cellIdx % cols;
                const gy = (cellIdx / cols) | 0;
                waypoints[i] = new Phaser.Math.Vector2(
                    gx * CELL + CELL / 2,
                    gy * CELL + CELL / 2
                );
            }
        }

        // String-pull: remove intermediate waypoints that have a clear line of sight
        const pruned = this.prunePath(waypoints);

        // Cache intermediate pruned waypoints so squads & villagers reuse routes in O(1)
        const midLen = Math.max(0, pruned.length - 2);
        const cachedIntermediates = new Float32Array(midLen * 2);
        for (let i = 0; i < midLen; i++) {
            cachedIntermediates[i * 2] = pruned[i + 1].x;
            cachedIntermediates[i * 2 + 1] = pruned[i + 1].y;
        }
        this.storePathCache(cacheKey, cachedIntermediates);

        const _ms = performance.now() - _pfT0;
        this.frameStats.pathMs += _ms;
        this.totals.pathMs += _ms;
        return pruned;
    }

    private storePathCache(key: number, value: Float32Array | null): void {
        if (this.pathCache.size >= MAX_PATH_CACHE) {
            const oldestKey = this.pathCache.keys().next().value;
            if (oldestKey !== undefined) this.pathCache.delete(oldestKey);
        }
        this.pathCache.set(key, value);
    }

    /**
     * Zero-allocation iterative Jump Point Search.
     * Returns array of packed cell indices from start to end, or null if unreachable.
     */
    private jps(sx: number, sy: number, ex: number, ey: number): number[] | null {
        // Bump version to clear stale state (wrap safely past 0)
        this.currentVersion = (this.currentVersion + 1) & 0xFFFF;
        if (this.currentVersion === 0) {
            this.nodeVersion.fill(0);
            this.currentVersion = 1;
        }
        const v = this.currentVersion;
        const cols = this.gridCols;

        const open = this.jpsHeap;
        open.clear();

        const startIdx = sy * cols + sx;
        const endIdx = ey * cols + ex;

        this.nodeG[startIdx] = 0;
        this.nodeParent[startIdx] = -1;
        this.nodeVersion[startIdx] = v;
        this.nodeOpen[startIdx] = 1;

        open.push(octileDistance(sx, sy, ex, ey), startIdx);

        const succX = this.successorX;
        const succY = this.successorY;

        while (open.size > 0) {
            const currentIdx = open.pop();
            if (currentIdx === endIdx) {
                return this.reconstructPath(currentIdx, v);
            }
            // Skip stale duplicate heap entries
            if (this.nodeVersion[currentIdx] === v && this.nodeOpen[currentIdx] === 2) {
                continue;
            }
            this.nodeOpen[currentIdx] = 2; // Closed

            const gx = currentIdx % cols;
            const gy = (currentIdx / cols) | 0;

            const parentIdx = this.nodeParent[currentIdx];
            const px = parentIdx >= 0 ? (parentIdx % cols) : -1;
            const py = parentIdx >= 0 ? ((parentIdx / cols) | 0) : -1;

            const count = this.fillSuccessors(gx, gy, px, py);
            const baseG = this.nodeG[currentIdx];

            for (let i = 0; i < count; i++) {
                const nx = succX[i];
                const ny = succY[i];
                const nIdx = this.jump(nx, ny, nx - gx, ny - gy, ex, ey);
                if (nIdx < 0) continue;
                if (this.nodeVersion[nIdx] === v && this.nodeOpen[nIdx] === 2) continue;

                const jx = nIdx % cols;
                const jy = (nIdx / cols) | 0;
                const tentG = baseG + octileDistance(gx, gy, jx, jy);

                if (this.nodeVersion[nIdx] !== v || this.nodeOpen[nIdx] === 0) {
                    this.nodeVersion[nIdx] = v;
                    this.nodeG[nIdx] = tentG;
                    this.nodeParent[nIdx] = currentIdx;
                    this.nodeOpen[nIdx] = 1;
                    open.push(tentG + octileDistance(jx, jy, ex, ey), nIdx);
                } else if (tentG < this.nodeG[nIdx]) {
                    this.nodeG[nIdx] = tentG;
                    this.nodeParent[nIdx] = currentIdx;
                    open.push(tentG + octileDistance(jx, jy, ex, ey), nIdx);
                }
            }
        }

        return null; // No path found
    }

    /**
     * Fill pruned neighbor set into pre-allocated successorX/successorY buffers.
     * Returns number of valid successors written (0..8).
     */
    private fillSuccessors(gx: number, gy: number, px: number, py: number): number {
        const sx = this.successorX;
        const sy = this.successorY;
        let count = 0;

        if (px < 0 && py < 0) {
            // No parent: explore all 8 directions
            for (let d = 0; d < 8; d++) {
                const nx = gx + Pathfinder.DX[d];
                const ny = gy + Pathfinder.DY[d];
                if (this.isWalkable(nx, ny)) {
                    sx[count] = nx;
                    sy[count] = ny;
                    count++;
                }
            }
            return count;
        }

        const dx = gx > px ? 1 : (gx < px ? -1 : 0);
        const dy = gy > py ? 1 : (gy < py ? -1 : 0);

        if (dx !== 0 && dy !== 0) {
            // Diagonal movement
            if (this.isWalkable(gx + dx, gy + dy)) { sx[count] = gx + dx; sy[count] = gy + dy; count++; }
            if (this.isWalkable(gx + dx, gy)) { sx[count] = gx + dx; sy[count] = gy; count++; }
            if (this.isWalkable(gx, gy + dy)) { sx[count] = gx; sy[count] = gy + dy; count++; }
            if (!this.isWalkable(gx - dx, gy) && this.isWalkable(gx - dx, gy + dy)) {
                sx[count] = gx - dx; sy[count] = gy + dy; count++;
            }
            if (!this.isWalkable(gx, gy - dy) && this.isWalkable(gx + dx, gy - dy)) {
                sx[count] = gx + dx; sy[count] = gy - dy; count++;
            }
        } else if (dx !== 0) {
            // Horizontal movement (dy = 0)
            if (this.isWalkable(gx + dx, gy)) { sx[count] = gx + dx; sy[count] = gy; count++; }
            if (!this.isWalkable(gx, gy - 1) && this.isWalkable(gx + dx, gy - 1)) {
                sx[count] = gx + dx; sy[count] = gy - 1; count++;
            }
            if (!this.isWalkable(gx, gy + 1) && this.isWalkable(gx + dx, gy + 1)) {
                sx[count] = gx + dx; sy[count] = gy + 1; count++;
            }
        } else {
            // Vertical movement (dx = 0, dy = 1 or -1)
            if (this.isWalkable(gx, gy + dy)) { sx[count] = gx; sy[count] = gy + dy; count++; }
            if (!this.isWalkable(gx - 1, gy) && this.isWalkable(gx - 1, gy + dy)) {
                sx[count] = gx - 1; sy[count] = gy + dy; count++;
            }
            if (!this.isWalkable(gx + 1, gy) && this.isWalkable(gx + 1, gy + dy)) {
                sx[count] = gx + 1; sy[count] = gy + dy; count++;
            }
        }

        return count;
    }

    /**
     * Iterative cardinal jump helper returning packed cell index or -1.
     */
    private jumpCardinal(gx: number, gy: number, dx: number, dy: number, ex: number, ey: number): number {
        const cols = this.gridCols;
        const rows = this.gridRows;
        const walk = this.walkable;
        if (dx !== 0) {
            // Horizontal scan with direct flat-index stepping
            if (gy < 0 || gy >= rows) return -1;
            const rowOffset = gy * cols;
            const hasUp = gy > 0;
            const hasDown = gy + 1 < rows;
            while (gx >= 0 && gx < cols) {
                const idx = rowOffset + gx;
                if (walk[idx] === 0) return -1;
                if (gx === ex && gy === ey) return idx;
                const nx = gx + dx;
                if (nx >= 0 && nx < cols) {
                    if (hasUp && walk[idx - cols] === 0 && walk[idx - cols + dx] === 1) return idx;
                    if (hasDown && walk[idx + cols] === 0 && walk[idx + cols + dx] === 1) return idx;
                }
                gx = nx;
            }
            return -1;
        }
        // Vertical scan with direct flat-index stepping
        if (gx < 0 || gx >= cols) return -1;
        const hasLeft = gx > 0;
        const hasRight = gx + 1 < cols;
        const stepIdx = dy * cols;
        while (gy >= 0 && gy < rows) {
            const idx = gy * cols + gx;
            if (walk[idx] === 0) return -1;
            if (gx === ex && gy === ey) return idx;
            const ny = gy + dy;
            if (ny >= 0 && ny < rows) {
                if (hasLeft && walk[idx - 1] === 0 && walk[idx - 1 + stepIdx] === 1) return idx;
                if (hasRight && walk[idx + 1] === 0 && walk[idx + 1 + stepIdx] === 1) return idx;
            }
            gy = ny;
        }
        return -1;
    }

    /**
     * Iterative jump function returning packed cell index (`>= 0`) or `-1`.
     * Eliminates recursion stack frames and `{ gx, gy }` object allocations.
     */
    private jump(gx: number, gy: number, dx: number, dy: number, ex: number, ey: number): number {
        if (dx === 0 || dy === 0) {
            return this.jumpCardinal(gx, gy, dx, dy, ex, ey);
        }
        const cols = this.gridCols;
        while (this.isWalkable(gx, gy)) {
            if (gx === ex && gy === ey) return gy * cols + gx;
            // Forced neighbors for diagonal movement
            if ((!this.isWalkable(gx - dx, gy) && this.isWalkable(gx - dx, gy + dy)) ||
                (!this.isWalkable(gx, gy - dy) && this.isWalkable(gx + dx, gy - dy))) {
                return gy * cols + gx;
            }
            // Sub-scan orthogonal axes iteratively
            if (this.jumpCardinal(gx + dx, gy, dx, 0, ex, ey) >= 0 ||
                this.jumpCardinal(gx, gy + dy, 0, dy, ex, ey) >= 0) {
                return gy * cols + gx;
            }
            gx += dx;
            gy += dy;
        }
        return -1;
    }

    private isCellBlocked(i: number): boolean {
        return this.walkable[i] === 0;
    }

    private isWalkable(gx: number, gy: number): boolean {
        if (gx < 0 || gx >= this.gridCols || gy < 0 || gy >= this.gridRows) return false;
        return this.walkable[gy * this.gridCols + gx] === 1;
    }

    private reconstructPath(endIdx: number, version: number): number[] {
        const path: number[] = [];
        let current = endIdx;
        while (current >= 0 && this.nodeVersion[current] === version) {
            path.push(current);
            const parent = this.nodeParent[current];
            if (parent < 0) break;
            current = parent;
        }
        path.reverse();
        return path;
    }

    /**
     * Line of sight check between two world positions using grid DDA (Amanatides-Woo).
     * Returns true if a straight ray from `from` to `to` does not intersect any blocked cells
     * and does not cut corners diagonally across blocked cells.
     */
    public hasLineOfSight(from: Phaser.Math.Vector2, to: Phaser.Math.Vector2): boolean {
        if (!from || !to) return false;
        return this.hasLineOfSightCoords(from.x, from.y, to.x, to.y);
    }

    private hasLineOfSightCoords(fromX: number, fromY: number, toX: number, toY: number): boolean {
        if (
            !Number.isFinite(fromX) ||
            !Number.isFinite(fromY) ||
            !Number.isFinite(toX) ||
            !Number.isFinite(toY)
        ) {
            return false;
        }
        let gx = this.gridX(fromX);
        let gy = this.gridY(fromY);
        const endGx = this.gridX(toX);
        const endGy = this.gridY(toY);

        if (!this.isWalkable(gx, gy) || !this.isWalkable(endGx, endGy)) return false;
        if (gx === endGx && gy === endGy) return true;

        const dx = toX - fromX;
        const dy = toY - fromY;

        const stepX = dx > 0 ? 1 : (dx < 0 ? -1 : 0);
        const stepY = dy > 0 ? 1 : (dy < 0 ? -1 : 0);

        let tMaxX = stepX > 0
            ? ((gx + 1) * CELL - fromX) / dx
            : (stepX < 0 ? (gx * CELL - fromX) / dx : Infinity);

        let tMaxY = stepY > 0
            ? ((gy + 1) * CELL - fromY) / dy
            : (stepY < 0 ? (gy * CELL - fromY) / dy : Infinity);

        const tDeltaX = stepX !== 0 ? (stepX * CELL) / dx : Infinity;
        const tDeltaY = stepY !== 0 ? (stepY * CELL) / dy : Infinity;

        const maxSteps = Math.abs(endGx - gx) + Math.abs(endGy - gy) + 2;
        let steps = 0;
        while ((gx !== endGx || gy !== endGy) && steps++ < maxSteps) {
            if (Math.abs(tMaxX - tMaxY) < 1e-8) {
                // Ray crosses corner: ensure both adjacent orthogonal cells are walkable
                if (!this.isWalkable(gx + stepX, gy) || !this.isWalkable(gx, gy + stepY)) {
                    return false;
                }
                gx += stepX;
                gy += stepY;
                tMaxX += tDeltaX;
                tMaxY += tDeltaY;
            } else if (tMaxX < tMaxY) {
                gx += stepX;
                tMaxX += tDeltaX;
            } else {
                gy += stepY;
                tMaxY += tDeltaY;
            }

            if (!this.isWalkable(gx, gy)) {
                return false;
            }
        }
        return gx === endGx && gy === endGy;
    }

    /**
     * Greedy string pulling / raycast path pruning:
     * Shortcuts unnecessary intermediate waypoints when a clear line of sight exists,
     * smoothing rigid 45°/90° JPS jump turns into direct straight-line corridors.
     */
    public prunePath(waypoints: Phaser.Math.Vector2[]): Phaser.Math.Vector2[] {
        if (!Array.isArray(waypoints)) return [];
        if (waypoints.length <= 2) return waypoints;

        const pruned: Phaser.Math.Vector2[] = [waypoints[0]];
        let current = 0;

        while (current < waypoints.length - 1) {
            let furthest = current + 1;
            const curPt = waypoints[current];
            for (let test = waypoints.length - 1; test > current; test--) {
                const testPt = waypoints[test];
                if (this.hasLineOfSightCoords(curPt.x, curPt.y, testPt.x, testPt.y)) {
                    furthest = test;
                    break;
                }
            }
            pruned.push(waypoints[furthest]);
            current = furthest;
        }

        return pruned;
    }

    // ─── Flow Field Generation ────────────────────────────────────────────
    /**
     * Generate a flow field for mass unit movement.
     * All units moving to the same destination share one flow field.
     */
    public generateFlowField(targetX: number, targetY: number): FlowField {
        const safeTargetX = Number.isFinite(targetX) ? targetX : 0;
        const safeTargetY = Number.isFinite(targetY) ? targetY : 0;
        const tgx = Math.max(0, Math.min(this.gridCols - 1, this.gridX(safeTargetX)));
        const tgy = Math.max(0, Math.min(this.gridRows - 1, this.gridY(safeTargetY)));
        const cols = this.gridCols;
        const rows = this.gridRows;
        const targetIdx = tgy * cols + tgx;

        const cached = this.flowFieldCache.get(targetIdx);
        if (cached) {
            // Refresh LRU recency on hit
            this.flowFieldCache.delete(targetIdx);
            this.flowFieldCache.set(targetIdx, cached);
            return cached;
        }

        const genT0 = performance.now();
        const total = this.totalCells;
        const integration = this.flowIntegration;
        integration.fill(INF_COST);

        // Direction vectors only store {-1, 0, 1} — Int8Array cuts memory 8x vs Float64Array
        const dirX = new Int8Array(total);
        const dirY = new Int8Array(total);

        const queue = this.flowHeap;
        queue.clear();

        const walk = this.walkable;
        const costs = this.costs;
        const DX = Pathfinder.DX;
        const DY = Pathfinder.DY;
        const D_COST = Pathfinder.D_COST;

        if (walk[targetIdx] === 1) {
            integration[targetIdx] = 0;
            queue.push(0, targetIdx);
        } else {
            // Target blocked: seed from walkable neighbors
            for (let d = 0; d < 8; d++) {
                const nx = tgx + DX[d];
                const ny = tgy + DY[d];
                if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
                const nIdx = ny * cols + nx;
                if (walk[nIdx] === 0) continue;
                const seedCost = costs[nIdx];
                integration[nIdx] = seedCost;
                dirX[nIdx] = -DX[d];
                dirY[nIdx] = -DY[d];
                queue.push(seedCost, nIdx);
            }
            // Deep inside a large building (e.g. Castle/Town Center) or water:
            // fall back to nearest unblocked perimeter cell so armies still march to it.
            if (queue.size === 0) {
                const nearest = this.findNearestUnblockedGrid(tgx, tgy);
                if (nearest) {
                    const seedIdx = nearest.gy * cols + nearest.gx;
                    integration[seedIdx] = 0;
                    queue.push(0, seedIdx);
                }
            }
        }

        // Zero-allocation Dijkstra propagation with stale-entry skip
        while (queue.size > 0) {
            const currentIdx = queue.pop();
            const poppedCost = queue.lastPoppedKey;
            const baseCost = integration[currentIdx];
            if (poppedCost > baseCost) continue; // Stale heap entry

            const cx = currentIdx % cols;
            const cy = (currentIdx / cols) | 0;

            for (let d = 0; d < 8; d++) {
                const nx = cx + DX[d];
                const ny = cy + DY[d];
                if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
                const nIdx = ny * cols + nx;
                if (walk[nIdx] === 0) continue;

                const newCost = baseCost + D_COST[d] * costs[nIdx];
                if (newCost < integration[nIdx]) {
                    integration[nIdx] = newCost;
                    dirX[nIdx] = -DX[d];
                    dirY[nIdx] = -DY[d];
                    queue.push(newCost, nIdx);
                }
            }
        }

        this.flowFieldsGenerated++;
        const result: FlowField = { dirX, dirY, cols, rows, targetX: safeTargetX, targetY: safeTargetY, version: this.gridVersion };

        if (this.flowFieldCache.size >= MAX_FLOW_FIELD_CACHE) {
            const firstKey = this.flowFieldCache.keys().next().value;
            if (firstKey !== undefined) this.flowFieldCache.delete(firstKey);
        }
        this.flowFieldCache.set(targetIdx, result);

        const genMs = performance.now() - genT0;
        this.frameStats.flowFieldMs += genMs;
        this.frameStats.flowFieldRebuilds++;
        this.totals.flowFieldMs += genMs;
        this.totals.flowFieldRebuilds++;
        return result;
    }

    /**
     * Zero-allocation flow direction lookup into caller-supplied `out`.
     * Returns true when a valid direction (including `{ x: 0, y: 0 }` at the destination)
     * was written, or false when the position is out of bounds, blocked, or unrefreshable.
     */
    public getFlowDirectionInto(
        flowField: FlowFieldRef,
        x: number,
        y: number,
        out: { x: number; y: number },
    ): boolean {
        if (!flowField || !out || !Number.isFinite(x) || !Number.isFinite(y)) return false;
        if (flowField.version !== undefined && flowField.version !== this.gridVersion) {
            if (flowField.targetX === undefined || flowField.targetY === undefined) return false;
            const refreshed = this.generateFlowField(flowField.targetX, flowField.targetY);
            flowField.dirX = refreshed.dirX;
            flowField.dirY = refreshed.dirY;
            flowField.cols = refreshed.cols;
            flowField.rows = refreshed.rows;
            flowField.targetX = refreshed.targetX;
            flowField.targetY = refreshed.targetY;
            flowField.version = refreshed.version;
        }

        if (
            flowField.cols !== this.gridCols ||
            flowField.rows !== this.gridRows ||
            !flowField.dirX ||
            !flowField.dirY ||
            flowField.dirX.length < this.totalCells ||
            flowField.dirY.length < this.totalCells
        ) {
            return false;
        }

        // Primary cell check
        const gx = this.gridX(x);
        const gy = this.gridY(y);
        if (!this.isValid(gx, gy)) return false;
        const primaryIdx = this.idx(gx, gy);
        if (this.isCellBlocked(primaryIdx)) return false;

        const primaryDx = flowField.dirX[primaryIdx];
        const primaryDy = flowField.dirY[primaryIdx];
        if (!Number.isFinite(primaryDx) || !Number.isFinite(primaryDy)) return false;

        // Destination cell or unreachable: no interpolation needed
        if (primaryDx === 0 && primaryDy === 0) {
            out.x = 0;
            out.y = 0;
            return true;
        }

        // Bilinear interpolation across the 4 nearest cell centers for smooth
        // direction transitions instead of 45°/90° snapping at cell boundaries.
        const fxRaw = x / CELL - 0.5;
        const fyRaw = y / CELL - 0.5;
        const gx0 = Math.floor(fxRaw);
        const gy0 = Math.floor(fyRaw);
        const fx = fxRaw - gx0;
        const fy = fyRaw - gy0;

        let bx = 0;
        let by = 0;
        let wSum = 0;

        for (let oi = 0; oi <= 1; oi++) {
            for (let oj = 0; oj <= 1; oj++) {
                const cx = gx0 + oi;
                const cy = gy0 + oj;
                if (!this.isValid(cx, cy)) continue;
                const ci = this.idx(cx, cy);
                if (this.isCellBlocked(ci)) continue;
                const cdx = flowField.dirX[ci];
                const cdy = flowField.dirY[ci];
                if (!Number.isFinite(cdx) || !Number.isFinite(cdy) || (cdx === 0 && cdy === 0)) continue; // destination / unreachable
                const w = (oi === 0 ? 1 - fx : fx) * (oj === 0 ? 1 - fy : fy);
                bx += cdx * w;
                by += cdy * w;
                wSum += w;
            }
        }

        // If no valid neighbors contributed, fall back to primary cell direction
        if (wSum < 0.001) {
            const len = Math.sqrt(primaryDx * primaryDx + primaryDy * primaryDy);
            if (len < 0.001) return false;
            out.x = primaryDx / len;
            out.y = primaryDy / len;
            return true;
        }

        bx /= wSum;
        by /= wSum;

        const len = Math.sqrt(bx * bx + by * by);
        if (len < 0.001) {
            // Opposing neighbors canceled at a saddle point: fall back to primary cell direction.
            const primaryLen = Math.sqrt(primaryDx * primaryDx + primaryDy * primaryDy);
            if (primaryLen < 0.001) return false;
            out.x = primaryDx / primaryLen;
            out.y = primaryDy / primaryLen;
            return true;
        }
        out.x = bx / len;
        out.y = by / len;
        return true;
    }

    /**
     * Get flow direction for a specific world position.
     */
    public getFlowDirection(flowField: FlowFieldRef, x: number, y: number): { x: number; y: number } | null {
        const out = { x: 0, y: 0 };
        return this.getFlowDirectionInto(flowField, x, y, out) ? out : null;
    }

    // ─── Path Request Queue (for async/batched pathfinding) ───────────────
    /**
     * Queue a pathfinding request. Callback fires when path is computed.
     * Use this for non-urgent paths to spread computation across frames.
     */
    public requestPath(
        start: Phaser.Math.Vector2,
        end: Phaser.Math.Vector2,
        callback: (path: Phaser.Math.Vector2[] | null) => void
    ): number {
        if (typeof callback !== 'function') return -1;
        if (this.activeQueueCount >= (this.maxQueueDepth ?? 500)) {
            this.droppedRequests++;
            this.frameStats.queueDropped++;
            this.totals.queueDropped++;
            return -1;
        }
        const id = this.nextRequestId++;
        this.requestQueue.push({ id, start, end, callback, cancelled: false });
        this.activeQueueCount++;
        return id;
    }

    /**
     * Cancel a queued path request in-place (zero array reallocation).
     */
    public cancelRequest(id: number): void {
        for (let i = this.requestQueueHead, len = this.requestQueue.length; i < len; i++) {
            const req = this.requestQueue[i];
            if (req && req.id === id && !req.cancelled) {
                req.cancelled = true;
                req.callback = NOOP_PATH_CALLBACK;
                this.activeQueueCount = Math.max(0, this.activeQueueCount - 1);
                return;
            }
        }
    }

    /** Drops all pending path requests immediately, releasing callback closures for GC. */
    public clearQueue(): void {
        this.requestQueue.length = 0;
        this.requestQueueHead = 0;
        this.activeQueueCount = 0;
    }

    /** Releases cached flow fields, cached paths, pending callbacks, and scratch heaps. */
    public destroy(): void {
        this.clearQueue();
        this.flowFieldCache.clear();
        this.pathCache.clear();
        this.jpsHeap.clear();
        this.flowHeap.clear();
    }

    private compactQueueIfNeeded(): void {
        if (this.requestQueueHead >= this.requestQueue.length) {
            this.requestQueue.length = 0;
            this.requestQueueHead = 0;
            this.activeQueueCount = 0;
        } else if (this.requestQueueHead >= 64 && this.requestQueueHead * 2 >= this.requestQueue.length) {
            this.requestQueue = this.requestQueue.slice(this.requestQueueHead);
            this.requestQueueHead = 0;
        }
    }

    /**
     * Process queued path requests (call once per frame).
     * Computes up to maxPathsPerFrame paths within a wall-clock frame-time budget.
     */
    public processQueue(maxMs: number = DEFAULT_QUEUE_TIME_BUDGET_MS): void {
        this.processQueueBudgeted(this.maxPathsPerFrame, maxMs);
    }

    /**
     * Budgeted queue processing for large unit counts.
     * Processes up to `budget` items per call and stops early if `maxMs` is exceeded
     * (always processing at least 1 non-cancelled request so the queue never starves).
     */
    public processQueueBudgeted(budget: number, maxMs: number = DEFAULT_QUEUE_TIME_BUDGET_MS): void {
        if (this.requestQueueHead >= this.requestQueue.length || !Number.isFinite(budget) || budget <= 0) return;

        const t0 = performance.now();
        let processed = 0;

        while (this.requestQueueHead < this.requestQueue.length && processed < budget) {
            const slot = this.requestQueueHead++;
            const req = this.requestQueue[slot];
            // Clear slot immediately so consumed/cancelled callbacks and vectors are eligible for GC
            this.requestQueue[slot] = undefined as unknown as PathRequest;
            if (!req || req.cancelled) continue;
            this.activeQueueCount = Math.max(0, this.activeQueueCount - 1);

            const path = this.findPath(req.start, req.end);
            req.callback(path);
            processed++;

            if (maxMs > 0 && processed >= 1 && (performance.now() - t0) >= maxMs) {
                break;
            }
        }

        this.compactQueueIfNeeded();
        this.frameStats.queueProcessed += processed;
        this.totals.queueProcessed += processed;
    }

    // ─── Utility ───────────────────────────────────────────────────────────
    private findNearestUnblockedGrid(gx: number, gy: number): { gx: number; gy: number } | null {
        // Search expanding rings
        for (let radius = 1; radius <= 15; radius++) {
            for (let dx = -radius; dx <= radius; dx++) {
                for (let dy = -radius; dy <= radius; dy++) {
                    if (Math.abs(dx) !== radius && Math.abs(dy) !== radius) continue;
                    const nx = gx + dx;
                    const ny = gy + dy;
                    if (this.isWalkable(nx, ny)) {
                        this.nearestGridScratch.gx = nx;
                        this.nearestGridScratch.gy = ny;
                        return this.nearestGridScratch;
                    }
                }
            }
        }
        return null;
    }

    /** Reset per-frame counters. Call at start of each game frame. */
    public beginFrame(): void {
        this.frameStats.jpsCalls = 0;
        this.frameStats.pathMs = 0;
        this.frameStats.flowFieldRebuilds = 0;
        this.frameStats.flowFieldMs = 0;
        this.frameStats.queueProcessed = 0;
        this.frameStats.queueDropped = 0;
        this.totals.frames++;
    }

    /** Get diagnostics snapshot including per-frame averages. */
    public getCacheStats(): { flowFieldCaches: number; pathCaches: number; queueSize: number; pathsComputed: number; flowFieldsGenerated: number; gridVersion: number; queueDepth: number; droppedRequests: number } {
        return {
            flowFieldCaches: this.flowFieldCache.size,
            pathCaches: this.pathCache.size,
            queueSize: this.activeQueueCount,
            pathsComputed: this.pathsComputed,
            flowFieldsGenerated: this.flowFieldsGenerated,
            gridVersion: this.gridVersion,
            queueDepth: this.activeQueueCount,
            droppedRequests: this.droppedRequests,
        };
    }

    /** Averages-per-frame from cumulative totals. Used by PERF report. */
    public getPerfReport(): { avgPathMs: number; avgFlowMs: number; avgJpsCalls: number; avgQueueProcessed: number; avgQueueDropped: number; frames: number } {
        const n = Math.max(1, this.totals.frames);
        return {
            avgPathMs: this.totals.pathMs / n,
            avgFlowMs: this.totals.flowFieldMs / n,
            avgJpsCalls: this.totals.jpsCalls / n,
            avgQueueProcessed: this.totals.queueProcessed / n,
            avgQueueDropped: this.totals.queueDropped / n,
            frames: this.totals.frames,
        };
    }
}
