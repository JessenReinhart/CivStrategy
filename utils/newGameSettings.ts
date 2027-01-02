/**
 * New Game lobby rules for the Peace Duration slider.
 *
 * The slider sets `treatyLength` (minutes) for the match: while the match clock
 * is under the treaty, the enemy AI holds off attacks and the HUD shows
 * `TREATY: Xs`. Peaceful Mode and Disable Enemy AI both stop enemy attacks for
 * the whole match, so the slider only means something while an enemy AI is
 * active: Peaceful Mode is off and the enemy AI is not disabled.
 */
export function shouldShowPeaceDuration(peacefulMode: boolean, aiDisabled: boolean): boolean {
  return !peacefulMode && !aiDisabled;
}
