import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
    default: {
        Math: {
            Clamp: (value: number, min: number, max: number) => Math.min(max, Math.max(min, value)),
            Angle: {
                RotateTo: (current: number) => current,
                Between: () => 0,
            },
            Distance: { Between: (x1: number, y1: number, x2: number, y2: number) => Math.hypot(x2 - x1, y2 - y1) },
        },
    },
}));

vi.mock('../MainScene', () => ({ MainScene: class {} }));
vi.mock('./FormationSystem', () => ({ FormationSystem: class {} }));

import { UnitState, UnitType, type GameUnit } from '../../types';
import type { MainScene } from '../MainScene';
import { UnitSystem } from './UnitSystem';

function makeUnit(type: UnitType, data: Map<string, unknown>) {
    return {
        x: 100,
        y: 60,
        unitType: type,
        state: UnitState.IDLE,
        path: null as null,
        pathStep: 0,
        body: { setVelocity: vi.fn() },
        visual: { setAlpha: vi.fn() },
        getData: (key: string) => data.get(key),
        setData: (key: string, value: unknown) => {
            data.set(key, value);
            return undefined;
        },
    };
}

function makeSystem(options: { enemies?: unknown[]; gameTime?: number } = {}) {
    const showFloatingText = vi.fn();
    const scene = {
        add: { graphics: vi.fn(() => ({ clear: vi.fn(), setDepth: vi.fn().mockReturnThis() })) },
        units: { getChildren: () => options.enemies ?? [] },
        feedbackSystem: { showFloatingText, showDamageNumber: vi.fn() },
        time: { now: 0, delayedCall: vi.fn() },
        gameTime: options.gameTime ?? 10_000,
    } as unknown as MainScene;
    return { system: new UnitSystem(scene), scene, showFloatingText };
}

describe('UnitSystem ability activation', () => {
    it('refuses an empty-area volley without spending its cooldown and says why', () => {
        const { system, showFloatingText } = makeSystem({ enemies: [] });
        const data = new Map<string, unknown>([
            ['owner', 0],
            ['armor', {}],
        ]);
        const archer = makeUnit(UnitType.ARCHER, data) as unknown as GameUnit;

        expect(system.activateAbility(archer)).toBe(false);
        expect(data.has('abilityCooldown')).toBe(false);
        expect(showFloatingText).toHaveBeenCalledWith(100, 20, 'No enemies in range', '#fca5a5');
    });

    it('activates a valid ability once, then names the recharge instead of re-firing', () => {
        const { system, scene, showFloatingText } = makeSystem();
        const baseArmor = { Hack: 4, Pierce: 2, Crush: 2 };
        const data = new Map<string, unknown>([
            ['owner', 0],
            ['armor', baseArmor],
        ]);
        const pikesman = makeUnit(UnitType.PIKESMAN, data) as unknown as GameUnit;

        expect(system.activateAbility(pikesman)).toBe(true);
        expect(data.get('abilityCooldown')).toBe(10_000);
        expect(data.get('armor')).toEqual({ Hack: 6, Pierce: 3, Crush: 3 });

        const clock = scene as unknown as { time: { now: number }; gameTime: number };
        clock.time.now = 11_000;
        clock.gameTime = 11_000;
        expect(system.activateAbility(pikesman)).toBe(false);
        expect(data.get('abilityCooldown')).toBe(10_000);
        expect(showFloatingText).toHaveBeenCalledWith(100, 20, 'Ability ready in 14s', '#fca5a5');
    });
});
