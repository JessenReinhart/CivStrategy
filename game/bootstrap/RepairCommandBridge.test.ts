import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: { Scenes: { Events: { SHUTDOWN: 'shutdown' } } },
}));

import { EVENTS } from '../../constants';
import type { MainScene } from '../MainScene';
import { installRepairCommandBridge } from './RepairCommandBridge';

interface FakeBuilding {
  active: boolean;
  getData(key: string): unknown;
}

function building(overrides: Record<string, unknown> = {}): FakeBuilding {
  const data: Record<string, unknown> = { owner: 0, repairing: true, ...overrides };
  return { active: true, getData: (key) => data[key] };
}

function makeHarness(selected: FakeBuilding | null) {
  let listener: (() => void) | null = null;
  let shutdown: (() => void) | null = null;
  const gameEvents = {
    on: vi.fn((event: string, handler: () => void) => {
      if (event === EVENTS.CANCEL_REPAIR) listener = handler;
    }),
    off: vi.fn(),
  };
  const sceneEvents = {
    once: vi.fn((_event: string, handler: () => void) => {
      shutdown = handler;
    }),
  };
  const cancelRepair = vi.fn();
  const updateStats = vi.fn();
  const scene = {
    game: { events: gameEvents },
    events: sceneEvents,
    inputManager: { selectedBuilding: selected },
    buildingManager: { cancelRepair },
    economySystem: { updateStats },
  } as unknown as MainScene;

  installRepairCommandBridge(scene);

  return {
    cancelRepair,
    updateStats,
    gameEvents,
    fireCancel: () => listener?.(),
    fireShutdown: () => shutdown?.(),
  };
}

describe('installRepairCommandBridge', () => {
  it('cancels the selected player building repair and republishes HUD stats', () => {
    const target = building();
    const harness = makeHarness(target);

    harness.fireCancel();

    expect(harness.cancelRepair).toHaveBeenCalledWith(target);
    expect(harness.updateStats).toHaveBeenCalledTimes(1);
  });

  it('ignores enemies, inactive buildings, buildings that are not repairing, and no selection', () => {
    for (const selection of [
      building({ owner: 1 }),
      building({ repairing: false }),
      { ...building(), active: false },
      null,
    ]) {
      const harness = makeHarness(selection as FakeBuilding | null);
      harness.fireCancel();
      expect(harness.cancelRepair).not.toHaveBeenCalled();
      expect(harness.updateStats).not.toHaveBeenCalled();
    }
  });

  it('removes the game-level listener when the scene shuts down', () => {
    const harness = makeHarness(building());

    harness.fireShutdown();

    expect(harness.gameEvents.off).toHaveBeenCalledWith(EVENTS.CANCEL_REPAIR, expect.any(Function));
  });
});
