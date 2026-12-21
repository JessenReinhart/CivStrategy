import type Phaser from 'phaser';
import type { MainScene } from '../MainScene';
import type { GameContext, GameSceneAccessor } from './GameContext';
import { GameResult } from '../../types';
import { UrbanWarfareOverlaySystem } from '../systems/UrbanWarfareOverlaySystem';
import { applySkirmishKite } from './skirmishKite';

/** Capabilities consumed by the simulation coordinator. */
export interface SimulationServices {
  /**
   * Match session gate. A decided result makes the battle history, so the
   * coordinator must stop advancing world actors behind the result banner.
   */
  readonly session: {
    readonly isPlaying: boolean;
  };

  readonly spatial: {
    readonly shouldUpdate: boolean;
    updateUnitSpatialHash(): void;
  };

  readonly villagers: {
    update(time: number, delta: number): void;
  };

  readonly animals: {
    update(time: number, delta: number): void;
  };

  readonly liquidCombat: {
    precompute(): void;
  };

  readonly units: {
    update(time: number, delta: number): void;
  };

  readonly skirmishKite?: {
    apply(now: number, dt: number): void;
  };

  readonly squads: {
    syncPositions(): void;
    update(delta: number): void;
  };

  readonly urbanWarfareOverlay?: {
    update(time: number): void;
  };
}

export type SimulationSceneView = {
  stressTestConfig?: unknown;
  updateUnitSpatialHash?(): void;
  units?: Phaser.GameObjects.Group;
  villagerSystem?: SimulationServices['villagers'];
  animalSystem?: SimulationServices['animals'];
  liquidCombat?: SimulationServices['liquidCombat'];
  unitSystem?: SimulationServices['units'];
  squadSystem?: SimulationServices['squads'];
  gameContext?: GameContext;
  gameState?: unknown;
  events?: unknown;
};

function normalizeSimulationContext(
  contextOrScene: GameContext | MainScene | SimulationSceneView | any, // eslint-disable-line @typescript-eslint/no-explicit-any
): GameContext {
  const raw = contextOrScene as SimulationSceneView | undefined;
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
 * Builds simulation services from the authoritative GameContext.
 * Decoupled from MainScene per Phase 8 GameContext migration.
 */
export function createSimulationServices(
  contextOrScene: GameContext | MainScene | SimulationSceneView | any, // eslint-disable-line @typescript-eslint/no-explicit-any
): SimulationServices {
  const context = normalizeSimulationContext(contextOrScene);
  const { entities, systems, scene } = context;
  const legacyScene = scene as SimulationSceneView;
  const urbanWarfareOverlay = new UrbanWarfareOverlaySystem(context);

  return {
    session: {
      // Only an explicit decided result stops the world. Lightweight hosts and
      // pre-bootstrap frames have no result yet and must keep simulating.
      get isPlaying() {
        const result = context.state?.getSnapshot?.().gameResult
          ?? (context.scene as { gameResult?: GameResult } | undefined)?.gameResult;
        return result === undefined || result === GameResult.PLAYING;
      },
    },
    spatial: {
      get shouldUpdate() {
        const unitsGroup = entities.units ?? legacyScene.units;
        const unitCount = unitsGroup ? unitsGroup.getLength() : 0;
        return !legacyScene.stressTestConfig || unitCount < 2000;
      },
      updateUnitSpatialHash: () => {
        legacyScene.updateUnitSpatialHash?.();
      },
    },
    villagers: systems.villagerSystem ?? legacyScene.villagerSystem!,
    animals: systems.animalSystem ?? legacyScene.animalSystem!,
    liquidCombat: systems.liquidCombat ?? legacyScene.liquidCombat!,
    units: systems.unitSystem ?? legacyScene.unitSystem!,
    skirmishKite: {
      apply: (now: number, dt: number) => applySkirmishKite(context, now, dt),
    },
    squads: systems.squadSystem ?? legacyScene.squadSystem!,
    urbanWarfareOverlay,
  };
}
