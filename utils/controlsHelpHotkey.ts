export type ControlsHelpKeyAction = 'toggle' | 'close' | null;

export interface ControlsHelpKeyEventLike {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  defaultPrevented?: boolean;
}

/**
 * Resolves global keyboard shortcuts for the F4 Controls Help dialog:
 * - Ignores already-prevented events and modifier combinations (`Alt`/`Ctrl`/`Meta`)
 *   so OS shortcuts like `Alt+F4` (close window) are never hijacked.
 * - Toggles on unmodified `F4`.
 * - Closes on unmodified `Escape` when the dialog is currently open.
 */
export function resolveControlsHelpKeyAction(
  event: ControlsHelpKeyEventLike,
  isOpen: boolean,
): ControlsHelpKeyAction {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) {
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
