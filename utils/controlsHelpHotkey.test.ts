import { describe, expect, it } from 'vitest';
import { isControlsSheetOpen, resolveControlsHelpKeyAction } from './controlsHelpHotkey';

describe('resolveControlsHelpKeyAction', () => {
  it('toggles on unmodified F4 regardless of open state', () => {
    expect(resolveControlsHelpKeyAction({ key: 'F4' }, false)).toBe('toggle');
    expect(resolveControlsHelpKeyAction({ key: 'F4' }, true)).toBe('toggle');
  });

  it('ignores Alt+F4, Ctrl+F4, Meta+F4, and already-prevented events', () => {
    expect(resolveControlsHelpKeyAction({ key: 'F4', altKey: true }, false)).toBeNull();
    expect(resolveControlsHelpKeyAction({ key: 'F4', ctrlKey: true }, false)).toBeNull();
    expect(resolveControlsHelpKeyAction({ key: 'F4', metaKey: true }, true)).toBeNull();
    expect(resolveControlsHelpKeyAction({ key: 'F4', defaultPrevented: true }, false)).toBeNull();
    expect(resolveControlsHelpKeyAction({ key: 'Escape', defaultPrevented: true }, true)).toBeNull();
  });

  it('ignores held-key auto-repeat events so holding F4 does not flicker the dialog', () => {
    expect(resolveControlsHelpKeyAction({ key: 'F4', repeat: true }, false)).toBeNull();
    expect(resolveControlsHelpKeyAction({ key: 'F4', repeat: true }, true)).toBeNull();
    expect(resolveControlsHelpKeyAction({ key: 'Escape', repeat: true }, true)).toBeNull();
  });

  it('closes on unmodified Escape only when open', () => {
    expect(resolveControlsHelpKeyAction({ key: 'Escape' }, false)).toBeNull();
    expect(resolveControlsHelpKeyAction({ key: 'Escape' }, true)).toBe('close');
    expect(resolveControlsHelpKeyAction({ key: 'Escape', altKey: true }, true)).toBeNull();
  });
});

describe('isControlsSheetOpen', () => {
  it('is true only while the controls sheet dialog is mounted', () => {
    const openDoc = { querySelector: (selector: string) => (selector === '[data-testid="controls-help"]' ? {} : null) };
    const closedDoc = { querySelector: () => null };
    expect(isControlsSheetOpen(openDoc)).toBe(true);
    expect(isControlsSheetOpen(closedDoc)).toBe(false);
    expect(isControlsSheetOpen(undefined)).toBe(false);
  });
});
