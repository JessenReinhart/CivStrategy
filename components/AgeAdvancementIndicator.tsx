import React from 'react';
import { Crown } from 'lucide-react';
import { GameResult, type Age } from '../types';
import { buildAgeAdvancementProgress } from '../game/runtime/AgeAdvancementProgressModel';

export interface AgeAdvancementIndicatorProps {
  nextAge: Age | null;
  ageProgress: number;
  gameSpeed?: number;
  gameResult?: GameResult;
}

/**
 * Compact HUD progress card shown only while an age advancement is in
 * research. The top-ribbon age button only changes state when advancement
 * starts and ends, so without this card a player waits two to three game
 * minutes for the next age with no visible progress.
 */
export const AgeAdvancementIndicator: React.FC<AgeAdvancementIndicatorProps> = React.memo(({
  nextAge,
  ageProgress,
  gameSpeed,
  gameResult,
}) => {
  if (gameResult !== undefined && gameResult !== GameResult.PLAYING) return null;
  const view = buildAgeAdvancementProgress({ nextAge, ageProgress, gameSpeed });
  if (!view) return null;

  return (
    <div
      data-testid="age-advancement-indicator"
      role="group"
      aria-label={`Age advancement: ${view.valueText}`}
      title={view.title}
      className="pointer-events-none fixed left-1/2 top-16 z-30 w-[min(272px,calc(100vw-2rem))] -translate-x-1/2 select-none"
    >
      <div className="rounded-md border border-amber-500/45 bg-[#1b1611]/92 px-3 py-2 shadow-[0_8px_24px_rgba(0,0,0,0.45)] backdrop-blur-md">
        <div className="flex items-center justify-between gap-2 text-[10px] font-bold uppercase tracking-[0.16em] text-amber-200">
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <Crown size={12} className="shrink-0 text-amber-300" aria-hidden="true" />
            <span className="truncate">Advancing to {view.targetName}</span>
          </span>
          <span className="shrink-0 tabular-nums text-stone-200" data-testid="age-advancement-percent">
            {view.percent}%
          </span>
        </div>
        <div
          className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/10"
          role="progressbar"
          aria-label={`${view.targetName} research progress`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={view.percent}
          aria-valuetext={`${view.percent}%, about ${view.remainingLabel} left`}
        >
          <div
            data-testid="age-advancement-fill"
            className="h-full rounded-full bg-amber-400 transition-[width] duration-1000 ease-linear"
            style={{ width: `${view.percent}%` }}
          />
        </div>
        <div className="mt-1 flex items-center justify-between gap-2 text-[9px] text-stone-400">
          <span className="truncate">Research in progress</span>
          <span className="shrink-0 tabular-nums text-stone-300" data-testid="age-advancement-remaining">
            {view.remainingLabel} left
          </span>
        </div>
      </div>
    </div>
  );
});
AgeAdvancementIndicator.displayName = 'AgeAdvancementIndicator';
