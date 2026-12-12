import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Math: {
      Clamp: (value: number, min: number, max: number) => Math.min(max, Math.max(min, value)),
    },
  },
}));
import { EVENTS, TERRAIN_CONFIG } from '../../constants';
import { MapPreset, Season } from '../../types';
import {
  TERRAIN_SEASON_TRANSITION_MS,
  WINTER_OFF_ROAD_SPEED_MULT,
  WINTER_RIVER_CROSSING_SPEED_MULT,
  computeTerrainTintColor,
} from '../runtime/TerrainAtmosphereModel';
import { TerrainSystem } from './TerrainSystem';

type Listener = (payload?: { season?: Season }) => void;

function createMockScene(options?: {
  season?: Season;
  normalizedDay?: number;
  stressTestConfig?: unknown;
}) {
  const listeners = new Map<string, Set<Listener>>();
  const events = {
    on: vi.fn((event: string, fn: Listener) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(fn);
    }),
    off: vi.fn((event: string, fn: Listener) => {
      listeners.get(event)?.delete(fn);
    }),
    emit: (event: string, payload?: { season?: Season }) => {
      for (const fn of listeners.get(event) ?? []) {
        fn(payload);
      }
    },
  };

  let normalizedDay = options?.normalizedDay ?? 0.5;
  const setTint = vi.fn();
  const destroySprite = vi.fn();
  const removeTexture = vi.fn();

  const scene = {
    currentSeason: options?.season ?? Season.SPRING,
    gameTime: 0,
    stressTestConfig: options?.stressTestConfig ?? null,
    events,
    dayNightSystem: {
      getState: () => ({ normalizedDay }),
    },
    textures: {
      exists: vi.fn(() => true),
      remove: removeTexture,
    },
    pathfinder: {
      syncRoadCosts: vi.fn(),
    },
    entityFactory: {
      refreshRoadFacingBuildings: vi.fn(),
    },
    setNormalizedDay: (next: number) => {
      normalizedDay = next;
    },
  };

  return {
    scene,
    events,
    listeners,
    visualSprite: {
      setTint,
      destroy: destroySprite,
    },
    setTint,
    destroySprite,
    removeTexture,
  };
}

describe('TerrainSystem', () => {
  it('generates deterministic height maps and bilinearly interpolates interior heights', () => {
    const envA = createMockScene();
    const envB = createMockScene();
    const terrainA = new TerrainSystem(envA.scene as never, 640, 640, 42, MapPreset.STANDARD);
    const terrainB = new TerrainSystem(envB.scene as never, 640, 640, 42, MapPreset.STANDARD);

    terrainA.generateHeightMap();
    terrainB.generateHeightMap();

    expect(Array.from(terrainA.getHeightMapData())).toEqual(Array.from(terrainB.getHeightMapData()));

    const h = terrainA.getHeightInterpolated(200, 200);
    expect(h).toBeGreaterThanOrEqual(0);
    expect(h).toBeLessThanOrEqual(1);

    terrainA.destroy();
    terrainB.destroy();
  });

  it('computes high-ground attack and defense combat bonuses from elevation delta', () => {
    const env = createMockScene();
    const terrain = new TerrainSystem(env.scene as never, 640, 640, 7, MapPreset.STANDARD);
    const grid = terrain.getHeightMapData();
    const { width } = terrain.getGridDimensions();
    grid.fill(0.4);

    // Raise a plateau around cell (4, 4).
    const cs = TERRAIN_CONFIG.CELL_SIZE;
    for (let gy = 3; gy <= 5; gy++) {
      for (let gx = 3; gx <= 5; gx++) {
        grid[gy * width + gx] = 0.85;
      }
    }

    const highX = 4 * cs + cs * 0.5;
    const highY = 4 * cs + cs * 0.5;
    const lowX = 1 * cs + cs * 0.5;
    const lowY = 1 * cs + cs * 0.5;

    const uphillAtk = terrain.getCombatModifiers(highX, highY, lowX, lowY);
    expect(uphillAtk.attackBonus).toBe(TERRAIN_CONFIG.HIGH_GROUND_ATTACK_BONUS);
    expect(uphillAtk.defenseBonus).toBe(0);

    const downhillAtk = terrain.getCombatModifiers(lowX, lowY, highX, highY);
    expect(downhillAtk.attackBonus).toBe(0);
    expect(downhillAtk.defenseBonus).toBe(TERRAIN_CONFIG.HIGH_GROUND_DEFENSE_BONUS);

    terrain.destroy();
  });

  it('eases river crossing penalty in Winter and applies winter off-road drag bypassed by emergent roads', () => {
    const env = createMockScene({ season: Season.SPRING });
    const terrain = new TerrainSystem(env.scene as never, 640, 640, 9, MapPreset.STANDARD);
    terrain.getHeightMapData().fill(0.5);

    // Mark a river cell at grid (2, 2).
    const cs = TERRAIN_CONFIG.CELL_SIZE;
    const { width } = terrain.getGridDimensions();
    const riverCells = (terrain as unknown as { riverCells: Set<number> }).riverCells;
    riverCells.add(2 * width + 2);

    const riverX = 2 * cs + cs * 0.5;
    const riverY = 2 * cs + cs * 0.5;
    const dryX = 5 * cs + cs * 0.5;
    const dryY = 5 * cs + cs * 0.5;

    expect(terrain.isRiverAt(riverX, riverY)).toBe(true);
    expect(terrain.getRiverCrossingPenalty(riverX, riverY)).toBe(TERRAIN_CONFIG.RIVER_CROSSING_SPEED_PENALTY);
    expect(terrain.getRiverCrossingPenalty(dryX, dryY)).toBe(1.0);
    expect(terrain.getMovementModifier(dryX, dryY)).toBe(1.0);

    // Switch to Winter: frozen rivers cross faster, off-road land gets snow drag.
    env.scene.currentSeason = Season.WINTER;
    expect(terrain.getRiverCrossingPenalty(riverX, riverY)).toBe(WINTER_RIVER_CROSSING_SPEED_MULT);
    expect(terrain.getMovementModifier(dryX, dryY)).toBeCloseTo(WINTER_OFF_ROAD_SPEED_MULT, 5);

    // Stamp an emergent road at (dryX, dryY): road bypasses winter off-road drag and grants speed bonus.
    vi.spyOn(terrain.emergentRoads, 'getRoadTierAt').mockReturnValue(2);
    vi.spyOn(terrain.emergentRoads, 'getRoadSpeedMultiplierAt').mockReturnValue(1.18);
    expect(terrain.getMovementModifier(dryX, dryY)).toBeCloseTo(1.18, 5);

    terrain.destroy();
  });

  it('smoothly transitions seasonal/diurnal terrain tints via dirty-checked setTint and respects stress-test skip', () => {
    const env = createMockScene({ season: Season.SPRING, normalizedDay: 0.5 });
    const terrain = new TerrainSystem(env.scene as never, 320, 320, 3, MapPreset.STANDARD);
    terrain.visualSprite = env.visualSprite as never;

    // Initial tick applies Spring midday tint.
    terrain.update(1000);
    const springNoon = computeTerrainTintColor({
      fromSeason: Season.SPRING,
      toSeason: Season.SPRING,
      seasonBlend: 1,
      normalizedDay: 0.5,
    });
    expect(env.setTint).toHaveBeenCalledTimes(1);
    expect(env.setTint).toHaveBeenLastCalledWith(springNoon);
    expect(terrain.getCurrentTerrainTint()).toBe(springNoon);

    // Calling update again with unchanged season/daytime does not redundantly call setTint.
    terrain.update(1500);
    expect(env.setTint).toHaveBeenCalledTimes(1);

    // Emit SEASON_CHANGED to Winter at gameTime = 2000.
    env.scene.gameTime = 2000;
    env.scene.currentSeason = Season.WINTER;
    env.events.emit(EVENTS.SEASON_CHANGED, { season: Season.WINTER });

    // Halfway through the 4000ms transition, tint should be midway between Spring and Winter.
    terrain.update(2000 + TERRAIN_SEASON_TRANSITION_MS * 0.5);
    const midTint = terrain.getCurrentTerrainTint();
    const winterNoon = computeTerrainTintColor({
      fromSeason: Season.WINTER,
      toSeason: Season.WINTER,
      seasonBlend: 1,
      normalizedDay: 0.5,
    });
    expect(midTint).not.toBe(springNoon);
    expect(midTint).not.toBe(winterNoon);

    // At end of transition, tint settles on Winter midday.
    terrain.update(2000 + TERRAIN_SEASON_TRANSITION_MS + 500);
    expect(terrain.getCurrentTerrainTint()).toBe(winterNoon);

    // Shift to midnight: tint updates to cool night grounding.
    env.scene.setNormalizedDay(0);
    terrain.update(2000 + TERRAIN_SEASON_TRANSITION_MS + 1000);
    const winterNight = computeTerrainTintColor({
      fromSeason: Season.WINTER,
      toSeason: Season.WINTER,
      seasonBlend: 1,
      normalizedDay: 0,
    });
    expect(terrain.getCurrentTerrainTint()).toBe(winterNight);

    // Stress-test mode skips terrain updates completely.
    const callsBeforeStress = env.setTint.mock.calls.length;
    env.scene.stressTestConfig = { enabled: true };
    env.scene.setNormalizedDay(0.5);
    terrain.update(2000 + TERRAIN_SEASON_TRANSITION_MS + 2000);
    expect(env.setTint).toHaveBeenCalledTimes(callsBeforeStress);

    terrain.destroy();
    expect(env.events.off).toHaveBeenCalledWith(EVENTS.SEASON_CHANGED, expect.any(Function));
    expect(env.listeners.get(EVENTS.SEASON_CHANGED)?.size ?? 0).toBe(0);
    expect(env.destroySprite).toHaveBeenCalledTimes(1);
    expect(env.removeTexture).toHaveBeenCalledWith('_terrainTint');
  });
});
