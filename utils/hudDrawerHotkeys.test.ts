import { describe, expect, it, vi } from 'vitest';
import {
  installHudDrawerKeyboardGuard,
  resolveHudDrawerKeyAction,
  type HudDrawerKeyboardTarget,
} from './hudDrawerHotkeys';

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
    expect(resolveHudDrawerKeyAction({ key: 'v', defaultPrevented: true }, 'v', false)).toBeNull();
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

function makeTarget() {
  const listeners: Array<{
    type: string;
    handler: EventListener;
    capture?: boolean;
  }> = [];
  const target: HudDrawerKeyboardTarget = {
    addEventListener: vi.fn((type, handler, options) => {
      listeners.push({
        type,
        handler: handler as EventListener,
        capture: typeof options === 'boolean' ? options : options?.capture,
      });
    }),
    removeEventListener: vi.fn(),
  };
  const fire = (key: string, extra: Record<string, unknown> = {}) => {
    const event = {
      key,
      preventDefault: vi.fn(),
      stopImmediatePropagation: vi.fn(),
      ...extra,
    };
    for (const listener of listeners) listener.handler(event as unknown as Event);
    return event;
  };
  return { target, fire, listeners };
}

describe('installHudDrawerKeyboardGuard', () => {
  it('consumes Escape while open in the capture phase and only closes the drawer', () => {
    const { target, fire, listeners } = makeTarget();
    const onToggle = vi.fn();
    const onClose = vi.fn();
    installHudDrawerKeyboardGuard({
      toggleKey: 'v',
      getOpen: () => true,
      onToggle,
      onClose,
      target,
    });

    expect(listeners[0].capture).toBe(true);
    const event = fire('Escape');
    expect(onClose).toHaveBeenCalledOnce();
    expect(onToggle).not.toHaveBeenCalled();
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(event.stopImmediatePropagation).toHaveBeenCalledOnce();
  });

  it('toggles on the drawer key while open and closed, consuming the key', () => {
    const { target, fire } = makeTarget();
    const onToggle = vi.fn();
    const onClose = vi.fn();
    let open = false;
    installHudDrawerKeyboardGuard({
      toggleKey: 'n',
      getOpen: () => open,
      onToggle,
      onClose,
      target,
    });

    const openEvent = fire('N');
    expect(onToggle).toHaveBeenCalledOnce();
    expect(openEvent.stopImmediatePropagation).toHaveBeenCalledOnce();

    open = true;
    const closeEvent = fire('n');
    expect(onToggle).toHaveBeenCalledTimes(2);
    expect(closeEvent.preventDefault).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('passes through Escape while inline editing, unhandled keys, editable targets and modifiers', () => {
    const { target, fire } = makeTarget();
    const onToggle = vi.fn();
    const onClose = vi.fn();
    let editing = true;
    installHudDrawerKeyboardGuard({
      toggleKey: 'v',
      getOpen: () => true,
      isEditing: () => editing,
      onToggle,
      onClose,
      target,
    });

    const editingEscape = fire('Escape');
    expect(editingEscape.preventDefault).not.toHaveBeenCalled();
    expect(editingEscape.stopImmediatePropagation).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    const typing = fire('v', { target: { tagName: 'INPUT' } });
    expect(typing.stopImmediatePropagation).not.toHaveBeenCalled();
    expect(onToggle).not.toHaveBeenCalled();

    editing = false;
    const plainEscape = fire('Escape');
    expect(plainEscape.stopImmediatePropagation).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();

    const modified = fire('Escape', { ctrlKey: true });
    expect(modified.stopImmediatePropagation).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('leaves Escape alone while the drawer is closed and removes its listener on cleanup', () => {
    const { target, fire } = makeTarget();
    const onToggle = vi.fn();
    const onClose = vi.fn();
    const cleanup = installHudDrawerKeyboardGuard({
      toggleKey: 'v',
      getOpen: () => false,
      onToggle,
      onClose,
      target,
    });

    const escape = fire('Escape');
    expect(escape.stopImmediatePropagation).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    cleanup();
    expect(target.removeEventListener).toHaveBeenCalledWith('keydown', expect.any(Function), true);
  });

  it('is a no-op when no window target is available', () => {
    const cleanup = installHudDrawerKeyboardGuard({
      toggleKey: 'v',
      getOpen: () => false,
      onToggle: vi.fn(),
      onClose: vi.fn(),
      target: undefined,
    });
    expect(cleanup).toBeTypeOf('function');
    expect(() => cleanup()).not.toThrow();
  });
});
