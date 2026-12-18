import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
      },
    },
    Math: {
      Angle: {
        Between: (x1: number, y1: number, x2: number, y2: number) => Math.atan2(y2 - y1, x2 - x1),
      },
      Distance: {
        Between: (x1: number, y1: number, x2: number, y2: number) => Math.hypot(x2 - x1, y2 - y1),
      },
      Linear: (a: number, b: number, t: number) => a + (b - a) * t,
      Vector2: class Vector2 {
        public x: number;
        public y: number;
        constructor(x = 0, y = 0) {
          this.x = x;
          this.y = y;
        }
      },
    },
  },
}));

vi.mock('../MainScene', () => ({ MainScene: class {} }));

import { UnitStance, UnitState, UnitType } from '../../types';
import { UnitSystem } from './UnitSystem';
import type { GameContext } from '../runtime/GameContext';
import type { MainScene } from '../MainScene';

interface MockUnit {
  x: number;
  y: number;
  scene: object;
  state: UnitState;
  unitType: UnitType;
  target: unknown;
  path: unknown;
  pathStep: number;
  pathCreatedAt: number;
  flowTarget: { x: number; y: number } | null;
  body: {
    velocity: { x: number; y: number; length: () => number };
    setVelocity: (x: number, y: number) => void;
    reset: (x: number, y: number) => void;
  };
  getData: (key: string) => unknown;
  setData: (key: string, value: unknown) => void;
}

function makeUnit(
  owner: number,
  unitType: UnitType,
  x: number,
  y: number,
  state: UnitState = UnitState.CHASING,
  vx = 50,
  vy = 0,
): MockUnit {
  const data: Record<string, unknown> = {
    owner,
    unitType,
    hp: 100,
    maxHp: 100,
    stance: UnitStance.AGGRESSIVE,
    _lastScan: 0,
  };
  const velocity = {
    x: vx,
    y: vy,
    length: () => Math.hypot(velocity.x, velocity.y),
  };
  return {
    x,
    y,
    scene: {},
    state,
    unitType,
    target: null,
    path: null,
    pathStep: 0,
    pathCreatedAt: 0,
    flowTarget: null,
    body: {
      velocity,
      setVelocity: (nx: number, ny: number) => {
        velocity.x = nx;
        velocity.y = ny;
      },
      reset: vi.fn(),
    },
    getData: (key: string) => data[key],
    setData: (key: string, value: unknown) => {
      data[key] = value;
    },
  };
}

function createHarness(options: {
  units?: MockUnit[];
  queryInto?: (x: number, y: number, r: number, out: unknown[]) => unknown[];
  query?: (x: number, y: number, r: number) => unknown[];
  gameTime?: number;
  peacefulMode?: boolean;
}) {
  const getSnapshot = vi.fn(() => ({
    gameTime: options.gameTime ?? 50_000,
    peacefulMode: options.peacefulMode ?? false,
    debugMode: false,
    mapWidth: 3200,
    mapHeight: 3200,
  }));

  const pathGraphics = {
    setDepth: vi.fn().mockReturnThis(),
    clear: vi.fn(),
    destroy: vi.fn(),
  };
  const debugGraphics = {
    setDepth: vi.fn().mockReturnThis(),
    clear: vi.fn(),
    destroy: vi.fn(),
  };
  let gfxCall = 0;

  const eventsOnce = vi.fn();
  const eventsOff = vi.fn();
  const createdArrows: Array<{ setPosition: ReturnType<typeof vi.fn>; setVisible: ReturnType<typeof vi.fn>; setActive: ReturnType<typeof vi.fn>; setDepth: ReturnType<typeof vi.fn>; setRotation: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn>; x: number; y: number }> = [];
  const createdEmitters: Array<{ start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; setPosition: ReturnType<typeof vi.fn>; setVisible: ReturnType<typeof vi.fn>; setDepth: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> }> = [];

  const spatialHash: { query: ReturnType<typeof vi.fn>; queryInto?: ReturnType<typeof vi.fn> } = {
    query: vi.fn(options.query ?? (() => options.units ?? [])),
  };
  if (options.queryInto) {
    spatialHash.queryInto = vi.fn(options.queryInto);
  }

  const ctx = {
    state: { getSnapshot },
    entities: {
      getUnits: () => ({ getChildren: () => options.units ?? [] }),
      getBuildings: () => ({ getChildren: () => [] }),
      getUnitSpatialHash: () => spatialHash,
    },
    systems: {
      getSquadSystem: () => ({ applyFormation: vi.fn() }),
      getPathfinder: () => ({
        findPath: vi.fn(() => [{ x: 0, y: 0 }, { x: 100, y: 100 }]),
        generateFlowField: vi.fn(() => ({ getDirection: () => ({ x: 1, y: 0 }) })),
        processQueueBudgeted: vi.fn(),
      }),
      getTerrainSystem: () => ({ getHeightAt: () => 0 }),
      getProceduralSound: () => ({
        playBowRelease: vi.fn(),
        playAttackImpact: vi.fn(),
      }),
    },
    events: { emit: vi.fn(), on: vi.fn(), once: eventsOnce, off: eventsOff },
    scene: {
      game: { loop: { frame: 1 } },
      time: { now: 10_000 },
      add: {
        graphics: vi.fn(() => (gfxCall++ === 0 ? pathGraphics : debugGraphics)),
        circle: vi.fn(() => ({ setScale: vi.fn(), setDepth: vi.fn(), destroy: vi.fn() })),
        rectangle: vi.fn((x: number, y: number) => {
          const arrow = {
            x,
            y,
            setPosition: vi.fn(),
            setVisible: vi.fn(),
            setActive: vi.fn(),
            setDepth: vi.fn(),
            setRotation: vi.fn(),
            destroy: vi.fn(),
          };
          createdArrows.push(arrow);
          return arrow;
        }),
        particles: vi.fn(() => {
          const emitter = {
            start: vi.fn(),
            stop: vi.fn(),
            setPosition: vi.fn(),
            setVisible: vi.fn(),
            setDepth: vi.fn(),
            destroy: vi.fn(),
          };
          createdEmitters.push(emitter);
          return emitter;
        }),
      },
      tweens: { add: vi.fn(), killTweensOf: vi.fn() },
    },
  } as unknown as GameContext<MainScene>;

  const unitSystem = new UnitSystem(ctx);
  getSnapshot.mockClear();

  return {
    unitSystem,
    getSnapshot,
    spatialHash,
    pathGraphics,
    debugGraphics,
    eventsOnce,
    eventsOff,
    createdArrows,
    createdEmitters,
  };
}

describe('UnitSystem hot-path performance, pooling, and teardown guardrails', () => {
  it('prefers spatialHash.queryInto() in applySeparation() and scanForTargets(), reuses scratch arrays, and clears retained refs', () => {
    const u1 = makeUnit(0, UnitType.PIKESMAN, 100, 100, UnitState.CHASING, 40, 0);
    const u2 = makeUnit(0, UnitType.PIKESMAN, 108, 100, UnitState.CHASING, 40, 0);
    const enemy = makeUnit(1, UnitType.PIKESMAN, 140, 100, UnitState.IDLE, 0, 0);
    const capturedScratchRefs: unknown[][] = [];

    const { unitSystem, spatialHash } = createHarness({
      units: [u1, u2, enemy],
      queryInto: (_x, _y, _r, out) => {
        capturedScratchRefs.push(out);
        out.length = 0;
        out.push(u1, u2, enemy);
        return out;
      },
    });

    const internals = unitSystem as unknown as {
      applySeparation: () => void;
      scanForTargets: (unit: MockUnit, time: number) => void;
      separationQueryScratch: unknown[];
      scanQueryScratch: unknown[];
    };

    internals.applySeparation();
    expect(spatialHash.query).not.toHaveBeenCalled();
    expect(spatialHash.queryInto).toHaveBeenCalledTimes(2);
    expect(capturedScratchRefs[0]).toBe(internals.separationQueryScratch);
    expect(capturedScratchRefs[1]).toBe(internals.separationQueryScratch);
    expect(internals.separationQueryScratch).toHaveLength(0);

    internals.scanForTargets(u1, 10_000);
    expect(spatialHash.query).not.toHaveBeenCalled();
    expect(capturedScratchRefs[2]).toBe(internals.scanQueryScratch);
    expect(internals.scanQueryScratch).toHaveLength(0);
    expect(u1.target).toBe(enemy);
  });

  it('hoists state.getSnapshot() to a single call per batch in commandMove(), commandMoveFlowField(), and commandAttack()', () => {
    const units = Array.from({ length: 15 }, (_, i) =>
      makeUnit(0, UnitType.PIKESMAN, 100 + i * 10, 100, UnitState.IDLE, 0, 0),
    );
    const target = makeUnit(1, UnitType.PIKESMAN, 500, 500, UnitState.IDLE, 0, 0);
    const { unitSystem, getSnapshot } = createHarness({ units });

    unitSystem.commandMove(
      units.slice(0, 5) as unknown as Phaser.GameObjects.GameObject[],
      { x: 400, y: 400 } as Phaser.Math.Vector2,
    );
    expect(getSnapshot).toHaveBeenCalledTimes(1);

    getSnapshot.mockClear();
    (unitSystem as unknown as {
      commandMoveFlowField: (u: Phaser.GameObjects.GameObject[], t: Phaser.Math.Vector2) => void;
    }).commandMoveFlowField(
      units as unknown as Phaser.GameObjects.GameObject[],
      { x: 600, y: 600 } as Phaser.Math.Vector2,
    );
    expect(getSnapshot).toHaveBeenCalledTimes(1);

    getSnapshot.mockClear();
    unitSystem.commandAttack(
      units as unknown as Phaser.GameObjects.GameObject[],
      target as unknown as Phaser.GameObjects.GameObject,
    );
    expect(getSnapshot).toHaveBeenCalledTimes(1);
  });

  it('marks dropped overflow stress projectiles as finished before recycling so they never relaunch', () => {
    const { unitSystem } = createHarness({ gameTime: 1000 });
    const internals = unitSystem as unknown as {
      projectilePoolMax: number;
      activeStressProjectiles: Array<{ finished: boolean; started: boolean }>;
      scheduleProjectile: (
        origin: { x: number; y: number },
        target: { x: number; y: number; takeDamage: (amt: number) => void },
        dmg: number,
        delayMs?: number,
      ) => void;
      updateStressProjectiles: (time: number) => void;
    };
    internals.projectilePoolMax = 1; // cap = 2 active projectiles

    const takeDamage = vi.fn();
    internals.scheduleProjectile({ x: 0, y: 0 }, { x: 100, y: 100, takeDamage }, 10, 500);
    internals.scheduleProjectile({ x: 0, y: 0 }, { x: 100, y: 100, takeDamage }, 10, 500);
    // Third projectile exceeds projectilePoolMax * 2 (2), dropping the oldest unstarted projectile
    internals.scheduleProjectile({ x: 0, y: 0 }, { x: 100, y: 100, takeDamage }, 10, 500);

    expect(internals.activeStressProjectiles[0].finished).toBe(true);

    // Updating past startAt + duration should splice the dropped projectile without firing its damage
    internals.updateStressProjectiles(1600);
    internals.updateStressProjectiles(3000);
    expect(takeDamage).toHaveBeenCalledTimes(2);
    expect(internals.activeStressProjectiles).toHaveLength(0);
  });

  it('updates stress lunges in place without reallocating activeStressLunges', () => {
    const unit = makeUnit(0, UnitType.PIKESMAN, 100, 100);
    const target = makeUnit(1, UnitType.PIKESMAN, 120, 100);
    const visual = { x: 10, y: 20, scene: {}, setPosition: vi.fn() } as unknown as Phaser.GameObjects.GameObject;
    const { unitSystem } = createHarness({ units: [unit, target], gameTime: 5000 });
    const internals = unitSystem as unknown as {
      activeStressLunges: unknown[];
      startLunge: (v: Phaser.GameObjects.GameObject, u: MockUnit, t: MockUnit) => void;
      updateStressLunges: (time: number) => void;
    };
    const listRef = internals.activeStressLunges;

    internals.startLunge(visual, unit, target);
    internals.startLunge(visual, unit, target);

    expect(internals.activeStressLunges).toBe(listRef);
    expect(internals.activeStressLunges).toHaveLength(1);

    internals.updateStressLunges(5200);
    expect(internals.activeStressLunges).toHaveLength(0);
  });

  it('wires idempotent SHUTDOWN teardown and guards update() after destroy()', () => {
    const units = [makeUnit(0, UnitType.PIKESMAN, 100, 100)];
    const {
      unitSystem,
      getSnapshot,
      pathGraphics,
      debugGraphics,
      eventsOnce,
      eventsOff,
      createdArrows,
      createdEmitters,
    } = createHarness({ units, gameTime: 1000 });

    expect(eventsOnce).toHaveBeenCalledWith('shutdown', expect.any(Function));

    const internals = unitSystem as unknown as {
      scheduleProjectile: (
        origin: { x: number; y: number },
        target: { x: number; y: number; takeDamage: (amt: number) => void },
        dmg: number,
        delayMs?: number,
      ) => void;
      activeStressProjectiles: unknown[];
      arrowPool: unknown[];
      emitterPool: unknown[];
      _engageCaches: Map<number, Map<unknown, number>>;
    };
    internals.scheduleProjectile({ x: 0, y: 0 }, { x: 100, y: 100, takeDamage: vi.fn() }, 10, 100);

    const shutdownHandler = eventsOnce.mock.calls[0][1] as () => void;
    shutdownHandler();
    unitSystem.destroy(); // idempotent second call

    expect(eventsOff).toHaveBeenCalledTimes(1);
    expect(pathGraphics.destroy).toHaveBeenCalledTimes(1);
    expect(debugGraphics.destroy).toHaveBeenCalledTimes(1);
    expect(createdArrows[0].destroy).toHaveBeenCalledTimes(1);
    expect(createdEmitters[0].destroy).toHaveBeenCalledTimes(1);
    expect(internals.activeStressProjectiles).toHaveLength(0);
    expect(internals.arrowPool).toHaveLength(0);
    expect(internals.emitterPool).toHaveLength(0);
    expect(internals._engageCaches.size).toBe(0);

    getSnapshot.mockClear();
    unitSystem.update(2000, 16);
    expect(getSnapshot).not.toHaveBeenCalled();
  });
});
