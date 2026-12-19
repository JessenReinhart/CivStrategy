import type Phaser from 'phaser';
import { applyNearestTextureFilter } from '../utils/crispSpriteTexture';

export interface EnsureVariantTextureOptions {
  /** Apply Phaser nearest-neighbor filtering after registration (for pixel-art variants). */
  readonly nearestFilter?: boolean;
  /** Optional callback invoked once the texture is registered in `textures`. */
  readonly onLoaded?: () => void;
}

const pendingLoadsByManager = new WeakMap<
  Phaser.Textures.TextureManager,
  Map<string, Array<() => void>>
>();

/**
 * Computes a deterministic 32-bit FNV-1a hash from map seed and snapped building
 * placement coordinates so save/reload always selects the same visual variant.
 * Non-finite inputs are sanitized to 0 to keep hashing reproducible.
 */
export function hashVariantPlacement(
  mapSeed: number,
  x: number,
  y: number,
  owner: number,
): number {
  const safeSeed = Number.isFinite(mapSeed) ? mapSeed : 0;
  const safeX = Number.isFinite(x) ? Math.round(x) : 0;
  const safeY = Number.isFinite(y) ? Math.round(y) : 0;
  const safeOwner = Number.isFinite(owner) ? owner : 0;
  const text = `${safeX}:${safeY}:${safeOwner}`;

  let h = (2166136261 ^ safeSeed) >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/**
 * Ensures a building variant texture is registered with Phaser's TextureManager.
 * Returns `true` immediately when already loaded; otherwise deduplicates the
 * asynchronous Image load per TextureManager, clears DOM handler references on
 * settlement to prevent closure leaks, and isolates queued callbacks so one
 * stale building cannot block other buildings awaiting the same texture.
 */
export function ensureVariantTexture(
  textures: Phaser.Textures.TextureManager | undefined,
  key: string,
  assetUrl: string | undefined,
  options: EnsureVariantTextureOptions = {},
): boolean {
  if (!textures || typeof textures.exists !== 'function') return false;
  if (textures.exists(key)) return true;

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
    if (options.onLoaded) existingCallbacks.push(options.onLoaded);
    return false;
  }

  const callbacks: Array<() => void> = options.onLoaded ? [options.onLoaded] : [];
  pendingForManager.set(key, callbacks);

  const img = new Image();
  img.onload = () => {
    img.onload = null;
    img.onerror = null;
    const queued = pendingForManager?.get(key) ?? [];
    pendingForManager?.delete(key);
    try {
      if (!textures.exists(key) && typeof textures.addImage === 'function') {
        textures.addImage(key, img);
      }
    } catch {
      return;
    }
    if (!textures.exists(key)) return;

    if (options.nearestFilter && typeof textures.get === 'function') {
      applyNearestTextureFilter(textures.get(key));
    }
    for (let i = 0; i < queued.length; i++) {
      try {
        queued[i]();
      } catch {
        // Isolate stale/destroyed listener failures so sibling buildings still update.
      }
    }
  };
  img.onerror = () => {
    img.onload = null;
    img.onerror = null;
    pendingForManager?.delete(key);
  };
  img.src = assetUrl;
  return false;
}

/**
 * Warms all variant textures in `assets` into Phaser's TextureManager during
 * scene startup so placed buildings render immediately without a swap flash.
 */
export function preloadVariantTextures(
  textures: Phaser.Textures.TextureManager | undefined,
  assets: Readonly<Record<string, string>>,
  nearestFilter = false,
): void {
  if (!textures || typeof textures.exists !== 'function') return;
  const keys = Object.keys(assets);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    ensureVariantTexture(textures, key, assets[key], { nearestFilter });
  }
}
