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

import { BuildingType } from '../../types';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { CART_DELIVERY_BONUS, LogisticsCartSystem } from './LogisticsCartSystem';

function makeBuildingObj(x: number, y: number, owner: number, type: BuildingType) {
  return {
    x,
    y,
    active: true,
    getData: (key: string) => {
      if (key === 'owner') return owner;
      if (key === 'def') return { type };
      return undefined;
    },
  };
}

function makeUnitObj(x: number, y: number, owner: number, unitType: string, hp = 100) {
  return {
    x,
    y,
    active: true,
    getData: (key: string) => {
      if (key === 'owner') return owner;
      if (key === 'unitType') return unitType;
      if (key === 'hp') return hp;
      return undefined;
    },
  };
}

function createMockContext(opts: {
  buildings: ReturnType<typeof makeBuildingObj>[];
  units?: ReturnType<typeof makeUnitObj>[];
  townBellActive?: boolean;
}) {
  let bellActive = opts.townBellActive ?? false;
  const bobs: Array<{ x: number; y: number; alpha: number; frame: string; setFrame: (f: string) => void }> = [];
  const addResources = vi.fn();

  const blitter = {
    create: vi.fn((x: number, y: number, frame: string) => {
      const bob = {
        x,
        y,
        alpha: 1,
        frame,
        setFrame(f: string) {
          this.frame = f;
        },
      };
      bobs.push(bob);
      return bob;
    }),
    setDepth: vi.fn().mockReturnThis(),
    setTexture: vi.fn(),
    destroy: vi.fn(),
    texture: { get: vi.fn() },
  };

  const scene = {
    gameTime: 0,
    gameSpeed: 1,
    isPaused: false,
    cameras: {
      main: {
        zoom: 1,
        worldView: { x: -2000, y: -2000, width: 4000, height: 4000 },
      },
    },
    textures: {
      exists: vi.fn(() => true),
      createCanvas: vi.fn(),
    },
    add: {
      blitter: vi.fn(() => blitter),
      graphics: vi.fn(() => ({
        setDepth: vi.fn().mockReturnThis(),
        clear: vi.fn(),
        fillStyle: vi.fn(),
        fillEllipse: vi.fn(),
        lineStyle: vi.fn(),
        strokeEllipse: vi.fn(),
        destroy: vi.fn(),
      })),
    },
    worldLayer: { add: vi.fn() },
    events: { on: vi.fn(), off: vi.fn(), once: vi.fn() },
  } as unknown as MainScene;

  const ctx = {
    scene,
    entities: {
      getBuildings: () => ({ getChildren: () => opts.buildings }),
      getUnits: () => ({ getChildren: () => opts.units ?? [] }),
    },
    state: {
      getSnapshot: () => ({ currentSeason: undefined }),
      addResources,
    },
    systems: {
      getTerrainSystem: () => ({
        getHeightAt: () => 0,
        getRoadSpeedMultiplierAt: () => 1,
      }),
      getVillagerSystem: () => ({
        isTownBellActive: (owner = 0) => (owner === 0 ? bellActive : false),
      }),
      getFeedbackSystem: () => ({
        showFloatingResource: vi.fn(),
        showFloatingText: vi.fn(),
        reportPlayerUnderAttack: vi.fn(),
      }),
      getEnemyAI: () => ({ resources: { food: 50, wood: 50, gold: 50, stone: 50 } }),
    },
  } as unknown as GameContext<MainScene>;

  return {
    ctx,
    scene,
    addResources,
    setTownBellActive: (active: boolean) => {
      bellActive = active;
    },
  };
}

describe('LogisticsCartSystem Town Bell integration', () => {
  it('shelters unescorted carts in depot under Town Bell, protects them from raiders, and resumes on All Clear', () => {
    const buildings = [
      makeBuildingObj(100, 100, 0, BuildingType.TOWN_CENTER),
      makeBuildingObj(200, 100, 0, BuildingType.FARM),
    ];
    const enemyRaider = makeUnitObj(150, 100, 1, 'Cavalry', 100);
    const env = createMockContext({ buildings, units: [enemyRaider], townBellActive: true });
    const system = new LogisticsCartSystem(env.ctx);

    // Advance enough time that an unsheltered cart would have delivered and been raided
    env.scene.gameTime = 4000;
    system.step(4000, 4000);

    expect(system.getStats().shelteredCarts).toBe(1);
    expect(system.getStats().activeCarts).toBe(0);
    expect(system.getStats().totalRaids).toBe(0);
    expect(system.getStats().totalDeliveries).toBe(0);
    expect(system.getActiveCartSnapshots()).toHaveLength(0);
    expect(env.addResources).not.toHaveBeenCalled();

    // Move raider away and sound All Clear -> cart resumes rolling and completes delivery
    enemyRaider.x = 5000;
    env.setTownBellActive(false);
    env.scene.gameTime = 8000;
    system.step(4000, 8000);

    expect(system.getStats().shelteredCarts).toBe(0);
    expect(system.getStats().activeCarts).toBe(1);
    expect(system.getStats().totalDeliveries).toBe(1);
    expect(env.addResources).toHaveBeenCalledWith({ food: CART_DELIVERY_BONUS });

    system.destroy();
  });

  it('allows military-escorted convoys to keep rolling and delivering while Town Bell is active', () => {
    const buildings = [
      makeBuildingObj(100, 100, 0, BuildingType.TOWN_CENTER),
      makeBuildingObj(200, 100, 0, BuildingType.FARM),
    ];
    const escort = makeUnitObj(150, 100, 0, 'Pikesman', 100);
    const env = createMockContext({ buildings, units: [escort], townBellActive: true });
    const system = new LogisticsCartSystem(env.ctx);

    // First step syncs route and runs initial raid/escort scan detecting the nearby escort
    env.scene.gameTime = 100;
    system.step(100, 100);

    // Subsequent step sees escortCount > 0 and rolls through despite Town Bell
    env.scene.gameTime = 4100;
    system.step(4000, 4100);

    expect(system.getStats().shelteredCarts).toBe(0);
    expect(system.getStats().activeCarts).toBe(1);
    expect(system.getStats().totalDeliveries).toBe(1);
    expect(env.addResources).toHaveBeenCalledWith({ food: CART_DELIVERY_BONUS });

    system.destroy();
  });
});
