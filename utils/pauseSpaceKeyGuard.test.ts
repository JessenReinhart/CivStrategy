import { describe, expect, it, vi } from 'vitest';
import {
    installPauseSpaceKeyGuard,
    isSpaceActivatedControl,
    shouldOwnPauseSpace,
    type PauseSpaceKeyEvent,
    type PauseSpaceKeyTarget,
} from './pauseSpaceKeyGuard';

const buttonTarget = { closest: (selector: string) => (selector.includes('button') ? {} : null) };
const canvasTarget = { closest: () => null };

const spaceEvent = (extra: Partial<PauseSpaceKeyEvent> = {}): PauseSpaceKeyEvent => ({
    key: ' ',
    target: buttonTarget,
    ...extra,
});

const liveMatch = { active: true, modalOpen: false };

describe('shouldOwnPauseSpace', () => {
    it('claims Space on a focused control only while a match is live without a modal', () => {
        expect(shouldOwnPauseSpace(spaceEvent(), liveMatch)).toBe(true);
        expect(shouldOwnPauseSpace(spaceEvent({ key: 'Spacebar' }), liveMatch)).toBe(true);
        expect(shouldOwnPauseSpace(spaceEvent(), { active: false, modalOpen: false })).toBe(false);
        expect(shouldOwnPauseSpace(spaceEvent(), { active: true, modalOpen: true })).toBe(false);
    });

    it('leaves other keys, modifier combinations and non-control targets alone', () => {
        expect(shouldOwnPauseSpace(spaceEvent({ key: 'Enter' }), liveMatch)).toBe(false);
        expect(shouldOwnPauseSpace(spaceEvent({ key: 'b' }), liveMatch)).toBe(false);
        expect(shouldOwnPauseSpace(spaceEvent({ altKey: true }), liveMatch)).toBe(false);
        expect(shouldOwnPauseSpace(spaceEvent({ ctrlKey: true }), liveMatch)).toBe(false);
        expect(shouldOwnPauseSpace(spaceEvent({ metaKey: true }), liveMatch)).toBe(false);
        expect(shouldOwnPauseSpace(spaceEvent({ target: canvasTarget }), liveMatch)).toBe(false);
        expect(shouldOwnPauseSpace(spaceEvent({ target: null }), liveMatch)).toBe(false);
    });

    it('recognises controls that Space activates natively', () => {
        expect(isSpaceActivatedControl(buttonTarget)).toBe(true);
        expect(isSpaceActivatedControl(canvasTarget)).toBe(false);
        expect(isSpaceActivatedControl({})).toBe(false);
        expect(isSpaceActivatedControl(null)).toBe(false);
    });
});

function fakeTarget() {
    const listeners: Array<{ type: string; handler: EventListener; capture: boolean }> = [];
    const target: PauseSpaceKeyTarget = {
        addEventListener: vi.fn((type, handler, options) => {
            listeners.push({ type, handler, capture: options });
        }),
        removeEventListener: vi.fn(),
    };
    const fire = (type: string, event: Record<string, unknown>) => {
        const entry = listeners.find((item) => item.type === type);
        entry?.handler(event as unknown as Event);
    };
    return { target, listeners, fire };
}

describe('installPauseSpaceKeyGuard', () => {
    it('cancels the focused control click and toggles pause on the first Space press', () => {
        const { target, fire } = fakeTarget();
        const onToggle = vi.fn();
        installPauseSpaceKeyGuard({ onToggle, isModalOpen: () => false, target });

        const down = { key: ' ', target: buttonTarget, preventDefault: vi.fn() };
        fire('keydown', down);
        expect(down.preventDefault).toHaveBeenCalledOnce();
        expect(onToggle).toHaveBeenCalledOnce();

        const up = { key: ' ', target: buttonTarget, preventDefault: vi.fn() };
        fire('keyup', up);
        expect(up.preventDefault).toHaveBeenCalledOnce();
        expect(onToggle).toHaveBeenCalledOnce();
    });

    it('does not claim Space when inactive, modal, modified, repeated, or focused on the canvas', () => {
        const inactive = fakeTarget();
        const onToggle = vi.fn();
        installPauseSpaceKeyGuard({ onToggle, getActive: () => false, isModalOpen: () => false, target: inactive.target });
        const event = () => ({ key: ' ', target: buttonTarget, preventDefault: vi.fn() });
        const notActive = event();
        inactive.fire('keydown', notActive);
        expect(notActive.preventDefault).not.toHaveBeenCalled();
        expect(onToggle).not.toHaveBeenCalled();

        const live = fakeTarget();
        installPauseSpaceKeyGuard({ onToggle, isModalOpen: () => true, target: live.target });
        const modal = event();
        live.fire('keydown', modal);
        expect(modal.preventDefault).not.toHaveBeenCalled();

        const match = fakeTarget();
        installPauseSpaceKeyGuard({ onToggle, isModalOpen: () => false, target: match.target });
        const canvas = { key: ' ', target: canvasTarget, preventDefault: vi.fn() };
        match.fire('keydown', canvas);
        const modified = { key: ' ', target: buttonTarget, ctrlKey: true, preventDefault: vi.fn() };
        match.fire('keydown', modified);
        const repeat = { key: ' ', target: buttonTarget, repeat: true, preventDefault: vi.fn() };
        match.fire('keydown', repeat);
        expect(canvas.preventDefault).not.toHaveBeenCalled();
        expect(modified.preventDefault).not.toHaveBeenCalled();
        expect(repeat.preventDefault).not.toHaveBeenCalled();
        expect(onToggle).not.toHaveBeenCalled();
    });

    it('listens in the capture phase for keydown and keyup and removes both listeners on cleanup', () => {
        const { target, listeners } = fakeTarget();
        const cleanup = installPauseSpaceKeyGuard({ onToggle: vi.fn(), isModalOpen: () => false, target });

        expect(listeners.map((item) => `${item.type}:${item.capture}`)).toEqual(['keydown:true', 'keyup:true']);
        cleanup();
        expect(target.removeEventListener).toHaveBeenCalledTimes(2);
        expect(target.removeEventListener).toHaveBeenCalledWith('keydown', listeners[0].handler, true);
        expect(target.removeEventListener).toHaveBeenCalledWith('keyup', listeners[1].handler, true);
    });
});
