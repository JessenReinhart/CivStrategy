import { describe, expect, it } from 'vitest';

import { Season } from '../../types';
import { calculateCloudTint, resolveSeasonalSolarProfile } from './dayNightMath';

describe('calculateCloudTint night coverage', () => {
    it('keeps night cloud dimming across the full dark window between dusk and dawn in every season', () => {
        expect(calculateCloudTint(19.0, 0, Season.SPRING)).toEqual({ tint: 0x94a3b8, alphaScale: 0.55 });
        expect(calculateCloudTint(20.0, 0, Season.SUMMER)).toEqual({ tint: 0x9aaec7, alphaScale: 0.55 });
        expect(calculateCloudTint(18.5, 0, Season.AUTUMN)).toEqual({ tint: 0x8b99b0, alphaScale: 0.55 });
        expect(calculateCloudTint(18.0, 0, Season.WINTER)).toEqual({ tint: 0x7a8ca8, alphaScale: 0.55 });
        expect(calculateCloudTint(6.0, 0, Season.WINTER)).toEqual({ tint: 0x7a8ca8, alphaScale: 0.55 });

        for (const season of [Season.SPRING, Season.SUMMER, Season.AUTUMN, Season.WINTER]) {
            const profile = resolveSeasonalSolarProfile(season);
            for (let step = 0; step < 96; step += 1) {
                const hour = (step * 0.25) % 24;
                const { alphaScale } = calculateCloudTint(hour, 0, season);
                const inNightWindow = hour > profile.sunsetHour + 0.5 || hour < profile.sunriseHour - 0.5;
                if (inNightWindow) {
                    expect(alphaScale).toBe(0.55);
                }
            }
        }
    });
});
