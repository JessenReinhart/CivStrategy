import { describe, expect, it, vi } from 'vitest';
import { ProgressionRuntime } from './ProgressionRuntime';
import type { ProgressionContext } from './ProgressionContext';
import type { ProgressionServices } from './ProgressionServices';

/**
 * The 1s economy tick is the regular HUD stats publisher, and it stops the
 * moment the session leaves PLAYING. The result screen reads those stats, so a
 * finished match must still push one final snapshot without any player input.
 */
function createServices(isPlaying: boolean): {
    services: ProgressionServices;
    publishStats: ReturnType<typeof vi.fn>;
    economyTick: ReturnType<typeof vi.fn>;
} {
    const publishStats = vi.fn();
    const economyTick = vi.fn();
    const services: ProgressionServices = {
        isStressMode: false,
        session: { get isPlaying() { return isPlaying; } },
        economy: { tick: economyTick, assignJobs: vi.fn(), publishStats },
        research: { tick: vi.fn() },
        population: { tick: vi.fn() },
        victory: { check: vi.fn() },
        season: { elapsed: 0, setElapsed: vi.fn(), change: vi.fn() },
        world: { respawnGoldMines: vi.fn(), fireGarrison: vi.fn() },
        autoSave: { save: vi.fn() },
        age: { isAdvancing: false, nextAge: null, progress: vi.fn() },
    };
    return { services, publishStats, economyTick };
}

function context(services: ProgressionServices, now: number): ProgressionContext {
    return { services, now, dt: 1000 };
}

describe('ProgressionRuntime match-end stats', () => {
    it('publishes the final stats exactly once after the session ends', () => {
        const { services, publishStats, economyTick } = createServices(false);
        const runtime = new ProgressionRuntime();

        runtime.update(context(services, 1000));
        runtime.update(context(services, 2000));
        runtime.update(context(services, 3000));

        expect(publishStats).toHaveBeenCalledTimes(1);
        expect(economyTick).not.toHaveBeenCalled();
    });

    it('keeps publishing only through the economy tick while the match runs', () => {
        const { services, publishStats, economyTick } = createServices(true);
        const runtime = new ProgressionRuntime();

        runtime.update(context(services, 1000));
        runtime.update(context(services, 2000));

        expect(publishStats).not.toHaveBeenCalled();
        expect(economyTick).toHaveBeenCalledTimes(2);
    });
});
