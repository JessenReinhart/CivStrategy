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

const VALID_CONTROL_GROUP_SLOTS = new Set<number>(CONTROL_GROUP_SLOTS);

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
        if (!VALID_CONTROL_GROUP_SLOTS.has(slot)) return false;
        const living = dedupeLiving(units);
        this.resetDoubleTap();
        if (living.length === 0) return this.groups.delete(slot);
        const prev = this.groups.get(slot);
        if (sameMembers(prev, living)) return false;
        this.groups.set(slot, living);
        return true;
    }

    add(slot: number, units: readonly T[]): boolean {
        if (!VALID_CONTROL_GROUP_SLOTS.has(slot)) return false;
        const prev = this.groups.get(slot);
        const merged = mergeLiving(prev, units);
        this.resetDoubleTap();
        if (merged.length === 0) return this.groups.delete(slot);
        const changed = !sameMembers(prev, merged);
        this.groups.set(slot, merged);
        return changed;
    }

    has(slot: number): boolean {
        if (!VALID_CONTROL_GROUP_SLOTS.has(slot)) return false;
        return this.pruneSlot(slot) > 0;
    }

    recall(slot: number, now: number): ControlGroupRecall<T> | null {
        if (!VALID_CONTROL_GROUP_SLOTS.has(slot) || this.pruneSlot(slot) === 0) {
            this.resetDoubleTap();
            return null;
        }
        const units = [...(this.groups.get(slot) ?? [])];
        const elapsed = now - this.lastRecallAt;
        const focusCamera = this.lastRecallSlot === slot
            && Number.isFinite(now)
            && elapsed >= 0
            && elapsed <= DOUBLE_TAP_MS;
        // A double-tap consumes the pair so a third quick tap does not re-trigger the jump.
        if (focusCamera || !Number.isFinite(now)) {
            this.resetDoubleTap();
        } else {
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
                if (member && member.active) {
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
        if (this.groups.size === 0) return [];
        const result: ControlGroupSummary[] = [];
        for (const slot of CONTROL_GROUP_SLOTS) {
            if (this.pruneSlot(slot) === 0) continue;
            const members = this.groups.get(slot);
            if (!members || members.length === 0) continue;
            result.push({ slot, count: members.length, leadType: leadTypeOf(members) });
        }
        return result;
    }

    /** Living groups in slot order for save serialization. */
    entries(): Array<{ slot: number; members: T[] }> {
        if (this.groups.size === 0) return [];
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
            if (member && member.active) {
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

/** Save data is untrusted: keep only valid slots 1..9 and in-range unique unit indices. */
export function sanitizeControlGroups(raw: unknown, unitCount: number): SerializedControlGroup[] {
    if (!Array.isArray(raw) || !Number.isFinite(unitCount) || unitCount <= 0) return [];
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

/** Camera focus point for a group: centroid of living members' finite rendered (iso) positions. */
export function controlGroupFocusPoint(units: readonly ControlGroupMember[]): { x: number; y: number } | null {
    if (!units || units.length === 0) return null;
    let x = 0;
    let y = 0;
    let n = 0;
    for (const unit of units) {
        if (!unit || unit.active === false || !unit.visual) continue;
        if (!Number.isFinite(unit.visual.x) || !Number.isFinite(unit.visual.y)) continue;
        x += unit.visual.x;
        y += unit.visual.y;
        n += 1;
    }
    return n > 0 ? { x: x / n, y: y / n } : null;
}

function dedupeLiving<T extends ControlGroupMember>(units: readonly T[]): T[] {
    if (!units || units.length === 0) return [];
    const seen = new Set<T>();
    const living: T[] = [];
    for (let i = 0; i < units.length; i++) {
        const u = units[i];
        if (!u || !u.active || seen.has(u)) continue;
        seen.add(u);
        living.push(u);
    }
    return living;
}

function mergeLiving<T extends ControlGroupMember>(existing: readonly T[] | undefined, incoming: readonly T[]): T[] {
    const seen = new Set<T>();
    const merged: T[] = [];
    if (existing) {
        for (let i = 0; i < existing.length; i++) {
            const u = existing[i];
            if (!u || !u.active || seen.has(u)) continue;
            seen.add(u);
            merged.push(u);
        }
    }
    if (incoming) {
        for (let i = 0; i < incoming.length; i++) {
            const u = incoming[i];
            if (!u || !u.active || seen.has(u)) continue;
            seen.add(u);
            merged.push(u);
        }
    }
    return merged;
}

function sameMembers<T>(a: readonly T[] | undefined, b: readonly T[]): boolean {
    if (!a || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return false;
    }
    return true;
}

function sameSummaries(a: readonly ControlGroupSummary[], b: readonly ControlGroupSummary[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (a[i].slot !== b[i].slot || a[i].count !== b[i].count || a[i].leadType !== b[i].leadType) {
            return false;
        }
    }
    return true;
}

function leadTypeOf(units: readonly ControlGroupMember[]): string | null {
    const counts = new Map<string, number>();
    let lead: string | null = null;
    let leadCount = 0;
    for (const unit of units) {
        if (!unit || !unit.unitType) continue;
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
    if (!Array.isArray(summaries)) return;
    if (sameSummaries(currentSummaries, summaries)) return;
    const snapshot = summaries.map((s) => ({ slot: s.slot, count: s.count, leadType: s.leadType }));
    currentSummaries = snapshot;
    summaryListeners.forEach((listener) => listener(snapshot));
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
