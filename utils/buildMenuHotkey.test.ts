import { describe, expect, it, vi } from 'vitest';
import {
  BUILD_DOCK_LABELS,
  BUILD_MENU_TOGGLE_EVENT,
  CLEAR_SELECTION_EVENT,
  findBuildDockButtons,
  installBuildMenuHotkey,
  isOpenBuildDockButton,
  openBuildMenuFromHotkey,
  toggleBuildMenu,
  type BuildDockButton,
  type BuildDockRoot,
} from './buildMenuHotkey';

function dockButton(label: string, options: { open?: boolean; onClick?: () => void } = {}): BuildDockButton {
  return {
    className: options.open
      ? 'relative group p-2.5 rounded-md border bg-amber-600/90 text-white'
      : 'relative group p-2.5 rounded-md border border-transparent text-stone-400',
    textContent: ` ${label} `,
    click: options.onClick ?? vi.fn(),
  };
}

function fakeRoot(buttons: BuildDockButton[], activeElement?: unknown): BuildDockRoot {
  return {
    querySelectorAll: (selector: 'button') => (selector === 'button' ? buttons : []),
    activeElement,
  };
}

describe('build menu hotkey', () => {
  it('recognises the three dock buttons by their accessible label', () => {
    const root = fakeRoot([dockButton('Economy'), dockButton('Military'), dockButton('Civic')]);
    expect(findBuildDockButtons(root).map((button) => button.textContent?.trim()))
      .toEqual([...BUILD_DOCK_LABELS]);
  });

  it('opens the Economy category when the dock is closed', () => {
    const economy = dockButton('Economy', { onClick: vi.fn() });
    const military = dockButton('Military');
    const root = fakeRoot([economy, military]);

    expect(toggleBuildMenu(root)).toBe(true);
    expect(economy.click).toHaveBeenCalledTimes(1);
    expect(military.click).not.toHaveBeenCalled();
  });

  it('closes the open category instead of switching away from it', () => {
    const economy = dockButton('Economy');
    const military = dockButton('Military', { open: true, onClick: vi.fn() });
    const root = fakeRoot([economy, military]);

    expect(toggleBuildMenu(root)).toBe(true);
    expect(military.click).toHaveBeenCalledTimes(1);
    expect(economy.click).not.toHaveBeenCalled();
  });

  it('reads the open state from the dock button itself', () => {
    expect(isOpenBuildDockButton(dockButton('Economy', { open: true }))).toBe(true);
    expect(isOpenBuildDockButton(dockButton('Economy'))).toBe(false);
  });

  it('does nothing before the HUD is mounted', () => {
    expect(toggleBuildMenu(fakeRoot([]))).toBe(false);
  });

  it('forwards the scene event to the dock and stops with the match', () => {
    const economy = dockButton('Economy', { onClick: vi.fn() });
    const listeners = new Map<string, EventListener>();
    const win = {
      addEventListener: vi.fn((type: string, listener: EventListener) => { listeners.set(type, listener); }),
      removeEventListener: vi.fn((type: string) => { listeners.delete(type); }),
      dispatchEvent: vi.fn(() => true),
      requestAnimationFrame: vi.fn(() => 0),
    };
    const root = fakeRoot([economy]);

    const uninstall = installBuildMenuHotkey(win, root);
    listeners.get(BUILD_MENU_TOGGLE_EVENT)?.(new Event(BUILD_MENU_TOGGLE_EVENT));
    expect(economy.click).toHaveBeenCalledTimes(1);

    uninstall();
    expect(listeners.has(BUILD_MENU_TOGGLE_EVENT)).toBe(false);
  });

  it('ignores the key press while a HUD text field has focus', () => {
    const economy = dockButton('Economy', { onClick: vi.fn() });
    const listeners = new Map<string, EventListener>();
    const win = {
      addEventListener: vi.fn((type: string, listener: EventListener) => { listeners.set(type, listener); }),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => true),
      requestAnimationFrame: vi.fn(() => 0),
    };

    installBuildMenuHotkey(win, fakeRoot([economy], { tagName: 'INPUT' }));
    listeners.get(BUILD_MENU_TOGGLE_EVENT)?.(new Event(BUILD_MENU_TOGGLE_EVENT));

    expect(economy.click).not.toHaveBeenCalled();
  });

  it('still opens the dock while a focused slider, checkbox or button holds focus', () => {
    const targets = [
      { tagName: 'INPUT', type: 'range' },
      { tagName: 'INPUT', type: 'checkbox' },
      { tagName: 'BUTTON' },
    ];
    for (const activeElement of targets) {
      const economy = dockButton('Economy', { onClick: vi.fn() });
      const listeners = new Map<string, EventListener>();
      const win = {
        addEventListener: vi.fn((type: string, listener: EventListener) => { listeners.set(type, listener); }),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(() => true),
        requestAnimationFrame: vi.fn(() => 0),
      };

      installBuildMenuHotkey(win, fakeRoot([economy], activeElement));
      listeners.get(BUILD_MENU_TOGGLE_EVENT)?.(new Event(BUILD_MENU_TOGGLE_EVENT));

      expect(economy.click).toHaveBeenCalledTimes(1);
    }
  });

  it('drops the selection first when the dock is not mounted, then opens it', () => {
    const economy = dockButton('Economy', { onClick: vi.fn() });
    const clearSelection = vi.fn();
    let scheduled: (() => void) | undefined;
    const schedule = vi.fn((task: () => void) => { scheduled = task; });

    // Nothing selected yet: the dock exists, so the selection is left alone.
    expect(openBuildMenuFromHotkey(fakeRoot([economy]), clearSelection, schedule)).toBe('toggled');
    expect(clearSelection).not.toHaveBeenCalled();
    expect(schedule).not.toHaveBeenCalled();

    // A unit is selected, so the dock is not rendered.
    vi.mocked(economy.click).mockClear();
    const root = fakeRoot([]);
    expect(openBuildMenuFromHotkey(root, clearSelection, schedule)).toBe('selection-cleared');
    expect(clearSelection).toHaveBeenCalledTimes(1);
    expect(economy.click).not.toHaveBeenCalled();

    // The HUD re-renders the dock, and the deferred pass opens it.
    (root as { querySelectorAll: BuildDockRoot['querySelectorAll'] }).querySelectorAll =
      () => [economy];
    scheduled?.();
    expect(economy.click).toHaveBeenCalledTimes(1);
  });

  it('asks App to clear the selection through the shared window event', () => {
    const listeners = new Map<string, EventListener>();
    const dispatched: string[] = [];
    const win = {
      addEventListener: vi.fn((type: string, listener: EventListener) => { listeners.set(type, listener); }),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn((event: Event) => { dispatched.push(event.type); return true; }),
      requestAnimationFrame: vi.fn(() => 0),
    };

    installBuildMenuHotkey(win, fakeRoot([]));
    listeners.get(BUILD_MENU_TOGGLE_EVENT)?.(new Event(BUILD_MENU_TOGGLE_EVENT));

    expect(dispatched).toEqual([CLEAR_SELECTION_EVENT]);
  });
});
