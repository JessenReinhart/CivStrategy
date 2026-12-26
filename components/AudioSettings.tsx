import React, { useCallback, useEffect, useRef, useState } from 'react';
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
import {
  shouldCloseAudioPopoverOnKeyDown,
  shouldCloseAudioPopoverOnPointerDown,
} from '../utils/audioSettingsPopover';
import {
  resolveAudioPopoverInitialFocus,
  shouldRestoreAudioPopoverFocus,
} from '../utils/audioSettingsFocus';

type SceneWithAudio = Phaser.Scene & { proceduralSound?: SoundSystemLike };

/**
 * Retries while the Phaser scene finishes booting: `onGameReady` can fire
 * before MainScene has built its systems, and the sound system is created with
 * the scene, so a single push on mount can land on nothing.
 */
const SYNC_RETRY_MS = 250;
const SYNC_MAX_ATTEMPTS = 40;

const handleAudioSettingsChange = (patch: Partial<AudioSettingsValue>): void => {
  publishAudioSettings({ ...currentAudioSettings(), ...patch });
};

function applySettingsToGame(
  gameInstance: Phaser.Game | null,
  settings: AudioSettingsValue,
): boolean {
  if (!gameInstance) return false;
  const scene = gameInstance.scene.getScene('MainScene') as SceneWithAudio | null;
  const sound = scene?.proceduralSound;
  if (!sound) return false;
  applyAudioSettingsToSoundSystem(sound, settings);
  return true;
}

export const AudioSettingsPanel: React.FC<{
  settings: AudioSettingsValue;
  onChange: (patch: Partial<AudioSettingsValue>) => void;
  onClose: () => void;
}> = React.memo(({ settings, onChange, onClose }) => {
  const gainPercent = Math.round(settings.volume * 100);
  return (
    <div
      role="dialog"
      aria-label="Audio settings"
      data-testid="audio-settings-panel"
      tabIndex={-1}
      className="hud-surface absolute right-0 top-9 z-50 w-60 rounded-lg border border-white/10 bg-stone-900/95 p-3 shadow-2xl backdrop-blur-xl focus:outline-none"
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
});
AudioSettingsPanel.displayName = 'AudioSettingsPanel';

/**
 * Mounted for the whole match: a speaker chip at the top right keeps mute one
 * click away during play, and the panel carries the master slider. The setting
 * is per device, so it also governs menu clicks before a game exists.
 */
export const AudioSettings: React.FC<{ gameInstance: Phaser.Game | null }> = React.memo(({ gameInstance }) => {
  const [settings, setSettings] = useState<AudioSettingsValue>(() => currentAudioSettings());
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const settingsRef = useRef<AudioSettingsValue>(settings);

  useEffect(() => subscribeAudioSettings(setSettings), []);

  // Push slider/mute changes immediately without restarting the scene-boot retry interval.
  useEffect(() => {
    settingsRef.current = settings;
    applySettingsToGame(gameInstance, settings);
  }, [gameInstance, settings]);

  // Retry once per game instance while MainScene finishes booting its sound system.
  useEffect(() => {
    if (!gameInstance) return;
    if (applySettingsToGame(gameInstance, settingsRef.current)) return;
    let attempts = 0;
    const timer = window.setInterval(() => {
      attempts += 1;
      if (applySettingsToGame(gameInstance, settingsRef.current) || attempts >= SYNC_MAX_ATTEMPTS) {
        window.clearInterval(timer);
      }
    }, SYNC_RETRY_MS);
    return () => window.clearInterval(timer);
  }, [gameInstance]);

  // Keyboard or Close-button dismiss returns focus to the speaker chip; outside click does not steal it.
  const closeAndRestoreFocus = useCallback(() => {
    const shouldRestore = shouldRestoreAudioPopoverFocus(
      document.activeElement,
      panelRef.current,
      document.body,
    );
    setOpen(false);
    if (shouldRestore) {
      triggerRef.current?.focus({ preventScroll: true });
    }
  }, []);

  // Move focus into the open panel so the next Tab reaches the mute switch and slider.
  useEffect(() => {
    if (!open) return;
    const target = resolveAudioPopoverInitialFocus(panelRef.current);
    target?.focus?.({ preventScroll: true });
  }, [open]);

  // Dismiss the open popover on Escape or clicking outside; attach listeners only while open.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (shouldCloseAudioPopoverOnKeyDown(event, true)) {
        event.preventDefault();
        closeAndRestoreFocus();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (shouldCloseAudioPopoverOnPointerDown(containerRef.current, event.target, true)) {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open, closeAndRestoreFocus]);

  const handleToggleOpen = useCallback(() => {
    setOpen((previous) => !previous);
  }, []);

  const handleClose = useCallback(() => {
    closeAndRestoreFocus();
  }, [closeAndRestoreFocus]);

  return (
    <div ref={containerRef} className="fixed right-2.5 top-[46px] z-40">
      <button
        ref={triggerRef}
        type="button"
        data-testid="audio-settings-button"
        aria-label="Audio settings"
        aria-expanded={open}
        title="Audio settings (volume, mute)"
        onClick={handleToggleOpen}
        className="hud-surface flex h-8 items-center gap-1.5 rounded-md border border-white/10 px-2 text-[10px] uppercase tracking-wide text-stone-300 transition-colors hover:border-amber-400/60 hover:text-amber-200"
      >
        {settings.muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
        <span className="font-mono">{settings.muted ? 'Muted' : `${Math.round(settings.volume * 100)}%`}</span>
      </button>

      {open && (
        <div ref={panelRef} className="relative">
          <AudioSettingsPanel
            settings={settings}
            onChange={handleAudioSettingsChange}
            onClose={handleClose}
          />
        </div>
      )}
    </div>
  );
});
AudioSettings.displayName = 'AudioSettings';
