import Phaser from 'phaser';
import { FormationType } from '../../types';

const TWO_PI = Math.PI * 2;
const GOLDEN_ANGLE_RAD = 2.39996;

export class FormationSystem {
    public static getFormationOffsets(
        type: FormationType,
        count: number,
        spacing: number,
        _facingAngleRad?: number,
    ): Phaser.Math.Vector2[] {
        const safeCount = Number.isFinite(count) ? Math.floor(count) : 0;
        if (safeCount <= 0) return [];
        const safeSpacing = Number.isFinite(spacing) ? Math.max(0, spacing) : 0;

        let offsets: Phaser.Math.Vector2[];

        switch (type) {
            case FormationType.LINE:
                offsets = this.getLineOffsets(safeCount, safeSpacing);
                break;
            case FormationType.CIRCLE:
                offsets = this.getCircleOffsets(safeCount, safeSpacing);
                break;
            case FormationType.SKIRMISH:
                offsets = this.getSkirmishOffsets(safeCount, safeSpacing);
                break;
            case FormationType.WEDGE:
                offsets = this.getWedgeOffsets(safeCount, safeSpacing);
                break;
            case FormationType.BOX:
            default:
                offsets = this.getBoxOffsets(safeCount, safeSpacing);
                break;
        }

        // FormationSystem offsets are pure canonical local offsets.
        // We do not apply rotation here even if facingAngleRad is passed, preventing
        // double-rotation when rendering systems (such as SquadSystem) or movement systems
        // apply their own rotation. Use rotateFormationOffsets explicitly if a rotated copy is required.
        return offsets;
    }

    /**
     * Rotates formation offsets around the group centroid so rank and file
     * align perpendicularly or along the unit movement heading.
     */
    public static rotateFormationOffsets(
        offsets: Phaser.Math.Vector2[],
        facingAngleRad: number,
    ): Phaser.Math.Vector2[] {
        const len = offsets.length;
        if (len === 0) return [];
        const angle = Number.isFinite(facingAngleRad) ? facingAngleRad : 0;
        if (angle === 0) {
            const copy = new Array<Phaser.Math.Vector2>(len);
            for (let i = 0; i < len; i++) {
                const o = offsets[i];
                copy[i] = new Phaser.Math.Vector2(o.x, o.y);
            }
            return copy;
        }
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const rotated = new Array<Phaser.Math.Vector2>(len);
        for (let i = 0; i < len; i++) {
            const o = offsets[i];
            rotated[i] = new Phaser.Math.Vector2(
                o.x * cos - o.y * sin,
                o.x * sin + o.y * cos,
            );
        }
        return rotated;
    }

    private static getBoxOffsets(count: number, spacing: number): Phaser.Math.Vector2[] {
        const offsets = new Array<Phaser.Math.Vector2>(count);
        const cols = Math.ceil(Math.sqrt(count));
        const rows = Math.ceil(count / cols);
        const halfCols = cols * 0.5 - 0.5;
        const halfRows = rows * 0.5 - 0.5;

        for (let i = 0; i < count; i++) {
            const col = i % cols;
            const row = Math.floor(i / cols);
            const x = (col - halfCols) * spacing;
            const y = (row - halfRows) * spacing;
            offsets[i] = new Phaser.Math.Vector2(x, y);
        }
        return offsets;
    }

    private static getLineOffsets(count: number, spacing: number): Phaser.Math.Vector2[] {
        const offsets = new Array<Phaser.Math.Vector2>(count);
        // Center the line on 0
        const startX = -((count - 1) * spacing) * 0.5;

        for (let i = 0; i < count; i++) {
            offsets[i] = new Phaser.Math.Vector2(startX + i * spacing, 0);
        }
        return offsets;
    }

    private static getCircleOffsets(count: number, spacing: number): Phaser.Math.Vector2[] {
        if (count === 1) return [new Phaser.Math.Vector2(0, 0)];
        const offsets = new Array<Phaser.Math.Vector2>(count);
        // Radius depends on count to avoid cramping
        // Circumference ~= count * spacing => 2*pi*r = count*spacing => r = (count*spacing) / (2*pi)
        // Minimum radius for small counts
        const radius = Math.max(spacing, (count * spacing) / TWO_PI);
        const angleStep = TWO_PI / count;

        for (let i = 0; i < count; i++) {
            const angle = i * angleStep;
            offsets[i] = new Phaser.Math.Vector2(
                Math.cos(angle) * radius,
                Math.sin(angle) * radius,
            );
        }
        return offsets;
    }

    private static getSkirmishOffsets(count: number, spacing: number): Phaser.Math.Vector2[] {
        const offsets = new Array<Phaser.Math.Vector2>(count);
        // Deterministic golden-angle spiral so dragging never jitters

        for (let i = 0; i < count; i++) {
            const angle = i * GOLDEN_ANGLE_RAD; // ~137.5 degrees
            const r = spacing * Math.sqrt(i);
            offsets[i] = new Phaser.Math.Vector2(
                Math.cos(angle) * r,
                Math.sin(angle) * r,
            );
        }
        return offsets;
    }

    private static getWedgeOffsets(count: number, spacing: number): Phaser.Math.Vector2[] {
        if (count <= 0) return [];

        const offsets = new Array<Phaser.Math.Vector2>(count);
        let currentRow = 0;
        let inRow = 0;
        let sumX = 0;
        let sumY = 0;

        for (let i = 0; i < count; i++) {
            const capacity = currentRow + 1; // 1, 2, 3...
            const startX = -((capacity - 1) * spacing) * 0.5;

            const x = startX + inRow * spacing;
            const y = currentRow * spacing;

            offsets[i] = new Phaser.Math.Vector2(x, y);
            sumX += x;
            sumY += y;

            inRow++;
            if (inRow >= capacity) {
                inRow = 0;
                currentRow++;
            }
        }

        // Recenter in-place around centroid (avoids allocating a second Vector2 array)
        const avgX = sumX / count;
        const avgY = sumY / count;
        for (let i = 0; i < count; i++) {
            offsets[i].x -= avgX;
            offsets[i].y -= avgY;
        }

        return offsets;
    }
}
