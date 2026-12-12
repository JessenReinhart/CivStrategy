/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BuildingType, MapMode, Season, UnitType } from '../../types';
import type { MainScene } from '../MainScene';
import {
  AmbientPopulationSystem,
  computeContextualAnchorWeight,
} from './AmbientPopulationSystem';

vi.mock('phaser', () => ({
  default: {
    Scenes: { Events: { UPDATE: 'update', SHUTDOWN: 'shutdown' } },
  },
}));

const mockCtx = {
  fillStyle: '',
  beginPath: vi.fn(),
  arc: vi.fn(),
  fill: vi.fn(),
  fillRect: vi.fn(),
  drawImage: vi.fn(),
};

function makeBuilding(type: BuildingType, x: number, y: number, owner: number, hp: number) {
  return {
    x,
    y,
    getData: (key: string) => {
      if (key === 'hp') return hp;
      if (key === 'owner') return owner;
      if (key === 'def') return { type };
      return undefined;
    },
  };
}

function makeMockScene(options: {
  population?: number;
  maxPopulation?: number;
  happiness?: number;
  buildings?: Array<{ x: number; y: number; getData: (key: string) => unknown }>;
  units?: Array<{ x: number; y: number; active?: boolean; getData: (key: string) => unknown }>;
} = {}): MainScene {
  const sprites: any[] = [];
  const textures: Record<string, { frames: Record<string, unknown> }> = {};

  const scene = {
    population: options.population ?? 0,
    maxPopulation: options.maxPopulation ?? 10,
    happiness: options.happiness,
    gameTime: 0,
    gameSpeed: 1,
    mapMode: MapMode.FIXED,
    mapWidth: 2048,
    mapHeight: 2048,
    stressTestConfig: null,
    getFactionColor: () => 0xff0000,
    worldLayer: { add: vi.fn() },
    cameras: {
      main: {
        worldView: { left: -400, top: -200, right: 800, bottom: 800, centerX: 0, centerY: 400 },
      },
    },
    terrainSystem: {
      getWaterLevel: () => 0.3,
      getHeightAt: () => 0.4,
    },
    buildings: { getChildren: () => options.buildings ?? [] },
    units: { getChildren: () => options.units ?? [] },
    textures: {
      exists: (key: string) => key in textures,
      addCanvas: vi.fn((key: string, canvas: HTMLCanvasElement) => {
        if (key in textures) return textures[key];
        const frames: Record<string, unknown> = {};
        const texture = {
          key,
          source: canvas,
          frames,
          add: (name: string, _sourceIndex: number, x: number, y: number, w: number, h: number) => {
            frames[name] = { name, x, y, width: w, height: h };
          },
        };
        textures[key] = texture;
        return texture;
      }),
    },
    add: {
      image: vi.fn((x: number, y: number, _key: string, frame?: string) => {
        const sprite: any = {
          x,
          y,
          depth: 0,
          alpha: 1,
          visible: true,
          tint: 0xffffff,
          originX: 0.5,
          originY: 0.5,
          flipX: false,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          frame: { name: frame ?? '__BASE' },
          setOrigin: vi.fn((ox: number, oy?: number) => {
            sprite.originX = ox;
            sprite.originY = oy ?? ox;
            return sprite;
          }),
          setPosition: vi.fn((nx: number, ny: number) => {
            sprite.x = nx;
            sprite.y = ny;
            return sprite;
          }),
          setDepth: vi.fn((d: number) => {
            sprite.depth = d;
            return sprite;
          }),
          setVisible: vi.fn((v: boolean) => {
            sprite.visible = v;
            return sprite;
          }),
          setTint: vi.fn((t: number) => {
            sprite.tint = t;
            return sprite;
          }),
          setFrame: vi.fn((name: string) => {
            sprite.frame.name = name;
            return sprite;
          }),
          setFlipX: vi.fn((f: boolean) => {
            sprite.flipX = f;
            return sprite;
          }),
          setRotation: vi.fn((r: number) => {
            sprite.rotation = r;
            return sprite;
          }),
          setScale: vi.fn((sx: number, sy?: number) => {
            sprite.scaleX = sx;
            sprite.scaleY = sy ?? sx;
            return sprite;
          }),
          setTexture: vi.fn((_k: string, f?: string) => {
            if (f) sprite.frame.name = f;
            return sprite;
          }),
          destroy: vi.fn(),
        };
        sprites.push(sprite);
        return sprite;
      }),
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

  (scene as any).__sprites = sprites;
  (scene as any).__handlers = {};
  return scene;
}

function tickUpdate(scene: MainScene, ambient: AmbientPopulationSystem, delta: number) {
  (scene as any).gameTime += delta;
  const handler = (scene as any).__handlers['update']?.[0];
  if (typeof handler === 'function') handler.call(ambient, scene.gameTime, delta);
}

describe('AmbientPopulationSystem prosperity street life, facing & stride cadence (#585)', () => {
  beforeEach(() => {
    vi.stubGlobal('document', {
      createElement: (tag: string) => (tag === 'canvas' ? { width: 0, height: 0, getContext: () => mockCtx } : {}),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('scales desired ambient crowd density and civic vs. hearth anchor weights with settlement happiness', () => {
    const makeRichTown = () => [
      makeBuilding(BuildingType.TOWN_CENTER, 400, 400, 0, 500),
      makeBuilding(BuildingType.MARKET, 460, 420, 0, 300),
      makeBuilding(BuildingType.MARKET, 340, 420, 0, 300),
      makeBuilding(BuildingType.AMPHITHEATER, 400, 480, 0, 300),
      makeBuilding(BuildingType.TAVERN, 440, 360, 0, 300),
      makeBuilding(BuildingType.BATHHOUSE, 360, 360, 0, 300),
      makeBuilding(BuildingType.HOUSE, 500, 460, 0, 200),
      makeBuilding(BuildingType.HOUSE, 540, 460, 0, 200),
      makeBuilding(BuildingType.HOUSE, 580, 460, 0, 200),
    ];

    const distressedScene = makeMockScene({ population: 40, maxPopulation: 100, happiness: 10, buildings: makeRichTown() });
    const distressedAmbient = new AmbientPopulationSystem(distressedScene);
    tickUpdate(distressedScene, distressedAmbient, 16);
    const distressedCount = distressedAmbient.getDesiredCitizenCount();
    distressedAmbient.destroy();

    const neutralScene = makeMockScene({ population: 40, maxPopulation: 100, happiness: 60, buildings: makeRichTown() });
    const neutralAmbient = new AmbientPopulationSystem(neutralScene);
    tickUpdate(neutralScene, neutralAmbient, 16);
    const neutralCount = neutralAmbient.getDesiredCitizenCount();
    neutralAmbient.destroy();

    const thrivingScene = makeMockScene({ population: 40, maxPopulation: 100, happiness: 95, buildings: makeRichTown() });
    const thrivingAmbient = new AmbientPopulationSystem(thrivingScene);
    tickUpdate(thrivingScene, thrivingAmbient, 16);
    const thrivingCount = thrivingAmbient.getDesiredCitizenCount();
    thrivingAmbient.destroy();

    expect(distressedCount).toBeLessThan(neutralCount);
    expect(thrivingCount).toBeGreaterThan(neutralCount);

    expect(computeContextualAnchorWeight(BuildingType.MARKET, 18, 1.0, Season.SUMMER, 95))
      .toBeGreaterThan(computeContextualAnchorWeight(BuildingType.MARKET, 18, 1.0, Season.SUMMER, 10));
    expect(computeContextualAnchorWeight(BuildingType.HOUSE, 8, 1.0, Season.SUMMER, 10))
      .toBeGreaterThan(computeContextualAnchorWeight(BuildingType.HOUSE, 8, 1.0, Season.SUMMER, 95));
  });

  it('flips isometric facing and applies foot-anchored Near-LOD stride while keeping y === depth', () => {
    const scene = makeMockScene({
      population: 10,
      maxPopulation: 20,
      buildings: [makeBuilding(BuildingType.TOWN_CENTER, 400, 400, 0, 500)],
    });
    const ambient = new AmbientPopulationSystem(scene);
    tickUpdate(scene, ambient, 16);

    const citizen = (ambient as any).citizens[0];
    citizen.x = 400;
    citizen.y = 400;
    citizen.targetX = 400;
    citizen.targetY = 500;
    citizen.speed = 60;
    citizen.walkPhase = 0;
    citizen.facingLeft = false;
    citizen.retargetAt = 999999;

    tickUpdate(scene, ambient, 50);

    const visualState = ambient.getCitizenVisualState(0);
    expect(visualState?.isMoving).toBe(true);
    expect(visualState?.facingLeft).toBe(true);
    expect(visualState?.walkPhase).toBeGreaterThan(0);
    expect(citizen.sprite.setFlipX).toHaveBeenCalledWith(true);
    expect(citizen.sprite.y).toBeCloseTo(citizen.sprite.depth, 4);
    expect(Math.abs(citizen.sprite.rotation)).toBeGreaterThan(0);
    expect(citizen.sprite.scaleY).toBeGreaterThan(1);

    ambient.destroy();
  });

  it('accelerates stride cadence during raid panic and resets to static neutral at Far LOD (tier 2)', () => {
    const scene = makeMockScene({
      population: 10,
      maxPopulation: 20,
      buildings: [makeBuilding(BuildingType.TOWN_CENTER, 400, 400, 0, 500)],
    });
    const ambient = new AmbientPopulationSystem(scene);
    tickUpdate(scene, ambient, 16);

    const citizen = (ambient as any).citizens[0];
    citizen.x = 400;
    citizen.y = 400;
    citizen.targetX = 520;
    citizen.targetY = 400;
    citizen.speed = 40;
    citizen.walkPhase = 0;
    citizen.retargetAt = 999999;

    tickUpdate(scene, ambient, 50);
    const calmPhaseDelta = ambient.getCitizenVisualState(0)!.walkPhase;

    const hostile = {
      x: 340,
      y: 400,
      active: true,
      getData: (k: string) => (k === 'owner' ? 1 : k === 'hp' ? 100 : k === 'unitType' ? UnitType.LEGION : undefined),
    };
    (scene.units as any).getChildren = () => [hostile];
    (ambient as any).lastThreatScan = -Infinity;
    citizen.x = 400;
    citizen.y = 400;
    citizen.targetX = 520;
    citizen.targetY = 400;
    citizen.walkPhase = 0;
    citizen.panicking = true;
    tickUpdate(scene, ambient, 50);
    const panicPhaseDelta = ambient.getCitizenVisualState(0)!.walkPhase;
    expect(panicPhaseDelta).toBeGreaterThan(calmPhaseDelta * 2);

    (scene.units as any).getChildren = () => [];
    (ambient as any).lastThreatScan = -Infinity;
    citizen.panicking = false;
    citizen.walkPhase = Math.PI / 2;
    (scene.cameras.main as any).worldView = {
      left: -200,
      top: -200,
      right: 3000,
      bottom: 3000,
      centerX: 2500,
      centerY: 2500,
    };
    (ambient as any).frameCounter = 3;
    tickUpdate(scene, ambient, 50);
    expect(ambient.getCitizenTier(0)).toBe(2);
    expect(citizen.sprite.rotation).toBe(0);
    expect(citizen.sprite.scaleY).toBe(1);

    ambient.destroy();
  });

  it('skips redundant transform mutations when stationary and resets stride/facing on pool recycle', () => {
    const scene = makeMockScene({
      population: 10,
      maxPopulation: 20,
      buildings: [makeBuilding(BuildingType.TOWN_CENTER, 400, 400, 0, 500)],
    });
    const ambient = new AmbientPopulationSystem(scene);
    tickUpdate(scene, ambient, 16);

    const citizen = (ambient as any).citizens[0];
    citizen.x = 400;
    citizen.y = 400;
    citizen.targetX = 400;
    citizen.targetY = 500;
    citizen.speed = 60;
    citizen.walkPhase = 0;
    citizen.facingLeft = false;
    citizen.retargetAt = 999999;

    // Moving frame applies stride + facing flip
    tickUpdate(scene, ambient, 50);
    expect(citizen.sprite.rotation).not.toBe(0);
    expect(citizen.sprite.scaleY).toBeGreaterThan(1);
    expect(citizen.facingLeft).toBe(true);

    // Pause simulation (gameSpeed = 0): first stationary frame resets to neutral, second frame skips redundant writes
    (scene as any).gameSpeed = 0;
    tickUpdate(scene, ambient, 50);
    expect(citizen.sprite.rotation).toBe(0);
    expect(citizen.sprite.scaleY).toBe(1);

    const rotCallsAfterNeutral = citizen.sprite.setRotation.mock.calls.length;
    const scaleCallsAfterNeutral = citizen.sprite.setScale.mock.calls.length;
    tickUpdate(scene, ambient, 50);
    expect(citizen.sprite.setRotation.mock.calls.length).toBe(rotCallsAfterNeutral);
    expect(citizen.sprite.setScale.mock.calls.length).toBe(scaleCallsAfterNeutral);

    // Pool deactivation resets facingLeft cleanly
    (scene as any).buildings = { getChildren: () => [] };
    (scene as any).gameTime += 2000;
    tickUpdate(scene, ambient, 50);
    expect(citizen.facingLeft).toBe(false);
    expect(citizen.sprite.flipX).toBe(false);

    ambient.destroy();
  });
});
