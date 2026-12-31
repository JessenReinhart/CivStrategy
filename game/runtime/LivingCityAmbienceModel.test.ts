import { describe, it, expect } from 'vitest';
import { BuildingType, Season } from '../../types';
import {
  AMBIENCE_FULL_ZOOM,
  AMBIENCE_MIN_ZOOM,
  HEARTH_MAX_CRACKLE_GAIN,
  NEUTRAL_PROSPERITY_AMBIENCE_PROFILE,
  NEUTRAL_SEASONAL_AMBIENCE_PROFILE,
  RAID_ALARM_COOLDOWN_MS,
  RECONSTRUCTION_CADENCE_BOOST,
  TOWN_BELL_MURMUR_DAMPING,
  resolveProsperityAmbienceProfile,
  resolveSeasonalAmbienceProfile,
  computeDiurnalActivityFactor,
  computeLivingCitySoundscape,
  computeZoomAmbienceFactor,
  detectCivicBellTransition,
  type AmbienceBuildingSample,
} from './LivingCityAmbienceModel';

function makeBuilding(
  overrides: Partial<AmbienceBuildingSample> & { type: BuildingType },
): AmbienceBuildingSample {
  return {
    worldX: 0,
    worldY: 0,
    isoX: 0,
    isoY: 0,
    hp: 100,
    maxHp: 100,
    ...overrides,
  };
}

describe('LivingCityAmbienceModel', () => {
  it('attenuates street-level ambience at strategic zoom and reaches full gain when zoomed in', () => {
    expect(computeZoomAmbienceFactor(AMBIENCE_MIN_ZOOM)).toBe(0);
    expect(computeZoomAmbienceFactor(0.25)).toBe(0);
    expect(computeZoomAmbienceFactor(AMBIENCE_FULL_ZOOM)).toBe(1);
    expect(computeZoomAmbienceFactor(1.4)).toBe(1);

    const midZoom = computeZoomAmbienceFactor(0.65);
    expect(midZoom).toBeGreaterThan(0.4);
    expect(midZoom).toBeLessThan(0.6);
  });

  it('swells market murmur and pans toward nearby civic/commercial clusters', () => {
    const buildings: AmbienceBuildingSample[] = [
      makeBuilding({ type: BuildingType.MARKET, isoX: 180, isoY: 0, worldX: 90, worldY: 90 }),
      makeBuilding({ type: BuildingType.TOWN_CENTER, isoX: 140, isoY: 20, worldX: 70, worldY: 70 }),
      makeBuilding({ type: BuildingType.HOUSE, isoX: 200, isoY: 40, worldX: 100, worldY: 100 }),
    ];

    const closeState = computeLivingCitySoundscape({
      cameraIsoX: 0,
      cameraIsoY: 0,
      cameraWidth: 1000,
      cameraHeight: 700,
      cameraZoom: 1.1,
      buildings,
      ambientCitizenCount: 45,
      panicRatio: 0,
      hour: 12,
    });

    const farState = computeLivingCitySoundscape({
      cameraIsoX: 0,
      cameraIsoY: 0,
      cameraWidth: 1000,
      cameraHeight: 700,
      cameraZoom: 0.3,
      buildings,
      ambientCitizenCount: 45,
      panicRatio: 0,
      hour: 12,
    });

    expect(closeState.marketMurmurGain).toBeGreaterThan(0.45);
    expect(closeState.marketPan).toBeGreaterThan(0.2);
    expect(closeState.civicAnchor).toEqual({ worldX: 70, worldY: 70 });
    expect(farState.marketMurmurGain).toBe(0);
  });

  it('quiets general markets at night while keeping Taverns lively into evening', () => {
    expect(computeDiurnalActivityFactor(12, false)).toBe(1);
    expect(computeDiurnalActivityFactor(2, false)).toBeCloseTo(0.12, 2);
    expect(computeDiurnalActivityFactor(21.5, true)).toBeGreaterThan(0.8);

    const marketOnly = [makeBuilding({ type: BuildingType.MARKET, isoX: 20, isoY: 0 })];
    const tavernOnly = [makeBuilding({ type: BuildingType.TAVERN, isoX: 20, isoY: 0 })];

    const nightMarket = computeLivingCitySoundscape({
      cameraIsoX: 0,
      cameraIsoY: 0,
      cameraWidth: 800,
      cameraHeight: 600,
      cameraZoom: 1.0,
      buildings: marketOnly,
      ambientCitizenCount: 30,
      panicRatio: 0,
      hour: 22,
    });

    const nightTavern = computeLivingCitySoundscape({
      cameraIsoX: 0,
      cameraIsoY: 0,
      cameraWidth: 800,
      cameraHeight: 600,
      cameraZoom: 1.0,
      buildings: tavernOnly,
      ambientCitizenCount: 30,
      panicRatio: 0,
      hour: 22,
    });

    expect(nightTavern.marketMurmurGain).toBeGreaterThan(nightMarket.marketMurmurGain * 3);
  });

  it('selects intact smithy/timber workshop sources during daylight and suppresses them under raid panic', () => {
    const buildings = [
      makeBuilding({ type: BuildingType.BARRACKS, worldX: 120, worldY: 40, isoX: 60, isoY: 10 }),
      makeBuilding({ type: BuildingType.LUMBER_CAMP, worldX: 300, worldY: 100, isoX: 240, isoY: 30 }),
    ];

    const calmDay = computeLivingCitySoundscape({
      cameraIsoX: 0,
      cameraIsoY: 0,
      cameraWidth: 800,
      cameraHeight: 600,
      cameraZoom: 1.0,
      buildings,
      ambientCitizenCount: 25,
      panicRatio: 0,
      hour: 11,
    });

    expect(calmDay.workshopSource).toEqual({ worldX: 120, worldY: 40, kind: 'smithy' });
    expect(calmDay.workshopActivityGain).toBeGreaterThan(0.5);

    const raidPanic = computeLivingCitySoundscape({
      cameraIsoX: 0,
      cameraIsoY: 0,
      cameraWidth: 800,
      cameraHeight: 600,
      cameraZoom: 1.0,
      buildings,
      ambientCitizenCount: 25,
      panicRatio: 0.65,
      hour: 11,
    });

    expect(raidPanic.workshopSource).toBeNull();
    expect(raidPanic.workshopActivityGain).toBe(0);
  });

  it('raises fire crackle gain for damaged buildings and keeps audible altitude floor at strategic zoom', () => {
    const burningBuildings = [
      makeBuilding({ type: BuildingType.HOUSE, isoX: -160, isoY: 0, hp: 30, maxHp: 100 }),
      makeBuilding({ type: BuildingType.MARKET, isoX: -120, isoY: 20, hp: 40, maxHp: 200 }),
    ];

    const streetFire = computeLivingCitySoundscape({
      cameraIsoX: 0,
      cameraIsoY: 0,
      cameraWidth: 800,
      cameraHeight: 600,
      cameraZoom: 1.0,
      buildings: burningBuildings,
      ambientCitizenCount: 20,
      panicRatio: 0.5,
      hour: 23,
    });

    const strategicFire = computeLivingCitySoundscape({
      cameraIsoX: 0,
      cameraIsoY: 0,
      cameraWidth: 800,
      cameraHeight: 600,
      cameraZoom: 0.3,
      buildings: burningBuildings,
      ambientCitizenCount: 20,
      panicRatio: 0.5,
      hour: 23,
    });

    expect(streetFire.burningBuildingCount).toBe(2);
    expect(streetFire.fireCrackleGain).toBeGreaterThan(0.4);
    expect(streetFire.firePan).toBeLessThan(-0.2);
    expect(strategicFire.fireCrackleGain).toBeGreaterThan(0.1);
    expect(strategicFire.fireCrackleGain).toBeLessThan(streetFire.fireCrackleGain);
  });

  it('detects dawn/dusk civic bells and raid alarm transitions with cooldown and jump guards', () => {
    expect(
      detectCivicBellTransition({
        prevHour: 5.9,
        currentHour: 6.05,
        panicRatio: 0,
        hasCivicAnchor: true,
        lastAlarmAtMs: -RAID_ALARM_COOLDOWN_MS,
        nowMs: 10_000,
      }),
    ).toBe('dawn');

    expect(
      detectCivicBellTransition({
        prevHour: 18.9,
        currentHour: 19.1,
        panicRatio: 0,
        hasCivicAnchor: true,
        lastAlarmAtMs: -RAID_ALARM_COOLDOWN_MS,
        nowMs: 10_000,
      }),
    ).toBe('dusk');

    // Large clock jump (e.g. save/reload) should not spuriously ring a bell
    expect(
      detectCivicBellTransition({
        prevHour: 2.0,
        currentHour: 8.0,
        panicRatio: 0,
        hasCivicAnchor: true,
        lastAlarmAtMs: -RAID_ALARM_COOLDOWN_MS,
        nowMs: 10_000,
      }),
    ).toBeNull();

    // Raid panic triggers alarm bell once, then respects cooldown
    expect(
      detectCivicBellTransition({
        prevHour: 12.0,
        currentHour: 12.05,
        panicRatio: 0.5,
        hasCivicAnchor: true,
        lastAlarmAtMs: -RAID_ALARM_COOLDOWN_MS,
        nowMs: 10_000,
      }),
    ).toBe('alarm');

    expect(
      detectCivicBellTransition({
        prevHour: 12.05,
        currentHour: 12.1,
        panicRatio: 0.6,
        hasCivicAnchor: true,
        lastAlarmAtMs: 10_000,
        nowMs: 15_000,
      }),
    ).toBeNull();
  });

  it('returns exact neutral seasonal and prosperity profiles when omitted or in neutral happiness band', () => {
    expect(resolveSeasonalAmbienceProfile(undefined)).toBe(NEUTRAL_SEASONAL_AMBIENCE_PROFILE);
    expect(resolveProsperityAmbienceProfile(undefined)).toBe(NEUTRAL_PROSPERITY_AMBIENCE_PROFILE);
    expect(resolveProsperityAmbienceProfile(Number.NaN)).toBe(NEUTRAL_PROSPERITY_AMBIENCE_PROFILE);
    expect(resolveProsperityAmbienceProfile(45)).toBe(NEUTRAL_PROSPERITY_AMBIENCE_PROFILE);
    expect(resolveProsperityAmbienceProfile(60)).toBe(NEUTRAL_PROSPERITY_AMBIENCE_PROFILE);
    expect(resolveProsperityAmbienceProfile(74.9)).toBe(NEUTRAL_PROSPERITY_AMBIENCE_PROFILE);
  });

  it('modulates outdoor markets, evening taverns, and workshop cadence across seasons and prosperity (#587)', () => {
    const marketAndBarracks = [
      makeBuilding({ type: BuildingType.MARKET, isoX: 40, isoY: 0, worldX: 20, worldY: 20 }),
      makeBuilding({ type: BuildingType.BARRACKS, isoX: -40, isoY: 0, worldX: -20, worldY: -20 }),
    ];

    const autumnThriving = computeLivingCitySoundscape({
      cameraIsoX: 0,
      cameraIsoY: 0,
      cameraWidth: 900,
      cameraHeight: 650,
      cameraZoom: 1.0,
      buildings: marketAndBarracks,
      ambientCitizenCount: 35,
      panicRatio: 0,
      hour: 12,
      season: Season.AUTUMN,
      happiness: 95,
    });

    const neutralBase = computeLivingCitySoundscape({
      cameraIsoX: 0,
      cameraIsoY: 0,
      cameraWidth: 900,
      cameraHeight: 650,
      cameraZoom: 1.0,
      buildings: marketAndBarracks,
      ambientCitizenCount: 35,
      panicRatio: 0,
      hour: 12,
      happiness: 60,
    });

    const winterDistressed = computeLivingCitySoundscape({
      cameraIsoX: 0,
      cameraIsoY: 0,
      cameraWidth: 900,
      cameraHeight: 650,
      cameraZoom: 1.0,
      buildings: marketAndBarracks,
      ambientCitizenCount: 35,
      panicRatio: 0,
      hour: 12,
      season: Season.WINTER,
      happiness: 15,
    });

    expect(autumnThriving.marketMurmurGain).toBeGreaterThan(neutralBase.marketMurmurGain);
    expect(neutralBase.marketMurmurGain).toBeGreaterThan(winterDistressed.marketMurmurGain);
    expect(autumnThriving.workshopCadenceMultiplier).toBeGreaterThan(neutralBase.workshopCadenceMultiplier);
    expect(neutralBase.workshopCadenceMultiplier).toBeGreaterThan(winterDistressed.workshopCadenceMultiplier);

    // Winter keeps evening Taverns warmer than Summer
    const tavernOnly = [makeBuilding({ type: BuildingType.TAVERN, isoX: 30, isoY: 0 })];
    const winterEveningTavern = computeLivingCitySoundscape({
      cameraIsoX: 0, cameraIsoY: 0, cameraWidth: 800, cameraHeight: 600, cameraZoom: 1.0,
      buildings: tavernOnly, ambientCitizenCount: 25, panicRatio: 0, hour: 21, season: Season.WINTER,
    });
    const summerEveningTavern = computeLivingCitySoundscape({
      cameraIsoX: 0, cameraIsoY: 0, cameraWidth: 800, cameraHeight: 600, cameraZoom: 1.0,
      buildings: tavernOnly, ambientCitizenCount: 25, panicRatio: 0, hour: 21, season: Season.SUMMER,
    });
    expect(winterEveningTavern.marketMurmurGain).toBeGreaterThan(summerEveningTavern.marketMurmurGain);
  });

  it('adds zoom-gated street-level hearth crackle for intact Bonfires & winter Taverns without flagging fires (#587)', () => {
    const hearthSquare = [
      makeBuilding({ type: BuildingType.BONFIRE, isoX: 160, isoY: 0, hp: 100, maxHp: 100 }),
      makeBuilding({ type: BuildingType.TAVERN, isoX: 180, isoY: 20, hp: 200, maxHp: 200 }),
    ];

    const streetWinterNight = computeLivingCitySoundscape({
      cameraIsoX: 0,
      cameraIsoY: 0,
      cameraWidth: 900,
      cameraHeight: 650,
      cameraZoom: 1.05,
      buildings: hearthSquare,
      ambientCitizenCount: 20,
      panicRatio: 0,
      hour: 21,
      season: Season.WINTER,
    });

    const strategicWinterNight = computeLivingCitySoundscape({
      cameraIsoX: 0,
      cameraIsoY: 0,
      cameraWidth: 900,
      cameraHeight: 650,
      cameraZoom: 0.3,
      buildings: hearthSquare,
      ambientCitizenCount: 20,
      panicRatio: 0,
      hour: 21,
      season: Season.WINTER,
    });

    expect(streetWinterNight.burningBuildingCount).toBe(0);
    expect(streetWinterNight.hearthCrackleGain).toBeGreaterThan(0.1);
    expect(streetWinterNight.hearthCrackleGain).toBeLessThanOrEqual(HEARTH_MAX_CRACKLE_GAIN);
    expect(streetWinterNight.fireCrackleGain).toBeCloseTo(streetWinterNight.hearthCrackleGain, 5);
    expect(streetWinterNight.firePan).toBeGreaterThan(0.2);
    expect(strategicWinterNight.hearthCrackleGain).toBe(0);
    expect(strategicWinterNight.fireCrackleGain).toBe(0);
  });

  it('hushes market murmur, silences workshops, and tolls alarm while suppressing dawn/dusk bells under Town Bell (#689)', () => {
    const buildings = [
      makeBuilding({ type: BuildingType.TOWN_CENTER, worldX: 0, worldY: 0, isoX: 0, isoY: 0 }),
      makeBuilding({ type: BuildingType.MARKET, worldX: 40, worldY: 20, isoX: 40, isoY: 10 }),
      makeBuilding({ type: BuildingType.BARRACKS, worldX: -40, worldY: 20, isoX: -40, isoY: 10 }),
    ];

    const calm = computeLivingCitySoundscape({
      cameraIsoX: 0,
      cameraIsoY: 0,
      cameraWidth: 900,
      cameraHeight: 650,
      cameraZoom: 1.05,
      buildings,
      ambientCitizenCount: 40,
      panicRatio: 0,
      hour: 12,
      townBellActive: false,
    });

    const bellActive = computeLivingCitySoundscape({
      cameraIsoX: 0,
      cameraIsoY: 0,
      cameraWidth: 900,
      cameraHeight: 650,
      cameraZoom: 1.05,
      buildings,
      ambientCitizenCount: 40,
      panicRatio: 0,
      hour: 12,
      townBellActive: true,
    });

    expect(bellActive.marketMurmurGain).toBeCloseTo(calm.marketMurmurGain * TOWN_BELL_MURMUR_DAMPING, 4);
    expect(bellActive.workshopSource).toBeNull();
    expect(bellActive.workshopActivityGain).toBe(0);

    // Town Bell triggers alarm bell on cooldown even with zero citizen panic and suppresses peaceful dawn/dusk chimes
    expect(
      detectCivicBellTransition({
        prevHour: 5.9,
        currentHour: 6.1,
        panicRatio: 0,
        townBellActive: true,
        hasCivicAnchor: true,
        lastAlarmAtMs: -RAID_ALARM_COOLDOWN_MS,
        nowMs: 20_000,
      }),
    ).toBe('alarm');

    // During alarm cooldown while Town Bell remains active, dawn crossing is suppressed
    expect(
      detectCivicBellTransition({
        prevHour: 5.9,
        currentHour: 6.1,
        panicRatio: 0,
        townBellActive: true,
        hasCivicAnchor: true,
        lastAlarmAtMs: 20_000,
        nowMs: 25_000,
      }),
    ).toBeNull();
  });

  it('promotes actively repairing damaged buildings into timber mallet sources with cadence boost, even below 50% HP and at night (#689)', () => {
    const damagedHouse = makeBuilding({
      type: BuildingType.HOUSE,
      worldX: 90,
      worldY: 30,
      isoX: 50,
      isoY: 10,
      hp: 35,
      maxHp: 100,
      repairing: false,
    });
    const repairingHouse = makeBuilding({
      type: BuildingType.HOUSE,
      worldX: 90,
      worldY: 30,
      isoX: 50,
      isoY: 10,
      hp: 35,
      maxHp: 100,
      repairing: true,
    });

    const idleNight = computeLivingCitySoundscape({
      cameraIsoX: 0,
      cameraIsoY: 0,
      cameraWidth: 900,
      cameraHeight: 650,
      cameraZoom: 1.05,
      buildings: [damagedHouse],
      ambientCitizenCount: 25,
      panicRatio: 0,
      hour: 23,
    });

    const repairingNight = computeLivingCitySoundscape({
      cameraIsoX: 0,
      cameraIsoY: 0,
      cameraWidth: 900,
      cameraHeight: 650,
      cameraZoom: 1.05,
      buildings: [repairingHouse],
      ambientCitizenCount: 25,
      panicRatio: 0,
      hour: 23,
    });

    const repairingUnderBell = computeLivingCitySoundscape({
      cameraIsoX: 0,
      cameraIsoY: 0,
      cameraWidth: 900,
      cameraHeight: 650,
      cameraZoom: 1.05,
      buildings: [repairingHouse],
      ambientCitizenCount: 25,
      panicRatio: 0,
      hour: 23,
      townBellActive: true,
    });

    expect(idleNight.repairingBuildingCount).toBe(0);
    expect(idleNight.workshopSource).toBeNull();

    expect(repairingNight.repairingBuildingCount).toBe(1);
    expect(repairingNight.workshopSource).toEqual({ worldX: 90, worldY: 30, kind: 'timber' });
    expect(repairingNight.workshopActivityGain).toBeGreaterThan(0.25);
    expect(repairingNight.workshopCadenceMultiplier).toBeCloseTo(
      idleNight.workshopCadenceMultiplier * RECONSTRUCTION_CADENCE_BOOST,
      4,
    );

    // Town Bell still silences active reconstruction hammering while villagers shelter
    expect(repairingUnderBell.repairingBuildingCount).toBe(1);
    expect(repairingUnderBell.workshopSource).toBeNull();
    expect(repairingUnderBell.workshopActivityGain).toBe(0);
  });

  it('returns frozen pre-allocated seasonal profiles and guards soundscape & bell transitions against non-finite inputs', () => {
    const winterA = resolveSeasonalAmbienceProfile(Season.WINTER);
    const winterB = resolveSeasonalAmbienceProfile(Season.WINTER);
    expect(winterA).toBe(winterB);
    expect(Object.isFrozen(winterA)).toBe(true);

    const soundscape = computeLivingCitySoundscape({
      cameraIsoX: Number.NaN,
      cameraIsoY: Number.POSITIVE_INFINITY,
      cameraWidth: 900,
      cameraHeight: 650,
      cameraZoom: 1.0,
      buildings: [
        makeBuilding({ type: BuildingType.MARKET, isoX: Number.NaN, isoY: 0, worldX: 10, worldY: 10 }),
        makeBuilding({ type: BuildingType.TOWN_CENTER, isoX: 20, isoY: 10, worldX: Number.NaN, worldY: 10 }),
        makeBuilding({ type: BuildingType.MARKET, isoX: 40, isoY: 0, worldX: 40, worldY: 0 }),
      ],
      ambientCitizenCount: 30,
      panicRatio: 0,
      hour: 12,
    });
    expect(Number.isFinite(soundscape.marketMurmurGain)).toBe(true);
    expect(soundscape.marketMurmurGain).toBeGreaterThan(0);
    expect(Number.isFinite(soundscape.fireCrackleGain)).toBe(true);
    // Closer Town Center with NaN worldX is skipped in favor of the finite Market anchor
    expect(soundscape.civicAnchor).toEqual({ worldX: 40, worldY: 0 });

    expect(
      detectCivicBellTransition({
        prevHour: Number.NaN,
        currentHour: 6.1,
        panicRatio: 0,
        hasCivicAnchor: true,
        lastAlarmAtMs: 0,
        nowMs: 30_000,
      }),
    ).toBeNull();
    expect(
      detectCivicBellTransition({
        prevHour: 5.9,
        currentHour: 6.1,
        panicRatio: 0.9,
        hasCivicAnchor: true,
        lastAlarmAtMs: Number.NaN,
        nowMs: 30_000,
      }),
    ).toBeNull();
  });

  it('falls back to neutral ambience for unknown or prototype season and building types', () => {
    expect(resolveSeasonalAmbienceProfile('Monsoon' as Season)).toBe(NEUTRAL_SEASONAL_AMBIENCE_PROFILE);
    expect(resolveSeasonalAmbienceProfile('constructor' as Season)).toBe(NEUTRAL_SEASONAL_AMBIENCE_PROFILE);
    expect(resolveSeasonalAmbienceProfile('__proto__' as Season)).toBe(NEUTRAL_SEASONAL_AMBIENCE_PROFILE);

    const baseInput = {
      cameraIsoX: 0,
      cameraIsoY: 0,
      cameraWidth: 900,
      cameraHeight: 650,
      cameraZoom: 1.1,
      ambientCitizenCount: 35,
      panicRatio: 0,
      hour: 12,
    };
    const realMarket = makeBuilding({ type: BuildingType.MARKET, isoX: 30, isoY: 0, worldX: 15, worldY: 15 });
    const prototypeTypedBuilding = makeBuilding({
      type: 'constructor' as BuildingType,
      isoX: 10,
      isoY: 0,
      worldX: 5,
      worldY: 5,
    });

    const marketOnly = computeLivingCitySoundscape({ ...baseInput, buildings: [realMarket] });
    const withPrototypeBuilding = computeLivingCitySoundscape({
      ...baseInput,
      buildings: [realMarket, prototypeTypedBuilding],
    });
    expect(marketOnly.marketMurmurGain).toBeGreaterThan(0);
    expect(withPrototypeBuilding.marketMurmurGain).toBeCloseTo(marketOnly.marketMurmurGain, 6);
    expect(withPrototypeBuilding.marketPan).toBeCloseTo(marketOnly.marketPan, 6);
    // A prototype-typed building must not become a smithy/timber workshop source.
    expect(withPrototypeBuilding.workshopSource).toBeNull();
    expect(withPrototypeBuilding.workshopActivityGain).toBe(0);

    const prototypeSeason = computeLivingCitySoundscape({ ...baseInput, season: 'toString' as Season, buildings: [realMarket] });
    expect(prototypeSeason.marketMurmurGain).toBeCloseTo(marketOnly.marketMurmurGain, 6);
    expect(prototypeSeason.workshopCadenceMultiplier).toBeCloseTo(marketOnly.workshopCadenceMultiplier, 6);
  });
});
