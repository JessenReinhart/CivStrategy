import type Phaser from 'phaser';

import barracksRomanVillage01 from '../../assets/textures/generated/variants/barracks_roman_village_01';
import barracksRomanVillage02 from '../../assets/textures/generated/variants/barracks_roman_village_02';
import barracksRomanTown01 from '../../assets/textures/generated/variants/barracks_roman_town_01';
import barracksRomanTown02 from '../../assets/textures/generated/variants/barracks_roman_town_02';

import { Age } from '../../types';
import {
  ensureVariantTexture,
  hashVariantPlacement,
  preloadVariantTextures,
} from './variantTextureLoader';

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

/**
 * Deterministically picks a modular Roman Barracks variant key from
 * `assets/textures/generated/barracks-manifest.json` based on map seed,
 * snapped world coordinates, owner, and age tier (Village muster halls ->
 * Town+ stone castrum garrisons).
 */
export function resolveBarracksVariantKey(input: BarracksVariantInput): BarracksVariantKey {
  const hash = hashVariantPlacement(input.mapSeed, input.x, input.y, input.owner);

  if (input.age === Age.VILLAGE) {
    return VILLAGE_BARRACKS_VARIANTS[hash % VILLAGE_BARRACKS_VARIANTS.length];
  }
  return TOWN_BARRACKS_VARIANTS[hash % TOWN_BARRACKS_VARIANTS.length];
}

/**
 * Ensures the given modular barracks variant texture is registered with Phaser's
 * TextureManager using nearest-neighbor filtering so crisp pixel art stays sharp.
 */
export function ensureBarracksVariantTexture(
  textures: Phaser.Textures.TextureManager | undefined,
  key: BarracksVariantKey,
  onLoaded?: () => void,
): boolean {
  return ensureVariantTexture(textures, key, BARRACKS_VARIANT_ASSETS[key], {
    nearestFilter: true,
    onLoaded,
  });
}

/**
 * Warms all modular Roman barracks variant textures into Phaser's TextureManager
 * during scene startup so placed barracks render immediately without swap flash.
 */
export function preloadBarracksVariantTextures(
  textures: Phaser.Textures.TextureManager | undefined,
): void {
  preloadVariantTextures(textures, BARRACKS_VARIANT_ASSETS, true);
}
