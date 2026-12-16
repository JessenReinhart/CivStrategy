/**
 * The documented `B` shortcut opens or closes the build dock. The dock state is
 * owned by the React HUD (`GameUI.activeCategory`), while the key press is
 * captured by the Phaser keyboard plugin, which already dispatches the
 * `toggle-build-menu` window event. This module is the missing React-side half
 * of that bridge.
 *
 * It keeps no copy of the dock state: it presses the real dock button, so the
 * HUD stays the only owner of which category is open and the mouse path and the
 * key path can never disagree. With units selected the dock is not rendered at
 * all, so the shortcut drops the selection first and opens the dock on the next
 * frame, which is the sequence a player expects from a build key.
 */

export const BUILD_MENU_TOGGLE_EVENT = 'toggle-build-menu';

/** Same window event the HUD's clear-selection buttons dispatch. */
export const CLEAR_SELECTION_EVENT = 'clear-selection';

/** Accessible names of the three build-dock buttons, in dock order. */
export const BUILD_DOCK_LABELS = ['Economy', 'Military', 'Civic'] as const;

/** Tailwind class the dock button carries only while its category is open. */
const ACTIVE_DOCK_CLASS = 'bg-amber-600/90';

/** The build dock button needs to be readable and pressable, nothing else. */
export interface BuildDockButton {
  className: string;
  textContent: string | null;
  click: () => void;
}

/** Structural view of the DOM this module needs, so tests need no browser. */
export interface BuildDockRoot {
  querySelectorAll(selector: 'button'): ArrayLike<BuildDockButton>;
  activeElement?: unknown;
}

export function findBuildDockButtons(root: BuildDockRoot): BuildDockButton[] {
  return Array.from(root.querySelectorAll('button')).filter((button) =>
    BUILD_DOCK_LABELS.some((label) => button.textContent?.trim() === label));
}

export function isOpenBuildDockButton(button: BuildDockButton): boolean {
  return button.className.split(/\s+/).includes(ACTIVE_DOCK_CLASS);
}

function isTextEntryFocused(root: BuildDockRoot): boolean {
  const active = root.activeElement as
    | { tagName?: string; isContentEditable?: boolean }
    | null
    | undefined;
  if (!active) return false;
  return active.tagName === 'INPUT'
    || active.tagName === 'TEXTAREA'
    || active.isContentEditable === true;
}

/**
 * Presses the dock button that should change: the open category closes, and
 * otherwise the Economy category opens. Returns false when no HUD is mounted.
 */
export function toggleBuildMenu(root: BuildDockRoot): boolean {
  const dockButtons = findBuildDockButtons(root);
  if (dockButtons.length === 0) return false;

  const openButton = dockButtons.find(isOpenBuildDockButton);
  const target = openButton
    ?? dockButtons.find((button) => button.textContent?.trim() === 'Economy')
    ?? dockButtons[0];
  target.click();
  return true;
}

export type BuildMenuHotkeyResult = 'toggled' | 'selection-cleared' | 'ignored';

/**
 * The build dock replaces the selection panel, so the hotkey drops the selection
 * when one is active and opens the dock after React has re-rendered it.
 */
export function openBuildMenuFromHotkey(
  root: BuildDockRoot,
  clearSelection: () => void,
  schedule: (task: () => void) => void,
): BuildMenuHotkeyResult {
  if (toggleBuildMenu(root)) return 'toggled';
  clearSelection();
  schedule(() => { toggleBuildMenu(root); });
  return 'selection-cleared';
}

type HotkeyWindow = Pick<Window, 'addEventListener' | 'removeEventListener' | 'dispatchEvent'> & {
  requestAnimationFrame?: (callback: () => void) => number;
};

/**
 * Subscribes to the scene's `toggle-build-menu` event for one match and returns
 * the unsubscribe function. A key press inside a HUD text field is ignored, the
 * same rule the other shortcuts follow.
 */
export function installBuildMenuHotkey(
  win: HotkeyWindow = window,
  root: BuildDockRoot = document as unknown as BuildDockRoot,
): () => void {
  const schedule = (task: () => void) => {
    if (win.requestAnimationFrame) win.requestAnimationFrame(task);
    else setTimeout(task, 0);
  };
  const createClearEvent = () => (
    typeof CustomEvent !== 'undefined'
      ? new CustomEvent(CLEAR_SELECTION_EVENT)
      : new Event(CLEAR_SELECTION_EVENT)
  );
  const onToggle = () => {
    if (isTextEntryFocused(root)) return;
    openBuildMenuFromHotkey(
      root,
      () => win.dispatchEvent(createClearEvent()),
      schedule,
    );
  };
  win.addEventListener(BUILD_MENU_TOGGLE_EVENT, onToggle);
  return () => win.removeEventListener(BUILD_MENU_TOGGLE_EVENT, onToggle);
}
