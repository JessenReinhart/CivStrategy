import React, { useEffect, useState } from 'react';
import { Volume2, VolumeX, X } from 'lucide-react';
import type Phaser from 'phaser';
import {
  applyAudioSettingsToSoundSystem,
  currentAudioSettings,
  describeAudioSettings,
  publishAudioSettings,
  subscribeAudioSettings,
  type AudioSettings as AudioSettingsValue,
  type SoundSystemLike,
} from '../game/systems/audioSettings';

type SceneWithAudio = Phaser.Scene & { proceduralSound?: SoundSystemLike };

/**
 * Retries while the Phaser scene finishes booting: `onGameReady` can fire
 * before MainScene has built its systems, and the sound system is created with
 * the scene, so a single push on mount can land on nothing.
 */
const SYNC_RETRY_MS = 250;
const SYNC_MAX_ATTEMPTS = 40;

export const AudioSettingsPanel: React.FC<{
  settings: AudioSettingsValue;
  onChange: (patch: Partial<AudioSettingsValue>) => void;
  onClose: () => void;
}> = ({ settings, onChange, onClose }) => {
  const gainPercent = Math.round(settings.volume * 100);
  return (
    <div
      role="dialog"
      aria-label="Audio settings"
      data-testid="audio-settings-panel"
      className="hud-surface absolute right-0 top-9 z-50 w-60 rounded-lg border border-white/10 bg-stone-900/95 p-3 shadow-2xl backdrop-blur-xl"
    >
      <div className="mb-2 flex items-center justify-between">
        <span className="hud-kicker">Audio</span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close audio settings"
          title="Close audio settings"
          className="rounded p-0.5 text-stone-400 transition-colors hover:bg-white/10 hover:text-white"
        >
          <X size={13} />
        </button>
      </div>

      <button
        type="button"
        role="switch"
        aria-checked={settings.muted}
        data-testid="audio-settings-mute"
        onClick={() => onChange({ muted: !settings.muted })}
        className={`mb-3 flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-[11px] font-semibold transition-colors ${
          settings.muted
            ? 'bg-stone-800 text-stone-300 hover:bg-stone-700'
            : 'bg-amber-600 text-white hover:bg-amber-500'
        }`}
        title={settings.muted ? 'Unmute all audio' : 'Mute all audio'}
      >
        <span className="flex items-center gap-1.5">
          {settings.muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
          {settings.muted ? 'Muted' : 'Sound on'}
        </span>
        <span className="font-mono text-[10px] uppercase tracking-wide opacity-80">
          {settings.muted ? 'Unmute' : 'Mute'}
        </span>
      </button>

      <div className={settings.muted ? 'opacity-50' : undefined}>
        <div className="mb-1 flex items-center justify-between">
          <label htmlFor="audio-settings-volume" className="hud-kicker">
            Master volume
          </label>
          <span className="font-mono text-[10px] text-amber-300" data-testid="audio-settings-value">
            {gainPercent}%
          </span>
        </div>
        <input
          id="audio-settings-volume"
          type="range"
          min="0"
          max="1"
          step="0.05"
          value={settings.volume}
          aria-valuetext={`${gainPercent}%`}
          onChange={(event) => onChange({ volume: Number.parseFloat(event.target.value) })}
          className="h-1 w-full cursor-pointer appearance-none rounded bg-stone-700 accent-amber-500"
        />
      </div>

      <p className="mt-2 text-[10px] leading-snug text-stone-400" data-testid="audio-settings-detail">
        {describeAudioSettings(settings)}
      </p>
    </div>
  );
};

/**
 * Mounted for the whole match: a speaker chip at the top right keeps mute one
 * click away during play, and the panel carries the master slider. The setting
 * is per device, so it also governs menu clicks before a game exists.
 */
export const AudioSettings: React.FC<{ gameInstance: Phaser.Game | null }> = ({ gameInstance }) => {
  const [settings, setSettings] = useState<AudioSettingsValue>(() => currentAudioSettings());
  const [open, setOpen] = useState(false);

  useEffect(() => subscribeAudioSettings(setSettings), []);

  useEffect(() => {
    if (!gameInstance) return;
    let attempts = 0;
    let timer = 0;
    const apply = (): boolean => {
      const scene = gameInstance.scene.getScene('MainScene') as SceneWithAudio | null;
      const sound = scene?.proceduralSound;
      if (!sound) return false;
      applyAudioSettingsToSoundSystem(sound, settings);
      return true;
    };
    if (apply()) return;
    timer = window.setInterval(() => {
      attempts += 1;
      if (apply() || attempts >= SYNC_MAX_ATTEMPTS) window.clearInterval(timer);
    }, SYNC_RETRY_MS);
    return () => window.clearInterval(timer);
  }, [gameInstance, settings]);

  const change = (patch: Partial<AudioSettingsValue>) => {
    publishAudioSettings({ ...settings, ...patch });
  };

  return (
    <div className="fixed right-2.5 top-[46px] z-40">
      <button
        type="button"
        data-testid="audio-settings-button"
        aria-label="Audio settings"
        aria-expanded={open}
        title="Audio settings (volume, mute)"
        onClick={() => setOpen((previous) => !previous)}
        className="hud-surface flex h-8 items-center gap-1.5 rounded-md border border-white/10 px-2 text-[10px] uppercase tracking-wide text-stone-300 transition-colors hover:border-amber-400/60 hover:text-amber-200"
      >
        {settings.muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
        <span className="font-mono">{settings.muted ? 'Muted' : `${Math.round(settings.volume * 100)}%`}</span>
      </button>

      {open && (
        <div className="relative">
          <AudioSettingsPanel
            settings={settings}
            onChange={change}
            onClose={() => setOpen(false)}
          />
        </div>
      )}
    </div>
  );
};
