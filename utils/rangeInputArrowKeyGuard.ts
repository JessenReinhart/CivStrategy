/**
 * Range sliders in the HUD (Audio volume, Tax Rate) use the four arrow keys to
 * step their value. The match camera also pans while those keys are down,
 * because Phaser reads keyboard state from `window` and cannot tell that a HUD
 * slider has focus. One arrow press on a focused slider therefore changed the
 * value and moved the camera at the same time.
 *
 * Stopping `keydown` as it bubbles out of a focused range input keeps the
 * browser's native slider step (the default action still runs) while Phaser
 * never marks the key as down. Other keys (WASD, B, V, N, 2, Space, ...) still
 * reach the game, because a slider does not use them.
 */

const RANGE_ARROW_KEYS: ReadonlySet<string> = new Set([
    'ArrowLeft',
    'ArrowRight',
    'ArrowUp',
    'ArrowDown',
]);

export interface RangeArrowKeyEventLike {
    key?: string;
    target?: unknown;
}

type KeyboardEventTarget = Pick<Document, 'addEventListener' | 'removeEventListener'>;

/** True when the event target is an `<input type="range">` control. */
export function isRangeInputTarget(target: unknown): boolean {
    if (!target || typeof target !== 'object') return false;
    const element = target as { tagName?: unknown; type?: unknown };
    return element.tagName === 'INPUT' && element.type === 'range';
}

/** True when one keydown would both step a focused slider and pan the camera. */
export function shouldBlockRangeSliderArrowKey(
    event: RangeArrowKeyEventLike | null | undefined,
): boolean {
    if (!event || typeof event.key !== 'string') return false;
    return RANGE_ARROW_KEYS.has(event.key) && isRangeInputTarget(event.target);
}

export function installRangeInputArrowKeyGuard(
    doc: KeyboardEventTarget | undefined = typeof document === 'undefined' ? undefined : document,
): () => void {
    if (!doc) return () => undefined;

    const handleKeyDown = (event: KeyboardEvent) => {
        if (shouldBlockRangeSliderArrowKey(event)) {
            event.stopPropagation();
        }
    };

    doc.addEventListener('keydown', handleKeyDown);
    return () => doc.removeEventListener('keydown', handleKeyDown);
}
