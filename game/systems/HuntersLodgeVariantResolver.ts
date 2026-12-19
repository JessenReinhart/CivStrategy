import type Phaser from 'phaser';

import huntersLodgeRomanVillage01 from '../../assets/textures/generated/variants/hunters_lodge_roman_village_01';
import huntersLodgeRomanVillage02 from '../../assets/textures/generated/variants/hunters_lodge_roman_village_02';
import huntersLodgeRomanVillage03 from '../../assets/textures/generated/variants/hunters_lodge_roman_village_03';
import huntersLodgeRomanTown01 from '../../assets/textures/generated/variants/hunters_lodge_roman_town_01';
import huntersLodgeRomanTown02 from '../../assets/textures/generated/variants/hunters_lodge_roman_town_02';
import huntersLodgeRomanTown03 from '../../assets/textures/generated/variants/hunters_lodge_roman_town_03';

import { Age } from '../../types';
import {
  ensureVariantTexture,
  hashVariantPlacement,
  preloadVariantTextures,
} from './variantTextureLoader';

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

/**
 * Deterministically picks a modular Roman Hunter's Lodge variant key from
 * `assets/textures/generated/hunters-lodge-manifest.json` based on map seed,
 * snapped world coordinates, owner, and age tier (Village timber hunting
 * cabins -> Town+ Roman limestone & half-timber gamekeeper lodges).
 */
export function resolveHuntersLodgeVariantKey(input: HuntersLodgeVariantInput): HuntersLodgeVariantKey {
  const hash = hashVariantPlacement(input.mapSeed, input.x, input.y, input.owner);

  if (input.age === Age.VILLAGE) {
    return VILLAGE_HUNTERS_LODGE_VARIANTS[hash % VILLAGE_HUNTERS_LODGE_VARIANTS.length];
  }
  return TOWN_HUNTERS_LODGE_VARIANTS[hash % TOWN_HUNTERS_LODGE_VARIANTS.length];
}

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
  return ensureVariantTexture(textures, key, HUNTERS_LODGE_VARIANT_ASSETS[key], {
    nearestFilter: true,
    onLoaded,
  });
}

/**
 * Warms all modular Roman hunter's lodge variant textures into Phaser's
 * TextureManager during scene startup so placed lodges render immediately
 * without swap flash.
 */
export function preloadHuntersLodgeVariantTextures(
  textures: Phaser.Textures.TextureManager | undefined,
): void {
  preloadVariantTextures(textures, HUNTERS_LODGE_VARIANT_ASSETS, true);
}
