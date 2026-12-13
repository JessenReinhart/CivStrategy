import type Phaser from 'phaser';

import huntersLodgeRomanVillage01 from '../../assets/textures/generated/variants/hunters_lodge_roman_village_01';
import huntersLodgeRomanVillage02 from '../../assets/textures/generated/variants/hunters_lodge_roman_village_02';
import huntersLodgeRomanVillage03 from '../../assets/textures/generated/variants/hunters_lodge_roman_village_03';
import huntersLodgeRomanTown01 from '../../assets/textures/generated/variants/hunters_lodge_roman_town_01';
import huntersLodgeRomanTown02 from '../../assets/textures/generated/variants/hunters_lodge_roman_town_02';
import huntersLodgeRomanTown03 from '../../assets/textures/generated/variants/hunters_lodge_roman_town_03';

import { Age } from '../../types';
import { applyNearestTextureFilter } from '../utils/crispSpriteTexture';

export const VILLAGE_HUNTERS_LODGE_VARIANTS = [
  'hunters_lodge_roman_village_01',
  'hunters_lodge_roman_village_02',
  'hunters_lodge_roman_village_03',
] as const;

export const TOWN_HUNTERS_LODGE_VARIANTS = [
  'hunters_lodge_roman_town_01',
  'hunters_lodge_roman_town_02',
  'hunters_lodge_roman_town_03',
] as const;

export type HuntersLodgeVariantKey =
  | (typeof VILLAGE_HUNTERS_LODGE_VARIANTS)[number]
  | (typeof TOWN_HUNTERS_LODGE_VARIANTS)[number];

export const HUNTERS_LODGE_VARIANT_ASSETS: Record<HuntersLodgeVariantKey, string> = {
  hunters_lodge_roman_village_01: huntersLodgeRomanVillage01,
  hunters_lodge_roman_village_02: huntersLodgeRomanVillage02,
  hunters_lodge_roman_village_03: huntersLodgeRomanVillage03,
  hunters_lodge_roman_town_01: huntersLodgeRomanTown01,
  hunters_lodge_roman_town_02: huntersLodgeRomanTown02,
  hunters_lodge_roman_town_03: huntersLodgeRomanTown03,
};

export interface HuntersLodgeVariantInput {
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
 * Deterministically picks a modular Roman Hunter's Lodge variant key from
 * `assets/textures/generated/hunters-lodge-manifest.json` based on map seed,
 * snapped world coordinates, owner, and age tier (Village timber hunting
 * cabins -> Town+ Roman limestone & half-timber gamekeeper lodges).
 */
export function resolveHuntersLodgeVariantKey(input: HuntersLodgeVariantInput): HuntersLodgeVariantKey {
  const key = `${Math.round(input.x)}:${Math.round(input.y)}:${input.owner}`;
  const hash = hashVariantSeed(input.mapSeed, key);

  if (input.age === Age.VILLAGE) {
    return VILLAGE_HUNTERS_LODGE_VARIANTS[hash % VILLAGE_HUNTERS_LODGE_VARIANTS.length];
  }
  return TOWN_HUNTERS_LODGE_VARIANTS[hash % TOWN_HUNTERS_LODGE_VARIANTS.length];
}

const pendingLoadsByManager = new WeakMap<
  Phaser.Textures.TextureManager,
  Map<HuntersLodgeVariantKey, Array<() => void>>
>();

/**
 * Ensures the given modular hunter's lodge variant texture is registered with
 * Phaser's TextureManager using nearest-neighbor filtering so crisp pixel art
 * stays sharp.
 */
export function ensureHuntersLodgeVariantTexture(
  textures: Phaser.Textures.TextureManager | undefined,
  key: HuntersLodgeVariantKey,
  onLoaded?: () => void,
): boolean {
  if (!textures) return false;
  if (textures.exists(key)) return true;

  const assetUrl = HUNTERS_LODGE_VARIANT_ASSETS[key];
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
 * Warms all modular Roman hunter's lodge variant textures into Phaser's
 * TextureManager during scene startup so placed lodges render immediately
 * without swap flash.
 */
export function preloadHuntersLodgeVariantTextures(
  textures: Phaser.Textures.TextureManager | undefined,
): void {
  if (!textures) return;
  const keys = Object.keys(HUNTERS_LODGE_VARIANT_ASSETS) as HuntersLodgeVariantKey[];
  for (let i = 0; i < keys.length; i++) {
    ensureHuntersLodgeVariantTexture(textures, keys[i]);
  }
}
