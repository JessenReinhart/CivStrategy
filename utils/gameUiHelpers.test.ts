import { describe, expect, it } from 'vitest';
import {
    hasOpenHudOverlay,
    resolveGameUiKeyAction,
    resolveSpeedHotkeyDirection,
    stepGameSpeed,
    type GameUiOverlayState,
} from './gameUiHelpers';

const closedOverlays: GameUiOverlayState = {
    menuOpen: false,
    researchOpen: false,
    taxOpen: false,
    buildDockOpen: false,
};

describe('stepGameSpeed', () => {
    it('walks the shared ladder in both directions including the half steps', () => {
        expect(stepGameSpeed(0.5, 1)).toBe(0.75);
        expect(stepGameSpeed(0.75, 1)).toBe(1);
        expect(stepGameSpeed(1, 1)).toBe(1.5);
        expect(stepGameSpeed(1.5, 1)).toBe(2);
        expect(stepGameSpeed(2, 1)).toBe(2.5);
        expect(stepGameSpeed(2.5, 1)).toBe(3);
        expect(stepGameSpeed(3, -1)).toBe(2.5);
        expect(stepGameSpeed(1, -1)).toBe(0.75);
        expect(stepGameSpeed(0.75, -1)).toBe(0.5);
    });

    it('keeps the current speed at the ladder ends and for invalid values', () => {
        expect(stepGameSpeed(3, 1)).toBe(3);
        expect(stepGameSpeed(0.5, -1)).toBe(0.5);
        expect(stepGameSpeed(Number.NaN, 1)).toBeNaN();
    });

    it('snaps restored off-ladder save speeds onto the ladder', () => {
        expect(stepGameSpeed(1.2, 1)).toBe(1.5);
        expect(stepGameSpeed(1.2, -1)).toBe(1);
    });
});

describe('hasOpenHudOverlay', () => {
    it('is true when any HUD overlay is open and false when all are closed', () => {
        expect(hasOpenHudOverlay(closedOverlays)).toBe(false);
        expect(hasOpenHudOverlay({ ...closedOverlays, menuOpen: true })).toBe(true);
        expect(hasOpenHudOverlay({ ...closedOverlays, researchOpen: true })).toBe(true);
        expect(hasOpenHudOverlay({ ...closedOverlays, taxOpen: true })).toBe(true);
        expect(hasOpenHudOverlay({ ...closedOverlays, buildDockOpen: true })).toBe(true);
    });
});

describe('resolveGameUiKeyAction', () => {
    it('maps unmodified speed keys to the shared ladder actions', () => {
        expect(resolveGameUiKeyAction({ key: '=' }, closedOverlays)).toBe('speed-up');
        expect(resolveGameUiKeyAction({ key: '+' }, closedOverlays)).toBe('speed-up');
        expect(resolveGameUiKeyAction({ key: '-' }, closedOverlays)).toBe('speed-down');
        expect(resolveGameUiKeyAction({ key: '_' }, closedOverlays)).toBe('speed-down');
        expect(resolveGameUiKeyAction({ key: 'b' }, closedOverlays)).toBeNull();
    });

    it('ignores speed keys with modifiers, defaultPrevented, or editable targets', () => {
        expect(resolveGameUiKeyAction({ key: '=', ctrlKey: true }, closedOverlays)).toBeNull();
        expect(resolveGameUiKeyAction({ key: '-', metaKey: true }, closedOverlays)).toBeNull();
        expect(resolveGameUiKeyAction({ key: '+', altKey: true }, closedOverlays)).toBeNull();
        expect(resolveGameUiKeyAction({ key: '=', defaultPrevented: true }, closedOverlays)).toBeNull();
        expect(resolveGameUiKeyAction({ key: '=', target: { tagName: 'INPUT' } }, closedOverlays)).toBeNull();
        expect(resolveGameUiKeyAction({ key: '-', target: { tagName: 'TEXTAREA' } }, closedOverlays)).toBeNull();
        expect(resolveGameUiKeyAction({ key: '+', target: { isContentEditable: true } }, closedOverlays)).toBeNull();
    });

    it('keeps speed and save hotkeys working while a HUD slider or checkbox holds focus', () => {
        const slider = { tagName: 'INPUT', type: 'range' };
        const checkbox = { tagName: 'INPUT', type: 'checkbox' };
        expect(resolveGameUiKeyAction({ key: '=', target: slider }, closedOverlays)).toBe('speed-up');
        expect(resolveGameUiKeyAction({ key: '-', target: slider }, closedOverlays)).toBe('speed-down');
        expect(resolveGameUiKeyAction({ key: 's', ctrlKey: true, target: slider }, closedOverlays)).toBe('save');
        expect(resolveGameUiKeyAction({ key: '+', target: checkbox }, closedOverlays)).toBe('speed-up');
        expect(resolveGameUiKeyAction({ key: 's', metaKey: true, target: { tagName: 'BUTTON' } }, closedOverlays)).toBe('save');
        expect(resolveGameUiKeyAction({ key: '=', target: { tagName: 'INPUT', type: 'text' } }, closedOverlays)).toBeNull();
    });

    it('maps case-insensitive Ctrl/Cmd+S to save without taking Ctrl+Shift+S', () => {
        expect(resolveGameUiKeyAction({ key: 's', ctrlKey: true }, closedOverlays)).toBe('save');
        expect(resolveGameUiKeyAction({ key: 'S', ctrlKey: true }, closedOverlays)).toBe('save');
        expect(resolveGameUiKeyAction({ key: 's', metaKey: true }, closedOverlays)).toBe('save');
        expect(resolveGameUiKeyAction({ key: 's', ctrlKey: true, shiftKey: true }, closedOverlays)).toBeNull();
        expect(resolveGameUiKeyAction({ key: 's', ctrlKey: true, altKey: true }, closedOverlays)).toBeNull();
        expect(resolveGameUiKeyAction({ key: 's', ctrlKey: true, target: { tagName: 'INPUT' } }, closedOverlays)).toBeNull();
        expect(resolveGameUiKeyAction({ key: 's', ctrlKey: true, defaultPrevented: true }, closedOverlays)).toBeNull();
    });

    it('closes an open HUD overlay on Escape and lets Escape pass when none is open', () => {
        expect(resolveGameUiKeyAction({ key: 'Escape' }, closedOverlays)).toBeNull();
        expect(resolveGameUiKeyAction({ key: 'Escape' }, { ...closedOverlays, menuOpen: true })).toBe('close-overlay');
        expect(resolveGameUiKeyAction({ key: 'Escape' }, { ...closedOverlays, researchOpen: true })).toBe('close-overlay');
        expect(resolveGameUiKeyAction({ key: 'Escape' }, { ...closedOverlays, taxOpen: true })).toBe('close-overlay');
        expect(resolveGameUiKeyAction({ key: 'Escape' }, { ...closedOverlays, buildDockOpen: true })).toBe('close-overlay');
        expect(resolveGameUiKeyAction({ key: 'Escape', ctrlKey: true }, { ...closedOverlays, menuOpen: true })).toBeNull();
        expect(resolveGameUiKeyAction({ key: 'Escape', defaultPrevented: true }, { ...closedOverlays, menuOpen: true })).toBeNull();
        expect(resolveGameUiKeyAction({ key: 'Escape', target: { tagName: 'INPUT' } }, { ...closedOverlays, taxOpen: true })).toBe('close-overlay');
    });

    it('does nothing behind the F4 controls sheet', () => {
        const behindSheet = { ...closedOverlays, menuOpen: true, controlsSheetOpen: true };
        expect(resolveGameUiKeyAction({ key: 'Escape' }, behindSheet)).toBeNull();
        expect(resolveGameUiKeyAction({ key: '=' }, behindSheet)).toBeNull();
        expect(resolveGameUiKeyAction({ key: 's', ctrlKey: true }, behindSheet)).toBeNull();
    });

    it('ignores held-key auto-repeat events so one physical press is one action', () => {
        expect(resolveGameUiKeyAction({ key: '=', repeat: true }, closedOverlays)).toBeNull();
        expect(resolveGameUiKeyAction({ key: '+', repeat: true }, closedOverlays)).toBeNull();
        expect(resolveGameUiKeyAction({ key: '-', repeat: true }, closedOverlays)).toBeNull();
        expect(resolveGameUiKeyAction({ key: '_', repeat: true }, closedOverlays)).toBeNull();
        expect(resolveGameUiKeyAction({ key: 's', ctrlKey: true, repeat: true }, closedOverlays)).toBeNull();
        expect(
            resolveGameUiKeyAction({ key: 'Escape', repeat: true }, { ...closedOverlays, menuOpen: true }),
        ).toBeNull();
    });
});

describe('resolveSpeedHotkeyDirection', () => {
    it('maps speed keys to a ladder direction and ignores held-key repeats', () => {
        expect(resolveSpeedHotkeyDirection({ key: '=' })).toBe(1);
        expect(resolveSpeedHotkeyDirection({ key: '+' })).toBe(1);
        expect(resolveSpeedHotkeyDirection({ key: '-' })).toBe(-1);
        expect(resolveSpeedHotkeyDirection({ key: '_' })).toBe(-1);
        expect(resolveSpeedHotkeyDirection({ key: 'b' })).toBe(0);
        expect(resolveSpeedHotkeyDirection({ key: '=', repeat: true })).toBe(0);
        expect(resolveSpeedHotkeyDirection({ key: '+', repeat: true })).toBe(0);
        expect(resolveSpeedHotkeyDirection({ key: '-', repeat: true })).toBe(0);
    });
});
