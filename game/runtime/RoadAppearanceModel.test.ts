import { describe, expect, it } from 'vitest';
import { Age, Season } from '../../types';
import {
  resolveDistrictPlazaPromotion,
  resolveRoadSeasonPalette,
  resolveSeasonalTrailDecay,
} from './RoadAppearanceModel';

describe('RoadAppearanceModel', () => {
  it('returns pre-allocated frozen palettes per season and defaults to Summer when absent', () => {
    const fallback = resolveRoadSeasonPalette(undefined);
    const summer = resolveRoadSeasonPalette(Season.SUMMER);
    const spring = resolveRoadSeasonPalette(Season.SPRING);
    const autumn = resolveRoadSeasonPalette(Season.AUTUMN);
    const winter = resolveRoadSeasonPalette(Season.WINTER);

    expect(fallback).toBe(summer);
    expect(Object.isFrozen(summer)).toBe(true);
    expect(summer.pavedWeatherGlaze).toBeNull();
    expect(spring.pavedWeatherGlaze).toBeTruthy();
    expect(autumn.pavedWeatherGlaze).toBeTruthy();
    expect(winter.pavedWeatherGlaze).toBeTruthy();

    // Each season has a distinct visual identity for road verges
    expect(new Set([spring.dirtVerge, summer.dirtVerge, autumn.dirtVerge, winter.dirtVerge]).size).toBe(4);
  });

  it('guards resolveRoadSeasonPalette against Object.prototype keys and unknown season strings', () => {
    const summer = resolveRoadSeasonPalette(Season.SUMMER);
    for (const badKey of ['toString', 'constructor', 'valueOf', '__proto__', 'monsoon'] as const) {
      expect(resolveRoadSeasonPalette(badKey as never)).toBe(summer);
    }
  });

  it('scales worn-trail overgrowth decay by season and preserves baseDecay when season is omitted', () => {
    const base = 0.2;
    expect(resolveSeasonalTrailDecay(undefined, base)).toBeCloseTo(base, 6);
    expect(resolveSeasonalTrailDecay(Season.AUTUMN, base)).toBeCloseTo(base, 6);
    expect(resolveSeasonalTrailDecay(Season.SPRING, base)).toBeGreaterThan(
      resolveSeasonalTrailDecay(Season.SUMMER, base),
    );
    expect(resolveSeasonalTrailDecay(Season.SUMMER, base)).toBeGreaterThan(base);
    expect(resolveSeasonalTrailDecay(Season.WINTER, base)).toBeLessThan(base);
    expect(resolveSeasonalTrailDecay(Season.SPRING, 0)).toBe(0);
    expect(resolveSeasonalTrailDecay(Season.SPRING, Number.NaN)).toBe(0);
  });

  it('promotes thriving Town/City-State Age urban plazas while excluding Village Age, rural farmlands, and non-thriving districts', () => {
    const civicTown = resolveDistrictPlazaPromotion('civic', 'thriving', Age.TOWN);
    const marketCastle = resolveDistrictPlazaPromotion('market', 'thriving', Age.CITY_STATE);
    expect(civicTown.heatPerCycle).toBeGreaterThan(0);
    expect(civicTown.includeCardinalNeighbors).toBe(true);
    expect(marketCastle).toBe(civicTown);

    const craftsmenTown = resolveDistrictPlazaPromotion('craftsmen', 'thriving', Age.TOWN);
    expect(craftsmenTown.heatPerCycle).toBeGreaterThan(0);
    expect(craftsmenTown.heatPerCycle).toBeLessThan(civicTown.heatPerCycle);
    expect(craftsmenTown.includeCardinalNeighbors).toBe(false);

    // Village Age, farmlands, and non-thriving statuses receive zero civic plaza promotion
    expect(resolveDistrictPlazaPromotion('civic', 'thriving', Age.VILLAGE).heatPerCycle).toBe(0);
    expect(resolveDistrictPlazaPromotion('farmlands', 'thriving', Age.CITY_STATE).heatPerCycle).toBe(0);
    expect(resolveDistrictPlazaPromotion('market', 'stable', Age.TOWN).heatPerCycle).toBe(0);
    expect(resolveDistrictPlazaPromotion('civic', 'damaged', Age.CITY_STATE).heatPerCycle).toBe(0);
    expect(resolveDistrictPlazaPromotion('military', 'under_attack', Age.CITY_STATE).heatPerCycle).toBe(0);
  });
});
