import { describe, expect, it } from 'vitest';
import { AnimalSpecies, Season } from '../../types';
import {
  computeUrbanAvoidanceVector,
  isInsideUrbanDistrict,
  resolveWildlifeEcology,
} from './WildlifeEcologyModel';

describe('WildlifeEcologyModel', () => {
  it('returns frozen pre-allocated seasonal/diurnal ecology profiles across all 4 species', () => {
    const wolfDay = resolveWildlifeEcology(AnimalSpecies.WOLF, Season.SPRING, 12);
    const wolfNight = resolveWildlifeEcology(AnimalSpecies.WOLF, Season.SPRING, 22);
    const wolfWinterNight = resolveWildlifeEcology(AnimalSpecies.WOLF, Season.WINTER, 2);

    expect(Object.isFrozen(wolfDay)).toBe(true);
    expect(resolveWildlifeEcology(AnimalSpecies.WOLF, Season.SPRING, 14)).toBe(wolfDay);
    expect(wolfNight.isNocturnalActive).toBe(true);
    expect(wolfNight.huntRangeMult).toBeGreaterThan(wolfDay.huntRangeMult);
    expect(wolfWinterNight.huntRangeMult).toBeGreaterThan(wolfNight.huntRangeMult);

    const deerDay = resolveWildlifeEcology(AnimalSpecies.DEER, Season.SUMMER, 11);
    const deerNight = resolveWildlifeEcology(AnimalSpecies.DEER, Season.SUMMER, 23);
    const deerWinter = resolveWildlifeEcology(AnimalSpecies.DEER, Season.WINTER, 12);
    expect(deerDay.wanderChanceMult).toBeGreaterThan(deerNight.wanderChanceMult);
    expect(deerNight.fearRangeMult).toBeGreaterThan(deerDay.fearRangeMult);
    expect(deerWinter.wanderChanceMult).toBeLessThan(deerDay.wanderChanceMult);

    const boarAutumn = resolveWildlifeEcology(AnimalSpecies.BOAR, Season.AUTUMN, 14);
    const boarWinter = resolveWildlifeEcology(AnimalSpecies.BOAR, Season.WINTER, 14);
    expect(boarAutumn.wanderChanceMult).toBeGreaterThan(boarWinter.wanderChanceMult);
    expect(boarWinter.speedMult).toBeLessThan(boarAutumn.speedMult);
  });

  it('handles missing, non-finite, and wrapped hours safely', () => {
    const dayFallback = resolveWildlifeEcology(AnimalSpecies.WOLF, Season.SPRING, undefined);
    expect(dayFallback.isNocturnalActive).toBe(false);
    expect(resolveWildlifeEcology(AnimalSpecies.WOLF, Season.SPRING, Number.NaN)).toBe(dayFallback);
    expect(resolveWildlifeEcology(AnimalSpecies.WOLF, Season.SPRING, -2).isNocturnalActive).toBe(true); // 22:00
    expect(resolveWildlifeEcology(AnimalSpecies.WOLF, Season.SPRING, 36).isNocturnalActive).toBe(false); // 12:00
  });

  it('detects urban district containment and computes normalized outward avoidance vectors', () => {
    const districts = [
      { centroid: { x: 500, y: 500 }, radius: 150 },
    ];

    expect(isInsideUrbanDistrict(520, 500, districts, 72)).toBe(true);
    expect(isInsideUrbanDistrict(900, 900, districts, 72)).toBe(false);
    expect(isInsideUrbanDistrict(500, 500, undefined)).toBe(false);

    const push = computeUrbanAvoidanceVector(600, 500, districts, 72);
    expect(push).not.toBeNull();
    expect(push!.dx).toBeCloseTo(1, 4);
    expect(push!.dy).toBeCloseTo(0, 4);

    // Exact center fallback produces deterministic unit vector
    const centerPush = computeUrbanAvoidanceVector(500, 500, districts, 72);
    expect(centerPush).toEqual({ dx: 1, dy: 0 });

    // Outside district returns null
    expect(computeUrbanAvoidanceVector(950, 950, districts, 72)).toBeNull();
  });

  it('guards non-finite coordinates, NaN buffers, and malformed districts without emitting NaN vectors', () => {
    const mixedDistricts = [
      null as unknown as { centroid: { x: number; y: number }; radius: number },
      { centroid: { x: Number.NaN, y: 500 }, radius: 200 },
      { centroid: { x: 500, y: 500 }, radius: Number.NaN },
    ];

    expect(isInsideUrbanDistrict(Number.NaN, 500, mixedDistricts, 72)).toBe(false);
    expect(computeUrbanAvoidanceVector(Number.NaN, 500, mixedDistricts, 72)).toBeNull();
    expect(computeUrbanAvoidanceVector(500, Number.POSITIVE_INFINITY, mixedDistricts, 72)).toBeNull();

    // NaN radius falls back to 0 + default buffer (72), skipping null/NaN-centroid entries
    expect(isInsideUrbanDistrict(550, 500, mixedDistricts, Number.NaN)).toBe(true);
    const safePush = computeUrbanAvoidanceVector(550, 500, mixedDistricts, Number.NaN);
    expect(safePush).not.toBeNull();
    expect(safePush!.dx).toBeCloseTo(1, 4);
    expect(safePush!.dy).toBeCloseTo(0, 4);
  });
});
