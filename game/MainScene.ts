import Phaser from 'phaser';
import type { GraphicsQualityController } from './systems/GraphicsQualityController';

import groundImg from '../assets/textures/ground.jpg';
import fieldImg from '../assets/textures/field.png';
import barracksImg from '../assets/textures/barracks.png';
import lumberImg from '../assets/textures/lumber.png';
import townhallImg from '../assets/textures/townhall.png';
import flareImg from '../assets/textures/flare.png';
import treeImg from '../assets/textures/tree.png';
import stumpImg from '../assets/textures/stump.png';
import houseImg from '../assets/textures/house.png';
import lodgeImg from '../assets/textures/lodge.png';
import bonfireImg from '../assets/textures/bonfire.png';
import parkImg from '../assets/textures/park.png';
import { CIVIC_BUILDING_SPRITES } from '../assets/textures/generated/civicBuildingSpritesData';
import marketImg from '../assets/textures/market.png';
import cathedralImg from '../assets/textures/cathedral.png';
import castleImg from '../assets/textures/castle.png';
import wallImg from '../assets/textures/wall.png';
import { TERRAIN_BIOME_TEXTURES } from '../assets/textures/generated/terrain';
import waterFoamImg from '../assets/textures/water-foam.jpg';
import pikesmanImg from '../assets/textures/units/pikesman-faction.png';
import cavalryImg from '../assets/textures/units/cavalry-faction.png';
import legionImg from '../assets/textures/units/legion-faction.png';
import archerImg from '../assets/textures/units/archer-faction.png';
import slingerImg from '../assets/textures/units/slinger-faction.png';
import axemanImg from '../assets/textures/units/axeman-faction.png';
import hopliteImg from '../assets/textures/units/hoplite-faction.png';
import chariotImg from '../assets/textures/units/chariot-faction.png';
import ramImg from '../assets/textures/units/ram-faction.png';
import unitIconsImg from '../assets/textures/unit-icons.png';
import villagerUnitImg from '../assets/textures/units/villager.png';
import villagerSouthImg from '../assets/textures/units/villager-south.png';
import villagerNorthImg from '../assets/textures/units/villager-north.png';
import villagerEastImg from '../assets/textures/units/villager-east.png';
import villagerWestImg from '../assets/textures/units/villager-west.png';
import civilianAtlasImg from '../assets/textures/generated/civilian-atlas.png';
import { EVENTS, INITIAL_RESOURCES, MAP_SIZES, BUILDINGS, FACTION_COLORS, AGE_CONFIGS, getNextAge, SEASON_CONFIG, SEASON_ORDER, TECH_DEFS, GOLD_MINE_RESPAWN_MS, DOMINANCE_CONTROL_THRESHOLD, DOMINANCE_HOLD_TIME_MS, DOMINANCE_MIN_BUILDINGS, DEFAULT_MAP_SEED, DEFAULT_MAP_PRESET, CASTLE_GARRISON_RANGE, CASTLE_GARRISON_DAMAGE_PER_UNIT, STRESS_RENDER_INTERVAL } from '../constants';

import { advanceTrainQueue, cancelLastTrain, enqueueTrain, getTrainShortfall, isTrainBlocked, UNIT_TRAIN_COST, type TrainJob } from './systems/TrainingQueue';
import { BuildingType, FactionType, Resources, UnitType, MapMode, MapSize, MapPreset, FormationType, UnitStance, Age, Season, TechId, GameResult, VictoryType, GameUnit } from '../types';
import { isoElevDepth, toIso, toIsoElevInto, type Point2D } from './utils/iso';
import { SpatialHash } from './utils/SpatialHash';
import { GameStateService } from './runtime/GameStateService';
import { EntityRegistryService } from './runtime/EntityRegistryService';
import { SystemRegistry } from './runtime/SystemRegistry';
import { DefaultGameContext } from './runtime/GameContext';
import type { GameContext } from './runtime/GameContext';
import { Pathfinder } from './systems/Pathfinder';
import { EntityFactory } from './systems/EntityFactory';
import { EconomySystem } from './systems/EconomySystem';
import { UnitSystem } from './systems/UnitSystem';
import { BuildingManager } from './systems/BuildingManager';
import { InputManager } from './systems/InputManager';
import { InfiniteMapSystem } from './systems/InfiniteMapSystem';
import { FogOfWarSystem } from './systems/FogOfWarSystem';
import { EnemyAISystem } from './systems/EnemyAISystem';
import { MinimapSystem } from './systems/MinimapSystem';
import { SquadSystem } from './systems/SquadSystem';
import { MapGenerationSystem } from './systems/MapGenerationSystem';
import { CullingSystem } from './systems/CullingSystem';
import { FeedbackSystem } from './systems/FeedbackSystem';
import { AtmosphericSystem } from './systems/AtmosphericSystem';
import { DayNightSystem } from './systems/DayNightSystem';
import { VillagerSystem } from './systems/VillagerSystem';
import { AnimalSystem } from './systems/AnimalSystem';
import { ProceduralSoundSystem } from './systems/ProceduralSoundSystem';
import { ClashSystem } from './systems/ClashSystem';
import { TerrainSystem } from './systems/TerrainSystem';
import { ResearchManager } from './systems/ResearchManager';
import { AmbientPopulationSystem } from './systems/AmbientPopulationSystem';
import { LiquidCombatSystem } from './systems/LiquidCombatSystem';
import { serializeGame, saveToLocalStorage, loadFromLocalStorage, deserializeGame, isPendingLoad, clearPendingLoad } from './systems/SaveSystem';
import { shouldAdvancePostMatchWorld } from './runtime/postMatchWorldGate';
import { createMainSceneSimulationBridge } from './runtime/MainSceneSimulationBridge';
import type { SimulationRuntimeHost } from './runtime/SimulationRuntimeHost';
import { createMainSceneWorldBridge } from './runtime/MainSceneWorldBridge';
import type { WorldRuntimeHost } from './runtime/WorldRuntimeHost';
import { createMainSceneProgressionBridge } from './runtime/MainSceneProgressionBridge';
import type { ProgressionRuntimeHost } from './runtime/ProgressionRuntimeHost';
import { WorldBootstrap } from './bootstrap/WorldBootstrap';
import { rendererSupportsBitmapMask } from './utils/rendererSupport';

export class MainScene extends Phaser.Scene {


  // Game State
  public gameState!: GameStateService;
  public gameContext!: GameContext<MainScene>;
  // Phase 8 (A1): group/hash and system ownership lives in dedicated registries,
  // exposed back through delegating accessors below to keep the legacy API.
  private _entities: EntityRegistryService | null = null;
  private _systems: SystemRegistry | null = null;

  private get entities(): EntityRegistryService {
    return (this._entities ??= new EntityRegistryService());
  }

  private get systems(): SystemRegistry {
    return (this._systems ??= new SystemRegistry());
  }

  public getGameContext(): GameContext<MainScene> {
    return (this.gameContext ??= new DefaultGameContext<MainScene>({
      state: this.gameState,
      entities: this.entities,
      systems: this.systems,
      events: this.events,
      scene: this,
    }));
  }
  // Phase 8 (A1): resources are owned by GameStateService. The accessor keeps
  // the legacy `scene.resources` read/write API; `_resources` is only the
  // bootstrap seed used before `create()` builds the service.
  private _resources: Resources = { ...INITIAL_RESOURCES };
  public get resources(): Resources {
    return this.gameState ? this.gameState.getResources() : this._resources;
  }
  public set resources(value: Resources) {
    if (this.gameState) {
      this.gameState.setResources(value);
    } else {
      this._resources = { ...value };
    }
  }
  // Phase 8 (A3): population migrated into GameStateService (lenient clamp to 0
  // so kill/release/death decrements can never produce a negative count).
  private _population = 0;
  public get population(): number {
    return this.gameState ? this.gameState.getSnapshot().population : this._population;
  }
  public set population(value: number) {
    if (this.gameState) {
      this.gameState.setPopulationClamped(value);
      this._population = this.gameState.getSnapshot().population;
    } else {
      this._population = Math.max(0, Math.floor(value));
    }
  }
  // Phase 8 (A3): maxPopulation migrated into GameStateService guarded mutators,
  // keeping the `scene.maxPopulation` read/write API unchanged.
  private _maxPopulation = 10;
  public get maxPopulation(): number {
    return this.gameState ? this.gameState.getSnapshot().maxPopulation : this._maxPopulation;
  }
  public set maxPopulation(value: number) {
    if (this.gameState) {
      this.gameState.setMaxPopulation(value);
      this._maxPopulation = this.gameState.getSnapshot().maxPopulation;
    } else {
      this._maxPopulation = Math.max(0, Math.floor(value));
    }
  }
  // Phase 8 (A3): happiness migrated into GameStateService guarded mutators
  // (clamp [0,100]) while keeping the `scene.happiness` read/write API.
  private _happiness = 100;
  public get happiness(): number {
    return this.gameState ? this.gameState.getSnapshot().happiness : this._happiness;
  }
  public set happiness(value: number) {
    if (this.gameState) {
      this.gameState.setHappiness(value);
      this._happiness = this.gameState.getSnapshot().happiness;
    } else {
      this._happiness = Math.max(0, Math.min(100, value));
    }
  }
  // Phase 8 (A3): taxRate is migrated into GameStateService guarded mutators.
  // The public accessor preserves the existing `scene.taxRate` read/write API
  // for systems and tests while the authoritative state and clamping live in
  // the service (a progressive, one-field migration).
  private _taxRate: number = 0;
  public get taxRate(): number {
    return this.gameState ? this.gameState.getSnapshot().taxRate : this._taxRate;
  }
  public set taxRate(value: number) {
    if (this.gameState) {
      this.gameState.setTaxRate(value);
      this._taxRate = this.gameState.getSnapshot().taxRate;
    } else {
      this._taxRate = Math.max(0, Math.min(5, Math.floor(value)));
    }
  }

  public get faction(): FactionType {
    return this.gameState ? this.gameState.getSnapshot().faction : this._faction;
  }
  public set faction(value: FactionType) {
    if (this.gameState) {
      this.gameState.setFaction(value);
      this._faction = this.gameState.getSnapshot().faction;
    } else {
      this._faction = value;
    }
  }
  private _faction: FactionType = FactionType.ROMANS;

  public get enemyFaction(): FactionType {
    return this.gameState ? this.gameState.getSnapshot().enemyFaction : this._enemyFaction;
  }
  public set enemyFaction(value: FactionType) {
    if (this.gameState) {
      this.gameState.setEnemyFaction(value);
      this._enemyFaction = this.gameState.getSnapshot().enemyFaction;
    } else {
      this._enemyFaction = value;
    }
  }
  private _enemyFaction: FactionType = FactionType.GAULS; // Default Fallback

  public get mapMode(): MapMode {
    return this.gameState ? this.gameState.getSnapshot().mapMode : this._mapMode;
  }
  public set mapMode(value: MapMode) {
    if (this.gameState) {
      this.gameState.setMapMode(value);
      this._mapMode = this.gameState.getSnapshot().mapMode;
    } else {
      this._mapMode = value;
    }
  }
  private _mapMode: MapMode = MapMode.FIXED;

  public get mapWidth(): number {
    return this.gameState ? this.gameState.getSnapshot().mapWidth : this._mapWidth;
  }
  public set mapWidth(value: number) {
    if (this.gameState) {
      this.gameState.setMapWidth(value);
      this._mapWidth = this.gameState.getSnapshot().mapWidth;
    } else {
      this._mapWidth = value;
    }
  }
  private _mapWidth: number = 2048;

  public get mapHeight(): number {
    return this.gameState ? this.gameState.getSnapshot().mapHeight : this._mapHeight;
  }
  public set mapHeight(value: number) {
    if (this.gameState) {
      this.gameState.setMapHeight(value);
      this._mapHeight = this.gameState.getSnapshot().mapHeight;
    } else {
      this._mapHeight = value;
    }
  }
  private _mapHeight: number = 2048;

  public get bloomIntensity(): number {
    return this.gameState ? this.gameState.getSnapshot().bloomIntensity : this._bloomIntensity;
  }
  public set bloomIntensity(value: number) {
    if (this.gameState) {
      this.gameState.setBloomIntensity(value);
      this._bloomIntensity = this.gameState.getSnapshot().bloomIntensity;
    } else {
      this._bloomIntensity = value;
    }
  }
  private _bloomIntensity: number = 1.0;

  public get isFowEnabled(): boolean {
    return this.gameState ? this.gameState.getSnapshot().isFowEnabled : this._isFowEnabled;
  }
  public set isFowEnabled(value: boolean) {
    if (this.gameState) {
      this.gameState.setIsFowEnabled(value);
      this._isFowEnabled = this.gameState.getSnapshot().isFowEnabled;
    } else {
      this._isFowEnabled = value;
    }
  }
  private _isFowEnabled: boolean = true;

  // Water animation control (A/B measurement — not a completed FPS fix)
  public get waterAnimationEnabled(): boolean {
    return this.gameState ? this.gameState.getSnapshot().waterAnimationEnabled : this._waterAnimationEnabled;
  }
  public set waterAnimationEnabled(value: boolean) {
    if (this.gameState) {
      this.gameState.setWaterAnimationEnabled(value);
      this._waterAnimationEnabled = this.gameState.getSnapshot().waterAnimationEnabled;
    } else {
      this._waterAnimationEnabled = value;
    }
  }
  private _waterAnimationEnabled: boolean = true;

  /** Player-facing graphics quality (null in stress harness scenes, which manage layers themselves). */
  public graphicsQuality: GraphicsQualityController | null = null;

  /**
   * The grain overlay spans the whole map and the shoreline foam is a
   * bitmap-masked container (a stencil pass per frame); hiding them removes
   * that fill/stencil cost, not just their animation. On a software rasteriser
   * the masked foam alone cost seconds per frame and collapsed sim speed (#378).
   */
  public setWaterSurfaceEnabled(enabled: boolean): void {
    this.waterAnimationEnabled = enabled;
    this.waterWaveSprite?.setVisible(enabled);
    this.waterFoamLayer?.setVisible(enabled);
  }

  // Age System
  public get currentAge(): Age {
    return this.gameState ? this.gameState.getSnapshot().currentAge : this._currentAge;
  }
  public set currentAge(value: Age) {
    if (this.gameState) {
      this.gameState.setCurrentAge(value);
      this._currentAge = this.gameState.getSnapshot().currentAge;
    } else {
      this._currentAge = value;
    }
  }
  private _currentAge: Age = Age.VILLAGE;

  public get ageProgress(): number {
    return this.gameState ? this.gameState.getSnapshot().ageProgress : this._ageProgress;
  }
  public set ageProgress(value: number) {
    if (this.gameState) {
      this.gameState.setAgeProgress(value);
      this._ageProgress = this.gameState.getSnapshot().ageProgress;
    } else {
      this._ageProgress = value;
    }
  }
  private _ageProgress: number = 0; // 0–1 during advancement

  public get isAdvancing(): boolean {
    return this.gameState ? this.gameState.getSnapshot().isAdvancing : this._isAdvancing;
  }
  public set isAdvancing(value: boolean) {
    if (this.gameState) {
      this.gameState.setIsAdvancing(value);
      this._isAdvancing = this.gameState.getSnapshot().isAdvancing;
    } else {
      this._isAdvancing = value;
    }
  }
  private _isAdvancing: boolean = false;

  public get nextAge(): Age | null {
    return this.gameState ? this.gameState.getSnapshot().nextAge : this._nextAge;
  }
  public set nextAge(value: Age | null) {
    if (this.gameState) {
      this.gameState.setNextAge(value);
      this._nextAge = this.gameState.getSnapshot().nextAge;
    } else {
      this._nextAge = value;
    }
  }
  private _nextAge: Age | null = null;

  // Win/Lose Conditions
  public get gameResult(): GameResult {
    return this.gameState ? this.gameState.getSnapshot().gameResult : this._gameResult;
  }
  public set gameResult(value: GameResult) {
    if (this.gameState) {
      this.gameState.setGameResult(value);
      this._gameResult = this.gameState.getSnapshot().gameResult;
    } else {
      this._gameResult = value;
    }
  }
  private _gameResult: GameResult = GameResult.PLAYING;

  private lastWinLoseCheckTime: number = 0;

  public get dominanceProgress(): number {
    return this.gameState ? this.gameState.getSnapshot().dominanceProgress : this._dominanceProgress;
  }
  public set dominanceProgress(value: number) {
    if (this.gameState) {
      this.gameState.setDominanceProgress(value);
      this._dominanceProgress = this.gameState.getSnapshot().dominanceProgress;
    } else {
      this._dominanceProgress = value;
    }
  }
  private _dominanceProgress: number = 0; // 0 to DOMINANCE_HOLD_TIME_MS, how long player has held ≥60%

  public get playerTerritoryPercent(): number {
    return this.gameState ? this.gameState.getSnapshot().playerTerritoryPercent : this._playerTerritoryPercent;
  }
  public set playerTerritoryPercent(value: number) {
    if (this.gameState) {
      this.gameState.setPlayerTerritoryPercent(value);
      this._playerTerritoryPercent = this.gameState.getSnapshot().playerTerritoryPercent;
    } else {
      this._playerTerritoryPercent = value;
    }
  }
  private _playerTerritoryPercent: number = 0; // Current % controlled (0–1)

  public get victoryType(): VictoryType {
    return this.gameState ? this.gameState.getSnapshot().victoryType : this._victoryType;
  }
  public set victoryType(value: VictoryType) {
    if (this.gameState) {
      this.gameState.setVictoryType(value);
      this._victoryType = this.gameState.getSnapshot().victoryType;
    } else {
      this._victoryType = value;
    }
  }
  private _victoryType: VictoryType = VictoryType.CONQUEST;

  // Diplomacy
  public get peacefulMode(): boolean {
    return this.gameState ? this.gameState.getSnapshot().peacefulMode : this._peacefulMode;
  }
  public set peacefulMode(value: boolean) {
    if (this.gameState) {
      this.gameState.setPeacefulMode(value);
      this._peacefulMode = this.gameState.getSnapshot().peacefulMode;
    } else {
      this._peacefulMode = value;
    }
  }
  private _peacefulMode: boolean = false;

  public get treatyLength(): number {
    return this.gameState ? this.gameState.getSnapshot().treatyLength : this._treatyLength;
  }
  public set treatyLength(value: number) {
    if (this.gameState) {
      this.gameState.setTreatyLength(value);
      this._treatyLength = this.gameState.getSnapshot().treatyLength;
    } else {
      this._treatyLength = value;
    }
  }
  private _treatyLength: number = 0; // ms

  public get aiDisabled(): boolean {
    return this.gameState ? this.gameState.getSnapshot().aiDisabled : this._aiDisabled;
  }
  public set aiDisabled(value: boolean) {
    if (this.gameState) {
      this.gameState.setAiDisabled(value);
      this._aiDisabled = this.gameState.getSnapshot().aiDisabled;
    } else {
      this._aiDisabled = value;
    }
  }
  private _aiDisabled: boolean = false;

  // Map Seed
  public get mapSeed(): number {
    return this.gameState ? this.gameState.getSnapshot().mapSeed : this._mapSeed;
  }
  public set mapSeed(value: number) {
    if (this.gameState) {
      this.gameState.setMapSeed(value);
      this._mapSeed = this.gameState.getSnapshot().mapSeed;
    } else {
      this._mapSeed = value;
    }
  }
  private _mapSeed: number = 0;

  // Map Preset
  public get mapPreset(): MapPreset {
    return this.gameState ? this.gameState.getSnapshot().mapPreset : this._mapPreset;
  }
  public set mapPreset(value: MapPreset) {
    if (this.gameState) {
      this.gameState.setMapPreset(value);
      this._mapPreset = this.gameState.getSnapshot().mapPreset;
    } else {
      this._mapPreset = value;
    }
  }
  private _mapPreset: MapPreset = MapPreset.STANDARD;

  // Debug
  public get debugMode(): boolean {
    return this.gameState ? this.gameState.getSnapshot().debugMode : this._debugMode;
  }
  public set debugMode(value: boolean) {
    if (this.gameState) {
      this.gameState.setDebugMode(value);
      this._debugMode = this.gameState.getSnapshot().debugMode;
    } else {
      this._debugMode = value;
    }
  }
  private _debugMode: boolean = false;

  public get showUnitIndicators(): boolean {
    return this.gameState ? this.gameState.getSnapshot().showUnitIndicators : this._showUnitIndicators;
  }
  public set showUnitIndicators(value: boolean) {
    if (this.gameState) {
      this.gameState.setShowUnitIndicators(value);
      this._showUnitIndicators = this.gameState.getSnapshot().showUnitIndicators;
    } else {
      this._showUnitIndicators = value;
    }
  }
  private _showUnitIndicators: boolean = true;

  private debugText!: Phaser.GameObjects.Text;

  // Game Speed & Time
  public get gameSpeed(): number {
    return this.gameState ? this.gameState.getSnapshot().gameSpeed : this._gameSpeed;
  }
  public set gameSpeed(value: number) {
    if (this.gameState) {
      this.gameState.setGameSpeed(value);
      this._gameSpeed = this.gameState.getSnapshot().gameSpeed;
    } else {
      this._gameSpeed = value;
    }
  }
  private _gameSpeed: number = 1;

  public get isPaused(): boolean {
    return this.gameState ? this.gameState.getSnapshot().isPaused : this._isPaused;
  }
  public set isPaused(value: boolean) {
    if (this.gameState) {
      this.gameState.setIsPaused(value);
      this._isPaused = this.gameState.getSnapshot().isPaused;
    } else {
      this._isPaused = value;
    }
  }
  private _isPaused: boolean = false;

  public get gameTime(): number {
    return this.gameState ? this.gameState.getSnapshot().gameTime : this._gameTime;
  }
  public set gameTime(value: number) {
    if (this.gameState) {
      this.gameState.setGameTime(value);
      this._gameTime = this.gameState.getSnapshot().gameTime;
    } else {
      this._gameTime = value;
    }
  }
  private _gameTime: number = 0;

  // Seasonal Clock
  public get currentSeason(): Season {
    return (this.gameState ? this.gameState.getSnapshot().currentSeason : this._currentSeason) as Season;
  }
  public set currentSeason(value: Season) {
    if (this.gameState) {
      this.gameState.setCurrentSeason(value);
      this._currentSeason = this.gameState.getSnapshot().currentSeason;
    } else {
      this._currentSeason = value;
    }
  }
  private _currentSeason: Season = Season.SUMMER;

  public get seasonTimer(): number {
    return this.gameState ? this.gameState.getSnapshot().seasonTimer : this._seasonTimer;
  }
  public set seasonTimer(value: number) {
    if (this.gameState) {
      this.gameState.setSeasonTimer(value);
      this._seasonTimer = this.gameState.getSnapshot().seasonTimer;
    } else {
      this._seasonTimer = value;
    }
  }
  private _seasonTimer: number = 0;
  private lastAnimalCallTime: number = 0;
  public minimapClickHandler: ((e: Event) => void) | null = null;
  public _preRenderHandler?: () => void;
  public _postRenderHandler?: () => void;
  // Phaser's global emitter types callbacks as `Function`/`any`; keep the
  // tracking tuple tolerant so arbitrary event payload signatures remain valid.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
  private registeredGameEvents: Array<{ event: string | symbol; fn: Function; context?: unknown }> = [];
  private _isShuttingDown = false;

  // Core Groups
  public get units(): Phaser.GameObjects.Group { return this.entities.units!; }
  public set units(value: Phaser.GameObjects.Group) { this.entities.units = value; }
  public get buildings(): Phaser.GameObjects.Group { return this.entities.buildings!; }
  public set buildings(value: Phaser.GameObjects.Group) { this.entities.buildings = value; }
  public get trees(): Phaser.GameObjects.Group { return this.entities.trees!; }
  public set trees(value: Phaser.GameObjects.Group) { this.entities.trees = value; }
  public fertileZones: Phaser.Geom.Circle[] = [];

  // Rendering Layer (for PostFX)
  public worldLayer!: Phaser.GameObjects.Layer;

  // Ground Layer
  public groundLayer!: Phaser.GameObjects.TileSprite;
  public readonly groundScale = 0.08;
  private _lastGroundCamScrollX = Number.NaN;
  private _lastGroundCamScrollY = Number.NaN;
  private _lastGroundCamZoom = Number.NaN;
  private _lastGroundCamWidth = Number.NaN;
  private _lastGroundCamHeight = Number.NaN;
  private _groundTopLeft?: Phaser.Math.Vector2;
  private _groundBottomRight?: Phaser.Math.Vector2;
  private _syncIsoScratch?: Point2D;

  // Systems
  public get pathfinder(): Pathfinder { return this.systems.pathfinder; }
  public set pathfinder(value: Pathfinder) { this.systems.pathfinder = value; }
  public get treeSpatialHash(): SpatialHash { return this.entities.treeSpatialHash!; }
  public set treeSpatialHash(value: SpatialHash) { this.entities.treeSpatialHash = value; }
  public get unitSpatialHash(): SpatialHash { return this.entities.unitSpatialHash!; }
  public set unitSpatialHash(value: SpatialHash) { this.entities.unitSpatialHash = value; }
  public get entityFactory(): EntityFactory { return this.systems.entityFactory; }
  public set entityFactory(value: EntityFactory) { this.systems.entityFactory = value; }
  public get economySystem(): EconomySystem { return this.systems.economySystem; }
  public set economySystem(value: EconomySystem) { this.systems.economySystem = value; }
  public get unitSystem(): UnitSystem { return this.systems.unitSystem; }
  public set unitSystem(value: UnitSystem) { this.systems.unitSystem = value; }
  public get buildingManager(): BuildingManager { return this.systems.buildingManager; }
  public set buildingManager(value: BuildingManager) { this.systems.buildingManager = value; }
  public get inputManager(): InputManager { return this.systems.inputManager; }
  public set inputManager(value: InputManager) { this.systems.inputManager = value; }
  public get infiniteMapSystem(): InfiniteMapSystem { return this.systems.infiniteMapSystem; }
  public set infiniteMapSystem(value: InfiniteMapSystem) { this.systems.infiniteMapSystem = value; }
  public get fogOfWar(): FogOfWarSystem | null { return this.systems.fogOfWar; }
  public set fogOfWar(value: FogOfWarSystem | null) { this.systems.fogOfWar = value; }
  public get enemyAI(): EnemyAISystem { return this.systems.enemyAI; }
  public set enemyAI(value: EnemyAISystem) { this.systems.enemyAI = value; }
  public get minimapSystem(): MinimapSystem { return this.systems.minimapSystem; }
  public set minimapSystem(value: MinimapSystem) { this.systems.minimapSystem = value; }
  public get squadSystem(): SquadSystem { return this.systems.squadSystem; }
  public set squadSystem(value: SquadSystem) { this.systems.squadSystem = value; }
  public get mapGenerationSystem(): MapGenerationSystem { return this.systems.mapGenerationSystem; }
  public set mapGenerationSystem(value: MapGenerationSystem) { this.systems.mapGenerationSystem = value; }
  public get cullingSystem(): CullingSystem { return this.systems.cullingSystem; }
  public set cullingSystem(value: CullingSystem) { this.systems.cullingSystem = value; }
  public get feedbackSystem(): FeedbackSystem { return this.systems.feedbackSystem; }
  public set feedbackSystem(value: FeedbackSystem) { this.systems.feedbackSystem = value; }
  public get atmosphericSystem(): AtmosphericSystem { return this.systems.atmosphericSystem; }
  public set atmosphericSystem(value: AtmosphericSystem) { this.systems.atmosphericSystem = value; }
  public get dayNightSystem(): DayNightSystem { return this.systems.dayNightSystem; }
  public set dayNightSystem(value: DayNightSystem) { this.systems.dayNightSystem = value; }
  public get villagerSystem(): VillagerSystem { return this.systems.villagerSystem; }
  public set villagerSystem(value: VillagerSystem) { this.systems.villagerSystem = value; }
  public get animalSystem(): AnimalSystem { return this.systems.animalSystem; }
  public set animalSystem(value: AnimalSystem) { this.systems.animalSystem = value; }
  public get proceduralSound(): ProceduralSoundSystem { return this.systems.proceduralSound; }
  public set proceduralSound(value: ProceduralSoundSystem) { this.systems.proceduralSound = value; }
  public get ambientSystem(): AmbientPopulationSystem { return this.systems.ambientSystem; }
  public set ambientSystem(value: AmbientPopulationSystem) { this.systems.ambientSystem = value; }
  public get clashSystem(): ClashSystem { return this.systems.clashSystem; }
  public set clashSystem(value: ClashSystem) { this.systems.clashSystem = value; }
  public get terrainSystem(): TerrainSystem { return this.systems.terrainSystem; }
  public set terrainSystem(value: TerrainSystem) { this.systems.terrainSystem = value; }
  // Simulation runtime adapter — owns the per-frame simulation pipeline
  private simulationHost: SimulationRuntimeHost | null = null;
  public get researchManager(): ResearchManager { return this.systems.researchManager; }
  public set researchManager(value: ResearchManager) { this.systems.researchManager = value; }
  // World runtime adapter — owns the per-frame world/environment pipeline
  private worldHost: WorldRuntimeHost | null = null;
  // Progression runtime adapter — owns the time-based economy/progression ticks
  private progressionHost: ProgressionRuntimeHost | null = null;
  public get liquidCombat(): LiquidCombatSystem { return this.systems.liquidCombat; }
  public set liquidCombat(value: LiquidCombatSystem) { this.systems.liquidCombat = value; }
  // Water layer (FIXED map only). Null in INFINITE mode so update() no-ops.
  private waterDepthSprite: Phaser.GameObjects.Sprite | null = null;
  private waterWaveSprite: Phaser.GameObjects.TileSprite | null = null;
  private waterFoamLayer: Phaser.GameObjects.Container | null = null;
  private waterMaskBounds: Phaser.Geom.Rectangle | null = null;
  private waterAnimFrame: number = 0;

  // Precomputed spatial data for shore chains (normals + phase offsets)
  private waterShoreChainData: { px: number; py: number; nx: number; ny: number; ph1: number; ph2: number }[][] = [];

  public get uiGroup(): Phaser.GameObjects.Group { return this.entities.uiGroup!; }
  public set uiGroup(value: Phaser.GameObjects.Group) { this.entities.uiGroup = value; }
  public uiCamera!: Phaser.Cameras.Scene2D.Camera;

  public get treeVisuals(): Phaser.GameObjects.Group { return this.entities.treeVisuals!; } // Pool for tree visuals
  public set treeVisuals(value: Phaser.GameObjects.Group) { this.entities.treeVisuals = value; }
  public get worldVisuals(): Phaser.GameObjects.Group { return this.entities.worldVisuals!; } // General visuals
  public set worldVisuals(value: Phaser.GameObjects.Group) { this.entities.worldVisuals = value; }

  // Input Keys
  public cursors!: Phaser.Types.Input.Keyboard.CursorKeys;
  public wasd!: {
    W: Phaser.Input.Keyboard.Key;
    A: Phaser.Input.Keyboard.Key;
    S: Phaser.Input.Keyboard.Key;
    D: Phaser.Input.Keyboard.Key;
  };

  public getFactionColor(owner: number): number {
    if (owner === 0) return FACTION_COLORS[this.faction];
    if (owner === 1) return FACTION_COLORS[this.enemyFaction];
    return 0xffffff;
  }

  public getAmbientCitizenCount(): number {
    return this.ambientSystem?.getCitizenCount() ?? 0;
  }

  /**
   * Single source of truth for game speed / pause application.
   *
   * POLICY (T1):
   * - `gameSpeed` is the ONLY simulation multiplier. `update()` computes
   *   `dt = delta * gameSpeed`, and every advance (economy, AI, units) already
   *   consumes that `dt`. It stays a normal positive number (0.5–3).
   * - Pause is an explicit `isPaused` branch, never `gameSpeed = 0`. No code
   *   path may compute `1 / gameSpeed` for physics.
   * - `physics.world.timeScale` is clamped at `1/max(gameSpeed, 0.1)`. Arcade
   *   physics integrates body velocity on the fixed-step clock, so its
   *   timeScale must be the reciprocal of the sim multiplier to track the
   *   scaled `dt`; dividing by zero is impossible because of the clamp.
   * - `tweens.timeScale` equals the sim scale (direct multiplier) so UI tweens
   *   share the same perceived speed; it drops to 0 while paused.
   */
  public setGameSpeed(speed: number): void {
    this.gameSpeed = Number.isFinite(speed) && speed > 0 ? speed : 1;
    if (this.isPaused) {
      this.setPaused(false);
    } else {
      this.applyGameSpeedScales();
    }
  }

  public setPaused(paused: boolean): void {
    if (this.isPaused === paused) return;
    this.isPaused = paused;
    if (this.physics?.world) {
      if (paused) {
        this.physics.world.pause();
      } else {
        this.physics.world.resume();
      }
    }
    this.applyGameSpeedScales();
  }

  public togglePause(): void {
    this.setPaused(!this.isPaused);
  }

  public applyGameSpeedScales(): void {
    // IMPORTANT: physics timeScale is the reciprocal of the sim multiplier and
    // is clamped so a paused/0-speed world can never produce Infinity/NaN.
    if (this.physics?.world) {
      this.physics.world.timeScale = Math.min(10, 1 / Math.max(this.gameSpeed, 0.1));
    }
    if (this.tweens) {
      this.tweens.timeScale = this.isPaused ? 0 : this.gameSpeed;
    }
  }

  /**
   * Tracks a `game.events` registration so shutdown() can remove it and
   * scene restarts never accumulate duplicate global handlers (A2).
   */
  // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
  public registerGameEvent(event: string | symbol, fn: Function, context?: unknown): void {
    this.game?.events?.on(event, fn, context);
    this.registeredGameEvents.push({ event, fn, context });
  }

  private clearGameEvents(): void {
    const events = this.game?.events;
    if (!events) { this.registeredGameEvents.length = 0; return; }
    for (const reg of this.registeredGameEvents) {
      events.off(reg.event, reg.fn, reg.context);
    }
    this.registeredGameEvents.length = 0;
  }

  public shutdown(): void {
    if (this._isShuttingDown) return;
    this._isShuttingDown = true;

    this.clearGameEvents();

    if (this.game?.renderer?.off) {
      if (this._preRenderHandler) this.game.renderer.off('prerender', this._preRenderHandler);
      if (this._postRenderHandler) this.game.renderer.off('postrender', this._postRenderHandler);
    }
    this._preRenderHandler = undefined;
    this._postRenderHandler = undefined;

    if (this.minimapClickHandler) {
      window.removeEventListener('minimap-click-ui', this.minimapClickHandler);
      this.minimapClickHandler = null;
    }

    this.proceduralSound?.destroy();
    this.clashSystem?.destroy();
    (this.atmosphericSystem as { destroy?: () => void } | undefined)?.destroy?.();
  }

  constructor() {
    super('MainScene');
  }

  preload() {
    // The fog shroud material is generated procedurally by FogOfWarSystem
    // (`createFogCloudsTexture`), removing the only external texture load.
    // Dispatch progress to React
    this.load.on('progress', (value: number) => {
      window.dispatchEvent(new CustomEvent('game-load-progress', { detail: value }));
    });

    this.load.on('complete', () => {
      window.dispatchEvent(new CustomEvent('game-load-complete'));
    });

    this.load.image('ground', groundImg);
    this.load.image('lumber', lumberImg);
    this.load.image('townhall', townhallImg);
    this.load.image('field', fieldImg);
    this.load.image('flare', flareImg);
    this.load.image('tree', treeImg);
    this.load.image('stump', stumpImg);
    this.load.image('terrain_sand', TERRAIN_BIOME_TEXTURES.terrain_sand);
    this.load.image('terrain_swamp', TERRAIN_BIOME_TEXTURES.terrain_swamp);
    this.load.image('terrain_grass', TERRAIN_BIOME_TEXTURES.terrain_grass);
    // Unit sprites (48x48, white base for faction tinting)
    this.load.image('unit_pikesman', pikesmanImg);
    this.load.image('unit_cavalry', cavalryImg);
    this.load.image('unit_legion', legionImg);
    this.load.image('unit_archer', archerImg);
    this.load.image('unit_slinger', slingerImg);
    this.load.image('unit_axeman', axemanImg);
    this.load.image('unit_hoplite', hopliteImg);
    this.load.image('unit_chariot', chariotImg);
    this.load.image('unit_ram', ramImg);
    this.load.spritesheet('unit-icons', unitIconsImg, { frameWidth: 48, frameHeight: 48 });
    this.load.image('unit_villager', villagerUnitImg);
    this.load.image('villager_south', villagerSouthImg);
    this.load.image('villager_north', villagerNorthImg);
    this.load.image('villager_east', villagerEastImg);
    this.load.image('villager_west', villagerWestImg);
    this.load.image('civilian-atlas', civilianAtlasImg);
    this.load.image('terrain_jungle', TERRAIN_BIOME_TEXTURES.terrain_jungle);
    this.load.image('terrain_forest', TERRAIN_BIOME_TEXTURES.terrain_forest);
    this.load.image('terrain_tundra', TERRAIN_BIOME_TEXTURES.terrain_tundra);
    this.load.image('terrain_scrub', TERRAIN_BIOME_TEXTURES.terrain_scrub);
    this.load.image('terrain_stone', TERRAIN_BIOME_TEXTURES.terrain_stone);
    this.load.image('house', houseImg);
    this.load.image('barracks', barracksImg);
    this.load.image('lodge', lodgeImg);
    this.load.image('bonfire', bonfireImg);
    this.load.image('park', parkImg);
    this.load.image('tavern', CIVIC_BUILDING_SPRITES.tavern);
    this.load.image('bathhouse', CIVIC_BUILDING_SPRITES.bathhouse);
    this.load.image('amphitheater', CIVIC_BUILDING_SPRITES.amphitheater);
    this.load.image('market', marketImg);
    this.load.image('cathedral', cathedralImg);
    this.load.image('castle', castleImg);
    this.load.image('wall', wallImg);

    this.load.image('waterFoam', waterFoamImg);
  }

  public stressTestConfig: { unitCount?: number; enableEnemies?: boolean; city?: boolean; density?: 'high' | 'medium' | 'low' } | null = null;


  init(data: { faction?: FactionType, mapMode?: MapMode, fowEnabled?: boolean, peacefulMode?: boolean, treatyLength?: number, mapSize?: MapSize, aiDisabled?: boolean, stressTestConfig?: { unitCount?: number; enableEnemies?: boolean; city?: boolean; density?: 'high' | 'medium' | 'low' } | null, mapSeed?: number, mapPreset?: MapPreset }) {
    this.waterAnimationEnabled = true;
    this.faction = data.faction || FactionType.ROMANS;
    this.mapMode = data.mapMode || MapMode.FIXED;

    this.isFowEnabled = data.fowEnabled !== undefined ? data.fowEnabled : true;
    this.peacefulMode = data.peacefulMode === true;
    // URL param auto-trigger: ?stress=500 or ?stress=1000 for headless testing
    // Optional: ?enableEnemies=true to enable combat in stress mode
    if (!this.stressTestConfig && typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const stressParam = params.get('stress');
      const enableEnemies = params.get('enableEnemies') === 'true' || params.get('enemies') === 'true';
      if (stressParam === 'city') {
        const requestedDensity = params.get('density');
        const density = requestedDensity === 'low' || requestedDensity === 'medium' || requestedDensity === 'high'
          ? requestedDensity
          : 'high';
        this.stressTestConfig = { city: true, density, unitCount: 0 };
      } else {
        const stressCount = parseInt(stressParam || '0', 10);
        if (stressCount > 0) {
          this.stressTestConfig = { unitCount: stressCount, enableEnemies };
        }
      }
    }

    // Stress test with combat: override peaceful mode to ensure enemies fight
    if (this.stressTestConfig && this.stressTestConfig.enableEnemies) {
      this.peacefulMode = false;
    }

    // Pick a random enemy faction that is NOT the player's faction
    const allFactions = Object.values(FactionType) as FactionType[];
    const available = allFactions.filter((f) => f !== this.faction);
    this.enemyFaction = available[Phaser.Math.Between(0, available.length - 1)];

    if (this.mapMode === MapMode.FIXED) {
      const sizePx = MAP_SIZES[(data.mapSize || MapSize.MEDIUM) as MapSize];
      this.mapWidth = sizePx;
      this.mapHeight = sizePx;
    } else {
      this.mapWidth = 2048;
      this.mapHeight = 2048;
    }
    if (this.gameState) {
      this.gameState.setResources({ ...INITIAL_RESOURCES });
    } else {
      this._resources = { ...INITIAL_RESOURCES };
    }
    this.population = 0;
    this.maxPopulation = 8;
    this.happiness = 100;
    this.taxRate = 0;
    // Fresh sessions always start at 1x. Saved games restore their own speed in
    // SaveSystem after init, so a non-default session speed never leaks forward.
    this.gameSpeed = 1;
    this.isPaused = false;
    this._isShuttingDown = false;
    this.registeredGameEvents = [];
    this.aiDisabled = data.aiDisabled === true;
    this.currentAge = Age.VILLAGE;
    this.ageProgress = 0;
    this.isAdvancing = false;
    this.nextAge = null;
    this.gameResult = GameResult.PLAYING;
    this.lastWinLoseCheckTime = 0;
    this.dominanceProgress = 0;
    this.playerTerritoryPercent = 0;
    this.victoryType = VictoryType.CONQUEST;

    // Map seed: 0 = random, any other value = deterministic
    this.mapSeed = data.mapSeed ?? DEFAULT_MAP_SEED;
    if (this.mapSeed === 0) this.mapSeed = Math.floor(Math.random() * 999999) + 1;
    // Map preset: terrain style (Standard, Island, Desert, etc.)
    this.mapPreset = data.mapPreset ?? DEFAULT_MAP_PRESET;

    // Phase 8 (A1/A3): canonical state service initialized in init() so both
    // MainScene and PlayerMainScene (which overrides create()) have an authoritative
    // service instance before bootstrap and update() run.
    this.gameState = new GameStateService(this.snapshotGameState(), !import.meta.env?.PROD);
  }

  create() {
    this.game.canvas.oncontextmenu = (e) => e.preventDefault();

    // Phase 8 (A1/A3): ensure canonical state service is present if create() is
    // called directly without init() (e.g. in standalone harness or tests).
    if (!this.gameState) {
      this.gameState = new GameStateService(this.snapshotGameState(), !import.meta.env?.PROD);
    }

    // Programmatic performance API — agents/evaluate() read this
    if (!window.__perf) {
      const MAX = 60;
      const buffer: PerfSnapshot[] = [];
      let latest: PerfSnapshot | null = null;
      let scene: { gameTime: number; atmosphericSystem?: { setPostFXEnabled(enabled: boolean): void }; waterAnimationEnabled: boolean } | null = null;
      let startTime = 0;
      window.__perf = {
        buffer,
        get latest() { return latest; },
        set latest(v: PerfSnapshot | null) { latest = v; },
        get maxSamples() { return MAX; },
        setPostFX(enabled: boolean) { scene?.atmosphericSystem?.setPostFXEnabled(enabled); },
        setWaterAnimation(enabled: boolean) { if (scene) { scene.waterAnimationEnabled = enabled; } },
        bind(s: { gameTime: number; atmosphericSystem?: { setPostFXEnabled(enabled: boolean): void }; waterAnimationEnabled: boolean }) { scene = s; startTime = s.gameTime; },
        reset() { buffer.length = 0; latest = null; startTime = scene?.gameTime ?? 0; },
        report() {
          const elapsedS = scene ? (scene.gameTime - startTime) / 1000 : 0;
          if (buffer.length === 0) return { buffer: [], summary: null, elapsedS };
          const copy = buffer.map(sample => ({ ...sample, hogs: sample.hogs.map(h => ({ ...h })) }));
          return {
            buffer: copy,
            summary: copy[copy.length - 1],
            elapsedS,
          };
        },
      };
      window.__perf.bind(this);
    } else {
      window.__perf.bind(this);
      window.__perf.reset();
    }

    // Generate robust textures
    if (!this.textures.exists('white_flare')) {
      const graphics = this.make.graphics({ x: 0, y: 0 });
      graphics.fillStyle(0xffffff, 1);
      graphics.fillCircle(4, 4, 4);
      graphics.generateTexture('white_flare', 8, 8);
    }
    // LOD Blitter textures: white dot (8x8) and white rect (4x6) — tinted per faction
    if (!this.textures.exists('lod_dot')) {
      const gDot = this.make.graphics({ x: 0, y: 0 });
      gDot.fillStyle(0xffffff, 1);
      gDot.fillCircle(4, 4, 3);
      gDot.generateTexture('lod_dot', 8, 8);
    }
    if (!this.textures.exists('lod_rect')) {
      const gRect = this.make.graphics({ x: 0, y: 0 });
      gRect.fillStyle(0xffffff, 1);
      gRect.fillRect(0, 0, 4, 6);
      gRect.generateTexture('lod_rect', 4, 6);
    }
    // Construct world infrastructure, systems, terrain, and map bounds
    // in a single owner (see game/bootstrap/WorldBootstrap.ts).
    new WorldBootstrap(this).initialize();
    if (this.mapMode === MapMode.FIXED) {
      // ── Water layer: smooth MS shoreline + foam texture ────────────────
      const dim = this.terrainSystem.getGridDimensions();
      const grid = this.terrainSystem.getHeightMapData();
      const cellSize = dim.cellSize;
      const level = this.terrainSystem.getWaterLevel();
      // Punchy teal → deep blue (high sat so water pops vs grass)
      const shallowR = 40, shallowG = 175, shallowB = 210;
      const deepR = 12, deepG = 70, deepB = 145;
      const BLUR_PAD = 4; // room for soft edge blur

      const sample = (wx: number, wy: number) => this.terrainSystem.getHeightInterpolated(wx, wy);
      const edgePt = (
        ax: number, ay: number, ha: number,
        bx: number, by: number, hb: number
      ) => {
        const t = (level - ha) / (hb - ha || 1e-6);
        return toIso(ax + (bx - ax) * t, ay + (by - ay) * t);
      };

      // Marching-squares polys in iso world space + depth
      type WaterPoly = { pts: { x: number; y: number }[]; depth: number; shore: boolean; isCross: boolean[] };
      const waterPolys: WaterPoly[] = [];
      let wMinX = Infinity, wMinY = Infinity, wMaxX = -Infinity, wMaxY = -Infinity;
      const expand = (pts: { x: number; y: number }[]) => {
        for (const p of pts) {
          if (p.x < wMinX) wMinX = p.x; if (p.x > wMaxX) wMaxX = p.x;
          if (p.y < wMinY) wMinY = p.y; if (p.y > wMaxY) wMaxY = p.y;
        }
      };

      for (let gy = 0; gy < dim.height; gy++) {
        for (let gx = 0; gx < dim.width; gx++) {
          const wx = gx * cellSize;
          const wy = gy * cellSize;
          const h0 = sample(wx, wy);
          const h1 = sample(wx + cellSize, wy);
          const h2 = sample(wx + cellSize, wy + cellSize);
          const h3 = sample(wx, wy + cellSize);
          const m0 = h0 < level ? 1 : 0;
          const m1 = h1 < level ? 1 : 0;
          const m2 = h2 < level ? 1 : 0;
          const m3 = h3 < level ? 1 : 0;
          const mask = m0 | (m1 << 1) | (m2 << 2) | (m3 << 3);
          if (mask === 0) continue;

          const c0 = toIso(wx, wy);
          const c1 = toIso(wx + cellSize, wy);
          const c2 = toIso(wx + cellSize, wy + cellSize);
          const c3 = toIso(wx, wy + cellSize);
          const e0 = () => edgePt(wx, wy, h0, wx + cellSize, wy, h1);
          const e1 = () => edgePt(wx + cellSize, wy, h1, wx + cellSize, wy + cellSize, h2);
          const e2 = () => edgePt(wx + cellSize, wy + cellSize, h2, wx, wy + cellSize, h3);
          const e3 = () => edgePt(wx, wy + cellSize, h3, wx, wy, h0);

          let depthSum = 0, wetCount = 0;
          for (const h of [h0, h1, h2, h3]) {
            if (h < level) { depthSum += (level - h) / level; wetCount++; }
          }
          const depth = Math.min(1, depthSum / Math.max(1, wetCount));

          // Saddle cases: two separate tris (self-crossing if merged)
          if (mask === 5) {
            const a = [c0, e0(), e3()]; const b = [c2, e1(), e2()];
            waterPolys.push({ pts: a, depth, shore: true, isCross: [false, true, true] });
            waterPolys.push({ pts: b, depth, shore: true, isCross: [false, true, true] });
            expand(a); expand(b); continue;
          }
          if (mask === 10) {
            const a = [c1, e0(), e1()]; const b = [c3, e2(), e3()];
            waterPolys.push({ pts: a, depth, shore: true, isCross: [false, true, true] });
            waterPolys.push({ pts: b, depth, shore: true, isCross: [false, true, true] });
            expand(a); expand(b); continue;
          }

          let pts: { x: number; y: number }[];
          let isCross: boolean[];
          switch (mask) {
            case 1:  pts = [c0, e0(), e3()]; isCross = [false, true, true]; break;
            case 2:  pts = [c1, e1(), e0()]; isCross = [false, true, true]; break;
            case 3:  pts = [c0, c1, e1(), e3()]; isCross = [false, false, true, true]; break;
            case 4:  pts = [c2, e2(), e1()]; isCross = [false, true, true]; break;
            case 6:  pts = [c1, c2, e2(), e0()]; isCross = [false, false, true, true]; break;
            case 7:  pts = [c0, c1, c2, e2(), e3()]; isCross = [false, false, false, true, true]; break;
            case 8:  pts = [c3, e3(), e2()]; isCross = [false, true, true]; break;
            case 9:  pts = [c0, e0(), e2(), c3]; isCross = [false, true, true, false]; break;
            case 11: pts = [c0, c1, e1(), e2(), c3]; isCross = [false, false, true, true, false]; break;
            case 12: pts = [c2, c3, e3(), e1()]; isCross = [false, false, true, true]; break;
            case 13: pts = [c0, e0(), e1(), c2, c3]; isCross = [false, true, true, false, false]; break;
            case 14: pts = [c1, c2, c3, e3(), e0()]; isCross = [false, false, false, true, true]; break;
            default: pts = [c0, c1, c2, c3]; isCross = [false, false, false, false]; break;
          }
          waterPolys.push({ pts, depth, shore: mask !== 15, isCross });
          expand(pts);
        }
      }

      if (waterPolys.length === 0) {
        // No water on this map — still run map gen
        this.pathfinder.applyWaterMask(
          (wx, wy) => this.terrainSystem.getHeightAt(wx, wy), level
        );
        this.waterAnimFrame = 0;
        this.mapGenerationSystem.createEnvironment();
        this.mapGenerationSystem.generateFertileZones();
        this.mapGenerationSystem.generateForestsAndAnimals();
      } else {
      this.waterMaskBounds = new Phaser.Geom.Rectangle(
        wMinX - BLUR_PAD, wMinY - BLUR_PAD,
        Math.ceil(wMaxX - wMinX) + BLUR_PAD * 2,
        Math.ceil(wMaxY - wMinY) + BLUR_PAD * 2
      );
      const wb = this.waterMaskBounds;

      // Depth canvas: solid MS body + thin soft rim (not whole-body fade)
      const depthCvs = document.createElement('canvas');
      depthCvs.width = Math.max(1, Math.ceil(wb.width));
      depthCvs.height = Math.max(1, Math.ceil(wb.height));
      const dCtx = depthCvs.getContext('2d')!;

      for (const poly of waterPolys) {
        const t = poly.depth;
        // Interior solid; only edge MS polys get mid alpha for soft ground→water
        const alpha = poly.shore ? (0.65 + 0.25 * t) : (0.92 + 0.08 * t);
        const r = Math.floor(shallowR + (deepR - shallowR) * t);
        const gg = Math.floor(shallowG + (deepG - shallowG) * t);
        const b = Math.floor(shallowB + (deepB - shallowB) * t);
        dCtx.fillStyle = `rgba(${r},${gg},${b},${alpha})`;
        dCtx.beginPath();
        const p0 = poly.pts[0];
        dCtx.moveTo(p0.x - wb.x, p0.y - wb.y);
        for (let i = 1; i < poly.pts.length; i++) {
          dCtx.lineTo(poly.pts[i].x - wb.x, poly.pts[i].y - wb.y);
        }
        dCtx.closePath();
        dCtx.fill();
      }
      // Reset arrays before one-time init (supports scene re-init)
      const waterShoreChains: number[][] = [];
      // ── Extract shore edge chains + glint points (one-time init) ──
      {
        const segSet = new Set<string>();
        const segments: [number, number, number, number][] = [];
        for (const poly of waterPolys) {
          const n = poly.pts.length;
          for (let i = 0; i < n; i++) {
            const ni = (i + 1) % n;
            if (!(poly.isCross[i] && poly.isCross[ni])) continue;
            const p1 = poly.pts[i], p2 = poly.pts[ni];
            const lx1 = p1.x - wb.x, ly1 = p1.y - wb.y;
            const lx2 = p2.x - wb.x, ly2 = p2.y - wb.y;
            const key = lx1 < lx2 || (lx1 === lx2 && ly1 < ly2)
              ? `${(lx1*10|0)},${(ly1*10|0)},${(lx2*10|0)},${(ly2*10|0)}`
              : `${(lx2*10|0)},${(ly2*10|0)},${(lx1*10|0)},${(ly1*10|0)}`;
            if (segSet.has(key)) continue;
            segSet.add(key);
            segments.push([lx1, ly1, lx2, ly2]);
          }
        }
        // Merge into chains
        const used = new Uint8Array(segments.length);
        const epMap = new Map<string, number[]>();
        const ek = (x: number, y: number) => `${(x * 10 | 0)},${(y * 10 | 0)}`;
        for (let i = 0; i < segments.length; i++) {
          const [x1, y1, x2, y2] = segments[i];
          let a = epMap.get(ek(x1, y1)); if (!a) { a = []; epMap.set(ek(x1, y1), a); } a.push(i);
          let b = epMap.get(ek(x2, y2)); if (!b) { b = []; epMap.set(ek(x2, y2), b); } b.push(i);
        }
        for (let i = 0; i < segments.length; i++) {
          if (used[i]) continue;
          used[i] = 1;
          const chain: number[] = [segments[i][0], segments[i][1], segments[i][2], segments[i][3]];
          let cx = segments[i][2], cy = segments[i][3];
          let fwd = true;
          while (fwd) {
            fwd = false;
            for (const ni of (epMap.get(ek(cx, cy)) || [])) {
              if (used[ni]) continue;
              used[ni] = 1;
              const [sx, sy, ex, ey] = segments[ni];
              if (Math.abs(sx - cx) < 0.2 && Math.abs(sy - cy) < 0.2) {
                chain.push(ex, ey); cx = ex; cy = ey; fwd = true; break;
              } else if (Math.abs(ex - cx) < 0.2 && Math.abs(ey - cy) < 0.2) {
                chain.push(sx, sy); cx = sx; cy = sy; fwd = true; break;
              }
            }
          }
          if (chain.length >= 6) waterShoreChains.push(chain);
        }
        // Cache static spatial terms; time-dependent sine evaluation remains per frame.
        this.waterShoreChainData = waterShoreChains.map(chain => {
          const points: { px: number; py: number; nx: number; ny: number; ph1: number; ph2: number }[] = [];
          for (let i = 0; i < chain.length; i += 2) {
            const px = chain[i], py = chain[i + 1];
            const dx = wb.width * 0.5 - px, dy = wb.height * 0.5 - py;
            const len = Math.sqrt(dx * dx + dy * dy) || 1;
            points.push({ px, py, nx: dx / len, ny: dy / len, ph1: px * 0.015 + py * 0.01, ph2: px * 0.007 - py * 0.013 });
          }
          return points;
        });
        console.warn('[Water] shore segments:', segments.length, 'epMap keys:', epMap.size, 'chains:', waterShoreChains.length);
        if (segments.length > 0 && waterShoreChains.length === 0) {
          console.warn('[Water] ALL chains dropped — segments exist but none linked into chains >= 6 pts');
        }
      }

      // 1px blur = thin AA rim at shoreline only (not whole-body washout)
      const softCvs = document.createElement('canvas');
      softCvs.width = depthCvs.width;
      softCvs.height = depthCvs.height;
      const sCtx = softCvs.getContext('2d')!;
      sCtx.filter = 'blur(1px)';
      sCtx.drawImage(depthCvs, 0, 0);
      sCtx.filter = 'none';

      if (this.textures.exists('_waterDepth')) this.textures.remove('_waterDepth');
      this.textures.addCanvas('_waterDepth', softCvs);
      this.waterDepthSprite = this.add.sprite(wb.x, wb.y, '_waterDepth').setOrigin(0);
      this.waterDepthSprite.setDepth(-9000);
      this.waterDepthSprite.setDisplaySize(softCvs.width, softCvs.height);
      this.worldLayer.add(this.waterDepthSprite);

      // Sea foam texture: tileScale y*0.5 matches iso ground compress.
      // Bitmap masks are WebGL-only; unmasked this TileSprite would paint its
      // grain across the whole water bounds rectangle, land included.
      if (rendererSupportsBitmapMask(this.game.renderer as { type?: number } | undefined)) {
        this.waterWaveSprite = this.add.tileSprite(wb.x, wb.y, wb.width, wb.height, 'waterFoam').setOrigin(0);
        this.waterWaveSprite.setDepth(-8999);
        this.waterWaveSprite.setAlpha(0.12); // subtle surface grain
        this.waterWaveSprite.setTileScale(0.35, 0.175);
        this.worldLayer.add(this.waterWaveSprite);
      }

      // Static shoreline highlight (drawn once from chains, 0ms/frame)
      if (this.waterShoreChainData.length > 0) {
        const shoreCvs = document.createElement('canvas');
        shoreCvs.width = wb.width;
        shoreCvs.height = wb.height;
        const sctx = shoreCvs.getContext('2d')!;
        sctx.strokeStyle = 'rgba(255,255,255,0.18)';
        sctx.lineWidth = 2;
        sctx.lineCap = 'round';
        sctx.lineJoin = 'round';
        for (const points of this.waterShoreChainData) {
          sctx.beginPath();
          for (let i = 0; i < points.length; i++) {
            const p = points[i];
            if (i === 0) sctx.moveTo(p.px, p.py);
            else sctx.lineTo(p.px, p.py);
          }
          sctx.stroke();
        }
        if (this.textures.exists('_waterShore')) this.textures.remove('_waterShore');
        this.textures.addCanvas('_waterShore', shoreCvs);
        const shoreSprite = this.add.sprite(wb.x, wb.y, '_waterShore').setOrigin(0);
        shoreSprite.setDepth(-8998);
        this.worldLayer.add(shoreSprite);
      }

      if (this.waterWaveSprite) {
        const maskSprite = this.add.sprite(wb.x, wb.y, '_waterDepth').setOrigin(0).setVisible(false);
        this.waterWaveSprite.setMask(maskSprite.createBitmapMask());
      }

      this.pathfinder.applyWaterMask(
        (wx, wy) => this.terrainSystem.getHeightAt(wx, wy),
        level
      );
      this.waterAnimFrame = 0;
      this.mapGenerationSystem.createEnvironment();
      this.mapGenerationSystem.generateFertileZones();
      this.mapGenerationSystem.generateForestsAndAnimals();
      // eslint-disable-next-line no-console
      console.log('[Water] smooth MS polys + soft shore:', waterPolys.length, '/', grid.length);
      } // end waterPolys.length > 0
    }

    const centerX = this.mapMode === MapMode.FIXED ? this.mapWidth / 2 : 400;
    const centerY = this.mapMode === MapMode.FIXED ? this.mapHeight / 2 : 400;

    this.entityFactory.spawnBuilding(BuildingType.TOWN_CENTER, centerX, centerY, 0);
    this.entityFactory.spawnBuilding(BuildingType.BONFIRE, centerX + 80, centerY, 0);
    this.villagerSystem.spawnVillager(centerX + 50, centerY + 50, 0);
    this.villagerSystem.spawnVillager(centerX - 50, centerY + 50, 0);
    this.entityFactory.spawnUnit(UnitType.PIKESMAN, centerX, centerY + 90, 0);

    // Spawn Slingers (Village Age ranged unit)
    for (let i = 0; i < 3; i++) {
      this.entityFactory.spawnUnit(UnitType.SLINGER, centerX - 60 + (i * 15), centerY + 80, 0);
    }

    // Spawn guaranteed trees near player's starting Town Center for early wood harvesting
    this.mapGenerationSystem.spawnStartingForest(centerX, centerY);
    // Spawn gold mines near player's starting TC
    this.mapGenerationSystem.spawnStartingGoldMines(centerX, centerY);

    // Pre-spawn AI base (TC + villagers + resources) to prevent 3s instant-win window
    // and ensure AI never bricks on water/stone spawn
    if (!isPendingLoad()) {
      const aiTC = this.entityFactory.spawnBuilding(BuildingType.TOWN_CENTER, this.enemyAI.baseX, this.enemyAI.baseY, 1);
      this.enemyAI.buildings[0] = aiTC; // Mark slot 0 as built
      this.enemyAI.buildIndex = 1; // Start tickBuild from slot 1
      // Deduct TC cost from AI resources
      this.enemyAI.resources.wood -= 300;
      this.enemyAI.resources.gold -= 100;
      // Spawn starting villagers
      this.villagerSystem.spawnVillager(this.enemyAI.baseX + 50, this.enemyAI.baseY + 50, 1);
      this.villagerSystem.spawnVillager(this.enemyAI.baseX - 50, this.enemyAI.baseY + 50, 1);
      // Spawn guaranteed resources
      this.mapGenerationSystem.spawnStartingForest(this.enemyAI.baseX, this.enemyAI.baseY);
      this.mapGenerationSystem.spawnStartingGoldMines(this.enemyAI.baseX, this.enemyAI.baseY);
    }

    const startIso = toIso(centerX, centerY);
    this.cameras.main.centerOn(startIso.x, startIso.y);
    this.cameras.main.setBackgroundColor('#3a4d5c');

    this.cursors = this.input.keyboard!.createCursorKeys();
    this.wasd = this.input.keyboard!.addKeys('W,A,S,D') as { W: Phaser.Input.Keyboard.Key; A: Phaser.Input.Keyboard.Key; S: Phaser.Input.Keyboard.Key; D: Phaser.Input.Keyboard.Key; };

    this.debugText = this.add.text(10, 80, '', {
      font: '14px monospace', color: '#00ff00', backgroundColor: '#000000bb', padding: { x: 10, y: 10 }
    }).setScrollFactor(0).setDepth(99999).setVisible(false);

    this.input.keyboard!.on('keydown-F3', () => {
      this.debugMode = !this.debugMode;
      this.debugText.setVisible(this.debugMode);
    });

    this.input.keyboard!.on('keydown-I', () => {
      this.showUnitIndicators = !this.showUnitIndicators;
    });

    // Stress test debug keybindings: spawn N units and command move
    const stressKeys: Record<string, number> = { 'F5': 500, 'F6': 1000, 'F7': 2000 };
    for (const [key, count] of Object.entries(stressKeys)) {
      this.input.keyboard!.on(`keydown-${key}`, () => {
        const cx = this.mapWidth / 2;
        const cy = this.mapHeight / 2;
        const cols = Math.ceil(Math.sqrt(count));
        const spacing = 24;
        const startX = cx - (cols * spacing) / 2;
        const startY = cy - (cols * spacing) / 2;
        const units: Phaser.GameObjects.GameObject[] = [];
        for (let i = 0; i < count; i++) {
          const x = startX + (i % cols) * spacing + Phaser.Math.Between(-4, 4);
          const y = startY + Math.floor(i / cols) * spacing + Phaser.Math.Between(-4, 4);
          const type = i % 3 === 0 ? UnitType.ARCHER : (i % 3 === 1 ? UnitType.PIKESMAN : UnitType.CAVALRY);
          const u = this.entityFactory.spawnUnit(type, x, y, 0);
          if (u) units.push(u as unknown as Phaser.GameObjects.GameObject);
        }
        // Command move toward enemy AI base — triggers flow field (≥12 units)
        const tx = this.enemyAI.baseX ?? cx + 400;
        const ty = this.enemyAI.baseY ?? cy - 50;
        this.unitSystem.commandMove(units, new Phaser.Math.Vector2(tx, ty));
        this.debugMode = true;
        this.debugText.setVisible(true);
        console.warn(`[STRESS] Spawned ${units.length} units, commanding move to (${tx.toFixed(0)}, ${ty.toFixed(0)})`);
      });
    }

    this.registerGameEvent('request-unit-spawn', this.handleUnitSpawnRequest, this);
    this.registerGameEvent('request-cancel-training', this.handleCancelTraining, this);
    // Bridge the React build buttons (BUILD_MODE_TOGGLED on game events) to the
    // BuildingManager's `request-build` listener, which owns preview state.
    this.registerGameEvent(EVENTS.BUILD_MODE_TOGGLED, (type: BuildingType) => {
      this.game.events.emit('request-build', type);
    }, this);
    this.registerGameEvent(EVENTS.SET_TAX_RATE, (rate: number) => { this.taxRate = rate; this.economySystem.updateStats(); }, this);
    this.registerGameEvent(EVENTS.MARKET_TRADE, (req: import('../types').MarketTradeRequest) => { this.economySystem.executeMarketTrade(req); }, this);
    this.registerGameEvent(EVENTS.CENTER_CAMERA, this.centerCameraOnTownCenter, this);
    this.registerGameEvent(EVENTS.SET_GAME_SPEED, (speed: number) => {
      this.setGameSpeed(speed);
    }, this);

    this.registerGameEvent(EVENTS.SET_BLOOM_INTENSITY, (intensity: number) => {
      this.bloomIntensity = intensity;
      this.atmosphericSystem.setBloomIntensity(intensity);
      this.economySystem.updateStats(); // Update React state
    });

    this.applyGameSpeedScales();
    this.economySystem.updateStats();

    if (this.isFowEnabled) { this.systems.fogOfWar = new FogOfWarSystem(this.getGameContext()); } else { this.systems.fogOfWar = null; }
    this.systems.minimapSystem = new MinimapSystem(this.getGameContext());

    this.minimapClickHandler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      this.handleMinimapClick(detail.x, detail.y);
    };
    window.addEventListener('minimap-click-ui', this.minimapClickHandler);

    this.registerGameEvent(EVENTS.SET_TILT_SHIFT_ENABLED, (enabled: boolean) => {
      this.atmosphericSystem.setTiltShiftEnabled(enabled);
      this.economySystem.updateStats();
    });
    this.registerGameEvent(EVENTS.SET_TILT_SHIFT_BLUR, (blur: number) => {
      this.atmosphericSystem.setTiltShiftBlur(blur);
      this.economySystem.updateStats();
    });

    // Render performance tracking
    if (this.game.renderer && this.game.renderer.on) {
      this._preRenderHandler = () => {
        this._renderStart = performance.now();
      };
      this._postRenderHandler = () => {
        const elapsed = performance.now() - (this._renderStart || 0);
        this.profileTimings['__render'] = (this.profileTimings['__render'] || 0) + elapsed;
      };
      this.game.renderer.on('prerender', this._preRenderHandler);
      this.game.renderer.on('postrender', this._postRenderHandler);
    }

    this.registerGameEvent(EVENTS.REQUEST_SET_FORMATION, (type: FormationType) => {
      if (this.unitSystem) {
        this.unitSystem.setFormation(type);
        this.economySystem.updateStats();
      }
    }, this);

    this.registerGameEvent(EVENTS.REQUEST_SET_STANCE, (stance: UnitStance) => {
      if (this.unitSystem) {
        this.unitSystem.setStance(stance);
        this.economySystem.updateStats();
      }
    }, this);

    // --- UI CAMERA SETUP (Must be done before stress setup so EntityFactory
    // can add UI-only icons to uiGroup for buildings with workerNeeds/effectRadius.)
    this.entities.uiGroup = this.add.group({ runChildUpdate: true });
    this.uiCamera = this.cameras.add(0, 0, this.scale.width, this.scale.height);
    this.cameras.main.ignore(this.uiGroup);
    if (this.worldLayer) {
      this.uiCamera.ignore(this.worldLayer);
    }
    this.uiCamera.ignore(this.trees); // Physics objects (invisible)
    this.uiCamera.ignore(this.buildings); // Physics objects (invisible)
    this.uiCamera.ignore(this.units); // Physics objects (invisible)
    this.uiCamera.ignore(this.atmosphericSystem.clouds); // These are now in worldLayer, but safe to keep ignore if they were in main display list
    if (this.fogOfWar) { this.uiCamera.ignore(this.fogOfWar.screenRT); }

    // --- STRESS TEST SETUP ---
    if (this.stressTestConfig) {
      const config = this.stressTestConfig;
      const isCityStress = config.city === true;
      const peacefulStress = !config.enableEnemies && !isCityStress;

      // City stress keeps the world visible; numeric stress hides environment.
      if (isCityStress) {
        this.waterAnimationEnabled = false;
        this.atmosphericSystem.setPostFXEnabled(false);
      } else {
        this.waterAnimationEnabled = false;
        this.atmosphericSystem.setPostFXEnabled(false);
        if (this.terrainSystem.visualSprite) {
          this.terrainSystem.visualSprite.setVisible(false);
        }
        this.groundLayer.setVisible(false);
        this.waterDepthSprite?.setVisible(false);
        this.waterWaveSprite?.setVisible(false);
      }

      if (this.stressTestConfig && this.stressTestConfig.city !== true) {
        this.uiCamera.visible = false;
        this.fogOfWar?.screenRT.setVisible(false);
        this.atmosphericSystem.clouds.forEach(cloud => cloud.setVisible(false));
      }

      if (isCityStress) {
        this.setupCityStress();
      } else {
        this.setupStressTest();
        // Detach static fill-rate sprites; combat stress keeps unit visuals in worldLayer.
        if (peacefulStress) {
          const stressDot = this.squadSystem.lodDotBlitter;
          this.worldLayer.removeAll(false);
          this.worldLayer.add(stressDot);
        }
      }
    }

    // Listen for age advancement requests from React UI
    this.registerGameEvent(EVENTS.ADVANCE_AGE, () => {
      this.startAgeAdvancement();
    });
    // Listen for research requests from React UI
    this.registerGameEvent(EVENTS.START_RESEARCH, (techId: TechId) => {
      const def = TECH_DEFS[techId];
      if (def && this.researchManager.tryStart(0, techId, this.currentAge, def.hostBuildingTypes[0])) {
        this.economySystem.updateStats();
      }
    });
    // Listen for research completion — notify player
    this.events.on(EVENTS.RESEARCH_COMPLETED, (data: { playerId: number; techId: TechId }) => {
      const def = TECH_DEFS[data.techId];
      if (def) this.feedbackSystem.notifyResearchComplete(def.name);
      if (data.playerId === 0) {
        const cam = this.cameras.main;
        this.proceduralSound.playResearchComplete(cam.scrollX + cam.width / 2, cam.scrollY + cam.height / 2);
      }
      // Immediately update GameStats to ensure React UI reflects completed research
      if (this.economySystem) {
        this.economySystem.updateStats();
      }
    });
    // Listen for season changes — update visuals, sound, and feedback
    this.events.on(EVENTS.SEASON_CHANGED, (data: { season: Season }) => {
      this.atmosphericSystem.applySeasonalTint(data.season);
      this.proceduralSound.setSeasonalWind(data.season);
    });
    this.events.on(EVENTS.AI_AGE_ADVANCED, (age: Age) => {
      const name = AGE_CONFIGS[age]?.name ?? age;
      this.feedbackSystem.addNotification(`⚔️ Enemy entered ${name}!`, 'warning', 6000);
    });
    // Listen for garrison release requests from React UI
    this.registerGameEvent('release-garrison', () => {
      const selBuilding = this.inputManager.selectedBuilding as Phaser.GameObjects.Image | null;
      if (!selBuilding) return;
      const def = selBuilding.getData('def');
      if (!def || def.type !== BuildingType.CASTLE || selBuilding.getData('owner') !== 0) return;
      const garrison: Record<string, number> = selBuilding.getData('garrison') || {};
      const total = Object.values(garrison).reduce((s, n) => s + n, 0);
      if (total === 0) return;

      // Spawn units near the castle
      let offset = 0;
      for (const [typeStr, count] of Object.entries(garrison)) {
        for (let i = 0; i < count; i++) {
          const angle = (offset / total) * Math.PI * 2;
          const spawnX = selBuilding.x + Math.cos(angle) * 60;
          const spawnY = selBuilding.y + Math.sin(angle) * 60;
          this.entityFactory.spawnUnit(typeStr as UnitType, spawnX, spawnY, 0);
          offset++;
        }
      }
      selBuilding.setData('garrison', {});
      this.feedbackSystem.showFloatingText(selBuilding.x, selBuilding.y - 40, `${total} units released`, '#4ade80');
      this.economySystem.updateStats();
    });

    // ─── Save/Load event listeners ───────────────────────────────────
    this.registerGameEvent('save-game', () => {
      this.saveGame();
    });
    this.registerGameEvent('load-game', () => {
      this.loadGame();
    });

    // Check for pending load (from Continue Game in main menu)
    if (isPendingLoad()) {
      clearPendingLoad();
      const save = loadFromLocalStorage();
      if (save) {
        // Delay to let terrain/visuals finish settling, then load and mark ready
        this.time.delayedCall(500, () => {
          deserializeGame(this, save);
          this.feedbackSystem.addNotification('💾 Game loaded!', 'success', 3000);
          this.isReady = true;
        });
      } else {
        // Save was cleared or corrupt; fall through to normal game
        this.isReady = true;
      }
    } else {
      // Normal game: no pending load, ready immediately after setup
      this.isReady = true;
    }
    const gameContext = this.getGameContext();
    // Simulation pipeline adapter — constructed after WorldBootstrap so all
    // systems exist; profile callback keeps the scene's timing accumulation.
    this.simulationHost = createMainSceneSimulationBridge(gameContext, (label, work) => {
      const start = this.profileStart(label);
      work();
      this.profileEnd(label, start);
    });
    this.proceduralSound.startAmbientWind();
    // World pipeline adapter — constructed after the simulation host so all
    // world/environment systems exist; profile callback keeps the scene's
    // timing accumulation.
    this.worldHost = createMainSceneWorldBridge(gameContext, (label, work) => {
      const start = this.profileStart(label);
      work();
      this.profileEnd(label, start);
    });
    // Progression pipeline adapter — owns the 1s economy/research/victory/season
    // window, 8s population cadence, garrison fire, auto-save, and
    // per-frame age advancement. Constructed after all systems exist so the
    // services adapter can delegate to them.
    this.progressionHost = createMainSceneProgressionBridge(gameContext);

    // Lifecycle teardown: remove every tracked global handler, close the
    // AudioContext, detach the clash listener, and drop the minimap window
    // hook so none of them leak across scene restarts (A2 / P2a / P3b).
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.shutdown();
    });
  }


  public isReady = false;
  private lastTcIndex = -1;

  public centerCameraOnTownCenter() {
    const tcs = this.buildings.getChildren().filter((b) =>
      b.getData('def') && b.getData('def').type === BuildingType.TOWN_CENTER && b.getData('owner') === 0
    ) as Phaser.GameObjects.Rectangle[];
    if (tcs.length === 0) return;
    this.lastTcIndex = (this.lastTcIndex + 1) % tcs.length;
    const target = tcs[this.lastTcIndex];
    if (target) {
      const iso = toIso(target.x, target.y);
      this.cameras.main.pan(iso.x, iso.y, 1000, 'Power2');
    }
  }

  public handleMinimapClick(mx: number, my: number) {
    if (!this.minimapSystem) return;
    const worldPos = this.minimapSystem.getWorldFromMinimap(mx, my);
    const iso = toIso(worldPos.x, worldPos.y);
    this.cameras.main.pan(iso.x, iso.y, 500, 'Power2');
  }

  public checkWinLose(): void {
    if (this.gameResult !== GameResult.PLAYING) return;

    // WIN: AI Town Center destroyed (owner=1 TC missing or dead)
    // Skip conquest win if AI is disabled or in peaceful mode
    if (!this.aiDisabled && !this.peacefulMode) {
      const aiTC = this.buildings.getChildren().find(
        (b) => b.getData('owner') === 1 && b.getData('def')?.type === BuildingType.TOWN_CENTER && b.getData('hp') > 0
      );
      if (!aiTC) {
        this.victoryType = VictoryType.CONQUEST;
        this.dominanceProgress = 0;
        this.playerTerritoryPercent = 0;
        this.gameResult = GameResult.WON;
        this.feedbackSystem.addNotification('🏆 Victory! The enemy falls!', 'success', 30000);
        return;
      }
    }

    // LOSE: Player Town Center destroyed
    const playerTC = this.buildings.getChildren().find(
      (b) => b.getData('owner') === 0 && b.getData('def')?.type === BuildingType.TOWN_CENTER && b.getData('hp') > 0
    );
    if (!playerTC) {
      this.dominanceProgress = 0;
      this.playerTerritoryPercent = 0;
      this.gameResult = GameResult.LOST;
      this.events.emit(EVENTS.GAME_OVER, GameResult.LOST);
      this.feedbackSystem.addNotification('💀 Defeat... Your civilization falls.', 'danger', 30000);
    }
  }

  public checkDominance(): void {
    if (this.gameResult !== GameResult.PLAYING) return;

    // Count buildings by owner to estimate territory control (exclude TCs for fairness)
    const totalBuildings = this.buildings.getChildren().filter(
      (b) => b.getData('hp') > 0 && b.getData('def')?.type !== BuildingType.TOWN_CENTER
    );
    if (totalBuildings.length === 0) return;
    if (totalBuildings.length < DOMINANCE_MIN_BUILDINGS) {
      this.dominanceProgress = 0;
      this.playerTerritoryPercent = 0;
      return;
    }

    // Require minimum enemy presence: at least 1 non-TC building by AI
    const enemyNonTCBuildings = totalBuildings.filter((b) => b.getData('owner') === 1).length;
    if (enemyNonTCBuildings === 0) {
      // AI has no non-TC buildings; no dominance victory yet
      this.dominanceProgress = 0;
      this.playerTerritoryPercent = 0;
      return;
    }

    const playerBuildings = totalBuildings.filter((b) => b.getData('owner') === 0).length;
    this.playerTerritoryPercent = playerBuildings / totalBuildings.length;

    if (this.playerTerritoryPercent >= DOMINANCE_CONTROL_THRESHOLD) {
      this.dominanceProgress += 1000; // 1 second at a time (called every 1s tick)
      if (this.dominanceProgress >= DOMINANCE_HOLD_TIME_MS) {
        this.victoryType = VictoryType.DOMINANCE;
        this.gameResult = GameResult.WON;
        this.feedbackSystem.addNotification('🏆 Dominance Victory! You control the realm!', 'success', 30000);
      } else if (this.dominanceProgress >= DOMINANCE_HOLD_TIME_MS * 0.5 && this.dominanceProgress < DOMINANCE_HOLD_TIME_MS * 0.5 + 1000) {
        // Notify at 50% progress
        this.feedbackSystem.addNotification('⚠️ Dominance: 30 seconds until victory!', 'warning', 5000);
      }
    } else {
      this.dominanceProgress = 0; // Reset if control lost
    }
  }

  /** Advances the seasonal clock one 1s tick. Called by the progression
   *  runtime when the season duration elapses. */
  advanceSeason(): void {
    const idx = SEASON_ORDER.indexOf(this.currentSeason);
    this.currentSeason = SEASON_ORDER[(idx + 1) % SEASON_ORDER.length];
    this.events.emit(EVENTS.SEASON_CHANGED, { season: this.currentSeason });
    this.feedbackSystem.notifySeasonChanged(SEASON_CONFIG[this.currentSeason].label);
    // Update pathfinding costs for new season
    this.pathfinder.updateTerrainCosts(this.terrainSystem, this.currentSeason);
  }

  /** Respawns depleted gold mines once their cooldown elapses. Called by the
   *  progression runtime on the 1s window. */
  respawnGoldMines(now: number): void {
    const MINES_FRESH_AFTER_MS = GOLD_MINE_RESPAWN_MS; // alias for clarity
    this.trees.getChildren().forEach((t) => {
      if (t.getData('isGoldMine') && t.getData('isDepleted')) {
        const depletedAt = t.getData('depletedAt') || 0;
        if (now - depletedAt >= MINES_FRESH_AFTER_MS) {
          t.setData('isDepleted', false);
          t.setData('goldRemaining', 200);
          t.setData('isChopped', false);
          t.setData('visualTexture', 'flare');
          t.setData('visualTint', 0xFFD700);
          t.setData('visualScale', 0.1);
          t.setData('visualOriginY', 0.95);
          // Update live visual if currently visible
          const visual = (t as any).visual; // eslint-disable-line @typescript-eslint/no-explicit-any
          if (visual && visual.active) {
            visual.setTexture('flare');
            visual.setScale(0.1);
            visual.setTint(0xFFD700);
          }
        }
      }
    });
  }

  /** Fires all garrisoned castle units at the nearest enemy in range. Called
   *  by the progression runtime on its 3s garrison interval. */
  fireGarrison(): void {
    this.buildings.getChildren().forEach((b) => {
      const def = b.getData('def');
      if (!def || def.type !== BuildingType.CASTLE) return;
      const garrison: Record<string, number> = b.getData('garrison') || {};
      const totalGarrisoned = Object.values(garrison).reduce((s, n) => s + n, 0);
      if (totalGarrisoned === 0) return;

      // Find nearest enemy unit within range
      const cx = (b as Phaser.GameObjects.Image).x;
      const cy = (b as Phaser.GameObjects.Image).y;
      const range2 = CASTLE_GARRISON_RANGE * CASTLE_GARRISON_RANGE;
      let nearest: Phaser.GameObjects.GameObject | null = null;
      let nearestDist2 = Infinity;
      this.units.getChildren().forEach((u) => {
        if (u.getData('owner') === 0) return; // Skip player units
        const dx = (u as Phaser.GameObjects.Image).x - cx;
        const dy = (u as Phaser.GameObjects.Image).y - cy;
        const d2 = dx * dx + dy * dy;
        if (d2 <= range2 && d2 < nearestDist2) {
          nearestDist2 = d2;
          nearest = u;
        }
      });

      if (nearest && (nearest as GameUnit).takeDamage) {
        this.unitSystem.showProjectile(
          { x: cx, y: cy },
          { x: (nearest as Phaser.GameObjects.Image).x, y: (nearest as Phaser.GameObjects.Image).y, scene: this }
        );
        const dmg = totalGarrisoned * CASTLE_GARRISON_DAMAGE_PER_UNIT;
        (nearest as GameUnit).takeDamage!(dmg);
        this.feedbackSystem.showDamageNumber(
          (nearest as Phaser.GameObjects.Image).x,
          (nearest as Phaser.GameObjects.Image).y,
          dmg, 'Pierce'
        );
      }
    });
  }

  /** Advances the age-advancement progress bar. Called every frame by the
   *  progression runtime while an advancement is in progress. */
  advanceAgeProgress(dt: number): void {
    if (this.isAdvancing && this.nextAge) {
      const config = AGE_CONFIGS[this.nextAge];
      if (config && config.advancementTime > 0) {
        this.ageProgress += dt / config.advancementTime;
        if (this.ageProgress >= 1) {
          this.completeAgeAdvancement();
        }
      }
    }
  }

  // Performance profiling accumulators (reset every PROFILING_REPORT_INTERVAL frames)
  private profileFrameCount: number = 0;
  private _renderStart: number = 0;
  private _lastWallUpdate: number = 0; // True wall timing; 0 = uninitialized
  private profileTimings: Record<string, number> = {};
  private profileSnapshot: Record<string, number> = {};
  private profileSnapshotFrameCount: number = 0;
  private static readonly PROFILING_REPORT_INTERVAL = 120; // report every ~2s at 60fps


  private resetProfiling(): void {
    this.profileFrameCount = 0;
    this.profileTimings = {};
    this.profileSnapshot = {};
    this.profileSnapshotFrameCount = 0;
    this._lastWallUpdate = 0;
  }

  private profileStart(_label: string): number {
    return performance.now();
  }

  private profileEnd(label: string, startTime: number): void {
    const elapsed = performance.now() - startTime;
    this.profileTimings[label] = (this.profileTimings[label] || 0) + elapsed;
  }

  update(time: number, delta: number) {
    const frameStart = performance.now();
    const wallDelta = this._lastWallUpdate === 0 ? 0 : frameStart - this._lastWallUpdate;
    this._lastWallUpdate = frameStart;
    if (wallDelta > 0) this.profileTimings['_wallTime'] = (this.profileTimings['_wallTime'] || 0) + wallDelta;
    this.profileTimings['_wallDelta'] = (this.profileTimings['_wallDelta'] || 0) + delta;
    let t0: number;
    t0 = this.profileStart('pathfinderBeginFrame');
    this.pathfinder.beginFrame();
    this.profileEnd('pathfinderBeginFrame', t0);
    // Explicit pause branch: when paused, sim dt is zero and gameTime does not advance (T1).
    const dt = this.isPaused ? 0 : delta * this.gameSpeed;
    if (!this.isPaused) {
      this.gameTime += dt;
    }
    this.dayNightSystem.update(time, this.gameTime);
    // Scroll foam texture with scene time (NOT gameTime) — pause/speed immune
    if (this.waterWaveSprite && this.waterAnimationEnabled) {
      this.waterWaveSprite.tilePositionX += delta * 0.03;
      this.waterWaveSprite.tilePositionY += delta * 0.015;
    }
    t0 = this.profileStart('inputManager');
    this.inputManager.update(delta);
    this.profileEnd('inputManager', t0);
    const cam = this.cameras.main;
    if (this.debugMode) {
      // const treatySecs = Math.max(0, Math.ceil((this.treatyLength - this.gameTime) / 1000));
      // Estimate GPU draw calls: visible containers + visible graphics + tilemap layers
      const visUnits = this.units.getChildren().filter(u => (u as unknown as Phaser.GameObjects.Components.Visible).visible).length;
      const renderer = this.game.renderer as Phaser.Renderer.WebGL.WebGLRenderer;
      const pipelineCount = renderer?.pipelines?.pipelines?.size ?? 0;
      this.debugText.setText([
        `FPS: ${this.game.loop.actualFps.toFixed(1)}`,
        `Speed: ${this.gameSpeed}x`,
        `Units: ${this.units.getLength()} | Visible: ${visUnits}`,
        `Trees: ${this.trees.getLength()} | Visible: ${this.units.getLength() > 100 ? '-' : this.trees.getChildren().filter(t => (t as unknown as Phaser.GameObjects.Components.Visible).visible).length}`,
        `Path: ${this.pathfinder.frameStats.pathMs.toFixed(1)}ms | ${this.pathfinder.frameStats.jpsCalls} JPS | q:${this.pathfinder.getCacheStats().queueDepth}`,
        `AI: ${this.enemyAI.getDebugInfo()}`,
        `Pipelines: ${pipelineCount}`
      ]);
    }

    this.syncGroundLayerToCamera(cam);


    t0 = this.profileStart('cullingSystem');
    this.cullingSystem.update(this.gameTime, dt);

    this.profileEnd('cullingSystem', t0);

    // Simulation pipeline — spatial data → world actors → liquid combat →
    // unit simulation → squad synchronization/simulation. Ordering and the
    // stress-test spatial-hash skip live in the runtime adapter.
    // Explicit pause branch skips simulation advance without zero-multiplication (T1).
    if (!this.isPaused) {
      this.simulationHost?.update(this.gameTime, dt);

      // Skip non-critical systems in stress test mode
      if (!this.stressTestConfig) {
        // The result screen is the record of the finished match: Barracks
        // queues, House construction and repairs must not change the world
        // behind the banner. Simulation actors stop in the simulation
        // coordinator; these two are the scene-owned world mutators.
        if (shouldAdvancePostMatchWorld(this.gameResult)) {
          t0 = this.profileStart('buildingManager');
          this.buildingManager.update();
          this.profileEnd('buildingManager', t0);
          this.updateTrainingQueues(dt);
        }

        if (!this.aiDisabled && this.gameResult === GameResult.PLAYING) {
          t0 = this.profileStart('enemyAI');
          this.enemyAI.update(this.gameTime, dt);
          this.profileEnd('enemyAI', t0);
        }

        // Progression pipeline — 1s economy/research/victory/season/world ticks,
        // 8s population window, garrison fire, auto-save, and age advancement
        // progress. Cadence decisions and ordering live in the runtime adapter.
        this.progressionHost?.update(this.gameTime, dt);
      }
    }

    // World pipeline — infinite-map streaming → minimap → fog-of-war. Ordering
    // and the stress-test/fog-throttle gates live in the runtime adapter.
    this.worldHost?.update(this.gameTime, dt);

    t0 = this.profileStart('atmosphericSystem');
    this.atmosphericSystem.update(this.gameTime, dt);
    this.profileEnd('atmosphericSystem', t0);

    // Update feedback/notification system
    t0 = this.profileStart('feedbackSystem');
    this.feedbackSystem.update(this.gameTime, dt);
    this.profileEnd('feedbackSystem', t0);

    // Periodic ambient animal calls (every ~8 seconds if camera near animals)
    const seasonAnimalMod = this.currentSeason === Season.WINTER ? 0 : this.currentSeason === Season.AUTUMN ? 0.5 : 1;
    const animalCallInterval = seasonAnimalMod === 0 ? 999999 : Math.round(8000 / seasonAnimalMod);
    if (this.gameTime - this.lastAnimalCallTime > animalCallInterval) {
      this.lastAnimalCallTime = this.gameTime;
      const animals = this.animalSystem.getAnimals();
      if (animals.length > 0) {
        const cam = this.cameras.main;
        const camCenterX = cam.scrollX + cam.width / 2;
        const camCenterY = cam.scrollY + cam.height / 2;
        // Pick a random animal and play its call if it's roughly on screen
        const animal = animals[Math.floor(Math.random() * animals.length)];
        if (animal.visual) {
          const dx = animal.visual.x - camCenterX;
          const dy = animal.visual.y - camCenterY;
          if (Math.abs(dx) < cam.width && Math.abs(dy) < cam.height) {
            this.proceduralSound.playAnimalCall(animal.species, animal.x, animal.y);
          }
        }
      }
    }

    if (!this.stressTestConfig) {
      t0 = this.profileStart('syncVisuals');
      this.syncVisuals();
      this.profileEnd('syncVisuals', t0);
    }

    // Sync UI camera
    this.uiCamera.scrollX = this.cameras.main.scrollX;
    this.uiCamera.scrollY = this.cameras.main.scrollY;
    this.uiCamera.zoom = this.cameras.main.zoom;

    t0 = this.profileStart('proceduralSound');
    this.proceduralSound.update();
    this.profileEnd('proceduralSound', t0);

    // --- Performance report ---
    this.profileFrameCount++;
    const frameTime = performance.now() - frameStart;
    this.profileTimings['_totalFrame'] = (this.profileTimings['_totalFrame'] || 0) + frameTime;

    // R31: Sample every 10 frames in stress tests instead of every frame to prevent allocation pollution.
    const sampleInterval = this.stressTestConfig ? 10 : 30;
    if (this.profileFrameCount % sampleInterval === 0) {
      const intervalFrames = this.profileFrameCount - this.profileSnapshotFrameCount;
      const n = Math.max(1, intervalFrames);
      const delta = (key: string): number => Math.max(0,
        (this.profileTimings[key] || 0) - (this.profileSnapshot[key] || 0));
      const avgUpdate = delta('_totalFrame') / n;
      const avgRender = delta('__render') / n;
      const avgFrame = avgUpdate + avgRender;
      // R32: Filter out all `_`-prefixed metadata entries from system hogs breakdown
      const hogs = Object.entries(this.profileTimings)
        .filter(([key]) => !key.startsWith('_'))
        .map(([name]) => {
          const ms = delta(name) / n;
          return { name, ms, pct: avgFrame > 0 ? (ms / avgFrame) * 100 : 0 };
        })
        .sort((a, b) => b.ms - a.ms)
        .slice(0, 6);
      const wallMs = delta('_wallTime') / n;
      const phaserDeltaMs = delta('_wallDelta') / n;
      this.profileSnapshot = { ...this.profileTimings };
      this.profileSnapshotFrameCount = this.profileFrameCount;

      // R29: Report true wall-time FPS from performance.now() deltas
      const snapshot: PerfSnapshot = {
        timestamp: performance.now(),
        fps: wallMs > 0 ? 1000 / wallMs : (avgFrame > 0 ? 1000 / avgFrame : 0),
        frameMs: wallMs > 0 ? wallMs : avgFrame,
        updateMs: avgUpdate,
        renderMs: avgRender,
        wallMs,
        phaserDeltaMs,
        units: this.units.getLength(),
        hogs,
      };
      const perf = window.__perf;
      perf.latest = snapshot;
      perf.buffer.push(snapshot);
      if (perf.buffer.length > perf.maxSamples) perf.buffer.shift();

      // Also publish via HMR for Vite terminal dashboard
      try {
        import.meta.hot?.send('game:fps', {
          fps: snapshot.fps,
          units: this.units.getLength(),
          frameMs: snapshot.frameMs,
          updateMs: avgUpdate,
          renderMs: avgRender,
          hogs,
        });
      } catch { /* not in dev mode */ }
    }

    if (this.profileFrameCount >= MainScene.PROFILING_REPORT_INTERVAL) {
      const fps = this.game.loop.actualFps.toFixed(1);
      const unitCount = this.units.getLength();
      const visCount = this.units.getChildren().filter(u => (u as unknown as Phaser.GameObjects.Components.Visible).visible).length;
      const n = this.profileFrameCount;
      const avgUpdate = (this.profileTimings['_totalFrame'] || 0) / n;
      const avgRender = (this.profileTimings['__render'] || 0) / n;
      const avgFrame = avgUpdate + avgRender;
      const reports: string[] = [
        `[PERF] ${unitCount} units (${visCount} visible) @ ${fps} FPS | ${avgFrame.toFixed(1)}ms/frame ` +
        `(upd ${avgUpdate.toFixed(1)} + ren ${avgRender.toFixed(1)}) over ${n} frames:`,
      ];
      // R32: Exclude `_`-prefixed metadata from console breakdown
      const sorted = Object.entries(this.profileTimings)
        .filter(([k]) => !k.startsWith('_'))
        .sort(([, a], [, b]) => b - a);
      for (const [label, total] of sorted) {
        const avgMs = total / n;
        const pct = avgFrame > 0 ? ((avgMs / avgFrame) * 100).toFixed(1) : '0.0';
        reports.push(`  ${label}: ${avgMs.toFixed(2)}ms/frame (${pct}%)`);
      }
      reports.push(`  TOTAL (upd+ren): ${avgFrame.toFixed(2)}ms`);
      const pf = this.pathfinder.getPerfReport();
      const pfCache = this.pathfinder.getCacheStats();
      reports.push(`  pathfinder: ${pf.avgPathMs.toFixed(2)}ms/frame (${pf.avgJpsCalls.toFixed(0)} JPS/frame, ${pf.avgFlowMs.toFixed(2)}ms flow)` +
        ` | queue: ${pfCache.queueDepth} depth, ${pf.avgQueueProcessed.toFixed(0)}/frame, ${pf.avgQueueDropped} dropped` +
        ` | cache: ${pfCache.flowFieldCaches}, v${pfCache.gridVersion}`);
      console.warn(reports.join('\n'));

      this.resetProfiling();
    }

    // Phase 8 (A3): dev-mode invariant net — throws with a clear stack if any
    // canonical scalar is broken before systems migrate into GameStateService.
    this.assertStateInvariants();
  }

  /** Copy the current MainScene scalars into a plain snapshot for validation. */
  private snapshotGameState() {
    return {
      resources: { ...this.resources },
      population: this.population,
      maxPopulation: this.maxPopulation,
      happiness: this.happiness,
      taxRate: this.taxRate,
      peacefulMode: this.peacefulMode,
      treatyLength: this.treatyLength,
      dominanceProgress: this.dominanceProgress,
      playerTerritoryPercent: this.playerTerritoryPercent,
      faction: this.faction,
      enemyFaction: this.enemyFaction,
      mapMode: this.mapMode,
      mapWidth: this.mapWidth,
      mapHeight: this.mapHeight,
      bloomIntensity: this.bloomIntensity,
      isFowEnabled: this.isFowEnabled,
      waterAnimationEnabled: this.waterAnimationEnabled,
      currentAge: this.currentAge,
      ageProgress: this.ageProgress,
      isAdvancing: this.isAdvancing,
      nextAge: this.nextAge,
      gameResult: this.gameResult,
      victoryType: this.victoryType,
      aiDisabled: this.aiDisabled,
      mapSeed: this.mapSeed,
      mapPreset: this.mapPreset,
      debugMode: this.debugMode,
      showUnitIndicators: this.showUnitIndicators,
      gameSpeed: this.gameSpeed,
      isPaused: this.isPaused,
      gameTime: this.gameTime,
      currentSeason: this.currentSeason,
      seasonTimer: this.seasonTimer,
    };
  }

  /** Dev-only; throws on a broken canonical-state invariant (A3). */
  private assertStateInvariants(): void {
    if (!this.gameState) return;
    this.gameState.assertValid(this.snapshotGameState());
  }



  // ─── Animated Water Surface (CPU multi-sine, throttled 50ms) ────────

  public setupStressTest() {
    if (!this.stressTestConfig) return;
    const config = this.stressTestConfig;
    const count = config.unitCount ?? 0;
    const enableEnemies = config.enableEnemies === true;
    const centerX = this.mapWidth / 2;
    const centerY = this.mapHeight / 2;

    // Spawn a flat open area for the test by clearing trees near center
    const clearRadius = 600;
    const treeArr = this.trees.getChildren() as Phaser.GameObjects.Image[];
    for (let i = treeArr.length - 1; i >= 0; i--) {
      const t = treeArr[i];
      const dx = t.x - centerX;
      const dy = t.y - centerY;
      if (dx * dx + dy * dy < clearRadius * clearRadius) {
        const treeObj = t as unknown as { visual?: Phaser.GameObjects.GameObject };
        if (treeObj.visual) treeObj.visual.destroy();
        this.trees.remove(treeArr[i], true, true);
      }
    }
    this.pathfinder.markGrid(centerX - clearRadius, centerY - clearRadius, clearRadius * 2, clearRadius * 2, false);

    // Spawn player units in a grid formation near the center-left
    const playerCount = enableEnemies ? Math.floor(count / 2) : count;
    const enemyCount = enableEnemies ? count - playerCount : 0;
    const spacing = 20;

    // Player units (owner=0) on the left side
    const pCols = Math.ceil(Math.sqrt(playerCount));
    const pStartX = (centerX - 130) - (pCols * spacing) / 2;
    const pStartY = centerY - (pCols * spacing) / 2;
    let spawned = 0;
    for (let i = 0; i < pCols; i++) {
      for (let j = 0; j < pCols; j++) {
        if (spawned >= playerCount) break;
        const x = pStartX + i * spacing + Phaser.Math.Between(-4, 4);
        const y = pStartY + j * spacing + Phaser.Math.Between(-4, 4);
        // Mix of unit types for visual variety
        const type = spawned % 3 === 0 ? UnitType.ARCHER : (spawned % 3 === 1 ? UnitType.PIKESMAN : UnitType.CAVALRY);
        this.entityFactory.spawnUnit(type, x, y, 0);
        spawned++;
      }
    }

    // Enemy units (owner=1) on the right side
    if (enableEnemies) {
      // Build some basic buildings for the enemy so it looks like a base
      this.entityFactory.spawnBuilding(BuildingType.TOWN_CENTER, centerX + 400, centerY - 50, 1);
      this.entityFactory.spawnBuilding(BuildingType.BARRACKS, centerX + 350, centerY + 80, 1);
      this.entityFactory.spawnBuilding(BuildingType.HOUSE, centerX + 450, centerY + 50, 1);
      this.mapGenerationSystem.spawnStartingGoldMines(centerX + 400, centerY - 50);

      const eCols = Math.ceil(Math.sqrt(enemyCount));
      const eStartX = (centerX + 130) - (eCols * spacing) / 2;
      const eStartY = centerY - (eCols * spacing) / 2;
      let eSpawned = 0;
      for (let i = 0; i < eCols; i++) {
        for (let j = 0; j < eCols; j++) {
          if (eSpawned >= enemyCount) break;
          const x = eStartX + i * spacing + Phaser.Math.Between(-4, 4);
          const y = eStartY + j * spacing + Phaser.Math.Between(-4, 4);
          // Enemies get Pikesman, Legion, and Cavalry for a more intimidating force
          const type = eSpawned % 4 === 0 ? UnitType.LEGION : (eSpawned % 4 === 1 ? UnitType.CAVALRY : UnitType.PIKESMAN);
          this.entityFactory.spawnUnit(type, x, y, 1);
          eSpawned++;
        }
      }

      // Auto-command enemy units to attack the player's nearest unit
      const enemyUnits = this.units.getChildren().filter((u) => u.getData('owner') === 1) as Phaser.GameObjects.GameObject[];
      const playerUnits = this.units.getChildren().filter((u) => u.getData('owner') === 0) as Phaser.GameObjects.GameObject[];
      if (enemyUnits.length > 0 && playerUnits.length > 0) {
        // Find the closest player unit to the center of the enemy blob
        let closestDist = Number.MAX_VALUE;
        let closestTarget: Phaser.GameObjects.GameObject | null = null;
        for (const pu of playerUnits) {
          const d = Phaser.Math.Distance.Between(
            (enemyUnits[0] as Phaser.GameObjects.Image).x, (enemyUnits[0] as Phaser.GameObjects.Image).y,
            (pu as Phaser.GameObjects.Image).x, (pu as Phaser.GameObjects.Image).y
          );
          if (d < closestDist) {
            closestDist = d;
            closestTarget = pu;
          }
        }
        if (closestTarget) {
          this.unitSystem.commandAttack(enemyUnits, closestTarget);
        }
        const closestEnemy = enemyUnits[0] ?? null;
        if (closestEnemy) {
          this.unitSystem.commandAttack(playerUnits, closestEnemy);
        }
      }

      this.feedbackSystem.showFloatingText(
        centerX + 200,
        centerY - 120,
        `${enemyCount} ENEMIES SPAWNED!`,
        '#ef4444'
      );
    }
    // Peaceful stress: hide visuals and disable physics for stationary units.
    // Combat stress: keep physics + visuals enabled so liquid combat runs.
    const peacefulStress = !enableEnemies;
    if (peacefulStress) {
      for (const unit of this.units.getChildren() as Phaser.GameObjects.GameObject[]) {
        const container = unit.getData('squadContainer');
        if (container) {
          container.setVisible(true);
        }
        const unitVisual = (unit as any).visual as Phaser.GameObjects.Container | undefined; // eslint-disable-line @typescript-eslint/no-explicit-any
        if (unitVisual) {
          unitVisual.setVisible(false);
        }
        const body = (unit as Phaser.GameObjects.Arc).body as Phaser.Physics.Arcade.Body | undefined;
        if (body) {
          body.enable = false;
          body.checkCollision.none = true;
        }
        (unit as Phaser.GameObjects.Arc).setVisible(false);
      }
    }
    // Pre-allocate stress DOT bobs ONLY for peaceful stress — combat stress uses full rendering.
    if (peacefulStress) {
      const blitter = this.squadSystem.lodDotBlitter;
      const stressUnits = this.units.getChildren() as unknown as GameUnit[];
      for (let i = 0; i < stressUnits.length; i++) {
        if (i % STRESS_RENDER_INTERVAL !== 0) continue;
        const unit = stressUnits[i];
        const bob = blitter.create(unit.x, unit.y);
        bob.tint = this.getFactionColor(unit.getData('owner') as number);
        unit.setData('stressBob', bob);
      }
    }
    // Skip auto-selection in stress mode — avoids selection-ring Graphics draws.
    if (!this.stressTestConfig) {
      const allUnits = this.units.getChildren() as Phaser.GameObjects.GameObject[];
      this.inputManager.selectedUnits = [];
      for (const unit of allUnits) {
        if (unit.getData('owner') === 0) {
          const u = unit as unknown as { setSelected?: (sel: boolean) => void };
          if (u.setSelected) u.setSelected(true);
          this.inputManager.selectedUnits.push(unit);
        }
      }
      this.inputManager.emitSelectionChanged();
    }

    // Zoom out to see the whole battlefield
    this.cameras.main.zoomTo(0.35, 1000);

    // Show floating label
    const labelText = enableEnemies
      ? `BATTLE ROYALE: ${playerCount} vs ${enemyCount} — Watch them clash!`
      : `${count} Units Spawned — Right-click to move`;
    this.feedbackSystem.showFloatingText(
      this.cameras.main.worldView.centerX,
      this.cameras.main.worldView.centerY - 100,
      labelText,
      enableEnemies ? '#ef4444' : '#D4AF37'
    );

    console.warn(`[STRESS TEST] Spawned ${count} units. Flow field threshold is ${12}. All units selected. Right-click to command move.`);
  }
  public setupCityStress(): void {
    if (!this.stressTestConfig?.city) return;
    const density = this.stressTestConfig.density ?? 'high';
    const densityMultiplier = { high: 1, medium: 0.7, low: 0.4 }[density];
    const centerX = this.mapWidth / 2;
    const centerY = this.mapHeight / 2;

    this.terrainSystem.flattenAroundWorld(centerX, centerY, 500, this.terrainSystem.getWaterLevel() + 0.06);
    this.pathfinder.applyWaterMask(
      (wx, wy) => this.terrainSystem.getHeightAt(wx, wy),
      this.terrainSystem.getWaterLevel(),
    );

    const buildingTypes: BuildingType[] = [];
    const addBuildings = (type: BuildingType, count: number) => {
      for (let i = 0; i < Math.max(1, Math.round(count * densityMultiplier)); i++) {
        buildingTypes.push(type);
      }
    };
    addBuildings(BuildingType.HOUSE, 12);
    addBuildings(BuildingType.MARKET, 4);
    addBuildings(BuildingType.FARM, 6);
    addBuildings(BuildingType.LUMBER_CAMP, 2);
    addBuildings(BuildingType.HUNTERS_LODGE, 2);
    addBuildings(BuildingType.SMALL_PARK, 2);

    let spawnedBuildings = 0;
    let attempts = 0;
    for (const type of buildingTypes) {
      let placed = false;
      while (!placed && attempts < 600) {
        attempts++;
        const angle = Math.random() * Math.PI * 2;
        const radius = 140 + Math.sqrt(Math.random()) * 280;
        const x = centerX + Math.cos(angle) * radius;
        const y = centerY + Math.sin(angle) * radius;
        if (!this.canPlaceBuilding(x, y, type)) continue;
        this.entityFactory.spawnBuilding(type, x, y, 0);
        spawnedBuildings++;
        placed = true;
      }
    }

    // Add 50 real villagers for a visibly occupied settlement. Ambient
    // citizens remain Blitter bobs and are never inserted into scene.units.
    const villagerCount = 50;
    this.population = 170;
    this.maxPopulation = 240;
    for (let i = 0; i < villagerCount; i++) {
      const angle = Math.random() * Math.PI * 2;
      const radius = 60 + Math.sqrt(Math.random()) * 200;
      this.villagerSystem.spawnVillager(
        centerX + Math.cos(angle) * radius,
        centerY + Math.sin(angle) * radius,
        0,
      );
    }

    this.economySystem.updateStats();
    this.cameras.main.zoomTo(0.4, 1000);
    this.cameras.main.centerOn(centerX, centerY);
    this.feedbackSystem.showFloatingText(
      centerX,
      centerY,
      `CITY DENSITY TEST: ${spawnedBuildings} buildings, ${this.population} population`,
      '#D4AF37',
    );
    console.warn(`[CITY STRESS] Density=${density}, buildings=${spawnedBuildings}, population=${this.population}, ambient=${this.getAmbientCitizenCount()}`);
  }

  private canPlaceBuilding(x: number, y: number, type: BuildingType): boolean {
    const def = BUILDINGS[type];
    if (!def) return false;
    const waterLevel = this.terrainSystem.getWaterLevel();
    const halfWidth = def.width / 2;
    const halfHeight = def.height / 2;
    const samplePoints: [number, number][] = [
      [x, y],
      [x - halfWidth, y - halfHeight],
      [x + halfWidth, y - halfHeight],
      [x - halfWidth, y + halfHeight],
      [x + halfWidth, y + halfHeight],
    ];
    if (samplePoints.some(([sx, sy]) => this.terrainSystem.getHeightAt(sx, sy) < waterLevel)) return false;
    if (!this.terrainSystem.getSlopeAt(x, y).isBuildable) return false;

    const bounds = new Phaser.Geom.Rectangle(x - halfWidth, y - halfHeight, def.width, def.height);
    for (const building of this.buildings.getChildren()) {
      if (building?.scene && this.rectanglesOverlap(bounds, (building as Phaser.GameObjects.Image).getBounds())) return false;
    }
    for (const tree of this.trees.getChildren()) {
      if (tree?.scene && bounds.contains((tree as Phaser.GameObjects.Image).x, (tree as Phaser.GameObjects.Image).y)) return false;
    }
    return true;
  }

  private rectanglesOverlap(a: Phaser.Geom.Rectangle, b: Phaser.Geom.Rectangle): boolean {
    return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
  }


  // ─── Save / Load ─────────────────────────────────────────────────────
  public saveGame(): void {
    if (this.stressTestConfig) return; // Don't save stress tests
    if (this.gameResult !== GameResult.PLAYING) return; // Don't save finished games
    try {
      const save = serializeGame(this);
      saveToLocalStorage(save);
      this.feedbackSystem.addNotification('💾 Game saved', 'info', 2000);
    } catch (e) {
      console.error('[MainScene] Save failed:', e);
      this.feedbackSystem.addNotification('⚠️ Save failed!', 'danger', 3000);
    }
  }

  public loadGame(): boolean {
    const save = loadFromLocalStorage();
    if (!save) return false;
    try {
      deserializeGame(this, save);
      this.feedbackSystem.addNotification('💾 Game loaded!', 'success', 3000);
      return true;
    } catch (e) {
      console.error('[MainScene] Load failed:', e);
      this.feedbackSystem.addNotification('⚠️ Load failed!', 'danger', 3000);
      return false;
    }
  }

  /** True when the building is a live player-owned Barracks (owner 0). */
  private isPlayerBarracks(b: Phaser.GameObjects.GameObject): b is Phaser.GameObjects.Rectangle {
    return b.active && b.getData('def')?.type === BuildingType.BARRACKS && b.getData('owner') === 0;
  }

  private getTrainQueue(building: Phaser.GameObjects.GameObject): TrainJob[] {
    let queue = building.getData('trainQueue') as TrainJob[] | undefined;
    if (!Array.isArray(queue)) {
      queue = [];
      building.setData('trainQueue', queue);
    }
    return queue;
  }

  /** Population slots promised to queued units; the cap check and villager growth must respect them. */
  public getQueuedTrainingPopulation(): number {
    let total = 0;
    const children = this.buildings.getChildren();
    for (let i = 0; i < children.length; i++) {
      const b = children[i];
      if (!this.isPlayerBarracks(b)) continue;
      const q = b.getData('trainQueue') as TrainJob[] | undefined;
      if (Array.isArray(q)) total += q.length;
    }
    return total;
  }

  /** Barracks the HUD train buttons act on: the selected one, else the first player Barracks. */
  private resolveTrainingBarracks(): Phaser.GameObjects.Rectangle | null {
    const selected = this.inputManager.selectedBuilding as Phaser.GameObjects.Rectangle | null;
    if (selected?.active !== false && selected?.getData('def')?.type === BuildingType.BARRACKS && selected.getData('owner') === 0) {
      return selected;
    }
    const children = this.buildings.getChildren();
    for (let i = 0; i < children.length; i++) {
      const b = children[i];
      if (this.isPlayerBarracks(b)) return b;
    }
    return null;
  }

  handleUnitSpawnRequest(type: UnitType) {
    const cost = UNIT_TRAIN_COST[type];

    if (!this.isUnitUnlockedForPlayer(type)) {
      this.feedbackSystem.showFloatingText(
        this.cameras.main.worldView.centerX, this.cameras.main.worldView.centerY,
        "Advance to a higher age to train this unit!", "#ff6b6b"
      );
      return;
    }
    const shortfall = getTrainShortfall(type, this.resources);
    if (shortfall) {
      const anchor = this.resolveTrainingBarracks();
      const cam = this.cameras.main.worldView;
      this.feedbackSystem.showFloatingText(
        anchor ? anchor.x : cam.centerX,
        anchor ? anchor.y - 40 : cam.centerY,
        shortfall.message,
        '#ff6b6b',
      );
      return;
    }

    const barracks = this.resolveTrainingBarracks();
    if (!barracks) {
      this.feedbackSystem.showFloatingText(this.cameras.main.worldView.centerX, this.cameras.main.worldView.centerY, "Build a Barracks first!", "#ff0000");
      return;
    }
    const queue = this.getTrainQueue(barracks);
    if (!enqueueTrain(queue, type)) {
      this.feedbackSystem.showFloatingText(barracks.x, barracks.y - 40, "Training queue full", "#ff6b6b");
      return;
    }
    // Resources are committed at enqueue so cancel can refund them in full.
    this.gameState.spendResources({ food: cost.food, gold: cost.gold });
    this.economySystem.updateStats();
  }

  /** Cancels the newest queued unit on the selected Barracks and refunds it in full. */
  public handleCancelTraining(): void {
    const barracks = this.resolveTrainingBarracks();
    if (!barracks) return;
    const job = cancelLastTrain(this.getTrainQueue(barracks));
    if (!job) return;
    const cost = UNIT_TRAIN_COST[job.type];
    this.gameState.addResources({ food: cost.food, gold: cost.gold });
    this.economySystem.updateStats();
  }

  private updateTrainingQueues(dt: number): void {
    let changed = false;
    let hasActiveQueue = false;
    const children = this.buildings.getChildren();
    for (let i = 0; i < children.length; i++) {
      const barracks = children[i];
      if (!this.isPlayerBarracks(barracks)) continue;
      const queue = barracks.getData('trainQueue') as TrainJob[] | undefined;
      if (!Array.isArray(queue) || queue.length === 0) continue;
      hasActiveQueue = true;
      const wasBlocked = isTrainBlocked(queue);
      const produced = advanceTrainQueue(queue, dt, (type) => {
        // Housing can vanish mid-training; the finished unit waits at the door.
        if (this.population >= this.maxPopulation) return false;
        return this.spawnTrainedUnit(type, barracks);
      });
      if (produced > 0) changed = true;
      if (!wasBlocked && isTrainBlocked(queue)) {
        this.feedbackSystem.showFloatingText(barracks.x, barracks.y - 40, "Needs housing", "#ff6b6b");
      }
    }
    // Progress bar refresh at ~4Hz keeps React renders cheap; skip entirely when no barracks has a queue.
    if (changed || (hasActiveQueue && this.time.now - this.lastTrainingHudRefresh > 250)) {
      this.lastTrainingHudRefresh = this.time.now;
      this.economySystem.updateStats();
    }
  }

  private lastTrainingHudRefresh = 0;

  private spawnTrainedUnit(type: UnitType, barracks: Phaser.GameObjects.Rectangle): boolean {
    const unit = this.entityFactory.spawnUnit(type, barracks.x + 60, barracks.y + 60, 0) as GameUnit | null | undefined;
    if (!unit) return false;
    this.feedbackSystem.addNotification(`⚔️ ${type} ready`, 'success', 2500);
    this.feedbackSystem.showFloatingText(barracks.x, barracks.y - 40, `${type} ready`, "#86efac");
    const waypoint = barracks.getData('waypoint');
    if (waypoint) {
      this.time.delayedCall(500, () => {
        if (!unit.active) return;
        this.unitSystem.commandMove([unit as unknown as Phaser.GameObjects.GameObject], new Phaser.Math.Vector2(waypoint.x, waypoint.y));
      });
    }
    return true;
  }

  /**
   * Update the unit spatial hash only when a unit's cell coordinate changed.
   * Uses previous world position snapshots instead of velocity, so teleported,
   * pushed, or formation-repositioned units are never stranded in a stale cell.
   */
  updateUnitSpatialHash() {
    const allUnits = this.units.getChildren();
    for (let i = 0; i < allUnits.length; i++) {
      const u = allUnits[i] as Phaser.GameObjects.Image & { body?: Phaser.Physics.Arcade.Body };
      const lastX = u.getData('_shX') as number | undefined;
      const lastY = u.getData('_shY') as number | undefined;
      // First sighting or any movement/teleport → refresh the spatial bucket.
      if (lastX !== u.x || lastY !== u.y) {
        u.setData('_shX', u.x);
        u.setData('_shY', u.y);
        this.unitSpatialHash.update(u);
      }
    }
  }

  /**
   * Align the background ground TileSprite to the active camera viewport only when
   * camera scroll, zoom, or dimensions change, reusing scratch vectors to avoid
   * per-frame allocations on stationary frames.
   */
  private syncGroundLayerToCamera(cam: Phaser.Cameras.Scene2D.Camera): void {
    if (
      this._lastGroundCamScrollX === cam.scrollX &&
      this._lastGroundCamScrollY === cam.scrollY &&
      this._lastGroundCamZoom === cam.zoom &&
      this._lastGroundCamWidth === cam.width &&
      this._lastGroundCamHeight === cam.height
    ) {
      return;
    }
    this._lastGroundCamScrollX = cam.scrollX;
    this._lastGroundCamScrollY = cam.scrollY;
    this._lastGroundCamZoom = cam.zoom;
    this._lastGroundCamWidth = cam.width;
    this._lastGroundCamHeight = cam.height;

    const topLeftOut = (this._groundTopLeft ??= new Phaser.Math.Vector2());
    const bottomRightOut = (this._groundBottomRight ??= new Phaser.Math.Vector2());
    const topLeft = cam.getWorldPoint(0, 0, topLeftOut);
    const bottomRight = cam.getWorldPoint(cam.width, cam.height, bottomRightOut);
    const width = bottomRight.x - topLeft.x;
    const height = bottomRight.y - topLeft.y;

    this.groundLayer.setPosition(topLeft.x, topLeft.y);
    this.groundLayer.setSize(width, height);
    this.groundLayer.tilePositionX = topLeft.x / this.groundScale;
    this.groundLayer.tilePositionY = topLeft.y / this.groundScale;
  }

  syncVisuals() {
    // Buildings: update visual depth only when position or external depth changed
    const buildingChildren = this.buildings.getChildren();
    for (let i = 0; i < buildingChildren.length; i++) {
      const b = buildingChildren[i] as Phaser.GameObjects.Image & {
        visual?: Phaser.GameObjects.Container;
        _syncDepthX?: number;
        _syncDepthY?: number;
        _syncDepthVal?: number;
      };
      const visual = b.visual;
      if (!visual) continue;
      if (b._syncDepthX === b.x && b._syncDepthY === b.y && visual.depth === b._syncDepthVal) {
        continue;
      }
      const h = this.terrainSystem.getHeightAt(b.x, b.y);
      const depth = isoElevDepth(b.x, b.y, h);
      b._syncDepthX = b.x;
      b._syncDepthY = b.y;
      b._syncDepthVal = depth;
      visual.setDepth(depth);
    }

    // Units: only sync non-squad units (villagers, animals) when position or visual transform changed
    const iso = (this._syncIsoScratch ??= { x: 0, y: 0 });
    const unitChildren = this.units.getChildren();
    for (let i = 0; i < unitChildren.length; i++) {
      const u = unitChildren[i] as Phaser.GameObjects.Sprite & {
        visual?: Phaser.GameObjects.Container;
        _syncVisX?: number;
        _syncVisY?: number;
        _syncIsoX?: number;
        _syncIsoY?: number;
      };
      if (u.getData('squadContainer')) continue;
      const visual = u.visual;
      if (!visual || !visual.visible) continue;
      if (
        u._syncVisX === u.x &&
        u._syncVisY === u.y &&
        visual.x === u._syncIsoX &&
        visual.y === u._syncIsoY &&
        visual.depth === u._syncIsoY
      ) {
        continue;
      }
      const h = this.terrainSystem.getHeightAt(u.x, u.y);
      toIsoElevInto(iso, u.x, u.y, h);
      u._syncVisX = u.x;
      u._syncVisY = u.y;
      u._syncIsoX = iso.x;
      u._syncIsoY = iso.y;
      visual.setPosition(iso.x, iso.y);
      visual.setDepth(iso.y);
    }
  }

  // --- Age Advancement ---

  public startAgeAdvancement(): void {
    if (this.isAdvancing) return;
    const next = getNextAge(this.currentAge);
    if (!next) return;
    const config = AGE_CONFIGS[next];
    if (this.resources.food < config.cost.food || this.resources.gold < config.cost.gold) {
      this.feedbackSystem.showFloatingText(
        this.cameras.main.worldView.centerX, this.cameras.main.worldView.centerY,
        'Need ' + config.cost.food + 'F ' + config.cost.gold + 'G to advance!', '#ff6b6b'
      );
      return;
    }
    for (const req of config.requiredBuildings) {
      const owned = this.buildings.getChildren().filter(
        (b) => b.getData('owner') === 0 && b.getData('def')?.type === req.type && b.getData('hp') > 0
      ).length;
      if (owned < req.count) {
        this.feedbackSystem.showFloatingText(
          this.cameras.main.worldView.centerX, this.cameras.main.worldView.centerY,
          'Need ' + req.count + 'x ' + req.type + ' to advance!', '#ff6b6b'
        );
        return;
      }
    }
    this.gameState.spendResources({ food: config.cost.food, gold: config.cost.gold });
    this.isAdvancing = true;
    this.nextAge = next;
    this.ageProgress = 0;
    const tc = this.buildings.getChildren().find(
      (b) => b.getData('owner') === 0 && b.getData('def')?.type === BuildingType.TOWN_CENTER
    ) as Phaser.GameObjects.Image | undefined;
    if (tc) {
      this.proceduralSound.playAgeAdvance(tc.x, tc.y);
      const iso = toIso(tc.x, tc.y);
      this.feedbackSystem.showFloatingText(iso.x, iso.y - 40, 'Researching ' + config.name + '...', '#facc15');
    }
  }

  private completeAgeAdvancement(): void {
    if (!this.nextAge) return;
    this.currentAge = this.nextAge;
    this.isAdvancing = false;
    this.ageProgress = 0;
    this.nextAge = null;
    const config = AGE_CONFIGS[this.currentAge];
    this.events.emit(EVENTS.AGE_ADVANCED, this.currentAge);
    this.feedbackSystem.addNotification(`🏛️ ${config.name} begins!`, 'info', 6000);
    this.economySystem.updateStats();
    const tc = this.buildings.getChildren().find(
      (b) => b.getData('owner') === 0 && b.getData('def')?.type === BuildingType.TOWN_CENTER
    ) as Phaser.GameObjects.Image | undefined;
    if (tc) {
      this.proceduralSound.playAgeAdvance(tc.x, tc.y);
      const iso = toIso(tc.x, tc.y);
      this.feedbackSystem.showFloatingText(iso.x, iso.y - 40, config.name + ' reached!', '#4ade80');
    }
  }

  public getAgeUnlockedUnits(): UnitType[] {
    const config = AGE_CONFIGS[this.currentAge];
    return config ? [...config.unlocksUnits] : [];
  }

  public isUnitUnlockedForPlayer(unitType: UnitType): boolean {
    const config = AGE_CONFIGS[this.currentAge];
    if (!config) return false;
    return config.unlocksUnits.includes(unitType);
  }

}
