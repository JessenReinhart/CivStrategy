import React, { useState, useEffect, useRef } from 'react';
import { MainMenu } from './components/MainMenu';
import { PhaserGame } from './components/PhaserGame';
import { GameUI } from './components/GameUI';
import { ControlsHelp } from './components/ControlsHelp';
import { NotificationFeed } from './components/NotificationFeed';
import { GameTimeIndicator } from './components/GameTimeIndicator';
import { AgeAdvancementIndicator } from './components/AgeAdvancementIndicator';
import { AudioSettings } from './components/AudioSettings';
import { WorkerManagementPanel } from './components/WorkerManagementPanel';
import { DistrictPanel } from './components/DistrictPanel';
import { TownBellControl } from './components/TownBellControl';
import { LoadingScreen } from './components/LoadingScreen';
import { StressTestOverlay } from './components/StressTestOverlay';
import { FactionType, GameStats, BuildingType, MapMode, MapSize, MapPreset, UnitType, FormationType, UnitStance, Age, Season, GameResult, VictoryType } from './types';
import { EVENTS, INITIAL_RESOURCES } from './constants';
import { SAVE_KEY, loadFromLocalStorage, setPendingLoad } from './game/systems/SaveSystem';
import { SET_GRAPHICS_QUALITY_EVENT } from './game/systems/graphicsQuality';
import { addResearchWindowListener } from './utils/researchWindowListener';
import { createLoadingCompletionDelay } from './utils/loadingCompletionDelay';
import { scheduleStressUrlBootstrap } from './utils/stressUrlBootstrap';
import { describeLoadGameFailure, storedSaveExists } from './utils/loadGameFeedback';
import type { StressUrlConfig } from './utils/stressUrlBootstrap';
import {
  GAME_LOADING_EVENTS,
  INITIAL_GAME_LOAD_PROGRESS,
  LOADING_WATCHDOG_TIMEOUT_MS,
  normalizeGameLoadProgress,
  resolveLoadingTimeout,
  shouldArmLoadingWatchdog,
} from './utils/gameLoading';
import Phaser from 'phaser';

type StressTestConfig = StressUrlConfig;

const App: React.FC = () => {
  const [gameState, setGameState] = useState<'menu' | 'playing' | 'stress-test'>('menu');
  const [isGameLoading, setIsGameLoading] = useState<boolean>(true);
  const [loadStatus, setLoadStatus] = useState(INITIAL_GAME_LOAD_PROGRESS);
  const [gameUiSession, setGameUiSession] = useState(0);
  const [phaserSession, setPhaserSession] = useState(0);
  const loadingCompletionDelayRef = useRef(
    createLoadingCompletionDelay(() => setIsGameLoading(false), 500),
  );

  const [faction, setFaction] = useState<FactionType>(FactionType.ROMANS);
  const [mapMode, setMapMode] = useState<MapMode>(MapMode.FIXED);
  const [mapSize, setMapSize] = useState<MapSize>(MapSize.MEDIUM);
  const [fowEnabled, setFowEnabled] = useState<boolean>(true);
  const [peacefulMode, setPeacefulMode] = useState<boolean>(false);
  const [treatyLength, setTreatyLength] = useState<number>(10);
  const [aiDisabled, setAiDisabled] = useState<boolean>(false);
  const [mapSeed, setMapSeed] = useState<number>(0);
  const [mapPreset, setMapPreset] = useState<MapPreset>(MapPreset.STANDARD);

  const [gameInstance, setGameInstance] = useState<Phaser.Game | null>(null);
  const [stressTestConfig, setStressTestConfig] = useState<StressTestConfig | null>(null);

  const [stats, setStats] = useState<GameStats>({
    population: 0,
    maxPopulation: 10,
    happiness: 100,
    happinessChange: 0,
    resources: INITIAL_RESOURCES,
    rates: { wood: 0, food: 0, gold: 0, foodConsumption: 0 },
    taxRate: 0,
    gameSpeed: 1,
    mapMode: MapMode.FIXED,
    peacefulMode: false,
    treatyTimeRemaining: 0,
    bloomIntensity: 1.0,
    tiltShiftEnabled: false,
    tiltShiftBlur: 1.0,
    currentFormation: FormationType.BOX,
    currentStance: UnitStance.AGGRESSIVE,
    currentAge: Age.VILLAGE,
    ageProgress: 0,
    nextAge: null,
    currentSeason: Season.SUMMER,
    notifications: [],
    activeResearch: null,
    completedTechs: [],
    gameResult: GameResult.PLAYING,
  });
  const [selectedCount, setSelectedCount] = useState(0);
  const [selectedCounts, setSelectedCounts] = useState<Record<string, number>>({});
  const [selectedBuildingType, setSelectedBuildingType] = useState<BuildingType | null>(null);

  const handleStart = (selectedFaction: FactionType, mode: MapMode, size: MapSize, fow: boolean, peaceful: boolean, treaty: number, disableAI: boolean, seed: number = 0, preset: MapPreset = MapPreset.STANDARD) => {
    loadingCompletionDelayRef.current.cancel();
    setFaction(selectedFaction);
    setMapMode(mode);
    setMapSize(size);
    setFowEnabled(fow);
    setPeacefulMode(peaceful);
    setTreatyLength(treaty);
    setAiDisabled(disableAI);
    setMapSeed(seed);
    setMapPreset(preset);
    setStressTestConfig(null);
    setIsGameLoading(true);
    setLoadStatus(INITIAL_GAME_LOAD_PROGRESS);
    setGameState('playing');
  };

  const handleStressTestStart = (config: StressTestConfig) => {
    loadingCompletionDelayRef.current.cancel();
    setFaction(FactionType.ROMANS);
    setMapMode(MapMode.FIXED);
    setMapSize(MapSize.LARGE);
    setFowEnabled(false);
    setPeacefulMode(!config.enableEnemies);
    setTreatyLength(0);
    setAiDisabled(false);
    setStressTestConfig(config);
    setIsGameLoading(true);
    setLoadStatus(INITIAL_GAME_LOAD_PROGRESS);
    setGameState('stress-test');
  };

  const handleQuit = () => {
    loadingCompletionDelayRef.current.cancel();
    setGameInstance(null);
    setGameState('menu');
    setIsGameLoading(true);
    setLoadStatus(INITIAL_GAME_LOAD_PROGRESS);
    setSelectedCount(0);
    setSelectedCounts({});
    setSelectedBuildingType(null);
    setStats({
      population: 0,
      maxPopulation: 10,
      happiness: 100,
      happinessChange: 0,
      resources: INITIAL_RESOURCES,
      rates: { wood: 0, food: 0, gold: 0, foodConsumption: 0 },
      taxRate: 0,
      gameSpeed: 1,
      mapMode: MapMode.FIXED,
      peacefulMode: false,
      treatyTimeRemaining: 0,
      bloomIntensity: 1.0,
      tiltShiftEnabled: false,
      tiltShiftBlur: 1.0,
      currentFormation: FormationType.BOX,
      currentStance: UnitStance.AGGRESSIVE,
      currentAge: Age.VILLAGE,
      ageProgress: 0,
      nextAge: null,
      currentSeason: Season.SUMMER,
      notifications: [],
      activeResearch: null,
      completedTechs: [],
      selectedBuildingInfo: null,
      gameResult: GameResult.PLAYING,
      dominanceProgress: 0,
      playerTerritoryPercent: 0,
      victoryType: VictoryType.CONQUEST,
    });
  };

  useEffect(() => {
    const loadingCompletionDelay = loadingCompletionDelayRef.current;
    const progressHandler = (e: Event) => {
      const next = normalizeGameLoadProgress((e as CustomEvent).detail);
      setLoadStatus((previous) => (
        next.progress < previous.progress
          ? { ...next, progress: previous.progress }
          : next
      ));
    };
    const completeHandler = () => {
      // Keep the final state visible briefly so the 100% transition reads cleanly.
      loadingCompletionDelay.schedule();
    };
    const stressTestHandler = (e: Event) => {
      const customEvent = e as CustomEvent;
      handleStressTestStart(customEvent.detail);
    };

    window.addEventListener(GAME_LOADING_EVENTS.PROGRESS, progressHandler);
    window.addEventListener(GAME_LOADING_EVENTS.COMPLETE, completeHandler);
    window.addEventListener('stressTestStart', stressTestHandler);

    // Defer URL-driven stress mode until after this effect has installed loading listeners.
    const cancelStressUrlBootstrap = scheduleStressUrlBootstrap(
      window.location.search,
      handleStressTestStart,
    );

    return () => {
      cancelStressUrlBootstrap();
      loadingCompletionDelay.cancel();
      window.removeEventListener(GAME_LOADING_EVENTS.PROGRESS, progressHandler);
      window.removeEventListener(GAME_LOADING_EVENTS.COMPLETE, completeHandler);
      window.removeEventListener('stressTestStart', stressTestHandler);
    };
  }, []);

  useEffect(() => {
    if (!shouldArmLoadingWatchdog(gameState, isGameLoading)) return;
    const watchdog = window.setTimeout(() => {
      // Keep the loading screen mounted so the failed status can show its
      // recovery panel; hiding the loader here would expose the game HUD over
      // a world that never finished bootstrapping.
      setLoadStatus(resolveLoadingTimeout);
    }, LOADING_WATCHDOG_TIMEOUT_MS);
    return () => window.clearTimeout(watchdog);
    // `phaserSession` starts a fresh world load (for example Load Game while a
    // previous load is still running), so the timeout restarts with that world.
  }, [gameState, isGameLoading, phaserSession]);

  useEffect(() => {
    if (!gameInstance) return;

    const updateHandler = (newStats: GameStats) => {
      setStats(newStats);
    };

    const selectionHandler = (data: number | { count: number; counts: Record<string, number> }) => {
      if (typeof data === 'number') {
        setSelectedCount(data);
        setSelectedCounts({});
      } else {
        setSelectedCount(data.count);
        setSelectedCounts(data.counts || {});
      }
    };

    const buildingSelectionHandler = (type: BuildingType | null) => {
      setSelectedBuildingType(type);
      const mainScene = gameInstance.scene.getScene('MainScene') as Phaser.Scene & {
        inputManager?: { selectedBuilding: Phaser.GameObjects.GameObject | null };
      };
      const selectedBuilding = mainScene.inputManager?.selectedBuilding ?? null;
      setStats((previous) => ({
        ...previous,
        selectedBuildingOwner: selectedBuilding ? (selectedBuilding.getData('owner') as number) : null,
      }));
    };

    const ageAdvancedHandler = (age: Age) => {
      setStats(prev => ({ ...prev, currentAge: age, ageProgress: 0, nextAge: null }));
    };

    gameInstance.events.on(EVENTS.UPDATE_STATS, updateHandler);
    // F11: StressTestOverlay owns selection UI in stress-test mode; App owns it otherwise.
    if (gameState !== 'stress-test') {
      gameInstance.events.on(EVENTS.SELECTION_CHANGED, selectionHandler);
    }
    gameInstance.events.on(EVENTS.BUILDING_SELECTED, buildingSelectionHandler);
    gameInstance.events.on(EVENTS.AGE_ADVANCED, ageAdvancedHandler);

    const taxHandler = (e: Event) => {
      const customEvent = e as CustomEvent;
      gameInstance.events.emit(EVENTS.SET_TAX_RATE, customEvent.detail);
    };
    const centerCameraHandler = () => {
      gameInstance.events.emit(EVENTS.CENTER_CAMERA);
    };
    const speedHandler = (e: Event) => {
      const customEvent = e as CustomEvent;
      gameInstance.events.emit(EVENTS.SET_GAME_SPEED, customEvent.detail);
    };
    const bloomHandler = (e: Event) => {
      const customEvent = e as CustomEvent;
      setStats((prev) => ({ ...prev, bloomIntensity: customEvent.detail }));
      gameInstance.events.emit(EVENTS.SET_BLOOM_INTENSITY, customEvent.detail);
    };
    const graphicsQualityHandler = (e: Event) => {
      gameInstance.events.emit(SET_GRAPHICS_QUALITY_EVENT, (e as CustomEvent).detail);
    };
    const tiltShiftEnabledHandler = (e: Event) => {
      const customEvent = e as CustomEvent;
      setStats((prev) => ({ ...prev, tiltShiftEnabled: customEvent.detail }));
      gameInstance.events.emit(EVENTS.SET_TILT_SHIFT_ENABLED, customEvent.detail);
    };
    const tiltShiftBlurHandler = (e: Event) => {
      const customEvent = e as CustomEvent;
      setStats((prev) => ({ ...prev, tiltShiftBlur: customEvent.detail }));
      gameInstance.events.emit(EVENTS.SET_TILT_SHIFT_BLUR, customEvent.detail);
    };
    const formationHandler = (e: Event) => {
      const customEvent = e as CustomEvent;
      gameInstance.events.emit(EVENTS.REQUEST_SET_FORMATION, customEvent.detail);
    };
    const stanceHandler = (e: Event) => {
      const customEvent = e as CustomEvent;
      gameInstance.events.emit(EVENTS.REQUEST_SET_STANCE, customEvent.detail);
    };

    const researchHandler = (e: Event) => {
      const customEvent = e as CustomEvent;
      gameInstance.events.emit(EVENTS.START_RESEARCH, customEvent.detail);
    };

    const clearSelectionHandler = () => {
      gameInstance.events.emit(EVENTS.CLEAR_SELECTION);
    };

    const saveGameHandler = () => {
      gameInstance.events.emit(EVENTS.SAVE_GAME);
    };
    const loadGameHandler = () => {
      const save = loadFromLocalStorage();
      if (!save) {
        // The HUD menu stays open after a failed request, so surface the reason
        // through the notification feed instead of leaving a dead click.
        const notice = describeLoadGameFailure(
          storedSaveExists(() => window.localStorage.getItem(SAVE_KEY)),
        );
        gameInstance.events.emit(EVENTS.NOTIFICATION, {
          text: notice.message,
          severity: notice.severity,
          duration: notice.durationMs,
        });
        return;
      }

      // World-defining settings (seed, preset, map mode/size, factions/rules) are
      // consumed during MainScene.init()/world bootstrap. Rebuild Phaser from
      // those saved settings instead of deserializing entities into the current
      // world's terrain and runtime configuration.
      loadingCompletionDelayRef.current.cancel();
      setPendingLoad();
      setFaction(save.faction);
      setMapMode(save.mapMode ?? MapMode.FIXED);
      setMapSize(save.mapSize ?? MapSize.MEDIUM);
      setFowEnabled(save.fowEnabled ?? true);
      setPeacefulMode(save.peacefulMode ?? false);
      setTreatyLength(save.treatyLength ?? 10);
      setAiDisabled(save.aiDisabled ?? false);
      setMapSeed(save.mapSeed ?? 0);
      setMapPreset(save.mapPreset ?? MapPreset.STANDARD);
      setStressTestConfig(null);
      setGameInstance(null);
      setSelectedCount(0);
      setSelectedCounts({});
      setSelectedBuildingType(null);
      setIsGameLoading(true);
      setLoadStatus(INITIAL_GAME_LOAD_PROGRESS);
      setGameUiSession((session) => session + 1);
      setPhaserSession((session) => session + 1);
    };

    window.addEventListener('set-tax-rate-ui', taxHandler);
    window.addEventListener('center-camera-ui', centerCameraHandler);
    window.addEventListener('set-game-speed-ui', speedHandler);
    window.addEventListener('set-bloom-intensity-ui', bloomHandler);
    window.addEventListener('set-tilt-shift-enabled-ui', tiltShiftEnabledHandler);
    window.addEventListener(SET_GRAPHICS_QUALITY_EVENT, graphicsQualityHandler);
    window.addEventListener('set-tilt-shift-blur-ui', tiltShiftBlurHandler);
    window.addEventListener('request-set-formation-ui', formationHandler);
    window.addEventListener('request-set-stance-ui', stanceHandler);
    const removeResearchListener = addResearchWindowListener(window, researchHandler);
    window.addEventListener('clear-selection', clearSelectionHandler);
    window.addEventListener('save-game', saveGameHandler);
    window.addEventListener('load-game', loadGameHandler);

    return () => {
      if (gameInstance) {
        gameInstance.events.off(EVENTS.UPDATE_STATS, updateHandler);
        gameInstance.events.off(EVENTS.SELECTION_CHANGED, selectionHandler);
        gameInstance.events.off(EVENTS.BUILDING_SELECTED, buildingSelectionHandler);
        gameInstance.events.off(EVENTS.AGE_ADVANCED, ageAdvancedHandler);
      }
      window.removeEventListener('set-tax-rate-ui', taxHandler);
      window.removeEventListener('center-camera-ui', centerCameraHandler);
      window.removeEventListener('set-game-speed-ui', speedHandler);
      window.removeEventListener('set-bloom-intensity-ui', bloomHandler);
      window.removeEventListener('set-tilt-shift-enabled-ui', tiltShiftEnabledHandler);
      window.removeEventListener(SET_GRAPHICS_QUALITY_EVENT, graphicsQualityHandler);
      window.removeEventListener('set-tilt-shift-blur-ui', tiltShiftBlurHandler);
      window.removeEventListener('request-set-formation-ui', formationHandler);
      window.removeEventListener('request-set-stance-ui', stanceHandler);
      removeResearchListener();
      window.removeEventListener('clear-selection', clearSelectionHandler);
      window.removeEventListener('save-game', saveGameHandler);
      window.removeEventListener('load-game', loadGameHandler);
    };
  }, [gameInstance, gameState]);

  const handleBuild = (type: BuildingType) => {
    gameInstance?.events.emit(EVENTS.BUILD_MODE_TOGGLED, type);
  };
  const handleSpawnUnit = (type: UnitType) => {
    gameInstance?.events.emit(EVENTS.REQUEST_UNIT_SPAWN, type);
  };

  const handleCancelTraining = () => {
    gameInstance?.events.emit(EVENTS.REQUEST_CANCEL_TRAINING);
  };

  const handleFilterSelection = (type: UnitType) => {
    gameInstance?.events.emit(EVENTS.FILTER_SELECTION, type);
  };

  const handleRegrowForest = () => {
    gameInstance?.events.emit(EVENTS.REGROW_FOREST);
  };

  const handleToggleDemolish = (isActive: boolean) => {
    gameInstance?.events.emit(EVENTS.TOGGLE_DEMOLISH, isActive);
  };

  const handleAdvanceAge = () => {
    gameInstance?.events.emit(EVENTS.ADVANCE_AGE);
  };

  const handleReleaseGarrison = () => {
    gameInstance?.events.emit(EVENTS.RELEASE_GARRISON);
  };

  const handleMarketTrade = (req: import('./types').MarketTradeRequest) => {
    gameInstance?.events.emit(EVENTS.MARKET_TRADE, req);
  };

  const handleDismissNotification = (id: number) => {
    const mainScene = gameInstance?.scene.getScene('MainScene') as (Phaser.Scene & {
      feedbackSystem?: { dismissNotification: (notificationId: number) => void };
    }) | undefined;
    mainScene?.feedbackSystem?.dismissNotification(id);
    setStats((previous) => ({
      ...previous,
      notifications: previous.notifications.filter((notification) => notification.id !== id),
    }));
  };

  const handleFocusNotification = (id: number) => {
    const mainScene = gameInstance?.scene.getScene('MainScene') as (Phaser.Scene & {
      feedbackSystem?: { focusNotification?: (notificationId: number) => boolean };
    }) | undefined;
    mainScene?.feedbackSystem?.focusNotification?.(id);
  };

  return (
    <div className="w-full h-screen overflow-hidden bg-black text-white relative">
      {gameState === 'menu' && <MainMenu onStart={handleStart} />}

      {(gameState === 'playing' || gameState === 'stress-test') && (
        <>
          {isGameLoading && <LoadingScreen status={loadStatus} />}
          <PhaserGame
            key={phaserSession}
            faction={faction}
            mapMode={mapMode}
            mapSize={mapSize}
            fowEnabled={fowEnabled}
            peacefulMode={peacefulMode}
            treatyLength={treatyLength}
            aiDisabled={aiDisabled}
            stressTestConfig={stressTestConfig}
            mapSeed={mapSeed}
            mapPreset={mapPreset}
            onGameReady={setGameInstance}
          />
          {!isGameLoading && gameState === 'playing' && (
            <>
              <GameUI
                key={gameUiSession}
                stats={{ ...stats, notifications: [] }}
                onBuild={handleBuild}
                onSpawnUnit={handleSpawnUnit}
                onCancelTraining={handleCancelTraining}
                onToggleDemolish={handleToggleDemolish}
                onRegrowForest={handleRegrowForest}
                onQuit={handleQuit}
                selectedCount={selectedCount}
                selectedCounts={selectedCounts}
                selectedBuildingType={selectedBuildingType}
                onFilterSelection={handleFilterSelection}
                onDemolishSelected={() => gameInstance?.events.emit(EVENTS.DEMOLISH_SELECTED)}
                onRequestRepair={() => gameInstance?.events.emit(EVENTS.REQUEST_REPAIR)}
                onCancelRepair={() => gameInstance?.events.emit(EVENTS.CANCEL_REPAIR)}
                onAdvanceAge={handleAdvanceAge}
                onReleaseGarrison={handleReleaseGarrison}
                onMarketTrade={handleMarketTrade}
                onDismissNotification={handleDismissNotification}
                currentAge={stats.currentAge}
                ageProgress={stats.ageProgress}
                nextAge={stats.nextAge}
              />
              <NotificationFeed
                notifications={stats.notifications}
                onDismiss={handleDismissNotification}
                onFocus={handleFocusNotification}
              />
              {gameInstance && <DistrictPanel gameInstance={gameInstance} />}
              {gameInstance && <WorkerManagementPanel gameInstance={gameInstance} />}
              {gameInstance && (
                <TownBellControl
                  gameInstance={gameInstance}
                  selectedBuildingType={selectedBuildingType}
                  selectedBuildingOwner={stats.selectedBuildingOwner}
                />
              )}
              <GameTimeIndicator gameInstance={gameInstance} />
              <AgeAdvancementIndicator
                nextAge={stats.nextAge}
                ageProgress={stats.ageProgress}
                gameSpeed={stats.gameSpeed}
                gameResult={stats.gameResult}
              />
              <AudioSettings gameInstance={gameInstance} />
              <ControlsHelp />
            </>
          )}
          {!isGameLoading && gameState === 'stress-test' && (
            <StressTestOverlay
              unitCount={stressTestConfig?.unitCount || 0}
              cityMode={stressTestConfig?.city === true}
              enableEnemies={stressTestConfig?.enableEnemies === true}
              onQuit={handleQuit}
              gameInstance={gameInstance}
            />
          )}
        </>
      )}
    </div>
  );
};

export default App;
