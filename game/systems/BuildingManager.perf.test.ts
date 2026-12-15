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
import { BUILDINGS } from '../../constants';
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
});
