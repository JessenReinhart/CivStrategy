import { GameResult } from '../../types';

/**
 * Decides whether the scene-owned world mutators may still change the world
 * after the match result is written.
 *
 * The simulation coordinator already stops villagers, animals, combat and
 * squads once the result is decided, and the progression window stops the
 * economy once it has published the final snapshot. Two scene-owned mutators
 * used to keep running behind the result banner:
 *
 * - `BuildingManager.update()` completes player House construction, advances
 *   active repairs (which spends wood and gold) and redraws territory.
 * - `updateTrainingQueues()` advances Barracks production and spawns units.
 *
 * Both change the world that the published Match Summary describes. Only an
 * explicit decided result (WON or LOST) stops them; an absent or still
 * playing result keeps the world alive, so lightweight hosts and frames
 * before bootstrap are unaffected.
 */
export function shouldAdvancePostMatchWorld(
  gameResult: GameResult | null | undefined,
): boolean {
  return gameResult !== GameResult.WON && gameResult !== GameResult.LOST;
}
