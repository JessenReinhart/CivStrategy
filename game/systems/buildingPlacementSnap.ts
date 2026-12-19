import { BuildingType } from '../../types';
import { toCartesianElev, toIso, type TerrainHeightSampler } from '../utils/iso';

export interface CursorAlignedPlacement {
    inputWorldX: number;
    inputWorldY: number;
    centerX: number;
    centerY: number;
}

const safeRoadTier = (tier: number): number =>
    (Number.isFinite(tier) && tier > 0 ? tier : 0);

/** Resolve the footprint-aligned building center nearest the player's pointer.
 * BuildingManager consumes a point inside a footprint-origin grid cell and then
 * adds half the footprint. This adapter preserves that grid contract while
 * making the visible building center track the cursor instead of drifting by
 * half a footprint for larger buildings.
 */
export function resolveCursorAlignedPlacement(
    worldX: number,
    worldY: number,
    width: number,
    height: number,
    gridSize: number,
    getHeight?: TerrainHeightSampler,
): CursorAlignedPlacement {
    const safeGrid = Number.isFinite(gridSize) && gridSize > 0 ? gridSize : 1;
    const safeWidth = Number.isFinite(width) ? width : 0;
    const safeHeight = Number.isFinite(height) ? height : 0;
    const cart = toCartesianElev(worldX, worldY, getHeight);
    const centerX = Math.round((cart.x - safeWidth / 2) / safeGrid) * safeGrid + safeWidth / 2;
    const centerY = Math.round((cart.y - safeHeight / 2) / safeGrid) * safeGrid + safeHeight / 2;

    const inputCartX = centerX - safeWidth / 2 + safeGrid / 2;
    const inputCartY = centerY - safeHeight / 2 + safeGrid / 2;
    const input = toIso(inputCartX, inputCartY);

    return {
        inputWorldX: input.x,
        inputWorldY: input.y,
        centerX,
        centerY,
    };
}

export interface UrbanPlacementCueInput {
    readonly snapped?: boolean;
    readonly isCorner?: boolean;
    readonly adjacentRoadTier?: number;
    readonly buildingType?: BuildingType;
}

export interface BuildingPlacementFeedback extends UrbanPlacementCueInput {
    valid: boolean;
    reason?: string;
    farmYield?: number;
    resourceBonus?: string;
}

/**
 * Formats concise Living City Phase 3 urban-form placement cues (road frontage,
 * orthogonal street corners, flush urban blocks, contiguous fields, and aligned walls).
 */
export function formatUrbanPlacementCue(input: UrbanPlacementCueInput): string | undefined {
    let roadTag: string | undefined;
    if (typeof input.adjacentRoadTier === 'number' && Number.isFinite(input.adjacentRoadTier) && input.adjacentRoadTier > 0) {
        if (input.adjacentRoadTier >= 3) {
            roadTag = 'Paved road frontage';
        } else if (input.adjacentRoadTier >= 2) {
            roadTag = 'Road frontage';
        } else {
            roadTag = 'Path frontage';
        }
    }

    let snapTag: string | undefined;
    if (input.isCorner) {
        snapTag = 'Street corner';
    } else if (input.snapped) {
        if (input.buildingType === BuildingType.WALL) {
            snapTag = 'Wall aligned';
        } else if (input.buildingType === BuildingType.FARM) {
            snapTag = 'Contiguous field';
        } else {
            snapTag = 'Flush block';
        }
    }

    if (roadTag && snapTag) return `${roadTag} · ${snapTag}`;
    return roadTag ?? snapTag;
}

export function formatBuildingPlacementFeedback(feedback: BuildingPlacementFeedback): string {
    if (!feedback.valid) return feedback.reason ?? 'Unable to build';

    const parts: string[] = [];
    if (typeof feedback.farmYield === 'number' && Number.isFinite(feedback.farmYield)) {
        parts.push(`Fertility ×${feedback.farmYield.toFixed(1)}`);
    } else if (feedback.resourceBonus) {
        parts.push(feedback.resourceBonus);
    }

    const urbanCue = formatUrbanPlacementCue(feedback);
    if (urbanCue) {
        parts.push(urbanCue);
    }

    parts.push('Click to place');
    return parts.join(' · ');
}

export interface WallSegment {
    x: number;
    y: number;
    width: number;
    height: number;
}

function hasStrictAreaOverlap(
    ax: number,
    ay: number,
    aw: number,
    ah: number,
    bx: number,
    by: number,
    bw: number,
    bh: number,
): boolean {
    const aLeft = ax - aw * 0.5;
    const aRight = ax + aw * 0.5;
    const aTop = ay - ah * 0.5;
    const aBottom = ay + ah * 0.5;

    const bLeft = bx - bw * 0.5;
    const bRight = bx + bw * 0.5;
    const bTop = by - bh * 0.5;
    const bBottom = by + bh * 0.5;

    return aLeft < bRight && aRight > bLeft && aTop < bBottom && aBottom > bTop;
}

/**
 * Magnetically snaps a wall or palisade piece to align seamlessly with an
 * adjacent existing wall piece within snapRadius, rejecting occupied slots.
 */
export function snapWallToAdjacentSegment(
    centerX: number,
    centerY: number,
    width: number,
    height: number,
    existingWalls: readonly WallSegment[],
    snapRadius: number = 24,
): { x: number; y: number; snapped: boolean } {
    if (
        !Number.isFinite(snapRadius)
        || snapRadius <= 0
        || !Number.isFinite(centerX)
        || !Number.isFinite(centerY)
        || !Number.isFinite(width)
        || !Number.isFinite(height)
        || existingWalls.length === 0
    ) {
        return { x: centerX, y: centerY, snapped: false };
    }

    let bestDistSq = snapRadius * snapRadius;
    let bestX = centerX;
    let bestY = centerY;
    let snapped = false;

    const considerCandidate = (candX: number, candY: number): void => {
        const dx = candX - centerX;
        const dy = candY - centerY;
        const dSq = dx * dx + dy * dy;
        if (dSq >= bestDistSq) return;

        for (let k = 0; k < existingWalls.length; k++) {
            const other = existingWalls[k];
            if (hasStrictAreaOverlap(candX, candY, width, height, other.x, other.y, other.width, other.height)) {
                return;
            }
        }

        bestDistSq = dSq;
        bestX = candX;
        bestY = candY;
        snapped = true;
    };

    for (let i = 0; i < existingWalls.length; i++) {
        const wall = existingWalls[i];
        if (!Number.isFinite(wall.x) || !Number.isFinite(wall.y) || !Number.isFinite(wall.width) || !Number.isFinite(wall.height)) {
            continue;
        }
        const stepX = (wall.width + width) * 0.5;
        const stepY = (wall.height + height) * 0.5;
        if (
            Math.abs(wall.x - centerX) > stepX + snapRadius
            || Math.abs(wall.y - centerY) > stepY + snapRadius
        ) {
            continue;
        }

        considerCandidate(wall.x + stepX, wall.y);
        considerCandidate(wall.x - stepX, wall.y);
        considerCandidate(wall.x, wall.y + stepY);
        considerCandidate(wall.x, wall.y - stepY);
    }

    return { x: bestX, y: bestY, snapped };
}

export interface DenseSnapNeighbor {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly type: BuildingType;
}

export interface DensePlacementResult extends CursorAlignedPlacement {
    readonly snapped: boolean;
}

const URBAN_ROW_BUILDING_TYPES = new Set<BuildingType>([
    BuildingType.HOUSE,
    BuildingType.MARKET,
    BuildingType.BARRACKS,
    BuildingType.LUMBER_CAMP,
    BuildingType.HUNTERS_LODGE,
]);

export const ROAD_FACING_BUILDING_TYPES = new Set<BuildingType>([
    BuildingType.HOUSE,
    BuildingType.MARKET,
    BuildingType.BARRACKS,
    BuildingType.LUMBER_CAMP,
    BuildingType.HUNTERS_LODGE,
    BuildingType.TOWN_CENTER,
]);

/**
 * Returns true when `buildingType` should magnetically snap flush edge-to-edge
 * beside `neighborType` to form dense urban blocks, contiguous fields, or wall lines.
 */
export function canSnapFlushWithNeighbor(
    buildingType: BuildingType,
    neighborType: BuildingType,
): boolean {
    if (buildingType === BuildingType.WALL) {
        return neighborType === BuildingType.WALL;
    }
    if (buildingType === BuildingType.FARM) {
        return neighborType === BuildingType.FARM;
    }
    if (URBAN_ROW_BUILDING_TYPES.has(buildingType)) {
        return URBAN_ROW_BUILDING_TYPES.has(neighborType);
    }
    return false;
}

/**
 * Living City Phase 3 — Dense adjacent building support without artificial gaps.
 *
 * Magnetically snaps compatible urban structures (houses, farms, workshops,
 * markets, barracks, walls) flush edge-to-edge with adjacent structures within
 * `snapRadius`, rejecting any candidate that would overlap an existing footprint.
 */
export function snapBuildingToAdjacentNeighbor(
    centerX: number,
    centerY: number,
    width: number,
    height: number,
    buildingType: BuildingType,
    existingBuildings: readonly DenseSnapNeighbor[],
    gridSize: number,
    snapRadius: number = 22,
): DensePlacementResult {
    const canSnap = Number.isFinite(snapRadius)
        && snapRadius > 0
        && Number.isFinite(centerX)
        && Number.isFinite(centerY)
        && Number.isFinite(width)
        && Number.isFinite(height)
        && existingBuildings.length > 0;
    let bestDistSq = canSnap ? snapRadius * snapRadius : 0;
    let bestX = centerX;
    let bestY = centerY;
    let snapped = false;

    if (canSnap) {
        const considerCandidate = (candX: number, candY: number): void => {
            const dx = candX - centerX;
            const dy = candY - centerY;
            const dSq = dx * dx + dy * dy;
            if (dSq >= bestDistSq) return;

            for (let k = 0; k < existingBuildings.length; k++) {
                const other = existingBuildings[k];
                if (hasStrictAreaOverlap(candX, candY, width, height, other.x, other.y, other.width, other.height)) {
                    return;
                }
            }

            bestDistSq = dSq;
            bestX = candX;
            bestY = candY;
            snapped = true;
        };

        for (let i = 0; i < existingBuildings.length; i++) {
            const neighbor = existingBuildings[i];
            if (!canSnapFlushWithNeighbor(buildingType, neighbor.type)) continue;
            if (!Number.isFinite(neighbor.x) || !Number.isFinite(neighbor.y) || !Number.isFinite(neighbor.width) || !Number.isFinite(neighbor.height)) {
                continue;
            }

            const stepX = (neighbor.width + width) * 0.5;
            const stepY = (neighbor.height + height) * 0.5;
            if (
                Math.abs(neighbor.x - centerX) > stepX + snapRadius
                || Math.abs(neighbor.y - centerY) > stepY + snapRadius
            ) {
                continue;
            }

            considerCandidate(neighbor.x + stepX, neighbor.y);
            considerCandidate(neighbor.x - stepX, neighbor.y);
            considerCandidate(neighbor.x, neighbor.y + stepY);
            considerCandidate(neighbor.x, neighbor.y - stepY);
        }
    }

    const safeGrid = Number.isFinite(gridSize) && gridSize > 0 ? gridSize : 1;
    const inputCartX = bestX - width * 0.5 + safeGrid * 0.5;
    const inputCartY = bestY - height * 0.5 + safeGrid * 0.5;
    const input = toIso(inputCartX, inputCartY);

    return {
        inputWorldX: input.x,
        inputWorldY: input.y,
        centerX: bestX,
        centerY: bestY,
        snapped,
    };
}

export type BuildingEntranceSide = 'south' | 'east' | 'west' | 'north';

export interface BuildingRoadOrientation {
    readonly entranceSide: BuildingEntranceSide;
    readonly entrancePoint: { readonly x: number; readonly y: number };
    readonly flipX: boolean;
    readonly adjacentRoadTier: number;
}

const ENTRANCE_CLEARANCE_PX = 12;
const ROAD_PROBE_NEAR_OFFSET = 24;
const ROAD_PROBE_FAR_OFFSET = 56;

/**
 * Living City Phase 3 — Building entrances & orientation responding to roads.
 *
 * Probes emergent road tiers on all 4 cardinal sides of a building footprint
 * and orients its entrance point and isometric sprite flip toward the highest-tier
 * adjacent street. Defaults deterministically to `'south'` (`flipX: false`) when
 * no road is nearby.
 */
export function resolveBuildingRoadOrientation(
    x: number,
    y: number,
    width: number,
    height: number,
    probeRoadTier: (wx: number, wy: number) => number,
): BuildingRoadOrientation {
    const hw = width * 0.5;
    const hh = height * 0.5;

    let bestSide: BuildingEntranceSide = 'south';
    let bestEntranceX = x;
    let bestEntranceY = y + hh + ENTRANCE_CLEARANCE_PX;
    let bestFlipX = false;
    let bestScore = 0;
    let bestTier = 0;

    // South (default tie-breaker)
    {
        const nearTier = safeRoadTier(probeRoadTier(x, y + hh + ROAD_PROBE_NEAR_OFFSET));
        const farTier = safeRoadTier(probeRoadTier(x, y + hh + ROAD_PROBE_FAR_OFFSET));
        const score = nearTier * 2 + farTier;
        if (score > bestScore) {
            bestScore = score;
            bestTier = Math.max(nearTier, farTier);
        }
    }

    // East
    {
        const nearTier = safeRoadTier(probeRoadTier(x + hw + ROAD_PROBE_NEAR_OFFSET, y));
        const farTier = safeRoadTier(probeRoadTier(x + hw + ROAD_PROBE_FAR_OFFSET, y));
        const score = nearTier * 2 + farTier;
        if (score > bestScore) {
            bestScore = score;
            bestSide = 'east';
            bestEntranceX = x + hw + ENTRANCE_CLEARANCE_PX;
            bestEntranceY = y;
            bestFlipX = true;
            bestTier = Math.max(nearTier, farTier);
        }
    }

    // West
    {
        const nearTier = safeRoadTier(probeRoadTier(x - hw - ROAD_PROBE_NEAR_OFFSET, y));
        const farTier = safeRoadTier(probeRoadTier(x - hw - ROAD_PROBE_FAR_OFFSET, y));
        const score = nearTier * 2 + farTier;
        if (score > bestScore) {
            bestScore = score;
            bestSide = 'west';
            bestEntranceX = x - hw - ENTRANCE_CLEARANCE_PX;
            bestEntranceY = y;
            bestFlipX = false;
            bestTier = Math.max(nearTier, farTier);
        }
    }

    // North
    {
        const nearTier = safeRoadTier(probeRoadTier(x, y - hh - ROAD_PROBE_NEAR_OFFSET));
        const farTier = safeRoadTier(probeRoadTier(x, y - hh - ROAD_PROBE_FAR_OFFSET));
        const score = nearTier * 2 + farTier;
        if (score > bestScore) {
            bestSide = 'north';
            bestEntranceX = x;
            bestEntranceY = y - hh - ENTRANCE_CLEARANCE_PX;
            bestFlipX = true;
            bestTier = Math.max(nearTier, farTier);
        }
    }

    return {
        entranceSide: bestSide,
        entrancePoint: { x: bestEntranceX, y: bestEntranceY },
        flipX: bestFlipX,
        adjacentRoadTier: bestTier,
    };
}
