
import Phaser from 'phaser';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { MapMode, Season, UnitType } from '../../types';
import { UNIT_VISION } from '../../constants';
import { toCartesian, toIso } from '../utils/iso';
import { ROAD_CELL_SIZE, RoadTier } from './EmergentRoadSystem';
import type { SettlementStatus } from '../runtime/RealmSettlementModel';
import {
    resolveAmbushPulseStyle,
    resolveCaravanMinimapStyle,
    resolveDistrictMinimapStyle,
    resolveMinimapSeasonPalette,
    resolveMoveOrderPingStyle,
    resolveSettlementPulseStyle,
    resolveTownBellPulseStyle,
} from '../runtime/MinimapVisualModel';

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

    private fogRT: Phaser.GameObjects.RenderTexture;
    private fogBrush: Phaser.GameObjects.Graphics;
    private isDragging = false;
    private documentContextMenu: ((event: MouseEvent) => void) | null = null;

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
    }

    public refreshStaticLayer() {
        this.dirtyStatic = true;
    }

    private updateLayout() {
        const cam = this.context.scene.cameras.main;
        const zoom = cam.zoom;
        const w = this.context.scene.scale.width;
        const h = this.context.scene.scale.height;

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
        for (const zone of this.context.scene.fertileZones) {
            const pos = this.worldToMini(zone.x, zone.y, scalar);
            if (this.isInBounds(pos)) {
                const r = zone.radius * scalar;
                this.buildingRect.fillCircle(pos.x, pos.y, r);
            }
        }
        if (this.context.scene.fertileZones.length > 0) {
            this.staticTexture.draw(this.buildingRect, 0, 0);
        }

        // Draw Trees (The heavy part)
        this.unitDot.clear();
        this.unitDot.fillStyle(palette.treeColor, palette.treeAlpha);

        // Batch all tree drawings into the Graphics object first
        const trees = this.context.entities.getTrees().getChildren();
        let treesDrawn = 0;
        for (const t of trees) {
            const tree = t as any; // eslint-disable-line @typescript-eslint/no-explicit-any
            if (tree.getData('isChopped')) continue; // Don't draw chopped trees

            const pos = this.worldToMini(tree.x, tree.y, scalar);
            if (this.isInBounds(pos)) {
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

    private isInBounds(pos: { x: number, y: number }) {
        return pos.x >= -10 && pos.x <= this.mapSize + 10 && pos.y >= -10 && pos.y <= this.mapSize + 10;
    }

    public update() {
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
            const cam = this.context.scene.cameras.main;
            if (Math.abs(cam.scrollX - this.lastScrollX) > 60 || Math.abs(cam.scrollY - this.lastScrollY) > 60) {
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

        // 2b. Draw Territory & Emergent District Footprints (under roads/buildings/units)
        this.drawTerritory(scalar);
        this.drawEmergentDistricts(scalar);

        // 2c. Draw Living City emergent roads & regional supply corridors (under buildings/units)
        this.drawEmergentRoads(scalar);
        this.drawRegionalSupplyRoutes(scalar);

        // 3. Draw Buildings (batched into one Graphics draw call, R9)
        const buildings = this.context.entities.getBuildings().getChildren();
        this.buildingRect.clear();
        let buildingsDrawn = 0;
        for (const b of buildings) {
            const build = b as any; // eslint-disable-line @typescript-eslint/no-explicit-any
            const pos = this.worldToMini(build.x, build.y, scalar);

            if (this.isInBounds(pos)) {
                const def = build.getData('def');
                const owner = build.getData('owner');
                const color = owner === 0 ? 0x3b82f6 : (owner === 1 ? 0xef4444 : 0xaaaaaa);
                const size = Math.max(3, (def?.width ?? 32) * scalar);
                this.buildingRect.fillStyle(color, 1);
                this.buildingRect.fillRect(pos.x - size / 2, pos.y - size / 2, size, size);
                buildingsDrawn++;
            }
        }
        if (buildingsDrawn > 0) {
            this.renderTexture.draw(this.buildingRect, 0, 0);
        }

        // 3b. Draw Capital & Satellite Settlement hub rings & active logistics caravans (over buildings, under units)
        this.drawRealmSettlementHubs(scalar);
        this.drawActiveCaravans(scalar);

        // 4. Draw Units (batched by owner for performance)
        const units = this.context.entities.getUnits().getChildren();
        this.unitDot.clear();
        for (const u of units) {
            const unit = u as any; // eslint-disable-line @typescript-eslint/no-explicit-any
            const pos = this.worldToMini(unit.x, unit.y, scalar);
            if (this.isInBounds(pos)) {
                const type = unit.unitType;
                const owner = unit.getData('owner');
                const isAnimal = type === UnitType.ANIMAL;
                const isMilitary = !isAnimal && type !== UnitType.VILLAGER;
                const color = isAnimal ? 0x9ca3af : (owner === 0 ? 0x4ade80 : (owner === 1 ? 0xef4444 : 0xffffff));
                const radius = isAnimal ? 1 : (isMilitary ? 3 : 2);
                this.unitDot.fillStyle(color, 1);
                this.unitDot.fillCircle(pos.x, pos.y, radius);
            }
        }
        this.renderTexture.draw(this.unitDot, 0, 0);

        // 5. Update Fog of War
        this.updateFog(scalar, snapshot.isFowEnabled);
    }

    private drawTerritory(scalar: number) {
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
            const owner = build.getData('owner');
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
        for (let gy = 0; gy < GRID_CELLS; gy++) {
            const row = gy * GRID_CELLS;
            for (let gx = 0; gx < GRID_CELLS; gx++) {
                const pCount = playerCounts[row + gx];
                const aCount = aiCounts[row + gx];
                if (pCount === 0 && aCount === 0) continue;
                if (pCount === aCount) continue;

                const color = pCount > aCount ? 0x4ade80 : 0xef4444;
                const wx = gx * cellWorldX + cellWorldX / 2;
                const wy = gy * cellWorldY + cellWorldY / 2;
                const pos = this.worldToMini(wx, wy, scalar);
                const size = cellWorldX * scalar;
                this.territoryGraphics.fillStyle(color, 0.15);
                this.territoryGraphics.fillRect(pos.x - size / 2, pos.y - size / 2, size, size);
                drewAny = true;
            }
        }
        if (drewAny) {
            this.renderTexture.draw(this.territoryGraphics, 0, 0);
        }
    }

    private drawEmergentDistricts(scalar: number) {
        const districts = this.context.systems.getEmergentDistrictSystem?.()?.getDistricts?.();
        if (!districts || districts.length === 0) return;

        this.livingCityGraphics.clear();
        let drewAny = false;

        for (let i = 0; i < districts.length; i++) {
            const district = districts[i];
            const pos = this.worldToMini(district.centroid.x, district.centroid.y, scalar);
            if (!this.isInBounds(pos)) continue;

            const style = resolveDistrictMinimapStyle(district.archetype, district.status);
            const radius = Math.max(6, Math.min(28, district.radius * scalar));
            this.livingCityGraphics.fillStyle(style.fillColor, style.fillAlpha);
            this.livingCityGraphics.fillCircle(pos.x, pos.y, radius);
            this.livingCityGraphics.lineStyle(style.strokeWidth, style.strokeColor, style.strokeAlpha);
            this.livingCityGraphics.strokeCircle(pos.x, pos.y, radius);
            drewAny = true;
        }

        if (drewAny) {
            this.renderTexture.draw(this.livingCityGraphics, 0, 0);
        }
    }

    private drawEmergentRoads(scalar: number) {
        const emergentRoads = this.context.systems.getTerrainSystem?.()?.emergentRoads;
        if (!emergentRoads || typeof emergentRoads.forEachActiveRoadCell !== 'function') return;

        this.livingCityGraphics.clear();
        const cellSize = Math.max(1.5, ROAD_CELL_SIZE * scalar);
        const halfSize = cellSize * 0.5;
        let drewAny = false;

        emergentRoads.forEachActiveRoadCell((wx, wy, tier) => {
            const pos = this.worldToMini(wx, wy, scalar);
            if (!this.isInBounds(pos)) return;

            if (tier === RoadTier.PAVED_ROAD) {
                this.livingCityGraphics.fillStyle(0xe7e0d2, 0.88);
            } else if (tier === RoadTier.DIRT_ROAD) {
                this.livingCityGraphics.fillStyle(0xc29b63, 0.65);
            } else {
                this.livingCityGraphics.fillStyle(0xa89468, 0.35);
            }
            this.livingCityGraphics.fillRect(pos.x - halfSize, pos.y - halfSize, cellSize, cellSize);
            drewAny = true;
        });

        if (drewAny) {
            this.renderTexture.draw(this.livingCityGraphics, 0, 0);
        }
    }

    private drawRegionalSupplyRoutes(scalar: number) {
        const realm = this.context.systems.getEmergentDistrictSystem?.()?.getRealmOverview?.();
        const routes = realm?.regionalRoutes;
        if (!routes || routes.length === 0) return;

        this.livingCityGraphics.clear();
        let drewAny = false;

        for (let i = 0; i < routes.length; i++) {
            const route = routes[i];
            const fromPos = this.worldToMini(route.fromX, route.fromY, scalar);
            const toPos = this.worldToMini(route.toX, route.toY, scalar);
            if (!this.isInBounds(fromPos) && !this.isInBounds(toPos)) continue;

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

        if (drewAny) {
            this.renderTexture.draw(this.livingCityGraphics, 0, 0);
        }
    }

    private drawRealmSettlementHubs(scalar: number) {
        const realm = this.context.systems.getEmergentDistrictSystem?.()?.getRealmOverview?.();
        const settlements = realm?.settlements;
        if (!settlements || settlements.length === 0) return;

        this.livingCityGraphics.clear();
        let drewAny = false;

        for (let i = 0; i < settlements.length; i++) {
            const settlement = settlements[i];
            const pos = this.worldToMini(settlement.anchor.x, settlement.anchor.y, scalar);
            if (!this.isInBounds(pos)) continue;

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

        if (drewAny) {
            this.renderTexture.draw(this.livingCityGraphics, 0, 0);
        }
    }

    private getSettlementStatusColor(status: SettlementStatus): number {
        if (status === 'under_attack' || status === 'raided') return 0xef4444;
        if (status === 'isolated') return 0xf59e0b;
        return 0x38bdf8;
    }

    private drawActiveCaravans(scalar: number) {
        const logistics = this.context.systems.getLogisticsCartSystem?.();
        const carts = logistics?.getActiveCartSnapshots?.();
        if (!carts || carts.length === 0) return;

        const disruptedRoutes = logistics?.getDisruptedRouteIds?.();
        this.livingCityGraphics.clear();
        let drewAny = false;

        for (let i = 0; i < carts.length; i++) {
            const cart = carts[i];
            const pos = this.worldToMini(cart.x, cart.y, scalar);
            if (!this.isInBounds(pos)) continue;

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

        if (drewAny) {
            this.renderTexture.draw(this.livingCityGraphics, 0, 0);
        }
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

        const units = this.context.entities.getUnits().getChildren();
        for (const u of units) {
            const unit = u as any; // eslint-disable-line @typescript-eslint/no-explicit-any
            // Only friendly units reveal fog
            if (unit.getData('owner') !== 0) continue;
            // Animals don't reveal fog (usually)
            if (unit.unitType === UnitType.ANIMAL) continue;

            const pos = this.worldToMini(unit.x, unit.y, scalar);
            if (this.isInBounds(pos)) {
                // Approximate Minimap Vision radius
                const range = (UNIT_VISION[unit.unitType as UnitType] || 250) * scalar * 1.5;
                this.fogBrush.fillCircle(pos.x, pos.y, range);
            }
        }

        const buildings = this.context.entities.getBuildings().getChildren();
        for (const b of buildings) {
            const build = b as any; // eslint-disable-line @typescript-eslint/no-explicit-any
            if (build.getData('owner') !== 0) continue;

            const pos = this.worldToMini(build.x, build.y, scalar);
            if (this.isInBounds(pos)) {
                const def = build.getData('def');
                // Use territory or vision radius
                const range = (def.territoryRadius || def.visionRadius || 200) * scalar;
                this.fogBrush.fillCircle(pos.x, pos.y, range);
            }
        }

        // Erase using the brush
        this.fogRT.erase(this.fogBrush);
    }

    private drawViewport(scalar: number) {
        const cam = this.context.scene.cameras.main;
        const tl = cam.getWorldPoint(0, 0);
        const tr = cam.getWorldPoint(cam.width, 0);
        const bl = cam.getWorldPoint(0, cam.height);
        const br = cam.getWorldPoint(cam.width, cam.height);

        const cTl = toCartesian(tl.x, tl.y);
        const cTr = toCartesian(tr.x, tr.y);
        const cBl = toCartesian(bl.x, bl.y);
        const cBr = toCartesian(br.x, br.y);

        const mTl = this.worldToMini(cTl.x, cTl.y, scalar);
        const mTr = this.worldToMini(cTr.x, cTr.y, scalar);
        const mBl = this.worldToMini(cBl.x, cBl.y, scalar);
        const mBr = this.worldToMini(cBr.x, cBr.y, scalar);

        this.viewportGraphics.clear();
        this.viewportGraphics.lineStyle(2, 0xfacc15, 1.0);
        this.viewportGraphics.beginPath();
        this.viewportGraphics.moveTo(mTl.x, mTl.y);
        this.viewportGraphics.lineTo(mTr.x, mTr.y);
        this.viewportGraphics.lineTo(mBr.x, mBr.y);
        this.viewportGraphics.lineTo(mBl.x, mBl.y);
        this.viewportGraphics.closePath();
        this.viewportGraphics.strokePath();
        this.drawAttackPings(scalar);
        this.drawDistrictSiegePulses(scalar);
        this.drawRealmAlertPulses(scalar);
        this.drawTownBellPulse(scalar);
        this.drawMoveOrderPing(scalar);
    }

    private drawTownBellPulse(scalar: number) {
        const isTownBellActive = Boolean(this.context.scene.villagerSystem?.isTownBellActive?.(0));
        const style = resolveTownBellPulseStyle(isTownBellActive);
        if (!style.pulseAlert) return;

        let anchorX: number | null = null;
        let anchorY: number | null = null;

        const realm = this.context.systems.getEmergentDistrictSystem?.()?.getRealmOverview?.();
        const settlements = realm?.settlements;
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
                if (build?.getData?.('owner') !== 0) continue;
                const def = build.getData('def');
                if (def?.type === 'TownCenter' || def?.name === 'Town Center') {
                    anchorX = build.x;
                    anchorY = build.y;
                    break;
                }
            }
        }

        if (anchorX === null || anchorY === null) return;
        const pos = this.worldToMini(anchorX, anchorY, scalar);
        if (!this.isInBounds(pos)) return;

        const now = this.context.scene.time?.now ?? 0;
        const phase = (((now % style.periodMs) + style.periodMs) % style.periodMs) / style.periodMs;
        this.viewportGraphics.lineStyle(style.lineWidth, style.color, (1 - phase) * style.maxAlpha);
        this.viewportGraphics.strokeCircle(pos.x, pos.y, style.baseRadius + phase * style.expandRadius);
    }

    private drawMoveOrderPing(scalar: number) {
        const ping = this.activeMovePing;
        if (!ping) return;

        const style = resolveMoveOrderPingStyle(ping.queued);
        const now = this.context.scene.time?.now ?? 0;
        const elapsed = now - ping.startedAt;
        if (elapsed < 0 || elapsed >= style.durationMs) {
            this.activeMovePing = null;
            return;
        }

        const pos = this.worldToMini(ping.x, ping.y, scalar);
        if (!this.isInBounds(pos)) return;

        const progress = elapsed / style.durationMs;
        const alpha = (1 - progress * progress) * style.maxAlpha;
        const radius = style.startRadius + (style.endRadius - style.startRadius) * progress;

        this.viewportGraphics.lineStyle(style.lineWidth, style.color, alpha);
        this.viewportGraphics.strokeCircle(pos.x, pos.y, radius);
        this.viewportGraphics.fillStyle(style.innerColor, alpha * 0.85);
        this.viewportGraphics.fillCircle(pos.x, pos.y, 1.8);
    }

    private drawRealmAlertPulses(scalar: number) {
        const now = this.context.scene.time?.now ?? 0;

        const realm = this.context.systems.getEmergentDistrictSystem?.()?.getRealmOverview?.();
        const settlements = realm?.settlements;
        if (settlements && settlements.length > 0) {
            for (let i = 0; i < settlements.length; i++) {
                const settlement = settlements[i];
                const style = resolveSettlementPulseStyle(settlement.status);
                if (!style.pulseAlert) continue;

                const pos = this.worldToMini(settlement.anchor.x, settlement.anchor.y, scalar);
                if (!this.isInBounds(pos)) continue;

                const phase = (((now % style.periodMs) + style.periodMs) % style.periodMs) / style.periodMs;
                this.viewportGraphics.lineStyle(style.lineWidth, style.color, (1 - phase) * style.maxAlpha);
                this.viewportGraphics.strokeCircle(pos.x, pos.y, style.baseRadius + phase * style.expandRadius);
            }
        }

        const logistics = this.context.systems.getLogisticsCartSystem?.();
        const ambushSites = logistics?.getActiveAmbushSites?.();
        if (ambushSites && ambushSites.length > 0) {
            for (let i = 0; i < ambushSites.length; i++) {
                const site = ambushSites[i];
                if (site.owner !== 0) continue;
                const style = resolveAmbushPulseStyle(site.isRegional);
                const pos = this.worldToMini(site.x, site.y, scalar);
                if (!this.isInBounds(pos)) continue;

                const phase = (((now % style.periodMs) + style.periodMs) % style.periodMs) / style.periodMs;
                this.viewportGraphics.lineStyle(style.lineWidth, style.color, (1 - phase) * style.maxAlpha);
                this.viewportGraphics.strokeCircle(pos.x, pos.y, style.baseRadius + phase * style.expandRadius);
            }
        }
    }

    private drawDistrictSiegePulses(scalar: number) {
        const districts = this.context.systems.getEmergentDistrictSystem?.()?.getDistricts?.();
        if (!districts || districts.length === 0) return;

        const now = this.context.scene.time?.now ?? 0;
        const phase = (((now % 1400) + 1400) % 1400) / 1400;

        for (let i = 0; i < districts.length; i++) {
            const district = districts[i];
            const style = resolveDistrictMinimapStyle(district.archetype, district.status);
            if (!style.pulseAlert) continue;

            const pos = this.worldToMini(district.centroid.x, district.centroid.y, scalar);
            if (!this.isInBounds(pos)) continue;

            const baseRadius = Math.max(6, Math.min(28, district.radius * scalar));
            this.viewportGraphics.lineStyle(2, 0xef4444, (1 - phase) * 0.9);
            this.viewportGraphics.strokeCircle(pos.x, pos.y, baseRadius + phase * 8);
        }
    }

    /**
     * Attack alerts pulse on the live overlay (not the throttled content RT) so
     * the ping appears the same frame the alert fires.
     */
    private drawAttackPings(scalar: number) {
        const feedback = this.context.systems.getFeedbackSystem?.();
        if (!feedback?.getActiveAttackPings) return;
        const pings = feedback.getActiveAttackPings(this.context.scene.time.now);
        for (const ping of pings) {
            const pos = this.worldToMini(ping.x, ping.y, scalar);
            if (!this.isInBounds(pos)) continue;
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
        this.cachedMapWidth = snapshot.mapMode === MapMode.FIXED ? snapshot.mapWidth : 4096;
        this.cachedMapHeight = snapshot.mapMode === MapMode.FIXED ? snapshot.mapHeight : 4096;
        this.scaleX = this.mapSize / Math.max(1, this.cachedMapWidth);
        this.scaleY = this.mapSize / Math.max(1, this.cachedMapHeight);
        if (this.cachedMapMode === MapMode.INFINITE) {
            const cam = this.context.scene.cameras.main;
            const center = toCartesian(cam.worldView.centerX, cam.worldView.centerY);
            this.cachedInfiniteCenterX = center.x;
            this.cachedInfiniteCenterY = center.y;
        }
        return snapshot;
    }

    private worldToMini(x: number, y: number, scalar?: number) {
        if (this.cachedMapMode === MapMode.INFINITE) {
            const dx = x - this.cachedInfiniteCenterX;
            const dy = y - this.cachedInfiniteCenterY;
            const s = scalar !== undefined ? scalar : this.scaleX;
            return { x: dx * s + this.mapSize / 2, y: dy * s + this.mapSize / 2 };
        } else {
            return { x: x * this.scaleX, y: y * this.scaleY };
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
            this.documentContextMenu = (event: MouseEvent) => this.handleDocumentContextMenu(event);
            ownerDocument.addEventListener('contextmenu', this.documentContextMenu, true);
        }
    }

    private handleDocumentContextMenu(event: MouseEvent) {
        const game = this.pageToGamePoint(event.clientX, event.clientY);
        if (!game) return;
        if (!this.isPointerOnMinimap({ x: game.x, y: game.y } as Phaser.Input.Pointer)) return;
        event.preventDefault();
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
        const canvas = this.context.scene.game?.canvas;
        const scale = this.context.scene.scale;
        if (!canvas?.getBoundingClientRect || !scale) return null;
        const rect = canvas.getBoundingClientRect();
        if (!rect || !rect.width || !rect.height) return null;
        const displayWidth = scale.width || rect.width;
        const displayHeight = scale.height || rect.height;
        return {
            x: (pageX - rect.left) * (displayWidth / rect.width),
            y: (pageY - rect.top) * (displayHeight / rect.height),
        };
    }

    /** Public check: is this pointer on the minimap circle? */
    public isPointerOnMinimap(pointer: Phaser.Input.Pointer): boolean {
        const h = this.context.scene.scale.height;
        const centerX = this.padding + this.mapSize / 2;
        const centerY = h - this.mapSize / 2 - this.padding;
        const dx = pointer.x - centerX;
        const dy = pointer.y - centerY;
        const radius = this.mapSize / 2;
        return (dx * dx + dy * dy) <= radius * radius;
    }

    private screenToMinimap(screenX: number, screenY: number): { x: number; y: number } {
        return {
            x: screenX - this.padding,
            y: screenY - (this.context.scene.scale.height - this.mapSize - this.padding),
        };
    }

    private onPointerDown(pointer: Phaser.Input.Pointer) {
        if (!this.isPointerOnMinimap(pointer)) return;
        if (pointer.rightButtonDown()) {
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
        const units = selection.filter((unit) => unit.active !== false);
        if (units.length === 0) return;

        const unitSystem = this.context.systems.getUnitSystem?.();
        if (!unitSystem) return;

        const mini = this.screenToMinimap(gameX, gameY);
        const worldPos = this.getWorldFromMinimap(mini.x, mini.y);
        // `UnitSystem` reads only `x`/`y` from an order target; a plain point
        // keeps the real Phaser runtime out of this otherwise headless system.
        const target = { x: worldPos.x, y: worldPos.y } as Phaser.Math.Vector2;
        unitSystem.commandMove(units, target, queue);
        this.activeMovePing = {
            x: worldPos.x,
            y: worldPos.y,
            startedAt: this.context.scene.time?.now ?? 0,
            queued: queue,
        };
    }

    private onPointerMove(pointer: Phaser.Input.Pointer) {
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
        const iso = toIso(worldPos.x, worldPos.y);
        // Direct minimap drag stays instant; cancel any in-flight eased pan so
        // the scripted motion does not fight the drag.
        this.context.scene.inputManager?.cancelCameraMotion?.();
        this.context.scene.cameras.main.centerOn(iso.x, iso.y);
    }

    public destroy() {
        this.activeMovePing = null;
        this.context.scene.input.off('pointerdown', this.onPointerDown, this);
        this.context.scene.input.off('pointermove', this.onPointerMove, this);
        this.context.scene.input.off('pointerup', this.onPointerUp, this);
        const ownerDocument = this.context.scene.game?.canvas?.ownerDocument;
        if (this.documentContextMenu && ownerDocument?.removeEventListener) {
            ownerDocument.removeEventListener('contextmenu', this.documentContextMenu, true);
            this.documentContextMenu = null;
        }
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
