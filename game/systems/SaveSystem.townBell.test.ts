import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Math: {
      Vector2: class {
        constructor(public x = 0, public y = 0) {}
      },
    },
  },
}));

import {
  Age,
  FactionType,
  GameResult,
  MapMode,
  MapPreset,
  MapSize,
  Season,
  type SaveGame,
} from '../../types';
import { deserializeGame, serializeGame } from './SaveSystem';

function makeMinimalScene(villagerSystem: Record<string, unknown>) {
  return {
    mapSeed: 123,
    mapSize: MapSize.MEDIUM,
    mapPreset: MapPreset.STANDARD,
    mapMode: MapMode.FIXED,
    playerFaction: FactionType.ROMANS,
    enemyFaction: FactionType.ROMANS,
    peacefulMode: false,
    treatyLength: 0,
    gameTime: 5000,
    currentAge: Age.VILLAGE,
    ageProgress: 0,
    isAdvancing: false,
    nextAge: null,
    currentSeason: Season.SUMMER,
    seasonTimer: 0,
    resources: { wood: 100, food: 100, gold: 100 },
    population: 1,
    happiness: 80,
    gameSpeed: 1,
    taxRate: 0,
    bloomIntensity: 1,
    dominanceProgress: 0,
    playerTerritoryPercent: 10,
    gameResult: GameResult.PLAYING,
    victoryType: null,
    units: { getChildren: () => [] },
    buildings: { getChildren: () => [] },
    resourceNodes: { getChildren: () => [] },
    villagerSystem,
    economySystem: {
      updateStats: vi.fn(),
      assignJobs: vi.fn(),
      setRecentMilitaryCasualties: vi.fn(),
      getRecentMilitaryCasualties: () => 0,
    },
    researchManager: {
      getSnapshot: () => ({ completed: [], active: null }),
      getActive: () => null,
      setCompleted: vi.fn(),
      clearActiveResearch: vi.fn(),
      setActiveResearch: vi.fn(),
      rebuildSnapshotPublic: vi.fn(),
      startResearch: vi.fn(),
      restore: vi.fn(),
    },
    enemyAI: {
      serializeState: () => ({
        aiResources: { wood: 100, food: 100, gold: 100 },
        aiCurrentAge: Age.VILLAGE,
        aiAgeProgress: 0,
        aiIsAdvancing: false,
        aiNextAge: null,
        personality: 'BALANCED',
        enemyName: 'Rival',
        aiBuildings: [],
      }),
      restoreState: vi.fn(),
    },
    inputManager: {
      clearSelection: vi.fn(),
      deselectBuilding: vi.fn(),
      exitBuildMode: vi.fn(),
      exitDemolishMode: vi.fn(),
      restoreControlGroups: vi.fn(),
      serializeControlGroups: () => [],
    },
    cameras: { main: { scrollX: 0, scrollY: 0, zoom: 1, centerOn: vi.fn(), setZoom: vi.fn() } },
    terrainSystem: { getHeightAt: () => 0 },
    feedbackSystem: { addNotification: vi.fn() },
  };
}

describe('SaveSystem Town Bell persistence (#667)', () => {
  it('serializes townBellActive when active, validates it, and restores silently on load (resetting legacy saves to false)', () => {
    const activeScene = makeMinimalScene({
      getAllVillagers: () => [],
      destroyVillager: vi.fn(),
      spawnVillager: vi.fn(),
      isTownBellActive: () => true,
      setTownBellActive: vi.fn(),
    });

    const save = serializeGame(activeScene as never) as SaveGame & { townBellActive?: boolean };
    expect(save.townBellActive).toBe(true);

    const setTownBellActive = vi.fn();
    deserializeGame(
      makeMinimalScene({
        getAllVillagers: () => [],
        destroyVillager: vi.fn(),
        spawnVillager: vi.fn(),
        isTownBellActive: () => false,
        setTownBellActive,
      }) as never,
      save,
    );
    expect(setTownBellActive).toHaveBeenCalledWith(true, 0, { silent: true });

    // Legacy save without townBellActive resets cleanly to false
    const legacySave = { ...save };
    delete legacySave.townBellActive;
    const setTownBellLegacy = vi.fn();
    deserializeGame(
      makeMinimalScene({
        getAllVillagers: () => [],
        destroyVillager: vi.fn(),
        spawnVillager: vi.fn(),
        isTownBellActive: () => true,
        setTownBellActive: setTownBellLegacy,
      }) as never,
      legacySave,
    );
    expect(setTownBellLegacy).toHaveBeenCalledWith(false, 0, { silent: true });
  });
});
