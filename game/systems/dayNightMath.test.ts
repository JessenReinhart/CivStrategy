import { describe, expect, it } from 'vitest';

import { Season } from '../../types';
import {
    calculateCloudTint,
    calculateDayNightState,
    DAY_LENGTH_GAME_MS,
    DAY_START_HOUR,
    resolveSeasonalSolarProfile,
    SHADOW_REFRESH_INTERVAL_MS,
    shouldRefreshDayNightShadows,
} from './dayNightMath';

const gameTimeForHour = (hour: number): number =>
    DAY_LENGTH_GAME_MS * (((hour - DAY_START_HOUR + 24) % 24) / 24);

describe('calculateDayNightState', () => {
    it('starts a twelve-minute day at 08:00 in morning daylight', () => {
        const state = calculateDayNightState(0);

        expect(DAY_LENGTH_GAME_MS).toBe(12 * 60 * 1000);
        expect(state.hour).toBeCloseTo(8, 5);
        expect(state.sunIntensity).toBeGreaterThan(0.5);
        expect(state.shadowLength).toBeGreaterThan(0);
        expect(state.ambientAlpha).toBeGreaterThan(0.18);
        expect(state.ambientAlpha).toBeLessThan(0.20);
    });

    it('keeps midday ambient restrained so directional light owns the contrast', () => {
        const state = calculateDayNightState(gameTimeForHour(12));

        expect(state.hour).toBeCloseTo(12, 5);
        expect(state.sunIntensity).toBeCloseTo(1, 5);
        expect(state.sunElevation).toBeCloseTo(1, 5);
        expect(state.shadowLength).toBeGreaterThanOrEqual(50);
        expect(state.shadowLength).toBeLessThan(60);
        expect(state.shadowAlpha).toBeGreaterThanOrEqual(0.3);
        expect(state.ambientAlpha).toBeGreaterThan(0.07);
        expect(state.ambientAlpha).toBeLessThan(0.08);
    });

    it('lengthens and rotates shadows toward sunset', () => {
        const noon = calculateDayNightState(gameTimeForHour(12));
        const sunset = calculateDayNightState(gameTimeForHour(17));

        expect(sunset.shadowLength).toBeGreaterThan(noon.shadowLength * 2);
        expect(sunset.shadowAngleRad).toBeGreaterThan(noon.shadowAngleRad);
        expect(sunset.ambientAlpha).toBeGreaterThan(noon.ambientAlpha);
    });

    it('moves the sun across the upper screen and casts morning shadows down-right', () => {
        const morning = calculateDayNightState(gameTimeForHour(8));
        const noon = calculateDayNightState(gameTimeForHour(12));
        const evening = calculateDayNightState(gameTimeForHour(16));

        expect(Math.cos(morning.sunAzimuthRad)).toBeLessThan(0);
        expect(Math.sin(morning.sunAzimuthRad)).toBeLessThan(0);
        expect(morning.shadowAngleRad).toBeGreaterThan(0);
        expect(morning.shadowAngleRad).toBeLessThan(Math.PI / 2);
        expect(noon.sunAzimuthRad).toBeCloseTo(-Math.PI / 2, 5);
        expect(evening.shadowAngleRad).toBeGreaterThan(Math.PI / 2);
    });

    it('fades cast shadows before dawn and dusk become nearly horizontal', () => {
        const noon = calculateDayNightState(gameTimeForHour(12));
        const earlyDawn = calculateDayNightState(gameTimeForHour(6.5));
        const lateDusk = calculateDayNightState(gameTimeForHour(17.5));

        expect(earlyDawn.shadowAlpha).toBeLessThan(noon.shadowAlpha * 0.1);
        expect(lateDusk.shadowAlpha).toBeLessThan(noon.shadowAlpha * 0.1);
    });

    it('removes solar shadows at night and darkens the ambient overlay', () => {
        const state = calculateDayNightState(gameTimeForHour(22));

        expect(state.sunIntensity).toBe(0);
        expect(state.sunElevation).toBe(0);
        expect(state.shadowLength).toBe(0);
        expect(state.shadowAlpha).toBe(0);
        expect(state.ambientAlpha).toBeGreaterThan(0.54);
    });

    it('wraps cleanly after complete days and for negative serialized time', () => {
        const first = calculateDayNightState(0);
        const wrapped = calculateDayNightState(DAY_LENGTH_GAME_MS * 3);
        const previousDay = calculateDayNightState(-DAY_LENGTH_GAME_MS);

        for (const state of [wrapped, previousDay]) {
            expect(state.hour).toBeCloseTo(first.hour, 5);
            expect(state.sunIntensity).toBeCloseTo(first.sunIntensity, 5);
            expect(state.shadowLength).toBeCloseTo(first.shadowLength, 5);
            expect(state.ambientColor).toBe(first.ambientColor);
            expect(state.ambientAlpha).toBeCloseTo(first.ambientAlpha, 5);
        }
    });

    it('keeps ambient color and alpha continuous across keyframes and day wrapping', () => {
        const oneSecond = DAY_LENGTH_GAME_MS / (24 * 60 * 60);
        const beforeSunsetKeyframe = calculateDayNightState(gameTimeForHour(18) - oneSecond);
        const afterSunsetKeyframe = calculateDayNightState(gameTimeForHour(18) + oneSecond);
        const beforeWrap = calculateDayNightState(DAY_LENGTH_GAME_MS - 0.001);
        const afterWrap = calculateDayNightState(0);

        expect(Math.abs(afterSunsetKeyframe.ambientAlpha - beforeSunsetKeyframe.ambientAlpha))
            .toBeLessThan(0.001);
        expect(Math.abs(afterSunsetKeyframe.ambientColor - beforeSunsetKeyframe.ambientColor))
            .toBeLessThan(0x020202);
        expect(Math.abs(afterWrap.ambientAlpha - beforeWrap.ambientAlpha)).toBeLessThan(0.001);
        expect(afterWrap.ambientColor).toBe(beforeWrap.ambientColor);
    });

    it('tints clouds during dawn and dusk golden hours and dims at night', () => {
        const dawn = calculateCloudTint(6.5, 0.2);
        const midday = calculateCloudTint(12, 1.0);
        const dusk = calculateCloudTint(17.5, 0.2);
        const midnight = calculateCloudTint(0, 0);

        expect(dawn.tint).toBe(0xffd29d);
        expect(dawn.alphaScale).toBeGreaterThan(0.85);
        expect(midday.tint).toBe(0xffffff);
        expect(midday.alphaScale).toBe(1.0);
        expect(dusk.tint).toBe(0xffbe7b);
        expect(midnight.tint).toBe(0x94a3b8);
        expect(midnight.alphaScale).toBe(0.55);
    });

    it('guards non-finite hour inputs in calculateCloudTint by falling back to DAY_START_HOUR', () => {
        const baseline = calculateCloudTint(DAY_START_HOUR, 0.5, Season.WINTER);
        expect(calculateCloudTint(Number.NaN, 0.5, Season.WINTER)).toEqual(baseline);
        expect(calculateCloudTint(Number.POSITIVE_INFINITY, 0.5, Season.WINTER)).toEqual(baseline);
        expect(calculateCloudTint(Number.NEGATIVE_INFINITY, 0.5, Season.WINTER)).toEqual(baseline);
    });
});

describe('seasonal solar profiles and atmospheric grading', () => {
    it('returns frozen zero-allocation singletons with exact Spring/omitted parity', () => {
        const omitted = resolveSeasonalSolarProfile();
        const spring = resolveSeasonalSolarProfile(Season.SPRING);
        const summer = resolveSeasonalSolarProfile(Season.SUMMER);
        const autumn = resolveSeasonalSolarProfile(Season.AUTUMN);
        const winter = resolveSeasonalSolarProfile(Season.WINTER);

        expect(omitted).toBe(spring);
        expect(Object.isFrozen(spring)).toBe(true);
        expect(Object.isFrozen(summer)).toBe(true);
        expect(Object.isFrozen(autumn)).toBe(true);
        expect(Object.isFrozen(winter)).toBe(true);
        expect(resolveSeasonalSolarProfile(Season.WINTER)).toBe(winter);

        for (const hour of [0, 6.5, 8, 12, 17, 20]) {
            const baseline = calculateDayNightState(gameTimeForHour(hour));
            const springState = calculateDayNightState(gameTimeForHour(hour), undefined, undefined, Season.SPRING);
            expect(springState).toEqual(baseline);
            expect(calculateCloudTint(hour, springState.sunElevation, Season.SPRING))
                .toEqual(calculateCloudTint(hour, baseline.sunElevation));
        }
    });

    it('stretches daylight in Summer and shortens daylight in Winter', () => {
        const summerEarly = calculateDayNightState(gameTimeForHour(5.5), undefined, undefined, Season.SUMMER);
        const springEarly = calculateDayNightState(gameTimeForHour(5.5), undefined, undefined, Season.SPRING);
        const summerLate = calculateDayNightState(gameTimeForHour(18.5), undefined, undefined, Season.SUMMER);
        const winterEarly = calculateDayNightState(gameTimeForHour(6.75), undefined, undefined, Season.WINTER);
        const winterLate = calculateDayNightState(gameTimeForHour(17.0), undefined, undefined, Season.WINTER);

        expect(summerEarly.sunElevation).toBeGreaterThan(0);
        expect(springEarly.sunElevation).toBe(0);
        expect(summerLate.sunElevation).toBeGreaterThan(0);
        expect(winterEarly.sunElevation).toBe(0);
        expect(winterLate.sunElevation).toBe(0);
    });

    it('casts progressively longer low-angle noon shadows from Summer through Winter', () => {
        const noonTime = gameTimeForHour(12);
        const summer = calculateDayNightState(noonTime, undefined, undefined, Season.SUMMER);
        const spring = calculateDayNightState(noonTime, undefined, undefined, Season.SPRING);
        const autumn = calculateDayNightState(noonTime, undefined, undefined, Season.AUTUMN);
        const winter = calculateDayNightState(noonTime, undefined, undefined, Season.WINTER);

        expect(summer.shadowLength).toBeLessThan(spring.shadowLength);
        expect(spring.shadowLength).toBeLessThan(autumn.shadowLength);
        expect(autumn.shadowLength).toBeLessThan(winter.shadowLength);
        expect(winter.shadowLength).toBeGreaterThan(summer.shadowLength * 2);
        expect(winter.sunElevation).toBeLessThan(autumn.sunElevation);
        expect(autumn.sunElevation).toBeLessThan(spring.sunElevation);
    });

    it('preserves canonical Summer day-night journey invariants', () => {
        const morning = calculateDayNightState(gameTimeForHour(8), undefined, undefined, Season.SUMMER);
        const noon = calculateDayNightState(gameTimeForHour(12), undefined, undefined, Season.SUMMER);
        const sunset = calculateDayNightState(gameTimeForHour(17), undefined, undefined, Season.SUMMER);
        const evening = calculateDayNightState(gameTimeForHour(20), undefined, undefined, Season.SUMMER);
        const midnight = calculateDayNightState(gameTimeForHour(0), undefined, undefined, Season.SUMMER);

        expect(noon.shadowLength).toBeLessThan(morning.shadowLength);
        expect(sunset.shadowLength).toBeGreaterThan(noon.shadowLength * 2);
        expect(Math.abs(sunset.shadowAngleRad - morning.shadowAngleRad)).toBeGreaterThan(1);
        expect(evening.shadowAlpha).toBe(0);
        expect(midnight.shadowAlpha).toBe(0);
        expect(midnight.ambientAlpha).toBeGreaterThan(morning.ambientAlpha);
    });

    it('keeps ambient lighting continuous across midnight and readable in every season', () => {
        for (const season of [Season.SPRING, Season.SUMMER, Season.AUTUMN, Season.WINTER]) {
            const beforeMidnight = calculateDayNightState(DAY_LENGTH_GAME_MS - 0.001, undefined, undefined, season);
            const atWrap = calculateDayNightState(0, undefined, undefined, season);
            const midnight = calculateDayNightState(gameTimeForHour(0), undefined, undefined, season);

            expect(Math.abs(atWrap.ambientAlpha - beforeMidnight.ambientAlpha)).toBeLessThan(0.001);
            expect(atWrap.ambientColor).toBe(beforeMidnight.ambientColor);
            expect(midnight.ambientAlpha).toBeGreaterThan(0.5);
            expect(midnight.ambientAlpha).toBeLessThanOrEqual(0.72);
        }

        const summerNoon = calculateDayNightState(gameTimeForHour(12), undefined, undefined, Season.SUMMER);
        const autumnNoon = calculateDayNightState(gameTimeForHour(12), undefined, undefined, Season.AUTUMN);
        const winterNoon = calculateDayNightState(gameTimeForHour(12), undefined, undefined, Season.WINTER);

        expect(autumnNoon.ambientColor).not.toBe(winterNoon.ambientColor);
        expect(summerNoon.ambientAlpha).toBeLessThan(winterNoon.ambientAlpha);
    });

    it('shifts cloud golden-hour windows and daylight tinting by season', () => {
        const summerMidday = calculateCloudTint(12, 1.0, Season.SUMMER);
        const autumnMidday = calculateCloudTint(12, 0.86, Season.AUTUMN);
        const winterMidday = calculateCloudTint(12, 0.72, Season.WINTER);

        expect(summerMidday.tint).not.toBe(winterMidday.tint);
        expect(autumnMidday.tint).not.toBe(winterMidday.tint);

        // At 05:00 Summer is already in dawn golden hour (sunrise 5.25 - 0.5 = 4.75),
        // while Winter is still in nocturnal dimming (sunrise 7.25 - 1.5 = 5.75).
        const summerEarlyDawn = calculateCloudTint(5.0, 0, Season.SUMMER);
        const winterEarlyNight = calculateCloudTint(5.0, 0, Season.WINTER);
        expect(summerEarlyDawn.alphaScale).toBeGreaterThan(0.85);
        expect(winterEarlyNight.alphaScale).toBe(0.55);
    });
});

describe('shouldRefreshDayNightShadows', () => {
    it('allows the first refresh immediately', () => {
        expect(shouldRefreshDayNightShadows(0, Number.NEGATIVE_INFINITY)).toBe(true);
    });

    it('enforces 200 ms as a minimum redraw gap', () => {
        expect(SHADOW_REFRESH_INTERVAL_MS).toBe(200);
        expect(shouldRefreshDayNightShadows(1199.999, 1000)).toBe(false);
        expect(shouldRefreshDayNightShadows(1200, 1000)).toBe(true);
        expect(shouldRefreshDayNightShadows(1400, 1200)).toBe(true);
    });

    it('does not demand catch-up redraws after a slow frame', () => {
        const refreshes: number[] = [];
        let lastRefresh = Number.NEGATIVE_INFINITY;

        for (const now of [0, 16, 80, 199, 1200, 1201, 1399, 1400]) {
            if (!shouldRefreshDayNightShadows(now, lastRefresh)) continue;
            refreshes.push(now);
            lastRefresh = now;
        }

        expect(refreshes).toEqual([0, 1200, 1400]);
        expect(refreshes.slice(1).every((time, index) => time - refreshes[index] >= 200))
            .toBe(true);
    });
});
