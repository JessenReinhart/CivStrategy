import { SEASON_CONFIG, SEASON_DURATION_MS, SEASON_ORDER } from '../../constants';
import { Season } from '../../types';

export type Daypart = 'Dawn' | 'Morning' | 'Midday' | 'Afternoon' | 'Dusk' | 'Night';

export interface SeasonalClockSnapshot {
  hour: number;
  sunElevation: number;
  sunIntensity: number;
  season?: Season;
  seasonTimerMs?: number;
  gameTimeMs?: number;
}

export interface SeasonalPalette {
  readonly labelClass: string;
  readonly barClass: string;
  readonly cueClass: string;
}

export interface SeasonalClockViewModel {
  readonly daypart: Daypart;
  readonly formattedTime: string;
  readonly dayProgress: number;
  readonly daylight: boolean;
  readonly sunPercent: number;
  readonly elevationPercent: number;
  readonly season: Season;
  readonly seasonLabel: string;
  readonly nextSeason: Season;
  readonly nextSeasonLabel: string;
  readonly year: number;
  readonly seasonProgress: number;
  readonly remainingSeasonSeconds: number;
  readonly formattedSeasonRemaining: string;
  readonly seasonProgressValueText: string;
  readonly winterApproaching: boolean;
  readonly seasonCue: string;
  readonly palette: SeasonalPalette;
  readonly ariaLabel: string;
  readonly tooltipTitle: string;
}

export const WINTER_APPROACHING_PROGRESS_THRESHOLD = 0.75;

const YEAR_DURATION_MS = SEASON_DURATION_MS * SEASON_ORDER.length;

const SEASON_PALETTES: Readonly<Record<Season, SeasonalPalette>> = {
  [Season.SPRING]: {
    labelClass: 'text-emerald-300',
    barClass: 'bg-emerald-400/85',
    cueClass: 'text-emerald-200/85',
  },
  [Season.SUMMER]: {
    labelClass: 'text-amber-300',
    barClass: 'bg-amber-400/85',
    cueClass: 'text-stone-400',
  },
  [Season.AUTUMN]: {
    labelClass: 'text-orange-300',
    barClass: 'bg-orange-400/85',
    cueClass: 'text-orange-200/85',
  },
  [Season.WINTER]: {
    labelClass: 'text-sky-300',
    barClass: 'bg-sky-300/90',
    cueClass: 'text-sky-200/90',
  },
};

const WINTER_WARNING_PALETTE: SeasonalPalette = {
  labelClass: 'text-orange-300',
  barClass: 'bg-sky-300/90',
  cueClass: 'text-sky-200 font-semibold',
};

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function normalizeSeason(season?: Season): Season {
  if (season && SEASON_ORDER.includes(season)) return season;
  return Season.SUMMER;
}

export function getDaypart(hour: number): Daypart {
  const safeHour = Number.isFinite(hour) ? ((hour % 24) + 24) % 24 : 8;
  if (safeHour >= 5 && safeHour < 7.5) return 'Dawn';
  if (safeHour >= 7.5 && safeHour < 11.5) return 'Morning';
  if (safeHour >= 11.5 && safeHour < 14.5) return 'Midday';
  if (safeHour >= 14.5 && safeHour < 17.5) return 'Afternoon';
  if (safeHour >= 17.5 && safeHour < 19.5) return 'Dusk';
  return 'Night';
}

export function formatGameClock(hour: number): string {
  const safeHour = Number.isFinite(hour) ? ((hour % 24) + 24) % 24 : 8;
  const wholeHour = Math.floor(safeHour);
  // Add a tiny epsilon so binary float error (for example 8.3 -> 17.99999999999983 minutes)
  // does not drop a real minute when flooring. Clamp so rounding never produces :60.
  const minute = Math.min(59, Math.floor((safeHour - wholeHour) * 60 + 1e-9));
  return `${wholeHour.toString().padStart(2, '0')}:${minute.toString().padStart(2, '0')}`;
}

export function formatSeasonCountdown(seconds: number): string {
  const safeSeconds = Number.isFinite(seconds) ? Math.max(0, Math.ceil(seconds)) : 0;
  const mins = Math.floor(safeSeconds / 60);
  const secs = safeSeconds % 60;
  if (mins <= 0) return `${secs}s`;
  return `${mins}m ${secs.toString().padStart(2, '0')}s`;
}

export function getNextSeason(season: Season): Season {
  const idx = SEASON_ORDER.indexOf(season);
  const safeIdx = idx >= 0 ? idx : 0;
  return SEASON_ORDER[(safeIdx + 1) % SEASON_ORDER.length];
}

export function describeSeasonModifiers(season: Season, winterApproaching: boolean): string {
  const config = SEASON_CONFIG[season];
  const farmDeltaPct = Math.round((config.farmFertility - 1) * 100);
  const parts: string[] = [];

  if (farmDeltaPct > 0) {
    parts.push(`Farms +${farmDeltaPct}%`);
  } else if (farmDeltaPct < 0) {
    parts.push(`Farms ${farmDeltaPct}%`);
  }

  if (config.movementCostMult > 1.05) {
    parts.push('Slow march');
  }

  if (winterApproaching) {
    return parts.length > 0 ? `Winter soon · ${parts[0]}` : 'Winter soon';
  }

  if (parts.length === 0) {
    return 'Steady harvest';
  }

  return parts.join(' · ');
}

export function buildSeasonalClockViewModel(snapshot: SeasonalClockSnapshot): SeasonalClockViewModel {
  const safeHour = Number.isFinite(snapshot.hour) ? ((snapshot.hour % 24) + 24) % 24 : 8;
  const daypart = getDaypart(safeHour);
  const formattedTime = formatGameClock(safeHour);
  const dayProgress = safeHour / 24;
  const daylight = daypart !== 'Night';
  const sunPercent = Math.round(clampUnit(snapshot.sunIntensity) * 100);
  const elevationPercent = Math.round(clampUnit(snapshot.sunElevation) * 100);

  const season = normalizeSeason(snapshot.season);
  const nextSeason = getNextSeason(season);
  const seasonLabel = SEASON_CONFIG[season].label;
  const nextSeasonLabel = SEASON_CONFIG[nextSeason].label;

  const safeGameTimeMs = Number.isFinite(snapshot.gameTimeMs) ? Math.max(0, snapshot.gameTimeMs!) : 0;
  const year = Math.floor(safeGameTimeMs / YEAR_DURATION_MS) + 1;

  const safeSeasonTimerMs = Number.isFinite(snapshot.seasonTimerMs) ? Math.max(0, snapshot.seasonTimerMs!) : 0;
  const seasonProgress = clampUnit(safeSeasonTimerMs / SEASON_DURATION_MS);
  const remainingMs = Math.max(0, SEASON_DURATION_MS - Math.min(SEASON_DURATION_MS, safeSeasonTimerMs));
  const remainingSeasonSeconds = Math.ceil(remainingMs / 1000);
  const formattedSeasonRemaining = formatSeasonCountdown(remainingSeasonSeconds);

  const winterApproaching =
    season === Season.AUTUMN && seasonProgress >= WINTER_APPROACHING_PROGRESS_THRESHOLD;
  const seasonCue = describeSeasonModifiers(season, winterApproaching);
  const palette = winterApproaching ? WINTER_WARNING_PALETTE : SEASON_PALETTES[season];

  const ariaLabel = `Year ${year}, ${seasonLabel}, ${formattedTime}, ${daypart}`;
  const seasonProgressValueText = `${seasonLabel} ${Math.round(seasonProgress * 100)}%, ${nextSeasonLabel} in ${formattedSeasonRemaining}`;
  const tooltipTitle = `${daypart} (${formattedTime}) • Year ${year} ${seasonLabel} (${seasonCue}) • ${nextSeasonLabel} in ${formattedSeasonRemaining} • Solar elevation ${elevationPercent}%`;

  return {
    daypart,
    formattedTime,
    dayProgress,
    daylight,
    sunPercent,
    elevationPercent,
    season,
    seasonLabel,
    nextSeason,
    nextSeasonLabel,
    year,
    seasonProgress,
    remainingSeasonSeconds,
    formattedSeasonRemaining,
    seasonProgressValueText,
    winterApproaching,
    seasonCue,
    palette,
    ariaLabel,
    tooltipTitle,
  };
}
