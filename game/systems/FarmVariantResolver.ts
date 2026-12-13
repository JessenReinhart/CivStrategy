import type Phaser from 'phaser';

import farmRomanVillage01 from '../../assets/textures/generated/variants/farm_roman_village_01';
import farmRomanVillage02 from '../../assets/textures/generated/variants/farm_roman_village_02';
import farmRomanVillage03 from '../../assets/textures/generated/variants/farm_roman_village_03';
import farmRomanTown01 from '../../assets/textures/generated/variants/farm_roman_town_01';
import farmRomanTown02 from '../../assets/textures/generated/variants/farm_roman_town_02';
import farmRomanTown03 from '../../assets/textures/generated/variants/farm_roman_town_03';

import { Age } from '../../types';
import { applyNearestTextureFilter } from '../utils/crispSpriteTexture';

export const VILLAGE_FARM_VARIANTS = [
  'farm_roman_village_01',
  'farm_roman_village_02',
  'farm_roman_village_03',
] as const;

export const TOWN_FARM_VARIANTS = [
  'farm_roman_town_01',
  'farm_roman_town_02',
  'farm_roman_town_03',
] as const;

export type FarmVariantKey =
  | (typeof VILLAGE_FARM_VARIANTS)[number]
  | (typeof TOWN_FARM_VARIANTS)[number];

export const FARM_VARIANT_ASSETS: Record<FarmVariantKey, string> = {
  farm_roman_village_01: farmRomanVillage01,
  farm_roman_village_02: farmRomanVillage02,
  farm_roman_village_03: farmRomanVillage03,
  farm_roman_town_01: farmRomanTown01,
  farm_roman_town_02: farmRomanTown02,
  farm_roman_town_03: farmRomanTown03,
};

export interface FarmVariantInput {
  readonly mapSeed: number;
  readonly x: number;
  readonly y: number;
  readonly owner: number;
  readonly age: Age;
}

function hashVariantSeed(seed: number, text: string): number {
  let h = (2166136261 ^ seed) >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/**
 * Deterministically picks a modular Roman Farmstead variant key from
 * `assets/textures/generated/farm-manifest.json` based on map seed,
 * snapped world coordinates, owner, and age tier (Village thatched farmsteads ->
 * Town+ villa-rustica stone granary estates).
 */
export function resolveFarmVariantKey(input: FarmVariantInput): FarmVariantKey {
  const key = `${Math.round(input.x)}:${Math.round(input.y)}:${input.owner}`;
  const hash = hashVariantSeed(input.mapSeed, key);

  if (input.age === Age.VILLAGE) {
    return VILLAGE_FARM_VARIANTS[hash % VILLAGE_FARM_VARIANTS.length];
  }
  return TOWN_FARM_VARIANTS[hash % TOWN_FARM_VARIANTS.length];
}

const pendingLoadsByManager = new WeakMap<
  Phaser.Textures.TextureManager,
  Map<FarmVariantKey, Array<() => void>>
>();

/**
 * Ensures the given modular farm variant texture is registered with Phaser's
 * TextureManager using nearest-neighbor filtering so crisp pixel art stays sharp.
 */
export function ensureFarmVariantTexture(
  textures: Phaser.Textures.TextureManager | undefined,
  key: FarmVariantKey,
  onLoaded?: () => void,
): boolean {
  if (!textures) return false;
  if (textures.exists(key)) return true;

  const assetUrl = FARM_VARIANT_ASSETS[key];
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
      if (typeof textures.get === 'function') {
        applyNearestTextureFilter(textures.get(key));
      }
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
 * Warms all modular Roman farmstead variant textures into Phaser's TextureManager
 * during scene startup so placed farms render immediately without swap flash.
 */
export function preloadFarmVariantTextures(
  textures: Phaser.Textures.TextureManager | undefined,
): void {
  if (!textures) return;
  const keys = Object.keys(FARM_VARIANT_ASSETS) as FarmVariantKey[];
  for (let i = 0; i < keys.length; i++) {
    ensureFarmVariantTexture(textures, keys[i]);
  }
}
