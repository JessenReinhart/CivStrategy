/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest';
import {
  ensureVariantTexture,
  hashVariantPlacement,
  preloadVariantTextures,
} from './variantTextureLoader';
import {
  applyBuildingSpriteTexture,
  isCornerHousePlacement,
} from './HouseVariantResolver';

describe('variantTextureLoader', () => {
  it('sanitizes non-finite seed/coordinates deterministically in hashVariantPlacement', () => {
    const cleanZero = hashVariantPlacement(0, 0, 0, 0);
    expect(hashVariantPlacement(Number.NaN, Number.POSITIVE_INFINITY, Number.NaN, Number.NEGATIVE_INFINITY)).toBe(cleanZero);
    expect(hashVariantPlacement(116, 100.2, 200.4, 0)).toBe(hashVariantPlacement(116, 99.8, 199.6, 0));
  });

  it('guards missing/malformed TextureManager and isolates throwing onLoaded callbacks while clearing Image handlers', () => {
    expect(ensureVariantTexture(undefined, 'k1', 'data:image/webp;base64,AA')).toBe(false);
    expect(ensureVariantTexture({} as any, 'k1', 'data:image/webp;base64,AA')).toBe(false);
    preloadVariantTextures({} as any, { k1: 'data:image/webp;base64,AA' });

    const loaded = new Set<string>();
    const textures = {
      exists: (key: string) => loaded.has(key),
      addImage: vi.fn((key: string) => {
        loaded.add(key);
      }),
    } as any;

    const createdImages: FakeImage[] = [];
    const OriginalImage = globalThis.Image;
    class FakeImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      src = '';
      constructor() {
        createdImages.push(this);
      }
    }
    (globalThis as any).Image = FakeImage;

    try {
      const firstCb = vi.fn(() => {
        throw new Error('stale building destroyed');
      });
      const secondCb = vi.fn();

      expect(ensureVariantTexture(textures, 'k1', 'data:image/webp;base64,AA', { onLoaded: firstCb })).toBe(false);
      expect(ensureVariantTexture(textures, 'k1', 'data:image/webp;base64,AA', { onLoaded: secondCb })).toBe(false);
      expect(createdImages).toHaveLength(1);

      createdImages[0].onload?.();
      expect(firstCb).toHaveBeenCalledTimes(1);
      expect(secondCb).toHaveBeenCalledTimes(1);
      // Handlers cleared on settlement to prevent closure retention
      expect(createdImages[0].onload).toBeNull();
      expect(createdImages[0].onerror).toBeNull();
    } finally {
      (globalThis as any).Image = OriginalImage;
    }
  });

  it('clears Image handlers on onerror and allows clean retry after a transient failure', () => {
    const loaded = new Set<string>();
    const textures = {
      exists: (key: string) => loaded.has(key),
      addImage: vi.fn((key: string) => {
        loaded.add(key);
      }),
    } as any;

    const createdImages: FakeImage[] = [];
    const OriginalImage = globalThis.Image;
    class FakeImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      src = '';
      constructor() {
        createdImages.push(this);
      }
    }
    (globalThis as any).Image = FakeImage;

    try {
      const cb = vi.fn();
      ensureVariantTexture(textures, 'k_retry', 'data:image/webp;base64,AA', { onLoaded: cb });
      createdImages[0].onerror?.();
      expect(createdImages[0].onload).toBeNull();
      expect(createdImages[0].onerror).toBeNull();
      expect(cb).not.toHaveBeenCalled();

      // Retry starts a fresh Image load and succeeds
      ensureVariantTexture(textures, 'k_retry', 'data:image/webp;base64,AA', { onLoaded: cb });
      expect(createdImages).toHaveLength(2);
      createdImages[1].onload?.();
      expect(cb).toHaveBeenCalledTimes(1);
    } finally {
      (globalThis as any).Image = OriginalImage;
    }
  });

  it('guards isCornerHousePlacement and applyBuildingSpriteTexture against destroyed sprites and non-finite inputs', () => {
    expect(isCornerHousePlacement(Number.NaN, 500, [{ x: 564, y: 500 }, { x: 500, y: 564 }])).toBe(false);

    const destroyedSprite = {
      active: false,
      width: 128,
      setTexture: vi.fn(),
      setScale: vi.fn(),
    };
    applyBuildingSpriteTexture(destroyedSprite as any, 'house_roman_town_01', 100);
    expect(destroyedSprite.setTexture).not.toHaveBeenCalled();
    expect(destroyedSprite.setScale).not.toHaveBeenCalled();

    const activeSprite = {
      active: true,
      width: 128,
      setTexture: vi.fn(),
      setScale: vi.fn(),
    };
    applyBuildingSpriteTexture(activeSprite as any, 'house_roman_town_01', Number.NaN);
    applyBuildingSpriteTexture(activeSprite as any, 'house_roman_town_01', 0);
    expect(activeSprite.setTexture).not.toHaveBeenCalled();
    expect(activeSprite.setScale).not.toHaveBeenCalled();
  });
});
