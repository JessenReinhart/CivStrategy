import { Season } from '../../types';

export const DAY_LENGTH_GAME_MS = 12 * 60 * 1000;
export const DAY_START_HOUR = 8;
export const SHADOW_REFRESH_INTERVAL_MS = 200;

const MAX_AMBIENT_ALPHA = 0.72;

export interface SeasonalSolarProfile {
    readonly sunriseHour: number;
    readonly sunsetHour: number;
    readonly elevationScale: number;
    readonly shadowLengthScale: number;
    readonly ambientTintTarget: number;
    readonly ambientTintMix: number;
    readonly ambientAlphaScale: number;
    readonly cloudDayTint: number;
    readonly cloudDayAlphaScale: number;
    readonly cloudDawnTint: number;
    readonly cloudDuskTint: number;
    readonly cloudNightTint: number;
}

const SPRING_SOLAR_PROFILE: Readonly<SeasonalSolarProfile> = Object.freeze({
    sunriseHour: 6,
    sunsetHour: 18,
    elevationScale: 1.0,
    shadowLengthScale: 1.0,
    ambientTintTarget: 0xffffff,
    ambientTintMix: 0,
    ambientAlphaScale: 1.0,
    cloudDayTint: 0xffffff,
    cloudDayAlphaScale: 1.0,
    cloudDawnTint: 0xffd29d,
    cloudDuskTint: 0xffbe7b,
    cloudNightTint: 0x94a3b8,
});

const SUMMER_SOLAR_PROFILE: Readonly<SeasonalSolarProfile> = Object.freeze({
    sunriseHour: 5.25,
    sunsetHour: 18.75,
    elevationScale: 1.0,
    shadowLengthScale: 0.92,
    ambientTintTarget: 0xfff2d1,
    ambientTintMix: 0.10,
    ambientAlphaScale: 0.94,
    cloudDayTint: 0xfffaf0,
    cloudDayAlphaScale: 0.95,
    cloudDawnTint: 0xffd8a3,
    cloudDuskTint: 0xffb36b,
    cloudNightTint: 0x9aaec7,
});

const AUTUMN_SOLAR_PROFILE: Readonly<SeasonalSolarProfile> = Object.freeze({
    sunriseHour: 6.5,
    sunsetHour: 17.5,
    elevationScale: 0.86,
    shadowLengthScale: 1.06,
    ambientTintTarget: 0xe69848,
    ambientTintMix: 0.18,
    ambientAlphaScale: 1.06,
    cloudDayTint: 0xf7e6cf,
    cloudDayAlphaScale: 1.04,
    cloudDawnTint: 0xf5b97d,
    cloudDuskTint: 0xe89454,
    cloudNightTint: 0x8b99b0,
});

const WINTER_SOLAR_PROFILE: Readonly<SeasonalSolarProfile> = Object.freeze({
    sunriseHour: 7.25,
    sunsetHour: 16.75,
    elevationScale: 0.72,
    shadowLengthScale: 1.14,
    ambientTintTarget: 0x8fb3d9,
    ambientTintMix: 0.22,
    ambientAlphaScale: 1.12,
    cloudDayTint: 0xdbe6f2,
    cloudDayAlphaScale: 1.08,
    cloudDawnTint: 0xdcc4c8,
    cloudDuskTint: 0xc49ba8,
    cloudNightTint: 0x7a8ca8,
});

/**
 * Returns a frozen, zero-allocation solar and atmospheric grading profile for
 * the given season. Spring and omitted seasons return the exact equinox baseline.
 */
export function resolveSeasonalSolarProfile(season?: Season): Readonly<SeasonalSolarProfile> {
    switch (season) {
        case Season.SUMMER:
            return SUMMER_SOLAR_PROFILE;
        case Season.AUTUMN:
            return AUTUMN_SOLAR_PROFILE;
        case Season.WINTER:
            return WINTER_SOLAR_PROFILE;
        case Season.SPRING:
        default:
            return SPRING_SOLAR_PROFILE;
    }
}

export interface DayNightState {
    readonly hour: number;
    readonly normalizedDay: number;
    readonly sunIntensity: number;
    readonly sunElevation: number;
    readonly sunAzimuthRad: number;
    readonly shadowAngleRad: number;
    readonly shadowLength: number;
    readonly shadowAlpha: number;
    readonly ambientColor: number;
    readonly ambientAlpha: number;
}

interface AmbientKeyframe {
    readonly hour: number;
    readonly color: number;
    readonly alpha: number;
}

// Ambient is primarily a time-of-day color grade. Daylight stays restrained so
// directional sunlight can create contrast instead of being flattened by a
// bright full-screen wash. Dusk/night remain intentionally much stronger.
const AMBIENT_KEYFRAMES: readonly AmbientKeyframe[] = [
    { hour: 0, color: 0x06152d, alpha: 0.58 },
    { hour: 4.8, color: 0x0a1a35, alpha: 0.54 },
    { hour: 6, color: 0x49303f, alpha: 0.32 },
    { hour: 7.2, color: 0xe8793f, alpha: 0.24 },
    { hour: 10, color: 0xffedc7, alpha: 0.07 },
    { hour: 16.5, color: 0xffd38f, alpha: 0.08 },
    { hour: 18, color: 0xd55435, alpha: 0.24 },
    { hour: 19.4, color: 0x1d3152, alpha: 0.38 },
    { hour: 21, color: 0x071a38, alpha: 0.54 },
    { hour: 24, color: 0x06152d, alpha: 0.58 },
];

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const wrap = (value: number, modulus: number): number => ((value % modulus) + modulus) % modulus;

function smoothstep(edge0: number, edge1: number, value: number): number {
    const span = edge1 - edge0 || 1;
    const t = clamp01((value - edge0) / span);
    return t * t * (3 - 2 * t);
}

function lerpColor(a: number, b: number, t: number): number {
    const ar = (a >> 16) & 0xff;
    const ag = (a >> 8) & 0xff;
    const ab = a & 0xff;
    const br = (b >> 16) & 0xff;
    const bg = (b >> 8) & 0xff;
    const bb = b & 0xff;

    const red = Math.round(lerp(ar, br, t));
    const green = Math.round(lerp(ag, bg, t));
    const blue = Math.round(lerp(ab, bb, t));
    return (red << 16) | (green << 8) | blue;
}

function getAmbient(
    hour: number,
    profile: Readonly<SeasonalSolarProfile>,
): Pick<DayNightState, 'ambientColor' | 'ambientAlpha'> {
    let baseColor = AMBIENT_KEYFRAMES[AMBIENT_KEYFRAMES.length - 1].color;
    let baseAlpha = AMBIENT_KEYFRAMES[AMBIENT_KEYFRAMES.length - 1].alpha;

    for (let index = 0; index < AMBIENT_KEYFRAMES.length - 1; index++) {
        const current = AMBIENT_KEYFRAMES[index];
        const next = AMBIENT_KEYFRAMES[index + 1];
        if (hour >= current.hour && hour <= next.hour) {
            const span = next.hour - current.hour || 1;
            const progress = clamp01((hour - current.hour) / span);
            baseColor = lerpColor(current.color, next.color, progress);
            baseAlpha = lerp(current.alpha, next.alpha, progress);
            break;
        }
    }

    const ambientColor = profile.ambientTintMix > 0
        ? lerpColor(baseColor, profile.ambientTintTarget, profile.ambientTintMix)
        : baseColor;
    const ambientAlpha = profile.ambientAlphaScale === 1.0
        ? baseAlpha
        : Math.min(MAX_AMBIENT_ALPHA, Math.max(0, baseAlpha * profile.ambientAlphaScale));

    return { ambientColor, ambientAlpha };
}

/**
 * Maps serialized game time to a deterministic 24-hour lighting state.
 * One complete visual day lasts twelve game minutes and starts at 08:00.
 * Optional season adjusts day length, solar arc elevation, shadow length, and
 * ambient color grading while preserving Spring/omitted equinox parity.
 */
export function calculateDayNightState(
    gameTimeMs: number,
    dayLengthMs: number = DAY_LENGTH_GAME_MS,
    startHour: number = DAY_START_HOUR,
    season?: Season,
): DayNightState {
    const safeDayLength = Number.isFinite(dayLengthMs) ? Math.max(1, dayLengthMs) : DAY_LENGTH_GAME_MS;
    const safeGameTime = Number.isFinite(gameTimeMs) ? gameTimeMs : 0;
    const safeStartHour = Number.isFinite(startHour) ? startHour : DAY_START_HOUR;
    const elapsedDay = wrap(safeGameTime, safeDayLength);
    const normalizedDay = elapsedDay / safeDayLength;
    const hour = wrap(safeStartHour + normalizedDay * 24, 24);

    const profile = resolveSeasonalSolarProfile(season);
    const daySpan = Math.max(1, profile.sunsetHour - profile.sunriseHour);
    const isDay = hour >= profile.sunriseHour && hour <= profile.sunsetHour;
    const daylightProgress = clamp01((hour - profile.sunriseHour) / daySpan);
    const sunElevation = isDay
        ? clamp01(Math.max(0, Math.sin(daylightProgress * Math.PI)) * profile.elevationScale)
        : 0;
    const sunIntensity = isDay ? Math.pow(sunElevation, 0.55) : 0;

    // In screen space the sun traverses the upper hemisphere from the left
    // horizon through noon to the right horizon. The projected cast is clamped
    // to the lower half-plane by shadowProjectionMath, giving a long down-right
    // morning shadow, a short noon cast, and a mirrored evening shadow.
    const sunAzimuthRad = -Math.PI + daylightProgress * Math.PI;
    const shadowAngleRad = sunAzimuthRad + Math.PI;

    // The 2D emitter-line fake is strongest when the sun is comfortably above
    // the horizon. Fade it out before sunrise/sunset reaches the awkward almost-
    // horizontal phase instead of showing a physically longer but visually wrong
    // cast. Ambient lighting still continues through dawn/dusk/night normally.
    const shadowVisibility = smoothstep(0.12, 0.30, sunElevation);
    const shadowLength = shadowVisibility > 0.001
        ? lerp(250, 56, sunElevation) * profile.shadowLengthScale
        : 0;
    const shadowAlpha = sunIntensity > 0.01
        ? (0.30 + (1 - sunElevation) * 0.16)
            * clamp01(sunIntensity * 1.8)
            * shadowVisibility
        : 0;

    return {
        hour,
        normalizedDay,
        sunIntensity,
        sunElevation,
        sunAzimuthRad,
        shadowAngleRad,
        shadowLength,
        shadowAlpha,
        ...getAmbient(hour, profile),
    };
}

/**
 * Calculates golden-hour cloud tinting and nocturnal atmospheric dimming,
 * tracking seasonal sunrise/sunset windows and daylight cloud color grades.
 */
export function calculateCloudTint(
    hour: number,
    _sunElevation: number,
    season?: Season,
): { tint: number; alphaScale: number } {
    const h = wrap(hour, 24);
    const profile = resolveSeasonalSolarProfile(season);
    const dawnStart = profile.sunriseHour - 0.5;
    const dawnEnd = profile.sunriseHour + 1.5;
    const duskStart = profile.sunsetHour - 1.5;
    const duskEnd = profile.sunsetHour + 0.5;
    const nightStart = profile.sunsetHour + 1.5;
    const nightEnd = profile.sunriseHour - 1.5;

    // Dawn golden hour: warm peach / gold
    if (h >= dawnStart && h <= dawnEnd) {
        const t = (h - dawnStart) / 2.0;
        return { tint: profile.cloudDawnTint, alphaScale: 0.85 + Math.sin(t * Math.PI) * 0.15 };
    }
    // Dusk golden hour: rich amber / violet rose
    if (h >= duskStart && h <= duskEnd) {
        const t = (h - duskStart) / 2.0;
        return { tint: profile.cloudDuskTint, alphaScale: 0.90 + Math.sin(t * Math.PI) * 0.10 };
    }
    // Nocturnal dimming: cool slate blue / moonlight
    if (h >= nightStart || h <= nightEnd) {
        return { tint: profile.cloudNightTint, alphaScale: 0.55 };
    }
    // Crisp seasonal daylight
    return { tint: profile.cloudDayTint, alphaScale: profile.cloudDayAlphaScale };
}

/**
 * Pure redraw gate used by the renderer. Recording the actual refresh time as
 * `lastRefreshMs` prevents catch-up redraws after a slow frame, so 5 Hz remains
 * an upper bound rather than an expected wall-clock redraw count.
 */
export function shouldRefreshDayNightShadows(
    nowMs: number,
    lastRefreshMs: number,
    refreshIntervalMs: number = SHADOW_REFRESH_INTERVAL_MS,
): boolean {
    if (!Number.isFinite(nowMs)) return false;
    if (lastRefreshMs === Number.NEGATIVE_INFINITY) return true;
    if (!Number.isFinite(lastRefreshMs)) return false;

    const safeInterval = Number.isFinite(refreshIntervalMs)
        ? Math.max(0, refreshIntervalMs)
        : SHADOW_REFRESH_INTERVAL_MS;
    return nowMs - lastRefreshMs >= safeInterval;
}
