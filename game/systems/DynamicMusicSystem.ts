import Phaser from 'phaser';

import { GameResult, Season, UnitState, type GameUnit } from '../../types';
import type { MainScene } from '../MainScene';
import {
  currentAudioSettings,
  effectiveMasterVolume,
  subscribeAudioSettings,
} from './audioSettings';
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
  type MusicMode,
  type UrbanMusicSignals,
} from './MusicStateController';

const IDLE_MUSIC_PATH = '/assets/audio/music/hearth-of-ashen-oak.mp3';
const BATTLE_MUSIC_PATH = '/assets/audio/music/ravenbanner-march.mp3';
const MUSIC_POLL_INTERVAL_MS = 250;
const IDLE_VOLUME = 0.34;
const BATTLE_VOLUME = 0.4;
const LIVE_VOLUME_SLEW_STEP = 0.015;
const MATCH_END_FADE_MS = 900;

const SCENE_SHUTDOWN_EVENT = Phaser.Scenes?.Events?.SHUTDOWN ?? 'shutdown';
const SCENE_PAUSE_EVENT = Phaser.Scenes?.Events?.PAUSE ?? 'pause';
const SCENE_SLEEP_EVENT = Phaser.Scenes?.Events?.SLEEP ?? 'sleep';
const SCENE_RESUME_EVENT = Phaser.Scenes?.Events?.RESUME ?? 'resume';
const SCENE_WAKE_EVENT = Phaser.Scenes?.Events?.WAKE ?? 'wake';

function clampAudioVolume(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

type MusicTarget = Phaser.GameObjects.GameObject & {
  active: boolean;
};

type MutableUrbanMusicSignals = {
  -readonly [K in keyof UrbanMusicSignals]: UrbanMusicSignals[K];
};

type SettlementStatusLike = { owner?: number; status?: string };

type LivingCityMusicScene = MainScene & {
  emergentDistrictSystem?: {
    getDistricts?: () => ReadonlyArray<{ owner?: number; status?: string }>;
    getRealmOverview?: () => { settlements?: ReadonlyArray<SettlementStatusLike> } | null | undefined;
    getSettlements?: () => ReadonlyArray<SettlementStatusLike>;
  };
  ambientPopulationSystem?: {
    getPanicStats?: (owner?: number) => { panickingCount?: number };
  };
  logisticsCartSystem?: {
    getStats?: () => { disruptedRoutes?: number };
  };
  dayNightSystem?: {
    getState?: () => { sunIntensity?: number };
  };
  villagerSystem?: {
    isTownBellActive?: (owner?: number) => boolean;
  };
  buildings?: {
    getChildren?: () => ReadonlyArray<{
      active?: boolean;
      getData?: (key: string) => unknown;
    }>;
  };
  gameResult?: string;
  gameState?: {
    getSnapshot?: () => { currentSeason?: Season; gameResult?: string };
  };
};

/**
 * Returns true only while an opposed unit has reached its ATTACKING state.
 * CHASING alone does not count, so merely spotting or pursuing an enemy does
 * not interrupt the normal soundtrack.
 */
export function hasActiveBattle(units: readonly GameUnit[]): boolean {
  if (!units || units.length === 0) return false;
  for (const unit of units) {
    if (!unit || !unit.active || unit.state !== UnitState.ATTACKING) continue;

    const target = unit.target as MusicTarget | null;
    if (!target?.active) continue;
    if (typeof unit.getData !== 'function' || typeof target.getData !== 'function') continue;

    const owner = unit.getData('owner');
    const targetOwner = target.getData('owner');
    if (isPlayerEnemyEngagement(owner, targetOwner)) return true;
  }

  return false;
}

/**
 * Streams the two long-form music tracks through HTMLAudioElement and applies
 * a short crossfade when real unit combat or an urban settlement raid starts or settles.
 */
export class DynamicMusicSystem {
  private readonly controller = new MusicStateController();
  private readonly idleTrack: HTMLAudioElement | null;
  private readonly battleTrack: HTMLAudioElement | null;
  private readonly urbanSignalsScratch: MutableUrbanMusicSignals = {
    underAttackDistrictCount: 0,
    thrivingDistrictCount: 0,
    damagedDistrictCount: 0,
    activeSettlementCount: undefined,
    underAttackSettlementCount: 0,
    raidedSettlementCount: 0,
    townBellActive: false,
    repairingBuildingCount: 0,
    season: undefined,
    panickingCitizenCount: 0,
    disruptedSupplyRoutes: 0,
    sunIntensity: undefined,
  };
  private currentMode: MusicMode | null = null;
  private pollEvent: Phaser.Time.TimerEvent | null = null;
  private fadeTween: Phaser.Tweens.Tween | null = null;
  private destroyed = false;
  /** True after a won/lost result: the soundtrack fades out once and stays out. */
  private matchEnded = false;
  /** Master audio level (0-1) shared with the other sound engines. */
  private masterVolume = effectiveMasterVolume(currentAudioSettings());
  /** Idle track level for current diurnal/prosperity atmosphere, before master scale. */
  private idleBaseVolume = IDLE_VOLUME;
  /** Battle track level for the current engagement, before the master scale. */
  private battleBaseVolume = BATTLE_VOLUME;
  private unsubscribeAudioSettings: (() => void) | null = null;

  private readonly unlockAudio = (): void => {
    if (this.destroyed || this.matchEnded) return;
    const activeTrack = this.currentMode === 'battle' ? this.battleTrack : this.idleTrack;
    if (!activeTrack) return;

    try {
      const result = activeTrack.play();
      if (result) {
        void result.then(() => {
          if (!this.destroyed) this.removeUnlockListeners();
        }).catch(() => undefined);
      }
    } catch {
      // Browser autoplay or playback errors are retried on the next gesture.
    }
  };

  constructor(private readonly scene: MainScene) {
    // Keep performance benchmarks deterministic and avoid browser audio in
    // headless environments.
    if (scene.stressTestConfig || typeof Audio === 'undefined') {
      this.idleTrack = null;
      this.battleTrack = null;
      return;
    }

    this.idleTrack = this.createTrack(IDLE_MUSIC_PATH);
    this.battleTrack = this.createTrack(BATTLE_MUSIC_PATH);

    this.installUnlockListeners();
    // Music follows the device's master audio setting without owning the control.
    this.unsubscribeAudioSettings = subscribeAudioSettings((settings) => {
      this.masterVolume = effectiveMasterVolume(settings);
      this.applyMasterVolume();
    });
    this.switchMode('idle', true);
    this.pollEvent = scene.time.addEvent({
      delay: MUSIC_POLL_INTERVAL_MS,
      loop: true,
      callback: this.updateMusicState,
      callbackScope: this,
    });

    scene.events.once(SCENE_SHUTDOWN_EVENT, this.destroy, this);
    scene.events.on(SCENE_PAUSE_EVENT, this.pause, this);
    scene.events.on(SCENE_SLEEP_EVENT, this.pause, this);
    scene.events.on(SCENE_RESUME_EVENT, this.resume, this);
    scene.events.on(SCENE_WAKE_EVENT, this.resume, this);
  }

  private createTrack(src: string): HTMLAudioElement {
    const track = new Audio(src);
    track.loop = true;
    track.preload = 'auto';
    track.volume = 0;
    return track;
  }

  private applyPlaybackRate(
    track: HTMLAudioElement,
    mode: MusicMode,
    season: Season | undefined,
    threatLevel: CombatThreatLevel,
  ): void {
    const rate = resolveSeasonalPlaybackRate(mode, season, threatLevel);
    if (!Number.isFinite(rate) || rate <= 0) return;
    if (typeof track.playbackRate === 'number' && Math.abs(track.playbackRate - rate) > 0.001) {
      track.playbackRate = rate;
    }
  }

  private sampleUrbanSignals(): UrbanMusicSignals {
    const livingScene = this.scene as LivingCityMusicScene;
    let underAttackDistrictCount = 0;
    let thrivingDistrictCount = 0;
    let damagedDistrictCount = 0;

    const districts = livingScene.emergentDistrictSystem?.getDistricts?.();
    if (districts) {
      for (let i = 0; i < districts.length; i++) {
        const d = districts[i];
        if (!d) continue;
        // Player-scoped EmergentDistrict objects omit `owner`; only skip explicit non-player owners.
        if (d.owner !== undefined && d.owner !== 0) continue;
        if (d.status === 'under_attack') underAttackDistrictCount++;
        else if (d.status === 'thriving') thrivingDistrictCount++;
        else if (d.status === 'damaged') damagedDistrictCount++;
      }
    }

    let playerSettlementCount = 0;
    let underAttackSettlementCount = 0;
    let raidedSettlementCount = 0;
    const settlements =
      livingScene.emergentDistrictSystem?.getRealmOverview?.()?.settlements
      ?? livingScene.emergentDistrictSystem?.getSettlements?.();
    if (settlements) {
      for (let i = 0; i < settlements.length; i++) {
        const s = settlements[i];
        if (!s) continue;
        if (s.owner !== undefined && s.owner !== 0) continue;
        playerSettlementCount++;
        if (s.status === 'under_attack') underAttackSettlementCount++;
        else if (s.status === 'raided') raidedSettlementCount++;
      }
    }

    let repairingBuildingCount = 0;
    const buildings = livingScene.buildings?.getChildren?.();
    if (buildings) {
      for (let i = 0; i < buildings.length; i++) {
        const b = buildings[i];
        if (!b || b.active === false) continue;
        const owner = b.getData?.('owner');
        if (owner !== undefined && owner !== 0) continue;
        if (b.getData?.('constructionComplete') === false) continue;
        if (b.getData?.('repairing') !== true) continue;
        const hp = b.getData?.('hp');
        const maxHp = b.getData?.('maxHp');
        if (
          typeof hp === 'number'
          && typeof maxHp === 'number'
          && (!Number.isFinite(hp) || !Number.isFinite(maxHp) || hp <= 0 || hp >= maxHp)
        ) {
          continue;
        }
        repairingBuildingCount++;
      }
    }

    const signals = this.urbanSignalsScratch;
    signals.underAttackDistrictCount = underAttackDistrictCount;
    signals.thrivingDistrictCount = thrivingDistrictCount;
    signals.damagedDistrictCount = damagedDistrictCount;
    signals.activeSettlementCount = playerSettlementCount > 0 ? playerSettlementCount : undefined;
    signals.underAttackSettlementCount = underAttackSettlementCount;
    signals.raidedSettlementCount = raidedSettlementCount;
    signals.townBellActive = livingScene.villagerSystem?.isTownBellActive?.(0) === true;
    signals.repairingBuildingCount = repairingBuildingCount;
    signals.season = livingScene.gameState?.getSnapshot?.()?.currentSeason ?? livingScene.currentSeason;
    signals.panickingCitizenCount = livingScene.ambientPopulationSystem?.getPanicStats?.(0)?.panickingCount ?? 0;
    signals.disruptedSupplyRoutes = livingScene.logisticsCartSystem?.getStats?.()?.disruptedRoutes ?? 0;
    signals.sunIntensity = livingScene.dayNightSystem?.getState?.()?.sunIntensity;
    return signals;
  }

  private countEngagedUnits(units: readonly GameUnit[]): number {
    if (!units || units.length === 0) return 0;
    let engagedCount = 0;
    for (let i = 0; i < units.length; i++) {
      const unit = units[i];
      if (unit && unit.active && unit.state === UnitState.ATTACKING) engagedCount++;
    }
    return engagedCount;
  }

  private readonly updateMusicState = (): void => {
    if (this.destroyed || this.matchEnded) return;
    if (this.isMatchOver()) {
      this.finishMatch();
      return;
    }

    const units = (this.scene.units?.getChildren?.() ?? []) as unknown as GameUnit[];
    const urbanSignals = this.sampleUrbanSignals();
    const combatOrRaidActive = hasActiveBattle(units) || hasUrbanSiegeAlert(urbanSignals);
    const desiredMode = this.controller.resolve(
      this.scene.time?.now ?? 0,
      combatOrRaidActive,
    );

    if (desiredMode !== this.currentMode) {
      this.switchMode(desiredMode, false, urbanSignals, units);
      return;
    }

    // Gently adapt active track headroom & seasonal tempo to atmosphere, thriving cities,
    // or escalating battles without colliding with an in-flight crossfade tween.
    if (!this.fadeTween && this.idleTrack && this.battleTrack) {
      if (this.currentMode === 'idle') {
        const targetIdle = resolveIdleTrackVolume(IDLE_VOLUME, urbanSignals);
        const delta = targetIdle - this.idleBaseVolume;
        if (Math.abs(delta) > 0.0005) {
          this.idleBaseVolume += Math.sign(delta) * Math.min(Math.abs(delta), LIVE_VOLUME_SLEW_STEP);
          this.idleTrack.volume = clampAudioVolume(this.idleBaseVolume * this.masterVolume);
        }
        this.applyPlaybackRate(this.idleTrack, 'idle', urbanSignals.season, 'calm');
      } else if (this.currentMode === 'battle') {
        const engagedCount = this.countEngagedUnits(units);
        const engaged = engagedCount + resolveUrbanBattleWeight(urbanSignals);
        const threatLevel = resolveCombatThreatLevel(engagedCount, 0, urbanSignals);
        const targetBattle = resolveBattleTrackVolume(BATTLE_VOLUME, Math.max(1, engaged));
        const delta = targetBattle - this.battleBaseVolume;
        if (Math.abs(delta) > 0.0005) {
          this.battleBaseVolume += Math.sign(delta) * Math.min(Math.abs(delta), LIVE_VOLUME_SLEW_STEP);
          this.battleTrack.volume = clampAudioVolume(this.battleBaseVolume * this.masterVolume);
        }
        this.applyPlaybackRate(this.battleTrack, 'battle', urbanSignals.season, threatLevel);
      }
    }
  };

  private switchMode(
    mode: MusicMode,
    immediate = false,
    urbanSignals?: UrbanMusicSignals,
    units?: GameUnit[],
  ): void {
    if (this.destroyed || this.matchEnded || !this.idleTrack || !this.battleTrack || this.currentMode === mode) return;

    const resolvedSignals = urbanSignals ?? this.sampleUrbanSignals();
    const resolvedUnits = units ?? ((this.scene.units?.getChildren?.() ?? []) as unknown as GameUnit[]);
    const previous = this.currentMode === 'battle' ? this.battleTrack : this.idleTrack;
    const next = mode === 'battle' ? this.battleTrack : this.idleTrack;
    const engagedCount = mode === 'battle' ? this.countEngagedUnits(resolvedUnits) : 0;
    const threatLevel = resolveCombatThreatLevel(engagedCount, 0, mode === 'battle' ? resolvedSignals : undefined);
    const crossfadeDurationMs = resolveAdaptiveCrossfadeMs(mode, threatLevel);
    const effectiveBattleWeight = engagedCount + resolveUrbanBattleWeight(resolvedSignals);
    const baseVolume = mode === 'battle'
      ? resolveBattleTrackVolume(BATTLE_VOLUME, Math.max(1, effectiveBattleWeight))
      : resolveIdleTrackVolume(IDLE_VOLUME, resolvedSignals);
    if (mode === 'battle') this.battleBaseVolume = baseVolume;
    else this.idleBaseVolume = baseVolume;
    const nextVolume = clampAudioVolume(baseVolume * this.masterVolume);
    this.applyPlaybackRate(next, mode, resolvedSignals.season, threatLevel);

    if (mode === 'battle') {
      try {
        next.currentTime = 0;
      } catch {
        // Metadata may not be available yet. Playback still starts normally.
      }
    }

    this.tryPlay(next);
    this.fadeTween?.stop();
    this.fadeTween = null;
    this.currentMode = mode;

    if (immediate) {
      this.idleTrack.volume = mode === 'idle' ? nextVolume : 0;
      this.battleTrack.volume = mode === 'battle' ? nextVolume : 0;
      if (previous !== next) previous.pause();
      return;
    }

    const previousStart = clampAudioVolume(previous.volume);
    const nextStart = clampAudioVolume(next.volume);
    this.fadeTween = this.scene.tweens.addCounter({
      from: 0,
      to: 1,
      duration: crossfadeDurationMs,
      ease: 'Sine.easeInOut',
      onUpdate: (tween) => {
        if (this.destroyed) return;
        const progress = tween.getValue() ?? 0;
        previous.volume = clampAudioVolume(Phaser.Math.Linear(previousStart, 0, progress));
        next.volume = clampAudioVolume(Phaser.Math.Linear(nextStart, nextVolume, progress));
      },
      onComplete: () => {
        if (this.destroyed) return;
        previous.volume = 0;
        previous.pause();
        next.volume = nextVolume;
        this.fadeTween = null;
      },
    });
  }

  /**
   * Re-apply the master level without restarting the mode. Any in-flight
   * crossfade is dropped first: `HTMLAudioElement` has no gain node, so the
   * tween and this method would otherwise both write `volume`.
   */
  private applyMasterVolume(): void {
    if (this.destroyed || this.matchEnded || !this.idleTrack || !this.battleTrack || this.currentMode === null) return;
    this.fadeTween?.stop();
    this.fadeTween = null;
    if (this.currentMode === 'idle') {
      this.idleTrack.volume = clampAudioVolume(this.idleBaseVolume * this.masterVolume);
      this.battleTrack.volume = 0;
      this.battleTrack.pause();
    } else {
      this.battleTrack.volume = clampAudioVolume(this.battleBaseVolume * this.masterVolume);
      this.idleTrack.volume = 0;
      this.idleTrack.pause();
    }
  }

  private tryPlay(track: HTMLAudioElement): void {
    try {
      const result = track.play();
      if (result) void result.catch(() => undefined);
    } catch {
      // Browser autoplay policies are handled by the unlock listeners.
    }
  }

  private installUnlockListeners(): void {
    this.scene.game?.canvas?.addEventListener?.('pointerdown', this.unlockAudio);
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.unlockAudio);
    }
  }

  private removeUnlockListeners(): void {
    this.scene.game?.canvas?.removeEventListener?.('pointerdown', this.unlockAudio);
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.unlockAudio);
    }
  }

  private pause(): void {
    if (this.destroyed) return;
    this.idleTrack?.pause();
    this.battleTrack?.pause();
  }

  private resume(): void {
    if (this.destroyed || this.matchEnded) return;
    const activeTrack = this.currentMode === 'battle' ? this.battleTrack : this.idleTrack;
    if (activeTrack) this.tryPlay(activeTrack);
  }

  /** The result screen ends the soundtrack: no music continues behind the report. */
  private isMatchOver(): boolean {
    const livingScene = this.scene as LivingCityMusicScene;
    const result = livingScene.gameState?.getSnapshot?.()?.gameResult ?? livingScene.gameResult;
    return result === GameResult.WON || result === GameResult.LOST;
  }

  /** Fades both tracks to silence once, then stops the poll and gesture unlocks. */
  private finishMatch(): void {
    if (this.matchEnded) return;
    this.matchEnded = true;
    this.pollEvent?.remove(false);
    this.pollEvent = null;
    this.fadeTween?.stop();
    this.fadeTween = null;

    const idleTrack = this.idleTrack;
    const battleTrack = this.battleTrack;
    if (!idleTrack && !battleTrack) return;
    const idleStart = clampAudioVolume(idleTrack?.volume ?? 0);
    const battleStart = clampAudioVolume(battleTrack?.volume ?? 0);
    const complete = (): void => {
      if (this.destroyed) return;
      if (idleTrack) {
        idleTrack.volume = 0;
        idleTrack.pause();
      }
      if (battleTrack) {
        battleTrack.volume = 0;
        battleTrack.pause();
      }
      this.fadeTween = null;
    };
    if (!this.scene.tweens?.addCounter) {
      complete();
      return;
    }
    this.fadeTween = this.scene.tweens.addCounter({
      from: 0,
      to: 1,
      duration: MATCH_END_FADE_MS,
      ease: 'Sine.easeOut',
      onUpdate: (tween) => {
        if (this.destroyed) return;
        const progress = clampAudioVolume(tween.getValue() ?? 0);
        if (idleTrack) idleTrack.volume = clampAudioVolume(idleStart * (1 - progress));
        if (battleTrack) battleTrack.volume = clampAudioVolume(battleStart * (1 - progress));
      },
      onComplete: complete,
    });
  }

  private destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;

    this.pollEvent?.remove(false);
    this.pollEvent = null;
    this.fadeTween?.stop();
    this.fadeTween = null;
    this.removeUnlockListeners();
    this.unsubscribeAudioSettings?.();
    this.unsubscribeAudioSettings = null;

    this.scene.events?.off?.(SCENE_SHUTDOWN_EVENT, this.destroy, this);
    this.scene.events?.off?.(SCENE_PAUSE_EVENT, this.pause, this);
    this.scene.events?.off?.(SCENE_SLEEP_EVENT, this.pause, this);
    this.scene.events?.off?.(SCENE_RESUME_EVENT, this.resume, this);
    this.scene.events?.off?.(SCENE_WAKE_EVENT, this.resume, this);

    for (const track of [this.idleTrack, this.battleTrack]) {
      if (!track) continue;
      track.pause();
      track.removeAttribute('src');
      track.load();
    }
  }
}
