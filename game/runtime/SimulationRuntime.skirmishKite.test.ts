import { describe, expect, it, vi } from 'vitest';
import { GameResult, UnitState, UnitType } from '../../types';
import { SimulationRuntime } from './SimulationRuntime';
import { createSimulationServices } from './SimulationServices';
import type { GameContext } from './GameContext';

function makeUnit(
  unitType: UnitType,
  owner: number,
  x: number,
  y: number,
  state: UnitState,
  data: Record<string, unknown> = {},
) {
  const dataStore = new Map<string, unknown>([['owner', owner], ...Object.entries(data)]);
  const body = {
    enable: true,
    velocity: { x: 0, y: 0 },
    setVelocity(x: number, y: number) {
      body.velocity.x = x;
      body.velocity.y = y;
    },
  };
  return {
    unitType,
    active: true,
    x,
    y,
    state,
    body,
    getData: (key: string) => dataStore.get(key),
    setData: (key: string, value: unknown) => dataStore.set(key, value),
  };
}

function createRuntimeHarness(units: ReturnType<typeof makeUnit>[]) {
  const unitsGroup = {
    getLength: () => units.length,
    getChildren: () => units,
  };
  const spatialHash = {
    query: () => units,
    queryInto: <T,>(_x: number, _y: number, _radius: number, out: T[]) => {
      out.length = 0;
      out.push(...(units as unknown as T[]));
      return out;
    },
  };
  const context = {
    state: { getSnapshot: () => ({ gameResult: GameResult.PLAYING }) },
    entities: {
      units: unitsGroup,
      getUnits: () => unitsGroup,
      getUnitSpatialHash: () => spatialHash,
    },
    systems: {
      villagerSystem: { update: vi.fn() },
      animalSystem: { update: vi.fn() },
      liquidCombat: { precompute: vi.fn() },
      unitSystem: { update: vi.fn() },
      squadSystem: { syncPositions: vi.fn(), update: vi.fn() },
      getTerrainSystem: () => ({ getMovementModifier: () => 1 }),
      getResearchManager: () => ({ getSnapshot: () => ({ movementSpeedMult: 1 }) }),
    },
    events: {},
    scene: {},
  } as unknown as GameContext;

  return {
    runtime: new SimulationRuntime(),
    services: createSimulationServices(context),
  };
}

function runFrames(harness: ReturnType<typeof createRuntimeHarness>, frames: number) {
  for (let i = 0; i < frames; i++) {
    harness.runtime.update({
      services: harness.services,
      now: i * 16,
      dt: 16,
      profile: (_label, work) => work(),
    });
  }
}

describe('SimulationRuntime skirmish kiting', () => {
  it('keeps an attacking Archer retreating from nearby melee in Skirmish Mode', () => {
    const archer = makeUnit(UnitType.ARCHER, 0, 100, 100, UnitState.ATTACKING, {
      skirmishMode: true,
      holdGround: false,
    });
    const pikesman = makeUnit(UnitType.PIKESMAN, 1, 140, 100, UnitState.IDLE);
    const harness = createRuntimeHarness([archer, pikesman]);

    runFrames(harness, 2);

    expect(archer.body.velocity.x).toBeLessThan(-10);
    expect(archer.body.velocity.y).toBe(0);
  });

  it('does not kite when Skirmish Mode is off or Hold Position is set', () => {
    const archer = makeUnit(UnitType.ARCHER, 0, 100, 100, UnitState.ATTACKING, {
      skirmishMode: false,
      holdGround: false,
    });
    const holdingArcher = makeUnit(UnitType.ARCHER, 0, 300, 100, UnitState.ATTACKING, {
      skirmishMode: true,
      holdGround: true,
    });
    const pikesman = makeUnit(UnitType.PIKESMAN, 1, 140, 100, UnitState.IDLE);
    const otherPikesman = makeUnit(UnitType.PIKESMAN, 1, 340, 100, UnitState.IDLE);
    const harness = createRuntimeHarness([archer, holdingArcher, pikesman, otherPikesman]);

    runFrames(harness, 2);

    expect(archer.body.velocity).toEqual({ x: 0, y: 0 });
    expect(holdingArcher.body.velocity).toEqual({ x: 0, y: 0 });
  });
});
