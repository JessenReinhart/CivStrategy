import { describe, expect, it, vi } from 'vitest';
import { FormationType, UnitState, UnitType } from '../../types';

vi.mock('phaser', () => ({
    default: {
        Math: {
            Vector2: class Vector2 {
                constructor(public x = 0, public y = 0) {}
                set(x: number, y: number) { this.x = x; this.y = y; return this; }
            },
            Distance: {
                Between: (x1: number, y1: number, x2: number, y2: number) => Math.hypot(x2 - x1, y2 - y1),
            },
        },
        Curves: {
            QuadraticBezier: class QuadraticBezier {
                constructor() {}
            },
        },
        GameObjects: {
            Rectangle: class Rectangle {},
            GameObject: class GameObject {},
        },
        Geom: {
            Rectangle: class Rectangle {
                contains() { return true; }
            },
        },
    },
}));

vi.mock('../MainScene', () => ({ MainScene: class MainScene {} }));
vi.mock('../utils/iso', () => ({
    toIso: (x: number, y: number) => ({ x, y }),
    toIsoElev: (x: number, y: number) => ({ x, y }),
    toCartesian: (x: number, y: number) => ({ x, y }),
}));

import { UnitSystem } from './UnitSystem';

describe('UnitSystem commandStop and commandHoldPosition', () => {
    it('commandStop clears path, target, resets velocity, and sets state to IDLE', () => {
        const resetBody = vi.fn();
        const setVelocity = vi.fn();
        const dataStore = new Map<string, unknown>();
        const unit = {
            unitType: UnitType.PIKESMAN,
            x: 100,
            y: 200,
            state: UnitState.CHASING,
            path: [{ x: 120, y: 220 }],
            pathStep: 1,
            target: { scene: {} },
            body: { reset: resetBody, setVelocity },
            setData: (k: string, v: unknown) => dataStore.set(k, v),
            getData: (k: string) => dataStore.get(k),
        };

        const scene = {
            inputManager: { selectedUnits: [] },
            add: {
                graphics: vi.fn(() => ({ clear: vi.fn() })),
            },
        };

        const unitSys = Object.create(UnitSystem.prototype) as UnitSystem;
        Object.defineProperty(unitSys, 'scene', { value: scene });

        unitSys.commandStop([unit as never]);

        expect(unit.path).toBeNull();
        expect(unit.target).toBeNull();
        expect(unit.state).toBe(UnitState.IDLE);
        expect(dataStore.get('holdGround')).toBe(false);
        expect(setVelocity).toHaveBeenCalledWith(0, 0);
        expect(resetBody).toHaveBeenCalledWith(100, 200);
    });

    it('commandHoldPosition sets holdGround and stores anchor/holdPosition', () => {
        const resetBody = vi.fn();
        const setVelocity = vi.fn();
        const dataStore = new Map<string, unknown>();
        const unit = {
            unitType: UnitType.PIKESMAN,
            x: 150,
            y: 250,
            state: UnitState.CHASING,
            path: [{ x: 170, y: 270 }],
            pathStep: 1,
            target: { scene: {} },
            body: { reset: resetBody, setVelocity },
            setData: (k: string, v: unknown) => dataStore.set(k, v),
            getData: (k: string) => dataStore.get(k),
        };

        const scene = {
            inputManager: { selectedUnits: [] },
            add: {
                graphics: vi.fn(() => ({ clear: vi.fn() })),
            },
        };

        const unitSys = Object.create(UnitSystem.prototype) as UnitSystem;
        Object.defineProperty(unitSys, 'scene', { value: scene });

        unitSys.commandHoldPosition([unit as never]);

        expect(unit.path).toBeNull();
        expect(unit.target).toBeNull();
        expect(unit.state).toBe(UnitState.IDLE);
        expect(dataStore.get('holdGround')).toBe(true);
        expect(dataStore.get('holdPosition')).toEqual({ x: 150, y: 250 });
        expect(setVelocity).toHaveBeenCalledWith(0, 0);
        expect(resetBody).toHaveBeenCalledWith(150, 250);
    });
});

describe('UnitSystem command override transitions', () => {
    function makeMockUnit(id: number, overrides: Record<string, unknown> = {}) {
        const dataStore = new Map<string, unknown>([
            ['owner', 0],
            ['hp', 100],
            ['maxHp', 100],
        ]);
        const unit = {
            id,
            unitType: UnitType.PIKESMAN,
            x: 100 + id * 10,
            y: 100,
            state: UnitState.IDLE,
            path: null as Array<{ x: number; y: number }> | null,
            pathStep: 0,
            target: null as unknown,
            flowTarget: undefined as { x: number; y: number } | undefined,
            body: { reset: vi.fn(), setVelocity: vi.fn() },
            setData: (k: string, v: unknown) => {
                dataStore.set(k, v);
                return unit;
            },
            getData: (k: string) => dataStore.get(k),
            dataStore,
            ...overrides,
        };
        return unit;
    }

    function makeUnitSystemHarness() {
        const circleObj = {
            setStrokeStyle: vi.fn().mockReturnThis(),
            setScale: vi.fn().mockReturnThis(),
            setDepth: vi.fn().mockReturnThis(),
            destroy: vi.fn(),
        };
        const graphicsObj = {
            setDepth: vi.fn().mockReturnThis(),
            lineStyle: vi.fn().mockReturnThis(),
            lineBetween: vi.fn().mockReturnThis(),
            clear: vi.fn(),
            destroy: vi.fn(),
        };
        const scene = {
            add: {
                circle: vi.fn(() => circleObj),
                graphics: vi.fn(() => graphicsObj),
            },
            tweens: { add: vi.fn() },
        };
        const flowField = { dirX: new Float64Array(4), dirY: new Float64Array(4), cols: 2, rows: 2 };
        const unitSys = Object.create(UnitSystem.prototype) as UnitSystem;
        Object.assign(unitSys as unknown as Record<string, unknown>, {
            currentFormation: FormationType.BOX,
            context: {
                scene,
                state: {
                    getSnapshot: () => ({ gameTime: 10_000, peacefulMode: false, debugMode: false }),
                },
                systems: {
                    getSquadSystem: () => ({ applyFormation: vi.fn() }),
                    getPathfinder: () => ({
                        findPath: (from: { x: number; y: number }, to: { x: number; y: number }) => [from, to],
                        generateFlowField: () => flowField,
                    }),
                },
            },
        });
        return { unitSys, flowField };
    }

    it('clears flow-field state when overridden by a smaller move or attack-move', () => {
        const { unitSys } = makeUnitSystemHarness();
        const army = Array.from({ length: 12 }, (_, i) => makeMockUnit(i));

        // 12+ units enter flow-field movement
        unitSys.commandMove(army as never, { x: 600, y: 600 } as never);
        expect(army[0].flowTarget).toBeDefined();
        expect(army[0].getData('_flowField')).toBeDefined();

        // Overriding with attack-move must clear flowTarget/_flowField so updateUnit runs ATTACK_MOVE
        unitSys.commandAttackMove([army[0]] as never, { x: 400, y: 200 } as never);
        expect(army[0].flowTarget).toBeUndefined();
        expect(army[0].getData('_flowField')).toBeUndefined();
        expect(army[0].state).toBe(UnitState.ATTACK_MOVE);
        expect(army[0].getData('attackMove')).toBe(true);

        // Overriding another flow-field unit with a normal move must also clear flowTarget/_flowField
        unitSys.commandMove([army[1]] as never, { x: 300, y: 250 } as never);
        expect(army[1].flowTarget).toBeUndefined();
        expect(army[1].getData('_flowField')).toBeUndefined();
        expect(army[1].path).toHaveLength(2);
    });

    it('clears superseded attack-move and hold state when issuing a mass flow-field move', () => {
        const { unitSys } = makeUnitSystemHarness();
        const army = Array.from({ length: 12 }, (_, i) => makeMockUnit(i));

        unitSys.commandAttackMove(army as never, { x: 700, y: 700 } as never);
        army[0].setData('attackMoveEngaging', true);
        army[0].setData('explicitTarget', true);
        army[1].setData('holdGround', true);

        // Issuing a 12-unit retreat/reposition via flow field must clear all prior attack-move/hold flags
        unitSys.commandMove(army as never, { x: 200, y: 200 } as never);

        for (const u of army) {
            expect(u.flowTarget).toBeDefined();
            expect(u.state).toBe(UnitState.IDLE);
            expect(u.getData('attackMove')).toBe(false);
            expect(u.getData('attackMovePath')).toBeUndefined();
            expect(u.getData('attackMoveEngaging')).toBe(false);
            expect(u.getData('explicitTarget')).toBe(false);
            expect(u.getData('holdGround')).toBe(false);
        }
    });

    it('clears superseded attack-move route when player issues an explicit commandAttack', () => {
        const { unitSys } = makeUnitSystemHarness();
        const unit = makeMockUnit(0);
        const enemy = { x: 320, y: 260, active: true, scene: {} };

        unitSys.commandAttackMove([unit] as never, { x: 800, y: 800 } as never);
        expect(unit.getData('attackMove')).toBe(true);
        expect(unit.getData('attackMovePath')).toBeDefined();

        unitSys.commandAttack([unit] as never, enemy as never);

        expect(unit.state).toBe(UnitState.CHASING);
        expect(unit.target).toBe(enemy);
        expect(unit.getData('explicitTarget')).toBe(true);
        expect(unit.getData('attackMove')).toBe(false);
        expect(unit.getData('attackMovePath')).toBeUndefined();
        expect(unit.getData('attackMoveEngaging')).toBe(false);
    });

    it('clears superseded holdGround, flowTarget, and attackMove when issuing commandFollowPath', () => {
        const { unitSys, flowField } = makeUnitSystemHarness();
        const unit = makeMockUnit(0);
        unit.flowTarget = { x: 900, y: 900 };
        unit.setData('_flowField', flowField);
        unit.setData('holdGround', true);
        unit.setData('attackMove', true);
        unit.setData('attackMovePath', [{ x: 100, y: 100 }, { x: 900, y: 900 }]);
        unit.setData('attackMoveEngaging', true);
        unit.setData('explicitTarget', true);

        unitSys.commandFollowPath([unit] as never, [
            { x: 200, y: 150 } as never,
            { x: 350, y: 200 } as never,
        ]);

        expect(unit.flowTarget).toBeUndefined();
        expect(unit.getData('_flowField')).toBeUndefined();
        expect(unit.getData('holdGround')).toBe(false);
        expect(unit.getData('attackMove')).toBe(false);
        expect(unit.getData('attackMovePath')).toBeUndefined();
        expect(unit.getData('attackMoveEngaging')).toBe(false);
        expect(unit.getData('explicitTarget')).toBe(false);
        expect(unit.state).toBe(UnitState.IDLE);
        expect(unit.path?.length).toBeGreaterThanOrEqual(2);
    });

    it('uses a single shared flow field for mass attack-move (>= 12 units) and resumes after combat', () => {
        const findPath = vi.fn((from: { x: number; y: number }, to: { x: number; y: number }) => [from, to]);
        const flowField = { dirX: new Int8Array(4), dirY: new Int8Array(4), cols: 2, rows: 2 };
        const generateFlowField = vi.fn(() => flowField);

        const { unitSys } = makeUnitSystemHarness();
        const sysContext = (unitSys as unknown as { context: { systems: { getPathfinder: () => unknown } } }).context;
        sysContext.systems.getPathfinder = () => ({ findPath, generateFlowField });

        const army = Array.from({ length: 14 }, (_, i) => makeMockUnit(i));
        unitSys.commandAttackMove(army as never, { x: 750, y: 750 } as never);

        // Must compute 1 shared flow field instead of 14 synchronous JPS findPath calls
        expect(generateFlowField).toHaveBeenCalledTimes(1);
        expect(findPath).not.toHaveBeenCalled();

        for (const u of army) {
            expect(u.state).toBe(UnitState.ATTACK_MOVE);
            expect(u.getData('attackMove')).toBe(true);
            expect(u.flowTarget).toBeDefined();
            expect(u.getData('attackMoveFlowTarget')).toEqual(u.flowTarget);
            expect(u.getData('attackMoveFlowField')).toBe(flowField);
        }

        // Simulate engaging a target mid-march, then resuming flow-field attack-move after kill
        const u0 = army[0];
        u0.state = UnitState.CHASING;
        u0.flowTarget = undefined;
        u0.setData('_flowField', undefined);
        u0.setData('attackMoveEngaging', true);

        (unitSys as unknown as { resumeAttackMove(u: unknown): void }).resumeAttackMove(u0);
        expect(u0.state).toBe(UnitState.ATTACK_MOVE);
        expect(u0.flowTarget).toEqual(u0.getData('attackMoveFlowTarget'));
        expect(u0.getData('_flowField')).toBe(flowField);
        expect(u0.getData('attackMoveEngaging')).toBe(false);
    });

    it('applies setFormation immediately to active selected combat units and skips inactive or non-combat units', () => {
        const applyFormation = vi.fn();
        const activeSoldier = makeMockUnit(0);
        const deadSoldier = makeMockUnit(1, { active: false });
        const villager = makeMockUnit(2, { unitType: UnitType.VILLAGER });
        villager.setData('unitType', UnitType.VILLAGER);

        const unitSys = Object.create(UnitSystem.prototype) as UnitSystem;
        Object.assign(unitSys as unknown as Record<string, unknown>, {
            currentFormation: FormationType.BOX,
            context: {
                systems: {
                    getInputManager: () => ({ selectedUnits: [activeSoldier, deadSoldier, villager] }),
                    getSquadSystem: () => ({ applyFormation }),
                },
            },
        });

        unitSys.setFormation(FormationType.WEDGE);

        expect(unitSys.currentFormation).toBe(FormationType.WEDGE);
        expect(activeSoldier.getData('formation')).toBe(FormationType.WEDGE);
        expect(applyFormation).toHaveBeenCalledTimes(1);
        expect(applyFormation).toHaveBeenCalledWith(activeSoldier, FormationType.WEDGE);
        expect(deadSoldier.getData('formation')).toBeUndefined();
        expect(villager.getData('formation')).toBeUndefined();
    });
});
