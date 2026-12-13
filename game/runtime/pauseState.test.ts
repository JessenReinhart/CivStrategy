import { describe, expect, it } from 'vitest';
import { GameResult } from '../../types';
import { computePauseState } from './pauseState';

describe('pause state', () => {
  it('stays inactive while the world is still loading', () => {
    expect(computePauseState({ isReady: false, isPaused: false, gameResult: GameResult.PLAYING }))
      .toEqual({ active: false, paused: false });
  });

  it('reports a live, running match so the HUD can offer pause', () => {
    expect(computePauseState({ isReady: true, isPaused: false, gameResult: GameResult.PLAYING }))
      .toEqual({ active: true, paused: false });
  });

  it('reports the paused flag for a live match', () => {
    expect(computePauseState({ isReady: true, isPaused: true, gameResult: GameResult.PLAYING }))
      .toEqual({ active: true, paused: true });
  });

  it('drops out of the match once the result is final, even if still paused', () => {
    expect(computePauseState({ isReady: true, isPaused: true, gameResult: GameResult.WON }))
      .toEqual({ active: false, paused: false });
    expect(computePauseState({ isReady: true, isPaused: false, gameResult: GameResult.LOST }))
      .toEqual({ active: false, paused: false });
  });
});
