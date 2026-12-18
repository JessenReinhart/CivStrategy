import { describe, expect, it, vi } from 'vitest';

import { SpatialHash } from './SpatialHash';

interface TestEntity {
    x: number;
    y: number;
    data: Map<string, unknown>;
    getData: (key: string) => unknown;
    setData: (key: string, value: unknown) => void;
    once: (event: string, handler: () => void) => void;
    destroy: () => void;
}

const createEntity = (x: number, y: number): TestEntity => {
    const data = new Map<string, unknown>();
    const onceHandlers = new Map<string, () => void>();
    let dataAvailable = true;
    return {
        x,
        y,
        data,
        getData: key => {
            if (!dataAvailable) throw new Error('entity data unavailable after destroy');
            return data.get(key);
        },
        setData: (key, value) => {
            if (!dataAvailable) throw new Error('entity data unavailable after destroy');
            if (value === undefined) data.delete(key);
            else data.set(key, value);
        },
        once: (event, handler) => {
            onceHandlers.set(event, handler);
        },
        destroy: () => {
            const handler = onceHandlers.get('destroy');
            onceHandlers.delete('destroy');
            dataAvailable = false;
            handler?.();
        },
    };
};

describe('SpatialHash', () => {
    it('re-registers a removed entity when updated in the same cell', () => {
        const hash = new SpatialHash(100);
        const entity = createEntity(25, 25);

        hash.insert(entity);
        expect(hash.query(25, 25, 10)).toContain(entity);

        hash.remove(entity);
        expect(hash.query(25, 25, 10)).not.toContain(entity);
        expect(entity.getData('spatialKey')).toBeUndefined();

        hash.update(entity);
        expect(hash.query(25, 25, 10)).toContain(entity);
    });

    it('keeps normal cross-cell updates working in a single spatialKey write', () => {
        const hash = new SpatialHash(100);
        const entity = createEntity(25, 25);
        const setDataSpy = vi.spyOn(entity, 'setData');

        hash.insert(entity);
        setDataSpy.mockClear();

        entity.x = 125;
        hash.update(entity);

        expect(hash.query(25, 25, 10)).not.toContain(entity);
        expect(hash.query(125, 25, 10)).toContain(entity);
        expect(setDataSpy).toHaveBeenCalledTimes(1);
        expect(setDataSpy).toHaveBeenCalledWith('spatialKey', '1,0');
    });

    it('moves an existing registration when the entity is inserted again', () => {
        const hash = new SpatialHash(100);
        const entity = createEntity(25, 25);

        hash.insert(entity);
        entity.x = 125;
        hash.insert(entity);

        expect(hash.query(25, 25, 10)).not.toContain(entity);
        expect(hash.query(125, 25, 10)).toContain(entity);
        expect(entity.getData('spatialKey')).toBe('1,0');
    });

    it('removes a registered entity even when runtime data is unavailable during destroy', () => {
        const hash = new SpatialHash(100);
        const entity = createEntity(25, 25);

        hash.insert(entity);
        expect(hash.query(25, 25, 10)).toContain(entity);

        entity.destroy();

        expect(hash.query(25, 25, 10)).not.toContain(entity);
    });

    it('reuses and clears caller-provided scratch array via queryInto', () => {
        const hash = new SpatialHash(100);
        const a = createEntity(25, 25);
        const b = createEntity(225, 225);
        hash.insert(a);
        hash.insert(b);

        const scratch: TestEntity[] = [b];
        const result1 = hash.queryInto(25, 25, 10, scratch);
        expect(result1).toBe(scratch);
        expect(scratch).toEqual([a]);

        const result2 = hash.queryInto(225, 225, 10, scratch);
        expect(result2).toBe(scratch);
        expect(scratch).toEqual([b]);

        const result3 = hash.queryInto(Number.NaN, 25, 10, scratch);
        expect(result3).toBe(scratch);
        expect(scratch).toEqual([]);
    });

    it('interns spatialKey strings across entities in the same cell and clears all buckets via clear()', () => {
        const hash = new SpatialHash(100);
        const a = createEntity(10, 20);
        const b = createEntity(40, 60);
        hash.insert(a);
        hash.insert(b);

        expect(a.getData('spatialKey')).toBe('0,0');
        expect(b.getData('spatialKey')).toBe('0,0');

        hash.clear();
        expect(hash.query(10, 20, 50)).toEqual([]);

        // Re-inserting after clear works cleanly
        hash.insert(a);
        expect(hash.query(10, 20, 50)).toEqual([a]);
    });

    it('guards zero, negative, and non-finite cellSize values without infinite query loops', () => {
        for (const badSize of [0, -100, Number.NaN, Number.POSITIVE_INFINITY]) {
            const hash = new SpatialHash(badSize);
            const entity = createEntity(3, 4);
            hash.insert(entity);
            expect(hash.query(3, 4, 2)).toEqual([entity]);
        }
    });
});
