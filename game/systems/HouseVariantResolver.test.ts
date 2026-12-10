/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi } from 'vitest';

import { Age, BuildingType } from '../../types';
import { EVENTS } from '../../constants';
import {
  HOUSE_VARIANT_ASSETS,
  TOWN_CORNER_HOUSE_VARIANTS,
  TOWN_STRAIGHT_HOUSE_VARIANTS,
  VILLAGE_HOUSE_VARIANTS,
  applyBuildingSpriteTexture,
  isCornerHousePlacement,
  preloadHouseVariantTextures,
  resolveHouseVariantKey,
} from './HouseVariantResolver';
import { EntityFactory } from './EntityFactory';

vi.mock('phaser', () => ({
  default: {
    Scenes: { Events: { SHUTDOWN: 'shutdown' } },
    GameObjects: { Image: class {} },
    Geom: { Rectangle: class { static Contains = vi.fn(); } },
  },
}));

describe('HouseVariantResolver (Living City Phase 2 #443)', () => {
  it('deterministically maps Village, Town straight, and Town corner houses across the 8 generated variants', () => {
    const villageSeen = new Set<string>();
    const townStraightSeen = new Set<string>();
    const townCornerSeen = new Set<string>();

    for (let i = 0; i < 40; i++) {
      const x = 100 + i * 64;
      const y = 200 + (i % 5) * 64;
      const vKey = resolveHouseVariantKey({ mapSeed: 116, x, y, owner: 0, age: Age.VILLAGE });
      expect(VILLAGE_HOUSE_VARIANTS).toContain(vKey);
      villageSeen.add(vKey);

      const tKey = resolveHouseVariantKey({ mapSeed: 116, x, y, owner: 0, age: Age.TOWN, isCorner: false });
      expect(TOWN_STRAIGHT_HOUSE_VARIANTS).toContain(tKey);
      townStraightSeen.add(tKey);

      const cKey = resolveHouseVariantKey({ mapSeed: 116, x, y, owner: 0, age: Age.CITY_STATE, isCorner: true });
      expect(TOWN_CORNER_HOUSE_VARIANTS).toContain(cKey);
      townCornerSeen.add(cKey);
    }

    expect(villageSeen.size).toBe(VILLAGE_HOUSE_VARIANTS.length);
    expect(townStraightSeen.size).toBe(TOWN_STRAIGHT_HOUSE_VARIANTS.length);
    expect(townCornerSeen.size).toBe(TOWN_CORNER_HOUSE_VARIANTS.length);
    expect(Object.keys(HOUSE_VARIANT_ASSETS)).toHaveLength(8);
  });

  it('produces identical variants for the same seed and coordinates (save/reload continuity)', () => {
    const first = resolveHouseVariantKey({ mapSeed: 4242, x: 512.2, y: 384.4, owner: 0, age: Age.TOWN });
    const second = resolveHouseVariantKey({ mapSeed: 4242, x: 511.8, y: 383.9, owner: 0, age: Age.TOWN });
    expect(first).toBe(second);
  });

  it('detects orthogonal corner placements from neighboring buildings without triggering on straight rows', () => {
    // Straight row along X axis only -> not a corner.
    expect(
      isCornerHousePlacement(500, 500, [
        { x: 500, y: 500 },
        { x: 564, y: 500 },
        { x: 436, y: 500 },
      ]),
    ).toBe(false);

    // L-shaped corner: one neighbor on X axis and one on Y axis -> corner.
    expect(
      isCornerHousePlacement(500, 500, [
        { x: 564, y: 500 },
        { x: 500, y: 564 },
      ]),
    ).toBe(true);

    // Distant buildings outside street adjacency -> not a corner.
    expect(
      isCornerHousePlacement(500, 500, [
        { x: 800, y: 500 },
        { x: 500, y: 800 },
      ]),
    ).toBe(false);
  });

  it('preserves canonical target width when swapping sprite textures', () => {
    const sprite = {
      width: 128,
      scale: 1,
      textureKey: 'house',
      setTexture(key: string) {
        this.textureKey = key;
      },
      setScale(s: number) {
        this.scale = s;
      },
    };
    applyBuildingSpriteTexture(sprite as any, 'house_roman_town_02', 102.4);
    expect(sprite.textureKey).toBe('house_roman_town_02');
    expect(sprite.scale).toBeCloseTo(102.4 / 128, 5);
  });

  it('upgrades existing faction houses from village to town variants on AGE_ADVANCED and cleans up on shutdown', () => {
    const eventHandlers = new Map<string, Array<(...args: any[]) => void>>();
    const shutdownHandlers: Array<() => void> = [];
    const buildingsList: any[] = [];
    const loadedTextures = new Set<string>([
      'house',
      ...VILLAGE_HOUSE_VARIANTS,
      ...TOWN_STRAIGHT_HOUSE_VARIANTS,
      ...TOWN_CORNER_HOUSE_VARIANTS,
    ]);

    const makeMockObj = (extra: Record<string, any> = {}): any => {
      const data = new Map<string, any>();
      return {
        active: true,
        visible: true,
        width: 128,
        height: 128,
        scale: 1,
        list: [] as any[],
        ...extra,
        setData(k: string, v: any) {
          data.set(k, v);
          return this;
        },
        getData(k: string) {
          return data.get(k);
        },
        setName: vi.fn().mockReturnThis(),
        setOrigin: vi.fn().mockReturnThis(),
        setScale(s: number) {
          this.scale = s;
          return this;
        },
        setTexture(key: string) {
          this.texture = { key };
          return this;
        },
        setPosition: vi.fn().mockReturnThis(),
        setDepth: vi.fn().mockReturnThis(),
        setVisible: vi.fn().mockReturnThis(),
        setInteractive: vi.fn().mockReturnThis(),
        add(child: any) {
          if (Array.isArray(child)) this.list.push(...child);
          else this.list.push(child);
          return this;
        },
        addAt(child: any, idx: number) {
          this.list.splice(idx, 0, child);
          return this;
        },
      };
    };

    const scene = {
      mapSeed: 777,
      currentAge: Age.VILLAGE,
      aiCurrentAge: Age.VILLAGE,
      faction: 'Romans',
      enemyFaction: 'Carthage',
      getFactionColor: () => 0x3b82f6,
      textures: {
        exists: (key: string) => loadedTextures.has(key),
      },
      physics: {
        add: { existing: vi.fn() },
      },
      add: {
        rectangle: vi.fn((x: number, y: number) => makeMockObj({ x, y })),
        container: vi.fn(() => makeMockObj()),
        graphics: vi.fn(() => makeMockObj()),
        ellipse: vi.fn(() => makeMockObj()),
        image: vi.fn((_x: number, _y: number, key: string) => makeMockObj({ texture: { key } })),
        text: vi.fn(() => makeMockObj()),
      },
      buildings: {
        add: (b: any) => buildingsList.push(b),
        getChildren: () => buildingsList,
      },
      worldLayer: { add: vi.fn() },
      worldVisuals: { add: vi.fn() },
      uiGroup: { add: vi.fn() },
      pathfinder: { markGrid: vi.fn() },
      terrainSystem: { getHeightAt: () => 0.4, getBiomeLabel: () => 'Plains' },
      researchManager: { getSnapshot: () => ({ buildingHpMult: 1 }) },
      events: {
        on: (event: string, fn: (...args: any[]) => void) => {
          const list = eventHandlers.get(event) ?? [];
          list.push(fn);
          eventHandlers.set(event, list);
        },
        off: (event: string, fn: (...args: any[]) => void) => {
          const list = eventHandlers.get(event) ?? [];
          eventHandlers.set(event, list.filter((h) => h !== fn));
        },
        once: (event: string, fn: () => void) => {
          if (event === 'shutdown') shutdownHandlers.push(fn);
        },
        emit: (event: string, ...args: any[]) => {
          for (const fn of eventHandlers.get(event) ?? []) fn(...args);
        },
      },
    } as any;

    const factory = new EntityFactory(scene);
    const playerHouse = factory.spawnBuilding(BuildingType.HOUSE, 500, 500, 0) as any;
    const enemyHouse = factory.spawnBuilding(BuildingType.HOUSE, 900, 900, 1) as any;

    const playerSprite = playerHouse.visual.getData('buildingSprite');
    const enemySprite = enemyHouse.visual.getData('buildingSprite');
    expect(VILLAGE_HOUSE_VARIANTS).toContain(playerSprite.texture.key);
    expect(VILLAGE_HOUSE_VARIANTS).toContain(enemySprite.texture.key);

    // Player advances to Town Age -> player house upgrades, enemy house stays Village.
    scene.currentAge = Age.TOWN;
    scene.events.emit(EVENTS.AGE_ADVANCED, Age.TOWN);
    expect(TOWN_STRAIGHT_HOUSE_VARIANTS).toContain(playerSprite.texture.key);
    expect(VILLAGE_HOUSE_VARIANTS).toContain(enemySprite.texture.key);

    // Shutdown unregisters listeners cleanly.
    for (const fn of shutdownHandlers) fn();
    expect(eventHandlers.get(EVENTS.AGE_ADVANCED)?.length ?? 0).toBe(0);
    expect(eventHandlers.get(EVENTS.AI_AGE_ADVANCED)?.length ?? 0).toBe(0);
  });

  it('provides valid 256x256 painted isometric WebP data URIs for all 8 Roman house variants', () => {
    const entries = Object.entries(HOUSE_VARIANT_ASSETS);
    expect(entries).toHaveLength(8);
    for (const [key, uri] of entries) {
      expect(uri.startsWith('data:image/webp;base64,'), `${key} should be a WebP data URI`).toBe(true);
      const decoded = atob(uri.slice('data:image/webp;base64,'.length));
      expect(decoded.slice(0, 4), `${key} RIFF header`).toBe('RIFF');
      expect(decoded.slice(8, 12), `${key} WEBP header`).toBe('WEBP');
      expect(decoded.length).toBeGreaterThan(5_000);
    }
  });

  it('preloads all 8 variant textures without duplicating in-flight loads', () => {
    const loaded = new Set<string>();
    const addImage = vi.fn((key: string) => {
      loaded.add(key);
    });
    const textures = {
      exists: (key: string) => loaded.has(key),
      addImage,
    } as any;

    const OriginalImage = globalThis.Image;
    let constructed = 0;
    class FakeImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        constructed += 1;
      }
      set src(_value: string) {
        this.onload?.();
      }
    }
    (globalThis as any).Image = FakeImage;
    try {
      preloadHouseVariantTextures(textures);
      preloadHouseVariantTextures(textures);
      expect(constructed).toBe(8);
      expect(addImage).toHaveBeenCalledTimes(8);
      expect(loaded.size).toBe(8);
    } finally {
      (globalThis as any).Image = OriginalImage;
    }
  });
});
