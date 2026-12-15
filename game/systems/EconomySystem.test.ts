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

    it('applies Provisions and Crafted Goods chain bonuses on economy ticks and drops them when raided', () => {
        const tc = makeDataObject(0, 0, {
            owner: 0,
            hp: 500,
            def: { type: TOWN_CENTER },
        });
        const barracksQueue = [{ type: 'Pikesman', remainingMs: 8000 }];
        const barracks = makeDataObject(100, 0, {
            owner: 0,
            hp: 400,
            def: { type: 'Barracks' },
            trainQueue: barracksQueue,
        });
        let chainSummary = {
            chains: [
                { id: 'provisions', label: 'Provisions', status: 'active', activeLinks: 2, disruptedLinks: 0 },
                { id: 'crafted_goods', label: 'Goods', status: 'active', activeLinks: 1, disruptedLinks: 0 },
                { id: 'armaments', label: 'Armaments', status: 'active', activeLinks: 1, disruptedLinks: 0 },
            ],
            foodBonusPerTick: 4,
            goldBonusPerTick: 3,
            happinessBonus: 1,
            trainingSpeedMultiplier: 1.2,
        };
        const emittedStats: Array<{ logistics?: { productionChains?: typeof chainSummary } }> = [];
        const scene = {
            population: 6,
            maxPopulation: 20,
            happiness: 80,
            taxRate: 2, // -1 happiness normally, offset to 0 when Provisions active
            gameTime: 1000,
            peacefulMode: false,
            treatyLength: 0,
            faction: 'Romans',
            enemyFaction: 'Gauls',
            resources: { wood: 100, food: 100, gold: 0 },
            buildings: { getChildren: () => [tc, barracks] },
            units: { getChildren: () => [] },
            logisticsCartSystem: {
                getProductionChains: () => chainSummary,
                getStats: () => ({
                    activeRoutes: 4,
                    activeCarts: 4,
                    disruptedRoutes: 0,
                    totalDeliveries: 0,
                    totalRaids: 0,
                    productionChains: chainSummary,
                }),
            },
            feedbackSystem: {
                showFloatingResource: vi.fn(),
                notifyHappinessCritical: vi.fn(),
                notifyEnemyApproaching: vi.fn(),
                getNotifications: () => [],
            },
            unitSystem: { currentFormation: 'box', currentStance: 'hold' },
            game: { events: { emit: (_ev: string, payload: unknown) => emittedStats.push(payload as { logistics?: { productionChains?: typeof chainSummary } }) } },
        } as unknown as MainScene;

        const economy = new EconomySystem(scene);
        economy.tickEconomy();

        const goldWithChains = scene.resources.gold;
        const foodWithChains = scene.resources.food;
        expect(scene.happiness).toBe(80); // Tax rate 2 (-1) offset by Provisions (+1)
        expect(emittedStats[emittedStats.length - 1]?.logistics?.productionChains?.trainingSpeedMultiplier).toBe(1.2);
        expect(barracksQueue[0].remainingMs).toBe(7800); // Armaments (+20%) shaves 200ms per 1s tick

        // Simulate raid disrupting all chains
        chainSummary = {
            chains: [
                { id: 'provisions', label: 'Provisions', status: 'disrupted', activeLinks: 0, disruptedLinks: 1 },
                { id: 'crafted_goods', label: 'Goods', status: 'disrupted', activeLinks: 0, disruptedLinks: 1 },
                { id: 'armaments', label: 'Armaments', status: 'disrupted', activeLinks: 0, disruptedLinks: 1 },
            ],
            foodBonusPerTick: 0,
            goldBonusPerTick: 0,
            happinessBonus: 0,
            trainingSpeedMultiplier: 1.0,
        };
        scene.resources.food = 100;
        scene.resources.gold = 0;
        scene.gameTime = 2000;
        economy.tickEconomy();

        expect(scene.resources.gold).toBe(goldWithChains - 3);
        expect(scene.resources.food).toBe(foodWithChains - 4);
        expect(scene.happiness).toBe(79); // Tax rate 2 (-1) no longer offset
        expect(barracksQueue[0].remainingMs).toBe(7800); // Armaments raided: no further bonus acceleration
    });

    it('dampens urban gold commerce without penalizing food during widespread civilian raid panic and throttles alerts', () => {
        const tc = makeDataObject(0, 0, {
            owner: 0,
            hp: 500,
            def: { type: TOWN_CENTER },
        });
        const farm = makeDataObject(80, 0, {
            owner: 0,
            hp: 200,
            def: { type: 'Farm' },
            assignedWorker: { active: true },
        });
        let panicSnapshot = { activeCount: 20, panickingCount: 0, shelteredCount: 0 };
        const addNotification = vi.fn();
        const scene = {
            population: 12,
            maxPopulation: 24,
            happiness: 80,
            taxRate: 2,
            gameTime: 1000,
            peacefulMode: false,
            treatyLength: 0,
            faction: 'Romans',
            enemyFaction: 'Gauls',
            resources: { wood: 100, food: 100, gold: 0 },
            buildings: { getChildren: () => [tc, farm] },
            units: { getChildren: () => [] },
            ambientSystem: {
                getPanicStats: vi.fn((owner?: number) => (owner === 0 ? panicSnapshot : { activeCount: 0, panickingCount: 0, shelteredCount: 0 })),
            },
            feedbackSystem: {
                showFloatingResource: vi.fn(),
                notifyHappinessCritical: vi.fn(),
                notifyEnemyApproaching: vi.fn(),
                addNotification,
                getNotifications: () => [],
            },
            unitSystem: { currentFormation: 'box', currentStance: 'hold' },
            game: { events: { emit: vi.fn() } },
        } as unknown as MainScene;

        const economy = new EconomySystem(scene);
        economy.tickEconomy();
        const calmGold = scene.resources.gold;
        const calmFood = scene.resources.food;
        expect(calmGold).toBeGreaterThan(0);
        expect(addNotification).not.toHaveBeenCalled();

        // Trigger widespread civilian raid panic (80% fleeing or sheltering)
        panicSnapshot = { activeCount: 20, panickingCount: 6, shelteredCount: 10 };
        scene.resources.gold = 0;
        scene.resources.food = 100;
        scene.gameTime = 2000;
        economy.tickEconomy();
        const raidedGold = scene.resources.gold;
        const raidedFood = scene.resources.food;

        expect(raidedGold).toBeLessThan(calmGold);
        expect(raidedFood).toBe(calmFood);
        expect(addNotification).toHaveBeenCalledTimes(1);

        // Next tick within 30s cooldown does not spam the panic notification
        scene.gameTime = 5000;
        economy.tickEconomy();
        expect(addNotification).toHaveBeenCalledTimes(1);

        // Clearing the raid restores calm gold commerce immediately
        panicSnapshot = { activeCount: 20, panickingCount: 0, shelteredCount: 0 };
        scene.resources.gold = 0;
        scene.resources.food = 100;
        scene.gameTime = 6000;
        economy.tickEconomy();
        expect(scene.resources.gold).toBe(calmGold);
    });
});

describe('EconomySystem selected building Living City context', () => {
    it('populates requiresWorker, district, settlement, road tier, convoys, fertility, and storage on updateStats', () => {
        const farm = makeDataObject(900, 200, {
            owner: 0,
            hp: 150,
            maxHp: 150,
            terrainYield: 1.25,
            def: { type: FARM, maxHp: 150, effectRadius: 100, workerNeeds: true },
        });
        const emit = vi.fn();

        const scene = {
            population: 8,
            maxPopulation: 20,
            happiness: 80,
            taxRate: 1,
            gameTime: 5000,
            peacefulMode: false,
            treatyLength: 0,
            faction: 'Romans',
            enemyFaction: 'Gauls',
            resources: { wood: 120, food: 120, gold: 120 },
            buildings: { getChildren: () => [farm] },
            units: { getChildren: () => [] },
            inputManager: { selectedBuilding: farm },
            feedbackSystem: { getNotifications: () => [] },
            unitSystem: { currentFormation: 'box', currentStance: 'hold' },
            emergentDistrictSystem: {
                getDistrictAt: () => ({
                    id: 'd-farm',
                    archetype: 'farmlands',
                    defaultName: 'Farmlands',
                    name: 'River Farmlands',
                    isCustomNamed: true,
                    centroid: { x: 900, y: 200 },
                    radius: 180,
                    buildingCount: 3,
                    avgHpRatio: 1,
                    prosperity: 0.9,
                    status: 'thriving',
                }),
                getRealmOverview: () => ({
                    settlements: [{
                        id: 's-north',
                        owner: 0,
                        role: 'farming_settlement',
                        name: 'North Farmstead',
                        centroid: { x: 900, y: 200 },
                        anchor: { x: 900, y: 200 },
                        radius: 200,
                        buildingCount: 3,
                        militaryGarrison: 1,
                        status: 'connected',
                    }],
                    regionalRoutes: [],
                    satelliteCount: 1,
                    connectedSatellites: 1,
                    raidedRoutes: 0,
                }),
            },
            terrainSystem: {
                getRoadTierAt: (x: number, y: number) => (x === 940 && y === 200 ? 2 : 0),
            },
            logisticsCartSystem: {
                getStats: () => ({
                    activeRoutes: 2,
                    activeCarts: 2,
                    disruptedRoutes: 0,
                    totalDeliveries: 4,
                    totalRaids: 0,
                }),
                getRouteSummaryNear: () => ({ connected: 2, raided: 1, regional: 1 }),
            },
            game: { events: { emit } },
        } as unknown as MainScene;

        const economy = new EconomySystem(scene);
        economy.updateStats();

        const emittedStats = emit.mock.calls[0]?.[1];
        expect(emittedStats?.selectedBuildingInfo).toMatchObject({
            type: FARM,
            requiresWorker: true,
            hasWorker: false,
            terrainYieldPercent: 125,
            roadTier: 2,
            district: {
                name: 'River Farmlands',
                archetype: 'farmlands',
                status: 'thriving',
            },
            settlement: {
                name: 'North Farmstead',
                role: 'farming_settlement',
                status: 'connected',
            },
            supplyRoutes: { connected: 2, raided: 1, regional: 1 },
        });
    });

    it('marks non-worker structures with requiresWorker=false and exposes barracks armaments boost', () => {
        const barracks = makeDataObject(100, 100, {
            owner: 0,
            hp: 300,
            maxHp: 300,
            def: { type: 'Barracks', maxHp: 300 },
        });
        const emit = vi.fn();

        const scene = {
            population: 8,
            maxPopulation: 20,
            happiness: 80,
            taxRate: 1,
            gameTime: 5000,
            peacefulMode: false,
            treatyLength: 0,
            faction: 'Romans',
            enemyFaction: 'Gauls',
            resources: { wood: 120, food: 120, gold: 120 },
            buildings: { getChildren: () => [barracks] },
            units: { getChildren: () => [] },
            inputManager: { selectedBuilding: barracks },
            feedbackSystem: { getNotifications: () => [] },
            unitSystem: { currentFormation: 'box', currentStance: 'hold' },
            logisticsCartSystem: {
                getStats: () => ({
                    activeRoutes: 1,
                    activeCarts: 1,
                    disruptedRoutes: 0,
                    totalDeliveries: 3,
                    totalRaids: 0,
                    productionChains: {
                        chains: [],
                        foodBonusPerTick: 0,
                        goldBonusPerTick: 0,
                        happinessBonus: 0,
                        trainingSpeedMultiplier: 1.15,
                    },
                }),
                getRouteSummaryNear: () => ({ connected: 1, raided: 0, regional: 0 }),
            },
            game: { events: { emit } },
        } as unknown as MainScene;

        const economy = new EconomySystem(scene);
        economy.updateStats();

        const emittedStats = emit.mock.calls[0]?.[1];
        expect(emittedStats?.selectedBuildingInfo?.requiresWorker).toBe(false);
        expect(emittedStats?.selectedBuildingInfo?.armamentsBonusPercent).toBe(15);
    });

    it('scans buildings and units at most once per tickEconomy and assignJobs (#745)', () => {
        const tc = makeDataObject(100, 100, { owner: 0, def: { type: 'Town Center', maxHp: 500 } });
        const market = makeDataObject(160, 100, { owner: 0, def: { type: 'Market', maxHp: 200 } });
        const aiMarket = makeDataObject(800, 100, { owner: 1, def: { type: 'Market', maxHp: 200 } });
        const cathedral = makeDataObject(200, 100, { owner: 0, def: { type: 'Cathedral', maxHp: 400 } });
        const queue = [{ type: 'Swordsman', remainingMs: 5000 }];
        const barracks = makeDataObject(240, 100, { owner: 0, def: { type: 'Barracks', maxHp: 300 }, trainQueue: queue });
        const farm = makeDataObject(280, 100, { owner: 0, def: { type: 'Farm', workerNeeds: true, maxHp: 150 } });
        const bonfire = makeDataObject(320, 100, { owner: 0, def: { type: 'Bonfire', maxHp: 100 } });
        const soldier = makeDataObject(120, 120, { owner: 0, unitType: 'Swordsman', hp: 100 });

        const getBuildingsChildren = vi.fn(() => [tc, market, aiMarket, cathedral, barracks, farm, bonfire]);
        const getUnitsChildren = vi.fn(() => [soldier]);
        const showFloatingResource = vi.fn();
        const emit = vi.fn();
        const assignJob = vi.fn();
        const sendToRallyPoint = vi.fn();
        const idleWorker = { id: 'v1', x: 500, y: 100, owner: 0, state: 'idle' };

        const scene = {
            population: 6,
            maxPopulation: 20,
            happiness: 80,
            taxRate: 1,
            gameTime: 2000,
            peacefulMode: true,
            treatyLength: 0,
            faction: 'Romans',
            enemyFaction: 'Gauls',
            resources: { wood: 100, food: 100, gold: 100 },
            buildings: { getChildren: getBuildingsChildren },
            units: { getChildren: getUnitsChildren },
            treeSpatialHash: { query: () => [] },
            inputManager: { selectedBuilding: null },
            feedbackSystem: { getNotifications: () => [], showFloatingResource, notifyHappinessCritical: vi.fn(), notifyEnemyApproaching: vi.fn() },
            unitSystem: { currentFormation: 'box', currentStance: 'hold' },
            villagerSystem: {
                getIdleVillagers: vi.fn().mockReturnValueOnce([idleWorker]).mockReturnValue([]),
                getAllVillagers: () => [{ id: 'v2', x: 600, y: 100, owner: 0, state: 'idle' }],
                assignJob,
                sendToRallyPoint,
            },
            logisticsCartSystem: {
                getStats: () => ({ activeRoutes: 1, activeCarts: 1, disruptedRoutes: 0, totalDeliveries: 2, totalRaids: 0 }),
                getProductionChains: () => ({
                    chains: [],
                    foodBonusPerTick: 0,
                    goldBonusPerTick: 0,
                    happinessBonus: 0,
                    trainingSpeedMultiplier: 1.25,
                }),
            },
            game: { events: { emit } },
        } as unknown as MainScene;

        const economy = new EconomySystem(scene);
        economy.tickEconomy();

        expect(getBuildingsChildren).toHaveBeenCalledTimes(1);
        expect(getUnitsChildren).toHaveBeenCalledTimes(1);
        expect(showFloatingResource).toHaveBeenCalledTimes(1);
        expect(queue[0].remainingMs).toBe(4750);
        expect(emit).toHaveBeenCalledTimes(1);

        // assignJobs() should also scan buildings only once
        getBuildingsChildren.mockClear();
        economy.assignJobs();
        expect(getBuildingsChildren).toHaveBeenCalledTimes(1);
        expect(assignJob).toHaveBeenCalledWith(idleWorker, farm);
        expect(sendToRallyPoint).toHaveBeenCalledTimes(1);
    });
});
