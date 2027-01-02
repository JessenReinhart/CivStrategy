import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scenes: { Events: { SHUTDOWN: 'shutdown', PAUSE: 'pause', SLEEP: 'sleep', RESUME: 'resume', WAKE: 'wake' } },
    Math: { Linear: (a: number, b: number, t: number) => a + (b - a) * t },
  },
}));

import { GameResult, Season, UnitState, type GameUnit } from '../../types';
import { DynamicMusicSystem, hasActiveBattle } from './DynamicMusicSystem';
import { publishAudioSettings } from './audioSettings';

const IDLE_VOLUME = 0.34;
const BATTLE_VOLUME = 0.4;

class FakeTrack {
  loop = false;
  preload = '';
  volume = 0;
  currentTime = 0;
  playbackRate = 1;
  play = vi.fn(() => Promise.resolve());
  pause = vi.fn();
  removeAttribute = vi.fn();
  load = vi.fn();

  constructor(readonly src: string) {}
}

function createScene(overrides: Record<string, unknown> = {}) {
  return {
    stressTestConfig: undefined,
    units: { getChildren: () => [] },
    time: { now: 0, addEvent: vi.fn(() => ({ remove: vi.fn() })) },
    tweens: { addCounter: vi.fn(() => ({ stop: vi.fn() })) },
    game: { canvas: { addEventListener: vi.fn(), removeEventListener: vi.fn() } },
    events: { on: vi.fn(), once: vi.fn(), off: vi.fn() },
    ...overrides,
  };
}

type Internals = {
  idleTrack: FakeTrack;
  battleTrack: FakeTrack;
  currentMode: 'idle' | 'battle' | null;
  fadeTween: unknown;
  sampleUrbanSignals: () => Record<string, unknown>;
  updateMusicState: () => void;
  unlockAudio: () => void;
  pause: () => void;
  resume: () => void;
  switchMode: (mode: 'idle' | 'battle', immediate?: boolean) => void;
  destroy: () => void;
};

function createSystem(tracks: FakeTrack[] = [], sceneOverrides: Record<string, unknown> = {}) {
  vi.stubGlobal('Audio', class {
    constructor(src: string) {
      const track = new FakeTrack(src);
      tracks.push(track);
      return track;
    }
  });
  const scene = createScene(sceneOverrides);
  const system = new DynamicMusicSystem(scene as unknown as ConstructorParameters<typeof DynamicMusicSystem>[0]);
  return { system, internals: system as unknown as Internals, scene };
}

describe('DynamicMusicSystem master audio', () => {
  beforeEach(() => {
    publishAudioSettings({ volume: 1, muted: false });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('plays the shipped idle level at 100% master volume', () => {
    const { internals, scene } = createSystem();
    expect(scene.time.addEvent).toHaveBeenCalled();
    expect(internals.idleTrack.volume).toBeCloseTo(IDLE_VOLUME);
    expect(internals.battleTrack.volume).toBe(0);
  });

  it('follows the master volume and mutes both tracks to silence', () => {
    const { internals } = createSystem();

    publishAudioSettings({ volume: 0.5, muted: false });
    expect(internals.idleTrack.volume).toBeCloseTo(IDLE_VOLUME * 0.5);

    publishAudioSettings({ volume: 0.5, muted: true });
    expect(internals.idleTrack.volume).toBe(0);
    expect(internals.battleTrack.volume).toBe(0);

    publishAudioSettings({ volume: 0.5, muted: false });
    expect(internals.idleTrack.volume).toBeCloseTo(IDLE_VOLUME * 0.5);
  });

  it('keeps the battle level it resolved for the engagement when the master changes', () => {
    const { internals, system } = createSystem();
    // Drive a battle switch the way the per-250ms poll does, then change master.
    const switchMode = (system as unknown as { switchMode: (mode: 'idle' | 'battle', immediate?: boolean) => void }).switchMode.bind(system);
    switchMode('battle', true);
    // No engaged units in this fixture, so the resolved battle level is below BATTLE_VOLUME.
    const battleAtFullMaster = internals.battleTrack.volume;
    expect(battleAtFullMaster).toBeGreaterThan(0);
    expect(battleAtFullMaster).toBeLessThanOrEqual(BATTLE_VOLUME);

    publishAudioSettings({ volume: 0.5, muted: false });
    expect(internals.battleTrack.volume).toBeCloseTo(battleAtFullMaster * 0.5);
    expect(internals.idleTrack.volume).toBe(0);
  });

  it('stops following the setting and detaches all lifecycle listeners after destroy', () => {
    const { internals, scene } = createSystem();
    const initialPlayCalls = internals.idleTrack.play.mock.calls.length;

    internals.destroy();
    const pauseCallsAfterDestroy = internals.idleTrack.pause.mock.calls.length;

    expect(scene.events.off).toHaveBeenCalledWith('shutdown', expect.any(Function), expect.anything());
    expect(scene.events.off).toHaveBeenCalledWith('pause', expect.any(Function), expect.anything());
    expect(scene.events.off).toHaveBeenCalledWith('sleep', expect.any(Function), expect.anything());
    expect(scene.events.off).toHaveBeenCalledWith('resume', expect.any(Function), expect.anything());
    expect(scene.events.off).toHaveBeenCalledWith('wake', expect.any(Function), expect.anything());

    publishAudioSettings({ volume: 0.2, muted: true });
    expect(internals.idleTrack.volume).toBeCloseTo(IDLE_VOLUME);

    internals.unlockAudio();
    internals.pause();
    internals.resume();
    internals.switchMode('battle', true);
    expect(internals.currentMode).toBe('idle');
    expect(internals.idleTrack.play.mock.calls.length).toBe(initialPlayCalls);
    expect(internals.idleTrack.pause.mock.calls.length).toBe(pauseCallsAfterDestroy);
  });
});

describe('DynamicMusicSystem Living City urban soundtrack integration', () => {
  beforeEach(() => {
    publishAudioSettings({ volume: 1, muted: false });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('escalates to battle music with pitched-battle urgency when a player district is under attack', () => {
    const { internals, scene } = createSystem([], {
      emergentDistrictSystem: {
        getDistricts: () => [{ owner: 0, status: 'under_attack' }],
      },
      ambientPopulationSystem: {
        getPanicStats: () => ({ panickingCount: 4 }),
      },
    });

    expect(internals.currentMode).toBe('idle');
    internals.updateMusicState();

    expect(internals.currentMode).toBe('battle');
    expect(scene.tweens.addCounter).toHaveBeenCalledWith(
      expect.objectContaining({ duration: 850 }),
    );
  });

  it('recognizes real ownerless EmergentDistrict objects for siege alerts while ignoring enemy districts', () => {
    const enemyOnly = createSystem([], {
      emergentDistrictSystem: {
        getDistricts: () => [{ owner: 1, status: 'under_attack' }],
      },
    });
    enemyOnly.internals.updateMusicState();
    expect(enemyOnly.internals.currentMode).toBe('idle');

    const playerDistrict = createSystem([], {
      emergentDistrictSystem: {
        getDistricts: () => [{ status: 'under_attack' }],
      },
      currentSeason: Season.WINTER,
    });
    playerDistrict.internals.updateMusicState();
    expect(playerDistrict.internals.currentMode).toBe('battle');
    expect(playerDistrict.internals.battleTrack.playbackRate).toBeGreaterThan(1.0);
  });

  it('smoothly hushes idle volume during deep night and respects master volume', () => {
    let sunIntensity = 0.9;
    const { internals } = createSystem([], {
      dayNightSystem: {
        getState: () => ({ sunIntensity }),
      },
    });

    const dayVolume = internals.idleTrack.volume;
    expect(dayVolume).toBeCloseTo(IDLE_VOLUME);

    sunIntensity = 0.0;
    for (let i = 0; i < 6; i++) {
      internals.updateMusicState();
    }

    const nightVolume = internals.idleTrack.volume;
    expect(nightVolume).toBeLessThan(dayVolume);

    publishAudioSettings({ volume: 0.5, muted: false });
    expect(internals.idleTrack.volume).toBeCloseTo(nightVolume * 0.5);
  });

  it('adapts peacetime headroom and playback tempo when entering Winter', () => {
    let currentSeason = Season.SUMMER;
    const { internals } = createSystem([], {
      gameState: {
        getSnapshot: () => ({ currentSeason }),
      },
      dayNightSystem: {
        getState: () => ({ sunIntensity: 0.9 }),
      },
    });

    const summerVolume = internals.idleTrack.volume;
    expect(internals.idleTrack.playbackRate).toBe(1);

    currentSeason = Season.WINTER;
    for (let i = 0; i < 4; i++) {
      internals.updateMusicState();
    }

    expect(internals.idleTrack.volume).toBeLessThan(summerVolume);
    expect(internals.idleTrack.playbackRate).toBe(0.97);
  });

  it('switches modes cleanly with omitted optional urbanSignals and units without optional-chain default-param codegen bugs', () => {
    const { system, internals } = createSystem([], {
      units: undefined,
    });
    const switchMode = (
      system as unknown as { switchMode: (mode: 'idle' | 'battle', immediate?: boolean) => void }
    ).switchMode.bind(system);

    expect(internals.currentMode).toBe('idle');
    expect(() => switchMode('battle', true)).not.toThrow();
    expect(internals.currentMode).toBe('battle');
    expect(() => switchMode('idle', true)).not.toThrow();
    expect(internals.currentMode).toBe('idle');
  });

  it('escalates to battle music when Town Bell is rung or a player satellite settlement is under attack, while ignoring enemy settlements (#691)', () => {
    const enemySettlement = createSystem([], {
      emergentDistrictSystem: {
        getSettlements: () => [{ owner: 1, status: 'under_attack' }],
      },
    });
    enemySettlement.internals.updateMusicState();
    expect(enemySettlement.internals.currentMode).toBe('idle');

    const townBell = createSystem([], {
      villagerSystem: {
        isTownBellActive: (owner: number) => owner === 0,
      },
    });
    townBell.internals.updateMusicState();
    expect(townBell.internals.currentMode).toBe('battle');
    expect(townBell.scene.tweens.addCounter).toHaveBeenCalledWith(
      expect.objectContaining({ duration: 1_400 }),
    );

    const frontierRaid = createSystem([], {
      emergentDistrictSystem: {
        getSettlements: () => [{ owner: 0, status: 'under_attack' }],
      },
      logisticsCartSystem: {
        getStats: () => ({ disruptedRoutes: 2 }),
      },
    });
    frontierRaid.internals.updateMusicState();
    expect(frontierRaid.internals.currentMode).toBe('battle');
    expect(frontierRaid.scene.tweens.addCounter).toHaveBeenCalledWith(
      expect.objectContaining({ duration: 850 }),
    );
  });

  it('reads live satellite settlements from getRealmOverview().settlements for raid escalation and ignores enemy settlements', () => {
    const enemyRealm = createSystem([], {
      emergentDistrictSystem: {
        getRealmOverview: () => ({
          settlements: [{ owner: 1, status: 'under_attack' }],
        }),
      },
    });
    enemyRealm.internals.updateMusicState();
    expect(enemyRealm.internals.currentMode).toBe('idle');

    const playerRealmRaid = createSystem([], {
      emergentDistrictSystem: {
        getRealmOverview: () => ({
          settlements: [
            { owner: 0, status: 'thriving' },
            { owner: 0, status: 'under_attack' },
            { owner: 1, status: 'under_attack' },
          ],
        }),
      },
      logisticsCartSystem: {
        getStats: () => ({ disruptedRoutes: 2 }),
      },
    });
    playerRealmRaid.internals.updateMusicState();
    expect(playerRealmRaid.internals.currentMode).toBe('battle');
    expect(playerRealmRaid.scene.tweens.addCounter).toHaveBeenCalledWith(
      expect.objectContaining({ duration: 850 }),
    );
  });

  it('reuses a single scratch UrbanMusicSignals object across polls without leaking stale state', () => {
    let settlements: Array<{ owner: number; status: string }> = [
      { owner: 0, status: 'under_attack' },
      { owner: 0, status: 'raided' },
    ];
    const { internals } = createSystem([], {
      emergentDistrictSystem: {
        getRealmOverview: () => ({ settlements }),
      },
    });

    const first = internals.sampleUrbanSignals();
    expect(first.activeSettlementCount).toBe(2);
    expect(first.underAttackSettlementCount).toBe(1);
    expect(first.raidedSettlementCount).toBe(1);

    settlements = [];
    const second = internals.sampleUrbanSignals();
    expect(second).toBe(first);
    expect(second.activeSettlementCount).toBeUndefined();
    expect(second.underAttackSettlementCount).toBe(0);
    expect(second.raidedSettlementCount).toBe(0);
  });

  it('lifts subdued post-raid peacetime volume when player buildings are actively repairing (#691)', () => {
    let repairing = false;
    const { internals } = createSystem([], {
      emergentDistrictSystem: {
        getDistricts: () => [{ owner: 0, status: 'damaged' }],
        getRealmOverview: () => ({
          settlements: [{ owner: 0, status: 'raided' }],
        }),
      },
      buildings: {
        getChildren: () => [
          {
            active: true,
            getData: (k: string) => {
              if (k === 'owner') return 0;
              if (k === 'repairing') return repairing;
              if (k === 'hp') return 40;
              if (k === 'maxHp') return 100;
              return undefined;
            },
          },
          {
            active: true,
            getData: (k: string) => {
              if (k === 'owner') return 0;
              if (k === 'repairing') return repairing;
              if (k === 'hp') return 55;
              if (k === 'maxHp') return 100;
              return undefined;
            },
          },
        ],
      },
      dayNightSystem: {
        getState: () => ({ sunIntensity: 0.9 }),
      },
    });

    for (let i = 0; i < 4; i++) {
      internals.updateMusicState();
    }
    const damagedVolume = internals.idleTrack.volume;
    expect(damagedVolume).toBeLessThan(IDLE_VOLUME);

    repairing = true;
    for (let i = 0; i < 4; i++) {
      internals.updateMusicState();
    }
    const rebuildingVolume = internals.idleTrack.volume;
    expect(rebuildingVolume).toBeGreaterThan(damagedVolume);
    expect(rebuildingVolume).toBeLessThan(IDLE_VOLUME);
  });

  it('clears fadeTween on immediate mode switch so live volume slewing resumes', () => {
    let sunIntensity = 0.9;
    const { internals } = createSystem([], {
      dayNightSystem: {
        getState: () => ({ sunIntensity }),
      },
    });

    // Start a non-immediate crossfade into battle, leaving fadeTween active
    internals.switchMode('battle', false);
    expect(internals.fadeTween).not.toBeNull();

    // Immediately switch back to idle: fadeTween must be cleared so slewing is not permanently blocked
    internals.switchMode('idle', true);
    expect(internals.fadeTween).toBeNull();

    const startVolume = internals.idleTrack.volume;
    sunIntensity = 0.0;
    internals.updateMusicState();
    expect(internals.idleTrack.volume).toBeLessThan(startVolume);
  });

  it('guards against nullish entries, NaN building HP, synchronous play throws, and out-of-range tween volumes', () => {
    expect(hasActiveBattle([
      null as unknown as GameUnit,
      { active: true, state: UnitState.ATTACKING, target: { active: true } } as unknown as GameUnit,
    ])).toBe(false);

    let capturedOnUpdate: ((tween: { getValue: () => number }) => void) | undefined;
    const { internals } = createSystem([], {
      tweens: {
        addCounter: vi.fn((cfg: { onUpdate?: (tween: { getValue: () => number }) => void }) => {
          capturedOnUpdate = cfg.onUpdate;
          return { stop: vi.fn() };
        }),
      },
      emergentDistrictSystem: {
        getDistricts: () => [null as unknown as { owner?: number; status?: string }, { owner: 0, status: 'thriving' }],
        getRealmOverview: () => ({
          settlements: [undefined as unknown as { owner?: number; status?: string }, { owner: 0, status: 'thriving' }],
        }),
      },
      buildings: {
        getChildren: () => [
          {
            active: true,
            getData: (k: string) => {
              if (k === 'owner') return 0;
              if (k === 'repairing') return true;
              if (k === 'hp') return Number.NaN;
              if (k === 'maxHp') return 100;
              return undefined;
            },
          },
        ],
      },
    });

    const signals = internals.sampleUrbanSignals();
    expect(signals.thrivingDistrictCount).toBe(1);
    expect(signals.activeSettlementCount).toBe(1);
    expect(signals.repairingBuildingCount).toBe(0);

    // Synchronous play() throw in unlockAudio must not escape the gesture handler
    internals.idleTrack.play.mockImplementationOnce(() => {
      throw new Error('autoplay blocked');
    });
    expect(() => internals.unlockAudio()).not.toThrow();

    // Out-of-range or NaN tween progress must clamp audio volume cleanly to [0, 1]
    internals.switchMode('battle', false);
    capturedOnUpdate?.({ getValue: () => 2.5 });
    expect(internals.idleTrack.volume).toBeGreaterThanOrEqual(0);
    expect(internals.idleTrack.volume).toBeLessThanOrEqual(1);
    expect(internals.battleTrack.volume).toBeGreaterThanOrEqual(0);
    expect(internals.battleTrack.volume).toBeLessThanOrEqual(1);

    capturedOnUpdate?.({ getValue: () => Number.NaN });
    expect(internals.idleTrack.volume).toBe(0);
    expect(internals.battleTrack.volume).toBe(0);
  });

  it('pauses the faded-out track when master volume interrupts an active crossfade', () => {
    const { internals } = createSystem([]);
    internals.switchMode('battle', false);
    expect(internals.fadeTween).not.toBeNull();
    internals.idleTrack.pause.mockClear();

    publishAudioSettings({ volume: 0.6, muted: false });
    expect(internals.fadeTween).toBeNull();
    expect(internals.idleTrack.volume).toBe(0);
    expect(internals.idleTrack.pause).toHaveBeenCalledTimes(1);

    internals.switchMode('idle', false);
    internals.battleTrack.pause.mockClear();
    publishAudioSettings({ volume: 0.4, muted: false });
    expect(internals.battleTrack.volume).toBe(0);
    expect(internals.battleTrack.pause).toHaveBeenCalledTimes(1);

    publishAudioSettings({ volume: 1, muted: false });
  });
});

describe('DynamicMusicSystem match-end presentation', () => {
  beforeEach(() => {
    publishAudioSettings({ volume: 1, muted: false });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fades both tracks to silence and stops polling when the match is won', () => {
    let result: GameResult = GameResult.PLAYING;
    let endTween: { onUpdate?: (tween: { getValue: () => number }) => void; onComplete?: () => void } | undefined;
    const addCounter = vi.fn((config: { duration?: number; onUpdate?: (tween: { getValue: () => number }) => void; onComplete?: () => void }) => {
      endTween = config;
      return { stop: vi.fn() };
    });
    const addEvent = vi.fn(() => ({ remove: vi.fn() }));
    const { internals } = createSystem([], {
      time: { now: 0, addEvent },
      gameState: { getSnapshot: () => ({ gameResult: result }) },
      tweens: { addCounter },
    });
    const pollEvent = addEvent.mock.results[0].value as { remove: ReturnType<typeof vi.fn> };

    internals.updateMusicState();
    expect(addCounter).not.toHaveBeenCalled();

    result = GameResult.WON;
    internals.updateMusicState();
    expect(addCounter).toHaveBeenCalledWith(expect.objectContaining({ duration: 900 }));

    endTween?.onUpdate?.({ getValue: () => 0.5 });
    expect(internals.idleTrack.volume).toBeCloseTo(IDLE_VOLUME * 0.5);
    expect(internals.battleTrack.volume).toBe(0);

    endTween?.onComplete?.();
    expect(internals.idleTrack.volume).toBe(0);
    expect(internals.battleTrack.volume).toBe(0);
    expect(internals.idleTrack.pause).toHaveBeenCalled();
    expect(internals.battleTrack.pause).toHaveBeenCalled();
    expect(pollEvent.remove).toHaveBeenCalledWith(false);

    const callsAfterEnd = addCounter.mock.calls.length;
    internals.updateMusicState();
    expect(addCounter).toHaveBeenCalledTimes(callsAfterEnd);
  });

  it('keeps the result screen silent for a defeat when master volume changes or the player clicks', () => {
    const addCounter = vi.fn((config: { onUpdate?: (tween: { getValue: () => number }) => void; onComplete?: () => void }) => {
      config.onUpdate?.({ getValue: () => 1 });
      config.onComplete?.();
      return { stop: vi.fn() };
    });
    const { internals } = createSystem([], {
      gameResult: GameResult.LOST,
      tweens: { addCounter },
    });
    const playCallsBefore = internals.idleTrack.play.mock.calls.length;

    internals.updateMusicState();
    expect(internals.idleTrack.volume).toBe(0);
    expect(internals.battleTrack.volume).toBe(0);

    internals.unlockAudio();
    internals.resume();
    internals.switchMode('battle', true);
    publishAudioSettings({ volume: 0.4, muted: false });
    expect(internals.currentMode).toBe('idle');
    expect(internals.idleTrack.volume).toBe(0);
    expect(internals.battleTrack.volume).toBe(0);
    expect(internals.idleTrack.play).toHaveBeenCalledTimes(playCallsBefore);
  });
});
