import Phaser from 'phaser';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { UnitType, GameUnit } from '../../types';
import { EVENTS } from '../../constants';

/**
 * LiquidCombatSystem — produces the visual illusion of liquid mass melee.
 *
 * Three cheap, scalable forces (no Navier-Stokes, no fluid engine):
 *
 * 1. Pressure        — high-density SpatialHash cells push units outward.
 *                      Front lines compress naturally; units squeeze around congestion.
 * 2. Contact line    — opposing-formation pairs detected once per frame (m = formations,
 *                      NOT n = units). At contact boundaries, push backward + lateral tangent.
 *                      Contact lines ripple and bend instead of stopping abruptly.
 * 3. Velocity align  — lerp each unit's velocity toward neighbor average. Kills jitter,
 *                      makes the mass flow coherently instead of chaos.
 *
 * Integration: the per-unit force application lives inside UnitSystem's existing
 * rotating bucket (maxUnitsPerFrame) — see UnitSystem.applyLiquidSteering().
 * This system only does the once-per-frame precomputation (pressure grid + contact lines).
 * Velocity alignment is done per-unit in the bucket pass to avoid a second O(n) neighbor sweep.
 *
 * Performance:
 * - Single-pass unit sweep populates both pressure cells and owner formations using
 *   packed 32-bit integer cell keys and pooled scratch structures (zero per-frame Map,
 *   string, or entry allocations at steady state).
 * - Contact lines are spatially bucketed by (owner, cellKey) so per-unit getContactForce()
 *   checks only the local 3x3 cell neighborhood instead of scanning all map fronts.
 */

// ─── Tuning constants ────────────────────────────────────────────────────
// All forces are velocity-space nudges (units/sec²), NOT positional displacement.

/** Pressure: units per cell at which pressure is "maxed" (outward push saturates). */
const PRESSURE_DENSITY_MAX = 8;
/** Pressure: max outward push strength (px/s applied to velocity). */
const PRESSURE_FORCE_MAX = 60;
/** Pressure: how strongly density above baseline generates force. Quadratic = realistic compression. */
const PRESSURE_CURVE = 2.0;

/** Contact line: max distance (px) at which opposing forces still apply. */
const CONTACT_RANGE = 100;
const CONTACT_RANGE_SQ = CONTACT_RANGE * CONTACT_RANGE;
/** Contact line: backward push strength (push away from enemy). */
const CONTACT_BACKWARD_FORCE = 80;
/** Contact line: lateral tangent push strength (flow along the front). */
const CONTACT_LATERAL_FORCE = 50;
/** Contact line: how far (px) to sample the enemy centroid for normal calculation. */
const CONTACT_SAMPLE_RADIUS = 80;
const CONTACT_SAMPLE_RADIUS_SQ = CONTACT_SAMPLE_RADIUS * CONTACT_SAMPLE_RADIUS;

/** Velocity alignment: max neighbor query radius (px). */
const ALIGN_RADIUS = 30;
const ALIGN_RADIUS_SQ = ALIGN_RADIUS * ALIGN_RADIUS;
/** Velocity alignment: max interpolation factor toward neighbor average (per application). */
const ALIGN_STRENGTH = 0.15;
/** Velocity alignment: min neighbor count before alignment kicks in (avoid lone-unit drift). */
const ALIGN_MIN_NEIGHBORS = 2;

/** SpatialHash cell size (must match MainScene's unitSpatialHash = 150). */
const CELL_SIZE = 150;
const CONTACT_CELL_REACH = Math.ceil(CONTACT_RANGE / CELL_SIZE);

// ─── Types ───────────────────────────────────────────────────────────────

interface CellPressure {
    dirX: number;
    dirY: number;
    force: number;
    density: number;
}

interface CellData {
    count: number;
    sx: number;
    sy: number;
    cx: number;
    cy: number;
}

interface FormationData {
    owner: number;
    cx: number;
    cy: number;
    count: number;
    sx: number;
    sy: number;
    svx: number;
    svy: number;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
}

interface ArmyCentroid {
    sx: number;
    sy: number;
    count: number;
}

interface ParsedCellCoords {
    cx: number;
    cy: number;
    key: number;
}

/**
 * Pack a SpatialHash cell coordinate into a 32-bit signed integer key (E9).
 * The sign-extended low 16 bits preserve negative cell coordinates, and the
 * high 16 bits carry the x coordinate.
 */
function cellKey(cx: number, cy: number): number {
    return ((((cx & 0xffff) << 16) | (cy & 0xffff)) | 0);
}

/**
 * Parse a "cx,cy" SpatialHash string key into integer coordinates and its packed 32-bit key.
 * Returns false on malformed keys without using `-1` as an error sentinel (since cell (-1,-1)
 * legitimately packs to -1).
 */
function parseCellCoords(key: string, out: ParsedCellCoords): boolean {
    const sep = key.indexOf(',');
    if (sep === -1) return false;
    const cx = Number(key.slice(0, sep));
    const cy = Number(key.slice(sep + 1));
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) return false;
    out.cx = cx;
    out.cy = cy;
    out.key = cellKey(cx, cy);
    return true;
}

interface ContactLine {
    /** Contact boundary center. */
    x: number;
    y: number;
    /** Normal pointing from friendly → enemy. */
    nx: number;
    ny: number;
    /** Tangent (perpendicular to normal) for lateral flow. */
    tx: number;
    ty: number;
    /** Strength 0–1 based on proximity of the two formations. */
    strength: number;
    /** Overwhelm multiplier (0.5–1.5) from opposing vs friendly formation size. */
    overwhelm: number;
    /** Which owner this contact affects (the friendly side). */
    owner: number;
}

// ─── System ──────────────────────────────────────────────────────────────

export class LiquidCombatSystem {
    private readonly context: GameContext<MainScene>;
    private get scene(): MainScene {
        return this.context.scene;
    }

    /** Per-frame pressure grid, keyed by packed integer cell key (E9). */
    private readonly pressureGrid: Map<number, CellPressure> = new Map();

    /** Per-frame contact lines, one per opposing formation pair. */
    private readonly contactLines: ContactLine[] = [];

    // ── Reusable scratch structures & pools (zero per-frame allocations at steady state) ──
    private readonly cellDataMap: Map<number, CellData> = new Map();
    private readonly cellDataPool: CellData[] = [];
    private readonly pressurePool: CellPressure[] = [];
    private readonly formationsByOwner: Map<number, Map<number, FormationData>> = new Map();
    private readonly formationPool: FormationData[] = [];
    private readonly armyCentroids: Map<number, ArmyCentroid> = new Map();
    private readonly armyCentroidPool: ArmyCentroid[] = [];
    private readonly contactLinePool: ContactLine[] = [];
    private readonly contactBucketsByOwner: Map<number, Map<number, ContactLine[]>> = new Map();
    private readonly contactBucketArrayPool: ContactLine[][] = [];
    private readonly scratchContactAngles: number[] = [];
    private readonly scratchCoords: ParsedCellCoords = { cx: 0, cy: 0, key: 0 };
    private readonly alignmentNeighborsScratch: GameUnit[] = [];
    private destroyed = false;

    private readonly handleSceneShutdown = (): void => {
        this.destroy();
    };

    /** Diagnostic: whether liquid combat is active (disabled in peaceful/stress-peaceful). */
    public enabled: boolean = true;

    /** Cooldown duration between CLASH_START event triggers (3.5s). */
    public static readonly CLASH_COOLDOWN_MS = 3500;

    /** Timestamp of last emitted CLASH_START event. */
    public lastClashTime = 0;

    constructor(ctx: GameContext<MainScene> | MainScene) {
        this.context = normalizeGameContext(ctx);
        this.scene.events?.once?.('shutdown', this.handleSceneShutdown);
    }

    /**
     * Once-per-frame precomputation. Called BEFORE UnitSystem's bucket pass so
     * the pressure grid and contact lines are ready for per-unit force application.
     *
     * Cost: single O(units) sweep + O(occupied cells) pressure + O(formations) local contact detection.
     */
    public precompute(): void {
        if (this.destroyed || !this.enabled) return;

        // Peaceful / stress-peaceful: no combat forces needed.
        const peacefulStress = !!this.scene.stressTestConfig && !this.scene.stressTestConfig.enableEnemies;
        if (peacefulStress || this.scene.peacefulMode) {
            this.resetFrameState();
            return;
        }

        const allUnits = this.scene.units.getChildren() as unknown as GameUnit[];
        this.resetFrameState();

        // ── 1. Single-pass unit sweep ─────────────────────────────────
        // Populates both cell density (pressure) and per-owner formation AABBs (contact lines)
        // in one pass without string concatenation or split().map().
        this.collectUnitGridData(allUnits);

        // ── 2. Pressure grid ──────────────────────────────────────────
        this.computePressureGrid();

        // ── 3. Contact lines (spatially bucketed by owner + cellKey) ──
        this.computeContactLines();
    }

    // ─── Frame reset & pooling ───────────────────────────────────────────

    private resetFrameState(): void {
        for (const entry of this.pressureGrid.values()) {
            this.pressurePool.push(entry);
        }
        this.pressureGrid.clear();

        for (const entry of this.cellDataMap.values()) {
            this.cellDataPool.push(entry);
        }
        this.cellDataMap.clear();

        for (const ownerMap of this.formationsByOwner.values()) {
            for (const f of ownerMap.values()) {
                this.formationPool.push(f);
            }
            ownerMap.clear();
        }

        for (const army of this.armyCentroids.values()) {
            this.armyCentroidPool.push(army);
        }
        this.armyCentroids.clear();

        for (let i = 0; i < this.contactLines.length; i++) {
            this.contactLinePool.push(this.contactLines[i]);
        }
        this.contactLines.length = 0;

        for (const ownerBuckets of this.contactBucketsByOwner.values()) {
            for (const bucket of ownerBuckets.values()) {
                bucket.length = 0;
                this.contactBucketArrayPool.push(bucket);
            }
            ownerBuckets.clear();
        }
    }

    private collectUnitGridData(units: GameUnit[]): void {
        const coords = this.scratchCoords;

        for (let i = 0; i < units.length; i++) {
            const unit = units[i];
            if (this.isCivilian(unit)) continue;
            if (!Number.isFinite(unit.x) || !Number.isFinite(unit.y)) continue;

            const strKey = unit.getData('spatialKey') as string | undefined;
            if (!strKey || !parseCellCoords(strKey, coords)) continue;

            const k = coords.key;
            const cx = coords.cx;
            const cy = coords.cy;

            // Pressure cell accumulation
            let cell = this.cellDataMap.get(k);
            if (!cell) {
                cell = this.cellDataPool.pop() ?? { count: 0, sx: 0, sy: 0, cx: 0, cy: 0 };
                cell.count = 0;
                cell.sx = 0;
                cell.sy = 0;
                cell.cx = cx;
                cell.cy = cy;
                this.cellDataMap.set(k, cell);
            }
            cell.count++;
            cell.sx += unit.x;
            cell.sy += unit.y;

            // Formation + army centroid accumulation (non-neutral military units)
            const owner = unit.getData('owner') as number;
            if (owner < 0 || owner === undefined) continue;

            let ownerFormations = this.formationsByOwner.get(owner);
            if (!ownerFormations) {
                ownerFormations = new Map();
                this.formationsByOwner.set(owner, ownerFormations);
            }

            let f = ownerFormations.get(k);
            if (!f) {
                f = this.formationPool.pop() ?? {
                    owner: 0, cx: 0, cy: 0, count: 0, sx: 0, sy: 0,
                    svx: 0, svy: 0,
                    minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity,
                };
                f.owner = owner;
                f.cx = cx;
                f.cy = cy;
                f.count = 0;
                f.sx = 0;
                f.sy = 0;
                f.svx = 0;
                f.svy = 0;
                f.minX = Infinity;
                f.maxX = -Infinity;
                f.minY = Infinity;
                f.maxY = -Infinity;
                ownerFormations.set(k, f);
            }
            f.count++;
            f.sx += unit.x;
            f.sy += unit.y;
            const body = unit.body as { velocity?: { x: number; y: number } } | null;
            if (body?.velocity && Number.isFinite(body.velocity.x) && Number.isFinite(body.velocity.y)) {
                f.svx += body.velocity.x;
                f.svy += body.velocity.y;
            }
            if (unit.x < f.minX) f.minX = unit.x;
            if (unit.x > f.maxX) f.maxX = unit.x;
            if (unit.y < f.minY) f.minY = unit.y;
            if (unit.y > f.maxY) f.maxY = unit.y;

            let army = this.armyCentroids.get(owner);
            if (!army) {
                army = this.armyCentroidPool.pop() ?? { sx: 0, sy: 0, count: 0 };
                army.sx = 0;
                army.sy = 0;
                army.count = 0;
                this.armyCentroids.set(owner, army);
            }
            army.count++;
            army.sx += unit.x;
            army.sy += unit.y;
        }
    }

    // ─── Pressure ────────────────────────────────────────────────────────

    /**
     * Compute outward pressure from density gradients across occupied cells.
     * High-density cells surrounded by lower-density cells get strong outward pressure;
     * uniformly dense areas get less (no gradient).
     */
    private computePressureGrid(): void {
        for (const [k, data] of this.cellDataMap) {
            const cx = data.cx;
            const cy = data.cy;

            let neighborCount = 0;
            let neighborDensitySum = 0;
            // Gradient vector: points from high density → low density.
            let gx = 0;
            let gy = 0;

            for (let dx = -1; dx <= 1; dx++) {
                for (let dy = -1; dy <= 1; dy++) {
                    if (dx === 0 && dy === 0) continue;
                    const nKey = cellKey(cx + dx, cy + dy);
                    const nData = this.cellDataMap.get(nKey);
                    if (nData) {
                        neighborCount++;
                        neighborDensitySum += nData.count;
                        // Gradient: this density minus neighbor density, weighted by direction.
                        const diff = data.count - nData.count;
                        gx += dx * diff;
                        gy += dy * diff;
                    }
                }
            }

            const avgNeighborDensity = neighborCount > 0 ? neighborDensitySum / neighborCount : 0;
            const densityExcess = Math.max(0, data.count - avgNeighborDensity);

            // Force scales with density excess² (quadratic = compression feel).
            // Normalize by PRESSURE_DENSITY_MAX so a cell with 8 excess units = max force.
            const normalizedExcess = Math.min(1, densityExcess / PRESSURE_DENSITY_MAX);
            const force = Math.pow(normalizedExcess, PRESSURE_CURVE) * PRESSURE_FORCE_MAX;

            if (force < 1) continue; // skip negligible pressure

            // Pressure direction: along the density gradient (high → low).
            // If no gradient (uniform density), use the cell centroid → unit direction.
            let dirX: number;
            let dirY: number;

            const gMag = Math.sqrt(gx * gx + gy * gy);
            if (gMag > 0.001) {
                dirX = gx / gMag;
                dirY = gy / gMag;
            } else {
                // Uniform density: push outward from cell centroid.
                const centroidX = data.sx / data.count;
                const centroidY = data.sy / data.count;
                const cellCenterX = cx * CELL_SIZE + CELL_SIZE / 2;
                const cellCenterY = cy * CELL_SIZE + CELL_SIZE / 2;
                dirX = cellCenterX - centroidX;
                dirY = cellCenterY - centroidY;
                const dMag = Math.sqrt(dirX * dirX + dirY * dirY);
                if (dMag > 0.001) {
                    dirX /= dMag;
                    dirY /= dMag;
                } else {
                    // Degenerate: random-ish stable direction based on cell coords.
                    dirX = Math.cos(cx * 0.7 + cy * 1.3);
                    dirY = Math.sin(cx * 0.7 + cy * 1.3);
                }
            }

            const pressure = this.pressurePool.pop() ?? { dirX: 0, dirY: 0, force: 0, density: 0 };
            pressure.dirX = dirX;
            pressure.dirY = dirY;
            pressure.force = force;
            pressure.density = data.count;
            this.pressureGrid.set(k, pressure);
        }
    }

    /**
     * Get the pressure force for a unit at a given cell key.
     * Accepts packed 32-bit integer keys or legacy "cx,cy" strings.
     * Returns null if no pressure (cell empty or negligible).
     */
    public getPressure(cellKeyInput: string | number): CellPressure | null {
        if (typeof cellKeyInput === 'number') {
            return this.pressureGrid.get(cellKeyInput) ?? null;
        }
        if (!parseCellCoords(cellKeyInput, this.scratchCoords)) return null;
        return this.pressureGrid.get(this.scratchCoords.key) ?? null;
    }

    // ─── Contact Lines ───────────────────────────────────────────────────

    /**
     * Detect contact lines between opposing formations using integer-keyed neighbor lookups
     * and bucket active contact lines spatially by (owner, cellKey) for O(1) local queries.
     */
    private computeContactLines(): void {
        for (const [owner, ownerFormations] of this.formationsByOwner) {
            if (ownerFormations.size === 0) continue;
            const enemyFormations = this.formationsByOwner.get(1 - owner);
            if (!enemyFormations || enemyFormations.size === 0) continue;

            const army = this.armyCentroids.get(owner);
            let ownerBuckets = this.contactBucketsByOwner.get(owner);
            if (!ownerBuckets) {
                ownerBuckets = new Map();
                this.contactBucketsByOwner.set(owner, ownerBuckets);
            }

            for (const friendly of ownerFormations.values()) {
                const friendlyX = friendly.sx / friendly.count;
                const friendlyY = friendly.sy / friendly.count;

                for (let dx = -CONTACT_CELL_REACH; dx <= CONTACT_CELL_REACH; dx++) {
                    for (let dy = -CONTACT_CELL_REACH; dy <= CONTACT_CELL_REACH; dy++) {
                        const enemy = enemyFormations.get(cellKey(friendly.cx + dx, friendly.cy + dy));
                        if (!enemy) continue;

                        // Front-to-front gap: axis-separated AABB distance.
                        // Overlapping boxes (engaged fronts) → 0; far apart → px gap.
                        const gapX = Math.max(0, Math.max(friendly.minX, enemy.minX) - Math.min(friendly.maxX, enemy.maxX));
                        const gapY = Math.max(0, Math.max(friendly.minY, enemy.minY) - Math.min(friendly.maxY, enemy.maxY));
                        const gapSq = gapX * gapX + gapY * gapY;

                        if (gapSq > CONTACT_RANGE_SQ) continue;

                        const gap = gapSq > 0 ? Math.sqrt(gapSq) : 0;

                        // Contact strength: 1.0 at full front contact, 0.0 at CONTACT_RANGE.
                        const strength = Math.min(1, 1 - gap / CONTACT_RANGE);
                        const overwhelm = this.getOverwhelmFactor(friendly.count, enemy.count);

                        // Normal: friendly → enemy (from centroids; fall back to cell centers).
                        const enemyX = enemy.sx / enemy.count;
                        const enemyY = enemy.sy / enemy.count;
                        const distX = enemyX - friendlyX;
                        const distY = enemyY - friendlyY;
                        let nx: number;
                        let ny: number;
                        const dist = Math.sqrt(distX * distX + distY * distY);
                        if (dist > 0.001) {
                            nx = distX / dist;
                            ny = distY / dist;
                        } else {
                            const ddx = enemy.cx - friendly.cx;
                            const ddy = enemy.cy - friendly.cy;
                            const dd = Math.sqrt(ddx * ddx + ddy * ddy);
                            if (dd > 0.001) {
                                nx = ddx / dd;
                                ny = ddy / dd;
                            } else {
                                nx = 1;
                                ny = 0;
                            }
                        }

                        // Continuous tangent direction: perpendicular to normal (lateral flow direction).
                        // Replace checkerboard cell parity with momentum cross-product or consistent outward flow.
                        const friendlyVx = friendly.svx / friendly.count;
                        const friendlyVy = friendly.svy / friendly.count;
                        const cross = nx * friendlyVy - ny * friendlyVx;

                        let tangentSign: number;
                        if (Math.abs(cross) > 0.01) {
                            tangentSign = cross >= 0 ? 1 : -1;
                        } else if (army && army.count > 0) {
                            const armyX = army.sx / army.count;
                            const armyY = army.sy / army.count;
                            const lateralOffset = -ny * (friendlyX - armyX) + nx * (friendlyY - armyY);
                            tangentSign = Math.abs(lateralOffset) > 1 ? (lateralOffset >= 0 ? 1 : -1) : 1;
                        } else {
                            tangentSign = 1;
                        }

                        const tx = -ny * tangentSign;
                        const ty = nx * tangentSign;

                        // Contact boundary: midpoint between friendly and enemy bounding boxes.
                        // Clamped properly between bounding boxes to avoid coordinate inversion on gaps.
                        let contactX: number;
                        if (friendly.maxX < enemy.minX) {
                            contactX = (friendly.maxX + enemy.minX) * 0.5;
                        } else if (enemy.maxX < friendly.minX) {
                            contactX = (enemy.maxX + friendly.minX) * 0.5;
                        } else {
                            contactX = (Math.max(friendly.minX, enemy.minX) + Math.min(friendly.maxX, enemy.maxX)) * 0.5;
                        }
                        contactX = Math.max(Math.min(friendly.minX, enemy.minX), Math.min(Math.max(friendly.maxX, enemy.maxX), contactX));

                        let contactY: number;
                        if (friendly.maxY < enemy.minY) {
                            contactY = (friendly.maxY + enemy.minY) * 0.5;
                        } else if (enemy.maxY < friendly.minY) {
                            contactY = (enemy.maxY + friendly.minY) * 0.5;
                        } else {
                            contactY = (Math.max(friendly.minY, enemy.minY) + Math.min(friendly.maxY, enemy.maxY)) * 0.5;
                        }
                        contactY = Math.max(Math.min(friendly.minY, enemy.minY), Math.min(Math.max(friendly.maxY, enemy.maxY), contactY));

                        // Significant engagement triggers MeatGrinder clash event with cooldown
                        const combinedUnits = friendly.count + enemy.count;
                        const enemyVx = enemy.svx / enemy.count;
                        const enemyVy = enemy.svy / enemy.count;
                        const closingSpeed = (friendlyVx - enemyVx) * nx + (friendlyVy - enemyVy) * ny;
                        const isSignificant = combinedUnits > 8 || (combinedUnits >= 4 && closingSpeed > 60);

                        if (isSignificant) {
                            const now = Date.now();
                            if (now - this.lastClashTime >= LiquidCombatSystem.CLASH_COOLDOWN_MS) {
                                this.lastClashTime = now;
                                this.scene.events?.emit(EVENTS.CLASH_START, { x: contactX, y: contactY });
                            }
                        }

                        const cl = this.contactLinePool.pop() ?? {
                            x: 0, y: 0, nx: 0, ny: 0, tx: 0, ty: 0, strength: 0, overwhelm: 1, owner: 0,
                        };
                        cl.x = contactX;
                        cl.y = contactY;
                        cl.nx = nx;
                        cl.ny = ny;
                        cl.tx = tx;
                        cl.ty = ty;
                        cl.strength = strength;
                        cl.overwhelm = overwhelm;
                        cl.owner = owner;
                        this.contactLines.push(cl);

                        const bucketKey = cellKey(Math.floor(contactX / CELL_SIZE), Math.floor(contactY / CELL_SIZE));
                        let bucket = ownerBuckets.get(bucketKey);
                        if (!bucket) {
                            bucket = this.contactBucketArrayPool.pop() ?? [];
                            ownerBuckets.set(bucketKey, bucket);
                        }
                        bucket.push(cl);
                    }
                }
            }
        }
    }

    /**
     * Get the total contact force for a unit at position (x, y) with given owner.
     * Sums all contact lines within CONTACT_SAMPLE_RADIUS using local 3x3 spatial buckets.
     * Returns { bx, by, lx, ly } force components.
     */
    public getContactForce(
        x: number,
        y: number,
        owner: number
    ): { bx: number; by: number; lx: number; ly: number } {
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
            return { bx: 0, by: 0, lx: 0, ly: 0 };
        }
        const ownerBuckets = this.contactBucketsByOwner.get(owner);
        if (!ownerBuckets || ownerBuckets.size === 0) {
            return { bx: 0, by: 0, lx: 0, ly: 0 };
        }

        let bx = 0;
        let by = 0;
        let lx = 0;
        let ly = 0;
        const contactAngles = this.scratchContactAngles;
        contactAngles.length = 0;

        const baseCx = Math.floor(x / CELL_SIZE);
        const baseCy = Math.floor(y / CELL_SIZE);

        // CONTACT_SAMPLE_RADIUS (80) < CELL_SIZE (150), so any contact line within range
        // is guaranteed to reside in the unit's 3x3 cell neighborhood.
        for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
                const bucket = ownerBuckets.get(cellKey(baseCx + dx, baseCy + dy));
                if (!bucket) continue;

                for (let i = 0; i < bucket.length; i++) {
                    const cl = bucket[i];
                    const ddx = x - cl.x;
                    const ddy = y - cl.y;
                    const distSq = ddx * ddx + ddy * ddy;
                    if (distSq > CONTACT_SAMPLE_RADIUS_SQ) continue;

                    contactAngles.push(Math.atan2(cl.ny, cl.nx));

                    // Falloff: 1.0 at center, 0.0 at edge, scaled by local overwhelm ratio.
                    const dist = Math.sqrt(distSq);
                    const falloff = 1 - dist / CONTACT_SAMPLE_RADIUS;
                    const force = cl.strength * falloff * cl.overwhelm;

                    // Backward push: away from enemy (along normal, reversed = toward friendly).
                    // Normal points friendly→enemy, so backward = -normal.
                    bx -= cl.nx * CONTACT_BACKWARD_FORCE * force;
                    by -= cl.ny * CONTACT_BACKWARD_FORCE * force;

                    // Lateral flow: along tangent.
                    lx += cl.tx * CONTACT_LATERAL_FORCE * force;
                    ly += cl.ty * CONTACT_LATERAL_FORCE * force;
                }
            }
        }

        const pinchMultiplier = contactAngles.length >= 2
            ? this.getFlankPinchMultiplier(contactAngles)
            : 1.0;
        return {
            bx: bx * pinchMultiplier,
            by: by * pinchMultiplier,
            lx: lx * pinchMultiplier,
            ly: ly * pinchMultiplier,
        };
    }

    // ─── Velocity Alignment ──────────────────────────────────────────────

    /**
     * Compute velocity alignment for a unit using SpatialHash neighbors.
     * Called per-unit in UnitSystem's bucket pass to avoid a second O(n) sweep.
     *
     * Returns the target average velocity { vx, vy } and neighbor count,
     * or null if not enough neighbors.
     */
    public getAlignmentVelocity(
        unit: GameUnit
    ): { vx: number; vy: number; count: number } | null {
        if (!Number.isFinite(unit.x) || !Number.isFinite(unit.y)) return null;
        const spatialHash = this.scene.unitSpatialHash;
        if (!spatialHash) return null;

        const useScratch = typeof spatialHash.queryInto === 'function';
        const neighbors = useScratch
            ? spatialHash.queryInto<GameUnit>(unit.x, unit.y, ALIGN_RADIUS, this.alignmentNeighborsScratch)
            : (spatialHash.query(unit.x, unit.y, ALIGN_RADIUS) as GameUnit[]);
        if (neighbors.length < ALIGN_MIN_NEIGHBORS) {
            if (useScratch) this.alignmentNeighborsScratch.length = 0;
            return null;
        }

        let avgVx = 0;
        let avgVy = 0;
        let count = 0;

        for (let i = 0; i < neighbors.length; i++) {
            const other = neighbors[i] as GameUnit;
            if (other === unit) continue;
            if (this.isCivilian(other)) continue;

            const dx = other.x - unit.x;
            const dy = other.y - unit.y;
            if (!Number.isFinite(dx) || !Number.isFinite(dy) || dx * dx + dy * dy > ALIGN_RADIUS_SQ) continue;

            const body = other.body as Phaser.Physics.Arcade.Body;
            if (!body || !Number.isFinite(body.velocity.x) || !Number.isFinite(body.velocity.y)) continue;

            avgVx += body.velocity.x;
            avgVy += body.velocity.y;
            count++;
        }

        if (useScratch) this.alignmentNeighborsScratch.length = 0;
        if (count < ALIGN_MIN_NEIGHBORS) return null;

        return {
            vx: avgVx / count,
            vy: avgVy / count,
            count,
        };
    }

    /**
     * Apply velocity alignment to a unit. Interpolates toward neighbor average.
     * Alignment strength scales with neighbor count (more neighbors = stronger alignment).
     * Computed inline without intermediate result-object allocation.
     */
    public applyAlignment(unit: GameUnit): void {
        const body = unit.body as Phaser.Physics.Arcade.Body;
        if (
            !body ||
            !Number.isFinite(unit.x) ||
            !Number.isFinite(unit.y) ||
            !Number.isFinite(body.velocity.x) ||
            !Number.isFinite(body.velocity.y)
        ) {
            return;
        }

        const spatialHash = this.scene.unitSpatialHash;
        if (!spatialHash) return;

        const useScratch = typeof spatialHash.queryInto === 'function';
        const neighbors = useScratch
            ? spatialHash.queryInto<GameUnit>(unit.x, unit.y, ALIGN_RADIUS, this.alignmentNeighborsScratch)
            : (spatialHash.query(unit.x, unit.y, ALIGN_RADIUS) as GameUnit[]);
        if (neighbors.length < ALIGN_MIN_NEIGHBORS) {
            if (useScratch) this.alignmentNeighborsScratch.length = 0;
            return;
        }

        let avgVx = 0;
        let avgVy = 0;
        let count = 0;

        for (let i = 0; i < neighbors.length; i++) {
            const other = neighbors[i] as GameUnit;
            if (other === unit) continue;
            if (this.isCivilian(other)) continue;

            const dx = other.x - unit.x;
            const dy = other.y - unit.y;
            if (!Number.isFinite(dx) || !Number.isFinite(dy) || dx * dx + dy * dy > ALIGN_RADIUS_SQ) continue;

            const otherBody = other.body as Phaser.Physics.Arcade.Body;
            if (!otherBody || !Number.isFinite(otherBody.velocity.x) || !Number.isFinite(otherBody.velocity.y)) continue;

            avgVx += otherBody.velocity.x;
            avgVy += otherBody.velocity.y;
            count++;
        }

        if (useScratch) this.alignmentNeighborsScratch.length = 0;
        if (count < ALIGN_MIN_NEIGHBORS) return;

        // Strength scales with neighbor count, capped at ALIGN_STRENGTH.
        const strength = Math.min(ALIGN_STRENGTH, count * 0.03);

        body.velocity.x = Phaser.Math.Linear(body.velocity.x, avgVx / count, strength);
        body.velocity.y = Phaser.Math.Linear(body.velocity.y, avgVy / count, strength);
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    /**
     * Compute overwhelm factor (0.5–1.5) from friendly vs enemy formation counts.
     * Outnumbered fronts experience stronger backward compression and lateral wrap;
     * outnumbering fronts hold their line with reduced backward recoil.
     */
    public getOverwhelmFactor(friendlyCount: number, enemyCount: number): number {
        const safeFriendly = Number.isFinite(friendlyCount) ? Math.max(1, friendlyCount) : 1;
        const safeEnemy = Number.isFinite(enemyCount) ? Math.max(1, enemyCount) : 1;
        return Math.max(0.5, Math.min(1.5, safeEnemy / safeFriendly));
    }

    /**
     * Compute multi-front flank/pincer amplification (1.0–1.35) from the normal
     * angles of all contact lines engaging a unit. Single-front engagements
     * (< 60 deg separation) return 1.0; orthogonal flanks and full pincer
     * envelopments scale up to 1.35x compression and lateral wrap.
     */
    public getFlankPinchMultiplier(contactAnglesRad: readonly number[]): number {
        if (contactAnglesRad.length < 2) return 1.0;
        let maxSpread = 0;
        const twoPi = Math.PI * 2;
        for (let i = 0; i < contactAnglesRad.length; i++) {
            const angleA = contactAnglesRad[i];
            if (!Number.isFinite(angleA)) continue;
            for (let j = i + 1; j < contactAnglesRad.length; j++) {
                const angleB = contactAnglesRad[j];
                if (!Number.isFinite(angleB)) continue;
                const rawDiff = Math.abs(angleA - angleB) % twoPi;
                const spread = rawDiff > Math.PI ? twoPi - rawDiff : rawDiff;
                if (spread > maxSpread) maxSpread = spread;
            }
        }
        const minFlankRad = Math.PI / 3;
        if (maxSpread <= minFlankRad) return 1.0;
        const pinchProgress = Math.min(1, (maxSpread - minFlankRad) / (Math.PI - minFlankRad));
        return 1 + pinchProgress * 0.35;
    }

    /**
     * Check if a unit is civilian (villager/animal) and should be excluded from combat fluid.
     */
    private isCivilian(unit: GameUnit): boolean {
        return unit.unitType === UnitType.VILLAGER || unit.unitType === UnitType.ANIMAL;
    }

    /**
     * Get the count of active contact lines (for debugging/profiling).
     */
    public get contactLineCount(): number {
        return this.contactLines.length;
    }

    /**
     * Get the count of active pressure cells (for debugging/profiling).
     */
    public get pressureCellCount(): number {
        return this.pressureGrid.size;
    }

    // ─── Lifecycle ───────────────────────────────────────────────────────

    public destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.scene.events?.off?.('shutdown', this.handleSceneShutdown);
        this.resetFrameState();
        this.cellDataPool.length = 0;
        this.pressurePool.length = 0;
        this.formationPool.length = 0;
        this.formationsByOwner.clear();
        this.armyCentroidPool.length = 0;
        this.contactLinePool.length = 0;
        this.contactBucketArrayPool.length = 0;
        this.contactBucketsByOwner.clear();
        this.scratchContactAngles.length = 0;
        this.alignmentNeighborsScratch.length = 0;
        this.lastClashTime = 0;
    }
}
