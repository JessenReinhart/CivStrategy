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
import { toIso } from '../utils/iso';
import { randomBetween } from '../utils/seededRandom';
import { isTerrainValid } from '../utils/terrain';

export class MapGenerationSystem {
    private readonly context: GameContext<MainScene>;
    private rng: () => number;

    constructor(ctx: GameContext<MainScene> | MainScene, rng?: () => number) {
        this.context = normalizeGameContext(ctx);
        this.rng = rng ?? Math.random;
    }

    createEnvironment() {
        const p1 = toIso(0, 0);
        const p2 = toIso(this.context.state.getSnapshot().mapWidth, 0);
        const p3 = toIso(this.context.state.getSnapshot().mapWidth, this.context.state.getSnapshot().mapHeight);
        const p4 = toIso(0, this.context.state.getSnapshot().mapHeight);

        const border = this.context.scene.add.graphics();
        border.lineStyle(8, 0x000000, 0.25);
        border.beginPath();
        border.moveTo(p1.x, p1.y);
        border.lineTo(p2.x, p2.y);
        border.lineTo(p3.x, p3.y);
        border.lineTo(p4.x, p4.y);
        border.closePath();
        border.strokePath();
        border.setDepth(-19000);

        const grid = this.context.scene.add.graphics();
        grid.lineStyle(1, 0x000000, 0.08);
        const gridSpacing = TILE_SIZE * 4;
        for (let x = 0; x <= this.context.state.getSnapshot().mapWidth; x += gridSpacing) {
            const gp1 = toIso(x, 0);
            const gp2 = toIso(x, this.context.state.getSnapshot().mapHeight);
            grid.moveTo(gp1.x, gp1.y);
            grid.lineTo(gp2.x, gp2.y);
        }
        for (let y = 0; y <= this.context.state.getSnapshot().mapHeight; y += gridSpacing) {
            const gp1 = toIso(0, y);
            const gp2 = toIso(this.context.state.getSnapshot().mapWidth, y);
            grid.moveTo(gp1.x, gp1.y);
            grid.lineTo(gp2.x, gp2.y);
        }
        grid.strokePath();
        grid.setDepth(-9999);
    }

    generateFertileZones() {
        const snapshot = this.context.state.getSnapshot();
        const mult = MAP_PRESETS[snapshot.mapPreset]?.resourceMultiplier ?? 1.0;
        const zoneCount = Math.floor(((snapshot.mapWidth * snapshot.mapHeight) / (500 * 500)) * mult);
        const terrain = this.context.systems.getTerrainSystem();

        for (let i = 0; i < zoneCount; i++) {
            let x = 0;
            let y = 0;
            let valid = false;

            for (let attempt = 0; attempt < 6; attempt++) {
                x = randomBetween(this.rng, 150, snapshot.mapWidth - 150);
                y = randomBetween(this.rng, 150, snapshot.mapHeight - 150);
                if (!terrain || isFertileMeadowSiteValid(x, y, terrain)) {
                    valid = true;
                    break;
                }
            }

            if (!valid) continue;

            const radius = randomBetween(this.rng, 100, 180);
            this.context.scene.fertileZones.push(new Phaser.Geom.Circle(x, y, radius));
            const iso = toIso(x, y);
            const graphics = this.context.scene.add.graphics();
            graphics.setDepth(-9500);

            const layers = computeFertileMeadowVisualLayers(radius);
            for (const layer of layers) {
                graphics.fillStyle(layer.color, layer.alpha);
                graphics.fillEllipse(iso.x, iso.y, layer.width, layer.height);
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
        const mult = MAP_PRESETS[this.context.state.getSnapshot().mapPreset]?.resourceMultiplier ?? 1.0;
        const forestCount = Math.floor(((this.context.state.getSnapshot().mapWidth * this.context.state.getSnapshot().mapHeight) / (800 * 800)) * mult);
        if (forestCount <= 0) {
            this.spawnFrontierMiningOutposts();
            return;
        }

        for (let i = 0; i < forestCount; i++) {
            const fx = randomBetween(this.rng, 100, this.context.state.getSnapshot().mapWidth - 100);
            const fy = randomBetween(this.rng, 100, this.context.state.getSnapshot().mapHeight - 100);
            const fRadius = randomBetween(this.rng, 200, 450);
            const treeCount = Math.floor(fRadius * 0.4);
            for (let j = 0; j < treeCount; j++) {
                const angle = this.rng() * Math.PI * 2;
                const dist = Math.sqrt(this.rng()) * fRadius;
                const tx = fx + Math.cos(angle) * dist;
                const ty = fy + Math.sin(angle) * dist;
                if (Phaser.Math.Distance.Between(tx, ty, this.context.state.getSnapshot().mapWidth / 2, this.context.state.getSnapshot().mapHeight / 2) > 250) {
                    if (tx > 50 && tx < this.context.state.getSnapshot().mapWidth - 50 && ty > 50 && ty < this.context.state.getSnapshot().mapHeight - 50) {
                        this._trySpawnTreeAt(tx, ty);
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
                }
            }
            const animalCount = Math.floor(randomBetween(this.rng, 2, 5) * mult);
            for (let k = 0; k < animalCount; k++) {
                const angle = this.rng() * Math.PI * 2;
                const ax = fx + Math.cos(angle) * (fRadius * 0.8);
                const ay = fy + Math.sin(angle) * (fRadius * 0.8);
                if (Phaser.Math.Distance.Between(ax, ay, this.context.state.getSnapshot().mapWidth / 2, this.context.state.getSnapshot().mapHeight / 2) > 300) {
                    if (ax > 50 && ax < this.context.state.getSnapshot().mapWidth - 50 && ay > 50 && ay < this.context.state.getSnapshot().mapHeight - 50) {
                        // S5: reject water and invalid terrain for animal spawning
                        const h = this.context.systems.getTerrainSystem().getHeightAt(ax, ay);
                        const biome = this.context.systems.getTerrainSystem().getBiomeAt(ax, ay);
                        if (isTerrainValid(h) && h >= TERRAIN_CONFIG.WATER_LEVEL && biome !== 'deep') {
                            // Pick species deterministically for seeded maps
                            const species = this.pickRandomSpecies();
                            this.context.systems.getAnimalSystem().spawnAnimal(ax, ay, species);
                        }
                    }
                }
                yield {
                    processed: i,
                    total: forestCount,
                    detail: 'Spawning wildlife',
                };
            }

            yield {
                processed: i + 1,
                total: forestCount,
                detail: 'Planting forests and spawning wildlife',
            };
        }

        // Seed outer-frontier satellite mining sites for Phase 7 realm expansion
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
        const SPECIES_WEIGHTS: { species: AnimalSpecies; weight: number }[] = [
            { species: AnimalSpecies.DEER, weight: 40 },
            { species: AnimalSpecies.RABBIT, weight: 30 },
            { species: AnimalSpecies.BOAR, weight: 20 },
            { species: AnimalSpecies.WOLF, weight: 10 },
        ];
        let cumulative = 0;
        for (const entry of SPECIES_WEIGHTS) {
            cumulative += entry.weight;
            if (roll < cumulative) return entry.species;
        }
        return AnimalSpecies.DEER;
    }

    /** Density multiplier per biome for tree spawning. Shared with InfiniteMapSystem. */
    public static readonly TREE_DENSITY: Record<string, number> = {
        deep: 0,    // water — no trees
        sand: 0,    // shore — no trees
        swamp: 0.3, // wetlands — some water-loving trees
        grass: 0.15,// sparse
        jungle: 0.9,// dense tropical canopy
        forest: 1.0,// dense
        tundra: 0.05,// sparse cold-resistant
        scrub: 0.7, // thick
        stone: 0,   // bare rock — no trees
    };

    /** Check biome at (tx,ty) and spawn tree only if the RNG passes density threshold. */
    private _trySpawnTreeAt(tx: number, ty: number): void {
        const biome = this.context.systems.getTerrainSystem().getBiomeAt(tx, ty);
        const density = MapGenerationSystem.TREE_DENSITY[biome] ?? 0;
        if (density > 0 && this.rng() < density) {
            this.context.systems.getEntityFactory().spawnTree(tx, ty);
        }
    }

    /**
     * Spawn a guaranteed cluster of trees near a faction's starting Town Center.
     * Uses RegionalResourceMapModel to guarantee a natural timber grove on valid
     * non-water terrain within Lumber Camp harvesting range without encroaching
     * on the initial building plaza.
     */
    public spawnStartingForest(cx: number, cy: number, count: number = 20): void {
        const snapshot = this.context.state.getSnapshot();
        const mult = MAP_PRESETS[snapshot.mapPreset]?.resourceMultiplier ?? 1.0;
        const adjustedCount = Math.max(5, Math.floor(count * mult));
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

        for (const pt of points) {
            factory.spawnTree(pt.x, pt.y);
        }
    }

    /**
     * Spawn outer-frontier satellite mining sites (clusters of 2-3 gold veins)
     * outside the capital settlement cluster radius so players have compelling
     * regional mining-outpost targets across the map.
     */
    public spawnFrontierMiningOutposts(): number {
        const snapshot = this.context.state.getSnapshot();
        if (snapshot.mapMode === MapMode.INFINITE) return 0;

        const mult = MAP_PRESETS[snapshot.mapPreset]?.resourceMultiplier ?? 1.0;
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
        for (const site of sites) {
            for (const vein of site.veins) {
                factory.spawnGoldMine(vein.x, vein.y);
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
        const mult = MAP_PRESETS[this.context.state.getSnapshot().mapPreset]?.resourceMultiplier ?? 1.0;
        const adjustedCount = Math.max(2, Math.floor(count * mult));
        const innerRadius = 100;
        const outerRadius = 280;
        const isInfinite = this.context.state.getSnapshot().mapMode === MapMode.INFINITE;
        const mapW = this.context.state.getSnapshot().mapWidth;
        const mapH = this.context.state.getSnapshot().mapHeight;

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

                const height = this.context.systems.getTerrainSystem().getHeightAt(tx, ty);
                if (!isTerrainValid(height) || height < TERRAIN_CONFIG.WATER_LEVEL) continue;

                const slopeInfo = this.context.systems.getTerrainSystem().getSlopeAt(tx, ty);
                if (!slopeInfo.isBuildable) continue;

                const biome = this.context.systems.getTerrainSystem().getBiomeAt(tx, ty);
                if (biome === 'deep' || biome === 'stone') continue;

                this.context.systems.getEntityFactory().spawnGoldMine(tx, ty);
                placed = true;
            }
        }
    }
}
