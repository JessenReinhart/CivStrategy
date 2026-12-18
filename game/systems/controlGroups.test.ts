import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  ControlGroupRegistry,
  DOUBLE_TAP_MS,
  controlGroupFocusPoint,
  currentControlGroupSummaries,
  publishControlGroupSummaries,
  sanitizeControlGroups,
  subscribeControlGroupSummaries,
  type ControlGroupMember,
} from './controlGroups';

interface TestUnit extends ControlGroupMember {
  id: number;
}

function makeUnit(
  id: number,
  options: { active?: boolean; unitType?: string; x?: number; y?: number } = {},
): TestUnit {
  return {
    id,
    active: options.active ?? true,
    unitType: options.unitType ?? 'Pikesman',
    visual: options.x !== undefined && options.y !== undefined ? { x: options.x, y: options.y } : null,
  };
}

describe('ControlGroupRegistry', () => {
  it('rejects out-of-range control group slots (outside 1..9) without leaking entries', () => {
    const reg = new ControlGroupRegistry<TestUnit>();
    const u1 = makeUnit(1);

    expect(reg.assign(0, [u1])).toBe(false);
    expect(reg.assign(10, [u1])).toBe(false);
    expect(reg.assign(Number.NaN, [u1])).toBe(false);
    expect(reg.add(0, [u1])).toBe(false);
    expect(reg.has(0)).toBe(false);
    expect(reg.recall(0, 1000)).toBeNull();
    expect(reg.summaries()).toEqual([]);
    expect(reg.entries()).toEqual([]);
  });

  it('assign returns false when re-assigning the exact same living members', () => {
    const reg = new ControlGroupRegistry<TestUnit>();
    const u1 = makeUnit(1);
    const u2 = makeUnit(2);

    expect(reg.assign(1, [u1, u2, u1])).toBe(true);
    expect(reg.assign(1, [u1, u2])).toBe(false);
    expect(reg.assign(1, [u2, u1])).toBe(true);
    expect(reg.assign(1, [])).toBe(true);
    expect(reg.assign(1, [])).toBe(false);
  });

  it('add reports changed=true when dead members are pruned and replaced by equal count of new units', () => {
    const reg = new ControlGroupRegistry<TestUnit>();
    const dead = makeUnit(1, { unitType: 'Pikesman' });
    const alive = makeUnit(2, { unitType: 'Pikesman' });
    const added = makeUnit(3, { unitType: 'Archer' });

    reg.assign(1, [dead, alive]);
    dead.active = false;

    // Length stays 2 ([alive, added]), but membership changed -> must return true so HUD updates
    expect(reg.add(1, [added])).toBe(true);
    expect(reg.add(1, [added])).toBe(false);
    expect(reg.summaries()).toEqual([{ slot: 1, count: 2, leadType: 'Pikesman' }]);
  });

  it('summaries() prunes inactive members before computing counts and leadType', () => {
    const reg = new ControlGroupRegistry<TestUnit>();
    const u1 = makeUnit(1, { unitType: 'Pikesman' });
    const u2 = makeUnit(2, { unitType: 'Pikesman' });
    const u3 = makeUnit(3, { unitType: 'Archer' });

    reg.assign(2, [u1, u2, u3]);
    u1.active = false;
    u2.active = false;

    expect(reg.summaries()).toEqual([{ slot: 2, count: 1, leadType: 'Archer' }]);

    u3.active = false;
    expect(reg.summaries()).toEqual([]);
    expect(reg.has(2)).toBe(false);
  });

  it('ignores nullish entries in assign, add, and controlGroupFocusPoint without throwing', () => {
    const reg = new ControlGroupRegistry<TestUnit>();
    const u1 = makeUnit(1, { x: 100, y: 200 });
    const u2 = makeUnit(2, { x: 300, y: 400 });

    expect(reg.assign(1, [null as unknown as TestUnit, u1, undefined as unknown as TestUnit])).toBe(true);
    expect(reg.add(1, [undefined as unknown as TestUnit, u2])).toBe(true);
    expect(reg.summaries()).toEqual([{ slot: 1, count: 2, leadType: 'Pikesman' }]);
    expect(
      controlGroupFocusPoint([null as unknown as TestUnit, u1, undefined as unknown as TestUnit, u2]),
    ).toEqual({ x: 200, y: 300 });
  });

  it('handles double-tap recall accurately and guards against non-finite or backward timestamps', () => {
    const reg = new ControlGroupRegistry<TestUnit>();
    const u1 = makeUnit(1);
    reg.assign(1, [u1]);

    // First tap does not focus camera; second tap within DOUBLE_TAP_MS does; third tap resets
    expect(reg.recall(1, 1000)?.focusCamera).toBe(false);
    expect(reg.recall(1, 1000 + DOUBLE_TAP_MS)?.focusCamera).toBe(true);
    expect(reg.recall(1, 1000 + DOUBLE_TAP_MS + 50)?.focusCamera).toBe(false);

    // Backward timestamp must not trigger a false double-tap camera jump
    expect(reg.recall(1, 500)?.focusCamera).toBe(false);

    // NaN timestamp does not poison subsequent valid double-taps
    expect(reg.recall(1, Number.NaN)?.focusCamera).toBe(false);
    expect(reg.recall(1, 2000)?.focusCamera).toBe(false);
    expect(reg.recall(1, 2200)?.focusCamera).toBe(true);
  });
});

describe('controlGroupFocusPoint and sanitizeControlGroups', () => {
  it('computes centroid using only living units with finite visual coordinates', () => {
    const units: TestUnit[] = [
      makeUnit(1, { active: true, x: 100, y: 200 }),
      makeUnit(2, { active: true, x: 300, y: 400 }),
      makeUnit(3, { active: false, x: 9999, y: 9999 }),
      makeUnit(4, { active: true, x: Number.NaN, y: 50 }),
      makeUnit(5, { active: true }),
    ];

    expect(controlGroupFocusPoint(units)).toEqual({ x: 200, y: 300 });
    expect(controlGroupFocusPoint([makeUnit(6, { active: false, x: 10, y: 20 })])).toBeNull();
  });

  it('sanitizes untrusted save payloads and rejects non-finite unitCount', () => {
    expect(sanitizeControlGroups([{ slot: 1, unitIndices: [0] }], Number.NaN)).toEqual([]);
    expect(sanitizeControlGroups([
      { slot: 0, unitIndices: [0] },
      { slot: 1, unitIndices: [0, 0, -1, 5, 1.5, 2] },
      { slot: 1, unitIndices: [1] },
      { slot: 9, unitIndices: [1] },
    ], 3)).toEqual([
      { slot: 1, unitIndices: [0, 2] },
      { slot: 9, unitIndices: [1] },
    ]);
  });
});

describe('publishControlGroupSummaries', () => {
  beforeEach(() => {
    publishControlGroupSummaries([]);
  });

  it('skips notifying subscribers when summaries are structurally unchanged', () => {
    const listener = vi.fn();
    const unsub = subscribeControlGroupSummaries(listener);

    publishControlGroupSummaries([{ slot: 1, count: 4, leadType: 'Pikesman' }]);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(currentControlGroupSummaries()).toEqual([{ slot: 1, count: 4, leadType: 'Pikesman' }]);

    // Structurally identical array should not trigger redundant HUD re-renders
    publishControlGroupSummaries([{ slot: 1, count: 4, leadType: 'Pikesman' }]);
    expect(listener).toHaveBeenCalledTimes(1);

    // Changed count notifies listeners
    publishControlGroupSummaries([{ slot: 1, count: 3, leadType: 'Pikesman' }]);
    expect(listener).toHaveBeenCalledTimes(2);

    unsub();
  });

  it('clones published snapshots so caller mutation cannot suppress subsequent updates', () => {
    const listener = vi.fn();
    const unsub = subscribeControlGroupSummaries(listener);
    const shared = [{ slot: 1, count: 4, leadType: 'Pikesman' }];

    publishControlGroupSummaries(shared);
    expect(listener).toHaveBeenCalledTimes(1);

    // Mutate the caller's array in-place and re-publish; listener must still receive the update
    shared[0].count = 2;
    expect(currentControlGroupSummaries()).toEqual([{ slot: 1, count: 4, leadType: 'Pikesman' }]);
    publishControlGroupSummaries(shared);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(currentControlGroupSummaries()).toEqual([{ slot: 1, count: 2, leadType: 'Pikesman' }]);

    // Non-array payload is ignored safely
    publishControlGroupSummaries(null as unknown as never);
    expect(listener).toHaveBeenCalledTimes(2);

    unsub();
  });
});
