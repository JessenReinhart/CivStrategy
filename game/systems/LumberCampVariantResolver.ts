import type Phaser from 'phaser';

import lumberCampRomanVillage01 from '../../assets/textures/generated/variants/lumber_camp_roman_village_01';
import lumberCampRomanVillage02 from '../../assets/textures/generated/variants/lumber_camp_roman_village_02';
import lumberCampRomanVillage03 from '../../assets/textures/generated/variants/lumber_camp_roman_village_03';
import lumberCampRomanTown01 from '../../assets/textures/generated/variants/lumber_camp_roman_town_01';
import lumberCampRomanTown02 from '../../assets/textures/generated/variants/lumber_camp_roman_town_02';
import lumberCampRomanTown03 from '../../assets/textures/generated/variants/lumber_camp_roman_town_03';

import { Age } from '../../types';
import {
  ensureVariantTexture,
  hashVariantPlacement,
  preloadVariantTextures,
} from './variantTextureLoader';

export const VILLAGE_LUMBER_CAMP_VARIANTS = [
  'lumber_camp_roman_village_01',
  'lumber_camp_roman_village_02',
  'lumber_camp_roman_village_03',
] as const;

export const TOWN_LUMBER_CAMP_VARIANTS = [
  'lumber_camp_roman_town_01',
  'lumber_camp_roman_town_02',
  'lumber_camp_roman_town_03',
] as const;

export type LumberCampVariantKey =
  | (typeof VILLAGE_LUMBER_CAMP_VARIANTS)[number]
  | (typeof TOWN_LUMBER_CAMP_VARIANTS)[number];

export const LUMBER_CAMP_VARIANT_ASSETS: Record<LumberCampVariantKey, string> = {
  lumber_camp_roman_village_01: lumberCampRomanVillage01,
  lumber_camp_roman_village_02: lumberCampRomanVillage02,
  lumber_camp_roman_village_03: lumberCampRomanVillage03,
  lumber_camp_roman_town_01: lumberCampRomanTown01,
  lumber_camp_roman_town_02: lumberCampRomanTown02,
  lumber_camp_roman_town_03: lumberCampRomanTown03,
};

export interface LumberCampVariantInput {
  readonly mapSeed: number;
  readonly x: number;
  readonly y: number;
  readonly owner: number;
  readonly age: Age;
}

/**
 * Deterministically picks a modular Roman Lumber Camp variant key from
 * `assets/textures/generated/lumber-camp-manifest.json` based on map seed,
 * snapped world coordinates, owner, and age tier (Village timber woodcutter
 * sheds -> Town+ Roman stone-plinth sawmills & timber yards).
 */
export function resolveLumberCampVariantKey(input: LumberCampVariantInput): LumberCampVariantKey {
  const hash = hashVariantPlacement(input.mapSeed, input.x, input.y, input.owner);

  if (input.age === Age.VILLAGE) {
    return VILLAGE_LUMBER_CAMP_VARIANTS[hash % VILLAGE_LUMBER_CAMP_VARIANTS.length];
  }
  return TOWN_LUMBER_CAMP_VARIANTS[hash % TOWN_LUMBER_CAMP_VARIANTS.length];
}

/**
 * Ensures the given modular lumber camp variant texture is registered with
 * Phaser's TextureManager using nearest-neighbor filtering so crisp pixel art
 * stays sharp.
 */
export function ensureLumberCampVariantTexture(
  textures: Phaser.Textures.TextureManager | undefined,
  key: LumberCampVariantKey,
  onLoaded?: () => void,
): boolean {
  return ensureVariantTexture(textures, key, LUMBER_CAMP_VARIANT_ASSETS[key], {
    nearestFilter: true,
    onLoaded,
  });
}

/**
 * Warms all modular Roman lumber camp variant textures into Phaser's
 * TextureManager during scene startup so placed camps render immediately
 * without swap flash.
 */
export function preloadLumberCampVariantTextures(
  textures: Phaser.Textures.TextureManager | undefined,
): void {
  preloadVariantTextures(textures, LUMBER_CAMP_VARIANT_ASSETS, true);
}
