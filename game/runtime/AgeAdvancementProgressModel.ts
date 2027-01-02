import { AGE_CONFIGS } from '../../constants';
import type { Age } from '../../types';

/**
 * Player-facing progress of an in-flight age advancement.
 *
 * `ageProgress` counts game-time milliseconds (0..1) and only advances while
 * the match is unpaused, so the remaining wall-clock estimate divides by the
 * current game speed. Both values are already published in `GameStats`.
 */
export interface AgeAdvancementProgressView {
  readonly nextAge: Age;
  readonly targetName: string;
  readonly percent: number;
  readonly remainingSeconds: number;
  readonly remainingLabel: string;
  readonly valueText: string;
  readonly title: string;
}

export interface AgeAdvancementProgressInput {
  readonly nextAge: Age | null | undefined;
  readonly ageProgress: number | undefined;
  readonly gameSpeed?: number | undefined;
}

function clampProgress(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function normalizeSpeed(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 1;
}

export function formatAgeAdvancementTime(totalSeconds: number): string {
  const seconds = typeof totalSeconds === 'number' && Number.isFinite(totalSeconds)
    ? Math.max(0, Math.ceil(totalSeconds))
    : 0;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins <= 0) return `${secs}s`;
  return `${mins}m ${secs.toString().padStart(2, '0')}s`;
}

/**
 * Returns null unless the match is currently advancing toward a real age that
 * takes time to research. Guards the age key so a restored save with an
 * unknown age string cannot index prototype keys on AGE_CONFIGS.
 */
export function buildAgeAdvancementProgress(
  input: AgeAdvancementProgressInput,
): AgeAdvancementProgressView | null {
  if (!input.nextAge) return null;
  if (!Object.prototype.hasOwnProperty.call(AGE_CONFIGS, input.nextAge)) return null;
  const config = AGE_CONFIGS[input.nextAge];
  if (!config || !Number.isFinite(config.advancementTime) || config.advancementTime <= 0) {
    return null;
  }

  const progress = clampProgress(input.ageProgress);
  const speed = normalizeSpeed(input.gameSpeed);
  const remainingSeconds = Math.ceil(
    (config.advancementTime * (1 - progress)) / (1000 * speed),
  );
  // Floor so 100% only appears once the advancement has actually finished.
  const percent = Math.min(100, Math.floor(progress * 100 + 1e-9));
  const remainingLabel = formatAgeAdvancementTime(remainingSeconds);
  const targetName = config.name;

  return {
    nextAge: input.nextAge,
    targetName,
    percent,
    remainingSeconds,
    remainingLabel,
    valueText: `${targetName} ${percent}%, about ${remainingLabel} left at ${speed}× speed`,
    title: `Advancing to ${targetName}. Estimated ${remainingLabel} left at ${speed}× game speed.`,
  };
}
