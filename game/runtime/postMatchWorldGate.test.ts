import { describe, expect, it } from 'vitest';
import { GameResult } from '../../types';
import { shouldAdvancePostMatchWorld } from './postMatchWorldGate';

describe('shouldAdvancePostMatchWorld', () => {
  it('keeps building and training work running while the match is playing', () => {
    expect(shouldAdvancePostMatchWorld(GameResult.PLAYING)).toBe(true);
  });

  it('stops building, repair and training work once the result is decided', () => {
    expect(shouldAdvancePostMatchWorld(GameResult.WON)).toBe(false);
    expect(shouldAdvancePostMatchWorld(GameResult.LOST)).toBe(false);
  });

  it('keeps running when no result exists yet', () => {
    expect(shouldAdvancePostMatchWorld(undefined)).toBe(true);
    expect(shouldAdvancePostMatchWorld(null)).toBe(true);
  });
});
