import { describe, expect, it } from 'vitest';
import {
    computeExploredMaskLayout,
    decodeExploredMemory,
    encodeExploredMemory,
    isoToMaskPixel,
    markExploredDisk,
    maskDrawTransform,
} from './fogExploredMemory';

describe('fog explored memory layout', () => {
    it('covers the whole iso projection of a square map', () => {
        const layout = computeExploredMaskLayout(2048, 2048);

        expect(layout.isoMinX).toBe(-2048);
        expect(layout.isoMinY).toBe(0);
        expect(layout.scale).toBeCloseTo(0.25);
        expect(layout.width).toBe(1024);
        expect(layout.height).toBe(512);
    });

    it('keeps the largest side inside the texture budget for huge maps', () => {
        const layout = computeExploredMaskLayout(8192, 8192);

        expect(Math.max(layout.width, layout.height)).toBeLessThanOrEqual(1024);
        expect(layout.scale).toBeCloseTo(0.0625);
        expect(layout.width / layout.height).toBeCloseTo(2);
    });

    it('maps every corner of the map onto the mask edges', () => {
        const layout = computeExploredMaskLayout(1024, 1024);

        const west = isoToMaskPixel(-1024, 0, layout);
        const east = isoToMaskPixel(1024, 0, layout);
        const south = isoToMaskPixel(0, 1024, layout);

        expect(west.x).toBeCloseTo(0);
        expect(east.x).toBeCloseTo(layout.width);
        expect(south.y).toBeCloseTo(layout.height);
    });

    it('places a stamped point at the fog pixel for the same iso point', () => {
        const layout = computeExploredMaskLayout(2048, 2048);
        const isoX = 320;
        const isoY = 180;
        const topLeftX = 100;
        const topLeftY = 40;
        const globalScale = 0.125;

        const texel = isoToMaskPixel(isoX, isoY, layout);
        const draw = maskDrawTransform(layout, topLeftX, topLeftY, globalScale);

        expect(draw.x + texel.x * draw.scale).toBeCloseTo((isoX - topLeftX) * globalScale);
        expect(draw.y + texel.y * draw.scale).toBeCloseTo((isoY - topLeftY) * globalScale);
    });

    it('guards against a zero-sized map or non-finite budget', () => {
        const layout = computeExploredMaskLayout(0, 0, 0);

        expect(layout.width).toBeGreaterThan(0);
        expect(layout.height).toBeGreaterThan(0);
        expect(layout.scale).toBeGreaterThan(0);

        const nanBudget = computeExploredMaskLayout(2048, 2048, Number.NaN);
        expect(nanBudget.width).toBe(1024);
        expect(nanBudget.height).toBe(512);
        expect(nanBudget.scale).toBeCloseTo(0.25);
    });
});

describe('markExploredDisk', () => {
    it('returns true only when newly unexplored texels are revealed and false on repeated/sub-disk stamps (#695)', () => {
        const layout = computeExploredMaskLayout(2048, 2048);
        const explored = new Uint8Array(layout.width * layout.height);

        // First stamp reveals new terrain
        expect(markExploredDisk(explored, layout, 0, 500, 200)).toBe(true);
        // Identical stamp reveals nothing new
        expect(markExploredDisk(explored, layout, 0, 500, 200)).toBe(false);
        // Smaller stamp inside the already-explored circle reveals nothing new
        expect(markExploredDisk(explored, layout, 20, 510, 100)).toBe(false);
        // Moving into unexplored ground reveals new texels
        expect(markExploredDisk(explored, layout, 300, 500, 200)).toBe(true);
        // Repeating at the new position reveals nothing new
        expect(markExploredDisk(explored, layout, 300, 500, 200)).toBe(false);
    });

    it('returns false for out-of-bounds or invalid inputs (#695)', () => {
        const layout = computeExploredMaskLayout(1024, 1024);
        const explored = new Uint8Array(layout.width * layout.height);

        expect(markExploredDisk(explored, layout, 0, 200, 0)).toBe(false);
        expect(markExploredDisk(explored, layout, Number.NaN, 200, 100)).toBe(false);
        expect(markExploredDisk(explored, layout, 99999, 99999, 50)).toBe(false);
        expect(markExploredDisk(new Uint8Array(4), layout, 0, 200, 100)).toBe(false);
    });
});

describe('fog explored memory save payload', () => {
    const fillPatch = (width: number, height: number, x0: number, x1: number, y0: number, y1: number) => {
        const explored = new Uint8Array(width * height);
        for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) explored[y * width + x] = 1;
        }
        return explored;
    };

    it('keeps a scouted patch and leaves unseen ground dark across a save round trip', () => {
        const source = fillPatch(64, 64, 8, 24, 8, 24);
        const payload = encodeExploredMemory(source, 64, 64);

        expect(payload).not.toBeNull();
        const restored = decodeExploredMemory(payload, 64, 64);

        expect(restored).not.toBeNull();
        expect(restored![10 * 64 + 10]).toBe(1);
        expect(restored![22 * 64 + 22]).toBe(1);
        expect(restored![0]).toBe(0);
        expect(restored![63 * 64 + 63]).toBe(0);
    });

    it('keeps a lone scouted spot when the mask is downsampled', () => {
        const mask = new Uint8Array(1024 * 512);
        const spotX = 700;
        const spotY = 320;
        mask[spotY * 1024 + spotX] = 1;

        const payload = encodeExploredMemory(mask, 1024, 512, 16);
        expect(payload).toEqual(expect.objectContaining({ width: 16, height: 8 }));

        const restored = decodeExploredMemory(payload, 16, 8);
        expect(restored![Math.floor((spotY * 8) / 512) * 16 + Math.floor((spotX * 16) / 1024)]).toBe(1);
    });

    it('writes no payload for a fully unknown map and fails closed on bad data', () => {
        expect(encodeExploredMemory(new Uint8Array(32 * 32), 32, 32)).toBeNull();
        expect(encodeExploredMemory(new Uint8Array(4), 32, 32)).toBeNull();

        expect(decodeExploredMemory(null, 8, 8)).toBeNull();
        expect(decodeExploredMemory({ bits: '!!!', width: 2, height: 2 }, 8, 8)).toBeNull();
        expect(decodeExploredMemory({ bits: 'AQ==', width: 4, height: 4 }, 8, 8)).toBeNull();
        expect(decodeExploredMemory({ bits: 'AQ==', width: 4096, height: 4096 }, 8, 8)).toBeNull();
    });

    it('falls back to default save dimension when maxDimension is non-finite', () => {
        const source = fillPatch(64, 64, 8, 16, 8, 16);
        const payload = encodeExploredMemory(source, 64, 64, Number.NaN);
        expect(payload).not.toBeNull();
        expect(payload?.width).toBe(64);
        expect(payload?.height).toBe(64);
    });
});
