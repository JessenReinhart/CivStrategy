import { describe, expect, it } from 'vitest';
import { Season } from '../../types';
import {
  SEASON_TERRAIN_TINTS,
  WINTER_OFF_ROAD_SPEED_MULT,
  WINTER_RIVER_CROSSING_SPEED_MULT,
  computeDiurnalTerrainMultiplier,
  computeSeasonalOffRoadMultiplier,
  computeSeasonalRiverCrossingMultiplier,
  computeTerrainTintColor,
} from './TerrainAtmosphereModel';

function unpackRgb(color: number): { r: number; g: number; b: number } {
  return {
    r: (color >> 16) & 0xff,
    g: (color >> 8) & 0xff,
    b: color & 0xff,
  };
}

describe('TerrainAtmosphereModel', () => {
  it('produces distinct, high-legibility midday palettes for all four seasons', () => {
    const spring = unpackRgb(computeTerrainTintColor({
      fromSeason: Season.SPRING,
      toSeason: Season.SPRING,
      seasonBlend: 1,
      normalizedDay: 0.5,
    }));
    const summer = unpackRgb(computeTerrainTintColor({
      fromSeason: Season.SUMMER,
      toSeason: Season.SUMMER,
      seasonBlend: 1,
      normalizedDay: 0.5,
    }));
    const autumn = unpackRgb(computeTerrainTintColor({
      fromSeason: Season.AUTUMN,
      toSeason: Season.AUTUMN,
      seasonBlend: 1,
      normalizedDay: 0.5,
    }));
    const winter = unpackRgb(computeTerrainTintColor({
      fromSeason: Season.WINTER,
      toSeason: Season.WINTER,
      seasonBlend: 1,
      normalizedDay: 0.5,
    }));

    expect(spring).toEqual(SEASON_TERRAIN_TINTS[Season.SPRING]);
    expect(summer).toEqual(SEASON_TERRAIN_TINTS[Season.SUMMER]);
    expect(autumn).toEqual(SEASON_TERRAIN_TINTS[Season.AUTUMN]);
    expect(winter).toEqual(SEASON_TERRAIN_TINTS[Season.WINTER]);

    // Autumn is warmer (r > b), Winter is cooler (b > r).
    expect(autumn.r).toBeGreaterThan(autumn.b);
    expect(winter.b).toBeGreaterThan(winter.r);
  });

  it('smoothly interpolates between seasons as seasonBlend advances from 0 to 1', () => {
    const start = unpackRgb(computeTerrainTintColor({
      fromSeason: Season.AUTUMN,
      toSeason: Season.WINTER,
      seasonBlend: 0,
      normalizedDay: 0.5,
    }));
    const mid = unpackRgb(computeTerrainTintColor({
      fromSeason: Season.AUTUMN,
      toSeason: Season.WINTER,
      seasonBlend: 0.5,
      normalizedDay: 0.5,
    }));
    const end = unpackRgb(computeTerrainTintColor({
      fromSeason: Season.AUTUMN,
      toSeason: Season.WINTER,
      seasonBlend: 1,
      normalizedDay: 0.5,
    }));

    expect(mid.r).toBeLessThan(start.r);
    expect(mid.r).toBeGreaterThan(end.r);
    expect(mid.b).toBeGreaterThan(start.b);
    expect(mid.b).toBeLessThan(end.b);
  });

  it('applies warm golden-hour lift at dawn/dusk and restrained cool grounding at night', () => {
    const noon = computeDiurnalTerrainMultiplier(0.5);
    expect(noon).toEqual({ r: 1, g: 1, b: 1 });

    const dawn = computeDiurnalTerrainMultiplier(6.5 / 24);
    const dusk = computeDiurnalTerrainMultiplier(18 / 24);
    expect(dawn.r).toBeGreaterThan(dawn.b);
    expect(dusk.r).toBeGreaterThan(dusk.b);

    const midnight = computeDiurnalTerrainMultiplier(0);
    // Cool night grounding (b > r) while keeping brightness above 0.75 so terrain stays legible.
    expect(midnight.b).toBeGreaterThan(midnight.r);
    expect(midnight.r).toBeGreaterThanOrEqual(0.75);
    expect(midnight.g).toBeGreaterThanOrEqual(0.78);
    expect(midnight.b).toBeGreaterThanOrEqual(0.82);
  });

  it('handles non-finite or wrapped normalizedDay inputs safely', () => {
    const fallback = computeDiurnalTerrainMultiplier(Number.NaN);
    expect(fallback).toEqual({ r: 1, g: 1, b: 1 });

    const wrappedA = computeDiurnalTerrainMultiplier(1.5);
    const wrappedB = computeDiurnalTerrainMultiplier(-0.5);
    expect(wrappedA).toEqual({ r: 1, g: 1, b: 1 });
    expect(wrappedB).toEqual({ r: 1, g: 1, b: 1 });
  });

  it('eases river crossing penalty during Winter frozen rivers and preserves base penalty otherwise', () => {
    expect(computeSeasonalRiverCrossingMultiplier(Season.SPRING, 0.5)).toBe(0.5);
    expect(computeSeasonalRiverCrossingMultiplier(Season.SUMMER, 0.5)).toBe(0.5);
    expect(computeSeasonalRiverCrossingMultiplier(Season.AUTUMN, 0.5)).toBe(0.5);
    expect(computeSeasonalRiverCrossingMultiplier(Season.WINTER, 0.5)).toBe(
      WINTER_RIVER_CROSSING_SPEED_MULT,
    );
  });

  it('applies winter off-road snow drag only when roadTier === 0 and bypasses it on emergent roads', () => {
    expect(computeSeasonalOffRoadMultiplier(Season.WINTER, 0)).toBe(WINTER_OFF_ROAD_SPEED_MULT);
    expect(computeSeasonalOffRoadMultiplier(Season.WINTER, 1)).toBe(1.0);
    expect(computeSeasonalOffRoadMultiplier(Season.WINTER, 2)).toBe(1.0);
    expect(computeSeasonalOffRoadMultiplier(Season.WINTER, 3)).toBe(1.0);
    expect(computeSeasonalOffRoadMultiplier(Season.SPRING, 0)).toBe(1.0);
    expect(computeSeasonalOffRoadMultiplier(Season.AUTUMN, 0)).toBe(1.0);
  });

  it('guards NaN seasonBlend against pitch-black tint collapse and handles non-finite roadTier', () => {
    const tint = unpackRgb(computeTerrainTintColor({
      fromSeason: Season.AUTUMN,
      toSeason: Season.WINTER,
      seasonBlend: Number.NaN,
      normalizedDay: 0.5,
    }));
    expect(tint).toEqual(SEASON_TERRAIN_TINTS[Season.AUTUMN]);
    expect(computeSeasonalOffRoadMultiplier(Season.WINTER, Number.NaN)).toBe(WINTER_OFF_ROAD_SPEED_MULT);
  });
});
