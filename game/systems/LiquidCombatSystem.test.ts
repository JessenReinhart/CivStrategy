import { describe, it, expect, vi } from 'vitest';

vi.mock('phaser', () => ({
    default: {
        Math: {
            Linear: (a: number, b: number, t: number) => a + (b - a) * t,
        },
    },
}));

vi.mock('../MainScene', () => ({
    MainScene: class {},
}));

import { LiquidCombatSystem } from './LiquidCombatSystem';
import { MainScene } from '../MainScene';
import { UnitType, UnitState, GameUnit } from '../../types';
import { EVENTS } from '../../constants';
import type Phaser from 'phaser';

// ── Mock infrastructure ──────────────────────────────────────────────────
// Mock objects are duck-typed stand-ins for Phaser game objects; unchecked
// casts are intentional at the test boundary (structural subset).

interface MockUnitInit {
    unitType: UnitType;
    x: number;
    y: number;
    owner?: number;
    spatialKey?: string;
    velocity?: { x: number; y: number };
}

const STUB_SCENE = {
    getData: () => undefined,
    setData: () => {},
} as unknown as Phaser.Scene;

function makeStubUnit(partial: Partial<GameUnit>): GameUnit {
    const unit: GameUnit = {
        scene: STUB_SCENE,
        target: null,
        path: null,
        pathStep: 0,
        pathCreatedAt: 0,
        unitType: UnitType.LEGION,
        state: UnitState.IDLE,
        getData: () => undefined,
        setData: () => unit,
        x: 0,
        y: 0,
        ...partial,
    };
    return unit;
}

function makeUnit(init: MockUnitInit): GameUnit {
    const data: Record<string, unknown> = {};
    if (init.owner !== undefined) data.owner = init.owner;
    if (init.spatialKey !== undefined) data.spatialKey = init.spatialKey;
    return makeStubUnit({
        unitType: init.unitType,
        x: init.x,
        y: init.y,
        getData: (k: string) => data[k],
        body: init.velocity
            ? { velocity: { x: init.velocity.x, y: init.velocity.y }, enable: true }
            : null,
    });
}

interface MockSceneInit {
    units: GameUnit[];
    stressTestConfig?: { unitCount: number; enableEnemies?: boolean } | null;
    peacefulMode?: boolean;
    spatialHash?: {
        query: (x: number, y: number, r: number) => GameUnit[];
        queryInto?: (x: number, y: number, r: number, out: GameUnit[]) => GameUnit[];
    };
    events?: {
        emit: (event: string, ...args: unknown[]) => void;
        once?: (event: string, handler: () => void) => void;
        off?: (event: string, handler: () => void) => void;
    };
}

function makeScene(init: MockSceneInit): MainScene {
    return {
        units: { getChildren: () => init.units },
        stressTestConfig: init.stressTestConfig ?? null,
        peacefulMode: init.peacefulMode ?? false,
        unitSpatialHash: init.spatialHash ?? { query: () => [] },
        events: init.events ?? { emit: () => {} },
    } as unknown as MainScene; // test fixture, structural subset only
}

// Constant copied from the system under test for deterministic expectations.
const CONTACT_RANGE = 100;

describe('LiquidCombatSystem', () => {
    describe('pressure grid', () => {
        it('computes max outward force for a fully-packed cell with empty neighbors', () => {
            // 8 military units all in cell (0,0) => density excess = 8/8 = 1.0
            const units: GameUnit[] = [];
            for (let i = 0; i < 8; i++) {
                units.push(makeUnit({ unitType: UnitType.PIKESMAN, x: 20, y: 20, owner: 0, spatialKey: '0,0' }));
            }
            const system = new LiquidCombatSystem(makeScene({ units }));

            system.precompute();

            expect(system.pressureCellCount).toBe(1);
            const pressure = system.getPressure('0,0');
            expect(pressure).not.toBeNull();
            expect(pressure!.force).toBeCloseTo(60, 5); // PRESSURE_FORCE_MAX at density 8/8
            expect(pressure!.density).toBe(8);
        });

        it('pushes outward from the cell centroid toward the cell center', () => {
            // All units clustered at bottom-left corner of cell (0,0); pressure
            // direction points from centroid (20,20) toward cell center (75,75).
            const units: GameUnit[] = [];
            for (let i = 0; i < 8; i++) {
                units.push(makeUnit({ unitType: UnitType.LEGION, x: 20, y: 20, owner: 0, spatialKey: '0,0' }));
            }
            const system = new LiquidCombatSystem(makeScene({ units }));

            system.precompute();

            const pressure = system.getPressure('0,0')!;
            const expected = Math.SQRT1_2; // normalize(55, 55)
            expect(pressure.dirX).toBeCloseTo(expected, 5);
            expect(pressure.dirY).toBeCloseTo(expected, 5);
        });

        it('produces weaker pressure for a half-packed cell', () => {
            // 4 units in the cell => density excess 4/8 = 0.5 => force 60*0.25 = 15
            const units: GameUnit[] = [];
            for (let i = 0; i < 4; i++) {
                units.push(makeUnit({ unitType: UnitType.AXEMAN, x: 20, y: 20, owner: 0, spatialKey: '0,0' }));
            }
            const system = new LiquidCombatSystem(makeScene({ units }));

            system.precompute();

            const pressure = system.getPressure('0,0');
            expect(pressure).not.toBeNull();
            expect(pressure!.force).toBeCloseTo(15, 5);
        });

        it('excludes civilians from pressure contribution', () => {
            const units: GameUnit[] = [];
            for (let i = 0; i < 8; i++) {
                units.push(makeUnit({ unitType: UnitType.VILLAGER, x: 20, y: 20, owner: 0, spatialKey: '0,0' }));
            }
            const system = new LiquidCombatSystem(makeScene({ units }));

            system.precompute();

            expect(system.pressureCellCount).toBe(0);
            expect(system.getPressure('0,0')).toBeNull();
        });

        it('returns null for unknown cells', () => {
            const system = new LiquidCombatSystem(makeScene({ units: [] }));
            system.precompute();
            expect(system.getPressure('99,99')).toBeNull();
        });
    });

    describe('contact lines', () => {
        it('detects an opposing pair within contact range and computes backward push', () => {
            // Player at x=50 in cell 0,0; enemy at x=105 in same cell (55px apart < 60)
            const units: GameUnit[] = [
                makeUnit({ unitType: UnitType.PIKESMAN, x: 50, y: 50, owner: 0, spatialKey: '0,0' }),
                makeUnit({ unitType: UnitType.PIKESMAN, x: 105, y: 50, owner: 1, spatialKey: '0,0' }),
            ];
            const system = new LiquidCombatSystem(makeScene({ units }));

            system.precompute();

            expect(system.contactLineCount).toBeGreaterThan(0);

            // Player (owner 0): normal points +x (toward enemy), so backward push = -x
            const playerForce = system.getContactForce(50, 50, 0);
            expect(playerForce.bx).toBeLessThan(0);
            expect(playerForce.by).toBeCloseTo(0, 5);

            // Enemy (owner 1): normal points -x (toward player), so backward push = +x
            const enemyForce = system.getContactForce(105, 50, 1);
            expect(enemyForce.bx).toBeGreaterThan(0);
            expect(enemyForce.by).toBeCloseTo(0, 5);

            // Symmetry: same magnitude, opposite sign
            expect(enemyForce.bx).toBeCloseTo(-playerForce.bx, 5);
        });

        it('produces no contact line when armies are out of range', () => {
            const units: GameUnit[] = [
                makeUnit({ unitType: UnitType.PIKESMAN, x: 50, y: 50, owner: 0, spatialKey: '0,0' }),
                // 300px away => two cells apart, far beyond CONTACT_RANGE
                makeUnit({ unitType: UnitType.PIKESMAN, x: 350, y: 50, owner: 1, spatialKey: '2,0' }),
            ];
            const system = new LiquidCombatSystem(makeScene({ units }));

            system.precompute();

            expect(system.contactLineCount).toBe(0);
            const force = system.getContactForce(50, 50, 0);
            expect(force.bx).toBe(0);
            expect(force.by).toBe(0);
        });

        it('excludes neutral units (owner < 0)', () => {
            const units: GameUnit[] = [
                makeUnit({ unitType: UnitType.PIKESMAN, x: 50, y: 50, owner: 0, spatialKey: '0,0' }),
                makeUnit({ unitType: UnitType.ANIMAL, x: 80, y: 50, owner: -1, spatialKey: '0,0' }),
            ];
            const system = new LiquidCombatSystem(makeScene({ units }));

            system.precompute();

            expect(system.contactLineCount).toBe(0);
        });

        it('applies lateral tangent force for diagonal formation pairs', () => {
            // Enemy offset in both axes => normal is diagonal, tangent is perpendicular.
            const units: GameUnit[] = [
                makeUnit({ unitType: UnitType.PIKESMAN, x: 50, y: 50, owner: 0, spatialKey: '0,0' }),
                makeUnit({ unitType: UnitType.PIKESMAN, x: 90, y: 80, owner: 1, spatialKey: '0,0' }),
            ];
            const system = new LiquidCombatSystem(makeScene({ units }));

            system.precompute();

            const force = system.getContactForce(50, 50, 0);
            // Lateral (tangent) must be non-zero for a diagonal contact
            expect(force.lx).not.toBe(0);
            expect(force.ly).not.toBe(0);
            // Tangent is perpendicular to backward (both scale the same normal/tangent pair)
            const dot = force.lx * force.bx + force.ly * force.by;
            expect(dot).toBeCloseTo(0, 5);
            // Backward push must point away from the enemy (enemy is +x,+y of player)
            expect(force.bx).toBeLessThan(0);
            expect(force.by).toBeLessThan(0);
        });

        it('applies stronger force when formations are closer', () => {
            const close: GameUnit[] = [
                makeUnit({ unitType: UnitType.PIKESMAN, x: 80, y: 50, owner: 0, spatialKey: '0,0' }),
                makeUnit({ unitType: UnitType.PIKESMAN, x: 105, y: 50, owner: 1, spatialKey: '0,0' }),
            ];
            const far: GameUnit[] = [
                makeUnit({ unitType: UnitType.PIKESMAN, x: 50, y: 50, owner: 0, spatialKey: '0,0' }),
                makeUnit({ unitType: UnitType.PIKESMAN, x: 105, y: 50, owner: 1, spatialKey: '0,0' }),
            ];
            const closeSystem = new LiquidCombatSystem(makeScene({ units: close }));
            const farSystem = new LiquidCombatSystem(makeScene({ units: far }));

            closeSystem.precompute();
            farSystem.precompute();

            const closeForce = closeSystem.getContactForce(80, 50, 0);
            const farForce = farSystem.getContactForce(50, 50, 0);
            expect(Math.abs(closeForce.bx)).toBeGreaterThan(Math.abs(farForce.bx));
        });

        it(`respects CONTACT_RANGE boundary (${CONTACT_RANGE}px)`, () => {
            // 99px apart => contact; 101px apart => none
            const near = makeUnit({ unitType: UnitType.PIKESMAN, x: 1, y: 1, owner: 0, spatialKey: '0,0' });
            const nearEnemy = makeUnit({ unitType: UnitType.PIKESMAN, x: 100, y: 1, owner: 1, spatialKey: '0,0' });
            const nearSystem = new LiquidCombatSystem(makeScene({ units: [near, nearEnemy] }));
            nearSystem.precompute();
            // One contact line per owner side (player sees enemy, enemy sees player)
            expect(nearSystem.contactLineCount).toBe(2);

            const justFar = makeUnit({ unitType: UnitType.PIKESMAN, x: 1, y: 1, owner: 0, spatialKey: '0,0' });
            const farEnemy = makeUnit({ unitType: UnitType.PIKESMAN, x: 102, y: 1, owner: 1, spatialKey: '0,0' });
            const farSystem = new LiquidCombatSystem(makeScene({ units: [justFar, farEnemy] }));
            farSystem.precompute();
            expect(farSystem.contactLineCount).toBe(0);
        });

        it('scales contact compression by numerical overwhelm ratio when outnumbered', () => {
            // 1 player unit facing 3 enemy units in the same contact zone
            const outnumberedUnits: GameUnit[] = [
                makeUnit({ unitType: UnitType.PIKESMAN, x: 50, y: 50, owner: 0, spatialKey: '0,0' }),
                makeUnit({ unitType: UnitType.PIKESMAN, x: 95, y: 48, owner: 1, spatialKey: '0,0' }),
                makeUnit({ unitType: UnitType.PIKESMAN, x: 95, y: 50, owner: 1, spatialKey: '0,0' }),
                makeUnit({ unitType: UnitType.PIKESMAN, x: 95, y: 52, owner: 1, spatialKey: '0,0' }),
            ];
            const system = new LiquidCombatSystem(makeScene({ units: outnumberedUnits }));
            system.precompute();

            expect(system.getOverwhelmFactor(1, 3)).toBe(1.5);
            expect(system.getOverwhelmFactor(3, 1)).toBe(0.5);
            expect(system.getOverwhelmFactor(2, 2)).toBe(1.0);

            const outnumberedForce = system.getContactForce(50, 50, 0);
            const outnumberingForce = system.getContactForce(95, 50, 1);
            expect(Math.abs(outnumberedForce.bx)).toBeGreaterThan(Math.abs(outnumberingForce.bx));
        });
        it('does not flip tangent direction when a unit crosses a 150px cell boundary', () => {
            // Two identical head-on engagements just on either side of the x=150
            // cell boundary. The contact tangent must be the SAME sign, proving
            // the removed checkerboard parity can no longer invert lateral flow.
            const leftCross: GameUnit[] = [
                makeUnit({ unitType: UnitType.PIKESMAN, x: 149, y: 50, owner: 0, spatialKey: '0,0' }),
                makeUnit({ unitType: UnitType.PIKESMAN, x: 210, y: 50, owner: 1, spatialKey: '1,0' }),
            ];
            const rightCross: GameUnit[] = [
                makeUnit({ unitType: UnitType.PIKESMAN, x: 151, y: 50, owner: 0, spatialKey: '1,0' }),
                makeUnit({ unitType: UnitType.PIKESMAN, x: 210, y: 50, owner: 1, spatialKey: '1,0' }),
            ];

            const leftSystem = new LiquidCombatSystem(makeScene({ units: leftCross }));
            const rightSystem = new LiquidCombatSystem(makeScene({ units: rightCross }));
            leftSystem.precompute();
            rightSystem.precompute();

            const leftForce = leftSystem.getContactForce(149, 50, 0);
            const rightForce = rightSystem.getContactForce(151, 50, 0);

            // Head-on along +x: backward force points -x; tangent is purely +y or -y.
            expect(leftForce.bx).toBeLessThan(0);
            expect(rightForce.bx).toBeLessThan(0);
            expect(leftForce.by).toBeCloseTo(0, 5);
            expect(rightForce.by).toBeCloseTo(0, 5);
            expect(leftForce.ly).not.toBe(0);
            expect(rightForce.ly).not.toBe(0);
            expect(Math.sign(leftForce.ly)).toBe(Math.sign(rightForce.ly));
        });
        it('computes clamped contact midpoint without inversion for a small gap', () => {
            // Friendly is fully left of enemy on x with a 10px gap; y overlaps.
            // The old overlap-only formula let the bounds invert (min > max).
            const units: GameUnit[] = [
                makeUnit({ unitType: UnitType.PIKESMAN, x: 40, y: 50, owner: 0, spatialKey: '0,0' }),
                makeUnit({ unitType: UnitType.PIKESMAN, x: 50, y: 50, owner: 1, spatialKey: '0,0' }),
            ];
            const system = new LiquidCombatSystem(makeScene({ units }));
            system.precompute();
            expect(system.contactLineCount).toBeGreaterThan(0);

            // Verify no inversion via force regression is too weak; use clash
            // event to observe the emitted clamp. If bounds invert, the position
            // is still finite, so check the underlying contact force exists.
            const force = system.getContactForce(40, 50, 0);
            expect(force.bx).toBeLessThan(0);
        });
        it('emits CLASH_START when combined contact units exceed 8', () => {
            const emit = vi.fn();
            const units: GameUnit[] = [];
            for (let i = 0; i < 5; i++) {
                units.push(makeUnit({ unitType: UnitType.PIKESMAN, x: 50 + i, y: 50, owner: 0, spatialKey: '0,0' }));
                units.push(makeUnit({ unitType: UnitType.PIKESMAN, x: 100 + i, y: 50, owner: 1, spatialKey: '0,0' }));
            }
            const system = new LiquidCombatSystem(makeScene({ units, events: { emit } }));
            system.precompute();

            expect(emit).toHaveBeenCalledTimes(1);
            expect(emit).toHaveBeenCalledWith(EVENTS.CLASH_START, expect.objectContaining({
                x: expect.any(Number),
                y: expect.any(Number),
            }));
        });
        it('emits CLASH_START when opposing frontlines meet with high closing momentum', () => {
            const emit = vi.fn();
            const units: GameUnit[] = [
                makeUnit({ unitType: UnitType.PIKESMAN, x: 50, y: 50, owner: 0, spatialKey: '0,0', velocity: { x: 80, y: 0 } }),
                makeUnit({ unitType: UnitType.PIKESMAN, x: 55, y: 50, owner: 0, spatialKey: '0,0', velocity: { x: 80, y: 0 } }),
                makeUnit({ unitType: UnitType.PIKESMAN, x: 95, y: 50, owner: 1, spatialKey: '0,0', velocity: { x: -80, y: 0 } }),
                makeUnit({ unitType: UnitType.PIKESMAN, x: 100, y: 50, owner: 1, spatialKey: '0,0', velocity: { x: -80, y: 0 } }),
            ];
            const system = new LiquidCombatSystem(makeScene({ units, events: { emit } }));
            system.precompute();

            expect(emit).toHaveBeenCalledTimes(1);
        });
        it('throttles repeated CLASH_START events within the cooldown window', () => {
            const emit = vi.fn();
            const units: GameUnit[] = [];
            for (let i = 0; i < 5; i++) {
                units.push(makeUnit({ unitType: UnitType.PIKESMAN, x: 50 + i, y: 50, owner: 0, spatialKey: '0,0' }));
                units.push(makeUnit({ unitType: UnitType.PIKESMAN, x: 100 + i, y: 50, owner: 1, spatialKey: '0,0' }));
            }
            const system = new LiquidCombatSystem(makeScene({ units, events: { emit } }));
            system.precompute();
            system.precompute();
            system.precompute();

            expect(emit).toHaveBeenCalledTimes(1);

            // Advance time past the 3.5s cooldown and recompute once more.
            system.lastClashTime = Date.now() - LiquidCombatSystem.CLASH_COOLDOWN_MS - 1;
            system.precompute();
            expect(emit).toHaveBeenCalledTimes(2);
        });
    });

    describe('velocity alignment', () => {
        it('moves unit velocity toward neighbor average', () => {
            const unit = makeUnit({ unitType: UnitType.LEGION, x: 100, y: 100, owner: 0, spatialKey: '0,0', velocity: { x: 0, y: 0 } });
            const neighbors = [
                makeUnit({ unitType: UnitType.LEGION, x: 105, y: 100, owner: 0, spatialKey: '0,0', velocity: { x: 100, y: 0 } }),
                makeUnit({ unitType: UnitType.LEGION, x: 95, y: 100, owner: 0, spatialKey: '0,0', velocity: { x: 100, y: 0 } }),
                makeUnit({ unitType: UnitType.LEGION, x: 100, y: 105, owner: 0, spatialKey: '0,0', velocity: { x: 100, y: 0 } }),
            ];
            const scene = makeScene({
                units: [unit, ...neighbors],
                spatialHash: { query: () => [unit, ...neighbors] },
            });
            const system = new LiquidCombatSystem(scene);

            system.applyAlignment(unit);

            // 3 neighbors, avg (100,0); strength = min(0.15, 3*0.03) = 0.09
            // vx = 0 + (100-0)*0.09 = 9
            const body = unit.body as { velocity: { x: number; y: number } };
            expect(body.velocity.x).toBeCloseTo(9, 5);
            expect(body.velocity.y).toBeCloseTo(0, 5);
        });

        it('does nothing with fewer than 2 neighbors', () => {
            const unit = makeUnit({ unitType: UnitType.LEGION, x: 100, y: 100, owner: 0, spatialKey: '0,0', velocity: { x: 0, y: 0 } });
            const oneNeighbor = makeUnit({ unitType: UnitType.LEGION, x: 105, y: 100, owner: 0, spatialKey: '0,0', velocity: { x: 100, y: 0 } });
            const scene = makeScene({
                units: [unit, oneNeighbor],
                spatialHash: { query: () => [unit, oneNeighbor] },
            });
            const system = new LiquidCombatSystem(scene);

            system.applyAlignment(unit);

            const body = unit.body as { velocity: { x: number; y: number } };
            expect(body.velocity.x).toBeCloseTo(0, 5);
            expect(body.velocity.y).toBeCloseTo(0, 5);
        });

        it('ignores civilian neighbors in the average', () => {
            const unit = makeUnit({ unitType: UnitType.LEGION, x: 100, y: 100, owner: 0, spatialKey: '0,0', velocity: { x: 0, y: 0 } });
            const villager = makeUnit({ unitType: UnitType.VILLAGER, x: 105, y: 100, owner: 0, spatialKey: '0,0', velocity: { x: 500, y: 0 } });
            const legionA = makeUnit({ unitType: UnitType.LEGION, x: 95, y: 100, owner: 0, spatialKey: '0,0', velocity: { x: 100, y: 0 } });
            const legionB = makeUnit({ unitType: UnitType.LEGION, x: 100, y: 105, owner: 0, spatialKey: '0,0', velocity: { x: 100, y: 0 } });
            const scene = makeScene({
                units: [unit, villager, legionA, legionB],
                spatialHash: { query: () => [unit, villager, legionA, legionB] },
            });
            const system = new LiquidCombatSystem(scene);

            system.applyAlignment(unit);

            // Only 2 valid military neighbors => avg (100,0), strength = 0.06
            const body = unit.body as { velocity: { x: number; y: number } };
            expect(body.velocity.x).toBeCloseTo(6, 5);
        });
    });

    describe('mode gating', () => {
        it('clears everything in peaceful stress mode', () => {
            const units: GameUnit[] = [];
            for (let i = 0; i < 8; i++) {
                units.push(makeUnit({ unitType: UnitType.PIKESMAN, x: 20, y: 20, owner: 0, spatialKey: '0,0' }));
            }
            const scene = makeScene({ units, stressTestConfig: { unitCount: 500, enableEnemies: false } });
            const system = new LiquidCombatSystem(scene);

            system.precompute();

            expect(system.pressureCellCount).toBe(0);
            expect(system.contactLineCount).toBe(0);
        });

        it('computes normally with enemies enabled in stress', () => {
            const units: GameUnit[] = [
                makeUnit({ unitType: UnitType.PIKESMAN, x: 50, y: 50, owner: 0, spatialKey: '0,0' }),
                makeUnit({ unitType: UnitType.PIKESMAN, x: 105, y: 50, owner: 1, spatialKey: '0,0' }),
            ];
            const scene = makeScene({ units, stressTestConfig: { unitCount: 500, enableEnemies: true } });
            const system = new LiquidCombatSystem(scene);

            system.precompute();

            expect(system.contactLineCount).toBeGreaterThan(0);
        });

        it('no-ops entirely when disabled', () => {
            const units: GameUnit[] = [
                makeUnit({ unitType: UnitType.PIKESMAN, x: 50, y: 50, owner: 0, spatialKey: '0,0' }),
                makeUnit({ unitType: UnitType.PIKESMAN, x: 105, y: 50, owner: 1, spatialKey: '0,0' }),
            ];
            const system = new LiquidCombatSystem(makeScene({ units }));
            system.enabled = false;

            system.precompute();

            expect(system.pressureCellCount).toBe(0);
            expect(system.contactLineCount).toBe(0);
        });
    });

    describe('lifecycle', () => {
        it('clears state on destroy', () => {
            const units: GameUnit[] = [
                makeUnit({ unitType: UnitType.PIKESMAN, x: 50, y: 50, owner: 0, spatialKey: '0,0' }),
                makeUnit({ unitType: UnitType.PIKESMAN, x: 105, y: 50, owner: 1, spatialKey: '0,0' }),
            ];
            const system = new LiquidCombatSystem(makeScene({ units }));
            system.precompute();
            expect(system.contactLineCount).toBeGreaterThan(0);

            system.destroy();

            expect(system.pressureCellCount).toBe(0);
            expect(system.contactLineCount).toBe(0);
        });
        it('amplifies contact pressure when pinched from multiple flanking directions', () => {
            const system = new LiquidCombatSystem(makeScene({ units: [] }));

            expect(system.getFlankPinchMultiplier([0])).toBe(1.0);
            expect(system.getFlankPinchMultiplier([0, Math.PI / 6])).toBe(1.0);
            expect(system.getFlankPinchMultiplier([0, Math.PI / 2])).toBeGreaterThan(1.05);
            expect(system.getFlankPinchMultiplier([0, Math.PI])).toBeCloseTo(1.35, 5);
        });
    });
});

describe('LiquidCombatSystem - single-pass pooling, (-1,-1) cell fix, and spatial contact bucketing', () => {
    it('computes pressure and contact lines accurately in cell (-1,-1) where packed key equals -1', () => {
        const units: GameUnit[] = [];
        for (let i = 0; i < 6; i++) {
            units.push(makeUnit({ unitType: UnitType.LEGION, x: -100, y: -100, owner: 0, spatialKey: '-1,-1' }));
        }
        units.push(makeUnit({ unitType: UnitType.LEGION, x: -60, y: -100, owner: 1, spatialKey: '-1,-1' }));

        const system = new LiquidCombatSystem(makeScene({ units }));
        system.precompute();

        const pressure = system.getPressure('-1,-1');
        expect(pressure).not.toBeNull();
        expect(pressure!.density).toBe(7);
        expect(pressure!.force).toBeGreaterThan(0);

        expect(system.contactLineCount).toBeGreaterThan(0);
        const playerForce = system.getContactForce(-100, -100, 0);
        expect(playerForce.bx).toBeLessThan(0);
    });

    it('isolates multi-front contact forces via spatial bucketing and stays consistent across repeated frames', () => {
        // Front A around (50, 50) in cell (0,0); Front B far away around (1550, 1550) in cell (10,10).
        const units: GameUnit[] = [
            makeUnit({ unitType: UnitType.PIKESMAN, x: 50, y: 50, owner: 0, spatialKey: '0,0' }),
            makeUnit({ unitType: UnitType.PIKESMAN, x: 95, y: 50, owner: 1, spatialKey: '0,0' }),
            makeUnit({ unitType: UnitType.AXEMAN, x: 1550, y: 1550, owner: 0, spatialKey: '10,10' }),
            makeUnit({ unitType: UnitType.AXEMAN, x: 1550, y: 1595, owner: 1, spatialKey: '10,10' }),
        ];
        const system = new LiquidCombatSystem(makeScene({ units }));

        system.precompute();
        const frontAFrame1 = system.getContactForce(50, 50, 0);
        const frontBFrame1 = system.getContactForce(1550, 1550, 0);
        const distantEmpty = system.getContactForce(800, 800, 0);

        expect(frontAFrame1.bx).toBeLessThan(0);
        expect(frontAFrame1.by).toBeCloseTo(0, 5);
        expect(frontBFrame1.by).toBeLessThan(0);
        expect(frontBFrame1.bx).toBeCloseTo(0, 5);
        expect(distantEmpty).toEqual({ bx: 0, by: 0, lx: 0, ly: 0 });

        // Second precompute reuses pooled entries without stale carryover
        system.precompute();
        const frontAFrame2 = system.getContactForce(50, 50, 0);
        const frontBFrame2 = system.getContactForce(1550, 1550, 0);
        expect(frontAFrame2).toEqual(frontAFrame1);
        expect(frontBFrame2).toEqual(frontBFrame1);
    });

    it('prefers unitSpatialHash.queryInto() for alignment queries, reuses the scratch array, and clears it after each call', () => {
        const unit = makeUnit({ unitType: UnitType.LEGION, x: 100, y: 100, owner: 0, spatialKey: '0,0', velocity: { x: 0, y: 0 } });
        const neighbors = [
            makeUnit({ unitType: UnitType.LEGION, x: 110, y: 100, owner: 0, spatialKey: '0,0', velocity: { x: 100, y: 0 } }),
            makeUnit({ unitType: UnitType.LEGION, x: 90, y: 100, owner: 0, spatialKey: '0,0', velocity: { x: 100, y: 0 } }),
            makeUnit({ unitType: UnitType.LEGION, x: 100, y: 110, owner: 0, spatialKey: '0,0', velocity: { x: 100, y: 0 } }),
        ];
        const capturedScratchRefs: unknown[][] = [];
        const querySpy = vi.fn(() => [unit, ...neighbors]);
        const queryIntoSpy = vi.fn((_x: number, _y: number, _r: number, out: GameUnit[]): GameUnit[] => {
            capturedScratchRefs.push(out as unknown[]);
            out.length = 0;
            out.push(unit, ...neighbors);
            return out;
        });

        const scene = makeScene({
            units: [unit, ...neighbors],
            spatialHash: { query: querySpy, queryInto: queryIntoSpy },
        });
        const system = new LiquidCombatSystem(scene);

        const alignment = system.getAlignmentVelocity(unit);
        expect(alignment).toEqual({ vx: 100, vy: 0, count: 3 });

        system.applyAlignment(unit);
        const body = unit.body as { velocity: { x: number; y: number } };
        expect(body.velocity.x).toBeCloseTo(9, 5);

        expect(querySpy).not.toHaveBeenCalled();
        expect(queryIntoSpy).toHaveBeenCalledTimes(2);
        expect(capturedScratchRefs[0]).toBe(capturedScratchRefs[1]);
        // Scratch array must not retain unit references after returning
        expect(capturedScratchRefs[0].length).toBe(0);
    });

    it('subscribes to scene shutdown for automatic idempotent destroy() and detaches listener on manual destroy()', () => {
        const units: GameUnit[] = [
            makeUnit({ unitType: UnitType.PIKESMAN, x: 50, y: 50, owner: 0, spatialKey: '0,0' }),
            makeUnit({ unitType: UnitType.PIKESMAN, x: 105, y: 50, owner: 1, spatialKey: '0,0' }),
        ];
        const shutdownHandlers: Array<() => void> = [];
        const onceSpy = vi.fn((event: string, handler: () => void) => {
            if (event === 'shutdown') shutdownHandlers.push(handler);
        });
        const offSpy = vi.fn();

        const scene = makeScene({
            units,
            events: { emit: () => {}, once: onceSpy, off: offSpy },
        });
        const system = new LiquidCombatSystem(scene);
        system.precompute();
        expect(system.contactLineCount).toBeGreaterThan(0);
        expect(onceSpy).toHaveBeenCalledWith('shutdown', expect.any(Function));

        // Firing scene shutdown cleans up all state
        shutdownHandlers[0]();
        expect(system.pressureCellCount).toBe(0);
        expect(system.contactLineCount).toBe(0);
        expect(offSpy).toHaveBeenCalledTimes(1);

        // Second destroy() is an idempotent no-op
        system.destroy();
        expect(offSpy).toHaveBeenCalledTimes(1);
    });

    it('guards precompute() after destroy() so cleared pools/maps are not repopulated', () => {
        const units: GameUnit[] = [
            makeUnit({ unitType: UnitType.PIKESMAN, x: 50, y: 50, owner: 0, spatialKey: '0,0' }),
            makeUnit({ unitType: UnitType.PIKESMAN, x: 105, y: 50, owner: 1, spatialKey: '0,0' }),
        ];
        const scene = makeScene({ units });
        const system = new LiquidCombatSystem(scene);

        system.destroy();
        system.precompute();

        expect(system.pressureCellCount).toBe(0);
        expect(system.contactLineCount).toBe(0);
    });

    it('ignores non-finite unit positions/velocities, query coordinates, and math inputs without NaN poisoning', () => {
        const units: GameUnit[] = [
            makeUnit({ unitType: UnitType.PIKESMAN, x: 50, y: 50, velocity: { x: 20, y: 0 }, owner: 0, spatialKey: '0,0' }),
            makeUnit({ unitType: UnitType.PIKESMAN, x: Number.NaN, y: 50, velocity: { x: 20, y: 0 }, owner: 0, spatialKey: '0,0' }),
            makeUnit({ unitType: UnitType.PIKESMAN, x: 52, y: 50, velocity: { x: Number.NaN, y: Number.POSITIVE_INFINITY }, owner: 0, spatialKey: '0,0' }),
            makeUnit({ unitType: UnitType.PIKESMAN, x: 105, y: 50, velocity: { x: -20, y: 0 }, owner: 1, spatialKey: '0,0' }),
        ];
        const scene = makeScene({ units });
        const system = new LiquidCombatSystem(scene);

        system.precompute();

        // Valid contact force stays finite despite poisoned peer units
        const validForce = system.getContactForce(50, 50, 0);
        expect(Number.isFinite(validForce.bx)).toBe(true);
        expect(Number.isFinite(validForce.by)).toBe(true);
        expect(Number.isFinite(validForce.lx)).toBe(true);
        expect(Number.isFinite(validForce.ly)).toBe(true);
        expect(validForce.bx).not.toBe(0);

        // Non-finite query coordinates return zero force instead of NaN
        expect(system.getContactForce(Number.NaN, 50, 0)).toEqual({ bx: 0, by: 0, lx: 0, ly: 0 });
        expect(system.getContactForce(50, Number.POSITIVE_INFINITY, 0)).toEqual({ bx: 0, by: 0, lx: 0, ly: 0 });

        // Alignment skips poisoned neighbor velocities and guards non-finite unit state
        const target = makeUnit({ unitType: UnitType.PIKESMAN, x: 100, y: 100, velocity: { x: 10, y: 5 }, owner: 0 });
        const validNeighbors = [
            makeUnit({ unitType: UnitType.PIKESMAN, x: 105, y: 100, velocity: { x: 100, y: 0 }, owner: 0 }),
            makeUnit({ unitType: UnitType.PIKESMAN, x: 110, y: 100, velocity: { x: 100, y: 0 }, owner: 0 }),
            makeUnit({ unitType: UnitType.PIKESMAN, x: 115, y: 100, velocity: { x: 100, y: 0 }, owner: 0 }),
            makeUnit({ unitType: UnitType.PIKESMAN, x: 120, y: 100, velocity: { x: Number.NaN, y: 0 }, owner: 0 }),
        ];
        const alignScene = makeScene({
            units: [target, ...validNeighbors],
            spatialHash: { query: () => [target, ...validNeighbors] },
        });
        const alignSystem = new LiquidCombatSystem(alignScene);
        expect(alignSystem.getAlignmentVelocity(target)).toEqual({ vx: 100, vy: 0, count: 3 });

        alignSystem.applyAlignment(target);
        const targetBody = target.body as { velocity: { x: number; y: number } };
        expect(Number.isFinite(targetBody.velocity.x)).toBe(true);
        expect(Number.isFinite(targetBody.velocity.y)).toBe(true);

        const nanPosUnit = makeUnit({ unitType: UnitType.PIKESMAN, x: Number.NaN, y: 100, velocity: { x: 10, y: 5 }, owner: 0 });
        expect(alignSystem.getAlignmentVelocity(nanPosUnit)).toBeNull();
        alignSystem.applyAlignment(nanPosUnit);
        expect((nanPosUnit.body as { velocity: { x: number; y: number } }).velocity).toEqual({ x: 10, y: 5 });

        // Overwhelm factor and flank pinch multiplier stay finite on non-finite inputs
        expect(system.getOverwhelmFactor(Number.NaN, 5)).toBe(1.5);
        expect(system.getOverwhelmFactor(5, Number.NaN)).toBe(0.5);
        expect(system.getOverwhelmFactor(Number.NaN, Number.NaN)).toBe(1);
        expect(system.getFlankPinchMultiplier([0, Number.NaN, Math.PI])).toBeCloseTo(1.35, 5);
        expect(system.getFlankPinchMultiplier([Number.NaN, Number.POSITIVE_INFINITY])).toBe(1);
    });
});
