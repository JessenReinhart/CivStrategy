import { isTextEntryTarget } from '../game/utils/textEntry';

type KeyboardEventTarget = Pick<Document, 'addEventListener' | 'removeEventListener'>;

/**
 * While a HUD text field has focus, each keystroke belongs to the field.
 * Stopping `keydown` as it bubbles out of the document keeps it from reaching
 * Phaser's window-level keyboard manager, so gameplay hotkeys (Delete, Space,
 * F/X/H/Q/B/F1/F2/2, camera pan keys) never fire, Phaser's key captures do not
 * swallow W/A/S/D, Space or the arrow keys, and the camera does not pan.
 *
 * The field's own React handlers run earlier in the bubble path (the React root
 * sits below the document), so Enter to commit and Escape to cancel keep working.
 * `keyup` is left alone so a key held before focus moved into the field still
 * releases in the game.
 */
export function installTextEntryKeyboardGuard(
    doc: KeyboardEventTarget | undefined = typeof document === 'undefined' ? undefined : document,
): () => void {
    if (!doc) return () => undefined;

    const handleKeyDown = (event: KeyboardEvent) => {
        if (isTextEntryTarget(event.target)) {
            event.stopPropagation();
        }
    };

    doc.addEventListener('keydown', handleKeyDown);
    return () => doc.removeEventListener('keydown', handleKeyDown);
}
