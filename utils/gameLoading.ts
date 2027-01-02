export const GAME_LOADING_EVENTS = {
  PROGRESS: 'game-load-progress',
  COMPLETE: 'game-world-ready',
} as const;

const ASSET_PROGRESS_WEIGHT = 0.16;

export interface GameLoadProgressDetail {
  progress: number;
  phase: string;
  detail: string;
  processed?: number;
  total?: number;
  failed?: boolean;
}

export interface LoadingWorkProgress {
  processed: number;
  total: number;
  detail?: string;
}

export const INITIAL_GAME_LOAD_PROGRESS: GameLoadProgressDetail = {
  progress: 0,
  phase: 'Preparing realm',
  detail: 'Starting world generation',
};

const clampProgress = (progress: number): number => Math.min(1, Math.max(0, progress));

/**
 * MainScene's legacy Phaser loader still emits numeric 0..1 asset progress.
 * Assets are only the first part of startup, so map those events into the
 * first 16% instead of letting asset completion masquerade as world readiness.
 */
export const normalizeGameLoadProgress = (detail: unknown): GameLoadProgressDetail => {
  if (typeof detail === 'number') {
    const assetProgress = clampProgress(detail);
    return {
      progress: assetProgress * ASSET_PROGRESS_WEIGHT,
      phase: 'Loading assets',
      detail: assetProgress >= 1 ? 'Textures and sprites loaded' : 'Loading textures and sprites',
    };
  }

  if (detail && typeof detail === 'object') {
    const candidate = detail as Partial<GameLoadProgressDetail>;
    const progress = typeof candidate.progress === 'number' ? clampProgress(candidate.progress) : 0;
    return {
      progress,
      phase: candidate.phase || 'Preparing realm',
      detail: candidate.detail || 'Working…',
      processed: typeof candidate.processed === 'number' ? candidate.processed : undefined,
      total: typeof candidate.total === 'number' ? candidate.total : undefined,
      failed: candidate.failed === true || undefined,
    };
  }

  return INITIAL_GAME_LOAD_PROGRESS;
};

/**
 * A rejected world bootstrap is terminal for the current Phaser scene. Keep
 * it distinct from ordinary progress so the React shell can offer a clean
 * escape instead of presenting a permanently active 99% loading screen.
 */
export const createGameLoadFailureDetail = (error: unknown): GameLoadProgressDetail => ({
  progress: 0.99,
  phase: 'World generation failed',
  detail: error instanceof Error ? error.message : 'Unexpected startup error',
  failed: true,
});

export const LOADING_WATCHDOG_TIMEOUT_MS = 20_000;
export const LOADING_TIMEOUT_DETAIL =
  'World generation timed out after 20 seconds. Return to the main menu and try again.';

/**
 * The watchdog covers a match load that is actually on screen. On the main menu
 * `isGameLoading` stays true between matches, so arming it there would fire on
 * the menu and leave the next match with no timeout, or expire a fresh load
 * early with the time spent on the menu.
 */
export function shouldArmLoadingWatchdog(
  gameState: 'menu' | 'playing' | 'stress-test',
  isGameLoading: boolean,
): boolean {
  return isGameLoading && gameState !== 'menu';
}

/**
 * Marks a still-running load as failed when the watchdog expires. The failure
 * panel renders inside the loading screen, so the caller must keep the loading
 * flag set: clearing it unmounts the only recovery path and reveals the HUD
 * over a world that never finished building.
 */
export const resolveLoadingTimeout = (
  previous: GameLoadProgressDetail,
): GameLoadProgressDetail => previous.failed
  ? previous
  : {
      ...previous,
      progress: Math.max(previous.progress, 0.99),
      phase: 'World generation timed out',
      detail: LOADING_TIMEOUT_DETAIL,
      failed: true,
    };

export const dispatchGameLoadProgress = (detail: GameLoadProgressDetail): void => {
  window.dispatchEvent(new CustomEvent(GAME_LOADING_EVENTS.PROGRESS, { detail }));
};

export const dispatchGameLoadComplete = (): void => {
  window.dispatchEvent(new CustomEvent(GAME_LOADING_EVENTS.COMPLETE));
};

/** Yield to the browser so React can paint loading progress and input stays responsive. */
export const yieldToBrowser = (): Promise<void> => new Promise((resolve) => {
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => resolve());
    return;
  }
  setTimeout(resolve, 0);
});

/**
 * Consume incremental world-generation work while yielding whenever the
 * current main-thread slice exceeds the budget. A work item should be small
 * (normally one terrain/water row), which caps the longest blocking chunk.
 */
export async function runBudgetedWork(
  work: Iterator<LoadingWorkProgress>,
  onProgress?: (progress: LoadingWorkProgress) => void,
  yieldControl: () => Promise<void> = yieldToBrowser,
  budgetMs = 8,
  now: () => number = () => performance.now(),
): Promise<void> {
  let sliceStartedAt = now();
  let latest: LoadingWorkProgress | undefined;

  while (true) {
    const next = work.next();
    if (next.done) break;
    latest = next.value;

    if (now() - sliceStartedAt >= budgetMs) {
      onProgress?.(latest);
      await yieldControl();
      sliceStartedAt = now();
    }
  }

  if (latest) onProgress?.(latest);
}
