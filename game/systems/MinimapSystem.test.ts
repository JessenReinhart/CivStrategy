import { describe, expect, it, vi } from 'vitest';
import { MinimapSystem } from './MinimapSystem';
import { RoadTier } from './EmergentRoadSystem';
import { MapMode } from '../../types';
import type { RealmOverview } from '../runtime/RealmSettlementModel';

interface GraphicsCallLog {
  fillStyles: Array<{ color: number; alpha: number }>;
  fillRects: Array<{ x: number; y: number; w: number; h: number }>;
  fillCircles: Array<{ x: number; y: number; r: number }>;
  lineStyles: Array<{ width: number; color: number; alpha: number }>;
  lineBetweens: Array<{ x1: number; y1: number; x2: number; y2: number }>;
  strokeCircles: Array<{ x: number; y: number; r: number }>;
  destroyed: boolean;
}

function makeMockGraphics() {
  const log: GraphicsCallLog = {
    fillStyles: [],
    fillRects: [],
    fillCircles: [],
    lineStyles: [],
    lineBetweens: [],
    strokeCircles: [],
    destroyed: false,
  };
  const g = {
    _log: log,
    clear: vi.fn(() => g),
    fillStyle: vi.fn((color: number, alpha = 1) => {
      log.fillStyles.push({ color, alpha });
      return g;
    }),
    fillRect: vi.fn((x: number, y: number, w: number, h: number) => {
      log.fillRects.push({ x, y, w, h });
      return g;
    }),
    fillCircle: vi.fn((x: number, y: number, r: number) => {
      log.fillCircles.push({ x, y, r });
      return g;
    }),
    lineStyle: vi.fn((width: number, color: number, alpha = 1) => {
      log.lineStyles.push({ width, color, alpha });
      return g;
    }),
    lineBetween: vi.fn((x1: number, y1: number, x2: number, y2: number) => {
      log.lineBetweens.push({ x1, y1, x2, y2 });
      return g;
    }),
    strokeCircle: vi.fn((x: number, y: number, r: number) => {
      log.strokeCircles.push({ x, y, r });
      return g;
    }),
    beginPath: vi.fn(() => g),
    moveTo: vi.fn(() => g),
    lineTo: vi.fn(() => g),
    closePath: vi.fn(() => g),
    strokePath: vi.fn(() => g),
    setVisible: vi.fn(() => g),
    setScrollFactor: vi.fn(() => g),
    setDepth: vi.fn(() => g),
    setPosition: vi.fn(() => g),
    setScale: vi.fn(() => g),
    setMask: vi.fn(() => g),
    createGeometryMask: vi.fn(() => ({})),
    destroy: vi.fn(() => {
      log.destroyed = true;
    }),
  };
  return g;
}

function makeMockRenderTexture() {
  const rt = {
    drawCalls: [] as unknown[],
    destroyed: false,
    setOrigin: vi.fn(() => rt),
    setScrollFactor: vi.fn(() => rt),
    setDepth: vi.fn(() => rt),
    setAlpha: vi.fn(() => rt),
    setMask: vi.fn(() => rt),
    setPosition: vi.fn(() => rt),
    setScale: vi.fn(() => rt),
    setVisible: vi.fn(() => rt),
    clear: vi.fn(() => rt),
    fill: vi.fn(() => rt),
    draw: vi.fn((obj: unknown) => {
      rt.drawCalls.push(obj);
      return rt;
    }),
    erase: vi.fn(() => rt),
    destroy: vi.fn(() => {
      rt.destroyed = true;
    }),
  };
  return rt;
}

function makeMockMinimapContext(options?: {
  roadCells?: Array<{ wx: number; wy: number; tier: RoadTier }>;
  realm?: RealmOverview;
  omitOptionalSystems?: boolean;
}) {
  const createdGraphics: ReturnType<typeof makeMockGraphics>[] = [];
  const createdRTs: ReturnType<typeof makeMockRenderTexture>[] = [];

  const scene = {
    fertileZones: [],
    scale: { width: 1280, height: 720 },
    time: { now: 1000 },
    cameras: {
      main: {
        zoom: 1,
        width: 1280,
        height: 720,
        scrollX: 0,
        scrollY: 0,
        worldView: { centerX: 0, centerY: 0 },
        getWorldPoint: (x: number, y: number) => ({ x, y }),
        centerOn: vi.fn(),
      },
    },
    input: {
      on: vi.fn(),
      off: vi.fn(),
    },
    add: {
      renderTexture: vi.fn(() => {
        const rt = makeMockRenderTexture();
        createdRTs.push(rt);
        return rt;
      }),
      graphics: vi.fn(() => {
        const g = makeMockGraphics();
        createdGraphics.push(g);
        return g;
      }),
    },
    make: {
      renderTexture: vi.fn(() => {
        const rt = makeMockRenderTexture();
        createdRTs.push(rt);
        return rt;
      }),
      graphics: vi.fn(() => {
        const g = makeMockGraphics();
        createdGraphics.push(g);
        return g;
      }),
    },
  };

  const terrainSystem = options?.omitOptionalSystems
    ? undefined
    : {
        emergentRoads: {
          forEachActiveRoadCell: (
            visitor: (wx: number, wy: number, tier: RoadTier) => void,
            minTier: RoadTier = RoadTier.WORN_TRAIL,
          ) => {
            for (const cell of options?.roadCells ?? []) {
              if (cell.tier >= minTier) visitor(cell.wx, cell.wy, cell.tier);
            }
          },
        },
      };

  const districtSystem = options?.omitOptionalSystems
    ? undefined
    : {
        getRealmOverview: () => options?.realm,
      };

  const ctx = {
    scene,
    state: {
      getSnapshot: () => ({
        mapMode: MapMode.FIXED,
        mapWidth: 2048,
        mapHeight: 2048,
        isFowEnabled: false,
      }),
    },
    entities: {
      getTrees: () => ({ getChildren: () => [] }),
      getBuildings: () => ({ getChildren: () => [] }),
      getUnits: () => ({ getChildren: () => [] }),
    },
    systems: {
      getTerrainSystem: () => terrainSystem,
      getEmergentDistrictSystem: () => districtSystem,
      getFeedbackSystem: () => undefined,
    },
  };

  return { ctx, createdGraphics, createdRTs };
}

function advanceToContentRefresh(minimap: MinimapSystem) {
  for (let i = 0; i < 45; i++) {
    minimap.update();
  }
}

describe('MinimapSystem Living City & Realm overlay', () => {
  it('renders emergent road tiers, connected vs raided regional supply routes, and settlement hubs on the throttled cadence', () => {
    const realm: RealmOverview = {
      settlements: [
        {
          id: 'cap-1',
          owner: 0,
          role: 'capital',
          name: 'Capital',
          centroid: { x: 400, y: 400 },
          anchor: { x: 400, y: 400 },
          radius: 220,
          buildingCount: 6,
          militaryGarrison: 4,
          status: 'connected',
        },
        {
          id: 'sat-1',
          owner: 0,
          role: 'farming_settlement',
          name: 'North Farms',
          centroid: { x: 1200, y: 400 },
          anchor: { x: 1200, y: 400 },
          radius: 140,
          buildingCount: 3,
          militaryGarrison: 0,
          status: 'connected',
        },
        {
          id: 'sat-2',
          owner: 0,
          role: 'mining_settlement',
          name: 'East Mines',
          centroid: { x: 1200, y: 1200 },
          anchor: { x: 1200, y: 1200 },
          radius: 140,
          buildingCount: 2,
          militaryGarrison: 0,
          status: 'raided',
        },
        {
          id: 'sat-3',
          owner: 0,
          role: 'fort',
          name: 'South Fort',
          centroid: { x: 400, y: 1200 },
          anchor: { x: 400, y: 1200 },
          radius: 140,
          buildingCount: 2,
          militaryGarrison: 3,
          status: 'isolated',
        },
      ],
      regionalRoutes: [
        {
          id: 'route-ok',
          owner: 0,
          fromSettlementId: 'sat-1',
          toSettlementId: 'cap-1',
          fromName: 'North Farms',
          toName: 'Capital',
          cargo: 'food',
          fromX: 1200,
          fromY: 400,
          toX: 400,
          toY: 400,
          distance: 800,
          disrupted: false,
        },
        {
          id: 'route-raided',
          owner: 0,
          fromSettlementId: 'sat-2',
          toSettlementId: 'cap-1',
          fromName: 'East Mines',
          toName: 'Capital',
          cargo: 'goods',
          fromX: 1200,
          fromY: 1200,
          toX: 400,
          toY: 400,
          distance: 1131,
          disrupted: true,
        },
      ],
      satelliteCount: 3,
      connectedSatellites: 1,
      raidedRoutes: 1,
    };

    const { ctx, createdGraphics, createdRTs } = makeMockMinimapContext({
      roadCells: [
        { wx: 500, wy: 500, tier: RoadTier.WORN_TRAIL },
        { wx: 600, wy: 500, tier: RoadTier.DIRT_ROAD },
        { wx: 700, wy: 500, tier: RoadTier.PAVED_ROAD },
      ],
      realm,
    });

    const minimap = new MinimapSystem(ctx as never);
    // Graphics creation order: unitDot(0), buildingRect(1), viewport(2), fogBrush(3), territory(4), livingCity(5), mask(6), border(7)
    const livingCityGraphics = createdGraphics[5];
    const mainRT = createdRTs[0];

    // Before the 45-frame throttle threshold, Living City layers must not run per-frame.
    for (let i = 0; i < 44; i++) {
      minimap.update();
    }
    expect(livingCityGraphics._log.fillRects).toHaveLength(0);
    expect(livingCityGraphics._log.lineBetweens).toHaveLength(0);

    // Frame 45 triggers the throttled minimap content redraw.
    minimap.update();

    // 1. All 3 emergent road tiers drawn with distinct earth/stone colors.
    expect(livingCityGraphics._log.fillRects).toHaveLength(3);
    const roadColors = livingCityGraphics._log.fillStyles.map((s) => s.color);
    expect(roadColors).toContain(0xa89468); // WORN_TRAIL
    expect(roadColors).toContain(0xc29b63); // DIRT_ROAD
    expect(roadColors).toContain(0xe7e0d2); // PAVED_ROAD

    // 2. Both regional supply routes drawn: amber connected + crimson disrupted with midpoint warning pip.
    expect(livingCityGraphics._log.lineBetweens).toHaveLength(2);
    const lineColors = livingCityGraphics._log.lineStyles.map((s) => s.color);
    expect(lineColors).toContain(0xf59e0b); // connected route (amber-gold)
    expect(lineColors).toContain(0xef4444); // disrupted route (crimson)
    expect(livingCityGraphics._log.fillCircles).toHaveLength(1); // midpoint warning pip on raided route

    // 3. Capital + 3 Satellite hub rings drawn with role/status colors (plus 1 warning pip strokeCircle).
    expect(livingCityGraphics._log.strokeCircles).toHaveLength(5);
    expect(lineColors).toContain(0xfacc15); // capital gold ring
    expect(lineColors).toContain(0x38bdf8); // connected satellite ring
    expect(lineColors).toContain(0xf59e0b); // isolated satellite ring

    // Living City brush drawn to main render texture (3 batched passes: roads, routes, settlement hubs).
    const livingCityDraws = mainRT.drawCalls.filter((obj) => obj === livingCityGraphics);
    expect(livingCityDraws).toHaveLength(3);

    minimap.destroy();
    expect(livingCityGraphics._log.destroyed).toBe(true);
  });

  it('degrades gracefully when TerrainSystem or EmergentDistrictSystem is unavailable', () => {
    const { ctx, createdGraphics } = makeMockMinimapContext({ omitOptionalSystems: true });
    const minimap = new MinimapSystem(ctx as never);
    const livingCityGraphics = createdGraphics[5];

    expect(() => advanceToContentRefresh(minimap)).not.toThrow();
    expect(livingCityGraphics._log.fillRects).toHaveLength(0);
    expect(livingCityGraphics._log.lineBetweens).toHaveLength(0);
    expect(livingCityGraphics._log.strokeCircles).toHaveLength(0);

    minimap.destroy();
    expect(livingCityGraphics._log.destroyed).toBe(true);
  });
});
