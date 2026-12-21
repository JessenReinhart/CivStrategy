import { describe, expect, it, vi } from 'vitest';
import { MinimapSystem } from './MinimapSystem';
import { RoadTier } from './EmergentRoadSystem';
import { MapMode, Season, UnitType } from '../../types';
import type { EmergentDistrict } from '../runtime/EmergentDistrictModel';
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
  districts?: EmergentDistrict[];
  carts?: Array<{
    routeId: string;
    owner: number;
    cargo: 'grain' | 'timber' | 'iron' | 'stone' | 'goods' | 'food';
    x: number;
    y: number;
    progress: number;
    returning: boolean;
    escorted?: boolean;
  }>;
  ambushSites?: Array<{
    routeId: string;
    owner: number;
    x: number;
    y: number;
    isRegional: boolean;
    remainingMs: number;
  }>;
  disruptedRouteIds?: ReadonlySet<string>;
  getSeason?: () => Season | undefined;
  trees?: Array<{ x: number; y: number; getData: (key: string) => unknown }>;
  buildings?: Array<{ x: number; y: number; getData: (key: string) => unknown }>;
  units?: Array<{ x: number; y: number; unitType?: UnitType; getData: (key: string) => unknown }>;
  isTownBellActive?: (owner?: number) => boolean;
  omitOptionalSystems?: boolean;
  selectedUnits?: Array<{ active?: boolean }>;
  unitSystem?: { commandMove: ReturnType<typeof vi.fn> };
  buildingManager?: { previewBuildingType?: string | null; isDemolishMode?: boolean };
}) {
  const documentListeners = new Map<string, (event: unknown) => void>();
  const createdGraphics: ReturnType<typeof makeMockGraphics>[] = [];
  const createdRTs: ReturnType<typeof makeMockRenderTexture>[] = [];

  const scene = {
    fertileZones: [],
    villagerSystem: options?.isTownBellActive
      ? { isTownBellActive: options.isTownBellActive }
      : undefined,
    game: {
      canvas: {
        width: 1280,
        height: 720,
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
        ownerDocument: {
          addEventListener: (type: string, fn: (event: unknown) => void) => documentListeners.set(type, fn),
          removeEventListener: (type: string) => documentListeners.delete(type),
        },
      },
    },
    inputManager: {
      selectedUnits: options?.selectedUnits ?? [],
    },
    scale: {
      width: 1280,
      height: 720,
    },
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
        getDistricts: () => options?.districts ?? [],
      };

  const logisticsSystem = options?.omitOptionalSystems
    ? undefined
    : {
        getActiveCartSnapshots: () => options?.carts ?? [],
        getDisruptedRouteIds: () => options?.disruptedRouteIds ?? new Set<string>(),
        getActiveAmbushSites: () => options?.ambushSites ?? [],
      };

  const getSnapshotSpy = vi.fn(() => ({
    mapMode: MapMode.FIXED,
    mapWidth: 2048,
    mapHeight: 2048,
    isFowEnabled: false,
    currentSeason: options?.getSeason?.(),
  }));

  const ctx = {
    scene,
    state: {
      getSnapshot: getSnapshotSpy,
    },
    entities: {
      getTrees: () => ({ getChildren: () => options?.trees ?? [] }),
      getBuildings: () => ({ getChildren: () => options?.buildings ?? [] }),
      getUnits: () => ({ getChildren: () => options?.units ?? [] }),
    },
    systems: {
      getTerrainSystem: () => terrainSystem,
      getEmergentDistrictSystem: () => districtSystem,
      getLogisticsCartSystem: () => logisticsSystem,
      getFeedbackSystem: () => undefined,
      getUnitSystem: () => options?.unitSystem,
      getBuildingManager: () => options?.buildingManager ?? {},
    },
  };

  return { ctx, createdGraphics, createdRTs, documentListeners, getSnapshotSpy };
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

    // Living City brush drawn to main render texture (2 batched passes: under-building [roads+routes] and over-building [hubs]).
    const livingCityDraws = mainRT.drawCalls.filter((obj) => obj === livingCityGraphics);
    expect(livingCityDraws).toHaveLength(2);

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

  it('updates static minimap terrain & tree palette automatically on season changes without redundant redraws (#559)', () => {
    let season: Season = Season.SPRING;
    const { ctx, createdGraphics, createdRTs } = makeMockMinimapContext({
      getSeason: () => season,
      trees: [{ x: 400, y: 400, getData: () => false }],
    });

    const minimap = new MinimapSystem(ctx as never);
    const unitDotGraphics = createdGraphics[0];
    const staticRT = createdRTs[1];

    // Initial refresh draws Spring baseline
    advanceToContentRefresh(minimap);
    expect(staticRT.fill).toHaveBeenCalledTimes(1);
    expect(staticRT.fill).toHaveBeenLastCalledWith(0x064e3b);
    expect(unitDotGraphics._log.fillStyles.some((s) => s.color === 0x022c22)).toBe(true);

    // Next refresh in the same season must NOT redraw staticTexture
    advanceToContentRefresh(minimap);
    expect(staticRT.fill).toHaveBeenCalledTimes(1);

    // Transition to WINTER triggers static repaint with frosted palette
    season = Season.WINTER;
    advanceToContentRefresh(minimap);
    expect(staticRT.fill).toHaveBeenCalledTimes(2);
    expect(staticRT.fill).toHaveBeenLastCalledWith(0x94a3b8);
    expect(unitDotGraphics._log.fillStyles.some((s) => s.color === 0x334155)).toBe(true);

    // Transition to AUTUMN triggers static repaint with russet/ochre palette
    season = Season.AUTUMN;
    advanceToContentRefresh(minimap);
    expect(staticRT.fill).toHaveBeenCalledTimes(3);
    expect(staticRT.fill).toHaveBeenLastCalledWith(0x3f3a1e);
    expect(unitDotGraphics._log.fillStyles.some((s) => s.color === 0xb45309)).toBe(true);

    minimap.destroy();
  });

  it('renders emergent district footprints, pulses under_attack districts live, and draws active/disrupted caravans (#559)', () => {
    const districts: EmergentDistrict[] = [
      {
        id: 'd-market',
        archetype: 'market',
        defaultName: 'Market District',
        name: 'Market District',
        isCustomNamed: false,
        centroid: { x: 500, y: 500 },
        radius: 180,
        buildingCount: 4,
        avgHpRatio: 1,
        prosperity: 0.9,
        status: 'thriving',
      },
      {
        id: 'd-military',
        archetype: 'military',
        defaultName: 'Military Quarter',
        name: 'Military Quarter',
        isCustomNamed: false,
        centroid: { x: 1100, y: 900 },
        radius: 160,
        buildingCount: 3,
        avgHpRatio: 0.65,
        prosperity: 0.4,
        status: 'under_attack',
      },
    ];

    const { ctx, createdGraphics, createdRTs } = makeMockMinimapContext({
      districts,
      carts: [
        { routeId: 'r-ok', owner: 0, cargo: 'grain', x: 600, y: 600, progress: 0.4, returning: false },
        { routeId: 'r-raid', owner: 0, cargo: 'iron', x: 1050, y: 880, progress: 0.7, returning: false },
      ],
      disruptedRouteIds: new Set(['r-raid']),
    });

    const minimap = new MinimapSystem(ctx as never);
    const viewportGraphics = createdGraphics[2];
    const livingCityGraphics = createdGraphics[5];
    const mainRT = createdRTs[0];

    // Live overlay pulses ONLY the under_attack district on frame 1 (no wait for 45-frame throttle)
    minimap.update();
    expect(viewportGraphics._log.strokeCircles).toHaveLength(1);
    expect(viewportGraphics._log.lineStyles.some((s) => s.color === 0xef4444)).toBe(true);

    // Complete 45-frame content refresh -> draws district footprints + active/disrupted caravans
    for (let i = 1; i < 45; i++) {
      minimap.update();
    }

    const fillColors = livingCityGraphics._log.fillStyles.map((s) => s.color);
    const lineColors = livingCityGraphics._log.lineStyles.map((s) => s.color);
    // District fills & rings
    expect(fillColors).toContain(0xf59e0b); // market district fill
    expect(lineColors).toContain(0xef4444); // under_attack military district ring
    // Caravan dots (gold player + crimson disrupted)
    expect(fillColors).toContain(0xfde047);
    expect(fillColors).toContain(0xef4444);
    // 2 district footprint circles + 2 caravan dots = 4 fillCircles on livingCityGraphics
    expect(livingCityGraphics._log.fillCircles).toHaveLength(4);
    // 2 batched passes drawn to mainRT (districts + caravans)
    const livingCityDraws = mainRT.drawCalls.filter((obj) => obj === livingCityGraphics);
    expect(livingCityDraws).toHaveLength(2);

    minimap.destroy();
  });
});

describe('MinimapSystem army command', () => {
  const MAP_HEIGHT = 720;
  const MAP_SIZE = 192;
  const PADDING = 24;
  const centre = {
    x: PADDING + MAP_SIZE / 2,
    y: MAP_HEIGHT - MAP_SIZE / 2 - PADDING,
  };

  function contextMenuEvent(shiftKey = false, x = centre.x, y = centre.y) {
    return {
      clientX: x,
      clientY: y,
      shiftKey,
      preventDefault: vi.fn(),
    } as unknown as MouseEvent & { preventDefault: ReturnType<typeof vi.fn> };
  }

  it('right-click on the HUD minimap panel moves only the live selection to that world point', () => {
    const commandMove = vi.fn();
    const live = { active: true };
    const dead = { active: false };
    const { ctx, documentListeners } = makeMockMinimapContext({
      selectedUnits: [live, dead],
      unitSystem: { commandMove },
    });
    const minimap = new MinimapSystem(ctx as never);

    const event = contextMenuEvent();
    documentListeners.get('contextmenu')!(event);

    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(commandMove).toHaveBeenCalledTimes(1);
    const [units, target, queue] = commandMove.mock.calls[0];
    expect(units).toEqual([live]);
    // Centre of a fixed 2048 x 2048 map is 1024,1024 in cartesian space.
    expect(target.x).toBeCloseTo(1024, 3);
    expect(target.y).toBeCloseTo(1024, 3);
    expect(queue).toBe(false);

    minimap.destroy();
  });

  it('shift right-click queues the order instead of replacing it', () => {
    const commandMove = vi.fn();
    const { ctx, documentListeners } = makeMockMinimapContext({
      selectedUnits: [{ active: true }],
      unitSystem: { commandMove },
    });
    const minimap = new MinimapSystem(ctx as never);

    documentListeners.get('contextmenu')!(contextMenuEvent(true));

    expect(commandMove.mock.calls[0][2]).toBe(true);
    minimap.destroy();
  });

  it('right-click elsewhere on the page is ignored', () => {
    const commandMove = vi.fn();
    const { ctx, documentListeners } = makeMockMinimapContext({
      selectedUnits: [{ active: true }],
      unitSystem: { commandMove },
    });
    const minimap = new MinimapSystem(ctx as never);

    const event = contextMenuEvent(false, 640, 200);
    documentListeners.get('contextmenu')!(event);

    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(commandMove).not.toHaveBeenCalled();
    minimap.destroy();
  });

  it('ignores right-clicks while the canvas has no measurable bounds', () => {
    const commandMove = vi.fn();
    const { ctx, documentListeners } = makeMockMinimapContext({
      selectedUnits: [{ active: true }],
      unitSystem: { commandMove },
    });
    (ctx.scene.game.canvas as { getBoundingClientRect: () => unknown }).getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      width: 0,
      height: 0,
    });
    const minimap = new MinimapSystem(ctx as never);

    const event = contextMenuEvent();
    expect(() => documentListeners.get('contextmenu')!(event)).not.toThrow();

    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(commandMove).not.toHaveBeenCalled();
    minimap.destroy();
  });

  it('right-click with nothing selected does nothing', () => {
    const commandMove = vi.fn();
    const { ctx, documentListeners } = makeMockMinimapContext({ selectedUnits: [], unitSystem: { commandMove } });
    const minimap = new MinimapSystem(ctx as never);

    documentListeners.get('contextmenu')!(contextMenuEvent());

    expect(commandMove).not.toHaveBeenCalled();
    minimap.destroy();
  });

  it('does not command units while a building preview or demolish mode is active', () => {
    const commandMove = vi.fn();
    const { ctx, documentListeners } = makeMockMinimapContext({
      selectedUnits: [{ active: true }],
      unitSystem: { commandMove },
      buildingManager: { previewBuildingType: 'House' },
    });
    const minimap = new MinimapSystem(ctx as never);

    documentListeners.get('contextmenu')!(contextMenuEvent());

    expect(commandMove).not.toHaveBeenCalled();
    minimap.destroy();
  });

  it('left-click still pans the camera and issues no order', () => {
    const commandMove = vi.fn();
    const { ctx } = makeMockMinimapContext({ selectedUnits: [{ active: true }], unitSystem: { commandMove } });
    const minimap = new MinimapSystem(ctx as never);

    (minimap as unknown as { onPointerDown(p: unknown): void }).onPointerDown({
      x: centre.x,
      y: centre.y,
      leftButtonDown: () => true,
      rightButtonDown: () => false,
      isDown: true,
      event: { shiftKey: false },
    });

    expect(commandMove).not.toHaveBeenCalled();
    expect(ctx.scene.cameras.main.centerOn).toHaveBeenCalledTimes(1);
    minimap.destroy();
  });

  it('removes the document listener on destroy', () => {
    const { ctx, documentListeners } = makeMockMinimapContext({ selectedUnits: [], unitSystem: { commandMove: vi.fn() } });
    const minimap = new MinimapSystem(ctx as never);
    expect(documentListeners.has('contextmenu')).toBe(true);
    minimap.destroy();
    expect(documentListeners.has('contextmenu')).toBe(false);
  });

  it('strokes cyan escort shield rings around escorted player caravans on the minimap (#659)', () => {
    const { ctx, createdGraphics } = makeMockMinimapContext({
      carts: [
        { routeId: 'r-escorted', owner: 0, cargo: 'goods', x: 500, y: 500, progress: 0.4, returning: false, escorted: true },
        { routeId: 'r-unescorted', owner: 0, cargo: 'food', x: 900, y: 900, progress: 0.5, returning: false, escorted: false },
      ],
    });
    const minimap = new MinimapSystem(ctx as never);

    for (let i = 0; i < 45; i++) minimap.update();

    // livingCityGraphics is created via scene.make.graphics (index 5 in createdGraphics)
    const escortRings = createdGraphics.flatMap((g) =>
      g._log.lineStyles.filter((s) => s.color === 0x38bdf8),
    );
    expect(escortRings.length).toBeGreaterThanOrEqual(1);

    minimap.destroy();
  });

  it('pulses under-attack/raided satellite settlements and active player convoy ambush sites on the live overlay (#659)', () => {
    const { ctx, createdGraphics } = makeMockMinimapContext({
      realm: {
        settlements: [
          {
            id: 'sat_fort',
            owner: 0,
            name: 'North Watch',
            defaultName: 'North Watch',
            isCustomNamed: false,
            role: 'fort',
            status: 'under_attack',
            anchor: { x: 800, y: 800 },
            centroid: { x: 800, y: 800 },
            radius: 120,
            buildingCount: 3,
            militaryGarrison: 1,
          },
          {
            id: 'sat_village',
            owner: 0,
            name: 'West Hamlet',
            defaultName: 'West Hamlet',
            isCustomNamed: false,
            role: 'satellite_village',
            status: 'raided',
            anchor: { x: 1200, y: 600 },
            centroid: { x: 1200, y: 600 },
            radius: 120,
            buildingCount: 3,
            militaryGarrison: 0,
          },
        ],
        regionalRoutes: [],
        satelliteCount: 2,
        connectedSatellites: 0,
        raidedRoutes: 0,
      },
      ambushSites: [
        { routeId: 'reg-1', owner: 0, x: 1000, y: 1000, isRegional: true, remainingMs: 12000 },
        { routeId: 'loc-1', owner: 0, x: 600, y: 1000, isRegional: false, remainingMs: 8000 },
        { routeId: 'enemy-1', owner: 1, x: 1400, y: 1400, isRegional: true, remainingMs: 9000 },
      ],
    });
    const minimap = new MinimapSystem(ctx as never);

    // Live viewport overlay pulses on the very first frame (no 45-frame throttle wait)
    minimap.update();

    const viewportGraphics = createdGraphics[2]; // viewportGraphics is created via scene.add.graphics after unitDot/buildingRect
    const redPulses = viewportGraphics._log.lineStyles.filter((s) => s.color === 0xef4444);
    const amberPulses = viewportGraphics._log.lineStyles.filter((s) => s.color === 0xf59e0b);
    const orangePulses = viewportGraphics._log.lineStyles.filter((s) => s.color === 0xf97316);

    // 1 under_attack satellite + 1 regional player ambush = 2 red pulses (enemy ambush ignored)
    expect(redPulses).toHaveLength(2);
    // 1 raided satellite = 1 amber pulse
    expect(amberPulses).toHaveLength(1);
    // 1 local player ambush = 1 orange pulse
    expect(orangePulses).toHaveLength(1);

    minimap.destroy();
  });

  it('throttles chopped-tree scans to the 45-frame content cadence and avoids per-entity getSnapshot() churn (#693)', () => {
    const treeGetData = vi.fn(() => false);
    const trees = Array.from({ length: 50 }, (_, i) => ({
      x: 100 + (i % 10) * 80,
      y: 100 + Math.floor(i / 10) * 80,
      getData: treeGetData,
    }));
    const buildings = Array.from({ length: 10 }, (_, i) => ({
      x: 300 + i * 60,
      y: 400,
      getData: (key: string) => (key === 'owner' ? 0 : { width: 48 }),
    }));
    const units = Array.from({ length: 10 }, (_, i) => ({
      x: 350 + i * 50,
      y: 500,
      unitType: UnitType.VILLAGER,
      getData: () => 0,
    }));

    const { ctx, getSnapshotSpy } = makeMockMinimapContext({ trees, buildings, units });
    const minimap = new MinimapSystem(ctx as never);

    // Frames 1..44: zero tree scans and strictly 1 getSnapshot() per frame
    for (let i = 0; i < 44; i++) {
      minimap.update();
    }
    expect(treeGetData).toHaveBeenCalledTimes(0);
    expect(getSnapshotSpy).toHaveBeenCalledTimes(44);

    // Frame 45: content refresh projects 50 trees + 10 buildings + 10 units + territory grid
    // while calling getSnapshot() only ONCE for the entire frame.
    minimap.update();
    expect(treeGetData.mock.calls.length).toBeGreaterThan(0);
    expect(getSnapshotSpy).toHaveBeenCalledTimes(45);

    minimap.destroy();
  });

  it('pulses Town Bell shelter alarm live at the player capital or Town Center fallback (#693)', () => {
    let bellActive = false;
    const { ctx, createdGraphics } = makeMockMinimapContext({
      isTownBellActive: () => bellActive,
      buildings: [
        {
          x: 600,
          y: 600,
          getData: (key: string) => (key === 'owner' ? 0 : { type: 'TownCenter', name: 'Town Center', width: 64 }),
        },
      ],
    });
    const minimap = new MinimapSystem(ctx as never);
    const viewportGraphics = createdGraphics[2];

    // Inactive bell produces no amber-gold Town Bell pulse
    minimap.update();
    expect(viewportGraphics._log.lineStyles.filter((s) => s.color === 0xfbbf24)).toHaveLength(0);

    // Activating Town Bell immediately pulses at the Town Center on the live overlay
    bellActive = true;
    minimap.update();
    expect(viewportGraphics._log.lineStyles.filter((s) => s.color === 0xfbbf24)).toHaveLength(1);
    expect(viewportGraphics._log.strokeCircles).toHaveLength(1);

    minimap.destroy();
  });

  it('renders a decaying emerald move-order confirmation ring (gold when Shift-queued) on minimap right-click (#693)', () => {
    const commandMove = vi.fn();
    const { ctx, createdGraphics, documentListeners } = makeMockMinimapContext({
      selectedUnits: [{ active: true }],
      unitSystem: { commandMove },
    });
    const minimap = new MinimapSystem(ctx as never);
    const viewportGraphics = createdGraphics[2];

    // Standard right-click move order emits an emerald confirmation ring
    documentListeners.get('contextmenu')!(contextMenuEvent(false));
    minimap.update();
    expect(viewportGraphics._log.lineStyles.filter((s) => s.color === 0x4ade80)).toHaveLength(1);
    expect(viewportGraphics._log.strokeCircles).toHaveLength(1);

    // Advance past 700ms duration -> ping expires and no longer renders
    ctx.scene.time.now = 1800;
    viewportGraphics._log.lineStyles.length = 0;
    viewportGraphics._log.strokeCircles.length = 0;
    minimap.update();
    expect(viewportGraphics._log.lineStyles.filter((s) => s.color === 0x4ade80)).toHaveLength(0);
    expect(viewportGraphics._log.strokeCircles).toHaveLength(0);

    // Shift+right-click queued move order emits a distinct gold confirmation ring
    documentListeners.get('contextmenu')!(contextMenuEvent(true));
    ctx.scene.time.now = 1950;
    minimap.update();
    expect(viewportGraphics._log.strokeCircles).toHaveLength(1);
    const goldRings = viewportGraphics._log.lineStyles.filter((s) => s.color === 0xfacc15 && s.width === 1.75);
    expect(goldRings).toHaveLength(1);

    minimap.destroy();
  });

  it('skips idle 60 Hz viewportGraphics clears/redraws when camera is stationary and no live pulses are active (#735)', () => {
    let camOffsetX = 0;
    let bellActive = false;
    const { ctx, createdGraphics } = makeMockMinimapContext({
      isTownBellActive: () => bellActive,
      buildings: [
        {
          x: 600,
          y: 600,
          getData: (key: string) => (key === 'owner' ? 0 : { type: 'TownCenter', name: 'Town Center', width: 64 }),
        },
      ],
    });
    ctx.scene.cameras.main.getWorldPoint = (x: number, y: number) => ({ x: x + camOffsetX, y });

    const minimap = new MinimapSystem(ctx as never);
    const viewportGraphics = createdGraphics[2];

    // Frame 1 draws the initial viewport quad
    minimap.update();
    expect(viewportGraphics.clear).toHaveBeenCalledTimes(1);
    expect(viewportGraphics.strokePath).toHaveBeenCalledTimes(1);

    // Frames 2..10 with stationary camera and no active pulses must skip clear/redraw completely
    for (let i = 0; i < 9; i++) {
      minimap.update();
    }
    expect(viewportGraphics.clear).toHaveBeenCalledTimes(1);
    expect(viewportGraphics.strokePath).toHaveBeenCalledTimes(1);

    // Camera pan triggers immediate viewport redraw
    camOffsetX = 120;
    minimap.update();
    expect(viewportGraphics.clear).toHaveBeenCalledTimes(2);
    expect(viewportGraphics.strokePath).toHaveBeenCalledTimes(2);

    // Activating Town Bell pulses every frame
    bellActive = true;
    minimap.update();
    minimap.update();
    expect(viewportGraphics.clear).toHaveBeenCalledTimes(4);

    // Deactivating Town Bell redraws once to clear the pulse ring, then goes idle again
    bellActive = false;
    minimap.update();
    expect(viewportGraphics.clear).toHaveBeenCalledTimes(5);
    minimap.update();
    minimap.update();
    expect(viewportGraphics.clear).toHaveBeenCalledTimes(5);

    minimap.destroy();
  });

  it('deduplicates consecutive fillStyle calls for buildings, units, and roads and skips empty unitDot draws (#735)', () => {
    const buildings = Array.from({ length: 5 }, (_, i) => ({
      x: 300 + i * 40,
      y: 300,
      getData: (key: string) => (key === 'owner' ? 0 : { width: 32 }),
    }));
    const units = Array.from({ length: 6 }, (_, i) => ({
      x: 400 + i * 30,
      y: 400,
      unitType: UnitType.VILLAGER,
      getData: () => 0,
    }));
    const roadCells = Array.from({ length: 5 }, (_, i) => ({
      wx: 500 + i * 32,
      wy: 500,
      tier: RoadTier.PAVED_ROAD,
    }));

    const { ctx, createdGraphics, createdRTs } = makeMockMinimapContext({
      buildings,
      units,
      roadCells,
    });
    const minimap = new MinimapSystem(ctx as never);
    const unitDot = createdGraphics[0];
    const buildingRect = createdGraphics[1];
    const livingCityGraphics = createdGraphics[5];

    advanceToContentRefresh(minimap);

    expect(buildingRect._log.fillRects).toHaveLength(5);
    expect(buildingRect._log.fillStyles.filter((s) => s.color === 0x3b82f6)).toHaveLength(1);
    expect(unitDot._log.fillCircles).toHaveLength(6);
    expect(unitDot._log.fillStyles.filter((s) => s.color === 0x4ade80)).toHaveLength(1);
    expect(livingCityGraphics._log.fillRects).toHaveLength(5);
    expect(livingCityGraphics._log.fillStyles).toHaveLength(1);
    minimap.destroy();

    // Empty units list skips drawing unitDot onto mainRT
    const emptyCtx = makeMockMinimapContext({ units: [] });
    const emptyMinimap = new MinimapSystem(emptyCtx.ctx as never);
    const emptyUnitDot = emptyCtx.createdGraphics[0];
    const emptyMainRT = emptyCtx.createdRTs[0];
    advanceToContentRefresh(emptyMinimap);
    expect(emptyMainRT.drawCalls.filter((obj) => obj === emptyUnitDot)).toHaveLength(0);
    expect(createdRTs[0].drawCalls.filter((obj) => obj === unitDot)).toHaveLength(1);
    emptyMinimap.destroy();
  });

  it('reuses a single scratch Vector2 for cam.getWorldPoint across all 4 viewport corners and frames (#785)', () => {
    const passedOutputs: unknown[] = [];
    const { ctx } = makeMockMinimapContext();
    ctx.scene.cameras.main.getWorldPoint = vi.fn((x: number, y: number, out?: { x: number; y: number }) => {
      passedOutputs.push(out);
      if (out) {
        out.x = x;
        out.y = y;
        return out;
      }
      return { x, y };
    });

    const minimap = new MinimapSystem(ctx as never);
    minimap.update();
    minimap.update();

    expect(passedOutputs).toHaveLength(8);
    expect(passedOutputs[0]).toBeDefined();
    for (let i = 1; i < passedOutputs.length; i++) {
      expect(passedOutputs[i]).toBe(passedOutputs[0]);
    }
    minimap.destroy();
  });

  it('cleans up automatically on scene SHUTDOWN, makes destroy() idempotent, and guards post-destroy calls (#785)', () => {
    const shutdownListeners = new Map<string, Set<() => void>>();
    const { ctx, createdGraphics, createdRTs, documentListeners } = makeMockMinimapContext();
    const events = {
      once: vi.fn((event: string, fn: () => void) => {
        if (!shutdownListeners.has(event)) shutdownListeners.set(event, new Set());
        shutdownListeners.get(event)!.add(fn);
      }),
      off: vi.fn((event: string, fn: () => void) => {
        shutdownListeners.get(event)?.delete(fn);
      }),
    };
    (ctx.scene as Record<string, unknown>).events = events;

    const minimap = new MinimapSystem(ctx as never);
    expect(documentListeners.has('contextmenu')).toBe(true);
    expect(events.once).toHaveBeenCalledWith('shutdown', expect.any(Function));

    // Capture the registered contextmenu handler before shutdown removes it
    const savedContextMenuHandler = documentListeners.get('contextmenu')!;

    // Trigger scene SHUTDOWN
    for (const fn of Array.from(shutdownListeners.get('shutdown') ?? [])) {
      fn();
    }

    expect(documentListeners.has('contextmenu')).toBe(false);
    expect(ctx.scene.input.off).toHaveBeenCalledTimes(3);
    for (const rt of createdRTs) {
      expect(rt.destroy).toHaveBeenCalledTimes(1);
    }
    for (const g of createdGraphics) {
      expect(g.destroy).toHaveBeenCalledTimes(1);
    }

    // Calling destroy() again is a no-op (idempotent)
    minimap.destroy();
    expect(ctx.scene.input.off).toHaveBeenCalledTimes(3);
    for (const rt of createdRTs) {
      expect(rt.destroy).toHaveBeenCalledTimes(1);
    }

    // Post-destroy update() and DOM callback do not throw or redraw
    const viewportGraphics = createdGraphics[2];
    const clearCountBefore = viewportGraphics.clear.mock.calls.length;
    expect(() => minimap.update()).not.toThrow();
    expect(viewportGraphics.clear.mock.calls.length).toBe(clearCountBefore);
    expect(() => savedContextMenuHandler({ clientX: 80, clientY: 600, preventDefault: vi.fn() })).not.toThrow();
  });

  it('safely handles buildings without def metadata during fog updates (#785)', () => {
    const { ctx, getSnapshotSpy } = makeMockMinimapContext({
      buildings: [
        {
          x: 500,
          y: 500,
          getData: (key: string) => (key === 'owner' ? 0 : undefined),
        },
      ],
    });
    getSnapshotSpy.mockReturnValue({
      mapMode: MapMode.FIXED,
      mapWidth: 2048,
      mapHeight: 2048,
      isFowEnabled: true,
      currentSeason: undefined,
    });

    const minimap = new MinimapSystem(ctx as never);
    expect(() => advanceToContentRefresh(minimap)).not.toThrow();
    minimap.destroy();
  });

  it('skips inactive buildings and units across dots, territory, Fog of War, and Town Bell fallback (#864)', () => {
    const buildings = [
      {
        x: 400,
        y: 400,
        active: false,
        getData: (key: string) => (key === 'owner' ? 0 : { type: 'TownCenter', width: 64, territoryRadius: 200 }),
      },
      {
        x: 900,
        y: 900,
        active: true,
        getData: (key: string) => (key === 'owner' ? 0 : { type: 'House', width: 32, territoryRadius: 120 }),
      },
    ];
    const units = [
      { x: 500, y: 500, active: false, unitType: UnitType.PIKESMAN, getData: () => 0 },
      { x: 950, y: 950, active: true, unitType: UnitType.VILLAGER, getData: () => 0 },
    ];
    const { ctx, createdGraphics, getSnapshotSpy } = makeMockMinimapContext({
      buildings,
      units,
      isTownBellActive: () => true,
    });
    getSnapshotSpy.mockReturnValue({
      mapMode: MapMode.FIXED,
      mapWidth: 2048,
      mapHeight: 2048,
      isFowEnabled: true,
      currentSeason: undefined,
    });

    const minimap = new MinimapSystem(ctx as never);
    const unitDot = createdGraphics[0];
    const buildingRect = createdGraphics[1];
    const viewportGraphics = createdGraphics[2];
    const fogBrush = createdGraphics[3];

    advanceToContentRefresh(minimap);

    // Only the 1 active building and 1 active unit should be drawn and reveal fog.
    expect(buildingRect._log.fillRects).toHaveLength(1);
    expect(unitDot._log.fillCircles).toHaveLength(1);
    expect(fogBrush._log.fillCircles).toHaveLength(2);
    // Inactive Town Center must not emit a Town Bell pulse ring.
    expect(viewportGraphics._log.strokeCircles).toHaveLength(0);

    minimap.destroy();
  });

  it('batches all 5 Living City layers into 2 RenderTexture draws and fetches getRealmOverview once per refresh (#864)', () => {
    const realm: RealmOverview = {
      settlements: [
        {
          id: 'cap-1',
          owner: 0,
          role: 'capital',
          name: 'Capital',
          centroid: { x: 400, y: 400 },
          anchor: { x: 400, y: 400 },
          radius: 200,
          buildingCount: 5,
          militaryGarrison: 3,
          status: 'connected',
        },
      ],
      regionalRoutes: [
        {
          id: 'r-1',
          owner: 0,
          fromSettlementId: 'sat-1',
          toSettlementId: 'cap-1',
          fromName: 'Farms',
          toName: 'Capital',
          cargo: 'food',
          fromX: 1000,
          fromY: 400,
          toX: 400,
          toY: 400,
          distance: 600,
          disrupted: false,
        },
      ],
      satelliteCount: 1,
      connectedSatellites: 1,
      raidedRoutes: 0,
    };
    const districts: EmergentDistrict[] = [
      {
        id: 'd-civic',
        archetype: 'civic',
        defaultName: 'Civic Center',
        name: 'Civic Center',
        isCustomNamed: false,
        centroid: { x: 420, y: 420 },
        radius: 180,
        buildingCount: 4,
        avgHpRatio: 1,
        prosperity: 0.9,
        status: 'thriving',
      },
    ];
    const { ctx, createdGraphics, createdRTs } = makeMockMinimapContext({
      districts,
      roadCells: [{ wx: 500, wy: 500, tier: RoadTier.PAVED_ROAD }],
      realm,
      carts: [{ routeId: 'r-1', owner: 0, cargo: 'food', x: 700, y: 400, progress: 0.5, returning: false, escorted: true }],
    });
    const getRealmOverviewSpy = vi.fn(() => realm);
    ctx.systems.getEmergentDistrictSystem = () => ({
      getDistricts: () => districts,
      getRealmOverview: getRealmOverviewSpy,
    });

    const minimap = new MinimapSystem(ctx as never);
    const livingCityGraphics = createdGraphics[5];
    const mainRT = createdRTs[0];

    // Run 44 idle frames, reset spy, then run frame 45 (viewport + content refresh).
    for (let i = 0; i < 44; i++) minimap.update();
    getRealmOverviewSpy.mockClear();
    minimap.update();

    // 1 call in drawViewport + 1 shared call in content refresh (previously 3 total).
    expect(getRealmOverviewSpy).toHaveBeenCalledTimes(2);
    // All 5 layers (districts, roads, routes | hubs, caravans) flush in exactly 2 RT draws.
    expect(mainRT.drawCalls.filter((obj) => obj === livingCityGraphics)).toHaveLength(2);

    minimap.destroy();
  });

  it('deduplicates right-click minimap commands when pointerdown and contextmenu both fire (#864)', () => {
    const commandMove = vi.fn();
    const { ctx, documentListeners } = makeMockMinimapContext({
      selectedUnits: [{ active: true }],
      unitSystem: { commandMove },
    });
    ctx.scene.time.now = 1_000;
    const minimap = new MinimapSystem(ctx as never);
    const pointerDownCall = (ctx.scene.input.on as ReturnType<typeof vi.fn>).mock.calls.find(
      (call) => call[0] === 'pointerdown',
    )!;
    const pointerDownHandler = pointerDownCall[1] as (pointer: unknown) => void;
    const pointerDownCtx = pointerDownCall[2];

    // Simulate Phaser right-click pointerdown immediately followed by DOM contextmenu (Shift-queued).
    pointerDownHandler.call(pointerDownCtx, {
      x: 120,
      y: 600,
      rightButtonDown: () => true,
      leftButtonDown: () => false,
      event: { shiftKey: true },
    });
    const preventDefault = vi.fn();
    ctx.scene.time.now = 1_012;
    documentListeners.get('contextmenu')!({
      clientX: 120,
      clientY: 600,
      shiftKey: true,
      preventDefault,
    });

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(commandMove).toHaveBeenCalledTimes(1);
    expect(commandMove.mock.calls[0][2]).toBe(true);

    // A later HUD-only contextmenu outside the dedup window still issues a new command.
    ctx.scene.time.now = 1_200;
    documentListeners.get('contextmenu')!({
      clientX: 140,
      clientY: 600,
      shiftKey: false,
      preventDefault,
    });
    expect(commandMove).toHaveBeenCalledTimes(2);

    minimap.destroy();
  });

  it('clamps FIXED-mode minimap move-order targets to map bounds (#864)', () => {
    const commandMove = vi.fn();
    const { ctx, documentListeners } = makeMockMinimapContext({
      selectedUnits: [{ active: true }],
      unitSystem: { commandMove },
    });
    const minimap = new MinimapSystem(ctx as never);

    // Click at the exact left rim of the minimap circle (padding = 24, mapSize = 192 -> x=24 -> miniX=0).
    // Even if slightly negative due to sub-pixel rounding (e.g. clientX = 24), coordinates stay in [0, 2048].
    documentListeners.get('contextmenu')!({
      clientX: 24,
      clientY: 600,
      shiftKey: false,
      preventDefault: vi.fn(),
    });
    expect(commandMove).toHaveBeenCalledTimes(1);
    const target = commandMove.mock.calls[0][1] as { x: number; y: number };
    expect(target.x).toBeGreaterThanOrEqual(0);
    expect(target.x).toBeLessThanOrEqual(2048);
    expect(target.y).toBeGreaterThanOrEqual(0);
    expect(target.y).toBeLessThanOrEqual(2048);

    minimap.destroy();
  });

  it('guards prototype unitType vision, dead/NaN entities, non-finite layout/map dims, invalid attack pings, and detached canvas teardown', () => {
    const buildings = [
      {
        x: 400,
        y: 400,
        active: true,
        getData: (key: string) =>
          key === '_dead'
            ? true
            : key === 'owner'
              ? 0
              : { type: 'TownCenter', width: 64, territoryRadius: 200 },
      },
      {
        x: Number.NaN,
        y: 400,
        active: true,
        getData: (key: string) => (key === 'owner' ? 0 : { type: 'House', width: Number.NaN, territoryRadius: Number.NaN }),
      },
      {
        x: 800,
        y: 800,
        active: true,
        getData: (key: string) => (key === 'owner' ? 0 : { type: 'House', width: -10, territoryRadius: Number.NaN, visionRadius: -5 }),
      },
    ];
    const units = [
      {
        x: 500,
        y: 500,
        active: true,
        unitType: 'toString' as unknown as UnitType,
        getData: (key: string) => (key === 'owner' ? 0 : undefined),
      },
      {
        x: 600,
        y: 600,
        active: true,
        unitType: UnitType.VILLAGER,
        getData: (key: string) => (key === '_dead' ? true : key === 'owner' ? 0 : undefined),
      },
      {
        x: Number.NaN,
        y: 600,
        active: true,
        unitType: UnitType.VILLAGER,
        getData: (key: string) => (key === 'owner' ? 0 : undefined),
      },
    ];
    const commandMove = vi.fn();
    const { ctx, createdGraphics, documentListeners, getSnapshotSpy } = makeMockMinimapContext({
      buildings,
      units,
      selectedUnits: [
        { active: true, getData: (key: string) => (key === '_dead' ? true : undefined) } as never,
      ],
      unitSystem: { commandMove },
      isTownBellActive: () => true,
    });
    (ctx.systems as Record<string, unknown>).getFeedbackSystem = () => ({
      getActiveAttackPings: () => [
        { x: 500, y: 500, age: Number.NaN },
        { x: 500, y: 500, age: -0.2 },
        { x: 500, y: 500, age: 1.5 },
      ],
    });
    (ctx.scene as Record<string, unknown>).fertileZones = [
      { x: Number.NaN, y: 300, radius: 80 },
      { x: 300, y: 300, radius: -20 },
    ];
    getSnapshotSpy.mockReturnValue({
      mapMode: MapMode.FIXED,
      mapWidth: Number.NaN,
      mapHeight: -100,
      isFowEnabled: true,
      currentSeason: undefined,
    });

    const minimap = new MinimapSystem(ctx as never);
    const unitDot = createdGraphics[0];
    const buildingRect = createdGraphics[1];
    const viewportGraphics = createdGraphics[2];
    const fogBrush = createdGraphics[3];

    // Non-finite / non-positive camera zoom must not poison layout or throw
    const savedZoom = ctx.scene.cameras.main.zoom;
    ctx.scene.cameras.main.zoom = 0;
    expect(() => minimap.update()).not.toThrow();
    ctx.scene.cameras.main.zoom = Number.NaN;
    expect(() => minimap.update()).not.toThrow();
    ctx.scene.cameras.main.zoom = savedZoom;

    advanceToContentRefresh(minimap);

    // Only the 1 alive finite building and 1 alive finite unit draw; prototype unitType gets finite 250 vision radius
    expect(buildingRect._log.fillRects).toHaveLength(1);
    expect(unitDot._log.fillCircles).toHaveLength(1);
    expect(fogBrush._log.fillCircles).toHaveLength(2);
    for (const circle of fogBrush._log.fillCircles) {
      expect(Number.isFinite(circle.r)).toBe(true);
      expect(circle.r).toBeGreaterThan(0);
    }

    // Dead Town Center & invalid attack pings must not draw pulse circles
    expect(viewportGraphics._log.strokeCircles).toHaveLength(0);

    // Non-finite viewport corners must skip redraw instead of drawing NaN geometry
    const savedGetWorldPoint = ctx.scene.cameras.main.getWorldPoint;
    ctx.scene.cameras.main.getWorldPoint = vi.fn(() => ({ x: Number.NaN, y: Number.NaN }));
    const clearCallsBefore = viewportGraphics.clear.mock.calls.length;
    minimap.update();
    expect(viewportGraphics.clear.mock.calls.length).toBe(clearCallsBefore);
    ctx.scene.cameras.main.getWorldPoint = savedGetWorldPoint;

    // Dead selected unit must not receive minimap move orders
    documentListeners.get('contextmenu')!({
      clientX: 120,
      clientY: 600,
      shiftKey: false,
      preventDefault: vi.fn(),
    });
    expect(commandMove).not.toHaveBeenCalled();

    // Non-finite pointer coords are rejected
    expect(minimap.isPointerOnMinimap({ x: Number.NaN, y: 600 } as never)).toBe(false);

    // Detaching canvas before destroy() still removes the bound document contextmenu listener
    ctx.scene.game.canvas = null as never;
    minimap.destroy();
    expect(documentListeners.has('contextmenu')).toBe(false);
    expect(minimap.isPointerOnMinimap({ x: 120, y: 600 } as never)).toBe(false);
  });
});
