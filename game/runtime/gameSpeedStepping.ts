/**
 * Ordered ladder of simulation speeds the HUD can select, from slowest to
 * fastest. The HUD `+`/`-` pills step by 0.5, so `1.5` and `2.5` are reachable
 * even though the preset buttons only show `0.5`, `0.75`, `1`, `2` and `3`.
 */
export const GAME_SPEED_LADDER: readonly number[] = [0.5, 0.75, 1, 1.5, 2, 2.5, 3];

export type GameSpeedDirection = 1 | -1;

const SPEED_EPSILON = 1e-6;

/**
 * Resolve the next ladder speed one rung faster (`1`) or slower (`-1`) than
 * `current`. Comparison-based, so it also works from a half-step HUD speed
 * (`1.5x`, `2.5x`) or a restored save speed that is not on the ladder.
 * Returns `null` when no rung exists in that direction or `current` is invalid.
 */
export function resolveSteppedGameSpeed(
  current: number,
  direction: GameSpeedDirection,
): number | null {
  if (!Number.isFinite(current)) return null;

  if (direction > 0) {
    for (let i = 0; i < GAME_SPEED_LADDER.length; i++) {
      const option = GAME_SPEED_LADDER[i];
      if (option > current + SPEED_EPSILON) return option;
    }
    return null;
  }

  for (let i = GAME_SPEED_LADDER.length - 1; i >= 0; i--) {
    const option = GAME_SPEED_LADDER[i];
    if (option < current - SPEED_EPSILON) return option;
  }
  return null;
}
