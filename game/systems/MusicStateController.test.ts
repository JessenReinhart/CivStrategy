import { describe, expect, it } from 'vitest';

import { Season } from '../../types';
import {
  hasUrbanSiegeAlert,
  isPlayerEnemyEngagement,
  MusicStateController,
  resolveAdaptiveCrossfadeMs,
  resolveBattleTrackVolume,
  resolveCombatThreatLevel,
  resolveIdleTrackVolume,
  resolveSeasonalPlaybackRate,
  resolveUrbanBattleWeight,
  type CombatThreatLevel,
} from './MusicStateController';

describe('MusicStateController', () => {
  it('uses idle music before combat starts', () => {
    const controller = new MusicStateController();

    expect(controller.resolve(1_000, false)).toBe('idle');
  });

  it('switches to battle music as soon as combat is active', () => {
    const controller = new MusicStateController();

    expect(controller.resolve(1_000, true)).toBe('battle');
  });

  it('holds battle music through brief disengagements', () => {
    const controller = new MusicStateController(8_000);

    controller.resolve(1_000, true);

    expect(controller.resolve(8_999, false)).toBe('battle');
    expect(controller.resolve(9_000, false)).toBe('idle');
  });

  it('extends the hold window when combat resumes', () => {
    const controller = new MusicStateController(8_000);

    controller.resolve(1_000, true);
    controller.resolve(7_000, true);

    expect(controller.resolve(14_999, false)).toBe('battle');
    expect(controller.resolve(15_000, false)).toBe('idle');
  });

  it('guards non-finite timestamps and invalid release delays without poisoning hold hysteresis', () => {
    const controller = new MusicStateController(Number.NaN);

    expect(controller.resolve(Number.NaN, true)).toBe('battle');
    expect(controller.resolve(Number.NaN, false)).toBe('idle');

    // Subsequent valid combat still holds for the default 8_000ms window
    expect(controller.resolve(2_000, true)).toBe('battle');
    expect(controller.resolve(9_999, false)).toBe('battle');
    expect(controller.resolve(10_000, false)).toBe('idle');
  });
});

describe('isPlayerEnemyEngagement', () => {
  it('accepts combat in either player-enemy direction', () => {
    expect(isPlayerEnemyEngagement(0, 1)).toBe(true);
    expect(isPlayerEnemyEngagement(1, 0)).toBe(true);
  });

  it('ignores allies and neutral animals', () => {
    expect(isPlayerEnemyEngagement(0, 0)).toBe(false);
    expect(isPlayerEnemyEngagement(0, -1)).toBe(false);
    expect(isPlayerEnemyEngagement(1, -1)).toBe(false);
  });
});

describe('resolveBattleTrackVolume', () => {
  it('scales battle volume smoothly from skirmish to full army clash', () => {
    const skirmish = resolveBattleTrackVolume(0.4, 1);
    const mediumClash = resolveBattleTrackVolume(0.4, 4);
    const fullBattle = resolveBattleTrackVolume(0.4, 12);

    expect(skirmish).toBeGreaterThan(0.36);
    expect(mediumClash).toBeGreaterThan(skirmish);
    expect(fullBattle).toBeGreaterThan(mediumClash);
    expect(fullBattle).toBeCloseTo(0.4 * 1.08, 5);
  });

  it('guards non-finite base volume and engaged unit counts without returning NaN', () => {
    expect(resolveBattleTrackVolume(Number.NaN, 4)).toBe(0);
    expect(resolveBattleTrackVolume(0.4, Number.NaN)).toBeCloseTo(0.4 * 0.92, 5);
  });
});

describe('resolveCombatThreatLevel & resolveAdaptiveCrossfadeMs', () => {
  it('classifies calm, skirmish, and pitched-battle threat tiers accurately', () => {
    const calm: CombatThreatLevel = resolveCombatThreatLevel(0, 0);
    const skirmish: CombatThreatLevel = resolveCombatThreatLevel(2, 1);
    const pitchedByUnits: CombatThreatLevel = resolveCombatThreatLevel(6, 0);
    const pitchedByClashes: CombatThreatLevel = resolveCombatThreatLevel(3, 3);

    expect(calm).toBe('calm');
    expect(skirmish).toBe('skirmish');
    expect(pitchedByUnits).toBe('pitched-battle');
    expect(pitchedByClashes).toBe('pitched-battle');
  });

  it('treats non-finite engagement, clash, and urban signal counts as calm rather than false skirmish', () => {
    expect(resolveCombatThreatLevel(Number.NaN, Number.NaN, {
      underAttackDistrictCount: Number.NaN,
      panickingCitizenCount: Number.POSITIVE_INFINITY,
    })).toBe('calm');
    expect(resolveUrbanBattleWeight({
      underAttackDistrictCount: Number.NaN,
      disruptedSupplyRoutes: Number.NaN,
    })).toBe(0);
  });

  it('uses faster crossfades for pitched battles and gentler releases back to idle', () => {
    expect(resolveAdaptiveCrossfadeMs('battle', 'pitched-battle')).toBe(850);
    expect(resolveAdaptiveCrossfadeMs('battle', 'skirmish')).toBe(1_400);
    expect(resolveAdaptiveCrossfadeMs('idle', 'calm')).toBe(2_400);
  });
});

describe('Living City urban soundtrack dynamics', () => {
  it('triggers urban siege alert on attacked districts or panicking crowds', () => {
    expect(hasUrbanSiegeAlert(undefined)).toBe(false);
    expect(hasUrbanSiegeAlert({ underAttackDistrictCount: 0, panickingCitizenCount: 1 })).toBe(false);
    expect(hasUrbanSiegeAlert({ underAttackDistrictCount: 1, panickingCitizenCount: 0 })).toBe(true);
    expect(hasUrbanSiegeAlert({ underAttackDistrictCount: 0, panickingCitizenCount: 2 })).toBe(true);
  });

  it('escalates threat level to pitched-battle during active urban district raids', () => {
    expect(resolveUrbanBattleWeight({ underAttackDistrictCount: 1, panickingCitizenCount: 4, disruptedSupplyRoutes: 1 })).toBe(7);
    expect(resolveCombatThreatLevel(0, 0, { underAttackDistrictCount: 1, panickingCitizenCount: 4 })).toBe('pitched-battle');
    expect(resolveCombatThreatLevel(0, 0, { panickingCitizenCount: 2 })).toBe('skirmish');
  });

  it('hushes peacetime idle volume at night and lifts slightly for thriving settlements', () => {
    expect(resolveIdleTrackVolume(0.34, undefined)).toBeCloseTo(0.34);
    expect(resolveIdleTrackVolume(0.34, { sunIntensity: 0.9, thrivingDistrictCount: 0 })).toBeCloseTo(0.34);

    const nightVol = resolveIdleTrackVolume(0.34, { sunIntensity: 0.0, thrivingDistrictCount: 0 });
    const thrivingDayVol = resolveIdleTrackVolume(0.34, { sunIntensity: 0.9, thrivingDistrictCount: 2 });

    expect(nightVol).toBeLessThan(0.30);
    expect(thrivingDayVol).toBeGreaterThan(0.34);
    expect(thrivingDayVol).toBeLessThanOrEqual(0.34 * 1.08 + 1e-6);

    // Non-finite base or signal fields never produce NaN
    expect(resolveIdleTrackVolume(Number.NaN, { sunIntensity: 0.5 })).toBe(0);
    expect(resolveIdleTrackVolume(0.34, {
      thrivingDistrictCount: Number.NaN,
      activeSettlementCount: Number.NaN,
      damagedDistrictCount: Number.NaN,
    })).toBeCloseTo(0.34);
  });

  it('hushes Winter peacetime, tempers recovering damaged cities, and lifts multi-settlement realms', () => {
    const springVol = resolveIdleTrackVolume(0.34, { season: Season.SPRING, sunIntensity: 0.9 });
    const winterVol = resolveIdleTrackVolume(0.34, { season: Season.WINTER, sunIntensity: 0.9 });
    const recoveringVol = resolveIdleTrackVolume(0.34, {
      season: Season.SPRING,
      sunIntensity: 0.9,
      thrivingDistrictCount: 2,
      damagedDistrictCount: 1,
    });
    const realmVol = resolveIdleTrackVolume(0.34, {
      season: Season.SUMMER,
      sunIntensity: 0.9,
      thrivingDistrictCount: 1,
      activeSettlementCount: 3,
    });

    expect(winterVol).toBeLessThan(springVol);
    expect(recoveringVol).toBeLessThan(springVol);
    expect(realmVol).toBeGreaterThan(springVol);
  });

  it('computes seasonal calm and pitched-battle urgency playback rates within safe bounds', () => {
    expect(resolveSeasonalPlaybackRate('idle', Season.WINTER, 'calm')).toBe(0.97);
    expect(resolveSeasonalPlaybackRate('idle', Season.SPRING, 'calm')).toBe(1.0);
    expect(resolveSeasonalPlaybackRate('battle', Season.SUMMER, 'skirmish')).toBe(1.015);
    expect(resolveSeasonalPlaybackRate('battle', Season.SUMMER, 'pitched-battle')).toBe(1.03);
    expect(resolveSeasonalPlaybackRate('battle', Season.WINTER, 'pitched-battle')).toBe(1.04);
  });

  it('triggers urban siege alert and battle weight for Town Bell alarm and attacked satellite settlements (#691)', () => {
    expect(hasUrbanSiegeAlert({ townBellActive: true })).toBe(true);
    expect(hasUrbanSiegeAlert({ underAttackSettlementCount: 1 })).toBe(true);
    expect(hasUrbanSiegeAlert({ raidedSettlementCount: 1 })).toBe(false);

    expect(resolveUrbanBattleWeight({ townBellActive: true })).toBe(4);
    expect(resolveCombatThreatLevel(0, 0, { townBellActive: true })).toBe('skirmish');
    expect(resolveCombatThreatLevel(0, 0, { townBellActive: true, panickingCitizenCount: 4 })).toBe('pitched-battle');
    expect(resolveCombatThreatLevel(0, 0, { underAttackSettlementCount: 1, disruptedSupplyRoutes: 2 })).toBe('pitched-battle');
  });

  it('lifts subdued damaged/raided peacetime volume when active urban reconstruction is underway (#691)', () => {
    const baseline = resolveIdleTrackVolume(0.34, { season: Season.SPRING, sunIntensity: 0.9 });
    const raidedIdle = resolveIdleTrackVolume(0.34, {
      season: Season.SPRING,
      sunIntensity: 0.9,
      damagedDistrictCount: 1,
      raidedSettlementCount: 1,
      repairingBuildingCount: 0,
    });
    const rebuilding = resolveIdleTrackVolume(0.34, {
      season: Season.SPRING,
      sunIntensity: 0.9,
      damagedDistrictCount: 1,
      raidedSettlementCount: 1,
      repairingBuildingCount: 2,
    });

    expect(raidedIdle).toBeLessThan(baseline);
    expect(rebuilding).toBeGreaterThan(raidedIdle);
    expect(rebuilding).toBeLessThan(baseline);
  });
});
