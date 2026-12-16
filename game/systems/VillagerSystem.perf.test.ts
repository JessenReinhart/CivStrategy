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
            Scenes: {
                Events: {
                    SHUTDOWN: 'shutdown',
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
    VILLAGER_THREAT_SCAN_INTERVAL_MS,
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

function makeGoldMine(x: number, y: number) {
    const data = new Map<string, unknown>([
        ['isGoldMine', true],
        ['isDepleted', false],
        ['goldRemaining', 100],
    ]);
    return {
        x,
        y,
        active: true,
        getData: (k: string) => data.get(k),
        setData: (k: string, v: unknown) => data.set(k, v),
    };
}

function makeUnit(x: number, y: number, owner: number, unitType = 'Infantry') {
    const data = new Map<string, unknown>([
        ['owner', owner],
        ['hp', 100],
        ['unitType', unitType],
    ]);
    return {
        x,
        y,
        active: true,
        getData: (k: string) => data.get(k),
    };
}

function makeVillager(id: string, x: number, y: number, owner = 0): VillagerData {
    const sprite = {
        setTint: vi.fn(),
        clearTint: vi.fn(),
        setTexture: vi.fn(),
        setY: vi.fn(),
        setRotation: vi.fn(),
    };
    const visual = {
        x: 0,
        y: 0,
        setPosition: vi.fn(),
        setDepth: vi.fn(),
        add: vi.fn(),
        getData: vi.fn((k: string) => (k === 'villagerSprite' ? sprite : undefined)),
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

function createHarness(options: {
    buildings?: unknown[];
    units?: unknown[];
    population?: number;
} = {}) {
    const buildings = options.buildings ?? [];
    const units = options.units ?? [];
    const getChildrenSpy = vi.fn(() => buildings);
    const snapshots: TownBellSnapshot[] = [];
    const depositResource = vi.fn();
    const rectDestroy = vi.fn();
    const eventsOff = vi.fn();
    const gameEventsOff = vi.fn();

    const scene: Record<string, unknown> = {
        mapWidth: 2048,
        mapHeight: 2048,
        population: options.population ?? 0,
        buildings: { getChildren: getChildrenSpy },
        units: { getChildren: () => units },
        terrainSystem: { getHeightAt: () => 0, getRoadSpeedMultiplierAt: () => 1.0 },
        pathfinder: {
            findPath: (start: { x: number; y: number }, target: { x: number; y: number }) => [
                { x: start.x, y: start.y },
                { x: target.x, y: target.y },
            ],
        },
        add: {
            rectangle: vi.fn(() => ({ destroy: rectDestroy })),
        },
        soundSystem: { playCivicBell: vi.fn() },
        feedbackSystem: { addNotification: vi.fn() },
        economySystem: { updateStats: vi.fn(), depositResource },
        events: { once: vi.fn(), off: eventsOff },
        game: {
            events: {
                on: vi.fn(),
                off: gameEventsOff,
                emit: vi.fn((ev: string, payload?: unknown) => {
                    if (ev === TOWN_BELL_EVENTS.SNAPSHOT && payload) {
                        snapshots.push(payload as TownBellSnapshot);
                    }
                }),
            },
        },
    };

    const system = new VillagerSystem(scene as never);
    return {
        scene,
        system,
        getChildrenSpy,
        snapshots,
        depositResource,
        rectDestroy,
        eventsOff,
        gameEventsOff,
    };
}

describe('VillagerSystem perf batching, dropsite caching, and teardown (#829)', () => {
    it('batches Town Bell shelter scans and emits exactly one snapshot on ring and one on All Clear', () => {
        const tc = makeBuilding(300, 100, BuildingType.TOWN_CENTER, 0);
        const farm = makeBuilding(120, 100, BuildingType.FARM, 0);
        const { system, getChildrenSpy, snapshots } = createHarness({ buildings: [tc, farm] });

        const villagers = [
            makeVillager('v1', 120, 100, 0),
            makeVillager('v2', 130, 100, 0),
            makeVillager('v3', 140, 100, 0),
            makeVillager('v4', 150, 100, 0),
        ];
        for (const v of villagers) {
            v.jobBuilding = farm as never;
            (system as unknown as { villagers: VillagerData[] }).villagers.push(v);
        }

        // Ring Town Bell for 4 villagers: 1 anchor scan + 1 shelter scan + 1 snapshot anchor scan = 3 (constant, not O(N))
        getChildrenSpy.mockClear();
        snapshots.length = 0;
        system.setTownBellActive(true, 0);
        expect(snapshots).toHaveLength(1);
        expect(snapshots[0]).toEqual({ active: true, shelteredCount: 4, hasStronghold: true });
        expect(getChildrenSpy).toHaveBeenCalledTimes(3);

        // Sound All Clear for 4 villagers: emits exactly 1 snapshot (not 4 + 1 = 5)
        getChildrenSpy.mockClear();
        snapshots.length = 0;
        system.setTownBellActive(false, 0);
        expect(snapshots).toHaveLength(1);
        expect(snapshots[0]).toEqual({ active: false, shelteredCount: 0, hasStronghold: true });
        expect(getChildrenSpy).toHaveBeenCalledTimes(2);
    });

    it('batches raid threat evacuation and auto-resume into a single building scan and single snapshot per scan tick', () => {
        const tc = makeBuilding(40, 100, BuildingType.TOWN_CENTER, 0);
        const raider = makeUnit(260, 100, 1, 'Cavalry');
        const units = [raider];
        const { system, getChildrenSpy, snapshots } = createHarness({ buildings: [tc], units });

        const villagers = [
            makeVillager('vr1', 200, 100, 0),
            makeVillager('vr2', 205, 105, 0),
            makeVillager('vr3', 210, 95, 0),
        ];
        for (const v of villagers) {
            (system as unknown as { villagers: VillagerData[] }).villagers.push(v);
        }

        // Trigger threat scan: 3 villagers evacuate in one tick -> 1 shelter scan + 1 snapshot anchor scan = 2, 1 snapshot
        getChildrenSpy.mockClear();
        snapshots.length = 0;
        system.update(0, VILLAGER_THREAT_SCAN_INTERVAL_MS);
        expect(snapshots).toHaveLength(1);
        expect(snapshots[0].shelteredCount).toBe(3);
        expect(getChildrenSpy).toHaveBeenCalledTimes(2);

        // Move villagers into shelter, remove raider, and let calm window elapse -> all 3 resume with 1 snapshot
        for (const v of villagers) {
            v.x = tc.x;
            v.y = tc.y;
            v.pathStep = v.path?.length ?? 0;
        }
        system.update(1000, 16); // arrive at shelter
        units.length = 0;
        snapshots.length = 0;
        system.update(2000, VILLAGER_SHELTER_CALM_MS + VILLAGER_THREAT_SCAN_INTERVAL_MS);
        expect(snapshots).toHaveLength(1);
        expect(snapshots[0].shelteredCount).toBe(0);
    });

    it('caches gold dropsite across 60Hz carry frames and recovers immediately when the dropsite is destroyed', () => {
        const tc = makeBuilding(0, 0, BuildingType.TOWN_CENTER, 0);
        const mine = makeGoldMine(200, 0);
        const { system, getChildrenSpy, depositResource } = createHarness({ buildings: [tc] });

        const v = makeVillager('vg1', 150, 0, 0);
        v.jobBuilding = mine as never;
        v.state = UnitState.CARRYING;
        v.carryType = 'gold';
        v.carryAmount = 10;
        v.path = [{ x: 150, y: 0 }, { x: 0, y: 0 }] as never;
        v.pathStep = 1;
        (system as unknown as { villagers: VillagerData[] }).villagers.push(v);

        getChildrenSpy.mockClear();
        // First 60Hz tick resolves and caches tc; next 9 ticks reuse cached dropsite with 0 building scans
        for (let i = 0; i < 10; i++) {
            system.update(i * 16, 16);
        }
        expect(getChildrenSpy).toHaveBeenCalledTimes(1);

        // Destroying tc mid-carry immediately invalidates cache and triggers safe cargo recovery
        tc.active = false;
        system.update(200, 16);
        expect(depositResource).toHaveBeenCalledWith(0, 'gold', 10, undefined);
        expect(v.carryAmount).toBe(0);
        expect(v.state).toBe(UnitState.IDLE);
    });

    it('syncs Town Bell snapshots on manual override/destroy and guards double-destroy population decrement', () => {
        const tc = makeBuilding(300, 100, BuildingType.TOWN_CENTER, 0);
        const farm = makeBuilding(120, 100, BuildingType.FARM, 0);
        const { scene, system, snapshots } = createHarness({ buildings: [tc, farm], population: 2 });

        const v1 = makeVillager('vm1', 120, 100, 0);
        const v2 = makeVillager('vm2', 130, 100, 0);
        (system as unknown as { villagers: VillagerData[] }).villagers.push(v1, v2);

        system.setTownBellActive(true, 0);
        snapshots.length = 0;

        // Manual rally on sheltered villager v1 emits updated snapshot (shelteredCount: 1)
        system.sendToRallyPoint(v1, 200, 200);
        expect(snapshots).toHaveLength(1);
        expect(snapshots[0].shelteredCount).toBe(1);

        // Destroying sheltered villager v2 emits updated snapshot (shelteredCount: 0) and decrements population once
        snapshots.length = 0;
        system.destroyVillager(v2);
        expect(scene.population).toBe(1);
        expect(snapshots).toHaveLength(1);
        expect(snapshots[0].shelteredCount).toBe(0);

        // Second destroyVillager(v2) must not decrement population again
        system.destroyVillager(v2);
        expect(scene.population).toBe(1);
    });

    it('clears state, detaches listeners idempotently, and ignores post-destroy calls on destroy()', () => {
        const tc = makeBuilding(300, 100, BuildingType.TOWN_CENTER, 0);
        const { system, eventsOff, gameEventsOff, snapshots } = createHarness({ buildings: [tc] });

        const v = makeVillager('vd1', 120, 100, 0);
        (system as unknown as { villagers: VillagerData[] }).villagers.push(v);
        system.setTownBellActive(true, 0);
        expect(system.getAllVillagers()).toHaveLength(1);
        expect(system.isTownBellActive(0)).toBe(true);

        system.destroy();
        expect(eventsOff).toHaveBeenCalledTimes(1);
        expect(gameEventsOff).toHaveBeenCalledTimes(2);
        expect(system.getAllVillagers()).toHaveLength(0);
        expect(system.isTownBellActive(0)).toBe(false);
        expect(system.getShelteredVillagerCount()).toBe(0);

        // Second destroy() and post-destroy calls are safe no-ops
        snapshots.length = 0;
        system.destroy();
        expect(eventsOff).toHaveBeenCalledTimes(1);
        expect(system.setTownBellActive(true, 0)).toBe(false);
        expect(system.toggleTownBell(0)).toBe(false);
        system.update(1000, 16);
        expect(snapshots).toHaveLength(0);
    });
});
