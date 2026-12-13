import { describe, expect, it } from 'vitest';
import { Season } from '../../types';
import {
  PAVED_ROAD_CUE_TIER,
  computeUrbanCuePulseAlpha,
  resolveDistrictDefenseAuraStyle,
  resolveRoadMarchCueStyle,
} from './UrbanWarfareVisualModel';

describe('UrbanWarfareVisualModel', () => {
  it('returns null for enemy units or zero/invalid district defense bonuses', () => {
    expect(resolveDistrictDefenseAuraStyle(1, 0.2, 'military', true)).toBeNull();
    expect(resolveDistrictDefenseAuraStyle(0, 0, 'military', false)).toBeNull();
    expect(resolveDistrictDefenseAuraStyle(0, -0.1, 'civic', false)).toBeNull();
    expect(resolveDistrictDefenseAuraStyle(0, Number.NaN, 'civic', false)).toBeNull();
  });

  it('resolves distinct frozen tier presets for military, civic, and urban districts and intensifies in combat', () => {
    const milCalm = resolveDistrictDefenseAuraStyle(0, 0.2, 'military', false);
    const milCombat = resolveDistrictDefenseAuraStyle(0, 0.2, 'military', true);
    const civicCalm = resolveDistrictDefenseAuraStyle(0, 0.15, 'civic', false);
    const urbanCalm = resolveDistrictDefenseAuraStyle(0, 0.1, 'market', false);

    expect(milCalm).not.toBeNull();
    expect(milCombat).not.toBeNull();
    expect(civicCalm).not.toBeNull();
    expect(urbanCalm).not.toBeNull();

    expect(milCalm?.tier).toBe('military');
    expect(milCalm?.showBastionTicks).toBe(true);
    expect(Object.isFrozen(milCalm)).toBe(true);
    // Zero-allocation singleton identity
    expect(resolveDistrictDefenseAuraStyle(0, 0.2, 'military', false)).toBe(milCalm);

    expect(milCombat!.strokeAlpha).toBeGreaterThan(milCalm!.strokeAlpha);
    expect(milCombat!.lineWidth).toBeGreaterThan(milCalm!.lineWidth);

    expect(civicCalm?.tier).toBe('civic');
    expect(civicCalm?.showBastionTicks).toBe(false);
    expect(urbanCalm?.tier).toBe('urban');
    expect(urbanCalm?.strokeColor).not.toBe(civicCalm?.strokeColor);
  });

  it('resolves paved-road march cues only for moving player units on paved roads and emphasizes winter/spring corridors', () => {
    expect(resolveRoadMarchCueStyle(1, PAVED_ROAD_CUE_TIER, true, Season.SUMMER)).toBeNull();
    expect(resolveRoadMarchCueStyle(0, PAVED_ROAD_CUE_TIER, false, Season.SUMMER)).toBeNull();
    expect(resolveRoadMarchCueStyle(0, 2, true, Season.SUMMER)).toBeNull();

    const summerCue = resolveRoadMarchCueStyle(0, PAVED_ROAD_CUE_TIER, true, Season.SUMMER);
    const winterCue = resolveRoadMarchCueStyle(0, PAVED_ROAD_CUE_TIER, true, Season.WINTER);
    const springCue = resolveRoadMarchCueStyle(0, PAVED_ROAD_CUE_TIER, true, Season.SPRING);

    expect(summerCue).not.toBeNull();
    expect(winterCue).not.toBeNull();
    expect(Object.isFrozen(summerCue)).toBe(true);
    expect(resolveRoadMarchCueStyle(0, PAVED_ROAD_CUE_TIER, true, Season.AUTUMN)).toBe(summerCue);
    expect(winterCue).toBe(springCue);
    expect(winterCue!.chevronAlpha).toBeGreaterThan(summerCue!.chevronAlpha);
  });

  it('clamps deterministic pulse alpha cleanly within [0, 1]', () => {
    const low = computeUrbanCuePulseAlpha(0.02, 0.5, 1000, 1);
    const high = computeUrbanCuePulseAlpha(0.98, 0.5, 300, 0);
    expect(low).toBeGreaterThanOrEqual(0);
    expect(low).toBeLessThanOrEqual(1);
    expect(high).toBeGreaterThanOrEqual(0);
    expect(high).toBeLessThanOrEqual(1);
  });
});
