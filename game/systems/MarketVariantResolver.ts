import type Phaser from 'phaser';

import marketRomanVillage01 from '../../assets/textures/generated/variants/market_roman_village_01';
import marketRomanVillage02 from '../../assets/textures/generated/variants/market_roman_village_02';
import marketRomanTown01 from '../../assets/textures/generated/variants/market_roman_town_01';
import marketRomanTown02 from '../../assets/textures/generated/variants/market_roman_town_02';

import { Age } from '../../types';
import { applyNearestTextureFilter } from '../utils/crispSpriteTexture';

export const VILLAGE_MARKET_VARIANTS = [
  'market_roman_village_01',
  'market_roman_village_02',
] as const;

export const TOWN_MARKET_VARIANTS = [
  'market_roman_town_01',
  'market_roman_town_02',
] as const;

export type MarketVariantKey =
  | (typeof VILLAGE_MARKET_VARIANTS)[number]
  | (typeof TOWN_MARKET_VARIANTS)[number];

export const MARKET_VARIANT_ASSETS: Record<MarketVariantKey, string> = {
  market_roman_village_01: marketRomanVillage01,
  market_roman_village_02: marketRomanVillage02,
  market_roman_town_01: marketRomanTown01,
  market_roman_town_02: marketRomanTown02,
};

export interface MarketVariantInput {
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
 * Deterministically picks a modular Roman Market variant key from
 * `assets/textures/generated/market-manifest.json` based on map seed,
 * snapped world coordinates, owner, and age tier (Village stalls -> Town bazaars).
 */
export function resolveMarketVariantKey(input: MarketVariantInput): MarketVariantKey {
  const key = `${Math.round(input.x)}:${Math.round(input.y)}:${input.owner}`;
  const hash = hashVariantSeed(input.mapSeed, key);

  if (input.age === Age.VILLAGE) {
    return VILLAGE_MARKET_VARIANTS[hash % VILLAGE_MARKET_VARIANTS.length];
  }
  return TOWN_MARKET_VARIANTS[hash % TOWN_MARKET_VARIANTS.length];
}

const pendingLoadsByManager = new WeakMap<
  Phaser.Textures.TextureManager,
  Map<MarketVariantKey, Array<() => void>>
>();

/**
 * Ensures the given modular market variant texture is registered with Phaser's
 * TextureManager using nearest-neighbor filtering so crisp pixel art stays sharp.
 */
export function ensureMarketVariantTexture(
  textures: Phaser.Textures.TextureManager | undefined,
  key: MarketVariantKey,
  onLoaded?: () => void,
): boolean {
  if (!textures) return false;
  if (textures.exists(key)) return true;

  const assetUrl = MARKET_VARIANT_ASSETS[key];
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
 * Warms all modular Roman market variant textures into Phaser's TextureManager
 * during scene startup so placed markets render immediately without swap flash.
 */
export function preloadMarketVariantTextures(
  textures: Phaser.Textures.TextureManager | undefined,
): void {
  if (!textures) return;
  const keys = Object.keys(MARKET_VARIANT_ASSETS) as MarketVariantKey[];
  for (let i = 0; i < keys.length; i++) {
    ensureMarketVariantTexture(textures, keys[i]);
  }
}
