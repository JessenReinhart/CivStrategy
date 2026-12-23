import { describe, expect, it } from 'vitest';
import { shouldReturnToMenuLanding } from './menuBackKey';

describe('shouldReturnToMenuLanding', () => {
  it('returns from the New Game lobby to the landing screen on Escape', () => {
    expect(shouldReturnToMenuLanding({ key: 'Escape' }, 'lobby')).toBe(true);
  });

  it('returns from the Diagnostics screen to the landing screen on Escape', () => {
    expect(shouldReturnToMenuLanding({ key: 'Escape' }, 'stress')).toBe(true);
  });

  it('leaves Escape alone on the landing screen', () => {
    expect(shouldReturnToMenuLanding({ key: 'Escape' }, 'landing')).toBe(false);
  });

  it('ignores other keys, held-key repeats, modifiers and already-handled events', () => {
    expect(shouldReturnToMenuLanding({ key: 'Enter' }, 'lobby')).toBe(false);
    expect(shouldReturnToMenuLanding({ key: ' ' }, 'lobby')).toBe(false);
    expect(shouldReturnToMenuLanding({ key: 'Escape', repeat: true }, 'lobby')).toBe(false);
    expect(shouldReturnToMenuLanding({ key: 'Escape', altKey: true }, 'lobby')).toBe(false);
    expect(shouldReturnToMenuLanding({ key: 'Escape', ctrlKey: true }, 'lobby')).toBe(false);
    expect(shouldReturnToMenuLanding({ key: 'Escape', metaKey: true }, 'lobby')).toBe(false);
    expect(shouldReturnToMenuLanding({ key: 'Escape', defaultPrevented: true }, 'lobby')).toBe(false);
  });
});
