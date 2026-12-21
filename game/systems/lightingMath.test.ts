import { describe, expect, it } from 'vitest';

import { Season } from '../../types';
import {
  NEUTRAL_PROSPERITY_LIGHTING_PROFILE,
  NEUTRAL_SEASONAL_LIGHTING_PROFILE,
  calculateCaravanLanternAlpha,
  calculateLanternGlow,
  calculateLocalLightAlpha,
  calculateRaidFireFlicker,
  calculateRaidFirelightAlpha,
  calculateRoadBrazierAlpha,
  calculateSettlementLightAlpha,
  calculateSunlightStyle,
  calculateTorchFlicker,
  calculateWaterSpecularShimmer,
  resolveProsperityLightingProfile,
  resolveSeasonalLightingProfile,
  selectSpacedRoadBrazierCells,
  tintSettlementLightColor,
  type WaterSpecularShimmer,
} from './lightingMath';

describe('calculateSunlightStyle', () => {
  it('removes direct sunlight at night', () => {
    const style = calculateSunlightStyle(22, 0, 0);

    expect(style.directionalAlpha).toBe(0);
    expect(style.shadeAlpha).toBe(0);
  });

  it('keeps noon highlights restrained while preserving directional shade', () => {
    const style = calculateSunlightStyle(12, 1, 1);

    expect(style.directionalAlpha).toBeGreaterThanOrEqual(0.07);
    expect(style.directionalAlpha).toBeLessThanOrEqual(0.09);
    expect(style.shadeAlpha).toBeGreaterThanOrEqual(0.30);
    expect(style.shadeAlpha).toBeLessThanOrEqual(0.34);
  });

  it('warms and strengthens directional contrast as the sun gets lower', () => {
    const noon = calculateSunlightStyle(12, 1, 1);
    const lateAfternoon = calculateSunlightStyle(17, 0.55, 0.25);

    expect(lateAfternoon.directionalAlpha).toBeGreaterThan(noon.directionalAlpha);
    expect(lateAfternoon.directionalAlpha).toBeLessThan(0.12);
    expect(lateAfternoon.shadeAlpha).toBeGreaterThan(noon.shadeAlpha);
    expect(lateAfternoon.color).not.toBe(noon.color);
  });
});

describe('calculateLocalLightAlpha', () => {
  it('keeps bonfire glow subtle in bright daylight', () => {
    expect(calculateLocalLightAlpha(1, 0.05)).toBeLessThan(0.03);
  });

  it('makes emissive lights much stronger at night', () => {
    const noon = calculateLocalLightAlpha(1, 0.05);
    const night = calculateLocalLightAlpha(0, 0.58);

    expect(night).toBeGreaterThan(0.3);
    expect(night).toBeGreaterThan(noon * 10);
  });
});

describe('calculateSettlementLightAlpha', () => {
  it('stays completely off during bright daytime', () => {
    expect(calculateSettlementLightAlpha(1, 0.05)).toBe(0);
    expect(calculateSettlementLightAlpha(0.9, 0.16)).toBe(0);
  });

  it('ramps smoothly from dusk into warm nighttime radiance', () => {
    const dusk = calculateSettlementLightAlpha(0.3, 0.30);
    const night = calculateSettlementLightAlpha(0, 0.56);

    expect(dusk).toBeGreaterThan(0.08);
    expect(night).toBeGreaterThan(dusk);
    expect(night).toBeLessThanOrEqual(0.38);
  });
});

describe('calculateLanternGlow', () => {
  it('keeps settlement lantern breathing calmer than open bonfires and varies out of phase', () => {
    const first = calculateLanternGlow(1000, 0.4, 0.35);
    const second = calculateLanternGlow(1000, 3.1, 0.35);

    expect(first.scale).toBeGreaterThan(0.98);
    expect(first.scale).toBeLessThan(1.02);
    expect(first.alpha).toBeGreaterThan(0.94);
    expect(first.alpha).toBeLessThanOrEqual(1.0);
    expect(first.scale).not.toBeCloseTo(second.scale, 4);
  });
});

describe('calculateTorchFlicker', () => {
  it('keeps scale and alpha modulation within natural hearth bounds', () => {
    for (let t = 0; t <= 2000; t += 125) {
      const flicker = calculateTorchFlicker(t, 1.73);
      expect(flicker.scale).toBeGreaterThan(0.94);
      expect(flicker.scale).toBeLessThan(1.06);
      expect(flicker.alpha).toBeGreaterThanOrEqual(0.84);
      expect(flicker.alpha).toBeLessThanOrEqual(1.0);
      expect(flicker.tint).toBeGreaterThan(0xff0000);
    }
  });

  it('produces distinct phase states for different bonfire seeds', () => {
    const first = calculateTorchFlicker(420, 0.5);
    const second = calculateTorchFlicker(420, 2.9);

    expect(first.scale).not.toBeCloseTo(second.scale, 4);
    expect(first.tint).not.toBe(second.tint);
  });
});

describe('calculateWaterSpecularShimmer', () => {
  it('returns a subtle moonlit silver shimmer when direct sunlight is absent', () => {
    const night: WaterSpecularShimmer = calculateWaterSpecularShimmer(23, 0, 0, 500);

    expect(night.shimmerColor).toBe(0x7aa8d6);
    expect(night.shimmerAlpha).toBeGreaterThanOrEqual(0.02);
    expect(night.shimmerAlpha).toBeLessThanOrEqual(0.05);
  });

  it('shifts from warm golden-hour glint to cool aqua-white highlights at noon', () => {
    const goldenHour = calculateWaterSpecularShimmer(17.5, 0.7, 0.18, 1000);
    const noon = calculateWaterSpecularShimmer(12, 1.0, 1.0, 1000);

    expect(goldenHour.shimmerColor).not.toBe(noon.shimmerColor);
    expect(goldenHour.crestPulse).toBeGreaterThanOrEqual(0);
    expect(goldenHour.crestPulse).toBeLessThanOrEqual(1);
    expect(noon.shimmerAlpha).toBeGreaterThan(0.04);
  });
});

describe('calculateRaidFirelightAlpha', () => {
  it('stays off for healthy buildings, dead buildings, and bright midday', () => {
    expect(calculateRaidFirelightAlpha(0, 0.56, 0.8)).toBe(0);
    expect(calculateRaidFirelightAlpha(0, 0.56, 0.51)).toBe(0);
    expect(calculateRaidFirelightAlpha(0, 0.56, 0)).toBe(0);
    expect(calculateRaidFirelightAlpha(1, 0.05, 0.2)).toBe(0);
  });

  it('intensifies as darkness deepens and as building HP drops toward critical', () => {
    const duskDamaged = calculateRaidFirelightAlpha(0.35, 0.28, 0.45);
    const nightDamaged = calculateRaidFirelightAlpha(0, 0.56, 0.45);
    const nightCritical = calculateRaidFirelightAlpha(0, 0.56, 0.15);

    expect(duskDamaged).toBeGreaterThan(0.05);
    expect(nightDamaged).toBeGreaterThan(duskDamaged);
    expect(nightCritical).toBeGreaterThan(nightDamaged);
    expect(nightCritical).toBeLessThanOrEqual(0.46);
  });
});

describe('calculateRaidFireFlicker', () => {
  it('produces urgent warm fire tints and distinct phase across seeds', () => {
    const critical = calculateRaidFireFlicker(800, 0.5, true);
    const moderate = calculateRaidFireFlicker(800, 0.5, false);
    const shifted = calculateRaidFireFlicker(800, 2.7, true);

    expect(critical.scale).toBeGreaterThan(0.9);
    expect(critical.scale).toBeLessThan(1.1);
    expect(critical.alpha).toBeGreaterThanOrEqual(0.75);
    expect(critical.alpha).toBeLessThanOrEqual(1);
    expect(critical.tint).not.toBe(moderate.tint);
    expect(critical.scale).not.toBeCloseTo(shifted.scale, 4);
  });
});

describe('calculateRoadBrazierAlpha', () => {
  it('stays completely off during bright daytime', () => {
    expect(calculateRoadBrazierAlpha(1, 0.05)).toBe(0);
    expect(calculateRoadBrazierAlpha(0.8, 0.16)).toBe(0);
    expect(calculateRoadBrazierAlpha(1, 0.05, true)).toBe(0);
  });

  it('ramps warmly from dusk to night and dims sharply in under-attack districts', () => {
    const dusk = calculateRoadBrazierAlpha(0.3, 0.30, false);
    const nightPeaceful = calculateRoadBrazierAlpha(0, 0.56, false);
    const nightUnderAttack = calculateRoadBrazierAlpha(0, 0.56, true);

    expect(dusk).toBeGreaterThan(0.05);
    expect(nightPeaceful).toBeGreaterThan(dusk);
    expect(nightPeaceful).toBeLessThanOrEqual(0.30);
    expect(nightUnderAttack).toBeCloseTo(nightPeaceful * 0.25, 5);
  });
});

describe('calculateCaravanLanternAlpha', () => {
  it('stays off in bright daylight and ramps smoothly at dusk/night', () => {
    expect(calculateCaravanLanternAlpha(1, 0.05)).toBe(0);
    expect(calculateCaravanLanternAlpha(0.9, 0.16)).toBe(0);

    const dusk = calculateCaravanLanternAlpha(0.3, 0.30);
    const night = calculateCaravanLanternAlpha(0, 0.56);

    expect(dusk).toBeGreaterThan(0.06);
    expect(night).toBeGreaterThan(dusk);
    expect(night).toBeLessThanOrEqual(0.34);
  });
});

describe('selectSpacedRoadBrazierCells', () => {
  it('enforces minimum spacing, caps count, and is deterministic regardless of input order', () => {
    const cluster = [
      { wx: 336, wy: 144, isoX: 336, isoY: 144 },
      { wx: 48, wy: 48, isoX: 48, isoY: 48 },
      { wx: 96, wy: 48, isoX: 96, isoY: 48 }, // too close to (48, 48)
      { wx: 144, wy: 48, isoX: 144, isoY: 48 }, // too close to (48, 48) for 136px spacing
      { wx: 192, wy: 48, isoX: 192, isoY: 48 }, // 144px from (48, 48) -> kept
      { wx: 48, wy: 240, isoX: 48, isoY: 240 }, // 192px from (48, 48) -> kept
    ];

    const forward = selectSpacedRoadBrazierCells(cluster, 136, 24);
    const reversed = selectSpacedRoadBrazierCells([...cluster].reverse(), 136, 24);

    expect(forward).toEqual(reversed);
    expect(forward.map((c) => `${c.wx},${c.wy}`)).toEqual([
      '48,48',
      '48,240',
      '192,48',
      '336,144',
    ]);

    const capped = selectSpacedRoadBrazierCells(cluster, 136, 2);
    expect(capped).toHaveLength(2);
    expect(selectSpacedRoadBrazierCells([], 136, 24)).toEqual([]);
  });
});

describe('seasonal & prosperity settlement lighting modulation (#589)', () => {
  it('returns exact neutral singletons when season/happiness are omitted or in neutral band', () => {
    expect(resolveSeasonalLightingProfile(undefined)).toBe(NEUTRAL_SEASONAL_LIGHTING_PROFILE);
    expect(resolveSeasonalLightingProfile(Season.SPRING)).toBe(NEUTRAL_SEASONAL_LIGHTING_PROFILE);
    expect(resolveProsperityLightingProfile(undefined)).toBe(NEUTRAL_PROSPERITY_LIGHTING_PROFILE);
    expect(resolveProsperityLightingProfile(Number.NaN)).toBe(NEUTRAL_PROSPERITY_LIGHTING_PROFILE);
    expect(resolveProsperityLightingProfile(45)).toBe(NEUTRAL_PROSPERITY_LIGHTING_PROFILE);
    expect(resolveProsperityLightingProfile(60)).toBe(NEUTRAL_PROSPERITY_LIGHTING_PROFILE);
    expect(resolveProsperityLightingProfile(74.9)).toBe(NEUTRAL_PROSPERITY_LIGHTING_PROFILE);
    expect(tintSettlementLightColor(0xffc66e)).toBe(0xffc66e);
    expect(tintSettlementLightColor(0xffc66e, Season.SPRING, 60)).toBe(0xffc66e);
  });

  it('starts winter dusk illumination earlier and radiates brighter & warmer than summer', () => {
    // At ambientAlpha = 0.145, Winter has already crossed dusk onset (0.16 - 0.03 = 0.13) while Summer/neutral stay 0
    expect(calculateSettlementLightAlpha(0.35, 0.145, Season.WINTER)).toBeGreaterThan(0);
    expect(calculateSettlementLightAlpha(0.35, 0.145, Season.SUMMER)).toBe(0);
    expect(calculateSettlementLightAlpha(0.35, 0.145)).toBe(0);
    // Bright midday still skips at O(1) even in Winter
    expect(calculateSettlementLightAlpha(1.0, 0.05, Season.WINTER, 100)).toBe(0);

    const winterNight = calculateSettlementLightAlpha(0, 0.56, Season.WINTER, 60);
    const neutralNight = calculateSettlementLightAlpha(0, 0.56);
    const summerNight = calculateSettlementLightAlpha(0, 0.56, Season.SUMMER, 60);
    expect(winterNight).toBeGreaterThan(neutralNight);
    expect(neutralNight).toBeGreaterThan(summerNight);

    const baseTint = 0xffc66e;
    const winterTint = tintSettlementLightColor(baseTint, Season.WINTER, 60);
    const summerTint = tintSettlementLightColor(baseTint, Season.SUMMER, 60);
    expect(winterTint).not.toBe(baseTint);
    expect(winterTint).not.toBe(summerTint);
  });

  it('brightens thriving cities and dims distressed settlements while preserving raid brazier dimming', () => {
    const thrivingNight = calculateSettlementLightAlpha(0, 0.56, Season.AUTUMN, 95);
    const neutralNight = calculateSettlementLightAlpha(0, 0.56, Season.AUTUMN, 60);
    const distressedNight = calculateSettlementLightAlpha(0, 0.56, Season.AUTUMN, 10);

    expect(thrivingNight).toBeGreaterThan(neutralNight);
    expect(neutralNight).toBeGreaterThan(distressedNight);

    const thrivingBrazier = calculateRoadBrazierAlpha(0, 0.56, false, Season.WINTER, 95);
    const distressedBrazier = calculateRoadBrazierAlpha(0, 0.56, false, Season.WINTER, 10);
    const raidedThrivingBrazier = calculateRoadBrazierAlpha(0, 0.56, true, Season.WINTER, 95);

    expect(thrivingBrazier).toBeGreaterThan(distressedBrazier);
    expect(raidedThrivingBrazier).toBeCloseTo(thrivingBrazier * 0.25, 5);
    expect(tintSettlementLightColor(0xffc66e, undefined, 95)).not.toBe(
      tintSettlementLightColor(0xffc66e, undefined, 10),
    );
  });
});

describe('non-finite lighting math guards', () => {
  it('returns finite values for NaN or Infinity lighting inputs', () => {
    const sun = calculateSunlightStyle(Number.NaN, Number.NaN, Number.NaN);
    expect(sun.directionalAlpha).toBe(0);
    expect(sun.shadeAlpha).toBe(0);
    expect(Number.isFinite(sun.color)).toBe(true);

    expect(calculateLocalLightAlpha(Number.NaN, Number.NaN)).toBeCloseTo(0.025, 5);
    expect(calculateSettlementLightAlpha(Number.NaN, Number.NaN)).toBe(0);
    expect(calculateRoadBrazierAlpha(Number.NaN, Number.NaN)).toBe(0);
    expect(calculateCaravanLanternAlpha(Number.NaN, Number.NaN)).toBe(0);
    expect(calculateRaidFirelightAlpha(Number.NaN, Number.NaN, 0.2)).toBe(0);

    const torch = calculateTorchFlicker(Number.NaN, Number.POSITIVE_INFINITY);
    expect(Number.isFinite(torch.scale)).toBe(true);
    expect(Number.isFinite(torch.alpha)).toBe(true);
    expect(Number.isFinite(torch.tint)).toBe(true);

    const lantern = calculateLanternGlow(Number.NaN, Number.NaN, Number.NaN);
    expect(lantern.scale).toBe(1);
    expect(lantern.alpha).toBe(1);

    const raid = calculateRaidFireFlicker(Number.NaN, Number.NaN, true);
    expect(Number.isFinite(raid.scale)).toBe(true);
    expect(Number.isFinite(raid.alpha)).toBe(true);

    const shimmer = calculateWaterSpecularShimmer(Number.NaN, Number.NaN, Number.NaN, Number.NaN);
    expect(Number.isFinite(shimmer.shimmerAlpha)).toBe(true);
    expect(Number.isFinite(shimmer.crestPulse)).toBe(true);
  });

  it('filters non-finite or nullish brazier candidates and guards non-finite spacing or fractional maxCount', () => {
    const cluster = [
      null as unknown as { wx: number; wy: number; isoX: number; isoY: number },
      { wx: Number.NaN, wy: 48, isoX: 0, isoY: 0 },
      { wx: 16, wy: 48, isoX: Number.NaN, isoY: 48 },
      { wx: 48, wy: 48, isoX: 48, isoY: 48 },
      { wx: 96, wy: 48, isoX: 96, isoY: 48 },
      { wx: 240, wy: 48, isoX: 240, isoY: 48 },
    ];
    expect(selectSpacedRoadBrazierCells(cluster, Number.NaN, 24).map((c) => c.wx)).toEqual([48, 240]);
    expect(selectSpacedRoadBrazierCells(cluster, 136, Number.NaN)).toEqual([]);
    expect(selectSpacedRoadBrazierCells(cluster, 136, 0.5)).toEqual([]);
    expect(selectSpacedRoadBrazierCells(cluster, 136, 1.9).map((c) => c.wx)).toEqual([48]);
  });

  it('guards non-finite baseTint in tintSettlementLightColor instead of returning NaN or collapsing to black', () => {
    expect(tintSettlementLightColor(Number.NaN)).toBe(0xffffff);
    expect(tintSettlementLightColor(Number.POSITIVE_INFINITY, Season.SPRING, 60)).toBe(0xffffff);

    const winterFromNan = tintSettlementLightColor(Number.NaN, Season.WINTER, 95);
    const winterFromWhite = tintSettlementLightColor(0xffffff, Season.WINTER, 95);
    expect(Number.isFinite(winterFromNan)).toBe(true);
    expect(winterFromNan).toBe(winterFromWhite);
    expect(winterFromNan).toBeGreaterThan(0);
  });
});
