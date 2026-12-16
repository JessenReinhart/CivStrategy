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
 */

export type ControlsSheetKeyDecision = 'close' | 'pass' | 'block' | 'activate';

export interface ControlsSheetKeyEvent {
    key: string;
    target?: unknown;
    altKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
}

export interface DialogLike {
    contains(node: unknown): boolean;
}

interface ClosestTarget {
    closest(selector: string): unknown;
}

const DIALOG_CONTROL_SELECTOR = 'button, a[href], [role="button"]';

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

export function installControlsSheetKeyboardGuard(options: {
    getDialog: () => DialogLike | null;
    onClose: () => void;
    target?: ControlsSheetKeyTarget;
}): () => void {
    const target = options.target ?? (typeof window === 'undefined' ? undefined : window);
    if (!target) return () => undefined;

    const handleKeyDown: EventListener = (event) => {
        const keyEvent = event as KeyboardEvent;
        const dialog = options.getDialog();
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
    return () => target.removeEventListener('keydown', handleKeyDown, true);
}
