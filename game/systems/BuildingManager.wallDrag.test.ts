import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
    default: {
        Math: {
            Distance: {
                Between: vi.fn((x1: number, y1: number, x2: number, y2: number) => Math.hypot(x2 - x1, y2 - y1)),
            },
        },
        Geom: {
            Rectangle: class {
                constructor(
                    public x: number,
                    public y: number,
                    public width: number,
                    public height: number,
                ) {}
                contains(px: number, py: number) {
                    return px >= this.x && px <= this.x + this.width && py >= this.y && py <= this.y + this.height;
                }
            },
        },
    },
}));

vi.mock('../MainScene', () => ({ MainScene: class {} }));

import { BuildingType } from '../../types';
import { BUILDINGS } from '../../constants';
import { toIso } from '../utils/iso';
import { BuildingManager } from './BuildingManager';
import { SpriteGhostBuildingManager } from './SpriteGhostBuildingManager';

function makeWallDragHarness(opts: {
    wood?: number;
    blockedX?: number;
    existingWalls?: Array<{ x: number; y: number }>;
} = {}) {
    const resources = { wood: opts.wood ?? 300, food: 100, gold: 100 };
    const spawned: Array<{ type: BuildingType; x: number; y: number; owner: number }> = [];
    const spent: Array<{ wood: number; food: number; gold: number }> = [];
    const floatingTexts: Array<{ x: number; y: number; text: string }> = [];

    const graphics = {
        clear: vi.fn(),
        setDepth: vi.fn().mockReturnThis(),
        setVisible: vi.fn().mockReturnThis(),
        fillStyle: vi.fn().mockReturnThis(),
        lineStyle: vi.fn().mockReturnThis(),
        beginPath: vi.fn().mockReturnThis(),
        moveTo: vi.fn().mockReturnThis(),
        lineTo: vi.fn().mockReturnThis(),
        closePath: vi.fn().mockReturnThis(),
        fillPath: vi.fn().mockReturnThis(),
        strokePath: vi.fn().mockReturnThis(),
    };

    const previewText = {
        text: '',
        setText: vi.fn(function (this: { text: string }, value: string) {
            this.text = value;
            return this;
        }),
        setColor: vi.fn().mockReturnThis(),
        setPosition: vi.fn().mockReturnThis(),
        setVisible: vi.fn().mockReturnThis(),
        destroy: vi.fn(),
    };

    const previewBuilding = {
        list: [],
        setPosition: vi.fn().mockReturnThis(),
        setVisible: vi.fn().mockReturnThis(),
        destroy: vi.fn(),
    };

    const existingBuildingObjs = (opts.existingWalls ?? []).map((w) => ({
        x: w.x,
        y: w.y,
        active: true,
        getData: (key: string) => (key === 'def' ? BUILDINGS[BuildingType.WALL] : 0),
    }));

    const updateStats = vi.fn();
    const playConstruction = vi.fn();
    const playPlacement = vi.fn();
    const notifyBuildingComplete = vi.fn();
    const emitDustParticles = vi.fn();

    const manager = Object.create(SpriteGhostBuildingManager.prototype) as SpriteGhostBuildingManager;
    const context = {
        scene: {
            add: { graphics: vi.fn(() => graphics) },
            worldLayer: { add: vi.fn() },
            cameras: { main: { scrollX: 0, scrollY: 0, width: 1280, height: 720, shake: vi.fn() } },
        },
        state: {
            getSnapshot: () => ({ resources: { ...resources }, gameTime: 1000 }),
            spendResources: vi.fn((cost: { wood: number; food: number; gold: number }) => {
                resources.wood -= cost.wood;
                resources.food -= cost.food;
                resources.gold -= cost.gold;
                spent.push(cost);
            }),
        },
        systems: {
            getTerrainSystem: () => ({
                getHeightAt: () => 0,
                getSlopeAt: () => ({ isBuildable: true, slope: 0 }),
            }),
            getEntityFactory: () => ({
                spawnBuilding: vi.fn((type: BuildingType, x: number, y: number, owner: number) => {
                    spawned.push({ type, x, y, owner });
                    return { x, y, active: true };
                }),
            }),
            getFeedbackSystem: () => ({
                notifyBuildingComplete,
                showFloatingText: vi.fn((x: number, y: number, text: string) => {
                    floatingTexts.push({ x, y, text });
                }),
            }),
            getProceduralSound: () => ({ playConstruction, playPlacement }),
            getEconomySystem: () => ({ updateStats }),
        },
    };

    Object.assign(manager as unknown as Record<string, unknown>, {
        _context: context,
        ghostScene: {
            buildings: { getChildren: () => existingBuildingObjs },
            terrainSystem: { getHeightAt: () => 0 },
        },
        previewBuildingType: BuildingType.WALL,
        previewBuilding,
        previewText,
        emitDustParticles,
        canPlace: vi.fn((type: BuildingType, x: number, _y: number, _owner: number, checkOpts?: { checkResources?: boolean }) => {
            if (opts.blockedX !== undefined && Math.abs(x - opts.blockedX) < 1) {
                return { valid: false, reason: 'Tree in way' };
            }
            if (checkOpts?.checkResources !== false) {
                const cost = BUILDINGS[type].cost;
                if (resources.wood < cost.wood) return { valid: false, reason: 'Need more wood' };
            }
            return { valid: true };
        }),
    });

    return {
        manager,
        resources,
        spawned,
        spent,
        floatingTexts,
        graphics,
        previewText,
        updateStats,
        playConstruction,
        playPlacement,
        notifyBuildingComplete,
    };
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('BuildingManager wall-line drag-to-build (#542)', () => {
    it('drags and commits a connected L-shaped Roman stone wall line with exact resource cost', () => {
        const harness = makeWallDragHarness({ wood: 200 });
        const startIso = toIso(104, 104);
        const endIso = toIso(136, 120); // 2 east + 1 south => 4 wall segments

        expect(harness.manager.beginWallDrag(startIso.x, startIso.y)).toBe(true);
        const plan = harness.manager.updateWallDrag(endIso.x, endIso.y);
        expect(plan?.totalSegments).toBe(4);
        expect(plan?.buildableCount).toBe(4);
        expect(harness.previewText.text).toBe('4 walls · 80 wood · Release to build');

        const placed = harness.manager.commitWallDrag(endIso.x, endIso.y);
        expect(placed).toBe(4);
        expect(harness.spawned.map((s) => ({ x: s.x, y: s.y }))).toEqual([
            { x: 104, y: 104 },
            { x: 120, y: 104 },
            { x: 136, y: 104 },
            { x: 136, y: 120 },
        ]);
        expect(harness.resources.wood).toBe(120);
        expect(harness.updateStats).toHaveBeenCalledTimes(1);
        expect(harness.playConstruction).toHaveBeenCalledTimes(1);
        expect(harness.playPlacement).toHaveBeenCalledTimes(1);
        expect(harness.floatingTexts[0]?.text).toBe('4 Walls built');
    });

    it('skips blocked tiles and caps placement at affordable wood reserves', () => {
        const harness = makeWallDragHarness({ wood: 40, blockedX: 120 }); // affords 2 walls
        const startIso = toIso(104, 104);
        const endIso = toIso(168, 104); // 5 tiles: 104(ok), 120(blocked), 136(ok), 152(unaffordable), 168(unaffordable)

        harness.manager.beginWallDrag(startIso.x, startIso.y);
        const plan = harness.manager.updateWallDrag(endIso.x, endIso.y);
        expect(plan?.buildableCount).toBe(2);
        expect(plan?.blockedCount).toBe(1);
        expect(plan?.unaffordableCount).toBe(2);
        expect(harness.previewText.text).toBe('2/5 walls · 40 wood · Release to build');

        const placed = harness.manager.commitWallDrag(endIso.x, endIso.y);
        expect(placed).toBe(2);
        expect(harness.spawned.map((s) => s.x)).toEqual([104, 136]);
        expect(harness.resources.wood).toBe(0);
    });

    it('preserves single-click wall placement by delegating 1-tile drag to tryBuild', () => {
        const harness = makeWallDragHarness({ wood: 100 });
        const tryBuildSpy = vi.spyOn(BuildingManager.prototype, 'tryBuild').mockImplementation(() => undefined);
        const iso = toIso(104, 104);

        harness.manager.beginWallDrag(iso.x, iso.y);
        harness.manager.commitWallDrag(iso.x, iso.y);

        expect(tryBuildSpy).toHaveBeenCalledTimes(1);
        expect(harness.spawned.length).toBe(0);
    });

    it('cancels cleanly mid-drag via cancelBuildMode without spawning any walls', () => {
        const harness = makeWallDragHarness({ wood: 200 });
        const startIso = toIso(104, 104);
        const endIso = toIso(152, 104);

        harness.manager.beginWallDrag(startIso.x, startIso.y);
        harness.manager.updateWallDrag(endIso.x, endIso.y);
        expect(harness.manager.isWallDragActive()).toBe(true);

        harness.manager.cancelBuildMode();
        expect(harness.manager.isWallDragActive()).toBe(false);
        expect(harness.manager.commitWallDrag(endIso.x, endIso.y)).toBe(0);
        expect(harness.spawned.length).toBe(0);
        expect(harness.resources.wood).toBe(200);
    });

    it('magnetically snaps wall drag anchor flush to an adjacent existing wall', () => {
        const harness = makeWallDragHarness({
            wood: 200,
            existingWalls: [{ x: 104, y: 104 }],
        });

        // Cursor slightly past flush east edge (120, 104)
        const nearEastIso = toIso(126, 106);
        const endIso = toIso(152, 104);

        harness.manager.beginWallDrag(nearEastIso.x, nearEastIso.y);
        const plan = harness.manager.updateWallDrag(endIso.x, endIso.y);
        expect(plan?.segments[0]).toMatchObject({ x: 120, y: 104, status: 'buildable' });
        expect(plan?.segments[2]).toMatchObject({ x: 152, y: 104, status: 'buildable' });
    });
});
