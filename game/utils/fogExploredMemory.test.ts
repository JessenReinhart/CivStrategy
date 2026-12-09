import { describe, expect, it } from 'vitest';
import {
    computeExploredMaskLayout,
    isoToMaskPixel,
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

    it('guards against a zero-sized map or budget', () => {
        const layout = computeExploredMaskLayout(0, 0, 0);

        expect(layout.width).toBeGreaterThan(0);
        expect(layout.height).toBeGreaterThan(0);
        expect(layout.scale).toBeGreaterThan(0);
    });
});
