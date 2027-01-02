import { resolveSteppedGameSpeed } from '../game/runtime/gameSpeedStepping';
import { isTextEntryLike } from '../game/utils/textEntry';

export type GameSpeedDirection = 1 | -1;

/**
 * Next speed on the shared game-speed ladder, or `current` when the ladder
 * ends there. The HUD `+`/`-` buttons and the keyboard shortcuts both use this
 * so every path walks the same rungs (including 0.75x, 1.5x and 2.5x).
 */
export function stepGameSpeed(current: number, direction: GameSpeedDirection): number {
    const next = resolveSteppedGameSpeed(current, direction);
    return next === null ? current : next;
}

export type GameUiKeyAction = 'speed-up' | 'speed-down' | 'save' | 'close-overlay' | null;

export interface GameUiOverlayState {
    menuOpen: boolean;
    researchOpen: boolean;
    taxOpen: boolean;
    buildDockOpen: boolean;
    controlsSheetOpen?: boolean;
}

export interface GameUiKeyEventLike {
    key: string;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
    defaultPrevented?: boolean;
    repeat?: boolean;
    target?: unknown;
}

/**
 * True only for text-entry fields. HUD sliders, checkboxes and buttons are
 * controls, not text entry: speed and save hotkeys must keep working while one
 * of them still holds focus after a drag.
 */
export function isEditableTarget(target: unknown): boolean {
    return isTextEntryLike(target);
}

export function hasOpenHudOverlay(overlays: GameUiOverlayState): boolean {
    return overlays.menuOpen || overlays.researchOpen || overlays.taxOpen || overlays.buildDockOpen;
}

/**
 * Ladder direction of a speed hotkey (`=`/`+` up, `-`/`_` down), or `0` when the
 * key is not a speed key. Held-key auto-repeat returns `0` so holding the key
 * steps the ladder once instead of racing to either end.
 */
export function resolveSpeedHotkeyDirection(
    event: Pick<GameUiKeyEventLike, 'key' | 'repeat'>,
): GameSpeedDirection | 0 {
    if (event.repeat) return 0;
    if (event.key === '=' || event.key === '+') return 1;
    if (event.key === '-' || event.key === '_') return -1;
    return 0;
}

/**
 * Resolves one HUD keydown event:
 * - speed keys step the shared ladder only when unmodified and not inside an editable field;
 * - Ctrl/Cmd+S saves (case-insensitive, so Caps Lock works) and never hijacks Ctrl+Shift+S;
 * - Escape closes the first open HUD overlay, or returns null so downstream handlers keep working;
 * - held-key auto-repeat events (`repeat`) are ignored, so one physical press is one action;
 * - events already handled (`defaultPrevented`) or typed behind the F4 controls sheet are ignored.
 */
export function resolveGameUiKeyAction(
    event: GameUiKeyEventLike,
    overlays: GameUiOverlayState,
): GameUiKeyAction {
    if (event.defaultPrevented || overlays.controlsSheetOpen || event.repeat) return null;

    const modified = Boolean(event.ctrlKey || event.metaKey || event.altKey);

    if (event.key === 'Escape') {
        if (modified) return null;
        return hasOpenHudOverlay(overlays) ? 'close-overlay' : null;
    }

    if (isEditableTarget(event.target)) return null;

    if (
        (event.ctrlKey || event.metaKey)
        && !event.altKey
        && !event.shiftKey
        && event.key.toLowerCase() === 's'
    ) {
        return 'save';
    }

    if (modified) return null;
    if (event.key === '=' || event.key === '+') return 'speed-up';
    if (event.key === '-' || event.key === '_') return 'speed-down';
    return null;
}
