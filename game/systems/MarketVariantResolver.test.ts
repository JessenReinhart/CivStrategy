import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
      },
    },
    Textures: {
      FilterMode: {
        NEAREST: 1,
      },
    },
  },
}));

import { Age, BuildingType } from '../../types';
import {
  ensureMarketVariantTexture,
  MARKET_VARIANT_ASSETS,
  resolveMarketVariantKey,
  TOWN_MARKET_VARIANTS,
  VILLAGE_MARKET_VARIANTS,
  type MarketVariantKey,
} from './MarketVariantResolver';
import { EntityFactory } from './EntityFactory';

function decodeBase64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

describe('MarketVariantResolver (Living City Phase 2 #583)', () => {
  it('resolves deterministic Village vs Town+ market variants and covers every variant', () => {
    const villageSeen = new Set<string>();
    const townSeen = new Set<string>();

    for (let i = 0; i < 40; i++) {
      const x = 200 + i * 73;
      const y = 300 + i * 41;
      const vKey = resolveMarketVariantKey({ mapSeed: 116, x, y, owner: 0, age: Age.VILLAGE });
      expect(VILLAGE_MARKET_VARIANTS).toContain(vKey);
      villageSeen.add(vKey);

      const tKey = resolveMarketVariantKey({ mapSeed: 116, x, y, owner: 0, age: Age.TOWN });
      expect(TOWN_MARKET_VARIANTS).toContain(tKey);
      townSeen.add(tKey);

      const cityKey = resolveMarketVariantKey({ mapSeed: 116, x, y, owner: 0, age: Age.CITY_STATE });
      expect(cityKey).toBe(tKey);
    }

    expect(villageSeen.size).toBe(VILLAGE_MARKET_VARIANTS.length);
    expect(townSeen.size).toBe(TOWN_MARKET_VARIANTS.length);
  });

  it('remains stable under sub-pixel coordinate jitter', () => {
    const a = resolveMarketVariantKey({ mapSeed: 4242, x: 512.2, y: 384.4, owner: 0, age: Age.TOWN });
    const b = resolveMarketVariantKey({ mapSeed: 4242, x: 511.8, y: 383.9, owner: 0, age: Age.TOWN });
    expect(a).toBe(b);
  });

  it('embeds valid 128x128 PNG data URIs for all 4 market variants', () => {
    const entries = Object.entries(MARKET_VARIANT_ASSETS);
    expect(entries).toHaveLength(4);

    for (const [, dataUri] of entries) {
      expect(dataUri.startsWith('data:image/png;base64,')).toBe(true);
      const raw = decodeBase64ToBytes(dataUri.slice('data:image/png;base64,'.length));
      // PNG magic signature
      expect(Array.from(raw.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
      // IHDR width & height at bytes 16..23
      const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
      expect(view.getUint32(16, false)).toBe(128);
      expect(view.getUint32(20, false)).toBe(128);
    }
  });

  it('deduplicates async texture loads and applies nearest-neighbor filtering on completion', () => {
    const registered = new Set<string>();
    const setFilter = vi.fn();
    const textures = {
      exists: (k: string) => registered.has(k),
      addImage: vi.fn((k: string) => {
        registered.add(k);
      }),
      get: vi.fn(() => ({ setFilter })),
    } as unknown as Phaser.Textures.TextureManager;

    const originalImage = globalThis.Image;
    const tracker: { current: { onload?: () => void; src?: string } | null } = { current: null };
    globalThis.Image = class FakeImage {
      onload?: () => void;
      onerror?: () => void;
      set src(v: string) {
        this._src = v;
        tracker.current = this;
      }
      get src() {
        return this._src;
      }
      private _src = '';
    } as unknown as typeof Image;

    try {
      const cb1 = vi.fn();
      const cb2 = vi.fn();
      const key: MarketVariantKey = 'market_roman_town_01';

      expect(ensureMarketVariantTexture(textures, key, cb1)).toBe(false);
      expect(ensureMarketVariantTexture(textures, key, cb2)).toBe(false);
      expect(tracker.current?.src?.startsWith('data:image/png;base64,')).toBe(true);

      tracker.current?.onload?.();
      expect(cb1).toHaveBeenCalledTimes(1);
      expect(cb2).toHaveBeenCalledTimes(1);
      expect(setFilter).toHaveBeenCalledTimes(1);
      expect(ensureMarketVariantTexture(textures, key)).toBe(true);
    } finally {
      globalThis.Image = originalImage;
    }
  });

  it('upgrades active Market buildings to Town variants when EntityFactory refreshes owner age variants', () => {
    const loadedTextures = new Set<string>([
      'market_roman_village_01',
      'market_roman_village_02',
      'market_roman_town_01',
      'market_roman_town_02',
    ]);
    const sprite = {
      active: true,
      width: 128,
      setTexture: vi.fn(),
      setScale: vi.fn(),
    };
    const data = new Map<string, unknown>([
      ['hp', 200],
      ['owner', 0],
      ['def', { type: BuildingType.MARKET }],
    ]);
    const marketBuilding = {
      active: true,
      x: 420,
      y: 360,
      getData: (k: string) => data.get(k),
      setData: (k: string, v: unknown) => data.set(k, v),
      visual: { getData: (k: string) => (k === 'buildingSprite' ? sprite : undefined) },
    };

    const scene = {
      mapSeed: 116,
      textures: { exists: (k: string) => loadedTextures.has(k) },
      buildings: { getChildren: () => [marketBuilding] },
      events: { on: vi.fn(), once: vi.fn(), off: vi.fn() },
      game: { events: { on: vi.fn(), off: vi.fn(), emit: vi.fn() } },
    } as unknown as import('../MainScene').MainScene;

    const factory = new EntityFactory(scene);
    factory.refreshHouseVariantsForOwner(0, Age.TOWN);

    const expectedKey = resolveMarketVariantKey({ mapSeed: 116, x: 420, y: 360, owner: 0, age: Age.TOWN });
    expect(TOWN_MARKET_VARIANTS).toContain(expectedKey);
    expect(data.get('marketVariantKey')).toBe(expectedKey);
    expect(sprite.setTexture).toHaveBeenCalledWith(expectedKey);
    expect(sprite.setScale).toHaveBeenCalled();
  });
});
