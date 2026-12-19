import type Phaser from 'phaser';

import farmRomanVillage01 from '../../assets/textures/generated/variants/farm_roman_village_01';
import farmRomanVillage02 from '../../assets/textures/generated/variants/farm_roman_village_02';
import farmRomanVillage03 from '../../assets/textures/generated/variants/farm_roman_village_03';
import farmRomanTown01 from '../../assets/textures/generated/variants/farm_roman_town_01';
import farmRomanTown02 from '../../assets/textures/generated/variants/farm_roman_town_02';
import farmRomanTown03 from '../../assets/textures/generated/variants/farm_roman_town_03';

import { Age } from '../../types';
import {
  ensureVariantTexture,
  hashVariantPlacement,
  preloadVariantTextures,
} from './variantTextureLoader';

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

/**
 * Deterministically picks a modular Roman Farmstead variant key from
 * `assets/textures/generated/farm-manifest.json` based on map seed,
 * snapped world coordinates, owner, and age tier (Village thatched farmsteads ->
 * Town+ villa-rustica stone granary estates).
 */
export function resolveFarmVariantKey(input: FarmVariantInput): FarmVariantKey {
  const hash = hashVariantPlacement(input.mapSeed, input.x, input.y, input.owner);

  if (input.age === Age.VILLAGE) {
    return VILLAGE_FARM_VARIANTS[hash % VILLAGE_FARM_VARIANTS.length];
  }
  return TOWN_FARM_VARIANTS[hash % TOWN_FARM_VARIANTS.length];
}

/**
 * Ensures the given modular farm variant texture is registered with Phaser's
 * TextureManager using nearest-neighbor filtering so crisp pixel art stays sharp.
 */
export function ensureFarmVariantTexture(
  textures: Phaser.Textures.TextureManager | undefined,
  key: FarmVariantKey,
  onLoaded?: () => void,
): boolean {
  return ensureVariantTexture(textures, key, FARM_VARIANT_ASSETS[key], {
    nearestFilter: true,
    onLoaded,
  });
}

/**
 * Warms all modular Roman farmstead variant textures into Phaser's TextureManager
 * during scene startup so placed farms render immediately without swap flash.
 */
export function preloadFarmVariantTextures(
  textures: Phaser.Textures.TextureManager | undefined,
): void {
  preloadVariantTextures(textures, FARM_VARIANT_ASSETS, true);
}
