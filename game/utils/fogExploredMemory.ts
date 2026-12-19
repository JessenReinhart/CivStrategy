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
    const limit = Math.max(1, Number.isFinite(maxDimension) ? maxDimension : EXPLORED_MASK_MAX_DIMENSION);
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
 * Mark all mask texels covered by a vision disk as explored (1).
 * Returns true only when at least one previously unexplored texel transitions
 * from 0 to 1, allowing FogOfWarSystem to skip redundant Canvas2D stamps and
 * WebGL texImage2D uploads for stationary entities or already-scouted terrain.
 */
export function markExploredDisk(
    explored: Uint8Array,
    layout: ExploredMaskLayout,
    isoX: number,
    isoY: number,
    worldRadius: number,
): boolean {
    if (layout.scale <= 0 || layout.width <= 0 || layout.height <= 0) return false;
    if (explored.length < layout.width * layout.height) return false;
    if (!Number.isFinite(isoX) || !Number.isFinite(isoY) || !Number.isFinite(worldRadius) || worldRadius <= 0) {
        return false;
    }

    const px = (isoX - layout.isoMinX) * layout.scale;
    const py = (isoY - layout.isoMinY) * layout.scale;
    const radius = Math.max(0.5, worldRadius * layout.scale);

    const minX = Math.max(0, Math.floor(px - radius));
    const maxX = Math.min(layout.width - 1, Math.floor(px + radius));
    const minY = Math.max(0, Math.floor(py - radius));
    const maxY = Math.min(layout.height - 1, Math.floor(py + radius));
    if (minX > maxX || minY > maxY) return false;

    const rSq = Math.max(radius * radius, 0.5);
    const width = layout.width;
    let newlyRevealed = false;

    for (let y = minY; y <= maxY; y++) {
        const dy = y + 0.5 - py;
        const dySq = dy * dy;
        if (dySq > rSq) continue;
        const row = y * width;
        for (let x = minX; x <= maxX; x++) {
            const dx = x + 0.5 - px;
            if (dx * dx + dySq <= rSq && explored[row + x] === 0) {
                explored[row + x] = 1;
                newlyRevealed = true;
            }
        }
    }

    return newlyRevealed;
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

/**
 * Saved form of the explored memory.
 *
 * The live mask is a canvas at up to 1024x512 texels. Persisting that as
 * uncompressed pixels would bloat every save by hundreds of kilobytes, so the
 * mask is downsampled to at most 192 cells on its longest side and bit-packed.
 * A block counts as explored when any texel in it was ever revealed, which
 * keeps the seen footprint instead of thinning it away.
 */
export interface SerializedExploredMemory {
    /** Base64 of bit-packed cells, row-major, one bit per saved cell. */
    bits: string;
    /** Saved grid size; independent of the live mask size. */
    width: number;
    height: number;
}

export const EXPLORED_SAVE_MAX_DIMENSION = 192;

function isPositiveInt(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function bytesToBase64(bytes: Uint8Array): string {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
}

function base64ToBytes(encoded: string): Uint8Array | null {
    let binary: string;
    try {
        binary = atob(encoded);
    } catch {
        return null;
    }
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

/**
 * Downsample and pack the explored mask for a save. Returns null when nothing
 * has been explored yet, so a fresh game does not write an empty payload.
 */
export function encodeExploredMemory(
    explored: Uint8Array | Uint8ClampedArray,
    width: number,
    height: number,
    maxDimension: number = EXPLORED_SAVE_MAX_DIMENSION,
): SerializedExploredMemory | null {
    if (!isPositiveInt(width) || !isPositiveInt(height)) return null;
    if (explored.length < width * height) return null;

    const safeMax = Number.isFinite(maxDimension) ? maxDimension : EXPLORED_SAVE_MAX_DIMENSION;
    const limit = Math.max(1, Math.floor(safeMax));
    const scale = Math.min(1, limit / Math.max(width, height));
    const outWidth = Math.max(1, Math.ceil(width * scale));
    const outHeight = Math.max(1, Math.ceil(height * scale));
    const packed = new Uint8Array(Math.ceil((outWidth * outHeight) / 8));
    let anyExplored = false;

    for (let y = 0; y < outHeight; y++) {
        const y0 = Math.floor((y * height) / outHeight);
        const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * height) / outHeight));
        const outRow = y * outWidth;
        for (let x = 0; x < outWidth; x++) {
            const x0 = Math.floor((x * width) / outWidth);
            const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * width) / outWidth));
            let seen = false;
            for (let sy = y0; sy < y1 && !seen; sy++) {
                const row = sy * width;
                for (let sx = x0; sx < x1; sx++) {
                    if (explored[row + sx] > 0) {
                        seen = true;
                        break;
                    }
                }
            }
            if (!seen) continue;
            anyExplored = true;
            const cell = outRow + x;
            packed[cell >> 3] |= 1 << (cell & 7);
        }
    }

    if (!anyExplored) return null;
    return { bits: bytesToBase64(packed), width: outWidth, height: outHeight };
}

/**
 * Expand a saved explored memory into a grid of `width * height` flags.
 * Untrusted input fails closed: a malformed payload reveals nothing.
 */
export function decodeExploredMemory(
    raw: unknown,
    width: number,
    height: number,
): Uint8Array | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const { bits, width: srcWidth, height: srcHeight } = raw as Partial<SerializedExploredMemory>;
    if (typeof bits !== 'string' || bits.length === 0) return null;
    if (!isPositiveInt(srcWidth) || !isPositiveInt(srcHeight)) return null;
    if (srcWidth > EXPLORED_SAVE_MAX_DIMENSION || srcHeight > EXPLORED_SAVE_MAX_DIMENSION) return null;
    if (!isPositiveInt(width) || !isPositiveInt(height)) return null;

    const packed = base64ToBytes(bits);
    if (!packed || packed.length * 8 < srcWidth * srcHeight) return null;

    const explored = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
        const srcY = Math.min(srcHeight - 1, Math.floor((y * srcHeight) / height));
        const srcRow = srcY * srcWidth;
        const dstRow = y * width;
        for (let x = 0; x < width; x++) {
            const srcX = Math.min(srcWidth - 1, Math.floor((x * srcWidth) / width));
            const cell = srcRow + srcX;
            if ((packed[cell >> 3] >> (cell & 7)) & 1) explored[dstRow + x] = 1;
        }
    }
    return explored;
}
