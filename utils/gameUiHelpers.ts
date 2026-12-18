import { resolveSteppedGameSpeed } from '../game/runtime/gameSpeedStepping';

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
    target?: unknown;
}

function isEditableTarget(target: unknown): boolean {
    if (!target || typeof target !== 'object') return false;
    const element = target as { tagName?: string; isContentEditable?: boolean };
    return element.tagName === 'INPUT'
        || element.tagName === 'TEXTAREA'
        || element.isContentEditable === true;
}

export function hasOpenHudOverlay(overlays: GameUiOverlayState): boolean {
    return overlays.menuOpen || overlays.researchOpen || overlays.taxOpen || overlays.buildDockOpen;
}

/**
 * Resolves one HUD keydown event:
 * - speed keys step the shared ladder only when unmodified and not inside an editable field;
 * - Ctrl/Cmd+S saves (case-insensitive, so Caps Lock works) and never hijacks Ctrl+Shift+S;
 * - Escape closes the first open HUD overlay, or returns null so downstream handlers keep working;
 * - events already handled (`defaultPrevented`) or typed behind the F4 controls sheet are ignored.
 */
export function resolveGameUiKeyAction(
    event: GameUiKeyEventLike,
    overlays: GameUiOverlayState,
): GameUiKeyAction {
    if (event.defaultPrevented || overlays.controlsSheetOpen) return null;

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
