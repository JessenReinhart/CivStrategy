/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
    default: {
        Math: {
            Between: (min: number) => min,
            Clamp: (value: number, min: number, max: number) => Math.min(max, Math.max(min, value)),
        },
        Scenes: {
            Events: {
                SHUTDOWN: 'shutdown',
            },
        },
    },
}));

import { BuildingType, UnitState, type VillagerData } from '../../types';
import { EconomySystem } from './EconomySystem';

function makeBuilding(
    type: BuildingType,
    x: number,
    y: number,
    options: { owner?: number; active?: boolean; workerNeeds?: number; effectRadius?: number } = {},
) {
    const data = new Map<string, unknown>([
        ['owner', options.owner ?? 0],
        ['hp', 200],
        ['def', {
            type,
            workerNeeds: options.workerNeeds ?? 0,
            effectRadius: options.effectRadius ?? 0,
            maxHp: 200,
        }],
    ]);
    return {
        x,
        y,
        active: options.active ?? true,
        visual: { getData: () => undefined },
        getData: (key: string) => data.get(key),
        setData: (key: string, value: unknown) => {
            data.set(key, value);
            return value;
        },
    };
}

function makeVillager(id: string, x: number, y: number, owner = 0): VillagerData {
    return {
        id,
        x,
        y,
        owner,
        state: UnitState.IDLE,
        jobBuilding: null,
        carryAmount: 0,
        carryType: null,
        gatherTimer: 0,
    } as unknown as VillagerData;
}

function makeScene(buildings: any[], idleVillagers: VillagerData[] = [], overrides: Record<string, unknown> = {}) {
    const offSpy = vi.fn();
    const onceSpy = vi.fn();
    const assignJobSpy = vi.fn((v: VillagerData, b: any) => {
        v.state = UnitState.WORKING;
        v.jobBuilding = b;
    });
    const getIdleVillagersSpy = vi.fn(() => idleVillagers.filter(v => v.state === UnitState.IDLE && !v.jobBuilding));
    const spawnVillagerSpy = vi.fn();
    const showFloatingResourceSpy = vi.fn();

    const scene: any = {
        resources: { wood: 200, food: 200, gold: 200 },
        population: 4,
        maxPopulation: 20,
        happiness: 80,
        taxRate: 0,
        faction: 'Romans',
        enemyFaction: 'Gauls',
        peacefulMode: false,
        gameTime: 1000,
        treatyLength: 0,
        bloomIntensity: 1,
        mapSeed: 'perf-test',
        buildings: { getChildren: () => buildings },
        units: { getChildren: () => [] },
        treeSpatialHash: { query: () => [] },
        animalSystem: { getAnimals: () => [], destroyAnimal: vi.fn() },
        villagerSystem: {
            getIdleVillagers: getIdleVillagersSpy,
            assignJob: assignJobSpy,
            getAllVillagers: () => idleVillagers,
            spawnVillager: spawnVillagerSpy,
            sendToRallyPoint: vi.fn(),
        },
        feedbackSystem: {
            showFloatingResource: showFloatingResourceSpy,
            showFloatingText: vi.fn(),
            notifyHappinessCritical: vi.fn(),
            notifyEnemyApproaching: vi.fn(),
            getNotifications: () => [],
            addNotification: vi.fn(),
        },
        unitSystem: { currentFormation: undefined, currentStance: undefined },
        events: {
            emit: vi.fn(),
            once: onceSpy,
            off: offSpy,
        },
        game: { events: { emit: vi.fn() } },
        ...overrides,
    };

    const economy = new EconomySystem(scene);
    return {
        scene,
        economy,
        offSpy,
        onceSpy,
        assignJobSpy,
        getIdleVillagersSpy,
        spawnVillagerSpy,
        showFloatingResourceSpy,
    };
}

describe('EconomySystem perf, inactive-building guards, and teardown (#827)', () => {
    it('computes refreshWorkforceStats only once per tickEconomy() call', () => {
        const tc = makeBuilding(BuildingType.TOWN_CENTER, 200, 200);
        const { economy } = makeScene([tc]);
        const spy = vi.spyOn(economy, 'refreshWorkforceStats');

        economy.tickEconomy();

        expect(spy).toHaveBeenCalledTimes(1);
        economy.destroy();
    });

    it('fetches idle villagers once in assignJobs(), assigns closest workers without double-booking, and skips inactive buildings', () => {
        const inactiveFarm = makeBuilding(BuildingType.FARM, 100, 100, { active: false, workerNeeds: 1 });
        const farmA = makeBuilding(BuildingType.FARM, 110, 100, { active: true, workerNeeds: 1 });
        const farmB = makeBuilding(BuildingType.FARM, 500, 500, { active: true, workerNeeds: 1 });
        const tc = makeBuilding(BuildingType.TOWN_CENTER, 200, 200, { active: true });

        const vNearA = makeVillager('v1', 115, 100);
        const vNearB = makeVillager('v2', 495, 500);
        const { economy, getIdleVillagersSpy, assignJobSpy } = makeScene(
            [inactiveFarm, farmA, farmB, tc],
            [vNearA, vNearB],
        );

        economy.assignJobs();

        expect(getIdleVillagersSpy).toHaveBeenCalledTimes(1);
        expect(assignJobSpy).toHaveBeenCalledTimes(2);
        expect(inactiveFarm.getData('assignedWorker')).toBeUndefined();
        expect(farmA.getData('assignedWorker')).toBe(vNearA);
        expect(farmB.getData('assignedWorker')).toBe(vNearB);
        economy.destroy();
    });

    it('skips inactive buildings in depositResource() and tickPopulation()', () => {
        const inactiveTc = makeBuilding(BuildingType.TOWN_CENTER, 50, 50, { active: false });
        const activeTc = makeBuilding(BuildingType.TOWN_CENTER, 300, 300, { active: true });
        const inactiveHouse = makeBuilding(BuildingType.HOUSE, 80, 80, { active: false });
        const { economy, showFloatingResourceSpy, spawnVillagerSpy } = makeScene([
            inactiveTc,
            activeTc,
            inactiveHouse,
        ]);

        economy.depositResource(0, 'wood', 10, activeTc as any);
        expect(showFloatingResourceSpy).toHaveBeenCalledWith(300, 300, expect.any(Number), 'Wood');

        economy.tickPopulation();
        expect(spawnVillagerSpy).toHaveBeenCalledTimes(1);
        // Should spawn near activeTc (300, 300), not inactiveHouse (80, 80) or inactiveTc (50, 50)
        const [spawnX, spawnY] = spawnVillagerSpy.mock.calls[0];
        expect(Math.hypot(spawnX - 300, spawnY - 300)).toBeLessThan(120);
        economy.destroy();
    });

    it('detaches SHUTDOWN idempotently and clears production maps on destroy()', () => {
        const tc = makeBuilding(BuildingType.TOWN_CENTER, 200, 200);
        const { economy, onceSpy, offSpy } = makeScene([tc]);

        expect(onceSpy).toHaveBeenCalledWith('shutdown', economy.destroy, economy);
        economy.tickEconomy();
        expect(economy.getBuildingProduction(tc as any)?.perTick).toBeGreaterThan(0);

        economy.destroy();
        expect(offSpy).toHaveBeenCalledWith('shutdown', economy.destroy, economy);
        expect(economy.getBuildingProduction(tc as any)).toBeUndefined();

        // Second destroy() is a safe no-op and post-destroy ticks do not mutate state
        economy.destroy();
        expect(offSpy).toHaveBeenCalledTimes(1);
        economy.tickEconomy();
        expect(economy.getBuildingProduction(tc as any)).toBeUndefined();
    });
});
