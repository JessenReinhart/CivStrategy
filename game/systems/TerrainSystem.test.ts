import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Math: {
      Clamp: (value: number, min: number, max: number) => Math.min(max, Math.max(min, value)),
    },
  },
}));
import { EVENTS, TERRAIN_CONFIG } from '../../constants';
import { MapPreset, Season, UnitType } from '../../types';
import {
  TERRAIN_SEASON_TRANSITION_MS,
  WINTER_OFF_ROAD_SPEED_MULT,
  WINTER_RIVER_CROSSING_SPEED_MULT,
  computeTerrainTintColor,
} from '../runtime/TerrainAtmosphereModel';
import { NO_TERRAIN } from '../utils/terrain';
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

  it('strictly throttles emergentRoads.getStats() to every 4 seconds even when road signature is unchanged (#737)', () => {
    const env = createMockScene();
    const terrain = new TerrainSystem(env.scene as never, 320, 320, 11, MapPreset.STANDARD);
    const getStatsSpy = vi.spyOn(terrain.emergentRoads, 'getStats').mockReturnValue({
      wornCells: 3,
      dirtCells: 1,
      pavedCells: 0,
      totalActiveCells: 4,
      rebuildCount: 1,
    });
    vi.spyOn(terrain.emergentRoads, 'update').mockImplementation(() => undefined);

    // First sync at t=0 runs getStats once and syncs pathfinder/buildings
    terrain.updateEmergentRoads(0);
    expect(getStatsSpy).toHaveBeenCalledTimes(1);
    expect(env.scene.pathfinder.syncRoadCosts).toHaveBeenCalledTimes(1);

    // At t=4000 with unchanged signature: getStats runs once, no pathfinder resync
    terrain.updateEmergentRoads(4000);
    expect(getStatsSpy).toHaveBeenCalledTimes(2);
    expect(env.scene.pathfinder.syncRoadCosts).toHaveBeenCalledTimes(1);

    // Subsequent frames within the next 4-second window (t=4016..7999) must NOT call getStats at 60 Hz
    for (let t = 4016; t < 8000; t += 16) {
      terrain.updateEmergentRoads(t);
    }
    expect(getStatsSpy).toHaveBeenCalledTimes(2);

    // Next 4-second boundary (t=8000) checks stats again
    terrain.updateEmergentRoads(8000);
    expect(getStatsSpy).toHaveBeenCalledTimes(3);

    terrain.destroy();
  });

  it('avoids getSlopeAt allocations and redundant getRoadTierAt lookups on hot-path getMovementModifier queries (#737)', () => {
    const env = createMockScene({ season: Season.WINTER });
    const terrain = new TerrainSystem(env.scene as never, 640, 640, 13, MapPreset.STANDARD);
    const grid = terrain.getHeightMapData();
    const { width } = terrain.getGridDimensions();
    grid.fill(0.5);

    const getSlopeAtSpy = vi.spyOn(terrain, 'getSlopeAt');
    const getRoadTierSpy = vi.spyOn(terrain.emergentRoads, 'getRoadTierAt');
    const getRoadSpeedSpy = vi.spyOn(terrain.emergentRoads, 'getRoadSpeedMultiplierAt');

    const cs = TERRAIN_CONFIG.CELL_SIZE;
    const flatX = 3 * cs + cs * 0.5;
    const flatY = 3 * cs + cs * 0.5;

    // Off-road civilian query: roadMult === 1 skips getRoadTierAt and getSlopeAt
    getRoadSpeedSpy.mockReturnValue(1.0);
    expect(terrain.getMovementModifier(flatX, flatY)).toBeCloseTo(WINTER_OFF_ROAD_SPEED_MULT, 5);
    expect(getSlopeAtSpy).not.toHaveBeenCalled();
    expect(getRoadTierSpy).not.toHaveBeenCalled();

    // Military query on paved road: uses roadMult directly without calling getRoadTierAt or getSlopeAt
    getRoadSpeedSpy.mockReturnValue(1.22);
    const milMod = terrain.getMovementModifier(flatX, flatY, UnitType.CAVALRY);
    expect(milMod).toBeGreaterThan(1.0);
    expect(getSlopeAtSpy).not.toHaveBeenCalled();
    expect(getRoadTierSpy).not.toHaveBeenCalled();

    // Steep slope still applies uphill penalty accurately without calling getSlopeAt
    for (let gy = 5; gy <= 8; gy++) {
      for (let gx = 5; gx <= 8; gx++) {
        grid[gy * width + gx] = 0.5 + (gx - 5) * 0.15 + (gy - 5) * 0.15;
      }
    }
    getRoadSpeedSpy.mockReturnValue(1.0);
    env.scene.currentSeason = Season.SPRING;
    const slopeX = 6 * cs + cs * 0.25;
    const slopeY = 6 * cs + cs * 0.25;
    expect(terrain.getMovementModifier(slopeX, slopeY)).toBeCloseTo(TERRAIN_CONFIG.UPHILL_SPEED_PENALTY, 5);
    expect(getSlopeAtSpy).not.toHaveBeenCalled();

    terrain.destroy();
  });

  it('guards prototype/unknown presets, non-finite map sizes, NaN queries, and out-of-bounds combat modifiers', () => {
    const env = createMockScene();
    const protoTerrain = new TerrainSystem(
      env.scene as never,
      Number.NaN,
      -500,
      Number.NaN,
      'toString' as unknown as MapPreset,
    );
    expect(protoTerrain.getPreset()).toBe(MapPreset.STANDARD);
    expect(protoTerrain.getGridDimensions().width).toBeGreaterThanOrEqual(1);
    expect(protoTerrain.getGridDimensions().height).toBeGreaterThanOrEqual(1);
    protoTerrain.destroy();

    const terrain = new TerrainSystem(env.scene as never, 640, 640, 5, MapPreset.STANDARD);
    const grid = terrain.getHeightMapData();
    grid.fill(0.5);

    // NaN coordinates must return NO_TERRAIN / safe defaults instead of undefined or NaN
    expect(terrain.getHeightAt(Number.NaN, 100)).toBe(NO_TERRAIN);
    expect(terrain.getHeightAt(100, Number.POSITIVE_INFINITY)).toBe(NO_TERRAIN);
    expect(terrain.getHeightInterpolated(Number.NaN, 100)).toBe(NO_TERRAIN);
    expect(terrain.getSlopeAt(Number.NaN, 100)).toEqual({ slope: 0, isBuildable: false });
    expect(terrain.isRiverAt(Number.NaN, 100)).toBe(false);

    // Out-of-bounds or NaN combatant must not trigger bogus high-ground bonuses
    const vsOobDefender = terrain.getCombatModifiers(200, 200, -500, -500);
    expect(vsOobDefender.attackBonus).toBe(0);
    expect(vsOobDefender.defenseBonus).toBe(0);
    const vsNanAttacker = terrain.getCombatModifiers(Number.NaN, 200, 200, 200);
    expect(vsNanAttacker.attackBonus).toBe(0);
    expect(vsNanAttacker.defenseBonus).toBe(0);

    // Non-finite flattenAroundWorld must safely no-op without modifying the entire map
    terrain.flattenAroundWorld(200, 200, Number.POSITIVE_INFINITY, 0.99);
    terrain.flattenAroundWorld(Number.NaN, 200, 100, 0.99);
    expect(grid[0]).toBe(0.5);

    // Non-finite timestamps must not poison throttling state
    terrain.visualSprite = env.visualSprite as never;
    terrain.update(Number.NaN);
    expect(env.setTint).not.toHaveBeenCalled();
    terrain.update(1000);
    expect(env.setTint).toHaveBeenCalledTimes(1);

    terrain.destroy();
  });
});
