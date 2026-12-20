/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Math: {
      Clamp: (v: number, min: number, max: number) => Math.min(max, Math.max(min, v)),
      RandomDataGenerator: class {
        private state: number;
        constructor(seeds: string[]) {
          let h = 2166136261;
          for (const s of seeds) {
            for (let i = 0; i < s.length; i++) {
              h ^= s.charCodeAt(i);
              h = Math.imul(h, 16777619);
            }
          }
          this.state = (h >>> 0) || 1;
        }
        frac(): number {
          this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
          return this.state / 0x100000000;
        }
      },
      Vector2: class {
        constructor(public x: number, public y: number) {}
      },
      Distance: {
        BetweenPointsSquared: (a: { x: number; y: number }, b: { x: number; y: number }) => {
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          return dx * dx + dy * dy;
        },
      },
    },
    Geom: {
      Circle: Object.assign(
        class {
          constructor(public x: number, public y: number, public radius: number) {}
        },
        { Contains: () => true },
      ),
    },
  },
}));

import { AnimalSpecies, Season, UnitState } from '../../types';
import { AnimalSystem } from './AnimalSystem';
import { isInsideUrbanDistrict } from '../runtime/WildlifeEcologyModel';

function createMockAnimalEnv(options?: {
  season?: Season;
  hour?: number;
  districts?: Array<{ centroid: { x: number; y: number }; radius: number }>;
  nearbyUnits?: any[];
  stressTestConfig?: unknown;
}) {
  let currentSeason = options?.season ?? Season.SPRING;
  let currentHour = options?.hour ?? 12;
  const visuals: any[] = [];

  const scene: any = {
    stressTestConfig: options?.stressTestConfig,
    worldLayer: { add: vi.fn() },
    uiCamera: { ignore: vi.fn() },
    time: {
      delayedCall: vi.fn((_ms: number, cb: () => void) => cb()),
    },
    add: {
      container: vi.fn(() => {
        const c: any = {
          x: 0,
          y: 0,
          depth: 0,
          alpha: 1,
          add: vi.fn(),
          setScale: vi.fn(() => c),
          setPosition: vi.fn((x: number, y: number) => {
            c.x = x;
            c.y = y;
            return c;
          }),
          setDepth: vi.fn((d: number) => {
            c.depth = d;
            return c;
          }),
          setAlpha: vi.fn((a: number) => {
            c.alpha = a;
            return c;
          }),
          setInteractive: vi.fn(() => c),
          setData: vi.fn(() => c),
          destroy: vi.fn(),
        };
        visuals.push(c);
        return c;
      }),
      graphics: vi.fn(() => {
        const g: any = {
          fillStyle: vi.fn(() => g),
          fillEllipse: vi.fn(() => g),
        };
        return g;
      }),
      existing: vi.fn(),
    },
  };

  const ctx: any = {
    scene,
    state: {
      getSnapshot: () => ({
        mapSeed: 42,
        currentSeason,
      }),
      addResources: vi.fn(),
    },
    entities: {
      getWorldVisuals: () => ({ add: vi.fn() }),
      getUnitSpatialHash: () => ({
        query: () => options?.nearbyUnits ?? [],
      }),
    },
    systems: {
      getTerrainSystem: () => ({ getHeightAt: () => 0 }),
      getDayNightSystem: () => ({ getState: () => ({ hour: currentHour }) }),
      getEmergentDistrictSystem: () => ({ getDistricts: () => options?.districts ?? [] }),
      getFeedbackSystem: () => ({
        showDamageNumber: vi.fn(),
        showHitSpark: vi.fn(),
        showFloatingText: vi.fn(),
        notifyAnimalDepleted: vi.fn(),
      }),
      getProceduralSound: () => ({ playDeath: vi.fn() }),
    },
  };

  return {
    ctx,
    scene,
    visuals,
    setSeason: (s: Season) => {
      currentSeason = s;
    },
    setHour: (h: number) => {
      currentHour = h;
    },
  };
}

describe('AnimalSystem Living City wildlife ecology (#562)', () => {
  it('expands wolf hunt radius at night and in Winter compared to Spring midday', () => {
    const env = createMockAnimalEnv({ season: Season.SPRING, hour: 12 });
    const system = new AnimalSystem(env.ctx);

    // Place wolf and deer 235px apart (> base 200px HUNT_RADIUS, < nocturnal 260px hunt range)
    const wolf = system.spawnAnimal(400, 400, AnimalSpecies.WOLF);
    const deer = system.spawnAnimal(635, 400, AnimalSpecies.DEER);

    // Spring midday: 235px is outside 200px hunt radius -> wolf stays idle
    const randSpy = vi.spyOn(Math, 'random').mockReturnValue(0.99);
    system.update(1000, 100);
    expect(wolf.state).toBe(UnitState.IDLE);

    // Switch to night (22:00): hunt range expands 1.30x (260px) -> wolf locks onto deer and chases
    env.setHour(22);
    system.update(1100, 100);
    expect(wolf.state).toBe(UnitState.CHASING);
    expect(wolf.x).toBeGreaterThan(400);

    // Keep deer alive & clean up
    expect(deer.hp).toBeGreaterThan(0);
    randSpy.mockRestore();
    system.destroy();
  });

  it('avoids respawning wildlife inside urban districts and steers wandering prey outward', () => {
    const districts = [
      { centroid: { x: 1024, y: 1024 }, radius: 420 },
    ];
    const env = createMockAnimalEnv({ season: Season.SPRING, hour: 12, districts });
    const system = new AnimalSystem(env.ctx);

    // Trigger periodic respawn (30s) when all species are depleted (0 < RESPAWN_THRESHOLD)
    system.update(30_000, 30_000);
    const respawned = system.getAnimals();
    expect(respawned.length).toBeGreaterThanOrEqual(4);
    for (const animal of respawned) {
      expect(isInsideUrbanDistrict(animal.x, animal.y, districts)).toBe(false);
    }

    // Spawn a deer inside the urban district buffer and trigger wandering -> destination steers outward (+X)
    const urbanDeer = system.spawnAnimal(1200, 1024, AnimalSpecies.DEER);
    const randSpy = vi.spyOn(Math, 'random').mockReturnValue(0.0001);
    for (let i = 0; i < 6; i++) {
      system.update(31_000 + i * 100, 100);
    }
    expect(urbanDeer.state).toBe(UnitState.WANDERING);
    expect(urbanDeer.wanderDest).toBeDefined();
    expect(urbanDeer.wanderDest!.x).toBeGreaterThan(1200);

    randSpy.mockRestore();
    system.destroy();
    expect(system.getAnimals()).toHaveLength(0);
  });

  it('alerts nearby herd members to flee from player units, skips updates under stressTestConfig, and destroys cleanly', () => {
    const playerUnit = {
      x: 420,
      y: 400,
      getData: (k: string) => (k === 'owner' ? 0 : k === 'hp' ? 100 : undefined),
    };
    const env = createMockAnimalEnv({ season: Season.SUMMER, hour: 13, nearbyUnits: [playerUnit] });
    const system = new AnimalSystem(env.ctx);

    const deer1 = system.spawnAnimal(450, 400, AnimalSpecies.DEER);
    const deer2 = system.spawnAnimal(530, 400, AnimalSpecies.DEER);
    expect(deer1.herdId).toBe(deer2.herdId);

    system.update(1000, 100);
    expect(deer1.state).toBe(UnitState.CHASING);
    expect(deer2.state).toBe(UnitState.CHASING);

    // Stress test config freezes updates completely
    env.scene.stressTestConfig = { enabled: true };
    const prevX = deer1.x;
    system.update(1100, 100);
    expect(deer1.x).toBe(prevX);

    // Destroy cleans up all visuals and empties animal list
    system.destroy();
    expect(system.getAnimals()).toHaveLength(0);
    for (const v of env.visuals) {
      expect(v.destroy).toHaveBeenCalled();
    }
  });
});

describe('AnimalSystem combat state recovery', () => {
  it('returns a wolf to idle after its prey dies instead of freezing in ATTACKING', () => {
    const env = createMockAnimalEnv({ season: Season.SPRING, hour: 12 });
    const system = new AnimalSystem(env.ctx);
    const wolf = system.spawnAnimal(400, 400, AnimalSpecies.WOLF);
    const deer = system.spawnAnimal(450, 400, AnimalSpecies.DEER);
    const randSpy = vi.spyOn(Math, 'random').mockReturnValue(0.99);

    // Two bites (15 damage each, one per second) kill the 30 HP deer.
    system.update(1000, 100);
    expect(wolf.state).toBe(UnitState.ATTACKING);
    system.update(2000, 1000);
    expect(deer.hp).toBeLessThanOrEqual(0);

    // With no prey left the wolf must leave combat, not stay frozen forever.
    system.update(3000, 100);
    expect(wolf.state).toBe(UnitState.IDLE);
    expect(wolf.wanderDest).toBeUndefined();

    randSpy.mockRestore();
    system.destroy();
  });

  it('bites on the first attack tick even when a wander destination is set', () => {
    const env = createMockAnimalEnv({ season: Season.SPRING, hour: 12 });
    const system = new AnimalSystem(env.ctx);
    const wolf = system.spawnAnimal(400, 400, AnimalSpecies.WOLF);
    // A wander destination's world y must never be read as a cooldown timer.
    wolf.wanderDest = { x: 0, y: 1500 } as any;
    const takeDamage = vi.fn();
    const target = { x: 400, y: 400, takeDamage } as any;

    (system as any).attackUnitTarget(wolf, target, 16);

    expect(takeDamage).toHaveBeenCalledTimes(1);
    expect(takeDamage).toHaveBeenCalledWith(15);
    system.destroy();
  });
});

describe('AnimalSystem viewport culling, dirty visual sync, and teardown safety', () => {
  it('skips redundant terrain lookups and transform updates for stationary animals and culls off-screen visuals', () => {
    const getHeightAt = vi.fn(() => 0);
    const env = createMockAnimalEnv({ season: Season.SPRING, hour: 12 });
    env.ctx.systems.getTerrainSystem = () => ({ getHeightAt });
    env.scene.cameras = {
      main: {
        worldView: { x: -400, y: -300, width: 800, height: 600, right: 400, bottom: 300 },
      },
    };
    const origContainer = env.scene.add.container;
    env.scene.add.container = vi.fn(() => {
      const c = origContainer();
      c.visible = true;
      c.setVisible = vi.fn((v: boolean) => {
        c.visible = v;
        return c;
      });
      return c;
    });

    const system = new AnimalSystem(env.ctx);
    const randSpy = vi.spyOn(Math, 'random').mockReturnValue(0.99);

    // On-screen animal at (0, 0) -> iso (0, 0)
    const onScreen = system.spawnAnimal(0, 0, AnimalSpecies.DEER);
    // Far off-screen animal at (2000, 2000) -> iso (0, 2000)
    const offScreen = system.spawnAnimal(2000, 2000, AnimalSpecies.DEER);

    const onVisual = onScreen.visual as any;
    const offVisual = offScreen.visual as any;
    getHeightAt.mockClear();
    onVisual.setPosition.mockClear();
    offVisual.setPosition.mockClear();

    // Update while stationary: zero terrain lookups, zero setPosition calls, off-screen hidden
    system.update(1000, 16);
    expect(getHeightAt).not.toHaveBeenCalled();
    expect(onVisual.setPosition).not.toHaveBeenCalled();
    expect(offVisual.setPosition).not.toHaveBeenCalled();
    expect(onVisual.visible).toBe(true);
    expect(offVisual.visible).toBe(false);

    // Move off-screen animal while hidden, then pan camera over it -> syncs position on re-entry
    offScreen.x = 2020;
    system.update(1016, 16);
    expect(offVisual.setPosition).not.toHaveBeenCalled();

    env.scene.cameras.main.worldView = { x: -400, y: 1700, width: 800, height: 600, right: 400, bottom: 2300 };
    system.update(1032, 16);
    expect(offVisual.visible).toBe(true);
    expect(offVisual.setPosition).toHaveBeenCalledTimes(1);

    randSpy.mockRestore();
    system.destroy();
  });

  it('ignores pending death-fade callbacks after destroy() has run', () => {
    const pendingCallbacks: Array<() => void> = [];
    const notifyAnimalDepleted = vi.fn();
    const env = createMockAnimalEnv({ season: Season.SPRING, hour: 12 });
    env.scene.time.delayedCall = vi.fn((_ms: number, cb: () => void) => {
      pendingCallbacks.push(cb);
    });
    env.ctx.systems.getFeedbackSystem = () => ({
      showDamageNumber: vi.fn(),
      showHitSpark: vi.fn(),
      showFloatingText: vi.fn(),
      notifyAnimalDepleted,
    });

    const system = new AnimalSystem(env.ctx);
    const deer = system.spawnAnimal(100, 100, AnimalSpecies.DEER);
    system.takeDamage(deer, 999);
    expect(pendingCallbacks).toHaveLength(1);

    // Destroy system before the fade timer fires
    system.destroy();
    pendingCallbacks[0]();
    expect(notifyAnimalDepleted).not.toHaveBeenCalled();
  });

  it('pools wanderDest Vector2 instances across wander/arrival cycles while keeping wanderDest undefined when idle (#787)', () => {
    const env = createMockAnimalEnv({ season: Season.SPRING, hour: 12 });
    const system = new AnimalSystem(env.ctx);
    const deer = system.spawnAnimal(400, 400, AnimalSpecies.DEER);

    // Trigger wandering -> allocates first Vector2
    const randSpy = vi.spyOn(Math, 'random').mockReturnValue(0.0001);
    system.update(1000, 16);
    expect(deer.state).toBe(UnitState.WANDERING);
    const firstDest = deer.wanderDest;
    expect(firstDest).toBeDefined();

    // Arrive at destination -> clears wanderDest to undefined and returns Vector2 to pool
    deer.x = firstDest!.x;
    deer.y = firstDest!.y;
    system.update(1016, 16);
    expect(deer.state).toBe(UnitState.IDLE);
    expect(deer.wanderDest).toBeUndefined();

    // Trigger wandering again -> reuses the exact pooled Vector2 instance
    system.update(1032, 16);
    expect(deer.state).toBe(UnitState.WANDERING);
    expect(deer.wanderDest).toBe(firstDest);

    randSpy.mockRestore();
    system.destroy();
  });

  it('wires scene SHUTDOWN to idempotent destroy() and cancels pending death-fade timers (#787)', () => {
    const shutdownHandlers: Array<() => void> = [];
    const timerRemove = vi.fn();
    const env = createMockAnimalEnv({ season: Season.SPRING, hour: 12 });
    env.ctx.events = {
      once: vi.fn((event: string, fn: () => void, ctx?: unknown) => {
        if (event === 'shutdown') shutdownHandlers.push(() => fn.call(ctx));
      }),
      off: vi.fn(),
    };
    env.scene.time.delayedCall = vi.fn(() => ({ remove: timerRemove }));

    const system = new AnimalSystem(env.ctx);
    const deer = system.spawnAnimal(100, 100, AnimalSpecies.DEER);
    const visual = deer.visual as any;
    system.takeDamage(deer, 999);

    expect(shutdownHandlers).toHaveLength(1);
    shutdownHandlers[0]();
    expect(timerRemove).toHaveBeenCalledTimes(1);
    expect(visual.destroy).toHaveBeenCalledTimes(1);
    expect(env.ctx.events.off).toHaveBeenCalledWith('shutdown', system.destroy, system);

    // Calling destroy() a second time is a safe no-op
    system.destroy();
    expect(timerRemove).toHaveBeenCalledTimes(1);
    expect(visual.destroy).toHaveBeenCalledTimes(1);
  });

  it('hoists terrain and spatial-hash lookups to once per update() frame across multiple animals (#787)', () => {
    const env = createMockAnimalEnv({ season: Season.SPRING, hour: 12 });
    const getTerrainSystem = vi.fn(() => ({ getHeightAt: () => 0 }));
    const getUnitSpatialHash = vi.fn(() => ({ query: () => [] }));
    env.ctx.systems.getTerrainSystem = getTerrainSystem;
    env.ctx.entities.getUnitSpatialHash = getUnitSpatialHash;

    const system = new AnimalSystem(env.ctx);
    for (let i = 0; i < 5; i++) {
      system.spawnAnimal(200 + i * 20, 200, AnimalSpecies.DEER);
    }
    getTerrainSystem.mockClear();
    getUnitSpatialHash.mockClear();

    const randSpy = vi.spyOn(Math, 'random').mockReturnValue(0.99);
    system.update(1000, 16);
    expect(getTerrainSystem).toHaveBeenCalledTimes(1);
    expect(getUnitSpatialHash).toHaveBeenCalledTimes(1);

    randSpy.mockRestore();
    system.destroy();
  });

  it('ignores inactive pooled/destroyed units in findNearestUnit for both prey and predators (#868)', () => {
    const inactivePlayerUnit = {
      x: 110,
      y: 100,
      active: false,
      getData: (k: string) => (k === 'owner' ? 0 : k === 'hp' ? 100 : undefined),
      takeDamage: vi.fn(),
    };
    const env = createMockAnimalEnv({ season: Season.SPRING, hour: 12 });
    env.ctx.entities.getUnitSpatialHash = () => ({ query: () => [inactivePlayerUnit] });

    const system = new AnimalSystem(env.ctx);
    const deer = system.spawnAnimal(100, 100, AnimalSpecies.DEER);
    const boar = system.spawnAnimal(105, 100, AnimalSpecies.BOAR);

    const randSpy = vi.spyOn(Math, 'random').mockReturnValue(0.99);
    system.update(1000, 16);

    expect(deer.state).toBe(UnitState.IDLE);
    expect(boar.state).toBe(UnitState.IDLE);
    expect(inactivePlayerUnit.takeDamage).not.toHaveBeenCalled();

    // Activating the same unit restores normal threat/combat response
    inactivePlayerUnit.active = true;
    system.update(2000, 1050);
    expect(deer.state).toBe(UnitState.CHASING);
    expect(boar.state).toBe(UnitState.ATTACKING);
    expect(inactivePlayerUnit.takeDamage).toHaveBeenCalledTimes(1);

    randSpy.mockRestore();
    system.destroy();
  });

  it('guards takeDamage() after destroy() and immediately clears wanderDest on death (#868)', () => {
    const addResources = vi.fn();
    const playDeath = vi.fn();
    const delayedCall = vi.fn();
    const env = createMockAnimalEnv({ season: Season.SPRING, hour: 12 });
    env.ctx.state.addResources = addResources;
    env.ctx.systems.getProceduralSound = () => ({ playDeath });
    env.scene.time.delayedCall = delayedCall;

    const system = new AnimalSystem(env.ctx);
    const deer1 = system.spawnAnimal(300, 300, AnimalSpecies.DEER);
    const deer2 = system.spawnAnimal(500, 500, AnimalSpecies.DEER);

    // Give deer1 a wanderDest, then kill it — wanderDest should clear immediately before fade timer fires
    const randSpy = vi.spyOn(Math, 'random').mockReturnValue(0.0001);
    system.update(1000, 16);
    expect(deer1.wanderDest).toBeDefined();

    system.takeDamage(deer1, 999);
    expect(deer1.wanderDest).toBeUndefined();
    expect(addResources).toHaveBeenCalledTimes(1);
    expect(playDeath).toHaveBeenCalledTimes(1);
    expect(delayedCall).toHaveBeenCalledTimes(1);

    // Destroy system, then attempt takeDamage on deer2 -> complete no-op
    system.destroy();
    system.takeDamage(deer2, 999);
    expect(addResources).toHaveBeenCalledTimes(1);
    expect(playDeath).toHaveBeenCalledTimes(1);
    expect(delayedCall).toHaveBeenCalledTimes(1);

    randSpy.mockRestore();
  });

  it('propagates herd flee alerts iteratively across a multi-hop chain without duplicates (#868)', () => {
    const activePlayer = {
      x: 100,
      y: 100,
      active: true,
      getData: (k: string) => (k === 'owner' ? 0 : k === 'hp' ? 100 : undefined),
    };
    const env = createMockAnimalEnv({ season: Season.SPRING, hour: 12 });
    env.ctx.entities.getUnitSpatialHash = () => ({
      query: (x: number, y: number, r: number) => {
        const dx = activePlayer.x - x;
        const dy = activePlayer.y - y;
        return dx * dx + dy * dy <= r * r ? [activePlayer] : [];
      },
    });

    const system = new AnimalSystem(env.ctx);
    // 4 deer spaced 150px apart: all join the same herd (HERD_JOIN_RADIUS = 200) and form a 3-hop flee chain
    const d0 = system.spawnAnimal(120, 100, AnimalSpecies.DEER);
    const d1 = system.spawnAnimal(270, 100, AnimalSpecies.DEER);
    const d2 = system.spawnAnimal(420, 100, AnimalSpecies.DEER);
    const d3 = system.spawnAnimal(570, 100, AnimalSpecies.DEER);
    expect(d0.herdId).toBe(d1.herdId);
    expect(d1.herdId).toBe(d2.herdId);
    expect(d2.herdId).toBe(d3.herdId);

    const randSpy = vi.spyOn(Math, 'random').mockReturnValue(0.99);
    system.update(1000, 16);

    for (const d of [d0, d1, d2, d3]) {
      expect(d.state).toBe(UnitState.CHASING);
      expect(d.wanderDest).toBeDefined();
      expect(d.wanderDest!.x).toBeGreaterThan(d.x);
    }

    randSpy.mockRestore();
    system.destroy();
  });

  it('keeps updateOffset in bounds after mid-batch synchronous removals and hoists feedback lookup on melee hit (#868)', () => {
    const showDamageNumber = vi.fn();
    const showHitSpark = vi.fn();
    const getFeedbackSystem = vi.fn(() => ({
      showDamageNumber,
      showHitSpark,
      showFloatingText: vi.fn(),
      notifyAnimalDepleted: vi.fn(),
    }));
    const env = createMockAnimalEnv({ season: Season.SPRING, hour: 12 });
    env.ctx.systems.getFeedbackSystem = getFeedbackSystem;
    // Execute death fade synchronously so the prey is spliced out mid-batch
    env.scene.time.delayedCall = vi.fn((_ms: number, cb: () => void) => {
      cb();
      return { remove: vi.fn() };
    });

    const system = new AnimalSystem(env.ctx);
    const wolf = system.spawnAnimal(100, 100, AnimalSpecies.WOLF);
    const rabbit = system.spawnAnimal(105, 100, AnimalSpecies.RABBIT);
    rabbit.hp = 1; // dies in one bite synchronously during update()
    getFeedbackSystem.mockClear();

    const randSpy = vi.spyOn(Math, 'random').mockReturnValue(0.99);
    system.update(1000, 16);

    // Rabbit was removed mid-batch; wolf remains; updateOffset must stay in bounds
    expect(system.getAnimals()).toEqual([wolf]);
    expect((system as unknown as { updateOffset: number }).updateOffset).toBe(0);
    expect(showDamageNumber).toHaveBeenCalledTimes(1);
    expect(showHitSpark).toHaveBeenCalledTimes(1);
    // 1 call for attackAnimalTarget melee hit + 1 call for killAnimal food floating text + 1 call for notifyAnimalDepleted
    expect(getFeedbackSystem).toHaveBeenCalledTimes(3);

    randSpy.mockRestore();
    system.destroy();
    expect((system as unknown as { updateOffset: number }).updateOffset).toBe(0);
    expect((system as unknown as { respawnTimer: number }).respawnTimer).toBe(0);
  });

  it('guards non-finite delta, damage, spawn/threat coords, and terrain heights, and skips terrain lookups for horizontally off-screen movers', () => {
    const getHeightAt = vi.fn(() => Number.NaN);
    const badThreat = {
      x: Number.NaN,
      y: 100,
      active: true,
      getData: (k: string) => (k === 'owner' ? 0 : k === 'hp' ? 100 : undefined),
    };
    const env = createMockAnimalEnv({ season: Season.SPRING, hour: 12, nearbyUnits: [badThreat] });
    env.ctx.systems.getTerrainSystem = () => ({ getHeightAt });
    env.scene.cameras = {
      main: {
        worldView: { x: -400, y: -300, width: 800, height: 600, right: 400, bottom: 300 },
      },
    };
    const origContainer = env.scene.add.container;
    env.scene.add.container = vi.fn(() => {
      const c = origContainer();
      c.visible = true;
      c.setVisible = vi.fn((v: boolean) => {
        c.visible = v;
        return c;
      });
      return c;
    });

    const system = new AnimalSystem(env.ctx);
    const randSpy = vi.spyOn(Math, 'random').mockReturnValue(0.99);

    // Non-finite spawn coordinates sanitize to 0 and NaN terrain height falls back to 0
    const deer = system.spawnAnimal(Number.NaN, Number.POSITIVE_INFINITY, AnimalSpecies.DEER);
    expect(deer.x).toBe(0);
    expect(deer.y).toBe(0);
    expect(Number.isFinite((deer.visual as any).x)).toBe(true);
    expect(Number.isFinite((deer.visual as any).y)).toBe(true);

    // Non-finite and non-positive damage must not corrupt hp or heal
    const initialHp = deer.hp;
    system.takeDamage(deer, Number.NaN);
    system.takeDamage(deer, -50);
    system.takeDamage(deer, 0);
    expect(deer.hp).toBe(initialHp);

    // Non-finite or non-positive delta must not corrupt respawnTimer or breedCooldown
    const initialBreed = deer.breedCooldown;
    system.update(1000, Number.NaN);
    system.update(1016, -16);
    system.update(1032, 0);
    expect(deer.breedCooldown).toBe(initialBreed);
    expect((system as unknown as { respawnTimer: number }).respawnTimer).toBe(0);

    // Threat with NaN coordinates is ignored safely
    system.update(1048, 16);
    expect(deer.state).toBe(UnitState.IDLE);

    // Horizontally off-screen moving animal skips terrainSystem.getHeightAt until re-entering view
    const farDeer = system.spawnAnimal(2000, 0, AnimalSpecies.DEER);
    getHeightAt.mockClear();
    farDeer.x = 2040;
    system.update(1064, 16);
    expect((farDeer.visual as any).visible).toBe(false);
    expect(getHeightAt).not.toHaveBeenCalled();

    // Panning camera over the animal triggers height lookup and reveals it cleanly
    env.scene.cameras.main.worldView = { x: 1600, y: 700, width: 800, height: 600, right: 2400, bottom: 1300 };
    system.update(1080, 16);
    expect(getHeightAt).toHaveBeenCalledTimes(1);
    expect((farDeer.visual as any).visible).toBe(true);

    randSpy.mockRestore();
    system.destroy();
  });

  it('guards prototype/unknown species, nullish takeDamage, NaN breedCooldown, and NaN animal coords', () => {
    const env = createMockAnimalEnv({ season: Season.SPRING, hour: 12 });
    const origContainer = env.scene.add.container;
    env.scene.add.container = vi.fn(() => {
      const c = origContainer();
      c.visible = true;
      c.setVisible = vi.fn((v: boolean) => {
        c.visible = v;
        return c;
      });
      return c;
    });

    const system = new AnimalSystem(env.ctx);
    const randSpy = vi.spyOn(Math, 'random').mockReturnValue(0.99);

    // Prototype/unknown species must fall back to a valid species instead of throwing
    const fallbackA = system.spawnAnimal(100, 100, 'toString' as unknown as AnimalSpecies);
    const fallbackB = system.spawnAnimal(110, 100, '__proto__' as unknown as AnimalSpecies);
    expect(Object.values(AnimalSpecies)).toContain(fallbackA.species);
    expect(Object.values(AnimalSpecies)).toContain(fallbackB.species);

    // Nullish takeDamage is a safe no-op
    expect(() => system.takeDamage(null as never, 25)).not.toThrow();

    // Corrupted NaN breedCooldown resets safely instead of triggering runaway breeding
    const deerA = system.spawnAnimal(200, 200, AnimalSpecies.DEER);
    const deerB = system.spawnAnimal(210, 200, AnimalSpecies.DEER);
    deerA.breedCooldown = Number.NaN;
    deerB.breedCooldown = 60_000;
    const countBefore = system.getAnimals().length;
    system.update(1000, 16);
    expect(system.getAnimals().length).toBe(countBefore);
    expect(Number.isFinite(deerA.breedCooldown)).toBe(true);
    expect(deerA.breedCooldown).toBeGreaterThan(0);

    // Corrupted NaN animal coordinates hide the visual without calling setPosition(NaN, NaN)
    const setPosSpy = (deerA.visual as any).setPosition as ReturnType<typeof vi.fn>;
    setPosSpy.mockClear();
    deerA.x = Number.NaN;
    system.update(1016, 16);
    expect(setPosSpy).not.toHaveBeenCalled();
    expect((deerA.visual as any).visible).toBe(false);

    randSpy.mockRestore();
    system.destroy();
  });
});
