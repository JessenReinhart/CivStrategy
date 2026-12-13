import type Phaser from 'phaser';

import barracksRomanVillage01 from '../../assets/textures/generated/variants/barracks_roman_village_01';
import barracksRomanVillage02 from '../../assets/textures/generated/variants/barracks_roman_village_02';
import barracksRomanTown01 from '../../assets/textures/generated/variants/barracks_roman_town_01';
import barracksRomanTown02 from '../../assets/textures/generated/variants/barracks_roman_town_02';

import { Age } from '../../types';
import { applyNearestTextureFilter } from '../utils/crispSpriteTexture';

export const VILLAGE_BARRACKS_VARIANTS = [
  'barracks_roman_village_01',
  'barracks_roman_village_02',
] as const;

export const TOWN_BARRACKS_VARIANTS = [
  'barracks_roman_town_01',
  'barracks_roman_town_02',
] as const;

export type BarracksVariantKey =
  | (typeof VILLAGE_BARRACKS_VARIANTS)[number]
  | (typeof TOWN_BARRACKS_VARIANTS)[number];

export const BARRACKS_VARIANT_ASSETS: Record<BarracksVariantKey, string> = {
  barracks_roman_village_01: barracksRomanVillage01,
  barracks_roman_village_02: barracksRomanVillage02,
  barracks_roman_town_01: barracksRomanTown01,
  barracks_roman_town_02: barracksRomanTown02,
};

export interface BarracksVariantInput {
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
 * Deterministically picks a modular Roman Barracks variant key from
 * `assets/textures/generated/barracks-manifest.json` based on map seed,
 * snapped world coordinates, owner, and age tier (Village muster halls ->
 * Town+ stone castrum garrisons).
 */
export function resolveBarracksVariantKey(input: BarracksVariantInput): BarracksVariantKey {
  const key = `${Math.round(input.x)}:${Math.round(input.y)}:${input.owner}`;
  const hash = hashVariantSeed(input.mapSeed, key);

  if (input.age === Age.VILLAGE) {
    return VILLAGE_BARRACKS_VARIANTS[hash % VILLAGE_BARRACKS_VARIANTS.length];
  }
  return TOWN_BARRACKS_VARIANTS[hash % TOWN_BARRACKS_VARIANTS.length];
}

const pendingLoadsByManager = new WeakMap<
  Phaser.Textures.TextureManager,
  Map<BarracksVariantKey, Array<() => void>>
>();

/**
 * Ensures the given modular barracks variant texture is registered with Phaser's
 * TextureManager using nearest-neighbor filtering so crisp pixel art stays sharp.
 */
export function ensureBarracksVariantTexture(
  textures: Phaser.Textures.TextureManager | undefined,
  key: BarracksVariantKey,
  onLoaded?: () => void,
): boolean {
  if (!textures) return false;
  if (textures.exists(key)) return true;

  const assetUrl = BARRACKS_VARIANT_ASSETS[key];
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
 * Warms all modular Roman barracks variant textures into Phaser's TextureManager
 * during scene startup so placed barracks render immediately without swap flash.
 */
export function preloadBarracksVariantTextures(
  textures: Phaser.Textures.TextureManager | undefined,
): void {
  if (!textures) return;
  const keys = Object.keys(BARRACKS_VARIANT_ASSETS) as BarracksVariantKey[];
  for (let i = 0; i < keys.length; i++) {
    ensureBarracksVariantTexture(textures, keys[i]);
  }
}
