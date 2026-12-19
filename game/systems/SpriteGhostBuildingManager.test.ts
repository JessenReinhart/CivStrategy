import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
    default: {
        Math: {
            Distance: {
                Between: vi.fn(() => 0),
            },
        },
        Geom: {
            Rectangle: class {},
            Intersects: {
                RectangleToRectangle: vi.fn(() => false),
            },
        },
    },
}));

vi.mock('../MainScene', () => ({ MainScene: class {} }));

import { Age, BuildingType } from '../../types';
import { toIso } from '../utils/iso';
import { BuildingManager } from './BuildingManager';
import { SpriteGhostBuildingManager } from './SpriteGhostBuildingManager';
import { BUILDING_SPRITE_VISUALS } from './BuildingSpriteVisuals';

function makePreviewManager(
    isValid: boolean,
    opts: {
        buildings?: Array<{ x: number; y: number; active: boolean; getData: (k: string) => unknown }>;
        getRoadTierAt?: (wx: number, wy: number) => number;
        textures?: { exists: (k: string) => boolean };
        mapSeed?: number;
        currentAge?: Age;
    } = {},
) {
    const updatePreview = vi.spyOn(BuildingManager.prototype, 'updatePreview').mockImplementation(() => undefined);
    const tryBuild = vi.spyOn(BuildingManager.prototype, 'tryBuild').mockImplementation(() => undefined);

    const dataStore = new Map<string, unknown>([['placementGhostSprite', true]]);
    const ghost = {
        active: true,
        width: 192,
        texture: { key: 'house' },
        getData: vi.fn((key: string) => dataStore.get(key)),
        setData: vi.fn((key: string, val: unknown) => { dataStore.set(key, val); return ghost; }),
        setTexture: vi.fn((key: string) => { ghost.texture = { key }; return ghost; }),
        setScale: vi.fn().mockReturnThis(),
        setTint: vi.fn().mockReturnThis(),
        setAlpha: vi.fn().mockReturnThis(),
        setFlipX: vi.fn().mockReturnThis(),
    };
    const checkBuildValidity = vi.fn((_x: number, _y: number, _type: BuildingType) => isValid);
    const manager = Object.create(SpriteGhostBuildingManager.prototype) as SpriteGhostBuildingManager;
    Object.assign(manager as unknown as Record<string, unknown>, {
        ghostScene: {
            mapSeed: opts.mapSeed ?? 0,
            currentAge: opts.currentAge ?? Age.VILLAGE,
            textures: opts.textures,
            buildings: { getChildren: () => opts.buildings ?? [] },
            terrainSystem: opts.getRoadTierAt ? { getRoadTierAt: opts.getRoadTierAt } : undefined,
        },
        previewBuilding: { list: [ghost] },
        previewBuildingType: BuildingType.HOUSE,
        checkBuildValidity,
    });

    return { manager, ghost, checkBuildValidity, updatePreview, tryBuild };
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('SpriteGhostBuildingManager placement feedback', () => {
    it('has a textured preview configuration for every building type', () => {
        expect(Object.keys(BUILDING_SPRITE_VISUALS).sort()).toEqual(Object.values(BuildingType).sort());
    });

    it('uses the cursor-centered snap for preview position and validity', () => {
        const { manager, ghost, checkBuildValidity, updatePreview } = makePreviewManager(true);

        manager.updatePreview(0, 0);

        expect(updatePreview).toHaveBeenCalledWith(0, -8);
        expect(checkBuildValidity).toHaveBeenCalledWith(0, 0, BuildingType.HOUSE);
        expect(ghost.setTint).toHaveBeenCalledWith(0xffffff);
        expect(ghost.setAlpha).toHaveBeenCalledWith(0.62);
    });

    it('marks invalid placement on the building sprite itself', () => {
        const { manager, ghost } = makePreviewManager(false);

        manager.updatePreview(0, 0);

        expect(ghost.setTint).toHaveBeenCalledWith(0xff5555);
        expect(ghost.setAlpha).toHaveBeenCalledWith(0.76);
    });

    it('snaps flush to an adjacent house identically in updatePreview and tryBuild and flips ghost toward east roads', () => {
        const existingHouse = {
            x: 112,
            y: 112,
            active: true,
            getData: (k: string) => (k === 'def' ? { type: BuildingType.HOUSE, width: 32, height: 32 } : undefined),
        };
        const { manager, ghost, checkBuildValidity, updatePreview, tryBuild } = makePreviewManager(true, {
            buildings: [existingHouse],
            getRoadTierAt: (wx, wy) => (wx > 170 && Math.abs(wy - 112) < 16 ? 2 : 0),
        });

        // Cursor slightly past exact flush east edge (144, 112)
        const cursorIso = toIso(154, 116);
        manager.updatePreview(cursorIso.x, cursorIso.y);
        manager.tryBuild(cursorIso.x, cursorIso.y);

        expect(checkBuildValidity).toHaveBeenCalledWith(144, 112, BuildingType.HOUSE);
        expect(updatePreview.mock.calls[0]).toEqual(tryBuild.mock.calls[0]);
        expect(ghost.setFlipX).toHaveBeenCalledWith(true);
    });

    it('falls back to the unsnapped cursor position when magnetic neighbor snap lands on an invalid tile', () => {
        const existingHouse = {
            x: 112,
            y: 112,
            active: true,
            getData: (k: string) => (k === 'def' ? { type: BuildingType.HOUSE, width: 32, height: 32 } : undefined),
        };
        const { manager, checkBuildValidity, updatePreview, tryBuild } = makePreviewManager(true, {
            buildings: [existingHouse],
        });
        // Snapped flush east slot (144, 112) is blocked (e.g., tree in way), while unsnapped cursor slot is valid.
        checkBuildValidity.mockImplementation((x: number, y: number) => !(x === 144 && y === 112));

        const cursorIso = toIso(154, 116);
        manager.updatePreview(cursorIso.x, cursorIso.y);
        manager.tryBuild(cursorIso.x, cursorIso.y);

        expect(updatePreview.mock.calls[0]).toEqual(tryBuild.mock.calls[0]);
        expect(checkBuildValidity).toHaveBeenCalledWith(144, 112, BuildingType.HOUSE);
        // Should fall back away from the blocked snapped coordinate (144, 112)
        const calledCoords = checkBuildValidity.mock.calls.map(([x, y]) => `${x},${y}`);
        expect(calledCoords.some((coord) => coord !== '144,112')).toBe(true);
    });

    it('preserves canonical painted building sprites in preview without procedural variant overrides', () => {
        const mapSeed = 42;
        const { manager, ghost } = makePreviewManager(true, {
            mapSeed,
            currentAge: Age.TOWN,
            textures: { exists: () => true },
        });

        const cursorIso = toIso(240, 160);
        manager.updatePreview(cursorIso.x, cursorIso.y);

        expect(ghost.setTexture).not.toHaveBeenCalled();
        expect(ghost.texture.key).toBe(BUILDING_SPRITE_VISUALS[BuildingType.HOUSE].key);
    });

    it('renders road-frontage chevron and urban-snap feedback cues when valid near roads, and hides when invalid', () => {
        const markerData = new Map<string, unknown>();
        const mockGraphics = {
            clear: vi.fn(),
            fillStyle: vi.fn(),
            lineStyle: vi.fn(),
            fillTriangle: vi.fn(),
            strokeTriangle: vi.fn(),
            setVisible: vi.fn(),
            getData: vi.fn((k: string) => markerData.get(k)),
            setData: vi.fn((k: string, v: unknown) => { markerData.set(k, v); return mockGraphics; }),
        };
        const previewText = {
            text: 'Click to place',
            setText: vi.fn((next: string) => { previewText.text = next; return previewText; }),
        };

        const existingHouse = {
            x: 112,
            y: 112,
            active: true,
            getData: (k: string) => (k === 'def' ? { type: BuildingType.HOUSE, width: 32, height: 32 } : undefined),
        };
        const { manager, checkBuildValidity } = makePreviewManager(true, {
            buildings: [existingHouse],
            getRoadTierAt: (wx, wy) => (wx > 170 && Math.abs(wy - 112) < 16 ? 3 : 0),
        });
        const mAny = manager as unknown as {
            ghostScene: { add?: { graphics: ReturnType<typeof vi.fn> } };
            previewBuilding: { add?: ReturnType<typeof vi.fn>; list: unknown[] };
            previewText: typeof previewText;
        };
        mAny.ghostScene.add = { graphics: vi.fn(() => mockGraphics) };
        mAny.previewBuilding.add = vi.fn((obj: unknown) => mAny.previewBuilding.list.push(obj));
        mAny.previewText = previewText;

        const cursorIso = toIso(154, 116);
        manager.updatePreview(cursorIso.x, cursorIso.y);

        expect(mockGraphics.fillStyle).toHaveBeenCalledWith(0xfbbf24, 0.92);
        expect(mockGraphics.fillTriangle).toHaveBeenCalledTimes(1);
        expect(mockGraphics.setVisible).toHaveBeenCalledWith(true);
        expect(previewText.setText).toHaveBeenCalledWith('Paved road frontage · Flush block · Click to place');

        // Invalid placement hides the road-frontage chevron
        checkBuildValidity.mockReturnValue(false);
        manager.updatePreview(cursorIso.x, cursorIso.y);
        expect(mockGraphics.setVisible).toHaveBeenLastCalledWith(false);
    });

    it('displays district synergy cue and reuses the diegetic isometric ring without redundant redraws when hovering inside a matching district', () => {
        const ringData = new Map<string, unknown>();
        const mockRing = {
            clear: vi.fn(),
            lineStyle: vi.fn(),
            beginPath: vi.fn(),
            moveTo: vi.fn(),
            lineTo: vi.fn(),
            closePath: vi.fn(),
            strokePath: vi.fn(),
            setVisible: vi.fn(),
            getData: vi.fn((k: string) => ringData.get(k)),
            setData: vi.fn((k: string, v: unknown) => { ringData.set(k, v); return mockRing; }),
        };
        const previewText = {
            text: 'Click to place',
            setText: vi.fn((next: string) => { previewText.text = next; return previewText; }),
        };
        const addGraphics = vi.fn(() => mockRing);

        const { manager, checkBuildValidity } = makePreviewManager(true);
        const mAny = manager as unknown as {
            ghostScene: {
                add?: { graphics: ReturnType<typeof vi.fn> };
                emergentDistrictSystem?: { getDistricts: () => unknown; getRealmOverview: () => unknown };
            };
            previewBuilding: { add?: ReturnType<typeof vi.fn>; list: unknown[] };
            previewBuildingType: BuildingType;
            previewText: typeof previewText;
        };
        mAny.previewBuildingType = BuildingType.MARKET;
        mAny.ghostScene.add = { graphics: addGraphics };
        mAny.ghostScene.emergentDistrictSystem = {
            getDistricts: () => [{
                id: 'd_market',
                archetype: 'market',
                defaultName: 'Market District',
                name: 'Grand Market',
                isCustomNamed: true,
                centroid: { x: 200, y: 200 },
                radius: 180,
                buildingCount: 3,
                avgHpRatio: 1,
                prosperity: 0.9,
                status: 'thriving',
            }],
            getRealmOverview: () => ({
                settlements: [],
                regionalRoutes: [],
                satelliteCount: 0,
                connectedSatellites: 0,
                raidedRoutes: 0,
            }),
        };
        mAny.previewBuilding.add = vi.fn((obj: unknown) => mAny.previewBuilding.list.push(obj));
        mAny.previewText = previewText;

        const cursorIso = toIso(200, 200);
        manager.updatePreview(cursorIso.x, cursorIso.y);
        // Hover again to verify the pooled ring graphics object is reused and redundant redraws are skipped.
        previewText.text = 'Click to place';
        manager.updatePreview(cursorIso.x, cursorIso.y);

        expect(addGraphics).toHaveBeenCalledTimes(1);
        expect(mockRing.lineStyle).toHaveBeenCalledWith(2, 0xfbbf24, 0.78);
        expect(mockRing.strokePath).toHaveBeenCalledTimes(1);
        expect(mockRing.setVisible).toHaveBeenLastCalledWith(true);
        expect(previewText.setText).toHaveBeenLastCalledWith('In Grand Market · District synergy · Click to place');

        // Invalid placement hides the district context ring.
        checkBuildValidity.mockReturnValue(false);
        manager.updatePreview(cursorIso.x, cursorIso.y);
        expect(mockRing.setVisible).toHaveBeenLastCalledWith(false);
    });

    it('displays satellite outpost founding cue and frontier ring when hovering far from existing settlements', () => {
        const ringData = new Map<string, unknown>();
        const mockRing = {
            clear: vi.fn(),
            lineStyle: vi.fn(),
            beginPath: vi.fn(),
            moveTo: vi.fn(),
            lineTo: vi.fn(),
            closePath: vi.fn(),
            strokePath: vi.fn(),
            setVisible: vi.fn(),
            getData: vi.fn((k: string) => ringData.get(k)),
            setData: vi.fn((k: string, v: unknown) => { ringData.set(k, v); return mockRing; }),
        };
        const previewText = {
            text: 'Click to place',
            setText: vi.fn((next: string) => { previewText.text = next; return previewText; }),
        };

        const { manager } = makePreviewManager(true);
        const mAny = manager as unknown as {
            ghostScene: {
                add?: { graphics: ReturnType<typeof vi.fn> };
                emergentDistrictSystem?: { getDistricts: () => unknown; getRealmOverview: () => unknown };
            };
            previewBuilding: { add?: ReturnType<typeof vi.fn>; list: unknown[] };
            previewBuildingType: BuildingType;
            previewText: typeof previewText;
        };
        mAny.previewBuildingType = BuildingType.CASTLE;
        mAny.ghostScene.add = { graphics: vi.fn(() => mockRing) };
        mAny.ghostScene.emergentDistrictSystem = {
            getDistricts: () => [],
            getRealmOverview: () => ({
                settlements: [{
                    id: 's_cap',
                    owner: 0,
                    role: 'capital',
                    name: 'Capital',
                    centroid: { x: 200, y: 200 },
                    anchor: { x: 200, y: 200 },
                    radius: 220,
                    buildingCount: 6,
                    militaryGarrison: 3,
                    status: 'connected',
                }],
                regionalRoutes: [],
                satelliteCount: 0,
                connectedSatellites: 0,
                raidedRoutes: 0,
            }),
        };
        mAny.previewBuilding.add = vi.fn((obj: unknown) => mAny.previewBuilding.list.push(obj));
        mAny.previewText = previewText;

        const distantIso = toIso(1200, 200);
        manager.updatePreview(distantIso.x, distantIso.y);

        expect(mockRing.lineStyle).toHaveBeenCalledWith(2, 0x38bdf8, 0.78);
        expect(mockRing.setVisible).toHaveBeenLastCalledWith(true);
        expect(previewText.setText).toHaveBeenLastCalledWith('Founds Border Fort · Click to place');
    });
});

describe('SpriteGhostBuildingManager — Hot-Path Optimizations (#758)', () => {
    it('reuses pooled DenseSnapNeighbor entries across updatePreview calls without reallocating', () => {
        const existingHouse = {
            x: 112,
            y: 112,
            active: true,
            getData: (k: string) => (k === 'def' ? { type: BuildingType.HOUSE, width: 32, height: 32 } : undefined),
        };
        const { manager } = makePreviewManager(true, { buildings: [existingHouse] });
        const cursorIso = toIso(154, 116);

        manager.updatePreview(cursorIso.x, cursorIso.y);
        const scratch1 = (manager as unknown as { snapNeighborScratch: unknown[] }).snapNeighborScratch;
        const entry0 = scratch1[0];
        expect(scratch1).toHaveLength(1);

        existingHouse.x = 128;
        manager.updatePreview(cursorIso.x, cursorIso.y);
        const scratch2 = (manager as unknown as { snapNeighborScratch: Array<{ x: number }> }).snapNeighborScratch;
        expect(scratch2).toBe(scratch1);
        expect(scratch2[0]).toBe(entry0);
        expect(scratch2[0].x).toBe(128);
    });

    it('invokes checkBuildValidity once (not twice) when magnetic snap succeeds', () => {
        const existingHouse = {
            x: 112,
            y: 112,
            active: true,
            getData: (k: string) => (k === 'def' ? { type: BuildingType.HOUSE, width: 32, height: 32 } : undefined),
        };
        const { manager, checkBuildValidity } = makePreviewManager(true, { buildings: [existingHouse] });
        const cursorIso = toIso(154, 116);

        manager.updatePreview(cursorIso.x, cursorIso.y);
        expect(checkBuildValidity).toHaveBeenCalledTimes(1);
        expect(checkBuildValidity).toHaveBeenCalledWith(144, 112, BuildingType.HOUSE);
    });

    it('deduplicates ghost setters, frontage chevron redraws, and previewText GPU uploads on repeated hover', () => {
        const markerData = new Map<string, unknown>();
        const mockFrontage = {
            clear: vi.fn(),
            fillStyle: vi.fn(),
            lineStyle: vi.fn(),
            fillTriangle: vi.fn(),
            strokeTriangle: vi.fn(),
            setVisible: vi.fn(),
            getData: vi.fn((k: string) => markerData.get(k)),
            setData: vi.fn((k: string, v: unknown) => { markerData.set(k, v); return mockFrontage; }),
        };
        const previewText = {
            text: 'Click to place',
            setText: vi.fn((next: string) => { previewText.text = next; return previewText; }),
        };
        const existingHouse = {
            x: 112,
            y: 112,
            active: true,
            getData: (k: string) => (k === 'def' ? { type: BuildingType.HOUSE, width: 32, height: 32 } : undefined),
        };
        const { manager, ghost, checkBuildValidity } = makePreviewManager(true, {
            buildings: [existingHouse],
            getRoadTierAt: (wx, wy) => (wx > 170 && Math.abs(wy - 112) < 16 ? 3 : 0),
        });
        const mAny = manager as unknown as {
            ghostScene: { add?: { graphics: ReturnType<typeof vi.fn> } };
            previewBuilding: { add?: ReturnType<typeof vi.fn>; list: unknown[] };
            previewText: typeof previewText;
        };
        mAny.ghostScene.add = { graphics: vi.fn(() => mockFrontage) };
        mAny.previewBuilding.add = vi.fn((obj: unknown) => mAny.previewBuilding.list.push(obj));
        mAny.previewText = previewText;

        const cursorIso = toIso(154, 116);
        manager.updatePreview(cursorIso.x, cursorIso.y);
        manager.updatePreview(cursorIso.x, cursorIso.y);
        manager.updatePreview(cursorIso.x, cursorIso.y);

        // Steady-state hover should not re-apply tint/alpha/flipX, redraw chevron, or re-append/re-upload previewText
        expect(ghost.setTint).toHaveBeenCalledTimes(1);
        expect(ghost.setAlpha).toHaveBeenCalledTimes(1);
        expect(ghost.setFlipX).toHaveBeenCalledTimes(1);
        expect(mockFrontage.clear).toHaveBeenCalledTimes(1);
        expect(mockFrontage.fillTriangle).toHaveBeenCalledTimes(1);
        expect(previewText.setText).toHaveBeenCalledTimes(1);
        expect(previewText.text).toBe('Paved road frontage · Flush block · Click to place');

        // Repeated invalid hover clears/hides frontage once, then skips redundant hidden clears
        checkBuildValidity.mockReturnValue(false);
        manager.updatePreview(cursorIso.x, cursorIso.y);
        manager.updatePreview(cursorIso.x, cursorIso.y);
        expect(mockFrontage.clear).toHaveBeenCalledTimes(2);
        expect(mockFrontage.setVisible).toHaveBeenCalledTimes(2);
        expect(mockFrontage.setVisible).toHaveBeenLastCalledWith(false);
    });

    it('guards against non-finite cursor coordinates, malformed neighbor buildings, and inactive cached overlays', () => {
        const malformedNeighbor = {
            x: Number.NaN,
            y: 112,
            active: true,
            getData: (k: string) => (k === 'def' ? { type: BuildingType.HOUSE, width: 32, height: 32 } : undefined),
        };
        const zeroWidthNeighbor = {
            x: 112,
            y: 112,
            active: true,
            getData: (k: string) => (k === 'def' ? { type: BuildingType.HOUSE, width: 0, height: 32 } : undefined),
        };
        const validNeighbor = {
            x: 112,
            y: 112,
            active: true,
            getData: (k: string) => (k === 'def' ? { type: BuildingType.HOUSE, width: 32, height: 32 } : undefined),
        };

        const { manager, checkBuildValidity, updatePreview, tryBuild } = makePreviewManager(true, {
            buildings: [malformedNeighbor, zeroWidthNeighbor, validNeighbor],
        });

        // Non-finite cursor coordinates bail out cleanly without calling super.updatePreview or tryBuild
        manager.updatePreview(Number.NaN, 100);
        manager.updatePreview(100, Number.POSITIVE_INFINITY);
        manager.tryBuild(Number.NaN, Number.NaN);
        expect(updatePreview).not.toHaveBeenCalled();
        expect(tryBuild).not.toHaveBeenCalled();
        expect(checkBuildValidity).not.toHaveBeenCalled();

        // Finite cursor coordinates skip malformed neighbors and still snap cleanly to the valid neighbor
        const cursorIso = toIso(154, 116);
        manager.updatePreview(cursorIso.x, cursorIso.y);
        expect(checkBuildValidity).toHaveBeenCalledWith(144, 112, BuildingType.HOUSE);
        const scratch = (manager as unknown as { snapNeighborScratch: unknown[] }).snapNeighborScratch;
        expect(scratch).toHaveLength(1);
    });
});
