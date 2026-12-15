import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isTextEntryTarget } from './textEntry';

class FakeHTMLElement {
    isContentEditable = false;
    addEventListener() {}
    removeEventListener() {}
    dispatchEvent() { return false; }
}

class FakeHTMLInputElement extends FakeHTMLElement {
    type = 'text';
}

class FakeHTMLTextAreaElement extends FakeHTMLElement {}

function makeInput(type: string): FakeHTMLInputElement {
    const input = new FakeHTMLInputElement();
    input.type = type;
    return input;
}

describe('isTextEntryTarget', () => {
    beforeEach(() => {
        vi.stubGlobal('HTMLElement', FakeHTMLElement);
        vi.stubGlobal('HTMLInputElement', FakeHTMLInputElement);
        vi.stubGlobal('HTMLTextAreaElement', FakeHTMLTextAreaElement);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('treats text inputs, textareas and contenteditable elements as text entry', () => {
        expect(isTextEntryTarget(makeInput('text'))).toBe(true);
        expect(isTextEntryTarget(makeInput(''))).toBe(true);
        expect(isTextEntryTarget(makeInput('search'))).toBe(true);
        expect(isTextEntryTarget(new FakeHTMLTextAreaElement())).toBe(true);
        const editable = new FakeHTMLElement();
        editable.isContentEditable = true;
        expect(isTextEntryTarget(editable)).toBe(true);
    });

    it('does not treat sliders, checkboxes or plain elements as text entry', () => {
        expect(isTextEntryTarget(makeInput('range'))).toBe(false);
        expect(isTextEntryTarget(makeInput('checkbox'))).toBe(false);
        expect(isTextEntryTarget(makeInput('radio'))).toBe(false);
        expect(isTextEntryTarget(new FakeHTMLElement())).toBe(false);
        expect(isTextEntryTarget(null)).toBe(false);
        expect(isTextEntryTarget(undefined)).toBe(false);
        expect(isTextEntryTarget({} as EventTarget)).toBe(false);
    });

    it('returns false when no DOM is available', () => {
        vi.unstubAllGlobals();
        expect(isTextEntryTarget(makeInput('text'))).toBe(false);
    });
});
