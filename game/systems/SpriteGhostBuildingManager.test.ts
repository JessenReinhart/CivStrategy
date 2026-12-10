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
});
