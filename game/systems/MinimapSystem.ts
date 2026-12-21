
import Phaser from 'phaser';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { MapMode, Season, UnitType } from '../../types';
import { UNIT_VISION } from '../../constants';
import { toIsoInto } from '../utils/iso';
import { ROAD_CELL_SIZE, RoadTier } from './EmergentRoadSystem';
import type { RealmOverview, SettlementStatus } from '../runtime/RealmSettlementModel';
import {
    resolveAmbushPulseStyle,
    resolveCaravanMinimapStyle,
    resolveDistrictMinimapStyle,
    resolveMinimapSeasonPalette,
    resolveMoveOrderPingStyle,
    resolveSettlementPulseStyle,
    resolveTownBellPulseStyle,
} from '../runtime/MinimapVisualModel';

const RIGHT_CLICK_DEDUP_WINDOW_MS = 50;

function getUnitVisionRadius(unitType: UnitType | undefined): number {
    if (typeof unitType !== 'string' || !Object.prototype.hasOwnProperty.call(UNIT_VISION, unitType)) {
        return 250;
    }
    const raw = UNIT_VISION[unitType as UnitType];
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 250;
}

export class MinimapSystem {
    private readonly context: GameContext<MainScene>;
    private renderTexture: Phaser.GameObjects.RenderTexture;
    private staticTexture: Phaser.GameObjects.RenderTexture;

    private mapSize = 192; // Match React UI w-48
    private padding = 24;  // Match React UI bottom-6 left-6

    private unitDot: Phaser.GameObjects.Graphics;
    private buildingRect: Phaser.GameObjects.Graphics;

    private viewportGraphics: Phaser.GameObjects.Graphics;
    private territoryGraphics: Phaser.GameObjects.Graphics;
    private livingCityGraphics: Phaser.GameObjects.Graphics;
    private maskGraphics!: Phaser.GameObjects.Graphics;
    private borderGraphics!: Phaser.GameObjects.Graphics;

    private frameCount = 0;
    private dirtyStatic = true; // Flag to redraw static layer
    private updateInterval = 45; // Actual content-refresh cadence (docs previously claimed 15, R19)
    private lastChoppedCount = 0;
    private lastSeason: Season | undefined = undefined;
    private lastScrollX = 0;
    private lastScrollY = 0;
    private scaleX = 0;
    private scaleY = 0;
    // Cached per-frame projection parameters to avoid redundant getSnapshot()/toCartesian() calls inside worldToMini()
    private cachedMapMode: MapMode = MapMode.FIXED;
    private cachedMapWidth = 4096;
    private cachedMapHeight = 4096;
    private cachedInfiniteCenterX = 0;
    private cachedInfiniteCenterY = 0;
    // Reusable zero-allocation 16x16 territory influence buffers
    private readonly playerTerritoryCounts = new Int16Array(16 * 16);
    private readonly aiTerritoryCounts = new Int16Array(16 * 16);
    // Live tactical confirmation ring for minimap right-click move orders
    private activeMovePing: { x: number; y: number; startedAt: number; queued: boolean } | null = null;
    // Layout caching: only recompute when zoom or viewport size changes
    private cachedZoom = -1;
    private cachedWidth = -1;
    private cachedHeight = -1;
    // Reusable scratch points to eliminate per-entity/per-frame object allocations
    private readonly scratchMiniPos = { x: 0, y: 0 };
    private readonly scratchMiniPos2 = { x: 0, y: 0 };
    private readonly scratchIsoPos = { x: 0, y: 0 };
    // Plain Vector2Like keeps MinimapSystem headless-compatible while satisfying Camera.getWorldPoint(x, y, out)
    private readonly scratchWorldPoint = { x: 0, y: 0 } as Phaser.Math.Vector2;
    // Reusable road-cell visitor state to avoid per-refresh closure allocation
    private roadDrawScalar = 0;
    private roadDrawCellSize = 0;
    private roadDrawHalfSize = 0;
    private roadDrawLastTier: RoadTier | -1 = -1;
    private roadDrawDrewAny = false;
    // Viewport quad dirty-tracking to skip idle 60 Hz viewportGraphics clears & redraws
    private viewportDrawn = false;
    private lastViewportHadPulses = false;
    private lastVpTlX = NaN;
    private lastVpTlY = NaN;
    private lastVpTrX = NaN;
    private lastVpTrY = NaN;
    private lastVpBrX = NaN;
    private lastVpBrY = NaN;
    private lastVpBlX = NaN;
    private lastVpBlY = NaN;

    private fogRT: Phaser.GameObjects.RenderTexture;
    private fogBrush: Phaser.GameObjects.Graphics;
    private isDragging = false;
    private destroyed = false;
    private lastPointerRightClickAt = -Infinity;
    private documentContextMenu: ((event: MouseEvent) => void) | null = null;
    private boundOwnerDocument: Document | null = null;
    private readonly onSceneShutdown = (): void => {
        this.destroy();
    };

    constructor(ctx: GameContext<MainScene> | MainScene) {
        this.context = normalizeGameContext(ctx);

        // 1. Create Render Textures
        this.renderTexture = this.context.scene.add.renderTexture(0, 0, this.mapSize, this.mapSize);
        this.renderTexture.setOrigin(0, 0).setScrollFactor(0).setDepth(20000);

        // Static layer for trees, background, resources (cached)
        this.staticTexture = this.context.scene.make.renderTexture({ width: this.mapSize, height: this.mapSize }, false);
        this.staticTexture.setOrigin(0, 0);

        // Fog Layer
        this.fogRT = this.context.scene.add.renderTexture(0, 0, this.mapSize, this.mapSize);
        this.fogRT.setOrigin(0, 0).setScrollFactor(0).setDepth(20002); // Above map, below viewport/border
        this.fogRT.setAlpha(1.0); // Full black

        // 2. Create Reusable 'Brushes'
        this.unitDot = this.context.scene.make.graphics({});
        this.unitDot.setVisible(false);

        this.buildingRect = this.context.scene.make.graphics({});
        this.buildingRect.setVisible(false);

        // The viewport outline is a cheap live overlay. Keep it separate from the
        // throttled minimap RenderTexture so camera pan/zoom is represented every frame.
        this.viewportGraphics = this.context.scene.add.graphics();
        this.viewportGraphics.setScrollFactor(0).setDepth(20003);

        this.fogBrush = this.context.scene.make.graphics({});
        this.fogBrush.setVisible(false);

        this.territoryGraphics = this.context.scene.make.graphics({});
        this.territoryGraphics.setVisible(false);

        this.livingCityGraphics = this.context.scene.make.graphics({});
        this.livingCityGraphics.setVisible(false);

        // 3. Circular Mask
        this.maskGraphics = this.context.scene.make.graphics({});
        this.maskGraphics.fillStyle(0xffffff);
        this.maskGraphics.fillCircle(this.mapSize / 2, this.mapSize / 2, this.mapSize / 2);
        this.maskGraphics.setScrollFactor(0).setVisible(false);

        const mask = this.maskGraphics.createGeometryMask();
        this.renderTexture.setMask(mask);
        this.fogRT.setMask(mask);
        this.viewportGraphics.setMask(mask);

        // 4. Border
        this.borderGraphics = this.context.scene.add.graphics();
        this.borderGraphics.setScrollFactor(0).setDepth(20004); // Top most

        // Initial Layout
        this.updateLayout();

        // 5. Input handling for click-to-move
        this.setupInput();

        // 6. Auto-cleanup on scene shutdown to prevent leaked input/DOM listeners & GPU resources
        const events = this.context.scene.events ?? this.context.events;
        events?.once?.('shutdown', this.onSceneShutdown);
    }

    public refreshStaticLayer() {
        if (this.destroyed) return;
        this.dirtyStatic = true;
    }

    private updateLayout() {
        const cam = this.context.scene.cameras?.main;
        if (!cam) return;
        const zoom = cam.zoom;
        const w = this.context.scene.scale?.width;
        const h = this.context.scene.scale?.height;
        if (!Number.isFinite(zoom) || zoom <= 0 || !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return;

        if (zoom === this.cachedZoom && w === this.cachedWidth && h === this.cachedHeight) return;

        this.cachedZoom = zoom;
        this.cachedWidth = w;
        this.cachedHeight = h;

        const invZoom = 1 / zoom;

        const targetX = this.padding;
        const targetY = h - this.mapSize - this.padding;

        const x = (targetX - w * 0.5) * invZoom + w * 0.5;
        const y = (targetY - h * 0.5) * invZoom + h * 0.5;

        this.renderTexture.setPosition(x, y).setScale(invZoom);
        this.fogRT.setPosition(x, y).setScale(invZoom);
        this.maskGraphics.setPosition(x, y).setScale(invZoom);
        this.viewportGraphics.setPosition(x, y).setScale(invZoom);

        this.borderGraphics.setPosition(x, y).setScale(invZoom);
        this.borderGraphics.clear();
        this.borderGraphics.lineStyle(3 * zoom, 0x44403c, 1.0);
        this.borderGraphics.strokeCircle(this.mapSize / 2, this.mapSize / 2, this.mapSize / 2);

        // R18: Redraw geometry mask to ensure circular mask does not drift across zoom/viewport shifts
        this.maskGraphics.clear();
        this.maskGraphics.fillStyle(0xffffff);
        this.maskGraphics.fillCircle(this.mapSize / 2, this.mapSize / 2, this.mapSize / 2);
    }

    private drawStaticLayer(scalar: number, season: Season) {
        const palette = resolveMinimapSeasonPalette(season);
        this.lastSeason = season;

        this.staticTexture.clear();
        this.staticTexture.fill(palette.groundColor); // Seasonal ground background

        // Draw Fertile Zones
        this.buildingRect.clear();
        this.buildingRect.fillStyle(palette.fertileColor, palette.fertileAlpha);
        const pos = this.scratchMiniPos;
        const fertileZones = this.context.scene.fertileZones ?? [];
        let zonesDrawn = 0;
        for (let i = 0; i < fertileZones.length; i++) {
            const zone = fertileZones[i];
            if (!zone || !Number.isFinite(zone.x) || !Number.isFinite(zone.y) || !Number.isFinite(zone.radius) || zone.radius <= 0) continue;
            this.worldToMiniInto(pos, zone.x, zone.y, scalar);
            if (this.isInBoundsXY(pos.x, pos.y)) {
                const r = zone.radius * scalar;
                this.buildingRect.fillCircle(pos.x, pos.y, r);
                zonesDrawn++;
            }
        }
        if (zonesDrawn > 0) {
            this.staticTexture.draw(this.buildingRect, 0, 0);
        }

        // Draw Trees (The heavy part)
        this.unitDot.clear();
        this.unitDot.fillStyle(palette.treeColor, palette.treeAlpha);

        // Batch all tree drawings into the Graphics object first
        const trees = this.context.entities.getTrees?.()?.getChildren?.() ?? [];
        let treesDrawn = 0;
        for (let i = 0; i < trees.length; i++) {
            const tree = trees[i] as any; // eslint-disable-line @typescript-eslint/no-explicit-any
            if (!tree || tree.active === false || tree.getData?.('isChopped')) continue; // Don't draw chopped/inactive trees
            if (!Number.isFinite(tree.x) || !Number.isFinite(tree.y)) continue;

            this.worldToMiniInto(pos, tree.x, tree.y, scalar);
            if (this.isInBoundsXY(pos.x, pos.y)) {
                // Direct fill circle on graphics, do NOT draw to texture yet
                this.unitDot.fillCircle(pos.x, pos.y, 1.5);
                treesDrawn++;
            }
        }

        // Single draw call to RenderTexture
        if (treesDrawn > 0) {
            this.staticTexture.draw(this.unitDot, 0, 0);
        }
    }

    private isInBoundsXY(x: number, y: number): boolean {
        return x >= -10 && x <= this.mapSize + 10 && y >= -10 && y <= this.mapSize + 10;
    }

    public update() {
        if (this.destroyed) return;
        // Screen-space placement and camera viewport must follow the camera every frame.
        // Only the expensive minimap content redraw remains throttled below.
        this.updateLayout();
        const snapshot = this.syncProjectionCache();
        const scalar = this.scaleX;
        this.drawViewport(scalar);

        this.frameCount++;
        if (this.frameCount < this.updateInterval) return;
        this.frameCount = 0;

        // R10: Automatically trigger refreshStaticLayer on tree chop, season change, or infinite scroll.
        // Checked on the throttled content-refresh cadence so dense forests are not scanned at 60 FPS.
        let chopped = 0;
        const trees = this.context.entities.getTrees().getChildren();
        for (let i = 0; i < trees.length; i++) {
            const tr = trees[i] as any; // eslint-disable-line @typescript-eslint/no-explicit-any
            if (tr?.getData && tr.getData('isChopped')) chopped++;
        }
        if (chopped !== this.lastChoppedCount) {
            this.lastChoppedCount = chopped;
            this.dirtyStatic = true;
        }

        const currentSeason = snapshot.currentSeason ?? Season.SPRING;
        if (this.lastSeason !== undefined && currentSeason !== this.lastSeason) {
            this.dirtyStatic = true;
        }

        if (this.cachedMapMode === MapMode.INFINITE) {
            const cam = this.context.scene.cameras?.main;
            if (
                cam
                && Number.isFinite(cam.scrollX)
                && Number.isFinite(cam.scrollY)
                && (Math.abs(cam.scrollX - this.lastScrollX) > 60 || Math.abs(cam.scrollY - this.lastScrollY) > 60)
            ) {
                this.lastScrollX = cam.scrollX;
                this.lastScrollY = cam.scrollY;
                this.dirtyStatic = true;
            }
        }

        // 1. Update Static Layer if needed
        if (this.dirtyStatic) {
            this.drawStaticLayer(scalar, currentSeason);
            this.dirtyStatic = false;
        }

        // 2. Clear Main Texture and Draw Static Layer
        this.renderTexture.clear();
        this.renderTexture.draw(this.staticTexture, 0, 0);

        // 2b. Draw Territory (under roads/buildings/units)
        this.drawTerritory(scalar);

        // Fetch realm overview once per content refresh for both supply routes and hub rings.
        const districtSystem = this.context.systems.getEmergentDistrictSystem?.();
        const realm = districtSystem?.getRealmOverview?.();

        // 2c. Batch under-building Living City layers (districts, roads, regional routes) into 1 RT draw.
        this.livingCityGraphics.clear();
        let drewUnderBuildings = false;
        if (this.drawEmergentDistricts(scalar, districtSystem)) drewUnderBuildings = true;
        if (this.drawEmergentRoads(scalar)) drewUnderBuildings = true;
        if (this.drawRegionalSupplyRoutes(scalar, realm)) drewUnderBuildings = true;
        if (drewUnderBuildings) {
            this.renderTexture.draw(this.livingCityGraphics, 0, 0);
        }

        const pos = this.scratchMiniPos;

        // 3. Draw Buildings (batched into one Graphics draw call, R9)
        const buildings = this.context.entities.getBuildings().getChildren();
        this.buildingRect.clear();
        let buildingsDrawn = 0;
        let lastBuildingColor = -1;
        for (let i = 0; i < buildings.length; i++) {
            const build = buildings[i] as any; // eslint-disable-line @typescript-eslint/no-explicit-any
            if (!build || build.active === false || build.getData?.('_dead') === true) continue;
            if (!Number.isFinite(build.x) || !Number.isFinite(build.y)) continue;
            this.worldToMiniInto(pos, build.x, build.y, scalar);

            if (this.isInBoundsXY(pos.x, pos.y)) {
                const def = build.getData?.('def');
                const owner = build.getData?.('owner');
                const color = owner === 0 ? 0x3b82f6 : (owner === 1 ? 0xef4444 : 0xaaaaaa);
                const rawWidth = def?.width;
                const width = typeof rawWidth === 'number' && Number.isFinite(rawWidth) && rawWidth > 0 ? rawWidth : 32;
                const size = Math.max(3, width * scalar);
                if (color !== lastBuildingColor) {
                    this.buildingRect.fillStyle(color, 1);
                    lastBuildingColor = color;
                }
                this.buildingRect.fillRect(pos.x - size / 2, pos.y - size / 2, size, size);
                buildingsDrawn++;
            }
        }
        if (buildingsDrawn > 0) {
            this.renderTexture.draw(this.buildingRect, 0, 0);
        }

        // 3b. Batch over-building Living City layers (settlement hubs & active caravans) into 1 RT draw.
        this.livingCityGraphics.clear();
        let drewOverBuildings = false;
        if (this.drawRealmSettlementHubs(scalar, realm)) drewOverBuildings = true;
        if (this.drawActiveCaravans(scalar)) drewOverBuildings = true;
        if (drewOverBuildings) {
            this.renderTexture.draw(this.livingCityGraphics, 0, 0);
        }

        // 4. Draw Units (batched by owner for performance)
        const units = this.context.entities.getUnits().getChildren();
        this.unitDot.clear();
        let unitsDrawn = 0;
        let lastUnitColor = -1;
        for (let i = 0; i < units.length; i++) {
            const unit = units[i] as any; // eslint-disable-line @typescript-eslint/no-explicit-any
            if (!unit || unit.active === false || unit.getData?.('_dead') === true) continue;
            if (!Number.isFinite(unit.x) || !Number.isFinite(unit.y)) continue;
            this.worldToMiniInto(pos, unit.x, unit.y, scalar);
            if (this.isInBoundsXY(pos.x, pos.y)) {
                const type = unit.unitType;
                const owner = unit.getData('owner');
                const isAnimal = type === UnitType.ANIMAL;
                const isMilitary = !isAnimal && type !== UnitType.VILLAGER;
                const color = isAnimal ? 0x9ca3af : (owner === 0 ? 0x4ade80 : (owner === 1 ? 0xef4444 : 0xffffff));
                const radius = isAnimal ? 1 : (isMilitary ? 3 : 2);
                if (color !== lastUnitColor) {
                    this.unitDot.fillStyle(color, 1);
                    lastUnitColor = color;
                }
                this.unitDot.fillCircle(pos.x, pos.y, radius);
                unitsDrawn++;
            }
        }
        if (unitsDrawn > 0) {
            this.renderTexture.draw(this.unitDot, 0, 0);
        }

        // 5. Update Fog of War
        this.updateFog(scalar, snapshot.isFowEnabled);
    }

    private drawTerritory(scalar: number) {
        if (!Number.isFinite(scalar) || scalar <= 0 || this.cachedMapWidth <= 0 || this.cachedMapHeight <= 0) return;
        const buildings = this.context.entities.getBuildings().getChildren();
        const GRID_CELLS = 16;
        const cellWorldX = this.cachedMapWidth / GRID_CELLS;
        const cellWorldY = this.cachedMapHeight / GRID_CELLS;

        // R8: One-pass 256-cell territory grid assignment O(buildings + 256) with reusable buffers
        const playerCounts = this.playerTerritoryCounts;
        const aiCounts = this.aiTerritoryCounts;
        playerCounts.fill(0);
        aiCounts.fill(0);

        for (let i = 0; i < buildings.length; i++) {
            const build = buildings[i] as any; // eslint-disable-line @typescript-eslint/no-explicit-any
            if (!build || build.active === false || build.getData?.('_dead') === true) continue;
            if (!Number.isFinite(build.x) || !Number.isFinite(build.y)) continue;
            const owner = build.getData?.('owner');
            if (owner !== 0 && owner !== 1) continue;

            const bgx = Math.floor(build.x / cellWorldX);
            const bgy = Math.floor(build.y / cellWorldY);
            const targetGrid = owner === 0 ? playerCounts : aiCounts;

            const minGx = Math.max(0, bgx - 1);
            const maxGx = Math.min(GRID_CELLS - 1, bgx + 1);
            const minGy = Math.max(0, bgy - 1);
            const maxGy = Math.min(GRID_CELLS - 1, bgy + 1);

            for (let gy = minGy; gy <= maxGy; gy++) {
                const row = gy * GRID_CELLS;
                for (let gx = minGx; gx <= maxGx; gx++) {
                    targetGrid[row + gx]++;
                }
            }
        }

        this.territoryGraphics.clear();
        let drewAny = false;
        let lastColor = -1;
        const size = cellWorldX * scalar;
        const halfSize = size * 0.5;
        const pos = this.scratchMiniPos;
        for (let gy = 0; gy < GRID_CELLS; gy++) {
            const row = gy * GRID_CELLS;
            const wy = gy * cellWorldY + cellWorldY * 0.5;
            for (let gx = 0; gx < GRID_CELLS; gx++) {
                const pCount = playerCounts[row + gx];
                const aCount = aiCounts[row + gx];
                if (pCount === 0 && aCount === 0) continue;
                if (pCount === aCount) continue;

                const color = pCount > aCount ? 0x4ade80 : 0xef4444;
                const wx = gx * cellWorldX + cellWorldX * 0.5;
                this.worldToMiniInto(pos, wx, wy, scalar);
                if (color !== lastColor) {
                    this.territoryGraphics.fillStyle(color, 0.15);
                    lastColor = color;
                }
                this.territoryGraphics.fillRect(pos.x - halfSize, pos.y - halfSize, size, size);
                drewAny = true;
            }
        }
        if (drewAny) {
            this.renderTexture.draw(this.territoryGraphics, 0, 0);
        }
    }

    private drawEmergentDistricts(
        scalar: number,
        districtSystem: ReturnType<NonNullable<GameContext<MainScene>['systems']['getEmergentDistrictSystem']>> | undefined,
    ): boolean {
        const districts = districtSystem?.getDistricts?.();
        if (!districts || districts.length === 0) return false;

        let drewAny = false;

        const pos = this.scratchMiniPos;
        for (let i = 0; i < districts.length; i++) {
            const district = districts[i];
            if (
                !district?.centroid
                || !Number.isFinite(district.centroid.x)
                || !Number.isFinite(district.centroid.y)
                || !Number.isFinite(district.radius)
                || district.radius <= 0
            ) continue;
            this.worldToMiniInto(pos, district.centroid.x, district.centroid.y, scalar);
            if (!this.isInBoundsXY(pos.x, pos.y)) continue;

            const style = resolveDistrictMinimapStyle(district.archetype, district.status);
            const radius = Math.max(6, Math.min(28, district.radius * scalar));
            this.livingCityGraphics.fillStyle(style.fillColor, style.fillAlpha);
            this.livingCityGraphics.fillCircle(pos.x, pos.y, radius);
            this.livingCityGraphics.lineStyle(style.strokeWidth, style.strokeColor, style.strokeAlpha);
            this.livingCityGraphics.strokeCircle(pos.x, pos.y, radius);
            drewAny = true;
        }

        return drewAny;
    }

    private readonly visitRoadCell = (wx: number, wy: number, tier: RoadTier): void => {
        const pos = this.scratchMiniPos;
        this.worldToMiniInto(pos, wx, wy, this.roadDrawScalar);
        if (!this.isInBoundsXY(pos.x, pos.y)) return;

        if (tier !== this.roadDrawLastTier) {
            if (tier === RoadTier.PAVED_ROAD) {
                this.livingCityGraphics.fillStyle(0xe7e0d2, 0.88);
            } else if (tier === RoadTier.DIRT_ROAD) {
                this.livingCityGraphics.fillStyle(0xc29b63, 0.65);
            } else {
                this.livingCityGraphics.fillStyle(0xa89468, 0.35);
            }
            this.roadDrawLastTier = tier;
        }
        this.livingCityGraphics.fillRect(
            pos.x - this.roadDrawHalfSize,
            pos.y - this.roadDrawHalfSize,
            this.roadDrawCellSize,
            this.roadDrawCellSize,
        );
        this.roadDrawDrewAny = true;
    };

    private drawEmergentRoads(scalar: number): boolean {
        const emergentRoads = this.context.systems.getTerrainSystem?.()?.emergentRoads;
        if (!emergentRoads || typeof emergentRoads.forEachActiveRoadCell !== 'function') return false;

        this.roadDrawScalar = scalar;
        this.roadDrawCellSize = Math.max(1.5, ROAD_CELL_SIZE * scalar);
        this.roadDrawHalfSize = this.roadDrawCellSize * 0.5;
        this.roadDrawLastTier = -1;
        this.roadDrawDrewAny = false;

        emergentRoads.forEachActiveRoadCell(this.visitRoadCell);

        return this.roadDrawDrewAny;
    }

    private drawRegionalSupplyRoutes(scalar: number, realm: RealmOverview | undefined): boolean {
        const routes = realm?.regionalRoutes;
        if (!routes || routes.length === 0) return false;

        let drewAny = false;

        const fromPos = this.scratchMiniPos;
        const toPos = this.scratchMiniPos2;
        for (let i = 0; i < routes.length; i++) {
            const route = routes[i];
            if (
                !route
                || !Number.isFinite(route.fromX)
                || !Number.isFinite(route.fromY)
                || !Number.isFinite(route.toX)
                || !Number.isFinite(route.toY)
            ) continue;
            this.worldToMiniInto(fromPos, route.fromX, route.fromY, scalar);
            this.worldToMiniInto(toPos, route.toX, route.toY, scalar);
            if (!this.isInBoundsXY(fromPos.x, fromPos.y) && !this.isInBoundsXY(toPos.x, toPos.y)) continue;

            if (route.disrupted) {
                this.livingCityGraphics.lineStyle(2, 0xef4444, 0.95);
                this.livingCityGraphics.lineBetween(fromPos.x, fromPos.y, toPos.x, toPos.y);
                const midX = (fromPos.x + toPos.x) * 0.5;
                const midY = (fromPos.y + toPos.y) * 0.5;
                this.livingCityGraphics.fillStyle(0xef4444, 1);
                this.livingCityGraphics.fillCircle(midX, midY, 2.5);
                this.livingCityGraphics.lineStyle(1, 0xffffff, 0.9);
                this.livingCityGraphics.strokeCircle(midX, midY, 2.5);
            } else {
                this.livingCityGraphics.lineStyle(1.5, 0xf59e0b, 0.78);
                this.livingCityGraphics.lineBetween(fromPos.x, fromPos.y, toPos.x, toPos.y);
            }
            drewAny = true;
        }

        return drewAny;
    }

    private drawRealmSettlementHubs(scalar: number, realm: RealmOverview | undefined): boolean {
        const settlements = realm?.settlements;
        if (!settlements || settlements.length === 0) return false;

        let drewAny = false;

        const pos = this.scratchMiniPos;
        for (let i = 0; i < settlements.length; i++) {
            const settlement = settlements[i];
            if (!settlement?.anchor || !Number.isFinite(settlement.anchor.x) || !Number.isFinite(settlement.anchor.y)) continue;
            this.worldToMiniInto(pos, settlement.anchor.x, settlement.anchor.y, scalar);
            if (!this.isInBoundsXY(pos.x, pos.y)) continue;

            if (settlement.role === 'capital') {
                this.livingCityGraphics.lineStyle(1.75, 0xfacc15, 0.95);
                this.livingCityGraphics.strokeCircle(pos.x, pos.y, 5.5);
            } else {
                const ringColor = this.getSettlementStatusColor(settlement.status);
                this.livingCityGraphics.lineStyle(1.5, ringColor, 0.92);
                this.livingCityGraphics.strokeCircle(pos.x, pos.y, 4);
            }
            drewAny = true;
        }

        return drewAny;
    }

    private getSettlementStatusColor(status: SettlementStatus): number {
        if (status === 'under_attack' || status === 'raided') return 0xef4444;
        if (status === 'isolated') return 0xf59e0b;
        return 0x38bdf8;
    }

    private drawActiveCaravans(scalar: number): boolean {
        const logistics = this.context.systems.getLogisticsCartSystem?.();
        const carts = logistics?.getActiveCartSnapshots?.();
        if (!carts || carts.length === 0) return false;

        const disruptedRoutes = logistics?.getDisruptedRouteIds?.();
        let drewAny = false;

        const pos = this.scratchMiniPos;
        for (let i = 0; i < carts.length; i++) {
            const cart = carts[i];
            if (!cart || !Number.isFinite(cart.x) || !Number.isFinite(cart.y)) continue;
            this.worldToMiniInto(pos, cart.x, cart.y, scalar);
            if (!this.isInBoundsXY(pos.x, pos.y)) continue;

            const disrupted = Boolean(disruptedRoutes?.has(cart.routeId));
            const escorted = Boolean((cart as { escorted?: boolean }).escorted);
            const style = resolveCaravanMinimapStyle(cart.owner, disrupted, escorted);
            this.livingCityGraphics.fillStyle(style.color, style.alpha);
            this.livingCityGraphics.fillCircle(pos.x, pos.y, style.radius);
            if (
                style.escortRingColor !== undefined
                && style.escortRingRadius !== undefined
                && style.escortRingAlpha !== undefined
            ) {
                this.livingCityGraphics.lineStyle(1.25, style.escortRingColor, style.escortRingAlpha);
                this.livingCityGraphics.strokeCircle(pos.x, pos.y, style.escortRingRadius);
            }
            drewAny = true;
        }

        return drewAny;
    }

    private updateFog(scalar: number, isFowEnabled: boolean) {
        if (!isFowEnabled) {
            this.fogRT.setVisible(false);
            return;
        }
        this.fogRT.setVisible(true);
        this.fogRT.clear();
        this.fogRT.fill(0x000000, 1.0);

        // Use custom blend mode to Erase
        this.fogBrush.clear();
        this.fogBrush.fillStyle(0xffffff, 1);

        const pos = this.scratchMiniPos;
        const units = this.context.entities.getUnits().getChildren();
        for (let i = 0; i < units.length; i++) {
            const unit = units[i] as any; // eslint-disable-line @typescript-eslint/no-explicit-any
            if (!unit || unit.active === false || unit.getData?.('_dead') === true) continue;
            // Only friendly units reveal fog
            if (unit.getData?.('owner') !== 0) continue;
            // Animals don't reveal fog (usually)
            if (unit.unitType === UnitType.ANIMAL) continue;
            if (!Number.isFinite(unit.x) || !Number.isFinite(unit.y)) continue;

            this.worldToMiniInto(pos, unit.x, unit.y, scalar);
            if (this.isInBoundsXY(pos.x, pos.y)) {
                // Approximate Minimap Vision radius
                const range = getUnitVisionRadius(unit.unitType as UnitType) * scalar * 1.5;
                this.fogBrush.fillCircle(pos.x, pos.y, range);
            }
        }

        const buildings = this.context.entities.getBuildings().getChildren();
        for (let i = 0; i < buildings.length; i++) {
            const build = buildings[i] as any; // eslint-disable-line @typescript-eslint/no-explicit-any
            if (!build || build.active === false || build.getData?.('_dead') === true) continue;
            if (build.getData?.('owner') !== 0) continue;
            if (!Number.isFinite(build.x) || !Number.isFinite(build.y)) continue;

            this.worldToMiniInto(pos, build.x, build.y, scalar);
            if (this.isInBoundsXY(pos.x, pos.y)) {
                const def = build.getData?.('def');
                // Use territory or vision radius
                const territoryR = typeof def?.territoryRadius === 'number' && Number.isFinite(def.territoryRadius) && def.territoryRadius > 0 ? def.territoryRadius : 0;
                const visionR = typeof def?.visionRadius === 'number' && Number.isFinite(def.visionRadius) && def.visionRadius > 0 ? def.visionRadius : 0;
                const range = (territoryR || visionR || 200) * scalar;
                this.fogBrush.fillCircle(pos.x, pos.y, range);
            }
        }

        // Erase using the brush
        this.fogRT.erase(this.fogBrush);
    }

    private drawViewport(scalar: number) {
        const cam = this.context.scene.cameras?.main;
        if (!cam) return;
        const pos = this.scratchMiniPos;
        const wp = this.scratchWorldPoint;

        const tl = cam.getWorldPoint(0, 0, wp) ?? wp;
        this.worldToMiniInto(pos, tl.y + tl.x * 0.5, tl.y - tl.x * 0.5, scalar);
        const tlX = pos.x;
        const tlY = pos.y;

        const tr = cam.getWorldPoint(cam.width, 0, wp) ?? wp;
        this.worldToMiniInto(pos, tr.y + tr.x * 0.5, tr.y - tr.x * 0.5, scalar);
        const trX = pos.x;
        const trY = pos.y;

        const br = cam.getWorldPoint(cam.width, cam.height, wp) ?? wp;
        this.worldToMiniInto(pos, br.y + br.x * 0.5, br.y - br.x * 0.5, scalar);
        const brX = pos.x;
        const brY = pos.y;

        const bl = cam.getWorldPoint(0, cam.height, wp) ?? wp;
        this.worldToMiniInto(pos, bl.y + bl.x * 0.5, bl.y - bl.x * 0.5, scalar);
        const blX = pos.x;
        const blY = pos.y;

        if (
            !Number.isFinite(tlX) || !Number.isFinite(tlY)
            || !Number.isFinite(trX) || !Number.isFinite(trY)
            || !Number.isFinite(brX) || !Number.isFinite(brY)
            || !Number.isFinite(blX) || !Number.isFinite(blY)
        ) {
            return;
        }

        const rawNow = this.context.scene.time?.now;
        const now = typeof rawNow === 'number' && Number.isFinite(rawNow) ? rawNow : 0;
        const feedback = this.context.systems.getFeedbackSystem?.();
        const attackPings = feedback?.getActiveAttackPings ? feedback.getActiveAttackPings(now) : undefined;
        const districtSystem = this.context.systems.getEmergentDistrictSystem?.();
        const districts = districtSystem?.getDistricts?.();
        const realm = districtSystem?.getRealmOverview?.();
        const settlements = realm?.settlements;
        const logistics = this.context.systems.getLogisticsCartSystem?.();
        const ambushSites = logistics?.getActiveAmbushSites?.();
        const isTownBellActive = Boolean(this.context.scene.villagerSystem?.isTownBellActive?.(0));

        // Single-pass check for persistent animated overlays (avoids redundant .some() closures)
        let hasPersistentPulses = Boolean(
            (attackPings && attackPings.length > 0)
            || isTownBellActive,
        );
        if (!hasPersistentPulses && districts && districts.length > 0) {
            for (let i = 0; i < districts.length; i++) {
                if (resolveDistrictMinimapStyle(districts[i].archetype, districts[i].status).pulseAlert) {
                    hasPersistentPulses = true;
                    break;
                }
            }
        }
        if (!hasPersistentPulses && settlements && settlements.length > 0) {
            for (let i = 0; i < settlements.length; i++) {
                if (resolveSettlementPulseStyle(settlements[i].status).pulseAlert) {
                    hasPersistentPulses = true;
                    break;
                }
            }
        }
        if (!hasPersistentPulses && ambushSites && ambushSites.length > 0) {
            for (let i = 0; i < ambushSites.length; i++) {
                if (ambushSites[i].owner === 0) {
                    hasPersistentPulses = true;
                    break;
                }
            }
        }

        const hasLivePulses = hasPersistentPulses || this.activeMovePing !== null;

        const cornersUnchanged = this.viewportDrawn
            && tlX === this.lastVpTlX && tlY === this.lastVpTlY
            && trX === this.lastVpTrX && trY === this.lastVpTrY
            && brX === this.lastVpBrX && brY === this.lastVpBrY
            && blX === this.lastVpBlX && blY === this.lastVpBlY;

        if (cornersUnchanged && !hasLivePulses && !this.lastViewportHadPulses) {
            return;
        }

        this.viewportDrawn = true;
        this.lastVpTlX = tlX;
        this.lastVpTlY = tlY;
        this.lastVpTrX = trX;
        this.lastVpTrY = trY;
        this.lastVpBrX = brX;
        this.lastVpBrY = brY;
        this.lastVpBlX = blX;
        this.lastVpBlY = blY;

        this.viewportGraphics.clear();
        this.viewportGraphics.lineStyle(2, 0xfacc15, 1.0);
        this.viewportGraphics.beginPath();
        this.viewportGraphics.moveTo(tlX, tlY);
        this.viewportGraphics.lineTo(trX, trY);
        this.viewportGraphics.lineTo(brX, brY);
        this.viewportGraphics.lineTo(blX, blY);
        this.viewportGraphics.closePath();
        this.viewportGraphics.strokePath();

        if (!hasLivePulses) {
            this.lastViewportHadPulses = false;
            return;
        }

        this.drawAttackPings(scalar, attackPings);
        this.drawDistrictSiegePulses(scalar, districts, now);
        this.drawRealmAlertPulses(scalar, settlements, ambushSites, now);
        this.drawTownBellPulse(scalar, isTownBellActive, settlements, now);
        const movePingStillActive = this.drawMoveOrderPing(scalar, now);

        // If the only active pulse was a move ping that just expired, clear the flag cleanly
        this.lastViewportHadPulses = movePingStillActive || hasPersistentPulses;
    }

    private drawTownBellPulse(
        scalar: number,
        isTownBellActive: boolean,
        settlements: ReadonlyArray<{ owner: number; role: string; anchor: { x: number; y: number } }> | undefined,
        now: number,
    ) {
        const style = resolveTownBellPulseStyle(isTownBellActive);
        if (!style.pulseAlert) return;

        let anchorX: number | null = null;
        let anchorY: number | null = null;

        if (settlements) {
            for (let i = 0; i < settlements.length; i++) {
                const settlement = settlements[i];
                if (settlement.owner === 0 && settlement.role === 'capital') {
                    anchorX = settlement.anchor.x;
                    anchorY = settlement.anchor.y;
                    break;
                }
            }
        }

        if (anchorX === null || anchorY === null) {
            const buildings = this.context.entities.getBuildings().getChildren();
            for (let i = 0; i < buildings.length; i++) {
                const build = buildings[i] as any; // eslint-disable-line @typescript-eslint/no-explicit-any
                if (!build || build.active === false || build.getData?.('_dead') === true) continue;
                if (build.getData?.('owner') !== 0) continue;
                const def = build.getData?.('def');
                if (def?.type === 'TownCenter' || def?.name === 'Town Center') {
                    anchorX = build.x;
                    anchorY = build.y;
                    break;
                }
            }
        }

        if (anchorX === null || anchorY === null || !Number.isFinite(anchorX) || !Number.isFinite(anchorY)) return;
        const pos = this.scratchMiniPos;
        this.worldToMiniInto(pos, anchorX, anchorY, scalar);
        if (!this.isInBoundsXY(pos.x, pos.y)) return;

        const phase = (((now % style.periodMs) + style.periodMs) % style.periodMs) / style.periodMs;
        this.viewportGraphics.lineStyle(style.lineWidth, style.color, (1 - phase) * style.maxAlpha);
        this.viewportGraphics.strokeCircle(pos.x, pos.y, style.baseRadius + phase * style.expandRadius);
    }

    private drawMoveOrderPing(scalar: number, now: number): boolean {
        const ping = this.activeMovePing;
        if (!ping) return false;

        const style = resolveMoveOrderPingStyle(ping.queued);
        const elapsed = now - ping.startedAt;
        if (elapsed < 0 || elapsed >= style.durationMs) {
            this.activeMovePing = null;
            return false;
        }

        const pos = this.scratchMiniPos;
        this.worldToMiniInto(pos, ping.x, ping.y, scalar);
        if (!this.isInBoundsXY(pos.x, pos.y)) return true;

        const progress = elapsed / style.durationMs;
        const alpha = (1 - progress * progress) * style.maxAlpha;
        const radius = style.startRadius + (style.endRadius - style.startRadius) * progress;

        this.viewportGraphics.lineStyle(style.lineWidth, style.color, alpha);
        this.viewportGraphics.strokeCircle(pos.x, pos.y, radius);
        this.viewportGraphics.fillStyle(style.innerColor, alpha * 0.85);
        this.viewportGraphics.fillCircle(pos.x, pos.y, 1.8);
        return true;
    }

    private drawRealmAlertPulses(
        scalar: number,
        settlements: ReadonlyArray<{ status: SettlementStatus; anchor: { x: number; y: number } }> | undefined,
        ambushSites: ReadonlyArray<{ owner: number; x: number; y: number; isRegional: boolean }> | undefined,
        now: number,
    ) {
        const pos = this.scratchMiniPos;
        if (settlements && settlements.length > 0) {
            for (let i = 0; i < settlements.length; i++) {
                const settlement = settlements[i];
                const style = resolveSettlementPulseStyle(settlement.status);
                if (!style.pulseAlert) continue;

                this.worldToMiniInto(pos, settlement.anchor.x, settlement.anchor.y, scalar);
                if (!this.isInBoundsXY(pos.x, pos.y)) continue;

                const phase = (((now % style.periodMs) + style.periodMs) % style.periodMs) / style.periodMs;
                this.viewportGraphics.lineStyle(style.lineWidth, style.color, (1 - phase) * style.maxAlpha);
                this.viewportGraphics.strokeCircle(pos.x, pos.y, style.baseRadius + phase * style.expandRadius);
            }
        }

        if (ambushSites && ambushSites.length > 0) {
            for (let i = 0; i < ambushSites.length; i++) {
                const site = ambushSites[i];
                if (site.owner !== 0) continue;
                const style = resolveAmbushPulseStyle(site.isRegional);
                this.worldToMiniInto(pos, site.x, site.y, scalar);
                if (!this.isInBoundsXY(pos.x, pos.y)) continue;

                const phase = (((now % style.periodMs) + style.periodMs) % style.periodMs) / style.periodMs;
                this.viewportGraphics.lineStyle(style.lineWidth, style.color, (1 - phase) * style.maxAlpha);
                this.viewportGraphics.strokeCircle(pos.x, pos.y, style.baseRadius + phase * style.expandRadius);
            }
        }
    }

    private drawDistrictSiegePulses(
        scalar: number,
        districts: ReadonlyArray<{ archetype: Parameters<typeof resolveDistrictMinimapStyle>[0]; status: Parameters<typeof resolveDistrictMinimapStyle>[1]; centroid: { x: number; y: number }; radius: number }> | undefined,
        now: number,
    ) {
        if (!districts || districts.length === 0) return;

        const phase = (((now % 1400) + 1400) % 1400) / 1400;
        const pos = this.scratchMiniPos;

        for (let i = 0; i < districts.length; i++) {
            const district = districts[i];
            const style = resolveDistrictMinimapStyle(district.archetype, district.status);
            if (!style.pulseAlert) continue;

            this.worldToMiniInto(pos, district.centroid.x, district.centroid.y, scalar);
            if (!this.isInBoundsXY(pos.x, pos.y)) continue;

            const baseRadius = Math.max(6, Math.min(28, district.radius * scalar));
            this.viewportGraphics.lineStyle(2, 0xef4444, (1 - phase) * 0.9);
            this.viewportGraphics.strokeCircle(pos.x, pos.y, baseRadius + phase * 8);
        }
    }

    /**
     * Attack alerts pulse on the live overlay (not the throttled content RT) so
     * the ping appears the same frame the alert fires.
     */
    private drawAttackPings(
        scalar: number,
        pings: ReadonlyArray<{ x: number; y: number; age: number }> | undefined,
    ) {
        if (!pings || pings.length === 0) return;
        const pos = this.scratchMiniPos;
        for (let i = 0; i < pings.length; i++) {
            const ping = pings[i];
            if (
                !ping
                || !Number.isFinite(ping.x)
                || !Number.isFinite(ping.y)
                || !Number.isFinite(ping.age)
                || ping.age < 0
                || ping.age >= 1
            ) continue;
            this.worldToMiniInto(pos, ping.x, ping.y, scalar);
            if (!this.isInBoundsXY(pos.x, pos.y)) continue;
            // Hold near full strength, then fade out over the tail of the lifetime.
            const fade = 1 - ping.age * ping.age;
            // Three pulses over the ping lifetime: ring expands then resets.
            const pulse = (ping.age * 3) % 1;
            this.viewportGraphics.lineStyle(3, 0xef4444, fade * (1 - pulse * 0.7));
            this.viewportGraphics.strokeCircle(pos.x, pos.y, 6 + pulse * 18);
            this.viewportGraphics.lineStyle(1, 0xffffff, fade);
            this.viewportGraphics.fillStyle(0xef4444, fade);
            this.viewportGraphics.fillCircle(pos.x, pos.y, 4);
            this.viewportGraphics.strokeCircle(pos.x, pos.y, 4);
        }
    }

    public getWorldFromMinimap(miniX: number, miniY: number): { x: number, y: number } {
        this.syncProjectionCache();
        if (this.cachedMapMode === MapMode.INFINITE) {
            const dx = miniX - this.mapSize / 2;
            const dy = miniY - this.mapSize / 2;
            return { x: this.cachedInfiniteCenterX + dx / this.scaleX, y: this.cachedInfiniteCenterY + dy / this.scaleY };
        } else {
            return { x: miniX / this.scaleX, y: miniY / this.scaleY };
        }
    }

    private syncProjectionCache() {
        // R11: independent X/Y scaling so non-square maps keep their aspect ratio.
        // Cache map mode, dimensions, scale, and infinite center once per frame so worldToMini()
        // performs pure arithmetic with zero per-entity getSnapshot() or toCartesian() calls.
        const snapshot = this.context.state.getSnapshot();
        this.cachedMapMode = snapshot.mapMode;
        const rawW = snapshot.mapMode === MapMode.FIXED ? snapshot.mapWidth : 4096;
        const rawH = snapshot.mapMode === MapMode.FIXED ? snapshot.mapHeight : 4096;
        this.cachedMapWidth = typeof rawW === 'number' && Number.isFinite(rawW) && rawW > 0 ? rawW : 4096;
        this.cachedMapHeight = typeof rawH === 'number' && Number.isFinite(rawH) && rawH > 0 ? rawH : 4096;
        this.scaleX = this.mapSize / Math.max(1, this.cachedMapWidth);
        this.scaleY = this.mapSize / Math.max(1, this.cachedMapHeight);
        if (this.cachedMapMode === MapMode.INFINITE) {
            const cam = this.context.scene.cameras?.main;
            const cx = cam?.worldView?.centerX;
            const cy = cam?.worldView?.centerY;
            if (typeof cx === 'number' && Number.isFinite(cx) && typeof cy === 'number' && Number.isFinite(cy)) {
                this.cachedInfiniteCenterX = cy + cx * 0.5;
                this.cachedInfiniteCenterY = cy - cx * 0.5;
            }
        }
        return snapshot;
    }

    private worldToMiniInto(out: { x: number; y: number }, x: number, y: number, scalar?: number): void {
        if (this.cachedMapMode === MapMode.INFINITE) {
            const dx = x - this.cachedInfiniteCenterX;
            const dy = y - this.cachedInfiniteCenterY;
            const s = scalar !== undefined ? scalar : this.scaleX;
            const halfMap = this.mapSize * 0.5;
            out.x = dx * s + halfMap;
            out.y = dy * s + halfMap;
        } else {
            out.x = x * this.scaleX;
            out.y = y * this.scaleY;
        }
    }

    // --- Click-to-move input handling ---

    private setupInput() {
        this.context.scene.input.on('pointerdown', this.onPointerDown, this);
        this.context.scene.input.on('pointermove', this.onPointerMove, this);
        this.context.scene.input.on('pointerup', this.onPointerUp, this);

        // The HUD draws its own minimap panel directly above the canvas, so
        // Phaser never receives pointers that land on the minimap. The browser
        // still dispatches `contextmenu` on that panel, so the order is issued
        // from the bubbling document event after a hit-test in game space.
        const canvas = this.context.scene.game?.canvas;
        const ownerDocument = canvas?.ownerDocument;
        if (ownerDocument?.addEventListener) {
            this.boundOwnerDocument = ownerDocument;
            this.documentContextMenu = (event: MouseEvent) => this.handleDocumentContextMenu(event);
            ownerDocument.addEventListener('contextmenu', this.documentContextMenu, true);
        }
    }

    private handleDocumentContextMenu(event: MouseEvent) {
        if (this.destroyed) return;
        const game = this.pageToGamePoint(event.clientX, event.clientY);
        if (!game) return;
        if (!this.isGamePointOnMinimap(game.x, game.y)) return;
        event.preventDefault();
        const now = this.context.scene.time?.now ?? 0;
        const elapsedSincePointerRightClick = now - this.lastPointerRightClickAt;
        if (elapsedSincePointerRightClick >= 0 && elapsedSincePointerRightClick <= RIGHT_CLICK_DEDUP_WINDOW_MS) {
            return;
        }
        this.commandSelectionAt(game.x, game.y, event.shiftKey === true);
    }

    /**
     * Converts page coordinates into game coordinates.
     * Reads the canvas bounds directly instead of `ScaleManager.transformX`
     * because `ScaleManager.canvasBounds` is null while the game boots and
     * directly after a scene restart, and reading `.left` from it throws
     * inside a document-level event handler.
     */
    private pageToGamePoint(pageX: number, pageY: number): { x: number; y: number } | null {
        if (!Number.isFinite(pageX) || !Number.isFinite(pageY)) return null;
        const canvas = this.context.scene.game?.canvas;
        const scale = this.context.scene.scale;
        if (!canvas?.getBoundingClientRect || !scale) return null;
        const rect = canvas.getBoundingClientRect();
        if (!rect || !Number.isFinite(rect.width) || rect.width <= 0 || !Number.isFinite(rect.height) || rect.height <= 0) return null;
        const displayWidth = scale.width || rect.width;
        const displayHeight = scale.height || rect.height;
        return {
            x: (pageX - rect.left) * (displayWidth / rect.width),
            y: (pageY - rect.top) * (displayHeight / rect.height),
        };
    }

    private isGamePointOnMinimap(x: number, y: number): boolean {
        if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
        const h = this.context.scene.scale?.height;
        if (!Number.isFinite(h)) return false;
        const centerX = this.padding + this.mapSize / 2;
        const centerY = h - this.mapSize / 2 - this.padding;
        const dx = x - centerX;
        const dy = y - centerY;
        const radius = this.mapSize / 2;
        return (dx * dx + dy * dy) <= radius * radius;
    }

    /** Public check: is this pointer on the minimap circle? */
    public isPointerOnMinimap(pointer: Phaser.Input.Pointer): boolean {
        if (this.destroyed || !pointer) return false;
        return this.isGamePointOnMinimap(pointer.x, pointer.y);
    }

    private screenToMinimap(screenX: number, screenY: number): { x: number; y: number } {
        return {
            x: screenX - this.padding,
            y: screenY - (this.context.scene.scale.height - this.mapSize - this.padding),
        };
    }

    private onPointerDown(pointer: Phaser.Input.Pointer) {
        if (this.destroyed || !this.isPointerOnMinimap(pointer)) return;
        if (pointer.rightButtonDown()) {
            this.lastPointerRightClickAt = this.context.scene.time?.now ?? 0;
            this.commandSelectionAt(pointer.x, pointer.y, pointer.event?.shiftKey === true);
            return;
        }
        if (pointer.leftButtonDown()) {
            this.isDragging = true;
            this.moveCameraToMinimapPos(pointer.x, pointer.y);
        }
    }

    /**
     * Sends the live selection to the world point under a minimap position.
     * This is the usual RTS order for a right-click on the minimap, so it uses
     * the same `UnitSystem.commandMove` path as a map right-click.
     */
    private commandSelectionAt(gameX: number, gameY: number, queue: boolean) {
        const buildingManager = this.context.systems.getBuildingManager?.();
        if (buildingManager?.previewBuildingType || buildingManager?.isDemolishMode) return;

        const selection = this.context.scene.inputManager?.selectedUnits ?? [];
        const units = selection.filter((unit) => unit && unit.active !== false && unit.getData?.('_dead') !== true);
        if (units.length === 0) return;

        const unitSystem = this.context.systems.getUnitSystem?.();
        if (!unitSystem) return;

        const mini = this.screenToMinimap(gameX, gameY);
        const worldPos = this.getWorldFromMinimap(mini.x, mini.y);
        const targetX = this.cachedMapMode === MapMode.FIXED
            ? Math.max(0, Math.min(this.cachedMapWidth, worldPos.x))
            : worldPos.x;
        const targetY = this.cachedMapMode === MapMode.FIXED
            ? Math.max(0, Math.min(this.cachedMapHeight, worldPos.y))
            : worldPos.y;
        if (!Number.isFinite(targetX) || !Number.isFinite(targetY)) return;
        // `UnitSystem` reads only `x`/`y` from an order target; a plain point
        // keeps the real Phaser runtime out of this otherwise headless system.
        const target = { x: targetX, y: targetY } as Phaser.Math.Vector2;
        unitSystem.commandMove(units, target, queue);
        this.activeMovePing = {
            x: targetX,
            y: targetY,
            startedAt: this.context.scene.time?.now ?? 0,
            queued: queue,
        };
    }

    private onPointerMove(pointer: Phaser.Input.Pointer) {
        if (this.destroyed) return;
        if (this.isDragging && pointer.isDown) {
            this.moveCameraToMinimapPos(pointer.x, pointer.y);
        }
    }

    private onPointerUp() {
        this.isDragging = false;
    }

    private moveCameraToMinimapPos(screenX: number, screenY: number) {
        const mini = this.screenToMinimap(screenX, screenY);
        const worldPos = this.getWorldFromMinimap(mini.x, mini.y);
        if (!Number.isFinite(worldPos.x) || !Number.isFinite(worldPos.y)) return;
        const iso = toIsoInto(this.scratchIsoPos, worldPos.x, worldPos.y);
        // Direct minimap drag stays instant; cancel any in-flight eased pan so
        // the scripted motion does not fight the drag.
        this.context.scene.inputManager?.cancelCameraMotion?.();
        this.context.scene.cameras?.main?.centerOn?.(iso.x, iso.y);
    }

    public destroy() {
        if (this.destroyed) return;
        this.destroyed = true;
        this.isDragging = false;
        this.lastPointerRightClickAt = -Infinity;
        this.activeMovePing = null;
        this.viewportDrawn = false;
        this.lastViewportHadPulses = false;
        const events = this.context.scene.events ?? this.context.events;
        events?.off?.('shutdown', this.onSceneShutdown);
        this.context.scene.input?.off?.('pointerdown', this.onPointerDown, this);
        this.context.scene.input?.off?.('pointermove', this.onPointerMove, this);
        this.context.scene.input?.off?.('pointerup', this.onPointerUp, this);
        const ownerDocument = this.boundOwnerDocument ?? this.context.scene.game?.canvas?.ownerDocument;
        if (this.documentContextMenu && ownerDocument?.removeEventListener) {
            ownerDocument.removeEventListener('contextmenu', this.documentContextMenu, true);
        }
        this.documentContextMenu = null;
        this.boundOwnerDocument = null;
        if (this.fogRT) this.fogRT.destroy();
        if (this.fogBrush) this.fogBrush.destroy();
        if (this.renderTexture) this.renderTexture.destroy();
        if (this.staticTexture) this.staticTexture.destroy();
        if (this.borderGraphics) this.borderGraphics.destroy();
        if (this.maskGraphics) this.maskGraphics.destroy();
        if (this.unitDot) this.unitDot.destroy();
        if (this.buildingRect) this.buildingRect.destroy();
        if (this.viewportGraphics) this.viewportGraphics.destroy();
        if (this.territoryGraphics) this.territoryGraphics.destroy();
        if (this.livingCityGraphics) this.livingCityGraphics.destroy();
    }
}
