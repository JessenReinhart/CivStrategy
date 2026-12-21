import Phaser from 'phaser';
import { FormationType, UnitType } from '../../types';

const TWO_PI = Math.PI * 2;
const GOLDEN_ANGLE_RAD = 2.39996;

export interface Point2D {
    x: number;
    y: number;
}

export interface DragFormationPlan {
    /** World-space slot coordinates ordered front-to-back, left-to-right. */
    slots: Phaser.Math.Vector2[];
    /** Facing angle in radians (perpendicular to the dragged frontage line). */
    facingAngle: number;
    /** Formation center in world space. */
    center: Phaser.Math.Vector2;
    /** Frontage width in world px. */
    width: number;
    /** Number of files (columns) across the frontage. */
    cols: number;
    /** Number of ranks (rows) deep. */
    rows: number;
    /** Left/right endpoints of the front rank for tactical preview rendering. */
    frontLineStart: Phaser.Math.Vector2;
    frontLineEnd: Phaser.Math.Vector2;
    /** Tip of the facing direction arrow projected ahead of the front rank center. */
    facingArrowTip: Phaser.Math.Vector2;
}

export interface SlotAssignableUnit {
    x: number;
    y: number;
    unitType?: UnitType | string;
}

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

    /**
     * Total War-style Right-Click + Drag tactical formation planner.
     *
     * Dragging from `dragStart` to `dragEnd` defines the front rank's line and frontage width:
     * - Dragging wider spreads units into a thin, wide battle line.
     * - Dragging shorter stacks units into deeper ranks (column/block).
     * - Facing is perpendicular to the drag line (pointing forward to the left of the drag vector,
     *   matching Total War's natural left-to-right drag facing away from the player).
     */
    public static computeDragFormation(
        dragStart: Point2D,
        dragEnd: Point2D,
        count: number,
        spacing: number = 22,
        formationType: FormationType = FormationType.LINE,
    ): DragFormationPlan {
        const safeCount = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
        const safeSpacing = Number.isFinite(spacing) && spacing > 0 ? spacing : 22;
        const sx = Number.isFinite(dragStart.x) ? dragStart.x : 0;
        const sy = Number.isFinite(dragStart.y) ? dragStart.y : 0;
        const ex = Number.isFinite(dragEnd.x) ? dragEnd.x : sx;
        const ey = Number.isFinite(dragEnd.y) ? dragEnd.y : sy;

        if (safeCount === 0) {
            const c = new Phaser.Math.Vector2(sx, sy);
            return {
                slots: [],
                facingAngle: 0,
                center: c,
                width: 0,
                cols: 0,
                rows: 0,
                frontLineStart: c.clone(),
                frontLineEnd: c.clone(),
                facingArrowTip: c.clone(),
            };
        }

        const dx = ex - sx;
        const dy = ey - sy;
        const dragLen = Math.hypot(dx, dy);

        // Right-axis along drag vector; forward-axis perpendicular (-PI/2)
        const dragAngle = dragLen > 1e-3 ? Math.atan2(dy, dx) : 0;
        const rightX = Math.cos(dragAngle);
        const rightY = Math.sin(dragAngle);
        const facingAngle = dragAngle - Math.PI / 2;
        const fwdX = Math.cos(facingAngle);
        const fwdY = Math.sin(facingAngle);

        // Effective spacing scales slightly for loose Skirmish vs dense formations
        const effectiveSpacing = formationType === FormationType.SKIRMISH
            ? safeSpacing * 1.35
            : safeSpacing;

        // Compute columns from drag width, clamped to [1, safeCount]
        const rawCols = dragLen > effectiveSpacing * 0.5
            ? Math.max(1, Math.round(dragLen / effectiveSpacing) + 1)
            : Math.ceil(Math.sqrt(safeCount));
        const cols = Math.max(1, Math.min(safeCount, rawCols));
        const rows = Math.ceil(safeCount / cols);

        const actualWidth = Math.max(effectiveSpacing, (cols - 1) * effectiveSpacing);
        const midX = (sx + ex) * 0.5;
        const midY = (sy + ey) * 0.5;

        const slots = new Array<Phaser.Math.Vector2>(safeCount);

        if (formationType === FormationType.WEDGE && safeCount >= 3) {
            // Rotated wedge pointing along facingAngle
            const localWedge = this.getWedgeOffsets(safeCount, effectiveSpacing);
            // Local wedge points toward -Y; align -Y with fwd (facingAngle + PI/2)
            const rot = facingAngle + Math.PI / 2;
            const cos = Math.cos(rot);
            const sin = Math.sin(rot);
            for (let i = 0; i < safeCount; i++) {
                const o = localWedge[i];
                slots[i] = new Phaser.Math.Vector2(
                    midX + (o.x * cos - o.y * sin),
                    midY + (o.x * sin + o.y * cos),
                );
            }
        } else if (formationType === FormationType.CIRCLE && safeCount >= 3) {
            const localCircle = this.getCircleOffsets(safeCount, effectiveSpacing);
            for (let i = 0; i < safeCount; i++) {
                slots[i] = new Phaser.Math.Vector2(midX + localCircle[i].x, midY + localCircle[i].y);
            }
        } else {
            // Rank-and-file Total War grid: row 0 is the front rank along [start -> end],
            // subsequent rows stack behind (-fwd) with centered partial back rank.
            const rankDepthSpacing = effectiveSpacing * 0.95;
            let idx = 0;
            for (let r = 0; r < rows && idx < safeCount; r++) {
                const remaining = safeCount - idx;
                const rowCount = Math.min(cols, remaining);
                const halfRow = (rowCount - 1) * 0.5;
                const backOffset = r * rankDepthSpacing;

                for (let c = 0; c < rowCount; c++) {
                    const lateral = (c - halfRow) * effectiveSpacing;
                    const wx = midX + rightX * lateral - fwdX * backOffset;
                    const wy = midY + rightY * lateral - fwdY * backOffset;
                    slots[idx++] = new Phaser.Math.Vector2(wx, wy);
                }
            }
        }

        const halfFront = ((cols - 1) * effectiveSpacing) * 0.5;
        const frontLineStart = new Phaser.Math.Vector2(midX - rightX * halfFront, midY - rightY * halfFront);
        const frontLineEnd = new Phaser.Math.Vector2(midX + rightX * halfFront, midY + rightY * halfFront);
        const arrowLen = Math.max(24, Math.min(64, actualWidth * 0.35 + 18));
        const facingArrowTip = new Phaser.Math.Vector2(midX + fwdX * arrowLen, midY + fwdY * arrowLen);

        return {
            slots,
            facingAngle,
            center: new Phaser.Math.Vector2(midX, midY),
            width: actualWidth,
            cols,
            rows,
            frontLineStart,
            frontLineEnd,
            facingArrowTip,
        };
    }

    /**
     * Distance-minimizing axis-projection slot assignment (prevents unit path crossing).
     *
     * Projects both units and target slots onto the formation's right-axis and forward-axis,
     * sorts units into matching rank/file bands, and returns an array `assignedSlots` where
     * `assignedSlots[unitIndex]` is the optimal slot for `units[unitIndex]`.
     *
     * When `roleSort` is true and a mixed army is selected, places melee infantry in front
     * ranks, ranged units in rear ranks, and cavalry/chariots on the flanks.
     */
    public static assignUnitsToSlots<T extends SlotAssignableUnit>(
        units: readonly T[],
        slots: readonly Phaser.Math.Vector2[],
        facingAngle: number,
        roleSort: boolean = false,
    ): Phaser.Math.Vector2[] {
        const n = Math.min(units.length, slots.length);
        if (n === 0) return [];
        if (n === 1) return [slots[0]];

        const safeAngle = Number.isFinite(facingAngle) ? facingAngle : 0;
        const fwdX = Math.cos(safeAngle);
        const fwdY = Math.sin(safeAngle);
        const rightX = -fwdY;
        const rightY = fwdX;

        // Project slots onto (forward, right) axes and sort front-to-back, then left-to-right
        const slotMeta = new Array<{ idx: number; fwd: number; right: number }>(n);
        for (let i = 0; i < n; i++) {
            const s = slots[i];
            const sx = Number.isFinite(s.x) ? s.x : 0;
            const sy = Number.isFinite(s.y) ? s.y : 0;
            slotMeta[i] = {
                idx: i,
                fwd: sx * fwdX + sy * fwdY,
                right: sx * rightX + sy * rightY,
            };
        }

        // Quantize forward coordinate into rank bands so left-to-right order is preserved per rank
        const bandSize = 10;
        slotMeta.sort((a, b) => {
            const rankDiff = Math.round(b.fwd / bandSize) - Math.round(a.fwd / bandSize);
            if (rankDiff !== 0) return rankDiff;
            return a.right - b.right;
        });

        const unitMeta = new Array<{ idx: number; roleRank: number; fwd: number; right: number }>(n);
        for (let i = 0; i < n; i++) {
            const u = units[i];
            const ux = Number.isFinite(u.x) ? u.x : 0;
            const uy = Number.isFinite(u.y) ? u.y : 0;
            unitMeta[i] = {
                idx: i,
                roleRank: roleSort ? getTacticalRolePriority(u.unitType) : 0,
                fwd: ux * fwdX + uy * fwdY,
                right: ux * rightX + uy * rightY,
            };
        }

        unitMeta.sort((a, b) => {
            if (roleSort && a.roleRank !== b.roleRank) {
                return a.roleRank - b.roleRank;
            }
            const rankDiff = Math.round(b.fwd / bandSize) - Math.round(a.fwd / bandSize);
            if (rankDiff !== 0) return rankDiff;
            return a.right - b.right;
        });

        const assigned = new Array<Phaser.Math.Vector2>(n);
        for (let i = 0; i < n; i++) {
            assigned[unitMeta[i].idx] = slots[slotMeta[i].idx];
        }
        return assigned;
    }

    /**
     * Total War Locked-Formation movement: preserves each unit's exact relative offset
     * around the group centroid, rotating the entire battle line to face the target
     * (or an explicit `facingAngle`).
     */
    public static computeLockedFormationTargets<T extends SlotAssignableUnit>(
        units: readonly T[],
        target: Point2D,
        explicitFacingRad?: number,
    ): { targets: Phaser.Math.Vector2[]; facingAngle: number } {
        const n = units.length;
        if (n === 0) return { targets: [], facingAngle: 0 };

        const targetX = Number.isFinite(target.x) ? target.x : 0;
        const targetY = Number.isFinite(target.y) ? target.y : 0;

        let sumX = 0;
        let sumY = 0;
        let validCount = 0;
        for (let i = 0; i < n; i++) {
            const ux = units[i].x;
            const uy = units[i].y;
            if (Number.isFinite(ux) && Number.isFinite(uy)) {
                sumX += ux;
                sumY += uy;
                validCount++;
            }
        }
        const cx = validCount > 0 ? sumX / validCount : targetX;
        const cy = validCount > 0 ? sumY / validCount : targetY;

        const moveAngle = Math.atan2(targetY - cy, targetX - cx);
        const facingAngle = typeof explicitFacingRad === 'number' && Number.isFinite(explicitFacingRad)
            ? explicitFacingRad
            : moveAngle;

        // Preserve relative offsets without scrambling, rotating only when explicitFacingRad is given
        const targets = new Array<Phaser.Math.Vector2>(n);
        if (typeof explicitFacingRad === 'number' && Number.isFinite(explicitFacingRad)) {
            const deltaAngle = explicitFacingRad - moveAngle;
            const cos = Math.cos(deltaAngle);
            const sin = Math.sin(deltaAngle);
            for (let i = 0; i < n; i++) {
                const ux = Number.isFinite(units[i].x) ? units[i].x : cx;
                const uy = Number.isFinite(units[i].y) ? units[i].y : cy;
                const rx = ux - cx;
                const ry = uy - cy;
                targets[i] = new Phaser.Math.Vector2(
                    targetX + (rx * cos - ry * sin),
                    targetY + (rx * sin + ry * cos),
                );
            }
        } else {
            for (let i = 0; i < n; i++) {
                const ux = Number.isFinite(units[i].x) ? units[i].x : cx;
                const uy = Number.isFinite(units[i].y) ? units[i].y : cy;
                targets[i] = new Phaser.Math.Vector2(
                    targetX + (ux - cx),
                    targetY + (uy - cy),
                );
            }
        }

        return { targets, facingAngle };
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

/**
 * Tactical rank priority for mixed-army battle lines:
 * 0 = Heavy front-line infantry (Hoplite, Pikesman, Legion, Axeman)
 * 1 = Cavalry / Chariots / Siege
 * 2 = Ranged back-line (Archer, Slinger)
 * 3 = Civilians
 */
function getTacticalRolePriority(unitType: UnitType | string | undefined): number {
    switch (unitType) {
        case UnitType.HOPLITE:
        case UnitType.PIKESMAN:
        case UnitType.LEGION:
        case UnitType.AXEMAN:
            return 0;
        case UnitType.CAVALRY:
        case UnitType.CHARIOT:
        case UnitType.RAM:
            return 1;
        case UnitType.ARCHER:
        case UnitType.SLINGER:
            return 2;
        default:
            return 3;
    }
}
