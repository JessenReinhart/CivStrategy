import { afterEach, describe, expect, it, vi } from 'vitest';
import type Phaser from 'phaser';

import { Age } from '../../types';
import {
  HUNTERS_LODGE_VARIANT_ASSETS,
  TOWN_HUNTERS_LODGE_VARIANTS,
  VILLAGE_HUNTERS_LODGE_VARIANTS,
  ensureHuntersLodgeVariantTexture,
  preloadHuntersLodgeVariantTextures,
  resolveHuntersLodgeVariantKey,
  type HuntersLodgeVariantKey,
} from './HuntersLodgeVariantResolver';

describe('HuntersLodgeVariantResolver', () => {
  const originalImage = globalThis.Image;

  afterEach(() => {
    globalThis.Image = originalImage;
    vi.restoreAllMocks();
  });

  it('deterministically resolves Village-age variants from map seed, coordinates, and owner', () => {
    const a = resolveHuntersLodgeVariantKey({ mapSeed: 12345, x: 420, y: 260, owner: 0, age: Age.VILLAGE });
    const b = resolveHuntersLodgeVariantKey({ mapSeed: 12345, x: 420.4, y: 259.6, owner: 0, age: Age.VILLAGE });
    expect(a).toBe(b);
    expect(VILLAGE_HUNTERS_LODGE_VARIANTS).toContain(a);

    const seen = new Set<HuntersLodgeVariantKey>();
    for (let i = 0; i < 36; i++) {
      seen.add(
        resolveHuntersLodgeVariantKey({
          mapSeed: 777,
          x: 100 + i * 64,
          y: 200 + i * 32,
          owner: 0,
          age: Age.VILLAGE,
        }),
      );
    }
    expect(seen.size).toBe(VILLAGE_HUNTERS_LODGE_VARIANTS.length);
  });

  it('evolves to Town-age Roman gamekeeper lodge variants in Town and City-State ages', () => {
    const base = { mapSeed: 99, x: 640, y: 480, owner: 0 };
    const village = resolveHuntersLodgeVariantKey({ ...base, age: Age.VILLAGE });
    const town = resolveHuntersLodgeVariantKey({ ...base, age: Age.TOWN });
    const cityState = resolveHuntersLodgeVariantKey({ ...base, age: Age.CITY_STATE });

    expect(VILLAGE_HUNTERS_LODGE_VARIANTS).toContain(village);
    expect(TOWN_HUNTERS_LODGE_VARIANTS).toContain(town);
    expect(cityState).toBe(town);
  });

  it('bundles valid base64 PNG data URLs for all 6 variants', () => {
    const keys = Object.keys(HUNTERS_LODGE_VARIANT_ASSETS) as HuntersLodgeVariantKey[];
    expect(keys).toHaveLength(6);
    for (const key of keys) {
      expect(HUNTERS_LODGE_VARIANT_ASSETS[key]).toMatch(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/);
    }
    expect(new Set(Object.values(HUNTERS_LODGE_VARIANT_ASSETS)).size).toBe(6);
  });

  it('deduplicates concurrent image loads, applies nearest filtering, and invokes all callbacks', () => {
    const createdImages: Array<{ src: string; onload?: () => void; onerror?: () => void }> = [];
    class MockImage {
      src = '';
      onload?: () => void;
      onerror?: () => void;
      constructor() {
        createdImages.push(this);
      }
    }
    globalThis.Image = MockImage as unknown as typeof Image;

    const registered = new Set<string>();
    const setFilter = vi.fn();
    const textures = {
      exists: vi.fn((key: string) => registered.has(key)),
      addImage: vi.fn((key: string) => {
        registered.add(key);
      }),
      get: vi.fn(() => ({ setFilter })),
    } as unknown as Phaser.Textures.TextureManager;

    const cb1 = vi.fn();
    const cb2 = vi.fn();

    expect(ensureHuntersLodgeVariantTexture(textures, 'hunters_lodge_roman_village_01', cb1)).toBe(false);
    expect(ensureHuntersLodgeVariantTexture(textures, 'hunters_lodge_roman_village_01', cb2)).toBe(false);
    expect(createdImages).toHaveLength(1);

    createdImages[0].onload?.();

    expect(cb1).toHaveBeenCalledTimes(1);
    expect(cb2).toHaveBeenCalledTimes(1);
    expect(setFilter).toHaveBeenCalledTimes(1);
    expect(ensureHuntersLodgeVariantTexture(textures, 'hunters_lodge_roman_village_01')).toBe(true);
  });

  it('preloads all 6 variants into Phaser TextureManager and tolerates undefined textures', () => {
    expect(() => preloadHuntersLodgeVariantTextures(undefined)).not.toThrow();

    const createdImages: Array<{ src: string }> = [];
    class MockImage {
      src = '';
      constructor() {
        createdImages.push(this);
      }
    }
    globalThis.Image = MockImage as unknown as typeof Image;

    const textures = {
      exists: vi.fn(() => false),
      addImage: vi.fn(),
      get: vi.fn(),
    } as unknown as Phaser.Textures.TextureManager;

    preloadHuntersLodgeVariantTextures(textures);
    expect(createdImages).toHaveLength(6);
  });
});
