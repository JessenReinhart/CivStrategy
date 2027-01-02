/**
 * Keyboard guard for the victory/defeat result screen.
 *
 * The result overlay covers the HUD, but the finished match stays mounted and
 * keeps its window-level listeners. Without this guard the match still reacts
 * to hotkeys behind the result screen: V/N open the Workforce/Realm drawers on
 * top of the result banner, B toggles the build dock, Space toggles pause, and
 * every unit, selection and camera hotkey reaches the scene.
 *
 * While the match result is on screen, capture-phase keydowns are resolved here:
 * - browser shortcuts (Alt/Ctrl/Meta), already handled events and Tab focus
 *   traversal pass through;
 * - F4 opens or closes the controls sheet as before (the sheet owns its keys
 *   while it is open, and this guard steps aside for any modal dialog);
 * - Escape dismisses the match report card when it is visible;
 * - Enter/Space on the result screen's own buttons ("Back to Menu", "Dismiss
 *   match report") still activates that button;
 * - every other key is consumed so the finished match never reacts.
 */

const RESULT_CONTROL_SELECTOR = [
    'button',
    'a[href]',
    '[role="button"]',
    'input[type="button"]',
    'input[type="submit"]',
].join(', ');

/** Accessible label of the match report card's dismiss button. */
export const RESULT_REPORT_DISMISS_LABEL = 'Dismiss match report';

/** Visible label of the result screen's main button in the game HUD. */
export const RESULT_BACK_TO_MENU_LABEL = 'Back to Menu';

const MODAL_SELECTOR = '[aria-modal="true"]';

export type ResultScreenKeyDecision = 'pass' | 'dismiss-report' | 'activate' | 'block';

export interface ResultScreenKeyEvent {
    key: string;
    altKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    defaultPrevented?: boolean;
    target?: unknown;
}

export interface ResultScreenKeyContext {
    /** True while the match report card is still on screen. */
    reportVisible: boolean;
    /** True while a modal dialog (for example the F4 controls sheet) is open. */
    modalOpen: boolean;
}

interface ResultControlElement {
    closest?(selector: string): unknown;
    getAttribute?(name: string): string | null;
    textContent?: string | null;
    click?(): void;
}

/**
 * Returns the result screen button the event target belongs to, or null.
 * Only the result screen's own actions qualify, so a HUD button that still has
 * focus from the match cannot be re-triggered behind the result overlay.
 */
export function findResultScreenControl(target: unknown): ResultControlElement | null {
    if (!target || typeof target !== 'object') return null;
    const closest = (target as ResultControlElement).closest;
    if (typeof closest !== 'function') return null;
    const control = closest.call(target, RESULT_CONTROL_SELECTOR) as ResultControlElement | null;
    if (!control || typeof control !== 'object') return null;
    const label = (control.getAttribute?.('aria-label') ?? '').trim();
    if (label === RESULT_REPORT_DISMISS_LABEL) return control;
    const text = (control.textContent ?? '').trim();
    return text === RESULT_BACK_TO_MENU_LABEL ? control : null;
}

/** True when the event target belongs to one of the result screen's own buttons. */
export function isResultScreenControl(target: unknown): boolean {
    return findResultScreenControl(target) !== null;
}

/** Decides how the result screen handles one keydown. */
export function resolveResultScreenKey(
    event: ResultScreenKeyEvent,
    context: ResultScreenKeyContext,
): ResultScreenKeyDecision {
    if (event.defaultPrevented) return 'pass';
    if (event.altKey || event.ctrlKey || event.metaKey) return 'pass';
    if (context.modalOpen) return 'pass';
    if (event.key === 'Tab') return 'pass';
    if (event.key === 'F4') return 'pass';
    if (event.key === 'Escape') {
        return context.reportVisible ? 'dismiss-report' : 'block';
    }
    if ((event.key === 'Enter' || event.key === ' ') && isResultScreenControl(event.target)) {
        return 'activate';
    }
    return 'block';
}

export interface ResultScreenKeyTarget {
    addEventListener(type: 'keydown', listener: EventListener, options: boolean): void;
    removeEventListener(type: 'keydown', listener: EventListener, options: boolean): void;
}

function defaultTarget(): ResultScreenKeyTarget | undefined {
    return typeof window === 'undefined' ? undefined : (window as unknown as ResultScreenKeyTarget);
}

export function installResultScreenKeyboardGuard(options: {
    isReportVisible: () => boolean;
    onDismissReport: () => void;
    isModalOpen?: () => boolean;
    target?: ResultScreenKeyTarget;
}): () => void {
    const target = options.target ?? defaultTarget();
    if (!target) return () => undefined;
    const isModalOpen = options.isModalOpen ?? (() =>
        typeof document !== 'undefined' && document.querySelector?.(MODAL_SELECTOR) != null);

    const handleKeyDown: EventListener = (rawEvent) => {
        const event = rawEvent as unknown as KeyboardEvent;
        const decision = resolveResultScreenKey(event, {
            reportVisible: options.isReportVisible(),
            modalOpen: isModalOpen(),
        });
        if (decision === 'pass') return;
        event.preventDefault?.();
        event.stopImmediatePropagation?.();
        event.stopPropagation?.();
        if (decision === 'dismiss-report') {
            options.onDismissReport();
        } else if (decision === 'activate') {
            // The keydown never reaches the button, so trigger its click here.
            findResultScreenControl(event.target)?.click?.();
        }
    };

    target.addEventListener('keydown', handleKeyDown, true);
    return () => target.removeEventListener('keydown', handleKeyDown, true);
}
