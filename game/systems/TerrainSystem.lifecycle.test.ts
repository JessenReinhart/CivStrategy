import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Math: {
      Clamp: (v: number, min: number, max: number) => Math.max(min, Math.min(max, v)),
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
      },
    },
  },
}));

import { EVENTS, MAP_PRESETS } from '../../constants';
import { MapPreset, Season } from '../../types';
import { TerrainSystem } from './TerrainSystem';

function createMockEmitter() {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  return {
    listeners,
    on: vi.fn((event: string, fn: (...args: unknown[]) => void) => {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(fn);
    }),
    once: vi.fn((event: string, fn: (...args: unknown[]) => void) => {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(fn);
    }),
    off: vi.fn((event: string, fn: (...args: unknown[]) => void) => {
      listeners.get(event)?.delete(fn);
    }),
    emit: (event: string, ...args: unknown[]) => {
      const fns = [...(listeners.get(event) ?? [])];
      for (const fn of fns) fn(...args);
    },
  };
}

function createMockScene() {
  const gameEvents = createMockEmitter();
  const sceneEvents = createMockEmitter();
  const existingTextures = new Set<string>(['_terrainTint']);
  const dayNightGetState = vi.fn(() => ({ normalizedDay: 0.5 }));
  const spriteDestroy = vi.fn();
  const spriteSetTint = vi.fn();
  const textureRemove = vi.fn((key: string) => existingTextures.delete(key));

  const scene = {
    currentSeason: Season.SPRING,
    gameTime: 1000,
    events: sceneEvents,
    game: { events: gameEvents },
    dayNightSystem: { getState: dayNightGetState },
    textures: {
      exists: vi.fn((key: string) => existingTextures.has(key)),
      remove: textureRemove,
    },
    add: {
      graphics: vi.fn(() => ({
        setDepth: vi.fn().mockReturnThis(),
        clear: vi.fn().mockReturnThis(),
        destroy: vi.fn(),
      })),
    },
    worldLayer: { add: vi.fn() },
  };

  return {
    scene: scene as unknown as import('../MainScene').MainScene,
    gameEvents,
    sceneEvents,
    dayNightGetState,
    spriteDestroy,
    spriteSetTint,
    textureRemove,
  };
}

describe('TerrainSystem lifecycle, async abort, and preset water-level guards (#857)', () => {
  it('wires SHUTDOWN teardown, cleans up listeners/sprite/texture/rivers, and is idempotent', () => {
    const { scene, sceneEvents, spriteDestroy, spriteSetTint, textureRemove } = createMockScene();
    const terrain = new TerrainSystem(scene, 512, 512, 42, MapPreset.STANDARD);
    const roadsDestroySpy = vi.spyOn(terrain.emergentRoads, 'destroy');

    terrain.visualSprite = {
      destroy: spriteDestroy,
      setTint: spriteSetTint,
    } as unknown as Phaser.GameObjects.Sprite;

    // Seed a river cell to confirm destroy clears riverCells.
    (terrain as unknown as { riverCells: Set<number> }).riverCells.add(0);
    expect(terrain.isRiverAt(1, 1)).toBe(true);

    expect(sceneEvents.listeners.get(EVENTS.SEASON_CHANGED)?.size).toBe(1);
    expect(sceneEvents.once).toHaveBeenCalledWith('shutdown', expect.any(Function));

    // Firing SHUTDOWN runs full teardown.
    sceneEvents.emit('shutdown');

    expect(sceneEvents.listeners.get(EVENTS.SEASON_CHANGED)?.size).toBe(0);
    const roadDestroyCallsAfterShutdown = roadsDestroySpy.mock.calls.length;
    expect(roadDestroyCallsAfterShutdown).toBeGreaterThanOrEqual(1);
    expect(spriteDestroy).toHaveBeenCalledTimes(1);
    expect(terrain.visualSprite).toBeNull();
    expect(textureRemove).toHaveBeenCalledWith('_terrainTint');
    expect(terrain.isRiverAt(1, 1)).toBe(false);

    // Subsequent destroy() and post-destroy ticks are idempotent no-ops.
    terrain.destroy();
    terrain.update(5000);
    terrain.updateSeasonalVisuals(6000, true);
    terrain.updateEmergentRoads(6000);
    sceneEvents.emit(EVENTS.SEASON_CHANGED, { season: Season.WINTER });

    expect(roadsDestroySpy).toHaveBeenCalledTimes(roadDestroyCallsAfterShutdown);
    expect(spriteDestroy).toHaveBeenCalledTimes(1);
    expect(spriteSetTint).not.toHaveBeenCalled();
  });

  it('aborts generateHeightMapAsync cleanly when destroyed mid-generation', async () => {
    const { scene } = createMockScene();
    const terrain = new TerrainSystem(scene, 1024, 1024, 99, MapPreset.STANDARD);

    let fakeNow = 0;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => {
      fakeNow += 10;
      return fakeNow;
    });

    let progressCalls = 0;
    try {
      await terrain.generateHeightMapAsync(() => {
        progressCalls++;
        if (progressCalls === 1) {
          terrain.destroy();
        }
      });
    } finally {
      nowSpy.mockRestore();
    }

    // Stopped immediately on the next row check instead of finishing all rows.
    expect(progressCalls).toBeLessThanOrEqual(2);
    const heightGrid = (terrain as unknown as { heightGrid: Float32Array }).heightGrid;
    expect(heightGrid[heightGrid.length - 1]).toBe(0);
  });

  it('skips dayNightSystem / tint computation in updateSeasonalVisuals when visualSprite is null', () => {
    const { scene, dayNightGetState } = createMockScene();
    const terrain = new TerrainSystem(scene, 512, 512, 7, MapPreset.STANDARD);

    terrain.updateSeasonalVisuals(2000, true);
    expect(dayNightGetState).not.toHaveBeenCalled();

    // Still syncs season when scene.currentSeason changes, then returns before computing tint.
    (scene as unknown as { currentSeason: Season }).currentSeason = Season.AUTUMN;
    terrain.updateSeasonalVisuals(4000, false);
    expect(dayNightGetState).not.toHaveBeenCalled();
    terrain.destroy();
  });

  it('respects presetConfig.waterLevel during generateRivers', () => {
    const { scene } = createMockScene();
    const terrain = new TerrainSystem(scene, 1024, 1024, 123, MapPreset.ISLAND);
    terrain.generateHeightMap();
    terrain.generateRivers();

    const islandWater = MAP_PRESETS[MapPreset.ISLAND].waterLevel;
    expect(terrain.getWaterLevel()).toBe(islandWater);

    // Every carved river cell must remain at or above the preset's water level.
    const riverCells = (terrain as unknown as { riverCells: Set<number> }).riverCells;
    const heightGrid = (terrain as unknown as { heightGrid: Float32Array }).heightGrid;
    for (const idx of riverCells) {
      expect(heightGrid[idx]).toBeGreaterThanOrEqual(islandWater);
    }
    terrain.destroy();
  });
});
