import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scenes: {
      Events: {
        UPDATE: 'update',
        SHUTDOWN: 'shutdown',
      },
    },
  },
}));

import { BuildingType, Season } from '../../types';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import {
  CART_DELIVERY_BONUS,
  CART_DUST_FRAME,
  CART_DUST_INTERVAL_MS,
  CART_DUST_LIFESPAN_MS,
  CART_RAID_PLUNDER,
  CART_ROAD_STEER_STRENGTH,
  DELIVERY_FEEDBACK_COOLDOWN_MS,
  ESCORT_FEEDBACK_COOLDOWN_MS,
  MAX_CART_DUST_PUFFS,
  REGIONAL_CART_DELIVERY_BONUS,
  REGIONAL_CART_RAID_PLUNDER,
  computeTargetRoadLateralOffset,
  deriveSupplyRoutes,
  evaluateConvoyRaidOutcome,
  isCartFacingLeft,
  LogisticsCartSystem,
  resolveCartFrame,
  MAX_LOGISTICS_CARTS,
  ROUTE_DISRUPTION_MS,
  type SupplyBuildingNode,
} from './LogisticsCartSystem';

function makeBuildingObj(
  x: number,
  y: number,
  owner: number,
  type: BuildingType,
  active = true,
  entrancePoint?: { x: number; y: number },
) {
  return {
    x,
    y,
    active,
    getData: (key: string) => {
      if (key === 'owner') return owner;
      if (key === 'def') return { type };
      if (key === 'entrancePoint') return entrancePoint;
      return undefined;
    },
  };
}

function makeUnitObj(x: number, y: number, owner: number, unitType: string, hp = 100, active = true) {
  return {
    x,
    y,
    active,
    getData: (key: string) => {
      if (key === 'owner') return owner;
      if (key === 'unitType') return unitType;
      if (key === 'hp') return hp;
      return undefined;
    },
  };
}

interface MockBob {
  x: number;
  y: number;
  alpha: number;
  frame: string;
  setFrame: (f: string) => void;
}

function makeMockContext(opts?: {
  buildings?: ReturnType<typeof makeBuildingObj>[];
  units?: ReturnType<typeof makeUnitObj>[];
  roadMultiplier?: number;
  roadMultiplierFn?: (x: number, y: number) => number;
  zoom?: number;
  viewRect?: { x: number; y: number; width: number; height: number };
  currentSeason?: Season;
  hour?: number;
}) {
  const bobs: MockBob[] = [];
  const blitterDestroyed = vi.fn();
  const addResources = vi.fn();
  const recordTrafficAt = vi.fn();
  const showFloatingResource = vi.fn();
  const showFloatingText = vi.fn();
  const reportPlayerUnderAttack = vi.fn();
  const enemyAI = { resources: { wood: 50, food: 50, gold: 50 } };
  const eventsOn = vi.fn();
  const eventsOff = vi.fn();
  const eventsOnce = vi.fn();

  const buildings = opts?.buildings ?? [];
  const units = opts?.units ?? [];
  const roadMultiplier = opts?.roadMultiplier ?? 1.0;

  const scene = {
    gameTime: 0,
    isPaused: false,
    gameSpeed: 1,
    worldLayer: { add: vi.fn() },
    cameras: {
      main: {
        zoom: opts?.zoom ?? 1.0,
        worldView: opts?.viewRect ?? { x: -5000, y: -5000, width: 10000, height: 10000 },
      },
    },
    textures: {
      exists: () => true,
      createCanvas: vi.fn(),
    },
    add: {
      blitter: () => ({
        setDepth: vi.fn(),
        destroy: blitterDestroyed,
        create: (x: number, y: number, frame: string) => {
          const bob: MockBob = {
            x,
            y,
            alpha: 1,
            frame,
            setFrame(next: string) {
              bob.frame = next;
            },
          };
          bobs.push(bob);
          return bob;
        },
      }),
    },
    events: {
      on: eventsOn,
      off: eventsOff,
      once: eventsOnce,
    },
  } as unknown as MainScene;

  const ctx = {
    scene,
    state: {
      getSnapshot: () => ({
        gameTime: scene.gameTime,
        ...(opts?.currentSeason !== undefined ? { currentSeason: opts.currentSeason } : {}),
      }),
      addResources,
    },
    entities: {
      getBuildings: () => ({ getChildren: () => buildings }),
      getUnits: () => ({ getChildren: () => units }),
    },
    systems: {
      getTerrainSystem: () => ({
        getRoadSpeedMultiplierAt: (x: number, y: number) => (
          opts?.roadMultiplierFn ? opts.roadMultiplierFn(x, y) : roadMultiplier
        ),
        getHeightAt: () => 0,
        emergentRoads: { recordTrafficAt },
      }),
      getFeedbackSystem: () => ({
        showFloatingResource,
        showFloatingText,
        reportPlayerUnderAttack,
      }),
      getEnemyAI: () => enemyAI,
      ...(opts?.hour !== undefined
        ? { getDayNightSystem: () => ({ getState: () => ({ hour: opts.hour }) }) }
        : {}),
    },
    events: { emit: vi.fn() },
  } as unknown as GameContext<MainScene>;

  return {
    ctx,
    scene,
    bobs,
    buildings,
    units,
    addResources,
    recordTrafficAt,
    showFloatingResource,
    showFloatingText,
    reportPlayerUnderAttack,
    enemyAI,
    blitterDestroyed,
    eventsOff,
  };
}

describe('deriveSupplyRoutes (Living City Phase 5 #454)', () => {
  it('returns no routes when a faction has no Town Center or Market hub', () => {
    const nodes: SupplyBuildingNode[] = [
      { x: 100, y: 100, owner: 0, type: BuildingType.FARM },
      { x: 240, y: 100, owner: 0, type: BuildingType.LUMBER_CAMP },
      { x: 320, y: 120, owner: 0, type: BuildingType.HOUSE },
    ];
    expect(deriveSupplyRoutes(nodes)).toEqual([]);
  });

  it('derives deterministic food, timber, trade, and military supply chains regardless of input order', () => {
    const settlement: SupplyBuildingNode[] = [
      { x: 200, y: 200, owner: 0, type: BuildingType.TOWN_CENTER },
      { x: 360, y: 200, owner: 0, type: BuildingType.MARKET },
      { x: 460, y: 220, owner: 0, type: BuildingType.FARM },
      { x: 80, y: 200, owner: 0, type: BuildingType.LUMBER_CAMP },
      { x: 200, y: 380, owner: 0, type: BuildingType.BARRACKS },
    ];

    const routesA = deriveSupplyRoutes(settlement);
    const routesB = deriveSupplyRoutes([...settlement].reverse());

    expect(routesA).toEqual(routesB);
    expect(routesA.map((r) => r.cargo).sort()).toEqual(['food', 'goods', 'military', 'wood']);

    // Farm (460,220) prefers closer Market (360,200) over distant TC (200,200)
    const foodRoute = routesA.find((r) => r.cargo === 'food');
    expect(foodRoute?.toX).toBe(360);
    expect(foodRoute?.toY).toBe(200);
  });

  it('caps total routes at MAX_LOGISTICS_CARTS and balances across owners', () => {
    const nodes: SupplyBuildingNode[] = [
      { x: 200, y: 200, owner: 0, type: BuildingType.TOWN_CENTER },
      { x: 2000, y: 2000, owner: 1, type: BuildingType.TOWN_CENTER },
    ];
    for (let i = 0; i < 20; i++) {
      nodes.push({ x: 300 + i * 25, y: 200 + (i % 3) * 30, owner: 0, type: BuildingType.FARM });
      nodes.push({ x: 2100 + i * 25, y: 2000 + (i % 3) * 30, owner: 1, type: BuildingType.FARM });
    }

    const routes = deriveSupplyRoutes(nodes);
    expect(routes).toHaveLength(MAX_LOGISTICS_CARTS);
    expect(routes.filter((r) => r.owner === 0)).toHaveLength(MAX_LOGISTICS_CARTS / 2);
    expect(routes.filter((r) => r.owner === 1)).toHaveLength(MAX_LOGISTICS_CARTS / 2);
  });
});

describe('LogisticsCartSystem (Living City Phase 5 #454)', () => {
  it('moves faster along emergent roads and stamps traffic heat back into EmergentRoadSystem', () => {
    const buildingsOffRoad = [
      makeBuildingObj(100, 100, 0, BuildingType.TOWN_CENTER),
      makeBuildingObj(400, 100, 0, BuildingType.FARM),
    ];
    const buildingsOnRoad = [
      makeBuildingObj(100, 100, 0, BuildingType.TOWN_CENTER),
      makeBuildingObj(400, 100, 0, BuildingType.FARM),
    ];

    const offRoadEnv = makeMockContext({ buildings: buildingsOffRoad, roadMultiplier: 1.0 });
    const pavedRoadEnv = makeMockContext({ buildings: buildingsOnRoad, roadMultiplier: 1.22 });

    const offRoad = new LogisticsCartSystem(offRoadEnv.ctx);
    const paved = new LogisticsCartSystem(pavedRoadEnv.ctx);

    offRoad.step(1000, 1000);
    paved.step(1000, 1000);

    const offProgress = offRoad.getActiveCartSnapshots()[0].progress;
    const pavedProgress = paved.getActiveCartSnapshots()[0].progress;

    expect(pavedProgress).toBeGreaterThan(offProgress);
    expect(pavedRoadEnv.recordTrafficAt).toHaveBeenCalled();
  });

  it('credits player deliveries and keeps AI deliveries isolated to the AI resource pool', () => {
    const buildings = [
      makeBuildingObj(100, 100, 0, BuildingType.TOWN_CENTER),
      makeBuildingObj(200, 100, 0, BuildingType.FARM),
      makeBuildingObj(1500, 1500, 1, BuildingType.TOWN_CENTER),
      makeBuildingObj(1600, 1500, 1, BuildingType.LUMBER_CAMP),
    ];
    const env = makeMockContext({ buildings });
    const system = new LogisticsCartSystem(env.ctx);

    // Distance = 100px, outbound speed = 34 px/s -> 3.5s guarantees completion
    system.step(3500, 3500);

    expect(env.addResources).toHaveBeenCalledWith({ food: CART_DELIVERY_BONUS });
    expect(env.addResources).toHaveBeenCalledTimes(1);
    expect(env.enemyAI.resources.wood).toBe(50 + CART_DELIVERY_BONUS);
    expect(system.getStats().totalDeliveries).toBe(2);
  });

  it('supports hostile raid interception with plunder, route disruption cooldown, and player attack alerts', () => {
    const buildings = [
      makeBuildingObj(100, 100, 0, BuildingType.TOWN_CENTER),
      makeBuildingObj(400, 100, 0, BuildingType.FARM),
    ];
    const enemyRaider = makeUnitObj(5000, 5000, 1, 'Cavalry', 100);
    const env = makeMockContext({ buildings, units: [enemyRaider] });
    const system = new LogisticsCartSystem(env.ctx);

    // Initial step syncs route; place raider directly on the active cart
    system.step(100, 100);
    const cartPos = system.getActiveCartSnapshots()[0];
    enemyRaider.x = cartPos.x;
    enemyRaider.y = cartPos.y;

    // Trigger throttled raid scan
    system.step(100, 600);

    expect(system.getStats().totalRaids).toBe(1);
    expect(system.getStats().disruptedRoutes).toBe(1);
    expect(system.getStats().activeCarts).toBe(0);
    expect(env.enemyAI.resources.food).toBe(50 + CART_RAID_PLUNDER);
    expect(env.reportPlayerUnderAttack).toHaveBeenCalledWith('building', expect.any(Number), expect.any(Number), 'Supply Cart');

    // After disruption cooldown expires (with raider gone), route resumes cleanly
    enemyRaider.x = 5000;
    env.scene.gameTime = 600 + ROUTE_DISRUPTION_MS + 100;
    system.step(100, env.scene.gameTime);

    expect(system.getStats().disruptedRoutes).toBe(0);
    expect(system.getStats().activeCarts).toBe(1);
  });

  it('switches to far LOD frames at low zoom, culls offscreen carts, and cleans up on destroy', () => {
    const buildings = [
      makeBuildingObj(100, 100, 0, BuildingType.TOWN_CENTER),
      makeBuildingObj(300, 100, 0, BuildingType.MARKET),
    ];
    const env = makeMockContext({ buildings, zoom: 0.35 });
    const system = new LogisticsCartSystem(env.ctx);

    system.step(100, 100);
    expect(env.bobs).toHaveLength(1);
    expect(env.bobs[0].frame).toBe('cart.goods.far');

    // Move viewport far away so cart is culled offscreen
    env.scene.cameras.main.worldView.x = 20000;
    system.step(100, 200);
    expect(env.bobs[0].x).toBeLessThan(-10000);

    system.destroy();
    expect(env.blitterDestroyed).toHaveBeenCalledTimes(1);
    expect(env.eventsOff).toHaveBeenCalled();
    expect(system.getStats().activeRoutes).toBe(0);
  });

  it('awards raid plunder and floating resource feedback when player military raids an enemy supply cart', () => {
    const buildings = [
      makeBuildingObj(1000, 1000, 1, BuildingType.TOWN_CENTER),
      makeBuildingObj(1300, 1000, 1, BuildingType.LUMBER_CAMP),
    ];
    const playerCavalry = makeUnitObj(5000, 5000, 0, 'Cavalry', 100);
    const env = makeMockContext({ buildings, units: [playerCavalry] });
    const system = new LogisticsCartSystem(env.ctx);

    system.step(100, 100);
    const cartPos = system.getActiveCartSnapshots()[0];
    expect(cartPos).toBeDefined();
    playerCavalry.x = cartPos.x;
    playerCavalry.y = cartPos.y;

    system.step(100, 600);

    expect(system.getStats().totalRaids).toBe(1);
    expect(env.addResources).toHaveBeenCalledWith({ wood: CART_RAID_PLUNDER });
    expect(env.showFloatingResource).toHaveBeenCalledWith(expect.any(Number), expect.any(Number), CART_RAID_PLUNDER, 'Wood');
    expect(env.reportPlayerUnderAttack).not.toHaveBeenCalled();
  });

  it('derives inter-settlement regional supply routes beyond 1100px with higher delivery bonus and raid plunder', () => {
    const nodes: SupplyBuildingNode[] = [
      { x: 400, y: 400, owner: 0, type: BuildingType.TOWN_CENTER },
      { x: 460, y: 420, owner: 0, type: BuildingType.HOUSE },
      // Distant farming settlement 1400px east (>1100px local cap, <=2600px regional cap)
      { x: 1800, y: 400, owner: 0, type: BuildingType.FARM },
      { x: 1860, y: 420, owner: 0, type: BuildingType.FARM },
    ];

    const routes = deriveSupplyRoutes(nodes);
    const regional = routes.find((r) => r.isRegional);
    expect(regional).toBeDefined();
    expect(regional?.cargo).toBe('food');
    expect(regional?.distance).toBeGreaterThan(1100);

    // Verify regional convoy delivery credits REGIONAL_CART_DELIVERY_BONUS and raiding awards REGIONAL_CART_RAID_PLUNDER
    const buildings = nodes.map((n) => makeBuildingObj(n.x, n.y, n.owner, n.type));
    const harness = makeMockContext({ buildings });
    const sys = new LogisticsCartSystem(harness.ctx);
    sys.syncRoutes(0);

    // Advance until delivery occurs
    for (let t = 500; t <= 60_000; t += 500) {
      sys.step(500, t);
      if (harness.addResources.mock.calls.length > 0) break;
    }
    expect(harness.addResources).toHaveBeenCalledWith({ food: REGIONAL_CART_DELIVERY_BONUS });

    // Now test enemy cavalry raiding the regional convoy
    const raiderUnits = [makeUnitObj(1800, 400, 1, 'Knight', 100)];
    const raidHarness = makeMockContext({ buildings, units: raiderUnits });
    const raidSys = new LogisticsCartSystem(raidHarness.ctx);
    raidSys.syncRoutes(0);
    // Step past raid scan interval while cart starts near origin
    raidSys.step(500, 500);
    expect(raidHarness.enemyAI.resources.food).toBe(50 + REGIONAL_CART_RAID_PLUNDER);
    expect(raidSys.getDisruptedRouteIds(500).size).toBe(1);
    expect(raidHarness.reportPlayerUnderAttack).toHaveBeenCalledWith(
      'building',
      expect.any(Number),
      expect.any(Number),
      expect.stringContaining('Regional Convoy'),
    );

    sys.destroy();
    raidSys.destroy();
  });

  it('preserves delivery/raid totals and game-time-relative route disruptions across save/reload', () => {
    const nodes: SupplyBuildingNode[] = [
      { x: 400, y: 400, owner: 0, type: BuildingType.TOWN_CENTER },
      { x: 460, y: 420, owner: 0, type: BuildingType.HOUSE },
      { x: 1800, y: 400, owner: 0, type: BuildingType.FARM },
      { x: 1860, y: 420, owner: 0, type: BuildingType.FARM },
    ];
    const buildings = nodes.map((n) => makeBuildingObj(n.x, n.y, n.owner, n.type));
    const raiderUnits = [makeUnitObj(1800, 400, 1, 'Knight', 100)];
    const sourceHarness = makeMockContext({ buildings, units: raiderUnits });
    const sourceSys = new LogisticsCartSystem(sourceHarness.ctx);
    sourceSys.syncRoutes(10_000);
    sourceSys.step(500, 10_500);

    const serialized = sourceSys.serializeState(10_500);
    expect(serialized.totalRaids).toBe(1);
    expect(serialized.disruptedRoutes).toHaveLength(1);
    expect(serialized.disruptedRoutes[0].remainingMs).toBeGreaterThan(0);

    // Reload into a fresh LogisticsCartSystem at the saved gameTime.
    const reloadedHarness = makeMockContext({ buildings });
    const reloadedSys = new LogisticsCartSystem(reloadedHarness.ctx);
    reloadedSys.restoreState(serialized, 10_500);

    expect(reloadedSys.getStats().totalRaids).toBe(1);
    expect(reloadedSys.getDisruptedRouteIds(10_500).size).toBe(1);
    // Disruption expires once remainingMs elapses in simulation time.
    expect(reloadedSys.getDisruptedRouteIds(10_500 + serialized.disruptedRoutes[0].remainingMs + 100).size).toBe(0);

    // Legacy save clears stale logistics state.
    reloadedSys.restoreState(undefined, 10_500);
    expect(reloadedSys.getStats().totalRaids).toBe(0);
    expect(reloadedSys.getDisruptedRouteIds(10_500).size).toBe(0);

    sourceSys.destroy();
    reloadedSys.destroy();
  });

  it('derives live production chains from settlement routes and flips chains to disrupted on raid', () => {
    const buildings = [
      makeBuildingObj(200, 200, 0, BuildingType.TOWN_CENTER),
      makeBuildingObj(360, 200, 0, BuildingType.MARKET),
      makeBuildingObj(460, 220, 0, BuildingType.FARM),
      makeBuildingObj(80, 200, 0, BuildingType.LUMBER_CAMP),
      makeBuildingObj(200, 560, 0, BuildingType.BARRACKS),
    ];
    const raider = makeUnitObj(5000, 5000, 1, 'Cavalry', 100);
    const env = makeMockContext({ buildings, units: [raider] });
    const sys = new LogisticsCartSystem(env.ctx);

    sys.step(100, 100);
    const activeSummary = sys.getStats().productionChains;
    expect(activeSummary.chains.map((c) => [c.id, c.status])).toEqual([
      ['provisions', 'active'],
      ['crafted_goods', 'active'],
      ['armaments', 'active'],
    ]);
    expect(activeSummary.foodBonusPerTick).toBeGreaterThan(0);
    expect(activeSummary.goldBonusPerTick).toBeGreaterThan(0);
    expect(activeSummary.trainingSpeedMultiplier).toBeGreaterThan(1);

    // Advance carts so the military cart is well separated from the Town Center hub before raiding it
    for (let t = 200; t <= 4000; t += 200) {
      sys.step(200, t);
    }

    // Intercept the military supply cart -> Armaments chain flips to disrupted while others stay active
    const militaryCart = sys.getActiveCartSnapshots().find((c) => c.cargo === 'military');
    expect(militaryCart).toBeDefined();
    raider.x = militaryCart!.x;
    raider.y = militaryCart!.y;
    sys.step(100, 4600);

    const raidedSummary = sys.getProductionChains(0, 4600);
    expect(raidedSummary.chains.find((c) => c.id === 'armaments')?.status).toBe('disrupted');
    expect(raidedSummary.trainingSpeedMultiplier).toBe(1.0);
    expect(raidedSummary.chains.find((c) => c.id === 'provisions')?.status).toBe('active');

    sys.destroy();
  });

  it('selects directional left/right near frames along isometric travel and flips on return (#475)', () => {
    // Route from Farm (400, 100) -> Town Center (100, 100): isoDx = -300 -> facing left outbound, right returning
    expect(isCartFacingLeft(400, 100, 100, 100, false)).toBe(true);
    expect(isCartFacingLeft(400, 100, 100, 100, true)).toBe(false);
    expect(resolveCartFrame('food', false, true)).toBe('cart.food.near.left');
    expect(resolveCartFrame('food', false, false)).toBe('cart.food.near');
    expect(resolveCartFrame('military', true, true)).toBe('cart.military.far');

    const buildings = [
      makeBuildingObj(100, 100, 0, BuildingType.TOWN_CENTER),
      makeBuildingObj(200, 100, 0, BuildingType.FARM),
    ];
    const env = makeMockContext({ buildings, zoom: 1.0 });
    const sys = new LogisticsCartSystem(env.ctx);

    // Outbound from Farm(200,100) to TC(100,100) travels left in iso screen space
    sys.step(100, 100);
    expect(env.bobs).toHaveLength(1);
    expect(env.bobs[0].frame).toBe('cart.food.near.left');
    expect(env.bobs[0].alpha).toBe(1.0);

    // Complete delivery so cart reverses and returns right toward Farm
    sys.step(3500, 3600);
    expect(env.bobs[0].frame).toBe('cart.food.near');
    expect(env.bobs[0].alpha).toBe(1.0);

    sys.destroy();
  });

  it('registers all 12 directional near and far frames on the procedural fallback canvas (#475)', () => {
    const addedFrames: string[] = [];
    const fakeCtx = {
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      beginPath: vi.fn(),
      ellipse: vi.fn(),
      fill: vi.fn(),
      fillRect: vi.fn(),
      fillStyle: '',
    };
    const fakeCanvasTex = {
      getContext: () => fakeCtx,
      add: (name: string) => addedFrames.push(name),
      refresh: vi.fn(),
    };
    const env = makeMockContext();
    (env.scene.textures as unknown as { exists: () => boolean; createCanvas: ReturnType<typeof vi.fn> }).exists = () => false;
    (env.scene.textures as unknown as { createCanvas: ReturnType<typeof vi.fn> }).createCanvas = vi.fn(() => fakeCanvasTex);

    const sys = new LogisticsCartSystem(env.ctx);
    expect(addedFrames).toEqual([
      'cart.food.near',
      'cart.food.near.left',
      'cart.food.far',
      'cart.wood.near',
      'cart.wood.near.left',
      'cart.wood.far',
      'cart.goods.near',
      'cart.goods.near.left',
      'cart.goods.far',
      'cart.military.near',
      'cart.military.near.left',
      'cart.military.far',
      CART_DUST_FRAME,
    ]);
    expect(fakeCanvasTex.refresh).toHaveBeenCalledTimes(1);
    sys.destroy();
  });

  it('shows throttled diegetic delivery popups for in-view player carts and skips enemy/off-screen deliveries', () => {
    const buildings = [
      makeBuildingObj(100, 100, 0, BuildingType.TOWN_CENTER),
      makeBuildingObj(200, 100, 0, BuildingType.FARM),
      makeBuildingObj(100, 300, 1, BuildingType.TOWN_CENTER),
      makeBuildingObj(200, 300, 1, BuildingType.FARM),
    ];
    const env = makeMockContext({ buildings, zoom: 1.0 });
    const sys = new LogisticsCartSystem(env.ctx);

    // First delivery triggers floating resource popup for player cart only
    sys.step(100, 100);
    sys.step(4000, 4100);
    expect(env.showFloatingResource).toHaveBeenCalledTimes(1);
    expect(env.showFloatingResource).toHaveBeenCalledWith(100, 100, CART_DELIVERY_BONUS, 'Food');

    // Immediate second delivery within cooldown is throttled
    sys.step(3000, 4600);
    sys.step(3500, 5000);
    expect(env.showFloatingResource).toHaveBeenCalledTimes(1);

    // Delivery after cooldown elapses triggers popup again
    sys.step(3000, 5000 + DELIVERY_FEEDBACK_COOLDOWN_MS + 100);
    sys.step(3500, 5000 + DELIVERY_FEEDBACK_COOLDOWN_MS + 3600);
    expect(env.showFloatingResource).toHaveBeenCalledTimes(2);

    // Off-screen player destination suppresses popup
    const offscreenEnv = makeMockContext({
      buildings: [
        makeBuildingObj(100, 100, 0, BuildingType.TOWN_CENTER),
        makeBuildingObj(200, 100, 0, BuildingType.FARM),
      ],
      viewRect: { x: 5000, y: 5000, width: 800, height: 600 },
    });
    const offscreenSys = new LogisticsCartSystem(offscreenEnv.ctx);
    offscreenSys.step(100, 100);
    offscreenSys.step(4000, 4100);
    expect(offscreenEnv.showFloatingResource).not.toHaveBeenCalled();

    sys.destroy();
    offscreenSys.destroy();
  });

  it('emits pooled wheel-dust trails on unpaved dirt roads, suppresses them on paved roads & far zoom, and caps at 32 bobs', () => {
    const buildings = [
      makeBuildingObj(100, 100, 0, BuildingType.TOWN_CENTER),
      makeBuildingObj(400, 100, 0, BuildingType.FARM),
    ];

    // Unpaved dirt terrain (roadMultiplier = 1.0 < 1.2) -> emits dust puffs
    const dirtEnv = makeMockContext({ buildings, zoom: 1.0, roadMultiplier: 1.0 });
    const dirtSys = new LogisticsCartSystem(dirtEnv.ctx);
    dirtSys.step(CART_DUST_INTERVAL_MS, CART_DUST_INTERVAL_MS);
    expect(dirtSys.getActiveDustPuffCount()).toBe(1);
    expect(dirtSys.getDustPoolSize()).toBe(1);

    // Advance past lifespan on far zoom -> hides active dust puffs immediately
    dirtEnv.scene.cameras.main.zoom = 0.3;
    dirtSys.step(100, CART_DUST_INTERVAL_MS + 100);
    expect(dirtSys.getActiveDustPuffCount()).toBe(0);

    // Return to near zoom and run many steps -> pool stays strictly capped at MAX_CART_DUST_PUFFS
    dirtEnv.scene.cameras.main.zoom = 1.0;
    for (let i = 1; i <= 60; i++) {
      dirtSys.step(CART_DUST_INTERVAL_MS, CART_DUST_INTERVAL_MS + 100 + i * CART_DUST_INTERVAL_MS);
    }
    expect(dirtSys.getDustPoolSize()).toBeLessThanOrEqual(MAX_CART_DUST_PUFFS);

    // Advance past full lifespan with far zoom -> expires cleanly
    dirtEnv.scene.cameras.main.zoom = 0.3;
    dirtSys.step(CART_DUST_LIFESPAN_MS + 50, 50_000);
    expect(dirtSys.getActiveDustPuffCount()).toBe(0);

    // Paved Roman highway (roadMultiplier = 1.35 >= 1.2) -> zero dust emitted
    const pavedEnv = makeMockContext({ buildings, zoom: 1.0, roadMultiplier: 1.35 });
    const pavedSys = new LogisticsCartSystem(pavedEnv.ctx);
    pavedSys.step(CART_DUST_INTERVAL_MS, CART_DUST_INTERVAL_MS);
    pavedSys.step(CART_DUST_INTERVAL_MS, CART_DUST_INTERVAL_MS * 2);
    expect(pavedSys.getActiveDustPuffCount()).toBe(0);
    expect(pavedSys.getDustPoolSize()).toBe(0);

    dirtSys.destroy();
    pavedSys.destroy();
  });

  it('bends supply carts smoothly onto adjacent emergent road corridors and tapers back at building doors (#519)', () => {
    // Pure helper checks: zero on uniform terrain & at route endpoints
    expect(computeTargetRoadLateralOffset(200, 100, 0, 1, 0.5, () => 1.0)).toBe(0);
    expect(computeTargetRoadLateralOffset(200, 100, 0, 1, 0, (_x, y) => (y < 90 ? 1.3 : 1.0))).toBe(0);
    expect(computeTargetRoadLateralOffset(200, 100, 0, 1, 1, (_x, y) => (y < 90 ? 1.3 : 1.0))).toBe(0);
    // Symmetric roads on both sides stay centered
    expect(computeTargetRoadLateralOffset(200, 100, 0, 1, 0.5, (_x, y) => (Math.abs(y - 100) >= 20 ? 1.25 : 1.0))).toBe(0);

    // Road located to the +perp side pulls offset positive, capped at CART_ROAD_STEER_STRENGTH
    const rightPull = computeTargetRoadLateralOffset(200, 100, 0, 1, 0.5, (_x, y) => (y > 120 ? 1.35 : 1.0));
    expect(rightPull).toBeCloseTo(CART_ROAD_STEER_STRENGTH, 2);

    // End-to-end cart simulation: Farm (400, 100) -> Town Center (100, 100), road corridor runs north at y <= 82
    const buildings = [
      makeBuildingObj(100, 100, 0, BuildingType.TOWN_CENTER),
      makeBuildingObj(400, 100, 0, BuildingType.FARM),
    ];
    const roadEnv = makeMockContext({
      buildings,
      roadMultiplierFn: (_x, y) => (y <= 82 ? 1.3 : 1.0),
    });
    const offRoadEnv = makeMockContext({
      buildings,
      roadMultiplier: 1.0,
    });

    const roadSys = new LogisticsCartSystem(roadEnv.ctx);
    const offRoadSys = new LogisticsCartSystem(offRoadEnv.ctx);

    // Step mid-journey so the cart has time to bend onto the northern road corridor
    for (let t = 200; t <= 4000; t += 200) {
      roadSys.step(200, t);
      offRoadSys.step(200, t);
    }

    const roadCart = roadSys.getActiveCartSnapshots()[0];
    const offRoadCart = offRoadSys.getActiveCartSnapshots()[0];
    expect(roadCart).toBeDefined();
    expect(offRoadCart).toBeDefined();
    // Cart bends northward (smaller y) toward the y <= 82 emergent road corridor
    expect(roadCart.y).toBeLessThan(offRoadCart.y - 8);

    roadSys.destroy();
    offRoadSys.destroy();
  });

  it('repels convoy raids when friendly military escorts match or outnumber raiders, and yields when outnumbered (#519)', () => {
    // Pure helper checks
    expect(evaluateConvoyRaidOutcome(200, 100, 0, [
      { x: 210, y: 100, owner: 1 },
      { x: 250, y: 100, owner: 0 },
    ])).toEqual({
      raided: false,
      raiderOwner: 1,
      escortRepelled: true,
      raiderCount: 1,
      escortCount: 1,
    });

    expect(evaluateConvoyRaidOutcome(200, 100, 0, [
      { x: 210, y: 100, owner: 1 },
      { x: 195, y: 100, owner: 1 },
      { x: 250, y: 100, owner: 0 },
    ])).toEqual({
      raided: true,
      raiderOwner: 1,
      escortRepelled: false,
      raiderCount: 2,
      escortCount: 1,
    });

    // End-to-end simulation: 1 friendly Swordsman escorts player cart against 1 enemy Cavalry raider
    const buildings = [
      makeBuildingObj(100, 100, 0, BuildingType.TOWN_CENTER),
      makeBuildingObj(400, 100, 0, BuildingType.FARM),
    ];
    const enemyRaiderA = makeUnitObj(5000, 5000, 1, 'Cavalry', 100);
    const enemyRaiderB = makeUnitObj(5000, 5000, 1, 'Cavalry', 100);
    const friendlyEscort = makeUnitObj(5000, 5000, 0, 'Swordsman', 100);
    const env = makeMockContext({ buildings, units: [enemyRaiderA, enemyRaiderB, friendlyEscort] });
    const sys = new LogisticsCartSystem(env.ctx);

    sys.step(100, 100);
    const cart = sys.getActiveCartSnapshots()[0];
    enemyRaiderA.x = cart.x + 12;
    enemyRaiderA.y = cart.y;
    friendlyEscort.x = cart.x - 40;
    friendlyEscort.y = cart.y;

    // 1 escort vs 1 raider -> raid repelled, zero plunder, route remains active
    sys.step(100, 600);
    expect(sys.getStats().totalRaids).toBe(0);
    expect(sys.getStats().totalEscortSaves).toBe(1);
    expect(sys.getStats().disruptedRoutes).toBe(0);
    expect(sys.getStats().activeCarts).toBe(1);
    expect(env.enemyAI.resources.food).toBe(50);
    expect(env.showFloatingText).toHaveBeenCalledWith(
      expect.any(Number),
      expect.any(Number),
      'Escort repelled raid!',
      '#38bdf8',
    );

    // Another raid scan within cooldown is throttled (no spam or inflated save counter)
    sys.step(100, 1100);
    expect(sys.getStats().totalEscortSaves).toBe(1);
    expect(env.showFloatingText).toHaveBeenCalledTimes(1);

    // After escort cooldown expires, a second repelled skirmish increments cleanly
    const cartLater = sys.getActiveCartSnapshots()[0];
    enemyRaiderA.x = cartLater.x + 10;
    enemyRaiderA.y = cartLater.y;
    friendlyEscort.x = cartLater.x - 30;
    friendlyEscort.y = cartLater.y;
    sys.step(100, 600 + ESCORT_FEEDBACK_COOLDOWN_MS + 100);
    expect(sys.getStats().totalEscortSaves).toBe(2);
    expect(env.showFloatingText).toHaveBeenCalledTimes(2);

    // Now bring in a second enemy raider (2 raiders vs 1 escort) -> escort overwhelmed, raid succeeds
    const cartBeforeOverwhelm = sys.getActiveCartSnapshots()[0];
    enemyRaiderA.x = cartBeforeOverwhelm.x + 10;
    enemyRaiderA.y = cartBeforeOverwhelm.y;
    enemyRaiderB.x = cartBeforeOverwhelm.x - 10;
    enemyRaiderB.y = cartBeforeOverwhelm.y;
    friendlyEscort.x = cartBeforeOverwhelm.x - 30;
    friendlyEscort.y = cartBeforeOverwhelm.y;
    sys.step(100, 600 + ESCORT_FEEDBACK_COOLDOWN_MS + 600);
    expect(sys.getStats().totalRaids).toBe(1);
    expect(sys.getStats().disruptedRoutes).toBe(1);
    expect(env.enemyAI.resources.food).toBe(50 + CART_RAID_PLUNDER);

    sys.destroy();
  });

  it('routes supply carts from/to road-facing entrancePoint while keeping stable building-center routeIds (#524)', () => {
    const routesWithoutEntrance = deriveSupplyRoutes([
      { x: 200, y: 200, owner: 0, type: BuildingType.LUMBER_CAMP },
      { x: 440, y: 200, owner: 0, type: BuildingType.TOWN_CENTER },
    ]);
    const routesWithEntrance = deriveSupplyRoutes([
      { x: 200, y: 200, owner: 0, type: BuildingType.LUMBER_CAMP, entranceX: 228, entranceY: 200 },
      { x: 440, y: 200, owner: 0, type: BuildingType.TOWN_CENTER, entranceX: 440, entranceY: 236 },
    ]);

    expect(routesWithEntrance).toHaveLength(1);
    expect(routesWithEntrance[0].id).toBe(routesWithoutEntrance[0].id);
    expect(routesWithEntrance[0].fromX).toBe(228);
    expect(routesWithEntrance[0].fromY).toBe(200);
    expect(routesWithEntrance[0].toX).toBe(440);
    expect(routesWithEntrance[0].toY).toBe(236);
    expect(routesWithEntrance[0].distance).toBeCloseTo(Math.hypot(440 - 228, 236 - 200), 4);
  });

  it('reads building entrancePoint data in live LogisticsCartSystem route sync (#524)', () => {
    const lumber = makeBuildingObj(180, 220, 0, BuildingType.LUMBER_CAMP, true, { x: 208, y: 220 });
    const tc = makeBuildingObj(420, 220, 0, BuildingType.TOWN_CENTER, true, { x: 420, y: 256 });

    const env = makeMockContext({ buildings: [lumber, tc] });
    const sys = new LogisticsCartSystem(env.ctx);
    sys.syncRoutes(0);

    const carts = sys.getActiveCartSnapshots();
    expect(carts).toHaveLength(1);
    expect(carts[0].routeId).toBe('0:wood:180,220->420,220');
    const internalCart = (sys as unknown as { carts: Array<{ fromX: number; fromY: number; toX: number; toY: number }> }).carts[0];
    expect(internalCart.fromX).toBe(208);
    expect(internalCart.fromY).toBe(220);
    expect(internalCart.toX).toBe(420);
    expect(internalCart.toY).toBe(256);

    sys.destroy();
  });

  it('modulates caravan travel speed by season, road surface, and diurnal hour (#550)', () => {
    const buildings = [
      makeBuildingObj(100, 100, 0, BuildingType.TOWN_CENTER),
      makeBuildingObj(500, 100, 0, BuildingType.FARM),
    ];

    const summerDay = new LogisticsCartSystem(
      makeMockContext({ buildings, currentSeason: Season.SUMMER, hour: 12, roadMultiplier: 1.0 }).ctx,
    );
    const winterUnpaved = new LogisticsCartSystem(
      makeMockContext({ buildings, currentSeason: Season.WINTER, hour: 12, roadMultiplier: 1.0 }).ctx,
    );
    const winterPaved = new LogisticsCartSystem(
      makeMockContext({ buildings, currentSeason: Season.WINTER, hour: 12, roadMultiplier: 1.22 }).ctx,
    );
    const autumnFood = new LogisticsCartSystem(
      makeMockContext({ buildings, currentSeason: Season.AUTUMN, hour: 12, roadMultiplier: 1.0 }).ctx,
    );
    const summerNight = new LogisticsCartSystem(
      makeMockContext({ buildings, currentSeason: Season.SUMMER, hour: 23, roadMultiplier: 1.0 }).ctx,
    );

    // Step 2s along a 400px corridor so carts stay outbound and travel distance is directly comparable
    const dt = 2000;
    summerDay.step(dt, dt);
    winterUnpaved.step(dt, dt);
    winterPaved.step(dt, dt);
    autumnFood.step(dt, dt);
    summerNight.step(dt, dt);

    // Farm (500, 100) -> Town Center (100, 100): smaller x means further along the route
    const xSummerDay = summerDay.getActiveCartSnapshots()[0].x;
    const xWinterUnpaved = winterUnpaved.getActiveCartSnapshots()[0].x;
    const xWinterPaved = winterPaved.getActiveCartSnapshots()[0].x;
    const xAutumnFood = autumnFood.getActiveCartSnapshots()[0].x;
    const xSummerNight = summerNight.getActiveCartSnapshots()[0].x;

    // Winter unpaved is slower than Summer midday; paved Roman road dramatically beats unpaved in Winter
    expect(xWinterUnpaved).toBeGreaterThan(xSummerDay);
    expect(xWinterPaved).toBeLessThan(xWinterUnpaved);
    // Autumn harvest-rush food cart edges ahead of Summer midday
    expect(xAutumnFood).toBeLessThan(xSummerDay);
    // Nighttime caravan travels more cautiously than midday
    expect(xSummerNight).toBeGreaterThan(xSummerDay);

    summerDay.destroy();
    winterUnpaved.destroy();
    winterPaved.destroy();
    autumnFood.destroy();
    summerNight.destroy();
  });

  it('suppresses cart dirt dust in Winter and intensifies dry Summer dust over damp Spring mud (#550)', () => {
    const buildings = [
      makeBuildingObj(100, 100, 0, BuildingType.TOWN_CENTER),
      makeBuildingObj(500, 100, 0, BuildingType.FARM),
    ];

    const winterEnv = makeMockContext({ buildings, currentSeason: Season.WINTER, hour: 12, roadMultiplier: 1.0 });
    const winterSys = new LogisticsCartSystem(winterEnv.ctx);
    winterSys.step(CART_DUST_INTERVAL_MS * 2, CART_DUST_INTERVAL_MS * 2);
    expect(winterSys.getActiveDustPuffCount()).toBe(0);
    expect(winterSys.getDustPoolSize()).toBe(0);

    const summerEnv = makeMockContext({ buildings, currentSeason: Season.SUMMER, hour: 12, roadMultiplier: 1.0 });
    const summerSys = new LogisticsCartSystem(summerEnv.ctx);
    summerSys.step(220, 220);
    expect(summerSys.getActiveDustPuffCount()).toBe(1);

    const springEnv = makeMockContext({ buildings, currentSeason: Season.SPRING, hour: 12, roadMultiplier: 1.0 });
    const springSys = new LogisticsCartSystem(springEnv.ctx);
    // At 220ms damp Spring has not emitted yet, while dry Summer already emitted a puff
    springSys.step(220, 220);
    expect(springSys.getActiveDustPuffCount()).toBe(0);
    springSys.step(200, 420);
    expect(springSys.getActiveDustPuffCount()).toBe(1);

    const summerDustBob = summerEnv.bobs.find((b) => b.frame === CART_DUST_FRAME);
    const springDustBob = springEnv.bobs.find((b) => b.frame === CART_DUST_FRAME);
    expect(summerDustBob).toBeDefined();
    expect(springDustBob).toBeDefined();
    expect(summerDustBob!.alpha).toBeGreaterThan(springDustBob!.alpha);

    winterSys.destroy();
    summerSys.destroy();
    springSys.destroy();
  });

  it('tracks live escort state on cart snapshots, clears it when escorts depart, and renders near-LOD escort auras (#659)', () => {
    const farm = makeBuildingObj(100, 200, 0, BuildingType.FARM);
    const tc = makeBuildingObj(460, 200, 0, BuildingType.TOWN_CENTER);
    const escort = {
      active: true,
      x: 100,
      y: 200,
      unitType: 'Legion',
      getData: (key: string) => (key === 'owner' ? 0 : key === 'hp' ? 100 : key === 'unitType' ? 'Legion' : undefined),
    };
    const units = [escort];
    const overlayLog = {
      clears: 0,
      fillEllipses: 0,
      strokeEllipses: 0,
      lineColors: [] as number[],
      destroyed: false,
    };
    const mockOverlay = {
      setDepth: vi.fn(() => mockOverlay),
      clear: vi.fn(() => {
        overlayLog.clears++;
        return mockOverlay;
      }),
      fillStyle: vi.fn(() => mockOverlay),
      fillEllipse: vi.fn(() => {
        overlayLog.fillEllipses++;
        return mockOverlay;
      }),
      lineStyle: vi.fn((_w: number, color: number) => {
        overlayLog.lineColors.push(color);
        return mockOverlay;
      }),
      strokeEllipse: vi.fn(() => {
        overlayLog.strokeEllipses++;
        return mockOverlay;
      }),
      destroy: vi.fn(() => {
        overlayLog.destroyed = true;
      }),
    };

    const env = makeMockContext({ buildings: [farm, tc], units });
    (env.ctx.scene.add as unknown as { graphics: ReturnType<typeof vi.fn> }).graphics = vi.fn(() => mockOverlay);

    const sys = new LogisticsCartSystem(env.ctx);
    sys.syncRoutes(0);
    const initialSnap = sys.getActiveCartSnapshots()[0];
    expect(initialSnap.escorted).toBe(false);

    // Move escort right next to the active cart and run raid scan step
    escort.x = initialSnap.x;
    escort.y = initialSnap.y;
    sys.step(100, 500);
    // Next frame renders the escort aura discovered during the scan
    sys.step(100, 600);

    const escortedSnap = sys.getActiveCartSnapshots()[0];
    expect(escortedSnap.escorted).toBe(true);
    expect(escortedSnap.escortCount).toBe(1);
    expect(overlayLog.fillEllipses).toBeGreaterThan(0);
    expect(overlayLog.strokeEllipses).toBeGreaterThan(0);
    expect(overlayLog.lineColors).toContain(0x38bdf8);

    // Remove escort and advance past next 400ms raid scan -> escorted clears
    units.length = 0;
    sys.step(100, 1100);
    const unescortedSnap = sys.getActiveCartSnapshots()[0];
    expect(unescortedSnap.escorted).toBe(false);
    expect(unescortedSnap.escortCount).toBe(0);

    sys.destroy();
    expect(overlayLog.destroyed).toBe(true);
  });

  it('records ambush sites when a convoy is raided, renders fading markers, and clears on recovery or restoreState (#659)', () => {
    const farm = makeBuildingObj(100, 200, 0, BuildingType.FARM);
    const tc = makeBuildingObj(460, 200, 0, BuildingType.TOWN_CENTER);
    const raider = {
      active: true,
      x: 100,
      y: 200,
      unitType: 'Cavalry',
      getData: (key: string) => (key === 'owner' ? 1 : key === 'hp' ? 100 : key === 'unitType' ? 'Cavalry' : undefined),
    };
    const overlayLog = {
      strokeEllipses: 0,
      lineColors: [] as number[],
    };
    const mockOverlay = {
      setDepth: vi.fn(() => mockOverlay),
      clear: vi.fn(() => mockOverlay),
      fillStyle: vi.fn(() => mockOverlay),
      fillEllipse: vi.fn(() => mockOverlay),
      lineStyle: vi.fn((_w: number, color: number) => {
        overlayLog.lineColors.push(color);
        return mockOverlay;
      }),
      strokeEllipse: vi.fn(() => {
        overlayLog.strokeEllipses++;
        return mockOverlay;
      }),
      destroy: vi.fn(),
    };

    const env = makeMockContext({ buildings: [farm, tc], units: [raider] });
    (env.ctx.scene.add as unknown as { graphics: ReturnType<typeof vi.fn> }).graphics = vi.fn(() => mockOverlay);

    const sys = new LogisticsCartSystem(env.ctx);
    sys.syncRoutes(0);
    const cartBefore = sys.getActiveCartSnapshots()[0];
    raider.x = cartBefore.x;
    raider.y = cartBefore.y;

    // Trigger raid at t=500ms
    sys.step(100, 500);
    const sites = sys.getActiveAmbushSites(500);
    expect(sites).toHaveLength(1);
    expect(sites[0].routeId).toBe(cartBefore.routeId);
    expect(sites[0].owner).toBe(0);
    expect(sites[0].remainingMs).toBe(ROUTE_DISRUPTION_MS);

    // Subsequent step renders the ambush marker on tacticalOverlay
    sys.step(100, 600);
    expect(overlayLog.strokeEllipses).toBeGreaterThan(0);
    expect(overlayLog.lineColors).toContain(0xf97316);

    // Move raider away; after disruption window expires, ambush site clears automatically
    raider.x = 5000;
    sys.step(100, 500 + ROUTE_DISRUPTION_MS + 100);
    expect(sys.getActiveAmbushSites(500 + ROUTE_DISRUPTION_MS + 100)).toHaveLength(0);

    // Re-trigger raid and verify restoreState clears stale ambush markers
    raider.x = sys.getActiveCartSnapshots()[0]?.x ?? cartBefore.x;
    raider.y = sys.getActiveCartSnapshots()[0]?.y ?? cartBefore.y;
    sys.step(100, 500 + ROUTE_DISRUPTION_MS + 600);
    expect(sys.getActiveAmbushSites(500 + ROUTE_DISRUPTION_MS + 600).length).toBeGreaterThanOrEqual(1);
    sys.restoreState(undefined, 500 + ROUTE_DISRUPTION_MS + 700);
    expect(sys.getActiveAmbushSites(500 + ROUTE_DISRUPTION_MS + 700)).toHaveLength(0);

    sys.destroy();
  });

  it('skips tacticalOverlay.clear() on consecutive idle frames and clears immediately when cues disappear (#721)', () => {
    const farm = makeBuildingObj(100, 200, 0, BuildingType.FARM);
    const tc = makeBuildingObj(460, 200, 0, BuildingType.TOWN_CENTER);
    const escort = {
      active: true,
      x: 5000,
      y: 5000,
      unitType: 'Legion',
      getData: (key: string) => (key === 'owner' ? 0 : key === 'hp' ? 100 : key === 'unitType' ? 'Legion' : undefined),
    };
    const units = [escort];
    const mockOverlay = {
      setDepth: vi.fn(),
      clear: vi.fn(),
      fillStyle: vi.fn(),
      fillEllipse: vi.fn(),
      lineStyle: vi.fn(),
      strokeEllipse: vi.fn(),
      destroy: vi.fn(),
    };
    const env = makeMockContext({ buildings: [farm, tc], units });
    (env.ctx.scene.add as unknown as { graphics: ReturnType<typeof vi.fn> }).graphics = vi.fn(() => mockOverlay);

    const sys = new LogisticsCartSystem(env.ctx);
    sys.syncRoutes(0);

    // Consecutive idle frames with no escort aura and no ambush sites must not call clear()
    sys.step(16, 16);
    sys.step(16, 32);
    sys.step(16, 48);
    expect(mockOverlay.clear).toHaveBeenCalledTimes(0);

    // Move escort next to cart and trigger raid scan at t=500ms, then draw escort aura at t=516ms
    const snap = sys.getActiveCartSnapshots()[0];
    escort.x = snap.x;
    escort.y = snap.y;
    sys.step(16, 500);
    sys.step(16, 516);
    expect(mockOverlay.strokeEllipse).toHaveBeenCalled();
    expect(mockOverlay.clear).toHaveBeenCalledTimes(0);

    // Next active frame clears the previous aura before redrawing
    sys.step(16, 532);
    expect(mockOverlay.clear).toHaveBeenCalledTimes(1);

    // Remove escort and trigger scan at t=1000ms
    units.length = 0;
    sys.step(16, 1000);
    const clearsAfterScan = mockOverlay.clear.mock.calls.length;
    sys.step(16, 1016); // clears stale aura, draws nothing -> tacticalOverlayDirty becomes false
    expect(mockOverlay.clear).toHaveBeenCalledTimes(clearsAfterScan + 1);

    // Subsequent idle frames must NOT call clear() again
    sys.step(16, 1032);
    sys.step(16, 1048);
    expect(mockOverlay.clear).toHaveBeenCalledTimes(clearsAfterScan + 1);

    sys.destroy();
  });

  it('rejects horizontally off-screen carts before querying terrain.getHeightAt() (#721)', () => {
    const farm = makeBuildingObj(100, 200, 0, BuildingType.FARM);
    const tc = makeBuildingObj(460, 200, 0, BuildingType.TOWN_CENTER);
    const getHeightAt = vi.fn(() => 0.4);
    const env = makeMockContext({
      buildings: [farm, tc],
      viewRect: { x: 4000, y: -1000, width: 1200, height: 1200 },
    });
    const baseTerrain = env.ctx.systems.getTerrainSystem();
    (env.ctx.systems as unknown as { getTerrainSystem: () => unknown }).getTerrainSystem = () => ({
      ...baseTerrain,
      getHeightAt,
    });

    const sys = new LogisticsCartSystem(env.ctx);
    sys.syncRoutes(0);

    // Cart isoX is near -100..260, well outside worldView.x = 4000..5200 -> 0 getHeightAt calls
    sys.step(16, 16);
    sys.step(16, 32);
    expect(getHeightAt).toHaveBeenCalledTimes(0);

    // Pan camera over cart -> getHeightAt is now queried
    const camView = env.scene.cameras.main.worldView;
    camView.x = -500;
    camView.y = -500;
    sys.step(16, 48);
    expect(getHeightAt).toHaveBeenCalledTimes(1);

    sys.destroy();
  });

  it('caches static ambush site terrain elevation across frames (#721)', () => {
    const farm = makeBuildingObj(100, 200, 0, BuildingType.FARM);
    const tc = makeBuildingObj(460, 200, 0, BuildingType.TOWN_CENTER);
    const raider = {
      active: true,
      x: 100,
      y: 200,
      unitType: 'Cavalry',
      getData: (key: string) => (key === 'owner' ? 1 : key === 'hp' ? 100 : key === 'unitType' ? 'Cavalry' : undefined),
    };
    const getHeightAt = vi.fn(() => 0.3);
    const mockOverlay = {
      setDepth: vi.fn(),
      clear: vi.fn(),
      fillStyle: vi.fn(),
      fillEllipse: vi.fn(),
      lineStyle: vi.fn(),
      strokeEllipse: vi.fn(),
      destroy: vi.fn(),
    };
    const env = makeMockContext({ buildings: [farm, tc], units: [raider] });
    (env.ctx.scene.add as unknown as { graphics: ReturnType<typeof vi.fn> }).graphics = vi.fn(() => mockOverlay);
    const baseTerrain = env.ctx.systems.getTerrainSystem();
    (env.ctx.systems as unknown as { getTerrainSystem: () => unknown }).getTerrainSystem = () => ({
      ...baseTerrain,
      getHeightAt,
    });

    const sys = new LogisticsCartSystem(env.ctx);
    sys.syncRoutes(0);
    const cartBefore = sys.getActiveCartSnapshots()[0];
    raider.x = cartBefore.x;
    raider.y = cartBefore.y;

    // Trigger raid at t=500ms -> cart becomes disrupted and ambush site is created
    sys.step(16, 500);
    expect(sys.getActiveAmbushSites(500)).toHaveLength(1);

    // Reset spy; while disrupted, only the ambush site renders across 5 frames
    getHeightAt.mockClear();
    for (let f = 1; f <= 5; f++) {
      sys.step(16, 500 + f * 16);
    }

    // Ambush site projection is cached after the first frame (1 call instead of 5)
    expect(getHeightAt).toHaveBeenCalledTimes(1);
    expect(mockOverlay.strokeEllipse).toHaveBeenCalledTimes(5);

    sys.destroy();
  });

  it('skips lateral road-probe queries near route endpoints where envelope < 0.05 (#721)', () => {
    const farm = makeBuildingObj(100, 200, 0, BuildingType.FARM);
    const tc = makeBuildingObj(460, 200, 0, BuildingType.TOWN_CENTER);
    const roadMultiplierFn = vi.fn(() => 1.0);
    const env = makeMockContext({ buildings: [farm, tc], roadMultiplierFn });

    const sys = new LogisticsCartSystem(env.ctx);
    sys.syncRoutes(0);

    // First route starts at deterministic progress = 0 (sin(0) = 0 < 0.05)
    // A tiny 1ms step keeps t < 0.01 -> only the 1 speed lookup in step() should run, not 3 extra lateral probes
    roadMultiplierFn.mockClear();
    sys.step(1, 1);
    expect(roadMultiplierFn).toHaveBeenCalledTimes(1);

    // Advance cart into mid-corridor (sin(pi * t) >= 0.05) -> 1 speed lookup + 3 lateral probes = 4 calls
    sys.step(1000, 1001);
    roadMultiplierFn.mockClear();
    sys.step(16, 1017);
    expect(roadMultiplierFn).toHaveBeenCalledTimes(4);

    sys.destroy();
  });

  it('reuses a shared frozen empty array in getActiveAmbushSites() when no ambush sites are active (#785)', () => {
    const env = makeMockContext({ buildings: [] });
    const sys = new LogisticsCartSystem(env.ctx);

    const first = sys.getActiveAmbushSites(1000);
    const second = sys.getActiveAmbushSites(2000);
    expect(first).toHaveLength(0);
    expect(first).toBe(second);
    expect(Object.isFrozen(first)).toBe(true);

    sys.destroy();
  });

  it('reuses a shared frozen empty array and pooled snapshot entries in getActiveCartSnapshots() (#802)', () => {
    const emptyEnv = makeMockContext({ buildings: [] });
    const emptySys = new LogisticsCartSystem(emptyEnv.ctx);

    const emptyFirst = emptySys.getActiveCartSnapshots();
    const emptySecond = emptySys.getActiveCartSnapshots();
    expect(emptyFirst).toHaveLength(0);
    expect(emptyFirst).toBe(emptySecond);
    expect(Object.isFrozen(emptyFirst)).toBe(true);
    emptySys.destroy();

    const farm = makeBuildingObj(100, 200, 0, BuildingType.FARM);
    const tc = makeBuildingObj(420, 200, 0, BuildingType.TOWN_CENTER);
    const env = makeMockContext({ buildings: [farm, tc] });
    const sys = new LogisticsCartSystem(env.ctx);
    sys.syncRoutes(0);
    sys.step(100, 100);

    const first = sys.getActiveCartSnapshots();
    expect(first).toHaveLength(1);
    const firstEntry = first[0];
    const firstX = firstEntry.x;

    sys.step(500, 600);
    const second = sys.getActiveCartSnapshots();
    expect(second).toBe(first);
    expect(second[0]).toBe(firstEntry);
    expect(second[0].x).not.toBe(firstX);

    sys.destroy();
  });

  it('reuses scratch containers and pooled entries in getActiveAmbushSites() and getDisruptedRouteIds() (#802)', () => {
    const farm = makeBuildingObj(100, 200, 0, BuildingType.FARM);
    const tc = makeBuildingObj(420, 200, 0, BuildingType.TOWN_CENTER);
    const env = makeMockContext({ buildings: [farm, tc] });
    const sys = new LogisticsCartSystem(env.ctx);
    sys.syncRoutes(0);

    const emptyDisrupted1 = sys.getDisruptedRouteIds(0);
    const emptyDisrupted2 = sys.getDisruptedRouteIds(100);
    expect(emptyDisrupted1.size).toBe(0);
    expect(emptyDisrupted1).toBe(emptyDisrupted2);

    // Place an enemy raider directly on the active cart to trigger a raid and ambush site
    sys.step(100, 100);
    const activeCart = sys.getActiveCartSnapshots()[0];
    env.units.push(makeUnitObj(activeCart.x, activeCart.y, 1, 'SWORDSMAN', 100));
    sys.step(16, 600);

    const sites1 = sys.getActiveAmbushSites(600);
    expect(sites1).toHaveLength(1);
    const siteEntry1 = sites1[0];
    const remaining1 = siteEntry1.remainingMs;

    const sites2 = sys.getActiveAmbushSites(700);
    expect(sites2).toBe(sites1);
    expect(sites2[0]).toBe(siteEntry1);
    expect(sites2[0].remainingMs).toBeLessThan(remaining1);

    const disrupted1 = sys.getDisruptedRouteIds(600);
    expect(disrupted1.size).toBe(1);
    const disrupted2 = sys.getDisruptedRouteIds(700);
    expect(disrupted2).toBe(disrupted1);
    expect(disrupted2.size).toBe(1);

    // Once disruption expires, getDisruptedRouteIds returns the shared empty set again
    const expired = sys.getDisruptedRouteIds(600 + ROUTE_DISRUPTION_MS + 100);
    expect(expired.size).toBe(0);
    expect(expired).toBe(emptyDisrupted1);

    sys.destroy();
  });

  it('detaches both UPDATE and SHUTDOWN scene listeners in destroy() (#802)', () => {
    const env = makeMockContext({ buildings: [] });
    const sys = new LogisticsCartSystem(env.ctx);

    sys.destroy();

    expect(env.eventsOff).toHaveBeenCalledWith('update', expect.any(Function), sys);
    expect(env.eventsOff).toHaveBeenCalledWith('shutdown', sys.destroy, sys);
  });

  it('guards prototype cargo keys, NaN step/clock/road/camera inputs, dead/NaN entities, and clock-rewind recovery', () => {
    expect(resolveCartFrame('toString' as unknown as Parameters<typeof resolveCartFrame>[0], false, false)).toBe('cart.food.near');
    expect(resolveCartFrame('constructor' as unknown as Parameters<typeof resolveCartFrame>[0], true, false)).toBe('cart.food.far');
    expect(resolveCartFrame('__proto__' as unknown as Parameters<typeof resolveCartFrame>[0], false, true)).toBe('cart.food.near.left');

    expect(computeTargetRoadLateralOffset(Number.NaN, 100, 0, 1, 0.5, () => 1.5)).toBe(0);
    expect(computeTargetRoadLateralOffset(100, 100, 0, 1, Number.NaN, () => 1.5)).toBe(0);

    const nanRaidOutcome = evaluateConvoyRaidOutcome(Number.NaN, 100, 0, [{ x: 100, y: 100, owner: 1 }]);
    expect(nanRaidOutcome.raided).toBe(false);
    expect(nanRaidOutcome.raiderCount).toBe(0);
    const corruptedUnitOutcome = evaluateConvoyRaidOutcome(100, 100, 0, [
      { x: Number.NaN, y: 100, owner: 1 },
      { x: 100, y: 100, owner: Number.NaN },
    ]);
    expect(corruptedUnitOutcome.raided).toBe(false);

    expect(
      deriveSupplyRoutes(
        [
          { x: 100, y: 100, owner: Number.NaN, type: BuildingType.FARM },
          { x: 300, y: 100, owner: 0, type: BuildingType.TOWN_CENTER },
        ],
        Number.NaN,
      ),
    ).toEqual([]);

    const farm = makeBuildingObj(100, 200, 0, BuildingType.FARM);
    const tc = makeBuildingObj(420, 200, 0, BuildingType.TOWN_CENTER);
    const deadHouse = {
      active: true,
      x: 200,
      y: 200,
      getData: (k: string) => (k === 'hp' ? 0 : k === 'owner' ? 0 : k === 'def' ? { type: BuildingType.MARKET } : undefined),
    };
    const nanOwnerBldg = makeBuildingObj(250, 200, Number.NaN, BuildingType.MARKET);
    const deadRaider = {
      active: true,
      x: 100,
      y: 200,
      getData: (k: string) => (k === 'owner' ? 1 : k === 'hp' ? 100 : k === '_dead' ? true : k === 'unitType' ? 'Cavalry' : undefined),
    };
    const nanRaider = {
      active: true,
      x: Number.NaN,
      y: 200,
      getData: (k: string) => (k === 'owner' ? 1 : k === 'hp' ? Number.NaN : k === 'unitType' ? 'Cavalry' : undefined),
    };

    const env = makeMockContext({
      buildings: [farm, tc, deadHouse, nanOwnerBldg],
      units: [deadRaider as unknown as ReturnType<typeof makeUnitObj>, nanRaider],
      roadMultiplier: Number.NaN,
    });
    env.scene.cameras.main.zoom = Number.NaN;
    env.scene.cameras.main.worldView.x = Number.NaN;

    const sys = new LogisticsCartSystem(env.ctx);
    sys.step(Number.NaN, Number.NaN);
    sys.step(100, 500);

    const snaps = sys.getActiveCartSnapshots();
    expect(snaps).toHaveLength(1);
    expect(Number.isFinite(snaps[0].x)).toBe(true);
    expect(Number.isFinite(snaps[0].y)).toBe(true);
    expect(Number.isFinite(snaps[0].progress)).toBe(true);
    expect(sys.getStats().totalRaids).toBe(0);

    expect(sys.getRouteSummaryNear(100, 200, 0, Number.NaN)).toEqual({ connected: 0, raided: 0, regional: 0 });
    expect(sys.getRouteSummaryNear(100, 200, Number.NaN, 96)).toEqual({ connected: 0, raided: 0, regional: 0 });

    // Trigger a live raid at t=100_000, then rewind clock to t=1_000 -> disruption & ambush site clear cleanly
    env.units.push(makeUnitObj(snaps[0].x, snaps[0].y, 1, 'Cavalry', 100));
    sys.step(16, 100_000);
    expect(sys.getDisruptedRouteIds(100_000).size).toBe(1);
    expect(sys.getActiveAmbushSites(100_000)).toHaveLength(1);

    env.units.length = 0;
    sys.step(16, 1_000);
    expect(sys.getDisruptedRouteIds(1_000).size).toBe(0);
    expect(sys.getActiveAmbushSites(1_000)).toHaveLength(0);

    sys.destroy();
  });
});
