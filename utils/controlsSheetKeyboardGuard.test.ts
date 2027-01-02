import { describe, expect, it, vi } from 'vitest';
import {
    getDialogFocusableControls,
    installControlsSheetKeyboardGuard,
    isDialogControlTarget,
    resolveControlsSheetKey,
    resolveDialogInitialFocus,
    resolveDialogTabTarget,
    type ControlsSheetKeyEvent,
} from './controlsSheetKeyboardGuard';

const closeButton = { closest: () => closeButton, click: vi.fn() };
const dialogText = { closest: () => null };
const outsideButton = { closest: () => outsideButton };
const dialog = { contains: (node: unknown) => node === closeButton || node === dialogText };

const keyEvent = (key: string, target?: unknown, extra: Partial<ControlsSheetKeyEvent> = {}): ControlsSheetKeyEvent => ({
    key,
    target,
    ...extra,
});

const focusableTarget = () => {
    const listeners: Array<{ type: string; handler: EventListenerOrEventListenerObject; capture?: boolean }> = [];
    return {
        listeners,
        addEventListener: vi.fn((type: string, handler: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
            listeners.push({ type, handler, capture: typeof options === 'boolean' ? options : options?.capture });
        }),
        removeEventListener: vi.fn(),
    };
};

const focusableDialog = () => {
    const first = { focus: vi.fn(), click: vi.fn() };
    const second = { focus: vi.fn(), click: vi.fn() };
    const controls = [first, second];
    const element = {
        contains: (node: unknown) => controls.includes(node as never),
        querySelectorAll: vi.fn((selector: string) => (selector.includes('button') ? controls : [])),
    };
    return { element, controls, first, second };
};

describe('resolveControlsSheetKey', () => {
    it('closes the sheet on Escape and F4 only', () => {
        expect(resolveControlsSheetKey(keyEvent('Escape'), dialog)).toBe('close');
        expect(resolveControlsSheetKey(keyEvent('F4'), dialog)).toBe('close');
        expect(resolveControlsSheetKey(keyEvent('Escape', closeButton), dialog)).toBe('close');
    });

    it('blocks gameplay and camera keys, including modified ones, so the match behind the sheet stays still', () => {
        const blocked = [
            keyEvent(' '),
            keyEvent('d'),
            keyEvent('D'),
            keyEvent('ArrowRight'),
            keyEvent('Delete', closeButton),
            keyEvent('n', dialogText),
            keyEvent('1'),
            keyEvent('s', undefined, { ctrlKey: true }),
            keyEvent('F', undefined, { altKey: true }),
            keyEvent('Enter', dialogText),
        ];
        for (const event of blocked) {
            expect(resolveControlsSheetKey(event, dialog), `key ${JSON.stringify(event.key)}`).toBe('block');
        }
        expect(resolveControlsSheetKey(keyEvent('Enter', outsideButton), dialog)).toBe('block');
        expect(resolveControlsSheetKey(keyEvent('a', closeButton), dialog)).toBe('block');
    });

    it('keeps Tab navigation and Enter/Space activation of controls inside the dialog', () => {
        expect(resolveControlsSheetKey(keyEvent('Tab'), dialog)).toBe('pass');
        expect(resolveControlsSheetKey(keyEvent('Enter', closeButton), dialog)).toBe('activate');
        expect(resolveControlsSheetKey(keyEvent(' ', closeButton), dialog)).toBe('activate');
    });

    it('treats a target as a dialog control only when it is interactive and inside the dialog', () => {
        expect(isDialogControlTarget(closeButton, dialog)).toBe(true);
        expect(isDialogControlTarget(dialogText, dialog)).toBe(false);
        expect(isDialogControlTarget(outsideButton, dialog)).toBe(false);
        expect(isDialogControlTarget(closeButton, null)).toBe(false);
    });
});

describe('dialog focus trap helpers', () => {
    it('lists the dialog controls in DOM order and focuses the first one on open', () => {
        const { element, controls } = focusableDialog();
        expect(getDialogFocusableControls(element)).toEqual(controls);
        expect(resolveDialogInitialFocus(element)).toBe(controls[0]);
        expect(resolveDialogInitialFocus(null)).toBeNull();
        expect(resolveDialogInitialFocus(dialog)).toBeNull();
        expect(getDialogFocusableControls({ contains: () => false })).toEqual([]);
    });

    it('cycles Tab and Shift+Tab through the dialog controls with wrap-around', () => {
        const { element, controls } = focusableDialog();
        expect(resolveDialogTabTarget(element, controls[0], false)).toBe(controls[1]);
        expect(resolveDialogTabTarget(element, controls[1], false)).toBe(controls[0]);
        expect(resolveDialogTabTarget(element, controls[0], true)).toBe(controls[1]);
        expect(resolveDialogTabTarget(element, controls[1], true)).toBe(controls[0]);
    });

    it('lands on the first control for Tab and the last for Shift+Tab when focus starts outside the dialog', () => {
        const { element, controls } = focusableDialog();
        expect(resolveDialogTabTarget(element, outsideButton, false)).toBe(controls[0]);
        expect(resolveDialogTabTarget(element, outsideButton, true)).toBe(controls[1]);
        expect(resolveDialogTabTarget(element, null, false)).toBe(controls[0]);
        expect(resolveDialogTabTarget(dialog, closeButton, false)).toBeNull();
        expect(resolveDialogTabTarget(null, closeButton, false)).toBeNull();
    });
});

describe('installControlsSheetKeyboardGuard', () => {
    it('listens on window in the capture phase, consumes non-pass keys, and removes itself on cleanup', () => {
        const target = focusableTarget();
        const onClose = vi.fn();
        const cleanup = installControlsSheetKeyboardGuard({ getDialog: () => dialog, onClose, target });

        expect(target.addEventListener).toHaveBeenCalledWith('keydown', expect.any(Function), true);
        const handler = target.listeners[0].handler as (event: KeyboardEvent) => void;

        const blocked = { key: 'Delete', preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() };
        handler(blocked as unknown as KeyboardEvent);
        expect(blocked.preventDefault).toHaveBeenCalledOnce();
        expect(blocked.stopImmediatePropagation).toHaveBeenCalledOnce();
        expect(onClose).not.toHaveBeenCalled();

        const closing = { key: 'Escape', preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() };
        handler(closing as unknown as KeyboardEvent);
        expect(closing.preventDefault).toHaveBeenCalledOnce();
        expect(closing.stopImmediatePropagation).toHaveBeenCalledOnce();
        expect(onClose).toHaveBeenCalledOnce();

        closeButton.click.mockClear();
        const activate = { key: ' ', target: closeButton, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() };
        handler(activate as unknown as KeyboardEvent);
        expect(activate.preventDefault).toHaveBeenCalledOnce();
        expect(activate.stopImmediatePropagation).toHaveBeenCalledOnce();
        expect(closeButton.click).toHaveBeenCalledOnce();
        expect(onClose).toHaveBeenCalledOnce();

        const passing = { key: 'Tab', target: closeButton, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() };
        handler(passing as unknown as KeyboardEvent);
        expect(passing.preventDefault).not.toHaveBeenCalled();
        expect(passing.stopImmediatePropagation).not.toHaveBeenCalled();
        expect(onClose).toHaveBeenCalledOnce();

        cleanup();
        expect(target.removeEventListener).toHaveBeenCalledWith('keydown', handler, true);
    });

    it('focuses the first dialog control on open, traps Tab inside the dialog, and restores focus on close', () => {
        const target = focusableTarget();
        const { element, controls, first, second } = focusableDialog();
        const trigger = { focus: vi.fn() };
        let active: unknown = trigger;
        const cleanup = installControlsSheetKeyboardGuard({
            getDialog: () => element,
            onClose: vi.fn(),
            target,
            getActiveElement: () => active,
        });

        expect(first.focus).toHaveBeenCalledOnce();
        const handler = target.listeners[0].handler as (event: KeyboardEvent) => void;

        // The browser now reports the focused control as the active element.
        active = controls[0];
        const tab = { key: 'Tab', shiftKey: false, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() };
        handler(tab as unknown as KeyboardEvent);
        expect(tab.preventDefault).toHaveBeenCalledOnce();
        expect(tab.stopImmediatePropagation).toHaveBeenCalledOnce();
        expect(second.focus).toHaveBeenCalledOnce();

        active = controls[1];
        const shiftTab = { key: 'Tab', shiftKey: true, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() };
        handler(shiftTab as unknown as KeyboardEvent);
        expect(shiftTab.preventDefault).toHaveBeenCalledOnce();
        expect(first.focus).toHaveBeenCalledTimes(2);

        active = controls[0];
        cleanup();
        expect(trigger.focus).toHaveBeenCalledOnce();
    });

    it('does not steal focus back on close when focus moved outside the dialog', () => {
        const target = focusableTarget();
        const { element } = focusableDialog();
        const trigger = { focus: vi.fn() };
        let active: unknown = trigger;
        const cleanup = installControlsSheetKeyboardGuard({
            getDialog: () => element,
            onClose: vi.fn(),
            target,
            getActiveElement: () => active,
        });

        active = outsideButton;
        cleanup();
        expect(trigger.focus).not.toHaveBeenCalled();
    });

    it('can leave focus management to the host when asked', () => {
        const target = focusableTarget();
        const { element, first } = focusableDialog();
        const cleanup = installControlsSheetKeyboardGuard({
            getDialog: () => element,
            onClose: vi.fn(),
            target,
            manageFocus: false,
        });

        expect(first.focus).not.toHaveBeenCalled();
        cleanup();
        expect(first.focus).not.toHaveBeenCalled();
    });

    it('is a no-op when no window is available', () => {
        const cleanup = installControlsSheetKeyboardGuard({ getDialog: () => null, onClose: vi.fn() });
        expect(cleanup).toBeTypeOf('function');
        expect(() => cleanup()).not.toThrow();
    });
});
