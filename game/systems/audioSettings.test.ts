import { describe, expect, it, vi } from 'vitest';
import {
  applyAudioSettingsToSoundSystem,
  AUDIO_SETTINGS_STORAGE_KEY,
  clampAudioVolume,
  currentAudioSettings,
  DEFAULT_AUDIO_SETTINGS,
  describeAudioSettings,
  effectiveMasterVolume,
  loadAudioSettings,
  normalizeAudioSettings,
  publishAudioSettings,
  saveAudioSettings,
  sfxMasterGain,
  SHIPPED_SFX_GAIN,
  SHIPPED_UI_GAIN,
  subscribeAudioSettings,
  uiMasterGain,
  type AudioSettings,
} from './audioSettings';

function memoryStorage(seed?: string) {
  const values = new Map<string, string>();
  if (seed !== undefined) values.set(AUDIO_SETTINGS_STORAGE_KEY, seed);
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

describe('audio settings', () => {
  it('ships at 100% with sound on, so the existing mix is unchanged', () => {
    expect(DEFAULT_AUDIO_SETTINGS).toEqual({ volume: 1, muted: false });
    const shipped = normalizeAudioSettings(DEFAULT_AUDIO_SETTINGS);
    expect(effectiveMasterVolume(shipped)).toBe(1);
    expect(sfxMasterGain(shipped)).toBeCloseTo(SHIPPED_SFX_GAIN);
    expect(uiMasterGain(shipped)).toBeCloseTo(SHIPPED_UI_GAIN);
  });

  it('clamps a volume outside 0-1 and repairs non-numeric input', () => {
    expect(clampAudioVolume(2)).toBe(1);
    expect(clampAudioVolume(-0.4)).toBe(0);
    expect(clampAudioVolume(Number.NaN)).toBe(1);
    expect(clampAudioVolume('loud')).toBe(1);
    expect(normalizeAudioSettings({ volume: 0.35, muted: 'yes' })).toEqual({ volume: 0.35, muted: false });
    expect(normalizeAudioSettings(null)).toEqual({ volume: 1, muted: false });
  });

  it('mutes to silence regardless of the slider, then returns to the stored level', () => {
    const quiet: AudioSettings = { volume: 0.4, muted: true };
    expect(effectiveMasterVolume(quiet)).toBe(0);
    expect(sfxMasterGain(quiet)).toBe(0);
    expect(uiMasterGain(quiet)).toBe(0);
    expect(effectiveMasterVolume({ volume: 0.4, muted: false })).toBeCloseTo(0.4);
    expect(sfxMasterGain({ volume: 0.4, muted: false })).toBeCloseTo(SHIPPED_SFX_GAIN * 0.4);
  });

  it('round-trips through storage and survives corrupt or blocked storage', () => {
    const storage = memoryStorage();
    saveAudioSettings({ volume: 0.65, muted: true }, storage);
    expect(loadAudioSettings(storage)).toEqual({ volume: 0.65, muted: true });
    expect(JSON.parse(storage.values.get(AUDIO_SETTINGS_STORAGE_KEY) ?? '{}')).toEqual({ volume: 0.65, muted: true });

    expect(loadAudioSettings(memoryStorage('{not json'))).toEqual({ volume: 1, muted: false });
    expect(loadAudioSettings(memoryStorage())).toEqual({ volume: 1, muted: false });
    expect(loadAudioSettings(null)).toEqual({ volume: 1, muted: false });

    const blocked = {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); },
    };
    expect(loadAudioSettings(blocked)).toEqual({ volume: 1, muted: false });
    expect(() => saveAudioSettings({ volume: 0.2, muted: false }, blocked)).not.toThrow();
  });

  it('persists a published change, caches it, and fans it out to every subscriber', () => {
    const storage = memoryStorage();
    const listener = vi.fn();
    const unsubscribe = subscribeAudioSettings(listener);

    const applied = publishAudioSettings({ volume: 3, muted: false }, storage);

    expect(applied).toEqual({ volume: 1, muted: false });
    expect(listener).toHaveBeenCalledWith({ volume: 1, muted: false });
    expect(currentAudioSettings()).toEqual({ volume: 1, muted: false });
    expect(loadAudioSettings(storage)).toEqual({ volume: 1, muted: false });

    unsubscribe();
    publishAudioSettings({ volume: 0.5, muted: false }, storage);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(currentAudioSettings()).toEqual({ volume: 0.5, muted: false });
  });

  it('skips redundant storage writes and subscriber notifications when normalized settings are unchanged', () => {
    const setItem = vi.fn();
    const storage = {
      getItem: () => null,
      setItem,
    };
    const listener = vi.fn();
    const unsubscribe = subscribeAudioSettings(listener);

    // Move to a distinct baseline first
    publishAudioSettings({ volume: 0.75, muted: false }, storage);
    setItem.mockClear();
    listener.mockClear();

    // Exact repeat and clamped-equivalent values must be no-ops
    const repeat = publishAudioSettings({ volume: 0.75, muted: false }, storage);
    expect(repeat).toEqual({ volume: 0.75, muted: false });
    expect(setItem).not.toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalled();

    // Mutating returned snapshot must not corrupt cached state
    repeat.volume = 0;
    expect(currentAudioSettings()).toEqual({ volume: 0.75, muted: false });

    unsubscribe();
  });

  it('pushes volume before mute so a muted sound system cannot be unmuted by the gain write', () => {
    const calls: string[] = [];
    const sound = {
      setVolume: vi.fn((volume: number) => calls.push(`volume:${volume}`)),
      setMuted: vi.fn((muted: boolean) => calls.push(`muted:${muted}`)),
    };

    applyAudioSettingsToSoundSystem(sound, { volume: 0.5, muted: true });
    expect(calls).toEqual(['volume:0', 'muted:true']);

    calls.length = 0;
    applyAudioSettingsToSoundSystem(sound, { volume: 0.5, muted: false });
    expect(calls).toEqual([`volume:${SHIPPED_SFX_GAIN * 0.5}`, 'muted:false']);
  });

  it('describes the level for the HUD', () => {
    expect(describeAudioSettings({ volume: 0.4, muted: false })).toBe('Volume 40%');
    expect(describeAudioSettings({ volume: 0.4, muted: true })).toBe('Muted — no music or effects');
    expect(describeAudioSettings({ volume: 0.999, muted: false })).toBe('Volume 100%');
  });
});
