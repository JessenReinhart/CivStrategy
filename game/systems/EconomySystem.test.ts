import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
    default: {
        Math: {
            Distance: {
                Between: (ax: number, ay: number, bx: number, by: number) => Math.hypot(bx - ax, by - ay),
            },
            Between: (min: number) => min,
            Clamp: (value: number, min: number, max: number) => Math.min(max, Math.max(min, value)),
        },
    },
}));

vi.mock('../MainScene', () => ({
    MainScene: class {},
}));

import { POPULATION_FOOD_COST } from '../../constants';
import { EconomySystem } from './EconomySystem';
import type { VillagerData } from '../../types';
import type { MainScene } from '../MainScene';

const TOWN_CENTER = 'Town Center';
const HOUSE = 'House';
const FARM = 'Farm';
const IDLE = 'idle';
const MOVING_TO_WORK = 'moving_to_work';

function makeDataObject(x: number, y: number, initialData: Record<string, unknown>) {
    const data = new Map<string, unknown>(Object.entries(initialData));
    return {
        x,
        y,
        active: true,
        scene: {},
        getData: (key: string) => data.get(key),
        setData: (key: string, value: unknown) => {
            data.set(key, value);
            return value;
        },
    };
}

function makeVillager(id: string, x: number): VillagerData {
    return {
        id,
        x,
        y: 0,
        owner: 0,
        state: IDLE as VillagerData['state'],
        path: undefined,
        pathStep: 0,
        carryAmount: 0,
        carryType: null,
        gatherTimer: 0,
    };
}

function makeAssignmentScene(villagers: VillagerData[], extraBuildings: ReturnType<typeof makeDataObject>[] = []) {
    const tc = makeDataObject(0, 0, {
        owner: 0,
        hp: 100,
        def: { type: TOWN_CENTER },
    });
    const mine = makeDataObject(40, 0, {
        isGoldMine: true,
        isDepleted: false,
    });
    const buildings = [tc, ...extraBuildings];

    const assignJob = vi.fn((villager: VillagerData, building: ReturnType<typeof makeDataObject>) => {
        villager.state = MOVING_TO_WORK as VillagerData['state'];
        villager.jobBuilding = building as never;
        building.setData('assignedWorker', villager);
    });

    const scene = {
        buildings: { getChildren: () => buildings },
        treeSpatialHash: { query: () => [mine] },
        villagerSystem: {
            getIdleVillagers: (owner: number) => villagers.filter(v =>
                v.owner === owner && (v.state === IDLE || v.state === 'moving_to_rally')
            ),
            getAllVillagers: () => villagers,
            assignJob,
            sendToRallyPoint: vi.fn(),
        },
    } as unknown as MainScene;

    return { scene, assignJob, mine };
}

describe('EconomySystem worker assignment', () => {
    it('keeps the two starting villagers available instead of auto-assigning both to gold', () => {
        const villagers = [makeVillager('a', 0), makeVillager('b', 10)];
        const { scene, assignJob } = makeAssignmentScene(villagers);
        const economy = new EconomySystem(scene);

        economy.assignJobs();

        expect(assignJob).not.toHaveBeenCalled();
        expect(villagers.every(v => v.state === IDLE)).toBe(true);
    });

    it('uses only surplus idle labor for automatic gold mining', () => {
        const villagers = [makeVillager('a', 0), makeVillager('b', 10), makeVillager('c', 20)];
        const { scene, assignJob, mine } = makeAssignmentScene(villagers);
        const economy = new EconomySystem(scene);

        economy.assignJobs();

        expect(assignJob).toHaveBeenCalledTimes(1);
        expect(assignJob.mock.calls[0][1]).toBe(mine);
        expect(villagers.filter(v => v.state === IDLE)).toHaveLength(2);
    });

    it('does not double-assign an already-staffed gold mine on subsequent economy ticks', () => {
        const villagers = [
            makeVillager('a', 0),
            makeVillager('b', 10),
            makeVillager('c', 20),
            makeVillager('d', 30),
        ];
        const { scene, assignJob, mine } = makeAssignmentScene(villagers);
        const economy = new EconomySystem(scene);

        economy.assignJobs();
        expect(assignJob).toHaveBeenCalledTimes(1);
        expect(mine.getData('assignedWorker')).toBe(villagers[3]);

        // Second tick still has 3 idle villagers (> reserve), but the mine is already staffed.
        economy.assignJobs();
        expect(assignJob).toHaveBeenCalledTimes(1);
        expect(mine.getData('assignedWorker')).toBe(villagers[3]);
    });

    it('prioritizes a newly-built player farm before opportunistic gold work', () => {
        const villagers = [makeVillager('a', 0), makeVillager('b', 10)];
        const farm = makeDataObject(30, 0, {
            owner: 0,
            hp: 100,
            def: { type: FARM, workerNeeds: 1 },
            assignedWorker: undefined,
        });
        const { scene, assignJob } = makeAssignmentScene(villagers, [farm]);
        const economy = new EconomySystem(scene);

        economy.assignJobs();

        expect(assignJob).toHaveBeenCalledTimes(1);
        expect(assignJob.mock.calls[0][1]).toBe(farm);
        expect(farm.getData('assignedWorker')).toBeTruthy();
    });

    it('does not assign player-economy workers to AI resource buildings', () => {
        const villagers = [makeVillager('a', 0), makeVillager('b', 10)];
        const aiFarm = makeDataObject(30, 0, {
            owner: 1,
            hp: 100,
            def: { type: FARM, workerNeeds: 1 },
            assignedWorker: undefined,
        });
        const { scene, assignJob } = makeAssignmentScene(villagers, [aiFarm]);
        const economy = new EconomySystem(scene);

        economy.assignJobs();

        expect(assignJob).not.toHaveBeenCalled();
        expect(aiFarm.getData('assignedWorker')).toBeUndefined();
    });
});

describe('EconomySystem population growth', () => {
    it('spends food and uses VillagerSystem when House capacity allows growth', () => {
        const house = makeDataObject(100, 100, {
            owner: 0,
            hp: 300,
            def: { type: HOUSE },
        });
        const spawnVillager = vi.fn();
        const message = vi.fn();
        const startingFood = POPULATION_FOOD_COST + 25;
        const scene = {
            population: 4,
            maxPopulation: 12,
            happiness: 100,
            resources: { wood: 100, food: startingFood, gold: 100 },
            researchManager: undefined,
            buildings: { getChildren: () => [house] },
            villagerSystem: { spawnVillager },
            events: { emit: message },
        } as unknown as MainScene;
        const economy = new EconomySystem(scene);

        economy.tickPopulation();

        expect(scene.resources.food).toBe(25);
        expect(spawnVillager).toHaveBeenCalledTimes(1);
        expect(message).toHaveBeenCalledWith('message', 'A new peasant has arrived.');
    });

    it.each([
        [49, false],
        [50, true],
        [51, true],
    ])('uses the same 50%% happiness boundary as the revolt-risk UI at %d%%', (happiness, shouldGrow) => {
        const house = makeDataObject(100, 100, {
            owner: 0,
            hp: 300,
            def: { type: HOUSE },
        });
        const spawnVillager = vi.fn();
        const message = vi.fn();
        const startingFood = POPULATION_FOOD_COST + 25;
        const scene = {
            population: 4,
            maxPopulation: 12,
            happiness,
            resources: { wood: 100, food: startingFood, gold: 100 },
            researchManager: undefined,
            buildings: { getChildren: () => [house] },
            villagerSystem: { spawnVillager },
            events: { emit: message },
        } as unknown as MainScene;
        const economy = new EconomySystem(scene);

        economy.tickPopulation();

        if (shouldGrow) {
            expect(scene.resources.food).toBe(25);
            expect(spawnVillager).toHaveBeenCalledTimes(1);
            expect(message).toHaveBeenCalledWith('message', 'A new peasant has arrived.');
        } else {
            expect(scene.resources.food).toBe(startingFood);
            expect(spawnVillager).not.toHaveBeenCalled();
            expect(message).not.toHaveBeenCalled();
        }
    });
});

describe('EconomySystem resource ownership', () => {
    it('publishes player deposits immediately so affordability follows the authoritative balance', () => {
        const scene = {
            resources: { wood: 42, food: 100, gold: 100 },
            researchManager: undefined,
            faction: 'Romans',
            enemyFaction: 'Gauls',
            buildings: { getChildren: () => [] },
            feedbackSystem: { showFloatingResource: vi.fn() },
        } as unknown as MainScene;
        const economy = new EconomySystem(scene);
        const updateStats = vi.spyOn(economy, 'updateStats').mockImplementation(() => {});

        economy.depositResource(0, 'wood', 8);

        expect(scene.resources.wood).toBe(50);
        expect(updateStats).toHaveBeenCalledTimes(1);
    });

    it('credits AI carry deposits to the AI pool, never the player pool', () => {
        const scene = {
            resources: { wood: 100, food: 100, gold: 100 },
            enemyAI: { resources: { wood: 50, food: 50, gold: 50 } },
            researchManager: undefined,
            faction: 'Romans',
            enemyFaction: 'Gauls',
        } as unknown as MainScene;
        const economy = new EconomySystem(scene);
        const updateStats = vi.spyOn(economy, 'updateStats').mockImplementation(() => {});

        economy.depositResource(1, 'wood', 8);

        expect(scene.resources.wood).toBe(100);
        expect(scene.enemyAI.resources.wood).toBe(58);
        expect(updateStats).not.toHaveBeenCalled();
    });
});

describe('EconomySystem Phase 4 migration and military casualty economics', () => {
    it('draws bonus settlers under sustained prosperity without altering first-tick baseline cost', () => {
        const house = makeDataObject(100, 100, {
            owner: 0,
            hp: 300,
            def: { type: HOUSE },
        });
        const spawnVillager = vi.fn();
        const message = vi.fn();
        const scene = {
            population: 4,
            maxPopulation: 20,
            happiness: 100,
            resources: { wood: 100, food: POPULATION_FOOD_COST * 5, gold: 100 },
            researchManager: undefined,
            buildings: { getChildren: () => [house] },
            villagerSystem: { spawnVillager },
            events: { emit: message },
        } as unknown as MainScene;
        const economy = new EconomySystem(scene);

        // Tick 1: standard arrival (migration accumulator < 1.0)
        economy.tickPopulation();
        expect(spawnVillager).toHaveBeenCalledTimes(1);

        // Tick 2: sustained prosperity crosses 1.0 and draws a bonus settler
        economy.tickPopulation();
        expect(spawnVillager).toHaveBeenCalledTimes(3);
        expect(message).toHaveBeenCalledWith('message', 'Prosperity draws a new settler to your town.');
    });

    it('detects military casualties across ticks, reduces urban gold commerce, and recovers over time', () => {
        const tc = makeDataObject(0, 0, {
            owner: 0,
            hp: 500,
            def: { type: TOWN_CENTER },
        });
        const soldiers = Array.from({ length: 8 }, (_, idx) =>
            makeDataObject(idx * 10, 0, { owner: 0, unitType: 'Swordsman' }),
        );
        const scene = {
            population: 24,
            maxPopulation: 32,
            happiness: 80,
            taxRate: 1,
            gameTime: 1000,
            peacefulMode: false,
            treatyLength: 0,
            faction: 'Romans',
            enemyFaction: 'Gauls',
            resources: { wood: 100, food: 200, gold: 0 },
            buildings: { getChildren: () => [tc] },
            units: { getChildren: () => soldiers },
            feedbackSystem: {
                showFloatingResource: vi.fn(),
                notifyHappinessCritical: vi.fn(),
                notifyEnemyApproaching: vi.fn(),
                getNotifications: () => [],
            },
            unitSystem: { currentFormation: 'box', currentStance: 'hold' },
            game: { events: { emit: vi.fn() } },
        } as unknown as MainScene;
        const economy = new EconomySystem(scene);

        // Baseline tick with 8 active soldiers
        economy.tickEconomy();
        const baselineGold = scene.resources.gold;
        expect(baselineGold).toBeGreaterThan(0);
        expect(economy.getRecentMilitaryCasualties()).toBe(0);

        // 6 soldiers fall in battle
        soldiers.splice(0, 6);
        scene.resources.gold = 0;
        scene.gameTime = 2000;
        economy.tickEconomy();
        const wartimeGold = scene.resources.gold;

        expect(wartimeGold).toBeLessThan(baselineGold);
        expect(economy.getRecentMilitaryCasualties()).toBeGreaterThan(5);
        expect(economy.getWorkforceStats().warExhaustion).toBeGreaterThanOrEqual(0.35);

        // Subsequent peaceful tick decays casualty shock
        const afterBattleCasualties = economy.getRecentMilitaryCasualties();
        scene.gameTime = 3000;
        economy.tickEconomy();
        expect(economy.getRecentMilitaryCasualties()).toBeLessThan(afterBattleCasualties);
    });
});
