import type Phaser from 'phaser';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { BuildingDef, BuildingType } from '../../types';
import { BUILDINGS } from '../../constants';
import { BUILD_PLACEMENT_GRID_SIZE, BuildingManager } from './BuildingManager';
import { BUILDING_SPRITE_VISUALS } from './BuildingSpriteVisuals';
import { isCornerHousePlacement } from './HouseVariantResolver';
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
import {
    evaluateUrbanPlacementContext,
    type PlacementContextRingTone,
} from '../runtime/UrbanPlacementContextModel';
import type { EmergentDistrict } from '../runtime/EmergentDistrictModel';
import type { RealmOverview } from '../runtime/RealmSettlementModel';

type MutableDenseSnapNeighbor = {
    -readonly [K in keyof DenseSnapNeighbor]: DenseSnapNeighbor[K];
};

type ResolvedPlacementWithValidity = DensePlacementResult & {
    validityKnown?: boolean;
};

/**
 * Adds the same textured building visual used by placed structures to the
 * placement container. The existing BuildingManager graphics remain as the
 * footprint/radius overlay and as the fallback for procedural-only buildings.
 */
export class SpriteGhostBuildingManager extends BuildingManager {
    private readonly ghostContext: GameContext<MainScene>;
    private readonly ghostScene: MainScene;

    // Pooled neighbor buffers (reused across pointer-move frames to eliminate GC churn)
    private snapNeighborScratch?: DenseSnapNeighbor[];
    private snapNeighborPool?: MutableDenseSnapNeighbor[];

    // Cached terrain samplers (avoids per-call closure allocations)
    private cachedTerrainRef?: unknown;
    private cachedHeightSampler?: ((x: number, y: number) => number) | undefined;
    private cachedRoadTierSampler?: ((wx: number, wy: number) => number) | undefined;

    // Cached preview child references & dirty-check state (avoids preview.list.find + redundant redraws/GPU uploads)
    private cachedPreviewContainer?: Phaser.GameObjects.Container | null;
    private ghostSprite?: Phaser.GameObjects.Image | null;
    private districtRingGraphics?: Phaser.GameObjects.Graphics | null;
    private frontageMarkerGraphics?: Phaser.GameObjects.Graphics | null;
    private lastGhostTint?: number;
    private lastGhostAlpha?: number;
    private lastGhostFlipX?: boolean;
    private lastAppliedUrbanCue?: string;
    private lastDistrictRingTone?: PlacementContextRingTone;
    private lastDistrictRingWidth?: number;
    private lastDistrictRingHeight?: number;
    private districtRingVisible?: boolean;
    private lastFrontageRelX?: number;
    private lastFrontageRelY?: number;
    private lastFrontageTier?: number;
    private frontageMarkerVisible?: boolean;

    constructor(scene: GameContext<MainScene> | MainScene) {
        super(scene);
        this.ghostContext = normalizeGameContext(scene);
        this.ghostScene = this.ghostContext.scene;
    }

    private resetPreviewCaches(): void {
        this.cachedPreviewContainer = this.previewBuilding ?? null;
        this.ghostSprite = null;
        this.districtRingGraphics = null;
        this.frontageMarkerGraphics = null;
        this.lastGhostTint = undefined;
        this.lastGhostAlpha = undefined;
        this.lastGhostFlipX = undefined;
        this.lastAppliedUrbanCue = undefined;
        this.lastDistrictRingTone = undefined;
        this.lastDistrictRingWidth = undefined;
        this.lastDistrictRingHeight = undefined;
        this.districtRingVisible = false;
        this.lastFrontageRelX = undefined;
        this.lastFrontageRelY = undefined;
        this.lastFrontageTier = undefined;
        this.frontageMarkerVisible = false;
    }

    private syncPreviewContainerCache(): void {
        if (this.cachedPreviewContainer !== (this.previewBuilding ?? null)) {
            this.resetPreviewCaches();
        }
    }

    private collectSnapNeighbors(): DenseSnapNeighbor[] {
        const scratch = (this.snapNeighborScratch ??= []);
        const pool = (this.snapNeighborPool ??= []);
        const children = this.ghostScene?.buildings?.getChildren?.() ?? [];
        let count = 0;

        for (let i = 0; i < children.length; i++) {
            const b = children[i] as Phaser.GameObjects.GameObject & {
                x?: number;
                y?: number;
                active?: boolean;
            };
            if (
                !b
                || !b.active
                || typeof b.x !== 'number'
                || typeof b.y !== 'number'
                || !Number.isFinite(b.x)
                || !Number.isFinite(b.y)
            ) {
                continue;
            }
            const def = b.getData?.('def') as BuildingDef | undefined;
            if (
                !def
                || !Number.isFinite(def.width)
                || !Number.isFinite(def.height)
                || def.width <= 0
                || def.height <= 0
            ) {
                continue;
            }

            let entry = pool[count];
            if (!entry) {
                entry = {
                    x: b.x,
                    y: b.y,
                    width: def.width,
                    height: def.height,
                    type: def.type,
                };
                pool[count] = entry;
            } else {
                entry.x = b.x;
                entry.y = b.y;
                entry.width = def.width;
                entry.height = def.height;
                entry.type = def.type;
            }
            scratch[count] = entry;
            count++;
        }

        scratch.length = count;
        return scratch;
    }

    private syncTerrainSamplers(): void {
        const terrain = this.ghostScene?.terrainSystem;
        if (this.cachedTerrainRef === terrain) return;
        this.cachedTerrainRef = terrain;

        if (!terrain) {
            this.cachedHeightSampler = undefined;
            this.cachedRoadTierSampler = undefined;
            return;
        }

        if (typeof terrain.getHeightInterpolated === 'function') {
            this.cachedHeightSampler = (x: number, y: number) => terrain.getHeightInterpolated(x, y);
        } else if (typeof terrain.getHeightAt === 'function') {
            this.cachedHeightSampler = (x: number, y: number) => terrain.getHeightAt(x, y);
        } else {
            this.cachedHeightSampler = undefined;
        }

        this.cachedRoadTierSampler = typeof terrain.getRoadTierAt === 'function'
            ? (wx: number, wy: number) => terrain.getRoadTierAt(wx, wy)
            : undefined;
    }

    private getTerrainHeightSampler(): ((x: number, y: number) => number) | undefined {
        this.syncTerrainSamplers();
        return this.cachedHeightSampler;
    }

    private getRoadTierSampler(): ((wx: number, wy: number) => number) | undefined {
        this.syncTerrainSamplers();
        return this.cachedRoadTierSampler;
    }

    private resolvePlacement(
        worldX: number,
        worldY: number,
        buildingType: BuildingType,
        neighbors: readonly DenseSnapNeighbor[] = this.collectSnapNeighbors(),
    ): ResolvedPlacementWithValidity {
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
        if (typeof managerValidity.checkBuildValidity === 'function') {
            if (managerValidity.checkBuildValidity(snapped.centerX, snapped.centerY, buildingType)) {
                return { ...snapped, validityKnown: true };
            }
            if (managerValidity.checkBuildValidity(base.centerX, base.centerY, buildingType)) {
                return { ...base, snapped: false, validityKnown: true };
            }
            return { ...snapped, validityKnown: false };
        }
        return snapped;
    }

    private getGhostSprite(preview: Phaser.GameObjects.Container): Phaser.GameObjects.Image | undefined {
        const cached = this.ghostSprite;
        if (cached && cached.active !== false) {
            return cached;
        }
        const list = preview.list;
        for (let i = 0; i < list.length; i++) {
            const candidate = list[i] as Phaser.GameObjects.Image | null | undefined;
            if (candidate && typeof candidate.getData === 'function' && candidate.getData('placementGhostSprite') === true) {
                this.ghostSprite = candidate;
                return candidate;
            }
        }
        return undefined;
    }

    private getPreviewOverlayGraphics(
        preview: Phaser.GameObjects.Container,
        dataKey: 'placementDistrictRing' | 'placementFrontageMarker',
    ): Phaser.GameObjects.Graphics | undefined {
        const cached = dataKey === 'placementDistrictRing'
            ? this.districtRingGraphics
            : this.frontageMarkerGraphics;
        if (cached && (cached as { active?: boolean }).active !== false) {
            return cached;
        }
        const list = preview.list;
        for (let i = 0; i < list.length; i++) {
            const candidate = list[i] as Phaser.GameObjects.Graphics | null | undefined;
            if (candidate && typeof candidate.getData === 'function' && candidate.getData(dataKey) === true) {
                if (dataKey === 'placementDistrictRing') {
                    this.districtRingGraphics = candidate;
                } else {
                    this.frontageMarkerGraphics = candidate;
                }
                return candidate;
            }
        }
        return undefined;
    }

    public override cancelBuildMode(): void {
        super.cancelBuildMode();
        this.resetPreviewCaches();
        if (this.snapNeighborScratch) this.snapNeighborScratch.length = 0;
        if (this.snapNeighborPool) this.snapNeighborPool.length = 0;
    }

    public override enterBuildMode(buildingType: BuildingType): void {
        super.enterBuildMode(buildingType);
        this.resetPreviewCaches();

        const preview = this.previewBuilding;
        const config = BUILDING_SPRITE_VISUALS[buildingType];
        if (!preview || !config) return;

        const def = BUILDINGS[buildingType];
        if (!def) return;
        const targetWidth = def.width * config.scaleMultiplier;
        const initialKey = config.key;

        if (!this.ghostScene.textures.exists(initialKey)) return;

        const sprite = this.ghostScene.add.image(0, 0, initialKey);
        sprite.setOrigin(0.5, config.originY);
        const spriteWidth = Number.isFinite(sprite.width) && sprite.width > 0 ? sprite.width : 1;
        sprite.setScale(targetWidth / spriteWidth);
        sprite.setAlpha(0.62);
        sprite.setData('placementGhostSprite', true);
        preview.add(sprite);
        this.ghostSprite = sprite;
        this.lastGhostAlpha = 0.62;
    }

    public override updatePreview(worldX: number, worldY: number): void {
        if (!Number.isFinite(worldX) || !Number.isFinite(worldY)) return;
        if (!this.previewBuildingType) {
            super.updatePreview(worldX, worldY);
            return;
        }

        const neighbors = this.collectSnapNeighbors();
        const placement = this.resolvePlacement(worldX, worldY, this.previewBuildingType, neighbors);
        super.updatePreview(placement.inputWorldX, placement.inputWorldY);

        if (!this.previewBuilding) return;
        this.syncPreviewContainerCache();

        const ghost = this.getGhostSprite(this.previewBuilding);
        if (!ghost) return;

        const def = BUILDINGS[this.previewBuildingType];
        const isCorner = this.previewBuildingType === BuildingType.HOUSE
            ? isCornerHousePlacement(placement.centerX, placement.centerY, neighbors)
            : false;

        let roadOrientation: BuildingRoadOrientation | null = null;
        if (ROAD_FACING_BUILDING_TYPES.has(this.previewBuildingType)) {
            const roadTierSampler = this.getRoadTierSampler();
            if (roadTierSampler) {
                roadOrientation = resolveBuildingRoadOrientation(
                    placement.centerX,
                    placement.centerY,
                    def.width,
                    def.height,
                    roadTierSampler,
                );
                if (this.lastGhostFlipX !== roadOrientation.flipX) {
                    this.lastGhostFlipX = roadOrientation.flipX;
                    ghost.setFlipX?.(roadOrientation.flipX);
                }
            }
        }

        const managerValidity = this as unknown as {
            checkBuildValidity(x: number, y: number, type: BuildingType): boolean;
            previewText?: Phaser.GameObjects.Text;
        };
        const isValid = placement.validityKnown !== undefined
            ? placement.validityKnown
            : managerValidity.checkBuildValidity(
                placement.centerX,
                placement.centerY,
                this.previewBuildingType,
            );

        const nextTint = isValid ? 0xffffff : 0xff5555;
        if (this.lastGhostTint !== nextTint) {
            this.lastGhostTint = nextTint;
            ghost.setTint(nextTint);
        }
        const nextAlpha = isValid ? 0.62 : 0.76;
        if (this.lastGhostAlpha !== nextAlpha) {
            this.lastGhostAlpha = nextAlpha;
            ghost.setAlpha(nextAlpha);
        }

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
            const combinedCue = placementContext.label && urbanCue
                ? `${placementContext.label} · ${urbanCue}`
                : (placementContext.label || urbanCue || '');

            const currentText = typeof managerValidity.previewText.text === 'string'
                ? managerValidity.previewText.text
                : 'Click to place';

            // Strip any previously appended urban cue so hover transitions never stack cues
            // even when BuildingManager.updatePreview() skips redundant setText() uploads.
            let baseText = currentText;
            const prevCue = this.lastAppliedUrbanCue;
            if (prevCue) {
                const prevExact = `${prevCue} · Click to place`;
                const prevSuffix = ` · ${prevExact}`;
                if (baseText === prevExact) {
                    baseText = 'Click to place';
                } else if (baseText.endsWith(prevSuffix)) {
                    baseText = `${baseText.slice(0, -prevSuffix.length)} · Click to place`;
                }
            }

            let nextText: string | null = null;
            if (combinedCue) {
                const exactWithCue = `${combinedCue} · Click to place`;
                if (baseText.endsWith(' · Click to place')) {
                    const prefix = baseText.slice(0, -' · Click to place'.length);
                    nextText = `${prefix} · ${exactWithCue}`;
                } else if (baseText === 'Click to place' || baseText === '') {
                    nextText = exactWithCue;
                }
                this.lastAppliedUrbanCue = combinedCue;
            } else if (prevCue && baseText !== currentText) {
                nextText = baseText;
                this.lastAppliedUrbanCue = undefined;
            } else {
                this.lastAppliedUrbanCue = undefined;
            }

            if (nextText !== null && nextText !== currentText) {
                managerValidity.previewText.setText(nextText);
            }
        } else {
            this.lastAppliedUrbanCue = undefined;
        }
    }

    private updateDistrictContextRing(
        tone: PlacementContextRingTone,
        width: number,
        height: number,
    ): void {
        const preview = this.previewBuilding;
        if (!preview) return;

        let ring = this.getPreviewOverlayGraphics(preview, 'placementDistrictRing');

        if (tone === 'none' || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
            if (ring && this.districtRingVisible !== false) {
                ring.clear();
                ring.setVisible(false);
            }
            this.districtRingVisible = false;
            this.lastDistrictRingTone = 'none';
            return;
        }

        if (!ring) {
            if (typeof this.ghostScene?.add?.graphics !== 'function') return;
            ring = this.ghostScene.add.graphics();
            ring.setData?.('placementDistrictRing', true);
            preview.add?.(ring);
            this.districtRingGraphics = ring;
            this.lastDistrictRingTone = undefined;
            this.districtRingVisible = false;
        }

        if (
            this.districtRingVisible === true
            && this.lastDistrictRingTone === tone
            && this.lastDistrictRingWidth === width
            && this.lastDistrictRingHeight === height
        ) {
            return;
        }

        this.lastDistrictRingTone = tone;
        this.lastDistrictRingWidth = width;
        this.lastDistrictRingHeight = height;
        this.districtRingVisible = true;

        // Isometric diamond halo expanding slightly outside the building footprint.
        // Inline toIso(x, y) = (x - y, (x + y) * 0.5) to avoid 4 object allocations per redraw.
        const pad = 10;
        const hw = width * 0.5 + pad;
        const hh = height * 0.5 + pad;
        const northX = -hw + hh;
        const northY = (-hw - hh) * 0.5;
        const eastX = hw + hh;
        const eastY = (hw - hh) * 0.5;
        const southX = hw - hh;
        const southY = (hw + hh) * 0.5;
        const westX = -hw - hh;
        const westY = (-hw + hh) * 0.5;

        const strokeColor = tone === 'danger'
            ? 0xf87171
            : tone === 'outpost'
                ? 0x38bdf8
                : 0xfbbf24;
        const strokeAlpha = tone === 'danger' ? 0.88 : 0.78;

        ring.clear();
        ring.lineStyle(2, strokeColor, strokeAlpha);
        ring.beginPath?.();
        ring.moveTo?.(northX, northY);
        ring.lineTo?.(eastX, eastY);
        ring.lineTo?.(southX, southY);
        ring.lineTo?.(westX, westY);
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

        let marker = this.getPreviewOverlayGraphics(preview, 'placementFrontageMarker');

        if (
            !orientation
            || orientation.adjacentRoadTier <= 0
            || !Number.isFinite(centerX)
            || !Number.isFinite(centerY)
            || !Number.isFinite(orientation.entrancePoint.x)
            || !Number.isFinite(orientation.entrancePoint.y)
        ) {
            if (marker && this.frontageMarkerVisible !== false) {
                marker.clear();
                marker.setVisible(false);
            }
            this.frontageMarkerVisible = false;
            this.lastFrontageTier = 0;
            return;
        }

        if (!marker) {
            if (typeof this.ghostScene?.add?.graphics !== 'function') return;
            marker = this.ghostScene.add.graphics();
            marker.setData?.('placementFrontageMarker', true);
            preview.add?.(marker);
            this.frontageMarkerGraphics = marker;
            this.frontageMarkerVisible = false;
            this.lastFrontageTier = undefined;
        }

        // Inline toIso(entrance) - toIso(center)
        const dWorldX = orientation.entrancePoint.x - centerX;
        const dWorldY = orientation.entrancePoint.y - centerY;
        const relX = dWorldX - dWorldY;
        const relY = (dWorldX + dWorldY) * 0.5;
        const tierBand = orientation.adjacentRoadTier >= 2 ? 2 : 1;

        if (
            this.frontageMarkerVisible === true
            && this.lastFrontageTier === tierBand
            && this.lastFrontageRelX === relX
            && this.lastFrontageRelY === relY
        ) {
            return;
        }

        this.lastFrontageRelX = relX;
        this.lastFrontageRelY = relY;
        this.lastFrontageTier = tierBand;
        this.frontageMarkerVisible = true;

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

        const color = tierBand >= 2 ? 0xfbbf24 : 0xe5e7eb;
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
        if (!Number.isFinite(worldX) || !Number.isFinite(worldY)) return;
        if (!this.previewBuildingType) {
            super.tryBuild(worldX, worldY);
            return;
        }

        const placement = this.resolvePlacement(worldX, worldY, this.previewBuildingType);
        super.tryBuild(placement.inputWorldX, placement.inputWorldY);
    }
}
