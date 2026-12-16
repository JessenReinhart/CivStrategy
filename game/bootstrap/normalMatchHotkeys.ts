/**
 * Hidden stress/debug keybindings (F3 debug overlay, I unit indicators,
 * F5/F6/F7 unit spawns) belong to stress-test sessions only. Normal matches
 * expose the hotkey set in components/controlsHelpContent.ts, so this strips
 * the bootstrap's development bindings before a normal match becomes playable.
 */

export const DEVELOPMENT_ONLY_KEY_EVENTS = [
  'keydown-F3',
  'keydown-I',
  'keydown-F5',
  'keydown-F6',
  'keydown-F7',
] as const;

export interface KeyboardListenerSource {
  removeAllListeners?(event: string): unknown;
}

/**
 * Removes the hidden development key handlers from a normal match. Returns
 * false for stress sessions (bindings stay live) and when there is nothing to
 * strip. The legacy MainScene.create path keeps its own copy of these
 * bindings; only PlayerMainScene -> bootstrapPlayerScene ships in the app.
 */
export function stripDevelopmentHotkeys(
  keyboard: KeyboardListenerSource | null | undefined,
  stressTestConfig: unknown,
): boolean {
  if (stressTestConfig) return false;
  if (!keyboard || typeof keyboard.removeAllListeners !== 'function') return false;
  for (const event of DEVELOPMENT_ONLY_KEY_EVENTS) {
    keyboard.removeAllListeners(event);
  }
  return true;
}
