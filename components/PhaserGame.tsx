
import React, { useEffect, useRef } from 'react';
import Phaser from 'phaser';
import { PlayerMainScene } from '../game/PlayerMainScene';
import { FactionType, MapMode, MapSize, MapPreset } from '../types';
import { EVENTS } from '../constants';
import { attachPhaserGameProbe } from '../utils/phaserGameProbe';
import { attachPhaserReadyHandler } from '../utils/phaserReadyLifecycle';
import { resolveSteppedGameSpeed } from '../game/runtime/gameSpeedStepping';
import { resolveSpeedHotkeyDirection } from '../utils/gameUiHelpers';
import { isTextEntryLike } from '../game/utils/textEntry';
import { isControlsSheetOpen } from '../utils/controlsHelpHotkey';
import { clearMatchSummary } from '../game/runtime/matchSummary';
import { installBuildMenuHotkey } from '../utils/buildMenuHotkey';
import { installHudClickAudio } from '../utils/hudClickAudio';
import { installHudKeyboardBridge } from '../utils/hudKeyboardBridge';
import { uiClick } from '../game/utils/uiAudio';

interface PhaserGameProps {
  faction: FactionType;
  mapMode: MapMode;
  mapSize: MapSize;
  fowEnabled: boolean;
  peacefulMode: boolean;
  treatyLength: number; // seconds (canonical end-to-end; display layers may render "turns")
  aiDisabled: boolean;
  stressTestConfig: { unitCount?: number; enableEnemies?: boolean; city?: boolean; density?: 'high' | 'medium' | 'low' } | null;
  mapSeed: number;
  mapPreset: MapPreset;
  onGameReady: (game: Phaser.Game) => void;
}
export const PhaserGame: React.FC<PhaserGameProps> = ({ faction, mapMode, mapSize, fowEnabled, peacefulMode, treatyLength, aiDisabled, stressTestConfig, mapSeed, mapPreset, onGameReady }) => {
  const gameRef = useRef<Phaser.Game | null>(null);
  const reactId = React.useId();
  const containerId = `game-container-${reactId.replace(/:/g, '')}`;

  useEffect(() => {
    // A match session owns the result report: drop any report left by an earlier
    // match when this one starts and when it ends (back to menu or restart).
    clearMatchSummary();
    const localContainerId = containerId;
    const containerElement = document.getElementById(localContainerId);
    if (containerElement) containerElement.innerHTML = '';
    if (gameRef.current) return;

    const config: Phaser.Types.Core.GameConfig = {
      type: Phaser.AUTO,
      parent: localContainerId,
      width: window.innerWidth,
      height: window.innerHeight,
      backgroundColor: '#000000',
      physics: {
        default: 'arcade',
        arcade: {
          debug: false,
        }
      },
      scale: {
        mode: Phaser.Scale.RESIZE,
        autoCenter: Phaser.Scale.CENTER_BOTH
      },
      // IMPORTANT: Do not add MainScene to this array. 
      // We will add and start it manually to ensure data is passed correctly.
      scene: []
    };

    const game = new Phaser.Game(config);
    // DEV-ONLY-PROBE: PathCritic profiling hook. Keep it out of production builds.
    const removeGameProbe = import.meta.env.DEV
      ? attachPhaserGameProbe(window, game)
      : () => undefined;
    gameRef.current = game;

    // `B` is a HUD shortcut, not a scene command: the keyboard plugin in the
    // scene dispatches `toggle-build-menu`, and the mounted HUD answers it. The
    // subscription belongs to this match, so it is removed with the game.
    const removeBuildMenuHotkey = installBuildMenuHotkey();

    // Speed shortcuts belong to the running-game bridge rather than HUD mount timing.
    // Capture them before HUD-level key listeners so exactly one owner advances the
    // authoritative simulation speed for each physical key press.
    const handleSpeedKeyDown = (event: KeyboardEvent) => {
      // Text fields keep their keys; sliders, checkboxes and other controls must
      // not swallow +/- after the player drags a HUD slider.
      const target = event.target as { isContentEditable?: boolean } | null;
      if (target?.isContentEditable !== true && isTextEntryLike(target)) return;
      // This capture listener is installed before the F4 controls sheet mounts,
      // so it fires before the sheet's capture guard. Keep the match frozen
      // behind the modal instead of letting +/− change speed under it.
      if (isControlsSheetOpen()) return;

      // Held-key auto-repeat resolves to 0: the bridge consumes it so one
      // physical key press steps the ladder once and the legacy HUD stays quiet.
      const direction = resolveSpeedHotkeyDirection(event);
      if (direction === 0) return;

      // Modified keys belong to the browser (Ctrl/Cmd + +/- zoom), and typing
      // in a contentEditable field must not change the match speed. Stop the
      // capture event so the legacy HUD bubble listener cannot step either.
      if (
        event.defaultPrevented
        || event.ctrlKey
        || event.metaKey
        || event.altKey
        || (event.target as HTMLElement | null)?.isContentEditable
      ) {
        event.stopPropagation();
        return;
      }

      const scene = game.scene.getScene('MainScene') as PlayerMainScene | undefined;
      if (!scene || !scene.scene.isActive() || typeof scene.gameSpeed !== 'number') return;

      // Step by comparison against the full HUD speed ladder, so the keys keep
      // working from half-step HUD speeds (1.5x, 2.5x) and restored save speeds.
      const nextSpeed = resolveSteppedGameSpeed(scene.gameSpeed, direction);
      if (nextSpeed === null || nextSpeed === scene.gameSpeed) return;

      event.preventDefault();
      // Keep capture-phase diagnostics observable, but prevent the event from reaching
      // the legacy HUD bubble listener and double-stepping 1x -> 2x -> 3x.
      event.stopPropagation();
      applyGameSpeed(nextSpeed);
    };

    const applyGameSpeed = (speed: number) => {
      const scene = game.scene.getScene('MainScene') as PlayerMainScene | undefined;
      game.events.emit(EVENTS.SET_GAME_SPEED, speed);
      scene?.economySystem?.updateStats();
    };

    window.addEventListener('keydown', handleSpeedKeyDown, true);

    // HUD overlay Escape/save guards and the `+`/`-` button ladder live in this
    // match-scoped bridge so the mounted HUD and the keyboard agree.
    const removeHudKeyboardBridge = installHudKeyboardBridge({
      getGameSpeed: () => {
        const scene = game.scene.getScene('MainScene') as PlayerMainScene | undefined;
        return scene && typeof scene.gameSpeed === 'number' ? scene.gameSpeed : null;
      },
      applyGameSpeed,
      onCloseBuildDock: () => {
        const scene = game.scene.getScene('MainScene') as PlayerMainScene | undefined;
        scene?.buildingManager?.cancelBuildMode?.();
      },
    });

    // React HUD controls sit above the canvas and bypass Phaser's input sounds.
    // Give them the same click the menu uses, scoped to this match's lifetime.
    const removeHudClickAudio = installHudClickAudio(uiClick);

    // Seed the explicit React stress config before MainScene.init() runs. The
    // scene's legacy development URL fallback only executes when this is null.
    const mainScene = new PlayerMainScene();
    mainScene.stressTestConfig = stressTestConfig;
    game.scene.add('MainScene', mainScene);

    // Start the scene with data immediately
    // We don't need to wait for 'ready' if we are manually managing the scene lifecycle here
    // but wrapping in a small timeout or ready check is safer for asset loading manager initialization
    const removeReadyHandler = attachPhaserReadyHandler(game.events, () => {
      // console.log("Phaser Ready. Starting MainScene with:", { faction, peacefulMode, treatyLength, aiDisabled });
      game.scene.start('MainScene', {
        faction,
        mapMode,
        mapSize,
        fowEnabled,
        peacefulMode,
        treatyLength, // seconds
        aiDisabled,
        stressTestConfig,
        mapSeed,
        mapPreset
      });
      onGameReady(game);
    });

    return () => {
      clearMatchSummary();
      removeBuildMenuHotkey();
      removeHudClickAudio();
      removeHudKeyboardBridge();
      window.removeEventListener('keydown', handleSpeedKeyDown, true);
      removeReadyHandler();
      removeGameProbe();
      try {
        game.destroy(true);
      } catch { /* ignore */ }
      gameRef.current = null;
      const el = document.getElementById(localContainerId);
      if (el) el.innerHTML = '';
    };
  }, [faction, mapMode, mapSize, fowEnabled, peacefulMode, treatyLength, aiDisabled, stressTestConfig, mapSeed, mapPreset, onGameReady, containerId]);

  return (
    <div id={containerId} className="absolute inset-0 z-0" />
  );
};
