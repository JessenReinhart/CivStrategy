/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { ContextualPropSystem, ENTRANCE_CLEARANCE_RADIUS, computeDesiredPropCount, resolveBuildingHealthTier, resolveProsperityTier } from './ContextualPropSystem';
import { PROPS_ATLAS_DATA_URI, PROPS_ATLAS_META } from '../../assets/textures/generated/propsAtlasData';
import { WORLD_CHARACTER_SCALE } from '../worldScale';
import { Age, BuildingType, MapMode, Season } from '../../types';
import type { MainScene } from '../MainScene';

vi.mock('phaser', () => ({
  default: {
    Scenes: { Events: { UPDATE: 'update', SHUTDOWN: 'shutdown' } },
  },
}));

const mockCtx = {
  fillStyle: '',
  imageSmoothingEnabled: true,
  fillRect: vi.fn(),
  drawImage: vi.fn(),
};

interface MockBuilding {
  x: number;
  y: number;
  getData: (key: string) => unknown;
}

interface MockSceneOptions {
  mapSeed?: number;
  waterLevel?: number;
  heightAt?: (x: number, y: number) => number;
  buildings?: MockBuilding[];
  stressTestConfig?: { city?: boolean; density?: string } | null;
  worldView?: { left: number; top: number; right: number; bottom: number };
}

function makeBuilding(
  type: BuildingType,
  x: number,
  y: number,
  owner = 0,
  hp = 100,
  extra: Record<string, unknown> = {},
): MockBuilding {
  return {
    x,
    y,
    getData: (key: string) => {
      if (key === 'hp') return hp;
      if (key === 'owner') return owner;
      if (key === 'def') return { type, width: extra.width ?? 64 };
      return extra[key];
    },
  };
}

function makeMockScene(options: MockSceneOptions = {}): MainScene {
  const bobs: any[] = [];
  const textures: Record<string, { frames: Record<string, unknown> }> = {};
  const heightFn = options.heightAt ?? (() => 0.45);
  const blitter = {
    visible: true,
    setDepth: vi.fn(),
    alpha: 1,
    setAlpha: vi.fn(function (this: any, a: number) {
      this.alpha = a;
    }),
    setVisible: vi.fn(function (this: any, v: boolean) {
      this.visible = v;
    }),
    destroy: vi.fn(),
    create: vi.fn((x: number, y: number, frame?: string) => {
      const bob = {
        x,
        y,
        tint: 0xffffff,
        frame: { name: frame ?? '__BASE' },
        setFrame: vi.fn(function (this: any, name: string) {
          this.frame.name = name;
        }),
      };
      bobs.push(bob);
      return bob;
    }),
  };

  const scene = {
    gameTime: 0,
    mapSeed: options.mapSeed ?? 12345,
    mapMode: MapMode.FIXED,
    mapWidth: 2048,
    mapHeight: 2048,
    stressTestConfig: options.stressTestConfig ?? null,
    worldLayer: { add: vi.fn() },
    cameras: {
      main: {
        worldView: options.worldView ?? { left: -2000, top: -2000, right: 4000, bottom: 4000 },
      },
    },
    terrainSystem: {
      getWaterLevel: () => options.waterLevel ?? 0.3,
      getHeightAt: (x: number, y: number) => heightFn(x, y),
    },
    buildings: {
      getChildren: () => options.buildings ?? [],
    },
    textures: {
      exists: (key: string) => key in textures,
      addCanvas: vi.fn((key: string, canvas: HTMLCanvasElement) => {
        if (key in textures) return textures[key];
        const frames: Record<string, unknown> = {};
        const texture = {
          key,
          source: canvas,
          frames,
          setFilter: vi.fn(),
          add: (name: string, _sourceIndex: number, x: number, y: number, w: number, h: number) => {
            frames[name] = { name, x, y, width: w, height: h };
          },
        };
        textures[key] = texture;
        return texture;
      }),
    },
    add: {
      blitter: vi.fn(() => blitter),
    },
    events: {
      on: vi.fn((event: string, handler: unknown) => {
        if (!(scene as any).__handlers[event]) (scene as any).__handlers[event] = [];
        (scene as any).__handlers[event].push(handler);
      }),
      once: vi.fn(),
      off: vi.fn(),
    },
  } as unknown as MainScene;

  (scene as any).__bobs = bobs;
  (scene as any).__blitter = blitter;
  (scene as any).__handlers = {};
  return scene;
}

function tickUpdate(scene: MainScene, system: ContextualPropSystem, deltaMs = 1000) {
  (scene as any).gameTime += deltaMs;
  const handler = (scene as any).__handlers['update']?.[0];
  if (typeof handler === 'function') handler.call(system, scene.gameTime, deltaMs);
}

describe('ContextualPropSystem (Living City Phase 3 #440)', () => {
  let scene: MainScene;
  let props: ContextualPropSystem;

  beforeEach(() => {
    vi.stubGlobal('document', {
      createElement: (tag: string) =>
        tag === 'canvas' ? { width: 0, height: 0, getContext: () => mockCtx } : {},
    });
  });

  afterEach(() => {
    props?.destroy();
    vi.unstubAllGlobals();
  });

  it('places curated contextual props around completed buildings and excludes walls', () => {
    scene = makeMockScene({
      buildings: [
        makeBuilding(BuildingType.MARKET, 500, 500, 0, 200),
        makeBuilding(BuildingType.FARM, 800, 500, 0, 150),
        makeBuilding(BuildingType.WALL, 650, 500, 0, 300),
      ],
    });
    props = new ContextualPropSystem(scene);
    tickUpdate(scene, props, 1000);

    const snapshot = props.getPropsSnapshot();
    expect(snapshot.length).toBeGreaterThanOrEqual(6);
    expect(props.getPropConfig(BuildingType.WALL)).toBeNull();
    expect(snapshot.some((p) => p.buildingType === BuildingType.WALL)).toBe(false);

    const marketProps = snapshot.filter((p) => p.buildingType === BuildingType.MARKET);
    const farmProps = snapshot.filter((p) => p.buildingType === BuildingType.FARM);
    expect(marketProps.length).toBeGreaterThanOrEqual(3);
    expect(farmProps.length).toBeGreaterThanOrEqual(3);
    for (const p of marketProps) {
      expect(p.frameKey).toMatch(/^(sack|crate|barrel|cart)_(01|02)$/);
    }
    for (const p of farmProps) {
      expect(p.frameKey).toMatch(/^(hay|fence|garden|sack)_(01|02)$/);
    }
  });

  it('produces identical prop placements across fresh instances with the same buildings and seed (save/reload continuity)', () => {
    const buildings = [
      makeBuilding(BuildingType.TOWN_CENTER, 600, 600, 0, 500),
      makeBuilding(BuildingType.HOUSE, 760, 600, 0, 120),
      makeBuilding(BuildingType.LUMBER_CAMP, 600, 780, 0, 150),
    ];

    const sceneA = makeMockScene({ mapSeed: 987654, buildings });
    const propsA = new ContextualPropSystem(sceneA);
    tickUpdate(sceneA, propsA, 1000);
    const snapA = propsA.getPropsSnapshot();
    propsA.destroy();

    const sceneB = makeMockScene({ mapSeed: 987654, buildings: [...buildings].reverse() });
    const propsB = new ContextualPropSystem(sceneB);
    tickUpdate(sceneB, propsB, 1000);
    const snapB = propsB.getPropsSnapshot();
    propsB.destroy();

    expect(snapA.length).toBeGreaterThan(0);
    expect(snapB).toEqual(snapA);
  });

  it('skips under-construction and destroyed buildings and cleans up props after demolition', () => {
    let houseHp = 120;
    let houseComplete = false;
    const house: MockBuilding = {
      x: 500,
      y: 500,
      getData: (key: string) => {
        if (key === 'hp') return houseHp;
        if (key === 'owner') return 0;
        if (key === 'constructionComplete') return houseComplete;
        if (key === 'def') return { type: BuildingType.HOUSE, width: 64 };
        return undefined;
      },
    };

    scene = makeMockScene({ buildings: [house] });
    props = new ContextualPropSystem(scene);

    // Under construction: zero props.
    tickUpdate(scene, props, 1000);
    expect(props.getPropCount()).toBe(0);

    // Construction finishes: props appear on next reconciliation.
    houseComplete = true;
    tickUpdate(scene, props, 1000);
    expect(props.getPropCount()).toBeGreaterThanOrEqual(2);

    // Building is demolished/destroyed: props are cleaned up and moved offscreen.
    houseHp = 0;
    tickUpdate(scene, props, 1000);
    expect(props.getPropCount()).toBe(0);
    expect(props.getVisiblePropCount()).toBe(0);
  });

  it('never places props in water and culls offscreen props outside camera worldView', () => {
    scene = makeMockScene({
      buildings: [makeBuilding(BuildingType.HOUSE, 500, 500, 0, 120)],
      waterLevel: 0.3,
      heightAt: (x) => (x < 500 ? 0.1 : 0.5),
      worldView: { left: -2000, top: -2000, right: 4000, bottom: 4000 },
    });
    props = new ContextualPropSystem(scene);
    tickUpdate(scene, props, 1000);

    const snapshot = props.getPropsSnapshot();
    expect(snapshot.length).toBeGreaterThan(0);
    for (const p of snapshot) {
      expect(p.x).toBeGreaterThanOrEqual(500);
    }
    expect(props.getVisiblePropCount()).toBe(snapshot.length);

    // Pan camera far away: all props must be culled offscreen.
    (scene as any).cameras.main.worldView = { left: 9000, top: 9000, right: 9800, bottom: 9600 };
    tickUpdate(scene, props, 16);
    expect(props.getVisiblePropCount()).toBe(0);
  });

  it('enforces the pooled MAX_PROPS budget and respects stressTestConfig.city === false', () => {
    const manyBuildings: MockBuilding[] = [];
    for (let i = 0; i < 200; i++) {
      const gx = 100 + (i % 14) * 140;
      const gy = 100 + Math.floor(i / 14) * 140;
      manyBuildings.push(makeBuilding(BuildingType.MARKET, gx, gy, 0, 200));
    }

    scene = makeMockScene({ buildings: manyBuildings });
    props = new ContextualPropSystem(scene);
    tickUpdate(scene, props, 1000);
    expect(props.getPropCount()).toBeLessThanOrEqual(420);
    expect(props.getPropCount()).toBeGreaterThan(100);

    // Disabling city in stressTestConfig hides the blitter immediately.
    (scene as any).stressTestConfig = { city: false };
    tickUpdate(scene, props, 16);
    expect((scene as any).__blitter.visible).toBe(false);
  });

  it('exports a valid painted WebP prop atlas and normalizes 512x512 source dimensions to world-character scale', () => {
    expect(PROPS_ATLAS_DATA_URI.startsWith('data:image/webp;base64,')).toBe(true);
    expect(PROPS_ATLAS_DATA_URI.length).toBeGreaterThan(1024);
    expect(PROPS_ATLAS_META.width).toBe(512);
    expect(PROPS_ATLAS_META.height).toBe(512);

    const mockSource = { width: PROPS_ATLAS_META.width, height: PROPS_ATLAS_META.height };
    scene = makeMockScene({ buildings: [makeBuilding(BuildingType.HOUSE, 300, 300, 0, 100)] });
    const texturesApi = (scene as any).textures;
    const baseExists = texturesApi.exists;
    texturesApi.exists = (key: string) => key === 'props-atlas' || baseExists(key);
    texturesApi.get = (key: string) => (key === 'props-atlas' ? { getSourceImage: () => mockSource } : undefined);
    texturesApi.remove = vi.fn();

    props = new ContextualPropSystem(scene);

    const addCanvasCall = texturesApi.addCanvas.mock.calls.find((call: unknown[]) => call[0] === 'props-atlas-world-scale');
    expect(addCanvasCall).toBeDefined();
    const canvas = addCanvasCall[1] as { width: number; height: number };
    expect(canvas.width).toBe(Math.round(PROPS_ATLAS_META.legacyWidth * WORLD_CHARACTER_SCALE));
    expect(canvas.height).toBe(Math.round(PROPS_ATLAS_META.legacyHeight * WORLD_CHARACTER_SCALE));
    expect(mockCtx.imageSmoothingEnabled).toBe(false);
    const createdTex = texturesApi.addCanvas.mock.results.find((r: { value?: { key?: string } }) => r.value?.key === 'props-atlas-world-scale')?.value;
    expect(createdTex?.setFilter).toHaveBeenCalledWith(1);
  });

  it('computes health tiers, prosperity tiers, and desired prop counts deterministically', () => {
    expect(resolveBuildingHealthTier(undefined, undefined)).toBe('healthy');
    expect(resolveBuildingHealthTier(80, 100)).toBe('healthy');
    expect(resolveBuildingHealthTier(50, 100)).toBe('damaged');
    expect(resolveBuildingHealthTier(25, 100)).toBe('critical');

    expect(resolveProsperityTier(undefined)).toBe('steady');
    expect(resolveProsperityTier(25)).toBe('struggling');
    expect(resolveProsperityTier(55)).toBe('steady');
    expect(resolveProsperityTier(80)).toBe('thriving');

    expect(computeDesiredPropCount(3, BuildingType.MARKET, 'healthy', 'steady')).toBe(3);
    expect(computeDesiredPropCount(3, BuildingType.MARKET, 'healthy', 'thriving')).toBe(4);
    expect(computeDesiredPropCount(3, BuildingType.MARKET, 'healthy', 'struggling')).toBe(2);
    expect(computeDesiredPropCount(4, BuildingType.MARKET, 'damaged', 'steady')).toBe(2);
    expect(computeDesiredPropCount(4, BuildingType.MARKET, 'critical', 'thriving')).toBe(0);
  });

  it('keeps emergent road cells clear and prefers roadside shoulders around markets', () => {
    // Horizontal paved avenue running south of the Market at y in [545, 575]
    const isRoad = (_x: number, y: number) => y >= 545 && y <= 575;
    scene = makeMockScene({
      buildings: [makeBuilding(BuildingType.MARKET, 500, 500, 0, 200, { maxHp: 200 })],
    });
    (scene as any).terrainSystem.getRoadTierAt = (x: number, y: number) => (isRoad(x, y) ? 3 : 0);
    (scene as any).terrainSystem.emergentRoads = {
      getStats: () => ({ wornCells: 0, dirtCells: 0, pavedCells: 12 }),
    };

    props = new ContextualPropSystem(scene);
    tickUpdate(scene, props, 1000);

    const snapshot = props.getPropsSnapshot();
    expect(snapshot.length).toBeGreaterThan(0);
    for (const p of snapshot) {
      expect(isRoad(p.x, p.y)).toBe(false);
    }
    // At least one market prop should frame the roadside shoulder adjacent to the avenue
    const hasRoadsideProp = snapshot.some((p) => Math.abs(p.y - 545) <= 32 || Math.abs(p.y - 575) <= 32);
    expect(hasRoadsideProp).toBe(true);
  });

  it('sheds props under siege damage and restores them deterministically when repaired', () => {
    let marketHp = 200;
    const market: MockBuilding = {
      x: 500,
      y: 500,
      getData: (key: string) => {
        if (key === 'hp') return marketHp;
        if (key === 'maxHp') return 200;
        if (key === 'owner') return 0;
        if (key === 'def') return { type: BuildingType.MARKET, width: 64, hp: 200 };
        return undefined;
      },
    };
    scene = makeMockScene({ buildings: [market] });
    props = new ContextualPropSystem(scene);

    tickUpdate(scene, props, 1000);
    const healthySnap = props.getPropsSnapshot();
    expect(healthySnap.length).toBeGreaterThanOrEqual(3);

    // Damaged (<= 50% HP): sheds props
    marketHp = 90;
    tickUpdate(scene, props, 1000);
    const damagedCount = props.getPropCount();
    expect(damagedCount).toBeGreaterThanOrEqual(1);
    expect(damagedCount).toBeLessThan(healthySnap.length);

    // Critical (<= 25% HP): clears decorative clutter
    marketHp = 40;
    tickUpdate(scene, props, 1000);
    expect(props.getPropCount()).toBe(0);

    // Repaired back to healthy: deterministically restores the exact same props
    marketHp = 200;
    tickUpdate(scene, props, 1000);
    expect(props.getPropsSnapshot()).toEqual(healthySnap);
  });

  it('scales player settlement prop richness with prosperity/happiness tiers', () => {
    const buildings = [
      makeBuilding(BuildingType.TOWN_CENTER, 500, 500, 0, 500, { maxHp: 500 }),
      makeBuilding(BuildingType.MARKET, 720, 500, 0, 200, { maxHp: 200 }),
      makeBuilding(BuildingType.HOUSE, 500, 720, 0, 120, { maxHp: 120 }),
    ];

    scene = makeMockScene({ mapSeed: 4242, buildings });
    (scene as any).happiness = 25;
    props = new ContextualPropSystem(scene);
    tickUpdate(scene, props, 1000);
    const strugglingCount = props.getPropCount();

    (scene as any).happiness = 55;
    tickUpdate(scene, props, 1000);
    const steadyCount = props.getPropCount();

    (scene as any).happiness = 85;
    tickUpdate(scene, props, 1000);
    const thrivingCount = props.getPropCount();

    expect(strugglingCount).toBeLessThan(steadyCount);
    expect(steadyCount).toBeLessThan(thrivingCount);
  });

  it('keeps contextual props clear of building road-facing entrancePoint and re-reconciles when entrance changes (#524)', () => {
    let entrance = { x: 544, y: 500 };
    const market = {
      x: 500,
      y: 500,
      getData: (key: string) => {
        if (key === 'hp') return 200;
        if (key === 'maxHp') return 200;
        if (key === 'owner') return 0;
        if (key === 'def') return { type: BuildingType.MARKET, width: 64, hp: 200 };
        if (key === 'entrancePoint') return entrance;
        return undefined;
      },
    };

    scene = makeMockScene({ mapSeed: 9001, buildings: [market] });
    props = new ContextualPropSystem(scene);

    tickUpdate(scene, props, 1000);
    const snapEast = props.getPropsSnapshot();
    expect(snapEast.length).toBeGreaterThan(0);
    for (const p of snapEast) {
      expect(Math.hypot(p.x - entrance.x, p.y - entrance.y)).toBeGreaterThanOrEqual(ENTRANCE_CLEARANCE_RADIUS - 0.01);
    }

    // Rotate entrance south (as if a new emergent road formed to the south)
    entrance = { x: 500, y: 544 };
    tickUpdate(scene, props, 1000);
    const snapSouth = props.getPropsSnapshot();
    expect(snapSouth.length).toBeGreaterThan(0);
    for (const p of snapSouth) {
      expect(Math.hypot(p.x - entrance.x, p.y - entrance.y)).toBeGreaterThanOrEqual(ENTRANCE_CLEARANCE_RADIUS - 0.01);
    }
  });
});

describe('ContextualPropSystem — Age, Storage & Emergent District Evolution', () => {
  let scene: MainScene;
  let props: ContextualPropSystem;

  beforeEach(() => {
    vi.stubGlobal('document', {
      createElement: (tag: string) =>
        tag === 'canvas' ? { width: 0, height: 0, getContext: () => mockCtx } : {},
    });
  });

  afterEach(() => {
    props?.destroy();
    vi.unstubAllGlobals();
  });

  it('visibly enriches urban props across Village -> Town -> City-State and stays deterministic across reload', () => {
    const buildings = [
      makeBuilding(BuildingType.TOWN_CENTER, 500, 500, 0, 500, { maxHp: 500 }),
      makeBuilding(BuildingType.MARKET, 760, 500, 0, 200, { maxHp: 200 }),
      makeBuilding(BuildingType.HOUSE, 500, 760, 0, 120, { maxHp: 120 }),
    ];

    scene = makeMockScene({ mapSeed: 7771, buildings });
    (scene as any).currentAge = Age.VILLAGE;
    props = new ContextualPropSystem(scene);
    tickUpdate(scene, props, 1000);
    const villageCount = props.getPropCount();

    (scene as any).currentAge = Age.TOWN;
    tickUpdate(scene, props, 1000);
    const townCount = props.getPropCount();

    (scene as any).currentAge = Age.CITY_STATE;
    tickUpdate(scene, props, 1000);
    const cityStateSnap = props.getPropsSnapshot();

    expect(townCount).toBeGreaterThan(villageCount);
    expect(cityStateSnap.length).toBeGreaterThan(townCount);

    // Save/reload continuity: fresh instance with same City-State age produces identical props
    const reloadScene = makeMockScene({ mapSeed: 7771, buildings: [...buildings].reverse() });
    (reloadScene as any).currentAge = Age.CITY_STATE;
    const reloadProps = new ContextualPropSystem(reloadScene);
    tickUpdate(reloadScene, reloadProps, 1000);
    expect(reloadProps.getPropsSnapshot()).toEqual(cityStateSnap);
    reloadProps.destroy();
  });

  it('expands supply yards on abundant storage, thins on scarcity, and avoids churn within the same band', () => {
    const buildings = [
      makeBuilding(BuildingType.FARM, 450, 450, 0, 150, { maxHp: 150 }),
      makeBuilding(BuildingType.LUMBER_CAMP, 720, 450, 0, 150, { maxHp: 150 }),
      makeBuilding(BuildingType.MARKET, 450, 720, 0, 200, { maxHp: 200 }),
    ];

    let utilization = { food: 0.1, wood: 0.1, gold: 0.1 };
    scene = makeMockScene({ mapSeed: 8821, buildings });
    (scene as any).economySystem = {
      getStorageStats: () => ({ utilization }),
    };
    props = new ContextualPropSystem(scene);
    tickUpdate(scene, props, 1000);
    const scarceCount = props.getPropCount();

    // Steady band (0.40) -> higher than scarce; staying in steady band (0.55) keeps exact snapshot
    utilization = { food: 0.4, wood: 0.4, gold: 0.4 };
    tickUpdate(scene, props, 1000);
    const steadySnapA = props.getPropsSnapshot();

    utilization = { food: 0.55, wood: 0.55, gold: 0.55 };
    tickUpdate(scene, props, 1000);
    const steadySnapB = props.getPropsSnapshot();
    expect(steadySnapB).toEqual(steadySnapA);

    // Abundant band (0.85) -> visibly fuller supply yards
    utilization = { food: 0.85, wood: 0.85, gold: 0.85 };
    tickUpdate(scene, props, 1000);
    const abundantCount = props.getPropCount();

    expect(scarceCount).toBeLessThan(steadySnapA.length);
    expect(steadySnapA.length).toBeLessThan(abundantCount);
  });

  it('adapts residential props to emergent district identity and sheds clutter during district raids', () => {
    const buildings = [
      makeBuilding(BuildingType.HOUSE, 500, 500, 0, 120, { maxHp: 120 }),
      makeBuilding(BuildingType.HOUSE, 720, 500, 0, 120, { maxHp: 120 }),
      makeBuilding(BuildingType.HOUSE, 500, 720, 0, 120, { maxHp: 120 }),
      makeBuilding(BuildingType.HOUSE, 720, 720, 0, 120, { maxHp: 120 }),
    ];

    let districtState: { archetype: 'market' | 'farmlands'; status: 'thriving' | 'under_attack' } = {
      archetype: 'market',
      status: 'thriving',
    };
    scene = makeMockScene({ mapSeed: 31415, buildings });
    (scene as any).emergentDistrictSystem = {
      getDistrictAt: () => districtState,
    };
    props = new ContextualPropSystem(scene);
    tickUpdate(scene, props, 1000);

    const thrivingMarketSnap = props.getPropsSnapshot();
    expect(thrivingMarketSnap.some((p) => /^(cart|crate)_/.test(p.frameKey))).toBe(true);

    // Under raid attack -> district sheds non-essential props immediately
    districtState = { archetype: 'market', status: 'under_attack' };
    tickUpdate(scene, props, 1000);
    const raidedCount = props.getPropCount();
    expect(raidedCount).toBeLessThan(thrivingMarketSnap.length);

    // Raid cleared -> deterministically restores the exact thriving district props
    districtState = { archetype: 'market', status: 'thriving' };
    tickUpdate(scene, props, 1000);
    expect(props.getPropsSnapshot()).toEqual(thrivingMarketSnap);
  });

  it('reconciles seasonal prop composition across Spring, Autumn harvest, and Winter dormancy', () => {
    const buildings = [
      makeBuilding(BuildingType.FARM, 450, 450, 0, 120, { maxHp: 120 }),
      makeBuilding(BuildingType.FARM, 700, 450, 0, 120, { maxHp: 120 }),
      makeBuilding(BuildingType.SMALL_PARK, 450, 700, 0, 120, { maxHp: 120 }),
      makeBuilding(BuildingType.HOUSE, 700, 700, 0, 120, { maxHp: 120 }),
    ];

    scene = makeMockScene({ mapSeed: 27182, buildings });
    (scene as any).currentSeason = Season.SPRING;
    props = new ContextualPropSystem(scene);
    tickUpdate(scene, props, 1000);
    const springCount = props.getPropCount();

    (scene as any).currentSeason = Season.AUTUMN;
    tickUpdate(scene, props, 1000);
    const autumnCount = props.getPropCount();
    expect(autumnCount).toBeGreaterThan(springCount);

    (scene as any).currentSeason = Season.WINTER;
    tickUpdate(scene, props, 1000);
    const winterSnap = props.getPropsSnapshot();
    expect(winterSnap.length).toBeLessThan(springCount);
    expect(winterSnap.some((p) => p.frameKey.startsWith('garden_'))).toBe(false);
  });

  it('applies seasonal/diurnal tints with warm lantern hubs at night and skips redundant updates', () => {
    const buildings = [
      makeBuilding(BuildingType.HOUSE, 450, 450, 0, 120, { maxHp: 120 }),
      makeBuilding(BuildingType.TAVERN, 720, 450, 0, 120, { maxHp: 120 }),
    ];

    let hour = 12;
    scene = makeMockScene({ mapSeed: 99123, buildings });
    (scene as any).currentSeason = Season.SPRING;
    (scene as any).dayNightSystem = { getState: () => ({ hour }) };
    props = new ContextualPropSystem(scene);

    tickUpdate(scene, props, 1000);
    const blitter = (scene as any).__blitter;
    const bobs = (scene as any).__bobs as Array<{ tint: number }>;
    const initialAlphaCalls = blitter.setAlpha.mock.calls.length;
    expect(props.getAtmosphereState()).toMatchObject({
      season: Season.SPRING,
      timeBand: 'day',
      tint: 0xffffff,
      alpha: 1,
    });

    // Same season + day band on subsequent frames should not re-apply blitter alpha
    hour = 14;
    tickUpdate(scene, props, 16);
    expect(blitter.setAlpha.mock.calls.length).toBe(initialAlphaCalls);

    // Transition to Winter night -> updates blitter alpha and differentiates tavern lantern tint from house tint
    (scene as any).currentSeason = Season.WINTER;
    hour = 22;
    tickUpdate(scene, props, 1000);
    expect(props.getAtmosphereState().season).toBe(Season.WINTER);
    expect(props.getAtmosphereState().timeBand).toBe('night');
    expect(props.getAtmosphereState().alpha).toBeLessThan(1);
    expect(blitter.setAlpha.mock.calls.length).toBeGreaterThan(initialAlphaCalls);

    const activeSnapshot = props.getPropsSnapshot();
    const houseIdx = activeSnapshot.findIndex((p) => p.buildingType === BuildingType.HOUSE);
    const tavernIdx = activeSnapshot.findIndex((p) => p.buildingType === BuildingType.TAVERN);
    expect(houseIdx).toBeGreaterThanOrEqual(0);
    expect(tavernIdx).toBeGreaterThanOrEqual(0);
    expect(bobs[tavernIdx].tint).not.toBe(bobs[houseIdx].tint);
  });

  it('skips redundant 60Hz blitter.setVisible calls and toggles cleanly on stressTestConfig transitions (#731)', () => {
    scene = makeMockScene({
      buildings: [makeBuilding(BuildingType.HOUSE, 500, 500, 0, 120)],
    });
    props = new ContextualPropSystem(scene);
    const blitter = (scene as any).__blitter;

    // Initial blitter starts visible: steady 60Hz frames perform 0 setVisible calls
    tickUpdate(scene, props, 1000);
    tickUpdate(scene, props, 16);
    tickUpdate(scene, props, 16);
    tickUpdate(scene, props, 16);
    expect(blitter.setVisible).toHaveBeenCalledTimes(0);

    // Toggling stressTestConfig.city false -> calls setVisible(false) exactly once even across multiple frames
    (scene as any).stressTestConfig = { city: false };
    tickUpdate(scene, props, 16);
    tickUpdate(scene, props, 16);
    expect(blitter.setVisible).toHaveBeenCalledTimes(1);
    expect(blitter.setVisible).toHaveBeenLastCalledWith(false);

    // Restoring stressTestConfig.city true -> calls setVisible(true) exactly once
    (scene as any).stressTestConfig = { city: true };
    tickUpdate(scene, props, 16);
    tickUpdate(scene, props, 16);
    expect(blitter.setVisible).toHaveBeenCalledTimes(2);
    expect(blitter.setVisible).toHaveBeenLastCalledWith(true);
  });

  it('avoids duplicate getHeightAt queries per placed prop and deduplicates unchanged bob.setFrame calls (#731)', () => {
    const heightSpy = vi.fn((_x: number, _y: number) => 0.45);
    const house = makeBuilding(BuildingType.HOUSE, 500, 500, 0, 120);
    const buildings = [house];
    scene = makeMockScene({
      mapSeed: 54321,
      buildings,
      heightAt: heightSpy,
    });
    props = new ContextualPropSystem(scene);

    tickUpdate(scene, props, 1000);
    const placedCount = props.getPropCount();
    expect(placedCount).toBeGreaterThanOrEqual(2);
    // On open flat terrain with no roads, each placed prop succeeds on its first candidate (or retries only on overlap),
    // and never performs a second post-placement getHeightAt() lookup for the chosen position.
    // Specifically, verify that getHeightAt is not called twice for the exact same coordinates.
    const seenCoords = new Set<string>();
    for (const [x, y] of heightSpy.mock.calls) {
      const coordKey = `${x.toFixed(4)},${y.toFixed(4)}`;
      expect(seenCoords.has(coordKey)).toBe(false);
      seenCoords.add(coordKey);
    }

    // Adding a second distant building triggers reconcile, but existing slots for the first house keep their frameKey
    // and perform zero redundant setFrame() calls.
    const bobs = (scene as any).__bobs as Array<{ setFrame: ReturnType<typeof vi.fn> }>;
    for (let i = 0; i < placedCount; i++) {
      bobs[i].setFrame.mockClear();
    }
    buildings.push(makeBuilding(BuildingType.MARKET, 1100, 1100, 0, 200));
    tickUpdate(scene, props, 1000);
    for (let i = 0; i < placedCount; i++) {
      expect(bobs[i].setFrame).toHaveBeenCalledTimes(0);
    }
  });
  it('enforces building clearance, entrance clearance, prop separation, and determinism across dense settlements (#819)', () => {
    const buildings: MockBuilding[] = [];
    const types = [
      BuildingType.HOUSE,
      BuildingType.MARKET,
      BuildingType.FARM,
      BuildingType.TAVERN,
      BuildingType.CASTLE,
      BuildingType.TOWN_CENTER,
    ];
    for (let gx = 0; gx < 8; gx++) {
      for (let gy = 0; gy < 8; gy++) {
        const idx = gx * 8 + gy;
        const type = types[idx % types.length];
        const bx = 260 + gx * 165;
        const by = 260 + gy * 165;
        const width = type === BuildingType.CASTLE || type === BuildingType.TOWN_CENTER ? 140 : 64;
        buildings.push(
          makeBuilding(type, bx, by, 0, 200, {
            width,
            entrancePoint: { x: bx + 38, y: by + 12 },
          }),
        );
      }
    }

    const sceneA = makeMockScene({ mapSeed: 98765, buildings });
    const propsA = new ContextualPropSystem(sceneA);
    tickUpdate(sceneA, propsA, 1000);
    const snapA = propsA.getPropsSnapshot();

    const sceneB = makeMockScene({ mapSeed: 98765, buildings: [...buildings].reverse() });
    const propsB = new ContextualPropSystem(sceneB);
    tickUpdate(sceneB, propsB, 1000);
    const snapB = propsB.getPropsSnapshot();

    expect(snapA.length).toBeGreaterThan(100);
    expect(snapA).toEqual(snapB);

    // Verify zero violations against every building, entrance, and placed prop
    for (let i = 0; i < snapA.length; i++) {
      const p = snapA[i];
      for (let b = 0; b < buildings.length; b++) {
        const bld = buildings[b];
        const def = bld.getData('def') as { width: number };
        const clearance = Math.max(30, def.width * 0.42);
        const dx = p.x - bld.x;
        const dy = p.y - bld.y;
        expect(dx * dx + dy * dy).toBeGreaterThanOrEqual(clearance * clearance - 1e-6);

        const ent = bld.getData('entrancePoint') as { x: number; y: number };
        const edx = p.x - ent.x;
        const edy = p.y - ent.y;
        expect(edx * edx + edy * edy).toBeGreaterThanOrEqual(ENTRANCE_CLEARANCE_RADIUS * ENTRANCE_CLEARANCE_RADIUS - 1e-6);
      }
      for (let j = i + 1; j < snapA.length; j++) {
        const q = snapA[j];
        const dx = p.x - q.x;
        const dy = p.y - q.y;
        expect(dx * dx + dy * dy).toBeGreaterThanOrEqual(22 * 22 - 1e-6);
      }
    }

    propsA.destroy();
    propsB.destroy();
  });

  it('skips redundant bob position writes for already-visible props during camera pan (#819)', () => {
    scene = makeMockScene({
      buildings: [makeBuilding(BuildingType.HOUSE, 500, 500, 0, 120)],
      worldView: { left: -1000, top: -1000, right: 2000, bottom: 2000 },
    });
    props = new ContextualPropSystem(scene);
    tickUpdate(scene, props, 1000);

    const bobs = (scene as any).__bobs as Array<{ x: number; y: number }>;
    expect(bobs.length).toBeGreaterThan(0);

    let xWrites = 0;
    const tracked = bobs[0];
    let currentX = tracked.x;
    Object.defineProperty(tracked, 'x', {
      get: () => currentX,
      set: (v: number) => {
        xWrites++;
        currentX = v;
      },
      configurable: true,
    });

    // Pan camera slightly while prop remains inside frustum -> 0 redundant bob.x writes
    scene.cameras.main.worldView.left = -990;
    scene.cameras.main.worldView.right = 2010;
    tickUpdate(scene, props, 16);
    expect(xWrites).toBe(0);

    // Pan camera far away -> prop leaves frustum (1 write to OFFSCREEN_POS)
    scene.cameras.main.worldView.left = 10000;
    scene.cameras.main.worldView.right = 12000;
    tickUpdate(scene, props, 16);
    expect(xWrites).toBe(1);

    // Pan back -> prop re-enters frustum (1 write back to isoX)
    scene.cameras.main.worldView.left = -1000;
    scene.cameras.main.worldView.right = 2000;
    tickUpdate(scene, props, 16);
    expect(xWrites).toBe(2);
  });

  it('makes destroy() idempotent, unsubscribes UPDATE and SHUTDOWN, and survives headless document-less environments (#819)', () => {
    vi.stubGlobal('document', undefined);
    scene = makeMockScene({
      buildings: [makeBuilding(BuildingType.MARKET, 500, 500, 0, 200)],
    });
    expect(() => {
      props = new ContextualPropSystem(scene);
      tickUpdate(scene, props, 1000);
    }).not.toThrow();

    const blitter = (scene as any).__blitter;
    props.destroy();
    props.destroy();

    expect(blitter.destroy).toHaveBeenCalledTimes(1);
    expect(scene.events.off).toHaveBeenCalledWith('update', expect.any(Function), props);
    expect(scene.events.off).toHaveBeenCalledWith('shutdown', props.destroy, props);

    // Post-destroy update calls are safely ignored
    expect(() => tickUpdate(scene, props, 1000)).not.toThrow();
    expect(props.getPropCount()).toBe(0);
  });

  it('guards against nullish/inactive/NaN buildings, NaN terrain heights, and non-finite camera/time updates', () => {
    const validHouse = makeBuilding(BuildingType.HOUSE, 500, 500, 0, 120);
    const inactiveHouse = { ...makeBuilding(BuildingType.HOUSE, 700, 500, 0, 120), active: false };
    const nanPosHouse = makeBuilding(BuildingType.HOUSE, Number.NaN, 500, 0, 120);
    const nanHpHouse = makeBuilding(BuildingType.HOUSE, 900, 500, 0, Number.NaN);
    const nanWidthHouse = makeBuilding(BuildingType.HOUSE, 1100, 500, 0, 120, { width: Number.NaN });

    scene = makeMockScene({
      buildings: [
        null as unknown as MockBuilding,
        inactiveHouse as unknown as MockBuilding,
        nanPosHouse,
        nanHpHouse,
        nanWidthHouse,
        validHouse,
      ],
      // Left half of map returns NaN terrain height; right half is dry land
      heightAt: (x) => (x < 500 ? Number.NaN : 0.5),
    });
    props = new ContextualPropSystem(scene);
    tickUpdate(scene, props, 1000);

    const snapshot = props.getPropsSnapshot();
    expect(snapshot.length).toBeGreaterThan(0);
    for (const p of snapshot) {
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
      expect(p.x).toBeGreaterThanOrEqual(500);
    }
    const visibleBefore = props.getVisiblePropCount();
    expect(visibleBefore).toBe(snapshot.length);

    // Non-finite gameTime and camera worldView must not poison lastReconcile or falsely cull visible props
    const prevTime = (scene as any).gameTime;
    (scene as any).gameTime = Number.NaN;
    (scene as any).cameras.main.worldView = { left: Number.NaN, top: 0, right: 1000, bottom: 1000 };
    const handler = (scene as any).__handlers['update']?.[0];
    expect(() => handler.call(props, Number.NaN, 16)).not.toThrow();
    expect(props.getVisiblePropCount()).toBe(visibleBefore);

    // Restoring finite gameTime & camera resumes normal updates cleanly
    (scene as any).gameTime = prevTime + 1000;
    (scene as any).cameras.main.worldView = { left: -2000, top: -2000, right: 4000, bottom: 4000 };
    expect(() => handler.call(props, (scene as any).gameTime, 16)).not.toThrow();
    expect(props.getVisiblePropCount()).toBe(snapshot.length);
  });

});
