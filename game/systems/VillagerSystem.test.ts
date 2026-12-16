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

import {
    computeWorkerMotionPose,
    facingFromMovement,
    resolveBuildingApproachPoint,
    resolveVillagerWorkCadence,
    VILLAGER_CARRY_TRAFFIC_HEAT,
    VILLAGER_ROAD_STAMP_INTERVAL_MS,
    VILLAGER_WALK_TRAFFIC_HEAT,
    VillagerSystem,
} from './VillagerSystem';
import { BuildingType, Season, UnitState } from '../../types';
import {
    VILLAGER_ALL_CLEAR_RADIUS,
    VILLAGER_MANUAL_COMMAND_GRACE_MS,
    VILLAGER_PANIC_TINT,
    VILLAGER_SHELTER_CALM_MS,
    VILLAGER_THREAT_SCAN_INTERVAL_MS,
} from '../runtime/VillagerShelterModel';
import type { VillagerData } from '../../types';
import type { MainScene } from '../MainScene';

const FARM = 'Farm';
const LUMBER_CAMP = 'Lumber Camp';
const TOWN_CENTER = 'Town Center';
const IDLE = 'idle';
const MOVING_TO_WORK = 'moving_to_work';
const MOVING_TO_RALLY = 'moving_to_rally';
const GATHERING = 'gathering';
const CARRYING = 'carrying';

function makeBuilding(type: string, x: number, y: number) {
    const data = new Map<string, unknown>([
        ['def', { type }],
        ['owner', 0],
    ]);
    return {
        x,
        y,
        active: true,
        getData: (key: string) => data.get(key),
        setData: (key: string, value: unknown) => {
            data.set(key, value);
            return value;
        },
    };
}

function makeTree(x: number, y: number) {
    const data = new Map<string, unknown>([
        ['isChopped', false],
        ['isGoldMine', false],
    ]);
    return {
        x,
        y,
        active: true,
        getData: (key: string) => data.get(key),
        setData: (key: string, value: unknown) => {
            data.set(key, value);
            return value;
        },
    };
}

function makeGoldMine(x: number, y: number, goldRemaining: number) {
    const mine = makeTree(x, y);
    mine.setData('isGoldMine', true);
    mine.setData('isDepleted', false);
    mine.setData('goldRemaining', goldRemaining);
    return mine;
}

function makeVillager(x = 0, y = 0): VillagerData {
    return {
        id: 'villager_test',
        x,
        y,
        owner: 0,
        state: IDLE as VillagerData['state'],
        path: undefined,
        pathStep: 0,
        carryAmount: 0,
        carryType: null,
        gatherTimer: 0,
    };
}

function makeScene(
    findPath: ReturnType<typeof vi.fn>,
    trees: ReturnType<typeof makeTree>[] = [],
    depositResource: ReturnType<typeof vi.fn> = vi.fn(),
    buildings: ReturnType<typeof makeBuilding>[] = [],
): MainScene {
    return {
        pathfinder: { findPath },
        treeSpatialHash: { query: () => trees },
        buildings: { getChildren: () => buildings },
        population: 0,
        gameTime: 0,
        economySystem: { depositResource },
        proceduralSound: { playResourceGather: vi.fn() },
    } as unknown as MainScene;
}

describe('VillagerSystem worker path handoff', () => {
    it('starts farm work immediately when a one-point path means already arrived', () => {
        const farm = makeBuilding(FARM, 16, 16);
        const villager = makeVillager(10, 10);
        const findPath = vi.fn(() => [{ x: farm.x, y: farm.y }]);
        const system = new VillagerSystem(makeScene(findPath));

        system.assignJob(villager, farm as never);

        expect(villager.state).toBe(GATHERING);
        expect(villager.carryType).toBe('food');
        expect(villager.targetResource).toBe(farm);
        expect(villager.jobBuilding).toBe(farm);
        expect(farm.getData('assignedWorker')).toBe(villager);
    });

    it('keeps MOVING_TO_WORK when a real multi-point route exists', () => {
        const farm = makeBuilding(FARM, 160, 160);
        const villager = makeVillager(0, 0);
        const findPath = vi.fn(() => [{ x: 0, y: 0 }, { x: 160, y: 160 }]);
        const system = new VillagerSystem(makeScene(findPath));

        system.assignJob(villager, farm as never);

        expect(villager.state).toBe(MOVING_TO_WORK);
        expect(villager.path).toHaveLength(2);
        expect(villager.jobBuilding).toBe(farm);
    });

    it('releases an unreachable job instead of leaving the villager deadlocked', () => {
        const farm = makeBuilding(FARM, 500, 500);
        const villager = makeVillager(0, 0);
        // Pathfinder's no-route sentinel is a one-point path at the start.
        const findPath = vi.fn(() => [{ x: villager.x, y: villager.y }]);
        const system = new VillagerSystem(makeScene(findPath));

        system.assignJob(villager, farm as never);

        expect(villager.state).toBe(IDLE);
        expect(villager.jobBuilding).toBeUndefined();
        expect(farm.getData('assignedWorker')).toBeUndefined();
    });

    it('does not leave an already-arrived rally move stuck in MOVING_TO_RALLY', () => {
        const villager = makeVillager(20, 20);
        const findPath = vi.fn(() => [{ x: 20, y: 20 }]);
        const system = new VillagerSystem(makeScene(findPath));

        system.sendToRallyPoint(villager, 20, 20);

        expect(villager.state).toBe(IDLE);
        expect(villager.rallyPoint).toBeUndefined();
    });

    it('keeps a productive worker assigned when a rally command is unreachable', () => {
        const farm = makeBuilding(FARM, 16, 16);
        const villager = makeVillager(10, 10);
        const findPath = vi.fn()
            .mockReturnValueOnce([{ x: farm.x, y: farm.y }])
            .mockReturnValueOnce([{ x: villager.x, y: villager.y }]);
        const system = new VillagerSystem(makeScene(findPath));

        system.assignJob(villager, farm as never);
        system.sendToRallyPoint(villager, 500, 500);

        expect(villager.state).toBe(GATHERING);
        expect(villager.jobBuilding).toBe(farm);
        expect(villager.targetResource).toBe(farm);
        expect(farm.getData('assignedWorker')).toBe(villager);
    });

    it('releases productive work only after a rally route is accepted', () => {
        const farm = makeBuilding(FARM, 16, 16);
        const villager = makeVillager(10, 10);
        const findPath = vi.fn()
            .mockReturnValueOnce([{ x: farm.x, y: farm.y }])
            .mockReturnValueOnce([{ x: villager.x, y: villager.y }, { x: 500, y: 500 }]);
        const system = new VillagerSystem(makeScene(findPath));

        system.assignJob(villager, farm as never);
        system.sendToRallyPoint(villager, 500, 500);

        expect(villager.state).toBe(MOVING_TO_RALLY);
        expect(villager.path).toHaveLength(2);
        expect(villager.jobBuilding).toBeUndefined();
        expect(farm.getData('assignedWorker')).toBeUndefined();
    });
});

describe('facingFromMovement', () => {
    it('uses four cardinal views based on the dominant travel axis', () => {
        expect(facingFromMovement(10, 1)).toBe('east');
        expect(facingFromMovement(-10, 1)).toBe('west');
        expect(facingFromMovement(1, 10)).toBe('south');
        expect(facingFromMovement(1, -10)).toBe('north');
    });
});

describe('VillagerSystem resource production', () => {
    it('deposits a full lumber carry into the player resource pipeline', () => {
        const camp = makeBuilding(LUMBER_CAMP, 0, 0);
        const tree = makeTree(10, 0);
        const villager = makeVillager(0, 0);
        const depositResource = vi.fn();
        const findPath = vi.fn((_start, end) => [{ x: end.x, y: end.y }]);
        const system = new VillagerSystem(makeScene(findPath, [tree], depositResource));

        // This test constructs the villager without spawnVillager() to avoid Phaser
        // rendering dependencies, so register it with the system's update set explicitly.
        (system as unknown as { villagers: VillagerData[] }).villagers.push(villager);
        system.assignJob(villager, camp as never);
        expect(villager.state).toBe(GATHERING);
        expect(villager.carryType).toBe('wood');

        // The opening-economy balance uses a 20-wood load at 2 wood per
        // gather tick. Drive one complete gather -> carry -> deposit cycle.
        for (let i = 0; i < 10; i++) {
            system.update(i * 2500, 2500);
        }

        expect(depositResource).toHaveBeenCalledTimes(1);
        expect(depositResource).toHaveBeenCalledWith(0, 'wood', 20, camp);
        expect(villager.carryAmount).toBe(0);
        expect(villager.state).toBe(GATHERING);
        expect(villager.jobBuilding).toBe(camp);
    });

    it('keeps a full load bound to its dropsite until a blocked return route recovers', () => {
        const camp = makeBuilding(LUMBER_CAMP, 0, 0);
        const tree = makeTree(100, 0);
        const villager = makeVillager(0, 0);
        const depositResource = vi.fn();
        const findPath = vi.fn(() => [{ x: tree.x, y: tree.y }])
            .mockReturnValueOnce([{ x: camp.x, y: camp.y }])
            .mockReturnValueOnce([{ x: tree.x, y: tree.y }])
            .mockImplementationOnce(() => [{ x: villager.x, y: villager.y }])
            .mockReturnValueOnce([{ x: camp.x, y: camp.y }]);
        const system = new VillagerSystem(makeScene(findPath, [tree], depositResource));

        (system as unknown as { villagers: VillagerData[] }).villagers.push(villager);
        system.assignJob(villager, camp as never);
        villager.x = tree.x;
        villager.y = tree.y;
        villager.path = undefined;
        villager.pathStep = 0;
        villager.carryAmount = 18;
        villager.gatherTimer = 0;

        system.update(0, 2500);

        expect(villager.state).toBe(CARRYING);
        expect(villager.carryAmount).toBe(20);
        expect(villager.carryType).toBe('wood');
        expect(villager.jobBuilding).toBe(camp);
        expect(camp.getData('assignedWorker')).toBe(villager);
        expect(system.getIdleVillagers(0)).not.toContain(villager);
        expect(depositResource).not.toHaveBeenCalled();

        system.update(500, 500);

        expect(depositResource).toHaveBeenCalledTimes(1);
        expect(depositResource).toHaveBeenCalledWith(0, 'wood', 20, camp);
        expect(villager.carryAmount).toBe(0);
        expect(villager.jobBuilding).toBe(camp);
        expect(villager.state).toBe(GATHERING);
    });

    it('recovers a carried load when its assigned dropsite is destroyed', () => {
        const camp = makeBuilding(LUMBER_CAMP, 0, 0);
        const villager = makeVillager(100, 0);
        const depositResource = vi.fn();
        const findPath = vi.fn();
        const system = new VillagerSystem(makeScene(findPath, [], depositResource));

        (system as unknown as { villagers: VillagerData[] }).villagers.push(villager);
        villager.jobBuilding = camp as never;
        villager.state = CARRYING as VillagerData['state'];
        villager.carryType = 'wood';
        villager.carryAmount = 12;
        villager.path = [{ x: camp.x, y: camp.y }] as never;
        villager.pathStep = 0;
        camp.active = false;

        system.update(0, 16);

        expect(depositResource).toHaveBeenCalledTimes(1);
        expect(depositResource).toHaveBeenCalledWith(0, 'wood', 12, undefined);
        expect(findPath).not.toHaveBeenCalled();
        expect(villager.carryAmount).toBe(0);
        expect(villager.carryType).toBeNull();
        expect(villager.jobBuilding).toBeUndefined();
        expect(villager.path).toBeUndefined();
        expect(villager.state).toBe(IDLE);
        expect(system.getIdleVillagers(0)).toContain(villager);

        system.update(16, 500);
        expect(depositResource).toHaveBeenCalledTimes(1);
    });

    it('returns a final partial gold load when the source exhausts before carry capacity', () => {
        const townCenter = makeBuilding(TOWN_CENTER, 0, 0);
        const mine = makeGoldMine(10, 0, 1);
        const villager = makeVillager(0, 0);
        const depositResource = vi.fn();
        const findPath = vi.fn((_start, end) => [{ x: end.x, y: end.y }]);
        const system = new VillagerSystem(makeScene(findPath, [mine], depositResource));

        (system as unknown as { villagers: VillagerData[] }).villagers.push(villager);
        system.assignJob(villager, townCenter as never);
        expect(villager.state).toBe(GATHERING);
        expect(villager.carryType).toBe('gold');

        // Mine's final unit is gathered into a partial load. The following tick
        // observes depletion and must return that already-consumed gold instead
        // of letting abortJob discard it.
        system.update(0, 2500);
        expect(mine.getData('goldRemaining')).toBe(0);
        expect(mine.getData('isDepleted')).toBe(true);
        expect(villager.carryAmount).toBe(1);
        expect(depositResource).not.toHaveBeenCalled();

        system.update(2500, 1);

        expect(depositResource).toHaveBeenCalledTimes(1);
        expect(depositResource).toHaveBeenCalledWith(0, 'gold', 1, townCenter);
        expect(villager.carryAmount).toBe(0);
        expect(villager.state).toBe(IDLE);

        system.update(2501, 500);
        expect(depositResource).toHaveBeenCalledTimes(1);
    });

    it('hauls gold mined from an assigned gold mine back to the nearest Town Center and loops until depleted', () => {
        const townCenter = makeBuilding(TOWN_CENTER, 0, 0);
        const mine = makeGoldMine(100, 0, 20);
        const villager = makeVillager(100, 0);
        const depositResource = vi.fn();
        const findPath = vi.fn((start: { x: number; y: number }, end: { x: number; y: number }) => (
            Math.hypot(end.x - start.x, end.y - start.y) <= 20
                ? [{ x: end.x, y: end.y }]
                : [{ x: start.x, y: start.y }, { x: end.x, y: end.y }]
        ));
        const system = new VillagerSystem(makeScene(findPath, [mine], depositResource, [townCenter]));

        (system as unknown as { villagers: VillagerData[] }).villagers.push(villager);
        system.assignJob(villager, mine as never);
        expect(villager.state).toBe(GATHERING);
        expect(villager.jobBuilding).toBe(mine);
        expect(villager.targetResource).toBe(mine);

        // Gather a full 4-gold load at the mine (4 ticks x 2500ms).
        for (let i = 0; i < 4; i++) {
            system.update(i * 2500, 2500);
        }

        // Must carry back to the Town Center rather than depositing on top of the mine.
        expect(villager.state).toBe(CARRYING);
        expect(villager.carryAmount).toBe(4);
        expect(depositResource).not.toHaveBeenCalled();
        expect(villager.path?.[villager.path.length - 1]).toEqual({ x: townCenter.x, y: townCenter.y });

        // Walk back to the Town Center and deposit.
        let t = 10000;
        while (t < 20000 && depositResource.mock.calls.length === 0) {
            system.update(t, 16);
            t += 16;
        }

        expect(depositResource).toHaveBeenCalledTimes(1);
        expect(depositResource).toHaveBeenCalledWith(0, 'gold', 4, townCenter);
        expect(villager.carryAmount).toBe(0);
        expect(villager.state).toBe(GATHERING);
        expect(villager.jobBuilding).toBe(mine);
        expect(mine.getData('assignedWorker')).toBe(villager);
        expect(villager.path?.[villager.path.length - 1]).toEqual({ x: mine.x, y: mine.y });
    });

    it('clears the gold mine assignment after delivering the final partial load from a depleted mine', () => {
        const townCenter = makeBuilding(TOWN_CENTER, 0, 0);
        const mine = makeGoldMine(10, 0, 2);
        const villager = makeVillager(10, 0);
        const depositResource = vi.fn();
        const findPath = vi.fn((_start, end) => [{ x: end.x, y: end.y }]);
        const system = new VillagerSystem(makeScene(findPath, [mine], depositResource, [townCenter]));

        (system as unknown as { villagers: VillagerData[] }).villagers.push(villager);
        system.assignJob(villager, mine as never);

        system.update(0, 2500);
        system.update(2500, 2500);
        expect(mine.getData('isDepleted')).toBe(true);
        expect(villager.carryAmount).toBe(2);

        // Next tick sees depletion, delivers partial load to TC, and frees the villager.
        system.update(5000, 1);
        expect(depositResource).toHaveBeenCalledTimes(1);
        expect(depositResource).toHaveBeenCalledWith(0, 'gold', 2, townCenter);
        expect(villager.state).toBe(IDLE);
        expect(villager.jobBuilding).toBeUndefined();
        expect(mine.getData('assignedWorker')).toBeUndefined();
    });

    it('relays a miner to the nearest live mine after the assigned mine runs dry', () => {
        const townCenter = makeBuilding(TOWN_CENTER, 0, 0);
        const dryMine = makeGoldMine(10, 0, 1);
        const nextMine = makeGoldMine(60, 0, 40);
        const villager = makeVillager(10, 0);
        const depositResource = vi.fn();
        const findPath = vi.fn((start: { x: number; y: number }, end: { x: number; y: number }) => (
            Math.hypot(end.x - start.x, end.y - start.y) <= 20
                ? [{ x: end.x, y: end.y }]
                : [{ x: start.x, y: start.y }, { x: end.x, y: end.y }]
        ));
        const system = new VillagerSystem(makeScene(findPath, [dryMine, nextMine], depositResource, [townCenter]));

        (system as unknown as { villagers: VillagerData[] }).villagers.push(villager);
        system.assignJob(villager, dryMine as never);

        system.update(0, 2500);
        expect(dryMine.getData('isDepleted')).toBe(true);
        expect(villager.carryAmount).toBe(1);

        // The partial load is delivered, then the worker must keep mining gold
        // at the next live node instead of joining the idle pool.
        system.update(2500, 1);
        expect(depositResource).toHaveBeenCalledWith(0, 'gold', 1, townCenter);
        expect(villager.jobBuilding).toBe(nextMine);
        expect(villager.targetResource).toBe(nextMine);
        expect(villager.carryType).toBe('gold');
        expect(villager.state).toBe(GATHERING);
        expect(dryMine.getData('assignedWorker')).toBeUndefined();
        expect(nextMine.getData('assignedWorker')).toBe(villager);
        expect(system.getIdleVillagers(0)).not.toContain(villager);
    });

    it('recovers carried gold when the owning Town Center is destroyed mid-return', () => {
        const townCenter = makeBuilding(TOWN_CENTER, 0, 0);
        const mine = makeGoldMine(100, 0, 50);
        const villager = makeVillager(50, 0);
        const depositResource = vi.fn();
        const findPath = vi.fn();
        const system = new VillagerSystem(makeScene(findPath, [mine], depositResource, [townCenter]));

        (system as unknown as { villagers: VillagerData[] }).villagers.push(villager);
        villager.jobBuilding = mine as never;
        mine.setData('assignedWorker', villager);
        villager.state = CARRYING as VillagerData['state'];
        villager.carryType = 'gold';
        villager.carryAmount = 5;
        villager.path = [{ x: townCenter.x, y: townCenter.y }] as never;
        villager.pathStep = 0;
        townCenter.active = false;

        system.update(0, 16);

        expect(depositResource).toHaveBeenCalledTimes(1);
        expect(depositResource).toHaveBeenCalledWith(0, 'gold', 5, undefined);
        expect(villager.state).toBe(IDLE);
        expect(villager.jobBuilding).toBeUndefined();
    });

    it('deposits carried resources and returns the worker to the idle pool on releaseWorkerFromBuilding', () => {
        const camp = makeBuilding(LUMBER_CAMP, 100, 100);
        const villager = makeVillager(80, 100);
        const depositResource = vi.fn();
        const system = new VillagerSystem(makeScene(vi.fn(), [], depositResource, [camp]));

        (system as unknown as { villagers: VillagerData[] }).villagers.push(villager);
        villager.jobBuilding = camp as never;
        villager.targetResource = { active: true } as never;
        villager.path = [{ x: 100, y: 100 }] as never;
        villager.pathStep = 1;
        villager.state = CARRYING as VillagerData['state'];
        villager.carryType = 'wood';
        villager.carryAmount = 6;

        system.releaseWorkerFromBuilding(villager);

        expect(depositResource).toHaveBeenCalledTimes(1);
        expect(depositResource).toHaveBeenCalledWith(0, 'wood', 6, undefined);
        expect(villager.carryAmount).toBe(0);
        expect(villager.carryType).toBeNull();
        expect(villager.jobBuilding).toBeUndefined();
        expect(villager.targetResource).toBeUndefined();
        expect(villager.path).toBeUndefined();
        expect(villager.pathStep).toBe(0);
        expect(villager.state).toBe(IDLE);
        expect(system.getIdleVillagers(0)).toContain(villager);
    });

    it('routes gold miners to a closer player Market dropsite while ignoring enemy Markets', () => {
        const distantTc = makeBuilding(TOWN_CENTER, 0, 0);
        const nearbyPlayerMarket = makeBuilding('Market', 280, 0);
        const closerEnemyMarket = makeBuilding('Market', 295, 0);
        closerEnemyMarket.setData('owner', 1);
        const mine = makeGoldMine(300, 0, 50);
        const villager = makeVillager(290, 0);
        const depositResource = vi.fn();
        const findPath = vi.fn();
        const system = new VillagerSystem(
            makeScene(findPath, [mine], depositResource, [distantTc, nearbyPlayerMarket, closerEnemyMarket]),
        );

        (system as unknown as { villagers: VillagerData[] }).villagers.push(villager);
        villager.jobBuilding = mine as never;
        mine.setData('assignedWorker', villager);
        villager.state = CARRYING as VillagerData['state'];
        villager.carryType = 'gold';
        villager.carryAmount = 10;

        // Villager is 10px from nearbyPlayerMarket (< 20px deposit threshold) and 290px from distantTc.
        system.update(0, 600);

        expect(depositResource).toHaveBeenCalledTimes(1);
        expect(depositResource).toHaveBeenCalledWith(0, 'gold', 10, nearbyPlayerMarket);
        expect(findPath).toHaveBeenCalledWith(expect.objectContaining({ x: 290, y: 0 }), expect.objectContaining({ x: 300, y: 0 }));
    });
});

describe('VillagerSystem Living City integration', () => {
    it('routes workers and carry drop-offs to road-facing building entrance points when present', () => {
        const camp = makeBuilding(LUMBER_CAMP, 100, 100);
        camp.setData('entrancePoint', { x: 124, y: 112 });
        const noEntranceFarm = makeBuilding(FARM, 40, 60);

        expect(resolveBuildingApproachPoint(camp as never)).toEqual({ x: 124, y: 112 });
        expect(resolveBuildingApproachPoint(noEntranceFarm as never)).toEqual({ x: 40, y: 60 });

        const villager = makeVillager(10, 10);
        const findPath = vi.fn(() => [{ x: 10, y: 10 }, { x: 124, y: 112 }]);
        const system = new VillagerSystem(makeScene(findPath, [], vi.fn(), [camp]));

        system.assignJob(villager, camp as never);
        expect(findPath).toHaveBeenCalledWith(
            expect.objectContaining({ x: 10, y: 10 }),
            expect.objectContaining({ x: 124, y: 112 }),
        );

        // Returning with cargo deposits immediately upon reaching the entrance point (<20px)
        const depositResource = vi.fn();
        const dropSystem = new VillagerSystem(makeScene(vi.fn(), [], depositResource, [camp]));
        const carrier = makeVillager(120, 110); // 4.5px from entrance (124, 112), 22.4px from center (100, 100)
        (dropSystem as unknown as { villagers: VillagerData[] }).villagers.push(carrier);
        carrier.jobBuilding = camp as never;
        carrier.state = CARRYING as VillagerData['state'];
        carrier.carryType = 'wood';
        carrier.carryAmount = 10;

        dropSystem.update(0, 600);
        expect(depositResource).toHaveBeenCalledWith(0, 'wood', 10, camp);
    });

    it('stamps throttled emergent road traffic with heavier heat while carrying cargo', () => {
        const recordTrafficAt = vi.fn();
        const scene = makeScene(vi.fn());
        (scene as unknown as Record<string, unknown>).terrainSystem = {
            getHeightAt: () => 0,
            getRoadSpeedMultiplierAt: () => 1.0,
            emergentRoads: { recordTrafficAt },
        };

        const system = new VillagerSystem(scene);
        const walker = makeVillager(0, 0);
        walker.state = MOVING_TO_WORK as VillagerData['state'];
        walker.path = [{ x: 200, y: 0 }] as never;
        walker.pathStep = 0;

        const carrier = makeVillager(0, 50);
        carrier.id = 'villager_carrier';
        carrier.state = CARRYING as VillagerData['state'];
        carrier.path = [{ x: 200, y: 50 }] as never;
        carrier.pathStep = 0;

        (system as unknown as { villagers: VillagerData[] }).villagers.push(walker, carrier);

        // Below throttle interval: no traffic stamped yet
        system.update(0, VILLAGER_ROAD_STAMP_INTERVAL_MS - 100);
        expect(recordTrafficAt).not.toHaveBeenCalled();

        // Crossing throttle interval stamps both walker and carrier with distinct weights
        system.update(VILLAGER_ROAD_STAMP_INTERVAL_MS, 150);
        expect(recordTrafficAt).toHaveBeenCalledTimes(2);
        expect(recordTrafficAt).toHaveBeenNthCalledWith(1, expect.any(Number), expect.any(Number), VILLAGER_WALK_TRAFFIC_HEAT);
        expect(recordTrafficAt).toHaveBeenNthCalledWith(2, expect.any(Number), expect.any(Number), VILLAGER_CARRY_TRAFFIC_HEAT);
        expect(VILLAGER_CARRY_TRAFFIC_HEAT).toBeGreaterThan(VILLAGER_WALK_TRAFFIC_HEAT);
    });

    it('modulates farm harvest and nocturnal work cadence deterministically while preserving daylight Summer baseline', () => {
        expect(resolveVillagerWorkCadence({})).toEqual({ moveSpeedMultiplier: 1, gatherRateMultiplier: 1 });
        expect(resolveVillagerWorkCadence({ carryType: 'food', season: Season.SUMMER, sunIntensity: 0.9 })).toEqual({
            moveSpeedMultiplier: 1,
            gatherRateMultiplier: 1,
        });

        const autumnFarm = resolveVillagerWorkCadence({ carryType: 'food', season: Season.AUTUMN, sunIntensity: 0.9 });
        const winterFarm = resolveVillagerWorkCadence({ carryType: 'food', season: Season.WINTER, sunIntensity: 0.9 });
        const nightWood = resolveVillagerWorkCadence({ carryType: 'wood', season: Season.SUMMER, sunIntensity: 0.0 });

        expect(autumnFarm.gatherRateMultiplier).toBeGreaterThan(1.1);
        expect(winterFarm.gatherRateMultiplier).toBeLessThan(0.9);
        expect(winterFarm.moveSpeedMultiplier).toBeLessThan(1.0);
        expect(nightWood.moveSpeedMultiplier).toBeLessThan(1.0);
        expect(nightWood.gatherRateMultiplier).toBeLessThan(1.0);

        // Live farm gathering progresses faster in Autumn than Winter for identical elapsed delta
        const runFarmGather = (season: Season): number => {
            const farm = makeBuilding(FARM, 0, 0);
            const scene = makeScene(vi.fn(() => [{ x: 0, y: 0 }]), [], vi.fn(), [farm]);
            (scene as unknown as Record<string, unknown>).currentSeason = season;
            const sys = new VillagerSystem(scene);
            const v = makeVillager(0, 0);
            (sys as unknown as { villagers: VillagerData[] }).villagers.push(v);
            sys.assignJob(v, farm as never);
            sys.update(0, 2300);
            return v.carryAmount;
        };

        expect(runFarmGather(Season.AUTUMN)).toBeGreaterThan(runFarmGather(Season.WINTER));
    });

    it('applies deterministic walk bob and gather sway and resets pose when idle', () => {
        expect(computeWorkerMotionPose('idle', 500, false)).toEqual({ offsetY: 0, rotation: 0 });
        const walkPose = computeWorkerMotionPose('walk', 150, false);
        const gatherPose = computeWorkerMotionPose('gather', 180, false);
        expect(walkPose.offsetY).toBeLessThan(0);
        expect(Math.abs(gatherPose.rotation)).toBeGreaterThan(0);

        const setY = vi.fn();
        const setRotation = vi.fn();
        const visualData = new Map<string, unknown>([
            ['villagerSprite', { setY, setRotation, setTexture: vi.fn() }],
            ['villagerFacing', 'east'],
        ]);
        const mockVisual = {
            getData: (k: string) => visualData.get(k),
            setData: (k: string, val: unknown) => { visualData.set(k, val); },
            setPosition: vi.fn(),
            setDepth: vi.fn(),
        };

        const scene = makeScene(vi.fn());
        (scene as unknown as Record<string, unknown>).terrainSystem = {
            getHeightAt: () => 0,
            getRoadSpeedMultiplierAt: () => 1.0,
        };
        const system = new VillagerSystem(scene);
        const villager = makeVillager(0, 0);
        villager.visual = mockVisual as never;
        villager.state = MOVING_TO_WORK as VillagerData['state'];
        villager.path = [{ x: 200, y: 0 }] as never;
        villager.pathStep = 0;
        (system as unknown as { villagers: VillagerData[] }).villagers.push(villager);

        system.update(0, 120);
        expect(setY).toHaveBeenCalled();
        expect(setRotation).toHaveBeenCalled();

        // Transitioning to idle resets child sprite transform cleanly
        setY.mockClear();
        setRotation.mockClear();
        villager.path = undefined;
        villager.state = IDLE as VillagerData['state'];
        system.update(120, 100);
        expect(setY).toHaveBeenCalledWith(0);
        expect(setRotation).toHaveBeenCalledWith(0);
    });

    it('deposits immediately from building center even when entrancePoint is offset and falls back if entrance is unreachable', () => {
        const depositResource = vi.fn();
        const camp = {
            x: 100,
            y: 100,
            active: true,
            getData: (k: string) => {
                if (k === 'type') return 'Lumber Camp';
                if (k === 'owner') return 0;
                if (k === 'entrancePoint') return { x: 132, y: 100 };
                return undefined;
            },
            setData: vi.fn(),
        };
        const findPath = vi.fn((_start: { x: number; y: number }, target: { x: number; y: number }) => {
            // Simulate entrancePoint blocked, center reachable
            if (target.x === 132 && target.y === 100) return [];
            return [{ x: 10, y: 10 }, { x: target.x, y: target.y }];
        });
        const scene = makeScene(findPath, [], depositResource, [camp]);
        const system = new VillagerSystem(scene);

        // 1. Villager standing at building center (100, 100) with offset entrancePoint (132, 100) deposits immediately
        const carrier = makeVillager(100, 100);
        carrier.jobBuilding = camp as never;
        carrier.carryType = 'wood';
        carrier.carryAmount = 20;
        carrier.state = CARRYING as VillagerData['state'];
        (system as unknown as { resumeCarryToDropsite: (v: VillagerData) => void }).resumeCarryToDropsite(carrier);
        expect(depositResource).toHaveBeenCalledWith(0, 'wood', 20, camp);
        expect(carrier.carryAmount).toBe(0);

        // 2. When entrancePoint is unreachable, pathToBuilding falls back to building center
        const walker = makeVillager(0, 0);
        system.assignJob(walker, camp as never);
        expect(findPath).toHaveBeenCalledWith(expect.objectContaining({ x: 0, y: 0 }), expect.objectContaining({ x: 132, y: 100 }));
        expect(findPath).toHaveBeenCalledWith(expect.objectContaining({ x: 0, y: 0 }), expect.objectContaining({ x: 100, y: 100 }));
        expect(walker.jobBuilding).toBe(camp);
    });
});

describe('VillagerSystem — raid evasion, shelter-seeking & post-raid recovery', () => {
    function makeMilitaryUnit(x: number, y: number, owner: number, unitType = 'Swordsman', hp = 100) {
        const data: Record<string, unknown> = { owner, unitType, hp };
        return {
            x,
            y,
            active: true,
            getData: (k: string) => data[k],
            setData: (k: string, v: unknown) => { data[k] = v; },
        };
    }

    function makeShelterBuilding(x: number, y: number, type: BuildingType, owner = 0) {
        const data: Record<string, unknown> = {
            owner,
            def: { type, width: 64, height: 64 },
            type,
        };
        return {
            x,
            y,
            active: true,
            getData: (k: string) => data[k],
            setData: (k: string, v: unknown) => { data[k] = v; },
        };
    }

    function makeMockVisualWithTint() {
        const setTint = vi.fn();
        const clearTint = vi.fn();
        const sprite = {
            setY: vi.fn(),
            setRotation: vi.fn(),
            setTexture: vi.fn(),
            setTint,
            clearTint,
        };
        const data: Record<string, unknown> = { villagerSprite: sprite, villagerFacing: 'south' };
        const visual = {
            getData: (k: string) => data[k],
            setData: (k: string, v: unknown) => { data[k] = v; },
            setPosition: vi.fn(),
            setDepth: vi.fn(),
            add: vi.fn(),
            destroy: vi.fn(),
        };
        return { visual, setTint, clearTint };
    }

    it('evacuates threatened worker to Town Center, applies panic tint, deposits cargo on arrival, and resumes workplace after all-clear', () => {
        const depositResource = vi.fn();
        const townCenter = makeShelterBuilding(40, 100, BuildingType.TOWN_CENTER, 0);
        const farm = makeShelterBuilding(220, 100, BuildingType.FARM, 0);
        const raider = makeMilitaryUnit(280, 100, 1, 'Cavalry');

        const findPath = vi.fn((start: { x: number; y: number }, target: { x: number; y: number }) => [
            { x: start.x, y: start.y },
            { x: target.x, y: target.y },
        ]);

        const scene = makeScene(findPath, [], depositResource, [townCenter, farm]);
        (scene as unknown as Record<string, unknown>).units = { getChildren: () => [raider] };
        (scene as unknown as Record<string, unknown>).terrainSystem = { getHeightAt: () => 0, getRoadSpeedMultiplierAt: () => 1.0 };

        const system = new VillagerSystem(scene);
        const { visual, setTint, clearTint } = makeMockVisualWithTint();
        const worker = makeVillager(220, 100);
        worker.visual = visual as never;
        worker.jobBuilding = farm as never;
        worker.carryType = 'food';
        worker.carryAmount = 12;
        worker.state = 'working' as VillagerData['state'];
        (system as unknown as { villagers: VillagerData[] }).villagers.push(worker);

        // Trigger throttled raid scan -> worker begins fleeing to Town Center
        system.update(0, VILLAGER_THREAT_SCAN_INTERVAL_MS);
        expect(system.isVillagerSeekingShelter(worker.id)).toBe(true);
        expect(system.getShelteredVillagerCount(0)).toBe(1);
        expect(setTint).toHaveBeenCalledWith(VILLAGER_PANIC_TINT);
        expect(system.getIdleVillagers(0)).toHaveLength(0);

        // Advance worker to shelter arrival
        worker.x = townCenter.x;
        worker.y = townCenter.y;
        worker.pathStep = worker.path!.length;
        system.update(VILLAGER_THREAT_SCAN_INTERVAL_MS, 50);

        // Carried cargo is safely deposited at dropsite stronghold on arrival
        expect(depositResource).toHaveBeenCalledWith(0, 'food', 12, townCenter);
        expect(worker.carryAmount).toBe(0);
        expect(system.isVillagerSeekingShelter(worker.id)).toBe(true);
        expect(system.getIdleVillagers(0)).toHaveLength(0);

        // Move raider outside all-clear radius and advance past calm window
        raider.x = townCenter.x + VILLAGER_ALL_CLEAR_RADIUS + 80;
        const steps = Math.ceil(VILLAGER_SHELTER_CALM_MS / VILLAGER_THREAT_SCAN_INTERVAL_MS) + 1;
        for (let i = 0; i < steps; i++) {
            system.update(1000 + i * VILLAGER_THREAT_SCAN_INTERVAL_MS, VILLAGER_THREAT_SCAN_INTERVAL_MS);
        }

        // Worker clears panic tint and automatically resumes prior farm workplace
        expect(system.isVillagerSeekingShelter(worker.id)).toBe(false);
        expect(system.getShelteredVillagerCount(0)).toBe(0);
        expect(clearTint).toHaveBeenCalled();
        expect(worker.jobBuilding).toBe(farm);
        expect(worker.state).toBe(MOVING_TO_WORK);
    });

    it('immediately respects explicit player commands during a raid for the manual grace window', () => {
        const townCenter = makeShelterBuilding(40, 100, BuildingType.TOWN_CENTER, 0);
        const raider = makeMilitaryUnit(250, 100, 1);
        const findPath = vi.fn((start: { x: number; y: number }, target: { x: number; y: number }) => [
            { x: start.x, y: start.y },
            { x: target.x, y: target.y },
        ]);

        const scene = makeScene(findPath, [], vi.fn(), [townCenter]);
        (scene as unknown as Record<string, unknown>).units = { getChildren: () => [raider] };
        (scene as unknown as Record<string, unknown>).terrainSystem = { getHeightAt: () => 0, getRoadSpeedMultiplierAt: () => 1.0 };

        const system = new VillagerSystem(scene);
        const { visual, clearTint } = makeMockVisualWithTint();
        const worker = makeVillager(200, 100);
        worker.visual = visual as never;
        (system as unknown as { villagers: VillagerData[] }).villagers.push(worker);

        // Raider triggers shelter flight
        system.update(0, VILLAGER_THREAT_SCAN_INTERVAL_MS);
        expect(system.isVillagerSeekingShelter(worker.id)).toBe(true);

        // Player manually orders worker to rally point -> immediately overrides shelter
        system.sendToRallyPoint(worker, 260, 140);
        expect(system.isVillagerSeekingShelter(worker.id)).toBe(false);
        expect(clearTint).toHaveBeenCalled();

        // Subsequent scan within grace window must NOT fight the player's command
        system.update(VILLAGER_THREAT_SCAN_INTERVAL_MS, VILLAGER_THREAT_SCAN_INTERVAL_MS);
        expect(system.isVillagerSeekingShelter(worker.id)).toBe(false);

        // Once grace expires while still beside the raider, auto-shelter re-engages
        system.update(VILLAGER_MANUAL_COMMAND_GRACE_MS + 100, VILLAGER_MANUAL_COMMAND_GRACE_MS + 100);
        expect(system.isVillagerSeekingShelter(worker.id)).toBe(true);
    });

    it('also triggers panic evacuation for enemy AI villagers when player soldiers raid an enemy town', () => {
        const enemyTc = makeShelterBuilding(600, 100, BuildingType.TOWN_CENTER, 1);
        const playerSoldier = makeMilitaryUnit(450, 100, 0, 'Knight');
        const findPath = vi.fn((start: { x: number; y: number }, target: { x: number; y: number }) => [
            { x: start.x, y: start.y },
            { x: target.x, y: target.y },
        ]);

        const scene = makeScene(findPath, [], vi.fn(), [enemyTc]);
        (scene as unknown as Record<string, unknown>).units = { getChildren: () => [playerSoldier] };
        (scene as unknown as Record<string, unknown>).terrainSystem = { getHeightAt: () => 0, getRoadSpeedMultiplierAt: () => 1.0 };

        const system = new VillagerSystem(scene);
        const enemyWorker = makeVillager(500, 100);
        enemyWorker.owner = 1;
        (system as unknown as { villagers: VillagerData[] }).villagers.push(enemyWorker);

        system.update(0, VILLAGER_THREAT_SCAN_INTERVAL_MS);
        expect(system.isVillagerSeekingShelter(enemyWorker.id)).toBe(true);
        expect(system.getShelteredVillagerCount(1)).toBe(1);
        expect(system.getShelteredVillagerCount(0)).toBe(0);
    });

    it('deduplicates steady-state idle sprite pose writes and updates immediately on walk (#743)', () => {
        const setY = vi.fn();
        const setRotation = vi.fn();
        const setTexture = vi.fn();
        const sprite = { setY, setRotation, setTexture };
        const data = new Map<string, unknown>([
            ['villagerSprite', sprite],
            ['villagerFacing', 'south'],
        ]);
        const visual = {
            setPosition: vi.fn().mockReturnThis(),
            setDepth: vi.fn().mockReturnThis(),
            getData: vi.fn((k: string) => data.get(k)),
            setData: vi.fn((k: string, v: unknown) => { data.set(k, v); }),
        };
        const scene = makeScene(vi.fn(() => null), [], vi.fn(), []);
        (scene as unknown as Record<string, unknown>).terrainSystem = {
            getHeightAt: () => 0,
            getRoadSpeedMultiplierAt: () => 1.0,
        };
        const system = new VillagerSystem(scene);
        const worker = makeVillager(100, 100);
        worker.visual = visual as never;
        (system as unknown as { villagers: VillagerData[] }).villagers.push(worker);

        // 5 consecutive idle frames should only write (0, 0) once
        for (let i = 0; i < 5; i++) {
            system.update(i * 16, 16);
        }
        expect(setY).toHaveBeenCalledTimes(1);
        expect(setRotation).toHaveBeenCalledTimes(1);
        expect(setY).toHaveBeenLastCalledWith(0);
        expect(setRotation).toHaveBeenLastCalledWith(0);

        // Giving the villager a diagonal path immediately steps via normalized vector and animates
        worker.path = [{ x: 130, y: 140 } as never];
        worker.pathStep = 0;
        worker.state = UnitState.MOVING_TO_RALLY;
        system.update(100, 100);
        expect(worker.x).toBeGreaterThan(100);
        expect(worker.y).toBeGreaterThan(100);
        // 3:4:5 diagonal step should preserve exact direction ratio dx/dy === 3/4
        expect((worker.x - 100) / (worker.y - 100)).toBeCloseTo(0.75, 5);
        expect(visual.setPosition).toHaveBeenCalled();
        expect(setY.mock.calls.length).toBeGreaterThan(1);
    });

    it('reuses pooled HostileMilitaryPoint entries across raid threat scans (#743)', () => {
        const raider = makeMilitaryUnit(900, 900, 1, 'Knight');
        const scene = makeScene(vi.fn(() => null), [], vi.fn(), []);
        (scene as unknown as Record<string, unknown>).units = { getChildren: () => [raider] };
        (scene as unknown as Record<string, unknown>).terrainSystem = {
            getHeightAt: () => 0,
            getRoadSpeedMultiplierAt: () => 1.0,
        };
        const system = new VillagerSystem(scene);
        const worker = makeVillager(100, 100);
        (system as unknown as { villagers: VillagerData[] }).villagers.push(worker);

        system.update(0, VILLAGER_THREAT_SCAN_INTERVAL_MS);
        const hostileUnits = (system as unknown as { hostileUnits: Array<{ x: number; y: number; owner: number }> }).hostileUnits;
        expect(hostileUnits).toHaveLength(1);
        const firstRef = hostileUnits[0];
        expect(firstRef).toEqual({ x: 900, y: 900, owner: 1 });

        // Move raider and run next threat scan: exact pooled object reference must be reused in place
        raider.x = 925;
        raider.y = 880;
        system.update(VILLAGER_THREAT_SCAN_INTERVAL_MS, VILLAGER_THREAT_SCAN_INTERVAL_MS);
        expect(hostileUnits).toHaveLength(1);
        expect(hostileUnits[0]).toBe(firstRef);
        expect(hostileUnits[0]).toEqual({ x: 925, y: 880, owner: 1 });
    });
});
