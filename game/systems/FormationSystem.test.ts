import { describe, it, expect, vi } from 'vitest';

let vector2Allocations = 0;

vi.mock('phaser', () => {
    class MockVector2 {
        x: number;
        y: number;
        constructor(x = 0, y = 0) {
            vector2Allocations++;
            this.x = x;
            this.y = y;
        }
    }
    return {
        default: {
            Math: {
                Vector2: MockVector2,
            },
        },
    };
});

import Phaser from 'phaser';
import { FormationSystem } from './FormationSystem';
import { FormationType } from '../../types';

describe('FormationSystem', () => {
    describe('Canonical local offsets', () => {
        it('returns pure canonical local offsets centered at origin for LINE formation', () => {
            const count = 5;
            const spacing = 10;
            const offsets = FormationSystem.getFormationOffsets(FormationType.LINE, count, spacing);

            expect(offsets.length).toBe(count);
            // Centered on 0 along X axis
            expect(offsets[0].x).toBe(-20);
            expect(offsets[2].x).toBe(0);
            expect(offsets[4].x).toBe(20);
            // Y is 0 for all points in a horizontal line
            offsets.forEach(o => expect(o.y).toBe(0));
        });

        it('returns pure canonical local offsets for BOX formation', () => {
            const count = 4;
            const spacing = 10;
            const offsets = FormationSystem.getFormationOffsets(FormationType.BOX, count, spacing);

            expect(offsets.length).toBe(count);
            // 2x2 grid centered on (0,0)
            const sumX = offsets.reduce((acc, o) => acc + o.x, 0);
            const sumY = offsets.reduce((acc, o) => acc + o.y, 0);
            expect(sumX).toBeCloseTo(0, 5);
            expect(sumY).toBeCloseTo(0, 5);
        });

        it('returns pure canonical local offsets for CIRCLE formation', () => {
            const count = 8;
            const spacing = 10;
            const offsets = FormationSystem.getFormationOffsets(FormationType.CIRCLE, count, spacing);

            expect(offsets.length).toBe(count);
            const sumX = offsets.reduce((acc, o) => acc + o.x, 0);
            const sumY = offsets.reduce((acc, o) => acc + o.y, 0);
            expect(sumX).toBeCloseTo(0, 5);
            expect(sumY).toBeCloseTo(0, 5);
        });

        it('centers a single-unit CIRCLE formation at the origin like every other formation', () => {
            const offsets = FormationSystem.getFormationOffsets(FormationType.CIRCLE, 1, 24);
            expect(offsets).toHaveLength(1);
            expect(offsets[0].x).toBe(0);
            expect(offsets[0].y).toBe(0);
        });

        it('returns pure canonical local offsets centered at centroid for WEDGE formation with single-pass Vector2 allocation', () => {
            const count = 6;
            const spacing = 10;
            vector2Allocations = 0;
            const offsets = FormationSystem.getFormationOffsets(FormationType.WEDGE, count, spacing);

            expect(offsets.length).toBe(count);
            // Exactly 1 Vector2 per unit (in-place centroid recentering, no double-allocation)
            expect(vector2Allocations).toBe(count);
            const sumX = offsets.reduce((acc, o) => acc + o.x, 0);
            const sumY = offsets.reduce((acc, o) => acc + o.y, 0);
            expect(sumX).toBeCloseTo(0, 5);
            expect(sumY).toBeCloseTo(0, 5);
        });

        it('returns pure canonical local offsets for SKIRMISH formation', () => {
            const count = 10;
            const spacing = 10;
            const offsets = FormationSystem.getFormationOffsets(FormationType.SKIRMISH, count, spacing);

            expect(offsets.length).toBe(count);
            expect(offsets[0].x).toBe(0);
            expect(offsets[0].y).toBe(0);
        });

        it('returns empty arrays safely for non-positive or non-finite counts and clamps invalid spacing', () => {
            const allTypes = [
                FormationType.BOX,
                FormationType.LINE,
                FormationType.CIRCLE,
                FormationType.SKIRMISH,
                FormationType.WEDGE,
            ];
            for (const type of allTypes) {
                expect(FormationSystem.getFormationOffsets(type, 0, 10)).toEqual([]);
                expect(FormationSystem.getFormationOffsets(type, -3, 10)).toEqual([]);
                expect(FormationSystem.getFormationOffsets(type, Number.NaN, 10)).toEqual([]);
                expect(FormationSystem.getFormationOffsets(type, Number.POSITIVE_INFINITY, 10)).toEqual([]);
            }
            // Fractional count floors cleanly without RangeError
            const floored = FormationSystem.getFormationOffsets(FormationType.LINE, 3.8, 10);
            expect(floored).toHaveLength(3);

            // Non-finite or negative spacing clamps to 0 without NaN
            const nanSpacing = FormationSystem.getFormationOffsets(FormationType.BOX, 4, Number.NaN);
            expect(nanSpacing).toHaveLength(4);
            nanSpacing.forEach(o => {
                expect(o.x).toBeCloseTo(0, 10);
                expect(o.y).toBeCloseTo(0, 10);
            });

            expect(FormationSystem.rotateFormationOffsets([], Math.PI / 2)).toEqual([]);
        });
    });

    describe('Double-rotation prevention', () => {
        it('does not rotate offsets even when facingAngleRad is passed to getFormationOffsets', () => {
            const count = 5;
            const spacing = 10;
            const canonical = FormationSystem.getFormationOffsets(FormationType.LINE, count, spacing);
            const withAngle = FormationSystem.getFormationOffsets(FormationType.LINE, count, spacing, Math.PI / 2);

            // getFormationOffsets must return pure canonical offsets without rotating
            // to prevent double-rotation in SquadSystem / UnitSystem
            for (let i = 0; i < count; i++) {
                expect(withAngle[i].x).toBeCloseTo(canonical[i].x, 5);
                expect(withAngle[i].y).toBeCloseTo(canonical[i].y, 5);
            }
        });

        it('allows explicit rotation via rotateFormationOffsets and handles zero/non-finite angles safely', () => {
            const original = [new Phaser.Math.Vector2(10, 0)];
            const rotated = FormationSystem.rotateFormationOffsets(original, Math.PI / 2);

            expect(rotated[0].x).toBeCloseTo(0, 5);
            expect(rotated[0].y).toBeCloseTo(10, 5);

            const identity = FormationSystem.rotateFormationOffsets(original, 0);
            expect(identity[0]).not.toBe(original[0]);
            expect(identity[0].x).toBe(10);
            expect(identity[0].y).toBe(0);

            const fromNaN = FormationSystem.rotateFormationOffsets(original, Number.NaN);
            expect(fromNaN[0].x).toBe(10);
            expect(fromNaN[0].y).toBe(0);
        });
    });
});


describe('FormationSystem Total War tactical formations', () => {
    it('stretches frontage width and reduces rank depth when dragging wider', () => {
        const wide = FormationSystem.computeDragFormation({ x: 0, y: 0 }, { x: 220, y: 0 }, 10, 22);
        const deep = FormationSystem.computeDragFormation({ x: 0, y: 0 }, { x: 30, y: 0 }, 10, 22);

        expect(wide.slots).toHaveLength(10);
        expect(deep.slots).toHaveLength(10);
        expect(wide.cols).toBeGreaterThan(deep.cols);
        expect(wide.rows).toBeLessThan(deep.rows);
        // Dragging East (+X) faces North (-PI/2)
        expect(wide.facingAngle).toBeCloseTo(-Math.PI / 2, 4);
    });

    it('assigns units to slots without left-to-right path crossing', () => {
        const plan = FormationSystem.computeDragFormation({ x: 0, y: 100 }, { x: 80, y: 100 }, 3, 40);
        // Units already ordered left-to-right at y=200
        const units = [
            { x: 0, y: 200 },
            { x: 40, y: 200 },
            { x: 80, y: 200 },
        ];
        const assigned = FormationSystem.assignUnitsToSlots(units, plan.slots, plan.facingAngle, false);
        expect(assigned).toHaveLength(3);
        expect(assigned[0].x).toBeLessThan(assigned[1].x);
        expect(assigned[1].x).toBeLessThan(assigned[2].x);
    });

    it('preserves exact relative offsets in locked-group formation movement', () => {
        const units = [
            { x: 100, y: 100 },
            { x: 140, y: 100 },
            { x: 120, y: 130 },
        ];
        const { targets } = FormationSystem.computeLockedFormationTargets(units, { x: 300, y: 200 });
        expect(targets).toHaveLength(3);
        expect(targets[1].x - targets[0].x).toBeCloseTo(40, 3);
        expect(targets[2].y - targets[0].y).toBeCloseTo(30, 3);
    });

    it('guards assignUnitsToSlots and computeLockedFormationTargets against non-finite coordinates', () => {
        const slots = [
            new Phaser.Math.Vector2(0, 100),
            new Phaser.Math.Vector2(40, 100),
            new Phaser.Math.Vector2(80, 100),
        ];
        const unitsWithNaN = [
            { x: Number.NaN, y: 200 },
            { x: 40, y: 200 },
            { x: 80, y: 200 },
        ];
        const assigned = FormationSystem.assignUnitsToSlots(unitsWithNaN, slots, -Math.PI / 2, false);
        expect(assigned).toHaveLength(3);
        assigned.forEach((slot) => {
            expect(Number.isFinite(slot.x)).toBe(true);
            expect(Number.isFinite(slot.y)).toBe(true);
        });

        const locked = FormationSystem.computeLockedFormationTargets(unitsWithNaN, { x: 300, y: 200 });
        expect(Number.isFinite(locked.facingAngle)).toBe(true);
        expect(locked.targets).toHaveLength(3);
        locked.targets.forEach((t) => {
            expect(Number.isFinite(t.x)).toBe(true);
            expect(Number.isFinite(t.y)).toBe(true);
        });
        // Valid units preserve their 40px relative offset even when one unit had NaN
        expect(locked.targets[2].x - locked.targets[1].x).toBeCloseTo(40, 3);
    });
});
