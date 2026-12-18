import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
    default: {
        Geom: {
            Rectangle: class MockRect {
                x: number;
                y: number;
                width: number;
                height: number;
                constructor(x: number, y: number, w: number, h: number) {
                    this.x = x;
                    this.y = y;
                    this.width = w;
                    this.height = h;
                }
                get right() { return this.x + this.width; }
                get bottom() { return this.y + this.height; }
                contains(px: number, py: number) {
                    return px >= this.x && px <= this.x + this.width && py >= this.y && py <= this.y + this.height;
                }
            },
        },
        Math: {
            Distance: {
                Between: (ax: number, ay: number, bx: number, by: number) => Math.hypot(bx - ax, by - ay),
            },
        },
    },
}));

vi.mock('../MainScene', () => ({
    MainScene: class {},
}));

import { BuildingManager } from './BuildingManager';
import { BuildingType } from '../../types';
import { BUILDINGS, EVENTS } from '../../constants';
import type { MainScene } from '../MainScene';

function makeDataObject(x: number, y: number, initialData: Record<string, unknown>) {
    const data = new Map<string, unknown>(Object.entries(initialData));
    return {
        x,
        y,
        active: true,
        scene: {},
        getBounds: () => ({ x: x - 20, y: y - 20, width: 40, height: 40, right: x + 20, bottom: y + 20 }),
        getData: (key: string) => data.get(key),
        setData: (key: string, value: unknown) => {
            data.set(key, value);
            return value;
        },
    };
}

function makeMockGraphics() {
    const gfx = {
        clear: vi.fn(),
        fillStyle: vi.fn(),
        lineStyle: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        closePath: vi.fn(),
        fillPath: vi.fn(),
        fillEllipse: vi.fn(),
        strokeEllipse: vi.fn(),
        setDepth: vi.fn(),
        setVisible: vi.fn(),
        destroy: vi.fn(),
    };
    gfx.setDepth.mockReturnValue(gfx);
    gfx.setVisible.mockReturnValue(gfx);
    return gfx;
}

describe('BuildingManager 60Hz and preview hot-path optimizations (#747)', () => {
    it('scans buildings once per update() and makes zero getSnapshot() calls on idle frames', () => {
        const tc = makeDataObject(100, 100, {
            owner: 0,
            def: BUILDINGS[BuildingType.TOWN_CENTER],
            hp: 500,
            maxHp: 500,
        });
        const house = makeDataObject(200, 100, {
            owner: 0,
            def: BUILDINGS[BuildingType.HOUSE],
            hp: 200,
            maxHp: 200,
            constructionComplete: true,
        });

        const getBuildingsChildren = vi.fn(() => [tc, house]);
        const getSnapshot = vi.fn(() => ({
            gameTime: 5000,
            resources: { wood: 200, food: 200, gold: 200 },
            maxPopulation: 20,
            happiness: 80,
        }));

        const manager = Object.create(BuildingManager.prototype) as BuildingManager;
        (manager as unknown as { isTerritoryDirty: boolean }).isTerritoryDirty = false;
        (manager as unknown as { context: unknown }).context = {
            state: { getSnapshot },
            entities: {
                getBuildings: () => ({ getChildren: getBuildingsChildren }),
            },
            systems: {},
            scene: {},
        };

        manager.update();

        expect(getBuildingsChildren).toHaveBeenCalledTimes(1);
        expect(getSnapshot).not.toHaveBeenCalled();
    });

    it('advances both house construction and building repair in a single building pass', () => {
        const fill = { scaleX: 0 };
        const prog = { visible: false, setVisible: vi.fn(), getByName: () => fill };
        const visualData = new Map<string, unknown>([['constructionProgress', prog]]);
        const house = Object.assign(
            makeDataObject(150, 100, {
                owner: 0,
                def: BUILDINGS[BuildingType.HOUSE],
                constructionComplete: false,
                constructionStartedAt: 1000,
                constructionCompletesAt: 6000,
            }),
            { visual: { getData: (k: string) => visualData.get(k), setAlpha: vi.fn() } },
        );

        const repairingBarracks = makeDataObject(250, 100, {
            owner: 0,
            def: BUILDINGS[BuildingType.BARRACKS],
            hp: 100,
            maxHp: 300,
            repairing: true,
            repairLastTick: 2000,
        });

        const getBuildingsChildren = vi.fn(() => [house, repairingBarracks]);
        const spendResources = vi.fn();
        const getSnapshot = vi.fn(() => ({
            gameTime: 3500,
            resources: { wood: 500, food: 500, gold: 500 },
            maxPopulation: 20,
            happiness: 80,
        }));

        const manager = Object.create(BuildingManager.prototype) as BuildingManager;
        (manager as unknown as { isTerritoryDirty: boolean }).isTerritoryDirty = false;
        (manager as unknown as { context: unknown }).context = {
            state: { getSnapshot, spendResources },
            entities: {
                getBuildings: () => ({ getChildren: getBuildingsChildren }),
            },
            systems: {
                getEmergentDistrictSystem: () => null,
                getTerrainSystem: () => null,
                getLogisticsCartSystem: () => null,
                getEntityFactory: () => ({ syncBuildingDamageVisual: vi.fn() }),
                getFeedbackSystem: () => ({ notifyBuildingRepaired: vi.fn() }),
                getEconomySystem: () => ({ updateStats: vi.fn() }),
            },
            scene: {},
        };

        manager.update();

        expect(getBuildingsChildren).toHaveBeenCalledTimes(1);
        expect(fill.scaleX).toBeCloseTo(0.5, 4);
        expect(repairingBarracks.getData('hp')).toBeGreaterThan(100);
        expect(spendResources).toHaveBeenCalledTimes(1);
        // 1 call for hoisted gameTime + 1 call for resources in repair tick (down from 8+)
        expect(getSnapshot).toHaveBeenCalledTimes(2);
    });

    it('deduplicates updatePreview graphics redraws, GPU text uploads, and uses treeSpatialHash for Lumber Camp highlights', () => {
        const previewGfx = makeMockGraphics();
        const treeHighlightGfx = makeMockGraphics();
        const drawIsoBuilding = vi.fn();
        const setText = vi.fn();
        const setColor = vi.fn();
        const previewText = {
            visible: false,
            setText,
            setColor,
            setPosition: vi.fn(),
            setVisible: vi.fn((v: boolean) => { previewText.visible = v; }),
            setOrigin: vi.fn(),
        };
        previewText.setOrigin.mockReturnValue(previewText);

        const previewContainer = {
            setVisible: vi.fn(),
            setPosition: vi.fn(),
            setDepth: vi.fn(),
            getAt: () => previewGfx,
            add: vi.fn(),
        };

        const tc = makeDataObject(0, 0, {
            owner: 0,
            def: BUILDINGS[BuildingType.TOWN_CENTER],
        });
        const nearbyTree = makeDataObject(80, 80, { isChopped: false });
        const treeSpatialQuery = vi.fn(() => [nearbyTree]);
        const getTreesChildren = vi.fn(() => [nearbyTree]);

        const manager = Object.create(BuildingManager.prototype) as BuildingManager;
        manager.previewBuildingType = BuildingType.LUMBER_CAMP;
        manager.previewBuilding = previewContainer as unknown as Phaser.GameObjects.Container;
        (manager as unknown as { treeHighlightGraphics: unknown }).treeHighlightGraphics = treeHighlightGfx;
        (manager as unknown as { context: unknown }).context = {
            state: {
                getSnapshot: () => ({
                    gameTime: 1000,
                    resources: { wood: 500, food: 500, gold: 500 },
                }),
            },
            entities: {
                getBuildings: () => ({ getChildren: () => [tc], getLength: () => 1 }),
                getUnits: () => ({ getChildren: () => [] }),
                getUnitSpatialHash: () => null,
                getTrees: () => ({ getChildren: getTreesChildren }),
                getTreeSpatialHash: () => ({ query: treeSpatialQuery }),
            },
            systems: {
                getTerrainSystem: () => ({
                    getHeightAt: () => 10,
                    getSlopeAt: () => ({ slope: 0.02, isBuildable: true }),
                    getBiomeLabel: () => 'Grassland',
                }),
                getEntityFactory: () => ({ drawIsoBuilding }),
                getVillagerSystem: () => ({ getAllVillagers: () => [] }),
            },
            scene: {
                add: {
                    text: () => previewText,
                    graphics: () => treeHighlightGfx,
                },
                worldLayer: { add: vi.fn() },
            } as unknown as MainScene,
        };

        // First move onto cell (iso 100, 60 -> cart 110, 10)
        manager.updatePreview(100, 60);
        expect(previewGfx.clear).toHaveBeenCalledTimes(1);
        expect(drawIsoBuilding).toHaveBeenCalledTimes(1);
        expect(treeHighlightGfx.clear).toHaveBeenCalledTimes(1);
        expect(setText).toHaveBeenCalledTimes(1);
        expect(setColor).toHaveBeenCalledTimes(1);
        // Must use spatial hash for highlights (not full map tree scan)
        expect(treeSpatialQuery).toHaveBeenCalled();
        expect(getTreesChildren).not.toHaveBeenCalled();

        // Second move within the exact same snapped grid cell & same validity color (iso 101, 60 -> cart 110.5, 9.5)
        manager.updatePreview(101, 60);
        expect(previewGfx.clear).toHaveBeenCalledTimes(1);
        expect(drawIsoBuilding).toHaveBeenCalledTimes(1);
        expect(treeHighlightGfx.clear).toHaveBeenCalledTimes(1);
        expect(setText).toHaveBeenCalledTimes(1);
        expect(setColor).toHaveBeenCalledTimes(1);

        // Third move to a different snapped grid cell refreshes tree highlights while keeping static preview geometry
        manager.updatePreview(200, 120);
        expect(treeHighlightGfx.clear).toHaveBeenCalledTimes(2);
        expect(previewGfx.clear).toHaveBeenCalledTimes(1);
    });

    it('caches demolish hover highlight in O(1) without scanning all buildings or recreating Graphics on same target', () => {
        const createdHighlights: ReturnType<typeof makeMockGraphics>[] = [];
        const addGraphics = vi.fn(() => {
            const g = makeMockGraphics();
            createdHighlights.push(g);
            return g;
        });
        const drawIsoBuilding = vi.fn();
        const getBuildingsChildren = vi.fn(() => []);

        const building = makeDataObject(100, 100, {
            owner: 0,
            def: BUILDINGS[BuildingType.HOUSE],
        });
        const visualData = new Map<string, unknown>([['building', building]]);
        const buildingVisual = {
            getData: (k: string) => visualData.get(k),
            setData: (k: string, v: unknown) => { visualData.set(k, v); },
            add: vi.fn(),
        };

        let hitTargets: unknown[] = [buildingVisual];

        const manager = Object.create(BuildingManager.prototype) as BuildingManager;
        (manager as unknown as { context: unknown }).context = {
            entities: {
                getBuildings: () => ({ getChildren: getBuildingsChildren }),
            },
            systems: {
                getEntityFactory: () => ({ drawIsoBuilding }),
            },
            scene: {
                input: { hitTestPointer: () => hitTargets },
                add: { graphics: addGraphics },
            },
        };

        const pointer = {} as Phaser.Input.Pointer;

        // Hover building twice in a row
        manager.handleDemolishHover(pointer);
        manager.handleDemolishHover(pointer);

        expect(getBuildingsChildren).not.toHaveBeenCalled();
        expect(addGraphics).toHaveBeenCalledTimes(1);
        expect(drawIsoBuilding).toHaveBeenCalledTimes(1);
        expect(createdHighlights[0].destroy).not.toHaveBeenCalled();

        // Move cursor off building -> destroys previous highlight cleanly in O(1)
        hitTargets = [];
        manager.handleDemolishHover(pointer);

        expect(getBuildingsChildren).not.toHaveBeenCalled();
        expect(createdHighlights[0].destroy).toHaveBeenCalledTimes(1);
        expect(visualData.get('demolishHighlight')).toBeNull();
    });

    it('wires idempotent SHUTDOWN teardown, removes all 6 global game.events listeners, destroys graphics, and guards update()', () => {
        const treeGfx = makeMockGraphics();
        const territoryGfx = makeMockGraphics();
        let gfxIndex = 0;

        const gameListeners = new Map<string, Set<unknown>>();
        const sceneListeners = new Map<string, Set<() => void>>();

        const gameEvents = {
            on: vi.fn((event: string, fn: unknown) => {
                if (!gameListeners.has(event)) gameListeners.set(event, new Set());
                gameListeners.get(event)!.add(fn);
            }),
            off: vi.fn((event: string, fn: unknown) => {
                gameListeners.get(event)?.delete(fn);
            }),
        };
        const sceneEvents = {
            once: vi.fn((event: string, fn: () => void) => {
                if (!sceneListeners.has(event)) sceneListeners.set(event, new Set());
                sceneListeners.get(event)!.add(fn);
            }),
            off: vi.fn((event: string, fn: () => void) => {
                sceneListeners.get(event)?.delete(fn);
            }),
            emit: (event: string) => {
                for (const fn of [...(sceneListeners.get(event) ?? [])]) {
                    sceneListeners.get(event)?.delete(fn);
                    fn();
                }
            },
        };

        const getBuildingsChildren = vi.fn(() => []);
        const ctx = {
            state: { getSnapshot: vi.fn(() => ({ gameTime: 1000, resources: { wood: 100, food: 100, gold: 100 } })) },
            events: sceneEvents,
            entities: { getBuildings: () => ({ getChildren: getBuildingsChildren }) },
            systems: {},
            scene: {
                add: { graphics: vi.fn(() => (gfxIndex++ === 0 ? treeGfx : territoryGfx)) },
                worldLayer: { add: vi.fn() },
                game: { events: gameEvents },
            },
        };

        const manager = new BuildingManager(ctx as never);
        expect(gameListeners.get('request-build')?.size).toBe(1);
        expect(gameListeners.get(EVENTS.TOGGLE_DEMOLISH)?.size).toBe(1);
        expect(gameListeners.get(EVENTS.REGROW_FOREST)?.size).toBe(1);
        expect(gameListeners.get(EVENTS.DEMOLISH_SELECTED)?.size).toBe(1);
        expect(gameListeners.get(EVENTS.BUILDING_SELECTED)?.size).toBe(1);
        expect(gameListeners.get(EVENTS.REQUEST_REPAIR)?.size).toBe(1);

        // Trigger SHUTDOWN without binding `this` (verifies arrow-bound handleShutdown), then call destroy() again
        sceneEvents.emit('shutdown');
        manager.destroy();

        expect(gameListeners.get('request-build')?.size).toBe(0);
        expect(gameListeners.get(EVENTS.TOGGLE_DEMOLISH)?.size).toBe(0);
        expect(gameListeners.get(EVENTS.REGROW_FOREST)?.size).toBe(0);
        expect(gameListeners.get(EVENTS.DEMOLISH_SELECTED)?.size).toBe(0);
        expect(gameListeners.get(EVENTS.BUILDING_SELECTED)?.size).toBe(0);
        expect(gameListeners.get(EVENTS.REQUEST_REPAIR)?.size).toBe(0);
        expect(treeGfx.destroy).toHaveBeenCalledTimes(1);
        expect(territoryGfx.destroy).toHaveBeenCalledTimes(1);

        // update() after destroy() is a no-op
        manager.update();
        expect(getBuildingsChildren).not.toHaveBeenCalled();
    });

    it('uses zero-alloc spatialHash.queryInto() in canPlace() and getWallsNear(), clears scratch, and skips inactive buildings', () => {
        const activeTc = makeDataObject(100, 100, {
            owner: 0,
            def: BUILDINGS[BuildingType.TOWN_CENTER],
        });
        const activeWall = makeDataObject(180, 100, {
            owner: 0,
            def: BUILDINGS[BuildingType.WALL],
        });
        const inactiveWall = Object.assign(
            makeDataObject(190, 100, {
                owner: 0,
                def: BUILDINGS[BuildingType.WALL],
            }),
            { active: false },
        );

        const buildingQuery = vi.fn();
        const buildingQueryInto = vi.fn((_x: number, _y: number, _r: number, out: unknown[]) => {
            out.push(activeTc, activeWall, inactiveWall);
            return out;
        });
        const unitQueryInto = vi.fn((_x: number, _y: number, _r: number, out: unknown[]) => out);
        const treeQueryInto = vi.fn((_x: number, _y: number, _r: number, out: unknown[]) => out);

        const manager = Object.create(BuildingManager.prototype) as BuildingManager;
        (manager as unknown as { context: unknown }).context = {
            state: {
                getSnapshot: () => ({
                    resources: { wood: 500, food: 500, gold: 500 },
                }),
            },
            entities: {
                getBuildings: () => ({ getChildren: () => [activeTc, activeWall, inactiveWall], getLength: () => 3 }),
                getUnits: () => ({ getChildren: () => [] }),
                getTrees: () => ({ getChildren: () => [] }),
                getUnitSpatialHash: () => ({ query: vi.fn(), queryInto: unitQueryInto }),
                getTreeSpatialHash: () => ({ query: vi.fn(), queryInto: treeQueryInto }),
            },
            systems: {
                getVillagerSystem: () => ({ getAllVillagers: () => [] }),
                getTerrainSystem: () => ({
                    getSlopeAt: () => ({ isBuildable: true }),
                    getHeightAt: () => 10,
                }),
            },
            scene: {
                buildingsSpatialHash: { query: buildingQuery, queryInto: buildingQueryInto },
            },
        };

        const check = manager.canPlace(BuildingType.HOUSE, 260, 100, 0);
        expect(check.valid).toBe(true);
        expect(buildingQuery).not.toHaveBeenCalled();
        expect(buildingQueryInto).toHaveBeenCalledTimes(1);
        expect(unitQueryInto).toHaveBeenCalledTimes(1);
        expect(treeQueryInto).toHaveBeenCalledTimes(1);
        expect((manager as unknown as { queryScratch: unknown[] }).queryScratch).toHaveLength(0);

        // getWallsNear uses buildingsSpatialHash.queryInto and filters out inactive walls
        const walls = manager.getWallsNear(185, 100, 50, 0);
        expect(walls).toEqual([activeWall]);
        expect(buildingQueryInto).toHaveBeenCalledTimes(2);
        expect((manager as unknown as { queryScratch: unknown[] }).queryScratch).toHaveLength(0);
    });

    it('skips inactive and non-radius buildings in drawTerritory() and hoists getSnapshot() in beginPlayerHouseConstruction()', () => {
        const tc = makeDataObject(100, 100, {
            owner: 0,
            def: BUILDINGS[BuildingType.TOWN_CENTER],
        });
        const inactiveTc = Object.assign(
            makeDataObject(300, 300, {
                owner: 0,
                def: BUILDINGS[BuildingType.TOWN_CENTER],
            }),
            { active: false },
        );
        const house1 = makeDataObject(150, 120, { owner: 0, def: BUILDINGS[BuildingType.HOUSE] });
        const house2 = makeDataObject(190, 120, { owner: 0, def: BUILDINGS[BuildingType.HOUSE] });
        const getHeightAt = vi.fn(() => 5);
        const territoryGfx = makeMockGraphics();
        const getSnapshot = vi.fn(() => ({
            gameTime: 4000,
            maxPopulation: 20,
            happiness: 80,
            resources: { wood: 100, food: 100, gold: 100 },
        }));
        const setMaxPopulation = vi.fn();
        const setHappiness = vi.fn();

        const manager = Object.create(BuildingManager.prototype) as BuildingManager;
        (manager as unknown as { isTerritoryDirty: boolean }).isTerritoryDirty = true;
        (manager as unknown as { territoryGraphics: unknown }).territoryGraphics = territoryGfx;
        (manager as unknown as { context: unknown }).context = {
            state: { getSnapshot, setMaxPopulation, setHappiness },
            entities: {
                getBuildings: () => ({ getChildren: () => [tc, inactiveTc, house1, house2] }),
            },
            systems: {
                getTerrainSystem: () => ({ getHeightAt }),
            },
            scene: {
                getFactionColor: () => 0x3b82f6,
            },
        };

        manager.update();
        // Only the 1 active Town Center has territoryRadius/effectRadius -> 1 terrain lookup instead of 4
        expect(getHeightAt).toHaveBeenCalledTimes(1);
        expect(territoryGfx.fillEllipse).toHaveBeenCalledTimes(1);

        // beginPlayerHouseConstruction reads state.getSnapshot() exactly once
        getSnapshot.mockClear();
        manager.beginPlayerHouseConstruction(house1 as never, 5000);
        expect(getSnapshot).toHaveBeenCalledTimes(1);
        expect(house1.getData('constructionStartedAt')).toBe(4000);
        expect(house1.getData('constructionCompletesAt')).toBe(9000);
    });
});
