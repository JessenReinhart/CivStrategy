import Phaser from 'phaser';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { Noise } from '../utils/Noise';
import { TERRAIN_CONFIG, MAP_PRESETS, EVENTS } from '../../constants';
import { TerrainModifiers, SlopeInfo, MapPreset, Season, UnitType } from '../../types';
import { toIso, toIsoElev } from '../utils/iso';
import { LoadingWorkProgress, runBudgetedWork } from '../../utils/gameLoading';
import { NO_TERRAIN, isTerrainValid } from '../utils/terrain';
import { EmergentRoadSystem, RoadTier } from './EmergentRoadSystem';
import {
  TERRAIN_SEASON_TRANSITION_MS,
  TERRAIN_VISUAL_REFRESH_INTERVAL_MS,
  computeSeasonalOffRoadMultiplier,
  computeSeasonalRiverCrossingMultiplier,
  computeTerrainTintColor,
} from '../runtime/TerrainAtmosphereModel';
import {
  MILITARY_ROAD_STAMP_INTERVAL_MS,
  resolveMilitaryRoadTrafficHeat,
  resolveMilitaryWeatherSpeedMultiplier,
} from '../runtime/MilitaryMarchModel';

const SCENE_SHUTDOWN_EVENT = Phaser.Scenes?.Events?.SHUTDOWN ?? 'shutdown';

export class TerrainSystem {
  private readonly context: GameContext<MainScene>;
  private get scene(): MainScene {
    return this.context.scene;
  }
  private heightGrid: Float32Array;
  private gridWidth: number;
  private gridHeight: number;
  private noise: Noise;
  public visualSprite: Phaser.GameObjects.Sprite | null = null;
  private riverCells: Set<number> = new Set(); // Grid indices of river cells
  private preset: MapPreset;
  private presetConfig: typeof MAP_PRESETS[MapPreset.STANDARD];
  public readonly emergentRoads: EmergentRoadSystem;
  private lastRoadCostSyncSignature = -1;
  private lastRoadCostSyncTime = -4000;
  private currentSeason: Season;
  private previousSeason: Season;
  private seasonTransitionStartMs = -TERRAIN_SEASON_TRANSITION_MS;
  private lastVisualUpdateMs = -TERRAIN_VISUAL_REFRESH_INTERVAL_MS;
  private lastAppliedTint = -1;
  private readonly seasonChangedHandler: (data?: { season?: Season }) => void;
  private readonly onShutdown: () => void;
  private destroyed = false;
  private lastMilitaryRoadStampMs = -MILITARY_ROAD_STAMP_INTERVAL_MS;
  private readonly invCellSize = 1 / TERRAIN_CONFIG.CELL_SIZE;
  private readonly slopeThresholdSq = TERRAIN_CONFIG.SLOPE_THRESHOLD * TERRAIN_CONFIG.SLOPE_THRESHOLD;

  constructor(ctx: GameContext<MainScene> | MainScene, mapWidth: number, mapHeight: number, seed?: number, preset: MapPreset = MapPreset.STANDARD) {
    this.context = normalizeGameContext(ctx);
    const safeMapWidth = Number.isFinite(mapWidth) && mapWidth > 0 ? mapWidth : TERRAIN_CONFIG.CELL_SIZE;
    const safeMapHeight = Number.isFinite(mapHeight) && mapHeight > 0 ? mapHeight : TERRAIN_CONFIG.CELL_SIZE;
    this.gridWidth = Math.max(1, Math.ceil(safeMapWidth / TERRAIN_CONFIG.CELL_SIZE));
    this.gridHeight = Math.max(1, Math.ceil(safeMapHeight / TERRAIN_CONFIG.CELL_SIZE));
    this.heightGrid = new Float32Array(this.gridWidth * this.gridHeight);
    this.noise = new Noise(typeof seed === 'number' && Number.isFinite(seed) && seed !== 0 ? seed * 233280 : Math.random() * 233280);
    const safePreset = typeof preset === 'string' && Object.prototype.hasOwnProperty.call(MAP_PRESETS, preset)
      ? preset
      : MapPreset.STANDARD;
    this.preset = safePreset;
    this.presetConfig = MAP_PRESETS[safePreset];
    this.emergentRoads = new EmergentRoadSystem(this.context, this, safeMapWidth, safeMapHeight);
    this.currentSeason = this.scene?.currentSeason ?? Season.SPRING;
    this.previousSeason = this.currentSeason;
    this.seasonChangedHandler = (data?: { season?: Season }) => {
      if (this.destroyed) return;
      const nextSeason = data?.season ?? this.scene?.currentSeason ?? Season.SPRING;
      if (nextSeason === this.currentSeason) return;
      this.previousSeason = this.currentSeason;
      this.currentSeason = nextSeason;
      const now = this.scene?.gameTime ?? 0;
      this.seasonTransitionStartMs = now;
      this.lastVisualUpdateMs = -TERRAIN_VISUAL_REFRESH_INTERVAL_MS;
      this.updateSeasonalVisuals(now, true);
    };
    this.onShutdown = () => {
      this.destroy();
    };
    this.context.events?.on?.(EVENTS.SEASON_CHANGED, this.seasonChangedHandler);
    this.scene?.events?.once?.(SCENE_SHUTDOWN_EVENT, this.onShutdown);
  }

  private getActiveSeason(): Season {
    return this.scene?.currentSeason ?? this.currentSeason ?? Season.SPRING;
  }

  generateHeightMap(): void {
    for (const _progress of this.generateHeightMapWork()) {
      // Consume synchronously for callers that require the legacy API.
    }
  }

  async generateHeightMapAsync(onProgress?: (progress: LoadingWorkProgress) => void): Promise<void> {
    await runBudgetedWork(this.generateHeightMapWork(), onProgress);
  }

  private *generateHeightMapWork(): Generator<LoadingWorkProgress, void, void> {
    const w = this.gridWidth;
    const h = this.gridHeight;
    const baseScale = TERRAIN_CONFIG.BASE_SCALE;
    const detailScale = TERRAIN_CONFIG.DETAIL_SCALE;
    const macroScale = TERRAIN_CONFIG.MACRO_SCALE;
    const macroAmp = TERRAIN_CONFIG.MACRO_AMPLITUDE;

    // Preset overrides
    const waterLevel = this.presetConfig.waterLevel;
    const heightMult = this.presetConfig.heightMultiplier;
    // Highlands: more aggressive power stretch for dramatic peaks
    const heightExp = this.preset === MapPreset.HIGHLANDS
      ? TERRAIN_CONFIG.HEIGHT_EXPONENT * 0.7
      : TERRAIN_CONFIG.HEIGHT_EXPONENT;

    const mapCenterX = w * TERRAIN_CONFIG.CELL_SIZE / 2;
    const mapCenterY = h * TERRAIN_CONFIG.CELL_SIZE / 2;
    const maxDist = Math.min(mapCenterX, mapCenterY);

    for (let gy = 0; gy < h; gy++) {
      if (this.destroyed) return;
      for (let gx = 0; gx < w; gx++) {
        // World position at center of this grid cell
        const wx = gx * TERRAIN_CONFIG.CELL_SIZE + TERRAIN_CONFIG.CELL_SIZE / 2;
        const wy = gy * TERRAIN_CONFIG.CELL_SIZE + TERRAIN_CONFIG.CELL_SIZE / 2;

        // Three-octave noise: macro (continental basins) + base (hills/valleys) + detail (roughness)
        const macro = this.noise.perlin2(wx * macroScale, wy * macroScale) * macroAmp;
        const base = this.noise.perlin2(wx * baseScale, wy * baseScale);
        const detail = this.noise.perlin2(wx * detailScale, wy * detailScale) * TERRAIN_CONFIG.DETAIL_AMPLITUDE;

        let height = (macro + base + detail) * 0.5 + 0.5;
        height = Phaser.Math.Clamp(height, 0, 1);

        // Apply preset height multiplier (affects terrain roughness)
        if (heightMult !== 1.0) {
          const mid = 0.5;
          height = mid + (height - mid) * heightMult;
          height = Phaser.Math.Clamp(height, 0, 1);
        }

        // ISLAND preset: push edges below water, keep center as land
        if (this.preset === MapPreset.ISLAND) {
          const dx = wx - mapCenterX;
          const dy = wy - mapCenterY;
          const dist = Math.sqrt(dx * dx + dy * dy) / maxDist; // 0 at center, ~1 at edge
          // Smooth falloff: start reducing at 40% from center, fully water at 95%
          const falloff = dist < 0.4 ? 0 : (dist - 0.4) / 0.55;
          height -= falloff * 0.35;
          height = Phaser.Math.Clamp(height, 0, 1);
        }

        // Power stretch: push above-water heights toward peaks so more cells hit
        // scrub/stone biomes instead of everything clustering in grass/forest.
        if (height > waterLevel && heightExp < 1.0) {
          const t = (height - waterLevel) / (1 - waterLevel);
          const stretched = t ** heightExp;
          height = waterLevel + stretched * (1 - waterLevel);
        }

        this.heightGrid[gy * w + gx] = height;
      }

      yield {
        processed: gy + 1,
        total: h,
        detail: 'Generating elevation noise',
      };
    }
  }

  getHeightAt(wx: number, wy: number): number {
    if (!Number.isFinite(wx) || !Number.isFinite(wy)) {
      return NO_TERRAIN;
    }
    const gx = Math.floor(wx * this.invCellSize);
    const gy = Math.floor(wy * this.invCellSize);

    if (gx < 0 || gx >= this.gridWidth || gy < 0 || gy >= this.gridHeight) {
      return NO_TERRAIN;
    }

    return this.heightGrid[gy * this.gridWidth + gx];
  }

  getHeightInterpolated(wx: number, wy: number): number {
    if (!Number.isFinite(wx) || !Number.isFinite(wy)) {
      return NO_TERRAIN;
    }
    const gx = wx * this.invCellSize;
    const gy = wy * this.invCellSize;
    const gxi = Math.floor(gx);
    const gyi = Math.floor(gy);

    if (gxi < 0 || gxi >= this.gridWidth - 1 || gyi < 0 || gyi >= this.gridHeight - 1) {
      return NO_TERRAIN;
    }

    const idx = gyi * this.gridWidth + gxi;
    const h00 = this.heightGrid[idx];
    const h10 = this.heightGrid[idx + 1];
    const h01 = this.heightGrid[idx + this.gridWidth];
    const h11 = this.heightGrid[idx + this.gridWidth + 1];

    if (h00 === NO_TERRAIN || !isTerrainValid(h00) || !isTerrainValid(h10) || !isTerrainValid(h01) || !isTerrainValid(h11)) {
      return NO_TERRAIN;
    }

    const fx = gx - gxi;
    const fy = gy - gyi;
    // Bilinear interpolation
    const top = h00 * (1 - fx) + h10 * fx;
    const bottom = h01 * (1 - fx) + h11 * fx;
    return top * (1 - fy) + bottom * fy;
  }

  /**
   * Zero-allocation squared slope magnitude for hot-path threshold comparisons
   * (avoids SlopeInfo object allocation and Math.sqrt).
   */
  private getSlopeSqAt(wx: number, wy: number): number {
    if (!Number.isFinite(wx) || !Number.isFinite(wy)) {
      return 0;
    }
    const gxi = Math.floor(wx * this.invCellSize);
    const gyi = Math.floor(wy * this.invCellSize);

    if (gxi < 1 || gxi >= this.gridWidth - 1 || gyi < 1 || gyi >= this.gridHeight - 1) {
      return 0;
    }

    const idx = gyi * this.gridWidth + gxi;
    const hCenter = this.heightGrid[idx];
    const dx = this.heightGrid[idx + 1] - hCenter;
    const dy = this.heightGrid[idx + this.gridWidth] - hCenter;
    return dx * dx + dy * dy;
  }

  getSlopeAt(wx: number, wy: number): SlopeInfo {
    if (!Number.isFinite(wx) || !Number.isFinite(wy)) {
      return { slope: 0, isBuildable: false };
    }
    const gxi = Math.floor(wx * this.invCellSize);
    const gyi = Math.floor(wy * this.invCellSize);

    if (gxi < 1 || gxi >= this.gridWidth - 1 || gyi < 1 || gyi >= this.gridHeight - 1) {
      return { slope: 0, isBuildable: false };
    }

    const idx = gyi * this.gridWidth + gxi;
    const hCenter = this.heightGrid[idx];
    const dx = this.heightGrid[idx + 1] - hCenter;
    const dy = this.heightGrid[idx + this.gridWidth] - hCenter;
    const slope = Math.sqrt(dx * dx + dy * dy);

    return {
      slope,
      isBuildable: slope <= TERRAIN_CONFIG.MAX_BUILDABLE_SLOPE
    };
  }

  getRoadTierAt(wx: number, wy: number): RoadTier {
    return this.emergentRoads.getRoadTierAt(wx, wy);
  }

  getRoadSpeedMultiplierAt(wx: number, wy: number): number {
    return this.emergentRoads.getRoadSpeedMultiplierAt(wx, wy);
  }

  /**
   * Unified per-frame Living City terrain tick: evolves emergent roads and
   * updates seasonal/diurnal terrain ground tinting (throttled & stress-gated).
   */
  update(gameTimeMs: number): void {
    if (this.destroyed || this.scene?.stressTestConfig || !Number.isFinite(gameTimeMs)) return;
    this.updateEmergentRoads(gameTimeMs);
    this.updateSeasonalVisuals(gameTimeMs);
  }

  /**
   * Smoothly blends seasonal ground palettes and subtle diurnal light tones on
   * `visualSprite` via an O(1) GPU sprite tint (zero canvas re-bakes).
   */
  updateSeasonalVisuals(gameTimeMs: number, force = false): void {
    if (this.destroyed || this.scene?.stressTestConfig || !Number.isFinite(gameTimeMs)) return;

    const sceneSeason = this.scene?.currentSeason;
    if (sceneSeason && sceneSeason !== this.currentSeason) {
      this.previousSeason = sceneSeason;
      this.currentSeason = sceneSeason;
      this.seasonTransitionStartMs = gameTimeMs - TERRAIN_SEASON_TRANSITION_MS;
      force = true;
    }

    if (!this.visualSprite) return;

    if (!force && gameTimeMs - this.lastVisualUpdateMs < TERRAIN_VISUAL_REFRESH_INTERVAL_MS) {
      return;
    }
    this.lastVisualUpdateMs = gameTimeMs;

    const elapsed = Math.max(0, gameTimeMs - this.seasonTransitionStartMs);
    const seasonBlend = TERRAIN_SEASON_TRANSITION_MS > 0
      ? Math.min(1, elapsed / TERRAIN_SEASON_TRANSITION_MS)
      : 1;
    const normalizedDay = this.scene?.dayNightSystem?.getState?.()?.normalizedDay ?? 0.5;

    const tint = computeTerrainTintColor({
      fromSeason: this.previousSeason,
      toSeason: this.currentSeason,
      seasonBlend,
      normalizedDay,
    });

    if (tint === this.lastAppliedTint) return;
    this.lastAppliedTint = tint;
    this.visualSprite.setTint?.(tint);
  }

  /** Returns the latest packed 24-bit RGB seasonal/diurnal terrain tint. */
  getCurrentTerrainTint(): number {
    if (this.lastAppliedTint >= 0) return this.lastAppliedTint;
    const activeSeason = this.getActiveSeason();
    const normalizedDay = this.scene?.dayNightSystem?.getState?.()?.normalizedDay ?? 0.5;
    return computeTerrainTintColor({
      fromSeason: activeSeason,
      toSeason: activeSeason,
      seasonBlend: 1,
      normalizedDay,
    });
  }

  updateEmergentRoads(gameTimeMs: number): void {
    if (this.destroyed || !Number.isFinite(gameTimeMs)) return;
    this.stampMilitaryRoadTraffic(gameTimeMs);
    this.emergentRoads.update(gameTimeMs);
    if (gameTimeMs - this.lastRoadCostSyncTime < 4000) return;
    this.lastRoadCostSyncTime = gameTimeMs;
    const stats = this.emergentRoads.getStats();
    const signature = stats.wornCells + stats.dirtCells * 4096 + stats.pavedCells * 16777216;
    if (signature === this.lastRoadCostSyncSignature) return;
    this.lastRoadCostSyncSignature = signature;
    this.scene?.pathfinder?.syncRoadCosts?.(this);
    this.scene?.entityFactory?.refreshRoadFacingBuildings?.();
  }

  private stampMilitaryRoadTraffic(gameTimeMs: number): void {
    if (this.scene?.stressTestConfig) return;
    if (gameTimeMs - this.lastMilitaryRoadStampMs < MILITARY_ROAD_STAMP_INTERVAL_MS) return;
    this.lastMilitaryRoadStampMs = gameTimeMs;

    const units = this.scene?.units?.getChildren?.() as unknown as Array<{
      active?: boolean;
      x: number;
      y: number;
      unitType?: UnitType;
      body?: { velocity?: { x?: number; y?: number } };
    }> | undefined;
    if (!units || units.length === 0) return;

    for (let i = 0; i < units.length; i++) {
      const unit = units[i];
      if (!unit?.active) continue;
      const vx = unit.body?.velocity?.x ?? 0;
      const vy = unit.body?.velocity?.y ?? 0;
      if (vx * vx + vy * vy < 100) continue; // Ignore stationary/idle units (<10 px/s)
      const heat = resolveMilitaryRoadTrafficHeat(unit.unitType);
      if (heat > 0) {
        this.emergentRoads.recordTrafficAt(unit.x, unit.y, heat);
      }
    }
  }

  getMovementModifier(wx: number, wy: number, unitType?: UnitType): number {
    const roadMult = this.emergentRoads.getRoadSpeedMultiplierAt(wx, wy);
    const activeSeason = this.getActiveSeason();
    let weatherMult: number;
    if (unitType !== undefined) {
      weatherMult = resolveMilitaryWeatherSpeedMultiplier(activeSeason, roadMult, unitType);
    } else {
      const roadTier = roadMult > 1
        ? (this.emergentRoads.getRoadTierAt?.(wx, wy) ?? RoadTier.WORN_TRAIL)
        : RoadTier.NONE;
      weatherMult = computeSeasonalOffRoadMultiplier(activeSeason, roadTier);
    }
    const surfaceMult = roadMult * weatherMult;
    if (this.getSlopeSqAt(wx, wy) < this.slopeThresholdSq) {
      return surfaceMult; // Flat terrain — apply emergent road + seasonal surface/march modifiers
    }

    // Directional check: sample height ahead vs behind
    // Use interpolated height for smooth transitions
    const h = this.getHeightInterpolated(wx, wy);
    const hForward = this.getHeightInterpolated(wx + TERRAIN_CONFIG.CELL_SIZE * 0.5, wy + TERRAIN_CONFIG.CELL_SIZE * 0.5);

    const diffForward = hForward - h;

    if (diffForward > TERRAIN_CONFIG.SLOPE_THRESHOLD) {
      // Uphill — slower
      return TERRAIN_CONFIG.UPHILL_SPEED_PENALTY * surfaceMult;
    } else if (diffForward < -TERRAIN_CONFIG.SLOPE_THRESHOLD) {
      // Downhill — faster
      return TERRAIN_CONFIG.DOWNHILL_SPEED_BONUS * surfaceMult;
    }

    return surfaceMult;
  }

  getCombatModifiers(attackerX: number, attackerY: number, defenderX: number, defenderY: number): TerrainModifiers {
    const defHeight = this.getHeightInterpolated(defenderX, defenderY);
    const atkHeight = this.getHeightInterpolated(attackerX, attackerY);

    let attackBonus = 0;
    let defenseBonus = 0;

    if (isTerrainValid(atkHeight) && isTerrainValid(defHeight)) {
      const diff = atkHeight - defHeight;
      if (Math.abs(diff) > TERRAIN_CONFIG.HEIGHT_DIFF_THRESHOLD) {
      if (diff > 0) {
        // Attacker on high ground
        attackBonus = TERRAIN_CONFIG.HIGH_GROUND_ATTACK_BONUS;
        defenseBonus = 0; // Defender already at low ground
      } else {
        // Defender on high ground
        attackBonus = 0;
        defenseBonus = TERRAIN_CONFIG.HIGH_GROUND_DEFENSE_BONUS;
      }
      }
    }

    return {
      movementSpeed: this.getMovementModifier(attackerX, attackerY),
      attackBonus,
      defenseBonus
    };
  }

  private hash11(seed: number): number {
    // simple deterministic hash from integer seed → [0,1)
    seed = (seed * 16807) % 2147483647;
    return (seed & 0x7fffffff) / 2147483647;
  }

  applyVisualTinting(): void {
    for (const _progress of this.applyVisualTintingWork()) {
      // Consume synchronously for callers that require the legacy API.
    }
  }

  async applyVisualTintingAsync(onProgress?: (progress: LoadingWorkProgress) => void): Promise<void> {
    await runBudgetedWork(this.applyVisualTintingWork(), onProgress);
  }

  private *applyVisualTintingWork(): Generator<LoadingWorkProgress, void, void> {
    if (this.destroyed) return;
    if (this.visualSprite) { this.visualSprite.destroy(); this.visualSprite = null; }
    if (this.scene.textures.exists('_terrainTint')) this.scene.textures.remove('_terrainTint');

    const {
      CELL_SIZE: CS, BIOMES, BIOME_DITHER, TEX_PERIOD,
      LIGHT_DIR_X, LIGHT_DIR_Y, LIGHT_DIR_Z,
      LIGHT_AMBIENT, LIGHT_DIFFUSE, NORMAL_STRENGTH, HEIGHT_SHADE,
      WATER_LEVEL: _waterLevel, // Use preset water level instead
      CLIFF_SLOPE_START, CLIFF_SLOPE_FULL, CLIFF_FACE_MIN_DROP,
    } = TERRAIN_CONFIG;
    const WATER_LEVEL = this.presetConfig.waterLevel;
    const w = this.gridWidth;
    const h = this.gridHeight;
    const src = this.scene.textures;
    const period = Math.max(64, TEX_PERIOD ?? 768);
    const textureKeys = ['terrain_sand', 'terrain_swamp', 'terrain_grass', 'terrain_jungle', 'terrain_forest', 'terrain_tundra', 'terrain_scrub', 'terrain_stone'];
    const STONE_IDX = BIOMES.length - 1;

    // Cycle 5 — multi-octave albedo variation: each biome pattern is stamped
    // twice with a low-frequency value-noise mask (breaks the flat fill),
    // while per-pixel high-frequency grain varies inside the diamond.
    // Cheap: one shared noise canvas, stamped via globalCompositeOperation.
    const noiseCvs = document.createElement('canvas');
    noiseCvs.width = 256; noiseCvs.height = 256;
    {
      const nctx = noiseCvs.getContext('2d')!;
      const nimg = nctx.createImageData(256, 256);
      const hash = (x: number, y: number, seed: number) => {
        let h = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
        h = Math.imul(h ^ (h >>> 13), 1274126177);
        return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
      };
      const smooth = (t: number) => t * t * (3 - 2 * t);
      const seed = 17;
      for (let y = 0; y < 256; y++) {
        for (let x = 0; x < 256; x++) {
          const gp = (x >> 4), gq = (y >> 4);
          const fx = (x & 15) / 15, fy = (y & 15) / 15;
          const v = hash(gp, gq, seed) * (1 - smooth(fx)) * (1 - smooth(fy))
            + hash(gp + 1, gq, seed) * smooth(fx) * (1 - smooth(fy))
            + hash(gp, gq + 1, seed) * (1 - smooth(fx)) * smooth(fy)
            + hash(gp + 1, gq + 1, seed) * smooth(fx) * smooth(fy);
          const o = (y * 256 + x) * 4;
          const val = Math.round(120 + v * 110);
          nimg.data[o] = val; nimg.data[o + 1] = val; nimg.data[o + 2] = val; nimg.data[o + 3] = 255;
        }
      }
      nctx.putImageData(nimg, 0, 0);
      // Tile-able wrap: draw the canvas's edge row/col back over itself.
      nctx.drawImage(noiseCvs, -256, 0); nctx.drawImage(noiseCvs, 0, -256); nctx.drawImage(noiseCvs, -256, -256);
    }
    const sharedNoisePattern: CanvasPattern | null =
      noiseCvs.getContext('2d')?.createPattern(noiseCvs, 'repeat') ?? null;

    const patterns: (CanvasPattern | string | null)[] = BIOMES.map((b, i) => {
      if (i === 0) return null;
      const fallback = `rgb(${b.color.r},${b.color.g},${b.color.b})`;
      const key = textureKeys[i - 1];
      if (!src.exists(key)) return fallback;
      const tex = src.get(key);
      const img = (typeof (tex as { getSourceImage?: () => CanvasImageSource }).getSourceImage === 'function'
        ? (tex as { getSourceImage: () => CanvasImageSource }).getSourceImage()
        : (tex as { image?: CanvasImageSource }).image) as HTMLImageElement | HTMLCanvasElement | undefined;
      if (!img) return fallback;
      const sw = ('naturalWidth' in img ? (img as HTMLImageElement).naturalWidth : 0) || img.width || period;
      const sh = ('naturalHeight' in img ? (img as HTMLImageElement).naturalHeight : 0) || img.height || period;
      const c = document.createElement('canvas');
      c.width = period;
      c.height = period;
      const cctx = c.getContext('2d')!;
      cctx.imageSmoothingEnabled = true;
      cctx.imageSmoothingQuality = 'high';
      cctx.drawImage(img, 0, 0, sw, sh, 0, 0, period, period);
      return cctx.createPattern(c, 'repeat') ?? fallback;
    });

    const solid = (i: number) => {
      const bi = Math.max(1, Math.min(BIOMES.length - 1, i));
      const c = BIOMES[bi].color;
      return `rgb(${c.r},${c.g},${c.b})`;
    };

    const stonePat = patterns[STONE_IDX] ?? solid(STONE_IDX);

    const getBiomeBlend = (height: number): { a: number; b: number; t: number } => {
      let idx = 0;
      for (let i = BIOMES.length - 1; i >= 0; i--) {
        if (height >= BIOMES[i].minHeight) { idx = i; break; }
      }
      if (idx <= 0) return { a: 0, b: 0, t: 0 };
      if (idx >= BIOMES.length - 1) {
        const cur = BIOMES[idx].minHeight;
        const prev = BIOMES[idx - 1].minHeight;
        const gap = Math.max(1e-6, cur - (Number.isFinite(prev) ? prev : WATER_LEVEL));
        const half = Math.min(BIOME_DITHER, gap * 0.45);
        const tLo = cur - half;
        const tHi = cur + half;
        if (height >= tLo && height < tHi) {
          const raw = (height - tLo) / (tHi - tLo);
          const t = raw * raw * (3 - 2 * raw);
          return { a: idx - 1, b: idx, t };
        }
        return { a: idx, b: idx, t: 0 };
      }

      const next = BIOMES[idx + 1].minHeight;
      const gapUp = Math.max(1e-6, next - BIOMES[idx].minHeight);
      const halfUp = Math.min(BIOME_DITHER, gapUp * 0.45);
      const upLo = next - halfUp;
      const upHi = next + halfUp;
      if (height >= upLo && height < upHi) {
        const raw = (height - upLo) / (upHi - upLo);
        const t = raw * raw * (3 - 2 * raw);
        return { a: idx, b: idx + 1, t };
      }

      const cur = BIOMES[idx].minHeight;
      const prevH = BIOMES[idx - 1].minHeight;
      const gapDn = Math.max(1e-6, cur - (Number.isFinite(prevH) ? prevH : WATER_LEVEL));
      const halfDn = Math.min(BIOME_DITHER, gapDn * 0.45);
      const dnLo = cur - halfDn;
      const dnHi = cur + halfDn;
      if (height >= dnLo && height < dnHi) {
        const raw = (height - dnLo) / (dnHi - dnLo);
        const t = raw * raw * (3 - 2 * raw);
        return { a: idx - 1, b: idx, t };
      }

      return { a: idx, b: idx, t: 0 };
    };

    const rockFromSlope = (slope: number): number => {
      const lo = CLIFF_SLOPE_START ?? 0.18;
      const hi = CLIFF_SLOPE_FULL ?? 0.38;
      if (slope <= lo) return 0;
      if (slope >= hi) return 1;
      const raw = (slope - lo) / Math.max(1e-6, hi - lo);
      return raw * raw * (3 - 2 * raw);
    };

    // Shared corner height field (w+1)×(h+1) — every diamond edge uses identical verts → no height seams.
    const cw = w + 1;
    const ch = h + 1;
    const cornerH = new Float32Array(cw * ch);
    const totalWork = ch + h * 3;
    let completedWork = 0;
    for (let cy = 0; cy < ch; cy++) {
      for (let cx = 0; cx < cw; cx++) {
        cornerH[cy * cw + cx] = this.getHeightInterpolated(cx * CS, cy * CS);
      }
      completedWork++;
      yield { processed: completedWork, total: totalWork, detail: 'Sampling terrain corners' };
    }

    let maxGridHeight = 0;
    for (let i = 0; i < w * h; i++) {
      const hgt = this.heightGrid[i];
      if (hgt > maxGridHeight) maxGridHeight = hgt;
    }
    // Corners can be slightly above grid max after interp edges — pad AABB.
    for (let i = 0; i < cornerH.length; i++) {
      if (cornerH[i] > maxGridHeight) maxGridHeight = cornerH[i];
    }
    const maxLift = Math.max(0, maxGridHeight - WATER_LEVEL) * TERRAIN_CONFIG.HEIGHT_LIFT;

    const cornerPts = [toIso(0, 0), toIso(w * CS, 0), toIso(w * CS, h * CS), toIso(0, h * CS)];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of cornerPts) {
      if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
    }
    minY -= maxLift;
    const ox = minX, oy = minY;
    const tw = Math.ceil(maxX - minX) + 2;
    const th = Math.ceil(maxY - minY) + 2;

    const cvs = document.createElement('canvas');
    cvs.width = tw;
    cvs.height = th;
    const ctx = cvs.getContext('2d')!;
    // Slight overscan so AA fringes aren't clipped.
    ctx.translate(1, 1);

    const llen = Math.hypot(LIGHT_DIR_X, LIGHT_DIR_Y, LIGHT_DIR_Z) || 1;
    const lx = LIGHT_DIR_X / llen;
    const ly = LIGHT_DIR_Y / llen;
    const lz = LIGHT_DIR_Z / llen;

    const faceMin = CLIFF_FACE_MIN_DROP ?? 0.10;

    // Precompute smoothed lighting per cell (3×3) so adjacent diamonds don't form a dark grid.
    const litGrid = new Float32Array(w * h);
    const rockGrid = new Float32Array(w * h);
    for (let gy = 0; gy < h; gy++) {
      for (let gx = 0; gx < w; gx++) {
        const height = this.heightGrid[gy * w + gx];
        const hL = gx > 0 ? this.heightGrid[gy * w + (gx - 1)] : height;
        const hR = gx < w - 1 ? this.heightGrid[gy * w + (gx + 1)] : height;
        const hU = gy > 0 ? this.heightGrid[(gy - 1) * w + gx] : height;
        const hD = gy < h - 1 ? this.heightGrid[(gy + 1) * w + gx] : height;
        const dx = Math.max(Math.abs(hR - height), Math.abs(height - hL));
        const dy = Math.max(Math.abs(hD - height), Math.abs(height - hU));
        const slope = Math.hypot(dx, dy);
        rockGrid[gy * w + gx] = rockFromSlope(slope);

        const nx = -(hR - hL) * 0.5 * NORMAL_STRENGTH;
        const ny = -(hD - hU) * 0.5 * NORMAL_STRENGTH;
        const nz = 1;
        const nlen = Math.hypot(nx, ny, nz) || 1;
        const ndotl = Math.max(0, (nx * lx + ny * ly + nz * lz) / nlen);
        let lit = LIGHT_AMBIENT + LIGHT_DIFFUSE * ndotl;
        const hTerm = (height - WATER_LEVEL) / Math.max(1e-6, 1 - WATER_LEVEL);
        lit *= 1 + (hTerm - 0.35) * (HEIGHT_SHADE ?? 0.28);
        lit *= 1 - rockGrid[gy * w + gx] * 0.18;
        litGrid[gy * w + gx] = Math.max(0.2, Math.min(1.12, lit));
      }
      completedWork++;
      yield { processed: completedWork, total: totalWork, detail: 'Computing terrain lighting' };
    }
    // Box-blur lighting once to kill hard cell boundaries.
    const litSmooth = new Float32Array(w * h);
    for (let gy = 0; gy < h; gy++) {
      for (let gx = 0; gx < w; gx++) {
        let sum = 0, n = 0;
        for (let oy = -1; oy <= 1; oy++) {
          for (let ox = -1; ox <= 1; ox++) {
            const x = gx + ox, y = gy + oy;
            if (x < 0 || y < 0 || x >= w || y >= h) continue;
            sum += litGrid[y * w + x];
            n++;
          }
        }
        litSmooth[gy * w + gx] = sum / n;
      }
      completedWork++;
      yield { processed: completedWork, total: totalWork, detail: 'Smoothing terrain lighting' };
    }

    // Land cells: draw if center OR any corner is above water (seals shoreline holes).
    const isLandish = (gx: number, gy: number): boolean => {
      const height = this.heightGrid[gy * w + gx];
      if (height >= WATER_LEVEL - 0.01) return true;
      const i = gy * cw + gx;
      return (
        cornerH[i] >= WATER_LEVEL ||
        cornerH[i + 1] >= WATER_LEVEL ||
        cornerH[i + cw] >= WATER_LEVEL ||
        cornerH[i + cw + 1] >= WATER_LEVEL
      );
    };

    for (let gy = 0; gy < h; gy++) {
      for (let gx = 0; gx < w; gx++) {
        if (!isLandish(gx, gy)) continue;

        const height = this.heightGrid[gy * w + gx];
        const wx = gx * CS;
        const wy = gy * CS;

        // Shared corner heights — identical verts on shared edges.
        const h0 = cornerH[gy * cw + gx];
        const h1 = cornerH[gy * cw + gx + 1];
        const h2 = cornerH[(gy + 1) * cw + gx + 1];
        const h3 = cornerH[(gy + 1) * cw + gx];

        // Lift underwater corners to water plane so shore quads seal against the lake.
        const e0 = h0 < WATER_LEVEL ? WATER_LEVEL : h0;
        const e1 = h1 < WATER_LEVEL ? WATER_LEVEL : h1;
        const e2 = h2 < WATER_LEVEL ? WATER_LEVEL : h2;
        const e3 = h3 < WATER_LEVEL ? WATER_LEVEL : h3;

        const rockT = rockGrid[gy * w + gx];
        const sampleH = Math.max(height, WATER_LEVEL);
        const { a, b, t } = getBiomeBlend(sampleH);
        const baseIdx = Math.max(1, a);
        const topIdx = Math.max(1, b);
        const patA = patterns[baseIdx] ?? solid(baseIdx);
        const patB = patterns[topIdx] ?? solid(topIdx);

        const c0 = toIsoElev(wx, wy, e0);
        const c1 = toIsoElev(wx + CS, wy, e1);
        const c2 = toIsoElev(wx + CS, wy + CS, e2);
        const c3 = toIsoElev(wx, wy + CS, e3);

        const path = () => {
          ctx.beginPath();
          ctx.moveTo(c0.x - ox, c0.y - oy);
          ctx.lineTo(c1.x - ox, c1.y - oy);
          ctx.lineTo(c2.x - ox, c2.y - oy);
          ctx.lineTo(c3.x - ox, c3.y - oy);
          ctx.closePath();
        };

        // Fill + hairline stroke seals canvas AA cracks between shared edges.
        const fillSeal = (style: string | CanvasPattern, alpha = 1, sealColor?: string) => {
          path();
          ctx.globalAlpha = alpha;
          ctx.fillStyle = style;
          ctx.fill();
          if (sealColor) {
            ctx.strokeStyle = sealColor;
            ctx.lineWidth = 0.6;
            ctx.lineJoin = 'round';
            ctx.globalAlpha = Math.min(0.25, alpha * 0.25);
            ctx.stroke();
          }
        };

        fillSeal(patA as string | CanvasPattern, 1, solid(baseIdx));

        // Cycle 5 — noise overlay: multiply the shared value-noise mask over
        // the diamond so albedo varies within and across cells (no flat fill).
        const nPat = baseIdx > 0 ? sharedNoisePattern : null;
        if (nPat) {
          path();
          ctx.globalAlpha = 0.22;
          ctx.globalCompositeOperation = 'multiply';
          ctx.fillStyle = nPat as string | CanvasPattern;
          ctx.fill();
          ctx.globalCompositeOperation = 'source-over';
          ctx.globalAlpha = 1;
        }

        if (t > 0.001 && topIdx !== baseIdx) {
          fillSeal(patB as string | CanvasPattern, t);
        }

        if (rockT > 0.02) {
          fillSeal(stonePat as string | CanvasPattern, rockT);
        }
        const lit = litSmooth[gy * w + gx];
        const s = Math.round(Math.min(255, lit * 255));
        path();
        ctx.globalCompositeOperation = 'multiply';
        ctx.fillStyle = `rgb(${s},${s},${s})`;
        ctx.fill();
        // Subtle stroke for multiply pass
        ctx.strokeStyle = `rgb(${s},${s},${s})`;
        ctx.lineWidth = 0.6;
        ctx.globalAlpha = 0.15;
        ctx.stroke();

        const hL = gx > 0 ? this.heightGrid[gy * w + (gx - 1)] : height;
        const hR = gx < w - 1 ? this.heightGrid[gy * w + (gx + 1)] : height;
        const hU = gy > 0 ? this.heightGrid[(gy - 1) * w + gx] : height;
        const hD = gy < h - 1 ? this.heightGrid[(gy + 1) * w + gx] : height;
        const nx = -(hR - hL) * 0.5 * NORMAL_STRENGTH;
        const ny = -(hD - hU) * 0.5 * NORMAL_STRENGTH;
        const nlen = Math.hypot(nx, ny, 1) || 1;
        const ndotl = Math.max(0, (nx * lx + ny * ly + 1 * lz) / nlen);

        if (ndotl > 0.55 && lit > 0.85 && rockT < 0.35) {
          const ha = Math.min(0.22, (ndotl - 0.55) * 0.3);
          path();
          ctx.globalCompositeOperation = 'soft-light';
          ctx.fillStyle = `rgba(255,236,180,${ha.toFixed(3)})`;
          ctx.fill();
        }

        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;

        // River blue tint — draw on river cells for visual identification
        if (this.riverCells.has(gy * w + gx)) {
          path();
          ctx.globalCompositeOperation = 'multiply';
          ctx.fillStyle = 'rgba(120,160,255,0.7)'; // Blue river tint
          ctx.fill();
        }

        // True cliff faces only — large neighbor drop. Small slopes used to paint crack lines.
        const eastH = gx < w - 1 ? this.heightGrid[gy * w + (gx + 1)] : height;
        const southH = gy < h - 1 ? this.heightGrid[(gy + 1) * w + gx] : height;

        if (eastH < height - faceMin) {
          const diff = height - eastH;
          const cliffAlpha = Math.min(0.65, 0.25 + diff * 1.2);
          // Bottom edge uses east cell's shared corners on the east edge.
          const botN = toIsoElev(wx + CS, wy, Math.max(eastH, WATER_LEVEL));
          const botS = toIsoElev(wx + CS, wy + CS, Math.max(eastH, WATER_LEVEL));
          const face = () => {
            ctx.beginPath();
            ctx.moveTo(c1.x - ox, c1.y - oy);
            ctx.lineTo(c2.x - ox, c2.y - oy);
            ctx.lineTo(botS.x - ox, botS.y - oy);
            ctx.lineTo(botN.x - ox, botN.y - oy);
            ctx.closePath();
          };
          face();
          ctx.fillStyle = stonePat as string | CanvasPattern;
          ctx.fill();
          face();
          ctx.fillStyle = `rgba(24,20,16,${cliffAlpha.toFixed(3)})`;
          ctx.fill();
        }

        if (southH < height - faceMin) {
          const diff = height - southH;
          const cliffAlpha = Math.min(0.65, 0.25 + diff * 1.2);
          const botW = toIsoElev(wx, wy + CS, Math.max(southH, WATER_LEVEL));
          const botE = toIsoElev(wx + CS, wy + CS, Math.max(southH, WATER_LEVEL));
          const face = () => {
            ctx.beginPath();
            ctx.moveTo(c3.x - ox, c3.y - oy);
            ctx.lineTo(c2.x - ox, c2.y - oy);
            ctx.lineTo(botE.x - ox, botE.y - oy);
            ctx.lineTo(botW.x - ox, botW.y - oy);
            ctx.closePath();
          };
          face();
          ctx.fillStyle = stonePat as string | CanvasPattern;
          ctx.fill();
          face();
          ctx.fillStyle = `rgba(24,20,16,${cliffAlpha.toFixed(3)})`;
          ctx.fill();
        }
      }

      completedWork++;
      yield { processed: completedWork, total: totalWork, detail: 'Painting terrain biomes' };
      if (this.destroyed) return;
    }

    if (this.destroyed) return;
    this.scene.textures.addCanvas('_terrainTint', cvs);
    // Compensate the 1px translate used for AA overscan.
    this.visualSprite = this.scene.add.sprite(ox - 1, oy - 1, '_terrainTint').setOrigin(0);
    this.visualSprite.setDepth(-10000);
    if (this.scene.worldLayer) this.scene.worldLayer.add(this.visualSprite);
    this.lastAppliedTint = -1;
    this.updateSeasonalVisuals(this.scene?.gameTime ?? 0, true);
  }

  getHeightMapData(): Float32Array {
    return this.heightGrid;
  }

  getGridDimensions(): { width: number; height: number; cellSize: number } {
    return {
      width: this.gridWidth,
      height: this.gridHeight,
      cellSize: TERRAIN_CONFIG.CELL_SIZE
    };
  }

  /** Get the effective water level for this map (preset-aware). */
  getWaterLevel(): number {
    return this.presetConfig.waterLevel;
  }

  /** Get the current map preset. */
  getPreset(): MapPreset {
    return this.preset;
  }

  /**
   * Return the biome label ('sand','grass','forest','scrub','stone','deep')
   * at a world position using interpolated height and BIOMES thresholds.
   * No slope/dither — pure height → biome for gameplay (farm yield).
   */
  getBiomeLabel(wx: number, wy: number): string {
    const h = this.getHeightInterpolated(wx, wy);
    const biomes = TERRAIN_CONFIG.BIOMES;
    let idx = 0;
    for (let i = biomes.length - 1; i >= 0; i--) {
      if (h >= biomes[i].minHeight) { idx = i; break; }
    }
    return biomes[idx]?.label ?? 'deep';
  }
  /**
   * Quick check: is the terrain forest at (worldX, worldY)?
   * Used for forest concealment combat bonuses.
   */
  isForestAt(worldX: number, worldY: number): boolean {
    return this.getBiomeLabel(worldX, worldY) === 'forest';
  }

  /**
   * Generate river paths that follow low terrain valleys.
   * Rivers create natural chokepoints on the map.
   * Call after generateHeightMap() and before applyVisualTinting().
   */
  generateRivers(): void {
    const riverCount = this.presetConfig.riverCount;
    const { RIVER_WIDTH_CELLS, RIVER_MIN_HEIGHT, RIVER_MAX_HEIGHT } = TERRAIN_CONFIG;
    const w = this.gridWidth;
    const h = this.gridHeight;

    // Use deterministic hash from noise seed for river placement
    let seedCounter = 12345;
    const nextRand = () => {
      seedCounter = (seedCounter * 16807) % 2147483647;
      return (seedCounter & 0x7fffffff) / 2147483647;
    };

    for (let river = 0; river < riverCount; river++) {
      // Pick a random start point along the map edges at mid-elevation
      const edge = Math.floor(nextRand() * 4); // 0=top, 1=right, 2=bottom, 3=left
      let startX: number, startY: number;

      if (edge === 0) { // top
        startX = Math.floor(nextRand() * w);
        startY = 0;
      } else if (edge === 1) { // right
        startX = w - 1;
        startY = Math.floor(nextRand() * h);
      } else if (edge === 2) { // bottom
        startX = Math.floor(nextRand() * w);
        startY = h - 1;
      } else { // left
        startX = 0;
        startY = Math.floor(nextRand() * h);
      }

      // Trace river path downhill
      const path: { gx: number; gy: number }[] = [];
      let gx = startX;
      let gy = startY;
      const maxSteps = w + h; // Prevent infinite loops

      for (let step = 0; step < maxSteps; step++) {
        path.push({ gx, gy });

        // Find lowest neighbor
        let bestGx = gx, bestGy = gy;
        let bestHeight = this.heightGrid[gy * w + gx];

        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = gx + dx;
            const ny = gy + dy;
            if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;

            const nh = this.heightGrid[ny * w + nx];
            if (nh < bestHeight) {
              bestHeight = nh;
              bestGx = nx;
              bestGy = ny;
            }
          }
        }

        // Stop if reached water or no lower neighbor
        if (bestHeight < this.presetConfig.waterLevel || (bestGx === gx && bestGy === gy)) {
          break;
        }

        // Stop if height is too high (river shouldn't climb mountains)
        if (bestHeight > RIVER_MAX_HEIGHT) {
          break;
        }

        gx = bestGx;
        gy = bestGy;
      }

      // Mark cells along path as river (with width)
      for (const pt of path) {
        for (let dy = -RIVER_WIDTH_CELLS; dy <= RIVER_WIDTH_CELLS; dy++) {
          for (let dx = -RIVER_WIDTH_CELLS; dx <= RIVER_WIDTH_CELLS; dx++) {
            const rx = pt.gx + dx;
            const ry = pt.gy + dy;
            if (rx < 0 || rx >= w || ry < 0 || ry >= h) continue;

            // Only mark if in valid height range
            const cellHeight = this.heightGrid[ry * w + rx];
            if (cellHeight >= RIVER_MIN_HEIGHT && cellHeight <= RIVER_MAX_HEIGHT) {
              this.riverCells.add(ry * w + rx);
            }
          }
        }
      }
    }
  }

  /**
   * Quick check: is the terrain a river at (worldX, worldY)?
   * Used for river crossing penalties.
   */
  isRiverAt(worldX: number, worldY: number): boolean {
    if (!Number.isFinite(worldX) || !Number.isFinite(worldY)) {
      return false;
    }
    const gx = Math.floor(worldX * this.invCellSize);
    const gy = Math.floor(worldY * this.invCellSize);
    if (gx < 0 || gx >= this.gridWidth || gy < 0 || gy >= this.gridHeight) {
      return false;
    }
    return this.riverCells.has(gy * this.gridWidth + gx);
  }

  /**
   * Get movement speed multiplier for river crossings.
   * Returns 0.5 (half speed) for river cells in non-winter seasons, eases to
   * frozen-river traversal in winter, and returns 1.0 on dry land.
   */
  getRiverCrossingPenalty(worldX: number, worldY: number): number {
    if (!this.isRiverAt(worldX, worldY)) return 1.0;
    return computeSeasonalRiverCrossingMultiplier(
      this.getActiveSeason(),
      TERRAIN_CONFIG.RIVER_CROSSING_SPEED_PENALTY,
    );
  }
  /**
   * Raise all height-grid cells within `radius` world-pixels of (wx, wy)
   * to at least `minHeight`. Call after generateHeightMap() to guarantee
   * dry land at spawn points / bases.
   */
  flattenAroundWorld(wx: number, wy: number, radius: number, minHeight: number): void {
    if (
      !Number.isFinite(wx)
      || !Number.isFinite(wy)
      || !Number.isFinite(radius)
      || radius <= 0
      || !Number.isFinite(minHeight)
    ) {
      return;
    }
    const cellSize = TERRAIN_CONFIG.CELL_SIZE;
    const gx0 = Math.max(0, Math.floor((wx - radius) / cellSize));
    const gy0 = Math.max(0, Math.floor((wy - radius) / cellSize));
    const gx1 = Math.min(this.gridWidth - 1, Math.ceil((wx + radius) / cellSize));
    const gy1 = Math.min(this.gridHeight - 1, Math.ceil((wy + radius) / cellSize));
    const r2 = radius * radius;
    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const cx = gx * cellSize + cellSize / 2;
        const cy = gy * cellSize + cellSize / 2;
        const dx = cx - wx;
        const dy = cy - wy;
        if (dx * dx + dy * dy > r2) continue;
        const idx = gy * this.gridWidth + gx;
        if (this.heightGrid[idx] < minHeight) {
          this.heightGrid[idx] = minHeight;
        }
      }
    }
  }


  /**
   * Return the biome label at a world coordinate, matching the baked terrain tint.
   * Uses the same dither logic as applyVisualTinting so trees match what the player sees.
   */
  getBiomeAt(wx: number, wy: number): string {
    const h = this.getHeightAt(wx, wy);
    if (h === NO_TERRAIN || !isTerrainValid(h)) {
      return 'water';
    }
    const gx = Math.floor(wx * this.invCellSize);
    const gy = Math.floor(wy * this.invCellSize);

    // Steep hillsides count as stone so trees/spawners skip cliffs.
    const lo = TERRAIN_CONFIG.CLIFF_SLOPE_START ?? 0.12;
    const hi = TERRAIN_CONFIG.CLIFF_SLOPE_FULL ?? 0.28;
    const cliffMid = (lo + hi) * 0.5;
    if (this.getSlopeSqAt(wx, wy) >= cliffMid * cliffMid) return 'stone';

    // Soft-blend match: pick dominant biome from height (same thresholds as bake).
    let idx = 0;
    for (let i = TERRAIN_CONFIG.BIOMES.length - 1; i >= 0; i--) {
      if (h >= TERRAIN_CONFIG.BIOMES[i].minHeight) { idx = i; break; }
    }
    // In transition band, bias toward higher biome when past midpoint (dither kept for variety).
    const dither = this.hash11(gx * 7919 + gy * 6271);
    if (idx < TERRAIN_CONFIG.BIOMES.length - 1) {
      const next = TERRAIN_CONFIG.BIOMES[idx + 1].minHeight;
      const half = Math.min(TERRAIN_CONFIG.BIOME_DITHER, Math.max(1e-6, next - TERRAIN_CONFIG.BIOMES[idx].minHeight) * 0.45);
      if (h >= next - half && h < next + half) {
        const raw = (h - (next - half)) / (2 * half);
        if (dither < raw) idx = idx + 1;
      }
    }
    return TERRAIN_CONFIG.BIOMES[idx]?.label ?? 'grass';
  }
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.context.events?.off?.(EVENTS.SEASON_CHANGED, this.seasonChangedHandler);
    this.scene?.events?.off?.(SCENE_SHUTDOWN_EVENT, this.onShutdown);
    this.emergentRoads.destroy();
    this.riverCells.clear();
    this.lastAppliedTint = -1;
    if (this.visualSprite) {
      this.visualSprite.destroy();
      this.visualSprite = null;
    }
    if (this.scene?.textures?.exists?.('_terrainTint')) {
      this.scene.textures.remove('_terrainTint');
    }
  }
}
