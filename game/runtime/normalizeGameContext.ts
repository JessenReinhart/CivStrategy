import type { MainScene } from '../MainScene';
import type { GameContext } from './GameContext';
import { EntityRegistryService } from './EntityRegistryService';
import { SystemRegistry } from './SystemRegistry';
import type { GameStateService } from './GameStateService';

function createFallbackSystems(raw: any): SystemRegistry { // eslint-disable-line @typescript-eslint/no-explicit-any
  const registry = new SystemRegistry();
  return new Proxy(registry, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && prop.startsWith('get')) {
        const systemKey = prop.charAt(3).toLowerCase() + prop.slice(4);
        return () =>
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (target as any)[systemKey] ??
          raw?.[systemKey] ??
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (typeof (target as any)[prop] === 'function' ? (target as any)[prop]() : undefined);
      }
      return Reflect.get(target, prop, receiver) ?? raw?.[prop];
    },
  });
}

function createFallbackEntities(raw: any): EntityRegistryService { // eslint-disable-line @typescript-eslint/no-explicit-any
  const registry = new EntityRegistryService();
  return new Proxy(registry, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && prop.startsWith('get')) {
        const entityKey = prop.charAt(3).toLowerCase() + prop.slice(4);
        return () =>
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (target as any)[entityKey] ??
          raw?.[entityKey] ??
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (typeof (target as any)[prop] === 'function' ? (target as any)[prop]() : undefined);
      }
      return Reflect.get(target, prop, receiver) ?? raw?.[prop];
    },
  });
}

function createFallbackState(raw: any): GameStateService { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (raw?.gameState && typeof raw.gameState.getSnapshot === 'function') {
    return raw.gameState;
  }
  return {
    getSnapshot: () => ({
      resources: raw?.resources ?? { wood: 0, food: 0, gold: 0 },
      population: raw?.population ?? 0,
      maxPopulation: raw?.maxPopulation ?? 0,
      happiness: raw?.happiness ?? 50,
      taxRate: raw?.taxRate ?? 0,
      peacefulMode: raw?.peacefulMode ?? false,
      treatyLength: raw?.treatyLength ?? 0,
      dominanceProgress: raw?.dominanceProgress ?? 0,
      playerTerritoryPercent: raw?.playerTerritoryPercent ?? 0,
      faction: raw?.faction,
      enemyFaction: raw?.enemyFaction,
      mapMode: raw?.mapMode,
      bloomIntensity: raw?.bloomIntensity,
      currentAge: raw?.currentAge,
      ageProgress: raw?.ageProgress,
      nextAge: raw?.nextAge,
      gameResult: raw?.gameResult,
      victoryType: raw?.victoryType,
      mapSeed: raw?.mapSeed,
      gameSpeed: raw?.gameSpeed,
      gameTime: raw?.gameTime ?? 0,
      currentSeason: raw?.currentSeason,
    }),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    addResources: (partial: any) => {
      if (raw?.gameState?.addResources) {
        raw.gameState.addResources(partial);
      } else if (raw?.resources) {
        if (partial.wood) raw.resources.wood = (raw.resources.wood ?? 0) + partial.wood;
        if (partial.food) raw.resources.food = (raw.resources.food ?? 0) + partial.food;
        if (partial.gold) raw.resources.gold = (raw.resources.gold ?? 0) + partial.gold;
      }
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    spendResources: (partial: any) => {
      if (raw?.gameState?.spendResources) {
        return raw.gameState.spendResources(partial);
      }
      if (raw?.resources) {
        if (partial.wood) raw.resources.wood -= partial.wood;
        if (partial.food) raw.resources.food -= partial.food;
        if (partial.gold) raw.resources.gold -= partial.gold;
      }
      return true;
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    setResources: (val: any) => {
      if (raw?.gameState?.setResources) raw.gameState.setResources(val);
      else if (raw) raw.resources = val;
    },
    setHappiness: (val: number) => {
      if (raw?.gameState?.setHappiness) raw.gameState.setHappiness(val);
      else if (raw) raw.happiness = val;
    },
    setPopulation: (val: number) => {
      if (raw?.gameState?.setPopulation) raw.gameState.setPopulation(val);
      else if (raw) raw.population = val;
    },
    setMaxPopulation: (val: number) => {
      if (raw?.gameState?.setMaxPopulation) raw.gameState.setMaxPopulation(val);
      else if (raw) raw.maxPopulation = val;
    },
    setGameSpeed: (val: number) => {
      if (raw?.gameState?.setGameSpeed) raw.gameState.setGameSpeed(val);
      else if (raw) raw.gameSpeed = val;
    },
    setGameTime: (val: number) => {
      if (raw?.gameState?.setGameTime) raw.gameState.setGameTime(val);
      else if (raw) raw.gameTime = val;
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    setCurrentSeason: (val: any) => {
      if (raw?.gameState?.setCurrentSeason) raw.gameState.setCurrentSeason(val);
      else if (raw) raw.currentSeason = val;
    },
  } as unknown as GameStateService;
}

/**
 * Accepts a GameContext or a legacy object that structurally carries the
 * runtime services (a MainScene, a Partial<GameContext>, or a test mock).
 * Returns a normalized GameContext<MainScene>.
 *
 * This is the single normalization idiom used by the Phase 8 migration so
 * every system/service resolves `state`, `entities`, `systems`, `events` and
 * `scene` identically from whatever it was handed.
 */
export function normalizeGameContext(
  contextOrScene: GameContext<MainScene> | MainScene | Partial<GameContext> | any, // eslint-disable-line @typescript-eslint/no-explicit-any
): GameContext<MainScene> {
  const raw = contextOrScene as Partial<GameContext> | undefined;

  if (raw && 'state' in raw && raw.state && typeof raw.state.getSnapshot === 'function') {
    return raw as GameContext<MainScene>;
  }

  const asScene = raw as MainScene | undefined;
  if (typeof asScene?.getGameContext === 'function') {
    return asScene.getGameContext();
  }

  const gameContext = asScene?.gameContext as GameContext<MainScene> | undefined;
  if (gameContext) {
    return gameContext;
  }

  const rawObj = (asScene ?? raw) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
  const events = asScene?.events ?? raw?.events ?? rawObj?.events ?? {
    on: () => {},
    off: () => {},
    emit: () => {},
    once: () => {},
  };

  return {
    state: createFallbackState(rawObj),
    entities: createFallbackEntities(rawObj),
    systems: createFallbackSystems(rawObj),
    events: events as GameContext<MainScene>['events'],
    scene: rawObj as unknown as MainScene,
  } as GameContext<MainScene>;
}
