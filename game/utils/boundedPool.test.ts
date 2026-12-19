import { describe, expect, it, vi } from 'vitest';

import { releaseToBoundedPool } from './boundedPool';

describe('releaseToBoundedPool', () => {
    it('retains an item while the pool has capacity', () => {
        const item = { destroy: vi.fn() };
        const pool: typeof item[] = [];

        releaseToBoundedPool(pool, item, 1);

        expect(pool).toHaveLength(1);
        expect(pool[0]).toBe(item);
        expect(item.destroy).not.toHaveBeenCalled();
    });

    it('destroys overflow instead of leaving an unreachable item', () => {
        const retained = { destroy: vi.fn() };
        const overflow = { destroy: vi.fn() };
        const pool = [retained];

        releaseToBoundedPool(pool, overflow, 1);

        expect(pool).toHaveLength(1);
        expect(pool[0]).toBe(retained);
        expect(overflow.destroy).toHaveBeenCalledTimes(1);
    });

    it('destroys immediately when retention is disabled', () => {
        const item = { destroy: vi.fn() };
        const pool: typeof item[] = [];

        releaseToBoundedPool(pool, item, 0);

        expect(pool).toHaveLength(0);
        expect(item.destroy).toHaveBeenCalledTimes(1);
    });

    it('ignores duplicate releases of an item already in the pool without destroying it', () => {
        const item = { destroy: vi.fn() };
        const pool: typeof item[] = [];

        releaseToBoundedPool(pool, item, 4);
        releaseToBoundedPool(pool, item, 4);

        expect(pool).toHaveLength(1);
        expect(pool[0]).toBe(item);
        expect(item.destroy).not.toHaveBeenCalled();
    });

    it('destroys items instead of retaining unboundedly when maxSize is non-finite or negative', () => {
        const a = { destroy: vi.fn() };
        const b = { destroy: vi.fn() };
        const c = { destroy: vi.fn() };
        const pool: typeof a[] = [];

        releaseToBoundedPool(pool, a, Number.NaN);
        releaseToBoundedPool(pool, b, Number.POSITIVE_INFINITY);
        releaseToBoundedPool(pool, c, -5);

        expect(pool).toHaveLength(0);
        expect(a.destroy).toHaveBeenCalledTimes(1);
        expect(b.destroy).toHaveBeenCalledTimes(1);
        expect(c.destroy).toHaveBeenCalledTimes(1);
    });
});
