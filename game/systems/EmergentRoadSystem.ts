import type Phaser from 'phaser';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { TERRAIN_CONFIG } from '../../constants';
import { Age, type Season, type SerializedEmergentRoads } from '../../types';
import {
  resolveDistrictPlazaPromotion,
  resolveRoadSeasonPalette,
  resolveSeasonalTrailDecay,
} from '../runtime/RoadAppearanceModel';
import {
  computeInitialUnlockedMilestones,
  evaluateRoadMilestones,
  formatDistrictPlazaMilestone,
  type RoadMilestoneId,
} from '../runtime/RoadMilestoneModel';
import { toIso, toIsoElevInto } from '../utils/iso';
import { isTerrainValid } from '../utils/terrain';
import { EMERGENT_ROAD_ATLAS_DATA_URI } from '../../assets/textures/generated/emergentRoadAtlasData';

export enum RoadTier {
  NONE = 0,
  WORN_TRAIL = 1,
  DIRT_ROAD = 2,
  PAVED_ROAD = 3,
}

export interface RoadTerrainProbe {
  getHeightAt(wx: number, wy: number): number;
  getWaterLevel(): number;
  getSlopeAt(wx: number, wy: number): { slope: number; isBuildable: boolean };
  visualSprite?: {
    x: number;
    y: number;
    displayWidth: number;
    displayHeight: number;
  } | null;
}

export interface RoadBuildingAnchor {
  readonly x: number;
  readonly y: number;
  readonly owner: number;
}

export interface EmergentRoadStats {
  readonly wornCells: number;
  readonly dirtCells: number;
  readonly pavedCells: number;
  readonly totalActiveCells: number;
  readonly rebuildCount: number;
}

export type RoadStrokePrimitive =
  | { readonly kind: 'dot'; readonly x: number; readonly y: number }
  | { readonly kind: 'line'; readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number }
  | {
    readonly kind: 'quad';
    readonly x0: number;
    readonly y0: number;
    readonly cx: number;
    readonly cy: number;
    readonly x1: number;
    readonly y1: number;
  };

export interface RoadPlazaQuad {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly x3: number;
  readonly y3: number;
}

export interface SmoothRoadGeometry {
  readonly strokes: RoadStrokePrimitive[];
  readonly plazas: RoadPlazaQuad[];
}

export const ROAD_CELL_SIZE = 48;
export const ROAD_SAMPLE_INTERVAL_MS = 500;
export const ROAD_DECAY_INTERVAL_MS = 10_000;
export const ROAD_MIN_MOVE_DIST_SQ = 64; // 8px movement required to stamp traffic
export const MAX_SERIALIZED_ROAD_CELLS = 2000;

export const ROAD_HEAT_THRESHOLDS = Object.freeze({
  WORN_TRAIL: 3.0,
  DIRT_ROAD: 10.0,
  PAVED_ROAD_TOWN: 24.0,
  PAVED_ROAD_VILLAGE: 36.0,
} as const);

export const ROAD_SPEED_MULTIPLIERS: Readonly<Record<RoadTier, number>> = Object.freeze({
  [RoadTier.NONE]: 1.0,
  [RoadTier.WORN_TRAIL]: 1.05,
  [RoadTier.DIRT_ROAD]: 1.12,
  [RoadTier.PAVED_ROAD]: 1.22,
});

/**
 * Sleek core road widths in isometric screen pixels — scaled to villager/cart proportions
 * rather than filling entire 48px world grid diamonds.
 */
export const ROAD_STROKE_WIDTHS: Readonly<Record<Exclude<RoadTier, RoadTier.NONE>, number>> = Object.freeze({
  [RoadTier.WORN_TRAIL]: 8,
  [RoadTier.DIRT_ROAD]: 14,
  [RoadTier.PAVED_ROAD]: 17,
});

const VILLAGER_TRAFFIC_HEAT = 1.2;
const UNIT_TRAFFIC_HEAT = 0.8;
const MAX_CELL_HEAT = 48.0;
const WORN_TRAIL_DECAY = 0.15;
const SEED_MAX_LINK_DIST = 420;
const SEED_MAX_LINKS = 24;

export const ROAD_LAYER_TEXTURE_KEY = '_emergent_roads_layer';
const MAX_ROAD_CANVAS_DIM = 4096;
const ROAD_PATTERN_TILE_SIZE = 48;

export function resolveRoadTierForHeat(heat: number, age: Age): RoadTier {
  if (!Number.isFinite(heat) || heat < ROAD_HEAT_THRESHOLDS.WORN_TRAIL) {
    return RoadTier.NONE;
  }
  const pavedThreshold = age === Age.VILLAGE
    ? ROAD_HEAT_THRESHOLDS.PAVED_ROAD_VILLAGE
    : ROAD_HEAT_THRESHOLDS.PAVED_ROAD_TOWN;

  if (heat >= pavedThreshold) return RoadTier.PAVED_ROAD;
  if (heat >= ROAD_HEAT_THRESHOLDS.DIRT_ROAD) return RoadTier.DIRT_ROAD;
  return RoadTier.WORN_TRAIL;
}

export function getRoadSpeedMultiplier(tier: RoadTier): number {
  if (!Object.prototype.hasOwnProperty.call(ROAD_SPEED_MULTIPLIERS, tier)) {
    return 1.0;
  }
  const value = ROAD_SPEED_MULTIPLIERS[tier];
  return typeof value === 'number' && Number.isFinite(value) ? value : 1.0;
}

/**
 * Pure smooth road geometry builder.
 * Converts discrete emergent road cells (`tier >= targetTier`) into continuous,
 * midpoint-rounded quadratic Bezier curves around corners/junctions, tapered
 * endpoint stubs, isolated ellipses, and 2x2 plaza interior quads.
 */
export function buildSmoothRoadSegments(
  tierGrid: Uint8Array,
  cols: number,
  rows: number,
  targetTier: RoadTier,
  projectCell: (gx: number, gy: number) => { x: number; y: number },
  activeCellIndices?: readonly number[],
  projectedCache?: Map<number, { x: number; y: number }>,
): SmoothRoadGeometry {
  const strokes: RoadStrokePrimitive[] = [];
  const plazas: RoadPlazaQuad[] = [];
  if (
    !Number.isFinite(targetTier)
    || targetTier <= RoadTier.NONE
    || !Number.isInteger(cols)
    || cols <= 0
    || !Number.isInteger(rows)
    || rows <= 0
  ) {
    return { strokes, plazas };
  }

  const totalCells = cols * rows;
  const hasCell = (gx: number, gy: number): boolean => {
    if (gx < 0 || gx >= cols || gy < 0 || gy >= rows) return false;
    const idx = gy * cols + gx;
    return idx < tierGrid.length && tierGrid[idx] >= targetTier;
  };

  const projected = projectedCache ?? new Map<number, { x: number; y: number }>();
  const getPoint = (gx: number, gy: number): { x: number; y: number } => {
    const idx = gy * cols + gx;
    let pt = projected.get(idx);
    if (!pt) {
      pt = projectCell(gx, gy);
      projected.set(idx, pt);
    }
    return pt;
  };
  const isFinitePoint = (pt: { x: number; y: number } | undefined): pt is { x: number; y: number } => (
    pt !== undefined && pt !== null && Number.isFinite(pt.x) && Number.isFinite(pt.y)
  );

  const neighbors: Array<{ x: number; y: number }> = [];

  const emitCell = (gx: number, gy: number): void => {
    const p = getPoint(gx, gy);
    if (!isFinitePoint(p)) return;
    neighbors.length = 0;

    const hasN = hasCell(gx, gy - 1);
    const hasE = hasCell(gx + 1, gy);
    const hasS = hasCell(gx, gy + 1);
    const hasW = hasCell(gx - 1, gy);

    const pushNeighbor = (nx: number, ny: number): void => {
      const pt = getPoint(nx, ny);
      if (isFinitePoint(pt)) neighbors.push(pt);
    };

    if (hasN) pushNeighbor(gx, gy - 1);
    if (hasE) pushNeighbor(gx + 1, gy);
    if (hasS) pushNeighbor(gx, gy + 1);
    if (hasW) pushNeighbor(gx - 1, gy);

    // Diagonal links only when neither shared cardinal cell is active (smooth diagonal paths without X-clutter)
    if (!hasN && !hasE && hasCell(gx + 1, gy - 1)) pushNeighbor(gx + 1, gy - 1);
    if (!hasS && !hasE && hasCell(gx + 1, gy + 1)) pushNeighbor(gx + 1, gy + 1);
    if (!hasS && !hasW && hasCell(gx - 1, gy + 1)) pushNeighbor(gx - 1, gy + 1);
    if (!hasN && !hasW && hasCell(gx - 1, gy - 1)) pushNeighbor(gx - 1, gy - 1);

    if (neighbors.length === 0) {
      strokes.push({ kind: 'dot', x: p.x, y: p.y });
    } else if (neighbors.length === 1) {
      const n = neighbors[0];
      strokes.push({
        kind: 'line',
        x0: (n.x + p.x) * 0.5,
        y0: (n.y + p.y) * 0.5,
        x1: p.x,
        y1: p.y,
      });
    } else {
      for (let a = 0; a < neighbors.length; a++) {
        const na = neighbors[a];
        const midAx = (na.x + p.x) * 0.5;
        const midAy = (na.y + p.y) * 0.5;
        for (let b = a + 1; b < neighbors.length; b++) {
          const nb = neighbors[b];
          strokes.push({
            kind: 'quad',
            x0: midAx,
            y0: midAy,
            cx: p.x,
            cy: p.y,
            x1: (p.x + nb.x) * 0.5,
            y1: (p.y + nb.y) * 0.5,
          });
        }
      }
    }

    // Fill interior 2x2 plazas smoothly so Town Center squares have no central gap
    if (
      targetTier >= RoadTier.DIRT_ROAD
      && hasE
      && hasS
      && hasCell(gx + 1, gy + 1)
    ) {
      const pE = getPoint(gx + 1, gy);
      const pSE = getPoint(gx + 1, gy + 1);
      const pS = getPoint(gx, gy + 1);
      if (isFinitePoint(pE) && isFinitePoint(pSE) && isFinitePoint(pS)) {
        plazas.push({
          x0: p.x,
          y0: p.y,
          x1: pE.x,
          y1: pE.y,
          x2: pSE.x,
          y2: pSE.y,
          x3: pS.x,
          y3: pS.y,
        });
      }
    }
  };

  if (activeCellIndices) {
    const maxCells = Math.min(totalCells, tierGrid.length);
    for (let i = 0; i < activeCellIndices.length; i++) {
      const idx = activeCellIndices[i];
      if (!Number.isInteger(idx) || idx < 0 || idx >= maxCells || tierGrid[idx] < targetTier) continue;
      const gy = (idx / cols) | 0;
      const gx = idx - gy * cols;
      emitCell(gx, gy);
    }
  } else {
    for (let gy = 0; gy < rows; gy++) {
      const rowOffset = gy * cols;
      for (let gx = 0; gx < cols; gx++) {
        const idx = rowOffset + gx;
        if (idx >= tierGrid.length || tierGrid[idx] < targetTier) continue;
        emitCell(gx, gy);
      }
    }
  }

  return { strokes, plazas };
}

/**
 * Living City Phase 3 — Emergent traffic heatmap & terrain-painted curved road system.
 *
 * Samples moving villagers and military units on a throttled 2 Hz cadence,
 * evolves walkable ground cells through NONE -> WORN_TRAIL -> DIRT_ROAD -> PAVED_ROAD,
 * paints smooth Bezier-curved roads onto a single terrain-aligned canvas layer
 * (rebuilt only when a cell changes tier), and exposes movement speed multipliers.
 */
export class EmergentRoadSystem {
  private readonly context: GameContext<MainScene>;
  private readonly terrain: RoadTerrainProbe;
  private readonly mapWidth: number;
  private readonly mapHeight: number;
  private readonly cols: number;
  private readonly rows: number;
  private readonly heatGrid: Float32Array;
  private readonly tierGrid: Uint8Array;
  /** Tri-state static walkability cache: 0 = unknown, 1 = blocked, 2 = walkable. */
  private readonly walkableCache: Uint8Array;
  /** Cached world-space elevated iso coordinates per cell (terrain height is static). */
  private readonly cellIsoX: Float32Array;
  private readonly cellIsoY: Float32Array;
  private readonly cellProjected: Uint8Array;
  /** Sparse list of cell indices with heat > 0 for O(active) decay, minimap iteration, and serialization. */
  private readonly activeCells: number[] = [];
  private readonly inActiveCells: Uint8Array;
  private wornCellCount = 0;
  private dirtCellCount = 0;
  private pavedCellCount = 0;
  private readonly lastActorPos = new WeakMap<object, { x: number; y: number }>();

  private lastSampleTimeMs = -ROAD_SAMPLE_INTERVAL_MS;
  private lastDecayTimeMs = 0;
  private lastRenderedSeason: Season | undefined = undefined;
  private seededFromBuildings = false;
  private dirtyVisuals = false;
  private rebuildCount = 0;
  private paintedAtlasLoaded = false;
  private atlasRequested = false;
  private destroyed = false;
  private readonly unlockedMilestones = new Set<RoadMilestoneId>();
  private readonly promotedPlazaDistrictIds = new Set<string>();
  private suppressMilestones = false;
  private pendingMilestoneCheck = false;
  private lastDirtPromotionPos: { x: number; y: number } | null = null;
  private lastPavedPromotionPos: { x: number; y: number } | null = null;

  private roadCanvasTex: Phaser.Textures.CanvasTexture | null = null;
  private roadSprite: Phaser.GameObjects.Sprite | null = null;
  private originX = 0;
  private originY = 0;
  private fullWidth = 0;
  private fullHeight = 0;
  private rasterScale = 1;
  private dirtPattern: CanvasPattern | null = null;
  private pavedPattern: CanvasPattern | null = null;
  /** Reused projection cache shared across all 3 road-tier passes during a visual rebuild. */
  private readonly rebuildProjectedCache = new Map<number, { x: number; y: number }>();
  private readonly isoScratch = { x: 0, y: 0 };

  private readonly projectCellForRebuild = (gx: number, gy: number): { x: number; y: number } => {
    const idx = gy * this.cols + gx;
    if (this.cellProjected[idx] === 0) {
      const cx = gx * ROAD_CELL_SIZE + ROAD_CELL_SIZE * 0.5;
      const cy = gy * ROAD_CELL_SIZE + ROAD_CELL_SIZE * 0.5;
      const h = this.terrain.getHeightAt(cx, cy);
      toIsoElevInto(this.isoScratch, cx, cy, isTerrainValid(h) ? h : 0);
      this.cellIsoX[idx] = this.isoScratch.x;
      this.cellIsoY[idx] = this.isoScratch.y;
      this.cellProjected[idx] = 1;
    }
    return { x: this.cellIsoX[idx] - this.originX, y: this.cellIsoY[idx] - this.originY };
  };

  private readonly handleSceneUpdate = (): void => {
    if (this.destroyed) return;
    const scene = this.context.scene as { isPaused?: boolean; gameTime?: number } | undefined;
    if (!scene || scene.isPaused) return;
    this.update(typeof scene.gameTime === 'number' ? scene.gameTime : 0);
  };

  private readonly handleSceneShutdown = (): void => {
    this.destroy();
  };

  constructor(
    context: GameContext<MainScene>,
    terrain: RoadTerrainProbe,
    mapWidth: number,
    mapHeight: number,
  ) {
    this.context = context;
    this.terrain = terrain;
    this.mapWidth = Number.isFinite(mapWidth) ? Math.max(ROAD_CELL_SIZE, mapWidth) : ROAD_CELL_SIZE;
    this.mapHeight = Number.isFinite(mapHeight) ? Math.max(ROAD_CELL_SIZE, mapHeight) : ROAD_CELL_SIZE;
    this.cols = Math.ceil(this.mapWidth / ROAD_CELL_SIZE);
    this.rows = Math.ceil(this.mapHeight / ROAD_CELL_SIZE);
    const totalCells = this.cols * this.rows;
    this.heatGrid = new Float32Array(totalCells);
    this.tierGrid = new Uint8Array(totalCells);
    this.walkableCache = new Uint8Array(totalCells);
    this.cellIsoX = new Float32Array(totalCells);
    this.cellIsoY = new Float32Array(totalCells);
    this.cellProjected = new Uint8Array(totalCells);
    this.inActiveCells = new Uint8Array(totalCells);

    const events = this.context.scene?.events;
    events?.on?.('update', this.handleSceneUpdate);
    events?.once?.('shutdown', this.handleSceneShutdown);
  }

  private getCellIndex(wx: number, wy: number): number {
    if (!Number.isFinite(wx) || !Number.isFinite(wy)) return -1;
    const gx = Math.floor(wx / ROAD_CELL_SIZE);
    const gy = Math.floor(wy / ROAD_CELL_SIZE);
    if (gx < 0 || gx >= this.cols || gy < 0 || gy >= this.rows) return -1;
    return gy * this.cols + gx;
  }

  private isWalkableCellCenter(cx: number, cy: number): boolean {
    const h = this.terrain.getHeightAt(cx, cy);
    const waterLevel = this.terrain.getWaterLevel();
    if (!isTerrainValid(h) || !Number.isFinite(waterLevel) || h < waterLevel) return false;
    return Boolean(this.terrain.getSlopeAt(cx, cy)?.isBuildable);
  }

  private isWalkableCellIndex(idx: number, cx: number, cy: number): boolean {
    const cached = this.walkableCache[idx];
    if (cached !== 0) return cached === 2;
    const walkable = this.isWalkableCellCenter(cx, cy);
    this.walkableCache[idx] = walkable ? 2 : 1;
    return walkable;
  }

  private setCellTier(idx: number, nextTier: RoadTier): void {
    const prevTier = this.tierGrid[idx] as RoadTier;
    if (prevTier === nextTier) return;
    if (prevTier === RoadTier.WORN_TRAIL) this.wornCellCount--;
    else if (prevTier === RoadTier.DIRT_ROAD) this.dirtCellCount--;
    else if (prevTier === RoadTier.PAVED_ROAD) this.pavedCellCount--;

    this.tierGrid[idx] = nextTier;
    if (nextTier === RoadTier.WORN_TRAIL) this.wornCellCount++;
    else if (nextTier === RoadTier.DIRT_ROAD) this.dirtCellCount++;
    else if (nextTier === RoadTier.PAVED_ROAD) this.pavedCellCount++;
  }

  private getCurrentAge(): Age {
    const snap = this.context.state?.getSnapshot?.();
    return snap?.currentAge ?? (this.context.scene as { currentAge?: Age } | undefined)?.currentAge ?? Age.VILLAGE;
  }

  private getCurrentSeason(): Season | undefined {
    return this.context.state?.getSnapshot?.().currentSeason;
  }

  public getRoadTierAt(wx: number, wy: number): RoadTier {
    const idx = this.getCellIndex(wx, wy);
    if (idx < 0) return RoadTier.NONE;
    return this.tierGrid[idx] as RoadTier;
  }

  public getRoadHeatAt(wx: number, wy: number): number {
    const idx = this.getCellIndex(wx, wy);
    if (idx < 0) return 0;
    return this.heatGrid[idx];
  }

  public getRoadSpeedMultiplierAt(wx: number, wy: number): number {
    return getRoadSpeedMultiplier(this.getRoadTierAt(wx, wy));
  }

  /**
   * Adds traffic heat to the cell containing `(wx, wy)` if walkable.
   * Returns true if the cell transitioned to a new RoadTier.
   */
  public recordTrafficAt(wx: number, wy: number, amount: number, ageOverride?: Age): boolean {
    if (this.destroyed || !Number.isFinite(amount) || amount <= 0) return false;
    const idx = this.getCellIndex(wx, wy);
    if (idx < 0) return false;

    // Saturated paved cells cannot gain further heat or change tier.
    if (this.heatGrid[idx] >= MAX_CELL_HEAT && this.tierGrid[idx] === RoadTier.PAVED_ROAD) {
      return false;
    }

    const gx = idx % this.cols;
    const gy = (idx - gx) / this.cols;
    const cx = gx * ROAD_CELL_SIZE + ROAD_CELL_SIZE * 0.5;
    const cy = gy * ROAD_CELL_SIZE + ROAD_CELL_SIZE * 0.5;
    if (!this.isWalkableCellIndex(idx, cx, cy)) return false;

    const nextHeat = Math.min(MAX_CELL_HEAT, this.heatGrid[idx] + amount);
    this.heatGrid[idx] = nextHeat;
    if (nextHeat > 0 && this.inActiveCells[idx] === 0) {
      this.inActiveCells[idx] = 1;
      this.activeCells.push(idx);
    }

    const age = ageOverride ?? this.getCurrentAge();
    const prevTier = this.tierGrid[idx] as RoadTier;
    const nextTier = resolveRoadTierForHeat(nextHeat, age);
    if (nextTier !== prevTier) {
      this.setCellTier(idx, nextTier);
      this.dirtyVisuals = true;
      if (nextTier > prevTier) {
        this.noteCellPromotion(cx, cy, nextTier);
      }
      return true;
    }
    return false;
  }

  /**
   * Deterministically seeds light desire-path trails between nearby completed
   * buildings of the same owner (used on first tick when loading a mature city).
   */
  public seedSettlementPaths(buildings: readonly RoadBuildingAnchor[], ageOverride?: Age): number {
    if (this.destroyed || !Array.isArray(buildings) || buildings.length < 2) return 0;
    const validBuildings = buildings.filter(
      (b): b is RoadBuildingAnchor =>
        Boolean(b)
        && Number.isFinite(b.x)
        && Number.isFinite(b.y)
        && Number.isFinite(b.owner),
    );
    if (validBuildings.length < 2) return 0;
    const age = ageOverride ?? this.getCurrentAge();
    const baseHeat = age === Age.VILLAGE
      ? ROAD_HEAT_THRESHOLDS.WORN_TRAIL + 0.6
      : ROAD_HEAT_THRESHOLDS.DIRT_ROAD + 0.6;

    // Sort deterministically by owner, x, y so seeding is order-independent.
    const sorted = validBuildings.sort((a, b) => (a.owner - b.owner) || (a.x - b.x) || (a.y - b.y));
    const maxDistSq = SEED_MAX_LINK_DIST * SEED_MAX_LINK_DIST;
    let linksSeeded = 0;
    const prevSuppress = this.suppressMilestones;
    this.suppressMilestones = true;

    try {
    for (let i = 0; i < sorted.length && linksSeeded < SEED_MAX_LINKS; i++) {
      const a = sorted[i];
      // Connect each building to up to 2 nearest same-owner neighbors with higher index (O(N) top-2, preserving (distSq, idx) tie-break)
      let best1Idx = -1;
      let best1DistSq = Infinity;
      let best2Idx = -1;
      let best2DistSq = Infinity;
      for (let j = i + 1; j < sorted.length; j++) {
        const b = sorted[j];
        if (b.owner !== a.owner) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dSq = dx * dx + dy * dy;
        if (dSq > 16 && dSq <= maxDistSq) {
          if (dSq < best1DistSq) {
            best2Idx = best1Idx;
            best2DistSq = best1DistSq;
            best1Idx = j;
            best1DistSq = dSq;
          } else if (dSq < best2DistSq) {
            best2Idx = j;
            best2DistSq = dSq;
          }
        }
      }
      for (let c = 0; c < 2 && linksSeeded < SEED_MAX_LINKS; c++) {
        const targetIdx = c === 0 ? best1Idx : best2Idx;
        if (targetIdx < 0) break;
        const b = sorted[targetIdx];
        const dist = Math.sqrt(c === 0 ? best1DistSq : best2DistSq);
        const steps = Math.max(2, Math.ceil(dist / (ROAD_CELL_SIZE * 0.75)));
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          const wx = a.x + (b.x - a.x) * t;
          const wy = a.y + (b.y - a.y) * t;
          const idx = this.getCellIndex(wx, wy);
          if (idx >= 0 && this.heatGrid[idx] < baseHeat) {
            this.recordTrafficAt(wx, wy, baseHeat - this.heatGrid[idx], age);
          }
        }
        linksSeeded++;
      }
    }
    } finally {
      this.suppressMilestones = prevSuppress;
      this.syncInitialMilestonesFromGrid();
    }

    return linksSeeded;
  }

  /**
   * Throttled update hook called from TerrainSystem / scene update.
   */
  public update(gameTimeMs: number): void {
    if (this.destroyed || !Number.isFinite(gameTimeMs)) return;
    const scene = this.context.scene;
    if ((scene as { stressTestConfig?: unknown } | undefined)?.stressTestConfig) return;

    if (this.lastSampleTimeMs >= 0 && gameTimeMs < this.lastSampleTimeMs) {
      this.lastSampleTimeMs = gameTimeMs;
      this.lastDecayTimeMs = gameTimeMs;
    }

    if (gameTimeMs - this.lastSampleTimeMs < ROAD_SAMPLE_INTERVAL_MS) {
      return;
    }
    this.lastSampleTimeMs = gameTimeMs;

    const age = this.getCurrentAge();
    const season = this.getCurrentSeason();

    if (season !== undefined && this.lastRenderedSeason !== undefined && season !== this.lastRenderedSeason) {
      this.dirtyVisuals = true;
    }

    // One-time deterministic desire-path seeding for loaded mature settlements
    if (!this.seededFromBuildings) {
      this.seededFromBuildings = true;
      const buildingsGroup = this.context.entities?.getBuildings?.()?.getChildren?.() ?? [];
      if (buildingsGroup.length >= 2) {
        const anchors: RoadBuildingAnchor[] = [];
        for (let i = 0; i < buildingsGroup.length; i++) {
          const b = buildingsGroup[i] as (Phaser.GameObjects.GameObject & { x?: number; y?: number; active?: boolean }) | undefined;
          if (!b || !b.active || typeof b.x !== 'number' || typeof b.y !== 'number' || !Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;
          const owner = (b.getData?.('owner') as number | undefined) ?? 0;
          anchors.push({ x: b.x, y: b.y, owner });
        }
        if (anchors.length >= 2) {
          this.seedSettlementPaths(anchors, age);
        }
      }
    }

    // 1. Sample moving villagers
    const villagers = this.context.systems?.getVillagerSystem?.()?.getAllVillagers?.() ?? [];
    for (let i = 0; i < villagers.length; i++) {
      const v = villagers[i] as { x?: number; y?: number; hp?: number } | undefined;
      if (!v || typeof v.x !== 'number' || typeof v.y !== 'number' || !Number.isFinite(v.x) || !Number.isFinite(v.y)) continue;
      if (typeof v.hp === 'number' && (!Number.isFinite(v.hp) || v.hp <= 0)) continue;
      this.sampleActor(v, v.x, v.y, VILLAGER_TRAFFIC_HEAT, age);
    }

    // 2. Sample moving military units
    const units = this.context.entities?.getUnits?.()?.getChildren?.() ?? [];
    for (let i = 0; i < units.length; i++) {
      const u = units[i] as (Phaser.GameObjects.GameObject & { x?: number; y?: number; active?: boolean }) | undefined;
      if (!u || !u.active || typeof u.x !== 'number' || typeof u.y !== 'number' || !Number.isFinite(u.x) || !Number.isFinite(u.y)) continue;
      this.sampleActor(u, u.x, u.y, UNIT_TRAFFIC_HEAT, age);
    }

    // 3. Periodic decay for lightly trodden trails + age-tier & thriving-district plaza promotion
    if (gameTimeMs - this.lastDecayTimeMs >= ROAD_DECAY_INTERVAL_MS) {
      this.lastDecayTimeMs = gameTimeMs;
      this.runDecayAndAgeRefresh(age, season);
    }

    // 4. Emit any newly unlocked road network milestones (at most once per milestone)
    this.flushRoadMilestones();

    // 5. Repaint terrain-aligned road canvas only when at least one cell changed tier or season shifted
    if (this.dirtyVisuals) {
      this.rebuildVisualLayers(season);
      this.dirtyVisuals = false;
    }
  }

  private sampleActor(actor: object, x: number, y: number, heatAmount: number, age: Age): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const prev = this.lastActorPos.get(actor);
    if (!prev) {
      this.lastActorPos.set(actor, { x, y });
      return;
    }
    const dx = x - prev.x;
    const dy = y - prev.y;
    if (dx * dx + dy * dy < ROAD_MIN_MOVE_DIST_SQ) {
      return;
    }
    prev.x = x;
    prev.y = y;
    this.recordTrafficAt(x, y, heatAmount, age);
  }

  /**
   * Gently decays lightly worn trails so abandoned footpaths fade back to grass,
   * while established dirt and paved roads persist permanently.
   * Also upgrades qualifying high-heat dirt roads to paved cobblestones once Town Age is reached.
   */
  public runDecayAndAgeRefresh(ageOverride?: Age, seasonOverride?: Season): void {
    if (this.destroyed) return;
    const age = ageOverride ?? this.getCurrentAge();
    const season = seasonOverride ?? this.getCurrentSeason();
    const rawDecay = resolveSeasonalTrailDecay(season, WORN_TRAIL_DECAY);
    const trailDecay = Number.isFinite(rawDecay) && rawDecay > 0 ? rawDecay : 0;
    for (let k = this.activeCells.length - 1; k >= 0; k--) {
      const idx = this.activeCells[k];
      const heat = this.heatGrid[idx];
      if (heat <= 0) {
        const lastIdx = this.activeCells.length - 1;
        if (k !== lastIdx) this.activeCells[k] = this.activeCells[lastIdx];
        this.activeCells.pop();
        this.inActiveCells[idx] = 0;
        continue;
      }

      const prevTier = this.tierGrid[idx] as RoadTier;
      let nextHeat = heat;
      if (prevTier <= RoadTier.WORN_TRAIL) {
        nextHeat = Math.max(0, heat - trailDecay);
        this.heatGrid[idx] = nextHeat;
      }

      const nextTier = resolveRoadTierForHeat(nextHeat, age);
      if (nextTier !== prevTier) {
        this.setCellTier(idx, nextTier);
        this.dirtyVisuals = true;
        if (nextTier > prevTier) {
          const gx = idx % this.cols;
          const gy = (idx - gx) / this.cols;
          this.noteCellPromotion(
            gx * ROAD_CELL_SIZE + ROAD_CELL_SIZE * 0.5,
            gy * ROAD_CELL_SIZE + ROAD_CELL_SIZE * 0.5,
            nextTier,
          );
        }
      }

      if (nextHeat <= 0 && nextTier === RoadTier.NONE) {
        const lastIdx = this.activeCells.length - 1;
        if (k !== lastIdx) this.activeCells[k] = this.activeCells[lastIdx];
        this.activeCells.pop();
        this.inActiveCells[idx] = 0;
      }
    }

    this.applyThrivingDistrictPlazaPaving(age);
    this.flushRoadMilestones();
  }

  private applyThrivingDistrictPlazaPaving(age: Age): void {
    const districts = this.context.systems?.getEmergentDistrictSystem?.()?.getDistricts?.();
    if (!districts || districts.length === 0) return;

    const plazaHeatCap = ROAD_HEAT_THRESHOLDS.PAVED_ROAD_TOWN + 1;
    const promoteCell = (wx: number, wy: number, heatGain: number): void => {
      const idx = this.getCellIndex(wx, wy);
      if (idx < 0) return;
      const currentHeat = this.heatGrid[idx];
      if (currentHeat >= plazaHeatCap) return;
      const delta = Math.min(heatGain, plazaHeatCap - currentHeat);
      if (delta > 0) {
        this.recordTrafficAt(wx, wy, delta, age);
      }
    };

    for (let i = 0; i < districts.length; i++) {
      const district = districts[i];
      if (!district || !district.centroid || !Number.isFinite(district.centroid.x) || !Number.isFinite(district.centroid.y)) continue;
      const promo = resolveDistrictPlazaPromotion(district.archetype, district.status, age);
      if (promo.heatPerCycle <= 0) continue;

      const cx = district.centroid.x;
      const cy = district.centroid.y;
      const centerIdx = this.getCellIndex(cx, cy);
      const prevCenterTier = centerIdx >= 0 ? (this.tierGrid[centerIdx] as RoadTier) : RoadTier.NONE;
      promoteCell(cx, cy, promo.heatPerCycle);

      if (promo.includeCardinalNeighbors) {
        promoteCell(cx + ROAD_CELL_SIZE, cy, promo.heatPerCycle);
        promoteCell(cx - ROAD_CELL_SIZE, cy, promo.heatPerCycle);
        promoteCell(cx, cy + ROAD_CELL_SIZE, promo.heatPerCycle);
        promoteCell(cx, cy - ROAD_CELL_SIZE, promo.heatPerCycle);
      }

      const districtId = typeof district.id === 'string' ? district.id : '';
      if (
        centerIdx >= 0
        && districtId.length > 0
        && prevCenterTier < RoadTier.PAVED_ROAD
        && (this.tierGrid[centerIdx] as RoadTier) === RoadTier.PAVED_ROAD
        && !this.promotedPlazaDistrictIds.has(districtId)
      ) {
        this.promotedPlazaDistrictIds.add(districtId);
        if (!this.suppressMilestones) {
          const plazaNotice = formatDistrictPlazaMilestone(
            (district as { name?: string }).name,
          );
          this.emitRoadFeedback(
            plazaNotice.message,
            plazaNotice.floatingText,
            plazaNotice.floatingColor,
            plazaNotice.severity,
            plazaNotice.playBell,
            { x: cx, y: cy },
          );
        }
      }
    }
  }

  public serializeState(): SerializedEmergentRoads {
    const cells: [number, number][] = [];
    for (let k = 0; k < this.activeCells.length; k++) {
      const idx = this.activeCells[k];
      const heat = this.heatGrid[idx];
      if (heat < ROAD_HEAT_THRESHOLDS.WORN_TRAIL) continue;
      cells.push([idx, Math.round(heat * 100) / 100]);
    }
    if (cells.length > MAX_SERIALIZED_ROAD_CELLS) {
      cells.sort((a, b) => (b[1] - a[1]) || (a[0] - b[0]));
      cells.length = MAX_SERIALIZED_ROAD_CELLS;
    } else if (cells.length > 1) {
      cells.sort((a, b) => a[0] - b[0]);
    }
    return {
      cellSize: ROAD_CELL_SIZE,
      cols: this.cols,
      rows: this.rows,
      cells,
    };
  }

  /**
   * Restores sparse road traffic heat from a save snapshot.
   * Returns true when saved road cells were applied (suppressing one-time desire-path
   * seeding so earned paved/dirt corridors are preserved verbatim), or false for legacy
   * saves so normal desire-path seeding can run.
   */
  public restoreState(state: SerializedEmergentRoads | undefined, ageOverride?: Age): boolean {
    if (this.destroyed) return false;
    this.heatGrid.fill(0);
    this.tierGrid.fill(RoadTier.NONE);
    this.activeCells.length = 0;
    this.inActiveCells.fill(0);
    this.wornCellCount = 0;
    this.dirtCellCount = 0;
    this.pavedCellCount = 0;
    this.lastSampleTimeMs = -ROAD_SAMPLE_INTERVAL_MS;
    this.lastDecayTimeMs = 0;
    this.dirtyVisuals = false;
    this.unlockedMilestones.clear();
    this.promotedPlazaDistrictIds.clear();
    this.pendingMilestoneCheck = false;
    this.lastDirtPromotionPos = null;
    this.lastPavedPromotionPos = null;

    const validShape = Boolean(
      state
      && state.cellSize === ROAD_CELL_SIZE
      && state.cols === this.cols
      && state.rows === this.rows
      && Array.isArray(state.cells)
      && state.cells.length > 0,
    );

    if (!validShape || !state) {
      this.seededFromBuildings = false;
      this.rebuildVisualLayers();
      return false;
    }

    const age = ageOverride ?? this.getCurrentAge();
    const limit = Math.min(state.cells.length, MAX_SERIALIZED_ROAD_CELLS);
    let restoredAny = false;

    for (let i = 0; i < limit; i++) {
      const entry = state.cells[i];
      if (!Array.isArray(entry) || entry.length < 2) continue;
      const idx = entry[0];
      const rawHeat = entry[1];
      if (!Number.isInteger(idx) || idx < 0 || idx >= this.heatGrid.length) continue;
      if (typeof rawHeat !== 'number' || !Number.isFinite(rawHeat) || rawHeat <= 0) continue;

      const gx = idx % this.cols;
      const gy = (idx - gx) / this.cols;
      const cx = gx * ROAD_CELL_SIZE + ROAD_CELL_SIZE * 0.5;
      const cy = gy * ROAD_CELL_SIZE + ROAD_CELL_SIZE * 0.5;
      if (!this.isWalkableCellIndex(idx, cx, cy)) continue;

      const heat = Math.min(MAX_CELL_HEAT, rawHeat);
      this.heatGrid[idx] = heat;
      if (this.inActiveCells[idx] === 0) {
        this.inActiveCells[idx] = 1;
        this.activeCells.push(idx);
      }
      this.setCellTier(idx, resolveRoadTierForHeat(heat, age));
      restoredAny = true;
    }

    this.seededFromBuildings = restoredAny;
    this.syncInitialMilestonesFromGrid();
    this.rebuildVisualLayers();
    return restoredAny;
  }

  public getStats(): EmergentRoadStats {
    return {
      wornCells: this.wornCellCount,
      dirtCells: this.dirtCellCount,
      pavedCells: this.pavedCellCount,
      totalActiveCells: this.wornCellCount + this.dirtCellCount + this.pavedCellCount,
      rebuildCount: this.rebuildCount,
    };
  }

  public getUnlockedRoadMilestones(): readonly RoadMilestoneId[] {
    return [...this.unlockedMilestones];
  }

  private noteCellPromotion(cx: number, cy: number, nextTier: RoadTier): void {
    if (this.suppressMilestones) return;
    if (nextTier === RoadTier.DIRT_ROAD) {
      if (this.lastDirtPromotionPos) {
        this.lastDirtPromotionPos.x = cx;
        this.lastDirtPromotionPos.y = cy;
      } else {
        this.lastDirtPromotionPos = { x: cx, y: cy };
      }
      this.pendingMilestoneCheck = true;
    } else if (nextTier === RoadTier.PAVED_ROAD) {
      if (this.lastPavedPromotionPos) {
        this.lastPavedPromotionPos.x = cx;
        this.lastPavedPromotionPos.y = cy;
      } else {
        this.lastPavedPromotionPos = { x: cx, y: cy };
      }
      this.pendingMilestoneCheck = true;
    }
  }

  private syncInitialMilestonesFromGrid(): void {
    const seeded = computeInitialUnlockedMilestones(this.getStats());
    for (const id of seeded) {
      this.unlockedMilestones.add(id);
    }
    const districts = this.context.systems?.getEmergentDistrictSystem?.()?.getDistricts?.();
    if (districts && districts.length > 0) {
      for (let i = 0; i < districts.length; i++) {
        const d = districts[i];
        if (!d || !d.centroid || !Number.isFinite(d.centroid.x) || !Number.isFinite(d.centroid.y)) continue;
        const idx = this.getCellIndex(d.centroid.x, d.centroid.y);
        if (idx >= 0 && (this.tierGrid[idx] as RoadTier) === RoadTier.PAVED_ROAD) {
          this.promotedPlazaDistrictIds.add(d.id);
        }
      }
    }
    this.pendingMilestoneCheck = false;
  }

  private flushRoadMilestones(): void {
    if (!this.pendingMilestoneCheck || this.suppressMilestones) return;
    this.pendingMilestoneCheck = false;

    const newlyUnlocked = evaluateRoadMilestones(this.getStats(), this.unlockedMilestones);
    if (newlyUnlocked.length === 0) return;

    for (let i = 0; i < newlyUnlocked.length; i++) {
      const milestone = newlyUnlocked[i];
      this.unlockedMilestones.add(milestone.id);
      const location = milestone.prefersPavedAnchor
        ? (this.lastPavedPromotionPos ?? this.lastDirtPromotionPos ?? undefined)
        : (this.lastDirtPromotionPos ?? this.lastPavedPromotionPos ?? undefined);

      this.emitRoadFeedback(
        milestone.message,
        milestone.floatingText,
        milestone.floatingColor,
        milestone.severity,
        milestone.playBell,
        location,
      );
    }
  }

  private emitRoadFeedback(
    message: string,
    floatingText: string,
    floatingColor: string,
    severity: 'info' | 'success',
    playBell: boolean,
    location?: { x: number; y: number },
  ): void {
    const feedback = this.context.systems?.getFeedbackSystem?.()
      ?? (this.context.scene as {
        feedbackSystem?: {
          addNotification?: (
            text: string,
            severity?: 'info' | 'warning' | 'danger' | 'success',
            duration?: number,
            personality?: string,
            senderName?: string,
            location?: { x: number; y: number },
          ) => void;
          showFloatingText?: (x: number, y: number, text: string, color?: string) => void;
        };
      } | undefined)?.feedbackSystem;

    const notificationLocation = location ? { x: location.x, y: location.y } : undefined;
    feedback?.addNotification?.(message, severity, 4800, undefined, undefined, notificationLocation);
    if (location) {
      feedback?.showFloatingText?.(location.x, location.y - 36, floatingText, floatingColor);
    }

    if (playBell && location) {
      const sound = (this.context.scene as {
        soundSystem?: {
          playCivicBell?: (x: number, y: number, mode: 'dawn' | 'dusk' | 'alarm') => void;
        };
      } | undefined)?.soundSystem;
      sound?.playCivicBell?.(location.x, location.y, 'dawn');
    }
  }

  /**
   * Zero-allocation iteration over active road cells (world cell centers + tier).
   * Used by the throttled minimap overlay to batch-draw emergent street arteries.
   */
  public forEachActiveRoadCell(
    visitor: (wx: number, wy: number, tier: RoadTier) => void,
    minTier: RoadTier = RoadTier.WORN_TRAIL,
  ): void {
    const threshold = Number.isFinite(minTier) ? minTier : RoadTier.WORN_TRAIL;
    const halfCell = ROAD_CELL_SIZE * 0.5;
    if (threshold <= RoadTier.NONE) {
      for (let i = 0; i < this.tierGrid.length; i++) {
        const tier = this.tierGrid[i] as RoadTier;
        const gx = i % this.cols;
        const gy = (i - gx) / this.cols;
        visitor(gx * ROAD_CELL_SIZE + halfCell, gy * ROAD_CELL_SIZE + halfCell, tier);
      }
      return;
    }
    for (let k = 0; k < this.activeCells.length; k++) {
      const idx = this.activeCells[k];
      const tier = this.tierGrid[idx] as RoadTier;
      if (tier < threshold) continue;
      const gx = idx % this.cols;
      const gy = (idx - gx) / this.cols;
      visitor(gx * ROAD_CELL_SIZE + halfCell, gy * ROAD_CELL_SIZE + halfCell, tier);
    }
  }

  private computeLayerBounds(): { originX: number; originY: number; fullWidth: number; fullHeight: number } {
    const vs = this.terrain.visualSprite;
    if (
      vs
      && Number.isFinite(vs.x)
      && Number.isFinite(vs.y)
      && Number.isFinite(vs.displayWidth)
      && Number.isFinite(vs.displayHeight)
      && vs.displayWidth > 0
      && vs.displayHeight > 0
    ) {
      return {
        originX: vs.x,
        originY: vs.y,
        fullWidth: vs.displayWidth,
        fullHeight: vs.displayHeight,
      };
    }

    const corners = [
      toIso(0, 0),
      toIso(this.mapWidth, 0),
      toIso(this.mapWidth, this.mapHeight),
      toIso(0, this.mapHeight),
    ];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of corners) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const rawWaterLevel = this.terrain.getWaterLevel();
    const waterLevel = Number.isFinite(rawWaterLevel) ? rawWaterLevel : 0;
    const maxLift = Math.max(0, 1 - waterLevel) * TERRAIN_CONFIG.HEIGHT_LIFT;
    minY -= maxLift;
    return {
      originX: minX - 1,
      originY: minY - 1,
      fullWidth: Math.ceil(maxX - minX) + 2,
      fullHeight: Math.ceil(maxY - minY) + 2,
    };
  }

  private createProceduralRoadPattern(
    ctx: CanvasRenderingContext2D,
    tier: RoadTier.DIRT_ROAD | RoadTier.PAVED_ROAD,
  ): CanvasPattern | null {
    if (typeof document === 'undefined' || typeof ctx.createPattern !== 'function') return null;
    const tile = document.createElement('canvas');
    tile.width = ROAD_PATTERN_TILE_SIZE;
    tile.height = ROAD_PATTERN_TILE_SIZE;
    const tctx = tile.getContext('2d');
    if (!tctx) return null;

    if (tier === RoadTier.DIRT_ROAD) {
      tctx.fillStyle = 'rgba(154, 122, 80, 0.86)';
      tctx.fillRect(0, 0, ROAD_PATTERN_TILE_SIZE, ROAD_PATTERN_TILE_SIZE);
      tctx.fillStyle = 'rgba(122, 94, 58, 0.34)';
      const pebbles = [
        [6, 8, 3, 2], [22, 14, 2, 2], [36, 6, 3, 2], [14, 28, 3, 2],
        [30, 32, 2, 2], [41, 22, 3, 2], [8, 40, 2, 2], [26, 42, 3, 2],
      ];
      for (const [px, py, pw, ph] of pebbles) {
        tctx.fillRect(px, py, pw, ph);
      }
      tctx.fillStyle = 'rgba(182, 150, 104, 0.28)';
      tctx.fillRect(10, 18, 4, 2);
      tctx.fillRect(32, 12, 4, 2);
      tctx.fillRect(20, 36, 4, 2);
    } else {
      // Fine-scale miniature Roman cobblestones (sharp 8x5 staggered pavers)
      tctx.fillStyle = 'rgba(94, 88, 78, 0.94)';
      tctx.fillRect(0, 0, ROAD_PATTERN_TILE_SIZE, ROAD_PATTERN_TILE_SIZE);
      const rowH = 6;
      const stoneW = 8;
      for (let row = 0; row < ROAD_PATTERN_TILE_SIZE / rowH; row++) {
        const y = row * rowH;
        const xOffset = (row % 2) * (stoneW * 0.5);
        for (let col = -1; col <= ROAD_PATTERN_TILE_SIZE / stoneW; col++) {
          const x = col * stoneW + xOffset;
          const shade = ((row * 13 + col * 29) & 7) * 3;
          tctx.fillStyle = `rgb(${150 + shade}, ${144 + shade}, ${132 + shade})`;
          tctx.fillRect(x + 1, y + 1, stoneW - 2, rowH - 2);
          tctx.fillStyle = 'rgba(218, 212, 198, 0.32)';
          tctx.fillRect(x + 1, y + 1, stoneW - 3, 1);
        }
      }
    }

    return ctx.createPattern(tile, 'repeat');
  }

  private ensureRoadCanvas(): boolean {
    if (this.destroyed) return false;
    const scene = this.context.scene;
    if (!scene?.textures || typeof scene.textures.createCanvas !== 'function') return false;
    if (!scene.add || typeof scene.add.sprite !== 'function') return false;

    const bounds = this.computeLayerBounds();
    const needsRecreate = !this.roadCanvasTex
      || !this.roadSprite
      || Math.abs(bounds.originX - this.originX) > 2
      || Math.abs(bounds.originY - this.originY) > 2
      || Math.abs(bounds.fullWidth - this.fullWidth) > 2
      || Math.abs(bounds.fullHeight - this.fullHeight) > 2;

    if (needsRecreate) {
      if (this.roadSprite) {
        this.roadSprite.destroy();
        this.roadSprite = null;
      }
      if (typeof scene.textures.exists === 'function' && scene.textures.exists(ROAD_LAYER_TEXTURE_KEY)) {
        scene.textures.remove?.(ROAD_LAYER_TEXTURE_KEY);
      }

      this.originX = bounds.originX;
      this.originY = bounds.originY;
      this.fullWidth = bounds.fullWidth;
      this.fullHeight = bounds.fullHeight;
      this.rasterScale = Math.min(1, MAX_ROAD_CANVAS_DIM / Math.max(1, this.fullWidth, this.fullHeight));

      const canvasW = Math.max(1, Math.ceil(this.fullWidth * this.rasterScale));
      const canvasH = Math.max(1, Math.ceil(this.fullHeight * this.rasterScale));

      const canvasTex = scene.textures.createCanvas(ROAD_LAYER_TEXTURE_KEY, canvasW, canvasH);
      if (!canvasTex) return false;
      this.roadCanvasTex = canvasTex;

      const ctx = canvasTex.context ?? canvasTex.getContext?.();
      if (ctx) {
        if (!this.dirtPattern) {
          this.dirtPattern = this.createProceduralRoadPattern(ctx, RoadTier.DIRT_ROAD);
        }
        if (!this.pavedPattern) {
          this.pavedPattern = this.createProceduralRoadPattern(ctx, RoadTier.PAVED_ROAD);
        }
      }

      const sprite = scene.add.sprite(this.originX, this.originY, ROAD_LAYER_TEXTURE_KEY);
      sprite.setOrigin?.(0, 0);
      sprite.setDisplaySize?.(this.fullWidth, this.fullHeight);
      sprite.setDepth?.(-9998.5);
      scene.worldLayer?.add?.(sprite);
      this.roadSprite = sprite;
    }

    if (!this.atlasRequested) {
      this.atlasRequested = true;
      this.loadPaintedRoadAtlasAsync();
    }

    return Boolean(this.roadCanvasTex);
  }

  /**
   * Builds fine-scaled repeating surface patterns from the opaque center of the painted
   * classical Roman road atlas and repaints the terrain-aligned road layer.
   */
  public applyPaintedRoadAtlas(source: CanvasImageSource & { width: number; height: number }): boolean {
    if (this.destroyed || !source || !Number.isFinite(source.width) || !Number.isFinite(source.height) || source.width <= 0 || source.height <= 0) return false;
    const ctx = this.roadCanvasTex?.context ?? this.roadCanvasTex?.getContext?.();
    if (!ctx || typeof document === 'undefined' || typeof ctx.createPattern !== 'function') {
      return false;
    }

    const frameW = source.width / 3;
    const frameH = source.height;
    // Crop the opaque interior diamond core (avoiding feathered alpha edges) for seamless tiling
    const cropW = Math.max(16, Math.round(frameW * 0.42));
    const cropH = Math.max(16, Math.round(frameH * 0.42));
    const cropOffsetX = Math.round((frameW - cropW) * 0.5);
    const cropOffsetY = Math.round((frameH - cropH) * 0.5);

    const buildPatternFromFrame = (frameIndex: number): CanvasPattern | null => {
      const tile = document.createElement('canvas');
      tile.width = ROAD_PATTERN_TILE_SIZE;
      tile.height = ROAD_PATTERN_TILE_SIZE;
      const tctx = tile.getContext('2d');
      if (!tctx || typeof tctx.drawImage !== 'function') return null;
      tctx.imageSmoothingEnabled = true;
      tctx.imageSmoothingQuality = 'high';
      tctx.drawImage(
        source,
        frameIndex * frameW + cropOffsetX,
        cropOffsetY,
        cropW,
        cropH,
        0,
        0,
        ROAD_PATTERN_TILE_SIZE,
        ROAD_PATTERN_TILE_SIZE,
      );
      return ctx.createPattern(tile, 'repeat');
    };

    const nextDirt = buildPatternFromFrame(1);
    const nextPaved = buildPatternFromFrame(2);
    if (!nextDirt && !nextPaved) return false;

    if (nextDirt) this.dirtPattern = nextDirt;
    if (nextPaved) this.pavedPattern = nextPaved;
    this.paintedAtlasLoaded = true;
    this.rebuildVisualLayers();
    return true;
  }

  private loadPaintedRoadAtlasAsync(): void {
    if (
      this.paintedAtlasLoaded
      || this.destroyed
      || typeof Image === 'undefined'
      || typeof EMERGENT_ROAD_ATLAS_DATA_URI !== 'string'
      || !EMERGENT_ROAD_ATLAS_DATA_URI
    ) {
      return;
    }
    const img = new Image();
    img.onload = () => {
      if (this.destroyed) return;
      this.applyPaintedRoadAtlas(img);
    };
    img.src = EMERGENT_ROAD_ATLAS_DATA_URI;
  }

  private strokePrimitives(
    ctx: CanvasRenderingContext2D,
    strokes: readonly RoadStrokePrimitive[],
    lineWidth: number,
    style: string | CanvasPattern,
  ): void {
    if (strokes.length === 0) return;
    ctx.strokeStyle = style;
    ctx.fillStyle = style;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    let hasPath = false;
    ctx.beginPath();
    for (let i = 0; i < strokes.length; i++) {
      const seg = strokes[i];
      if (seg.kind === 'line') {
        ctx.moveTo(seg.x0, seg.y0);
        ctx.lineTo(seg.x1, seg.y1);
        hasPath = true;
      } else if (seg.kind === 'quad') {
        ctx.moveTo(seg.x0, seg.y0);
        ctx.quadraticCurveTo(seg.cx, seg.cy, seg.x1, seg.y1);
        hasPath = true;
      }
    }
    if (hasPath) {
      ctx.stroke();
    }

    const dotRx = lineWidth * 0.56;
    const dotRy = lineWidth * 0.34;
    for (let i = 0; i < strokes.length; i++) {
      const seg = strokes[i];
      if (seg.kind !== 'dot') continue;
      ctx.beginPath();
      if (typeof ctx.ellipse === 'function') {
        ctx.ellipse(seg.x, seg.y, dotRx, dotRy, 0, 0, Math.PI * 2);
      } else {
        ctx.arc?.(seg.x, seg.y, dotRy, 0, Math.PI * 2);
      }
      ctx.fill();
    }
  }

  private fillPlazas(
    ctx: CanvasRenderingContext2D,
    plazas: readonly RoadPlazaQuad[],
    style: string | CanvasPattern,
  ): void {
    if (plazas.length === 0) return;
    ctx.fillStyle = style;
    ctx.beginPath();
    for (let i = 0; i < plazas.length; i++) {
      const q = plazas[i];
      ctx.moveTo(q.x0, q.y0);
      ctx.lineTo(q.x1, q.y1);
      ctx.lineTo(q.x2, q.y2);
      ctx.lineTo(q.x3, q.y3);
      ctx.closePath();
    }
    ctx.fill();
  }

  public rebuildVisualLayers(seasonOverride?: Season): void {
    if (this.destroyed) return;
    const season = seasonOverride ?? this.getCurrentSeason();
    this.lastRenderedSeason = season;
    this.rebuildCount++;
    if (!this.ensureRoadCanvas() || !this.roadCanvasTex) return;

    const ctx = this.roadCanvasTex.context ?? this.roadCanvasTex.getContext?.();
    if (!ctx) return;

    const palette = resolveRoadSeasonPalette(season);
    const canvasW = Math.max(1, Math.ceil(this.fullWidth * this.rasterScale));
    const canvasH = Math.max(1, Math.ceil(this.fullHeight * this.rasterScale));
    ctx.clearRect(0, 0, canvasW, canvasH);

    const totalActiveCells = this.wornCellCount + this.dirtCellCount + this.pavedCellCount;
    if (totalActiveCells === 0) {
      this.roadCanvasTex.refresh?.();
      return;
    }

    this.rebuildProjectedCache.clear();

    ctx.save();
    ctx.scale?.(this.rasterScale, this.rasterScale);

    // 1. Worn footpath trails (slender grass-blended desire paths)
    const worn = buildSmoothRoadSegments(
      this.tierGrid,
      this.cols,
      this.rows,
      RoadTier.WORN_TRAIL,
      this.projectCellForRebuild,
      this.activeCells,
      this.rebuildProjectedCache,
    );
    if (worn.strokes.length > 0) {
      this.strokePrimitives(ctx, worn.strokes, ROAD_STROKE_WIDTHS[RoadTier.WORN_TRAIL] + 6, palette.wornVerge);
      this.strokePrimitives(ctx, worn.strokes, ROAD_STROKE_WIDTHS[RoadTier.WORN_TRAIL], palette.wornCore);
    }

    // 2. Dirt roads (sleek compacted earth with seasonal verge & cart-track highlight)
    if (this.dirtCellCount + this.pavedCellCount > 0) {
      const dirt = buildSmoothRoadSegments(
        this.tierGrid,
        this.cols,
        this.rows,
        RoadTier.DIRT_ROAD,
        this.projectCellForRebuild,
        this.activeCells,
        this.rebuildProjectedCache,
      );
      if (dirt.strokes.length > 0 || dirt.plazas.length > 0) {
        const dirtFill: string | CanvasPattern = this.dirtPattern ?? palette.dirtFallback;
        this.strokePrimitives(ctx, dirt.strokes, ROAD_STROKE_WIDTHS[RoadTier.DIRT_ROAD] + 8, palette.dirtVerge);
        this.fillPlazas(ctx, dirt.plazas, dirtFill);
        this.strokePrimitives(ctx, dirt.strokes, ROAD_STROKE_WIDTHS[RoadTier.DIRT_ROAD], dirtFill);
        this.strokePrimitives(ctx, dirt.strokes, 5, palette.dirtTrackHighlight);
      }
    }

    // 3. Paved Roman cobblestone roads (crisp curb + flagstones + optional seasonal frost/rain glaze)
    if (this.pavedCellCount > 0) {
      const paved = buildSmoothRoadSegments(
        this.tierGrid,
        this.cols,
        this.rows,
        RoadTier.PAVED_ROAD,
        this.projectCellForRebuild,
        this.activeCells,
        this.rebuildProjectedCache,
      );
      if (paved.strokes.length > 0 || paved.plazas.length > 0) {
        const pavedFill: string | CanvasPattern = this.pavedPattern ?? palette.pavedFallback;
        this.strokePrimitives(ctx, paved.strokes, ROAD_STROKE_WIDTHS[RoadTier.PAVED_ROAD] + 10, palette.pavedVerge);
        this.strokePrimitives(ctx, paved.strokes, ROAD_STROKE_WIDTHS[RoadTier.PAVED_ROAD] + 4, palette.pavedCurb);
        this.fillPlazas(ctx, paved.plazas, pavedFill);
        this.strokePrimitives(ctx, paved.strokes, ROAD_STROKE_WIDTHS[RoadTier.PAVED_ROAD], pavedFill);
        if (palette.pavedWeatherGlaze) {
          this.fillPlazas(ctx, paved.plazas, palette.pavedWeatherGlaze);
          this.strokePrimitives(ctx, paved.strokes, ROAD_STROKE_WIDTHS[RoadTier.PAVED_ROAD], palette.pavedWeatherGlaze);
        }
      }
    }

    ctx.restore();
    this.rebuildProjectedCache.clear();
    this.roadCanvasTex.refresh?.();
  }

  public destroy(): void {
    this.destroyed = true;
    const events = this.context.scene?.events;
    events?.off?.('update', this.handleSceneUpdate);
    events?.off?.('shutdown', this.handleSceneShutdown);
    this.roadSprite?.destroy();
    this.roadSprite = null;
    const textures = this.context.scene?.textures;
    if (textures && typeof textures.exists === 'function' && textures.exists(ROAD_LAYER_TEXTURE_KEY)) {
      textures.remove?.(ROAD_LAYER_TEXTURE_KEY);
    }
    this.roadCanvasTex = null;
    this.dirtPattern = null;
    this.pavedPattern = null;
    this.activeCells.length = 0;
    this.inActiveCells.fill(0);
    this.dirtyVisuals = false;
    this.pendingMilestoneCheck = false;
    this.rebuildProjectedCache.clear();
    this.unlockedMilestones.clear();
    this.promotedPlazaDistrictIds.clear();
    this.lastDirtPromotionPos = null;
    this.lastPavedPromotionPos = null;
  }
}
