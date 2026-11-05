import Phaser from 'phaser';

import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { BUILDINGS, TERRAIN_CONFIG } from '../../constants';
import { Age, BuildingDef, BuildingType, GameResult, MapMode } from '../../types';
import { EnemyAISystem } from './EnemyAISystem';
import {
  canAffordBuilding,
  generateBuildSearchOffsets,
  isBuildingUnlockedForAI,
  prioritizeExpansionPool,
  scoreBuildSiteTerrain,
} from './EnemyAIBuildRules';

const PROACTIVE_BUILD_INTERVAL_MS = 4000;
const BUILD_CLEARANCE = 8;

/** Enemy AI with a resilient town-building director while preserving legacy combat/economy behavior. */
export class ProactiveEnemyAISystem extends EnemyAISystem {
  private lastProactiveBuildTick = 0;
  private readonly mainScene: MainScene;

  constructor(scene: GameContext<MainScene> | MainScene) {
    super(scene);
    this.mainScene = normalizeGameContext(scene).scene;
  }

  override update(time: number, delta: number): void {
    const legacyInternals = this as unknown as { lastBuildTick: number };
    legacyInternals.lastBuildTick = time;
    super.update(time, delta);

    if (this.mainScene.aiDisabled || this.mainScene.gameResult !== GameResult.PLAYING) return;
    if (time - this.lastProactiveBuildTick < PROACTIVE_BUILD_INTERVAL_MS) return;

    this.lastProactiveBuildTick = time;
    this.tickTownBuild();
  }

  private tickTownBuild(): void {
    const state = this.serializeState();
    const blueprint = state.selectedBlueprint ?? [];
    const age = state.aiCurrentAge ?? state.currentAge;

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
    this.tryTownExpansion(age, state.personality ?? 'balanced');
  }

  private syncBuildIndex(
    blueprintLength: number,
    age: Age,
    blueprint: Array<{ type: BuildingType; x: number; y: number }>,
  ): void {
    const firstMissingUnlocked = blueprint.findIndex(
      (item, index) => !this.buildings[index] && isBuildingUnlockedForAI(item.type, age),
    );
    this.buildIndex = firstMissingUnlocked >= 0 ? firstMissingUnlocked : Math.max(0, blueprintLength - 1);
  }

  private tryTownExpansion(age: Age, personality: string): void {
    const owned = this.getOwnedBuildings();
    const targetCount = this.getExpansionTarget(age, personality);
    if (owned.length >= targetCount) return;

    const pool = this.getExpansionPool(age, personality);
    if (pool.length === 0) return;

    const existingCounts: Partial<Record<BuildingType, number>> = {};
    for (const building of owned) {
      const def = building.getData('def') as BuildingDef | undefined;
      if (def?.type) {
        existingCounts[def.type] = (existingCounts[def.type] ?? 0) + 1;
      }
    }
    const orderedPool = prioritizeExpansionPool(pool, existingCounts, owned.length);
    for (let step = 0; step < orderedPool.length; step++) {
      const type = orderedPool[step];
      if (!isBuildingUnlockedForAI(type, age)) continue;
      const def = BUILDINGS[type];
      if (!canAffordBuilding(this.resources, def)) continue;

      const ordinal = owned.length + step;
      const angle = ordinal * 2.399963229728653;
      const ring = 190 + (ordinal % 5) * 72;
      const site = this.findBuildSite(type, this.baseX + Math.cos(angle) * ring, this.baseY + Math.sin(angle) * ring);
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

  private getExpansionPool(age: Age, personality: string): BuildingType[] {
    const byPersonality: Record<string, BuildingType[]> = {
      aggressor: [BuildingType.BARRACKS, BuildingType.HOUSE, BuildingType.WALL, BuildingType.FARM],
      defender: [BuildingType.WALL, BuildingType.HOUSE, BuildingType.WALL, BuildingType.FARM, BuildingType.BARRACKS],
      economist: [BuildingType.FARM, BuildingType.LUMBER_CAMP, BuildingType.HOUSE, BuildingType.MARKET],
      balanced: [BuildingType.HOUSE, BuildingType.FARM, BuildingType.LUMBER_CAMP, BuildingType.BARRACKS, BuildingType.WALL],
    };
    return (byPersonality[personality] ?? byPersonality.balanced).filter(type => isBuildingUnlockedForAI(type, age));
  }

  private findBuildSite(type: BuildingType, desiredX: number, desiredY: number): { x: number; y: number } | null {
    const def = BUILDINGS[type];
    let best: { x: number; y: number; score: number } | null = null;

    for (const offset of generateBuildSearchOffsets()) {
      const x = desiredX + offset.x;
      const y = desiredY + offset.y;
      if (!this.isBuildableTerrain(x, y, def) || this.overlapsExistingBuilding(x, y, def)) continue;

      const height = this.mainScene.terrainSystem.getHeightAt(x, y);
      const score = scoreBuildSiteTerrain(type, height, offset.x, offset.y);
      if (!best || score < best.score) best = { x, y, score };
    }

    return best ? { x: best.x, y: best.y } : null;
  }

  private isBuildableTerrain(x: number, y: number, def: BuildingDef): boolean {
    if (this.mainScene.mapMode === MapMode.FIXED) {
      const halfW = def.width / 2 + BUILD_CLEARANCE;
      const halfH = def.height / 2 + BUILD_CLEARANCE;
      if (x < halfW || y < halfH || x > this.mainScene.mapWidth - halfW || y > this.mainScene.mapHeight - halfH) return false;
    }

    const terrain = this.mainScene.terrainSystem;
    const height = terrain.getHeightAt(x, y);
    if (height <= terrain.getWaterLevel() + 0.005) return false;
    const biome = terrain.getBiomeLabel(x, y);
    if (biome === 'deep' || biome === 'stone') return false;
    return terrain.getSlopeAt(x, y).slope <= TERRAIN_CONFIG.MAX_BUILDABLE_SLOPE;
  }

  private overlapsExistingBuilding(x: number, y: number, def: BuildingDef): boolean {
    const existing = this.mainScene.buildings.getChildren() as Phaser.GameObjects.Rectangle[];
    for (const building of existing) {
      if (!building.scene || building.getData('hp') <= 0) continue;
      const otherDef = building.getData('def') as BuildingDef | undefined;
      if (!otherDef) continue;
      const xLimit = (def.width + otherDef.width) / 2 + BUILD_CLEARANCE;
      const yLimit = (def.height + otherDef.height) / 2 + BUILD_CLEARANCE;
      if (Math.abs(building.x - x) < xLimit && Math.abs(building.y - y) < yLimit) return true;
    }
    return false;
  }

  private getOwnedBuildings(): Phaser.GameObjects.GameObject[] {
    return this.mainScene.buildings.getChildren().filter(
      building => building.getData('owner') === 1 && building.getData('hp') > 0,
    );
  }

  private pay(def: BuildingDef): void {
    this.resources.wood -= def.cost.wood;
    this.resources.food -= def.cost.food;
    this.resources.gold -= def.cost.gold;
  }
}
