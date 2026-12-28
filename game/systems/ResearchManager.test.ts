import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scenes: { Events: { SHUTDOWN: 'shutdown' } },
  },
}));

import { EVENTS, TECH_DEFS } from '../../constants';
import { Age, BuildingType, TechId } from '../../types';
import {
  handleResearchCompletedEvent,
  handleStartResearchEvent,
  type ResearchEventScene,
} from '../bootstrap/PlayerSceneBootstrap';
import { ResearchManager } from './ResearchManager';

const VILLAGE_TECH = Object.values(TECH_DEFS).find(
  (t) => t.requiredAge === Age.VILLAGE && t.prereqs.length === 0 && (t.cost.wood + t.cost.food + t.cost.gold) > 0,
)!;

function makeScene(overrides: Record<string, unknown> = {}) {
  return {
    resources: { wood: 500, food: 500, gold: 500 },
    events: { emit: vi.fn() },
    game: { events: { emit: vi.fn() } },
    ...overrides,
  };
}

describe('ResearchManager', () => {
  it('fast-paths tick() when idle and completes simultaneous multi-player research without skipping', () => {
    const scene = makeScene();
    const rm = new ResearchManager(scene as never);

    expect(rm.tick(16)).toBe(false);
    expect(scene.events.emit).not.toHaveBeenCalled();

    const aiResources = { wood: 500, food: 500, gold: 500 };
    expect(rm.tryStart(0, VILLAGE_TECH.id, Age.VILLAGE, VILLAGE_TECH.hostBuildingTypes[0])).toEqual({ ok: true });
    expect(
      rm.tryStart(1, VILLAGE_TECH.id, Age.VILLAGE, VILLAGE_TECH.hostBuildingTypes[0], null, aiResources),
    ).toEqual({ ok: true });

    expect(rm.tick(100)).toBe(true);
    expect(rm.getActive(0)?.remainingMs).toBe(VILLAGE_TECH.researchTimeMs - 100);
    expect(rm.getActive(1)?.remainingMs).toBe(VILLAGE_TECH.researchTimeMs - 100);

    expect(rm.tick(VILLAGE_TECH.researchTimeMs)).toBe(false);
    expect(rm.isCompleted(0, VILLAGE_TECH.id)).toBe(true);
    expect(rm.isCompleted(1, VILLAGE_TECH.id)).toBe(true);
    expect(scene.events.emit).toHaveBeenCalledWith(EVENTS.RESEARCH_COMPLETED, {
      playerId: 0,
      techId: VILLAGE_TECH.id,
    });
    expect(scene.events.emit).toHaveBeenCalledWith(EVENTS.RESEARCH_COMPLETED, {
      playerId: 1,
      techId: VILLAGE_TECH.id,
    });
  });

  it('ignores non-finite dt in tick() instead of corrupting remainingMs to NaN', () => {
    const scene = makeScene();
    const rm = new ResearchManager(scene as never);

    expect(rm.tryStart(0, VILLAGE_TECH.id, Age.VILLAGE, VILLAGE_TECH.hostBuildingTypes[0])).toEqual({ ok: true });
    const initialRemaining = rm.getActive(0)!.remainingMs;

    expect(rm.tick(Number.NaN)).toBe(true);
    expect(rm.tick(Number.POSITIVE_INFINITY)).toBe(true);
    expect(rm.tick(-50)).toBe(true);
    expect(rm.getActive(0)?.remainingMs).toBe(initialRemaining);
  });

  it('does not deduct player scene resources when an AI starts research without an explicit pool', () => {
    const scene = makeScene({ resources: { wood: 500, food: 500, gold: 500 } });
    const rm = new ResearchManager(scene as never);

    expect(rm.tryStart(1, VILLAGE_TECH.id, Age.VILLAGE, VILLAGE_TECH.hostBuildingTypes[0])).toEqual({ ok: true });
    expect(scene.resources).toEqual({ wood: 500, food: 500, gold: 500 });
  });

  it('validates affordability against an explicit resources pool for AI and player alike', () => {
    const scene = makeScene({ resources: { wood: 999, food: 999, gold: 999 } });
    const rm = new ResearchManager(scene as never);

    const brokeAi = { wood: 0, food: 0, gold: 0 };
    const aiResult = rm.tryStart(1, VILLAGE_TECH.id, Age.VILLAGE, VILLAGE_TECH.hostBuildingTypes[0], null, brokeAi);
    expect(aiResult.ok).toBe(false);
    expect(brokeAi).toEqual({ wood: 0, food: 0, gold: 0 });
    expect(rm.getActive(1)).toBeNull();

    const brokePlayerPool = { wood: 0, food: 0, gold: 0 };
    const playerResult = rm.tryStart(
      0,
      VILLAGE_TECH.id,
      Age.VILLAGE,
      VILLAGE_TECH.hostBuildingTypes[0],
      null,
      brokePlayerPool,
    );
    expect(playerResult.ok).toBe(false);
    expect(rm.getActive(0)).toBeNull();
  });

  it('validates and spends from scene.gameState when present and refunds escrow on cancel', () => {
    const stateResources = { wood: 500, food: 500, gold: 500 };
    const spendResources = vi.fn((cost: { wood: number; food: number; gold: number }) => {
      stateResources.wood -= cost.wood;
      stateResources.food -= cost.food;
      stateResources.gold -= cost.gold;
    });
    const addResources = vi.fn((cost: { wood: number; food: number; gold: number }) => {
      stateResources.wood += cost.wood;
      stateResources.food += cost.food;
      stateResources.gold += cost.gold;
    });
    const scene = makeScene({
      resources: { wood: 0, food: 0, gold: 0 }, // stale legacy field; gameState is authoritative
      gameState: {
        getSnapshot: () => ({ resources: stateResources }),
        spendResources,
        addResources,
      },
    });
    const rm = new ResearchManager(scene as never);

    expect(rm.tryStart(0, VILLAGE_TECH.id, Age.VILLAGE, VILLAGE_TECH.hostBuildingTypes[0])).toEqual({ ok: true });
    expect(spendResources).toHaveBeenCalledWith(VILLAGE_TECH.cost);
    expect(rm.cancel(0)).toBe(true);
    expect(addResources).toHaveBeenCalledWith(VILLAGE_TECH.cost);
    expect(stateResources).toEqual({ wood: 500, food: 500, gold: 500 });
  });

  it('clamps non-finite or out-of-range remainingMs and filters invalid/completed save entries', () => {
    const rm = new ResearchManager(makeScene() as never);

    rm.setActiveResearch(0, VILLAGE_TECH.id, Number.NaN);
    expect(rm.getActive(0)?.remainingMs).toBe(VILLAGE_TECH.researchTimeMs);

    rm.setActiveResearch(0, VILLAGE_TECH.id, -500);
    expect(rm.getActive(0)?.remainingMs).toBe(1);

    rm.setActiveResearch(0, VILLAGE_TECH.id, VILLAGE_TECH.researchTimeMs * 10);
    expect(rm.getActive(0)?.remainingMs).toBe(VILLAGE_TECH.researchTimeMs);

    // Filter unknown tech IDs and ignore active restoration for already-completed techs
    rm.clearActiveResearch(0);
    rm.setCompleted(0, [VILLAGE_TECH.id, 'bogus_tech_id' as TechId]);
    expect(rm.getCompleted(0)).toEqual([VILLAGE_TECH.id]);
    rm.setActiveResearch(0, VILLAGE_TECH.id, 1000);
    expect(rm.getActive(0)).toBeNull();
  });

  it('rejects Object.prototype tech keys and recovers from corrupted NaN active remainingMs', () => {
    const rm = new ResearchManager(makeScene() as never);
    const protoTech = 'toString' as TechId;

    expect(rm.tryStart(0, protoTech, Age.VILLAGE, VILLAGE_TECH.hostBuildingTypes[0])).toEqual({
      ok: false,
      reason: 'Unknown tech',
    });

    rm.setCompleted(0, [protoTech, 'constructor' as TechId, VILLAGE_TECH.id]);
    expect(rm.getCompleted(0)).toEqual([VILLAGE_TECH.id]);
    expect(() => rm.rebuildSnapshotPublic(0)).not.toThrow();

    rm.setActiveResearch(0, protoTech, 1_000);
    expect(rm.getActive(0)).toBeNull();

    // Corrupted NaN remainingMs on an active research recovers to totalMs instead of soft-locking
    rm.setCompleted(0, []);
    expect(rm.tryStart(0, VILLAGE_TECH.id, Age.VILLAGE, VILLAGE_TECH.hostBuildingTypes[0])).toEqual({ ok: true });
    rm.getActive(0)!.remainingMs = Number.NaN;
    expect(rm.tick(100)).toBe(true);
    expect(rm.getActive(0)?.remainingMs).toBe(VILLAGE_TECH.researchTimeMs - 100);
  });
});

describe('PlayerSceneBootstrap research event handlers', () => {
  function makeBuilding(type: BuildingType, data: Record<string, unknown> = {}) {
    const values: Record<string, unknown> = {
      def: { type },
      owner: 0,
      hp: 500,
      constructionComplete: true,
      ...data,
    };
    return {
      active: true,
      getData: (key: string) => values[key],
    };
  }

  function makeBootstrapScene(
    tryStartResult: { ok: true } | { ok: false; reason: string },
    buildings: Array<ReturnType<typeof makeBuilding>> = [makeBuilding(BuildingType.TOWN_CENTER)],
  ): ResearchEventScene {
    return {
      currentAge: Age.VILLAGE,
      researchManager: { tryStart: vi.fn(() => tryStartResult) },
      economySystem: { updateStats: vi.fn() },
      feedbackSystem: {
        addNotification: vi.fn(),
        notifyResearchComplete: vi.fn(),
      },
      cameras: { main: { scrollX: 100, scrollY: 200, width: 800, height: 600 } },
      proceduralSound: { playResearchComplete: vi.fn() },
      buildings: { getChildren: () => buildings },
    };
  }

  it('updates stats on successful research start and surfaces warning toast on failure', () => {
    const okScene = makeBootstrapScene({ ok: true });
    expect(handleStartResearchEvent(okScene, VILLAGE_TECH.id)).toBe(true);
    expect(okScene.economySystem.updateStats).toHaveBeenCalledTimes(1);
    expect(okScene.feedbackSystem.addNotification).not.toHaveBeenCalled();

    const failScene = makeBootstrapScene({ ok: false, reason: 'Need 50 gold more' });
    expect(handleStartResearchEvent(failScene, VILLAGE_TECH.id)).toBe(false);
    expect(failScene.economySystem.updateStats).not.toHaveBeenCalled();
    expect(failScene.feedbackSystem.addNotification).toHaveBeenCalledWith('Need 50 gold more', 'warning', 3500);
  });

  it('starts research only on a finished host building the player owns', () => {
    const okScene = makeBootstrapScene({ ok: true }, [makeBuilding(BuildingType.BARRACKS)]);
    expect(handleStartResearchEvent(okScene, TechId.IRON_WORKING)).toBe(true);
    expect(okScene.researchManager.tryStart).toHaveBeenCalledWith(
      0,
      TechId.IRON_WORKING,
      Age.VILLAGE,
      BuildingType.BARRACKS,
    );

    const townCenterOnly = makeBootstrapScene({ ok: true }, [makeBuilding(BuildingType.TOWN_CENTER)]);
    expect(handleStartResearchEvent(townCenterOnly, TechId.IRON_WORKING)).toBe(false);
    expect(townCenterOnly.researchManager.tryStart).not.toHaveBeenCalled();
    expect(townCenterOnly.feedbackSystem.addNotification).toHaveBeenCalledWith(
      'Iron Working requires a completed Barracks.',
      'warning',
      3500,
    );
    expect(townCenterOnly.economySystem.updateStats).not.toHaveBeenCalled();
  });

  it('rejects research when the host building is enemy-owned, unfinished, or destroyed', () => {
    const scene = makeBootstrapScene({ ok: true }, [
      makeBuilding(BuildingType.CATHEDRAL, { owner: 1 }),
      makeBuilding(BuildingType.CATHEDRAL, { constructionComplete: false }),
      makeBuilding(BuildingType.CATHEDRAL, { hp: 0 }),
    ]);
    expect(handleStartResearchEvent(scene, TechId.CIVIL_SERVICE)).toBe(false);
    expect(scene.researchManager.tryStart).not.toHaveBeenCalled();
    expect(scene.feedbackSystem.addNotification).toHaveBeenCalledWith(
      'Civil Service requires a completed Cathedral.',
      'warning',
      3500,
    );

    const empty = makeBootstrapScene({ ok: true }, []);
    expect(handleStartResearchEvent(empty, TechId.CIVIL_SERVICE)).toBe(false);
    expect(empty.feedbackSystem.addNotification).toHaveBeenCalledWith(
      'Civil Service requires a completed Cathedral.',
      'warning',
      3500,
    );
  });

  it('accepts any listed host building and names all options in the warning', () => {
    const fortified = makeBootstrapScene({ ok: true }, [makeBuilding(BuildingType.TOWN_CENTER)]);
    expect(handleStartResearchEvent(fortified, TechId.FORTIFICATION)).toBe(true);
    expect(fortified.researchManager.tryStart).toHaveBeenCalledWith(
      0,
      TechId.FORTIFICATION,
      Age.VILLAGE,
      BuildingType.TOWN_CENTER,
    );

    const missing = makeBootstrapScene({ ok: true }, [makeBuilding(BuildingType.HOUSE)]);
    expect(handleStartResearchEvent(missing, TechId.FORTIFICATION)).toBe(false);
    expect(missing.feedbackSystem.addNotification).toHaveBeenCalledWith(
      'Fortification requires a completed Barracks or Town Center.',
      'warning',
      3500,
    );
  });

  it('notifies and plays research complete chime only for the player (ignores enemy AI completions)', () => {
    const scene = makeBootstrapScene({ ok: true });

    handleResearchCompletedEvent(scene, { playerId: 1, techId: VILLAGE_TECH.id as TechId });
    expect(scene.feedbackSystem.notifyResearchComplete).not.toHaveBeenCalled();
    expect(scene.proceduralSound.playResearchComplete).not.toHaveBeenCalled();
    expect(scene.economySystem.updateStats).not.toHaveBeenCalled();

    handleResearchCompletedEvent(scene, { playerId: 0, techId: VILLAGE_TECH.id as TechId });
    expect(scene.feedbackSystem.notifyResearchComplete).toHaveBeenCalledWith(VILLAGE_TECH.name);
    expect(scene.proceduralSound.playResearchComplete).toHaveBeenCalledWith(500, 500);
    expect(scene.economySystem.updateStats).toHaveBeenCalledTimes(1);
  });
});
