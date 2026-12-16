import { describe, expect, it } from 'vitest';
import {
  shouldCloseAudioPopoverOnKeyDown,
  shouldCloseAudioPopoverOnPointerDown,
} from './audioSettingsPopover';

describe('audioSettingsPopover helpers (#791)', () => {
  it('closes on unmodified Escape only when open and not already prevented', () => {
    expect(shouldCloseAudioPopoverOnKeyDown({ key: 'Escape' }, true)).toBe(true);
    expect(shouldCloseAudioPopoverOnKeyDown({ key: 'Escape' }, false)).toBe(false);
    expect(shouldCloseAudioPopoverOnKeyDown({ key: 'Escape', defaultPrevented: true }, true)).toBe(false);
    expect(shouldCloseAudioPopoverOnKeyDown({ key: 'Escape', altKey: true }, true)).toBe(false);
    expect(shouldCloseAudioPopoverOnKeyDown({ key: 'Escape', ctrlKey: true }, true)).toBe(false);
    expect(shouldCloseAudioPopoverOnKeyDown({ key: 'Escape', metaKey: true }, true)).toBe(false);
    expect(shouldCloseAudioPopoverOnKeyDown({ key: 'Enter' }, true)).toBe(false);
  });

  it('closes on pointerdown outside the container only while open', () => {
    const insideTarget = {} as EventTarget;
    const outsideTarget = {} as EventTarget;
    const container = {
      contains: (node: Node | null) => node === (insideTarget as unknown as Node),
    };

    expect(shouldCloseAudioPopoverOnPointerDown(container, outsideTarget, true)).toBe(true);
    expect(shouldCloseAudioPopoverOnPointerDown(container, insideTarget, true)).toBe(false);
    expect(shouldCloseAudioPopoverOnPointerDown(container, outsideTarget, false)).toBe(false);
    expect(shouldCloseAudioPopoverOnPointerDown(null, outsideTarget, true)).toBe(false);
    expect(shouldCloseAudioPopoverOnPointerDown(container, null, true)).toBe(false);
  });
});
