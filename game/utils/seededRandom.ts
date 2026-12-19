/**
 * Seeded pseudo-random number generator (32-bit LCG).
 * Same seed → same sequence, every time. Zero or non-finite seeds fall back to 1.
 * Output is strictly in [0, 1).
 */

export function createSeededRandom(seed: number): () => number {
  let s = Number.isFinite(seed) ? (seed | 0) & 0x7fffffff : 1;
  if (s === 0) s = 1;
  return () => {
    // Math.imul avoids IEEE-754 float64 precision loss (s * 1103515245 exceeds 2^53).
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
    return s / 0x80000000;
  };
}

/** Deterministic integer between min and max (inclusive), using a seeded RNG. */
export function randomBetween(rng: () => number, min: number, max: number): number {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return 0;
  const raw = rng();
  const sample = Number.isFinite(raw) ? raw : 0;
  const clamped = Math.min(1 - Number.EPSILON, Math.max(0, sample));
  const value = Math.floor(clamped * (hi - lo + 1)) + lo;
  return Math.min(hi, Math.max(lo, value));
}
