import { findBuildDockButtons, isOpenBuildDockButton, type BuildDockRoot } from './buildMenuHotkey';
import { isEditableTarget, resolveGameUiKeyAction, stepGameSpeed, type GameUiOverlayState } from './gameUiHelpers';

interface ClickableButton {
    textContent?: string | null;
    className?: string;
    parentElement?: { querySelectorAll?(selector: string): ArrayLike<ClickableButton> } | null;
    click?(): void;
}

interface ClickEventLike {
    key?: string;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
    defaultPrevented?: boolean;
    target?: unknown;
    preventDefault?(): void;
    stopPropagation?(): void;
}

interface KeyboardEventLike extends ClickEventLike {
    key: string;
    repeat?: boolean;
}

export interface HudBridgeWindow {
    addEventListener(type: string, listener: EventListener, capture?: boolean): void;
    removeEventListener(type: string, listener: EventListener, capture?: boolean): void;
    dispatchEvent(event: Event): boolean;
}

export interface HudBridgeDocument {
    querySelector(selector: string): unknown;
    querySelectorAll(selector: string): ArrayLike<unknown>;
}

export interface HudKeyboardBridgeOptions {
    getGameSpeed: () => number | null;
    applyGameSpeed: (speed: number) => void;
    onCloseBuildDock?: () => void;
    window?: HudBridgeWindow;
    document?: HudBridgeDocument;
}

const SPEED_BUTTON_SELECTOR = 'button[title="Increase speed (+)"], button[title="Decrease speed (-)"]';
const TAX_SLIDER_SELECTOR = 'input[type="range"][max="5"][step="1"]';
const CONTROLS_SHEET_SELECTOR = '[data-testid="controls-help"]';
const AUDIO_SETTINGS_PANEL_SELECTOR = '[data-testid="audio-settings-panel"]';
const AUDIO_SETTINGS_CLOSE_SELECTOR = 'button[aria-label="Close audio settings"]';

function buttonsIn(doc: HudBridgeDocument): ClickableButton[] {
    return Array.from(doc.querySelectorAll('button')) as ClickableButton[];
}

function findButtonByText(doc: HudBridgeDocument, pattern: RegExp): ClickableButton | null {
    return buttonsIn(doc).find((button) => pattern.test((button.textContent ?? '').trim())) ?? null;
}

function isContentEditableTarget(target: unknown): boolean {
    return Boolean(target && typeof target === 'object' && (target as { isContentEditable?: boolean }).isContentEditable);
}

function isSaveCombo(event: ClickEventLike): boolean {
    return Boolean((event.ctrlKey || event.metaKey) && event.key?.toLowerCase() === 's');
}

function isSpeedKey(key: string): boolean {
    return key === '=' || key === '+' || key === '-' || key === '_';
}

/** Reads the open HUD overlays from the DOM the HUD already renders. */
export function readHudOverlays(doc: HudBridgeDocument): GameUiOverlayState {
    const dockButtons = findBuildDockButtons(doc as unknown as BuildDockRoot);
    return {
        menuOpen: findButtonByText(doc, /save game/i) !== null,
        researchOpen: findButtonByText(doc, /^tree$/i) !== null,
        taxOpen: doc.querySelector(TAX_SLIDER_SELECTOR) !== null,
        buildDockOpen: dockButtons.some(isOpenBuildDockButton),
        controlsSheetOpen: doc.querySelector(CONTROLS_SHEET_SELECTOR) !== null,
    };
}

function clickElement(element: unknown): boolean {
    const click = (element as { click?: () => void } | null | undefined)?.click;
    if (typeof click !== 'function') return false;
    click.call(element);
    return true;
}

function closeAudioSettings(doc: HudBridgeDocument): boolean {
    return clickElement(doc.querySelector(AUDIO_SETTINGS_CLOSE_SELECTOR));
}

function closeMenu(doc: HudBridgeDocument): boolean {
    return clickElement(doc.querySelector('button[aria-label="menu"]'));
}

function closeResearch(doc: HudBridgeDocument): boolean {
    const treeButton = findButtonByText(doc, /^tree$/i);
    const headerButtons = treeButton?.parentElement?.querySelectorAll
        ? Array.from(treeButton.parentElement.querySelectorAll('button'))
        : [];
    const closeButton = headerButtons.length >= 2 ? headerButtons[headerButtons.length - 1] : null;
    return clickElement(closeButton);
}

function closeTax(doc: HudBridgeDocument): boolean {
    return clickElement(doc.querySelector('button[title="Taxation"]'));
}

function closeBuildDock(doc: HudBridgeDocument): boolean {
    const dockButtons = findBuildDockButtons(doc as unknown as BuildDockRoot);
    const openButton = dockButtons.find(isOpenBuildDockButton);
    return openButton ? (openButton.click(), true) : false;
}

function resolveSpeedButton(target: unknown): 1 | -1 | null {
    const element = target as { closest?: (selector: string) => { getAttribute?: (name: string) => string | null } | null } | null;
    const button = element?.closest?.(SPEED_BUTTON_SELECTOR);
    if (!button) return null;
    const title = button.getAttribute?.('title') ?? '';
    if (title === 'Increase speed (+)') return 1;
    if (title === 'Decrease speed (-)') return -1;
    return null;
}

/**
 * Bridges the publishable match shell to the HUD's keyboard and speed controls:
 * Escape closes the first open HUD overlay (audio settings -> menu -> research -> tax -> build dock)
 * and is consumed, or passes through to the match when no overlay is open;
 * Ctrl/Cmd+S saves case-insensitively; HUD `+`/`-` clicks and keyboard steps share
 * one speed ladder; modified keys and contentEditable typing stay with the browser.
 */
export function installHudKeyboardBridge(options: HudKeyboardBridgeOptions): () => void {
    const win = options.window ?? (typeof window === 'undefined' ? null : window as unknown as HudBridgeWindow);
    const doc = options.document ?? (typeof document === 'undefined' ? null : document as unknown as HudBridgeDocument);
    if (!win || !doc) return () => undefined;

    const handleKeyDown: EventListener = (rawEvent) => {
        const event = rawEvent as unknown as KeyboardEventLike;
        const overlays = readHudOverlays(doc);
        const audioSettingsOpen = overlays.controlsSheetOpen !== true
            && doc.querySelector(AUDIO_SETTINGS_PANEL_SELECTOR) !== null;
        if (
            audioSettingsOpen
            && event.key === 'Escape'
            && !event.defaultPrevented
            && !event.repeat
            && !event.ctrlKey
            && !event.metaKey
            && !event.altKey
        ) {
            event.preventDefault?.();
            event.stopPropagation?.();
            closeAudioSettings(doc);
            return;
        }
        const action = resolveGameUiKeyAction(event, overlays);

        if (!action) {
            // A held speed or save key must not step speed or save again. Consume the
            // repeat here so the legacy HUD bubble listener cannot act on it either;
            // editable fields and modified keys (browser zoom) stay untouched.
            if (
                event.repeat
                && !isEditableTarget(event.target)
                && (
                    (!event.ctrlKey && !event.metaKey && !event.altKey && isSpeedKey(event.key))
                    || isSaveCombo(event)
                )
            ) {
                event.preventDefault?.();
                event.stopPropagation?.();
                return;
            }
            // Keep the legacy HUD bubble listener from reacting to contentEditable typing.
            if (isContentEditableTarget(event.target) && (isSpeedKey(event.key) || isSaveCombo(event))) {
                if (isSaveCombo(event)) event.preventDefault?.();
                event.stopPropagation?.();
            }
            return;
        }

        if (action === 'speed-up' || action === 'speed-down') {
            const current = options.getGameSpeed();
            if (typeof current !== 'number') return;
            const next = stepGameSpeed(current, action === 'speed-up' ? 1 : -1);
            event.preventDefault?.();
            event.stopPropagation?.();
            if (next !== current) options.applyGameSpeed(next);
            return;
        }

        event.preventDefault?.();
        event.stopPropagation?.();

        if (action === 'save') {
            win.dispatchEvent(new Event('save-game'));
            return;
        }

        if (overlays.menuOpen) closeMenu(doc);
        else if (overlays.researchOpen) closeResearch(doc);
        else if (overlays.taxOpen) closeTax(doc);
        else if (overlays.buildDockOpen) {
            closeBuildDock(doc);
            options.onCloseBuildDock?.();
        }
    };

    const handleClick: EventListener = (rawEvent) => {
        const event = rawEvent as unknown as ClickEventLike;
        const direction = resolveSpeedButton(event.target);
        if (direction === null) return;
        const current = options.getGameSpeed();
        if (typeof current !== 'number') return;
        const next = stepGameSpeed(current, direction);
        event.preventDefault?.();
        event.stopPropagation?.();
        if (next !== current) options.applyGameSpeed(next);
    };

    win.addEventListener('keydown', handleKeyDown, true);
    win.addEventListener('click', handleClick, true);
    return () => {
        win.removeEventListener('keydown', handleKeyDown, true);
        win.removeEventListener('click', handleClick, true);
    };
}
