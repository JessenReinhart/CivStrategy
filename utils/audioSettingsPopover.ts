export interface AudioPopoverKeyEventLike {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  defaultPrevented?: boolean;
}

export interface AudioPopoverContainerLike {
  contains(node: Node | null): boolean;
}

/**
 * Returns true when a keydown event should dismiss an open Audio settings
 * popover: unmodified `Escape` that has not already been consumed.
 */
export function shouldCloseAudioPopoverOnKeyDown(
  event: AudioPopoverKeyEventLike,
  isOpen: boolean,
): boolean {
  if (!isOpen || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) {
    return false;
  }
  return event.key === 'Escape';
}

/**
 * Returns true when a pointerdown event lands outside the Audio settings
 * container while the popover is open.
 */
export function shouldCloseAudioPopoverOnPointerDown(
  container: AudioPopoverContainerLike | null | undefined,
  target: EventTarget | null | undefined,
  isOpen: boolean,
): boolean {
  if (!isOpen || !container || !target) {
    return false;
  }
  return !container.contains(target as Node);
}
