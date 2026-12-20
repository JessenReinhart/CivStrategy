/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi } from 'vitest';

vi.mock('phaser', () => ({ default: {} }));

import { Age, Season } from '../../types';
import {
  buildSmoothRoadSegments,
  EmergentRoadSystem,
  getRoadSpeedMultiplier,
  ROAD_CELL_SIZE,
  ROAD_DECAY_INTERVAL_MS,
  ROAD_HEAT_THRESHOLDS,
  ROAD_LAYER_TEXTURE_KEY,
  ROAD_SAMPLE_INTERVAL_MS,
  ROAD_SPEED_MULTIPLIERS,
  ROAD_STROKE_WIDTHS,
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
  season?: Season;
  villagers?: any[];
  units?: any[];
  buildings?: any[];
  districts?: any[];
  stressTestConfig?: unknown;
  withCanvasLayer?: boolean;
} = {}): any {
  const sprites: Array<{ key: string; x: number; y: number; depth: number; destroyed: boolean }> = [];
  const createdTextures = new Map<string, { context: any; refresh: ReturnType<typeof vi.fn> }>();

  const scene: any = {
    currentAge: opts.age ?? Age.VILLAGE,
    currentSeason: opts.season,
    stressTestConfig: opts.stressTestConfig,
    worldLayer: { add: vi.fn() },
  };

  if (opts.withCanvasLayer) {
    scene.textures = {
      exists: (k: string) => createdTextures.has(k),
      remove: (k: string) => {
        createdTextures.delete(k);
      },
      createCanvas: (k: string) => {
        const fakeCtx = {
          clearRect: vi.fn(),
          save: vi.fn(),
          restore: vi.fn(),
          scale: vi.fn(),
          beginPath: vi.fn(),
          moveTo: vi.fn(),
          lineTo: vi.fn(),
          quadraticCurveTo: vi.fn(),
          ellipse: vi.fn(),
          arc: vi.fn(),
          closePath: vi.fn(),
          fill: vi.fn(),
          fillRect: vi.fn(),
          stroke: vi.fn(),
          createPattern: vi.fn(() => ({ __pattern: true })),
          fillStyle: '',
          strokeStyle: '',
          lineWidth: 1,
          lineCap: 'butt',
          lineJoin: 'miter',
        };
        const rec = { context: fakeCtx, refresh: vi.fn() };
        createdTextures.set(k, rec);
        return rec;
      },
      get: (k: string) => createdTextures.get(k),
    };
    scene.add = {
      sprite: (x: number, y: number, key: string) => {
        const record = { key, x, y, depth: 0, destroyed: false };
        sprites.push(record);
        const spriteObj: any = {
          setOrigin: () => spriteObj,
          setDisplaySize: () => spriteObj,
          setDepth: (d: number) => {
            record.depth = d;
            return spriteObj;
          },
          destroy: () => {
            record.destroyed = true;
          },
        };
        return spriteObj;
      },
    };
  }

  return {
    state: {
      getSnapshot: () => ({
        currentAge: scene.currentAge,
        ...(scene.currentSeason !== undefined ? { currentSeason: scene.currentSeason } : {}),
      }),
    },
    entities: {
      getUnits: () => ({ getChildren: () => opts.units ?? [] }),
      getBuildings: () => ({ getChildren: () => opts.buildings ?? [] }),
    },
    systems: {
      getVillagerSystem: () => ({ getAllVillagers: () => opts.villagers ?? [] }),
      ...(opts.districts
        ? { getEmergentDistrictSystem: () => ({ getDistricts: () => opts.districts }) }
        : {}),
    },
    scene,
    _sprites: sprites,
    _textures: createdTextures,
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

  it('builds smooth quadratic Bezier road curves around corners, diagonal links, and 2x2 plaza fills', () => {
    const cols = 5;
    const rows = 5;
    const grid = new Uint8Array(cols * rows);
    const project = (gx: number, gy: number) => ({ x: gx * 40, y: gy * 20 });

    // L-turn corner: (1,1) -> (2,1) -> (2,2)
    grid[1 * cols + 1] = RoadTier.DIRT_ROAD;
    grid[1 * cols + 2] = RoadTier.DIRT_ROAD;
    grid[2 * cols + 2] = RoadTier.DIRT_ROAD;
    // Isolated cell at (4,4)
    grid[4 * cols + 4] = RoadTier.DIRT_ROAD;

    const lTurn = buildSmoothRoadSegments(grid, cols, rows, RoadTier.DIRT_ROAD, project);
    expect(lTurn.strokes.filter((s) => s.kind === 'quad')).toHaveLength(1);
    expect(lTurn.strokes.filter((s) => s.kind === 'line')).toHaveLength(2);
    expect(lTurn.strokes.filter((s) => s.kind === 'dot')).toHaveLength(1);
    expect(lTurn.plazas).toHaveLength(0);

    // Complete 2x2 plaza at (1,1)-(2,2) -> emits 1 interior plaza quad
    grid[2 * cols + 1] = RoadTier.DIRT_ROAD;
    const plaza = buildSmoothRoadSegments(grid, cols, rows, RoadTier.DIRT_ROAD, project);
    expect(plaza.plazas).toHaveLength(1);

    // Road widths stay sleek and proportional (not 112px grid diamonds)
    expect(ROAD_STROKE_WIDTHS[RoadTier.WORN_TRAIL]).toBeLessThan(12);
    expect(ROAD_STROKE_WIDTHS[RoadTier.DIRT_ROAD]).toBeLessThan(20);
    expect(ROAD_STROKE_WIDTHS[RoadTier.PAVED_ROAD]).toBeLessThan(24);
  });

  it('repaints the single terrain-aligned road canvas only on tier transitions, skips stress mode, and cleans up on destroy', () => {
    const villager = { x: 100, y: 100, hp: 50 };
    const ctx = makeMockContext({ villagers: [villager], withCanvasLayer: true });
    const roads = new EmergentRoadSystem(ctx, makeFlatTerrain(), 1024, 1024);

    roads.update(0);
    expect(roads.getStats().rebuildCount).toBe(0);

    // Move enough to cross WORN_TRAIL threshold
    for (let step = 1; step <= 3; step++) {
      villager.x = 100 + step * 10;
      roads.update(step * ROAD_SAMPLE_INTERVAL_MS);
    }
    expect(roads.getStats().rebuildCount).toBe(1);
    expect(ctx._sprites).toHaveLength(1);
    expect(ctx._sprites[0].key).toBe(ROAD_LAYER_TEXTURE_KEY);
    const layerTex = ctx._textures.get(ROAD_LAYER_TEXTURE_KEY);
    expect(layerTex).toBeDefined();
    expect(layerTex.refresh).toHaveBeenCalledTimes(1);

    // Subsequent steady ticks with no tier changes do not trigger canvas repaints
    roads.update(4 * ROAD_SAMPLE_INTERVAL_MS);
    roads.update(5 * ROAD_SAMPLE_INTERVAL_MS);
    expect(roads.getStats().rebuildCount).toBe(1);

    // Stress mode skips updates entirely
    const stressCtx = makeMockContext({ villagers: [villager], stressTestConfig: { enabled: true } });
    const stressRoads = new EmergentRoadSystem(stressCtx, makeFlatTerrain(), 1024, 1024);
    stressRoads.update(ROAD_DECAY_INTERVAL_MS);
    expect(stressRoads.getStats().totalActiveCells).toBe(0);

    roads.destroy();
    expect(ctx._sprites[0].destroyed).toBe(true);
    expect(ctx._textures.has(ROAD_LAYER_TEXTURE_KEY)).toBe(false);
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

    const restored = new EmergentRoadSystem(makeMockContext({ age: Age.TOWN, withCanvasLayer: true }), terrain, 1024, 1024);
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

  it('builds fine-scaled repeating patterns from the painted Roman road atlas and guards after destroy (#477)', () => {
    const ctx = makeMockContext({ withCanvasLayer: true });
    const fakeTileCtx = {
      fillRect: vi.fn(),
      fillStyle: '',
      drawImage: vi.fn(),
      imageSmoothingEnabled: false,
      imageSmoothingQuality: 'low',
    };
    const origDoc = globalThis.document;
    (globalThis as any).document = {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => fakeTileCtx,
      }),
    };

    try {
      const sys = new EmergentRoadSystem(ctx, makeFlatTerrain(), 480, 480);
      sys.recordTrafficAt(120, 120, ROAD_HEAT_THRESHOLDS.DIRT_ROAD);
      sys.rebuildVisualLayers();

      const fakeImg = { width: 672, height: 120 } as unknown as CanvasImageSource & { width: number; height: number };
      expect(sys.applyPaintedRoadAtlas(fakeImg)).toBe(true);
      expect(fakeTileCtx.drawImage).toHaveBeenCalledTimes(2);
      const layerTex = ctx._textures.get(ROAD_LAYER_TEXTURE_KEY);
      expect(layerTex.refresh).toHaveBeenCalledTimes(2);

      sys.destroy();
      expect(sys.applyPaintedRoadAtlas(fakeImg)).toBe(false);
    } finally {
      (globalThis as any).document = origDoc;
    }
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

  it('triggers entityFactory.refreshRoadFacingBuildings via TerrainSystem.updateEmergentRoads only when road tiers evolve (#524)', async () => {
    const { TerrainSystem } = await import('./TerrainSystem');
    const syncRoadCosts = vi.fn();
    const refreshRoadFacingBuildings = vi.fn();
    const fakeStats = { wornCells: 0, dirtCells: 0, pavedCells: 0 };
    const fakeTerrain = Object.create(TerrainSystem.prototype) as {
      emergentRoads: { update: ReturnType<typeof vi.fn>; getStats: () => typeof fakeStats };
      lastRoadCostSyncTime: number;
      lastRoadCostSyncSignature: number;
      context: {
        scene: {
          pathfinder: { syncRoadCosts: ReturnType<typeof vi.fn> };
          entityFactory: { refreshRoadFacingBuildings: ReturnType<typeof vi.fn> };
        };
      };
      updateEmergentRoads: (t: number) => void;
    };
    fakeTerrain.emergentRoads = {
      update: vi.fn(),
      getStats: () => fakeStats,
    };
    fakeTerrain.lastRoadCostSyncTime = 0;
    fakeTerrain.lastRoadCostSyncSignature = 0;
    fakeTerrain.context = {
      scene: {
        pathfinder: { syncRoadCosts },
        entityFactory: { refreshRoadFacingBuildings },
      },
    };

    // Unchanged signature -> no refresh
    fakeTerrain.updateEmergentRoads(5000);
    expect(syncRoadCosts).not.toHaveBeenCalled();
    expect(refreshRoadFacingBuildings).not.toHaveBeenCalled();

    // Road tier evolves after 4s throttle window -> triggers both pathfinder cost sync and building road-facing refresh
    fakeStats.wornCells = 4;
    fakeTerrain.updateEmergentRoads(9500);
    expect(syncRoadCosts).toHaveBeenCalledTimes(1);
    expect(refreshRoadFacingBuildings).toHaveBeenCalledTimes(1);

    // Within 4s throttle window -> skipped even if stats change
    fakeStats.dirtCells = 2;
    fakeTerrain.updateEmergentRoads(11500);
    expect(refreshRoadFacingBuildings).toHaveBeenCalledTimes(1);

    // After 4s throttle window with changed tier signature -> refreshes again
    fakeTerrain.updateEmergentRoads(14000);
    expect(refreshRoadFacingBuildings).toHaveBeenCalledTimes(2);
  });

  it('repaints the cached road canvas once on season transitions with winter frost glaze (#554)', () => {
    const ctx = makeMockContext({
      age: Age.TOWN,
      season: Season.SUMMER,
      withCanvasLayer: true,
    });
    const roads = new EmergentRoadSystem(ctx, makeFlatTerrain(), 1024, 1024);

    // Build a small paved road segment and paint initial Summer pass
    roads.recordTrafficAt(120, 120, ROAD_HEAT_THRESHOLDS.PAVED_ROAD_TOWN, Age.TOWN);
    roads.recordTrafficAt(120 + ROAD_CELL_SIZE, 120, ROAD_HEAT_THRESHOLDS.PAVED_ROAD_TOWN, Age.TOWN);
    roads.update(ROAD_SAMPLE_INTERVAL_MS);

    const summerRebuilds = roads.getStats().rebuildCount;
    expect(summerRebuilds).toBe(1);

    // Steady-state update in Summer does NOT repaint
    roads.update(ROAD_SAMPLE_INTERVAL_MS * 2);
    expect(roads.getStats().rebuildCount).toBe(summerRebuilds);

    // Track strokeStyle values drawn during Winter transition
    const texRecord = ctx._textures.get(ROAD_LAYER_TEXTURE_KEY);
    const strokeStyles: string[] = [];
    texRecord.context.stroke.mockImplementation(() => {
      if (typeof texRecord.context.strokeStyle === 'string') {
        strokeStyles.push(texRecord.context.strokeStyle);
      }
    });

    ctx.scene.currentSeason = Season.WINTER;
    roads.update(ROAD_SAMPLE_INTERVAL_MS * 3);
    expect(roads.getStats().rebuildCount).toBe(summerRebuilds + 1);
    // Winter palette paints cool frosted verge and frost glaze over paved stone
    expect(strokeStyles.some((s) => s.includes('224, 234, 244'))).toBe(true);
    expect(strokeStyles.some((s) => s.includes('226, 238, 248'))).toBe(true);

    // Subsequent tick in Winter does NOT repaint again
    roads.update(ROAD_SAMPLE_INTERVAL_MS * 4);
    expect(roads.getStats().rebuildCount).toBe(summerRebuilds + 1);

    roads.destroy();
  });

  it('decays unused worn trails faster in Spring than in frozen Winter (#554)', () => {
    const springRoads = new EmergentRoadSystem(
      makeMockContext({ age: Age.VILLAGE, season: Season.SPRING }),
      makeFlatTerrain(),
      512,
      512,
    );
    const winterRoads = new EmergentRoadSystem(
      makeMockContext({ age: Age.VILLAGE, season: Season.WINTER }),
      makeFlatTerrain(),
      512,
      512,
    );

    const startHeat = ROAD_HEAT_THRESHOLDS.WORN_TRAIL + 0.12;
    springRoads.recordTrafficAt(120, 120, startHeat, Age.VILLAGE);
    winterRoads.recordTrafficAt(120, 120, startHeat, Age.VILLAGE);

    springRoads.runDecayAndAgeRefresh(Age.VILLAGE, Season.SPRING);
    winterRoads.runDecayAndAgeRefresh(Age.VILLAGE, Season.WINTER);

    // Spring overgrowth (0.2025) drops trail below 3.0; frozen Winter (0.075) keeps it visible
    expect(springRoads.getRoadTierAt(120, 120)).toBe(RoadTier.NONE);
    expect(winterRoads.getRoadTierAt(120, 120)).toBe(RoadTier.WORN_TRAIL);
    expect(winterRoads.getRoadHeatAt(120, 120)).toBeGreaterThan(springRoads.getRoadHeatAt(120, 120));

    springRoads.destroy();
    winterRoads.destroy();
  });

  it('organically paves thriving Town Age urban district plazas while skipping rural farmlands, damaged districts, and water (#554)', () => {
    const districts = [
      {
        id: 'market-1',
        archetype: 'market',
        status: 'thriving',
        centroid: { x: 240, y: 240 },
      },
      {
        id: 'farm-1',
        archetype: 'farmlands',
        status: 'thriving',
        centroid: { x: 480, y: 240 },
      },
      {
        id: 'civic-damaged',
        archetype: 'civic',
        status: 'damaged',
        centroid: { x: 240, y: 480 },
      },
    ];

    // Place water directly east of the market centroid so we verify water cells are never paved
    const waterX = 240 + ROAD_CELL_SIZE;
    const terrain = makeFlatTerrain({
      getHeightAt: (wx, wy) => (Math.abs(wx - (waterX + ROAD_CELL_SIZE * 0.5)) < 24 && Math.abs(wy - (240 + ROAD_CELL_SIZE * 0.5)) < 24 ? 0.1 : 0.45),
    });

    const ctx = makeMockContext({ age: Age.TOWN, districts });
    const roads = new EmergentRoadSystem(ctx, terrain, 1024, 1024);

    // Village Age does not auto-pave plazas
    roads.runDecayAndAgeRefresh(Age.VILLAGE);
    expect(roads.getRoadHeatAt(240, 240)).toBe(0);

    // Run 10 Town Age refresh cycles (10 * 2.5 = 25.0 >= PAVED_ROAD_TOWN 24.0)
    for (let i = 0; i < 10; i++) {
      roads.runDecayAndAgeRefresh(Age.TOWN);
    }

    // Thriving Market plaza center and walkable cardinal neighbors reach PAVED_ROAD
    expect(roads.getRoadTierAt(240, 240)).toBe(RoadTier.PAVED_ROAD);
    expect(roads.getRoadTierAt(240 - ROAD_CELL_SIZE, 240)).toBe(RoadTier.PAVED_ROAD);
    expect(roads.getRoadTierAt(240, 240 + ROAD_CELL_SIZE)).toBe(RoadTier.PAVED_ROAD);
    expect(roads.getRoadTierAt(240, 240 - ROAD_CELL_SIZE)).toBe(RoadTier.PAVED_ROAD);
    // Water neighbor was never paved
    expect(roads.getRoadHeatAt(waterX, 240)).toBe(0);

    // Rural farmlands and damaged civic districts were not auto-paved
    expect(roads.getRoadHeatAt(480, 240)).toBe(0);
    expect(roads.getRoadHeatAt(240, 480)).toBe(0);

    // Serialized plaza survives save/restore round-trip
    const saved = roads.serializeState();
    const restored = new EmergentRoadSystem(makeMockContext({ age: Age.TOWN }), terrain, 1024, 1024);
    expect(restored.restoreState(saved, Age.TOWN)).toBe(true);
    expect(restored.getRoadTierAt(240, 240)).toBe(RoadTier.PAVED_ROAD);
    expect(restored.getRoadTierAt(240 - ROAD_CELL_SIZE, 240)).toBe(RoadTier.PAVED_ROAD);

    roads.destroy();
    restored.destroy();
  });
  it('caches per-cell terrain walkability and short-circuits saturated paved cells (#712)', () => {
    const getHeightAt = vi.fn((wx: number) => (wx < 100 ? 0.1 : 0.45));
    const getSlopeAt = vi.fn(() => ({ slope: 0.02, isBuildable: true }));
    const terrain = makeFlatTerrain({ getHeightAt, getSlopeAt });

    const ctx = makeMockContext({ age: Age.TOWN, withCanvasLayer: true });
    const roads = new EmergentRoadSystem(ctx, terrain, 512, 512);

    // Repeated traffic on a blocked water cell should probe terrain only once
    for (let i = 0; i < 10; i++) {
      roads.recordTrafficAt(40, 120, 2.0, Age.TOWN);
    }
    expect(roads.getRoadHeatAt(40, 120)).toBe(0);
    expect(getHeightAt).toHaveBeenCalledTimes(1);
    expect(getSlopeAt).toHaveBeenCalledTimes(0);

    // Repeated traffic on a walkable cell probes walkability only once and saturates to PAVED_ROAD
    getHeightAt.mockClear();
    getSlopeAt.mockClear();
    for (let i = 0; i < 40; i++) {
      roads.recordTrafficAt(200, 120, 2.0, Age.TOWN);
    }
    expect(roads.getRoadTierAt(200, 120)).toBe(RoadTier.PAVED_ROAD);
    expect(getHeightAt).toHaveBeenCalledTimes(1);
    expect(getSlopeAt).toHaveBeenCalledTimes(1);

    // Trigger one rebuild to clear dirty state, then verify saturated paved traffic is a no-op
    roads.update(ROAD_SAMPLE_INTERVAL_MS);
    const rebuildsAfterSaturate = roads.getStats().rebuildCount;
    for (let i = 0; i < 20; i++) {
      roads.recordTrafficAt(200, 120, 1.5, Age.TOWN);
    }
    roads.update(ROAD_SAMPLE_INTERVAL_MS * 2);
    expect(roads.getStats().rebuildCount).toBe(rebuildsAfterSaturate);

    roads.destroy();
  });

  it('keeps O(1) tier counters, sparse activeCells, forEachActiveRoadCell, and serializeState exact across promotions, decay to 0, and restore (#712)', () => {
    const ctx = makeMockContext({ age: Age.TOWN });
    const roads = new EmergentRoadSystem(ctx, makeFlatTerrain(), 512, 512);

    // Populate three cells in reverse spatial order to verify deterministic serializeState sorting
    roads.recordTrafficAt(320, 320, ROAD_HEAT_THRESHOLDS.PAVED_ROAD_TOWN + 1, Age.TOWN); // PAVED
    roads.recordTrafficAt(200, 200, ROAD_HEAT_THRESHOLDS.DIRT_ROAD + 0.5, Age.TOWN);     // DIRT
    roads.recordTrafficAt(120, 120, ROAD_HEAT_THRESHOLDS.WORN_TRAIL + 0.05, Age.TOWN);   // WORN

    expect(roads.getStats()).toMatchObject({
      wornCells: 1,
      dirtCells: 1,
      pavedCells: 1,
      totalActiveCells: 3,
    });

    // forEachActiveRoadCell respects minTier via sparse active-cell iteration
    const wornAndUp: RoadTier[] = [];
    roads.forEachActiveRoadCell((_wx, _wy, tier) => wornAndUp.push(tier), RoadTier.WORN_TRAIL);
    expect(wornAndUp).toHaveLength(3);

    const pavedOnly: RoadTier[] = [];
    roads.forEachActiveRoadCell((_wx, _wy, tier) => pavedOnly.push(tier), RoadTier.PAVED_ROAD);
    expect(pavedOnly).toEqual([RoadTier.PAVED_ROAD]);

    // serializeState is sorted deterministically by ascending cell index
    const saved = roads.serializeState();
    expect(saved.cells).toHaveLength(3);
    expect(saved.cells[0][0]).toBeLessThan(saved.cells[1][0]);
    expect(saved.cells[1][0]).toBeLessThan(saved.cells[2][0]);

    // Decay repeatedly until the WORN_TRAIL cell drops all the way to 0 heat and is removed from activeCells
    for (let i = 0; i < 40; i++) {
      roads.runDecayAndAgeRefresh(Age.TOWN, Season.SUMMER);
    }
    expect(roads.getRoadHeatAt(120, 120)).toBe(0);
    // Paved cell decays much slower and stays active
    expect(roads.getRoadTierAt(320, 320)).toBe(RoadTier.PAVED_ROAD);
    const afterDecayStats = roads.getStats();
    expect(afterDecayStats.wornCells).toBe(0);
    expect(afterDecayStats.pavedCells).toBe(1);
    expect(afterDecayStats.totalActiveCells).toBe(afterDecayStats.wornCells + afterDecayStats.dirtCells + afterDecayStats.pavedCells);

    // Restore saved snapshot and verify O(1) counters match restored state
    const restored = new EmergentRoadSystem(makeMockContext({ age: Age.TOWN }), makeFlatTerrain(), 512, 512);
    expect(restored.restoreState(saved, Age.TOWN)).toBe(true);
    expect(restored.getStats()).toMatchObject({
      wornCells: 1,
      dirtCells: 1,
      pavedCells: 1,
      totalActiveCells: 3,
    });

    roads.destroy();
    restored.destroy();
  });

  it('reuses cached per-cell isometric projections across visual rebuilds and skips empty higher-tier passes (#712)', () => {
    const getHeightAt = vi.fn(() => 0.45);
    const terrain = makeFlatTerrain({ getHeightAt });
    const ctx = makeMockContext({ age: Age.TOWN, season: Season.SUMMER, withCanvasLayer: true });
    const roads = new EmergentRoadSystem(ctx, terrain, 512, 512);

    // Add two adjacent WORN_TRAIL cells so a connected segment is stroked (no dirt or paved cells)
    roads.recordTrafficAt(200, 200, ROAD_HEAT_THRESHOLDS.WORN_TRAIL + 0.5, Age.TOWN);
    roads.recordTrafficAt(200 + ROAD_CELL_SIZE, 200, ROAD_HEAT_THRESHOLDS.WORN_TRAIL + 0.5, Age.TOWN);
    roads.update(ROAD_SAMPLE_INTERVAL_MS);
    const heightCallsAfterFirstRebuild = getHeightAt.mock.calls.length;
    expect(roads.getStats().rebuildCount).toBe(1);

    // Trigger a season-change rebuild on the same cell — cached projection should avoid re-querying terrain height
    ctx.scene.currentSeason = Season.WINTER;
    roads.update(ROAD_SAMPLE_INTERVAL_MS * 2);
    expect(roads.getStats().rebuildCount).toBe(2);
    expect(getHeightAt.mock.calls.length).toBe(heightCallsAfterFirstRebuild);

    // Canvas stroke was invoked for worn trail only (verge + core = 2 strokes per rebuild; dirt/paved skipped)
    const canvasTex = ctx.scene.textures.get(ROAD_LAYER_TEXTURE_KEY);
    expect(canvasTex.context.stroke).toHaveBeenCalledTimes(4);

    roads.destroy();
  });

  it('guards update loop cleanly after destroy() (#712)', () => {
    const ctx = makeMockContext({ age: Age.VILLAGE, withCanvasLayer: true });
    const roads = new EmergentRoadSystem(ctx, makeFlatTerrain(), 512, 512);
    roads.recordTrafficAt(160, 160, ROAD_HEAT_THRESHOLDS.WORN_TRAIL + 1, Age.VILLAGE);
    roads.destroy();

    expect(() => roads.update(ROAD_SAMPLE_INTERVAL_MS * 2)).not.toThrow();
    expect(roads.getStats().rebuildCount).toBe(0);
  });

  it('builds identical geometry via sparse activeCellIndices and shares projectedCache across tiers (#804)', () => {
    const cols = 12;
    const rows = 12;
    const grid = new Uint8Array(cols * rows);
    // 2x2 paved plaza at (3,3)-(4,4) + L-shaped dirt/worn spur
    const set = (gx: number, gy: number, tier: RoadTier) => {
      grid[gy * cols + gx] = tier;
    };
    set(3, 3, RoadTier.PAVED_ROAD);
    set(4, 3, RoadTier.PAVED_ROAD);
    set(3, 4, RoadTier.PAVED_ROAD);
    set(4, 4, RoadTier.PAVED_ROAD);
    set(5, 4, RoadTier.DIRT_ROAD);
    set(6, 4, RoadTier.WORN_TRAIL);
    set(8, 8, RoadTier.WORN_TRAIL); // isolated dot

    const activeIndices: number[] = [];
    for (let idx = 0; idx < grid.length; idx++) {
      if (grid[idx] > RoadTier.NONE) activeIndices.push(idx);
    }
    // Include out-of-bounds and empty indices to verify defensive filtering
    const sparseInput = [-1, 0, ...activeIndices, cols * rows + 5];

    const projectIdentity = (gx: number, gy: number) => ({ x: gx * 20, y: gy * 10 });

    for (const tier of [RoadTier.WORN_TRAIL, RoadTier.DIRT_ROAD, RoadTier.PAVED_ROAD]) {
      const full = buildSmoothRoadSegments(grid, cols, rows, tier, projectIdentity);
      const sparse = buildSmoothRoadSegments(grid, cols, rows, tier, projectIdentity, sparseInput);
      expect(sparse).toEqual(full);
    }

    // Sharing a single projectedCache across all 3 tier passes projects each active cell once
    const sharedCache = new Map<number, { x: number; y: number }>();
    const projectSpy = vi.fn((gx: number, gy: number) => ({ x: gx * 20, y: gy * 10 }));
    buildSmoothRoadSegments(grid, cols, rows, RoadTier.WORN_TRAIL, projectSpy, activeIndices, sharedCache);
    const callsAfterWorn = projectSpy.mock.calls.length;
    expect(callsAfterWorn).toBe(activeIndices.length);

    buildSmoothRoadSegments(grid, cols, rows, RoadTier.DIRT_ROAD, projectSpy, activeIndices, sharedCache);
    buildSmoothRoadSegments(grid, cols, rows, RoadTier.PAVED_ROAD, projectSpy, activeIndices, sharedCache);
    expect(projectSpy.mock.calls.length).toBe(callsAfterWorn);
  });

  it('clears active cell tracking and transient caches on destroy() (#804)', () => {
    const ctx = makeMockContext({ age: Age.TOWN, withCanvasLayer: true });
    const roads = new EmergentRoadSystem(ctx, makeFlatTerrain(), 512, 512);
    roads.recordTrafficAt(160, 160, ROAD_HEAT_THRESHOLDS.PAVED_ROAD_TOWN + 1, Age.TOWN);
    roads.recordTrafficAt(160 + ROAD_CELL_SIZE, 160, ROAD_HEAT_THRESHOLDS.DIRT_ROAD + 1, Age.TOWN);
    roads.update(ROAD_SAMPLE_INTERVAL_MS);

    let activeBefore = 0;
    roads.forEachActiveRoadCell(() => { activeBefore++; });
    expect(activeBefore).toBe(2);

    roads.destroy();

    let activeAfter = 0;
    roads.forEachActiveRoadCell(() => { activeAfter++; });
    expect(activeAfter).toBe(0);
  });

  it('rejects non-finite traffic/timestamps/actor coordinates, malformed districts, and recovers from clock rewind', () => {
    const villager = { x: 100, y: 100, hp: 50 };
    const nanVillager = { x: Number.NaN, y: 120, hp: 50 };
    const nanHpVillager = { x: 140, y: 140, hp: Number.NaN };
    const nanUnit = { x: Number.POSITIVE_INFINITY, y: 160, active: true };
    const badDistricts = [
      null,
      { id: 'missing-centroid', archetype: 'market', status: 'thriving' },
      { id: 'nan-centroid', archetype: 'market', status: 'thriving', centroid: { x: Number.NaN, y: 200 } },
    ];
    const ctx = makeMockContext({
      age: Age.TOWN,
      villagers: [villager, nanVillager, nanHpVillager],
      units: [nanUnit],
      districts: badDistricts,
      buildings: [
        null,
        { active: true, x: Number.NaN, y: 200, getData: () => 0 },
        { active: true, x: 200, y: 200, getData: () => 0 },
      ],
    });
    const roads = new EmergentRoadSystem(ctx, makeFlatTerrain(), 1024, 1024);

    // NaN / Infinity traffic amounts must not poison heatGrid
    expect(roads.recordTrafficAt(120, 120, Number.NaN, Age.TOWN)).toBe(false);
    expect(roads.recordTrafficAt(120, 120, Number.POSITIVE_INFINITY, Age.TOWN)).toBe(false);
    expect(roads.getRoadHeatAt(120, 120)).toBe(0);

    // Malformed entries in seedSettlementPaths are filtered cleanly
    expect(
      roads.seedSettlementPaths([
        null as any,
        { x: Number.NaN, y: 200, owner: 0 },
        { x: 200, y: 200, owner: 0 },
      ]),
    ).toBe(0);

    // Non-finite gameTimeMs is ignored without poisoning internal timers
    roads.update(Number.NaN);
    roads.update(Number.POSITIVE_INFINITY);

    // Normal sampling at t = 10000
    roads.update(10000);
    villager.x = 120;
    roads.update(10000 + ROAD_SAMPLE_INTERVAL_MS);
    expect(roads.getRoadHeatAt(120, 100)).toBeGreaterThan(0);

    // Clock rewind back to t = 0 resets sample/decay timers so subsequent ticks continue sampling
    const heatBeforeRewind = roads.getRoadHeatAt(120, 100);
    roads.update(0);
    villager.x = 132;
    roads.update(ROAD_SAMPLE_INTERVAL_MS);
    expect(roads.getRoadHeatAt(132, 100)).toBeGreaterThan(heatBeforeRewind);

    // Decay + plaza promotion ignores malformed districts safely
    expect(() => roads.runDecayAndAgeRefresh(Age.TOWN)).not.toThrow();

    // Non-finite atlas dimensions are rejected safely
    expect(roads.applyPaintedRoadAtlas({ width: Number.NaN, height: 120 } as any)).toBe(false);

    // Destroyed system rejects further recordTrafficAt mutations
    roads.destroy();
    expect(roads.recordTrafficAt(200, 200, 10, Age.TOWN)).toBe(false);
  });

  it('freezes lookup tables, guards prototype keys, and rejects non-finite geometry/constructor/terrain inputs', () => {
    expect(Object.isFrozen(ROAD_HEAT_THRESHOLDS)).toBe(true);
    expect(Object.isFrozen(ROAD_SPEED_MULTIPLIERS)).toBe(true);
    expect(Object.isFrozen(ROAD_STROKE_WIDTHS)).toBe(true);

    // Prototype keys and non-finite tiers must fall back to 1.0 instead of returning Functions
    expect(getRoadSpeedMultiplier('toString' as unknown as RoadTier)).toBe(1.0);
    expect(getRoadSpeedMultiplier('constructor' as unknown as RoadTier)).toBe(1.0);
    expect(getRoadSpeedMultiplier('__proto__' as unknown as RoadTier)).toBe(1.0);
    expect(getRoadSpeedMultiplier(Number.NaN as unknown as RoadTier)).toBe(1.0);

    // Non-finite heat values must not promote to paved roads
    expect(resolveRoadTierForHeat(Number.NaN, Age.TOWN)).toBe(RoadTier.NONE);
    expect(resolveRoadTierForHeat(Number.POSITIVE_INFINITY, Age.TOWN)).toBe(RoadTier.NONE);
    expect(resolveRoadTierForHeat(Number.NEGATIVE_INFINITY, Age.TOWN)).toBe(RoadTier.NONE);

    // buildSmoothRoadSegments rejects NaN/non-integer dims, NaN activeCellIndices, and non-finite projections
    const grid = new Uint8Array(16);
    grid[0] = RoadTier.PAVED_ROAD;
    grid[1] = RoadTier.PAVED_ROAD;
    expect(buildSmoothRoadSegments(grid, Number.NaN, 4, RoadTier.WORN_TRAIL, (x, y) => ({ x, y }))).toEqual({
      strokes: [],
      plazas: [],
    });
    expect(buildSmoothRoadSegments(grid, 4, 2.5, RoadTier.WORN_TRAIL, (x, y) => ({ x, y }))).toEqual({
      strokes: [],
      plazas: [],
    });
    expect(buildSmoothRoadSegments(grid, 4, 4, Number.NaN as RoadTier, (x, y) => ({ x, y }))).toEqual({
      strokes: [],
      plazas: [],
    });
    const filteredSparse = buildSmoothRoadSegments(
      grid,
      4,
      4,
      RoadTier.PAVED_ROAD,
      (x, y) => ({ x: x * 10, y: y * 10 }),
      [Number.NaN, 1.5, -1, 99, 0],
    );
    expect(filteredSparse.strokes.length).toBe(1);

    const nanProjected = buildSmoothRoadSegments(
      grid,
      4,
      4,
      RoadTier.PAVED_ROAD,
      (x) => (x === 0 ? { x: Number.NaN, y: 0 } : { x: 10, y: 10 }),
      [0, 1],
    );
    expect(nanProjected.strokes).toEqual([{ kind: 'dot', x: 10, y: 10 }]);

    // Non-finite constructor dimensions fall back safely without throwing RangeError
    const nanDims = new EmergentRoadSystem(
      makeMockContext({ age: Age.TOWN }),
      makeFlatTerrain(),
      Number.NaN,
      Number.POSITIVE_INFINITY,
    );
    expect(nanDims.recordTrafficAt(10, 10, ROAD_HEAT_THRESHOLDS.WORN_TRAIL + 1, Age.TOWN)).toBe(true);
    expect(nanDims.getRoadTierAt(10, 10)).toBe(RoadTier.WORN_TRAIL);
    nanDims.destroy();

    // Non-finite waterLevel blocks walkability and does not produce NaN canvas bounds
    const nanWaterTerrain = makeFlatTerrain({
      getWaterLevel: () => Number.NaN,
      getSlopeAt: () => undefined as unknown as { slope: number; isBuildable: boolean },
    });
    const nanWaterRoads = new EmergentRoadSystem(
      makeMockContext({ age: Age.TOWN, withCanvasLayer: true }),
      nanWaterTerrain,
      256,
      256,
    );
    expect(nanWaterRoads.recordTrafficAt(64, 64, 10, Age.TOWN)).toBe(false);
    expect(() => nanWaterRoads.rebuildVisualLayers()).not.toThrow();
    nanWaterRoads.destroy();

    // NaN minTier in forEachActiveRoadCell defaults safely to WORN_TRAIL, and post-destroy calls are no-ops
    const ctx = makeMockContext({ age: Age.TOWN, withCanvasLayer: true });
    const roads = new EmergentRoadSystem(ctx, makeFlatTerrain(), 512, 512);
    roads.recordTrafficAt(120, 120, 1.0, Age.TOWN); // below WORN_TRAIL (tier NONE, heat > 0)
    roads.recordTrafficAt(200, 200, ROAD_HEAT_THRESHOLDS.DIRT_ROAD + 1, Age.TOWN);
    let visited = 0;
    roads.forEachActiveRoadCell(() => { visited++; }, Number.NaN as RoadTier);
    expect(visited).toBe(1);

    const saved = roads.serializeState();
    const rebuildsBeforeDestroy = roads.getStats().rebuildCount;
    roads.destroy();
    expect(roads.seedSettlementPaths([{ x: 100, y: 100, owner: 0 }, { x: 200, y: 200, owner: 0 }])).toBe(0);
    expect(roads.restoreState(saved, Age.TOWN)).toBe(false);
    roads.runDecayAndAgeRefresh(Age.TOWN);
    roads.rebuildVisualLayers();
    expect(roads.getStats().rebuildCount).toBe(rebuildsBeforeDestroy);
  });
});
