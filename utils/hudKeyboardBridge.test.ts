import { describe, expect, it, vi } from 'vitest';
import { installHudKeyboardBridge, readHudOverlays, type HudBridgeDocument, type HudBridgeWindow } from './hudKeyboardBridge';

interface FakeButton {
    textContent: string;
    className: string;
    click: ReturnType<typeof vi.fn>;
    parentElement?: { querySelectorAll: (selector: string) => FakeButton[] };
    title?: string;
    getAttribute?: (name: string) => string | null;
}

function makeButton(textContent: string, extra: Partial<FakeButton> = {}): FakeButton {
    const button: FakeButton = {
        textContent,
        className: '',
        click: vi.fn(),
        getAttribute: (name: string) => (name === 'title' ? (extra.title ?? null) : null),
        ...extra,
    };
    return button;
}

function makeDoc(config: { buttons?: FakeButton[]; taxSlider?: boolean; controlsSheet?: boolean } = {}): HudBridgeDocument {
    const buttons = config.buttons ?? [];
    return {
        querySelector: vi.fn((selector: string) => {
            if (selector === 'input[type="range"][max="5"][step="1"]') return config.taxSlider ? {} : null;
            if (selector === '[data-testid="controls-help"]') return config.controlsSheet ? {} : null;
            if (selector === 'button[aria-label="menu"]') return buttons.find((b) => b.textContent === '__menu') ?? null;
            if (selector === 'button[title="Taxation"]') return buttons.find((b) => b.title === 'Taxation') ?? null;
            return null;
        }),
        querySelectorAll: vi.fn((selector: string) => (selector === 'button' ? buttons : [])),
    };
}

function makeWin() {
    const listeners = new Map<string, EventListener[]>();
    const win: HudBridgeWindow = {
        addEventListener: vi.fn((type: string, listener: EventListener) => {
            listeners.set(type, [...(listeners.get(type) ?? []), listener]);
        }),
        removeEventListener: vi.fn((type: string, listener: EventListener) => {
            listeners.set(type, (listeners.get(type) ?? []).filter((l) => l !== listener));
        }),
        dispatchEvent: vi.fn(() => true),
    };
    const fire = (type: string, event: Record<string, unknown>) => {
        for (const listener of listeners.get(type) ?? []) listener(event as unknown as Event);
    };
    return { win, fire, listeners };
}

function makeEvent(key: string, extra: Record<string, unknown> = {}) {
    return { key, target: {}, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...extra };
}

describe('readHudOverlays', () => {
    it('detects each open HUD overlay and the controls sheet', () => {
        const researchClose = makeButton('');
        const treeButton = makeButton('Tree', { parentElement: { querySelectorAll: () => [makeButton('Tree'), researchClose] } });
        const doc = makeDoc({ buttons: [makeButton('Save game'), treeButton, makeButton('Economy', { className: 'bg-amber-600/90' })], taxSlider: true, controlsSheet: true });
        expect(readHudOverlays(doc)).toEqual({ menuOpen: true, researchOpen: true, taxOpen: true, buildDockOpen: true, controlsSheetOpen: true });
        expect(readHudOverlays(makeDoc())).toEqual({ menuOpen: false, researchOpen: false, taxOpen: false, buildDockOpen: false, controlsSheetOpen: false });
    });
});

describe('installHudKeyboardBridge', () => {
    it('closes the open HUD overlay on Escape and consumes the key', () => {
        const menuToggle = makeButton('__menu');
        const taxToggle = makeButton('', { title: 'Taxation' });
        const dockEconomy = makeButton('Economy', { className: 'bg-amber-600/90' });
        const { win, fire } = makeWin();
        installHudKeyboardBridge({ getGameSpeed: () => 1, applyGameSpeed: vi.fn(), window: win, document: makeDoc({ buttons: [menuToggle, taxToggle, dockEconomy], taxSlider: true }) });
        const event = makeEvent('Escape');
        fire('keydown', event);
        expect(taxToggle.click).toHaveBeenCalledOnce();
        expect(dockEconomy.click).not.toHaveBeenCalled();
        expect(event.preventDefault).toHaveBeenCalledOnce();
        expect(event.stopPropagation).toHaveBeenCalledOnce();
    });

    it('closes research via its panel close button before touching the build dock', () => {
        const researchClose = makeButton('');
        const treeButton = makeButton('Tree', { parentElement: { querySelectorAll: () => [makeButton('Tree'), researchClose] } });
        const dockCivic = makeButton('Civic', { className: 'bg-amber-600/90' });
        const { win, fire } = makeWin();
        installHudKeyboardBridge({ getGameSpeed: () => 1, applyGameSpeed: vi.fn(), window: win, document: makeDoc({ buttons: [treeButton, dockCivic] }) });
        fire('keydown', makeEvent('Escape'));
        expect(researchClose.click).toHaveBeenCalledOnce();
        expect(dockCivic.click).not.toHaveBeenCalled();
    });

    it('lets Escape pass through when no HUD overlay is open and ignores keys behind the F4 sheet', () => {
        const { win, fire } = makeWin();
        const applyGameSpeed = vi.fn();
        installHudKeyboardBridge({ getGameSpeed: () => 1, applyGameSpeed, window: win, document: makeDoc() });
        const passEvent = makeEvent('Escape');
        fire('keydown', passEvent);
        expect(passEvent.preventDefault).not.toHaveBeenCalled();
        expect(passEvent.stopPropagation).not.toHaveBeenCalled();

        const sheetWin = makeWin();
        installHudKeyboardBridge({ getGameSpeed: () => 1, applyGameSpeed, window: sheetWin.win, document: makeDoc({ controlsSheet: true }) });
        const blocked = makeEvent('=');
        sheetWin.fire('keydown', blocked);
        expect(applyGameSpeed).not.toHaveBeenCalled();
        expect(blocked.preventDefault).not.toHaveBeenCalled();
    });

    it('saves on Ctrl/Cmd+S including Caps Lock case and ignores modified speed keys', () => {
        const { win, fire } = makeWin();
        const applyGameSpeed = vi.fn();
        installHudKeyboardBridge({ getGameSpeed: () => 1, applyGameSpeed, window: win, document: makeDoc() });
        const saveEvent = makeEvent('S', { ctrlKey: true });
        fire('keydown', saveEvent);
        expect(saveEvent.preventDefault).toHaveBeenCalledOnce();
        expect(win.dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'save-game' }));
        const zoomEvent = makeEvent('=', { ctrlKey: true });
        fire('keydown', zoomEvent);
        expect(zoomEvent.preventDefault).not.toHaveBeenCalled();
        expect(applyGameSpeed).not.toHaveBeenCalled();
    });

    it('keeps speed and save hotkeys working while a focused HUD slider still has focus', () => {
        const { win, fire } = makeWin();
        const applyGameSpeed = vi.fn();
        installHudKeyboardBridge({ getGameSpeed: () => 1, applyGameSpeed, window: win, document: makeDoc() });
        const sliderTarget = { tagName: 'INPUT', type: 'range' };
        const speedEvent = makeEvent('+', { target: sliderTarget });
        fire('keydown', speedEvent);
        expect(applyGameSpeed).toHaveBeenCalledWith(1.5);
        expect(speedEvent.preventDefault).toHaveBeenCalledOnce();
        const saveEvent = makeEvent('s', { ctrlKey: true, target: sliderTarget });
        fire('keydown', saveEvent);
        expect(saveEvent.preventDefault).toHaveBeenCalledOnce();
        expect(win.dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'save-game' }));

        const textEvent = makeEvent('+', { target: { tagName: 'INPUT', type: 'text' } });
        fire('keydown', textEvent);
        expect(applyGameSpeed).toHaveBeenCalledTimes(1);
        expect(textEvent.preventDefault).not.toHaveBeenCalled();
    });

    it('steps the shared speed ladder from keyboard and HUD speed buttons', () => {
        const { win, fire } = makeWin();
        const applyGameSpeed = vi.fn();
        installHudKeyboardBridge({ getGameSpeed: () => 1, applyGameSpeed, window: win, document: makeDoc() });
        const keyEvent = makeEvent('=');
        fire('keydown', keyEvent);
        expect(applyGameSpeed).toHaveBeenCalledWith(1.5);
        expect(keyEvent.stopPropagation).toHaveBeenCalledOnce();

        const minusButton = makeButton('', { title: 'Decrease speed (-)' });
        const clickEvent = makeEvent('click', { target: { closest: () => minusButton } });
        fire('click', clickEvent);
        expect(clickEvent.preventDefault).toHaveBeenCalledOnce();
        expect(clickEvent.stopPropagation).toHaveBeenCalledOnce();
        expect(applyGameSpeed).toHaveBeenLastCalledWith(0.75);
    });

    it('shields contentEditable typing from speed/save shortcuts', () => {
        const { win, fire } = makeWin();
        const applyGameSpeed = vi.fn();
        installHudKeyboardBridge({ getGameSpeed: () => 1, applyGameSpeed, window: win, document: makeDoc() });
        const editableTarget = { isContentEditable: true };
        const speedEvent = makeEvent('=', { target: editableTarget });
        fire('keydown', speedEvent);
        expect(applyGameSpeed).not.toHaveBeenCalled();
        expect(speedEvent.stopPropagation).toHaveBeenCalledOnce();
        const saveEvent = makeEvent('s', { ctrlKey: true, target: editableTarget });
        fire('keydown', saveEvent);
        expect(saveEvent.preventDefault).toHaveBeenCalledOnce();
        expect(saveEvent.stopPropagation).toHaveBeenCalledOnce();
        expect(win.dispatchEvent).not.toHaveBeenCalled();
    });

    it('ignores held-key repeats for speed and save keys and consumes them before the legacy HUD listener', () => {
        const { win, fire } = makeWin();
        const applyGameSpeed = vi.fn();
        installHudKeyboardBridge({ getGameSpeed: () => 1, applyGameSpeed, window: win, document: makeDoc() });

        const repeatSpeed = makeEvent('=', { repeat: true });
        fire('keydown', repeatSpeed);
        expect(applyGameSpeed).not.toHaveBeenCalled();
        expect(repeatSpeed.preventDefault).toHaveBeenCalledOnce();
        expect(repeatSpeed.stopPropagation).toHaveBeenCalledOnce();

        const repeatSave = makeEvent('s', { ctrlKey: true, repeat: true });
        fire('keydown', repeatSave);
        expect(win.dispatchEvent).not.toHaveBeenCalled();
        expect(repeatSave.preventDefault).toHaveBeenCalledOnce();
        expect(repeatSave.stopPropagation).toHaveBeenCalledOnce();

        // Modified keys still belong to the browser (Ctrl/Cmd + +/- zoom), even when held.
        const repeatZoom = makeEvent('=', { ctrlKey: true, repeat: true });
        fire('keydown', repeatZoom);
        expect(repeatZoom.preventDefault).not.toHaveBeenCalled();
        expect(repeatZoom.stopPropagation).not.toHaveBeenCalled();
        expect(applyGameSpeed).not.toHaveBeenCalled();
    });

    it('cancels active build placement when Escape closes the build dock', () => {
        const dockMilitary = makeButton('Military', { className: 'bg-amber-600/90' });
        const onCloseBuildDock = vi.fn();
        const { win, fire } = makeWin();
        installHudKeyboardBridge({
            getGameSpeed: () => 1,
            applyGameSpeed: vi.fn(),
            onCloseBuildDock,
            window: win,
            document: makeDoc({ buttons: [dockMilitary] }),
        });
        const event = makeEvent('Escape');
        fire('keydown', event);
        expect(dockMilitary.click).toHaveBeenCalledOnce();
        expect(onCloseBuildDock).toHaveBeenCalledOnce();
        expect(event.preventDefault).toHaveBeenCalledOnce();
        expect(event.stopPropagation).toHaveBeenCalledOnce();
    });
});
