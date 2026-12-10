/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi } from 'vitest';

import { Age } from '../../types';
import {
  EmergentRoadSystem,
  ROAD_DECAY_INTERVAL_MS,
  ROAD_HEAT_THRESHOLDS,
  ROAD_SAMPLE_INTERVAL_MS,
  ROAD_SPEED_MULTIPLIERS,
  RoadTier,
  resolveRoadTierForHeat,
  type RoadTerrainProbe,
} from './EmergentRoadSystem';

function makeFlatTerrain(overrides: Partial<RoadTerrainProbe> = {}): RoadTerrainProbe {
  return {
    getHeightAt: () => 0.45,
    getWaterLevel: () => 0.25,
    getSlopeAt: () => ({ slope: 0.02, isBuildable: true }),
    ...overrides,
  };
}

function makeMockContext(opts: {
  age?: Age;
  villagers?: any[];
  units?: any[];
  buildings?: any[];
  stressTestConfig?: unknown;
  withBlitter?: boolean;
} = {}): any {
  const blitters: Array<{ key: string; bobs: Array<{ x: number; y: number }>; destroyed: boolean; depth: number }> = [];
  const createdTextures = new Set<string>();

  const scene: any = {
    currentAge: opts.age ?? Age.VILLAGE,
    stressTestConfig: opts.stressTestConfig,
    worldLayer: { add: vi.fn() },
  };

  if (opts.withBlitter) {
    const fakeCtx = {
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      clip: vi.fn(),
      fillRect: vi.fn(),
      stroke: vi.fn(),
      createRadialGradient: () => ({ addColorStop: vi.fn() }),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
    };
    scene.textures = {
      exists: (k: string) => createdTextures.has(k),
      createCanvas: (k: string) => {
        createdTextures.add(k);
        return { context: fakeCtx, refresh: vi.fn() };
      },
    };
    scene.add = {
      blitter: (_x: number, _y: number, key: string) => {
        const record = { key, bobs: [] as Array<{ x: number; y: number }>, destroyed: false, depth: 0 };
        blitters.push(record);
        const blitterObj: any = {
          setDepth: (d: number) => {
            record.depth = d;
            return blitterObj;
          },
          clear: () => {
            record.bobs.length = 0;
          },
          create: (x: number, y: number) => {
            record.bobs.push({ x, y });
          },
          destroy: () => {
            record.destroyed = true;
          },
        };
        return blitterObj;
      },
    };
  }

  return {
    state: {
      getSnapshot: () => ({ currentAge: scene.currentAge }),
    },
    entities: {
      getUnits: () => ({ getChildren: () => opts.units ?? [] }),
      getBuildings: () => ({ getChildren: () => opts.buildings ?? [] }),
    },
    systems: {
      getVillagerSystem: () => ({ getAllVillagers: () => opts.villagers ?? [] }),
    },
    scene,
    _blitters: blitters,
  };
}

describe('EmergentRoadSystem (Living City Phase 3 #446)', () => {
  it('progresses heat through NONE -> WORN_TRAIL -> DIRT_ROAD -> PAVED_ROAD and unlocks Town cobblestone paving earlier', () => {
    expect(resolveRoadTierForHeat(0, Age.VILLAGE)).toBe(RoadTier.NONE);
    expect(resolveRoadTierForHeat(ROAD_HEAT_THRESHOLDS.WORN_TRAIL, Age.VILLAGE)).toBe(RoadTier.WORN_TRAIL);
    expect(resolveRoadTierForHeat(ROAD_HEAT_THRESHOLDS.DIRT_ROAD, Age.VILLAGE)).toBe(RoadTier.DIRT_ROAD);
    // Heat 25 is still Dirt in Village Age, but upgrades to Paved Cobblestone in Town Age
    expect(resolveRoadTierForHeat(25, Age.VILLAGE)).toBe(RoadTier.DIRT_ROAD);
    expect(resolveRoadTierForHeat(25, Age.TOWN)).toBe(RoadTier.PAVED_ROAD);
    expect(resolveRoadTierForHeat(ROAD_HEAT_THRESHOLDS.PAVED_ROAD_VILLAGE, Age.VILLAGE)).toBe(RoadTier.PAVED_ROAD);
  });

  it('stamps traffic only for moving actors on walkable land and ignores stationary, water, and cliff cells', () => {
    const movingVillager = { x: 100, y: 100, hp: 50 };
    const idleVillager = { x: 300, y: 300, hp: 50 };
    const waterUnit = { x: 500, y: 500, active: true };
    const cliffUnit = { x: 700, y: 700, active: true };

    const terrain = makeFlatTerrain({
      getHeightAt: (wx, wy) => (wx >= 480 && wx <= 540 && wy >= 480 && wy <= 540 ? 0.1 : 0.45),
      getSlopeAt: (wx, wy) => ({
        slope: wx >= 672 && wx <= 768 && wy >= 672 && wy <= 768 ? 0.5 : 0.02,
        isBuildable: !(wx >= 672 && wx <= 768 && wy >= 672 && wy <= 768),
      }),
    });

    const ctx = makeMockContext({
      villagers: [movingVillager, idleVillager],
      units: [waterUnit, cliffUnit],
    });
    const roads = new EmergentRoadSystem(ctx, terrain, 1024, 1024);

    // First sample registers initial positions without stamping heat yet
    roads.update(0);
    expect(roads.getRoadHeatAt(100, 100)).toBe(0);

    // Move villagers/units >= 8px across 3 throttled ticks inside the same 48px cell (96..144)
    for (let step = 1; step <= 3; step++) {
      movingVillager.x = 100 + step * 10;
      waterUnit.x = 500 + step * 10;
      cliffUnit.x = 700 + step * 10;
      roads.update(step * ROAD_SAMPLE_INTERVAL_MS);
    }

    // Moving villager crossed WORN_TRAIL threshold (3 * 1.2 = 3.6 >= 3.0)
    expect(roads.getRoadTierAt(120, 100)).toBe(RoadTier.WORN_TRAIL);
    expect(roads.getRoadSpeedMultiplierAt(120, 100)).toBe(ROAD_SPEED_MULTIPLIERS[RoadTier.WORN_TRAIL]);

    // Idle villager, water unit, and cliff unit produced zero road heat
    expect(roads.getRoadHeatAt(300, 300)).toBe(0);
    expect(roads.getRoadHeatAt(520, 500)).toBe(0);
    expect(roads.getRoadHeatAt(720, 700)).toBe(0);
  });

  it('decays unused worn trails gently while preserving established dirt and paved roads and upgrading on Town Age', () => {
    const ctx = makeMockContext({ age: Age.VILLAGE });
    const roads = new EmergentRoadSystem(ctx, makeFlatTerrain(), 1024, 1024);

    roads.recordTrafficAt(100, 100, ROAD_HEAT_THRESHOLDS.WORN_TRAIL + 0.05, Age.VILLAGE);
    roads.recordTrafficAt(200, 200, 25, Age.VILLAGE);

    expect(roads.getRoadTierAt(100, 100)).toBe(RoadTier.WORN_TRAIL);
    expect(roads.getRoadTierAt(200, 200)).toBe(RoadTier.DIRT_ROAD);

    // One decay tick drops lightly worn trail below threshold, while dirt road remains intact
    roads.runDecayAndAgeRefresh(Age.VILLAGE);
    expect(roads.getRoadTierAt(100, 100)).toBe(RoadTier.NONE);
    expect(roads.getRoadTierAt(200, 200)).toBe(RoadTier.DIRT_ROAD);

    // Advancing to Town Age upgrades the high-traffic dirt road (heat 25 >= 24) to PAVED_ROAD
    ctx.scene.currentAge = Age.TOWN;
    roads.runDecayAndAgeRefresh(Age.TOWN);
    expect(roads.getRoadTierAt(200, 200)).toBe(RoadTier.PAVED_ROAD);
    expect(roads.getRoadSpeedMultiplierAt(200, 200)).toBe(ROAD_SPEED_MULTIPLIERS[RoadTier.PAVED_ROAD]);
  });

  it('deterministically seeds identical settlement desire paths regardless of building list order', () => {
    const terrain = makeFlatTerrain();
    const buildingsA = [
      { x: 200, y: 200, owner: 0 },
      { x: 360, y: 200, owner: 0 },
      { x: 200, y: 360, owner: 0 },
    ];
    const buildingsB = [...buildingsA].reverse();

    const roadsA = new EmergentRoadSystem(makeMockContext({ age: Age.TOWN }), terrain, 1024, 1024);
    const roadsB = new EmergentRoadSystem(makeMockContext({ age: Age.TOWN }), terrain, 1024, 1024);

    expect(roadsA.seedSettlementPaths(buildingsA, Age.TOWN)).toBeGreaterThan(0);
    expect(roadsB.seedSettlementPaths(buildingsB, Age.TOWN)).toBeGreaterThan(0);

    for (let y = 160; y <= 400; y += 48) {
      for (let x = 160; x <= 400; x += 48) {
        expect(roadsA.getRoadTierAt(x, y)).toBe(roadsB.getRoadTierAt(x, y));
      }
    }
    expect(roadsA.getRoadTierAt(280, 200)).toBe(RoadTier.DIRT_ROAD);
  });

  it('rebuilds batched Blitters only on tier transitions, skips stress mode, and cleans up on destroy', () => {
    const villager = { x: 100, y: 100, hp: 50 };
    const ctx = makeMockContext({ villagers: [villager], withBlitter: true });
    const roads = new EmergentRoadSystem(ctx, makeFlatTerrain(), 1024, 1024);

    roads.update(0);
    expect(roads.getStats().rebuildCount).toBe(0);

    // Move enough to cross WORN_TRAIL threshold
    for (let step = 1; step <= 3; step++) {
      villager.x = 100 + step * 10;
      roads.update(step * ROAD_SAMPLE_INTERVAL_MS);
    }
    expect(roads.getStats().rebuildCount).toBe(1);
    expect(ctx._blitters).toHaveLength(3);
    expect(ctx._blitters[0].bobs.length).toBe(1);

    // Subsequent steady ticks with no tier changes do not trigger Blitter rebuilds
    roads.update(4 * ROAD_SAMPLE_INTERVAL_MS);
    roads.update(5 * ROAD_SAMPLE_INTERVAL_MS);
    expect(roads.getStats().rebuildCount).toBe(1);

    // Stress mode skips updates entirely
    const stressCtx = makeMockContext({ villagers: [villager], stressTestConfig: { enabled: true } });
    const stressRoads = new EmergentRoadSystem(stressCtx, makeFlatTerrain(), 1024, 1024);
    stressRoads.update(ROAD_DECAY_INTERVAL_MS);
    expect(stressRoads.getStats().totalActiveCells).toBe(0);

    roads.destroy();
    expect(ctx._blitters.every((b: { destroyed: boolean }) => b.destroyed)).toBe(true);
  });

  it('round-trips earned road tiers via sparse serialization and clears stale roads on legacy saves', () => {
    const terrain = {
      getHeightAt: (wx: number) => (wx > 800 ? 0.1 : 0.6),
      getWaterLevel: () => 0.3,
      getSlopeAt: () => ({ slope: 0.05, isBuildable: true }),
    };
    const source = new EmergentRoadSystem(makeMockContext({ age: Age.TOWN }), terrain, 1024, 1024);
    source.recordTrafficAt(120, 120, 4.0, Age.TOWN);   // WORN_TRAIL
    source.recordTrafficAt(240, 240, 12.0, Age.TOWN);  // DIRT_ROAD
    source.recordTrafficAt(360, 360, 28.0, Age.TOWN);  // PAVED_ROAD

    const snapshot = source.serializeState();
    expect(snapshot.cells).toHaveLength(3);

    const restored = new EmergentRoadSystem(makeMockContext({ age: Age.TOWN, withBlitter: true }), terrain, 1024, 1024);
    // Inject a malformed water cell and out-of-bounds cell to verify defensive sanitization.
    const dirtySnapshot = {
      ...snapshot,
      cells: [...snapshot.cells, [-1, 30] as [number, number], [999999, 30] as [number, number]],
    };
    expect(restored.restoreState(dirtySnapshot, Age.TOWN)).toBe(true);
    expect(restored.getRoadTierAt(120, 120)).toBe(RoadTier.WORN_TRAIL);
    expect(restored.getRoadTierAt(240, 240)).toBe(RoadTier.DIRT_ROAD);
    expect(restored.getRoadTierAt(360, 360)).toBe(RoadTier.PAVED_ROAD);
    expect(restored.getRoadSpeedMultiplierAt(360, 360)).toBe(ROAD_SPEED_MULTIPLIERS[RoadTier.PAVED_ROAD]);

    // Legacy save with undefined road payload clears stale roads and returns false so desire-path seeding can run.
    expect(restored.restoreState(undefined, Age.TOWN)).toBe(false);
    expect(restored.getStats().totalActiveCells).toBe(0);

    source.destroy();
    restored.destroy();
  });

  it('hot-swaps painted Roman road atlas frames onto existing canvas textures in-place and guards after destroy (#477)', () => {
    const texMap = new Map<string, { context: any; refresh: ReturnType<typeof vi.fn> }>();
    const ctx = makeMockContext({ withBlitter: true });
    ctx.scene.textures = {
      exists: (k: string) => texMap.has(k),
      createCanvas: (k: string) => {
        const fakeCtx = {
          clearRect: vi.fn(),
          save: vi.fn(),
          restore: vi.fn(),
          beginPath: vi.fn(),
          moveTo: vi.fn(),
          lineTo: vi.fn(),
          closePath: vi.fn(),
          clip: vi.fn(),
          fillRect: vi.fn(),
          stroke: vi.fn(),
          drawImage: vi.fn(),
          createRadialGradient: () => ({ addColorStop: vi.fn() }),
          fillStyle: '',
          strokeStyle: '',
          lineWidth: 1,
          imageSmoothingEnabled: false,
          imageSmoothingQuality: 'low',
        };
        const record = { context: fakeCtx, refresh: vi.fn() };
        texMap.set(k, record);
        return record;
      },
      get: (k: string) => texMap.get(k),
    };

    const sys = new EmergentRoadSystem(ctx, makeFlatTerrain(), 480, 480);
    sys.recordTrafficAt(120, 120, ROAD_HEAT_THRESHOLDS.DIRT_ROAD);
    sys.rebuildVisualLayers();

    const fakeImg = { width: 672, height: 120 } as unknown as CanvasImageSource & { width: number; height: number };
    expect(sys.applyPaintedRoadAtlas(fakeImg)).toBe(true);

    for (const key of ['_emergent_road_worn', '_emergent_road_dirt', '_emergent_road_paved']) {
      const rec = texMap.get(key);
      expect(rec).toBeDefined();
      expect(rec!.context.drawImage).toHaveBeenCalledTimes(1);
      // 1 refresh during procedural fallback + 1 refresh during painted atlas hot-swap
      expect(rec!.refresh).toHaveBeenCalledTimes(2);
    }

    sys.destroy();
    expect(sys.applyPaintedRoadAtlas(fakeImg)).toBe(false);
  });

  it('iterates active road cells with minTier filtering for minimap projection', () => {
    const sys = new EmergentRoadSystem(makeMockContext({ age: Age.TOWN }), makeFlatTerrain(), 480, 480);
    sys.recordTrafficAt(72, 72, ROAD_HEAT_THRESHOLDS.WORN_TRAIL, Age.TOWN);
    sys.recordTrafficAt(168, 168, ROAD_HEAT_THRESHOLDS.DIRT_ROAD, Age.TOWN);
    sys.recordTrafficAt(264, 264, ROAD_HEAT_THRESHOLDS.PAVED_ROAD_TOWN, Age.TOWN);

    const allVisited: Array<{ wx: number; wy: number; tier: RoadTier }> = [];
    sys.forEachActiveRoadCell((wx, wy, tier) => {
      allVisited.push({ wx, wy, tier });
    });
    expect(allVisited).toHaveLength(3);
    expect(allVisited.map((c) => c.tier).sort()).toEqual([
      RoadTier.WORN_TRAIL,
      RoadTier.DIRT_ROAD,
      RoadTier.PAVED_ROAD,
    ]);

    const pavedOnly: RoadTier[] = [];
    sys.forEachActiveRoadCell((_wx, _wy, tier) => {
      pavedOnly.push(tier);
    }, RoadTier.PAVED_ROAD);
    expect(pavedOnly).toEqual([RoadTier.PAVED_ROAD]);

    sys.destroy();
  });
});
