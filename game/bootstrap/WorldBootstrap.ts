import Phaser from 'phaser';

import { MAP_SIZES } from '../../constants';
import { MapMode, MapSize } from '../../types';
import { LoadingWorkProgress, yieldToBrowser } from '../../utils/gameLoading';
import { MainScene } from '../MainScene';
import { Pathfinder } from '../systems/Pathfinder';
import { EntityFactory } from '../systems/EntityFactory';
import { SquadSystem } from '../systems/SquadSystem';
import { UnitSystem } from '../systems/UnitSystem';
import { SpriteGhostBuildingManager } from '../systems/SpriteGhostBuildingManager';
import { EconomySystem } from '../systems/EconomySystem';
import { InputManager } from '../systems/InputManager';
import { ProactiveEnemyAISystem } from '../systems/ProactiveEnemyAISystem';
import { MapGenerationSystem } from '../systems/MapGenerationSystem';
import { CullingSystem } from '../systems/CullingSystem';
import { FeedbackSystem } from '../systems/FeedbackSystem';
import { AtmosphericSystem } from '../systems/AtmosphericSystem';
import { DayNightSystem } from '../systems/DayNightSystem';
import { LightingEffectsSystem } from '../systems/LightingEffectsSystem';
import { VillagerSystem } from '../systems/VillagerSystem';
import { StrongholdWorkforceSystem } from '../systems/StrongholdWorkforceSystem';
import { installVillagerWorkforceInput } from '../systems/VillagerWorkforceInput';
import { AnimalSystem } from '../systems/AnimalSystem';
import { AmbientPopulationSystem } from '../systems/AmbientPopulationSystem';
import { ContextualPropSystem } from '../systems/ContextualPropSystem';
import { LogisticsCartSystem } from '../systems/LogisticsCartSystem';
import { EmergentDistrictSystem } from '../systems/EmergentDistrictSystem';
import { ProceduralSoundSystem } from '../systems/ProceduralSoundSystem';
import { DynamicMusicSystem } from '../systems/DynamicMusicSystem';
import { ClashSystem } from '../systems/ClashSystem';
import { LiquidCombatSystem } from '../systems/LiquidCombatSystem';
import { ResearchManager } from '../systems/ResearchManager';
import { TerrainSystem } from '../systems/TerrainSystem';
import { InfiniteMapSystem } from '../systems/InfiniteMapSystem';
import { SpatialHash } from '../utils/SpatialHash';
import { createSeededRandom } from '../utils/seededRandom';
import { applyAdaptiveTerrainTextureDetailPass } from './AdaptiveTerrainTextureDetailPass';
import { applyAdaptiveTerrainVisuals } from './AdaptiveTerrainVisualBootstrap';
import { installLegacyVillagerSpawnBridge } from './VillagerSpawnBridge';
import { installRepairCommandBridge } from './RepairCommandBridge';

export interface WorldBootstrapProgress extends LoadingWorkProgress {
  progress: number;
  phase: string;
}

/**
 * Owns the construction and dependency assembly of the world/system layer
 * for MainScene. Keeps behavior identical to the original MainScene.create()
 * ordering: infrastructure → systems → terrain → map bounds.
 *
 * Water rendering, UI/event bindings, save/load, stress-test and profiler
 * setup intentionally remain in MainScene for later decomposition slices.
 */
export class WorldBootstrap {
  constructor(private readonly scene: MainScene) {}

  initialize(): void {
    this.createWorldInfrastructure();
    this.createSystems();
    this.initializeTerrain();
    this.initializeMapBounds();
  }

  async initializeAsync(onProgress?: (progress: WorldBootstrapProgress) => void): Promise<void> {
    this.createWorldInfrastructure();
    onProgress?.({
      progress: 0.04,
      phase: 'Building world systems',
      detail: 'Allocating world layers and spatial indexes',
      processed: 1,
      total: 4,
    });
    await yieldToBrowser();

    this.createSystems();
    onProgress?.({
      progress: 0.10,
      phase: 'Building world systems',
      detail: 'Starting simulation systems',
      processed: 2,
      total: 4,
    });
    await yieldToBrowser();

    await this.initializeTerrainAsync(onProgress);

    this.initializeMapBounds();
    onProgress?.({
      progress: 1,
      phase: 'Terrain ready',
      detail: 'World bounds and pathfinding are ready',
      processed: 4,
      total: 4,
    });
    await yieldToBrowser();
  }

  private createWorldInfrastructure(): void {
    const scene = this.scene;

    scene.pathfinder = new Pathfinder(scene.mapWidth, scene.mapHeight);
    scene.treeSpatialHash = new SpatialHash(250); // 250px cells (approx 1-2 trees width)
    scene.unitSpatialHash = new SpatialHash(150); // 150px cells for unit queries

    // Create World Layer for PostFX
    scene.worldLayer = scene.add.layer();

    scene.groundLayer = scene.add.tileSprite(0, 0, scene.scale.width, scene.scale.height, 'ground');
    scene.groundLayer.setOrigin(0, 0);
    scene.groundLayer.setDepth(-20000);
    // Green multiply on brown ground tex → grass, not grey dirt
    scene.groundLayer.setTint(0xb4e070);
    scene.worldLayer.add(scene.groundLayer);
    scene.groundLayer.setTileScale(scene.groundScale);

    scene.units = scene.add.group({ runChildUpdate: true });
    // Hook into unit group to maintain spatial hash
    scene.units.on('create', (item: Phaser.GameObjects.GameObject) => scene.unitSpatialHash.insert(item));
    scene.units.on('remove', (item: Phaser.GameObjects.GameObject) => scene.unitSpatialHash.remove(item));
    scene.buildings = scene.add.group();
    scene.trees = scene.add.group();
    scene.treeVisuals = scene.add.group(); // Visual pool
    scene.worldVisuals = scene.add.group(); // General visuals (units, buildings)

    // Hook into tree group to maintain spatial hash
    scene.trees.on('create', (item: Phaser.GameObjects.GameObject) => scene.treeSpatialHash.insert(item));
    scene.trees.on('remove', (item: Phaser.GameObjects.GameObject) => scene.treeSpatialHash.remove(item));
  }

  private createSystems(): void {
    const scene = this.scene;
    const ctx = scene.getGameContext();

    scene.entityFactory = new EntityFactory(ctx);
    scene.squadSystem = new SquadSystem(ctx);
    scene.unitSystem = new UnitSystem(ctx);
    scene.buildingManager = new SpriteGhostBuildingManager(ctx);
    scene.economySystem = new EconomySystem(ctx);
    scene.inputManager = new InputManager(ctx);
    installRepairCommandBridge(scene);
    scene.enemyAI = new ProactiveEnemyAISystem(ctx);

    const mapRng = createSeededRandom(scene.mapSeed);
    scene.mapGenerationSystem = new MapGenerationSystem(ctx, mapRng);

    scene.cullingSystem = new CullingSystem(ctx);
    scene.feedbackSystem = new FeedbackSystem(ctx);
    scene.atmosphericSystem = new AtmosphericSystem(ctx);
    scene.dayNightSystem = new DayNightSystem(ctx);
    new LightingEffectsSystem(scene);
    scene.villagerSystem = new VillagerSystem(ctx);
    installLegacyVillagerSpawnBridge(scene);
    installVillagerWorkforceInput(scene);
    new StrongholdWorkforceSystem(scene);
    scene.animalSystem = new AnimalSystem(ctx);
    // Render-only civilian crowd. It self-registers with scene UPDATE/SHUTDOWN
    // and never enters the units group, physics, spatial hash, or pathfinder.
    scene.ambientSystem = new AmbientPopulationSystem(ctx);
    // Render-only contextual settlement clutter (batched Blitter, deterministic).
    ctx.systems.contextualPropSystem = new ContextualPropSystem(ctx);
    // Living City Phase 5: pooled, road-aware, raidable supply carts.
    ctx.systems.logisticsCartSystem = new LogisticsCartSystem(ctx);
    // Living City Phase 6: emergent district detection, world banners, and district alerts.
    ctx.systems.emergentDistrictSystem = new EmergentDistrictSystem(ctx);
    scene.proceduralSound = new ProceduralSoundSystem(ctx);
    new DynamicMusicSystem(scene);
    scene.clashSystem = new ClashSystem(ctx);
    scene.liquidCombat = new LiquidCombatSystem(ctx);
    scene.researchManager = new ResearchManager(ctx);

    scene.terrainSystem = new TerrainSystem(ctx, scene.mapWidth, scene.mapHeight, scene.mapSeed, scene.mapPreset);
  }

  private initializeTerrain(): void {
    const scene = this.scene;

    scene.terrainSystem.generateHeightMap();
    this.prepareTerrainSpawnAreas();
    scene.terrainSystem.generateRivers();
    scene.terrainSystem.applyVisualTinting();
    // Wire biome pathfinding costs to terrain
    scene.pathfinder.updateTerrainCosts(scene.terrainSystem, scene.currentSeason);
  }

  private async initializeTerrainAsync(onProgress?: (progress: WorldBootstrapProgress) => void): Promise<void> {
    const scene = this.scene;

    await scene.terrainSystem.generateHeightMapAsync((work) => {
      const ratio = work.total > 0 ? work.processed / work.total : 0;
      onProgress?.({
        ...work,
        progress: 0.10 + ratio * 0.24,
        phase: 'Generating terrain',
      });
    });

    this.prepareTerrainSpawnAreas();
    scene.terrainSystem.generateRivers();
    onProgress?.({
      progress: 0.38,
      phase: 'Carving terrain',
      detail: 'Flattening spawn areas and tracing river valleys',
      processed: 1,
      total: 1,
    });
    await yieldToBrowser();

    const reportPaintingProgress = (work: LoadingWorkProgress) => {
      const ratio = work.total > 0 ? work.processed / work.total : 0;
      onProgress?.({
        ...work,
        progress: 0.38 + ratio * 0.52,
        phase: 'Painting terrain',
      });
    };

    // Full-resolution gameplay terrain is always preserved. Large/Huge only
    // reduce the visual raster so peak browser/GPU memory remains bounded.
    if (scene.mapWidth >= MAP_SIZES[MapSize.LARGE]) {
      await applyAdaptiveTerrainVisuals(scene, reportPaintingProgress);
      await applyAdaptiveTerrainTextureDetailPass(scene, reportPaintingProgress);
    } else {
      await scene.terrainSystem.applyVisualTintingAsync(reportPaintingProgress);
    }

    onProgress?.({
      progress: 0.94,
      phase: 'Preparing navigation',
      detail: 'Applying biome movement costs',
      processed: 1,
      total: 1,
    });
    await yieldToBrowser();
    scene.pathfinder.updateTerrainCosts(scene.terrainSystem, scene.currentSeason);
  }

  private prepareTerrainSpawnAreas(): void {
    const scene = this.scene;

    // Guarantee dry land at faction spawn points — raise terrain above water
    const spawnSafeRadius = 150;
    const spawnMinHeight = scene.terrainSystem.getWaterLevel() + 0.05;
    const cx = scene.mapWidth / 2;
    const cy = scene.mapHeight / 2;
    scene.terrainSystem.flattenAroundWorld(cx, cy, spawnSafeRadius, spawnMinHeight);
    // Flatten AI base corner
    const aiBaseX = scene.mapWidth * 0.15;
    const aiBaseY = scene.mapHeight * 0.15;
    scene.terrainSystem.flattenAroundWorld(aiBaseX, aiBaseY, spawnSafeRadius, spawnMinHeight);
    scene.terrainSystem.flattenAroundWorld(cx + 400, cy - 50, spawnSafeRadius, spawnMinHeight);
  }

  private initializeMapBounds(): void {
    const scene = this.scene;

    if (scene.mapMode === MapMode.FIXED) {
      scene.physics.world.setBounds(0, 0, scene.mapWidth, scene.mapHeight);
      // Water rendering + map environment generation remain in MainScene.create()
      // (they are part of the future WaterRenderer slice).
    } else {
      scene.physics.world.setBounds(-100000, -100000, 200000, 200000);
      scene.infiniteMapSystem = new InfiniteMapSystem(scene.getGameContext());
    }
  }
}
