import { describe, expect, it } from 'vitest';

import {
  LOAD_GAME_MISSING_MESSAGE,
  LOAD_GAME_UNREADABLE_MESSAGE,
  describeLoadGameFailure,
  storedSaveExists,
} from './loadGameFeedback';

describe('load game failure feedback', () => {
  it('explains that no save exists yet when the save slot is empty', () => {
    expect(describeLoadGameFailure(false)).toEqual({
      message: LOAD_GAME_MISSING_MESSAGE,
      severity: 'warning',
      durationMs: 3000,
    });
  });

  it('explains that an existing save was unreadable instead of claiming no save exists', () => {
    const notice = describeLoadGameFailure(true);
    expect(notice.message).toBe(LOAD_GAME_UNREADABLE_MESSAGE);
    expect(notice.message).not.toBe(LOAD_GAME_MISSING_MESSAGE);
    expect(notice.severity).toBe('warning');
    expect(notice.durationMs).toBeGreaterThan(3000);
  });

  it('treats blocked storage access as an empty save slot without throwing', () => {
    expect(storedSaveExists(() => null)).toBe(false);
    expect(storedSaveExists(() => '{"version":1}')).toBe(true);
    expect(storedSaveExists(() => {
      throw new Error('storage blocked');
    })).toBe(false);
  });
});
