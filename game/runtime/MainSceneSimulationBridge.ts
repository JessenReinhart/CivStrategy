import type { MainScene } from '../MainScene';
import type { GameContext } from './GameContext';
import { SimulationRuntime } from './SimulationRuntime';
import { SimulationRuntimeHost } from './SimulationRuntimeHost';
import { createSimulationServices } from './SimulationServices';

/**
 * Builds the legacy MainScene adapter for the simulation runtime.
 *
 * Keeping this assembly in one module means the scene only needs to know
 * about the bridge when we perform the final wiring step.
 */
export function createMainSceneSimulationBridge(
  contextOrScene: GameContext | MainScene,
  profile: (label: string, work: () => void) => void,
): SimulationRuntimeHost {
  // Speed initialization is owned by MainScene (init/create + setGameSpeed).
  // This adapter only assembles the runtime; it must not force a divergent
  // speed/value side effect on load (T1).
  const context =
    (contextOrScene as MainScene).gameContext ??
    (contextOrScene as GameContext);

  return new SimulationRuntimeHost(
    new SimulationRuntime(),
    createSimulationServices(context),
    profile,
  );
}