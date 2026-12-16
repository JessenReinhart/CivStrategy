import type { UnitType } from '../../types';

/**
 * RTS control groups (slots 1..9).
 *
 * Gameplay rules:
 * - Ctrl+N replaces group N with the current selection; an empty selection clears it.
 * - Shift+N adds the current selection to group N (no duplicates).
 * - N recalls group N; pressing N again within DOUBLE_TAP_MS also jumps the camera to it.
 * - A unit may belong to several groups (StarCraft convention) — assignment never steals.
 * - Dead/removed units (`active === false`) drop out of every group; a group with no living
 *   members disappears from the HUD.
 */
export const CONTROL_GROUP_SLOTS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;
export const DOUBLE_TAP_MS = 400;

export interface ControlGroupMember {
    active?: boolean;
    unitType?: UnitType | string;
    visual?: { x: number; y: number } | null;
}

export interface ControlGroupSummary {
    slot: number;
    count: number;
    /** Most common unit type in the group; ties keep the first-seen type. */
    leadType: string | null;
}

export interface ControlGroupRecall<T extends ControlGroupMember> {
    units: T[];
    /** True when this recall is the second tap of a double-tap: the camera should follow. */
    focusCamera: boolean;
}

export interface SerializedControlGroup {
    slot: number;
    unitIndices: number[];
}

export class ControlGroupRegistry<T extends ControlGroupMember> {
    private readonly groups = new Map<number, T[]>();
    private lastRecallSlot: number | null = null;
    private lastRecallAt = Number.NEGATIVE_INFINITY;

    /** Returns true when the visible group state changed. */
    assign(slot: number, units: readonly T[]): boolean {
        const living = dedupe(units.filter((u) => u.active));
        this.resetDoubleTap();
        if (living.length === 0) return this.groups.delete(slot);
        this.groups.set(slot, living);
        return true;
    }

    add(slot: number, units: readonly T[]): boolean {
        const existing = (this.groups.get(slot) ?? []).filter((u) => u.active);
        const merged = dedupe([...existing, ...units.filter((u) => u.active)]);
        this.resetDoubleTap();
        if (merged.length === 0) return this.groups.delete(slot);
        const changed = merged.length !== (this.groups.get(slot)?.length ?? 0);
        this.groups.set(slot, merged);
        return changed;
    }

    has(slot: number): boolean {
        return this.pruneSlot(slot) > 0;
    }

    recall(slot: number, now: number): ControlGroupRecall<T> | null {
        if (this.pruneSlot(slot) === 0) {
            this.resetDoubleTap();
            return null;
        }
        const units = [...(this.groups.get(slot) ?? [])];
        const focusCamera = this.lastRecallSlot === slot && now - this.lastRecallAt <= DOUBLE_TAP_MS;
        // A double-tap consumes the pair so a third quick tap does not re-trigger the jump.
        if (focusCamera) this.resetDoubleTap();
        else {
            this.lastRecallSlot = slot;
            this.lastRecallAt = now;
        }
        return { units, focusCamera };
    }

    /** Drops dead units from every group. Returns true when any group changed. */
    pruneInactive(): boolean {
        if (this.groups.size === 0) return false;
        let changed = false;
        for (const [slot, members] of this.groups) {
            let write = 0;
            const len = members.length;
            for (let i = 0; i < len; i++) {
                const member = members[i];
                if (member.active) {
                    if (write !== i) members[write] = member;
                    write++;
                }
            }
            if (write !== len) {
                changed = true;
                if (write === 0) {
                    this.groups.delete(slot);
                } else {
                    members.length = write;
                }
            }
        }
        return changed;
    }

    summaries(): ControlGroupSummary[] {
        const result: ControlGroupSummary[] = [];
        for (const slot of CONTROL_GROUP_SLOTS) {
            const members = this.groups.get(slot);
            if (!members || members.length === 0) continue;
            result.push({ slot, count: members.length, leadType: leadTypeOf(members) });
        }
        return result;
    }

    /** Living groups in slot order for save serialization. */
    entries(): Array<{ slot: number; members: T[] }> {
        const result: Array<{ slot: number; members: T[] }> = [];
        for (const slot of CONTROL_GROUP_SLOTS) {
            if (this.pruneSlot(slot) === 0) continue;
            const members = this.groups.get(slot);
            if (members && members.length > 0) {
                result.push({ slot, members: [...members] });
            }
        }
        return result;
    }

    clear(): void {
        this.groups.clear();
        this.resetDoubleTap();
    }

    private pruneSlot(slot: number): number {
        const members = this.groups.get(slot);
        if (!members) return 0;
        let write = 0;
        const len = members.length;
        for (let i = 0; i < len; i++) {
            const member = members[i];
            if (member.active) {
                if (write !== i) members[write] = member;
                write++;
            }
        }
        if (write === 0) {
            this.groups.delete(slot);
            return 0;
        }
        if (write !== len) {
            members.length = write;
        }
        return write;
    }

    private resetDoubleTap(): void {
        this.lastRecallSlot = null;
        this.lastRecallAt = Number.NEGATIVE_INFINITY;
    }
}

const VALID_CONTROL_GROUP_SLOTS = new Set<number>(CONTROL_GROUP_SLOTS);

/** Save data is untrusted: keep only valid slots 1..9 and in-range unique unit indices. */
export function sanitizeControlGroups(raw: unknown, unitCount: number): SerializedControlGroup[] {
    if (!Array.isArray(raw) || unitCount <= 0) return [];
    const seenSlots = new Set<number>();
    const result: SerializedControlGroup[] = [];
    for (const entry of raw) {
        if (!entry || typeof entry !== 'object') continue;
        const slot = (entry as SerializedControlGroup).slot;
        const rawIndices = (entry as SerializedControlGroup).unitIndices;
        if (typeof slot !== 'number' || !VALID_CONTROL_GROUP_SLOTS.has(slot) || seenSlots.has(slot)) continue;
        if (!Array.isArray(rawIndices)) continue;
        const uniqueIndices: number[] = [];
        const seenIndices = new Set<number>();
        for (const idx of rawIndices) {
            if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= unitCount) continue;
            if (seenIndices.has(idx)) continue;
            seenIndices.add(idx);
            uniqueIndices.push(idx);
        }
        if (uniqueIndices.length === 0) continue;
        seenSlots.add(slot);
        result.push({ slot, unitIndices: uniqueIndices });
    }
    return result;
}

/** Camera focus point for a group: centroid of the members' rendered (iso) positions. */
export function controlGroupFocusPoint(units: readonly ControlGroupMember[]): { x: number; y: number } | null {
    let x = 0;
    let y = 0;
    let n = 0;
    for (const unit of units) {
        if (!unit.visual) continue;
        x += unit.visual.x;
        y += unit.visual.y;
        n += 1;
    }
    return n > 0 ? { x: x / n, y: y / n } : null;
}

function dedupe<T>(units: T[]): T[] {
    return [...new Set(units)];
}

function leadTypeOf(units: readonly ControlGroupMember[]): string | null {
    const counts = new Map<string, number>();
    let lead: string | null = null;
    let leadCount = 0;
    for (const unit of units) {
        if (!unit.unitType) continue;
        const type = String(unit.unitType);
        const count = (counts.get(type) ?? 0) + 1;
        counts.set(type, count);
        if (count > leadCount) {
            lead = type;
            leadCount = count;
        }
    }
    return lead;
}

// ── HUD status channel ─────────────────────────────────────────────────────────
// React HUD and Phaser scene live in separate trees; this tiny pub/sub mirrors the
// graphics-quality status channel so the HUD never polls the scene.

type SummaryListener = (summaries: ControlGroupSummary[]) => void;
let currentSummaries: ControlGroupSummary[] = [];
const summaryListeners = new Set<SummaryListener>();

export function publishControlGroupSummaries(summaries: ControlGroupSummary[]): void {
    currentSummaries = summaries;
    summaryListeners.forEach((listener) => listener(summaries));
}

export function currentControlGroupSummaries(): ControlGroupSummary[] {
    return currentSummaries;
}

export function subscribeControlGroupSummaries(listener: SummaryListener): () => void {
    summaryListeners.add(listener);
    return () => { summaryListeners.delete(listener); };
}

/** Window event the HUD dispatches to recall a group (detail: { slot }). */
export const RECALL_CONTROL_GROUP_EVENT = 'recall-control-group-ui';
