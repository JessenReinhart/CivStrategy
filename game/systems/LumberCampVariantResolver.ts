import type Phaser from 'phaser';

import lumberCampRomanVillage01 from '../../assets/textures/generated/variants/lumber_camp_roman_village_01';
import lumberCampRomanVillage02 from '../../assets/textures/generated/variants/lumber_camp_roman_village_02';
import lumberCampRomanVillage03 from '../../assets/textures/generated/variants/lumber_camp_roman_village_03';
import lumberCampRomanTown01 from '../../assets/textures/generated/variants/lumber_camp_roman_town_01';
import lumberCampRomanTown02 from '../../assets/textures/generated/variants/lumber_camp_roman_town_02';
import lumberCampRomanTown03 from '../../assets/textures/generated/variants/lumber_camp_roman_town_03';

import { Age } from '../../types';
import { applyNearestTextureFilter } from '../utils/crispSpriteTexture';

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

function hashVariantSeed(seed: number, text: string): number {
  let h = (2166136261 ^ seed) >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/**
 * Deterministically picks a modular Roman Lumber Camp variant key from
 * `assets/textures/generated/lumber-camp-manifest.json` based on map seed,
 * snapped world coordinates, owner, and age tier (Village timber woodcutter
 * sheds -> Town+ Roman stone-plinth sawmills & timber yards).
 */
export function resolveLumberCampVariantKey(input: LumberCampVariantInput): LumberCampVariantKey {
  const key = `${Math.round(input.x)}:${Math.round(input.y)}:${input.owner}`;
  const hash = hashVariantSeed(input.mapSeed, key);

  if (input.age === Age.VILLAGE) {
    return VILLAGE_LUMBER_CAMP_VARIANTS[hash % VILLAGE_LUMBER_CAMP_VARIANTS.length];
  }
  return TOWN_LUMBER_CAMP_VARIANTS[hash % TOWN_LUMBER_CAMP_VARIANTS.length];
}

const pendingLoadsByManager = new WeakMap<
  Phaser.Textures.TextureManager,
  Map<LumberCampVariantKey, Array<() => void>>
>();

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
  if (!textures) return false;
  if (textures.exists(key)) return true;

  const assetUrl = LUMBER_CAMP_VARIANT_ASSETS[key];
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
 * Warms all modular Roman lumber camp variant textures into Phaser's
 * TextureManager during scene startup so placed camps render immediately
 * without swap flash.
 */
export function preloadLumberCampVariantTextures(
  textures: Phaser.Textures.TextureManager | undefined,
): void {
  if (!textures) return;
  const keys = Object.keys(LUMBER_CAMP_VARIANT_ASSETS) as LumberCampVariantKey[];
  for (let i = 0; i < keys.length; i++) {
    ensureLumberCampVariantTexture(textures, keys[i]);
  }
}
