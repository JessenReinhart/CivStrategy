import React, { useEffect, useState } from 'react';
import type Phaser from 'phaser';
import { Season } from '../types';
import {
  buildSeasonalClockViewModel,
  type SeasonalClockSnapshot,
} from '../game/runtime/SeasonalClockModel';

interface GameTimeIndicatorProps {
  gameInstance: Phaser.Game | null;
}

const EMPTY_CLOCK: SeasonalClockSnapshot = {
  hour: 8,
  sunElevation: 0.5,
  sunIntensity: 0.5,
  season: Season.SUMMER,
  seasonTimerMs: 0,
  gameTimeMs: 0,
};

export const GameTimeIndicatorView: React.FC<{ snapshot: SeasonalClockSnapshot }> = React.memo(({ snapshot }) => {
  const vm = buildSeasonalClockViewModel(snapshot);
  const seasonPct = Math.round(vm.seasonProgress * 100);

  return (
    <div
      data-testid="game-time-indicator"
      role="group"
      data-season={vm.season}
      data-winter-approaching={vm.winterApproaching ? 'true' : 'false'}
      className="hud-clock absolute top-6 left-6 z-30 pointer-events-none select-none flex flex-col justify-center w-[156px]"
      aria-label={vm.ariaLabel}
      title={vm.tooltipTitle}
    >
      <div className="text-[9px] font-semibold uppercase tracking-[0.16em] text-[#7b7c77] flex items-center gap-1.5 leading-none select-none">
        <span>{vm.daypart}</span>
        <span>•</span>
        <span>{vm.daylight ? `${vm.sunPercent}% SUN` : 'MOONLIT'}</span>
      </div>

      <div className="flex items-baseline justify-between gap-2 my-1">
        <div className="text-[22px] font-bold tracking-tight text-[#f3f3f1] font-sans leading-none tabular-nums select-none">
          {vm.formattedTime}
        </div>
        <div
          data-testid="game-season-label"
          className={`text-[10px] font-semibold uppercase tracking-[0.12em] leading-none tabular-nums ${vm.palette.labelClass}`}
        >
          Y{vm.year} · {vm.seasonLabel}
        </div>
      </div>

      <div className="relative w-full h-[2px] bg-[#625c51]/60 rounded-full mt-0.5">
        <div className="absolute left-1/4 top-1/2 -translate-y-1/2 w-px h-1 bg-white/25" />
        <div className="absolute left-1/2 top-1/2 -translate-y-1/2 w-px h-1 bg-amber-200/35" />
        <div className="absolute left-3/4 top-1/2 -translate-y-1/2 w-px h-1 bg-white/25" />
        <div
          className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-1.5 h-1.5 rounded-full bg-[#fff1c2] shadow-[0_0_8px_#ffe494,0_0_2px_#fff] transition-[left] duration-150 ease-linear"
          style={{ left: `${vm.dayProgress * 100}%` }}
        />
      </div>

      <div className="flex justify-between text-[7px] font-mono text-[#727270] tracking-wider mt-1 select-none">
        <span>00</span>
        <span>06</span>
        <span>12</span>
        <span>18</span>
        <span>24</span>
      </div>

      <div className="mt-1.5 flex flex-col gap-1">
        <div
          className="relative w-full h-[3px] bg-white/10 rounded-full overflow-hidden"
          role="progressbar"
          aria-label={`${vm.seasonLabel} progress`}
          aria-valuenow={seasonPct}
          aria-valuetext={vm.seasonProgressValueText}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            data-testid="season-progress-fill"
            className={`h-full rounded-full transition-[width] duration-200 ease-linear ${vm.palette.barClass}`}
            style={{ width: `${seasonPct}%` }}
          />
        </div>
        <div className="flex items-center justify-between gap-1 text-[8px] leading-none tracking-wide">
          <span data-testid="season-modifier-cue" className={vm.palette.cueClass}>
            {vm.seasonCue}
          </span>
          <span className="font-mono text-[#727270] tabular-nums">
            {vm.nextSeasonLabel.slice(0, 3)} {vm.formattedSeasonRemaining}
          </span>
        </div>
      </div>
    </div>
  );
});
GameTimeIndicatorView.displayName = 'GameTimeIndicatorView';

export const GameTimeIndicator: React.FC<GameTimeIndicatorProps> = React.memo(({ gameInstance }) => {
  const [clock, setClock] = useState<SeasonalClockSnapshot>(EMPTY_CLOCK);

  useEffect(() => {
    if (!gameInstance) return;

    const sync = () => {
      const scene = gameInstance.scene.getScene('MainScene') as Phaser.Scene & {
        dayNightSystem?: {
          getState?: () => { hour: number; sunElevation: number; sunIntensity: number };
        };
        currentSeason?: Season;
        seasonTimer?: number;
        gameTime?: number;
      };
      const state = scene?.dayNightSystem?.getState?.();
      if (!state) return;

      const nextSeason = scene.currentSeason ?? Season.SUMMER;
      const nextSeasonTimer = typeof scene.seasonTimer === 'number' ? scene.seasonTimer : 0;
      const nextGameTime = typeof scene.gameTime === 'number' ? scene.gameTime : 0;

      setClock((previous) => {
        if (
          Math.abs(previous.hour - state.hour) < 0.002
          && Math.abs(previous.sunElevation - state.sunElevation) < 0.004
          && Math.abs(previous.sunIntensity - state.sunIntensity) < 0.004
          && previous.season === nextSeason
          && Math.abs((previous.seasonTimerMs ?? 0) - nextSeasonTimer) < 500
          && Math.abs((previous.gameTimeMs ?? 0) - nextGameTime) < 1000
        ) {
          return previous;
        }
        return {
          hour: state.hour,
          sunElevation: state.sunElevation,
          sunIntensity: state.sunIntensity,
          season: nextSeason,
          seasonTimerMs: nextSeasonTimer,
          gameTimeMs: nextGameTime,
        };
      });
    };

    sync();
    const timer = window.setInterval(sync, 125);
    return () => window.clearInterval(timer);
  }, [gameInstance]);

  return <GameTimeIndicatorView snapshot={clock} />;
});
GameTimeIndicator.displayName = 'GameTimeIndicator';
