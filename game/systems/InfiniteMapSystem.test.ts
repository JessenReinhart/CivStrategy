import { describe, expect, it, vi } from 'vitest';
import { CHUNK_SIZE, TERRAIN_CONFIG } from '../../constants';
import { toIso } from '../utils/iso';

vi.mock('phaser', () => {
  class MockCircle {
    x: number;
    y: number;
    radius: number;
    constructor(x: number, y: number, radius: number) {
      this.x = x;
      this.y = y;
      this.radius = radius;
    }
  }

  class MockRandomDataGenerator {
    private state: number;

    constructor(seeds: string[] = ['1']) {
      const parsed = Number.parseInt(seeds[0] ?? '1', 10);
      this.state = Number.isFinite(parsed) && parsed > 0 ? parsed % 2147483647 : 1;
      if (this.state <= 0) this.state = 1;
    }

    private nextInt(): number {
      this.state = (this.state * 48271) % 2147483647;
      return this.state;
    }

    frac(): number {
      return (this.nextInt() - 1) / 2147483646;
    }

    between(min: number, max: number): number {
      if (max <= min) return min;
      return min + Math.floor(this.frac() * (max - min + 1));
    }
  }

  return {
    default: {
      Geom: {
        Circle: MockCircle,
      },
      Math: {
        RandomDataGenerator: MockRandomDataGenerator,
        Distance: {
          Between: (x1: number, y1: number, x2: number, y2: number) => Math.hypot(x2 - x1, y2 - y1),
        },
      },
    },
  };
});

import { InfiniteMapSystem } from './InfiniteMapSystem';

interface MockGraphicsRecord {
  depth: number;
  fills: Array<{ color: number; alpha: number }>;
  ellipses: Array<{ x: number; y: number; w: number; h: number }>;
  destroyed: boolean;
}

interface HarnessOptions {
  mapSeed?: number;
  initialTime?: number;
  cameraCartesian?: { x: number; y: number };
  getHeightAt?: (x: number, y: number) => number;
  getBiomeAt?: (x: number, y: number) => string;
  getSlopeAt?: (x: number, y: number) => { isBuildable: boolean };
}

function createHarness(options: HarnessOptions = {}) {
  const initialCartesian = options.cameraCartesian ?? { x: 0, y: 0 };
  const initialIso = toIso(initialCartesian.x, initialCartesian.y);

  const trees: Array<{ x: number; y: number }> = [];
  const animals: Array<{ x: number; y: number }> = [];
  const goldMines: Array<{ x: number; y: number }> = [];
  const graphics: MockGraphicsRecord[] = [];
  const fertileZones: Array<{ x: number; y: number; radius: number }> = [];
  const shutdownListeners = new Set<() => void>();

  const time = { now: options.initialTime ?? 0 };
  const worldView = { centerX: initialIso.x, centerY: initialIso.y };

  const terrainSystem = {
    getHeightAt: options.getHeightAt ?? (() => TERRAIN_CONFIG.WATER_LEVEL + 0.3),
    getBiomeAt: options.getBiomeAt ?? (() => 'grass'),
    getSlopeAt: options.getSlopeAt ?? (() => ({ isBuildable: true })),
  };

  const entityFactory = {
    spawnTree: vi.fn((x: number, y: number) => {
      trees.push({ x, y });
    }),
    spawnGoldMine: vi.fn((x: number, y: number) => {
      goldMines.push({ x, y });
    }),
  };

  const animalSystem = {
    spawnAnimal: vi.fn((x: number, y: number) => {
      animals.push({ x, y });
    }),
  };

  const getEntityFactory = vi.fn(() => entityFactory);

  const scene = {
    time,
    cameras: { main: { worldView } },
    fertileZones,
    events: {
      once: vi.fn((event: string, fn: () => void) => {
        if (event === 'shutdown') shutdownListeners.add(fn);
      }),
      off: vi.fn((event: string, fn: () => void) => {
        if (event === 'shutdown') shutdownListeners.delete(fn);
      }),
      emitShutdown: () => {
        const snapshot = [...shutdownListeners];
        shutdownListeners.clear();
        for (const fn of snapshot) fn();
      },
    },
    add: {
      graphics: vi.fn(() => {
        const record: MockGraphicsRecord = { depth: 0, fills: [], ellipses: [], destroyed: false };
        graphics.push(record);
        return {
          setDepth: (d: number) => {
            record.depth = d;
          },
          fillStyle: (color: number, alpha: number) => {
            record.fills.push({ color, alpha });
          },
          fillEllipse: (x: number, y: number, w: number, h: number) => {
            record.ellipses.push({ x, y, w, h });
          },
          destroy: vi.fn(() => {
            record.destroyed = true;
          }),
        };
      }),
    },
  };

  const context = {
    scene,
    state: {
      getSnapshot: () => ({ mapSeed: options.mapSeed ?? 12345 }),
    },
    systems: {
      getTerrainSystem: () => terrainSystem,
      getEntityFactory,
      getAnimalSystem: () => animalSystem,
    },
  };

  const moveCameraToCartesian = (x: number, y: number) => {
    const iso = toIso(x, y);
    worldView.centerX = iso.x;
    worldView.centerY = iso.y;
  };

  return {
    context: context as unknown as ConstructorParameters<typeof InfiniteMapSystem>[0],
    scene,
    time,
    moveCameraToCartesian,
    trees,
    animals,
    goldMines,
    graphics,
    fertileZones,
    entityFactory,
    animalSystem,
    getEntityFactory,
    shutdownListeners,
  };
}

describe('InfiniteMapSystem', () => {
  it('generates the initial 5x5 chunk grid at t=0 and deduplicates subsequent updates', () => {
    const h = createHarness({ initialTime: 0 });
    const sys = new InfiniteMapSystem(h.context);

    expect(sys.getGeneratedChunkCount()).toBe(25);
    expect(sys.hasGeneratedChunk(0, 0)).toBe(true);
    expect(sys.hasGeneratedChunk(2, 2)).toBe(true);
    expect(sys.hasGeneratedChunk(-2, -2)).toBe(true);

    const treesAfterInit = h.trees.length;
    const goldAfterInit = h.goldMines.length;

    // Throttled update within 500ms does not generate new chunks even if camera moves
    h.moveCameraToCartesian(CHUNK_SIZE * 5, CHUNK_SIZE * 5);
    h.time.now = 250;
    sys.update();
    expect(sys.getGeneratedChunkCount()).toBe(25);
    expect(sys.hasGeneratedChunk(5, 5)).toBe(false);

    // After 500ms, moving camera generates the new 5x5 window without re-generating old chunks
    h.time.now = 500;
    sys.update();
    expect(sys.getGeneratedChunkCount()).toBe(50);
    expect(sys.hasGeneratedChunk(5, 5)).toBe(true);
    expect(h.trees.length).toBeGreaterThanOrEqual(treesAfterInit);
    expect(h.goldMines.length).toBeGreaterThanOrEqual(goldAfterInit);
  });

  it('never spawns trees, wildlife, fertile meadows, or gold veins over water', () => {
    const h = createHarness({
      getHeightAt: () => TERRAIN_CONFIG.WATER_LEVEL - 0.15,
      getBiomeAt: () => 'deep',
    });
    const sys = new InfiniteMapSystem(h.context);

    // Pan across a wide frontier region
    for (let step = 1; step <= 6; step++) {
      h.moveCameraToCartesian(step * CHUNK_SIZE * 4, step * CHUNK_SIZE * 2);
      h.time.now += 600;
      sys.update();
    }

    expect(h.trees).toHaveLength(0);
    expect(h.animals).toHaveLength(0);
    expect(h.fertileZones).toHaveLength(0);
    expect(h.goldMines).toHaveLength(0);
    expect(h.graphics).toHaveLength(0);
  });

  it('rejects fertile meadows and frontier gold mines on unbuildable cliffs', () => {
    const h = createHarness({
      getHeightAt: () => TERRAIN_CONFIG.WATER_LEVEL + 0.4,
      getBiomeAt: () => 'grass',
      getSlopeAt: () => ({ isBuildable: false }),
    });
    const sys = new InfiniteMapSystem(h.context);

    for (let step = 1; step <= 8; step++) {
      h.moveCameraToCartesian(step * CHUNK_SIZE * 4, 0);
      h.time.now += 600;
      sys.update();
    }

    expect(h.fertileZones).toHaveLength(0);
    expect(h.goldMines).toHaveLength(0);
  });

  it('draws two-layer organic meadow ellipses and spawns outer-chunk frontier gold veins on buildable terrain', () => {
    const h = createHarness({
      mapSeed: 77777,
      getHeightAt: () => TERRAIN_CONFIG.WATER_LEVEL + 0.35,
      getBiomeAt: () => 'grass',
      getSlopeAt: () => ({ isBuildable: true }),
    });
    const sys = new InfiniteMapSystem(h.context);

    for (let gx = 0; gx < 6; gx++) {
      for (let gy = 0; gy < 4; gy++) {
        h.moveCameraToCartesian(gx * CHUNK_SIZE * 5, gy * CHUNK_SIZE * 5);
        h.time.now += 600;
        sys.update();
      }
    }

    expect(h.fertileZones.length).toBeGreaterThan(0);
    expect(h.graphics.length).toBe(h.fertileZones.length);
    for (const gfx of h.graphics) {
      expect(gfx.depth).toBe(-9500);
      expect(gfx.fills).toHaveLength(2);
      expect(gfx.ellipses).toHaveLength(2);
      expect(gfx.ellipses[0].w).toBeGreaterThan(gfx.ellipses[1].w);
    }

    expect(h.goldMines.length).toBeGreaterThan(0);
    expect(h.animals.length).toBeGreaterThan(0);
  });

  it('produces deterministic spawns for the same mapSeed and camera path', () => {
    const runPass = () => {
      const h = createHarness({ mapSeed: 424242 });
      const sys = new InfiniteMapSystem(h.context);
      h.moveCameraToCartesian(CHUNK_SIZE * 4, CHUNK_SIZE * 3);
      h.time.now = 600;
      sys.update();
      return {
        trees: h.trees,
        animals: h.animals,
        fertileZones: h.fertileZones.map((z) => ({ x: z.x, y: z.y, radius: z.radius })),
        goldMines: h.goldMines,
      };
    };

    expect(runPass()).toEqual(runPass());
  });

  it('hoists getEntityFactory once per chunk, skips stationary chunk updates, and destroys meadow graphics on SHUTDOWN (#795)', () => {
    const h = createHarness({
      mapSeed: 77777,
      getHeightAt: () => TERRAIN_CONFIG.WATER_LEVEL + 0.35,
      getBiomeAt: () => 'grass',
      getSlopeAt: () => ({ isBuildable: true }),
    });
    const sys = new InfiniteMapSystem(h.context);

    // 25 initial chunks -> getEntityFactory called exactly once per chunk
    expect(h.getEntityFactory).toHaveBeenCalledTimes(25);
    expect(h.shutdownListeners.size).toBe(1);

    // Stationary camera ticks skip 5x5 scanning cleanly
    h.getEntityFactory.mockClear();
    h.time.now = 600;
    sys.update();
    h.time.now = 1200;
    sys.update();
    expect(h.getEntityFactory).not.toHaveBeenCalled();

    // Pan until at least one fertile meadow graphics object is created
    for (let gx = 1; gx <= 4 && h.graphics.length === 0; gx++) {
      h.moveCameraToCartesian(gx * CHUNK_SIZE * 5, 0);
      h.time.now += 600;
      sys.update();
    }
    expect(h.graphics.length).toBeGreaterThan(0);

    // Scene SHUTDOWN destroys all tracked meadow graphics, clears chunks, and makes destroy/update idempotent no-ops
    h.scene.events.emitShutdown();
    expect(h.shutdownListeners.size).toBe(0);
    expect(sys.getGeneratedChunkCount()).toBe(0);
    expect(h.graphics.every((g) => g.destroyed)).toBe(true);

    // Subsequent destroy() and update() after shutdown do not throw or regenerate chunks
    sys.destroy();
    h.moveCameraToCartesian(CHUNK_SIZE * 20, CHUNK_SIZE * 20);
    h.time.now += 1000;
    sys.update();
    expect(sys.getGeneratedChunkCount()).toBe(0);
  });

  it('handles clock rewinds, guards non-finite timestamps/camera coordinates, and validates chunk keys', () => {
    const h = createHarness({ initialTime: 2000 });
    const sys = new InfiniteMapSystem(h.context);
    expect(sys.getGeneratedChunkCount()).toBe(25);

    // Non-integer chunk coordinates return false cleanly
    expect(sys.hasGeneratedChunk(Number.NaN, 0)).toBe(false);
    expect(sys.hasGeneratedChunk(0.5, 1)).toBe(false);

    // Non-finite timestamp does not poison lastUpdate or bypass throttle
    h.moveCameraToCartesian(CHUNK_SIZE * 6, 0);
    h.time.now = Number.NaN;
    sys.update();
    expect(sys.getGeneratedChunkCount()).toBe(25);

    // Non-finite camera worldView does not hang or corrupt chunk state
    h.time.now = 3000;
    h.scene.cameras.main.worldView.centerX = Number.POSITIVE_INFINITY;
    sys.update();
    expect(sys.getGeneratedChunkCount()).toBe(25);

    // Clock rewind (e.g., after scene reset / save-load) resumes chunk streaming instead of freezing
    h.moveCameraToCartesian(CHUNK_SIZE * 6, 0);
    h.time.now = 100;
    sys.update();
    expect(sys.getGeneratedChunkCount()).toBe(50);
    expect(sys.hasGeneratedChunk(6, 0)).toBe(true);
  });

  it('never spawns trees when terrain reports Object.prototype biome keys and guards out-of-range chunk coordinates', () => {
    const h = createHarness({
      mapSeed: 12345,
      getHeightAt: () => TERRAIN_CONFIG.WATER_LEVEL + 0.35,
      getBiomeAt: () => 'toString',
      getSlopeAt: () => ({ isBuildable: true }),
    });
    const sys = new InfiniteMapSystem(h.context);

    expect(sys.getGeneratedChunkCount()).toBe(25);
    expect(h.trees).toHaveLength(0);
    expect(sys.hasGeneratedChunk(0x100000, 0)).toBe(false);
    expect(sys.hasGeneratedChunk(-0x100001, 0)).toBe(false);
  });
});
