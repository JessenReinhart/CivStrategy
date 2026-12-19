import { describe, expect, it } from 'vitest';
import { TERRAIN_CONFIG } from '../../constants';
import { isoElevDepth, toCartesian, toCartesianElev, toIsoElev, toIsoElevInto } from './iso';

describe('toCartesianElev', () => {
    it('falls back to flat toCartesian when no height sampler is provided', () => {
        const flat = toCartesian(240, 310);
        expect(toCartesianElev(240, 310)).toEqual(flat);
    });

    it('matches flat toCartesian when terrain is at or below WATER_LEVEL', () => {
        const flat = toCartesian(180, 420);
        const result = toCartesianElev(180, 420, () => TERRAIN_CONFIG.WATER_LEVEL - 0.1);
        expect(result.x).toBeCloseTo(flat.x, 5);
        expect(result.y).toBeCloseTo(flat.y, 5);
    });

    it('inverts toIsoElev on elevated flat plateaus to sub-pixel accuracy', () => {
        const height = 0.68; // ~60px vertical lift
        const ground = { x: 840, y: 510 };
        const screenIso = toIsoElev(ground.x, ground.y, height);

        const recovered = toCartesianElev(screenIso.x, screenIso.y, () => height);
        expect(recovered.x).toBeCloseTo(ground.x, 1);
        expect(recovered.y).toBeCloseTo(ground.y, 1);

        const reprojected = toIsoElev(recovered.x, recovered.y, height);
        expect(reprojected.x).toBeCloseTo(screenIso.x, 1);
        expect(reprojected.y).toBeCloseTo(screenIso.y, 1);
    });

    it('inverts toIsoElev on smoothly sloped hills', () => {
        const getHeight = (x: number, y: number) => {
            const h = 0.45 + 0.25 * Math.sin(x / 300) * Math.cos(y / 300);
            return Math.max(0, Math.min(1, h));
        };

        for (const ground of [
            { x: 420, y: 310 },
            { x: 960, y: 740 },
            { x: 1280, y: 480 },
        ]) {
            const h = getHeight(ground.x, ground.y);
            const screenIso = toIsoElev(ground.x, ground.y, h);
            const recovered = toCartesianElev(screenIso.x, screenIso.y, getHeight);
            const reprojected = toIsoElev(recovered.x, recovered.y, getHeight(recovered.x, recovered.y));

            expect(reprojected.x).toBeCloseTo(screenIso.x, 1);
            expect(reprojected.y).toBeCloseTo(screenIso.y, 1);
        }
    });

    it('picks the frontmost visible ridge when a steep hill occludes lower ground behind it', () => {
        // Front ridge at s = (x+y)/2 = 520 with height 0.85 (lift = 94px) projects to isoY = 426.
        // Flat valley behind it at s = 426 with height 0.30 (lift = 0px) also projects to isoY = 426.
        const getHeight = (x: number, y: number) => {
            const s = (x + y) * 0.5;
            return Math.abs(s - 520) < 12 ? 0.85 : 0.30;
        };

        const ridgeGround = { x: 520, y: 520 };
        const screenIso = toIsoElev(ridgeGround.x, ridgeGround.y, getHeight(ridgeGround.x, ridgeGround.y));
        const recovered = toCartesianElev(screenIso.x, screenIso.y, getHeight);

        // Must resolve near the front ridge (s ≈ 520), not the occluded valley (s ≈ 426).
        const recoveredS = (recovered.x + recovered.y) * 0.5;
        expect(recoveredS).toBeGreaterThan(500);
        const reprojected = toIsoElev(recovered.x, recovered.y, getHeight(recovered.x, recovered.y));
        expect(reprojected.y).toBeCloseTo(screenIso.y, 0);
    });

    it('guards non-finite terrainHeight and heightRef across elevation helpers', () => {
        const flatIso = toIsoElev(400, 200, TERRAIN_CONFIG.WATER_LEVEL);
        expect(toIsoElev(400, 200, Number.NaN)).toEqual(flatIso);
        expect(toIsoElev(400, 200, 0.7, Number.NaN)).toEqual(toIsoElev(400, 200, 0.7));
        expect(isoElevDepth(400, 200, Number.NaN)).toBe(flatIso.y);

        const scratch = { x: 0, y: 0 };
        toIsoElevInto(scratch, 400, 200, Number.POSITIVE_INFINITY);
        expect(scratch).toEqual(flatIso);

        let calls = 0;
        const badCoord = toCartesianElev(Number.NaN, 100, () => {
            calls += 1;
            return 0.5;
        });
        expect(calls).toBe(0);
        expect(Number.isNaN(badCoord.x)).toBe(true);

        const validWithBadRef = toCartesianElev(flatIso.x, flatIso.y, () => 0.68, Number.NaN);
        expect(Number.isFinite(validWithBadRef.x)).toBe(true);
        expect(Number.isFinite(validWithBadRef.y)).toBe(true);
    });
});

describe('toIsoElevInto', () => {
    it('writes exact parity with toIsoElev into the caller scratch object without allocating', () => {
        const scratch = { x: 0, y: 0 };
        const cases: Array<[number, number, number, number | undefined]> = [
            [420, 310, 0.68, undefined],
            [180, 420, TERRAIN_CONFIG.WATER_LEVEL - 0.1, undefined],
            [960, 740, 0.92, 0.25],
        ];
        for (const [x, y, h, ref] of cases) {
            const expected = ref === undefined ? toIsoElev(x, y, h) : toIsoElev(x, y, h, ref);
            const returned = ref === undefined ? toIsoElevInto(scratch, x, y, h) : toIsoElevInto(scratch, x, y, h, ref);
            expect(returned).toBe(scratch);
            expect(scratch.x).toBeCloseTo(expected.x, 6);
            expect(scratch.y).toBeCloseTo(expected.y, 6);
        }
    });
});
