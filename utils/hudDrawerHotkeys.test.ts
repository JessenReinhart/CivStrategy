import { describe, expect, it } from 'vitest';
import { resolveHudDrawerKeyAction } from './hudDrawerHotkeys';

describe('resolveHudDrawerKeyAction', () => {
  it('toggles on unmodified matching key regardless of case', () => {
    expect(resolveHudDrawerKeyAction({ key: 'v' }, 'v', false)).toBe('toggle');
    expect(resolveHudDrawerKeyAction({ key: 'V' }, 'v', true)).toBe('toggle');
    expect(resolveHudDrawerKeyAction({ key: 'n' }, 'n', false)).toBe('toggle');
    expect(resolveHudDrawerKeyAction({ key: 'N' }, 'n', true)).toBe('toggle');
  });

  it('ignores modifier combinations, prevented events, and editable fields', () => {
    expect(resolveHudDrawerKeyAction({ key: 'v', ctrlKey: true }, 'v', false)).toBeNull();
    expect(resolveHudDrawerKeyAction({ key: 'v', metaKey: true }, 'v', false)).toBeNull();
    expect(resolveHudDrawerKeyAction({ key: 'v', altKey: true }, 'v', false)).toBeNull();
    expect(resolveHudDrawerKeyAction({ key: 'n', defaultPrevented: true }, 'n', false)).toBeNull();
    expect(
      resolveHudDrawerKeyAction(
        { key: 'v', target: { tagName: 'INPUT' } as unknown as EventTarget },
        'v',
        false,
      ),
    ).toBeNull();
    expect(
      resolveHudDrawerKeyAction(
        { key: 'n', target: { tagName: 'TEXTAREA' } as unknown as EventTarget },
        'n',
        false,
      ),
    ).toBeNull();
    expect(
      resolveHudDrawerKeyAction(
        { key: 'n', target: { isContentEditable: true } as unknown as EventTarget },
        'n',
        false,
      ),
    ).toBeNull();
  });

  it('ignores held-key auto-repeat events so a held hotkey does not flicker the drawer', () => {
    expect(resolveHudDrawerKeyAction({ key: 'v', repeat: true }, 'v', false)).toBeNull();
    expect(resolveHudDrawerKeyAction({ key: 'v', repeat: true }, 'v', true)).toBeNull();
    expect(resolveHudDrawerKeyAction({ key: 'N', repeat: true }, 'n', false)).toBeNull();
    expect(resolveHudDrawerKeyAction({ key: 'Escape', repeat: true }, 'n', true, false)).toBeNull();
  });

  it('closes on Escape only when drawer is open and not inline-editing', () => {
    expect(resolveHudDrawerKeyAction({ key: 'Escape' }, 'v', false, false)).toBeNull();
    expect(resolveHudDrawerKeyAction({ key: 'Escape' }, 'n', true, true)).toBeNull();
    expect(resolveHudDrawerKeyAction({ key: 'Escape' }, 'v', true, false)).toBe('close');
    expect(resolveHudDrawerKeyAction({ key: 'Escape' }, 'n', true, false)).toBe('close');
  });
});
