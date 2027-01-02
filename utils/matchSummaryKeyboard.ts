export interface MatchSummaryKeyEventLike {
  key: string;
  defaultPrevented?: boolean;
  repeat?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  target?: unknown;
}

/**
 * The match report is a non-blocking panel beside the result banner, so Escape
 * is its keyboard close action. Only a plain, unhandled, non-repeat Escape
 * counts: modified presses and keystrokes inside text fields belong to other
 * surfaces.
 */
export function isMatchSummaryDismissKey(event: MatchSummaryKeyEventLike): boolean {
  if (event.key !== 'Escape' || event.defaultPrevented || event.repeat) return false;
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  const target = event.target as { tagName?: string; isContentEditable?: boolean } | null | undefined;
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable === true)) {
    return false;
  }
  return true;
}
