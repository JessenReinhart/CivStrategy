/**
 * Space is the match pause hotkey, and it is also the browser's "activate the
 * focused control" key. A player who clicks a HUD button and then presses Space
 * to pause would toggle pause and re-trigger that button (a speed step, Town
 * Bell, idle-villager select, a build card, ...).
 *
 * While a match is live, Space on a focused control is handled here: the native
 * activation is cancelled and the pause toggle runs instead. Phaser ignores
 * keydown events that were defaultPrevented, so the match does not toggle twice.
 * Modal dialogs (the F4 controls sheet) own their keys and are left alone, and
 * text fields never reach here because the text-entry guard stops them at the
 * document.
 */

const SPACE_ACTIVATED_CONTROL_SELECTOR = [
    'button',
    'a[href]',
    'summary',
    '[role="button"]',
    '[role="switch"]',
    'input[type="button"]',
    'input[type="checkbox"]',
    'input[type="radio"]',
    'input[type="reset"]',
    'input[type="submit"]',
].join(', ');

const MODAL_SELECTOR = '[aria-modal="true"]';

export interface PauseSpaceKeyEvent {
    key: string;
    repeat?: boolean;
    altKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    target?: unknown;
}

export interface PauseSpaceKeyContext {
    active: boolean;
    modalOpen: boolean;
}

export interface PauseSpaceKeyTarget {
    addEventListener(type: 'keydown' | 'keyup', listener: EventListener, options: boolean): void;
    removeEventListener(type: 'keydown' | 'keyup', listener: EventListener, options: boolean): void;
}

interface ClosestTarget {
    closest(selector: string): unknown;
}

/** True when the event target sits on a control that Space would activate natively. */
export function isSpaceActivatedControl(target: unknown): boolean {
    if (!target || typeof target !== 'object') return false;
    const closest = (target as ClosestTarget).closest;
    if (typeof closest !== 'function') return false;
    return Boolean(closest.call(target, SPACE_ACTIVATED_CONTROL_SELECTOR));
}

/** True when a key event is Space and the live match must own it instead of the focused control. */
export function shouldOwnPauseSpace(event: PauseSpaceKeyEvent, context: PauseSpaceKeyContext): boolean {
    if (!context.active || context.modalOpen) return false;
    if (event.key !== ' ' && event.key !== 'Spacebar') return false;
    if (event.altKey || event.ctrlKey || event.metaKey) return false;
    return isSpaceActivatedControl(event.target);
}

function defaultTarget(): PauseSpaceKeyTarget | undefined {
    return typeof window === 'undefined' ? undefined : (window as unknown as PauseSpaceKeyTarget);
}

export function installPauseSpaceKeyGuard(options: {
    onToggle: () => void;
    getActive?: () => boolean;
    isModalOpen?: () => boolean;
    target?: PauseSpaceKeyTarget;
}): () => void {
    const target = options.target ?? defaultTarget();
    if (!target) return () => undefined;
    const getActive = options.getActive ?? (() => true);
    const isModalOpen = options.isModalOpen ?? (() =>
        typeof document !== 'undefined' && document.querySelector?.(MODAL_SELECTOR) != null);

    const ownsEvent = (event: KeyboardEvent): boolean =>
        shouldOwnPauseSpace(event, { active: getActive(), modalOpen: isModalOpen() });

    const handleKeyDown: EventListener = (event) => {
        const keyEvent = event as unknown as KeyboardEvent;
        if (!ownsEvent(keyEvent)) return;
        // Held Space repeats belong to Phaser, same as everywhere else; only the
        // first press must not click the focused control.
        if (keyEvent.repeat) return;
        keyEvent.preventDefault?.();
        options.onToggle();
    };

    const handleKeyUp: EventListener = (event) => {
        const keyEvent = event as unknown as KeyboardEvent;
        if (!ownsEvent(keyEvent)) return;
        // Cancel any leftover native activation so a control never fires too.
        keyEvent.preventDefault?.();
    };

    target.addEventListener('keydown', handleKeyDown, true);
    target.addEventListener('keyup', handleKeyUp, true);
    return () => {
        target.removeEventListener('keydown', handleKeyDown, true);
        target.removeEventListener('keyup', handleKeyUp, true);
    };
}
