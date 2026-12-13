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
} = {}) {
  const fertileZones: Array<{ x: number; y: number; radius: number }> = [];
  const graphicsCalls: Array<{ fillStyle: ReturnType<typeof vi.fn>; fillEllipse: ReturnType<typeof vi.fn> }> = [];
  const spawnedTrees: Array<{ x: number; y: number }> = [];
  const spawnedGoldMines: Array<{ x: number; y: number }> = [];
  const spawnedAnimals: Array<{ x: number; y: number; species: unknown }> = [];

  const snapshot = {
    mapWidth: options.mapWidth ?? 2400,
    mapHeight: options.mapHeight ?? 2400,
    mapMode: options.mapMode ?? MapMode.FIXED,
    mapPreset: options.mapPreset ?? MapPreset.STANDARD,
  };

  const mockContext = {
    scene: {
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
          };
          graphicsCalls.push(gfx);
          return gfx;
        }),
      },
    },
    state: {
      getSnapshot: () => snapshot,
    },
    systems: {
      getTerrainSystem: () => ({
        getHeightAt: options.getHeightAt ?? (() => TERRAIN_CONFIG.WATER_LEVEL + 0.4),
        getBiomeAt: options.getBiomeAt ?? (() => 'grass'),
        getSlopeAt: options.getSlopeAt ?? (() => ({ isBuildable: true })),
      }),
      getEntityFactory: () => ({
        spawnTree: vi.fn((x: number, y: number) => spawnedTrees.push({ x, y })),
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
  };
}

describe('MapGenerationSystem', () => {
  it('places fertile zones only on arable buildable terrain and draws two-layer meadow visuals', () => {
    // Left half of map is deep water, right half is arable grass
    const harness = createHarness({
      mapWidth: 2000,
      mapHeight: 2000,
      getHeightAt: (x) => (x < 1000 ? TERRAIN_CONFIG.WATER_LEVEL - 0.3 : TERRAIN_CONFIG.WATER_LEVEL + 0.4),
      getBiomeAt: (x) => (x < 1000 ? 'deep' : 'grass'),
    });

    harness.system.generateFertileZones();

    expect(harness.fertileZones.length).toBeGreaterThan(0);
    for (const zone of harness.fertileZones) {
      expect(zone.x).toBeGreaterThanOrEqual(1000);
    }
    // Every fertile zone graphics object draws 2 layered organic meadow ellipses
    for (const gfx of harness.graphicsCalls) {
      expect(gfx.fillEllipse).toHaveBeenCalledTimes(2);
    }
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
});
