import { describe, expect, it, vi } from 'vitest';

import { BuildingType, Season, UnitState, UnitType, type GameUnit } from '../../types';
import type { DistrictCombatModifiers, EmergentDistrict } from '../runtime/EmergentDistrictModel';
import {
  MAX_CIVIC_BUILDING_CUES,
  MAX_URBAN_TACTICAL_CUES,
  PAVED_ROAD_CUE_TIER,
  URBAN_TACTICAL_MIN_ZOOM,
} from '../runtime/UrbanWarfareVisualModel';
import type { MainScene } from '../MainScene';
import { UrbanWarfareOverlaySystem } from './UrbanWarfareOverlaySystem';

interface MockGraphics {
  clear: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  setDepth: ReturnType<typeof vi.fn>;
  fillStyle: ReturnType<typeof vi.fn>;
  fillEllipse: ReturnType<typeof vi.fn>;
  fillRect: ReturnType<typeof vi.fn>;
  lineStyle: ReturnType<typeof vi.fn>;
  strokeEllipse: ReturnType<typeof vi.fn>;
  beginPath: ReturnType<typeof vi.fn>;
  moveTo: ReturnType<typeof vi.fn>;
  lineTo: ReturnType<typeof vi.fn>;
  strokePath: ReturnType<typeof vi.fn>;
}

function makeMockGraphics(): MockGraphics {
  const g: MockGraphics = {
    clear: vi.fn(),
    destroy: vi.fn(),
    setDepth: vi.fn(),
    fillStyle: vi.fn(),
    fillEllipse: vi.fn(),
    fillRect: vi.fn(),
    lineStyle: vi.fn(),
    strokeEllipse: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    strokePath: vi.fn(),
  };
  g.setDepth.mockReturnValue(g);
  return g;
}

function makeUnit(overrides: Partial<{
  x: number;
  y: number;
  owner: number;
  unitType: UnitType;
  state: UnitState;
  isSelected: boolean;
  active: boolean;
  hp: number;
  vx: number;
  vy: number;
}> = {}): GameUnit {
  const owner = overrides.owner ?? 0;
  return {
    x: overrides.x ?? 100,
    y: overrides.y ?? 100,
    active: overrides.active ?? true,
    unitType: overrides.unitType ?? UnitType.LEGION,
    state: overrides.state ?? UnitState.IDLE,
    isSelected: overrides.isSelected ?? false,
    path: null,
    pathStep: 0,
    pathCreatedAt: 0,
    body: { velocity: { x: overrides.vx ?? 0, y: overrides.vy ?? 0 } },
    getData: (key: string) => {
      if (key === 'owner') return owner;
      if (key === 'hp') return overrides.hp;
      return undefined;
    },
  } as unknown as GameUnit;
}

function makeBuilding(overrides: Partial<{
  x: number;
  y: number;
  owner: number;
  type: BuildingType;
  active: boolean;
  constructionComplete: boolean;
  repairing: boolean;
  hp: number;
  maxHp: number;
  underAttack: boolean;
}> = {}) {
  const data: Record<string, unknown> = {
    owner: overrides.owner ?? 0,
    type: overrides.type ?? BuildingType.HOUSE,
    constructionComplete: overrides.constructionComplete ?? true,
    repairing: overrides.repairing ?? false,
    hp: overrides.hp ?? 200,
    maxHp: overrides.maxHp ?? 200,
    underAttack: overrides.underAttack ?? false,
  };
  return {
    x: overrides.x ?? 100,
    y: overrides.y ?? 100,
    active: overrides.active ?? true,
    getData: (key: string) => data[key],
  };
}

function createHarness(options: {
  units: GameUnit[];
  buildings?: ReturnType<typeof makeBuilding>[];
  districtMods?: (x: number, y: number, owner: number) => DistrictCombatModifiers;
  districtAt?: (x: number, y: number) => Partial<EmergentDistrict> | null;
  roadTierAt?: (x: number, y: number) => number;
  getHeightAt?: (x: number, y: number) => number;
  townBellActive?: boolean;
  craftedGoodsActive?: boolean;
  zoom?: number;
  worldView?: { left: number; right: number; top: number; bottom: number };
  season?: Season;
  peacefulStress?: boolean;
}) {
  let graphics: MockGraphics | undefined;
  const scene = {
    currentSeason: options.season ?? Season.SUMMER,
    stressTestConfig: options.peacefulStress ? { peaceful: true } : undefined,
    add: {
      graphics: vi.fn(() => {
        graphics = makeMockGraphics();
        return graphics;
      }),
    },
    cameras: {
      main: {
        zoom: options.zoom ?? 1.0,
        worldView: options.worldView ?? { left: -2000, right: 2000, top: -2000, bottom: 2000 },
      },
    },
    units: {
      getChildren: () => options.units,
    },
    ...(options.buildings
      ? {
        buildings: {
          getChildren: () => options.buildings,
        },
      }
      : {}),
    terrainSystem: {
      getHeightAt: options.getHeightAt ?? (() => 0),
      getRoadTierAt: options.roadTierAt ?? (() => 0),
    },
    emergentDistrictSystem: {
      getCombatModifiersAt: options.districtMods ?? (() => ({
        defenseBonus: 0,
        districtId: null,
        districtName: null,
        archetype: null,
        label: null,
      })),
      getDistrictAt: options.districtAt ?? (() => null),
    },
    villagerSystem: {
      isTownBellActive: (owner = 0) => owner === 0 && Boolean(options.townBellActive),
    },
    logisticsCartSystem: {
      getProductionChains: () => ({
        chains: options.craftedGoodsActive
          ? [{ id: 'crafted_goods', status: 'active' }]
          : [],
      }),
    },
  } as unknown as MainScene;

  const system = new UrbanWarfareOverlaySystem(scene);
  return {
    system,
    scene,
    getGraphics: () => graphics,
  };
}

describe('UrbanWarfareOverlaySystem', () => {
  it('renders Military Quarter bastion auras with cardinal ticks and ignores enemies/villagers', () => {
    const playerDefender = makeUnit({ x: 100, y: 100, owner: 0, unitType: UnitType.HOPLITE, state: UnitState.ATTACKING });
    const enemyAttacker = makeUnit({ x: 120, y: 100, owner: 1, unitType: UnitType.HOPLITE, state: UnitState.ATTACKING });
    const villager = makeUnit({ x: 110, y: 110, owner: 0, unitType: UnitType.VILLAGER, state: UnitState.IDLE });

    const { system, getGraphics } = createHarness({
      units: [playerDefender, enemyAttacker, villager],
      districtMods: (_x, _y, owner) =>
        owner === 0
          ? {
            defenseBonus: 0.2,
            districtId: 'd_mil',
            districtName: 'Military Quarter',
            archetype: 'military',
            label: '+20% DEF',
          }
          : {
            defenseBonus: 0,
            districtId: null,
            districtName: null,
            archetype: null,
            label: null,
          },
    });

    system.update(1000);
    const g = getGraphics()!;

    expect(system.getLastCueCount()).toBe(1);
    expect(g.fillEllipse).toHaveBeenCalledTimes(1);
    expect(g.strokeEllipse).toHaveBeenCalledTimes(1);
    expect(g.strokePath).toHaveBeenCalledTimes(1);
  });

  it('renders paved-road march pace chevrons only for moving player combat units on paved roads', () => {
    const marchingOnPaved = makeUnit({
      x: 200,
      y: 200,
      owner: 0,
      unitType: UnitType.CAVALRY,
      state: UnitState.MOVING_TO_RALLY,
      vx: 80,
      vy: 40,
    });
    const idleOnPaved = makeUnit({
      x: 220,
      y: 200,
      owner: 0,
      unitType: UnitType.CAVALRY,
      state: UnitState.IDLE,
    });
    const marchingOnDirt = makeUnit({
      x: 400,
      y: 200,
      owner: 0,
      unitType: UnitType.CAVALRY,
      state: UnitState.MOVING_TO_RALLY,
      vx: 80,
      vy: 0,
    });

    const { system, getGraphics } = createHarness({
      units: [marchingOnPaved, idleOnPaved, marchingOnDirt],
      roadTierAt: (x) => (x < 300 ? PAVED_ROAD_CUE_TIER : 2),
      season: Season.WINTER,
    });

    system.update(2500);
    const g = getGraphics()!;

    expect(system.getLastCueCount()).toBe(1);
    expect(g.strokeEllipse).not.toHaveBeenCalled();
    expect(g.strokePath).toHaveBeenCalledTimes(1);
  });

  it('renders Town Bell civic alarm beacons only on active player Town Centers and Castles', () => {
    const playerTc = makeBuilding({ x: 100, y: 100, owner: 0, type: BuildingType.TOWN_CENTER });
    const playerCastle = makeBuilding({ x: 240, y: 120, owner: 0, type: BuildingType.CASTLE });
    const playerHouse = makeBuilding({ x: 160, y: 160, owner: 0, type: BuildingType.HOUSE });
    const enemyTc = makeBuilding({ x: 300, y: 100, owner: 1, type: BuildingType.TOWN_CENTER });

    const inactive = createHarness({
      units: [],
      buildings: [playerTc, playerCastle, playerHouse, enemyTc],
      townBellActive: false,
    });
    inactive.system.update(900);
    expect(inactive.system.getLastCivicCueCount()).toBe(0);
    expect(inactive.getGraphics()?.strokeEllipse).not.toHaveBeenCalled();

    const active = createHarness({
      units: [],
      buildings: [playerTc, playerCastle, playerHouse, enemyTc],
      townBellActive: true,
    });
    active.system.update(900);
    const g = active.getGraphics()!;
    expect(active.system.getLastCivicCueCount()).toBe(2);
    // 2 strongholds * (inner anchor ellipse + expanding wave ellipse)
    expect(g.strokeEllipse).toHaveBeenCalledTimes(4);
    expect(g.strokePath).toHaveBeenCalledTimes(2);
  });

  it('renders urban reconstruction rings and progress bars colored by live pace even with zero military units', () => {
    const acceleratedHouse = makeBuilding({
      x: 100,
      y: 100,
      owner: 0,
      type: BuildingType.HOUSE,
      repairing: true,
      hp: 100,
      maxHp: 200,
    });
    const slowedBarracks = makeBuilding({
      x: 350,
      y: 120,
      owner: 0,
      type: BuildingType.BARRACKS,
      repairing: true,
      hp: 80,
      maxHp: 400,
      underAttack: true,
    });
    const undamagedHouse = makeBuilding({
      x: 140,
      y: 140,
      owner: 0,
      type: BuildingType.HOUSE,
      repairing: true,
      hp: 200,
      maxHp: 200,
    });
    const enemyRepairing = makeBuilding({
      x: 180,
      y: 140,
      owner: 1,
      type: BuildingType.HOUSE,
      repairing: true,
      hp: 50,
      maxHp: 200,
    });
    const underConstruction = makeBuilding({
      x: 220,
      y: 140,
      owner: 0,
      type: BuildingType.HOUSE,
      constructionComplete: false,
      repairing: true,
      hp: 50,
      maxHp: 200,
    });

    const { system, getGraphics } = createHarness({
      units: [],
      buildings: [acceleratedHouse, slowedBarracks, undamagedHouse, enemyRepairing, underConstruction],
      roadTierAt: (x) => (x < 200 ? PAVED_ROAD_CUE_TIER : 0),
      districtAt: (x) =>
        x < 200
          ? { archetype: 'craftsmen', status: 'thriving', name: 'Craftsmen Quarter' }
          : null,
      craftedGoodsActive: true,
    });

    system.update(1200);
    const g = getGraphics()!;

    expect(system.getLastCueCount()).toBe(0);
    expect(system.getLastCivicCueCount()).toBe(2);
    // Accelerated house draws double ring (2) + slowed barracks draws single ring (1) = 3 ellipses
    expect(g.strokeEllipse).toHaveBeenCalledTimes(3);
    // Each repairing building draws track + progress fill = 4 fillRect calls
    expect(g.fillRect).toHaveBeenCalledTimes(4);
    // Verify emerald accelerated ring color and red slowed ring color were both used
    const lineColors = g.lineStyle.mock.calls.map((call) => call[1]);
    expect(lineColors).toContain(0x34d399);
    expect(lineColors).toContain(0xf87171);
  });

  it('respects camera zoom LOD, frustum culling, and peaceful stress mode bypass for both unit and civic cues', () => {
    const unit = makeUnit({ x: 100, y: 100, owner: 0, unitType: UnitType.LEGION });
    const tc = makeBuilding({ x: 100, y: 100, owner: 0, type: BuildingType.TOWN_CENTER, repairing: true, hp: 100, maxHp: 500 });
    const civicMods = (): DistrictCombatModifiers => ({
      defenseBonus: 0.15,
      districtId: 'd_civic',
      districtName: 'Civic Quarter',
      archetype: 'civic',
      label: '+15% DEF',
    });

    const zoomedOut = createHarness({
      units: [unit],
      buildings: [tc],
      townBellActive: true,
      zoom: URBAN_TACTICAL_MIN_ZOOM - 0.05,
      districtMods: civicMods,
    });
    zoomedOut.system.update(500);
    expect(zoomedOut.system.getLastCueCount()).toBe(0);
    expect(zoomedOut.system.getLastCivicCueCount()).toBe(0);
    expect(zoomedOut.getGraphics()?.strokeEllipse).not.toHaveBeenCalled();

    const offscreen = createHarness({
      units: [unit],
      buildings: [tc],
      townBellActive: true,
      zoom: 1.0,
      worldView: { left: 5000, right: 6000, top: 5000, bottom: 6000 },
      districtMods: civicMods,
    });
    offscreen.system.update(500);
    expect(offscreen.system.getLastCueCount()).toBe(0);
    expect(offscreen.system.getLastCivicCueCount()).toBe(0);
    expect(offscreen.getGraphics()?.strokeEllipse).not.toHaveBeenCalled();

    const peaceful = createHarness({
      units: [unit],
      buildings: [tc],
      townBellActive: true,
      peacefulStress: true,
      districtMods: civicMods,
    });
    peaceful.system.update(500);
    expect(peaceful.system.getLastCueCount()).toBe(0);
    expect(peaceful.system.getLastCivicCueCount()).toBe(0);
    expect(peaceful.getGraphics()).toBeUndefined();
  });

  it('caps rendered unit cues at MAX_URBAN_TACTICAL_CUES, civic cues at MAX_CIVIC_BUILDING_CUES, and cleans up on destroy', () => {
    const units: GameUnit[] = [];
    for (let i = 0; i < MAX_URBAN_TACTICAL_CUES + 30; i++) {
      units.push(
        makeUnit({
          x: 100 + (i % 10) * 12,
          y: 100 + Math.floor(i / 10) * 12,
          owner: 0,
          unitType: UnitType.PIKESMAN,
          isSelected: i >= MAX_URBAN_TACTICAL_CUES,
        }),
      );
    }

    const buildings = [];
    for (let i = 0; i < MAX_CIVIC_BUILDING_CUES + 12; i++) {
      buildings.push(
        makeBuilding({
          x: 100 + (i % 8) * 32,
          y: 100 + Math.floor(i / 8) * 32,
          owner: 0,
          type: BuildingType.HOUSE,
          repairing: true,
          hp: 100,
          maxHp: 200,
        }),
      );
    }

    const { system, getGraphics } = createHarness({
      units,
      buildings,
      districtMods: () => ({
        defenseBonus: 0.1,
        districtId: 'd_market',
        districtName: 'Market Quarter',
        archetype: 'market',
        label: '+10% DEF',
      }),
    });

    system.update(3000);
    const g = getGraphics()!;
    expect(system.getLastCueCount()).toBe(MAX_URBAN_TACTICAL_CUES);
    expect(system.getLastCivicCueCount()).toBe(MAX_CIVIC_BUILDING_CUES);
    expect(g.strokeEllipse).toHaveBeenCalledTimes(MAX_URBAN_TACTICAL_CUES + MAX_CIVIC_BUILDING_CUES);

    system.destroy();
    expect(g.destroy).toHaveBeenCalledTimes(1);
    expect(system.getLastCueCount()).toBe(0);
    expect(system.getLastCivicCueCount()).toBe(0);
  });
  it('filters units in a single pass per frame without repeating getData("owner") across Pass 0 and Pass 1 (#718)', () => {
    const ownerCalls = new Map<number, number>();
    const makeTrackedUnit = (id: number, owner: number, isSelected: boolean) => {
      const u = makeUnit({ x: 100 + id * 10, y: 100, owner, unitType: UnitType.LEGION, isSelected });
      u.getData = ((key: string) => {
        if (key === 'owner') {
          ownerCalls.set(id, (ownerCalls.get(id) ?? 0) + 1);
          return owner;
        }
        return undefined;
      }) as GameUnit['getData'];
      return u;
    };

    const priorityUnit = makeTrackedUnit(1, 0, true);
    const nonPriorityUnit = makeTrackedUnit(2, 0, false);
    const enemyUnit = makeTrackedUnit(3, 1, false);

    const { system } = createHarness({
      units: [nonPriorityUnit, enemyUnit, priorityUnit],
      districtMods: () => ({
        defenseBonus: 0.15,
        districtId: 'd_civic',
        districtName: 'Civic Quarter',
        archetype: 'civic',
        label: '+15% DEF',
      }),
    });

    system.update(1000);
    expect(system.getLastCueCount()).toBe(2);
    expect(ownerCalls.get(1)).toBe(1);
    expect(ownerCalls.get(2)).toBe(1);
    expect(ownerCalls.get(3)).toBe(1);
  });

  it('skips terrain.getHeightAt for horizontally off-screen units and caches static building projections across frames (#718)', () => {
    const getHeightAt = vi.fn(() => 0.4);
    const offscreenUnit = makeUnit({ x: 9000, y: 0, owner: 0, unitType: UnitType.LEGION, isSelected: true });
    const tc = makeBuilding({ x: 100, y: 100, owner: 0, type: BuildingType.TOWN_CENTER });

    const { system } = createHarness({
      units: [offscreenUnit],
      buildings: [tc],
      townBellActive: true,
      worldView: { left: -400, right: 400, top: -400, bottom: 400 },
      getHeightAt,
    });

    system.update(1000);
    system.update(1016);
    system.update(1032);

    // Off-screen unit never queried terrain height; static TC queried terrain height exactly once across 3 frames
    expect(system.getLastCueCount()).toBe(0);
    expect(system.getLastCivicCueCount()).toBe(1);
    expect(getHeightAt).toHaveBeenCalledTimes(1);
  });

  it('skips redundant g.clear() calls on consecutive empty frames while clearing immediately when cues disappear (#718)', () => {
    let bellOn = true;
    const tc = makeBuilding({ x: 100, y: 100, owner: 0, type: BuildingType.TOWN_CENTER });
    const { system, scene, getGraphics } = createHarness({
      units: [],
      buildings: [tc],
      townBellActive: true,
    });
    (scene as unknown as { villagerSystem: { isTownBellActive: () => boolean } }).villagerSystem.isTownBellActive = () => bellOn;

    // Frame 1: draws Town Bell beacon (no prior dirty frame to clear)
    system.update(1000);
    const g = getGraphics()!;
    expect(system.getLastCivicCueCount()).toBe(1);
    expect(g.clear).toHaveBeenCalledTimes(0);

    // Frame 2: bell turns off -> clears once
    bellOn = false;
    system.update(1016);
    expect(system.getLastCivicCueCount()).toBe(0);
    expect(g.clear).toHaveBeenCalledTimes(1);

    // Frames 3 & 4: still empty -> no redundant clear() calls
    system.update(1032);
    system.update(1048);
    expect(g.clear).toHaveBeenCalledTimes(1);
  });

  it('does not recreate graphics or draw when update() is called after destroy() (#718)', () => {
    const tc = makeBuilding({ x: 100, y: 100, owner: 0, type: BuildingType.TOWN_CENTER });
    const { system, scene } = createHarness({
      units: [],
      buildings: [tc],
      townBellActive: true,
    });

    system.update(1000);
    expect(scene.add.graphics).toHaveBeenCalledTimes(1);

    system.destroy();
    expect(() => system.update(1016)).not.toThrow();
    expect(scene.add.graphics).toHaveBeenCalledTimes(1);
    expect(system.getLastCivicCueCount()).toBe(0);
  });

  it('reuses road-tier sampler and reconstruction scratch context cleanly across multiple repairing buildings (#787)', () => {
    const acceleratedHouse = makeBuilding({
      x: 100,
      y: 100,
      owner: 0,
      type: BuildingType.HOUSE,
      repairing: true,
      hp: 80,
      maxHp: 200,
      underAttack: false,
    });
    const raidedHouse = makeBuilding({
      x: 300,
      y: 100,
      owner: 0,
      type: BuildingType.HOUSE,
      repairing: true,
      hp: 80,
      maxHp: 200,
      underAttack: true,
    });

    const { system, getGraphics } = createHarness({
      units: [],
      buildings: [acceleratedHouse, raidedHouse],
      craftedGoodsActive: true,
      roadTierAt: (x) => (x < 200 ? PAVED_ROAD_CUE_TIER : 0),
      districtAt: (x) => (x < 200 ? { archetype: 'craftsmen', status: 'thriving', name: 'Artisan Row' } : null),
    });

    system.update(1000);
    expect(system.getLastCivicCueCount()).toBe(2);
    const g = getGraphics()!;
    // Accelerated house draws double ring (2 strokeEllipse calls) while raided house draws single ring (1 strokeEllipse call)
    expect(g.strokeEllipse).toHaveBeenCalledTimes(3);
  });

  it('wires scene SHUTDOWN to idempotent destroy() (#787)', () => {
    const shutdownHandlers: Array<() => void> = [];
    const tc = makeBuilding({ x: 100, y: 100, owner: 0, type: BuildingType.TOWN_CENTER });
    const { scene } = createHarness({
      units: [],
      buildings: [tc],
      townBellActive: true,
    });
    const events = {
      once: vi.fn((event: string, fn: () => void, ctx?: unknown) => {
        if (event === 'shutdown') shutdownHandlers.push(() => fn.call(ctx));
      }),
      off: vi.fn(),
    };
    (scene as unknown as { events: typeof events }).events = events;

    const system = new UrbanWarfareOverlaySystem(scene);
    system.update(1000);
    expect(system.getLastCivicCueCount()).toBe(1);
    expect(shutdownHandlers).toHaveLength(1);

    // Trigger scene SHUTDOWN
    shutdownHandlers[0]();
    expect(events.off).toHaveBeenCalledWith('shutdown', system.destroy, system);
    expect(system.getLastCivicCueCount()).toBe(0);

    // Second destroy() is a safe idempotent no-op
    system.destroy();
    expect(events.off).toHaveBeenCalledTimes(1);
  });

  it('skips inactive, malformed, and dead combat units in Pass 0 while rendering live combat units (#872)', () => {
    const inactiveUnit = makeUnit({ x: 100, y: 100, owner: 0, active: false, isSelected: true });
    const deadUnit = makeUnit({ x: 120, y: 100, owner: 0, active: true, hp: 0, isSelected: true });
    const negativeHpUnit = makeUnit({ x: 140, y: 100, owner: 0, active: true, hp: -12 });
    const malformedUnit = { x: 160, y: 100, active: true, unitType: UnitType.LEGION } as unknown as GameUnit;
    const liveUnit = makeUnit({ x: 180, y: 100, owner: 0, active: true, hp: 45 });

    const { system } = createHarness({
      units: [inactiveUnit, deadUnit, negativeHpUnit, malformedUnit, liveUnit],
      districtMods: () => ({
        defenseBonus: 0.15,
        districtId: 'd_civic',
        districtName: 'Civic Quarter',
        archetype: 'civic',
        label: '+15% DEF',
      }),
    });

    system.update(1000);
    expect(system.getLastCueCount()).toBe(1);
  });

  it('pre-culls horizontally off-screen non-priority units in Pass 0 without querying terrain height (#872)', () => {
    const getHeightAt = vi.fn(() => 0.4);
    const offscreenNonPriority = makeUnit({ x: 6000, y: 0, owner: 0, isSelected: false });
    const onscreenNonPriority = makeUnit({ x: 100, y: 100, owner: 0, isSelected: false });

    const { system } = createHarness({
      units: [offscreenNonPriority, onscreenNonPriority],
      worldView: { left: -400, right: 400, top: -400, bottom: 400 },
      getHeightAt,
      districtMods: () => ({
        defenseBonus: 0.15,
        districtId: 'd_civic',
        districtName: 'Civic Quarter',
        archetype: 'civic',
        label: '+15% DEF',
      }),
    });

    system.update(1000);
    expect(system.getLastCueCount()).toBe(1);
    expect(getHeightAt).toHaveBeenCalledTimes(1);
    expect(getHeightAt).toHaveBeenCalledWith(100, 100);
  });

  it('registers overlay graphics with uiCamera.ignore, falls back to GameContext season, and clears scratch on destroy (#872)', () => {
    const uiIgnore = vi.fn();
    const movingUnit = makeUnit({
      x: 100,
      y: 100,
      owner: 0,
      state: UnitState.MOVING_TO_RALLY,
      vx: 60,
      vy: 0,
    });
    const repairingHouse = makeBuilding({
      x: 120,
      y: 100,
      owner: 0,
      type: BuildingType.HOUSE,
      repairing: true,
      hp: 80,
      maxHp: 200,
    });

    const { scene, getGraphics } = createHarness({
      units: [movingUnit],
      buildings: [repairingHouse],
      roadTierAt: () => PAVED_ROAD_CUE_TIER,
      districtAt: () => ({ archetype: 'craftsmen', status: 'thriving', name: 'Artisan Row' }),
    });
    // Remove scene.currentSeason to verify GameContext state snapshot fallback, and attach uiCamera.
    delete (scene as unknown as { currentSeason?: Season }).currentSeason;
    (scene as unknown as { uiCamera: { ignore: typeof uiIgnore } }).uiCamera = { ignore: uiIgnore };

    const winterContext = {
      scene,
      events: { once: vi.fn(), off: vi.fn() },
      state: { getSnapshot: () => ({ currentSeason: Season.WINTER }) },
      entities: {
        getUnits: () => (scene as unknown as { units: unknown }).units,
        getBuildings: () => (scene as unknown as { buildings: unknown }).buildings,
      },
      systems: {
        getTerrainSystem: () => (scene as unknown as { terrainSystem: unknown }).terrainSystem,
        getEmergentDistrictSystem: () => (scene as unknown as { emergentDistrictSystem: unknown }).emergentDistrictSystem,
        getVillagerSystem: () => (scene as unknown as { villagerSystem: unknown }).villagerSystem,
        getLogisticsCartSystem: () => (scene as unknown as { logisticsCartSystem: unknown }).logisticsCartSystem,
      },
    };

    const system = new UrbanWarfareOverlaySystem(winterContext as unknown as MainScene);
    system.update(1000);

    const g = getGraphics()!;
    expect(uiIgnore).toHaveBeenCalledTimes(1);
    expect(uiIgnore).toHaveBeenCalledWith(g);
    expect(system.getLastCueCount()).toBe(1);
    expect(system.getLastCivicCueCount()).toBe(1);

    system.destroy();
    const scratch = (system as unknown as {
      reconstructionContextScratch: {
        districtArchetype?: string;
        districtStatus?: string;
        districtName?: string;
        roadTier: number;
        craftedGoodsActive: boolean;
        isUnderAttack: boolean;
      };
    }).reconstructionContextScratch;
    expect(scratch.districtArchetype).toBeUndefined();
    expect(scratch.districtStatus).toBeUndefined();
    expect(scratch.districtName).toBeUndefined();
    expect(scratch.roadTier).toBe(0);
    expect(scratch.craftedGoodsActive).toBe(false);
    expect(scratch.isUnderAttack).toBe(false);
  });

  it('guards non-finite unit positions, velocities, terrain heights, camera zoom, and frame time without NaN draws', () => {
    const validUnit = makeUnit({
      x: 100,
      y: 100,
      owner: 0,
      unitType: UnitType.LEGION,
      state: UnitState.MOVING_TO_RALLY,
      vx: Number.NaN,
      vy: Number.POSITIVE_INFINITY,
    });
    const nanPosUnit = makeUnit({
      x: Number.NaN,
      y: 100,
      owner: 0,
      unitType: UnitType.LEGION,
      isSelected: true,
    });
    const nonPriorityNanUnit = makeUnit({
      x: 100,
      y: Number.POSITIVE_INFINITY,
      owner: 0,
      unitType: UnitType.PIKESMAN,
    });
    const tc = makeBuilding({
      x: 120,
      y: 120,
      owner: 0,
      type: BuildingType.TOWN_CENTER,
    });

    const { system, getGraphics } = createHarness({
      units: [validUnit, nanPosUnit, nonPriorityNanUnit],
      buildings: [tc],
      townBellActive: true,
      getHeightAt: () => Number.NaN,
      roadTierAt: () => PAVED_ROAD_CUE_TIER,
      districtMods: () => ({
        defenseBonus: 0.15,
        districtId: 'd_civic',
        districtName: 'Civic Quarter',
        archetype: 'civic',
        label: '+15% DEF',
      }),
    });

    system.update(Number.NaN);
    expect(system.getLastCueCount()).toBe(1);
    expect(system.getLastCivicCueCount()).toBe(1);

    const g = getGraphics()!;
    for (const call of g.strokeEllipse.mock.calls) {
      for (const arg of call) {
        expect(Number.isFinite(arg)).toBe(true);
      }
    }
    for (const call of g.lineStyle.mock.calls) {
      for (const arg of call) {
        expect(Number.isFinite(arg)).toBe(true);
      }
    }

    // Non-finite camera zoom skips rendering cleanly
    const nanZoom = createHarness({
      units: [validUnit],
      buildings: [tc],
      townBellActive: true,
      zoom: Number.NaN,
      districtMods: () => ({
        defenseBonus: 0.15,
        districtId: 'd_civic',
        districtName: 'Civic Quarter',
        archetype: 'civic',
        label: '+15% DEF',
      }),
    });
    nanZoom.system.update(1000);
    expect(nanZoom.system.getLastCueCount()).toBe(0);
    expect(nanZoom.system.getLastCivicCueCount()).toBe(0);
  });
});
