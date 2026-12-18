/* eslint-disable @typescript-eslint/no-explicit-any */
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

import { BuildingType, MapMode, Season, UnitType } from '../../types';
import { AmbientPopulationSystem } from './AmbientPopulationSystem';

function makeBuilding(type: BuildingType, x: number, y: number, owner = 0, active = true) {
  const data = new Map<string, unknown>([
    ['hp', 200],
    ['def', { type }],
    ['owner', owner],
  ]);
  return {
    x,
    y,
    active,
    getData: (key: string) => data.get(key),
  };
}

function makeMilitaryUnit(x: number, y: number, owner: number) {
  const data = new Map<string, unknown>([
    ['hp', 100],
    ['owner', owner],
    ['unitType', UnitType.HOPLITE],
    ['_dead', false],
  ]);
  return {
    x,
    y,
    active: true,
    unitType: UnitType.HOPLITE,
    getData: (key: string) => data.get(key),
  };
}

function makeScene(buildings: any[], units: any[] = [], overrides: Record<string, unknown> = {}) {
  let updateHandler: ((time: number, delta: number) => void) | null = null;
  let updateCtx: unknown;
  let shutdownHandler: (() => void) | null = null;
  const offSpy = vi.fn((ev: string, fn: unknown) => {
    if (ev === 'update' && fn === updateHandler) updateHandler = null;
    if (ev === 'shutdown' && fn === shutdownHandler) shutdownHandler = null;
  });

  const sprites: any[] = [];
  const scene: any = {
    gameTime: 0,
    gameSpeed: 1,
    population: 40,
    maxPopulation: 50,
    happiness: 80,
    currentSeason: Season.SUMMER,
    mapMode: MapMode.FIXED,
    mapWidth: 2048,
    mapHeight: 2048,
    stressTestConfig: null,
    buildings: { getChildren: () => buildings },
    units: { getChildren: () => units },
    terrainSystem: {
      getHeightAt: () => 0.6,
      getWaterLevel: () => 0.3,
      getRoadTierAt: () => 0,
      getRoadSpeedMultiplierAt: () => 1.0,
    },
    cameras: {
      main: {
        worldView: {
          left: -2000,
          right: 4000,
          top: -2000,
          bottom: 4000,
          centerX: 400,
          centerY: 400,
        },
      },
    },
    textures: {
      exists: () => true,
      get: () => ({ getSourceImage: () => null }),
      addCanvas: vi.fn(),
      remove: vi.fn(),
    },
    add: {
      image: vi.fn(() => {
        const sprite: any = {
          x: 0,
          y: 0,
          visible: false,
          alpha: 1,
          setOrigin: vi.fn().mockReturnThis(),
          setVisible: vi.fn((v: boolean) => { sprite.visible = v; return sprite; }),
          setPosition: vi.fn((x: number, y: number) => { sprite.x = x; sprite.y = y; return sprite; }),
          setDepth: vi.fn().mockReturnThis(),
          setFrame: vi.fn().mockReturnThis(),
          setTint: vi.fn().mockReturnThis(),
          setFlipX: vi.fn().mockReturnThis(),
          setRotation: vi.fn().mockReturnThis(),
          setScale: vi.fn().mockReturnThis(),
          setTexture: vi.fn().mockReturnThis(),
          destroy: vi.fn(),
        };
        sprites.push(sprite);
        return sprite;
      }),
    },
    events: {
      on: vi.fn((ev: string, fn: any, ctx?: unknown) => {
        if (ev === 'update') {
          updateHandler = fn;
          updateCtx = ctx;
        }
      }),
      once: vi.fn((ev: string, fn: any) => {
        if (ev === 'shutdown') shutdownHandler = fn;
      }),
      off: offSpy,
    },
    getFactionColor: () => 0x3b82f6,
    ...overrides,
    tick(deltaMs: number) {
      scene.gameTime += deltaMs;
      updateHandler?.call(updateCtx, scene.gameTime, deltaMs);
    },
  };

  const system = new AmbientPopulationSystem(scene);
  return { scene, system, sprites, offSpy };
}

describe('AmbientPopulationSystem perf, spatial threats, and lifecycle (#823)', () => {
  it('detects hostile threats across spatial cell boundaries and ignores distant or friendly units', () => {
    // Anchor sits near x=295 (just left of the 300px spatial cell boundary)
    const buildings = [makeBuilding(BuildingType.TOWN_CENTER, 295, 295, 0)];
    // Distant hostile unit (far away) + nearby friendly unit (same owner) -> no panic
    const units: any[] = [
      makeMilitaryUnit(1600, 1600, 1),
      makeMilitaryUnit(305, 305, 0),
    ];
    const { scene, system } = makeScene(buildings, units);

    scene.tick(16);
    expect(system.getCitizenCount()).toBeGreaterThan(0);
    expect(system.getPanicStats(0).panickingCount).toBe(0);

    // Hostile raider enters at (310, 310) — across the 300px cell boundary from (295, 295)
    units.push(makeMilitaryUnit(310, 310, 1));
    scene.tick(450); // triggers 400ms threat scan
    expect(system.getPanicStats(0).panickingCount).toBeGreaterThan(0);

    // Hostile raider retreats well past ALL_CLEAR_RADIUS (300px) -> citizens calm down
    units[2].x = 1500;
    units[2].y = 1500;
    scene.tick(450);
    expect(system.getPanicStats(0).panickingCount).toBe(0);

    system.destroy();
  });

  it('skips inactive buildings in pooled 1Hz anchor refreshes and preserves citizen owner when buildings are demolished', () => {
    // 1. Only an inactive building -> 0 desired citizens
    const inactiveOnly = makeScene([makeBuilding(BuildingType.TOWN_CENTER, 400, 400, 0, false)]);
    inactiveOnly.scene.tick(16);
    expect(inactiveOnly.system.getDesiredCitizenCount()).toBe(0);
    inactiveOnly.system.destroy();

    // 2. Keep population ratio low so desiredCitizenCount stays constant after demolishing playerTc
    const playerTc = makeBuilding(BuildingType.TOWN_CENTER, 400, 400, 0, true);
    const playerMarket = makeBuilding(BuildingType.MARKET, 460, 420, 0, true);
    const enemyTc = makeBuilding(BuildingType.TOWN_CENTER, 1600, 1600, 1, true);
    const buildings = [playerTc, playerMarket, enemyTc];
    const { scene, system } = makeScene(buildings, [], { population: 10, maxPopulation: 100 });

    scene.tick(16);
    const initialPlayerCount = system.getPanicStats(0).activeCount;
    const initialEnemyCount = system.getPanicStats(1).activeCount;
    expect(initialPlayerCount).toBeGreaterThan(0);

    // Demolish playerTc (index 0), shifting enemyTc into a lower index while playerMarket remains
    buildings.splice(0, 1);
    scene.tick(1100); // triggers 1Hz anchor refresh
    for (let i = 0; i < 10; i++) {
      scene.tick(600);
    }
    expect(system.getPanicStats(0).activeCount).toBe(initialPlayerCount);
    expect(system.getPanicStats(1).activeCount).toBe(initialEnemyCount);

    system.destroy();
  });

  it('detaches UPDATE and SHUTDOWN listeners idempotently and ignores post-destroy ticks', () => {
    const buildings = [makeBuilding(BuildingType.TOWN_CENTER, 400, 400, 0)];
    const { scene, system, sprites, offSpy } = makeScene(buildings);

    scene.tick(16);
    expect(sprites.length).toBeGreaterThan(0);
    const firstSprite = sprites[0];

    system.destroy();
    expect(firstSprite.destroy).toHaveBeenCalledTimes(1);
    expect(offSpy).toHaveBeenCalledWith('update', expect.any(Function), system);
    expect(offSpy).toHaveBeenCalledWith('shutdown', system.destroy, system);
    expect(system.getCitizenCount()).toBe(0);
    expect(system.getDesiredCitizenCount()).toBe(0);

    // Second destroy call is a safe no-op
    system.destroy();
    expect(firstSprite.destroy).toHaveBeenCalledTimes(1);
  });
});
