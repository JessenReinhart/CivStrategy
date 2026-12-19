import { TERRAIN_CONFIG } from '../../constants';
import { isTerrainValid } from '../utils/terrain';
import { SETTLEMENT_CLUSTER_RADIUS } from './RealmSettlementModel';

export interface TerrainSiteProbe {
  readonly getHeightAt: (x: number, y: number) => number;
  readonly getBiomeAt: (x: number, y: number) => string;
  readonly getSlopeAt?: (x: number, y: number) => { readonly isBuildable: boolean };
}

export interface RegionalPoint {
  readonly x: number;
  readonly y: number;
}

export interface FrontierMiningSite {
  readonly centerX: number;
  readonly centerY: number;
  readonly veins: readonly RegionalPoint[];
}

export interface FertileMeadowLayer {
  readonly color: number;
  readonly alpha: number;
  readonly width: number;
  readonly height: number;
}

export const FRONTIER_MIN_CENTER_DIST = SETTLEMENT_CLUSTER_RADIUS + 20; // 580px: outside capital cluster
export const FRONTIER_SITE_MIN_SPACING = 420;
export const STARTING_GROVE_INNER_RADIUS = 110;
export const STARTING_GROVE_OUTER_RADIUS = 300;

const NON_ARABLE_BIOMES = new Set<string>(['deep', 'sand', 'stone', 'tundra']);
const NON_WOODLAND_BIOMES = new Set<string>(['deep', 'sand', 'stone']);

function distSq(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy;
}

/**
 * Validates that a fertile meadow sits on arable, buildable land above water level
 * rather than deep water, sandbars, bare rock peaks, tundra, or steep cliffs.
 */
export function isFertileMeadowSiteValid(
  x: number,
  y: number,
  terrain: TerrainSiteProbe,
): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;

  const height = terrain.getHeightAt(x, y);
  if (!isTerrainValid(height) || height < TERRAIN_CONFIG.WATER_LEVEL) return false;

  const biome = terrain.getBiomeAt(x, y);
  if (NON_ARABLE_BIOMES.has(biome)) return false;

  if (terrain.getSlopeAt) {
    const slope = terrain.getSlopeAt(x, y);
    if (!slope.isBuildable) return false;
  }

  return true;
}

/**
 * Warm two-tier organic meadow ellipse layers: an outer sunlit meadow-loam halo
 * and an inner rich arable soil heart so fertile valleys read naturally on terrain.
 */
export function computeFertileMeadowVisualLayers(radius: number): readonly [FertileMeadowLayer, FertileMeadowLayer] {
  const r = Number.isFinite(radius) ? Math.max(24, radius) : 24;
  return [
    {
      color: 0x6b7c3a,
      alpha: 0.055,
      width: r * 2.15,
      height: r * 1.08,
    },
    {
      color: 0x5d4037,
      alpha: 0.045,
      width: r * 1.45,
      height: r * 0.72,
    },
  ];
}

/**
 * Deterministically plans a natural starting woodland grove around a Town Center.
 * Guarantees at least `minGuaranteedTrees` timber nodes on valid non-water/non-rock
 * terrain within harvesting range even when the starting meadow is mostly grass.
 */
export function planStartingWoodlandCluster(options: {
  readonly cx: number;
  readonly cy: number;
  readonly targetCount: number;
  readonly minGuaranteedTrees?: number;
  readonly mapWidth: number;
  readonly mapHeight: number;
  readonly isInfinite: boolean;
  readonly rng: () => number;
  readonly terrain: TerrainSiteProbe;
  readonly treeDensityByBiome: Readonly<Record<string, number>>;
}): readonly RegionalPoint[] {
  const {
    cx,
    cy,
    targetCount,
    mapWidth,
    mapHeight,
    isInfinite,
    rng,
    terrain,
    treeDensityByBiome,
  } = options;

  if (!Number.isFinite(cx) || !Number.isFinite(cy)) return [];
  if (!isInfinite && (!Number.isFinite(mapWidth) || !Number.isFinite(mapHeight))) return [];

  const safeTarget = Number.isFinite(targetCount) ? targetCount : 5;
  const clampedTarget = Math.max(5, Math.floor(safeTarget));
  const rawMin = options.minGuaranteedTrees;
  const safeMin = typeof rawMin === 'number' && Number.isFinite(rawMin) ? rawMin : 6;
  const minGuaranteed = Math.min(clampedTarget, Math.max(4, Math.floor(safeMin)));
  const points: RegionalPoint[] = [];

  const inBounds = (x: number, y: number): boolean =>
    isInfinite || (x > 50 && x < mapWidth - 50 && y > 50 && y < mapHeight - 50);

  const isValidTreeSpot = (x: number, y: number): boolean => {
    if (!inBounds(x, y)) return false;
    const h = terrain.getHeightAt(x, y);
    if (!isTerrainValid(h) || h < TERRAIN_CONFIG.WATER_LEVEL) return false;
    const biome = terrain.getBiomeAt(x, y);
    return !NON_WOODLAND_BIOMES.has(biome);
  };

  // Phase A: Natural biome-weighted crescent grove
  const groveBaseAngle = rng() * Math.PI * 2;
  for (let i = 0; i < clampedTarget; i++) {
    const spread = (rng() - 0.5) * Math.PI * 1.65;
    const angle = groveBaseAngle + spread;
    const dist =
      STARTING_GROVE_INNER_RADIUS +
      Math.sqrt(rng()) * (STARTING_GROVE_OUTER_RADIUS - STARTING_GROVE_INNER_RADIUS);
    const tx = cx + Math.cos(angle) * dist;
    const ty = cy + Math.sin(angle) * dist;
    if (!isValidTreeSpot(tx, ty)) continue;

    const biome = terrain.getBiomeAt(tx, ty);
    const density = treeDensityByBiome[biome] ?? 0;
    if (density > 0 && rng() < density) {
      points.push({ x: tx, y: ty });
    }
  }

  // Phase B: Guarantee minimum starting timber if the starting meadow is sparse grass
  const maxFallbackAttempts = minGuaranteed * 6;
  for (let attempt = 0; attempt < maxFallbackAttempts && points.length < minGuaranteed; attempt++) {
    const angle = groveBaseAngle + ((attempt / minGuaranteed) - 0.5) * Math.PI * 1.4 + (rng() - 0.5) * 0.35;
    const dist =
      STARTING_GROVE_INNER_RADIUS +
      (0.25 + rng() * 0.7) * (STARTING_GROVE_OUTER_RADIUS - STARTING_GROVE_INNER_RADIUS);
    const tx = cx + Math.cos(angle) * dist;
    const ty = cy + Math.sin(angle) * dist;
    if (!isValidTreeSpot(tx, ty)) continue;
    points.push({ x: tx, y: ty });
  }

  return points;
}

/**
 * Deterministically plans outer-frontier satellite mining sites (each hosting 2-3
 * clustered gold veins) outside the capital settlement cluster radius so players have
 * compelling Phase 7 mining-settlement expansion targets across the realm.
 */
export function planFrontierMiningSites(options: {
  readonly mapWidth: number;
  readonly mapHeight: number;
  readonly resourceMultiplier: number;
  readonly rng: () => number;
  readonly terrain: TerrainSiteProbe;
}): readonly FrontierMiningSite[] {
  const { mapWidth, mapHeight, resourceMultiplier, rng, terrain } = options;
  if (!Number.isFinite(mapWidth) || !Number.isFinite(mapHeight) || mapWidth <= 0 || mapHeight <= 0) {
    return [];
  }

  const safeMult = Number.isFinite(resourceMultiplier) && resourceMultiplier > 0 ? resourceMultiplier : 1.0;
  const centerX = mapWidth * 0.5;
  const centerY = mapHeight * 0.5;
  const margin = 160;

  // Small maps without room outside the capital cluster skip frontier sites
  const maxReach = Math.min(centerX, centerY) - margin;
  if (maxReach < FRONTIER_MIN_CENTER_DIST) return [];

  const desiredSites = Math.max(2, Math.min(4, Math.round(3 * safeMult)));
  const minCenterDistSq = FRONTIER_MIN_CENTER_DIST * FRONTIER_MIN_CENTER_DIST;
  const minSpacingSq = FRONTIER_SITE_MIN_SPACING * FRONTIER_SITE_MIN_SPACING;
  const sites: FrontierMiningSite[] = [];

  const isBuildableMineSpot = (x: number, y: number): boolean => {
    if (x < margin || x > mapWidth - margin || y < margin || y > mapHeight - margin) return false;
    const h = terrain.getHeightAt(x, y);
    if (!isTerrainValid(h) || h < TERRAIN_CONFIG.WATER_LEVEL) return false;
    const biome = terrain.getBiomeAt(x, y);
    if (biome === 'deep') return false;
    if (terrain.getSlopeAt && !terrain.getSlopeAt(x, y).isBuildable) return false;
    return true;
  };

  for (let s = 0; s < desiredSites; s++) {
    const sectorAngle = (s / desiredSites) * Math.PI * 2 + rng() * 0.6;
    let chosenCenter: RegionalPoint | null = null;

    for (let attempt = 0; attempt < 18; attempt++) {
      const angle = sectorAngle + (rng() - 0.5) * 0.9;
      const dist = FRONTIER_MIN_CENTER_DIST + rng() * Math.max(40, maxReach - FRONTIER_MIN_CENTER_DIST);
      const cx = centerX + Math.cos(angle) * dist;
      const cy = centerY + Math.sin(angle) * dist;

      if (!isBuildableMineSpot(cx, cy)) continue;
      if (distSq(cx, cy, centerX, centerY) < minCenterDistSq) continue;
      if (sites.some(existing => distSq(cx, cy, existing.centerX, existing.centerY) < minSpacingSq)) continue;

      chosenCenter = { x: cx, y: cy };
      break;
    }

    if (!chosenCenter) continue;

    const veinCount = safeMult >= 1.25 ? 3 : 2;
    const veins: RegionalPoint[] = [chosenCenter];
    for (let v = 1; v < veinCount; v++) {
      for (let attempt = 0; attempt < 8; attempt++) {
        const va = rng() * Math.PI * 2;
        const vd = 44 + rng() * 48;
        const vx = chosenCenter.x + Math.cos(va) * vd;
        const vy = chosenCenter.y + Math.sin(va) * vd;
        if (!isBuildableMineSpot(vx, vy)) continue;
        veins.push({ x: vx, y: vy });
        break;
      }
    }

    sites.push({
      centerX: chosenCenter.x,
      centerY: chosenCenter.y,
      veins,
    });
  }

  return sites;
}
