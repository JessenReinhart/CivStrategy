export type HudDrawerKeyAction = 'toggle' | 'close' | null;

export interface HudDrawerKeyEventLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  defaultPrevented?: boolean;
  /** True on keydown auto-repeat events while the key is held down. */
  repeat?: boolean;
  target?: EventTarget | null;
}

/**
 * Resolves keyboard shortcuts for HUD drawers (e.g. Workforce `[V]`, Realm `[N]`):
 * - Ignores already-handled events (`defaultPrevented`), held-key auto-repeat events
 *   (`repeat`), modifier combos (`Ctrl`/`Meta`/`Alt`), and keystrokes inside editable
 *   inputs (`INPUT`, `TEXTAREA`, `contentEditable`).
 * - Toggles on an unmodified match of `toggleKey` (case-insensitive).
 * - Closes on `Escape` when the drawer is open and not actively editing inline text.
 */
export function resolveHudDrawerKeyAction(
  event: HudDrawerKeyEventLike,
  toggleKey: string,
  isOpen: boolean,
  isEditing = false,
): HudDrawerKeyAction {
  if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey) {
    return null;
  }
  const target = event.target as { tagName?: string; isContentEditable?: boolean } | null | undefined;
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
    return null;
  }
  if (event.key.toLowerCase() === toggleKey.toLowerCase()) {
    return 'toggle';
  }
  if (event.key === 'Escape' && isOpen && !isEditing) {
    return 'close';
  }
  return null;
}
