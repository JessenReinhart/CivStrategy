import type Phaser from 'phaser';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { Age, BuildingDef, BuildingType } from '../../types';
import { BUILDINGS } from '../../constants';
import { BUILD_PLACEMENT_GRID_SIZE, BuildingManager } from './BuildingManager';
import { BUILDING_SPRITE_VISUALS } from './BuildingSpriteVisuals';
import {
    TOWN_STRAIGHT_HOUSE_VARIANTS,
    VILLAGE_HOUSE_VARIANTS,
    applyBuildingSpriteTexture,
    ensureHouseVariantTexture,
    isCornerHousePlacement,
    preloadHouseVariantTextures,
    resolveHouseVariantKey,
    type HouseVariantKey,
} from './HouseVariantResolver';
import {
    ensureMarketVariantTexture,
    preloadMarketVariantTextures,
    resolveMarketVariantKey,
    TOWN_MARKET_VARIANTS,
    VILLAGE_MARKET_VARIANTS,
    type MarketVariantKey,
} from './MarketVariantResolver';
import {
    ensureBarracksVariantTexture,
    preloadBarracksVariantTextures,
    resolveBarracksVariantKey,
    TOWN_BARRACKS_VARIANTS,
    VILLAGE_BARRACKS_VARIANTS,
    type BarracksVariantKey,
} from './BarracksVariantResolver';
import {
    ensureFarmVariantTexture,
    preloadFarmVariantTextures,
    resolveFarmVariantKey,
    TOWN_FARM_VARIANTS,
    VILLAGE_FARM_VARIANTS,
    type FarmVariantKey,
} from './FarmVariantResolver';
import {
    ensureLumberCampVariantTexture,
    preloadLumberCampVariantTextures,
    resolveLumberCampVariantKey,
    TOWN_LUMBER_CAMP_VARIANTS,
    VILLAGE_LUMBER_CAMP_VARIANTS,
    type LumberCampVariantKey,
} from './LumberCampVariantResolver';
import {
    ensureHuntersLodgeVariantTexture,
    preloadHuntersLodgeVariantTextures,
    resolveHuntersLodgeVariantKey,
    TOWN_HUNTERS_LODGE_VARIANTS,
    VILLAGE_HUNTERS_LODGE_VARIANTS,
    type HuntersLodgeVariantKey,
} from './HuntersLodgeVariantResolver';
import {
    ROAD_FACING_BUILDING_TYPES,
    formatUrbanPlacementCue,
    resolveBuildingRoadOrientation,
    resolveCursorAlignedPlacement,
    snapBuildingToAdjacentNeighbor,
    type BuildingRoadOrientation,
    type DensePlacementResult,
    type DenseSnapNeighbor,
} from './buildingPlacementSnap';
import { toIso } from '../utils/iso';
import {
    evaluateUrbanPlacementContext,
    type PlacementContextRingTone,
} from '../runtime/UrbanPlacementContextModel';
import type { EmergentDistrict } from '../runtime/EmergentDistrictModel';
import type { RealmOverview } from '../runtime/RealmSettlementModel';

/**
 * Adds the same textured building visual used by placed structures to the
 * placement container. The existing BuildingManager graphics remain as the
 * footprint/radius overlay and as the fallback for procedural-only buildings.
 */
export class SpriteGhostBuildingManager extends BuildingManager {
    private readonly ghostContext: GameContext<MainScene>;
    private readonly ghostScene: MainScene;

    constructor(scene: GameContext<MainScene> | MainScene) {
        super(scene);
        this.ghostContext = normalizeGameContext(scene);
        this.ghostScene = this.ghostContext.scene;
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

    private resolvePlayerAge(): Age {
        return this.ghostScene?.currentAge ?? Age.VILLAGE;
    }

    private resolveHouseGhostVariantKey(
        centerX: number,
        centerY: number,
        neighbors: readonly DenseSnapNeighbor[],
    ): HouseVariantKey {
        const mapSeed = typeof this.ghostScene?.mapSeed === 'number' ? this.ghostScene.mapSeed : 0;
        const age = this.resolvePlayerAge();
        const isCorner = isCornerHousePlacement(centerX, centerY, neighbors);
        return resolveHouseVariantKey({ mapSeed, x: centerX, y: centerY, owner: 0, age, isCorner });
    }

    private syncHouseGhostTexture(
        ghost: Phaser.GameObjects.Image,
        variantKey: HouseVariantKey,
        targetWidth: number,
    ): void {
        const textures = this.ghostScene?.textures;
        if (!textures) return;
        ghost.setData?.('houseVariantKey', variantKey);
        const currentKey = (ghost.texture as { key?: string } | undefined)?.key;
        if (currentKey === variantKey) return;

        if (ensureHouseVariantTexture(textures, variantKey, () => {
            if (ghost.active === false || ghost.getData?.('houseVariantKey') !== variantKey) return;
            applyBuildingSpriteTexture(ghost, variantKey, targetWidth);
        })) {
            applyBuildingSpriteTexture(ghost, variantKey, targetWidth);
        }
    }

    private resolveMarketGhostVariantKey(centerX: number, centerY: number): MarketVariantKey {
        const mapSeed = typeof this.ghostScene?.mapSeed === 'number' ? this.ghostScene.mapSeed : 0;
        const age = this.resolvePlayerAge();
        return resolveMarketVariantKey({ mapSeed, x: centerX, y: centerY, owner: 0, age });
    }

    private syncMarketGhostTexture(
        ghost: Phaser.GameObjects.Image,
        variantKey: MarketVariantKey,
        targetWidth: number,
    ): void {
        const textures = this.ghostScene?.textures;
        if (!textures) return;
        ghost.setData?.('marketVariantKey', variantKey);
        const currentKey = (ghost.texture as { key?: string } | undefined)?.key;
        if (currentKey === variantKey) return;

        if (ensureMarketVariantTexture(textures, variantKey, () => {
            if (ghost.active === false || ghost.getData?.('marketVariantKey') !== variantKey) return;
            applyBuildingSpriteTexture(ghost, variantKey, targetWidth);
        })) {
            applyBuildingSpriteTexture(ghost, variantKey, targetWidth);
        }
    }

    private resolveBarracksGhostVariantKey(centerX: number, centerY: number): BarracksVariantKey {
        const mapSeed = typeof this.ghostScene?.mapSeed === 'number' ? this.ghostScene.mapSeed : 0;
        const age = this.resolvePlayerAge();
        return resolveBarracksVariantKey({ mapSeed, x: centerX, y: centerY, owner: 0, age });
    }

    private syncBarracksGhostTexture(
        ghost: Phaser.GameObjects.Image,
        variantKey: BarracksVariantKey,
        targetWidth: number,
    ): void {
        const textures = this.ghostScene?.textures;
        if (!textures) return;
        ghost.setData?.('barracksVariantKey', variantKey);
        const currentKey = (ghost.texture as { key?: string } | undefined)?.key;
        if (currentKey === variantKey) return;

        if (ensureBarracksVariantTexture(textures, variantKey, () => {
            if (ghost.active === false || ghost.getData?.('barracksVariantKey') !== variantKey) return;
            applyBuildingSpriteTexture(ghost, variantKey, targetWidth);
        })) {
            applyBuildingSpriteTexture(ghost, variantKey, targetWidth);
        }
    }

    private resolveFarmGhostVariantKey(centerX: number, centerY: number): FarmVariantKey {
        const mapSeed = typeof this.ghostScene?.mapSeed === 'number' ? this.ghostScene.mapSeed : 0;
        const age = this.resolvePlayerAge();
        return resolveFarmVariantKey({ mapSeed, x: centerX, y: centerY, owner: 0, age });
    }

    private syncFarmGhostTexture(
        ghost: Phaser.GameObjects.Image,
        variantKey: FarmVariantKey,
        targetWidth: number,
    ): void {
        const textures = this.ghostScene?.textures;
        if (!textures) return;
        ghost.setData?.('farmVariantKey', variantKey);
        const currentKey = (ghost.texture as { key?: string } | undefined)?.key;
        if (currentKey === variantKey) return;

        if (ensureFarmVariantTexture(textures, variantKey, () => {
            if (ghost.active === false || ghost.getData?.('farmVariantKey') !== variantKey) return;
            applyBuildingSpriteTexture(ghost, variantKey, targetWidth);
        })) {
            applyBuildingSpriteTexture(ghost, variantKey, targetWidth);
        }
    }

    private resolveLumberCampGhostVariantKey(centerX: number, centerY: number): LumberCampVariantKey {
        const mapSeed = typeof this.ghostScene?.mapSeed === 'number' ? this.ghostScene.mapSeed : 0;
        const age = this.resolvePlayerAge();
        return resolveLumberCampVariantKey({ mapSeed, x: centerX, y: centerY, owner: 0, age });
    }

    private syncLumberCampGhostTexture(
        ghost: Phaser.GameObjects.Image,
        variantKey: LumberCampVariantKey,
        targetWidth: number,
    ): void {
        const textures = this.ghostScene?.textures;
        if (!textures) return;
        ghost.setData?.('lumberCampVariantKey', variantKey);
        const currentKey = (ghost.texture as { key?: string } | undefined)?.key;
        if (currentKey === variantKey) return;

        if (ensureLumberCampVariantTexture(textures, variantKey, () => {
            if (ghost.active === false || ghost.getData?.('lumberCampVariantKey') !== variantKey) return;
            applyBuildingSpriteTexture(ghost, variantKey, targetWidth);
        })) {
            applyBuildingSpriteTexture(ghost, variantKey, targetWidth);
        }
    }

    private resolveHuntersLodgeGhostVariantKey(centerX: number, centerY: number): HuntersLodgeVariantKey {
        const mapSeed = typeof this.ghostScene?.mapSeed === 'number' ? this.ghostScene.mapSeed : 0;
        const age = this.resolvePlayerAge();
        return resolveHuntersLodgeVariantKey({ mapSeed, x: centerX, y: centerY, owner: 0, age });
    }

    private syncHuntersLodgeGhostTexture(
        ghost: Phaser.GameObjects.Image,
        variantKey: HuntersLodgeVariantKey,
        targetWidth: number,
    ): void {
        const textures = this.ghostScene?.textures;
        if (!textures) return;
        ghost.setData?.('huntersLodgeVariantKey', variantKey);
        const currentKey = (ghost.texture as { key?: string } | undefined)?.key;
        if (currentKey === variantKey) return;

        if (ensureHuntersLodgeVariantTexture(textures, variantKey, () => {
            if (ghost.active === false || ghost.getData?.('huntersLodgeVariantKey') !== variantKey) return;
            applyBuildingSpriteTexture(ghost, variantKey, targetWidth);
        })) {
            applyBuildingSpriteTexture(ghost, variantKey, targetWidth);
        }
    }

    private resolvePlacement(
        worldX: number,
        worldY: number,
        buildingType: BuildingType,
        neighbors: readonly DenseSnapNeighbor[] = this.collectSnapNeighbors(),
    ): DensePlacementResult {
        const def = BUILDINGS[buildingType];
        const base = resolveCursorAlignedPlacement(
            worldX,
            worldY,
            def.width,
            def.height,
            BUILD_PLACEMENT_GRID_SIZE,
            this.getTerrainHeightSampler(),
        );
        if (neighbors.length === 0) {
            return { ...base, snapped: false };
        }
        const snapped = snapBuildingToAdjacentNeighbor(
            base.centerX,
            base.centerY,
            def.width,
            def.height,
            buildingType,
            neighbors,
            BUILD_PLACEMENT_GRID_SIZE,
        );
        if (!snapped.snapped) {
            return snapped;
        }
        const managerValidity = this as unknown as {
            checkBuildValidity?: (x: number, y: number, type: BuildingType) => boolean;
        };
        if (
            typeof managerValidity.checkBuildValidity === 'function'
            && !managerValidity.checkBuildValidity(snapped.centerX, snapped.centerY, buildingType)
            && managerValidity.checkBuildValidity(base.centerX, base.centerY, buildingType)
        ) {
            return { ...base, snapped: false };
        }
        return snapped;
    }

    public override enterBuildMode(buildingType: BuildingType): void {
        super.enterBuildMode(buildingType);

        const preview = this.previewBuilding;
        const config = BUILDING_SPRITE_VISUALS[buildingType];
        if (!preview || !config) return;

        const def = BUILDINGS[buildingType];
        const targetWidth = def.width * config.scaleMultiplier;
        let initialKey = config.key;
        let pendingHouseVariant: HouseVariantKey | null = null;
        let pendingMarketVariant: MarketVariantKey | null = null;
        let pendingBarracksVariant: BarracksVariantKey | null = null;
        let pendingFarmVariant: FarmVariantKey | null = null;
        let pendingLumberCampVariant: LumberCampVariantKey | null = null;
        let pendingHuntersLodgeVariant: HuntersLodgeVariantKey | null = null;

        if (buildingType === BuildingType.HOUSE) {
            preloadHouseVariantTextures(this.ghostScene.textures);
            const defaultVariant: HouseVariantKey = this.resolvePlayerAge() === Age.VILLAGE
                ? VILLAGE_HOUSE_VARIANTS[0]
                : TOWN_STRAIGHT_HOUSE_VARIANTS[0];
            if (this.ghostScene.textures.exists(defaultVariant)) {
                initialKey = defaultVariant;
            } else {
                pendingHouseVariant = defaultVariant;
            }
        } else if (buildingType === BuildingType.MARKET) {
            preloadMarketVariantTextures(this.ghostScene.textures);
            const defaultVariant: MarketVariantKey = this.resolvePlayerAge() === Age.VILLAGE
                ? VILLAGE_MARKET_VARIANTS[0]
                : TOWN_MARKET_VARIANTS[0];
            if (this.ghostScene.textures.exists(defaultVariant)) {
                initialKey = defaultVariant;
            } else {
                pendingMarketVariant = defaultVariant;
            }
        } else if (buildingType === BuildingType.BARRACKS) {
            preloadBarracksVariantTextures(this.ghostScene.textures);
            const defaultVariant: BarracksVariantKey = this.resolvePlayerAge() === Age.VILLAGE
                ? VILLAGE_BARRACKS_VARIANTS[0]
                : TOWN_BARRACKS_VARIANTS[0];
            if (this.ghostScene.textures.exists(defaultVariant)) {
                initialKey = defaultVariant;
            } else {
                pendingBarracksVariant = defaultVariant;
            }
        } else if (buildingType === BuildingType.FARM) {
            preloadFarmVariantTextures(this.ghostScene.textures);
            const defaultVariant: FarmVariantKey = this.resolvePlayerAge() === Age.VILLAGE
                ? VILLAGE_FARM_VARIANTS[0]
                : TOWN_FARM_VARIANTS[0];
            if (this.ghostScene.textures.exists(defaultVariant)) {
                initialKey = defaultVariant;
            } else {
                pendingFarmVariant = defaultVariant;
            }
        } else if (buildingType === BuildingType.LUMBER_CAMP) {
            preloadLumberCampVariantTextures(this.ghostScene.textures);
            const defaultVariant: LumberCampVariantKey = this.resolvePlayerAge() === Age.VILLAGE
                ? VILLAGE_LUMBER_CAMP_VARIANTS[0]
                : TOWN_LUMBER_CAMP_VARIANTS[0];
            if (this.ghostScene.textures.exists(defaultVariant)) {
                initialKey = defaultVariant;
            } else {
                pendingLumberCampVariant = defaultVariant;
            }
        } else if (buildingType === BuildingType.HUNTERS_LODGE) {
            preloadHuntersLodgeVariantTextures(this.ghostScene.textures);
            const defaultVariant: HuntersLodgeVariantKey = this.resolvePlayerAge() === Age.VILLAGE
                ? VILLAGE_HUNTERS_LODGE_VARIANTS[0]
                : TOWN_HUNTERS_LODGE_VARIANTS[0];
            if (this.ghostScene.textures.exists(defaultVariant)) {
                initialKey = defaultVariant;
            } else {
                pendingHuntersLodgeVariant = defaultVariant;
            }
        }

        if (!this.ghostScene.textures.exists(initialKey)) return;

        const sprite = this.ghostScene.add.image(0, 0, initialKey);
        sprite.setOrigin(0.5, config.originY);
        sprite.setScale(targetWidth / Math.max(1, sprite.width));
        sprite.setAlpha(0.62);
        sprite.setData('placementGhostSprite', true);
        preview.add(sprite);

        if (pendingHouseVariant) {
            this.syncHouseGhostTexture(sprite, pendingHouseVariant, targetWidth);
        } else if (pendingMarketVariant) {
            this.syncMarketGhostTexture(sprite, pendingMarketVariant, targetWidth);
        } else if (pendingBarracksVariant) {
            this.syncBarracksGhostTexture(sprite, pendingBarracksVariant, targetWidth);
        } else if (pendingFarmVariant) {
            this.syncFarmGhostTexture(sprite, pendingFarmVariant, targetWidth);
        } else if (pendingLumberCampVariant) {
            this.syncLumberCampGhostTexture(sprite, pendingLumberCampVariant, targetWidth);
        } else if (pendingHuntersLodgeVariant) {
            this.syncHuntersLodgeGhostTexture(sprite, pendingHuntersLodgeVariant, targetWidth);
        }
    }

    public override updatePreview(worldX: number, worldY: number): void {
        if (!this.previewBuildingType) {
            super.updatePreview(worldX, worldY);
            return;
        }

        const neighbors = this.collectSnapNeighbors();
        const placement = this.resolvePlacement(worldX, worldY, this.previewBuildingType, neighbors);
        super.updatePreview(placement.inputWorldX, placement.inputWorldY);

        if (!this.previewBuilding) return;
        const ghost = this.previewBuilding.list.find((child) => {
            const candidate = child as Phaser.GameObjects.Image;
            return typeof candidate.getData === 'function' && candidate.getData('placementGhostSprite') === true;
        }) as Phaser.GameObjects.Image | undefined;
        if (!ghost) return;

        const def = BUILDINGS[this.previewBuildingType];
        let isCorner = false;
        if (this.previewBuildingType === BuildingType.HOUSE) {
            const config = BUILDING_SPRITE_VISUALS[BuildingType.HOUSE];
            isCorner = isCornerHousePlacement(placement.centerX, placement.centerY, neighbors);
            const variantKey = this.resolveHouseGhostVariantKey(
                placement.centerX,
                placement.centerY,
                neighbors,
            );
            this.syncHouseGhostTexture(ghost, variantKey, def.width * config.scaleMultiplier);
        } else if (this.previewBuildingType === BuildingType.MARKET) {
            const config = BUILDING_SPRITE_VISUALS[BuildingType.MARKET];
            const variantKey = this.resolveMarketGhostVariantKey(
                placement.centerX,
                placement.centerY,
            );
            this.syncMarketGhostTexture(ghost, variantKey, def.width * config.scaleMultiplier);
        } else if (this.previewBuildingType === BuildingType.BARRACKS) {
            const config = BUILDING_SPRITE_VISUALS[BuildingType.BARRACKS];
            const variantKey = this.resolveBarracksGhostVariantKey(
                placement.centerX,
                placement.centerY,
            );
            this.syncBarracksGhostTexture(ghost, variantKey, def.width * config.scaleMultiplier);
        } else if (this.previewBuildingType === BuildingType.FARM) {
            const config = BUILDING_SPRITE_VISUALS[BuildingType.FARM];
            const variantKey = this.resolveFarmGhostVariantKey(
                placement.centerX,
                placement.centerY,
            );
            this.syncFarmGhostTexture(ghost, variantKey, def.width * config.scaleMultiplier);
        } else if (this.previewBuildingType === BuildingType.LUMBER_CAMP) {
            const config = BUILDING_SPRITE_VISUALS[BuildingType.LUMBER_CAMP];
            const variantKey = this.resolveLumberCampGhostVariantKey(
                placement.centerX,
                placement.centerY,
            );
            this.syncLumberCampGhostTexture(ghost, variantKey, def.width * config.scaleMultiplier);
        } else if (this.previewBuildingType === BuildingType.HUNTERS_LODGE) {
            const config = BUILDING_SPRITE_VISUALS[BuildingType.HUNTERS_LODGE];
            const variantKey = this.resolveHuntersLodgeGhostVariantKey(
                placement.centerX,
                placement.centerY,
            );
            this.syncHuntersLodgeGhostTexture(ghost, variantKey, def.width * config.scaleMultiplier);
        }

        let roadOrientation: BuildingRoadOrientation | null = null;
        if (ROAD_FACING_BUILDING_TYPES.has(this.previewBuildingType)) {
            const terrain = this.ghostScene?.terrainSystem;
            if (terrain && typeof terrain.getRoadTierAt === 'function') {
                roadOrientation = resolveBuildingRoadOrientation(
                    placement.centerX,
                    placement.centerY,
                    def.width,
                    def.height,
                    (wx, wy) => terrain.getRoadTierAt(wx, wy),
                );
                ghost.setFlipX?.(roadOrientation.flipX);
            }
        }

        const managerValidity = this as unknown as {
            checkBuildValidity(x: number, y: number, type: BuildingType): boolean;
            previewText?: Phaser.GameObjects.Text;
        };
        const isValid = managerValidity.checkBuildValidity(
            placement.centerX,
            placement.centerY,
            this.previewBuildingType,
        );

        ghost.setTint(isValid ? 0xffffff : 0xff5555);
        ghost.setAlpha(isValid ? 0.62 : 0.76);

        const districtSystem = this.ghostContext?.systems?.getEmergentDistrictSystem?.()
            ?? (this.ghostScene as {
                emergentDistrictSystem?: {
                    getDistricts?: () => readonly EmergentDistrict[];
                    getRealmOverview?: () => RealmOverview;
                };
            } | undefined)?.emergentDistrictSystem;
        const placementContext = evaluateUrbanPlacementContext({
            x: placement.centerX,
            y: placement.centerY,
            buildingType: this.previewBuildingType,
            districts: districtSystem?.getDistricts?.(),
            settlements: districtSystem?.getRealmOverview?.()?.settlements,
        });

        this.updateRoadFrontageMarker(
            isValid ? roadOrientation : null,
            placement.centerX,
            placement.centerY,
        );

        this.updateDistrictContextRing(
            isValid ? placementContext.ringTone : 'none',
            def.width,
            def.height,
        );

        if (isValid && managerValidity.previewText && typeof managerValidity.previewText.setText === 'function') {
            const urbanCue = formatUrbanPlacementCue({
                snapped: placement.snapped,
                isCorner,
                adjacentRoadTier: roadOrientation?.adjacentRoadTier ?? 0,
                buildingType: this.previewBuildingType,
            });
            const cueParts: string[] = [];
            if (placementContext.label) cueParts.push(placementContext.label);
            if (urbanCue) cueParts.push(urbanCue);
            const combinedCue = cueParts.join(' · ');

            if (combinedCue) {
                const baseText = typeof managerValidity.previewText.text === 'string'
                    ? managerValidity.previewText.text
                    : 'Click to place';
                if (baseText.endsWith(' · Click to place')) {
                    const prefix = baseText.slice(0, -' · Click to place'.length);
                    managerValidity.previewText.setText(`${prefix} · ${combinedCue} · Click to place`);
                } else if (baseText === 'Click to place' || baseText === '') {
                    managerValidity.previewText.setText(`${combinedCue} · Click to place`);
                }
            }
        }
    }

    private updateDistrictContextRing(
        tone: PlacementContextRingTone,
        width: number,
        height: number,
    ): void {
        const preview = this.previewBuilding;
        if (!preview) return;

        let ring = preview.list.find((child) => {
            const candidate = child as Phaser.GameObjects.Graphics;
            return typeof candidate.getData === 'function' && candidate.getData('placementDistrictRing') === true;
        }) as Phaser.GameObjects.Graphics | undefined;

        if (tone === 'none') {
            if (ring) {
                ring.clear();
                ring.setVisible(false);
            }
            return;
        }

        if (!ring) {
            if (typeof this.ghostScene?.add?.graphics !== 'function') return;
            ring = this.ghostScene.add.graphics();
            ring.setData?.('placementDistrictRing', true);
            preview.add?.(ring);
        }

        // Isometric diamond halo expanding slightly outside the building footprint.
        const pad = 10;
        const hw = width * 0.5 + pad;
        const hh = height * 0.5 + pad;
        const north = toIso(-hw, -hh);
        const east = toIso(hw, -hh);
        const south = toIso(hw, hh);
        const west = toIso(-hw, hh);

        const strokeColor = tone === 'danger'
            ? 0xf87171
            : tone === 'outpost'
                ? 0x38bdf8
                : 0xfbbf24;
        const strokeAlpha = tone === 'danger' ? 0.88 : 0.78;

        ring.clear();
        ring.lineStyle(2, strokeColor, strokeAlpha);
        ring.beginPath?.();
        ring.moveTo?.(north.x, north.y);
        ring.lineTo?.(east.x, east.y);
        ring.lineTo?.(south.x, south.y);
        ring.lineTo?.(west.x, west.y);
        ring.closePath?.();
        ring.strokePath?.();
        ring.setVisible(true);
    }

    private updateRoadFrontageMarker(
        orientation: BuildingRoadOrientation | null,
        centerX: number,
        centerY: number,
    ): void {
        const preview = this.previewBuilding;
        if (!preview) return;

        let marker = preview.list.find((child) => {
            const candidate = child as Phaser.GameObjects.Graphics;
            return typeof candidate.getData === 'function' && candidate.getData('placementFrontageMarker') === true;
        }) as Phaser.GameObjects.Graphics | undefined;

        if (!orientation || orientation.adjacentRoadTier <= 0) {
            if (marker) {
                marker.clear();
                marker.setVisible(false);
            }
            return;
        }

        if (!marker) {
            if (typeof this.ghostScene?.add?.graphics !== 'function') return;
            marker = this.ghostScene.add.graphics();
            marker.setData?.('placementFrontageMarker', true);
            preview.add?.(marker);
        }

        const centerIso = toIso(centerX, centerY);
        const entranceIso = toIso(orientation.entrancePoint.x, orientation.entrancePoint.y);
        const relX = entranceIso.x - centerIso.x;
        const relY = entranceIso.y - centerIso.y;
        const len = Math.max(1, Math.hypot(relX, relY));
        const ux = relX / len;
        const uy = relY / len;
        const px = -uy;
        const py = ux;

        // Crisp isometric chevron pointing from building entrance toward adjacent street
        const tipX = relX + ux * 7;
        const tipY = relY + uy * 7;
        const leftX = relX - ux * 3 + px * 6;
        const leftY = relY - uy * 3 + py * 6;
        const rightX = relX - ux * 3 - px * 6;
        const rightY = relY - uy * 3 - py * 6;

        const color = orientation.adjacentRoadTier >= 2 ? 0xfbbf24 : 0xe5e7eb;
        marker.clear();
        marker.fillStyle(color, 0.92);
        marker.lineStyle(1.5, 0x111827, 0.85);
        marker.fillTriangle(tipX, tipY, leftX, leftY, rightX, rightY);
        marker.strokeTriangle(tipX, tipY, leftX, leftY, rightX, rightY);
        marker.setVisible(true);
    }

    protected override resolveWallDragCenter(worldX: number, worldY: number): { x: number; y: number } {
        const placement = this.resolvePlacement(worldX, worldY, BuildingType.WALL);
        return { x: placement.centerX, y: placement.centerY };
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
