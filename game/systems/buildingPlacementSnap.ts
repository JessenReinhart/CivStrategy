import { BuildingType } from '../../types';
import { toCartesianElev, toIso, type TerrainHeightSampler } from '../utils/iso';

export interface CursorAlignedPlacement {
    inputWorldX: number;
    inputWorldY: number;
    centerX: number;
    centerY: number;
}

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
    const cart = toCartesianElev(worldX, worldY, getHeight);
    const centerX = Math.round((cart.x - width / 2) / gridSize) * gridSize + width / 2;
    const centerY = Math.round((cart.y - height / 2) / gridSize) * gridSize + height / 2;

    const inputCartX = centerX - width / 2 + gridSize / 2;
    const inputCartY = centerY - height / 2 + gridSize / 2;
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
    const tags: string[] = [];

    if (typeof input.adjacentRoadTier === 'number' && input.adjacentRoadTier > 0) {
        if (input.adjacentRoadTier >= 3) {
            tags.push('Paved road frontage');
        } else if (input.adjacentRoadTier >= 2) {
            tags.push('Road frontage');
        } else {
            tags.push('Path frontage');
        }
    }

    if (input.isCorner) {
        tags.push('Street corner');
    } else if (input.snapped) {
        if (input.buildingType === BuildingType.WALL) {
            tags.push('Wall aligned');
        } else if (input.buildingType === BuildingType.FARM) {
            tags.push('Contiguous field');
        } else {
            tags.push('Flush block');
        }
    }

    return tags.length > 0 ? tags.join(' · ') : undefined;
}

export function formatBuildingPlacementFeedback(feedback: BuildingPlacementFeedback): string {
    if (!feedback.valid) return feedback.reason ?? 'Unable to build';

    const parts: string[] = [];
    if (feedback.farmYield !== undefined) {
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

/**
 * Magnetically snaps a wall or palisade piece to align seamlessly with an
 * adjacent existing wall piece within snapRadius.
 */
export function snapWallToAdjacentSegment(
    centerX: number,
    centerY: number,
    width: number,
    height: number,
    existingWalls: WallSegment[],
    snapRadius: number = 24,
): { x: number; y: number; snapped: boolean } {
    let bestDistSq = snapRadius * snapRadius;
    let bestX = centerX;
    let bestY = centerY;
    let snapped = false;

    for (const wall of existingWalls) {
        const candidates = [
            { x: wall.x + (wall.width + width) / 2, y: wall.y },
            { x: wall.x - (wall.width + width) / 2, y: wall.y },
            { x: wall.x, y: wall.y + (wall.height + height) / 2 },
            { x: wall.x, y: wall.y - (wall.height + height) / 2 },
        ];
        for (const cand of candidates) {
            const dx = cand.x - centerX;
            const dy = cand.y - centerY;
            const dSq = dx * dx + dy * dy;
            if (dSq < bestDistSq) {
                bestDistSq = dSq;
                bestX = cand.x;
                bestY = cand.y;
                snapped = true;
            }
        }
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
    const aLeft = ax - aw / 2;
    const aRight = ax + aw / 2;
    const aTop = ay - ah / 2;
    const aBottom = ay + ah / 2;

    const bLeft = bx - bw / 2;
    const bRight = bx + bw / 2;
    const bTop = by - bh / 2;
    const bBottom = by + bh / 2;

    return aLeft < bRight && aRight > bLeft && aTop < bBottom && aBottom > bTop;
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
    let bestDistSq = snapRadius * snapRadius;
    let bestX = centerX;
    let bestY = centerY;
    let snapped = false;

    for (let i = 0; i < existingBuildings.length; i++) {
        const neighbor = existingBuildings[i];
        if (!canSnapFlushWithNeighbor(buildingType, neighbor.type)) continue;

        const candidates = [
            { x: neighbor.x + (neighbor.width + width) / 2, y: neighbor.y },
            { x: neighbor.x - (neighbor.width + width) / 2, y: neighbor.y },
            { x: neighbor.x, y: neighbor.y + (neighbor.height + height) / 2 },
            { x: neighbor.x, y: neighbor.y - (neighbor.height + height) / 2 },
        ];

        for (let c = 0; c < candidates.length; c++) {
            const cand = candidates[c];
            const dx = cand.x - centerX;
            const dy = cand.y - centerY;
            const dSq = dx * dx + dy * dy;
            if (dSq >= bestDistSq) continue;

            // Reject any candidate that overlaps another existing building's area
            let blocked = false;
            for (let k = 0; k < existingBuildings.length; k++) {
                const other = existingBuildings[k];
                if (hasStrictAreaOverlap(cand.x, cand.y, width, height, other.x, other.y, other.width, other.height)) {
                    blocked = true;
                    break;
                }
            }
            if (blocked) continue;

            bestDistSq = dSq;
            bestX = cand.x;
            bestY = cand.y;
            snapped = true;
        }
    }

    const inputCartX = bestX - width / 2 + gridSize / 2;
    const inputCartY = bestY - height / 2 + gridSize / 2;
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
    const hw = width / 2;
    const hh = height / 2;

    const sides: Array<{
        side: BuildingEntranceSide;
        nearX: number;
        nearY: number;
        farX: number;
        farY: number;
        entranceX: number;
        entranceY: number;
        flipX: boolean;
    }> = [
        {
            side: 'south',
            nearX: x,
            nearY: y + hh + ROAD_PROBE_NEAR_OFFSET,
            farX: x,
            farY: y + hh + ROAD_PROBE_FAR_OFFSET,
            entranceX: x,
            entranceY: y + hh + ENTRANCE_CLEARANCE_PX,
            flipX: false,
        },
        {
            side: 'east',
            nearX: x + hw + ROAD_PROBE_NEAR_OFFSET,
            nearY: y,
            farX: x + hw + ROAD_PROBE_FAR_OFFSET,
            farY: y,
            entranceX: x + hw + ENTRANCE_CLEARANCE_PX,
            entranceY: y,
            flipX: true,
        },
        {
            side: 'west',
            nearX: x - hw - ROAD_PROBE_NEAR_OFFSET,
            nearY: y,
            farX: x - hw - ROAD_PROBE_FAR_OFFSET,
            farY: y,
            entranceX: x - hw - ENTRANCE_CLEARANCE_PX,
            entranceY: y,
            flipX: false,
        },
        {
            side: 'north',
            nearX: x,
            nearY: y - hh - ROAD_PROBE_NEAR_OFFSET,
            farX: x,
            farY: y - hh - ROAD_PROBE_FAR_OFFSET,
            entranceX: x,
            entranceY: y - hh - ENTRANCE_CLEARANCE_PX,
            flipX: true,
        },
    ];

    let best = sides[0];
    let bestScore = 0;
    let bestTier = 0;

    for (let i = 0; i < sides.length; i++) {
        const s = sides[i];
        const nearTier = Math.max(0, probeRoadTier(s.nearX, s.nearY));
        const farTier = Math.max(0, probeRoadTier(s.farX, s.farY));
        const score = nearTier * 2 + farTier;
        if (score > bestScore) {
            bestScore = score;
            best = s;
            bestTier = Math.max(nearTier, farTier);
        }
    }

    return {
        entranceSide: best.side,
        entrancePoint: { x: best.entranceX, y: best.entranceY },
        flipX: best.flipX,
        adjacentRoadTier: bestTier,
    };
}
