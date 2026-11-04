import type Phaser from 'phaser';
import type { GameStateService } from './GameStateService';
import type { EntityRegistryService } from './EntityRegistryService';
import type { SystemRegistry } from './SystemRegistry';

/**
 * Minimal rendering and scene-level accessor interface for visual,
 * camera, and engine operations without exposing the concrete MainScene god-class.
 */
export interface StressTestOptions {
  unitCount?: number;
  enableEnemies?: boolean;
  city?: boolean;
  density?: 'high' | 'medium' | 'low';
}

export interface GameSceneAccessor {
  readonly cameras?: Phaser.Cameras.Scene2D.CameraManager;
  readonly add?: Phaser.GameObjects.GameObjectFactory;
  readonly time?: Phaser.Time.Clock;
  readonly scale?: Phaser.Scale.ScaleManager;
  readonly game?: Phaser.Game;
  readonly stressTestConfig?: StressTestOptions | null;
  updateUnitSpatialHash?(): void;
  checkWinLose?(): void;
  advanceSeason?(): void;
  respawnGoldMines?(now: number): void;
  fireGarrison?(): void;
  saveGame?(): void;
  advanceAgeProgress?(dt: number): void;
  notify?(message: string, type?: 'info' | 'success' | 'warning' | 'error', duration?: number): void;
}

/**
 * Authoritative unified context for game runtime systems and services.
 * Replaces direct MainScene dependencies across the simulation, world,
 * and progression pipelines.
 */
export interface GameContext<TScene extends object = GameSceneAccessor> {
  readonly state: GameStateService;
  readonly entities: EntityRegistryService;
  readonly systems: SystemRegistry;
  readonly events: Phaser.Events.EventEmitter;
  readonly scene: TScene;
}

export interface GameContextOptions<TScene extends object = GameSceneAccessor> {
  state: GameStateService;
  entities: EntityRegistryService;
  systems: SystemRegistry;
  events: Phaser.Events.EventEmitter;
  scene: TScene;
}

/**
 * Default implementation of GameContext that bundles references to
 * core runtime services, registries, and the scene accessor.
 */
export class DefaultGameContext<TScene extends object = GameSceneAccessor> implements GameContext<TScene> {
  public readonly state: GameStateService;
  public readonly entities: EntityRegistryService;
  public readonly systems: SystemRegistry;
  public readonly events: Phaser.Events.EventEmitter;
  public readonly scene: TScene;

  constructor(options: GameContextOptions<TScene>) {
    this.state = options.state;
    this.entities = options.entities;
    this.systems = options.systems;
    this.events = options.events;
    this.scene = options.scene;
  }
}
