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

export interface HudDrawerKeyboardEvent extends HudDrawerKeyEventLike {
  preventDefault?(): void;
  stopImmediatePropagation?(): void;
}

export interface HudDrawerKeyboardTarget {
  addEventListener(
    type: 'keydown',
    listener: EventListener,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener(
    type: 'keydown',
    listener: EventListener,
    options?: boolean | EventListenerOptions,
  ): void;
}

export interface HudDrawerKeyboardGuardOptions {
  /** Unmodified key that opens and closes the drawer (`v` for Workforce, `n` for Realm). */
  toggleKey: string;
  getOpen(): boolean;
  /** True while an inline text edit inside the drawer owns Escape. */
  isEditing?: () => boolean;
  onToggle(): void;
  onClose(): void;
  target?: HudDrawerKeyboardTarget;
}

/**
 * Installs a drawer's hotkey handler in the capture phase so a handled key
 * never reaches the match behind the HUD.
 *
 * Phaser's keyboard manager listens on window in the bubble phase and was
 * registered before the HUD mounts, and the drawer's own bubble listener ran
 * after it. Escape therefore closed the drawer and still reached the game,
 * clearing the selection, cancelling a build preview or leaving attack-move.
 * Consuming the key here keeps the drawer's close/toggle keys HUD-only, while
 * unhandled keys (gameplay hotkeys, typing, inline rename) pass through.
 */
export function installHudDrawerKeyboardGuard(options: HudDrawerKeyboardGuardOptions): () => void {
  const target = options.target ?? (typeof window === 'undefined' ? undefined : window);
  if (!target) return () => undefined;

  const handleKeyDown: EventListener = (rawEvent) => {
    const event = rawEvent as unknown as HudDrawerKeyboardEvent;
    const action = resolveHudDrawerKeyAction(
      event,
      options.toggleKey,
      options.getOpen(),
      options.isEditing?.() ?? false,
    );
    if (!action) return;
    event.preventDefault?.();
    event.stopImmediatePropagation?.();
    if (action === 'toggle') options.onToggle();
    else options.onClose();
  };

  target.addEventListener('keydown', handleKeyDown, true);
  return () => target.removeEventListener('keydown', handleKeyDown, true);
}
