import { describe, expect, it } from 'vitest';
import { shouldShowPeaceDuration } from './newGameSettings';

describe('shouldShowPeaceDuration', () => {
  it('shows the peace duration slider for a normal match against the enemy AI', () => {
    expect(shouldShowPeaceDuration(false, false)).toBe(true);
  });

  it('hides the slider in Peaceful Mode, where the enemy never attacks', () => {
    expect(shouldShowPeaceDuration(true, false)).toBe(false);
  });

  it('hides the slider when the enemy AI is disabled', () => {
    expect(shouldShowPeaceDuration(false, true)).toBe(false);
    expect(shouldShowPeaceDuration(true, true)).toBe(false);
  });
});
