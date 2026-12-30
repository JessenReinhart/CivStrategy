import type Phaser from 'phaser';

import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { BUILDINGS, TERRAIN_CONFIG } from '../../constants';
import { Age, BuildingDef, BuildingType, GameResult, MapMode } from '../../types';
import { EnemyAISystem } from './EnemyAISystem';
import {
  canAffordBuilding,
  generateBuildSearchOffsets,
  getBuildSearchOffsetDistances,
  isBuildingUnlockedForAI,
  prioritizeExpansionPool,
  scoreBuildSiteTerrain,
} from './EnemyAIBuildRules';

const PROACTIVE_BUILD_INTERVAL_MS = 4000;
const BUILD_CLEARANCE = 8;

const EXPANSION_POOL_BY_PERSONALITY: Readonly<Record<string, readonly BuildingType[]>> = {
  aggressor: [BuildingType.BARRACKS, BuildingType.HOUSE, BuildingType.WALL, BuildingType.FARM],
  defender: [BuildingType.WALL, BuildingType.HOUSE, BuildingType.WALL, BuildingType.FARM, BuildingType.BARRACKS],
  economist: [BuildingType.FARM, BuildingType.LUMBER_CAMP, BuildingType.HOUSE, BuildingType.MARKET],
  balanced: [BuildingType.HOUSE, BuildingType.FARM, BuildingType.LUMBER_CAMP, BuildingType.BARRACKS, BuildingType.WALL],
};

interface EnemyAIBuildInternals {
  lastBuildTick: number;
  selectedBlueprint?: Array<{ type: BuildingType; x: number; y: number }>;
  aiCurrentAge?: Age;
  personality?: string;
}

/** Enemy AI with a resilient town-building director while preserving legacy combat/economy behavior. */
export class ProactiveEnemyAISystem extends EnemyAISystem {
  private lastProactiveBuildTick = 0;
  private readonly mainScene: MainScene;
  private readonly footprintScratch: number[] = [];

  constructor(scene: GameContext<MainScene> | MainScene) {
    super(scene);
    this.mainScene = normalizeGameContext(scene).scene;
  }

  override update(time: number, delta: number): void {
    const legacyInternals = this as unknown as EnemyAIBuildInternals;
    if (Number.isFinite(time)) {
      legacyInternals.lastBuildTick = time;
    }
    super.update(time, delta);

    if (this.mainScene.aiDisabled || this.mainScene.gameResult !== GameResult.PLAYING) return;
    if (!Number.isFinite(time)) return;
    if (time >= this.lastProactiveBuildTick && time - this.lastProactiveBuildTick < PROACTIVE_BUILD_INTERVAL_MS) return;

    this.lastProactiveBuildTick = time;
    this.tickTownBuild();
  }

  private tickTownBuild(): void {
    const internals = this as unknown as EnemyAIBuildInternals;
    const blueprint = internals.selectedBlueprint ?? [];
    const age = internals.aiCurrentAge ?? Age.VILLAGE;

    for (let i = 0; i < this.buildings.length; i++) {
      const existing = this.buildings[i];
      if (existing && (!existing.scene || existing.getData('hp') <= 0)) this.buildings[i] = null;
    }

    for (let i = 0; i < blueprint.length; i++) {
      if (this.buildings[i]) continue;
      const item = blueprint[i];
      if (!isBuildingUnlockedForAI(item.type, age)) continue;

      const def = BUILDINGS[item.type];
      if (!canAffordBuilding(this.resources, def)) continue;

      const site = this.findBuildSite(item.type, this.baseX + item.x, this.baseY + item.y);
      if (!site) continue;

      const building = this.mainScene.entityFactory.spawnBuilding(item.type, site.x, site.y, 1);
      if (!building) continue;

      this.pay(def);
      this.buildings[i] = building;
      this.syncBuildIndex(blueprint.length, age, blueprint);
      return;
    }

    this.syncBuildIndex(blueprint.length, age, blueprint);
    this.tryTownExpansion(age, internals.personality ?? 'balanced');
  }

  private syncBuildIndex(
    blueprintLength: number,
    age: Age,
    blueprint: Array<{ type: BuildingType; x: number; y: number }>,
  ): void {
    let firstMissingUnlocked = -1;
    for (let index = 0; index < blueprint.length; index++) {
      if (!this.buildings[index] && isBuildingUnlockedForAI(blueprint[index].type, age)) {
        firstMissingUnlocked = index;
        break;
      }
    }
    this.buildIndex = firstMissingUnlocked >= 0 ? firstMissingUnlocked : Math.max(0, blueprintLength - 1);
  }

  private tryTownExpansion(age: Age, personality: string): void {
    const targetCount = this.getExpansionTarget(age, personality);
    const allBuildings = this.mainScene.buildings.getChildren();
    let ownedCount = 0;
    const existingCounts: Partial<Record<BuildingType, number>> = {};

    for (let i = 0; i < allBuildings.length; i++) {
      const building = allBuildings[i];
      if (building.getData('owner') !== 1 || building.getData('hp') <= 0) continue;
      ownedCount++;
      const def = building.getData('def') as BuildingDef | undefined;
      if (def?.type) {
        existingCounts[def.type] = (existingCounts[def.type] ?? 0) + 1;
      }
    }
    if (ownedCount >= targetCount) return;

    const anchorBuilding = this.buildings[0] as (Phaser.GameObjects.Rectangle | null | undefined);
    const anchorX = Number.isFinite(this.baseX)
      ? this.baseX
      : (anchorBuilding && Number.isFinite(anchorBuilding.x) ? anchorBuilding.x : Number.NaN);
    const anchorY = Number.isFinite(this.baseY)
      ? this.baseY
      : (anchorBuilding && Number.isFinite(anchorBuilding.y) ? anchorBuilding.y : Number.NaN);
    if (!Number.isFinite(anchorX) || !Number.isFinite(anchorY)) return;

    const basePool = EXPANSION_POOL_BY_PERSONALITY[personality] ?? EXPANSION_POOL_BY_PERSONALITY.balanced;
    const pool: BuildingType[] = [];
    for (let i = 0; i < basePool.length; i++) {
      if (isBuildingUnlockedForAI(basePool[i], age)) {
        pool.push(basePool[i]);
      }
    }
    if (pool.length === 0) return;

    const orderedPool = prioritizeExpansionPool(pool, existingCounts, ownedCount);
    for (let step = 0; step < orderedPool.length; step++) {
      const type = orderedPool[step];
      const def = BUILDINGS[type];
      if (!canAffordBuilding(this.resources, def)) continue;

      const ordinal = ownedCount + step;
      const angle = ordinal * 2.399963229728653;
      const ring = 190 + (ordinal % 5) * 72;
      const site = this.findBuildSite(type, anchorX + Math.cos(angle) * ring, anchorY + Math.sin(angle) * ring);
      if (!site) continue;

      const building = this.mainScene.entityFactory.spawnBuilding(type, site.x, site.y, 1);
      if (!building) continue;

      building.setData('aiExpansion', true);
      this.buildings.push(building);
      this.pay(def);
      return;
    }
  }

  private getExpansionTarget(age: Age, personality: string): number {
    const baseTarget = age === Age.CITY_STATE ? 28 : age === Age.TOWN ? 20 : 12;
    if (personality === 'economist') return baseTarget + 3;
    if (personality === 'defender') return baseTarget + 2;
    if (personality === 'aggressor') return baseTarget + 1;
    return baseTarget;
  }

  private findBuildSite(type: BuildingType, desiredX: number, desiredY: number): { x: number; y: number } | null {
    if (!Number.isFinite(desiredX) || !Number.isFinite(desiredY)) return null;

    const def = BUILDINGS[type];
    const offsets = generateBuildSearchOffsets();
    const distances = getBuildSearchOffsetDistances();
    const terrain = this.mainScene.terrainSystem;
    const minBuildableHeight = terrain.getWaterLevel() + 0.005;
    const existingBuildings = this.mainScene.buildings.getChildren() as Phaser.GameObjects.Rectangle[];
    const isFixedMap = this.mainScene.mapMode === MapMode.FIXED;
    const minX = def.width / 2 + BUILD_CLEARANCE;
    const minY = def.height / 2 + BUILD_CLEARANCE;
    const maxX = this.mainScene.mapWidth - minX;
    const maxY = this.mainScene.mapHeight - minY;

    // Hoist living building footprints once per search instead of calling getData() per offset
    const footprints = this.footprintScratch;
    footprints.length = 0;
    for (let i = 0; i < existingBuildings.length; i++) {
      const building = existingBuildings[i];
      if (!building || !building.scene || building.getData('hp') <= 0) continue;
      if (!Number.isFinite(building.x) || !Number.isFinite(building.y)) continue;
      const otherDef = building.getData('def') as BuildingDef | undefined;
      if (!otherDef || !Number.isFinite(otherDef.width) || !Number.isFinite(otherDef.height)) continue;
      footprints.push(
        building.x,
        building.y,
        minX + otherDef.width / 2,
        minY + otherDef.height / 2,
      );
    }

    let bestX = 0;
    let bestY = 0;
    let bestScore = Infinity;

    for (let i = 0; i < offsets.length; i++) {
      const offset = offsets[i];
      const x = desiredX + offset.x;
      const y = desiredY + offset.y;

      if (isFixedMap && (x < minX || y < minY || x > maxX || y > maxY)) continue;
      if (this.overlapsFootprints(x, y, footprints)) continue;

      const height = terrain.getHeightAt(x, y);
      if (!Number.isFinite(height) || height <= minBuildableHeight) continue;
      const biome = terrain.getBiomeLabel(x, y);
      if (biome === 'deep' || biome === 'stone') continue;
      const slope = terrain.getSlopeAt(x, y)?.slope;
      if (typeof slope !== 'number' || !Number.isFinite(slope) || slope > TERRAIN_CONFIG.MAX_BUILDABLE_SLOPE) continue;

      const score = scoreBuildSiteTerrain(type, height, offset.x, offset.y, distances[i], biome);
      if (Number.isFinite(score) && score < bestScore) {
        bestScore = score;
        bestX = x;
        bestY = y;
      }
    }

    footprints.length = 0;
    return bestScore < Infinity ? { x: bestX, y: bestY } : null;
  }

  private overlapsFootprints(x: number, y: number, footprints: readonly number[]): boolean {
    for (let i = 0; i < footprints.length; i += 4) {
      if (
        Math.abs(footprints[i] - x) < footprints[i + 2]
        && Math.abs(footprints[i + 1] - y) < footprints[i + 3]
      ) {
        return true;
      }
    }
    return false;
  }

  private pay(def: BuildingDef): void {
    this.resources.wood -= def.cost.wood;
    this.resources.food -= def.cost.food;
    this.resources.gold -= def.cost.gold;
  }
}
