/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
    default: {
        Math: {
            Clamp: (value: number, min: number, max: number) => Math.min(max, Math.max(min, value)),
        },
    },
}));

vi.mock('../MainScene', () => ({ MainScene: class {} }));
vi.mock('./FormationSystem', () => ({ FormationSystem: class {} }));

import { FORMATION_BONUSES, TERRAIN_CONFIG, UNIT_SPEED } from '../../constants';
import { FormationType, UnitState, UnitType } from '../../types';
import type { MainScene } from '../MainScene';
import {
    MAX_LIQUID_UNIT_SPEED,
    UnitSystem,
    computeUnitMoveSpeed,
    resolvePathOverlayColor,
} from './UnitSystem';

function makeGraphics() {
    return {
        clear: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        lineStyle: vi.fn(),
        strokePath: vi.fn(),
        setDepth: vi.fn().mockReturnThis(),
    };
}

function makeFlowUnit(overrides: Partial<Record<string, unknown>> = {}) {
    const data = new Map<string, unknown>([
        ['owner', 0],
        ['formation', FormationType.BOX],
        ['_lastFlowSteer', 0],
        ['_flowField', { dirX: new Float64Array(4), dirY: new Float64Array(4), cols: 2, rows: 2 }],
    ]);
    for (const [k, v] of Object.entries(overrides)) {
        data.set(k, v);
    }
    const setVelocity = vi.fn();
    return {
        x: 100,
        y: 100,
        unitType: UnitType.PIKESMAN,
        flowTarget: { x: 400, y: 100 },
        body: { enable: true, velocity: { x: 0, y: 0 }, setVelocity },
        getData: vi.fn((key: string) => data.get(key)),
        setData: vi.fn((key: string, value: unknown) => {
            data.set(key, value);
        }),
        setVelocity,
    };
}

describe('UnitSystem emergent road march & corridor readability', () => {
    it('computes unit movement speed safely across terrain, formation, and research modifiers', () => {
        expect(computeUnitMoveSpeed(90, 1.0, 1.22, 1.0)).toBeCloseTo(109.8, 5);
        expect(computeUnitMoveSpeed(130, 1.2, 1.22, 1.1)).toBeCloseTo(209.352, 5);
        expect(computeUnitMoveSpeed(Number.NaN, 0, -1, Number.NaN)).toBe(100);
    });

    it('resolves warm gold path overlay colors for emergent roads and white off-road', () => {
        expect(resolvePathOverlayColor(0)).toBe(0xffffff);
        expect(resolvePathOverlayColor(1)).toBe(0xfde68a);
        expect(resolvePathOverlayColor(2)).toBe(0xfbbf24);
        expect(resolvePathOverlayColor(3)).toBe(0xfbbf24);
    });

    it('applies TerrainSystem.getMovementModifier (road bonus & slopes) to flow-field armies', () => {
        const runFlow = (terrainModifier: number, unitType = UnitType.PIKESMAN, formation = FormationType.BOX) => {
            const unit = makeFlowUnit({ formation });
            unit.unitType = unitType;
            const getMovementModifier = vi.fn(() => terrainModifier);
            const scene = {
                add: { graphics: vi.fn(() => makeGraphics()) },
                time: { now: 500 },
                pathfinder: {
                    getFlowDirection: vi.fn(() => ({ x: 1, y: 0 })),
                    isBlocked: vi.fn(() => false),
                },
                terrainSystem: { getMovementModifier },
                researchManager: { getSnapshot: () => ({ movementSpeedMult: 1 }) },
                units: { getChildren: () => [unit] },
            } as unknown as MainScene;
            const system = new UnitSystem(scene);

            (system as unknown as { moveAlongFlowField(u: unknown, t: number): void }).moveAlongFlowField(unit, 500);

            expect(getMovementModifier).toHaveBeenCalledWith(unit.x, unit.y);
            expect(unit.setVelocity).toHaveBeenCalledTimes(1);
            const [vx, vy] = unit.setVelocity.mock.calls[0] as [number, number];
            return Math.hypot(vx, vy);
        };

        const baseSpeed = UNIT_SPEED[UnitType.PIKESMAN];
        expect(runFlow(1.0)).toBeCloseTo(baseSpeed, 4);
        expect(runFlow(1.05)).toBeCloseTo(baseSpeed * 1.05, 4);
        expect(runFlow(1.12)).toBeCloseTo(baseSpeed * 1.12, 4);
        expect(runFlow(1.22)).toBeCloseTo(baseSpeed * 1.22, 4);
        expect(runFlow(0.7)).toBeCloseTo(baseSpeed * 0.7, 4);

        const wedgeCavalryOnPaved = runFlow(1.22, UnitType.CAVALRY, FormationType.WEDGE);
        expect(wedgeCavalryOnPaved).toBeCloseTo(
            UNIT_SPEED[UnitType.CAVALRY] * FORMATION_BONUSES[FormationType.WEDGE].speed * 1.22,
            4,
        );
    });

    it('gracefully falls back to 1.0 terrain modifier in flow-field movement when TerrainSystem omits it', () => {
        const unit = makeFlowUnit();
        const scene = {
            add: { graphics: vi.fn(() => makeGraphics()) },
            time: { now: 500 },
            pathfinder: {
                getFlowDirection: vi.fn(() => ({ x: 1, y: 0 })),
                isBlocked: vi.fn(() => false),
            },
            terrainSystem: {},
            units: { getChildren: () => [unit] },
        } as unknown as MainScene;
        const system = new UnitSystem(scene);

        (system as unknown as { moveAlongFlowField(u: unknown, t: number): void }).moveAlongFlowField(unit, 500);

        const [vx, vy] = unit.setVelocity.mock.calls[0] as [number, number];
        expect(Math.hypot(vx, vy)).toBeCloseTo(UNIT_SPEED[UnitType.PIKESMAN], 4);
    });

    it('preserves fast paved-road Wedge cavalry speed up to MAX_LIQUID_UNIT_SPEED while clamping runaway velocity', () => {
        const liquidCombat = {
            enabled: true,
            getPressure: vi.fn(() => null),
            getContactLineForce: vi.fn(() => null),
            applyAlignment: vi.fn(),
        };
        const scene = {
            add: { graphics: vi.fn(() => makeGraphics()) },
            liquidCombat,
            units: { getChildren: () => [] },
        } as unknown as MainScene;
        const system = new UnitSystem(scene);

        const fastRoadCharge = {
            x: 200,
            y: 200,
            unitType: UnitType.CAVALRY,
            state: UnitState.CHASING,
            body: { enable: true, velocity: { x: 225, y: 0 } },
            getData: vi.fn(() => undefined),
        };
        (system as any).applyLiquidSteering(fastRoadCharge, 500);
        expect(fastRoadCharge.body.velocity.x).toBeCloseTo(225, 4);

        const runawayUnit = {
            x: 200,
            y: 200,
            unitType: UnitType.CAVALRY,
            state: UnitState.CHASING,
            body: { enable: true, velocity: { x: 400, y: 0 } },
            getData: vi.fn(() => undefined),
        };
        (system as any).applyLiquidSteering(runawayUnit, 500);
        expect(runawayUnit.body.velocity.x).toBeCloseTo(MAX_LIQUID_UNIT_SPEED, 4);
    });

    it('tints road-corridor movement paths gold and keeps off-road paths white', () => {
        const renderWithRoadTier = (roadTier: number) => {
            const pathGraphics = makeGraphics();
            const unit = {
                x: 120,
                y: 80,
                unitType: UnitType.CAVALRY,
                path: [{ x: 160, y: 120 }],
                pathStep: 0,
                pathCreatedAt: 900,
                getData: vi.fn((key: string) => (key === 'owner' ? 0 : undefined)),
            };
            const scene = {
                add: { graphics: vi.fn(() => pathGraphics) },
                units: { getChildren: () => [unit] },
                terrainSystem: {
                    getHeightAt: vi.fn(() => TERRAIN_CONFIG.WATER_LEVEL + 0.25),
                    getRoadTierAt: vi.fn(() => roadTier),
                },
            } as unknown as MainScene;
            const system = new UnitSystem(scene);
            (system as unknown as { drawUnitPaths(time: number): void }).drawUnitPaths(1000);
            return pathGraphics.lineStyle.mock.calls.map((c) => c[1]);
        };

        expect(renderWithRoadTier(3)).toEqual([0xfbbf24, 0xfbbf24]);
        expect(renderWithRoadTier(2)).toEqual([0xfbbf24, 0xfbbf24]);
        expect(renderWithRoadTier(1)).toEqual([0xfde68a, 0xfde68a]);
        expect(renderWithRoadTier(0)).toEqual([0xffffff, 0xffffff]);
    });
});
