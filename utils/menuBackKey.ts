export type MenuScreen = 'landing' | 'lobby' | 'stress';

export interface MenuBackKeyEventLike {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  defaultPrevented?: boolean;
  /** True on keydown auto-repeat events while the key is held down. */
  repeat?: boolean;
}

/**
 * Resolves whether an Escape keydown should take the main menu from the New
 * Game lobby or the Diagnostics screen back to the landing screen, matching
 * the Cancel / Back / Close buttons on those screens.
 *
 * - Unmodified `Escape` only, so OS shortcuts like `Alt+Esc` stay untouched.
 * - Held-key auto-repeat and already-prevented events are ignored.
 * - Escape on the landing screen is left alone: there is nowhere to go back to.
 */
export function shouldReturnToMenuLanding(
  event: MenuBackKeyEventLike,
  screen: MenuScreen,
): boolean {
  if (screen === 'landing') return false;
  if (event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey) {
    return false;
  }
  return event.key === 'Escape';
}
