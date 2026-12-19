/**
 * Master audio settings: a per-device preference, never part of a save.
 *
 * Three engines make sound and each ships its own hard-wired gain:
 * `ProceduralSoundSystem` (world SFX + ambient wind, master gain 0.6),
 * `DynamicMusicSystem` (two streaming tracks) and `uiAudio` (menu/HUD clicks,
 * master gain 0.6). One master control has to reach all three, and it must work
 * before a match exists (menu clicks) and after a reload, so it cannot live in
 * `GameStats` or save state. It lives here, is stored per device, and is
 * broadcast on one channel that every engine subscribes to.
 *
 * The slider is relative to the shipped mix: 100% sounds exactly like the game
 * did before this setting existed, and mute always wins over the slider.
 */

export interface AudioSettings {
  /** Master slider position: 1 plays the mix as shipped, 0 is silent. */
  volume: number;
  muted: boolean;
}

export const AUDIO_SETTINGS_STORAGE_KEY = 'civstrategy-audio-settings';

export const DEFAULT_AUDIO_SETTINGS: Readonly<AudioSettings> = Object.freeze({
  volume: 1,
  muted: false,
});

/** Master gains the shipped mix uses at 100%; kept here so 100% is unchanged audio. */
export const SHIPPED_SFX_GAIN = 0.6;
export const SHIPPED_UI_GAIN = 0.6;

export function clampAudioVolume(volume: unknown): number {
  if (typeof volume !== 'number' || !Number.isFinite(volume)) return DEFAULT_AUDIO_SETTINGS.volume;
  return Math.min(1, Math.max(0, volume));
}

/** Accepts anything read back from storage or an event; never throws, never returns NaN. */
export function normalizeAudioSettings(value: unknown): AudioSettings {
  if (!value || typeof value !== 'object') return { ...DEFAULT_AUDIO_SETTINGS };
  const candidate = value as Partial<AudioSettings>;
  return {
    volume: clampAudioVolume(candidate.volume),
    muted: candidate.muted === true,
  };
}

/** Gain multiplier an engine applies to its own mix. Mute beats the slider. */
export function effectiveMasterVolume(settings: AudioSettings): number {
  return settings.muted ? 0 : clampAudioVolume(settings.volume);
}

export function sfxMasterGain(settings: AudioSettings): number {
  return SHIPPED_SFX_GAIN * effectiveMasterVolume(settings);
}

export function uiMasterGain(settings: AudioSettings): number {
  return SHIPPED_UI_GAIN * effectiveMasterVolume(settings);
}

/** One-line HUD explanation of the current level. */
export function describeAudioSettings(settings: AudioSettings): string {
  if (settings.muted) return 'Muted — no music or effects';
  return `Volume ${Math.round(clampAudioVolume(settings.volume) * 100)}%`;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadAudioSettings(storage: StorageLike | null = defaultStorage()): AudioSettings {
  try {
    const raw = storage?.getItem(AUDIO_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_AUDIO_SETTINGS };
    return normalizeAudioSettings(JSON.parse(raw) as unknown);
  } catch {
    // Corrupt JSON or blocked storage: fall back to the shipped mix.
    return { ...DEFAULT_AUDIO_SETTINGS };
  }
}

export function saveAudioSettings(
  settings: AudioSettings,
  storage: StorageLike | null = defaultStorage(),
): void {
  try {
    storage?.setItem(AUDIO_SETTINGS_STORAGE_KEY, JSON.stringify(normalizeAudioSettings(settings)));
  } catch {
    // Best effort: the choice still applies to this session.
  }
}

type AudioSettingsListener = (settings: AudioSettings) => void;

const listeners = new Set<AudioSettingsListener>();
let current: AudioSettings | null = null;

/** Last published settings, or the stored preference on first use. */
export function currentAudioSettings(): AudioSettings {
  if (!current) current = loadAudioSettings();
  return { ...current };
}

/** Persist + fan out to every engine. Returns the normalised settings that were applied. */
export function publishAudioSettings(
  next: AudioSettings,
  storage: StorageLike | null = defaultStorage(),
): AudioSettings {
  const settings = normalizeAudioSettings(next);
  if (
    current !== null &&
    current.volume === settings.volume &&
    current.muted === settings.muted
  ) {
    return { ...current };
  }
  current = settings;
  saveAudioSettings(settings, storage);
  listeners.forEach((listener) => listener({ ...settings }));
  return { ...settings };
}

export function subscribeAudioSettings(listener: AudioSettingsListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export interface SoundSystemLike {
  setVolume(volume: number): void;
  setMuted(muted: boolean): void;
}

/**
 * Push settings into `ProceduralSoundSystem`. Order matters: its `setVolume`
 * writes the master gain even while muted, so mute is applied last and stays
 * authoritative (it also stops the ambient wind loop instead of paying for it).
 */
export function applyAudioSettingsToSoundSystem(
  sound: SoundSystemLike,
  settings: AudioSettings,
): void {
  sound.setVolume(sfxMasterGain(settings));
  sound.setMuted(settings.muted);
}
