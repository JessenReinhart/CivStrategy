import { describe, expect, it } from 'vitest';
import { BuildingType, Season } from '../../types';
import {
  PAVED_ROAD_CUE_TIER,
  TOWN_BELL_WAVE_PERIOD_MS,
  computeReconstructionProgressRatio,
  computeTownBellWaveProgress,
  computeUrbanCuePulseAlpha,
  resolveDistrictDefenseAuraStyle,
  resolveReconstructionOverlayStyle,
  resolveRoadMarchCueStyle,
  resolveTownBellBeaconStyle,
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

  it('resolves frozen Town Bell beacon presets only for active player Town Centers and Castles', () => {
    expect(resolveTownBellBeaconStyle(0, BuildingType.TOWN_CENTER, false)).toBeNull();
    expect(resolveTownBellBeaconStyle(1, BuildingType.TOWN_CENTER, true)).toBeNull();
    expect(resolveTownBellBeaconStyle(0, BuildingType.HOUSE, true)).toBeNull();
    expect(resolveTownBellBeaconStyle(0, BuildingType.MARKET, true)).toBeNull();

    const tc = resolveTownBellBeaconStyle(0, BuildingType.TOWN_CENTER, true);
    const castle = resolveTownBellBeaconStyle(0, BuildingType.CASTLE, true);
    expect(tc).not.toBeNull();
    expect(castle).not.toBeNull();
    expect(Object.isFrozen(tc)).toBe(true);
    expect(Object.isFrozen(castle)).toBe(true);
    expect(resolveTownBellBeaconStyle(0, BuildingType.TOWN_CENTER, true)).toBe(tc);
    expect(castle!.radiusX).toBeGreaterThan(tc!.radiusX);
  });

  it('computes deterministic Town Bell wave progress in [0, 1)', () => {
    expect(computeTownBellWaveProgress(0, 0)).toBe(0);
    expect(computeTownBellWaveProgress(TOWN_BELL_WAVE_PERIOD_MS / 2, 0)).toBeCloseTo(0.5, 5);
    const neg = computeTownBellWaveProgress(-100, 0);
    expect(neg).toBeGreaterThanOrEqual(0);
    expect(neg).toBeLessThan(1);
    expect(computeTownBellWaveProgress(Number.NaN, Number.NaN)).toBe(0);
  });

  it('resolves frozen reconstruction overlay styles by pace tier and guards invalid/full-HP/enemy states', () => {
    expect(resolveReconstructionOverlayStyle(1, true, 50, 200, { isAccelerated: true })).toBeNull();
    expect(resolveReconstructionOverlayStyle(0, false, 50, 200, { isAccelerated: true })).toBeNull();
    expect(resolveReconstructionOverlayStyle(0, true, 200, 200, { isAccelerated: true })).toBeNull();
    expect(resolveReconstructionOverlayStyle(0, true, 50, 0, null)).toBeNull();
    expect(resolveReconstructionOverlayStyle(0, true, Number.NaN, 200, null)).toBeNull();

    const standard = resolveReconstructionOverlayStyle(0, true, 100, 200, null);
    const accelerated = resolveReconstructionOverlayStyle(0, true, 100, 200, { isAccelerated: true });
    const slowed = resolveReconstructionOverlayStyle(0, true, 100, 200, { isSlowed: true, isAccelerated: false });

    expect(standard?.tier).toBe('standard');
    expect(accelerated?.tier).toBe('accelerated');
    expect(slowed?.tier).toBe('slowed');
    expect(accelerated?.showDoubleRing).toBe(true);
    expect(standard?.showDoubleRing).toBe(false);
    expect(slowed?.showDoubleRing).toBe(false);
    expect(Object.isFrozen(accelerated)).toBe(true);
    expect(resolveReconstructionOverlayStyle(0, true, 80, 200, { isAccelerated: true })).toBe(accelerated);
    expect(accelerated!.ringColor).not.toBe(standard!.ringColor);
    expect(slowed!.ringColor).not.toBe(standard!.ringColor);
  });

  it('clamps reconstruction progress ratio cleanly within [0, 1]', () => {
    expect(computeReconstructionProgressRatio(100, 200)).toBe(0.5);
    expect(computeReconstructionProgressRatio(-10, 200)).toBe(0);
    expect(computeReconstructionProgressRatio(300, 200)).toBe(1);
    expect(computeReconstructionProgressRatio(100, 0)).toBe(0);
    expect(computeReconstructionProgressRatio(Number.NaN, 200)).toBe(0);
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
