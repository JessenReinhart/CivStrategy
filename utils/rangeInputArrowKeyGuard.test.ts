import { describe, expect, it, vi } from 'vitest';
import {
    installRangeInputArrowKeyGuard,
    isRangeInputTarget,
    shouldBlockRangeSliderArrowKey,
} from './rangeInputArrowKeyGuard';

const rangeInput = { tagName: 'INPUT', type: 'range' };
const textInput = { tagName: 'INPUT', type: 'text' };
const button = { tagName: 'BUTTON' };

describe('rangeInputArrowKeyGuard', () => {
    it('recognises only range inputs', () => {
        expect(isRangeInputTarget(rangeInput)).toBe(true);
        expect(isRangeInputTarget(textInput)).toBe(false);
        expect(isRangeInputTarget(button)).toBe(false);
        expect(isRangeInputTarget(null)).toBe(false);
        expect(isRangeInputTarget(undefined)).toBe(false);
        expect(isRangeInputTarget('range')).toBe(false);
    });

    it('blocks the four arrow keys on a focused slider only', () => {
        for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) {
            expect(shouldBlockRangeSliderArrowKey({ key, target: rangeInput })).toBe(true);
        }
        // Other keys still reach the game from a focused slider.
        expect(shouldBlockRangeSliderArrowKey({ key: 'b', target: rangeInput })).toBe(false);
        expect(shouldBlockRangeSliderArrowKey({ key: 'Space', target: rangeInput })).toBe(false);
        expect(shouldBlockRangeSliderArrowKey({ key: 'Home', target: rangeInput })).toBe(false);
        // Arrow keys with other focus (canvas, button, text field) are untouched.
        expect(shouldBlockRangeSliderArrowKey({ key: 'ArrowLeft', target: button })).toBe(false);
        expect(shouldBlockRangeSliderArrowKey({ key: 'ArrowLeft', target: textInput })).toBe(false);
        expect(shouldBlockRangeSliderArrowKey({ key: 'ArrowLeft', target: null })).toBe(false);
        expect(shouldBlockRangeSliderArrowKey(null)).toBe(false);
    });

    it('stops keydown bubbling for slider arrows and removes its listener on cleanup', () => {
        const handlers = new Map<string, (event: KeyboardEvent) => void>();
        const doc = {
            addEventListener: vi.fn((name: string, handler: (event: KeyboardEvent) => void) => {
                handlers.set(name, handler);
            }),
            removeEventListener: vi.fn(),
        };
        const cleanup = installRangeInputArrowKeyGuard(doc as unknown as Document);
        const keyDown = handlers.get('keydown');
        expect(keyDown).toBeTypeOf('function');

        const sliderArrow = { key: 'ArrowRight', target: rangeInput, stopPropagation: vi.fn() };
        keyDown?.(sliderArrow as unknown as KeyboardEvent);
        expect(sliderArrow.stopPropagation).toHaveBeenCalledOnce();

        const sliderLetter = { key: 'b', target: rangeInput, stopPropagation: vi.fn() };
        keyDown?.(sliderLetter as unknown as KeyboardEvent);
        expect(sliderLetter.stopPropagation).not.toHaveBeenCalled();

        const cameraKey = { key: 'ArrowRight', target: button, stopPropagation: vi.fn() };
        keyDown?.(cameraKey as unknown as KeyboardEvent);
        expect(cameraKey.stopPropagation).not.toHaveBeenCalled();

        cleanup();
        expect(doc.removeEventListener).toHaveBeenCalledWith('keydown', keyDown);
    });

    it('is a no-op when no document is available', () => {
        const cleanup = installRangeInputArrowKeyGuard(undefined);
        expect(cleanup).toBeTypeOf('function');
        expect(() => cleanup()).not.toThrow();
    });
});
