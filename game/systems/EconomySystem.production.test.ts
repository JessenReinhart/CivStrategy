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

import { EconomySystem } from './EconomySystem';
import { BuildingType, UnitState } from '../../types';
import type { MainScene } from '../MainScene';
import type { VillagerData } from '../../types';

function makeFarm() {
    const data = new Map<string, unknown>([
        ['owner', 0],
        ['def', { type: BuildingType.FARM, workerNeeds: 1 }],
        ['terrainYield', 1],
    ]);

    return {
        x: 100,
        y: 100,
        active: true,
        visual: { getData: () => undefined },
        getData: (key: string) => data.get(key),
        setData: (key: string, value: unknown) => {
            data.set(key, value);
            return value;
        },
    };
}

describe('EconomySystem resource production regression #29', () => {
    it('makes a staffed farm increase food from the default two-villager start', () => {
        const farm = makeFarm();
        const worker = {
            id: 'farmer',
            x: farm.x,
            y: farm.y,
            owner: 0,
            state: UnitState.GATHERING,
            path: undefined,
            pathStep: 0,
            jobBuilding: farm,
            carryAmount: 0,
            carryType: 'food',
            gatherTimer: 0,
        } as unknown as VillagerData;
        farm.setData('assignedWorker', worker);

        const scene = {
            resources: { wood: 100, food: 100, gold: 100 },
            population: 2,
            maxPopulation: 10,
            happiness: 100,
            taxRate: 0,
            faction: 'Romans',
            enemyFaction: 'Gauls',
            buildings: { getChildren: () => [farm] },
            researchManager: undefined,
            animalSystem: { getAnimals: () => [] },
            treeSpatialHash: { query: () => [] },
            feedbackSystem: {
                showFloatingResource: vi.fn(),
                notifyHappinessCritical: vi.fn(),
                notifyEnemyApproaching: vi.fn(),
                getNotifications: () => [],
            },
            peacefulMode: false,
            gameTime: 0,
            treatyLength: 0,
            unitSystem: { currentFormation: undefined, currentStance: undefined },
            currentAge: undefined,
            ageProgress: undefined,
            nextAge: undefined,
            currentSeason: undefined,
            gameResult: undefined,
            dominanceProgress: undefined,
            playerTerritoryPercent: undefined,
            victoryType: undefined,
            mapSeed: 'test',
            bloomIntensity: 1,
            inputManager: undefined,
            game: { events: { emit: vi.fn() } },
        } as unknown as MainScene;

        const economy = new EconomySystem(scene);
        economy.tickEconomy();

        // User-facing requirement from #29: once a Farm is staffed and working,
        // the visible food total must actually rise over time. This is deliberately
        // a regression assertion rather than an implementation-detail assertion.
        expect(scene.resources.food).toBeGreaterThan(100);
    });
});


describe('happiness recovery after an economy crisis', () => {
    function makeScene() {
        return {
            resources: { wood: 0, food: 1000, gold: 0 },
            population: 2, maxPopulation: 10, happiness: 30, taxRate: 0,
            buildings: { getChildren: () => [] },
            feedbackSystem: { notifyHappinessCritical: vi.fn() },
            gameTime: 0,
        } as unknown as MainScene;
    }

    it('recovers enough happiness to resume population growth after food and housing are restored', () => {
        const scene = makeScene();
        const economy = new EconomySystem(scene);
        vi.spyOn(economy, 'updateStats').mockImplementation(() => {});
        for (let tick = 0; tick < 20; tick++) economy.tickEconomy();
        expect(scene.happiness).toBe(50);
        for (let tick = 0; tick < 100; tick++) economy.tickEconomy();
        expect(scene.happiness).toBe(100);
    });

    it.each(['food', 'housing', 'tax'] as const)('does not recover while %s pressure remains', (pressure) => {
        const scene = makeScene();
        if (pressure === 'food') scene.resources.food = 0;
        if (pressure === 'housing') scene.maxPopulation = 2;
        if (pressure === 'tax') scene.taxRate = 2;
        const economy = new EconomySystem(scene);
        vi.spyOn(economy, 'updateStats').mockImplementation(() => {});
        economy.tickEconomy();
        expect(scene.happiness).toBeLessThan(30);
    });

    it('keeps 20% tax stable without granting the zero-tax recovery bonus', () => {
        const scene = makeScene();
        scene.taxRate = 1;
        const economy = new EconomySystem(scene);
        vi.spyOn(economy, 'updateStats').mockImplementation(() => {});
        economy.tickEconomy();
        expect(scene.happiness).toBe(30);
    });
});

// Regression for #362: the periodic critical-happiness warning was gated by
// `happiness < 30 && happiness > 0`, so once non-starvation pressure (e.g.
// severe overcrowding + high tax) bottomed happiness out at exactly 0, the
// warning stopped firing entirely and the player got no further feedback.
describe('happiness-critical warning at the floor', () => {
    function makeCrisisScene() {
        return {
            resources: { wood: 0, food: 1000, gold: 0 },
            population: 20, maxPopulation: 10, happiness: 0, taxRate: 2,
            buildings: { getChildren: () => [] },
            feedbackSystem: { notifyHappinessCritical: vi.fn() },
            gameTime: 0,
        } as unknown as MainScene;
    }

    it('still fires the periodic critical warning when happiness is already at 0', () => {
        const scene = makeCrisisScene();
        const economy = new EconomySystem(scene);
        vi.spyOn(economy, 'updateStats').mockImplementation(() => {});

        economy.tickEconomy();

        expect(scene.happiness).toBe(0);
        expect(scene.feedbackSystem.notifyHappinessCritical).toHaveBeenCalledTimes(1);
    });

    it('still throttles repeated warnings while happiness stays at 0', () => {
        const scene = makeCrisisScene();
        const economy = new EconomySystem(scene);
        vi.spyOn(economy, 'updateStats').mockImplementation(() => {});

        economy.tickEconomy();
        economy.tickEconomy();

        expect(scene.feedbackSystem.notifyHappinessCritical).toHaveBeenCalledTimes(1);
    });
});

describe('thriving emergent district bonuses (Living City Phase 6 #517)', () => {
    it('applies thriving district resource, happiness, and Barracks training bonuses and pauses them when disrupted', () => {
        const trainQueue = [{ unitType: 'Hoplite', remainingMs: 5000, totalMs: 5000 }];
        const barracksData = new Map<string, unknown>([
            ['owner', 0],
            ['def', { type: BuildingType.BARRACKS, workerNeeds: 0 }],
            ['trainQueue', trainQueue],
        ]);
        const barracks = {
            x: 200,
            y: 200,
            active: true,
            getData: (k: string) => barracksData.get(k),
            setData: (k: string, v: unknown) => { barracksData.set(k, v); return v; },
        };

        let bonuses = {
            thrivingCount: 5,
            disruptedCount: 0,
            foodBonusPerTick: 2,
            woodBonusPerTick: 2,
            goldBonusPerTick: 2,
            happinessBonus: 1,
            trainingSpeedMultiplier: 1.1,
        };

        const scene = {
            resources: { wood: 100, food: 100, gold: 100 },
            population: 2,
            maxPopulation: 10,
            happiness: 60,
            taxRate: 1,
            buildings: { getChildren: () => [barracks] },
            emergentDistrictSystem: {
                getDistrictBonuses: () => bonuses,
            },
            feedbackSystem: {
                showFloatingResource: vi.fn(),
                notifyHappinessCritical: vi.fn(),
                notifyEnemyApproaching: vi.fn(),
            },
            peacefulMode: true,
            gameTime: 1000,
            treatyLength: 0,
        } as unknown as MainScene;

        const economy = new EconomySystem(scene);
        vi.spyOn(economy, 'updateStats').mockImplementation(() => {});
        economy.tickEconomy();

        // +2 wood, +2 food (-2 pop consumption = net 0), +3 gold (+1 base tax + 2 district), +1 happiness, -100ms Barracks train queue
        expect(scene.resources.wood).toBe(102);
        expect(scene.resources.food).toBe(100);
        expect(scene.resources.gold).toBe(103);
        expect(scene.happiness).toBe(61);
        expect(trainQueue[0].remainingMs).toBe(4900);

        // Once districts are disrupted during a raid, bonuses drop immediately to 0 / 1.0x (only +1 base tax gold remains)
        bonuses = {
            thrivingCount: 0,
            disruptedCount: 2,
            foodBonusPerTick: 0,
            woodBonusPerTick: 0,
            goldBonusPerTick: 0,
            happinessBonus: 0,
            trainingSpeedMultiplier: 1.0,
        };
        economy.tickEconomy();

        expect(scene.resources.wood).toBe(102);
        expect(scene.resources.food).toBe(98);
        expect(scene.resources.gold).toBe(104);
        expect(scene.happiness).toBe(61);
        expect(trainQueue[0].remainingMs).toBe(4900);
    });

    it('applies supplied realm satellite bonuses to resources, happiness, and Barracks training, and pauses them on supply disruption', () => {
        const trainQueue = [{ unitType: 'Soldier', remainingMs: 5000, totalMs: 5000 }];
        const barracks = {
            x: 300,
            y: 300,
            active: true,
            getData: (k: string) => {
                if (k === 'owner') return 0;
                if (k === 'hp') return 500;
                if (k === 'def') return { type: BuildingType.BARRACKS };
                if (k === 'trainQueue') return trainQueue;
                return undefined;
            },
        };

        let realmBonuses = {
            activeSatelliteCount: 3,
            disruptedSatelliteCount: 0,
            foodBonusPerTick: 3,
            woodBonusPerTick: 1,
            goldBonusPerTick: 3,
            happinessBonus: 1,
            trainingSpeedMultiplier: 1.1,
            suppliedFortCount: 1,
        };

        const scene = {
            resources: { wood: 100, food: 100, gold: 100 },
            population: 2,
            maxPopulation: 10,
            happiness: 60,
            taxRate: 1,
            buildings: { getChildren: () => [barracks] },
            emergentDistrictSystem: {
                getRealmBonuses: () => realmBonuses,
            },
            feedbackSystem: {
                showFloatingResource: vi.fn(),
                notifyHappinessCritical: vi.fn(),
                notifyEnemyApproaching: vi.fn(),
            },
            peacefulMode: true,
            gameTime: 1000,
            treatyLength: 0,
        } as unknown as MainScene;

        const economy = new EconomySystem(scene);
        vi.spyOn(economy, 'updateStats').mockImplementation(() => {});
        economy.tickEconomy();

        // +1 wood, +3 food (-2 pop = net +1), +4 gold (+1 base tax + 3 realm), +1 happiness, -100ms Barracks train queue
        expect(scene.resources.wood).toBe(101);
        expect(scene.resources.food).toBe(101);
        expect(scene.resources.gold).toBe(104);
        expect(scene.happiness).toBe(61);
        expect(trainQueue[0].remainingMs).toBe(4900);

        realmBonuses = {
            activeSatelliteCount: 0,
            disruptedSatelliteCount: 3,
            foodBonusPerTick: 0,
            woodBonusPerTick: 0,
            goldBonusPerTick: 0,
            happinessBonus: 0,
            trainingSpeedMultiplier: 1.0,
            suppliedFortCount: 0,
        };
        economy.tickEconomy();

        expect(scene.resources.wood).toBe(101);
        expect(scene.resources.food).toBe(99);
        expect(scene.resources.gold).toBe(105);
        expect(scene.happiness).toBe(61);
        expect(trainQueue[0].remainingMs).toBe(4900);
    });
});
