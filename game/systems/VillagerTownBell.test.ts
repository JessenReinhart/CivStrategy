import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => {
    class MockVector2 {
        constructor(public x = 0, public y = 0) {}
    }
    return {
        default: {
            Math: {
                Vector2: MockVector2,
                Distance: {
                    Between: (ax: number, ay: number, bx: number, by: number) => Math.hypot(bx - ax, by - ay),
                },
                Angle: {
                    Between: (ax: number, ay: number, bx: number, by: number) => Math.atan2(by - ay, bx - ax),
                },
            },
        },
    };
});

vi.mock('../MainScene', () => ({
    MainScene: class {},
}));

import { BuildingType, UnitState, type VillagerData } from '../../types';
import {
    TOWN_BELL_EVENTS,
    VILLAGER_SHELTER_CALM_MS,
    type TownBellSnapshot,
} from '../runtime/VillagerShelterModel';
import { VillagerSystem } from './VillagerSystem';

function makeBuilding(x: number, y: number, type: BuildingType, owner = 0) {
    const data = new Map<string, unknown>([
        ['def', { type }],
        ['owner', owner],
    ]);
    return {
        x,
        y,
        active: true,
        getData: (k: string) => data.get(k),
        setData: (k: string, v: unknown) => data.set(k, v),
    };
}

function makeVillager(id: string, x: number, y: number, owner = 0): VillagerData {
    const sprite = {
        setTint: vi.fn(),
        clearTint: vi.fn(),
        setTexture: vi.fn(),
        setPosition: vi.fn(),
        setRotation: vi.fn(),
    };
    const visual = {
        x: 0,
        y: 0,
        setPosition: vi.fn(),
        setDepth: vi.fn(),
        getData: (k: string) => (k === 'villagerSprite' ? sprite : undefined),
        setData: vi.fn(),
        destroy: vi.fn(),
    };
    return {
        id,
        x,
        y,
        owner,
        state: UnitState.IDLE,
        visual: visual as never,
        path: undefined,
        pathStep: 0,
        jobBuilding: undefined,
        carryAmount: 0,
        carryType: null,
        gatherTimer: 0,
        targetResource: undefined,
    };
}

describe('VillagerSystem Town Bell civic alarm (#667)', () => {
    it('recalls villagers to shelter on Town Bell, holds them during calm, emits snapshots & bell audio, and resumes saved jobs on All Clear', () => {
        const tc = makeBuilding(300, 100, BuildingType.TOWN_CENTER, 0);
        const farm = makeBuilding(120, 100, BuildingType.FARM, 0);
        const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
        const snapshots: TownBellSnapshot[] = [];
        const playCivicBell = vi.fn();
        const addNotification = vi.fn();
        const updateStats = vi.fn();

        const gameEvents = {
            on: (ev: string, fn: (...args: unknown[]) => void) => {
                if (!listeners.has(ev)) listeners.set(ev, new Set());
                listeners.get(ev)!.add(fn);
            },
            off: (ev: string, fn: (...args: unknown[]) => void) => {
                listeners.get(ev)?.delete(fn);
            },
            emit: (ev: string, payload?: unknown) => {
                if (ev === TOWN_BELL_EVENTS.SNAPSHOT && payload) {
                    snapshots.push(payload as TownBellSnapshot);
                }
                listeners.get(ev)?.forEach((fn) => fn(payload));
            },
        };

        const scene = {
            mapWidth: 2048,
            mapHeight: 2048,
            buildings: { getChildren: () => [tc, farm] },
            units: { getChildren: () => [] },
            terrainSystem: { getHeightAt: () => 0, getRoadSpeedMultiplierAt: () => 1.0 },
            pathfinder: {
                findPath: (start: { x: number; y: number }, target: { x: number; y: number }) => [
                    { x: start.x, y: start.y },
                    { x: target.x, y: target.y },
                ],
            },
            soundSystem: { playCivicBell },
            feedbackSystem: { addNotification },
            economySystem: { updateStats, depositResource: vi.fn() },
            events: { once: vi.fn(), off: vi.fn() },
            game: { events: gameEvents },
        };

        const system = new VillagerSystem(scene as never);
        const worker = makeVillager('v_bell_1', 130, 100, 0);
        worker.jobBuilding = farm as never;
        (system as unknown as { villagers: VillagerData[] }).villagers.push(worker);

        // Ring Town Bell via game event
        gameEvents.emit(TOWN_BELL_EVENTS.TOGGLE, { owner: 0 });
        expect(system.isTownBellActive(0)).toBe(true);
        expect(system.isVillagerSeekingShelter(worker.id)).toBe(true);
        expect(playCivicBell).toHaveBeenCalledWith(300, 100, 'alarm');
        expect(addNotification).toHaveBeenCalledWith(
            'Town Bell rung — villagers seeking shelter!',
            'warning',
            4500,
            undefined,
            undefined,
            { x: 300, y: 100 },
        );
        expect(snapshots[snapshots.length - 1]).toEqual({
            active: true,
            shelteredCount: 1,
            hasStronghold: true,
        });

        // Walk worker into Town Center shelter
        for (let i = 0; i < 60; i++) {
            system.update(i * 100, 100);
        }
        expect(system.isVillagerSeekingShelter(worker.id)).toBe(true);

        // Calm period with zero hostiles does NOT release villager while Town Bell is active
        system.update(10_000, VILLAGER_SHELTER_CALM_MS + 2000);
        expect(system.isVillagerSeekingShelter(worker.id)).toBe(true);

        // Sound All Clear -> returns villager to saved farm job and rings calm dawn bell
        playCivicBell.mockClear();
        system.toggleTownBell(0);
        expect(system.isTownBellActive(0)).toBe(false);
        expect(system.isVillagerSeekingShelter(worker.id)).toBe(false);
        expect(worker.jobBuilding).toBe(farm);
        expect(playCivicBell).toHaveBeenCalledWith(300, 100, 'dawn');
        expect(snapshots[snapshots.length - 1]).toEqual({
            active: false,
            shelteredCount: 0,
            hasStronghold: true,
        });

        // destroy() unregisters event listeners cleanly
        system.destroy();
        gameEvents.emit(TOWN_BELL_EVENTS.TOGGLE, { owner: 0 });
        expect(system.isTownBellActive(0)).toBe(false);
    });
});
