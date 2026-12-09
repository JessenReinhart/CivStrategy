/**
 * Geometry for the fog-of-war "explored" memory mask.
 *
 * The fog is drawn in screen space every frame from live vision only, so the
 * memory of terrain the player has already seen lives in a coarse, world-space
 * mask instead. The world mask is stored in iso coordinates (the same space the
 * fog stamps use) and composited into the screen fog with one translate + uniform
 * scale, which keeps the mask stable while the camera moves.
 */

/** Largest side of the explored mask texture, in texels. */
export const EXPLORED_MASK_MAX_DIMENSION = 1024;

export interface ExploredMaskLayout {
    /** Iso-space x of the mask's left edge (the world rectangle x - y). */
    isoMinX: number;
    /** Iso-space y of the mask's top edge ((x + y) / 2). */
    isoMinY: number;
    width: number;
    height: number;
    /** Mask texels per iso world unit. */
    scale: number;
}

/**
 * Size a mask that covers the whole cartesian map once it is projected to iso.
 * A cartesian rectangle [0, width] x [0, height] maps to iso x in
 * [-height, width] and iso y in [0, (width + height) / 2].
 */
export function computeExploredMaskLayout(
    mapWidth: number,
    mapHeight: number,
    maxDimension: number = EXPLORED_MASK_MAX_DIMENSION,
): ExploredMaskLayout {
    const safeWidth = Math.max(1, Math.round(Number.isFinite(mapWidth) ? mapWidth : 0));
    const safeHeight = Math.max(1, Math.round(Number.isFinite(mapHeight) ? mapHeight : 0));
    const isoWidth = safeWidth + safeHeight;
    const isoHeight = isoWidth / 2;
    const limit = Math.max(1, maxDimension);
    const scale = Math.min(1, limit / Math.max(isoWidth, isoHeight));

    return {
        isoMinX: -safeHeight,
        isoMinY: 0,
        width: Math.max(1, Math.ceil(isoWidth * scale)),
        height: Math.max(1, Math.ceil(isoHeight * scale)),
        scale,
    };
}

/** Convert an iso world point to a texel position inside the explored mask. */
export function isoToMaskPixel(
    isoX: number,
    isoY: number,
    layout: ExploredMaskLayout,
): { x: number; y: number } {
    return {
        x: (isoX - layout.isoMinX) * layout.scale,
        y: (isoY - layout.isoMinY) * layout.scale,
    };
}

/**
 * Transform that places the explored mask in the fog render target: the mask
 * spans the world, and the fog spans the camera view, so the draw position and
 * scale must use the same top-left offset and global scale as the vision stamps.
 */
export function maskDrawTransform(
    layout: ExploredMaskLayout,
    topLeftX: number,
    topLeftY: number,
    globalScale: number,
): { x: number; y: number; scale: number } {
    const scale = layout.scale > 0 ? globalScale / layout.scale : globalScale;
    return {
        x: (layout.isoMinX - topLeftX) * globalScale,
        y: (layout.isoMinY - topLeftY) * globalScale,
        scale,
    };
}
