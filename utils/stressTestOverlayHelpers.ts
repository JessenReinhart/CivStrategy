import type { CityStressTelemetrySnapshot } from '../game/runtime/CityStressScenarioModel';

export const FLOW_FIELD_SELECTION_THRESHOLD = 12;

export type FpsBadgeTone = 'good' | 'warn' | 'low';

/**
 * Normalizes a Phaser loop FPS sample into a non-negative integer,
 * guarding against `undefined`, `NaN`, `Infinity`, or negative values
 * during scene bootstrap or teardown.
 */
export function normalizeStressOverlayFps(rawFps: unknown): number {
  if (typeof rawFps !== 'number' || !Number.isFinite(rawFps) || rawFps <= 0) {
    return 0;
  }
  return Math.round(rawFps);
}

/**
 * Extracts a sanitized non-negative integer selection count from Phaser's
 * `selection-changed` event payload (either a raw number or `{ count }`).
 */
export function extractSelectedUnitCount(payload: unknown): number {
  const raw =
    typeof payload === 'number'
      ? payload
      : payload && typeof payload === 'object' && 'count' in payload
        ? (payload as { count?: unknown }).count
        : 0;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return 0;
  }
  return Math.floor(raw);
}

/**
 * Value-equality check for Living City / City Siege stress telemetry snapshots
 * so unchanged 500 ms polls do not trigger unnecessary React re-renders.
 */
export function areCityStressTelemetryEqual(
  prev: CityStressTelemetrySnapshot | null,
  next: CityStressTelemetrySnapshot | null,
): boolean {
  if (prev === next) return true;
  if (!prev || !next) return false;

  return (
    prev.density === next.density &&
    prev.enableEnemies === next.enableEnemies &&
    prev.buildings === next.buildings &&
    prev.population === next.population &&
    prev.maxPopulation === next.maxPopulation &&
    prev.ambientCitizens === next.ambientCitizens &&
    prev.panickingCivilians === next.panickingCivilians &&
    prev.shelteredCivilians === next.shelteredCivilians &&
    prev.props === next.props &&
    prev.activeCarts === next.activeCarts &&
    prev.districts === next.districts &&
    prev.combatUnits === next.combatUnits &&
    prev.roadCells === next.roadCells
  );
}

/**
 * Resolves the semantic FPS gauge color tier used by `StressTestOverlay`.
 */
export function resolveFpsBadgeTone(fps: number): FpsBadgeTone {
  if (fps >= 55) return 'good';
  if (fps >= 30) return 'warn';
  return 'low';
}
