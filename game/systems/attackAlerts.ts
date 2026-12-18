/**
 * Player-facing "under attack" alert policy.
 *
 * An RTS player cannot watch every corner of the map, so damage to their
 * assets off-screen must surface as a located alert (notification + sound +
 * minimap ping + jump-to-alert hotkey). The hard part is restraint: a single
 * skirmish produces dozens of hits per second, and the player should hear
 * about each engagement once, not once per arrow.
 *
 * Rules (all positions are cartesian world coordinates):
 * - Hits the player can currently see never alert; they mark that asset-kind
 *   zone as acknowledged so panning away from a fight you were watching stays
 *   quiet without silencing a new raid on nearby buildings or villagers.
 * - A zone (radius around a previous alert/acknowledgement of the same kind)
 *   re-alerts only after `zoneCooldownMs` since it last alerted or was seen.
 * - Separate zones still respect `globalGapMs` so a multi-front attack does
 *   not stack a burst of identical notifications.
 *
 * Kept free of Phaser so the policy is deterministic and testable; the
 * FeedbackSystem owns presentation.
 */

export type AttackAlertKind = 'building' | 'villager' | 'army' | 'convoy';

export interface AttackReport {
  kind: AttackAlertKind;
  x: number;
  y: number;
  /** Display name of the damaged asset (building name or unit name). */
  label: string;
  /** True when the hit happened inside the player's current camera view. */
  visibleToPlayer: boolean;
}

export interface AttackAlert {
  id: number;
  kind: AttackAlertKind;
  x: number;
  y: number;
  label: string;
  raisedAt: number;
}

export interface AttackAlertOptions {
  zoneCooldownMs: number;
  zoneRadius: number;
  globalGapMs: number;
  pingDurationMs: number;
}

export const DEFAULT_ATTACK_ALERT_OPTIONS: AttackAlertOptions = {
  zoneCooldownMs: 15_000,
  zoneRadius: 420,
  globalGapMs: 4_000,
  pingDurationMs: 8_000,
};

interface Zone {
  kind: AttackAlertKind;
  x: number;
  y: number;
  lastTouched: number;
}

const MAX_ZONES = 16;
const MAX_HISTORY = 8;
const NO_PINGS: readonly AttackAlert[] = Object.freeze([]);

function sanitizeNonNegative(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return fallback;
  return value;
}

export class AttackAlertLog {
  private readonly options: AttackAlertOptions;
  private zones: Zone[] = [];
  private history: AttackAlert[] = [];
  private lastAlertAt = Number.NEGATIVE_INFINITY;
  private nextId = 1;

  constructor(options: Partial<AttackAlertOptions> = {}) {
    this.options = {
      zoneCooldownMs: sanitizeNonNegative(options.zoneCooldownMs, DEFAULT_ATTACK_ALERT_OPTIONS.zoneCooldownMs),
      zoneRadius: sanitizeNonNegative(options.zoneRadius, DEFAULT_ATTACK_ALERT_OPTIONS.zoneRadius),
      globalGapMs: sanitizeNonNegative(options.globalGapMs, DEFAULT_ATTACK_ALERT_OPTIONS.globalGapMs),
      pingDurationMs: sanitizeNonNegative(options.pingDurationMs, DEFAULT_ATTACK_ALERT_OPTIONS.pingDurationMs),
    };
  }

  /** Returns the alert raised for this hit, or null when the policy suppresses it. */
  report(report: AttackReport, now: number): AttackAlert | null {
    if (!Number.isFinite(now) || !Number.isFinite(report.x) || !Number.isFinite(report.y)) {
      return null;
    }

    const zone = this.findZone(report.x, report.y, report.kind);
    const zoneQuiet = zone !== null && now - zone.lastTouched < this.options.zoneCooldownMs;

    if (report.visibleToPlayer) {
      this.touchZone(zone, report.kind, report.x, report.y, now);
      return null;
    }
    if (zoneQuiet) return null;
    if (now - this.lastAlertAt < this.options.globalGapMs) return null;

    this.touchZone(zone, report.kind, report.x, report.y, now);
    this.lastAlertAt = now;
    const alert: AttackAlert = {
      id: this.nextId++,
      kind: report.kind,
      x: report.x,
      y: report.y,
      label: report.label,
      raisedAt: now,
    };
    this.history.push(alert);
    if (this.history.length > MAX_HISTORY) this.history.shift();
    return alert;
  }

  /** Most recent alert, used by the jump-to-alert hotkey. */
  latest(): AttackAlert | null {
    return this.history.length > 0 ? this.history[this.history.length - 1] : null;
  }

  /** Alerts still young enough to draw a minimap ping. */
  activePings(now: number): readonly AttackAlert[] {
    if (!Number.isFinite(now)) return NO_PINGS;
    // Polled every frame by the minimap; history is in raise order, so an
    // expired newest alert means nothing is active and we skip the allocation.
    const newest = this.latest();
    if (!newest || now - newest.raisedAt >= this.options.pingDurationMs) return NO_PINGS;
    return this.activePingsInto(now, []);
  }

  /**
   * Zero-allocation variant of `activePings(now)` that writes active alerts
   * into a caller-supplied scratch array.
   */
  activePingsInto(now: number, out: AttackAlert[]): AttackAlert[] {
    out.length = 0;
    if (!Number.isFinite(now)) return out;
    const newest = this.latest();
    if (!newest || now - newest.raisedAt >= this.options.pingDurationMs) return out;
    const duration = this.options.pingDurationMs;
    const history = this.history;
    for (let i = 0; i < history.length; i++) {
      const alert = history[i];
      const age = now - alert.raisedAt;
      if (age >= 0 && age < duration) {
        out.push(alert);
      }
    }
    return out;
  }

  get pingDurationMs(): number {
    return this.options.pingDurationMs;
  }

  clear(): void {
    this.zones = [];
    this.history = [];
    this.lastAlertAt = Number.NEGATIVE_INFINITY;
  }

  private findZone(x: number, y: number, kind: AttackAlertKind): Zone | null {
    const r2 = this.options.zoneRadius * this.options.zoneRadius;
    let best: Zone | null = null;
    let bestD2 = Infinity;
    for (const zone of this.zones) {
      if (zone.kind !== kind) continue;
      const dx = zone.x - x;
      const dy = zone.y - y;
      const d2 = dx * dx + dy * dy;
      if (d2 <= r2 && d2 < bestD2) {
        best = zone;
        bestD2 = d2;
      }
    }
    return best;
  }

  private touchZone(zone: Zone | null, kind: AttackAlertKind, x: number, y: number, now: number): void {
    if (zone) {
      zone.lastTouched = now;
      return;
    }
    this.zones.push({ kind, x, y, lastTouched: now });
    if (this.zones.length > MAX_ZONES) {
      // Forget the stalest zone; it can only suppress alerts it no longer should.
      let stalest = 0;
      for (let i = 1; i < this.zones.length; i++) {
        if (this.zones[i].lastTouched < this.zones[stalest].lastTouched) stalest = i;
      }
      this.zones.splice(stalest, 1);
    }
  }
}

export function attackAlertMessage(
  alert: Pick<AttackAlert, 'kind' | 'label'>,
  districtName?: string | null,
): string {
  const trimmedDistrict = districtName?.trim();
  const location = trimmedDistrict ? ` in ${trimmedDistrict}` : '';
  const trimmedLabel = alert.label.trim();
  const subject = alert.kind === 'building'
    ? `${trimmedLabel || 'A building'} is under attack${location}!`
    : alert.kind === 'villager'
      ? `Villagers are under attack${location}!`
      : alert.kind === 'convoy'
        ? `${trimmedLabel ? `Supply convoy (${trimmedLabel})` : 'Supply convoy'} is under attack${location}!`
        : `Your army is under attack${location}!`;
  return `⚔️ ${subject} Press Backspace to view.`;
}
