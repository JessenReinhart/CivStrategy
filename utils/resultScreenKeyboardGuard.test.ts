import { describe, expect, it, vi } from 'vitest';
import {
    findResultScreenControl,
    installResultScreenKeyboardGuard,
    isResultScreenControl,
    resolveResultScreenKey,
    type ResultScreenKeyEvent,
} from './resultScreenKeyboardGuard';

function makeControl({ ariaLabel = '', text = '' }: { ariaLabel?: string; text?: string }) {
    const control = {
        getAttribute: (name: string) => (name === 'aria-label' ? ariaLabel : null),
        textContent: text,
        click: vi.fn(),
        closest: (selector: string) => (selector.includes('button') ? control : null),
    };
    return control;
}

const backToMenu = makeControl({ text: 'Back to Menu' });
const dismissReport = makeControl({ ariaLabel: 'Dismiss match report' });
const hudSpeedButton = makeControl({ text: '2×' });
const plainText = { closest: () => null };

const keyEvent = (key: string, target?: unknown, extra: Partial<ResultScreenKeyEvent> = {}): ResultScreenKeyEvent => ({
    key,
    target,
    ...extra,
});

const open = { reportVisible: true, modalOpen: false };
const reportDismissed = { reportVisible: false, modalOpen: false };
const modalOpen = { reportVisible: true, modalOpen: true };

describe('resolveResultScreenKey', () => {
    it('blocks gameplay hotkeys that would act on the finished match behind the result screen', () => {
        const blocked = [
            keyEvent('v'),
            keyEvent('n'),
            keyEvent('b'),
            keyEvent(' '),
            keyEvent('Delete'),
            keyEvent('F'),
            keyEvent('x'),
            keyEvent('h'),
            keyEvent('r'),
            keyEvent('g'),
            keyEvent('k'),
            keyEvent('l'),
            keyEvent('q'),
            keyEvent('2'),
            keyEvent('1'),
            keyEvent('Backspace'),
            keyEvent('Escape', undefined, {}),
            keyEvent('ArrowRight'),
            keyEvent('w'),
            keyEvent('Enter'),
        ];
        for (const event of blocked) {
            expect(resolveResultScreenKey(event, reportDismissed), `key ${JSON.stringify(event.key)}`).toBe('block');
        }
        expect(resolveResultScreenKey(keyEvent('v'), open)).toBe('block');
        expect(resolveResultScreenKey(keyEvent('Spacebar', backToMenu), open)).toBe('block');
    });

    it('keeps browser shortcuts, Tab, F4 and open modal dialogs passing through', () => {
        expect(resolveResultScreenKey(keyEvent('F4'), open)).toBe('pass');
        expect(resolveResultScreenKey(keyEvent('Tab'), open)).toBe('pass');
        expect(resolveResultScreenKey(keyEvent('F4', undefined, { ctrlKey: true }), open)).toBe('pass');
        expect(resolveResultScreenKey(keyEvent('s', undefined, { ctrlKey: true }), open)).toBe('pass');
        expect(resolveResultScreenKey(keyEvent('F4', undefined, { altKey: true }), open)).toBe('pass');
        expect(resolveResultScreenKey(keyEvent(' ', backToMenu, { altKey: true }), open)).toBe('pass');
        expect(resolveResultScreenKey(keyEvent('Escape', undefined, { metaKey: true }), open)).toBe('pass');
        expect(resolveResultScreenKey(keyEvent('r', undefined, { defaultPrevented: true }), open)).toBe('pass');
        expect(resolveResultScreenKey(keyEvent('Escape'), modalOpen)).toBe('pass');
        expect(resolveResultScreenKey(keyEvent(' '), modalOpen)).toBe('pass');
    });

    it('dismisses the report card on Escape only while it is visible', () => {
        expect(resolveResultScreenKey(keyEvent('Escape'), open)).toBe('dismiss-report');
        expect(resolveResultScreenKey(keyEvent('Escape', plainText), open)).toBe('dismiss-report');
        expect(resolveResultScreenKey(keyEvent('Escape'), reportDismissed)).toBe('block');
    });

    it('activates only the result screen buttons with Enter or Space', () => {
        expect(resolveResultScreenKey(keyEvent('Enter', backToMenu), open)).toBe('activate');
        expect(resolveResultScreenKey(keyEvent(' ', backToMenu), open)).toBe('activate');
        expect(resolveResultScreenKey(keyEvent('Enter', dismissReport), open)).toBe('activate');
        expect(resolveResultScreenKey(keyEvent(' ', dismissReport), reportDismissed)).toBe('activate');
        expect(resolveResultScreenKey(keyEvent('Enter', hudSpeedButton), open)).toBe('block');
        expect(resolveResultScreenKey(keyEvent(' ', hudSpeedButton), open)).toBe('block');
        expect(resolveResultScreenKey(keyEvent(' ', plainText), open)).toBe('block');
    });
});

describe('findResultScreenControl', () => {
    it('recognises the result screen buttons and nothing else', () => {
        expect(isResultScreenControl(backToMenu)).toBe(true);
        expect(isResultScreenControl(dismissReport)).toBe(true);
        expect(isResultScreenControl(hudSpeedButton)).toBe(false);
        expect(isResultScreenControl(plainText)).toBe(false);
        expect(isResultScreenControl(null)).toBe(false);
        expect(findResultScreenControl(backToMenu)).toBe(backToMenu);
        expect(findResultScreenControl(hudSpeedButton)).toBeNull();
    });
});

describe('installResultScreenKeyboardGuard', () => {
    it('captures keydowns on window, consumes blocked keys, and removes itself on cleanup', () => {
        const listeners: Array<{ type: string; handler: EventListenerOrEventListenerObject; capture?: boolean }> = [];
        const target = {
            addEventListener: vi.fn((type: string, handler: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
                listeners.push({ type, handler, capture: typeof options === 'boolean' ? options : options?.capture });
            }),
            removeEventListener: vi.fn(),
        };
        const onDismissReport = vi.fn();
        const cleanup = installResultScreenKeyboardGuard({
            isReportVisible: () => true,
            onDismissReport,
            isModalOpen: () => false,
            target,
        });

        expect(target.addEventListener).toHaveBeenCalledWith('keydown', expect.any(Function), true);
        const handler = listeners[0].handler as (event: KeyboardEvent) => void;

        const blocked = {
            key: 'v',
            preventDefault: vi.fn(),
            stopImmediatePropagation: vi.fn(),
            stopPropagation: vi.fn(),
        };
        handler(blocked as unknown as KeyboardEvent);
        expect(blocked.preventDefault).toHaveBeenCalledOnce();
        expect(blocked.stopImmediatePropagation).toHaveBeenCalledOnce();
        expect(onDismissReport).not.toHaveBeenCalled();
        expect(backToMenu.click).not.toHaveBeenCalled();

        const escape = {
            key: 'Escape',
            preventDefault: vi.fn(),
            stopImmediatePropagation: vi.fn(),
            stopPropagation: vi.fn(),
        };
        handler(escape as unknown as KeyboardEvent);
        expect(escape.preventDefault).toHaveBeenCalledOnce();
        expect(onDismissReport).toHaveBeenCalledOnce();

        const activate = {
            key: 'Enter',
            target: backToMenu,
            preventDefault: vi.fn(),
            stopImmediatePropagation: vi.fn(),
            stopPropagation: vi.fn(),
        };
        handler(activate as unknown as KeyboardEvent);
        expect(activate.preventDefault).toHaveBeenCalledOnce();
        expect(backToMenu.click).toHaveBeenCalledOnce();

        const pass = {
            key: 'F4',
            preventDefault: vi.fn(),
            stopImmediatePropagation: vi.fn(),
            stopPropagation: vi.fn(),
        };
        handler(pass as unknown as KeyboardEvent);
        expect(pass.preventDefault).not.toHaveBeenCalled();
        expect(pass.stopImmediatePropagation).not.toHaveBeenCalled();

        cleanup();
        expect(target.removeEventListener).toHaveBeenCalledWith('keydown', handler, true);
    });
});
