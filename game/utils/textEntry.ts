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

/**
 * DOM-independent version of `isTextEntryTarget` for HUD hotkey guards that run
 * outside a browser or receive plain target-like objects. Non-text inputs such
 * as range sliders, checkboxes and buttons are controls, so HUD shortcuts keep
 * working while one of them holds keyboard focus.
 */
export function isTextEntryLike(target: unknown): boolean {
    if (!target || typeof target !== 'object') return false;
    const element = target as { tagName?: unknown; type?: unknown; isContentEditable?: unknown };
    if (element.isContentEditable === true) return true;
    const tag = typeof element.tagName === 'string' ? element.tagName.toUpperCase() : '';
    if (tag === 'TEXTAREA') return true;
    if (tag !== 'INPUT') return false;
    if (typeof element.type !== 'string' || element.type.trim() === '') return true;
    return !NON_TEXT_INPUT_TYPES.has(element.type.trim().toLowerCase());
}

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
