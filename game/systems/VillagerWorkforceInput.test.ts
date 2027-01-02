import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scenes: { Events: { UPDATE: 'update', SHUTDOWN: 'shutdown' } },
  },
}));

import { EVENTS } from '../../constants';
import { UnitType } from '../../types';
import { currentIdleVillagerCount } from './idleVillagers';
import { installVillagerWorkforceInput } from './VillagerWorkforceInput';

type Listener = (...args: unknown[]) => void;

function createEmitter() {
  const map = new Map<string, Set<Listener>>();
  return {
    on: vi.fn((event: string, fn: Listener) => {
      let set = map.get(event);
      if (!set) {
        set = new Set();
        map.set(event, set);
      }
      set.add(fn);
    }),
    once: vi.fn((event: string, fn: Listener) => {
      let set = map.get(event);
      if (!set) {
        set = new Set();
        map.set(event, set);
      }
      const wrapped: Listener = (...args) => {
        set!.delete(wrapped);
        fn(...args);
      };
      set.add(wrapped);
    }),
    off: vi.fn((event: string, fn: Listener) => {
      map.get(event)?.delete(fn);
    }),
    emit: vi.fn((event: string, ...args: unknown[]) => {
      for (const fn of [...(map.get(event) ?? [])]) {
        fn(...args);
      }
    }),
  };
}

function makeVillager(id: string, x: number, y: number) {
  const data = new Map<string, unknown>();
  const ring = { setStrokeStyle: vi.fn().mockReturnThis(), destroy: vi.fn() };
  return {
    id,
    x,
    y,
    owner: 0,
    carrying: 0,
    visual: {
      x,
      y,
      active: true,
      visible: true,
      getData: (k: string) => data.get(k),
      setData: (k: string, v: unknown) => data.set(k, v),
      addAt: vi.fn(),
    },
    _ring: ring,
  };
}

function createSceneDouble() {
  const inputEmitter = createEmitter();
  const keyboardEmitter = createEmitter();
  const sceneEvents = createEmitter();
  const gameEvents = createEmitter();
  const v1 = makeVillager('v1', 100, 100);
  const v2 = makeVillager('v2', 200, 200);
  const idleVillagers = [v1, v2];
  const buildingData = new Map<string, unknown>([
    ['owner', 0],
    ['def', { workerNeeds: 1, width: 32, height: 32 }],
  ]);
  const workerBuilding = {
    x: 300,
    y: 300,
    active: true,
    visual: { x: 300, y: 300, active: true, visible: true },
    getData: (k: string) => buildingData.get(k),
    setData: (k: string, v: unknown) => buildingData.set(k, v),
  };

  let hasGroup2 = false;
  const scene = {
    cameras: {
      main: {
        getWorldPoint: vi.fn((x: number, y: number) => ({ x, y })),
        centerOn: vi.fn(),
      },
    },
    add: {
      ellipse: vi.fn(() => ({ setStrokeStyle: vi.fn().mockReturnThis(), destroy: vi.fn() })),
    },
    input: {
      ...inputEmitter,
      hitTestPointer: vi.fn(() => [] as Array<{ getData?: (k: string) => unknown }>),
      keyboard: keyboardEmitter,
    },
    events: sceneEvents,
    game: { events: gameEvents },
    inputManager: {
      clearSelection: vi.fn(),
      deselectBuilding: vi.fn(),
      focusCameraOn: vi.fn(),
      hasControlGroup: vi.fn((slot: number) => slot === 2 && hasGroup2),
    },
    buildingManager: { isDemolishMode: false, previewBuildingType: null },
    buildings: { getChildren: () => [workerBuilding] },
    trees: { getChildren: () => [] },
    villagerSystem: {
      getVillagersByOwner: vi.fn(() => idleVillagers),
      getAllVillagers: vi.fn(() => idleVillagers),
      getIdleVillagers: vi.fn(() => idleVillagers),
      assignJob: vi.fn(),
      sendToRallyPoint: vi.fn(),
    },
    proceduralSound: {
      playUIClick: vi.fn(),
      playCommandAck: vi.fn(),
    },
    feedbackSystem: {
      showFloatingText: vi.fn(),
    },
    economySystem: {
      updateStats: vi.fn(),
    },
  };

  return {
    scene,
    v1,
    v2,
    workerBuilding,
    setHasGroup2: (v: boolean) => { hasGroup2 = v; },
  };
}

describe('VillagerWorkforceInput', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('ignores keydown-TWO and keydown-ESC while typing in a text input, and ignores Alt+2', () => {
    class FakeHTMLElement { isContentEditable = false; }
    class FakeHTMLInputElement extends FakeHTMLElement {
      constructor(public type = 'text') { super(); }
    }
    vi.stubGlobal('HTMLElement', FakeHTMLElement);
    vi.stubGlobal('HTMLInputElement', FakeHTMLInputElement);

    const { scene } = createSceneDouble();
    installVillagerWorkforceInput(scene as never);

    const textInput = new FakeHTMLInputElement('text');
    // Typing '2' inside a district rename input must not select or pan camera
    scene.input.keyboard.emit('keydown-TWO', { target: textInput });
    expect(scene.inputManager.focusCameraOn).not.toHaveBeenCalled();

    // Alt+2 must also be ignored
    scene.input.keyboard.emit('keydown-TWO', { altKey: true });
    expect(scene.inputManager.focusCameraOn).not.toHaveBeenCalled();

    // Bare '2' selects first idle villager and focuses camera
    scene.input.keyboard.emit('keydown-TWO', {});
    expect(scene.inputManager.focusCameraOn).toHaveBeenCalledWith(100, 100);
    expect(scene.game.events.emit).toHaveBeenCalledWith(EVENTS.SELECTION_CHANGED, {
      count: 1,
      counts: { [UnitType.VILLAGER]: 1 },
    });

    // Pressing Escape inside a text input must not clear workforce selection
    scene.game.events.emit.mockClear();
    scene.input.keyboard.emit('keydown-ESC', { target: textInput });
    expect(scene.game.events.emit).not.toHaveBeenCalled();

    // Pressing Escape outside text entry clears workforce selection
    scene.input.keyboard.emit('keydown-ESC', {});
    expect(scene.game.events.emit).toHaveBeenCalledWith(EVENTS.SELECTION_CHANGED, {
      count: 0,
      counts: {},
    });
  });

  it('keeps the current selection when pressing 2 with no idle villagers, then resumes cycling', () => {
    const { scene, v1 } = createSceneDouble();
    installVillagerWorkforceInput(scene as never);
    scene.villagerSystem.getIdleVillagers.mockReturnValue([]);
    scene.inputManager.clearSelection.mockClear();
    scene.inputManager.deselectBuilding.mockClear();
    scene.game.events.emit.mockClear();

    scene.input.keyboard.emit('keydown-TWO', {});

    expect(scene.inputManager.clearSelection).not.toHaveBeenCalled();
    expect(scene.inputManager.deselectBuilding).not.toHaveBeenCalled();
    expect(scene.inputManager.focusCameraOn).not.toHaveBeenCalled();
    expect(scene.proceduralSound.playUIClick).not.toHaveBeenCalled();
    expect(scene.game.events.emit).not.toHaveBeenCalled();

    // Once an idle villager exists again, '2' selects it and focuses the camera.
    scene.villagerSystem.getIdleVillagers.mockReturnValue([v1]);
    scene.input.keyboard.emit('keydown-TWO', {});
    expect(scene.inputManager.focusCameraOn).toHaveBeenCalledWith(100, 100);
    expect(scene.game.events.emit).toHaveBeenCalledWith(EVENTS.SELECTION_CHANGED, {
      count: 1,
      counts: { [UnitType.VILLAGER]: 1 },
    });
  });

  it('selects villager on left-click, assigns to unoccupied building on right-click, and warns when occupied', () => {
    const { scene, v1, v2, workerBuilding } = createSceneDouble();
    installVillagerWorkforceInput(scene as never);

    // Left-click near v1 (100, 100)
    scene.input.emit('pointerdown', { button: 0, rightButtonDown: () => false, x: 102, y: 101 });
    scene.input.emit('pointerup', { button: 0, rightButtonDown: () => false, x: 102, y: 101 });
    expect(scene.cameras.main.getWorldPoint).toHaveBeenCalledTimes(1);
    expect(scene.game.events.emit).toHaveBeenCalledWith(EVENTS.SELECTION_CHANGED, {
      count: 1,
      counts: { [UnitType.VILLAGER]: 1 },
    });

    // Right-click on workerBuilding (300, 300) assigns job
    scene.input.emit('pointerdown', { button: 2, rightButtonDown: () => true, x: 300, y: 300 });
    expect(scene.villagerSystem.assignJob).toHaveBeenCalledWith(v1, workerBuilding);
    expect(scene.economySystem.updateStats).toHaveBeenCalledTimes(1);

    // If building is already staffed by v2, right-click shows feedback instead of reassigning
    workerBuilding.setData('assignedWorker', v2);
    scene.villagerSystem.assignJob.mockClear();
    scene.input.emit('pointerdown', { button: 2, rightButtonDown: () => true, x: 300, y: 300 });
    expect(scene.villagerSystem.assignJob).not.toHaveBeenCalled();
    expect(scene.feedbackSystem.showFloatingText).toHaveBeenCalledWith(300, 300, 'Already staffed', '#facc15');
  });

  it('keeps a clicked building selected when a villager stands near it, but a direct villager click still selects the villager', () => {
    const { scene, v1 } = createSceneDouble();
    const buildingVisual = { getData: (k: string) => (k === 'building' ? {} : undefined) };
    installVillagerWorkforceInput(scene as never);

    // Left-click on a building whose hit area overlaps a nearby villager (within the 22px proximity pick).
    scene.input.hitTestPointer.mockReturnValue([buildingVisual]);
    scene.input.emit('pointerdown', { button: 0, rightButtonDown: () => false, x: 112, y: 100 });
    scene.input.emit('pointerup', { button: 0, rightButtonDown: () => false, x: 112, y: 100 });
    expect(scene.inputManager.clearSelection).not.toHaveBeenCalled();
    expect(scene.inputManager.deselectBuilding).not.toHaveBeenCalled();
    expect(scene.game.events.emit).not.toHaveBeenCalledWith(EVENTS.SELECTION_CHANGED, {
      count: 1,
      counts: { [UnitType.VILLAGER]: 1 },
    });

    // A click directly on the villager's visual center (within 8px) selects the villager even with building overlap.
    scene.input.emit('pointerdown', { button: 0, rightButtonDown: () => false, x: 104, y: 100 });
    scene.input.emit('pointerup', { button: 0, rightButtonDown: () => false, x: 104, y: 100 });
    expect(scene.inputManager.clearSelection).toHaveBeenCalledOnce();
    expect(scene.inputManager.deselectBuilding).toHaveBeenCalledOnce();
    expect(scene.game.events.emit).toHaveBeenCalledWith(EVENTS.SELECTION_CHANGED, {
      count: 1,
      counts: { [UnitType.VILLAGER]: 1 },
    });

    // On empty ground the proximity pick still selects a nearby villager.
    scene.inputManager.clearSelection.mockClear();
    scene.inputManager.deselectBuilding.mockClear();
    scene.game.events.emit.mockClear();
    scene.input.hitTestPointer.mockReturnValue([]);
    scene.input.emit('pointerdown', { button: 0, rightButtonDown: () => false, x: 114, y: 100 });
    scene.input.emit('pointerup', { button: 0, rightButtonDown: () => false, x: 114, y: 100 });
    expect(scene.inputManager.clearSelection).toHaveBeenCalledOnce();
    expect(scene.game.events.emit).toHaveBeenCalledWith(EVENTS.SELECTION_CHANGED, {
      count: 1,
      counts: { [UnitType.VILLAGER]: 1 },
    });
    expect(v1.visual.active).toBe(true);
  });

  it('publishes idle count on update interval and cleans up listeners on SHUTDOWN', () => {
    const { scene } = createSceneDouble();
    installVillagerWorkforceInput(scene as never);

    scene.events.emit('update', 0, 250);
    expect(currentIdleVillagerCount()).toBe(2);

    scene.events.emit('shutdown');
    expect(currentIdleVillagerCount()).toBe(0);
    expect(scene.input.off).toHaveBeenCalledTimes(4);
    expect(scene.input.keyboard.off).toHaveBeenCalledWith('keydown-ESC', expect.any(Function));
    expect(scene.input.keyboard.off).toHaveBeenCalledWith('keydown-TWO', expect.any(Function));
    expect(scene.events.off).toHaveBeenCalledWith('update', expect.any(Function));
  });

  it('ignores held-key auto-repeat for keydown-TWO and keydown-ESC, and guards non-finite update deltas', () => {
    const { scene } = createSceneDouble();
    installVillagerWorkforceInput(scene as never);

    // Held-key repeat on '2' must not cycle or pan camera
    scene.input.keyboard.emit('keydown-TWO', { repeat: true });
    expect(scene.inputManager.focusCameraOn).not.toHaveBeenCalled();

    // Select first idle villager with a fresh press
    scene.input.keyboard.emit('keydown-TWO', { repeat: false });
    expect(scene.inputManager.focusCameraOn).toHaveBeenCalledTimes(1);

    // Held-key repeat on Escape must not clear selection
    scene.game.events.emit.mockClear();
    scene.input.keyboard.emit('keydown-ESC', { repeat: true });
    expect(scene.game.events.emit).not.toHaveBeenCalled();

    // Non-finite or negative delta does not corrupt idle count timer
    scene.villagerSystem.getIdleVillagers.mockClear();
    scene.events.emit('update', 0, Number.NaN);
    scene.events.emit('update', 0, -500);
    expect(scene.villagerSystem.getIdleVillagers).not.toHaveBeenCalled();
  });

  it('guards non-finite pointer world coordinates and clears selection if selected villager becomes inactive/dead', () => {
    const { scene, v1 } = createSceneDouble();
    installVillagerWorkforceInput(scene as never);

    // Select v1 via left-click
    scene.input.emit('pointerdown', { button: 0, rightButtonDown: () => false, x: 100, y: 100 });
    scene.input.emit('pointerup', { button: 0, rightButtonDown: () => false, x: 100, y: 100 });

    // Non-finite world point on right-click does not issue a NaN rally point
    scene.cameras.main.getWorldPoint.mockReturnValueOnce({ x: Number.NaN, y: 100 });
    scene.input.emit('pointerdown', { button: 2, rightButtonDown: () => true, x: 250, y: 250 });
    expect(scene.villagerSystem.sendToRallyPoint).not.toHaveBeenCalled();

    // Deactivated selected villager clears selection instead of receiving commands
    v1.visual.active = false;
    scene.game.events.emit.mockClear();
    scene.input.emit('pointerdown', { button: 2, rightButtonDown: () => true, x: 250, y: 250 });
    expect(scene.villagerSystem.sendToRallyPoint).not.toHaveBeenCalled();
    expect(scene.game.events.emit).toHaveBeenCalledWith(EVENTS.SELECTION_CHANGED, {
      count: 0,
      counts: {},
    });
  });
});
