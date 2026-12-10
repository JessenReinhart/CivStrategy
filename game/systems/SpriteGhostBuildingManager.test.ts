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
import { resolveHouseVariantKey } from './HouseVariantResolver';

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
    const checkBuildValidity = vi.fn(() => isValid);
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

    it('uses the exact deterministic Roman house variant sprite in preview instead of the legacy house sprite', () => {
        const mapSeed = 42;
        const { manager, ghost } = makePreviewManager(true, {
            mapSeed,
            currentAge: Age.TOWN,
            textures: { exists: () => true },
        });

        const cursorIso = toIso(240, 160);
        manager.updatePreview(cursorIso.x, cursorIso.y);

        const expectedVariant = resolveHouseVariantKey({
            mapSeed,
            x: 240,
            y: 160,
            owner: 0,
            age: Age.TOWN,
            isCorner: false,
        });
        expect(ghost.setTexture).toHaveBeenCalledWith(expectedVariant);
        expect(ghost.setScale).toHaveBeenCalled();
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
});
