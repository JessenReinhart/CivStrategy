import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
    default: {
        Math: {
            Distance: {
                Between: (x1: number, y1: number, x2: number, y2: number) => Math.hypot(x2 - x1, y2 - y1),
            },
        },
    },
}));
vi.mock('../MainScene', () => ({ MainScene: class {} }));

import type { BuildingDef } from '../../types';
import { BuildingType, Season } from '../../types';
import type { MainScene } from '../MainScene';
import { BuildingManager } from './BuildingManager';
import { EntityFactory } from './EntityFactory';
import { getRepairShortfall, REPAIR_DURATION_MS, REPAIR_STALL_FEEDBACK_INTERVAL_MS } from '../buildingRepair';

function makeDef(overrides: Partial<BuildingDef> = {}): BuildingDef {
    return {
        type: BuildingType.HOUSE,
        name: 'House',
        width: 48,
        height: 48,
        cost: { wood: 100, food: 0, gold: 50 },
        maxHp: 200,
        ...overrides,
    } as BuildingDef;
}

function makeBuilding(options: {
    owner?: number;
    hp?: number;
    maxHp?: number;
    constructionComplete?: boolean;
    repairing?: boolean;
    repairLastTick?: number;
} = {}) {
    const def = makeDef({ maxHp: options.maxHp ?? 200 });
    const barFill = { scaleX: 1, fillColor: 0x22c55e };
    const hpBar = {
        setVisible: vi.fn(),
        getByName: () => barFill,
    };
    const visual = { getData: (key: string) => (key === 'hpBar' ? hpBar : undefined) };
    const data = new Map<string, unknown>([
        ['owner', options.owner ?? 0],
        ['def', def],
        ['hp', options.hp ?? 100],
        ['maxHp', options.maxHp ?? 200],
        ['constructionComplete', options.constructionComplete ?? true],
        ['repairing', options.repairing ?? false],
        ['repairLastTick', options.repairLastTick ?? 0],
        ['_healthWarned', true],
    ]);
    return {
        def, visual, barFill, hpBar,
        getData: (key: string) => data.get(key),
        setData: (key: string, value: unknown) => { data.set(key, value); return value; },
    };
}

function makeManager(building: ReturnType<typeof makeBuilding>, gameTime: number, resources = { wood: 1000, food: 1000, gold: 1000 }) {
    const showFloatingText = vi.fn();
    const scene = {
        gameTime,
        resources,
        buildings: { getChildren: () => [building] },
        feedbackSystem: { notifyBuildingRepaired: vi.fn(), showFloatingText },
    } as unknown as MainScene;
    const manager = Object.create(BuildingManager.prototype) as BuildingManager;
    Object.assign(manager as unknown as Record<string, unknown>, { scene });
    return { manager, scene, showFloatingText };
}

describe('BuildingManager.requestRepair', () => {
    it('starts repairing an owned, completed, damaged building', () => {
        const building = makeBuilding({ hp: 100, maxHp: 200 });
        const { manager, scene } = makeManager(building, 5000);

        manager.requestRepair(building as unknown as Phaser.GameObjects.GameObject);

        expect(building.getData('repairing')).toBe(true);
        expect(building.getData('repairLastTick')).toBe(scene.gameTime);
    });

    it('ignores enemy buildings', () => {
        const building = makeBuilding({ owner: 1, hp: 100, maxHp: 200 });
        const { manager } = makeManager(building, 5000);

        manager.requestRepair(building as unknown as Phaser.GameObjects.GameObject);

        expect(building.getData('repairing')).toBe(false);
    });

    it('ignores buildings still under construction', () => {
        const building = makeBuilding({ hp: 100, maxHp: 200, constructionComplete: false });
        const { manager } = makeManager(building, 5000);

        manager.requestRepair(building as unknown as Phaser.GameObjects.GameObject);

        expect(building.getData('repairing')).toBe(false);
    });

    it('ignores buildings already at full HP', () => {
        const building = makeBuilding({ hp: 200, maxHp: 200 });
        const { manager } = makeManager(building, 5000);

        manager.requestRepair(building as unknown as Phaser.GameObjects.GameObject);

        expect(building.getData('repairing')).toBe(false);
    });
});

describe('BuildingManager repair tick (private updateRepairs via public update)', () => {
    it('restores HP and deducts proportional resources over time', () => {
        const building = makeBuilding({ hp: 0, maxHp: 200, repairing: true, repairLastTick: 0 });
        const { manager, scene } = makeManager(building, REPAIR_DURATION_MS / 2);

        (manager as unknown as { updateRepairs(): void }).updateRepairs();

        expect(building.getData('hp')).toBeCloseTo(100, 5);
        expect(scene.resources.wood).toBeCloseTo(950, 5); // 1000 - 50% of 100 cost
        expect(scene.resources.gold).toBeCloseTo(975, 5); // 1000 - 50% of 50 cost
        expect(building.getData('repairing')).toBe(true); // not yet complete
    });

    it('completes repair, stops repairing, resets the damage-warning flag, and notifies once', () => {
        const building = makeBuilding({ hp: 190, maxHp: 200, repairing: true, repairLastTick: 0 });
        const { manager, scene } = makeManager(building, REPAIR_DURATION_MS * 10);

        (manager as unknown as { updateRepairs(): void }).updateRepairs();

        expect(building.getData('hp')).toBe(200);
        expect(building.getData('repairing')).toBe(false);
        expect(building.getData('_healthWarned')).toBe(false);
        expect(scene.feedbackSystem.notifyBuildingRepaired).toHaveBeenCalledTimes(1);

        // A further tick after completion must not re-fire or move HP further.
        (manager as unknown as { updateRepairs(): void }).updateRepairs();
        expect(scene.feedbackSystem.notifyBuildingRepaired).toHaveBeenCalledTimes(1);
    });

    it('makes no progress and does not touch resources when the building is not repairing', () => {
        const building = makeBuilding({ hp: 50, maxHp: 200, repairing: false });
        const { manager, scene } = makeManager(building, REPAIR_DURATION_MS);

        (manager as unknown as { updateRepairs(): void }).updateRepairs();

        expect(building.getData('hp')).toBe(50);
        expect(scene.resources.wood).toBe(1000);
    });

    it('names the exact missing resources when canPlace refuses an unaffordable building', () => {
        const building = makeBuilding({ hp: 200, maxHp: 200 });
        const { manager, scene } = makeManager(building, 0);
        scene.resources.wood = 70;
        scene.resources.food = 0;
        scene.resources.gold = 20;

        const result = manager.canPlace(BuildingType.BARRACKS, 200, 200, 0, {
            checkResources: true,
            requireTerritory: false,
        });

        expect(result.valid).toBe(false);
        expect(result.reason).toMatch(/^Need .+ more$/);
        expect(result.reason).toContain('wood');
    });

    it('refreshes economy HUD stats on repair completion and ignores inactive buildings', () => {
        const activeBuilding = makeBuilding({ hp: 195, maxHp: 200, repairing: true, repairLastTick: 0 });
        const inactiveBuilding = { ...makeBuilding({ hp: 100, maxHp: 200, repairing: false }), active: false };
        const updateStats = vi.fn();
        const { manager, scene } = makeManager(activeBuilding, REPAIR_DURATION_MS * 10);
        (scene as unknown as Record<string, unknown>).economySystem = { updateStats };

        manager.requestRepair(inactiveBuilding as unknown as Phaser.GameObjects.GameObject);
        expect(inactiveBuilding.getData('repairing')).toBe(false);

        (manager as unknown as { updateRepairs(): void }).updateRepairs();
        expect(activeBuilding.getData('repairing')).toBe(false);
        expect(updateStats).toHaveBeenCalledTimes(1);
    });

    it('names the missing resources when a repair cannot afford its next tick, instead of stalling silently', () => {
        const building = makeBuilding({ hp: 100, maxHp: 200, repairing: true, repairLastTick: 0 });
        const { manager, scene, showFloatingText } = makeManager(building, REPAIR_DURATION_MS);
        scene.resources.wood = 10;
        scene.resources.food = 0;
        scene.resources.gold = 0;

        (manager as unknown as { updateRepairs(): void }).updateRepairs();

        expect(building.getData('hp')).toBe(100);
        expect(building.getData('repairing')).toBe(true);
        // Half the House is missing: 50 wood and 25 gold of its build cost.
        expect(showFloatingText).toHaveBeenCalledTimes(1);
        expect(showFloatingText.mock.calls[0][2]).toBe('Repair: Need 40 wood and 25 gold more');
    });

    it('throttles the repair shortfall warning so a starved building cannot flood the screen', () => {
        const building = makeBuilding({ hp: 100, maxHp: 200, repairing: true, repairLastTick: 0 });
        const { manager, scene, showFloatingText } = makeManager(building, REPAIR_DURATION_MS);
        scene.resources.wood = 0;
        scene.resources.gold = 0;

        (manager as unknown as { updateRepairs(): void }).updateRepairs();
        scene.gameTime = REPAIR_DURATION_MS + REPAIR_STALL_FEEDBACK_INTERVAL_MS - 1;
        (manager as unknown as { updateRepairs(): void }).updateRepairs();
        expect(showFloatingText).toHaveBeenCalledTimes(1);

        scene.gameTime = REPAIR_DURATION_MS + REPAIR_STALL_FEEDBACK_INTERVAL_MS;
        (manager as unknown as { updateRepairs(): void }).updateRepairs();
        expect(showFloatingText).toHaveBeenCalledTimes(2);
    });

    it('resumes a starved repair once resources arrive and warns again after it completes', () => {
        const building = makeBuilding({ hp: 190, maxHp: 200, repairing: true, repairLastTick: 0 });
        const { manager, scene, showFloatingText } = makeManager(building, REPAIR_DURATION_MS);
        scene.resources.wood = 0;
        scene.resources.gold = 0;

        (manager as unknown as { updateRepairs(): void }).updateRepairs();
        expect(building.getData('hp')).toBe(190);
        expect(showFloatingText).toHaveBeenCalledTimes(1);

        scene.resources.wood = 1000;
        scene.resources.gold = 1000;
        scene.gameTime = REPAIR_DURATION_MS * 2;
        (manager as unknown as { updateRepairs(): void }).updateRepairs();
        expect(building.getData('hp')).toBe(200);
        expect(building.getData('repairing')).toBe(false);
        expect(building.getData('repairStallWarnedAt')).toBeUndefined();
        expect(showFloatingText).toHaveBeenCalledTimes(1);
    });

    it('prices the repair shortfall against the whole outstanding damage', () => {
        expect(getRepairShortfall({
            hp: 100, maxHp: 200, cost: { wood: 100, food: 0, gold: 50 },
            resources: { wood: 30, food: 0, gold: 50 },
        })?.message).toBe('Need 20 wood more');
        expect(getRepairShortfall({
            hp: 200, maxHp: 200, cost: { wood: 100, food: 0, gold: 50 },
            resources: { wood: 0, food: 0, gold: 0 },
        })).toBeNull();
        expect(getRepairShortfall({
            hp: 150, maxHp: 200, cost: { wood: 100, food: 20, gold: 50 },
            resources: { wood: 100, food: 0, gold: 100 },
        })?.message).toBe('Need 5 food more');
    });

    it('steps down and clears damage smoke and tint as repair restores HP past 25% and 50%', () => {
        const building = makeBuilding({ hp: 40, maxHp: 200, repairing: true, repairLastTick: 0 });
        const sprite = { setTint: vi.fn() };
        const visualData = new Map<string, unknown>([['hpBar', building.hpBar]]);
        const addedChildren: unknown[] = [];
        const buildingVisual = {
            list: [sprite],
            add: vi.fn((child: unknown) => { addedChildren.push(child); }),
            getData: (key: string) => visualData.get(key),
            setData: (key: string, value: unknown) => { visualData.set(key, value); return value; },
        };
        (building as unknown as { visual: unknown }).visual = buildingVisual;

        const createdEmitters: Array<{ stop: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn>; config: Record<string, unknown> }> = [];
        const { manager, scene } = makeManager(building, 0);
        (scene as unknown as Record<string, unknown>).textures = { exists: (k: string) => k === 'smoke' };
        (scene as unknown as Record<string, unknown>).add = {
            particles: vi.fn((_x: number, _y: number, _key: string, config: Record<string, unknown>) => {
                const emitter = { stop: vi.fn(), destroy: vi.fn(), config };
                createdEmitters.push(emitter);
                return emitter;
            }),
        };

        const entityFactory = Object.create(EntityFactory.prototype) as EntityFactory;
        Object.assign(entityFactory as unknown as Record<string, unknown>, { context: { scene } });
        (scene as unknown as Record<string, unknown>).entityFactory = entityFactory;

        // Initial heavily damaged state (20% HP)
        entityFactory.syncBuildingDamageVisual(building as unknown as Phaser.GameObjects.GameObject);
        expect(building.getData('_damageState')).toBe('heavy');
        expect(createdEmitters).toHaveLength(1);
        expect(sprite.setTint).toHaveBeenLastCalledWith(0x9a7a5a);

        // Repair to 40% HP (+40 HP = 20% of maxHp -> 20% of REPAIR_DURATION_MS)
        scene.gameTime = REPAIR_DURATION_MS * 0.2;
        (manager as unknown as { updateRepairs(): void }).updateRepairs();
        expect(building.getData('hp')).toBeCloseTo(80, 5);
        expect(building.getData('_damageState')).toBe('light');
        expect(createdEmitters[0].stop).toHaveBeenCalledTimes(1);
        expect(createdEmitters[0].destroy).toHaveBeenCalledTimes(1);
        expect(createdEmitters).toHaveLength(2);
        expect(sprite.setTint).toHaveBeenLastCalledWith(0xc0a080);

        // Repair past 50% HP (to 60% HP -> +40 HP)
        scene.gameTime = REPAIR_DURATION_MS * 0.4;
        (manager as unknown as { updateRepairs(): void }).updateRepairs();
        expect(building.getData('hp')).toBeCloseTo(120, 5);
        expect(building.getData('_damageState')).toBe('none');
        expect(createdEmitters[1].stop).toHaveBeenCalledTimes(1);
        expect(createdEmitters[1].destroy).toHaveBeenCalledTimes(1);
        expect(visualData.get('damageSmoke')).toBeUndefined();
        expect(sprite.setTint).toHaveBeenLastCalledWith(0xffffff);
    });
});

describe('BuildingManager.handleRegrowForest', () => {
    function makeNode(x: number, y: number, data: Record<string, unknown>) {
        const map = new Map(Object.entries(data));
        return {
            x,
            y,
            getData: (k: string) => map.get(k),
            setData: (k: string, v: unknown) => { map.set(k, v); return v; },
        };
    }

    function makeLumberCamp(owner = 0) {
        const def = makeDef({ type: BuildingType.LUMBER_CAMP, name: 'Lumber Camp', effectRadius: 200 });
        const map = new Map<string, unknown>([['owner', owner], ['def', def]]);
        return {
            x: 100,
            y: 100,
            getData: (k: string) => map.get(k),
            setData: (k: string, v: unknown) => { map.set(k, v); return v; },
        };
    }

    it('regrows chopped tree stumps while leaving depleted gold mines untouched', () => {
        const camp = makeLumberCamp(0);
        const stump = makeNode(130, 120, { isChopped: true, isGoldMine: false });
        const depletedMine = makeNode(120, 110, { isChopped: true, isGoldMine: true });
        const updateTreeVisual = vi.fn();
        const showFloatingText = vi.fn();
        const updateStats = vi.fn();

        const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0);
        try {
            const scene = {
                currentSeason: Season.SPRING,
                resources: { wood: 100, food: 100, gold: 100 },
                trees: { getChildren: () => [stump, depletedMine] },
                inputManager: { selectedBuilding: camp },
                entityFactory: { updateTreeVisual },
                feedbackSystem: { showFloatingText },
                economySystem: { updateStats },
            } as unknown as MainScene;
            const manager = Object.create(BuildingManager.prototype) as BuildingManager;
            Object.assign(manager as unknown as Record<string, unknown>, { scene });

            (manager as unknown as { handleRegrowForest(): void }).handleRegrowForest();

            expect(updateTreeVisual).toHaveBeenCalledTimes(1);
            expect(updateTreeVisual).toHaveBeenCalledWith(stump, false);
            expect(scene.resources.wood).toBe(50);
            expect(updateStats).toHaveBeenCalledTimes(1);
        } finally {
            randomSpy.mockRestore();
        }
    });

    it('refunds wood and reports no stumps when only depleted gold mines are nearby', () => {
        const camp = makeLumberCamp(0);
        const depletedMine = makeNode(120, 110, { isChopped: true, isGoldMine: true });
        const updateTreeVisual = vi.fn();
        const showFloatingText = vi.fn();

        const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0);
        try {
            const scene = {
                currentSeason: Season.SPRING,
                resources: { wood: 100, food: 100, gold: 100 },
                trees: { getChildren: () => [depletedMine] },
                inputManager: { selectedBuilding: camp },
                entityFactory: { updateTreeVisual },
                feedbackSystem: { showFloatingText },
                economySystem: { updateStats: vi.fn() },
            } as unknown as MainScene;
            const manager = Object.create(BuildingManager.prototype) as BuildingManager;
            Object.assign(manager as unknown as Record<string, unknown>, { scene });

            (manager as unknown as { handleRegrowForest(): void }).handleRegrowForest();

            expect(updateTreeVisual).not.toHaveBeenCalled();
            expect(scene.resources.wood).toBe(100);
            expect(showFloatingText).toHaveBeenCalledWith(100, 100, 'No stumps nearby.', '#ffffff');
        } finally {
            randomSpy.mockRestore();
        }
    });

    it('ignores enemy Lumber Camps without spending player wood', () => {
        const enemyCamp = makeLumberCamp(1);
        const stump = makeNode(120, 110, { isChopped: true, isGoldMine: false });
        const updateTreeVisual = vi.fn();

        const scene = {
            currentSeason: Season.SPRING,
            resources: { wood: 100, food: 100, gold: 100 },
            trees: { getChildren: () => [stump] },
            inputManager: { selectedBuilding: enemyCamp },
            entityFactory: { updateTreeVisual },
            feedbackSystem: { showFloatingText: vi.fn() },
            economySystem: { updateStats: vi.fn() },
        } as unknown as MainScene;
        const manager = Object.create(BuildingManager.prototype) as BuildingManager;
        Object.assign(manager as unknown as Record<string, unknown>, { scene });

        (manager as unknown as { handleRegrowForest(): void }).handleRegrowForest();

        expect(updateTreeVisual).not.toHaveBeenCalled();
        expect(scene.resources.wood).toBe(100);
    });
});
