import type { MainScene } from '../MainScene';
import { GameResult } from '../../types';
import type { Age } from '../../types';
import type { GameContext, GameSceneAccessor } from './GameContext';
import { checkSpatialDominance } from './DominanceControl';
import { publishMatchSummary } from './matchSummary';

/** Capabilities consumed by the progression coordinator. */
export interface ProgressionServices {
  /** True while a stress test is active (progression is skipped entirely). */
  readonly isStressMode: boolean;

  readonly session: {
    readonly isPlaying: boolean;
  };

  /** 1-second economy window capabilities. */
  readonly economy: {
    tick(): void;
    assignJobs(): void;
    /** Emit the authoritative HUD snapshot; used once when the match ends. */
    publishStats?(): void;
  };

  readonly research: {
    tick(dt: number): void;
  };

  readonly population: {
    tick(): void;
  };

  /** Victory/dominance evaluation (runs once per 1s window). */
  readonly victory: {
    check(): void;
  };

  /** Seasonal cadence. The scene owns the opaque (serialized) season timer
   *  value; the runtime reads/advances it through this capability. */
  readonly season: {
    readonly elapsed: number;
    setElapsed(ms: number): void;
    change(): void;
  };

  /** World-level cadence operations (respawn/garrison). */
  readonly world: {
    respawnGoldMines(now: number): void;
    fireGarrison(): void;
  };

  /** Save cadence. */
  readonly autoSave: {
    save(): void;
  };

  /** Age advancement progress ticking (per-frame while advancing). */
  readonly age: {
    readonly isAdvancing: boolean;
    readonly nextAge: Age | null;
    progress(dt: number): void;
  };
}

export type ProgressionSceneView = {
  stressTestConfig?: unknown;
  gameResult?: GameResult;
  isAdvancing?: boolean;
  nextAge?: Age | null;
  seasonTimer?: number;
  economySystem?: { tickEconomy(): void; assignJobs(): void; tickPopulation(): void; updateStats(): void };
  researchManager?: { tick(dt: number): void };
  checkWinLose?(): void;
  advanceSeason?(): void;
  respawnGoldMines?(now: number): void;
  fireGarrison?(): void;
  saveGame?(): void;
  advanceAgeProgress?(dt: number): void;
  gameContext?: GameContext;
  gameState?: unknown;
  events?: unknown;
};

function normalizeProgressionContext(
  contextOrScene: GameContext | MainScene | ProgressionSceneView | any, // eslint-disable-line @typescript-eslint/no-explicit-any
): GameContext {
  const raw = contextOrScene as ProgressionSceneView | undefined;
  return ('state' in (contextOrScene as GameContext) && (contextOrScene as GameContext).state
    ? (contextOrScene as GameContext)
    : (((raw as MainScene)?.gameContext as GameContext) ?? ({
        state: (raw as MainScene)?.gameState as GameContext['state'],
        entities: ((raw as any)?.entities ?? raw) as GameContext['entities'], // eslint-disable-line @typescript-eslint/no-explicit-any
        systems: ((raw as any)?.systems ?? raw) as GameContext['systems'], // eslint-disable-line @typescript-eslint/no-explicit-any
        events: (raw?.events ?? raw) as GameContext['events'],
        scene: raw as unknown as GameSceneAccessor,
      } as GameContext)));
}

/**
 * Builds progression services from the authoritative GameContext.
 * Decoupled from MainScene per Phase 8 GameContext migration.
 */
export function createProgressionServices(
  contextOrScene: GameContext | MainScene | ProgressionSceneView | any, // eslint-disable-line @typescript-eslint/no-explicit-any
): ProgressionServices {
  const context = normalizeProgressionContext(contextOrScene);
  const { systems, scene } = context;
  const legacyScene = scene as ProgressionSceneView;

  return {
    get isStressMode() {
      return !!legacyScene.stressTestConfig;
    },
    session: {
      get isPlaying() {
        return legacyScene.gameResult === GameResult.PLAYING;
      },
    },
    economy: {
      tick: () => (systems.economySystem ?? legacyScene.economySystem)!.tickEconomy(),
      assignJobs: () => (systems.economySystem ?? legacyScene.economySystem)!.assignJobs(),
      publishStats: () => {
        (systems.economySystem ?? legacyScene.economySystem)!.updateStats();
        publishMatchSummary(context);
      },
    },
    research: {
      tick: (dt) => (systems.researchManager ?? legacyScene.researchManager)!.tick(dt),
    },
    population: {
      tick: () => (systems.economySystem ?? legacyScene.economySystem)!.tickPopulation(),
    },
    victory: {
      check: () => {
        legacyScene.checkWinLose?.();
        checkSpatialDominance(context);
      },
    },
    season: {
      get elapsed() {
        return legacyScene.seasonTimer ?? 0;
      },
      setElapsed: (ms) => {
        if (legacyScene.seasonTimer !== undefined) legacyScene.seasonTimer = ms;
      },
      change: () => legacyScene.advanceSeason?.(),
    },
    world: {
      respawnGoldMines: (now) => legacyScene.respawnGoldMines?.(now),
      fireGarrison: () => legacyScene.fireGarrison?.(),
    },
    autoSave: {
      save: () => legacyScene.saveGame?.(),
    },
    age: {
      get isAdvancing() {
        return legacyScene.isAdvancing ?? false;
      },
      get nextAge() {
        return legacyScene.nextAge ?? null;
      },
      progress: (dt) => legacyScene.advanceAgeProgress?.(dt),
    },
  };
}