import type Phaser from 'phaser';

import marketRomanVillage01 from '../../assets/textures/generated/variants/market_roman_village_01';
import marketRomanVillage02 from '../../assets/textures/generated/variants/market_roman_village_02';
import marketRomanTown01 from '../../assets/textures/generated/variants/market_roman_town_01';
import marketRomanTown02 from '../../assets/textures/generated/variants/market_roman_town_02';

import { Age } from '../../types';
import {
  ensureVariantTexture,
  hashVariantPlacement,
  preloadVariantTextures,
} from './variantTextureLoader';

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

/**
 * Deterministically picks a modular Roman Market variant key from
 * `assets/textures/generated/market-manifest.json` based on map seed,
 * snapped world coordinates, owner, and age tier (Village stalls -> Town bazaars).
 */
export function resolveMarketVariantKey(input: MarketVariantInput): MarketVariantKey {
  const hash = hashVariantPlacement(input.mapSeed, input.x, input.y, input.owner);

  if (input.age === Age.VILLAGE) {
    return VILLAGE_MARKET_VARIANTS[hash % VILLAGE_MARKET_VARIANTS.length];
  }
  return TOWN_MARKET_VARIANTS[hash % TOWN_MARKET_VARIANTS.length];
}

/**
 * Ensures the given modular market variant texture is registered with Phaser's
 * TextureManager using nearest-neighbor filtering so crisp pixel art stays sharp.
 */
export function ensureMarketVariantTexture(
  textures: Phaser.Textures.TextureManager | undefined,
  key: MarketVariantKey,
  onLoaded?: () => void,
): boolean {
  return ensureVariantTexture(textures, key, MARKET_VARIANT_ASSETS[key], {
    nearestFilter: true,
    onLoaded,
  });
}

/**
 * Warms all modular Roman market variant textures into Phaser's TextureManager
 * during scene startup so placed markets render immediately without swap flash.
 */
export function preloadMarketVariantTextures(
  textures: Phaser.Textures.TextureManager | undefined,
): void {
  preloadVariantTextures(textures, MARKET_VARIANT_ASSETS, true);
}
