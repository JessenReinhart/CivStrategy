import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Math: {
      Clamp: (value: number, min: number, max: number) => Math.min(max, Math.max(min, value)),
    },
  },
}));

vi.mock('../MainScene', () => ({ MainScene: class {} }));

import { Season, UnitType } from '../../types';
import type { MainScene } from '../MainScene';
import {
  MILITARY_INFANTRY_TRAFFIC_HEAT,
  MILITARY_MOUNTED_TRAFFIC_HEAT,
  MILITARY_ROAD_STAMP_INTERVAL_MS,
  MILITARY_SIEGE_TRAFFIC_HEAT,
} from '../runtime/MilitaryMarchModel';
import { TerrainSystem } from './TerrainSystem';

function makeTerrainScene(overrides: Record<string, unknown> = {}): MainScene {
  return {
    currentSeason: undefined,
    stressTestConfig: undefined,
    units: { getChildren: () => [] },
    add: {
      sprite: vi.fn(),
      graphics: vi.fn(() => ({
        setDepth: vi.fn().mockReturnThis(),
        clear: vi.fn(),
        fillStyle: vi.fn().mockReturnThis(),
        fillRect: vi.fn().mockReturnThis(),
        destroy: vi.fn(),
      })),
    },
    textures: { exists: vi.fn(() => false) },
    events: { on: vi.fn(), once: vi.fn(), off: vi.fn() },
    ...overrides,
  } as unknown as MainScene;
}

describe('TerrainSystem Living City military road wear & seasonal mobility', () => {
  it('stamps throttled campaign road traffic for moving military units only and bypasses stressTestConfig', () => {
    const units = [
      { active: true, x: 120, y: 120, unitType: UnitType.PIKESMAN, body: { velocity: { x: 80, y: 0 } } },
      { active: true, x: 160, y: 120, unitType: UnitType.CAVALRY, body: { velocity: { x: 130, y: 0 } } },
      { active: true, x: 200, y: 120, unitType: UnitType.RAM, body: { velocity: { x: 45, y: 0 } } },
      { active: true, x: 240, y: 120, unitType: UnitType.PIKESMAN, body: { velocity: { x: 0, y: 0 } } }, // stationary
      { active: false, x: 280, y: 120, unitType: UnitType.CAVALRY, body: { velocity: { x: 100, y: 0 } } }, // inactive
      { active: true, x: 320, y: 120, unitType: UnitType.VILLAGER, body: { velocity: { x: 60, y: 0 } } }, // non-military
    ];
    const scene = makeTerrainScene({
      units: { getChildren: () => units },
    });
    const terrain = new TerrainSystem(scene, 512, 512, 42);
    const recordSpy = vi.spyOn(terrain.emergentRoads, 'recordTrafficAt').mockReturnValue(true);
    vi.spyOn(terrain.emergentRoads, 'update').mockImplementation(() => undefined);

    terrain.updateEmergentRoads(1_000);
    expect(recordSpy).toHaveBeenCalledTimes(3);
    expect(recordSpy).toHaveBeenNthCalledWith(1, 120, 120, MILITARY_INFANTRY_TRAFFIC_HEAT);
    expect(recordSpy).toHaveBeenNthCalledWith(2, 160, 120, MILITARY_MOUNTED_TRAFFIC_HEAT);
    expect(recordSpy).toHaveBeenNthCalledWith(3, 200, 120, MILITARY_SIEGE_TRAFFIC_HEAT);

    // Within throttle window: no duplicate writes
    terrain.updateEmergentRoads(1_000 + MILITARY_ROAD_STAMP_INTERVAL_MS - 100);
    expect(recordSpy).toHaveBeenCalledTimes(3);

    // Past throttle window: stamps again
    terrain.updateEmergentRoads(1_000 + MILITARY_ROAD_STAMP_INTERVAL_MS + 50);
    expect(recordSpy).toHaveBeenCalledTimes(6);

    // Under stressTestConfig: military stamping is completely skipped
    (scene as unknown as Record<string, unknown>).stressTestConfig = { enabled: true };
    terrain.updateEmergentRoads(1_000 + MILITARY_ROAD_STAMP_INTERVAL_MS * 3);
    expect(recordSpy).toHaveBeenCalledTimes(6);
  });

  it('preserves paved Roman road mobility over unpaved winter terrain in getMovementModifier', () => {
    const scene = makeTerrainScene({ currentSeason: Season.WINTER });
    const terrain = new TerrainSystem(scene, 512, 512, 42);
    vi.spyOn(terrain, 'getSlopeAt').mockReturnValue({ slope: 0, normalX: 0, normalY: 0, angle: 0 } as never);

    const roadSpeedSpy = vi.spyOn(terrain.emergentRoads, 'getRoadSpeedMultiplierAt');

    roadSpeedSpy.mockReturnValue(1.0);
    const unpavedWinter = terrain.getMovementModifier(128, 128, UnitType.RAM);

    roadSpeedSpy.mockReturnValue(1.22);
    const pavedWinter = terrain.getMovementModifier(128, 128, UnitType.RAM);

    expect(unpavedWinter).toBeCloseTo(0.84, 5);
    expect(pavedWinter).toBeCloseTo(1.22 * 0.97, 5);
    expect(pavedWinter).toBeGreaterThan(unpavedWinter * 1.35);

    // Summer preserves exact 1.0x road multiplier
    (scene as unknown as Record<string, unknown>).currentSeason = Season.SUMMER;
    roadSpeedSpy.mockReturnValue(1.0);
    expect(terrain.getMovementModifier(128, 128, UnitType.RAM)).toBeCloseTo(1.0, 5);
  });
});
