import { describe, expect, it, vi } from 'vitest';
import {
    AUDIO_POPOVER_CONTROL_SELECTOR,
    resolveAudioPopoverInitialFocus,
    shouldRestoreAudioPopoverFocus,
    type AudioPopoverPanelLike,
} from './audioSettingsFocus';

function makeControl(extra: Record<string, unknown> = {}) {
    return { focus: vi.fn(), tabIndex: 0, ...extra };
}

function makePanel(controls: unknown[], containsResult = false) {
    const panel: AudioPopoverPanelLike & { focus: ReturnType<typeof vi.fn>; contains: ReturnType<typeof vi.fn> } = {
        querySelectorAll: vi.fn((selector: string) => (selector === AUDIO_POPOVER_CONTROL_SELECTOR ? controls : [])),
        contains: vi.fn(() => containsResult),
        focus: vi.fn(),
    };
    return panel;
}

describe('audioSettingsFocus helpers', () => {
    it('focuses the first enabled control inside the popover (the Close button)', () => {
        const close = makeControl();
        const mute = makeControl();
        const panel = makePanel([{ disabled: true }, { focus: undefined }, close, mute]);

        expect(resolveAudioPopoverInitialFocus(panel)).toBe(close);
    });

    it('skips controls removed from the tab order', () => {
        const removed = makeControl({ tabIndex: -1 });
        const mute = makeControl();
        const panel = makePanel([removed, mute]);

        expect(resolveAudioPopoverInitialFocus(panel)).toBe(mute);
    });

    it('falls back to the panel itself when it has no focusable controls', () => {
        const panel = makePanel([]);

        expect(resolveAudioPopoverInitialFocus(panel)).toBe(panel);
    });

    it('returns null without a panel or a focusable fallback', () => {
        expect(resolveAudioPopoverInitialFocus(null)).toBeNull();
        const panel = makePanel([]);
        delete (panel as { focus?: unknown }).focus;
        expect(resolveAudioPopoverInitialFocus(panel)).toBeNull();
    });

    it('restores focus when focus sits inside the popover or has fallen to the body', () => {
        const inside = { id: 'inside' };
        const outside = { id: 'outside' };
        const body = { id: 'body' };
        const panel = makePanel([]);
        panel.contains.mockImplementation((node: unknown) => node === inside);

        expect(shouldRestoreAudioPopoverFocus(inside, panel, body)).toBe(true);
        expect(shouldRestoreAudioPopoverFocus(body, panel, body)).toBe(true);
        expect(shouldRestoreAudioPopoverFocus(null, panel, body)).toBe(true);
        expect(shouldRestoreAudioPopoverFocus(outside, panel, body)).toBe(false);
        expect(shouldRestoreAudioPopoverFocus(inside, null, body)).toBe(false);
    });

    it('checks containment against the panel', () => {
        const inside = { id: 'inside' };
        const panel = makePanel([], true);

        shouldRestoreAudioPopoverFocus(inside, panel);
        expect(panel.contains).toHaveBeenCalledWith(inside);
    });
});
