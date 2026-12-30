import { AGE_CONFIGS, FARM_TERRAIN_YIELD } from '../../constants';
import { Age, BuildingDef, BuildingType, Resources } from '../../types';

const BUILD_SEARCH_RADII = [0, 48, 88, 128, 176, 232, 296, 360];
const BUILD_SEARCH_DIRECTIONS = 12;

const VILLAGE_BUILDINGS = new Set<BuildingType>([
  BuildingType.TOWN_CENTER,
  BuildingType.BONFIRE,
  BuildingType.HOUSE,
  BuildingType.FARM,
  BuildingType.LUMBER_CAMP,
  BuildingType.HUNTERS_LODGE,
  BuildingType.BARRACKS,
  BuildingType.WALL,
]);

const TOWN_UNLOCKED_BUILDINGS = new Set<BuildingType>(AGE_CONFIGS[Age.TOWN].unlocksBuildings);
const CITY_STATE_UNLOCKED_BUILDINGS = new Set<BuildingType>([
  ...AGE_CONFIGS[Age.TOWN].unlocksBuildings,
  ...AGE_CONFIGS[Age.CITY_STATE].unlocksBuildings,
]);

export interface BuildOffset {
  readonly x: number;
  readonly y: number;
}

const CACHED_BUILD_SEARCH_OFFSETS: readonly BuildOffset[] = (() => {
  const offsets: BuildOffset[] = [];
  for (const radius of BUILD_SEARCH_RADII) {
    if (radius === 0) {
      offsets.push(Object.freeze({ x: 0, y: 0 }));
      continue;
    }
    for (let i = 0; i < BUILD_SEARCH_DIRECTIONS; i++) {
      const angle = (i / BUILD_SEARCH_DIRECTIONS) * Math.PI * 2;
      offsets.push(Object.freeze({
        x: Math.round(Math.cos(angle) * radius),
        y: Math.round(Math.sin(angle) * radius),
      }));
    }
  }
  return Object.freeze(offsets);
})();

const CACHED_BUILD_SEARCH_DISTANCES: readonly number[] = Object.freeze(
  CACHED_BUILD_SEARCH_OFFSETS.map((offset) => Math.hypot(offset.x, offset.y)),
);

/** Deterministic search pattern so a bad blueprint coordinate cannot stall the AI. */
export function generateBuildSearchOffsets(): readonly BuildOffset[] {
  return CACHED_BUILD_SEARCH_OFFSETS;
}

/** Precomputed Euclidean distances parallel to `generateBuildSearchOffsets()`. */
export function getBuildSearchOffsetDistances(): readonly number[] {
  return CACHED_BUILD_SEARCH_DISTANCES;
}

export function isBuildingUnlockedForAI(type: BuildingType, age: Age): boolean {
  if (VILLAGE_BUILDINGS.has(type)) return true;
  if (age === Age.TOWN) return TOWN_UNLOCKED_BUILDINGS.has(type);
  if (age === Age.CITY_STATE) return CITY_STATE_UNLOCKED_BUILDINGS.has(type);
  return false;
}

export function canAffordBuilding(resources: Resources, def: BuildingDef): boolean {
  return resources.wood >= def.cost.wood
    && resources.food >= def.cost.food
    && resources.gold >= def.cost.gold;
}

const FARM_YIELD_BASELINE = 0.9;
const FARM_YIELD_BONUS_SCALE = 200;

function farmBiomeBonus(biome: string | undefined): number | null {
  if (typeof biome !== 'string') return null;
  if (!Object.prototype.hasOwnProperty.call(FARM_TERRAIN_YIELD, biome)) return null;
  const yieldValue = FARM_TERRAIN_YIELD[biome];
  if (typeof yieldValue !== 'number' || !Number.isFinite(yieldValue)) return null;
  return Math.max(0, yieldValue - FARM_YIELD_BASELINE) * FARM_YIELD_BONUS_SCALE;
}

/**
 * Terrain-aware placement score (lower is better) for AI town expansion.
 * Balances blueprint proximity against tactical and economic terrain suitability:
 * - Farms favor the biomes the player's farm yield table actually rewards
 *   (grass > jungle > forest), falling back to low elevation when the biome is
 *   unknown.
 * - Barracks, Castles, and Walls favor commanding high ground.
 * - Lumber Camps and Hunter's Lodges favor mid-elevation timber/game belts.
 */
export function scoreBuildSiteTerrain(
  type: BuildingType,
  height: number,
  offsetX: number,
  offsetY: number,
  precomputedDistance?: number,
  biome?: string,
): number {
  let distancePenalty: number;
  if (precomputedDistance !== undefined && Number.isFinite(precomputedDistance)) {
    distancePenalty = precomputedDistance;
  } else if (Number.isFinite(offsetX) && Number.isFinite(offsetY)) {
    distancePenalty = Math.hypot(offsetX, offsetY);
  } else {
    return Number.POSITIVE_INFINITY;
  }

  const safeHeight = Number.isFinite(height) ? height : 0.5;
  let terrainBonus = 0;
  if (type === BuildingType.FARM) {
    const biomeBonus = farmBiomeBonus(biome);
    terrainBonus = biomeBonus !== null ? biomeBonus : Math.max(0, 0.66 - safeHeight) * 120;
  } else if (
    type === BuildingType.BARRACKS
    || type === BuildingType.CASTLE
    || type === BuildingType.WALL
  ) {
    terrainBonus = Math.max(0, safeHeight - 0.5) * 80;
  } else if (
    type === BuildingType.LUMBER_CAMP
    || type === BuildingType.HUNTERS_LODGE
  ) {
    const midBandCloseness = Math.max(0, 0.14 - Math.abs(safeHeight - 0.56));
    terrainBonus = midBandCloseness * 90;
  }
  return distancePenalty - terrainBonus;
}

/**
 * Orders an AI expansion pool so missing or underrepresented infrastructure
 * is constructed before duplicating already abundant building types, while
 * preserving deterministic rotation order as a tie-breaker.
 */
export function prioritizeExpansionPool(
  pool: readonly BuildingType[],
  existingCounts: Partial<Record<BuildingType, number>>,
  startOffset: number = 0,
): BuildingType[] {
  if (pool.length === 0) return [];
  const normalizedStart = Number.isFinite(startOffset) ? Math.trunc(startOffset) : 0;
  const safeOffset = ((normalizedStart % pool.length) + pool.length) % pool.length;
  const rotated = pool.map((_, step) => {
    const type = pool[(safeOffset + step) % pool.length];
    const rawCount = existingCounts[type];
    return {
      type,
      count: typeof rawCount === 'number' && Number.isFinite(rawCount) ? rawCount : 0,
      step,
    };
  });
  rotated.sort((a, b) => (a.count !== b.count ? a.count - b.count : a.step - b.step));
  return rotated.map((entry) => entry.type);
}
