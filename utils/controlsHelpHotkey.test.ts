import { describe, expect, it } from 'vitest';
import { resolveControlsHelpKeyAction } from './controlsHelpHotkey';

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

  it('closes on unmodified Escape only when open', () => {
    expect(resolveControlsHelpKeyAction({ key: 'Escape' }, false)).toBeNull();
    expect(resolveControlsHelpKeyAction({ key: 'Escape' }, true)).toBe('close');
    expect(resolveControlsHelpKeyAction({ key: 'Escape', altKey: true }, true)).toBeNull();
  });
});
