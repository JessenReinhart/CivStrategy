import { describe, expect, it, vi } from 'vitest';
import { FeedbackSystem } from './FeedbackSystem';

vi.mock('phaser', () => ({
    default: {
        Scenes: { Events: { SHUTDOWN: 'shutdown' } },
        Math: { Between: (a: number) => a },
    },
}));

type Listener = (...args: unknown[]) => void;

function makeEmitter() {
    const map = new Map<string, Set<Listener>>();
    return {
        on(event: string, fn: Listener) {
            const set = map.get(event) ?? new Set<Listener>();
            set.add(fn);
            map.set(event, set);
            return this;
        },
        once(event: string, fn: Listener) {
            const wrapped: Listener = (...args: unknown[]) => {
                this.off(event, wrapped);
                fn(...args);
            };
            return this.on(event, wrapped);
        },
        off(event: string, fn: Listener) {
            map.get(event)?.delete(fn);
            return this;
        },
        emit(event: string, ...args: unknown[]) {
            for (const fn of [...(map.get(event) ?? [])]) {
                fn(...args);
            }
            return true;
        },
    };
}

function makePauseHarness() {
    const events = makeEmitter();
    const scene = {
        events,
        isPaused: false,
        time: { now: 0 },
    };
    const feedback = new FeedbackSystem(scene as never);
    return { feedback, scene };
}

describe('FeedbackSystem notification expiry while paused', () => {
    it('keeps notifications alive and freezes their age while the match is paused', () => {
        const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(10_000);
        try {
            const { feedback, scene } = makePauseHarness();
            const id = feedback.addNotification('Enemy forces are approaching!', 'danger', 1_000);
            scene.isPaused = true;
            feedback.update(10_000, 0);

            // Ten seconds of wall time pass while paused; cards must not expire.
            for (let t = 11_000; t <= 20_000; t += 1_000) {
                nowSpy.mockReturnValue(t);
                feedback.update(t, 0);
                expect(feedback.getNotifications().map((n) => n.id)).toEqual([id]);
            }

            // Timestamp tracked wall time during the pause, so the card still reads "now".
            expect(Date.now() - feedback.getNotifications()[0].timestamp).toBe(0);

            // After resume the original one-second lifetime applies again.
            scene.isPaused = false;
            nowSpy.mockReturnValue(20_500);
            feedback.update(20_500, 500);
            expect(feedback.getNotifications().map((n) => n.id)).toEqual([id]);

            nowSpy.mockReturnValue(21_100);
            feedback.update(21_100, 600);
            expect(feedback.getNotifications()).toHaveLength(0);
        } finally {
            nowSpy.mockRestore();
        }
    });

    it('keeps normal wall-clock expiry when the match is not paused', () => {
        const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(10_000);
        try {
            const { feedback } = makePauseHarness();
            const id = feedback.addNotification('Short', 'info', 1_000);

            nowSpy.mockReturnValue(10_500);
            feedback.update(10_500, 500);
            expect(feedback.getNotifications().map((n) => n.id)).toEqual([id]);

            nowSpy.mockReturnValue(11_100);
            feedback.update(11_100, 600);
            expect(feedback.getNotifications()).toHaveLength(0);
        } finally {
            nowSpy.mockRestore();
        }
    });
});
