/**
 * Keyboard guard for the modal controls sheet (F4).
 *
 * The sheet is a modal dialog over a live match, but Phaser listens for keys on
 * window and the HUD panels listen there too. While the sheet is open, its
 * capture-phase keydown listener consumes every key that is not dialog
 * navigation (Tab), so Space, Delete, WASD/arrows, digits, B/V/N and the other
 * gameplay keys never reach the match behind the sheet. Enter/Space on a
 * button inside the dialog triggers that button (the focused Close button
 * closes the sheet) instead of reaching the game.
 *
 * Escape and F4 close the sheet and are consumed here, so closing it with the
 * keyboard no longer clears the selection, cancels a build preview, or toggles
 * another panel. `keyup` is left alone so a key held before the sheet opened
 * still releases in the game.
 *
 * Focus stays in the sheet while it is open: the first control receives focus
 * when the sheet mounts, Tab and Shift+Tab cycle through the dialog controls
 * without escaping to the HUD behind the modal, and closing the sheet returns
 * focus to the control that had it before the sheet opened.
 */

export type ControlsSheetKeyDecision = 'close' | 'pass' | 'block' | 'activate';

export interface ControlsSheetKeyEvent {
    key: string;
    target?: unknown;
    altKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    shiftKey?: boolean;
}

export interface DialogLike {
    contains(node: unknown): boolean;
}

export interface FocusableControl {
    focus?: () => void;
}

export interface FocusableDialogLike extends DialogLike {
    querySelectorAll?(selector: string): ArrayLike<unknown>;
}

interface ClosestTarget {
    closest(selector: string): unknown;
}

const DIALOG_CONTROL_SELECTOR = 'button, a[href], [role="button"]';

/** Everything a player can reach with Tab inside the dialog, in DOM order. */
export const DIALOG_FOCUSABLE_SELECTOR = [
    'button:not([disabled])',
    'a[href]',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
].join(', ');

/** Returns the button/link the event target belongs to when it sits inside the dialog. */
export function findDialogControlTarget(target: unknown, dialog: DialogLike | null): unknown {
    if (!dialog || !target || typeof target !== 'object') return null;
    const closest = (target as ClosestTarget).closest;
    if (typeof closest !== 'function') return null;
    const control = closest.call(target, DIALOG_CONTROL_SELECTOR);
    return control && dialog.contains(control) ? control : null;
}

/** True when the event target is a control inside the dialog. */
export function isDialogControlTarget(target: unknown, dialog: DialogLike | null): boolean {
    return findDialogControlTarget(target, dialog) !== null;
}

/** Dialog controls reachable with Tab, in DOM order. Empty when the dialog cannot be queried. */
export function getDialogFocusableControls(dialog: FocusableDialogLike | null): FocusableControl[] {
    if (!dialog || typeof dialog.querySelectorAll !== 'function') return [];
    return Array.from(dialog.querySelectorAll(DIALOG_FOCUSABLE_SELECTOR)) as FocusableControl[];
}

/** The control that takes focus when the sheet opens (the first one, i.e. Close). */
export function resolveDialogInitialFocus(dialog: FocusableDialogLike | null): FocusableControl | null {
    return getDialogFocusableControls(dialog)[0] ?? null;
}

/**
 * Resolves where Tab (or Shift+Tab) moves focus while the sheet is open:
 * the next dialog control with wrap-around. When focus is not on a dialog
 * control yet, forward Tab lands on the first control and Shift+Tab on the
 * last. Returns null when the dialog has no reachable controls, so the guard
 * can leave Tab alone.
 */
export function resolveDialogTabTarget(
    dialog: FocusableDialogLike | null,
    activeElement: unknown,
    shiftKey: boolean,
): FocusableControl | null {
    const controls = getDialogFocusableControls(dialog);
    if (controls.length === 0) return null;
    const index = controls.findIndex((control) => control === activeElement);
    if (index === -1) return shiftKey ? controls[controls.length - 1] : controls[0];
    const next = (index + (shiftKey ? -1 : 1) + controls.length) % controls.length;
    return controls[next];
}

/** Decides how an open controls sheet handles one keydown. */
export function resolveControlsSheetKey(
    event: ControlsSheetKeyEvent,
    dialog: DialogLike | null,
): ControlsSheetKeyDecision {
    if (event.key === 'Escape' || event.key === 'F4') return 'close';
    if (event.key === 'Tab') return 'pass';
    if ((event.key === 'Enter' || event.key === ' ') && isDialogControlTarget(event.target, dialog)) return 'activate';
    return 'block';
}

export interface ControlsSheetKeyTarget {
    addEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void;
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions): void;
}

export interface ControlsSheetKeyboardGuardOptions {
    getDialog: () => DialogLike | null;
    onClose: () => void;
    target?: ControlsSheetKeyTarget;
    /** Reads the focused element; defaults to `document.activeElement`. */
    getActiveElement?: () => unknown;
    /** Move focus into the sheet on mount and restore it on cleanup. Defaults to true. */
    manageFocus?: boolean;
}

export function installControlsSheetKeyboardGuard(options: ControlsSheetKeyboardGuardOptions): () => void {
    const target = options.target ?? (typeof window === 'undefined' ? undefined : window);
    if (!target) return () => undefined;

    const readActiveElement = options.getActiveElement
        ?? (() => (typeof document === 'undefined' ? null : document.activeElement));
    const manageFocus = options.manageFocus !== false;
    const previousFocus = manageFocus ? readActiveElement() : null;
    if (manageFocus) {
        resolveDialogInitialFocus(options.getDialog() as FocusableDialogLike | null)?.focus?.();
    }

    const handleKeyDown: EventListener = (event) => {
        const keyEvent = event as KeyboardEvent;
        const dialog = options.getDialog();
        if (keyEvent.key === 'Tab') {
            const next = resolveDialogTabTarget(dialog as FocusableDialogLike | null, readActiveElement(), keyEvent.shiftKey === true);
            if (next) {
                keyEvent.preventDefault?.();
                keyEvent.stopImmediatePropagation?.();
                next.focus?.();
                return;
            }
        }
        const decision = resolveControlsSheetKey(keyEvent, dialog);
        if (decision === 'pass') return;
        keyEvent.preventDefault?.();
        keyEvent.stopImmediatePropagation?.();
        if (decision === 'close') {
            options.onClose();
        } else if (decision === 'activate') {
            // The keydown never reaches the button, so trigger its click here.
            const control = findDialogControlTarget(keyEvent.target, dialog) as { click?: () => void } | null;
            control?.click?.();
        }
    };
    target.addEventListener('keydown', handleKeyDown, true);
    return () => {
        target.removeEventListener('keydown', handleKeyDown, true);
        if (!manageFocus || !previousFocus) return;
        const active = readActiveElement();
        const dialog = options.getDialog() as FocusableDialogLike | null;
        const activeIsInsideDialog = Boolean(active && dialog && typeof dialog.contains === 'function' && dialog.contains(active));
        if (activeIsInsideDialog || active === null || active === undefined) {
            (previousFocus as FocusableControl).focus?.();
        }
    };
}
