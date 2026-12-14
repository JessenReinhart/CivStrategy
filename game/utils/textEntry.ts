/**
 * True when a keyboard event target, or the document's active element, is a
 * text field that must receive raw typing. Range sliders and checkboxes are
 * controls, not text entry, so gameplay hotkeys still work when they have focus.
 */
const NON_TEXT_INPUT_TYPES = new Set([
    'button',
    'checkbox',
    'color',
    'file',
    'hidden',
    'image',
    'radio',
    'range',
    'reset',
    'submit',
]);

export function isTextEntryTarget(target: EventTarget | null | undefined): boolean {
    if (!target || typeof HTMLElement === 'undefined') return false;
    if (!(target instanceof HTMLElement)) return false;
    if (typeof HTMLInputElement !== 'undefined' && target instanceof HTMLInputElement) {
        return !NON_TEXT_INPUT_TYPES.has(target.type);
    }
    if (typeof HTMLTextAreaElement !== 'undefined' && target instanceof HTMLTextAreaElement) {
        return true;
    }
    return target.isContentEditable === true;
}
