import React, { useEffect, useState } from 'react';
import {
  currentPauseState,
  requestTogglePause,
  subscribePauseState,
  type PauseState,
} from '../game/runtime/pauseState';
import { installPauseSpaceKeyGuard } from '../utils/pauseSpaceKeyGuard';

export interface PauseIndicatorProps {
  state: PauseState;
  onToggle: () => void;
}

/**
 * Live match only: a compact pause button while running, and an unmissable
 * paused card while frozen. Pause is otherwise keyboard-only (Space), so this
 * is also the mouse-only way back into the match.
 */
export const PauseIndicator: React.FC<PauseIndicatorProps> = React.memo(({ state, onToggle }) => {
  if (!state.active) return null;

  if (!state.paused) {
    return (
      <div className="fixed right-4 top-1/2 -translate-y-1/2 z-[65] pointer-events-none">
        <button
          type="button"
          onClick={onToggle}
          title="Pause the match (Space)"
          aria-label="Pause the match"
          className="pointer-events-auto flex items-center gap-1.5 rounded-md border border-stone-500/40 bg-stone-950/85 px-2.5 py-2 text-[10px] font-bold uppercase tracking-[0.16em] text-stone-300 shadow-lg backdrop-blur-md transition-colors hover:border-amber-400/50 hover:text-amber-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
          style={{ fontFamily: "'Inter', sans-serif" }}
        >
          <span aria-hidden="true" className="text-[11px] leading-none tracking-normal">II</span>
          Pause
        </button>
      </div>
    );
  }

  return (
    <div className="fixed right-4 top-1/2 -translate-y-1/2 z-[65] pointer-events-none">
      <div
        data-testid="paused-indicator"
        role="status"
        aria-live="polite"
        className="pointer-events-auto w-[168px] rounded-lg border border-amber-500/45 p-4 text-center shadow-[0_0_40px_rgba(0,0,0,0.55)]"
        style={{
          background: 'linear-gradient(160deg, rgba(38,31,24,0.96) 0%, rgba(20,17,14,0.96) 100%)',
          backdropFilter: 'blur(10px)',
        }}
      >
        <div className="text-[10px] uppercase tracking-[0.28em] text-amber-400/80">Simulation</div>
        <div className="mt-0.5 text-lg font-bold tracking-[0.2em] text-dust-white" style={{ fontFamily: 'Cinzel, serif' }}>
          PAUSED
        </div>
        <p className="mt-1 text-[10px] leading-snug text-stone-400">The world is frozen. Orders wait until you resume.</p>
        <button
          type="button"
          onClick={onToggle}
          className="mt-3 w-full rounded border border-emerald-400/60 bg-emerald-500/10 px-2 py-1.5 text-[10px] font-bold uppercase tracking-[0.16em] text-emerald-300 transition-colors hover:bg-emerald-500/20 hover:text-emerald-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300"
          style={{ fontFamily: "'Inter', sans-serif" }}
        >
          Resume <span className="normal-case tracking-normal text-stone-400">(Space)</span>
        </button>
      </div>
    </div>
  );
});
PauseIndicator.displayName = 'PauseIndicator';

/**
 * Mounted beside the app because the match session mounts and unmounts Phaser
 * inside it; the pause state reaches this overlay through window events.
 */
export const PauseControl: React.FC = React.memo(() => {
  const [state, setState] = useState<PauseState>(() => currentPauseState());

  useEffect(() => subscribePauseState(setState), []);

  // Space pauses the match, but it also clicks whatever HUD control has focus.
  // While a match is live, route Space on a focused control through the pause toggle.
  useEffect(() => {
    if (!state.active) return;
    return installPauseSpaceKeyGuard({ onToggle: requestTogglePause });
  }, [state.active]);

  return <PauseIndicator state={state} onToggle={requestTogglePause} />;
});
PauseControl.displayName = 'PauseControl';
