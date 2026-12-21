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
import type Phaser from 'phaser';

const STUB_SCENE = {
    getData: () => undefined,
    setData: () => {},
} as unknown as Phaser.Scene;

function makeUnit(x: number, y: number, velocity: { x: number; y: number }): GameUnit {
    return {
        scene: STUB_SCENE,
        target: null,
        path: null,
        pathStep: 0,
        pathCreatedAt: 0,
        unitType: UnitType.LEGION,
        state: UnitState.IDLE,
        getData: () => undefined,
        setData: () => undefined,
        x,
        y,
        body: { velocity: { ...velocity }, enable: true },
    } as unknown as GameUnit;
}

function makeSystem(units: GameUnit[]): LiquidCombatSystem {
    const scene = {
        units: { getChildren: () => units },
        stressTestConfig: null,
        peacefulMode: false,
        unitSpatialHash: { query: () => units },
        events: { emit: () => {} },
    } as unknown as MainScene;
    return new LiquidCombatSystem(scene);
}

describe('LiquidCombatSystem alignment radius', () => {
    it('ignores neighbors outside the 30px alignment radius returned by the spatial hash', () => {
        const unit = makeUnit(100, 100, { x: 0, y: 0 });
        const units = [
            unit,
            makeUnit(140, 100, { x: 100, y: 0 }),
            makeUnit(100, 140, { x: 0, y: 100 }),
        ];
        const system = makeSystem(units);

        expect(system.getAlignmentVelocity(unit)).toBeNull();
        system.applyAlignment(unit);

        const body = unit.body as unknown as { velocity: { x: number; y: number } };
        expect(body.velocity.x).toBeCloseTo(0, 5);
        expect(body.velocity.y).toBeCloseTo(0, 5);
    });

    it('still aligns with neighbors inside the 30px alignment radius', () => {
        const unit = makeUnit(100, 100, { x: 0, y: 0 });
        const units = [
            unit,
            makeUnit(125, 100, { x: 100, y: 0 }),
            makeUnit(100, 125, { x: 0, y: 100 }),
        ];
        const system = makeSystem(units);

        expect(system.getAlignmentVelocity(unit)).toEqual({ vx: 50, vy: 50, count: 2 });
    });
});
