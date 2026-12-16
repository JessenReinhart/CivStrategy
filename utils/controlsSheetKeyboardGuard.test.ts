import { describe, expect, it, vi } from 'vitest';
import {
    installControlsSheetKeyboardGuard,
    isDialogControlTarget,
    resolveControlsSheetKey,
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

describe('installControlsSheetKeyboardGuard', () => {
    it('listens on window in the capture phase, consumes non-pass keys, and removes itself on cleanup', () => {
        const listeners: Array<{ type: string; handler: EventListenerOrEventListenerObject; capture?: boolean }> = [];
        const target = {
            addEventListener: vi.fn((type: string, handler: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
                listeners.push({ type, handler, capture: typeof options === 'boolean' ? options : options?.capture });
            }),
            removeEventListener: vi.fn(),
        };
        const onClose = vi.fn();
        const cleanup = installControlsSheetKeyboardGuard({ getDialog: () => dialog, onClose, target });

        expect(target.addEventListener).toHaveBeenCalledWith('keydown', expect.any(Function), true);
        const handler = listeners[0].handler as (event: KeyboardEvent) => void;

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

    it('is a no-op when no window is available', () => {
        const cleanup = installControlsSheetKeyboardGuard({ getDialog: () => null, onClose: vi.fn() });
        expect(cleanup).toBeTypeOf('function');
        expect(() => cleanup()).not.toThrow();
    });
});
