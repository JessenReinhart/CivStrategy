import { describe, it, expect, vi } from 'vitest';
import { EVENTS } from '../../constants';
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
        listenerCount(event: string) {
            return map.get(event)?.size ?? 0;
        },
    };
}

describe('FeedbackSystem notification event forwarding', () => {
    it('forwards InputManager game.events { message, type } payloads and unsubscribes cleanly on destroy', () => {
        const sceneEvents = makeEmitter();
        const gameEvents = makeEmitter();
        const mockScene = {
            events: sceneEvents,
            game: { events: gameEvents },
        };

        const feedback = new FeedbackSystem(mockScene as never);

        // InputManager Total War tactical hotkeys & army selection warnings emit on scene.game.events
        gameEvents.emit(EVENTS.NOTIFICATION, { message: 'Pace: Run / Charge', type: 'info' });
        gameEvents.emit(EVENTS.NOTIFICATION, { message: 'No army to select', type: 'warning' });
        sceneEvents.emit(EVENTS.NOTIFICATION, { text: 'Granary built', severity: 'success', x: 120, y: 240 });

        const list = feedback.getNotifications();
        expect(list).toHaveLength(3);
        expect(list[0]).toMatchObject({ text: 'Pace: Run / Charge', severity: 'info' });
        expect(list[1]).toMatchObject({ text: 'No army to select', severity: 'warning' });
        expect(list[2]).toMatchObject({ text: 'Granary built', severity: 'success', x: 120, y: 240 });

        // Ignores nullish / empty payloads and falls back unknown severity types to 'info'
        gameEvents.emit(EVENTS.NOTIFICATION, null);
        gameEvents.emit(EVENTS.NOTIFICATION, { message: '   ', type: 'warning' });
        gameEvents.emit(EVENTS.NOTIFICATION, { message: 'Guard Mode: ON', type: 'unknown-type' });
        expect(feedback.getNotifications()).toHaveLength(4);
        expect(feedback.getNotifications()[3]).toMatchObject({ text: 'Guard Mode: ON', severity: 'info' });

        // Teardown removes listeners from both emitters without leaks
        feedback.destroy();
        expect(sceneEvents.listenerCount(EVENTS.NOTIFICATION)).toBe(0);
        expect(gameEvents.listenerCount(EVENTS.NOTIFICATION)).toBe(0);

        gameEvents.emit(EVENTS.NOTIFICATION, { message: 'After destroy', type: 'info' });
        expect(feedback.getNotifications()).toHaveLength(0);
    });

    it('does not double-subscribe when scene.events and scene.game.events share the same emitter', () => {
        const sharedEvents = makeEmitter();
        const mockScene = {
            events: sharedEvents,
            game: { events: sharedEvents },
        };

        const feedback = new FeedbackSystem(mockScene as never);
        sharedEvents.emit(EVENTS.NOTIFICATION, { message: 'Formation Lock: ON', type: 'info' });
        expect(feedback.getNotifications()).toHaveLength(1);
        feedback.destroy();
        expect(sharedEvents.listenerCount(EVENTS.NOTIFICATION)).toBe(0);
    });
});
