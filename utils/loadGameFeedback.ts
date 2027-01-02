/**
 * Player-facing feedback for the HUD "Load game" action when loading cannot start.
 *
 * Loading is only possible when a complete, readable save exists. The HUD menu
 * stays open on failure, so a silent return leaves the click with no visible
 * result. Every failed request must explain why the saved world did not open.
 */
export interface LoadGameFailureNotice {
  readonly message: string;
  readonly severity: 'warning';
  readonly durationMs: number;
}

export const LOAD_GAME_MISSING_MESSAGE = 'No saved game yet. Use Save game first.';
export const LOAD_GAME_UNREADABLE_MESSAGE = 'Saved game could not be read. Save again to replace it.';

/**
 * Reads the raw save slot once to tell "never saved" apart from "save present
 * but rejected by the parser". Storage access can throw (for example when site
 * data is blocked); treat that as no stored save so feedback still appears.
 */
export function storedSaveExists(readRawSave: () => string | null): boolean {
  try {
    return readRawSave() !== null;
  } catch {
    return false;
  }
}

export function describeLoadGameFailure(hasStoredSave: boolean): LoadGameFailureNotice {
  return hasStoredSave
    ? {
        message: LOAD_GAME_UNREADABLE_MESSAGE,
        severity: 'warning',
        durationMs: 4500,
      }
    : {
        message: LOAD_GAME_MISSING_MESSAGE,
        severity: 'warning',
        durationMs: 3000,
      };
}
