
import Phaser from 'phaser';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { BuildingType, BuildingDef, UnitState, UnitType } from '../../types';
import { BUILDINGS, EVENTS, TILE_SIZE, TERRAIN_CONFIG, SEASON_CONFIG, FARM_TERRAIN_YIELD } from '../../constants';
import { toIso, toIsoElev, toCartesian } from '../utils/iso';
import { formatBuildingPlacementFeedback } from './buildingPlacementSnap';
import {
    computeWallLinePoints,
    evaluateWallLinePlan,
    formatWallDragFeedback,
    type WallLinePlan,
    type WallLinePoint,
} from '../runtime/WallLineDragModel';
import { getResourceShortfall } from './resourceShortfall';
import { drainTrainQueueRefund, type TrainJob } from './TrainingQueue';
import { computeRepairTick, getRepairShortfall, REPAIR_DURATION_MS, REPAIR_STALL_FEEDBACK_INTERVAL_MS } from '../buildingRepair';
import {
    evaluateReconstructionPace,
    formatReconstructionCue,
    hasActiveCraftedGoodsChain,
    type ReconstructionPace,
} from '../runtime/CivicReconstructionModel';
import { sampleAdjacentRoadTier } from '../runtime/SelectedBuildingContextModel';
import { syncHealthBar } from '../healthBar';
import { NO_TERRAIN, isTerrainValid } from '../utils/terrain';

export const BUILD_PLACEMENT_GRID_SIZE = TILE_SIZE / 2;
export const PLAYER_HOUSE_CONSTRUCTION_MS = 5000;
const DEMOLITION_COMPLETED_REFUND_RATE = 0.75;
const SCENE_SHUTDOWN_EVENT = Phaser.Scenes?.Events?.SHUTDOWN ?? 'shutdown';

interface SpatialHashQueryLike<T> {
    query: (x: number, y: number, radius: number) => T[];
    queryInto?: (x: number, y: number, radius: number, out: T[]) => T[];
}


export class BuildingManager {
    private _context?: GameContext<MainScene>;
    private get context(): GameContext<MainScene> {
        if (!this._context) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const legacyScene = (this as any).scene;
            this._context = normalizeGameContext(legacyScene ?? {});
        }
        return this._context;
    }
    private set context(ctx: GameContext<MainScene>) {
        this._context = ctx;
    }
    public previewBuilding: Phaser.GameObjects.Container | null = null;
    public previewBuildingType: BuildingType | null = null;
    public isDemolishMode: boolean = false;
    private treeHighlightGraphics: Phaser.GameObjects.Graphics;
    private territoryGraphics: Phaser.GameObjects.Graphics;
    private isTerritoryDirty: boolean = true;
    private activeSelectionBeam: Phaser.GameObjects.Graphics | null = null;
    private previewText: Phaser.GameObjects.Text | null = null;
    private wallDragGraphics: Phaser.GameObjects.Graphics | null = null;
    private wallDragActive: boolean = false;
    private wallDragStart: WallLinePoint | null = null;
    private wallDragPlan: WallLinePlan | null = null;
    private demolitionsInProgress = new WeakSet<Phaser.GameObjects.GameObject>();
    private lastPreviewKey: string | null = null;
    private lastHighlightKey: string | null = null;
    private lastPreviewFeedbackText: string | null = null;
    private lastPreviewFeedbackColor: string | null = null;
    private demolishHoverVisual: Phaser.GameObjects.Container | null = null;
    private destroyed: boolean = false;
    private queryScratch: Phaser.GameObjects.GameObject[] = [];
    private readonly handleShutdown = (): void => {
        this.destroy();
    };

    constructor(ctx: GameContext<MainScene> | MainScene) {
        this.context = normalizeGameContext(ctx);
        this.treeHighlightGraphics = this.context.scene.add.graphics().setDepth(-4500);
        this.territoryGraphics = this.context.scene.add.graphics().setDepth(-5000);
        this.context.scene.worldLayer.add(this.treeHighlightGraphics);
        this.context.scene.worldLayer.add(this.territoryGraphics);

        this.context.events?.once?.(SCENE_SHUTDOWN_EVENT, this.handleShutdown, this);
        this.context.scene.game.events.on('request-build', this.enterBuildMode, this);
        this.context.scene.game.events.on(EVENTS.TOGGLE_DEMOLISH, this.toggleDemolishMode, this);
        this.context.scene.game.events.on(EVENTS.REGROW_FOREST, this.handleRegrowForest, this);
        this.context.scene.game.events.on(EVENTS.DEMOLISH_SELECTED, this.handleDemolishSelected, this);
        this.context.scene.game.events.on(EVENTS.BUILDING_SELECTED, this.handleBuildingSelection, this);
        this.context.scene.game.events.on(EVENTS.REQUEST_REPAIR, this.handleRequestRepair, this);
    }

    public destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;

        this.context.events?.off?.(SCENE_SHUTDOWN_EVENT, this.handleShutdown, this);

        const gameEvents = this.context.scene?.game?.events;
        if (gameEvents?.off) {
            gameEvents.off('request-build', this.enterBuildMode, this);
            gameEvents.off(EVENTS.TOGGLE_DEMOLISH, this.toggleDemolishMode, this);
            gameEvents.off(EVENTS.REGROW_FOREST, this.handleRegrowForest, this);
            gameEvents.off(EVENTS.DEMOLISH_SELECTED, this.handleDemolishSelected, this);
            gameEvents.off(EVENTS.BUILDING_SELECTED, this.handleBuildingSelection, this);
            gameEvents.off(EVENTS.REQUEST_REPAIR, this.handleRequestRepair, this);
        }

        this.clearDemolishHoverHighlight();
        this.wallDragActive = false;
        this.wallDragStart = null;
        this.wallDragPlan = null;
        this.isDemolishMode = false;
        this.previewBuildingType = null;
        this.lastPreviewKey = null;
        this.lastHighlightKey = null;
        this.lastPreviewFeedbackText = null;
        this.lastPreviewFeedbackColor = null;

        this.previewBuilding?.destroy?.();
        this.previewBuilding = null;
        this.previewText?.destroy?.();
        this.previewText = null;
        this.wallDragGraphics?.destroy?.();
        this.wallDragGraphics = null;
        this.activeSelectionBeam?.destroy?.();
        this.activeSelectionBeam = null;
        this.treeHighlightGraphics?.destroy?.();
        this.territoryGraphics?.destroy?.();

        if (this.queryScratch) this.queryScratch.length = 0;
    }

    private querySpatialHash(
        hash: SpatialHashQueryLike<Phaser.GameObjects.GameObject> | null | undefined,
        x: number,
        y: number,
        radius: number,
        fallback: () => Phaser.GameObjects.GameObject[],
    ): { items: Phaser.GameObjects.GameObject[]; usedScratch: boolean } {
        if (hash && typeof hash.queryInto === 'function') {
            const scratch = this.queryScratch ?? (this.queryScratch = []);
            scratch.length = 0;
            hash.queryInto(x, y, radius, scratch);
            return { items: scratch, usedScratch: true };
        }
        if (hash && typeof hash.query === 'function') {
            return { items: hash.query(x, y, radius), usedScratch: false };
        }
        return { items: fallback(), usedScratch: false };
    }

    public update() {
        if (this.destroyed) return;
        const buildings = this.context.entities.getBuildings().getChildren();
        let gameTime: number | undefined;
        let craftedGoodsActive: boolean | undefined;

        for (let i = 0; i < buildings.length; i++) {
            const building = buildings[i];
            if (building.getData('constructionComplete') === false) {
                if (gameTime === undefined) {
                    gameTime = this.context.state.getSnapshot().gameTime;
                }
                this.updateSinglePlayerHouseConstruction(building, gameTime);
            }
            if (building.active !== false && building.getData('repairing')) {
                if (gameTime === undefined) {
                    gameTime = this.context.state.getSnapshot().gameTime;
                }
                if (craftedGoodsActive === undefined) {
                    craftedGoodsActive = hasActiveCraftedGoodsChain(
                        this.context.systems.getLogisticsCartSystem?.()?.getProductionChains?.(0),
                    );
                }
                this.updateSingleBuildingRepair(building, gameTime, craftedGoodsActive);
            }
        }

        if (this.isTerritoryDirty) {
            this.drawTerritory();
            this.isTerritoryDirty = false;
        }
    }

    /**
     * Player-placed Houses are the first bounded construction slice. EntityFactory
     * still owns generic building creation, so suppress its immediate gameplay
     * payoff here until authoritative game time reaches the completion boundary.
     */
    public beginPlayerHouseConstruction(
        building: Phaser.GameObjects.GameObject,
        remainingMs: number = PLAYER_HOUSE_CONSTRUCTION_MS,
    ): void {
        const def = building.getData('def') as BuildingDef | undefined;
        if (!def || def.type !== BuildingType.HOUSE || building.getData('owner') !== 0) return;

        const duration = Number.isFinite(remainingMs) ? Math.max(0, remainingMs) : PLAYER_HOUSE_CONSTRUCTION_MS;
        const snap = this.context.state.getSnapshot();
        building.setData('constructionComplete', false);
        building.setData('constructionStartedAt', snap.gameTime);
        building.setData('constructionCompletesAt', snap.gameTime + duration);

        // spawnBuilding applies finished-building bonuses. An under-construction
        // House must not affect authoritative economy/population until completion.
        if (def.populationBonus) this.context.state.setMaxPopulation(snap.maxPopulation - def.populationBonus);
        if (def.happinessBonus) this.context.state.setHappiness(snap.happiness - def.happinessBonus);

        const visual = (building as any).visual as Phaser.GameObjects.Container | undefined; // eslint-disable-line @typescript-eslint/no-explicit-any
        visual?.setAlpha(0.55);

        if (duration === 0) this.completePlayerHouseConstruction(building);
    }

    private updatePlayerHouseConstruction(): void {
        const buildings = this.context.entities.getBuildings().getChildren();
        let gameTime: number | undefined;
        for (let i = 0; i < buildings.length; i++) {
            const building = buildings[i];
            if (building.getData('constructionComplete') !== false) continue;
            if (gameTime === undefined) {
                gameTime = this.context.state.getSnapshot().gameTime;
            }
            this.updateSinglePlayerHouseConstruction(building, gameTime);
        }
    }

    private updateSinglePlayerHouseConstruction(building: Phaser.GameObjects.GameObject, gameTime: number): void {
        const def = building.getData('def') as BuildingDef | undefined;
        if (!def || def.type !== BuildingType.HOUSE || building.getData('owner') !== 0) return;

        const completesAt = building.getData('constructionCompletesAt');
        // Cycle 5 — progress bar: show fill fraction from remaining time.
        const visual = (building as any).visual as Phaser.GameObjects.Container | undefined; // eslint-disable-line @typescript-eslint/no-explicit-any
        const prog = visual?.getData('constructionProgress') as Phaser.GameObjects.Container | undefined;
        if (prog && !prog.visible) prog.setVisible(true);
        if (prog && typeof completesAt === 'number' && Number.isFinite(completesAt)) {
            // Legacy saves lack constructionStartedAt; skip fill (leave bar hidden) instead of a frozen fraction.
            const startedAt = building.getData('constructionStartedAt') as number | undefined;
            if (typeof startedAt !== 'number') {
                prog.setVisible(false);
            } else {
                const total = Math.max(1, completesAt - startedAt);
                const done = Math.max(0, Math.min(1, 1 - (completesAt - gameTime) / total));
                const fill = prog.getByName('progFill') as Phaser.GameObjects.Rectangle | undefined;
                if (fill) fill.scaleX = done;
            }
        }
        if (typeof completesAt === 'number' && Number.isFinite(completesAt) && gameTime >= completesAt) {
            this.completePlayerHouseConstruction(building, gameTime);
        }
    }

    private completePlayerHouseConstruction(building: Phaser.GameObjects.GameObject, knownGameTime?: number): void {
        if (building.getData('constructionComplete') !== false) return;
        const def = building.getData('def') as BuildingDef | undefined;
        if (!def || def.type !== BuildingType.HOUSE || building.getData('owner') !== 0) return;

        const snap = this.context.state.getSnapshot();
        building.setData('constructionComplete', true);
        building.setData('constructionCompletesAt', knownGameTime ?? snap.gameTime);
        if (def.populationBonus) this.context.state.setMaxPopulation(snap.maxPopulation + def.populationBonus);
        if (def.happinessBonus) this.context.state.setHappiness(snap.happiness + def.happinessBonus);

        const visual = (building as any).visual as Phaser.GameObjects.Container | undefined; // eslint-disable-line @typescript-eslint/no-explicit-any
        visual?.setAlpha(1);
        const prog = visual?.getData('constructionProgress') as Phaser.GameObjects.Container | undefined;
        if (prog) prog.setVisible(false);

        const pos = building as Phaser.GameObjects.Rectangle;
        this.context.systems.getFeedbackSystem().notifyBuildingComplete(def.name, pos.x, pos.y);
        this.context.systems.getEconomySystem().updateStats();
        this.context.systems.getFeedbackSystem().showFloatingText(pos.x, pos.y, `${def.name} complete`, '#86efac');
        this.context.systems.getProceduralSound().playPlacement(pos.x, pos.y);
    }

    public markTerritoryDirty() {
        this.isTerritoryDirty = true;
    }
    public isWallDragActive(): boolean {
        return this.wallDragActive;
    }

    public cancelWallDrag(): void {
        this.wallDragActive = false;
        this.wallDragStart = null;
        this.wallDragPlan = null;
        if (this.wallDragGraphics) {
            this.wallDragGraphics.clear();
            this.wallDragGraphics.setVisible(false);
        }
    }

    public cancelBuildMode() {
        this.cancelWallDrag();
        this.previewBuildingType = null;
        this.lastPreviewKey = null;
        this.lastHighlightKey = null;
        this.lastPreviewFeedbackText = null;
        this.lastPreviewFeedbackColor = null;
        if (this.previewBuilding) {
            this.previewBuilding.destroy();
            this.previewBuilding = null;
        }
        if (this.previewText) {
            this.previewText.destroy();
            this.previewText = null;
        }
        if (this.treeHighlightGraphics) {
            this.treeHighlightGraphics.clear();
        }
    }

    public enterBuildMode(buildingType: BuildingType) {
        const def = BUILDINGS[buildingType];
        if (!def) return;

        // Ensure clean slate before starting new build
        this.cancelBuildMode();

        if (this.isDemolishMode) {
            this.toggleDemolishMode(false);
            this.context.scene.game.events.emit(EVENTS.TOGGLE_DEMOLISH, false);
        }
        this.previewBuildingType = buildingType;
        this.previewBuilding = this.context.scene.add.container(0, 0);
        const gfx = this.context.scene.add.graphics();
        this.context.systems.getEntityFactory().drawIsoBuilding(gfx, def, 0xffffff, 0.5);
        this.previewBuilding.add(gfx);
        this.previewBuilding.setDepth(Number.MAX_VALUE);
        this.previewBuilding.setVisible(false);
    }

    public toggleDemolishMode(isActive: boolean) {
        this.isDemolishMode = isActive;
        if (this.isDemolishMode) {
            this.context.systems.getInputManager().clearSelection();
            this.cancelBuildMode();
            this.context.scene.input.setDefaultCursor('crosshair');
        } else {
            this.context.scene.input.setDefaultCursor('default');
            this.clearDemolishHoverHighlight();
        }
    }

    public updatePreview(worldX: number, worldY: number) {
        if (!this.previewBuildingType || !this.previewBuilding) return;

        this.previewBuilding.setVisible(true);

        const cart = toCartesian(worldX, worldY);
        const gx = Math.floor(cart.x / BUILD_PLACEMENT_GRID_SIZE) * BUILD_PLACEMENT_GRID_SIZE;
        const gy = Math.floor(cart.y / BUILD_PLACEMENT_GRID_SIZE) * BUILD_PLACEMENT_GRID_SIZE;
        const def = BUILDINGS[this.previewBuildingType];
        const cx = gx + def.width / 2;
        const cy = gy + def.height / 2;

        const iso = toIsoElev(cx, cy, this.context.systems.getTerrainSystem().getHeightAt(cx, cy));
        this.previewBuilding.setPosition(iso.x, iso.y);
        this.previewBuilding.setDepth(Number.MAX_VALUE - 100);

        const validity = this.getBuildValidity(cx, cy, this.previewBuildingType);
        const slopeInfo = this.context.systems.getTerrainSystem().getSlopeAt(cx, cy);
        const color = !validity.valid ? 0xff3b30 : (slopeInfo.slope > 0.1 ? 0xffaa00 : 0x39d353);

        const previewKey = `${this.previewBuildingType}:${color}`;
        if (this.lastPreviewKey !== previewKey) {
            this.lastPreviewKey = previewKey;
            const graphics = this.previewBuilding.getAt(0) as Phaser.GameObjects.Graphics;
            graphics.clear();

            if (def.effectRadius) {
                const radius = def.effectRadius;
                const wallHeight = 150; // Shorter height
                const segments = 48; // More segments = smoother wall

                // Draw vertical wall segments around the cylinder
                for (let i = 0; i < segments; i++) {
                    const angle1 = (i / segments) * Math.PI * 2;
                    const angle2 = ((i + 1) / segments) * Math.PI * 2;

                    // Bottom points (on the ellipse)
                    const x1 = Math.cos(angle1) * radius;
                    const y1 = Math.sin(angle1) * radius * 0.5;
                    const x2 = Math.cos(angle2) * radius;
                    const y2 = Math.sin(angle2) * radius * 0.5;

                    // Draw gradient wall segment (multiple layers for fade effect)
                    const fadeSteps = 5;
                    for (let s = 0; s < fadeSteps; s++) {
                        const stepProgress = s / fadeSteps;
                        const nextProgress = (s + 1) / fadeSteps;
                        const stepAlpha = 0.2 * (1 - stepProgress);

                        const stepY1 = y1 - wallHeight * stepProgress;
                        const stepY2 = y2 - wallHeight * stepProgress;
                        const nextY1 = y1 - wallHeight * nextProgress;
                        const nextY2 = y2 - wallHeight * nextProgress;

                        graphics.fillStyle(0xffd700, stepAlpha);
                        graphics.beginPath();
                        graphics.moveTo(x1, stepY1);
                        graphics.lineTo(x2, stepY2);
                        graphics.lineTo(x2, nextY2);
                        graphics.lineTo(x1, nextY1);
                        graphics.closePath();
                        graphics.fillPath();
                    }
                }

                // Draw glowing ring at the base
                graphics.lineStyle(3, 0xffd700, 0.8);
                graphics.strokeEllipse(0, 0, radius * 2.02, radius * 1.01);
                graphics.lineStyle(2, 0xffffcc, 1.0);
                graphics.strokeEllipse(0, 0, radius * 2, radius);
            }

            this.context.systems.getEntityFactory().drawIsoBuilding(graphics, def, color, 0.5);
        }

        const highlightKey = `${this.previewBuildingType}:${cx}:${cy}`;
        if (this.lastHighlightKey !== highlightKey) {
            this.lastHighlightKey = highlightKey;
            if (!this.treeHighlightGraphics) {
                this.treeHighlightGraphics = this.context.scene.add.graphics().setDepth(-4500);
                this.context.scene.worldLayer.add(this.treeHighlightGraphics);
            }
            this.treeHighlightGraphics.clear();
            this.updateHighlights(cx, cy, def);
        }

        const farmYield = this.previewBuildingType === BuildingType.FARM && validity.valid
            ? FARM_TERRAIN_YIELD[this.context.systems.getTerrainSystem().getBiomeLabel(cx, cy)] ?? 1.0
            : undefined;
        if (!this.previewText) {
            this.previewText = this.context.scene.add.text(0, 0, '', {
                fontSize: '15px',
                color: '#ffffff',
                fontStyle: 'bold',
                backgroundColor: '#111827dd',
                padding: { x: 8, y: 5 },
                stroke: '#000000',
                strokeThickness: 2,
            }).setOrigin(0.5);
            this.previewBuilding.add(this.previewText);
            this.lastPreviewFeedbackText = null;
            this.lastPreviewFeedbackColor = null;
        }
        const feedbackText = formatBuildingPlacementFeedback({
            valid: validity.valid,
            reason: validity.reason,
            farmYield,
        });
        const feedbackColor = validity.valid ? '#d1fae5' : '#fecaca';
        if (this.lastPreviewFeedbackText !== feedbackText) {
            this.lastPreviewFeedbackText = feedbackText;
            this.previewText.setText(feedbackText);
        }
        if (this.lastPreviewFeedbackColor !== feedbackColor) {
            this.lastPreviewFeedbackColor = feedbackColor;
            this.previewText.setColor(feedbackColor);
        }
        this.previewText.setPosition(0, -Math.max(42, def.height * 0.75));
        if (!this.previewText.visible) {
            this.previewText.setVisible(true);
        }
    }

    private updateHighlights(cx: number, cy: number, def: BuildingDef) {
        if (this.previewBuildingType === BuildingType.LUMBER_CAMP) {
            const range = def.effectRadius || 200;
            const rangeSq = range * range;
            const treeHash = this.context.entities.getTreeSpatialHash?.();
            const candidates = treeHash?.query
                ? treeHash.query(cx, cy, range)
                : this.context.entities.getTrees().getChildren();
            const terrainSystem = this.context.systems.getTerrainSystem();
            for (let i = 0; i < candidates.length; i++) {
                const tree = candidates[i] as Phaser.GameObjects.Image;
                const tx = tree.x;
                const ty = tree.y;
                const dx = tx - cx;
                const dy = ty - cy;
                if (dx * dx + dy * dy <= rangeSq) {
                    const isoT = toIsoElev(tx, ty, terrainSystem.getHeightAt(tx, ty));

                    // Draw glowing effect on tree
                    const glowRadius = 20;
                    const glowHeight = 60;

                    // Outer glow ring
                    this.treeHighlightGraphics.fillStyle(0x4ade80, 0.15);
                    this.treeHighlightGraphics.fillEllipse(isoT.x, isoT.y, glowRadius * 2.5, glowRadius * 1.25);

                    // Inner glow ring
                    this.treeHighlightGraphics.fillStyle(0x4ade80, 0.25);
                    this.treeHighlightGraphics.fillEllipse(isoT.x, isoT.y, glowRadius * 1.5, glowRadius * 0.75);

                    // Light pillar going up (fading)
                    const pillarSteps = 4;
                    for (let s = 0; s < pillarSteps; s++) {
                        const progress = s / pillarSteps;
                        const alpha = 0.2 * (1 - progress);
                        const y = isoT.y - glowHeight * progress;
                        const width = glowRadius * (1 - progress * 0.5);

                        this.treeHighlightGraphics.fillStyle(0x4ade80, alpha);
                        this.treeHighlightGraphics.fillEllipse(isoT.x, y, width * 2, width);
                    }

                    // Bright center ring
                    this.treeHighlightGraphics.lineStyle(2, 0x86efac, 0.9);
                    this.treeHighlightGraphics.strokeEllipse(isoT.x, isoT.y, glowRadius * 1.2, glowRadius * 0.6);
                }
            }
        }
    }

    public tryBuild(worldX: number, worldY: number) {
        if (!this.previewBuildingType) return;

        const cart = toCartesian(worldX, worldY);
        const gx = Math.floor(cart.x / BUILD_PLACEMENT_GRID_SIZE) * BUILD_PLACEMENT_GRID_SIZE;
        const gy = Math.floor(cart.y / BUILD_PLACEMENT_GRID_SIZE) * BUILD_PLACEMENT_GRID_SIZE;
        const def = BUILDINGS[this.previewBuildingType];
        const cx = gx + def.width / 2;
        const cy = gy + def.height / 2;

        const validity = this.getBuildValidity(cx, cy, this.previewBuildingType);

        if (validity.valid) {
            // Juice: Screen shake (subtle) - only if near camera center
            const cam = this.context.scene.cameras.main;
            const iso = toIso(cx, cy);
            const dx = iso.x - cam.scrollX - cam.width / 2;
            const dy = iso.y - cam.scrollY - cam.height / 2;
            if (Math.sqrt(dx * dx + dy * dy) < 500) {
                cam.shake(80, 0.003);
            }
            // Juice: Dust particles poof
            this.emitDustParticles(iso.x, iso.y, def.width);
            this.context.systems.getProceduralSound().playConstruction(cx, cy);

            this.context.state.spendResources({ wood: def.cost.wood, food: def.cost.food, gold: def.cost.gold });
            // Actually spawn the building sprite into the world
            const building = this.context.systems.getEntityFactory().spawnBuilding(this.previewBuildingType, cx, cy, 0);
            const isPlayerHouse = this.previewBuildingType === BuildingType.HOUSE;
            if (isPlayerHouse) {
                this.beginPlayerHouseConstruction(building);
            }

            this.markTerritoryDirty();
            if (!isPlayerHouse) {
                this.context.systems.getFeedbackSystem().notifyBuildingComplete(def.name, cx, cy);
                this.context.systems.getFeedbackSystem().showFloatingText(cx, cy, `${def.name} ready`, '#86efac');
                this.context.systems.getProceduralSound().playPlacement(cx, cy);
            }
            this.context.systems.getEconomySystem().updateStats();
        } else {
            this.context.systems.getFeedbackSystem().showFloatingText(cx, cy, validity.reason || "Unable to build", "#ff0000");
        }
    }

    protected resolveWallDragCenter(worldX: number, worldY: number): WallLinePoint {
        const def = BUILDINGS[BuildingType.WALL];
        const cart = toCartesian(worldX, worldY);
        const gx = Math.floor(cart.x / BUILD_PLACEMENT_GRID_SIZE) * BUILD_PLACEMENT_GRID_SIZE;
        const gy = Math.floor(cart.y / BUILD_PLACEMENT_GRID_SIZE) * BUILD_PLACEMENT_GRID_SIZE;
        return { x: gx + def.width / 2, y: gy + def.height / 2 };
    }

    private ensureWallDragGraphics(): Phaser.GameObjects.Graphics | null {
        if (!this.wallDragGraphics) {
            if (typeof this.context.scene?.add?.graphics !== 'function') return null;
            this.wallDragGraphics = this.context.scene.add.graphics().setDepth(Number.MAX_VALUE - 120);
            this.context.scene.worldLayer?.add?.(this.wallDragGraphics);
        }
        this.wallDragGraphics.setVisible(true);
        return this.wallDragGraphics;
    }

    private renderWallDragPreview(plan: WallLinePlan): void {
        const def = BUILDINGS[BuildingType.WALL];
        const gfx = this.ensureWallDragGraphics();
        if (gfx) {
            gfx.clear();
            const hw = def.width / 2;
            const hh = def.height / 2;
            const terrain = this.context.systems.getTerrainSystem?.();

            for (let i = 0; i < plan.segments.length; i++) {
                const seg = plan.segments[i];
                const h = terrain?.getHeightAt ? terrain.getHeightAt(seg.x, seg.y) : 0;
                const fillColor =
                    seg.status === 'buildable'
                        ? 0x39d353
                        : seg.status === 'unaffordable'
                            ? 0xf59e0b
                            : 0xff3b30;
                const strokeColor =
                    seg.status === 'buildable'
                        ? 0xd1fae5
                        : seg.status === 'unaffordable'
                            ? 0xfef3c7
                            : 0xfecaca;

                const top = toIsoElev(seg.x - hw, seg.y - hh, h);
                const right = toIsoElev(seg.x + hw, seg.y - hh, h);
                const bottom = toIsoElev(seg.x + hw, seg.y + hh, h);
                const left = toIsoElev(seg.x - hw, seg.y + hh, h);

                gfx.fillStyle(fillColor, seg.status === 'buildable' ? 0.55 : 0.42);
                gfx.lineStyle(1.5, strokeColor, 0.9);
                gfx.beginPath();
                gfx.moveTo(top.x, top.y);
                gfx.lineTo(right.x, right.y);
                gfx.lineTo(bottom.x, bottom.y);
                gfx.lineTo(left.x, left.y);
                gfx.closePath();
                gfx.fillPath();
                gfx.strokePath();
            }
        }

        const last = plan.segments[plan.segments.length - 1];
        if (!last || !this.previewBuilding) return;
        const terrain = this.context.systems.getTerrainSystem?.();
        const endIso = toIsoElev(last.x, last.y, terrain?.getHeightAt ? terrain.getHeightAt(last.x, last.y) : 0);
        this.previewBuilding.setPosition(endIso.x, endIso.y);
        this.previewBuilding.setVisible(true);

        if (this.previewText) {
            this.previewText.setText(formatWallDragFeedback(plan));
            this.previewText.setColor(plan.buildableCount > 0 ? '#d1fae5' : '#fecaca');
            this.previewText.setPosition(0, -42);
            this.previewText.setVisible(true);
        }
    }

    public beginWallDrag(worldX: number, worldY: number): boolean {
        if (this.previewBuildingType !== BuildingType.WALL) return false;
        this.wallDragStart = this.resolveWallDragCenter(worldX, worldY);
        this.wallDragActive = true;
        this.updateWallDrag(worldX, worldY);
        return true;
    }

    public updateWallDrag(worldX: number, worldY: number): WallLinePlan | null {
        if (!this.wallDragActive || !this.wallDragStart || this.previewBuildingType !== BuildingType.WALL) {
            return null;
        }

        const def = BUILDINGS[BuildingType.WALL];
        const end = this.resolveWallDragCenter(worldX, worldY);
        const points = computeWallLinePoints(
            this.wallDragStart.x,
            this.wallDragStart.y,
            end.x,
            end.y,
            def.width,
        );
        const resources = this.context.state.getSnapshot().resources;
        const plan = evaluateWallLinePlan(
            points,
            def.cost,
            resources,
            (x, y) => this.canPlace(BuildingType.WALL, x, y, 0, { checkResources: false, requireTerritory: true }),
        );
        this.wallDragPlan = plan;
        this.renderWallDragPreview(plan);
        return plan;
    }

    public commitWallDrag(worldX: number, worldY: number): number {
        if (!this.wallDragActive || !this.wallDragStart || this.previewBuildingType !== BuildingType.WALL) {
            return 0;
        }

        const plan = this.updateWallDrag(worldX, worldY) ?? this.wallDragPlan;
        this.cancelWallDrag();
        if (!plan || plan.segments.length === 0) return 0;

        // Single-click fallback preserves exact single-wall placement behavior
        if (plan.totalSegments <= 1) {
            this.tryBuild(worldX, worldY);
            return plan.buildableCount;
        }

        if (plan.buildableCount <= 0) {
            const first = plan.segments[0];
            this.context.systems.getFeedbackSystem().showFloatingText(
                first.x,
                first.y,
                plan.firstErrorReason || 'Unable to build',
                '#ff0000',
            );
            return 0;
        }

        const def = BUILDINGS[BuildingType.WALL];
        const placed: WallLinePoint[] = [];
        for (let i = 0; i < plan.segments.length; i++) {
            const seg = plan.segments[i];
            if (seg.status !== 'buildable') continue;
            // Re-verify live validity before spending so mid-drag movement cannot overlap
            const liveCheck = this.canPlace(BuildingType.WALL, seg.x, seg.y, 0, {
                checkResources: true,
                requireTerritory: true,
            });
            if (!liveCheck.valid) continue;

            this.context.state.spendResources({
                wood: def.cost.wood,
                food: def.cost.food,
                gold: def.cost.gold,
            });
            this.context.systems.getEntityFactory().spawnBuilding(BuildingType.WALL, seg.x, seg.y, 0);
            placed.push({ x: seg.x, y: seg.y });
        }

        if (placed.length === 0) {
            const first = plan.segments[0];
            this.context.systems.getFeedbackSystem().showFloatingText(
                first.x,
                first.y,
                plan.firstErrorReason || 'Unable to build',
                '#ff0000',
            );
            return 0;
        }

        const mid = placed[Math.floor(placed.length / 2)];
        const midIso = toIso(mid.x, mid.y);
        const cam = this.context.scene.cameras?.main;
        if (cam) {
            const dx = midIso.x - cam.scrollX - cam.width / 2;
            const dy = midIso.y - cam.scrollY - cam.height / 2;
            if (Math.sqrt(dx * dx + dy * dy) < 500) {
                cam.shake(80, 0.003);
            }
        }

        // Bounded dust puffs along the built wall perimeter (at most 6 bursts)
        const puffStride = Math.max(1, Math.ceil(placed.length / 6));
        for (let i = 0; i < placed.length; i += puffStride) {
            const iso = toIso(placed[i].x, placed[i].y);
            this.emitDustParticles(iso.x, iso.y, def.width);
        }

        this.context.systems.getProceduralSound().playConstruction(mid.x, mid.y);
        this.context.systems.getProceduralSound().playPlacement(mid.x, mid.y);
        this.markTerritoryDirty();
        const label = placed.length === 1 ? `${def.name} ready` : `${placed.length} Walls built`;
        this.context.systems.getFeedbackSystem().notifyBuildingComplete(
            placed.length === 1 ? def.name : `${placed.length} Walls`,
            mid.x,
            mid.y,
        );
        this.context.systems.getFeedbackSystem().showFloatingText(mid.x, mid.y, label, '#86efac');
        this.context.systems.getEconomySystem().updateStats();
        return placed.length;
    }


    public canPlace(
        type: BuildingType,
        x: number,
        y: number,
        owner: number,
        opts?: { checkResources?: boolean; requireTerritory?: boolean },
    ): { valid: boolean; reason?: string } {
        const def = BUILDINGS[type];
        if (!def) return { valid: false, reason: "Unknown building type" };

        const checkResources = opts?.checkResources !== undefined ? opts.checkResources : (owner === 0);
        const requireTerritory = opts?.requireTerritory !== undefined ? opts.requireTerritory : (owner === 0);

        if (checkResources) {
            const shortfall = getResourceShortfall(def.cost, this.context.state.getSnapshot().resources);
            if (shortfall) {
                return { valid: false, reason: shortfall.message };
            }
        }

        if (requireTerritory) {
            let inTerritory = false;
            const buildingsGroup = this.context.entities.getBuildings();
            const buildings = buildingsGroup?.getChildren ? buildingsGroup.getChildren() : [];
            for (let i = 0; i < buildings.length; i++) {
                const b = buildings[i];
                if (b.active === false || b.getData('owner') !== owner) continue;
                const bDef = b.getData('def') as BuildingDef;
                if (bDef && bDef.territoryRadius) {
                    const img = b as Phaser.GameObjects.Image;
                    const dx = x - img.x;
                    const dy = y - img.y;
                    if (dx * dx + dy * dy <= bDef.territoryRadius * bDef.territoryRadius) {
                        inTerritory = true;
                        break;
                    }
                }
            }
            const hasBuildings = buildingsGroup?.getLength ? buildingsGroup.getLength() > 0 : buildings.length > 0;
            if (!inTerritory && hasBuildings) return { valid: false, reason: "Outside Territory" };
        }

        const hw = def.width * 0.5;
        const hh = def.height * 0.5;
        const bLeft = x - hw;
        const bRight = x + hw;
        const bTop = y - hh;
        const bBottom = y + hh;
        const queryRadius = Math.max(def.width, def.height) + 64;
        let overlaps = false;

        // Buildings overlap check (S17: spatial hash with zero-alloc queryInto when available)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const buildingsHash = (this.context.scene as any)?.buildingsSpatialHash as SpatialHashQueryLike<Phaser.GameObjects.GameObject> | undefined;
        const buildingQuery = this.querySpatialHash(
            buildingsHash,
            x,
            y,
            queryRadius,
            () => (this.context.entities.getBuildings()?.getChildren ? this.context.entities.getBuildings().getChildren() : []),
        );
        try {
            const items = buildingQuery.items;
            for (let i = 0; i < items.length; i++) {
                const b = items[i];
                if (!b || !b.scene || b.active === false) continue;
                const ob = (b as Phaser.GameObjects.Image).getBounds();
                if (bLeft < ob.x + ob.width && bRight > ob.x && bTop < ob.y + ob.height && bBottom > ob.y) {
                    overlaps = true;
                    break;
                }
            }
        } finally {
            if (buildingQuery.usedScratch) buildingQuery.items.length = 0;
        }

        // Units overlap check (S17: unitSpatialHash with queryInto when available)
        if (!overlaps) {
            const unitHash = this.context.entities.getUnitSpatialHash?.() as SpatialHashQueryLike<Phaser.GameObjects.GameObject> | null | undefined;
            const unitQuery = this.querySpatialHash(
                unitHash,
                x,
                y,
                queryRadius,
                () => (this.context.entities.getUnits()?.getChildren ? this.context.entities.getUnits().getChildren() : []),
            );
            try {
                const items = unitQuery.items;
                for (let i = 0; i < items.length; i++) {
                    const u = items[i];
                    if (!u || !u.scene || u.active === false) continue;
                    const ux = (u as Phaser.GameObjects.Image).x;
                    const uy = (u as Phaser.GameObjects.Image).y;
                    if (ux >= bLeft && ux <= bRight && uy >= bTop && uy <= bBottom) {
                        overlaps = true;
                        break;
                    }
                }
            } finally {
                if (unitQuery.usedScratch) unitQuery.items.length = 0;
            }
        }

        // Villager overlap check
        if (!overlaps && this.context.systems.getVillagerSystem()?.getAllVillagers) {
            const villagers = this.context.systems.getVillagerSystem().getAllVillagers();
            for (let i = 0; i < villagers.length; i++) {
                const v = villagers[i];
                if (!v) continue;
                if (v.x >= bLeft && v.x <= bRight && v.y >= bTop && v.y <= bBottom) {
                    overlaps = true;
                    break;
                }
            }
        }

        if (overlaps) return { valid: false, reason: "Space Occupied" };

        // Trees overlap check (S17: treeSpatialHash with queryInto when available)
        let treeOverlap = false;
        const treeHash = this.context.entities.getTreeSpatialHash?.() as SpatialHashQueryLike<Phaser.GameObjects.GameObject> | null | undefined;
        const treeQuery = this.querySpatialHash(
            treeHash,
            x,
            y,
            queryRadius,
            () => (this.context.entities.getTrees()?.getChildren ? this.context.entities.getTrees().getChildren() : []),
        );
        try {
            const items = treeQuery.items;
            for (let i = 0; i < items.length; i++) {
                const t = items[i];
                if (!t || !t.scene || t.active === false) continue;
                const tx = (t as Phaser.GameObjects.Image).x;
                const ty = (t as Phaser.GameObjects.Image).y;
                if (tx >= bLeft && tx <= bRight && ty >= bTop && ty <= bBottom) {
                    treeOverlap = true;
                    break;
                }
            }
        } finally {
            if (treeQuery.usedScratch) treeQuery.items.length = 0;
        }
        if (treeOverlap) return { valid: false, reason: "Tree in way" };

        // Check terrain slope & reject water (center + footprint corners)
        const terrainSystem = this.context.systems.getTerrainSystem();
        const slopeInfo = terrainSystem.getSlopeAt(x, y);
        if (!slopeInfo.isBuildable) {
            return { valid: false, reason: "Terrain too steep" };
        }

        const waterLevel = TERRAIN_CONFIG.WATER_LEVEL;
        const hCenter = terrainSystem.getHeightAt(x, y);
        const hTL = terrainSystem.getHeightAt(x - hw, y - hh);
        const hTR = terrainSystem.getHeightAt(x + hw, y - hh);
        const hBL = terrainSystem.getHeightAt(x - hw, y + hh);
        const hBR = terrainSystem.getHeightAt(x + hw, y + hh);
        if (
            hCenter === NO_TERRAIN || !isTerrainValid(hCenter) || hCenter < waterLevel ||
            hTL === NO_TERRAIN || !isTerrainValid(hTL) || hTL < waterLevel ||
            hTR === NO_TERRAIN || !isTerrainValid(hTR) || hTR < waterLevel ||
            hBL === NO_TERRAIN || !isTerrainValid(hBL) || hBL < waterLevel ||
            hBR === NO_TERRAIN || !isTerrainValid(hBR) || hBR < waterLevel
        ) {
            return { valid: false, reason: "Cannot build outside map or on water" };
        }

        return { valid: true };
    }

    private getBuildValidity(x: number, y: number, type: BuildingType): { valid: boolean; reason?: string } {
        return this.canPlace(type, x, y, 0, { checkResources: true, requireTerritory: true });
    }

    private checkBuildValidity(x: number, y: number, type: BuildingType): boolean {
        return this.getBuildValidity(x, y, type).valid;
    }


    private clearDemolishHoverHighlight(): void {
        const prev = this.demolishHoverVisual;
        if (prev) {
            const highlight = prev.getData?.('demolishHighlight') as Phaser.GameObjects.Graphics | null | undefined;
            if (highlight) {
                highlight.destroy();
                prev.setData('demolishHighlight', null);
            }
            this.demolishHoverVisual = null;
        }
    }

    public handleDemolishHover(pointer: Phaser.Input.Pointer) {
        const targets = this.context.scene.input.hitTestPointer(pointer);
        const buildingVisual = targets.find((obj) => obj.getData('building')) as Phaser.GameObjects.Container | undefined;

        if (buildingVisual && buildingVisual === this.demolishHoverVisual) {
            return;
        }

        this.clearDemolishHoverHighlight();

        if (buildingVisual) {
            const b = buildingVisual.getData('building');
            if (b) {
                // Fix: Only allow demolishing player buildings (owner 0)
                const owner = b.getData('owner');
                if (owner === 0) {
                    const def = b.getData('def') as BuildingDef;
                    const highlight = this.context.scene.add.graphics();
                    this.context.systems.getEntityFactory().drawIsoBuilding(highlight, def, 0xff0000, 0.5);
                    buildingVisual.add(highlight);
                    buildingVisual.setData('demolishHighlight', highlight);
                    this.demolishHoverVisual = buildingVisual;
                }
            }
        }
    }

    public handleDemolishClick(pointer: Phaser.Input.Pointer) {
        const targets = this.context.scene.input.hitTestPointer(pointer);
        const buildingVisual = targets.find((obj) => obj.getData('building'));
        if (buildingVisual) {
            const b = buildingVisual.getData('building');
            // Fix: Security check before demolition
            const owner = b.getData('owner');
            if (owner === 0) {
                this.demolishBuilding(b);
            }
        }
    }

    private demolishBuilding(b: Phaser.GameObjects.GameObject) {
        const buildings = this.context.entities.getBuildings().getChildren();
        if (!b.active || b.getData('owner') !== 0 || !buildings.includes(b) || this.demolitionsInProgress.has(b)) return;

        const def = b.getData('def') as BuildingDef | undefined;
        if (!def) return;

        this.demolitionsInProgress.add(b);
        const logic = b as Phaser.GameObjects.Rectangle;
        const wasSelected = this.context.systems.getInputManager().selectedBuilding === b;
        const hadBuildingBenefits = b.getData('constructionComplete') !== false;
        const wasUnderConstruction = b.getData('constructionComplete') === false;
        const constructionCompletesAt = b.getData('constructionCompletesAt') as number | undefined;
        const assignedWorker = b.getData('assignedWorker');
        const queuedTraining = b.getData('trainQueue') as TrainJob[] | undefined;
        const garrison = b.getData('garrison') as Record<string, number> | undefined;

        if (wasSelected) {
            this.context.systems.getInputManager().deselectBuilding();
        }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        if (this.demolishHoverVisual && (b as any).visual === this.demolishHoverVisual) {
            this.clearDemolishHoverHighlight();
        }

        try {
            b.destroy();
        } catch {
            this.demolitionsInProgress.delete(b);
            return;
        }

        if (b.active || this.context.entities.getBuildings().getChildren().includes(b)) {
            this.demolitionsInProgress.delete(b);
            return;
        }

        this.releaseAssignedWorker(b, assignedWorker);
        this.refundQueuedTraining(b, { owner: 0, queue: queuedTraining });

        this.context.systems.getPathfinder().markGrid(logic.x, logic.y, def.width, def.height, false);
        this.releaseGarrisonedUnits(b, { owner: 0, x: logic.x, y: logic.y, garrison });

        const visual = (b as any).visual; // eslint-disable-line @typescript-eslint/no-explicit-any
        if (visual) visual.destroy();
        if (def.type === BuildingType.WALL) {
            const wallOwner = (logic.getData?.('owner') as number | undefined) ?? 0;
            this.context.systems.getEntityFactory?.()?.refreshWallsNear?.(logic.x, logic.y, wallOwner);
        }

        // S13: Demolition refund is progress-aware. An unfinished construction
        // refunds the unspent share of the full paid cost; finished buildings
        // keep a documented partial refund for demolition/disassembly.
        let refundRate = DEMOLITION_COMPLETED_REFUND_RATE;
        if (wasUnderConstruction) {
            const remaining = typeof constructionCompletesAt === 'number'
                ? constructionCompletesAt - this.context.state.getSnapshot().gameTime
                : PLAYER_HOUSE_CONSTRUCTION_MS;
            const progress = Math.min(1, Math.max(0, 1 - remaining / PLAYER_HOUSE_CONSTRUCTION_MS));
            refundRate = 1 - progress;
        }
        if (refundRate > 0) {
            const refund = {
                wood: Math.floor(def.cost.wood * refundRate),
                food: Math.floor(def.cost.food * refundRate),
                gold: Math.floor(def.cost.gold * refundRate),
            };
            this.context.state.addResources(refund);
        }
        if (hadBuildingBenefits && def.populationBonus) this.context.state.setMaxPopulation(this.context.state.getSnapshot().maxPopulation - def.populationBonus);
        if (hadBuildingBenefits && def.happinessBonus) this.context.state.setHappiness(this.context.state.getSnapshot().happiness - def.happinessBonus);

        this.markTerritoryDirty();
        this.context.systems.getEconomySystem().updateStats();

        const iso = toIso(logic.x, logic.y);
        this.emitExplosionParticles(iso.x, iso.y, def.width);
        this.context.systems.getProceduralSound().playDemolition(logic.x, logic.y);
    }

    /**
     * Release the villager assigned to a building. Shared by demolition and
     * combat-destruction paths so a destroyed building never leaves a worker
     * stranded pointing at a dead job site.
     */
    public releaseAssignedWorker(building: Phaser.GameObjects.GameObject, capturedWorker?: unknown): void {
        const worker = (capturedWorker !== undefined
            ? capturedWorker
            : building.getData?.('assignedWorker')) as {
            state?: UnitState;
            jobBuilding?: Phaser.GameObjects.GameObject | null;
            path?: Phaser.Math.Vector2[] | null;
            pathStep?: number;
            gatherTimer?: number;
            targetResource?: unknown;
            body?: { setVelocity(x: number, y: number): void };
        } | null | undefined;
        if (capturedWorker === undefined) {
            building.setData?.('assignedWorker', undefined);
        }
        if (!worker) return;

        const villagerSystem = this.context.systems.getVillagerSystem?.();
        if (villagerSystem?.releaseWorkerFromBuilding) {
            villagerSystem.releaseWorkerFromBuilding(worker as never);
            return;
        }

        worker.state = UnitState.IDLE;
        worker.jobBuilding = null;
        worker.path = null;
        worker.pathStep = 0;
        worker.gatherTimer = 0;
        worker.targetResource = undefined;
        worker.body?.setVelocity(0, 0);
    }

    /**
     * Refund escrowed food/gold for any unspawned training jobs on a player
     * building being demolished or destroyed in combat. Drains the queue
     * in-place so repeated teardown calls cannot double-refund.
     */
    public refundQueuedTraining(
        building: Phaser.GameObjects.GameObject,
        captured?: { owner?: number; queue?: TrainJob[] },
    ): { food: number; gold: number } {
        const owner = captured?.owner !== undefined ? captured.owner : building.getData?.('owner');
        if (owner !== undefined && owner !== 0) return { food: 0, gold: 0 };
        const queue = captured?.queue !== undefined
            ? captured.queue
            : (building.getData?.('trainQueue') as TrainJob[] | undefined);
        if (!Array.isArray(queue) || queue.length === 0) return { food: 0, gold: 0 };
        const refund = drainTrainQueueRefund(queue);
        if (refund.food > 0 || refund.gold > 0) {
            this.context.state.addResources(refund);
        }
        return refund;
    }

    /**
     * Evacuate any units garrisoned inside a Castle being demolished or
     * destroyed in combat so garrisoned defenders are never silently deleted.
     * Clears the garrison record in-place before spawning for idempotency.
     */
    public releaseGarrisonedUnits(
        building: Phaser.GameObjects.GameObject,
        captured?: { owner?: number; x?: number; y?: number; garrison?: Record<string, number> },
    ): number {
        const garrison = captured?.garrison !== undefined
            ? captured.garrison
            : (building.getData?.('garrison') as Record<string, number> | undefined);
        if (!garrison || typeof garrison !== 'object') return 0;

        const entries: [UnitType, number][] = [];
        let total = 0;
        for (const [typeKey, rawCount] of Object.entries(garrison)) {
            const count = typeof rawCount === 'number' && Number.isFinite(rawCount) ? Math.floor(rawCount) : 0;
            if (count > 0) {
                entries.push([typeKey as UnitType, count]);
                total += count;
            }
        }
        if (total === 0) return 0;

        const owner = captured?.owner !== undefined
            ? captured.owner
            : ((building.getData?.('owner') as number | undefined) ?? 0);
        const pos = building as Phaser.GameObjects.Rectangle;
        const bx = captured?.x ?? pos.x;
        const by = captured?.y ?? pos.y;

        for (const key of Object.keys(garrison)) {
            delete garrison[key];
        }
        if (captured?.garrison === undefined) {
            building.setData?.('garrison', {});
        }

        const entityFactory = this.context.systems.getEntityFactory?.();
        let offset = 0;
        for (const [unitType, count] of entries) {
            for (let i = 0; i < count; i++) {
                const angle = (offset / total) * Math.PI * 2;
                const spawnX = bx + Math.cos(angle) * 60;
                const spawnY = by + Math.sin(angle) * 60;
                entityFactory?.spawnUnit?.(unitType, spawnX, spawnY, owner);
                offset++;
            }
        }

        const label = total === 1 ? '1 unit evacuated' : `${total} units evacuated`;
        this.context.systems.getFeedbackSystem?.()?.showFloatingText?.(bx, by - 40, label, '#4ade80');
        return total;
    }

    public emitExplosionParticles(isoX: number, isoY: number, _buildingWidth: number) {
        // Larger, more dramatic explosion for demolition/destruction
        const emitter = this.context.scene.add.particles(isoX, isoY, 'smoke', {
            speed: { min: 100, max: 200 },
            angle: { min: 0, max: 360 },
            scale: { start: 0.5, end: 0 },
            alpha: { start: 1, end: 0 },
            lifespan: 1200,
            gravityY: -50,
            blendMode: 'ADD',
            emitting: false
        });
        emitter.setDepth(Number.MAX_VALUE - 5);

        // Fire burst
        const fireEmitter = this.context.scene.add.particles(isoX, isoY, 'flare', {
            speed: { min: 50, max: 150 },
            angle: { min: 0, max: 360 },
            scale: { start: 0.3, end: 0 },
            alpha: { start: 0.8, end: 0 },
            tint: 0xff4500, // Orange-Red fire color
            lifespan: 800,
            blendMode: 'ADD',
            emitting: false
        });
        fireEmitter.setDepth(Number.MAX_VALUE - 5);

        // Shake camera for impact - only if near camera center
        const cam = this.context.scene.cameras.main;
        const dx = isoX - cam.scrollX - cam.width / 2;
        const dy = isoY - cam.scrollY - cam.height / 2;
        if (Math.sqrt(dx * dx + dy * dy) < 500) {
            cam.shake(150, 0.005);
        }

        this.context.scene.time.delayedCall(1500, () => {
            emitter.destroy();
            fireEmitter.destroy();
        });
    }

    /**
     * Manual repair, mirroring classic RTS economics: costs a fraction of the
     * building's original resource cost proportional to HP restored, spread
     * over REPAIR_DURATION_MS. Only ever targets the player's own, fully
     * constructed buildings — repairing mid-construction or enemy buildings
     * is not a supported action.
     */
    private handleRequestRepair() {
        const selected = this.context.systems.getInputManager().selectedBuilding;
        if (!selected) return;
        this.requestRepair(selected);
    }

    public requestRepair(building: Phaser.GameObjects.GameObject): void {
        if (building.active === false) return;
        if (building.getData('owner') !== 0) return;
        if (building.getData('constructionComplete') === false) return;
        const hp = building.getData('hp') as number;
        const maxHp = building.getData('maxHp') as number;
        if (!(hp < maxHp)) return;

        building.setData('repairing', true);
        building.setData('repairLastTick', this.context.state.getSnapshot().gameTime);

        const pace = this.resolveReconstructionPace(building);
        const cue = formatReconstructionCue(pace);
        const pos = building as Phaser.GameObjects.Rectangle;
        if (
            cue &&
            typeof pos.x === 'number' &&
            Number.isFinite(pos.x) &&
            typeof pos.y === 'number' &&
            Number.isFinite(pos.y)
        ) {
            this.context.systems.getFeedbackSystem?.()?.showFloatingText?.(pos.x, pos.y - 34, cue.text, cue.color);
        }

        // Publish now so the command button flips to "Repairing…" on click
        // instead of on the next one-second economy tick (or never while paused).
        this.context.systems.getEconomySystem?.()?.updateStats?.();
    }

    public cancelRepair(building: Phaser.GameObjects.GameObject): void {
        building.setData('repairing', false);
    }

    private resolveReconstructionPace(
        building: Phaser.GameObjects.GameObject,
        craftedGoodsActiveOverride?: boolean,
    ): ReconstructionPace {
        const pos = building as Phaser.GameObjects.Rectangle;
        const hasCoords =
            typeof pos.x === 'number' &&
            Number.isFinite(pos.x) &&
            typeof pos.y === 'number' &&
            Number.isFinite(pos.y);

        const district = hasCoords
            ? (this.context.systems.getEmergentDistrictSystem?.()?.getDistrictAt?.(pos.x, pos.y) ?? null)
            : null;

        const terrainSystem = this.context.systems.getTerrainSystem?.();
        const getRoadTierAt = terrainSystem?.getRoadTierAt
            ? (rx: number, ry: number) => terrainSystem.getRoadTierAt(rx, ry)
            : terrainSystem?.emergentRoads?.getRoadTierAt
                ? (rx: number, ry: number) => terrainSystem.emergentRoads.getRoadTierAt(rx, ry)
                : undefined;
        const roadTier = hasCoords ? sampleAdjacentRoadTier(pos.x, pos.y, getRoadTierAt) : 0;

        const craftedGoodsActive =
            craftedGoodsActiveOverride ??
            hasActiveCraftedGoodsChain(
                this.context.systems.getLogisticsCartSystem?.()?.getProductionChains?.(0),
            );

        return evaluateReconstructionPace({
            districtArchetype: district?.archetype,
            districtStatus: district?.status,
            districtName: district?.name,
            roadTier,
            craftedGoodsActive,
            isUnderAttack: building.getData('underAttack') === true,
            baseDurationMs: REPAIR_DURATION_MS,
        });
    }

    private updateRepairs(): void {
        const buildings = this.context.entities.getBuildings().getChildren();
        let gameTime: number | undefined;
        let craftedGoodsActive: boolean | undefined;

        for (let i = 0; i < buildings.length; i++) {
            const building = buildings[i];
            if (building.active === false) continue;
            if (!building.getData('repairing')) continue;

            if (gameTime === undefined) {
                gameTime = this.context.state.getSnapshot().gameTime;
            }
            if (craftedGoodsActive === undefined) {
                craftedGoodsActive = hasActiveCraftedGoodsChain(
                    this.context.systems.getLogisticsCartSystem?.()?.getProductionChains?.(0),
                );
            }
            this.updateSingleBuildingRepair(building, gameTime, craftedGoodsActive);
        }
    }

    private updateSingleBuildingRepair(
        building: Phaser.GameObjects.GameObject,
        gameTime: number,
        craftedGoodsActive: boolean,
    ): void {
        const hp = building.getData('hp') as number;
        const maxHp = building.getData('maxHp') as number;
        const lastTick = building.getData('repairLastTick') as number;
        const deltaMs = gameTime - lastTick;
        building.setData('repairLastTick', gameTime);
        if (deltaMs <= 0) return;

        const pace = this.resolveReconstructionPace(building, craftedGoodsActive);
        const def = building.getData('def') as BuildingDef;
        const resources = this.context.state.getSnapshot().resources;
        const result = computeRepairTick({
            hp, maxHp, cost: def.cost, resources,
            deltaMs, durationMs: pace.effectiveDurationMs,
        });

        if (result.hpDelta > 0) {
            const newHp = Math.min(maxHp, hp + result.hpDelta);
            building.setData('hp', newHp);
            this.context.state.spendResources({
                wood: Math.min(resources.wood, result.resourceDelta.wood),
                food: Math.min(resources.food, result.resourceDelta.food),
                gold: Math.min(resources.gold, result.resourceDelta.gold),
            });

            syncHealthBar(building as unknown as Parameters<typeof syncHealthBar>[0]);
            this.context.systems.getEntityFactory?.()?.syncBuildingDamageVisual?.(building);
        } else if (result.resourceStarved) {
            this.warnRepairStalled(building, def, gameTime, resources);
        }

        if (result.complete) {
            building.setData('repairing', false);
            building.setData('_healthWarned', false);
            building.setData('repairStallWarnedAt', undefined);
            const rPos = building as Phaser.GameObjects.Rectangle;
            this.context.systems.getFeedbackSystem()?.notifyBuildingRepaired(def?.name ?? 'Building', rPos.x, rPos.y);
            this.context.systems.getEconomySystem?.()?.updateStats?.();
        }
    }

    /**
     * A repair that cannot afford its next tick otherwise sits on "Repairing…"
     * with no HP movement and no explanation. Say what is missing, throttled so
     * a permanently starved building does not flood the floating-text layer.
     */
    private warnRepairStalled(
        building: Phaser.GameObjects.GameObject,
        def: BuildingDef,
        knownGameTime?: number,
        knownResources?: { wood: number; food: number; gold: number },
    ): void {
        const snap = knownGameTime === undefined || knownResources === undefined
            ? this.context.state.getSnapshot()
            : null;
        const gameTime = knownGameTime ?? snap!.gameTime;
        const lastWarnedAt = building.getData('repairStallWarnedAt') as number | undefined;
        if (typeof lastWarnedAt === 'number' && gameTime - lastWarnedAt < REPAIR_STALL_FEEDBACK_INTERVAL_MS) return;

        const shortfall = getRepairShortfall({
            hp: building.getData('hp') as number,
            maxHp: building.getData('maxHp') as number,
            cost: def.cost,
            resources: knownResources ?? snap!.resources,
        });
        if (!shortfall) return;

        building.setData('repairStallWarnedAt', gameTime);
        const pos = building as Phaser.GameObjects.Rectangle;
        this.context.systems.getFeedbackSystem()?.showFloatingText(pos.x, pos.y - 30, `Repair: ${shortfall.message}`, '#facc15');
    }

    private handleDemolishSelected() {
        const selected = this.context.systems.getInputManager().selectedBuilding;
        if (!selected) return;

        // Security check
        const owner = selected.getData('owner');
        if (owner === 0) {
            this.demolishBuilding(selected);
        }
    }

    private handleRegrowForest() {
        const b = this.context.systems.getInputManager().selectedBuilding as Phaser.GameObjects.Rectangle;
        if (!b) return;
        if (b.getData('owner') !== 0) return;

        const def = b.getData('def') as BuildingDef;
        if (def.type !== BuildingType.LUMBER_CAMP) return;

        const cost = 50;
        const snap = this.context.state.getSnapshot();
        if (snap.resources.wood < cost) {
            this.context.systems.getFeedbackSystem().showFloatingText(b.x, b.y, "Not enough wood!", "#ff0000");
            return;
        }

        this.context.state.spendResources({ wood: cost });

        let regrownCount = 0;
        const regrowthChance = Math.min(1, SEASON_CONFIG[snap.currentSeason].treeRegrowth);
        const radius = def.effectRadius || 200;
        const radiusSq = radius * radius;
        const treeHash = this.context.entities.getTreeSpatialHash?.() as SpatialHashQueryLike<Phaser.GameObjects.GameObject> | null | undefined;
        const treeQuery = this.querySpatialHash(
            treeHash,
            b.x,
            b.y,
            radius,
            () => this.context.entities.getTrees().getChildren(),
        );
        try {
            const entityFactory = this.context.systems.getEntityFactory();
            const treeCandidates = treeQuery.items;
            for (let i = 0; i < treeCandidates.length; i++) {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                const t = treeCandidates[i] as any;
                if (t.getData('isChopped') && !t.getData('isGoldMine')) {
                    const dx = t.x - b.x;
                    const dy = t.y - b.y;
                    if (dx * dx + dy * dy < radiusSq) {
                        if (Math.random() < regrowthChance) {
                            entityFactory.updateTreeVisual(t, false);
                            regrownCount++;
                        }
                    }
                }
            }
        } finally {
            if (treeQuery.usedScratch) treeQuery.items.length = 0;
        }

        if (regrownCount > 0) {
            this.context.systems.getFeedbackSystem().showFloatingText(b.x, b.y, "Forest Regrown!", "#4ade80");
            this.context.systems.getEconomySystem().updateStats();
        } else {
            this.context.systems.getFeedbackSystem().showFloatingText(b.x, b.y, "No stumps nearby.", "#ffffff");
            this.context.state.addResources({ wood: cost });
        }

    }

    private drawTerritory() {
        if (!this.territoryGraphics) {
            this.territoryGraphics = this.context.scene.add.graphics().setDepth(-5000);
            this.context.scene.worldLayer.add(this.territoryGraphics);
        }
        this.territoryGraphics.clear();
        const buildings = this.context.entities.getBuildings().getChildren();
        const terrainSystem = this.context.systems.getTerrainSystem();
        for (let i = 0; i < buildings.length; i++) {
            const b = buildings[i] as Phaser.GameObjects.Rectangle;
            if (b.active === false) continue;
            const def = b.getData('def') as BuildingDef | undefined;
            if (!def || (!def.territoryRadius && !def.effectRadius)) continue;
            const iso = toIsoElev(b.x, b.y, terrainSystem.getHeightAt(b.x, b.y));
            if (def.territoryRadius) {
                const color = this.context.scene.getFactionColor(b.getData('owner'));
                this.territoryGraphics.fillStyle(color, 0.08);
                this.territoryGraphics.lineStyle(1, color, 0.3);
                this.territoryGraphics.fillEllipse(iso.x, iso.y, def.territoryRadius * 2, def.territoryRadius);
                this.territoryGraphics.strokeEllipse(iso.x, iso.y, def.territoryRadius * 2, def.territoryRadius);
            }
            if (def.effectRadius) {
                this.territoryGraphics.lineStyle(2, 0xffd700, 0.3);
                this.territoryGraphics.strokeEllipse(iso.x, iso.y, def.effectRadius * 2, def.effectRadius);
            }
        }
    }

    public emitDustParticles(isoX: number, isoY: number, buildingWidth: number) {
        // Smoke poof from 8 points around building - like building dropped from sky
        const offset = buildingWidth * 0.45;
        const diagOffset = offset * 0.7;
        const particlesPerPoint = 5;

        // 8 emission points: 4 cardinal + 4 diagonal corners
        const emissionPoints = [
            // Cardinal directions
            { x: isoX - offset, y: isoY, angle: 180 },           // Left
            { x: isoX + offset, y: isoY, angle: 0 },             // Right  
            { x: isoX, y: isoY - offset * 0.5, angle: 270 },     // Top
            { x: isoX, y: isoY + offset * 0.5, angle: 90 },      // Bottom
            // Diagonal corners
            { x: isoX - diagOffset, y: isoY - diagOffset * 0.5, angle: 225 }, // Top-left
            { x: isoX + diagOffset, y: isoY - diagOffset * 0.5, angle: 315 }, // Top-right
            { x: isoX - diagOffset, y: isoY + diagOffset * 0.5, angle: 135 }, // Bottom-left
            { x: isoX + diagOffset, y: isoY + diagOffset * 0.5, angle: 45 },  // Bottom-right
        ];

        emissionPoints.forEach(point => {
            const emitter = this.context.scene.add.particles(point.x, point.y, 'smoke', {
                speed: { min: 40, max: 80 },
                angle: { min: point.angle - 25, max: point.angle + 25 }, // Horizontal spread
                scale: { start: 0.08, end: 0.18 },
                alpha: { start: 0.65, end: 0 },
                lifespan: 900,
                gravityY: 0, // No initial gravity
                accelerationY: -60, // Curves upward over time - billowing effect!
                rotate: { min: -90, max: 90 },
                emitting: false
            });
            emitter.setDepth(Number.MAX_VALUE - 10);
            emitter.explode(particlesPerPoint);

            this.context.scene.time.delayedCall(1100, () => emitter.destroy());
        });
    }

    private handleBuildingSelection() {
        // Clear previous selection beam
        if (this.activeSelectionBeam) {
            this.activeSelectionBeam.destroy();
            this.activeSelectionBeam = null;
        }

        const selected = this.context.systems.getInputManager().selectedBuilding;
        if (!selected) return;

        const def = selected.getData('def') as BuildingDef;
        if (!def || !def.effectRadius) return;

        // Create the light cylinder effect for selected building
        const b = selected as Phaser.GameObjects.Rectangle;
        const iso = toIsoElev(b.x, b.y, this.context.systems.getTerrainSystem().getHeightAt(b.x, b.y));
        const radius = def.effectRadius;
        const wallHeight = 150;
        const segments = 48;

        this.activeSelectionBeam = this.context.scene.add.graphics();
        this.activeSelectionBeam.setPosition(iso.x, iso.y);
        this.activeSelectionBeam.setDepth(100);
        this.context.scene.worldLayer.add(this.activeSelectionBeam);

        const graphics = this.activeSelectionBeam;

        // Draw vertical wall segments around the cylinder
        for (let i = 0; i < segments; i++) {
            const angle1 = (i / segments) * Math.PI * 2;
            const angle2 = ((i + 1) / segments) * Math.PI * 2;

            const x1 = Math.cos(angle1) * radius;
            const y1 = Math.sin(angle1) * radius * 0.5;
            const x2 = Math.cos(angle2) * radius;
            const y2 = Math.sin(angle2) * radius * 0.5;

            const fadeSteps = 5;
            for (let s = 0; s < fadeSteps; s++) {
                const stepProgress = s / fadeSteps;
                const nextProgress = (s + 1) / fadeSteps;
                const stepAlpha = 0.2 * (1 - stepProgress);

                const stepY1 = y1 - wallHeight * stepProgress;
                const stepY2 = y2 - wallHeight * stepProgress;
                const nextY1 = y1 - wallHeight * nextProgress;
                const nextY2 = y2 - wallHeight * nextProgress;

                graphics.fillStyle(0xffd700, stepAlpha);
                graphics.beginPath();
                graphics.moveTo(x1, stepY1);
                graphics.lineTo(x2, stepY2);
                graphics.lineTo(x2, nextY2);
                graphics.lineTo(x1, nextY1);
                graphics.closePath();
                graphics.fillPath();
            }
        }

        // Draw glowing ring at the base
        graphics.lineStyle(3, 0xffd700, 0.8);
        graphics.strokeEllipse(0, 0, radius * 2.02, radius * 1.01);
        graphics.lineStyle(2, 0xffffcc, 1.0);
        graphics.strokeEllipse(0, 0, radius * 2, radius);
    }

    /** Return active wall buildings within `radius` of (x, y). Optionally filter by owner. */
    public getWallsNear(x: number, y: number, radius: number, owner?: number): Phaser.GameObjects.GameObject[] {
        const r2 = radius * radius;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const buildingsHash = (this.context.scene as any)?.buildingsSpatialHash as SpatialHashQueryLike<Phaser.GameObjects.GameObject> | undefined;
        const wallQuery = this.querySpatialHash(
            buildingsHash,
            x,
            y,
            radius,
            () => this.context.entities.getBuildings().getChildren(),
        );
        const result: Phaser.GameObjects.GameObject[] = [];
        try {
            const items = wallQuery.items;
            for (let i = 0; i < items.length; i++) {
                const b = items[i];
                if (!b || b.active === false) continue;
                const def = b.getData('def') as BuildingDef | undefined;
                if (!def || def.type !== BuildingType.WALL) continue;
                if (owner !== undefined && b.getData('owner') !== owner) continue;
                const dx = (b as Phaser.GameObjects.Image).x - x;
                const dy = (b as Phaser.GameObjects.Image).y - y;
                if (dx * dx + dy * dy <= r2) {
                    result.push(b);
                }
            }
        } finally {
            if (wallQuery.usedScratch) wallQuery.items.length = 0;
        }
        return result;
    }


}
