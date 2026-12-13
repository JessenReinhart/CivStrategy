import type { MainScene } from '../MainScene';
import type { GameContext, GameSceneAccessor } from './GameContext';

/** Capabilities consumed by the world coordinator. */
export interface WorldServices {
  /** Null on non-infinite maps or in stress mode. */
  readonly infiniteMap: { update(): void } | null;

  /** Null in stress mode. */
  readonly minimap: { update(): void } | null;

  /** Null when fog of war is disabled or in stress mode. */
  readonly fogOfWar: { update(): void } | null;

  /** Optional Living City terrain update (emergent roads + seasonal tint); null in stress mode. */
  readonly terrain?: { update?(now: number): void } | null;
}

export type WorldSceneView = {
  stressTestConfig?: unknown;
  infiniteMapSystem?: WorldServices['infiniteMap'];
  minimapSystem?: WorldServices['minimap'];
  fogOfWar?: WorldServices['fogOfWar'];
  terrainSystem?: WorldServices['terrain'];
  gameContext?: GameContext;
  gameState?: unknown;
  events?: unknown;
};

function normalizeWorldContext(
  contextOrScene: GameContext | MainScene | WorldSceneView | any, // eslint-disable-line @typescript-eslint/no-explicit-any
): GameContext {
  const raw = contextOrScene as WorldSceneView | undefined;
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
 * Builds world services from the authoritative GameContext.
 * Decoupled from MainScene per Phase 8 GameContext migration.
 */
export function createWorldServices(
  contextOrScene: GameContext | MainScene | WorldSceneView | any, // eslint-disable-line @typescript-eslint/no-explicit-any
): WorldServices {
  const context = normalizeWorldContext(contextOrScene);
  const { systems, scene } = context;
  const legacyScene = scene as WorldSceneView;
  const isStress = () => !!legacyScene.stressTestConfig;

  return {
    get infiniteMap() {
      const system = systems.infiniteMapSystem ?? legacyScene.infiniteMapSystem ?? null;
      return isStress() ? null : system;
    },
    get minimap() {
      const system = systems.minimapSystem ?? legacyScene.minimapSystem ?? null;
      return isStress() ? null : system;
    },
    get fogOfWar() {
      const system = systems.fogOfWar ?? legacyScene.fogOfWar ?? null;
      return isStress() ? null : system;
    },
    get terrain() {
      const system = systems.terrainSystem ?? legacyScene.terrainSystem ?? null;
      return isStress() ? null : system;
    },
  };
}
