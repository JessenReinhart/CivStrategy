import type Phaser from 'phaser';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { Age, type SerializedEmergentRoads } from '../../types';
import { toIsoElev } from '../utils/iso';
import { isTerrainValid } from '../utils/terrain';
import {
  EMERGENT_ROAD_ATLAS_DATA_URI,
  EMERGENT_ROAD_ATLAS_META,
} from '../../assets/textures/generated/emergentRoadAtlasData';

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

export const ROAD_CELL_SIZE = 48;
export const ROAD_SAMPLE_INTERVAL_MS = 500;
export const ROAD_DECAY_INTERVAL_MS = 10_000;
export const ROAD_MIN_MOVE_DIST_SQ = 64; // 8px movement required to stamp traffic
export const MAX_SERIALIZED_ROAD_CELLS = 2000;

export const ROAD_HEAT_THRESHOLDS = {
  WORN_TRAIL: 3.0,
  DIRT_ROAD: 10.0,
  PAVED_ROAD_TOWN: 24.0,
  PAVED_ROAD_VILLAGE: 36.0,
} as const;

export const ROAD_SPEED_MULTIPLIERS: Record<RoadTier, number> = {
  [RoadTier.NONE]: 1.0,
  [RoadTier.WORN_TRAIL]: 1.05,
  [RoadTier.DIRT_ROAD]: 1.12,
  [RoadTier.PAVED_ROAD]: 1.22,
};

const VILLAGER_TRAFFIC_HEAT = 1.2;
const UNIT_TRAFFIC_HEAT = 0.8;
const MAX_CELL_HEAT = 48.0;
const WORN_TRAIL_DECAY = 0.15;
const MAX_RENDERED_ROAD_TILES = 1600;
const SEED_MAX_LINK_DIST = 420;
const SEED_MAX_LINKS = 24;

// Slightly oversized relative to 48px iso cell (96x48) so adjacent diamonds and plazas feather seamlessly
const TILE_W = EMERGENT_ROAD_ATLAS_META.tileWidth;
const TILE_H = EMERGENT_ROAD_ATLAS_META.tileHeight;

const TEXTURE_WORN = '_emergent_road_worn';
const TEXTURE_DIRT = '_emergent_road_dirt';
const TEXTURE_PAVED = '_emergent_road_paved';

export function resolveRoadTierForHeat(heat: number, age: Age): RoadTier {
  const pavedThreshold = age === Age.VILLAGE
    ? ROAD_HEAT_THRESHOLDS.PAVED_ROAD_VILLAGE
    : ROAD_HEAT_THRESHOLDS.PAVED_ROAD_TOWN;

  if (heat >= pavedThreshold) return RoadTier.PAVED_ROAD;
  if (heat >= ROAD_HEAT_THRESHOLDS.DIRT_ROAD) return RoadTier.DIRT_ROAD;
  if (heat >= ROAD_HEAT_THRESHOLDS.WORN_TRAIL) return RoadTier.WORN_TRAIL;
  return RoadTier.NONE;
}

export function getRoadSpeedMultiplier(tier: RoadTier): number {
  return ROAD_SPEED_MULTIPLIERS[tier] ?? 1.0;
}

/**
 * Living City Phase 3 — Emergent traffic heatmap & tiered visual road system.
 *
 * Samples moving villagers and military units on a throttled 2 Hz cadence,
 * evolves walkable ground cells through NONE -> WORN_TRAIL -> DIRT_ROAD -> PAVED_ROAD,
 * renders via 3 batched Blitter layers (rebuilt only when a cell changes tier),
 * and exposes movement speed multipliers for both units and villagers.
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
  private readonly lastActorPos = new WeakMap<object, { x: number; y: number }>();

  private lastSampleTimeMs = -ROAD_SAMPLE_INTERVAL_MS;
  private lastDecayTimeMs = 0;
  private seededFromBuildings = false;
  private dirtyVisuals = false;
  private rebuildCount = 0;
  private texturesReady = false;
  private paintedAtlasLoaded = false;
  private destroyed = false;

  private wornBlitter: Phaser.GameObjects.Blitter | null = null;
  private dirtBlitter: Phaser.GameObjects.Blitter | null = null;
  private pavedBlitter: Phaser.GameObjects.Blitter | null = null;

  private readonly handleSceneUpdate = (): void => {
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
    this.mapWidth = Math.max(ROAD_CELL_SIZE, mapWidth);
    this.mapHeight = Math.max(ROAD_CELL_SIZE, mapHeight);
    this.cols = Math.ceil(this.mapWidth / ROAD_CELL_SIZE);
    this.rows = Math.ceil(this.mapHeight / ROAD_CELL_SIZE);
    const totalCells = this.cols * this.rows;
    this.heatGrid = new Float32Array(totalCells);
    this.tierGrid = new Uint8Array(totalCells);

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
    if (!isTerrainValid(h) || h < this.terrain.getWaterLevel()) return false;
    return this.terrain.getSlopeAt(cx, cy).isBuildable;
  }

  private getCurrentAge(): Age {
    const snap = this.context.state?.getSnapshot?.();
    return snap?.currentAge ?? (this.context.scene as { currentAge?: Age } | undefined)?.currentAge ?? Age.VILLAGE;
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
    if (amount <= 0) return false;
    const idx = this.getCellIndex(wx, wy);
    if (idx < 0) return false;

    const gx = idx % this.cols;
    const gy = (idx - gx) / this.cols;
    const cx = gx * ROAD_CELL_SIZE + ROAD_CELL_SIZE * 0.5;
    const cy = gy * ROAD_CELL_SIZE + ROAD_CELL_SIZE * 0.5;
    if (!this.isWalkableCellCenter(cx, cy)) return false;

    const nextHeat = Math.min(MAX_CELL_HEAT, this.heatGrid[idx] + amount);
    this.heatGrid[idx] = nextHeat;

    const age = ageOverride ?? this.getCurrentAge();
    const prevTier = this.tierGrid[idx] as RoadTier;
    const nextTier = resolveRoadTierForHeat(nextHeat, age);
    if (nextTier !== prevTier) {
      this.tierGrid[idx] = nextTier;
      this.dirtyVisuals = true;
      return true;
    }
    return false;
  }

  /**
   * Deterministically seeds light desire-path trails between nearby completed
   * buildings of the same owner (used on first tick when loading a mature city).
   */
  public seedSettlementPaths(buildings: readonly RoadBuildingAnchor[], ageOverride?: Age): number {
    if (buildings.length < 2) return 0;
    const age = ageOverride ?? this.getCurrentAge();
    const baseHeat = age === Age.VILLAGE
      ? ROAD_HEAT_THRESHOLDS.WORN_TRAIL + 0.6
      : ROAD_HEAT_THRESHOLDS.DIRT_ROAD + 0.6;

    // Sort deterministically by owner, x, y so seeding is order-independent.
    const sorted = [...buildings].sort((a, b) => (a.owner - b.owner) || (a.x - b.x) || (a.y - b.y));
    const maxDistSq = SEED_MAX_LINK_DIST * SEED_MAX_LINK_DIST;
    let linksSeeded = 0;

    for (let i = 0; i < sorted.length && linksSeeded < SEED_MAX_LINKS; i++) {
      const a = sorted[i];
      // Connect each building to up to 2 nearest same-owner neighbors with higher index
      const candidates: Array<{ idx: number; distSq: number }> = [];
      for (let j = i + 1; j < sorted.length; j++) {
        const b = sorted[j];
        if (b.owner !== a.owner) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dSq = dx * dx + dy * dy;
        if (dSq > 16 && dSq <= maxDistSq) {
          candidates.push({ idx: j, distSq: dSq });
        }
      }
      candidates.sort((u, v) => u.distSq - v.distSq || u.idx - v.idx);
      const limit = Math.min(2, candidates.length);
      for (let c = 0; c < limit && linksSeeded < SEED_MAX_LINKS; c++) {
        const b = sorted[candidates[c].idx];
        const dist = Math.sqrt(candidates[c].distSq);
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

    return linksSeeded;
  }

  /**
   * Throttled update hook called from TerrainSystem / scene update.
   */
  public update(gameTimeMs: number): void {
    const scene = this.context.scene;
    if ((scene as { stressTestConfig?: unknown } | undefined)?.stressTestConfig) return;

    if (gameTimeMs - this.lastSampleTimeMs < ROAD_SAMPLE_INTERVAL_MS) {
      return;
    }
    this.lastSampleTimeMs = gameTimeMs;

    const age = this.getCurrentAge();

    // One-time deterministic desire-path seeding for loaded mature settlements
    if (!this.seededFromBuildings) {
      this.seededFromBuildings = true;
      const buildingsGroup = this.context.entities?.getBuildings?.()?.getChildren?.() ?? [];
      if (buildingsGroup.length >= 2) {
        const anchors: RoadBuildingAnchor[] = [];
        for (let i = 0; i < buildingsGroup.length; i++) {
          const b = buildingsGroup[i] as Phaser.GameObjects.GameObject & { x?: number; y?: number; active?: boolean };
          if (!b.active || typeof b.x !== 'number' || typeof b.y !== 'number') continue;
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
      const v = villagers[i] as { x?: number; y?: number; hp?: number };
      if (!v || typeof v.x !== 'number' || typeof v.y !== 'number') continue;
      if (typeof v.hp === 'number' && v.hp <= 0) continue;
      this.sampleActor(v, v.x, v.y, VILLAGER_TRAFFIC_HEAT, age);
    }

    // 2. Sample moving military units
    const units = this.context.entities?.getUnits?.()?.getChildren?.() ?? [];
    for (let i = 0; i < units.length; i++) {
      const u = units[i] as Phaser.GameObjects.GameObject & { x?: number; y?: number; active?: boolean };
      if (!u || !u.active || typeof u.x !== 'number' || typeof u.y !== 'number') continue;
      this.sampleActor(u, u.x, u.y, UNIT_TRAFFIC_HEAT, age);
    }

    // 3. Periodic decay for lightly trodden trails + age-tier promotion check
    if (gameTimeMs - this.lastDecayTimeMs >= ROAD_DECAY_INTERVAL_MS) {
      this.lastDecayTimeMs = gameTimeMs;
      this.runDecayAndAgeRefresh(age);
    }

    // 4. Rebuild batched Blitters only when at least one cell changed tier
    if (this.dirtyVisuals) {
      this.rebuildVisualLayers();
      this.dirtyVisuals = false;
    }
  }

  private sampleActor(actor: object, x: number, y: number, heatAmount: number, age: Age): void {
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
  public runDecayAndAgeRefresh(ageOverride?: Age): void {
    const age = ageOverride ?? this.getCurrentAge();
    const len = this.heatGrid.length;
    for (let i = 0; i < len; i++) {
      const heat = this.heatGrid[i];
      if (heat <= 0) continue;

      const prevTier = this.tierGrid[i] as RoadTier;
      let nextHeat = heat;
      if (prevTier <= RoadTier.WORN_TRAIL) {
        nextHeat = Math.max(0, heat - WORN_TRAIL_DECAY);
        this.heatGrid[i] = nextHeat;
      }

      const nextTier = resolveRoadTierForHeat(nextHeat, age);
      if (nextTier !== prevTier) {
        this.tierGrid[i] = nextTier;
        this.dirtyVisuals = true;
      }
    }
  }

  public serializeState(): SerializedEmergentRoads {
    const cells: [number, number][] = [];
    for (let i = 0; i < this.heatGrid.length; i++) {
      const heat = this.heatGrid[i];
      if (heat < ROAD_HEAT_THRESHOLDS.WORN_TRAIL) continue;
      cells.push([i, Math.round(heat * 100) / 100]);
    }
    if (cells.length > MAX_SERIALIZED_ROAD_CELLS) {
      cells.sort((a, b) => (b[1] - a[1]) || (a[0] - b[0]));
      cells.length = MAX_SERIALIZED_ROAD_CELLS;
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
    this.heatGrid.fill(0);
    this.tierGrid.fill(RoadTier.NONE);
    this.lastSampleTimeMs = -ROAD_SAMPLE_INTERVAL_MS;
    this.lastDecayTimeMs = 0;
    this.dirtyVisuals = false;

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
      if (!this.isWalkableCellCenter(cx, cy)) continue;

      const heat = Math.min(MAX_CELL_HEAT, rawHeat);
      this.heatGrid[idx] = heat;
      this.tierGrid[idx] = resolveRoadTierForHeat(heat, age);
      restoredAny = true;
    }

    this.seededFromBuildings = restoredAny;
    this.rebuildVisualLayers();
    return restoredAny;
  }

  public getStats(): EmergentRoadStats {
    let wornCells = 0;
    let dirtCells = 0;
    let pavedCells = 0;
    for (let i = 0; i < this.tierGrid.length; i++) {
      const t = this.tierGrid[i] as RoadTier;
      if (t === RoadTier.WORN_TRAIL) wornCells++;
      else if (t === RoadTier.DIRT_ROAD) dirtCells++;
      else if (t === RoadTier.PAVED_ROAD) pavedCells++;
    }
    return {
      wornCells,
      dirtCells,
      pavedCells,
      totalActiveCells: wornCells + dirtCells + pavedCells,
      rebuildCount: this.rebuildCount,
    };
  }

  /**
   * Zero-allocation iteration over active road cells (world cell centers + tier).
   * Used by the throttled minimap overlay to batch-draw emergent street arteries.
   */
  public forEachActiveRoadCell(
    visitor: (wx: number, wy: number, tier: RoadTier) => void,
    minTier: RoadTier = RoadTier.WORN_TRAIL,
  ): void {
    const halfCell = ROAD_CELL_SIZE * 0.5;
    for (let i = 0; i < this.tierGrid.length; i++) {
      const tier = this.tierGrid[i] as RoadTier;
      if (tier < minTier) continue;
      const gx = i % this.cols;
      const gy = (i - gx) / this.cols;
      visitor(gx * ROAD_CELL_SIZE + halfCell, gy * ROAD_CELL_SIZE + halfCell, tier);
    }
  }

  private ensureTextures(): boolean {
    if (this.texturesReady) return true;
    const scene = this.context.scene;
    if (!scene?.textures || typeof scene.textures.createCanvas !== 'function') {
      return false;
    }

    this.createRoadDiamondTexture(scene.textures, TEXTURE_WORN, RoadTier.WORN_TRAIL);
    this.createRoadDiamondTexture(scene.textures, TEXTURE_DIRT, RoadTier.DIRT_ROAD);
    this.createRoadDiamondTexture(scene.textures, TEXTURE_PAVED, RoadTier.PAVED_ROAD);
    this.texturesReady = true;
    this.loadPaintedRoadAtlasAsync();
    return true;
  }

  /**
   * Hot-swaps the 3-tier painted classical Roman road WebP atlas directly into the
   * existing CanvasTextures in-place so Blitters update with zero bob rebuilds.
   */
  public applyPaintedRoadAtlas(source: CanvasImageSource & { width: number; height: number }): boolean {
    if (this.destroyed || source.width <= 0 || source.height <= 0) return false;
    const textures = this.context.scene?.textures;
    if (!textures || typeof textures.exists !== 'function' || typeof textures.get !== 'function') {
      return false;
    }

    const keys = [TEXTURE_WORN, TEXTURE_DIRT, TEXTURE_PAVED] as const;
    const srcFrameW = source.width / keys.length;
    const srcFrameH = source.height;
    let updated = 0;

    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (!textures.exists(key)) continue;
      const canvasTex = textures.get(key) as Phaser.Textures.CanvasTexture | undefined;
      const ctx = canvasTex?.context ?? canvasTex?.getContext?.();
      if (!ctx || typeof ctx.drawImage !== 'function') continue;

      ctx.clearRect(0, 0, TILE_W, TILE_H);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source, i * srcFrameW, 0, srcFrameW, srcFrameH, 0, 0, TILE_W, TILE_H);
      canvasTex?.refresh?.();
      updated++;
    }

    if (updated > 0) {
      this.paintedAtlasLoaded = true;
      return true;
    }
    return false;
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

  private createRoadDiamondTexture(
    textures: Phaser.Textures.TextureManager,
    key: string,
    tier: RoadTier,
  ): void {
    if (textures.exists(key)) return;
    const canvasTex = textures.createCanvas(key, TILE_W, TILE_H);
    if (!canvasTex) return;
    const ctx = canvasTex.context;
    const hw = TILE_W / 2;
    const hh = TILE_H / 2;

    ctx.clearRect(0, 0, TILE_W, TILE_H);
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(hw, 2);
    ctx.lineTo(TILE_W - 2, hh);
    ctx.lineTo(hw, TILE_H - 2);
    ctx.lineTo(2, hh);
    ctx.closePath();
    ctx.clip();

    // Radial gradient for feathered organic blending into surrounding grass
    const grad = ctx.createRadialGradient(hw, hh, 4, hw, hh, hw * 0.96);
    if (tier === RoadTier.WORN_TRAIL) {
      grad.addColorStop(0, 'rgba(138, 122, 82, 0.44)');
      grad.addColorStop(0.65, 'rgba(128, 118, 78, 0.24)');
      grad.addColorStop(1, 'rgba(128, 118, 78, 0.0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, TILE_W, TILE_H);
    } else if (tier === RoadTier.DIRT_ROAD) {
      grad.addColorStop(0, 'rgba(154, 121, 78, 0.78)');
      grad.addColorStop(0.7, 'rgba(138, 108, 70, 0.56)');
      grad.addColorStop(1, 'rgba(126, 98, 64, 0.0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, TILE_W, TILE_H);

      // Subtle compacted soil & pebble speckles
      ctx.fillStyle = 'rgba(110, 84, 52, 0.35)';
      const pebbles = [
        [hw - 16, hh - 4], [hw + 12, hh + 3], [hw - 4, hh + 9],
        [hw + 18, hh - 6], [hw - 20, hh + 5], [hw + 4, hh - 10],
      ];
      for (const [px, py] of pebbles) {
        ctx.fillRect(px, py, 3, 2);
      }
    } else if (tier === RoadTier.PAVED_ROAD) {
      grad.addColorStop(0, 'rgba(164, 158, 146, 0.92)');
      grad.addColorStop(0.75, 'rgba(146, 140, 128, 0.80)');
      grad.addColorStop(1, 'rgba(128, 122, 110, 0.0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, TILE_W, TILE_H);

      // Roman flagstone / cobblestone mortar lines
      ctx.strokeStyle = 'rgba(92, 86, 76, 0.45)';
      ctx.lineWidth = 1;
      for (let offset = -24; offset <= 24; offset += 12) {
        ctx.beginPath();
        ctx.moveTo(hw + offset - 28, hh - 14);
        ctx.lineTo(hw + offset + 28, hh + 14);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(hw + offset - 28, hh + 14);
        ctx.lineTo(hw + offset + 28, hh - 14);
        ctx.stroke();
      }

      // Warm sun-lit flagstone highlights
      ctx.fillStyle = 'rgba(202, 196, 182, 0.28)';
      ctx.fillRect(hw - 12, hh - 6, 8, 4);
      ctx.fillRect(hw + 4, hh + 2, 9, 4);
      ctx.fillRect(hw - 4, hh - 12, 7, 3);
    }

    ctx.restore();
    canvasTex.refresh();
  }

  private ensureBlitters(): boolean {
    const scene = this.context.scene;
    if (!scene?.add || typeof scene.add.blitter !== 'function') return false;
    if (!this.ensureTextures()) return false;

    if (!this.wornBlitter) {
      this.wornBlitter = scene.add.blitter(0, 0, TEXTURE_WORN);
      this.wornBlitter.setDepth(-9998.8);
      scene.worldLayer?.add?.(this.wornBlitter);
    }
    if (!this.dirtBlitter) {
      this.dirtBlitter = scene.add.blitter(0, 0, TEXTURE_DIRT);
      this.dirtBlitter.setDepth(-9998.6);
      scene.worldLayer?.add?.(this.dirtBlitter);
    }
    if (!this.pavedBlitter) {
      this.pavedBlitter = scene.add.blitter(0, 0, TEXTURE_PAVED);
      this.pavedBlitter.setDepth(-9998.4);
      scene.worldLayer?.add?.(this.pavedBlitter);
    }
    return true;
  }

  public rebuildVisualLayers(): void {
    this.rebuildCount++;
    if (!this.ensureBlitters()) return;

    this.wornBlitter!.clear();
    this.dirtBlitter!.clear();
    this.pavedBlitter!.clear();

    let rendered = 0;
    const halfW = TILE_W * 0.5;
    const halfH = TILE_H * 0.5;

    // Render higher-tier roads first if approaching the bob budget cap
    for (let targetTier = RoadTier.PAVED_ROAD; targetTier >= RoadTier.WORN_TRAIL; targetTier--) {
      const blitter = targetTier === RoadTier.PAVED_ROAD
        ? this.pavedBlitter!
        : targetTier === RoadTier.DIRT_ROAD
          ? this.dirtBlitter!
          : this.wornBlitter!;

      for (let i = 0; i < this.tierGrid.length; i++) {
        if (this.tierGrid[i] !== targetTier) continue;
        if (rendered >= MAX_RENDERED_ROAD_TILES) return;

        const gx = i % this.cols;
        const gy = (i - gx) / this.cols;
        const cx = gx * ROAD_CELL_SIZE + ROAD_CELL_SIZE * 0.5;
        const cy = gy * ROAD_CELL_SIZE + ROAD_CELL_SIZE * 0.5;
        const h = this.terrain.getHeightAt(cx, cy);
        const iso = toIsoElev(cx, cy, isTerrainValid(h) ? h : 0);

        blitter.create(iso.x - halfW, iso.y - halfH);
        rendered++;
      }
    }
  }

  public destroy(): void {
    this.destroyed = true;
    const events = this.context.scene?.events;
    events?.off?.('update', this.handleSceneUpdate);
    events?.off?.('shutdown', this.handleSceneShutdown);
    this.wornBlitter?.destroy();
    this.wornBlitter = null;
    this.dirtBlitter?.destroy();
    this.dirtBlitter = null;
    this.pavedBlitter?.destroy();
    this.pavedBlitter = null;
  }
}
