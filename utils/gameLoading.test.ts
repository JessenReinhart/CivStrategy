import { describe, expect, it } from 'vitest';
import {
  LOADING_TIMEOUT_DETAIL,
  createGameLoadFailureDetail,
  normalizeGameLoadProgress,
  resolveLoadingTimeout,
} from './gameLoading';

describe('resolveLoadingTimeout', () => {
  it('marks a running load as failed and fills the progress bar', () => {
    const running = normalizeGameLoadProgress({
      progress: 0.4,
      phase: 'Raising terrain',
      detail: 'Shaping hills',
      processed: 12,
      total: 40,
    });
    const next = resolveLoadingTimeout(running);

    expect(next.failed).toBe(true);
    expect(next.progress).toBe(0.99);
    expect(next.phase).toBe('World generation timed out');
    expect(next.detail).toBe(LOADING_TIMEOUT_DETAIL);
    expect(next.processed).toBe(12);
    expect(next.total).toBe(40);
    expect(running.failed).toBeUndefined();
  });

  it('keeps a real bootstrap failure instead of overwriting it with the timeout', () => {
    const failure = normalizeGameLoadProgress(
      createGameLoadFailureDetail(new Error('Terrain allocation failed')),
    );
    const next = resolveLoadingTimeout(failure);

    expect(next).toBe(failure);
    expect(next.detail).toBe('Terrain allocation failed');
  });

  it('keeps the timeout failure through the normal progress normaliser', () => {
    const next = normalizeGameLoadProgress(
      resolveLoadingTimeout(normalizeGameLoadProgress(0.7)),
    );

    expect(next.failed).toBe(true);
    expect(next.progress).toBe(0.99);
    expect(next.detail).toBe(LOADING_TIMEOUT_DETAIL);
  });
});
