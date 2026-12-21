import { describe, expect, it, vi } from 'vitest';
import { installHudKeyboardBridge, type HudBridgeDocument, type HudBridgeWindow } from './hudKeyboardBridge';

interface FakeButton {
    textContent: string;
    className: string;
    click: ReturnType<typeof vi.fn>;
}

const makeButton = (textContent = '', className = ''): FakeButton => ({
    textContent,
    className,
    click: vi.fn(),
});

function makeDoc(config: {
    audioSettings?: boolean;
    audioClose?: FakeButton;
    dockButton?: FakeButton;
    controlsSheet?: boolean;
} = {}): HudBridgeDocument {
    const close = config.audioClose ?? makeButton();
    return {
        querySelector: vi.fn((selector: string) => {
            if (selector === '[data-testid="audio-settings-panel"]') return config.audioSettings ? {} : null;
            if (selector === 'button[aria-label="Close audio settings"]') return config.audioSettings ? close : null;
            if (selector === '[data-testid="controls-help"]') return config.controlsSheet ? {} : null;
            return null;
        }),
        querySelectorAll: vi.fn((selector: string) => (selector === 'button' && config.dockButton ? [config.dockButton] : [])),
    };
}

function makeWin() {
    const listeners = new Map<string, EventListener[]>();
    const win: HudBridgeWindow = {
        addEventListener: vi.fn((type: string, listener: EventListener) => {
            listeners.set(type, [...(listeners.get(type) ?? []), listener]);
        }),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(() => true),
    };
    const fire = (type: string, event: Record<string, unknown>) => {
        for (const listener of listeners.get(type) ?? []) listener(event as unknown as Event);
    };
    return { win, fire };
}

const makeEscape = (extra: Record<string, unknown> = {}) => ({
    key: 'Escape',
    target: {},
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    ...extra,
});

describe('installHudKeyboardBridge Audio settings Escape', () => {
    it('closes the Audio settings popover and consumes Escape before the match handler', () => {
        const audioClose = makeButton();
        const { win, fire } = makeWin();
        installHudKeyboardBridge({
            getGameSpeed: () => 1,
            applyGameSpeed: vi.fn(),
            window: win,
            document: makeDoc({ audioSettings: true, audioClose }),
        });

        const event = makeEscape();
        fire('keydown', event);

        expect(audioClose.click).toHaveBeenCalledOnce();
        expect(event.preventDefault).toHaveBeenCalledOnce();
        expect(event.stopPropagation).toHaveBeenCalledOnce();
    });

    it('closes the Audio settings popover before an older HUD panel', () => {
        const audioClose = makeButton();
        const dockButton = makeButton('Economy', 'bg-amber-600/90');
        const { win, fire } = makeWin();
        installHudKeyboardBridge({
            getGameSpeed: () => 1,
            applyGameSpeed: vi.fn(),
            window: win,
            document: makeDoc({ audioSettings: true, audioClose, dockButton }),
        });

        fire('keydown', makeEscape());

        expect(audioClose.click).toHaveBeenCalledOnce();
        expect(dockButton.click).not.toHaveBeenCalled();
    });

    it('leaves Escape alone behind the F4 controls sheet', () => {
        const audioClose = makeButton();
        const { win, fire } = makeWin();
        installHudKeyboardBridge({
            getGameSpeed: () => 1,
            applyGameSpeed: vi.fn(),
            window: win,
            document: makeDoc({ audioSettings: true, audioClose, controlsSheet: true }),
        });

        const event = makeEscape();
        fire('keydown', event);

        expect(audioClose.click).not.toHaveBeenCalled();
        expect(event.preventDefault).not.toHaveBeenCalled();
        expect(event.stopPropagation).not.toHaveBeenCalled();
    });

    it('still passes Escape through when the popover is closed', () => {
        const { win, fire } = makeWin();
        installHudKeyboardBridge({
            getGameSpeed: () => 1,
            applyGameSpeed: vi.fn(),
            window: win,
            document: makeDoc(),
        });

        const event = makeEscape();
        fire('keydown', event);

        expect(event.preventDefault).not.toHaveBeenCalled();
        expect(event.stopPropagation).not.toHaveBeenCalled();
    });
});
