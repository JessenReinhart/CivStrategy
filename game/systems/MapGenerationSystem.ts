import Phaser from 'phaser';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import {
    computeFertileMeadowVisualLayers,
    isFertileMeadowSiteValid,
    planFrontierMiningSites,
    planStartingWoodlandCluster,
} from '../runtime/RegionalResourceMapModel';
import { TILE_SIZE, GOLD_MINE_COUNT, MAP_PRESETS, TERRAIN_CONFIG } from '../../constants';
import { MapMode, AnimalSpecies } from '../../types';
import { LoadingWorkProgress, runBudgetedWork, yieldToBrowser } from '../../utils/gameLoading';
import { randomBetween } from '../utils/seededRandom';
import { isTerrainValid } from '../utils/terrain';

const SHUTDOWN_EVENT = Phaser.Scenes?.Events?.SHUTDOWN ?? 'shutdown';
const TREE_CENTER_CLEAR_DIST_SQ = 250 * 250;
const ANIMAL_CENTER_CLEAR_DIST_SQ = 300 * 300;
const SPECIES_WEIGHTS: readonly { readonly species: AnimalSpecies; readonly weight: number }[] = [
    { species: AnimalSpecies.DEER, weight: 40 },
    { species: AnimalSpecies.RABBIT, weight: 30 },
    { species: AnimalSpecies.BOAR, weight: 20 },
    { species: AnimalSpecies.WOLF, weight: 10 },
];

export class MapGenerationSystem {
    private readonly context: GameContext<MainScene>;
    private rng: () => number;
    private destroyed = false;
    private borderGraphics: Phaser.GameObjects.Graphics | null = null;
    private gridGraphics: Phaser.GameObjects.Graphics | null = null;
    private fertileGraphics: Phaser.GameObjects.Graphics | null = null;
    private readonly onSceneShutdown = (): void => {
        this.destroy();
    };

    constructor(ctx: GameContext<MainScene> | MainScene, rng?: () => number) {
        this.context = normalizeGameContext(ctx);
        this.rng = rng ?? Math.random;
        const events = this.context.events ?? this.context.scene?.events;
        events?.once?.(SHUTDOWN_EVENT, this.onSceneShutdown);
    }

    createEnvironment() {
        if (this.destroyed) return;
        this.borderGraphics?.destroy?.();
        this.gridGraphics?.destroy?.();
        this.borderGraphics = null;
        this.gridGraphics = null;

        const { mapWidth, mapHeight } = this.context.state.getSnapshot();
        if (!Number.isFinite(mapWidth) || !Number.isFinite(mapHeight) || mapWidth <= 0 || mapHeight <= 0) {
            return;
        }

        const border = this.context.scene.add.graphics();
        border.lineStyle(8, 0x000000, 0.25);
        border.beginPath();
        border.moveTo(0, 0);
        border.lineTo(mapWidth, mapWidth * 0.5);
        border.lineTo(mapWidth - mapHeight, (mapWidth + mapHeight) * 0.5);
        border.lineTo(-mapHeight, mapHeight * 0.5);
        border.closePath();
        border.strokePath();
        border.setDepth(-19000);
        this.borderGraphics = border;

        const grid = this.context.scene.add.graphics();
        grid.lineStyle(1, 0x000000, 0.08);
        const gridSpacing = TILE_SIZE * 4;
        for (let x = 0; x <= mapWidth; x += gridSpacing) {
            grid.moveTo(x, x * 0.5);
            grid.lineTo(x - mapHeight, (x + mapHeight) * 0.5);
        }
        for (let y = 0; y <= mapHeight; y += gridSpacing) {
            grid.moveTo(-y, y * 0.5);
            grid.lineTo(mapWidth - y, (mapWidth + y) * 0.5);
        }
        grid.strokePath();
        grid.setDepth(-9999);
        this.gridGraphics = grid;
    }

    generateFertileZones() {
        if (this.destroyed) return;
        this.fertileGraphics?.destroy?.();
        this.fertileGraphics = null;

        const snapshot = this.context.state.getSnapshot();
        const { mapWidth, mapHeight } = snapshot;
        if (!Number.isFinite(mapWidth) || !Number.isFinite(mapHeight) || mapWidth <= 300 || mapHeight <= 300) {
            return;
        }
        const mult = MapGenerationSystem.resolveResourceMultiplier(snapshot.mapPreset);
        const zoneCount = Math.floor(((mapWidth * mapHeight) / (500 * 500)) * mult);
        const terrain = this.context.systems.getTerrainSystem();
        const fertileZones = this.context.scene.fertileZones;
        let graphics: Phaser.GameObjects.Graphics | null = null;

        for (let i = 0; i < zoneCount; i++) {
            let x = 0;
            let y = 0;
            let valid = false;

            for (let attempt = 0; attempt < 6; attempt++) {
                x = randomBetween(this.rng, 150, mapWidth - 150);
                y = randomBetween(this.rng, 150, mapHeight - 150);
                if (!terrain || isFertileMeadowSiteValid(x, y, terrain)) {
                    valid = true;
                    break;
                }
            }

            if (!valid) continue;

            const radius = randomBetween(this.rng, 100, 180);
            fertileZones.push(new Phaser.Geom.Circle(x, y, radius));
            if (!graphics) {
                graphics = this.context.scene.add.graphics();
                graphics.setDepth(-9500);
                this.fertileGraphics = graphics;
            }

            const isoX = x - y;
            const isoY = (x + y) * 0.5;
            const layers = computeFertileMeadowVisualLayers(radius);
            for (let l = 0; l < layers.length; l++) {
                const layer = layers[l];
                graphics.fillStyle(layer.color, layer.alpha);
                graphics.fillEllipse(isoX, isoY, layer.width, layer.height);
            }
        }
    }

    generateForestsAndAnimals() {
        for (const _progress of this.generateForestsAndAnimalsWork()) {
            // Preserve the synchronous legacy API for non-player/bootstrap callers.
        }
    }

    async generateForestsAndAnimalsAsync(onProgress?: (progress: LoadingWorkProgress) => void): Promise<void> {
        await runBudgetedWork(
            this.generateForestsAndAnimalsWork(),
            onProgress,
            yieldToBrowser,
            6,
        );
    }

    private *generateForestsAndAnimalsWork(): Generator<LoadingWorkProgress, void, void> {
        if (this.destroyed) return;
        const snapshot = this.context.state.getSnapshot();
        const { mapWidth, mapHeight } = snapshot;
        if (!Number.isFinite(mapWidth) || !Number.isFinite(mapHeight) || mapWidth <= 200 || mapHeight <= 200) {
            return;
        }
        const halfW = mapWidth * 0.5;
        const halfH = mapHeight * 0.5;
        const maxBoundX = mapWidth - 50;
        const maxBoundY = mapHeight - 50;
        const mult = MapGenerationSystem.resolveResourceMultiplier(snapshot.mapPreset);
        const forestCount = Math.floor(((mapWidth * mapHeight) / (800 * 800)) * mult);
        if (forestCount <= 0) {
            if (!this.destroyed) {
                this.spawnFrontierMiningOutposts();
            }
            return;
        }

        const terrain = this.context.systems.getTerrainSystem();
        const factory = this.context.systems.getEntityFactory();
        const animalSystem = this.context.systems.getAnimalSystem();

        for (let i = 0; i < forestCount; i++) {
            if (this.destroyed) return;
            const fx = randomBetween(this.rng, 100, mapWidth - 100);
            const fy = randomBetween(this.rng, 100, mapHeight - 100);
            const fRadius = randomBetween(this.rng, 200, 450);
            const treeCount = Math.floor(fRadius * 0.4);
            for (let j = 0; j < treeCount; j++) {
                if (this.destroyed) return;
                const angle = this.rng() * Math.PI * 2;
                const dist = Math.sqrt(this.rng()) * fRadius;
                const tx = fx + Math.cos(angle) * dist;
                const ty = fy + Math.sin(angle) * dist;
                const dx = tx - halfW;
                const dy = ty - halfH;
                if (dx * dx + dy * dy > TREE_CENTER_CLEAR_DIST_SQ) {
                    if (tx > 50 && tx < maxBoundX && ty > 50 && ty < maxBoundY) {
                        this._trySpawnTreeAt(tx, ty, terrain, factory);
                    }
                }

                // Tree/entity creation is the expensive part. Expose small work items so
                // runBudgetedWork can yield before one forest becomes a long main-thread task.
                if ((j & 7) === 7) {
                    yield {
                        processed: i,
                        total: forestCount,
                        detail: 'Planting forests',
                    };
                    if (this.destroyed) return;
                }
            }
            const animalCount = Math.floor(randomBetween(this.rng, 2, 5) * mult);
            for (let k = 0; k < animalCount; k++) {
                if (this.destroyed) return;
                const angle = this.rng() * Math.PI * 2;
                const ax = fx + Math.cos(angle) * (fRadius * 0.8);
                const ay = fy + Math.sin(angle) * (fRadius * 0.8);
                const dx = ax - halfW;
                const dy = ay - halfH;
                if (dx * dx + dy * dy > ANIMAL_CENTER_CLEAR_DIST_SQ) {
                    if (ax > 50 && ax < maxBoundX && ay > 50 && ay < maxBoundY) {
                        // S5: reject water and invalid terrain for animal spawning
                        const h = terrain.getHeightAt(ax, ay);
                        const biome = terrain.getBiomeAt(ax, ay);
                        if (isTerrainValid(h) && h >= TERRAIN_CONFIG.WATER_LEVEL && biome !== 'deep') {
                            // Pick species deterministically for seeded maps
                            const species = this.pickRandomSpecies();
                            animalSystem.spawnAnimal(ax, ay, species);
                        }
                    }
                }
                yield {
                    processed: i,
                    total: forestCount,
                    detail: 'Spawning wildlife',
                };
                if (this.destroyed) return;
            }

            yield {
                processed: i + 1,
                total: forestCount,
                detail: 'Planting forests and spawning wildlife',
            };
            if (this.destroyed) return;
        }

        // Seed outer-frontier satellite mining sites for Phase 7 realm expansion
        if (this.destroyed) return;
        this.spawnFrontierMiningOutposts();
        yield {
            processed: forestCount,
            total: forestCount,
            detail: 'Seeding frontier mining sites',
        };
    }

    /** Pick a random animal species using the seeded RNG, matching SPECIES_WEIGHTS. */
    private pickRandomSpecies(): AnimalSpecies {
        const roll = this.rng() * 100;
        let cumulative = 0;
        for (let i = 0; i < SPECIES_WEIGHTS.length; i++) {
            const entry = SPECIES_WEIGHTS[i];
            cumulative += entry.weight;
            if (roll < cumulative) return entry.species;
        }
        return AnimalSpecies.DEER;
    }

    /** Density multiplier per biome for tree spawning. Shared with InfiniteMapSystem. */
    public static readonly TREE_DENSITY: Readonly<Record<string, number>> = Object.freeze({
        deep: 0,    // water — no trees
        sand: 0,    // shore — no trees
        swamp: 0.3, // wetlands — some water-loving trees
        grass: 0.15,// sparse
        jungle: 0.9,// dense tropical canopy
        forest: 1.0,// dense
        tundra: 0.05,// sparse cold-resistant
        scrub: 0.7, // thick
        stone: 0,   // bare rock — no trees
    });

    /** Safely resolves tree density for a biome, rejecting Object.prototype keys. */
    public static getTreeDensity(biome: string | undefined): number {
        if (typeof biome === 'string' && Object.prototype.hasOwnProperty.call(MapGenerationSystem.TREE_DENSITY, biome)) {
            return MapGenerationSystem.TREE_DENSITY[biome];
        }
        return 0;
    }

    /** Safely resolves a finite positive resource multiplier for a map preset. */
    private static resolveResourceMultiplier(mapPreset: string | undefined): number {
        if (typeof mapPreset === 'string' && Object.prototype.hasOwnProperty.call(MAP_PRESETS, mapPreset)) {
            const mult = MAP_PRESETS[mapPreset as keyof typeof MAP_PRESETS]?.resourceMultiplier;
            if (typeof mult === 'number' && Number.isFinite(mult) && mult > 0) {
                return mult;
            }
        }
        return 1.0;
    }

    /** Check biome at (tx,ty) and spawn tree only if the RNG passes density threshold. */
    private _trySpawnTreeAt(
        tx: number,
        ty: number,
        terrain = this.context.systems.getTerrainSystem(),
        factory = this.context.systems.getEntityFactory(),
    ): void {
        const biome = terrain.getBiomeAt(tx, ty);
        const density = MapGenerationSystem.getTreeDensity(biome);
        if (density > 0 && this.rng() < density) {
            factory.spawnTree(tx, ty);
        }
    }

    /**
     * Spawn a guaranteed cluster of trees near a faction's starting Town Center.
     * Uses RegionalResourceMapModel to guarantee a natural timber grove on valid
     * non-water terrain within Lumber Camp harvesting range without encroaching
     * on the initial building plaza.
     */
    public spawnStartingForest(cx: number, cy: number, count: number = 20): void {
        if (this.destroyed || !Number.isFinite(cx) || !Number.isFinite(cy)) return;
        const snapshot = this.context.state.getSnapshot();
        const mult = MapGenerationSystem.resolveResourceMultiplier(snapshot.mapPreset);
        const safeCount = Number.isFinite(count) ? count : 20;
        const adjustedCount = Math.max(5, Math.floor(safeCount * mult));
        const terrain = this.context.systems.getTerrainSystem();
        const factory = this.context.systems.getEntityFactory();

        const points = planStartingWoodlandCluster({
            cx,
            cy,
            targetCount: adjustedCount,
            mapWidth: snapshot.mapWidth,
            mapHeight: snapshot.mapHeight,
            isInfinite: snapshot.mapMode === MapMode.INFINITE,
            rng: this.rng,
            terrain,
            treeDensityByBiome: MapGenerationSystem.TREE_DENSITY,
        });

        for (let i = 0; i < points.length; i++) {
            factory.spawnTree(points[i].x, points[i].y);
        }
    }

    /**
     * Spawn outer-frontier satellite mining sites (clusters of 2-3 gold veins)
     * outside the capital settlement cluster radius so players have compelling
     * regional mining-outpost targets across the map.
     */
    public spawnFrontierMiningOutposts(): number {
        if (this.destroyed) return 0;
        const snapshot = this.context.state.getSnapshot();
        if (snapshot.mapMode === MapMode.INFINITE) return 0;

        const mult = MapGenerationSystem.resolveResourceMultiplier(snapshot.mapPreset);
        const terrain = this.context.systems.getTerrainSystem();
        const factory = this.context.systems.getEntityFactory();
        if (!terrain || !factory) return 0;

        const sites = planFrontierMiningSites({
            mapWidth: snapshot.mapWidth,
            mapHeight: snapshot.mapHeight,
            resourceMultiplier: mult,
            rng: this.rng,
            terrain,
        });

        let spawned = 0;
        for (let i = 0; i < sites.length; i++) {
            const veins = sites[i].veins;
            for (let j = 0; j < veins.length; j++) {
                factory.spawnGoldMine(veins[j].x, veins[j].y);
                spawned++;
            }
        }
        return spawned;
    }

    /**
     * Spawn gold mine nodes near a faction's starting Town Center.
     * Placed in a ring between 100-280px so they don't overlap the TC
     * but are reachable without a dedicated building.
     */
    public spawnStartingGoldMines(cx: number, cy: number, count: number = GOLD_MINE_COUNT): void {
        if (this.destroyed || !Number.isFinite(cx) || !Number.isFinite(cy)) return;
        const snapshot = this.context.state.getSnapshot();
        const mult = MapGenerationSystem.resolveResourceMultiplier(snapshot.mapPreset);
        const safeCount = Number.isFinite(count) ? count : GOLD_MINE_COUNT;
        const adjustedCount = Math.max(2, Math.floor(safeCount * mult));
        const innerRadius = 100;
        const outerRadius = 280;
        const isInfinite = snapshot.mapMode === MapMode.INFINITE;
        const mapW = snapshot.mapWidth;
        const mapH = snapshot.mapHeight;
        const terrain = this.context.systems.getTerrainSystem();
        const factory = this.context.systems.getEntityFactory();

        for (let i = 0; i < adjustedCount; i++) {
            // S5: retry a few jittered samples before skipping this node so gold
            // never lands on water, steep slopes, or invalid terrain.
            let placed = false;
            for (let attempt = 0; attempt < 15 && !placed; attempt++) {
                const angle = (i / adjustedCount) * Math.PI * 2 + this.rng() * 0.75;
                const dist = innerRadius + this.rng() * (outerRadius - innerRadius);
                const tx = cx + Math.cos(angle) * dist;
                const ty = cy + Math.sin(angle) * dist;

                if (!(isInfinite || (tx > 50 && tx < mapW - 50 && ty > 50 && ty < mapH - 50))) continue;

                const height = terrain.getHeightAt(tx, ty);
                if (!isTerrainValid(height) || height < TERRAIN_CONFIG.WATER_LEVEL) continue;

                const slopeInfo = terrain.getSlopeAt(tx, ty);
                if (!slopeInfo.isBuildable) continue;

                const biome = terrain.getBiomeAt(tx, ty);
                if (biome === 'deep' || biome === 'stone') continue;

                factory.spawnGoldMine(tx, ty);
                placed = true;
            }
        }
    }

    /**
     * Tear down map-generation Graphics objects and abort any in-flight async work.
     * Safe to call multiple times or from scene SHUTDOWN.
     */
    public destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        const events = this.context.events ?? this.context.scene?.events;
        events?.off?.(SHUTDOWN_EVENT, this.onSceneShutdown);
        this.borderGraphics?.destroy?.();
        this.gridGraphics?.destroy?.();
        this.fertileGraphics?.destroy?.();
        this.borderGraphics = null;
        this.gridGraphics = null;
        this.fertileGraphics = null;
    }
}
