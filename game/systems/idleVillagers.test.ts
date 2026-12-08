import { describe, expect, it, vi } from 'vitest';
import { pickNextIdleVillager, publishIdleVillagerCount, subscribeIdleVillagerCount } from './idleVillagers';

describe('idle villager finder', () => {
    const idle = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

    it('cycles through every idle villager and wraps around', () => {
        const order: string[] = [];
        let last: string | null = null;
        for (let i = 0; i < 4; i++) {
            const next: { id: string } | null = pickNextIdleVillager(idle, last);
            last = next!.id;
            order.push(next!.id);
        }
        expect(order).toEqual(['a', 'b', 'c', 'a']);
    });

    it('restarts at the first idle villager once the last pick got a job or died', () => {
        expect(pickNextIdleVillager([{ id: 'b' }, { id: 'c' }], 'a')).toEqual({ id: 'b' });
        expect(pickNextIdleVillager([], 'a')).toBeNull();
    });

    it('notifies HUD subscribers only when the idle count changes', () => {
        const listener = vi.fn();
        const unsubscribe = subscribeIdleVillagerCount(listener);
        publishIdleVillagerCount(3);
        publishIdleVillagerCount(3);
        publishIdleVillagerCount(0);
        unsubscribe();
        expect(listener.mock.calls).toEqual([[3], [0]]);
    });
});
