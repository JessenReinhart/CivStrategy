import { Season } from '../../types';

export type MusicMode = 'idle' | 'battle';

export interface UrbanMusicSignals {
  readonly underAttackDistrictCount?: number;
  readonly panickingCitizenCount?: number;
  readonly disruptedSupplyRoutes?: number;
  readonly thrivingDistrictCount?: number;
  readonly damagedDistrictCount?: number;
  readonly activeSettlementCount?: number;
  readonly underAttackSettlementCount?: number;
  readonly raidedSettlementCount?: number;
  readonly townBellActive?: boolean;
  readonly repairingBuildingCount?: number;
  readonly season?: Season;
  readonly sunIntensity?: number;
}

export function isPlayerEnemyEngagement(attackerOwner: unknown, targetOwner: unknown): boolean {
  return (attackerOwner === 0 && targetOwner === 1)
    || (attackerOwner === 1 && targetOwner === 0);
}

/**
 * Returns true when Living City telemetry indicates an active raid, Town Bell
 * shelter alarm, attacked satellite settlement, or panic inside player
 * settlements, even before friendly military units reach melee.
 */
export function hasUrbanSiegeAlert(signals: UrbanMusicSignals | undefined): boolean {
  if (!signals) return false;
  return (signals.underAttackDistrictCount ?? 0) > 0
    || (signals.underAttackSettlementCount ?? 0) > 0
    || (signals.panickingCitizenCount ?? 0) >= 2
    || signals.townBellActive === true;
}

/**
 * Translates settlement raid pressure (attacked districts, attacked/raided
 * satellite settlements, active Town Bell alarm, fleeing civilians, disrupted
 * supply lines) into equivalent engagement weight for battle track headroom
 * and threat escalation.
 */
export function resolveUrbanBattleWeight(signals: UrbanMusicSignals | undefined): number {
  if (!signals) return 0;
  const districtWeight = Math.max(0, signals.underAttackDistrictCount ?? 0) * 4;
  const settlementAttackWeight = Math.max(0, signals.underAttackSettlementCount ?? 0) * 4;
  const raidedSettlementWeight = Math.min(4, Math.max(0, signals.raidedSettlementCount ?? 0) * 2);
  const townBellWeight = signals.townBellActive === true ? 4 : 0;
  const panicWeight = Math.min(4, Math.floor(Math.max(0, signals.panickingCitizenCount ?? 0) / 2));
  const supplyWeight = Math.min(2, Math.max(0, signals.disruptedSupplyRoutes ?? 0));
  return districtWeight
    + settlementAttackWeight
    + raidedSettlementWeight
    + townBellWeight
    + panicWeight
    + supplyWeight;
}

/**
 * Keeps battle music active briefly after the last observed attack so short
 * target swaps and formation movement do not cause rapid soundtrack flicker.
 */
export class MusicStateController {
  private battleHoldUntilMs = 0;

  constructor(private readonly battleReleaseDelayMs = 8_000) {}

  resolve(nowMs: number, combatActive: boolean): MusicMode {
    if (combatActive) {
      this.battleHoldUntilMs = Math.max(
        this.battleHoldUntilMs,
        nowMs + this.battleReleaseDelayMs,
      );
      return 'battle';
    }

    return nowMs < this.battleHoldUntilMs ? 'battle' : 'idle';
  }

  reset(): void {
    this.battleHoldUntilMs = 0;
  }
}

/**
 * Computes a subtly scaled battle soundtrack target volume based on how many
 * units are actively engaged in player-enemy combat, so small skirmishes and
 * full-scale army clashes have distinct dynamic headroom.
 */
export function resolveBattleTrackVolume(baseVolume: number, engagedUnitCount: number): number {
  const clampedCount = Math.max(0, engagedUnitCount);
  const intensity = Math.min(1, clampedCount / 8);
  return Math.min(1, Math.max(0, baseVolume * (0.92 + intensity * 0.16)));
}

/**
 * Modulates peacetime soundtrack headroom for diurnal atmosphere, seasonal mood,
 * damaged/raided settlement recovery (with active reconstruction lift), thriving
 * prosperity, and multi-settlement realm scale. Preserves exact `baseVolume` when
 * Living City signals are absent so baseline tests and headless fixtures remain unchanged.
 */
export function resolveIdleTrackVolume(
  baseVolume: number,
  signals: UrbanMusicSignals | undefined,
): number {
  if (!signals) return Math.min(1, Math.max(0, baseVolume));

  let diurnalFactor = 1.0;
  if (typeof signals.sunIntensity === 'number' && Number.isFinite(signals.sunIntensity)) {
    const sun = Math.max(0, Math.min(1, signals.sunIntensity));
    if (sun < 0.5) {
      const nightFactor = (0.5 - sun) / 0.5;
      diurnalFactor = 1 - nightFactor * 0.16;
    }
  }

  const seasonalFactor = signals.season === Season.WINTER ? 0.92 : 1.0;
  const damagedCount = Math.max(0, signals.damagedDistrictCount ?? 0)
    + Math.max(0, signals.raidedSettlementCount ?? 0);
  const repairingCount = Math.max(0, signals.repairingBuildingCount ?? 0);
  const thrivingCount = Math.max(0, signals.thrivingDistrictCount ?? 0);
  const extraSettlements = Math.max(0, (signals.activeSettlementCount ?? 1) - 1);

  let prosperityFactor: number;
  if (damagedCount > 0) {
    const damagePenalty = Math.min(0.06, damagedCount * 0.03);
    const reconstructionLift = Math.min(damagePenalty * 0.5, repairingCount * 0.015);
    prosperityFactor = 1 - damagePenalty + reconstructionLift;
  } else {
    prosperityFactor = 1 + Math.min(0.08, thrivingCount * 0.04) + Math.min(0.04, extraSettlements * 0.02);
  }

  return Math.min(1, Math.max(0, baseVolume * diurnalFactor * seasonalFactor * prosperityFactor));
}

export type CombatThreatLevel = 'calm' | 'skirmish' | 'pitched-battle';

/**
 * Classifies current battlefield intensity from active melee/ranged engagements,
 * nearby squad clashes, and optional Living City urban siege telemetry so music
 * transitions can scale urgency accordingly.
 */
export function resolveCombatThreatLevel(
  engagedUnitCount: number,
  nearbyClashCount = 0,
  urbanSignals?: UrbanMusicSignals,
): CombatThreatLevel {
  const effectiveEngagement = Math.max(0, engagedUnitCount) + resolveUrbanBattleWeight(urbanSignals);
  if (effectiveEngagement <= 0 && nearbyClashCount <= 0) return 'calm';
  if (effectiveEngagement >= 6 || nearbyClashCount >= 3) return 'pitched-battle';
  return 'skirmish';
}

/**
 * Computes an adaptive soundtrack crossfade duration (ms). Major pitched battles
 * cut in briskly while transitions back to peace decay gently.
 */
export function resolveAdaptiveCrossfadeMs(
  mode: MusicMode,
  threatLevel: CombatThreatLevel,
): number {
  if (mode === 'idle') return 2_400;
  if (threatLevel === 'pitched-battle') return 850;
  return 1_400;
}

/**
 * Returns a subtle clamped playback rate conveying seasonal stillness during
 * peacetime and heightened rhythmic urgency during skirmishes and pitched sieges.
 */
export function resolveSeasonalPlaybackRate(
  mode: MusicMode,
  season?: Season,
  threatLevel: CombatThreatLevel = 'calm',
): number {
  if (mode === 'battle') {
    if (threatLevel === 'pitched-battle') {
      return season === Season.WINTER ? 1.04 : 1.03;
    }
    if (threatLevel === 'skirmish') {
      return 1.015;
    }
    return 1.0;
  }

  if (season === Season.WINTER) return 0.97;
  if (season === Season.AUTUMN) return 0.99;
  return 1.0;
}
