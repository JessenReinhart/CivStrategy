import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installTextEntryKeyboardGuard } from './textEntryKeyboardGuard';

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

describe('installTextEntryKeyboardGuard', () => {
    beforeEach(() => {
        vi.stubGlobal('HTMLElement', FakeHTMLElement);
        vi.stubGlobal('HTMLInputElement', FakeHTMLInputElement);
        vi.stubGlobal('HTMLTextAreaElement', FakeHTMLTextAreaElement);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('stops keydown bubbling for text fields only and removes its listener on cleanup', () => {
        const handlers = new Map<string, (event: KeyboardEvent) => void>();
        const doc = {
            addEventListener: vi.fn((name: string, handler: (event: KeyboardEvent) => void) => {
                handlers.set(name, handler);
            }),
            removeEventListener: vi.fn(),
        };
        const cleanup = installTextEntryKeyboardGuard(doc as unknown as Document);
        const keyDown = handlers.get('keydown');
        expect(keyDown).toBeTypeOf('function');

        const typingEvent = { target: new FakeHTMLInputElement(), stopPropagation: vi.fn() };
        keyDown?.(typingEvent as unknown as KeyboardEvent);
        expect(typingEvent.stopPropagation).toHaveBeenCalledOnce();

        const textareaEvent = { target: new FakeHTMLTextAreaElement(), stopPropagation: vi.fn() };
        keyDown?.(textareaEvent as unknown as KeyboardEvent);
        expect(textareaEvent.stopPropagation).toHaveBeenCalledOnce();

        const sliderEvent = { target: Object.assign(new FakeHTMLInputElement(), { type: 'range' }), stopPropagation: vi.fn() };
        keyDown?.(sliderEvent as unknown as KeyboardEvent);
        expect(sliderEvent.stopPropagation).not.toHaveBeenCalled();

        const gameEvent = { target: new FakeHTMLElement(), stopPropagation: vi.fn() };
        keyDown?.(gameEvent as unknown as KeyboardEvent);
        expect(gameEvent.stopPropagation).not.toHaveBeenCalled();

        cleanup();
        expect(doc.removeEventListener).toHaveBeenCalledWith('keydown', keyDown);
    });

    it('is a no-op when no document is available', () => {
        vi.unstubAllGlobals();
        const cleanup = installTextEntryKeyboardGuard();
        expect(cleanup).toBeTypeOf('function');
        expect(() => cleanup()).not.toThrow();
    });
});
