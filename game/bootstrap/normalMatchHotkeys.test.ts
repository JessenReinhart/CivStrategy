import { describe, expect, it, vi } from 'vitest';

import {
  DEVELOPMENT_ONLY_KEY_EVENTS,
  stripDevelopmentHotkeys,
  type KeyboardListenerSource,
} from './normalMatchHotkeys';

describe('stripDevelopmentHotkeys', () => {
  it('removes F3, I and F5/F6/F7 listeners from a normal match', () => {
    const removeAllListeners = vi.fn();
    const keyboard: KeyboardListenerSource = { removeAllListeners };

    expect(stripDevelopmentHotkeys(keyboard, null)).toBe(true);
    expect(removeAllListeners).toHaveBeenCalledTimes(DEVELOPMENT_ONLY_KEY_EVENTS.length);
    expect(removeAllListeners.mock.calls.map(([event]) => event)).toEqual([
      'keydown-F3',
      'keydown-I',
      'keydown-F5',
      'keydown-F6',
      'keydown-F7',
    ]);
  });

  it('leaves the development hotkeys live in stress sessions', () => {
    const removeAllListeners = vi.fn();
    expect(stripDevelopmentHotkeys({ removeAllListeners }, { unitCount: 500 })).toBe(false);
    expect(stripDevelopmentHotkeys({ removeAllListeners }, { city: true })).toBe(false);
    expect(removeAllListeners).not.toHaveBeenCalled();
  });

  it('fails safely when the keyboard or listener API is unavailable', () => {
    expect(stripDevelopmentHotkeys(null, null)).toBe(false);
    expect(stripDevelopmentHotkeys(undefined, null)).toBe(false);
    expect(stripDevelopmentHotkeys({}, null)).toBe(false);
  });
});
