import { describe, expect, it } from 'vitest';

import { Season, UnitType } from '../../types';
import {
  MILITARY_INFANTRY_TRAFFIC_HEAT,
  MILITARY_MOUNTED_TRAFFIC_HEAT,
  MILITARY_SIEGE_TRAFFIC_HEAT,
  resolveMilitaryRoadTrafficHeat,
  resolveMilitaryWeatherSpeedMultiplier,
} from './MilitaryMarchModel';

describe('MilitaryMarchModel', () => {
  it('scales emergent road traffic heat by unit weight class and excludes non-military entities', () => {
    expect(resolveMilitaryRoadTrafficHeat(UnitType.RAM)).toBe(MILITARY_SIEGE_TRAFFIC_HEAT);
    expect(resolveMilitaryRoadTrafficHeat(UnitType.CAVALRY)).toBe(MILITARY_MOUNTED_TRAFFIC_HEAT);
    expect(resolveMilitaryRoadTrafficHeat(UnitType.CHARIOT)).toBe(MILITARY_MOUNTED_TRAFFIC_HEAT);
    expect(resolveMilitaryRoadTrafficHeat(UnitType.PIKESMAN)).toBe(MILITARY_INFANTRY_TRAFFIC_HEAT);
    expect(resolveMilitaryRoadTrafficHeat(UnitType.LEGION)).toBe(MILITARY_INFANTRY_TRAFFIC_HEAT);
    expect(resolveMilitaryRoadTrafficHeat(UnitType.ARCHER)).toBe(MILITARY_INFANTRY_TRAFFIC_HEAT);

    expect(MILITARY_SIEGE_TRAFFIC_HEAT).toBeGreaterThan(MILITARY_MOUNTED_TRAFFIC_HEAT);
    expect(MILITARY_MOUNTED_TRAFFIC_HEAT).toBeGreaterThan(MILITARY_INFANTRY_TRAFFIC_HEAT);

    expect(resolveMilitaryRoadTrafficHeat(UnitType.VILLAGER)).toBe(0);
    expect(resolveMilitaryRoadTrafficHeat(UnitType.ANIMAL)).toBe(0);
    expect(resolveMilitaryRoadTrafficHeat(undefined)).toBe(0);
  });

  it('preserves exact 1.0x marching speed when season is absent, Summer, or Autumn', () => {
    expect(resolveMilitaryWeatherSpeedMultiplier(undefined, 1.0, UnitType.PIKESMAN)).toBe(1.0);
    expect(resolveMilitaryWeatherSpeedMultiplier(Season.SUMMER, 1.0, UnitType.RAM)).toBe(1.0);
    expect(resolveMilitaryWeatherSpeedMultiplier(Season.AUTUMN, 1.0, UnitType.CAVALRY)).toBe(1.0);
  });

  it('slows unpaved marches in Spring mud and Winter snow while paved Roman roads preserve strategic mobility', () => {
    const springUnpavedRam = resolveMilitaryWeatherSpeedMultiplier(Season.SPRING, 1.0, UnitType.RAM);
    const springPavedRam = resolveMilitaryWeatherSpeedMultiplier(Season.SPRING, 1.22, UnitType.RAM);
    expect(springUnpavedRam).toBeLessThan(1.0);
    expect(springPavedRam).toBe(1.0);

    const winterUnpavedInfantry = resolveMilitaryWeatherSpeedMultiplier(Season.WINTER, 1.0, UnitType.PIKESMAN);
    const winterUnpavedCavalry = resolveMilitaryWeatherSpeedMultiplier(Season.WINTER, 1.0, UnitType.CAVALRY);
    const winterUnpavedRam = resolveMilitaryWeatherSpeedMultiplier(Season.WINTER, 1.0, UnitType.RAM);
    const winterPavedRam = resolveMilitaryWeatherSpeedMultiplier(Season.WINTER, 1.22, UnitType.RAM);

    expect(winterUnpavedRam).toBeLessThan(winterUnpavedCavalry);
    expect(winterUnpavedCavalry).toBeLessThan(winterUnpavedInfantry);
    expect(winterUnpavedInfantry).toBeLessThan(winterPavedRam);
    expect(winterPavedRam).toBeCloseTo(0.97, 5);
  });
});
