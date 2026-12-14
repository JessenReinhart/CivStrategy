/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AmbientPopulationSystem } from './AmbientPopulationSystem';
import { BuildingType, MapMode } from '../../types';
import type { MainScene } from '../MainScene';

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

interface TownBellMockSceneOptions {
  population?: number;
  buildings?: Array<{ x: number; y: number; getData: (key: string) => unknown }>;
  units?: Array<{ x: number; y: number; active?: boolean; getData: (key: string) => unknown }>;
  townBellActive?: boolean;
}

function makeBuilding(x: number, y: number, owner: number, type: BuildingType) {
  return {
    x,
    y,
    getData: (key: string) => {
      if (key === 'owner') return owner;
      if (key === 'def') return { type };
      return undefined;
    },
  };
}

function makeMockScene(options: TownBellMockSceneOptions = {}) {
  const sprites: any[] = [];
  const textures: Record<string, { frames: Record<string, unknown> }> = {};
  let bellActive = options.townBellActive ?? false;
  const updateHandlers: Array<{ handler: (...args: any[]) => void; ctx?: unknown }> = [];

  const makeTexture = (key: string, canvas: HTMLCanvasElement) => {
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
  };

  const scene = {
    population: options.population ?? 16,
    maxPopulation: 30,
    happiness: 65,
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
        worldView: { left: -2000, top: -2000, right: 2000, bottom: 2000, centerX: 0, centerY: 0 },
      },
    },
    terrainSystem: {
      getWaterLevel: () => 0.3,
      getHeightAt: () => 0.5,
      getRoadTierAt: () => 0,
      getRoadSpeedMultiplierAt: () => 1,
    },
    buildings: {
      getChildren: () => options.buildings ?? [],
    },
    units: {
      getChildren: () => options.units ?? [],
    },
    villagerSystem: {
      isTownBellActive: (owner = 0) => (owner === 0 ? bellActive : false),
    },
    textures: {
      exists: (key: string) => key in textures,
      get: (key: string) => textures[key],
      addCanvas: (key: string, canvas: HTMLCanvasElement) => makeTexture(key, canvas),
      createCanvas: (key: string, width: number, height: number) => {
        const canvas = { width, height, getContext: () => mockCtx } as unknown as HTMLCanvasElement;
        const tex = makeTexture(key, canvas);
        return Object.assign(tex, { getContext: () => mockCtx, refresh: vi.fn() });
      },
    },
    add: {
      image: vi.fn(() => {
        const sprite = {
          visible: true,
          x: 0,
          y: 0,
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
          tint: 0xffffff,
          depth: 0,
          setOrigin: vi.fn().mockReturnThis(),
          setDepth: vi.fn(function (this: any, d: number) { this.depth = d; return this; }),
          setVisible: vi.fn(function (this: any, v: boolean) { this.visible = v; return this; }),
          setPosition: vi.fn(function (this: any, x: number, y: number) { this.x = x; this.y = y; return this; }),
          setFrame: vi.fn().mockReturnThis(),
          setScale: vi.fn(function (this: any, sx: number, sy?: number) { this.scaleX = sx; this.scaleY = sy ?? sx; return this; }),
          setTint: vi.fn(function (this: any, t: number) { this.tint = t; return this; }),
          setRotation: vi.fn(function (this: any, r: number) { this.rotation = r; return this; }),
          setFlipX: vi.fn().mockReturnThis(),
          destroy: vi.fn(),
        };
        sprites.push(sprite);
        return sprite;
      }),
    },
    events: {
      on: vi.fn((event: string, handler: (...args: any[]) => void, ctx?: unknown) => {
        if (event === 'update') {
          updateHandlers.push({ handler, ctx });
        }
      }),
      off: vi.fn(),
      once: vi.fn(),
    },
    setTownBellActive: (active: boolean) => {
      bellActive = active;
    },
    tick: (deltaMs: number) => {
      for (const entry of updateHandlers) {
        entry.handler.call(entry.ctx, (scene as any).gameTime, deltaMs);
      }
    },
  } as unknown as MainScene & { setTownBellActive: (active: boolean) => void; tick: (deltaMs: number) => void };

  return { scene, sprites };
}

describe('AmbientPopulationSystem Town Bell integration', () => {
  beforeEach(() => {
    vi.spyOn(Math, 'random').mockReturnValue(0.25);
    vi.stubGlobal('document', {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => mockCtx,
      }),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('recalls ambient citizens to nearest shelter on Town Bell, holds them past normal shelter timers, and releases them immediately on All Clear', () => {
    const buildings = [
      makeBuilding(200, 200, 0, BuildingType.TOWN_CENTER),
      makeBuilding(260, 200, 0, BuildingType.MARKET),
    ];
    const { scene } = makeMockScene({ population: 16, buildings, townBellActive: false });
    const system = new AmbientPopulationSystem(scene);

    // Initial peaceful tick populates active unsheltered citizens
    (scene as any).gameTime = 1000;
    scene.tick(100);
    const initialStats = system.getPanicStats(0);
    expect(initialStats.activeCount).toBeGreaterThan(0);
    expect(initialStats.panickingCount).toBe(0);
    expect(initialStats.shelteredCount).toBe(0);

    // Sound Town Bell with no nearby enemy yet: ambient crowd begins seeking shelter
    scene.setTownBellActive(true);
    (scene as any).gameTime = 1100;
    scene.tick(100);
    const alarmStats = system.getPanicStats(0);
    expect(alarmStats.panickingCount + alarmStats.shelteredCount).toBe(alarmStats.activeCount);

    // Advance simulation so recalled citizens reach the Town Center shelter
    for (let step = 0; step < 30; step++) {
      (scene as any).gameTime += 250;
      scene.tick(250);
    }
    const shelteredStats = system.getPanicStats(0);
    expect(shelteredStats.shelteredCount).toBeGreaterThan(0);

    // Advance well past SHELTER_MAX_DURATION_MS (30s) while Town Bell is STILL ringing:
    // citizens must remain indoors.
    (scene as any).gameTime += 30_000;
    scene.tick(100);
    const stillHeldStats = system.getPanicStats(0);
    expect(stillHeldStats.shelteredCount).toBe(shelteredStats.shelteredCount);

    // Sound All Clear: sheltered citizens immediately emerge back into the streets
    scene.setTownBellActive(false);
    (scene as any).gameTime += 100;
    scene.tick(100);
    const clearedStats = system.getPanicStats(0);
    expect(clearedStats.shelteredCount).toBe(0);
    expect(clearedStats.panickingCount).toBe(0);

    system.destroy();
  });
});
