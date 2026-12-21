import { describe, expect, it, vi } from 'vitest';
import { TERRAIN_CONFIG } from '../../constants';
import { MapMode, MapPreset } from '../../types';
import { FRONTIER_MIN_CENTER_DIST } from '../runtime/RegionalResourceMapModel';
import { MapGenerationSystem } from './MapGenerationSystem';

vi.mock('phaser', () => {
  class Circle {
    constructor(public x: number, public y: number, public radius: number) {}
  }
  return {
    default: {
      Geom: { Circle },
      Scenes: {
        Events: { SHUTDOWN: 'shutdown' },
      },
      Math: {
        Distance: {
          Between: (x1: number, y1: number, x2: number, y2: number) => Math.hypot(x2 - x1, y2 - y1),
        },
      },
    },
  };
});

function makeSeededRng(seed = 4242): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}

function createHarness(options: {
  mapWidth?: number;
  mapHeight?: number;
  mapMode?: MapMode;
  mapPreset?: MapPreset;
  seed?: number;
  getHeightAt?: (x: number, y: number) => number;
  getBiomeAt?: (x: number, y: number) => string;
  getSlopeAt?: (x: number, y: number) => { isBuildable: boolean };
  onTreeSpawn?: () => void;
} = {}) {
  const fertileZones: Array<{ x: number; y: number; radius: number }> = [];
  const graphicsCalls: Array<{
    setDepth: ReturnType<typeof vi.fn>;
    fillStyle: ReturnType<typeof vi.fn>;
    fillEllipse: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
  }> = [];
  const spawnedTrees: Array<{ x: number; y: number }> = [];
  const spawnedGoldMines: Array<{ x: number; y: number }> = [];
  const spawnedAnimals: Array<{ x: number; y: number; species: unknown }> = [];
  const shutdownListeners = new Set<() => void>();

  const snapshot = {
    mapWidth: options.mapWidth ?? 2400,
    mapHeight: options.mapHeight ?? 2400,
    mapMode: options.mapMode ?? MapMode.FIXED,
    mapPreset: options.mapPreset ?? MapPreset.STANDARD,
  };
  const getSnapshot = vi.fn(() => snapshot);

  const events = {
    once: vi.fn((event: string, fn: () => void) => {
      if (event === 'shutdown') shutdownListeners.add(fn);
    }),
    off: vi.fn((event: string, fn: () => void) => {
      if (event === 'shutdown') shutdownListeners.delete(fn);
    }),
    emitShutdown: () => {
      for (const fn of [...shutdownListeners]) {
        shutdownListeners.delete(fn);
        fn();
      }
    },
    listenerCount: () => shutdownListeners.size,
  };

  const mockContext = {
    events,
    scene: {
      events,
      fertileZones,
      add: {
        graphics: vi.fn(() => {
          const gfx = {
            setDepth: vi.fn(),
            fillStyle: vi.fn(),
            fillEllipse: vi.fn(),
            lineStyle: vi.fn(),
            beginPath: vi.fn(),
            moveTo: vi.fn(),
            lineTo: vi.fn(),
            closePath: vi.fn(),
            strokePath: vi.fn(),
            destroy: vi.fn(),
          };
          graphicsCalls.push(gfx);
          return gfx;
        }),
      },
    },
    state: {
      getSnapshot,
    },
    systems: {
      getTerrainSystem: () => ({
        getHeightAt: options.getHeightAt ?? (() => TERRAIN_CONFIG.WATER_LEVEL + 0.4),
        getBiomeAt: options.getBiomeAt ?? (() => 'grass'),
        getSlopeAt: options.getSlopeAt ?? (() => ({ isBuildable: true })),
      }),
      getEntityFactory: () => ({
        spawnTree: vi.fn((x: number, y: number) => {
          spawnedTrees.push({ x, y });
          options.onTreeSpawn?.();
        }),
        spawnGoldMine: vi.fn((x: number, y: number) => spawnedGoldMines.push({ x, y })),
      }),
      getAnimalSystem: () => ({
        spawnAnimal: vi.fn((x: number, y: number, species: unknown) => spawnedAnimals.push({ x, y, species })),
      }),
    },
  };

  const system = new MapGenerationSystem(mockContext as never, makeSeededRng(options.seed ?? 4242));

  return {
    system,
    fertileZones,
    graphicsCalls,
    spawnedTrees,
    spawnedGoldMines,
    spawnedAnimals,
    events,
    getSnapshot,
  };
}

describe('MapGenerationSystem', () => {
  it('places fertile zones only on arable buildable terrain and batches two-layer meadow visuals into one Graphics object', () => {
    // Left half of map is deep water, right half is arable grass
    const harness = createHarness({
      mapWidth: 2000,
      mapHeight: 2000,
      getHeightAt: (x) => (x < 1000 ? TERRAIN_CONFIG.WATER_LEVEL - 0.3 : TERRAIN_CONFIG.WATER_LEVEL + 0.4),
      getBiomeAt: (x) => (x < 1000 ? 'deep' : 'grass'),
    });

    harness.system.generateFertileZones();

    expect(harness.fertileZones.length).toBeGreaterThan(1);
    for (const zone of harness.fertileZones) {
      expect(zone.x).toBeGreaterThanOrEqual(1000);
    }
    // All fertile zones share a single batched Graphics object (1 draw call) with 2 ellipses per zone
    expect(harness.graphicsCalls).toHaveLength(1);
    expect(harness.graphicsCalls[0].setDepth).toHaveBeenCalledWith(-9500);
    expect(harness.graphicsCalls[0].fillEllipse).toHaveBeenCalledTimes(harness.fertileZones.length * 2);
  });

  it('destroys environment and fertile Graphics on scene shutdown and guards post-destroy calls', () => {
    const harness = createHarness({ mapWidth: 2000, mapHeight: 2000 });

    expect(harness.events.once).toHaveBeenCalledWith('shutdown', expect.any(Function));
    expect(harness.events.listenerCount()).toBe(1);

    harness.system.createEnvironment();
    harness.system.generateFertileZones();
    // 2 graphics from createEnvironment (border + grid) + 1 batched fertileGraphics
    expect(harness.graphicsCalls).toHaveLength(3);

    harness.events.emitShutdown();

    for (const gfx of harness.graphicsCalls) {
      expect(gfx.destroy).toHaveBeenCalledTimes(1);
    }
    expect(harness.events.listenerCount()).toBe(0);

    // Post-destroy calls must no-op and not allocate new Graphics or spawn entities
    harness.system.createEnvironment();
    harness.system.generateFertileZones();
    harness.system.generateForestsAndAnimals();
    harness.system.spawnStartingForest(1000, 1000, 10);
    harness.system.spawnStartingGoldMines(1000, 1000, 4);
    harness.system.destroy(); // idempotent

    expect(harness.graphicsCalls).toHaveLength(3);
    expect(harness.spawnedTrees).toHaveLength(0);
    expect(harness.spawnedGoldMines).toHaveLength(0);
    expect(harness.spawnedAnimals).toHaveLength(0);
  });

  it('aborts generateForestsAndAnimalsAsync cleanly when destroyed mid-generation', async () => {
    let destroySystem: (() => void) | null = null;
    const harness = createHarness({
      mapWidth: 2800,
      mapHeight: 2800,
      seed: 777,
      onTreeSpawn: () => {
        destroySystem?.();
      },
    });
    destroySystem = () => harness.system.destroy();

    await harness.system.generateForestsAndAnimalsAsync();

    // Stopped immediately after the first tree triggered destroy(): no more trees, wildlife, or frontier mines
    expect(harness.spawnedTrees).toHaveLength(1);
    expect(harness.spawnedAnimals).toHaveLength(0);
    expect(harness.spawnedGoldMines).toHaveLength(0);
  });

  it('hoists snapshot reads during forest and wildlife generation without extra per-entity lookups', () => {
    const harness = createHarness({ mapWidth: 2400, mapHeight: 2400, seed: 1234 });
    harness.system.generateForestsAndAnimals();

    // 1 snapshot read in generateForestsAndAnimalsWork + 1 in spawnFrontierMiningOutposts
    expect(harness.getSnapshot).toHaveBeenCalledTimes(2);
    expect(harness.spawnedTrees.length).toBeGreaterThan(0);
    expect(harness.spawnedAnimals.length).toBeGreaterThan(0);
  });

  it('guarantees starting woodland timber on sparse grass starts without overlapping the TC plaza', () => {
    const harness = createHarness({
      mapWidth: 2400,
      mapHeight: 2400,
      getBiomeAt: () => 'grass',
    });

    harness.system.spawnStartingForest(1200, 1200, 20);

    expect(harness.spawnedTrees.length).toBeGreaterThanOrEqual(6);
    for (const tree of harness.spawnedTrees) {
      const dist = Math.hypot(tree.x - 1200, tree.y - 1200);
      expect(dist).toBeGreaterThanOrEqual(109.9);
      expect(dist).toBeLessThanOrEqual(300.1);
    }
  });

  it('seeds deterministic outer-frontier satellite gold mine clusters during map generation', () => {
    const harnessA = createHarness({ mapWidth: 2800, mapHeight: 2800, seed: 9001 });
    const harnessB = createHarness({ mapWidth: 2800, mapHeight: 2800, seed: 9001 });

    harnessA.system.generateForestsAndAnimals();
    harnessB.system.generateForestsAndAnimals();

    expect(harnessA.spawnedGoldMines).toEqual(harnessB.spawnedGoldMines);
    expect(harnessA.spawnedTrees).toEqual(harnessB.spawnedTrees);
    expect(harnessA.spawnedAnimals).toEqual(harnessB.spawnedAnimals);
    expect(harnessA.spawnedGoldMines.length).toBeGreaterThanOrEqual(4);

    for (const mine of harnessA.spawnedGoldMines) {
      const distFromCenter = Math.hypot(mine.x - 1400, mine.y - 1400);
      // Veins are clustered within ~92px around centers >= FRONTIER_MIN_CENTER_DIST (580px)
      expect(distFromCenter).toBeGreaterThanOrEqual(FRONTIER_MIN_CENTER_DIST - 100);
    }
  });

  it('skips frontier mining outposts in Infinite map mode where chunks stream dynamically', () => {
    const harness = createHarness({ mapWidth: 2800, mapHeight: 2800, mapMode: MapMode.INFINITE });
    const count = harness.system.spawnFrontierMiningOutposts();
    expect(count).toBe(0);
    expect(harness.spawnedGoldMines).toHaveLength(0);
  });

  it('rejects water and unbuildable slopes when spawning starting gold mines', () => {
    const harness = createHarness({
      mapWidth: 2400,
      mapHeight: 2400,
      getHeightAt: () => TERRAIN_CONFIG.WATER_LEVEL - 0.2,
      getBiomeAt: () => 'deep',
      getSlopeAt: () => ({ isBuildable: false }),
    });

    harness.system.spawnStartingGoldMines(1200, 1200, 4);
    expect(harness.spawnedGoldMines).toHaveLength(0);
  });

  it('guards TREE_DENSITY and map dimensions against Object.prototype keys and non-finite bounds', () => {
    expect(Object.isFrozen(MapGenerationSystem.TREE_DENSITY)).toBe(true);
    expect(MapGenerationSystem.getTreeDensity('forest')).toBe(1.0);
    for (const badKey of ['toString', 'constructor', 'valueOf', '__proto__', 'unknown'] as const) {
      expect(MapGenerationSystem.getTreeDensity(badKey)).toBe(0);
    }

    const harness = createHarness({ mapWidth: Number.POSITIVE_INFINITY, mapHeight: Number.NaN });
    harness.system.createEnvironment();
    harness.system.generateFertileZones();
    harness.system.generateForestsAndAnimals();
    harness.system.spawnStartingForest(Number.NaN, 1200, 10);
    harness.system.spawnStartingGoldMines(1200, Number.POSITIVE_INFINITY, 4);
    expect(harness.spawnedTrees).toHaveLength(0);
    expect(harness.spawnedGoldMines).toHaveLength(0);
  });
});
