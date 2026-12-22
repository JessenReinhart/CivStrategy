import { Age, Season } from '../../types';
import type { DistrictArchetype, DistrictStatus } from './EmergentDistrictModel';

export interface RoadSeasonPalette {
  readonly season: Season;
  readonly wornVerge: string;
  readonly wornCore: string;
  readonly dirtVerge: string;
  readonly dirtFallback: string;
  readonly dirtTrackHighlight: string;
  readonly pavedVerge: string;
  readonly pavedCurb: string;
  readonly pavedFallback: string;
  /** Optional subtle surface glaze painted over paved Roman stone to harmonize with seasonal weather. */
  readonly pavedWeatherGlaze: string | null;
}

export interface DistrictPlazaPromotion {
  /** Traffic heat added per decay/refresh cycle to qualifying plaza cells (`0` when ineligible). */
  readonly heatPerCycle: number;
  /** Whether civic upkeep radiates to the 4 cardinal neighbor cells around the district centroid. */
  readonly includeCardinalNeighbors: boolean;
}

const NO_PLAZA_PROMOTION: DistrictPlazaPromotion = Object.freeze({
  heatPerCycle: 0,
  includeCardinalNeighbors: false,
});

const URBAN_PLAZA_PROMOTION: DistrictPlazaPromotion = Object.freeze({
  heatPerCycle: 2.5,
  includeCardinalNeighbors: true,
});

const URBAN_CORE_PROMOTION: DistrictPlazaPromotion = Object.freeze({
  heatPerCycle: 1.5,
  includeCardinalNeighbors: false,
});

const ROAD_SEASON_PALETTES: Record<Season, RoadSeasonPalette> = {
  [Season.SPRING]: Object.freeze({
    season: Season.SPRING,
    wornVerge: 'rgba(102, 108, 68, 0.24)',
    wornCore: 'rgba(116, 98, 66, 0.48)',
    dirtVerge: 'rgba(98, 80, 52, 0.34)',
    dirtFallback: 'rgba(124, 96, 62, 0.84)',
    dirtTrackHighlight: 'rgba(146, 118, 82, 0.30)',
    pavedVerge: 'rgba(98, 102, 82, 0.34)',
    pavedCurb: 'rgba(72, 74, 68, 0.78)',
    pavedFallback: 'rgba(148, 148, 140, 0.92)',
    pavedWeatherGlaze: 'rgba(130, 152, 168, 0.10)',
  }),
  [Season.SUMMER]: Object.freeze({
    season: Season.SUMMER,
    wornVerge: 'rgba(128, 114, 76, 0.22)',
    wornCore: 'rgba(142, 122, 82, 0.44)',
    dirtVerge: 'rgba(132, 104, 66, 0.28)',
    dirtFallback: 'rgba(154, 122, 80, 0.80)',
    dirtTrackHighlight: 'rgba(178, 146, 102, 0.34)',
    pavedVerge: 'rgba(124, 114, 96, 0.32)',
    pavedCurb: 'rgba(88, 82, 72, 0.72)',
    pavedFallback: 'rgba(164, 158, 146, 0.92)',
    pavedWeatherGlaze: null,
  }),
  [Season.AUTUMN]: Object.freeze({
    season: Season.AUTUMN,
    wornVerge: 'rgba(148, 106, 60, 0.26)',
    wornCore: 'rgba(136, 104, 68, 0.46)',
    dirtVerge: 'rgba(152, 102, 54, 0.32)',
    dirtFallback: 'rgba(144, 108, 70, 0.82)',
    dirtTrackHighlight: 'rgba(176, 134, 84, 0.32)',
    pavedVerge: 'rgba(144, 108, 68, 0.34)',
    pavedCurb: 'rgba(88, 76, 64, 0.74)',
    pavedFallback: 'rgba(158, 148, 134, 0.92)',
    pavedWeatherGlaze: 'rgba(182, 124, 64, 0.08)',
  }),
  [Season.WINTER]: Object.freeze({
    season: Season.WINTER,
    wornVerge: 'rgba(208, 220, 232, 0.30)',
    wornCore: 'rgba(148, 148, 142, 0.44)',
    dirtVerge: 'rgba(218, 228, 238, 0.38)',
    dirtFallback: 'rgba(142, 138, 132, 0.82)',
    dirtTrackHighlight: 'rgba(212, 222, 232, 0.36)',
    pavedVerge: 'rgba(224, 234, 244, 0.44)',
    pavedCurb: 'rgba(92, 104, 118, 0.78)',
    pavedFallback: 'rgba(172, 178, 184, 0.94)',
    pavedWeatherGlaze: 'rgba(226, 238, 248, 0.24)',
  }),
};

/**
 * Returns a pre-allocated, frozen seasonal road painting palette (zero allocations).
 * Falls back to Summer when season is undefined.
 */
export function resolveRoadSeasonPalette(season: Season | undefined): RoadSeasonPalette {
  if (typeof season === 'string' && Object.prototype.hasOwnProperty.call(ROAD_SEASON_PALETTES, season)) {
    return ROAD_SEASON_PALETTES[season];
  }
  return ROAD_SEASON_PALETTES[Season.SUMMER];
}

/**
 * Computes seasonal overgrowth decay for lightly trodden `WORN_TRAIL` cells.
 * Lush Spring/Summer turf reclaims abandoned trails faster; frozen Winter ground
 * preserves worn tracks longer. Missing season returns the exact `baseDecay`.
 */
export function resolveSeasonalTrailDecay(
  season: Season | undefined,
  baseDecay: number,
): number {
  if (!Number.isFinite(baseDecay) || baseDecay <= 0) return 0;
  switch (season) {
    case Season.SPRING:
      return baseDecay * 1.35;
    case Season.SUMMER:
      return baseDecay * 1.15;
    case Season.AUTUMN:
      return baseDecay;
    case Season.WINTER:
      return baseDecay * 0.5;
    default:
      return baseDecay;
  }
}

/**
 * Pure thriving-district civic plaza paving evaluator.
 * In Town Age and City-State Age, thriving urban centers (`civic`, `market`) gradually
 * invest paving upkeep across their central plaza (centroid + 4 cardinal cells),
 * while thriving `craftsmen`, `military`, and `residential` quarters pave their
 * core intersection. Rural `farmlands`, Village Age settlements, and non-thriving
 * districts receive no automatic paving promotion.
 */
export function resolveDistrictPlazaPromotion(
  archetype: DistrictArchetype,
  status: DistrictStatus,
  age: Age,
): DistrictPlazaPromotion {
  if (status !== 'thriving' || age === Age.VILLAGE) {
    return NO_PLAZA_PROMOTION;
  }

  if (archetype === 'civic' || archetype === 'market') {
    return URBAN_PLAZA_PROMOTION;
  }

  if (archetype === 'craftsmen' || archetype === 'military' || archetype === 'residential') {
    return URBAN_CORE_PROMOTION;
  }

  return NO_PLAZA_PROMOTION;
}
