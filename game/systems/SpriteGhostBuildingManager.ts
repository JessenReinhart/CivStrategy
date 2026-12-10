import type Phaser from 'phaser';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { BuildingDef, BuildingType } from '../../types';
import { BUILDINGS } from '../../constants';
import { BUILD_PLACEMENT_GRID_SIZE, BuildingManager } from './BuildingManager';
import { BUILDING_SPRITE_VISUALS } from './BuildingSpriteVisuals';
import {
    ROAD_FACING_BUILDING_TYPES,
    resolveBuildingRoadOrientation,
    resolveCursorAlignedPlacement,
    snapBuildingToAdjacentNeighbor,
    type DensePlacementResult,
    type DenseSnapNeighbor,
} from './buildingPlacementSnap';

/**
 * Adds the same textured building visual used by placed structures to the
 * placement container. The existing BuildingManager graphics remain as the
 * footprint/radius overlay and as the fallback for procedural-only buildings.
 */
export class SpriteGhostBuildingManager extends BuildingManager {
    private readonly ghostScene: MainScene;

    constructor(scene: GameContext<MainScene> | MainScene) {
        super(scene);
        this.ghostScene = normalizeGameContext(scene).scene;
    }

    private collectSnapNeighbors(): DenseSnapNeighbor[] {
        const children = this.ghostScene?.buildings?.getChildren?.() ?? [];
        const neighbors: DenseSnapNeighbor[] = [];
        for (let i = 0; i < children.length; i++) {
            const b = children[i] as Phaser.GameObjects.GameObject & {
                x?: number;
                y?: number;
                active?: boolean;
            };
            if (!b || !b.active || typeof b.x !== 'number' || typeof b.y !== 'number') continue;
            const def = b.getData?.('def') as BuildingDef | undefined;
            if (!def) continue;
            neighbors.push({
                x: b.x,
                y: b.y,
                width: def.width,
                height: def.height,
                type: def.type,
            });
        }
        return neighbors;
    }

    private getTerrainHeightSampler(): ((x: number, y: number) => number) | undefined {
        const terrain = this.ghostScene?.terrainSystem;
        if (!terrain) return undefined;
        if (typeof terrain.getHeightInterpolated === 'function') {
            return (x: number, y: number) => terrain.getHeightInterpolated(x, y);
        }
        if (typeof terrain.getHeightAt === 'function') {
            return (x: number, y: number) => terrain.getHeightAt(x, y);
        }
        return undefined;
    }

    private resolvePlacement(worldX: number, worldY: number, buildingType: BuildingType): DensePlacementResult {
        const def = BUILDINGS[buildingType];
        const base = resolveCursorAlignedPlacement(
            worldX,
            worldY,
            def.width,
            def.height,
            BUILD_PLACEMENT_GRID_SIZE,
            this.getTerrainHeightSampler(),
        );
        const neighbors = this.collectSnapNeighbors();
        if (neighbors.length === 0) {
            return { ...base, snapped: false };
        }
        return snapBuildingToAdjacentNeighbor(
            base.centerX,
            base.centerY,
            def.width,
            def.height,
            buildingType,
            neighbors,
            BUILD_PLACEMENT_GRID_SIZE,
        );
    }

    public override enterBuildMode(buildingType: BuildingType): void {
        super.enterBuildMode(buildingType);

        const preview = this.previewBuilding;
        const config = BUILDING_SPRITE_VISUALS[buildingType];
        if (!preview || !config || !this.ghostScene.textures.exists(config.key)) return;

        const def = BUILDINGS[buildingType];
        const sprite = this.ghostScene.add.image(0, 0, config.key);
        sprite.setOrigin(0.5, config.originY);
        sprite.setScale((def.width * config.scaleMultiplier) / sprite.width);
        sprite.setAlpha(0.62);
        sprite.setData('placementGhostSprite', true);
        preview.add(sprite);
    }

    public override updatePreview(worldX: number, worldY: number): void {
        if (!this.previewBuildingType) {
            super.updatePreview(worldX, worldY);
            return;
        }

        const placement = this.resolvePlacement(worldX, worldY, this.previewBuildingType);
        super.updatePreview(placement.inputWorldX, placement.inputWorldY);

        if (!this.previewBuilding) return;
        const ghost = this.previewBuilding.list.find((child) => {
            const candidate = child as Phaser.GameObjects.Image;
            return typeof candidate.getData === 'function' && candidate.getData('placementGhostSprite') === true;
        }) as Phaser.GameObjects.Image | undefined;
        if (!ghost) return;

        const def = BUILDINGS[this.previewBuildingType];
        if (ROAD_FACING_BUILDING_TYPES.has(this.previewBuildingType)) {
            const terrain = this.ghostScene?.terrainSystem;
            if (terrain && typeof terrain.getRoadTierAt === 'function') {
                const orientation = resolveBuildingRoadOrientation(
                    placement.centerX,
                    placement.centerY,
                    def.width,
                    def.height,
                    (wx, wy) => terrain.getRoadTierAt(wx, wy),
                );
                ghost.setFlipX?.(orientation.flipX);
            }
        }

        const managerValidity = this as unknown as {
            checkBuildValidity(x: number, y: number, type: BuildingType): boolean;
        };
        const isValid = managerValidity.checkBuildValidity(
            placement.centerX,
            placement.centerY,
            this.previewBuildingType,
        );

        ghost.setTint(isValid ? 0xffffff : 0xff5555);
        ghost.setAlpha(isValid ? 0.62 : 0.76);
    }

    public override tryBuild(worldX: number, worldY: number): void {
        if (!this.previewBuildingType) {
            super.tryBuild(worldX, worldY);
            return;
        }

        const placement = this.resolvePlacement(worldX, worldY, this.previewBuildingType);
        super.tryBuild(placement.inputWorldX, placement.inputWorldY);
    }
}
