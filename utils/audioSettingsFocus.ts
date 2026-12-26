/**
 * Focus helpers for the HUD Audio settings popover.
 *
 * The popover is a small `role="dialog"` over a live match. Opening it used to
 * leave focus on the speaker chip, so a keyboard or screen reader player had to
 * tab backwards into the panel. Closing it returned focus to the page body, so
 * the next Tab restarted from the top of the HUD. These helpers pick the first
 * control to focus when the panel opens and decide whether focus should go back
 * to the speaker chip when the panel closes.
 */

export interface AudioFocusControlLike {
    focus?(options?: { preventScroll?: boolean }): void;
    disabled?: boolean;
    tabIndex?: number;
}

export interface AudioPopoverPanelLike {
    querySelectorAll(selector: string): ArrayLike<unknown>;
    contains(node: unknown): boolean;
    focus?(options?: { preventScroll?: boolean }): void;
}

export const AUDIO_POPOVER_CONTROL_SELECTOR =
    'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function isFocusableControl(control: unknown): control is AudioFocusControlLike {
    if (!control || typeof control !== 'object') return false;
    const candidate = control as AudioFocusControlLike;
    if (typeof candidate.focus !== 'function') return false;
    if (candidate.disabled === true) return false;
    if (typeof candidate.tabIndex === 'number' && candidate.tabIndex < 0) return false;
    return true;
}

/**
 * Returns the first keyboard-focusable control inside the popover (the Close
 * button), or the panel itself as a fallback. Null when neither can take focus.
 */
export function resolveAudioPopoverInitialFocus(
    panel: AudioPopoverPanelLike | null | undefined,
): AudioFocusControlLike | null {
    if (!panel) return null;
    const controls = panel.querySelectorAll(AUDIO_POPOVER_CONTROL_SELECTOR);
    for (let index = 0; index < controls.length; index += 1) {
        const control = controls[index];
        if (isFocusableControl(control)) return control;
    }
    if (typeof panel.focus === 'function') return panel;
    return null;
}

/**
 * True when closing the popover should return focus to the speaker chip: the
 * focused element is inside the popover, or focus already fell to the page
 * body. False when focus is on another control outside the popover.
 */
export function shouldRestoreAudioPopoverFocus(
    activeElement: unknown,
    panel: AudioPopoverPanelLike | null | undefined,
    body?: unknown,
): boolean {
    if (!panel) return false;
    if (!activeElement || activeElement === body) return true;
    return panel.contains(activeElement);
}
