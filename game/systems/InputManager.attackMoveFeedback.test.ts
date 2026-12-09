import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
    default: {
        Math: {
            Vector2: class Vector2 {
                constructor(public x = 0, public y = 0) {}
                set(x: number, y: number) { this.x = x; this.y = y; return this; }
            },
        },
        Geom: {
            Rectangle: class Rectangle {
                constructor(public x = 0, public y = 0, public width = 0, public height = 0) {}
                setTo() { return this; }
                contains() { return true; }
            },
        },
        Scenes: { Events: { SHUTDOWN: 'shutdown' } },
    },
}));

vi.mock('../MainScene', () => ({ MainScene: class MainScene {} }));

import { InputManager } from './InputManager';
import { toCartesian } from '../utils/iso';

/**
 * Attack-move feedback is player-facing: the arming has no HUD surface, so the
 * announcement and the destination acknowledgement are the only signal outside
 * the cursor. These cases pin the noise budget as well as the messages: arming
 * announces once, cancelling is silent, and the order lands at the pointer.
 */
function makeManager(selectedUnits: unknown[] = [{ unitType: 'Pikesman' }]) {
    const addNotification = vi.fn();
    const showFloatingText = vi.fn();
    const commandAttackMove = vi.fn();
    const setDefaultCursor = vi.fn();
    const playCommandAck = vi.fn();
    const getWorldPoint = vi.fn((x: number, y: number) => ({ x, y }));
    const scene = {
        input: { setDefaultCursor },
        cameras: { main: { zoom: 1, getWorldPoint } },
    };
    const manager = Object.create(InputManager.prototype) as InputManager;
    Object.defineProperty(manager, '_context', {
        value: {
            scene,
            systems: {
                getFeedbackSystem: () => ({ addNotification, showFloatingText }),
                getUnitSystem: () => ({ commandAttackMove }),
                getProceduralSound: () => ({ playCommandAck }),
            },
        },
        writable: true,
    });
    manager.selectedUnits = selectedUnits as never;
    manager.selectedBuilding = null;

    const internals = manager as unknown as {
        setAttackMoveArmed(armed: boolean): void;
        issueAttackMove(pointer: unknown): void;
    };
    return { manager, internals, addNotification, showFloatingText, commandAttackMove, setDefaultCursor };
}

describe('InputManager attack-move feedback', () => {
    it('announces armed attack-move once and cancels silently', () => {
        const { internals, addNotification, setDefaultCursor } = makeManager();

        internals.setAttackMoveArmed(true);
        expect(addNotification).toHaveBeenCalledOnce();
        expect(addNotification.mock.calls[0][0]).toContain('Attack-move');
        expect(setDefaultCursor).toHaveBeenLastCalledWith('crosshair');

        // Pressing A again while already armed must not repeat the announcement.
        internals.setAttackMoveArmed(true);
        expect(addNotification).toHaveBeenCalledOnce();

        internals.setAttackMoveArmed(false);
        expect(addNotification).toHaveBeenCalledOnce();
        expect(setDefaultCursor).toHaveBeenLastCalledWith('default');
    });

    it('acknowledges a placed attack-move at the clicked destination', () => {
        const { internals, showFloatingText, commandAttackMove } = makeManager();
        const pointer = { x: 640, y: 360, worldX: 640, worldY: 360, event: { shiftKey: false } };

        internals.issueAttackMove(pointer);

        const expected = toCartesian(640, 360);
        expect(commandAttackMove).toHaveBeenCalledOnce();
        expect(commandAttackMove.mock.calls[0][1]).toEqual({ x: expected.x, y: expected.y });
        expect(showFloatingText).toHaveBeenCalledWith(
            expected.x,
            expected.y,
            expect.stringContaining('Attack-move'),
            expect.any(String),
        );
    });

    it('stays silent when a destination is clicked with no army selected', () => {
        const { internals, showFloatingText, commandAttackMove } = makeManager([]);
        const pointer = { x: 640, y: 360, worldX: 640, worldY: 360, event: { shiftKey: false } };

        internals.issueAttackMove(pointer);

        expect(commandAttackMove).not.toHaveBeenCalled();
        expect(showFloatingText).not.toHaveBeenCalled();
    });
});
