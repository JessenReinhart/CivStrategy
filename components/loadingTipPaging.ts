/**
 * Pure paging helpers for the loading-screen commander's note.
 *
 * Tips wrap in both directions so the player can always step back to a note
 * that rotated away mid-read, and the counter keeps the position readable.
 */
export type LoadingTipNavAction = 'prev' | 'next';

/** Normalizes any integer-ish index into the valid `[0, count)` tip range. */
export function wrapLoadingTipIndex(index: number, count: number): number {
  if (!Number.isFinite(count) || count <= 0) return 0;
  const size = Math.trunc(count);
  const whole = Number.isFinite(index) ? Math.trunc(index) : 0;
  return ((whole % size) + size) % size;
}

/** Moves by `delta` tips and wraps past either end of the table. */
export function stepLoadingTipIndex(index: number, delta: number, count: number): number {
  const whole = Number.isFinite(index) ? Math.trunc(index) : 0;
  const safeDelta = Number.isFinite(delta) ? Math.trunc(delta) : 0;
  return wrapLoadingTipIndex(whole + safeDelta, count);
}

/**
 * Maps a keyboard key to a paging action. Only bare arrow keys page tips;
 * modifier chords and unrelated keys pass through untouched.
 */
export function resolveLoadingTipKeyAction(key: string): LoadingTipNavAction | null {
  if (key === 'ArrowLeft') return 'prev';
  if (key === 'ArrowRight') return 'next';
  return null;
}

/** Formats the human-readable position label, e.g. "Tip 2 of 8". */
export function formatLoadingTipPosition(index: number, count: number): string {
  if (!Number.isFinite(count) || count <= 0) return '';
  const size = Math.trunc(count);
  return `Tip ${wrapLoadingTipIndex(index, size) + 1} of ${size}`;
}
