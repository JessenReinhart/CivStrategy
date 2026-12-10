import type Phaser from 'phaser';

import houseRomanVillage01 from '../../assets/textures/generated/variants/house_roman_village_01';
import houseRomanVillage02 from '../../assets/textures/generated/variants/house_roman_village_02';
import houseRomanVillage03 from '../../assets/textures/generated/variants/house_roman_village_03';
import houseRomanTown01 from '../../assets/textures/generated/variants/house_roman_town_01';
import houseRomanTown02 from '../../assets/textures/generated/variants/house_roman_town_02';
import houseRomanTown03 from '../../assets/textures/generated/variants/house_roman_town_03';
import houseRomanTownCorner01 from '../../assets/textures/generated/variants/house_roman_town_corner_01';
import houseRomanTownCorner02 from '../../assets/textures/generated/variants/house_roman_town_corner_02';

import { Age } from '../../types';

export const VILLAGE_HOUSE_VARIANTS = [
  'house_roman_village_01',
  'house_roman_village_02',
  'house_roman_village_03',
] as const;

export const TOWN_STRAIGHT_HOUSE_VARIANTS = [
  'house_roman_town_01',
  'house_roman_town_02',
  'house_roman_town_03',
] as const;

export const TOWN_CORNER_HOUSE_VARIANTS = [
  'house_roman_town_corner_01',
  'house_roman_town_corner_02',
] as const;

export type HouseVariantKey =
  | (typeof VILLAGE_HOUSE_VARIANTS)[number]
  | (typeof TOWN_STRAIGHT_HOUSE_VARIANTS)[number]
  | (typeof TOWN_CORNER_HOUSE_VARIANTS)[number];

export const HOUSE_VARIANT_ASSETS: Record<HouseVariantKey, string> = {
  house_roman_village_01: houseRomanVillage01,
  house_roman_village_02: houseRomanVillage02,
  house_roman_village_03: houseRomanVillage03,
  house_roman_town_01: houseRomanTown01,
  house_roman_town_02: houseRomanTown02,
  house_roman_town_03: houseRomanTown03,
  house_roman_town_corner_01: houseRomanTownCorner01,
  house_roman_town_corner_02: houseRomanTownCorner02,
};

export interface NeighborPoint {
  readonly x: number;
  readonly y: number;
}

export interface HouseVariantInput {
  readonly mapSeed: number;
  readonly x: number;
  readonly y: number;
  readonly owner: number;
  readonly age: Age;
  readonly isCorner?: boolean;
}

const CORNER_MIN_AXIS_DIST = 24;
const CORNER_MAX_AXIS_DIST = 116;
const CORNER_MAX_ORTHO_OFFSET = 48;

function hashVariantSeed(seed: number, text: string): number {
  let h = (2166136261 ^ seed) >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/**
 * Returns true when neighboring structures form an orthogonal street corner
 * around `(x, y)` (at least one close neighbor along the X axis and at least
 * one along the Y axis).
 */
export function isCornerHousePlacement(
  x: number,
  y: number,
  neighbors: readonly NeighborPoint[],
): boolean {
  let hasXAxisNeighbor = false;
  let hasYAxisNeighbor = false;

  for (let i = 0; i < neighbors.length; i++) {
    const n = neighbors[i];
    const dx = Math.abs(n.x - x);
    const dy = Math.abs(n.y - y);
    if (dx < 4 && dy < 4) continue;

    if (dx >= CORNER_MIN_AXIS_DIST && dx <= CORNER_MAX_AXIS_DIST && dy <= CORNER_MAX_ORTHO_OFFSET) {
      hasXAxisNeighbor = true;
    }
    if (dy >= CORNER_MIN_AXIS_DIST && dy <= CORNER_MAX_AXIS_DIST && dx <= CORNER_MAX_ORTHO_OFFSET) {
      hasYAxisNeighbor = true;
    }
    if (hasXAxisNeighbor && hasYAxisNeighbor) {
      return true;
    }
  }

  return false;
}

/**
 * Deterministically picks a painted isometric Roman house variant key from
 * `assets/textures/generated/house-manifest.json` based on map seed, snapped
 * world coordinates, owner, age tier, and corner adjacency.
 */
export function resolveHouseVariantKey(input: HouseVariantInput): HouseVariantKey {
  const key = `${Math.round(input.x)}:${Math.round(input.y)}:${input.owner}`;
  const hash = hashVariantSeed(input.mapSeed, key);

  if (input.age === Age.VILLAGE) {
    return VILLAGE_HOUSE_VARIANTS[hash % VILLAGE_HOUSE_VARIANTS.length];
  }
  if (input.isCorner) {
    return TOWN_CORNER_HOUSE_VARIANTS[hash % TOWN_CORNER_HOUSE_VARIANTS.length];
  }
  return TOWN_STRAIGHT_HOUSE_VARIANTS[hash % TOWN_STRAIGHT_HOUSE_VARIANTS.length];
}

const pendingLoadsByManager = new WeakMap<
  Phaser.Textures.TextureManager,
  Map<HouseVariantKey, Array<() => void>>
>();

/**
 * Ensures the given painted house variant texture is registered with Phaser's
 * TextureManager. Returns `true` immediately when already loaded; otherwise
 * deduplicates an asynchronous Image load and invokes `onLoaded` once ready.
 */
export function ensureHouseVariantTexture(
  textures: Phaser.Textures.TextureManager | undefined,
  key: HouseVariantKey,
  onLoaded?: () => void,
): boolean {
  if (!textures) return false;
  if (textures.exists(key)) return true;

  const assetUrl = HOUSE_VARIANT_ASSETS[key];
  if (typeof Image === 'undefined' || typeof assetUrl !== 'string' || !assetUrl) {
    return false;
  }

  let pendingForManager = pendingLoadsByManager.get(textures);
  if (!pendingForManager) {
    pendingForManager = new Map();
    pendingLoadsByManager.set(textures, pendingForManager);
  }

  const existingCallbacks = pendingForManager.get(key);
  if (existingCallbacks) {
    if (onLoaded) existingCallbacks.push(onLoaded);
    return false;
  }

  const callbacks: Array<() => void> = onLoaded ? [onLoaded] : [];
  pendingForManager.set(key, callbacks);

  const img = new Image();
  img.onload = () => {
    const queued = pendingForManager?.get(key) ?? [];
    pendingForManager?.delete(key);
    if (!textures.exists(key) && typeof textures.addImage === 'function') {
      textures.addImage(key, img);
    }
    if (textures.exists(key)) {
      for (let i = 0; i < queued.length; i++) {
        queued[i]();
      }
    }
  };
  img.onerror = () => {
    pendingForManager?.delete(key);
  };
  img.src = assetUrl;
  return false;
}

/**
 * Warms all painted Roman house variant textures into Phaser's TextureManager
 * during scene startup so the first placed house renders immediately without
 * an asynchronous texture swap flash.
 */
export function preloadHouseVariantTextures(
  textures: Phaser.Textures.TextureManager | undefined,
): void {
  if (!textures) return;
  const keys = Object.keys(HOUSE_VARIANT_ASSETS) as HouseVariantKey[];
  for (let i = 0; i < keys.length; i++) {
    ensureHouseVariantTexture(textures, keys[i]);
  }
}

/**
 * Applies a building sprite texture while preserving its canonical target world
 * width so variant swaps never cause scale drift.
 */
export function applyBuildingSpriteTexture(
  sprite: Phaser.GameObjects.Image,
  key: string,
  targetWidth: number,
): void {
  sprite.setTexture(key);
  const width = Math.max(1, sprite.width);
  sprite.setScale(targetWidth / width);
}
