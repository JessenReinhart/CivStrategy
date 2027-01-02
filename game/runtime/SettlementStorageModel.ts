import { BuildingType, type Resources, type StorageContribution, type StorageStats } from '../../types';

export interface StorageBuildingLike {
  readonly type: BuildingType;
  readonly owner?: number;
  readonly active?: boolean;
}

export const BASE_STORAGE_CAPACITY = 400;
export const STORAGE_HUB_BONUS_PER_HUB = 0.05;
export const MAX_STORAGE_BONUS_MULT = 1.15;

export const BUILDING_STORAGE_PROFILES: Partial<Record<BuildingType, StorageContribution>> = {
  [BuildingType.TOWN_CENTER]: { wood: 600, food: 600, gold: 600, isDropsite: true },
  [BuildingType.MARKET]: { wood: 400, food: 400, gold: 400, isDropsite: true },
  [BuildingType.CASTLE]: { wood: 300, food: 300, gold: 300, isDropsite: true },
  [BuildingType.FARM]: { wood: 0, food: 75, gold: 0, isDropsite: false },
  [BuildingType.LUMBER_CAMP]: { wood: 75, food: 0, gold: 0, isDropsite: false },
};

function sanitizeStockpile(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
}

/**
 * Own-property lookup only: unknown/legacy type names and prototype keys
 * (`constructor`, `toString`, `__proto__`) never resolve to a storage profile.
 */
function resolveStorageProfile(type: BuildingType | undefined): StorageContribution | null {
  if (typeof type !== 'string') return null;
  if (!Object.prototype.hasOwnProperty.call(BUILDING_STORAGE_PROFILES, type)) return null;
  const profile = BUILDING_STORAGE_PROFILES[type as BuildingType];
  return profile ?? null;
}

/**
 * Returns the storage capacity and dropsite metadata contributed by a building type,
 * or null if the building does not act as a storage structure.
 */
export function getBuildingStorageContribution(type: BuildingType | undefined): StorageContribution | null {
  const profile = resolveStorageProfile(type);
  return profile ? { ...profile } : null;
}

/**
 * True when the building type acts as a local settlement warehouse/dropsite
 * where resource gatherers (such as gold miners) can deposit carried cargo.
 */
export function isStorageDropsite(type: BuildingType | undefined): boolean {
  return resolveStorageProfile(type)?.isDropsite === true;
}

/**
 * Pure deterministic settlement storage model (EPIC #116 Phase 5).
 *
 * Computes total warehouse/granary capacity, resource utilization, active
 * storage hub count, and a modest distribution bonus multiplier from live
 * settlement buildings without mutating or clamping player stockpiles.
 */
export function calculateSettlementStorage(
  buildings: readonly StorageBuildingLike[],
  resources: Resources,
): StorageStats {
  let woodCap = BASE_STORAGE_CAPACITY;
  let foodCap = BASE_STORAGE_CAPACITY;
  let goldCap = BASE_STORAGE_CAPACITY;
  let hubCount = 0;
  let auxiliaryHubCount = 0;

  if (buildings) {
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      if (!b || b.active === false) continue;
      const profile = resolveStorageProfile(b.type);
      if (!profile) continue;
      woodCap += profile.wood;
      foodCap += profile.food;
      goldCap += profile.gold;
      if (profile.isDropsite) {
        hubCount++;
        if (b.type === BuildingType.MARKET || b.type === BuildingType.CASTLE) {
          auxiliaryHubCount++;
        }
      }
    }
  }

  const usedWood = sanitizeStockpile(resources?.wood);
  const usedFood = sanitizeStockpile(resources?.food);
  const usedGold = sanitizeStockpile(resources?.gold);

  const clampRatio = (used: number, cap: number): number =>
    cap > 0 ? Math.round(Math.min(1, used / cap) * 100) / 100 : 0;

  const storageBonusMult = Math.round(
    Math.min(MAX_STORAGE_BONUS_MULT, 1 + auxiliaryHubCount * STORAGE_HUB_BONUS_PER_HUB) * 100,
  ) / 100;

  return {
    capacity: { wood: woodCap, food: foodCap, gold: goldCap },
    used: { wood: usedWood, food: usedFood, gold: usedGold },
    utilization: {
      wood: clampRatio(usedWood, woodCap),
      food: clampRatio(usedFood, foodCap),
      gold: clampRatio(usedGold, goldCap),
    },
    hubCount,
    storageBonusMult,
  };
}
