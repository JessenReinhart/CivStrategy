import { GameResult } from '../../types';

/**
 * Pause is a real simulation state, not a rendering artifact: `MainScene`
 * freezes `gameTime` while paused. The HUD needs that state so a paused game
 * never looks like a frozen or broken one, and mouse-only players need a way
 * back into the match.
 */
export interface PauseState {
  /** True while a live match owns the screen (false in menu, loading, result). */
  active: boolean;
  paused: boolean;
}

/** Window event that carries the authoritative pause state to the overlay. */
export const PAUSE_STATE_EVENT = 'civstrategy:pause-state';

/** Window event that asks the running match to toggle pause. */
export const TOGGLE_PAUSE_EVENT = 'civstrategy:toggle-pause';

const INACTIVE_PAUSE_STATE: PauseState = { active: false, paused: false };

let latestPauseState: PauseState = INACTIVE_PAUSE_STATE;

/** Last published state; the overlay reads it on mount to avoid a blank frame. */
export function currentPauseState(): PauseState {
  return latestPauseState;
}

export interface PauseSceneLike {
  isReady?: boolean;
  isPaused?: boolean;
  gameResult?: GameResult | string;
}

/**
 * A match owns pause only after its world reports ready and before the result
 * is final. The result screen freezes its own simulation, so a paused flag
 * there would describe a match that no longer accepts input.
 */
export function computePauseState(scene: PauseSceneLike): PauseState {
  const completed = scene.gameResult !== undefined && scene.gameResult !== GameResult.PLAYING;
  const active = scene.isReady === true && !completed;
  return { active, paused: active && scene.isPaused === true };
}

export function publishPauseState(state: PauseState): void {
  latestPauseState = state;
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<PauseState>(PAUSE_STATE_EVENT, { detail: state }));
}

export function subscribePauseState(listener: (state: PauseState) => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const handler = (event: Event) => listener((event as CustomEvent<PauseState>).detail);
  window.addEventListener(PAUSE_STATE_EVENT, handler);
  return () => window.removeEventListener(PAUSE_STATE_EVENT, handler);
}

export function requestTogglePause(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(TOGGLE_PAUSE_EVENT));
}

export interface PauseControlScene extends PauseSceneLike {
  events: {
    on(event: string, listener: () => void): void;
    off(event: string, listener: () => void): void;
    once(event: string, listener: () => void): void;
  };
  togglePause?(): void;
}

/**
 * Bridges the running scene to the React overlay that outlives the match.
 * State is compared per frame and only published on change, so an idle match
 * costs one boolean comparison and no React render.
 */
export function installPauseControl(
  scene: PauseControlScene,
  frameEvent: string = 'update',
  shutdownEvent: string = 'shutdown',
  destroyEvent: string = 'destroy',
): () => void {
  if (typeof window === 'undefined') return () => undefined;

  let published = computePauseState(scene);
  publishPauseState(published);

  const sync = (force: boolean = false): void => {
    const next = computePauseState(scene);
    if (!force && next.active === published.active && next.paused === published.paused) return;
    published = next;
    publishPauseState(next);
  };

  const toggle = (): void => {
    const state = computePauseState(scene);
    if (!state.active) return;
    scene.togglePause?.();
    sync(true);
  };

  const onFrame = () => sync();
  const dispose = () => {
    window.removeEventListener(TOGGLE_PAUSE_EVENT, toggle);
    scene.events.off(frameEvent, onFrame);
    scene.events.off(shutdownEvent, dispose);
    scene.events.off(destroyEvent, dispose);
    if (published.active || published.paused) {
      published = INACTIVE_PAUSE_STATE;
      publishPauseState(INACTIVE_PAUSE_STATE);
    }
  };

  window.addEventListener(TOGGLE_PAUSE_EVENT, toggle);
  scene.events.on(frameEvent, onFrame);
  scene.events.once(shutdownEvent, dispose);
  scene.events.once(destroyEvent, dispose);

  return dispose;
}
