export type ControlsHelpKeyAction = 'toggle' | 'close' | null;

export interface ControlsHelpKeyEventLike {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  defaultPrevented?: boolean;
  /** True on keydown auto-repeat events while the key is held down. */
  repeat?: boolean;
}

/**
 * Resolves global keyboard shortcuts for the F4 Controls Help dialog:
 * - Ignores already-prevented events, held-key auto-repeat events (`repeat`), and modifier
 *   combinations (`Alt`/`Ctrl`/`Meta`) so OS shortcuts like `Alt+F4` (close window) are
 *   never hijacked and holding `F4` does not flicker the dialog.
 * - Toggles on unmodified `F4`.
 * - Closes on unmodified `Escape` when the dialog is currently open.
 */
export function resolveControlsHelpKeyAction(
  event: ControlsHelpKeyEventLike,
  isOpen: boolean,
): ControlsHelpKeyAction {
  if (event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey) {
    return null;
  }
  if (event.key === 'F4') {
    return 'toggle';
  }
  if (event.key === 'Escape' && isOpen) {
    return 'close';
  }
  return null;
}

/** `data-testid` on the modal F4 controls sheet while it is open. */
export const CONTROLS_SHEET_TEST_ID = 'controls-help';

export interface ControlsSheetDocumentLike {
  querySelector(selector: string): unknown;
}

/**
 * True while the F4 controls sheet is mounted over the match. Capture-phase
 * game listeners registered before the sheet (such as the speed hotkey on the
 * game bridge) run before the sheet's keyboard guard, so they must check this
 * themselves instead of relying on the guard to stop the event first.
 */
export function isControlsSheetOpen(
  doc: ControlsSheetDocumentLike | undefined = typeof document === 'undefined' ? undefined : document,
): boolean {
  return Boolean(doc?.querySelector?.(`[data-testid="${CONTROLS_SHEET_TEST_ID}"]`));
}
