import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class {},
    Math: {
      Vector2: class {
        x: number;
        y: number;
        constructor(x = 0, y = 0) {
          this.x = x;
          this.y = y;
        }
      },
    },
    Renderer: { WebGL: { Pipelines: { PostFXPipeline: class {} } } },
  },
}));

import { MainScene } from './MainScene';
import { BuildingType, UnitType } from '../types';
import { isoElevDepth, toIsoElev } from './utils/iso';
import type { TrainJob } from './systems/TrainingQueue';

function createMockBuilding(opts: {
  x: number;
  y: number;
  active?: boolean;
  type?: BuildingType;
  owner?: number;
  trainQueue?: TrainJob[];
  withVisual?: boolean;
}) {
  const data = new Map<string, unknown>();
  if (opts.type !== undefined) data.set('def', { type: opts.type });
  if (opts.owner !== undefined) data.set('owner', opts.owner);
  if (opts.trainQueue !== undefined) data.set('trainQueue', opts.trainQueue);

  const visual = opts.withVisual === false
    ? undefined
    : {
        depth: -1,
        setDepth: vi.fn(function (this: { depth: number }, d: number) {
          this.depth = d;
          return this;
        }),
      };

  return {
    x: opts.x,
    y: opts.y,
    active: opts.active ?? true,
    visual,
    getData: (key: string) => data.get(key),
    setData: (key: string, val: unknown) => {
      data.set(key, val);
    },
  };
}

function createMockUnit(opts: {
  x: number;
  y: number;
  visible?: boolean;
  inSquad?: boolean;
}) {
  const visual = {
    x: -999,
    y: -999,
    depth: -999,
    visible: opts.visible ?? true,
    setPosition: vi.fn(function (this: { x: number; y: number }, x: number, y: number) {
      this.x = x;
      this.y = y;
      return this;
    }),
    setDepth: vi.fn(function (this: { depth: number }, d: number) {
      this.depth = d;
      return this;
    }),
  };

  return {
    x: opts.x,
    y: opts.y,
    visual,
    getData: (key: string) => (key === 'squadContainer' && opts.inSquad ? {} : undefined),
  };
}

interface MainSceneInternals {
  groundLayer: unknown;
  time: { now: number };
  lastTrainingHudRefresh: number;
  syncGroundLayerToCamera: (cam: unknown) => void;
  updateTrainingQueues: (dt: number) => void;
  getQueuedTrainingPopulation: () => number;
}

describe('MainScene 60Hz hot-path optimizations', () => {
  it('syncVisuals skips height lookups and setDepth for static buildings and re-syncs if moved or depth overwritten', () => {
    const scene = Object.create(MainScene.prototype) as MainScene;
    const b1 = createMockBuilding({ x: 320, y: 480 });
    const b2 = createMockBuilding({ x: 640, y: 200 });
    const getHeightAt = vi.fn((x: number, y: number) => (x + y) * 0.01);

    Object.defineProperty(scene, 'buildings', {
      value: { getChildren: () => [b1, b2] },
      configurable: true,
    });
    Object.defineProperty(scene, 'units', {
      value: { getChildren: () => [] },
      configurable: true,
    });
    Object.defineProperty(scene, 'terrainSystem', {
      value: { getHeightAt },
      configurable: true,
    });

    // First pass computes height & depth for both buildings
    scene.syncVisuals();
    expect(getHeightAt).toHaveBeenCalledTimes(2);
    expect(b1.visual!.setDepth).toHaveBeenCalledTimes(1);
    expect(b1.visual!.depth).toBe(isoElevDepth(320, 480, getHeightAt(320, 480)));
    expect(b2.visual!.setDepth).toHaveBeenCalledTimes(1);

    getHeightAt.mockClear();
    b1.visual!.setDepth.mockClear();
    b2.visual!.setDepth.mockClear();

    // Second pass with static buildings performs zero height lookups and zero setDepth calls
    scene.syncVisuals();
    expect(getHeightAt).not.toHaveBeenCalled();
    expect(b1.visual!.setDepth).not.toHaveBeenCalled();
    expect(b2.visual!.setDepth).not.toHaveBeenCalled();

    // Moving b1 or overwriting b2's depth externally triggers targeted re-sync
    b1.x = 400;
    b2.visual!.depth = 99999;
    scene.syncVisuals();
    expect(getHeightAt).toHaveBeenCalledTimes(2);
    expect(b1.visual!.setDepth).toHaveBeenCalledTimes(1);
    expect(b2.visual!.setDepth).toHaveBeenCalledTimes(1);
  });

  it('syncVisuals skips stationary non-squad units and updates moved units with exact toIsoElev parity', () => {
    const scene = Object.create(MainScene.prototype) as MainScene;
    const villager = createMockUnit({ x: 150, y: 250 });
    const squadUnit = createMockUnit({ x: 100, y: 100, inSquad: true });
    const hiddenUnit = createMockUnit({ x: 200, y: 200, visible: false });
    const getHeightAt = vi.fn(() => 12);

    Object.defineProperty(scene, 'buildings', {
      value: { getChildren: () => [] },
      configurable: true,
    });
    Object.defineProperty(scene, 'units', {
      value: { getChildren: () => [villager, squadUnit, hiddenUnit] },
      configurable: true,
    });
    Object.defineProperty(scene, 'terrainSystem', {
      value: { getHeightAt },
      configurable: true,
    });

    scene.syncVisuals();
    const expected1 = toIsoElev(150, 250, 12);
    expect(getHeightAt).toHaveBeenCalledTimes(1);
    expect(villager.visual.x).toBe(expected1.x);
    expect(villager.visual.y).toBe(expected1.y);
    expect(villager.visual.depth).toBe(expected1.y);
    expect(squadUnit.visual.setPosition).not.toHaveBeenCalled();
    expect(hiddenUnit.visual.setPosition).not.toHaveBeenCalled();

    getHeightAt.mockClear();
    villager.visual.setPosition.mockClear();
    villager.visual.setDepth.mockClear();

    // Stationary tick: zero work
    scene.syncVisuals();
    expect(getHeightAt).not.toHaveBeenCalled();
    expect(villager.visual.setPosition).not.toHaveBeenCalled();
    expect(villager.visual.setDepth).not.toHaveBeenCalled();

    // Moved tick: updates position & depth accurately
    villager.x = 180;
    villager.y = 260;
    scene.syncVisuals();
    const expected2 = toIsoElev(180, 260, 12);
    expect(getHeightAt).toHaveBeenCalledTimes(1);
    expect(villager.visual.x).toBe(expected2.x);
    expect(villager.visual.y).toBe(expected2.y);
    expect(villager.visual.depth).toBe(expected2.y);
  });

  it('syncGroundLayerToCamera skips redundant TileSprite updates when camera is stationary and updates on pan/zoom/resize', () => {
    const scene = Object.create(MainScene.prototype) as unknown as MainSceneInternals;
    Object.defineProperty(scene, 'groundScale', { value: 0.08, configurable: true });
    const groundLayer = {
      setPosition: vi.fn(),
      setSize: vi.fn(),
      tilePositionX: 0,
      tilePositionY: 0,
    };
    scene.groundLayer = groundLayer;

    const cam = {
      scrollX: 100,
      scrollY: 200,
      zoom: 1,
      width: 1280,
      height: 720,
      getWorldPoint: vi.fn((sx: number, sy: number, out?: { x: number; y: number }) => {
        const res = out ?? { x: 0, y: 0 };
        res.x = cam.scrollX + sx / cam.zoom;
        res.y = cam.scrollY + sy / cam.zoom;
        return res;
      }),
    };

    scene.syncGroundLayerToCamera(cam);
    expect(cam.getWorldPoint).toHaveBeenCalledTimes(2);
    expect(groundLayer.setPosition).toHaveBeenCalledWith(100, 200);
    expect(groundLayer.setSize).toHaveBeenCalledWith(1280, 720);
    expect(groundLayer.tilePositionX).toBeCloseTo(100 / 0.08);
    expect(groundLayer.tilePositionY).toBeCloseTo(200 / 0.08);

    cam.getWorldPoint.mockClear();
    groundLayer.setPosition.mockClear();
    groundLayer.setSize.mockClear();

    // Stationary camera: no world-point projection or TileSprite mutations
    scene.syncGroundLayerToCamera(cam);
    expect(cam.getWorldPoint).not.toHaveBeenCalled();
    expect(groundLayer.setPosition).not.toHaveBeenCalled();
    expect(groundLayer.setSize).not.toHaveBeenCalled();

    // Zoom change triggers re-sync
    cam.zoom = 0.5;
    scene.syncGroundLayerToCamera(cam);
    expect(cam.getWorldPoint).toHaveBeenCalledTimes(2);
    expect(groundLayer.setSize).toHaveBeenCalledWith(2560, 1440);
  });

  it('updateTrainingQueues skips idle 4Hz economySystem.updateStats calls when no barracks has a queue, and refreshes when active', () => {
    const scene = Object.create(MainScene.prototype) as unknown as MainSceneInternals;
    scene.lastTrainingHudRefresh = 0;

    const emptyBarracks = createMockBuilding({
      x: 100,
      y: 100,
      type: BuildingType.BARRACKS,
      owner: 0,
      trainQueue: [],
    });
    const enemyBarracks = createMockBuilding({
      x: 500,
      y: 500,
      type: BuildingType.BARRACKS,
      owner: 1,
      trainQueue: [{ type: UnitType.PIKESMAN, remainingMs: 5000 }],
    });
    const updateStats = vi.fn();

    Object.defineProperty(scene, 'buildings', {
      value: { getChildren: () => [emptyBarracks, enemyBarracks] },
      configurable: true,
    });
    Object.defineProperty(scene, 'economySystem', {
      value: { updateStats },
      configurable: true,
    });
    Object.defineProperty(scene, 'time', {
      value: { now: 1000 },
      configurable: true,
    });

    // No player barracks has a queue → skip 4Hz HUD stats push
    scene.updateTrainingQueues(16);
    expect(updateStats).not.toHaveBeenCalled();
    expect(scene.getQueuedTrainingPopulation()).toBe(0);

    // Enqueue a player unit → 4Hz HUD refresh fires once >250ms elapsed
    emptyBarracks.setData('trainQueue', [{ type: UnitType.PIKESMAN, remainingMs: 5000 }]);
    expect(scene.getQueuedTrainingPopulation()).toBe(1);

    scene.updateTrainingQueues(16);
    expect(updateStats).toHaveBeenCalledTimes(1);

    // Within 250ms throttle window → no duplicate stats push
    scene.time.now = 1100;
    scene.updateTrainingQueues(16);
    expect(updateStats).toHaveBeenCalledTimes(1);

    // After 250ms throttle window → refreshes progress bar
    scene.time.now = 1300;
    scene.updateTrainingQueues(16);
    expect(updateStats).toHaveBeenCalledTimes(2);
  });
});
