import { describe, expect, it } from 'vitest';

import { BuildingType } from '../../types';
import { toCartesian, toIso } from '../utils/iso';
import {
    formatBuildingPlacementFeedback,
    formatUrbanPlacementCue,
    resolveBuildingRoadOrientation,
    resolveCursorAlignedPlacement,
    snapBuildingToAdjacentNeighbor,
    snapWallToAdjacentSegment,
} from './buildingPlacementSnap';
const GRID = 16;

function finalManagerCenter(inputWorldX: number, inputWorldY: number, width: number, height: number) {
    const cart = toCartesian(inputWorldX, inputWorldY);
    return {
        x: Math.floor(cart.x / GRID) * GRID + width / 2,
        y: Math.floor(cart.y / GRID) * GRID + height / 2,
    };
}

describe('cursor-aligned building placement', () => {
    it.each([
        ['House', 32, 32],
        ['Barracks', 48, 48],
        ['Farm', 64, 64],
    ])('keeps %s within half a grid cell of the pointer', (_name, width, height) => {
        const cursorCart = { x: 517, y: 493 };
        const cursor = toIso(cursorCart.x, cursorCart.y);
        const placement = resolveCursorAlignedPlacement(cursor.x, cursor.y, width, height, GRID);
        const finalCenter = finalManagerCenter(placement.inputWorldX, placement.inputWorldY, width, height);

        expect(finalCenter).toEqual({ x: placement.centerX, y: placement.centerY });
        expect(Math.abs(finalCenter.x - cursorCart.x)).toBeLessThanOrEqual(GRID / 2);
        expect(Math.abs(finalCenter.y - cursorCart.y)).toBeLessThanOrEqual(GRID / 2);
        expect((finalCenter.x - width / 2) % GRID).toBe(0);
        expect((finalCenter.y - height / 2) % GRID).toBe(0);
    });

    it.each([
        ['House', 32],
        ['Barracks', 48],
        ['Farm', 64],
    ])('preserves exact edge adjacency for %s', (_name, extent) => {
        const firstCursor = toIso(501, 509);
        const secondCursor = toIso(501 + extent, 509);
        const first = resolveCursorAlignedPlacement(firstCursor.x, firstCursor.y, extent, extent, GRID);
        const second = resolveCursorAlignedPlacement(secondCursor.x, secondCursor.y, extent, extent, GRID);

        expect(second.centerX - first.centerX).toBe(extent);
        expect(second.centerY).toBe(first.centerY);
    });

    it('guards non-positive or non-finite gridSize without returning NaN', () => {
        const cursor = toIso(200, 200);
        const zeroGrid = resolveCursorAlignedPlacement(cursor.x, cursor.y, 32, 32, 0);
        const nanGrid = resolveCursorAlignedPlacement(cursor.x, cursor.y, 32, 32, Number.NaN);

        expect(Number.isFinite(zeroGrid.centerX)).toBe(true);
        expect(Number.isFinite(zeroGrid.centerY)).toBe(true);
        expect(Number.isFinite(nanGrid.inputWorldX)).toBe(true);
        expect(Number.isFinite(nanGrid.inputWorldY)).toBe(true);
    });
});

describe('formatBuildingPlacementFeedback', () => {
    it('shows placement rejection reason directly on the ghost', () => {
        expect(formatBuildingPlacementFeedback({ valid: false, reason: 'Outside Territory' })).toBe('Outside Territory');
        expect(formatBuildingPlacementFeedback({ valid: false, reason: 'Terrain too steep' })).toBe('Terrain too steep');
        expect(formatBuildingPlacementFeedback({ valid: false, reason: 'Space Occupied' })).toBe('Space Occupied');
    });

    it('shows fertility context for valid farm placement', () => {
        expect(formatBuildingPlacementFeedback({ valid: true, farmYield: 1.2 })).toBe('Fertility ×1.2 · Click to place');
    });

    it('shows resource proximity bonus when available', () => {
        expect(formatBuildingPlacementFeedback({ valid: true, resourceBonus: 'Dense Forest +25%' })).toBe('Dense Forest +25% · Click to place');
    });

    it('shows default click-to-place instruction for other valid buildings', () => {
        expect(formatBuildingPlacementFeedback({ valid: true })).toBe('Click to place');
    });

    it('formats Living City road frontage, street corner, and flush urban snap cues', () => {
        expect(formatUrbanPlacementCue({ adjacentRoadTier: 3, isCorner: true })).toBe('Paved road frontage · Street corner');
        expect(formatUrbanPlacementCue({ adjacentRoadTier: 2, snapped: true, buildingType: BuildingType.HOUSE })).toBe('Road frontage · Flush block');
        expect(formatUrbanPlacementCue({ adjacentRoadTier: 1 })).toBe('Path frontage');
        expect(formatUrbanPlacementCue({ snapped: true, buildingType: BuildingType.FARM })).toBe('Contiguous field');
        expect(formatUrbanPlacementCue({ snapped: true, buildingType: BuildingType.WALL })).toBe('Wall aligned');
        expect(formatUrbanPlacementCue({})).toBeUndefined();

        expect(formatBuildingPlacementFeedback({
            valid: true,
            farmYield: 1.4,
            snapped: true,
            buildingType: BuildingType.FARM,
        })).toBe('Fertility ×1.4 · Contiguous field · Click to place');
    });

    it('omits non-finite farmYield and adjacentRoadTier instead of rendering NaN', () => {
        expect(formatBuildingPlacementFeedback({
            valid: true,
            farmYield: Number.NaN,
            adjacentRoadTier: Number.POSITIVE_INFINITY,
        })).toBe('Click to place');
    });
});

describe('snapWallToAdjacentSegment', () => {
    it('snaps to adjacent edge when within snap radius', () => {
        const existing = [{ x: 100, y: 100, width: 32, height: 32 }];
        // Cursor at 134, 102 (close to right edge at x=132, y=100)
        const result = snapWallToAdjacentSegment(134, 102, 32, 32, existing, 24);
        expect(result.snapped).toBe(true);
        expect(result.x).toBe(132);
        expect(result.y).toBe(100);
    });

    it('does not snap when outside snap radius or when snapRadius is non-positive or non-finite', () => {
        const existing = [{ x: 100, y: 100, width: 32, height: 32 }];
        const farResult = snapWallToAdjacentSegment(250, 250, 32, 32, existing, 24);
        expect(farResult.snapped).toBe(false);
        expect(farResult.x).toBe(250);
        expect(farResult.y).toBe(250);

        const zeroRadius = snapWallToAdjacentSegment(134, 102, 32, 32, existing, 0);
        expect(zeroRadius.snapped).toBe(false);
        expect(zeroRadius.x).toBe(134);
        expect(zeroRadius.y).toBe(102);

        const nanRadius = snapWallToAdjacentSegment(134, 102, 32, 32, existing, Number.NaN);
        expect(nanRadius.snapped).toBe(false);
    });

    it('rejects wall snap candidates that would overlap an already-occupied wall slot', () => {
        const existing = [
            { x: 100, y: 100, width: 32, height: 32 },
            { x: 132, y: 100, width: 32, height: 32 },
        ];
        // Hovering near (132, 100) must not snap onto the occupied east wall slot
        const result = snapWallToAdjacentSegment(130, 102, 32, 32, existing, 24);
        if (result.snapped) {
            expect(result.x === 132 && result.y === 100).toBe(false);
        }
    });
});

describe('snapBuildingToAdjacentNeighbor (Living City Phase 3 #450)', () => {
    it('snaps urban row buildings flush edge-to-edge without artificial gaps', () => {
        const existing = [
            { x: 112, y: 112, width: 32, height: 32, type: BuildingType.HOUSE },
        ];
        // Hover slightly offset from exact flush east edge (144, 112)
        const result = snapBuildingToAdjacentNeighbor(156, 118, 32, 32, BuildingType.HOUSE, existing, GRID, 22);
        expect(result.snapped).toBe(true);
        expect(result.centerX).toBe(144);
        expect(result.centerY).toBe(112);
        expect(finalManagerCenter(result.inputWorldX, result.inputWorldY, 32, 32)).toEqual({ x: 144, y: 112 });
    });

    it('snaps farms flush with neighboring farms but ignores incompatible building types', () => {
        const houseOnly = [
            { x: 112, y: 112, width: 32, height: 32, type: BuildingType.HOUSE },
        ];
        const nearHouse = snapBuildingToAdjacentNeighbor(162, 112, 64, 64, BuildingType.FARM, houseOnly, GRID, 22);
        expect(nearHouse.snapped).toBe(false);

        const farmNeighbor = [
            { x: 128, y: 128, width: 64, height: 64, type: BuildingType.FARM },
        ];
        const nearFarm = snapBuildingToAdjacentNeighbor(202, 134, 64, 64, BuildingType.FARM, farmNeighbor, GRID, 22);
        expect(nearFarm.snapped).toBe(true);
        expect(nearFarm.centerX).toBe(192);
        expect(nearFarm.centerY).toBe(128);
    });

    it('rejects flush snap candidates that would overlap another existing structure', () => {
        const existing = [
            { x: 112, y: 112, width: 32, height: 32, type: BuildingType.HOUSE },
            { x: 144, y: 112, width: 32, height: 32, type: BuildingType.HOUSE },
        ];
        // Hovering near (144, 112) cannot snap onto the occupied east slot of the first house
        const result = snapBuildingToAdjacentNeighbor(142, 114, 32, 32, BuildingType.HOUSE, existing, GRID, 22);
        if (result.snapped) {
            expect(result.centerX === 144 && result.centerY === 112).toBe(false);
        }
    });

    it('prunes distant neighbors cleanly and handles non-positive snapRadius in dense settlements', () => {
        const denseCity = Array.from({ length: 200 }, (_, i) => ({
            x: 2000 + (i % 20) * 64,
            y: 2000 + Math.floor(i / 20) * 64,
            width: 32,
            height: 32,
            type: BuildingType.HOUSE,
        }));
        denseCity.push({ x: 320, y: 320, width: 32, height: 32, type: BuildingType.HOUSE });

        const snapped = snapBuildingToAdjacentNeighbor(324, 355, 32, 32, BuildingType.HOUSE, denseCity, GRID, 22);
        expect(snapped.snapped).toBe(true);
        expect(snapped.centerX).toBe(320);
        expect(snapped.centerY).toBe(352);

        const disabled = snapBuildingToAdjacentNeighbor(324, 355, 32, 32, BuildingType.HOUSE, denseCity, GRID, 0);
        expect(disabled.snapped).toBe(false);
        expect(disabled.centerX).toBe(324);
        expect(disabled.centerY).toBe(355);

        const nanRadius = snapBuildingToAdjacentNeighbor(324, 355, 32, 32, BuildingType.HOUSE, denseCity, GRID, Number.POSITIVE_INFINITY);
        expect(nanRadius.snapped).toBe(false);
    });
});

describe('resolveBuildingRoadOrientation (Living City Phase 3 #450)', () => {
    it('defaults deterministically to south with flipX false when no road is nearby', () => {
        const orientation = resolveBuildingRoadOrientation(200, 200, 32, 32, () => 0);
        expect(orientation.entranceSide).toBe('south');
        expect(orientation.flipX).toBe(false);
        expect(orientation.adjacentRoadTier).toBe(0);
        expect(orientation.entrancePoint).toEqual({ x: 200, y: 228 });
    });

    it('orients toward the highest-tier adjacent emergent road and flips facade for east/north streets', () => {
        // Worn trail (tier 1) on south, Paved road (tier 3) on east -> chooses east + flipX: true
        const orientation = resolveBuildingRoadOrientation(200, 200, 32, 32, (wx, wy) => {
            if (wx > 220 && Math.abs(wy - 200) < 10) return 3;
            if (wy > 220 && Math.abs(wx - 200) < 10) return 1;
            return 0;
        });
        expect(orientation.entranceSide).toBe('east');
        expect(orientation.flipX).toBe(true);
        expect(orientation.adjacentRoadTier).toBe(3);
        expect(orientation.entrancePoint).toEqual({ x: 228, y: 200 });
    });

    it('supports west and north road orientation and breaks equal-score ties in south -> east -> west -> north order', () => {
        const westOnly = resolveBuildingRoadOrientation(200, 200, 32, 32, (wx) => (wx < 180 ? 2 : 0));
        expect(westOnly.entranceSide).toBe('west');
        expect(westOnly.flipX).toBe(false);
        expect(westOnly.entrancePoint).toEqual({ x: 172, y: 200 });

        const northOnly = resolveBuildingRoadOrientation(200, 200, 32, 32, (_wx, wy) => (wy < 180 ? 2 : 0));
        expect(northOnly.entranceSide).toBe('north');
        expect(northOnly.flipX).toBe(true);
        expect(northOnly.entrancePoint).toEqual({ x: 200, y: 172 });

        // Equal tier on all 4 sides keeps south as deterministic tie-breaker
        const tiedAll = resolveBuildingRoadOrientation(200, 200, 32, 32, () => 2);
        expect(tiedAll.entranceSide).toBe('south');
        expect(tiedAll.flipX).toBe(false);
        expect(tiedAll.adjacentRoadTier).toBe(2);
    });

    it('ignores non-finite road probe tiers cleanly', () => {
        const orientation = resolveBuildingRoadOrientation(200, 200, 32, 32, (wx) =>
            (wx > 220 ? Number.POSITIVE_INFINITY : Number.NaN),
        );
        expect(orientation.entranceSide).toBe('south');
        expect(orientation.adjacentRoadTier).toBe(0);
    });

    it('sanitizes non-finite or negative coordinates and footprint dimensions across placement helpers', () => {
        const cursor = resolveCursorAlignedPlacement(
            Number.NaN,
            Number.POSITIVE_INFINITY,
            -32,
            Number.NaN,
            GRID,
            () => Number.NaN,
        );
        expect(Number.isFinite(cursor.centerX)).toBe(true);
        expect(Number.isFinite(cursor.centerY)).toBe(true);
        expect(Number.isFinite(cursor.inputWorldX)).toBe(true);
        expect(Number.isFinite(cursor.inputWorldY)).toBe(true);

        const wallList = [
            null as unknown as { x: number; y: number; width: number; height: number },
            { x: Number.NaN, y: 100, width: 32, height: 32 },
            { x: 100, y: 100, width: 32, height: 32 },
        ];
        const validWallSnap = snapWallToAdjacentSegment(134, 102, 32, 32, wallList, 24);
        expect(validWallSnap).toEqual({ x: 132, y: 100, snapped: true });

        const nanWallSnap = snapWallToAdjacentSegment(Number.NaN, Number.POSITIVE_INFINITY, 32, 32, wallList, 24);
        expect(nanWallSnap).toEqual({ x: 0, y: 0, snapped: false });

        const buildingList = [
            undefined as unknown as { x: number; y: number; width: number; height: number; type: BuildingType },
            { x: 112, y: 112, width: -16, height: 32, type: BuildingType.HOUSE },
            { x: 112, y: 112, width: 32, height: 32, type: BuildingType.HOUSE },
        ];
        const validBuildingSnap = snapBuildingToAdjacentNeighbor(156, 118, 32, 32, BuildingType.HOUSE, buildingList, GRID, 22);
        expect(validBuildingSnap.snapped).toBe(true);
        expect(validBuildingSnap.centerX).toBe(144);

        const nanBuildingSnap = snapBuildingToAdjacentNeighbor(Number.NaN, Number.NEGATIVE_INFINITY, Number.NaN, -32, BuildingType.HOUSE, buildingList, GRID, 22);
        expect(nanBuildingSnap.snapped).toBe(false);
        expect(Number.isFinite(nanBuildingSnap.centerX)).toBe(true);
        expect(Number.isFinite(nanBuildingSnap.centerY)).toBe(true);
        expect(Number.isFinite(nanBuildingSnap.inputWorldX)).toBe(true);
        expect(Number.isFinite(nanBuildingSnap.inputWorldY)).toBe(true);

        const probedCoords: Array<{ wx: number; wy: number }> = [];
        const orientation = resolveBuildingRoadOrientation(
            Number.NaN,
            Number.POSITIVE_INFINITY,
            -32,
            Number.NaN,
            (wx, wy) => {
                probedCoords.push({ wx, wy });
                return 0;
            },
        );
        expect(probedCoords.length).toBe(8);
        expect(probedCoords.every((pt) => Number.isFinite(pt.wx) && Number.isFinite(pt.wy))).toBe(true);
        expect(orientation.entranceSide).toBe('south');
        expect(orientation.entrancePoint).toEqual({ x: 0, y: 12 });
    });
});
