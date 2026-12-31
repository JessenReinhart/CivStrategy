import { describe, expect, it, vi } from 'vitest';
import {
  HUD_CLICK_CONTROL_SELECTOR,
  installHudClickAudio,
  resolveHudClickControl,
  shouldPlayHudClick,
} from './hudClickAudio';

function control(options: { disabled?: boolean; ariaDisabled?: boolean } = {}) {
  return {
    disabled: options.disabled ?? false,
    getAttribute: (name: string) => (
      name === 'aria-disabled' && options.ariaDisabled ? 'true' : null
    ),
  };
}

function targetInside(clickedControl: unknown) {
  return {
    closest: (selector: string) => (
      selector === HUD_CLICK_CONTROL_SELECTOR ? clickedControl : null
    ),
  };
}

describe('HUD click audio', () => {
  it('resolves an enabled HUD button, including a nested icon or label target', () => {
    const button = control();
    expect(resolveHudClickControl(targetInside(button))).toBe(button);
    expect(shouldPlayHudClick({ button: 0, target: targetInside(button) })).toBe(true);
  });

  it('ignores the game canvas and empty background clicks', () => {
    expect(shouldPlayHudClick({ button: 0, target: { closest: () => null } })).toBe(false);
    expect(shouldPlayHudClick({ button: 0, target: { tagName: 'CANVAS' } })).toBe(false);
    expect(shouldPlayHudClick({ button: 0, target: null })).toBe(false);
  });

  it('ignores disabled and aria-disabled controls', () => {
    expect(shouldPlayHudClick({ button: 0, target: targetInside(control({ disabled: true })) })).toBe(false);
    expect(shouldPlayHudClick({ button: 0, target: targetInside(control({ ariaDisabled: true })) })).toBe(false);
  });

  it('ignores non-primary buttons and clicks another handler already prevented', () => {
    const target = targetInside(control());
    expect(shouldPlayHudClick({ button: 2, target })).toBe(false);
    expect(shouldPlayHudClick({ button: 0, defaultPrevented: true, target })).toBe(false);
  });

  it('plays once per HUD control click through one capture-phase listener and cleans up', () => {
    const listeners = new Map<string, EventListener>();
    const added: Array<[string, boolean | undefined]> = [];
    const removed: Array<[string, boolean | undefined]> = [];
    const win = {
      addEventListener: vi.fn((type: string, listener: EventListener, capture?: boolean) => {
        listeners.set(type, listener);
        added.push([type, capture]);
      }),
      removeEventListener: vi.fn((type: string, listener: EventListener, capture?: boolean) => {
        if (listeners.get(type) === listener) listeners.delete(type);
        removed.push([type, capture]);
      }),
    };
    const playClick = vi.fn();

    const uninstall = installHudClickAudio(playClick, win);

    expect(added).toEqual([['click', true]]);
    const onClick = listeners.get('click');
    expect(onClick).toBeTypeOf('function');

    onClick?.({ button: 0, target: targetInside(control()) } as unknown as Event);
    onClick?.({ button: 0, target: { closest: () => null } } as unknown as Event);
    onClick?.({ button: 0, target: targetInside(control({ disabled: true })) } as unknown as Event);
    expect(playClick).toHaveBeenCalledTimes(1);

    uninstall();
    expect(removed).toEqual([['click', true]]);
    expect(listeners.has('click')).toBe(false);
  });

  it('is a no-op without a window', () => {
    expect(() => installHudClickAudio(vi.fn(), null)()).not.toThrow();
  });
});
