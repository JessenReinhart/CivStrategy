import Phaser from 'phaser';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import {
    computeInfiniteMeadowLayers,
    isInfiniteFertileSpotValid,
    isInfiniteGoldMineSpotValid,
    isInfiniteWildlifeSpotValid,
    shouldGenerateChunkGoldDeposit,
} from '../runtime/InfiniteChunkModel';
import { CHUNK_SIZE, TERRAIN_CONFIG } from '../../constants';
import { toCartesianInto, toIsoInto, type Point2D } from '../utils/iso';
import { chunkSeed } from '../utils/seed';
import { isTerrainValid } from '../utils/terrain';
import { MapGenerationSystem } from './MapGenerationSystem';

// Safe 53-bit integer packing for chunk coordinates in [-1,048,576, +1,048,575]
const CHUNK_KEY_OFFSET = 0x100000;
const CHUNK_KEY_STRIDE = 0x200000;
const SPAWN_TREE_EXCLUSION_SQ = 300 * 300;
const SPAWN_WILDLIFE_EXCLUSION_SQ = 400 * 400;

function isChunkCoordPackable(c: number): boolean {
    return Number.isInteger(c) && c >= -CHUNK_KEY_OFFSET && c < CHUNK_KEY_OFFSET;
}

function packChunkKey(cx: number, cy: number): number {
    return (cx + CHUNK_KEY_OFFSET) * CHUNK_KEY_STRIDE + (cy + CHUNK_KEY_OFFSET);
}

export class InfiniteMapSystem {
    private readonly context: GameContext<MainScene>;
    private readonly generatedChunks: Set<number> = new Set();
    private readonly fertileGraphics: Phaser.GameObjects.Graphics[] = [];
    private readonly cartesianScratch: Point2D = { x: 0, y: 0 };
    private readonly isoScratch: Point2D = { x: 0, y: 0 };
    private lastUpdate = -500;
    private lastChunkX = Number.NaN;
    private lastChunkY = Number.NaN;
    private destroyed = false;

    private readonly handleSceneShutdown = (): void => {
        this.destroy();
    };

    constructor(ctx: GameContext<MainScene> | MainScene) {
        this.context = normalizeGameContext(ctx);
        this.context.scene?.events?.once?.('shutdown', this.handleSceneShutdown);
        this.update();
    }

    public getGeneratedChunkCount(): number {
        return this.generatedChunks.size;
    }

    public hasGeneratedChunk(cx: number, cy: number): boolean {
        if (!isChunkCoordPackable(cx) || !isChunkCoordPackable(cy)) return false;
        return this.generatedChunks.has(packChunkKey(cx, cy));
    }

    public update(): void {
        if (this.destroyed) return;
        const now = this.context.scene.time?.now;
        if (typeof now !== 'number' || !Number.isFinite(now)) return;
        if (now >= this.lastUpdate && now - this.lastUpdate < 500) return; // Only check chunks twice a second

        const cam = this.context.scene.cameras?.main;
        const worldView = cam?.worldView;
        if (!worldView || !Number.isFinite(worldView.centerX) || !Number.isFinite(worldView.centerY)) {
            return;
        }
        this.lastUpdate = now;

        // Convert Camera Center (Iso) to Logic (Cartesian) without per-tick allocation
        const center = toCartesianInto(this.cartesianScratch, worldView.centerX, worldView.centerY);

        const chunkX = Math.floor(center.x / CHUNK_SIZE);
        const chunkY = Math.floor(center.y / CHUNK_SIZE);
        if (!Number.isFinite(chunkX) || !Number.isFinite(chunkY)) return;

        // Stationary-chunk fast path: skip 5x5 scan when camera stayed in the same chunk
        if (chunkX === this.lastChunkX && chunkY === this.lastChunkY) return;
        this.lastChunkX = chunkX;
        this.lastChunkY = chunkY;

        // Range for immediate generation
        for (let y = chunkY - 2; y <= chunkY + 2; y++) {
            for (let x = chunkX - 2; x <= chunkX + 2; x++) {
                this.generateChunk(x, y);
            }
        }
    }

    /**
     * Idempotent teardown: detach SHUTDOWN listener, destroy fertile-meadow
     * Graphics objects created by streamed chunks, and clear chunk state.
     */
    public destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.context.scene?.events?.off?.('shutdown', this.handleSceneShutdown);
        for (let i = 0; i < this.fertileGraphics.length; i++) {
            this.fertileGraphics[i]?.destroy?.();
        }
        this.fertileGraphics.length = 0;
        this.generatedChunks.clear();
        this.lastUpdate = -500;
        this.lastChunkX = Number.NaN;
        this.lastChunkY = Number.NaN;
    }

    private generateChunk(cx: number, cy: number): void {
        if (!isChunkCoordPackable(cx) || !isChunkCoordPackable(cy)) return;
        const key = packChunkKey(cx, cy);
        if (this.generatedChunks.has(key)) return;
        this.generatedChunks.add(key);

        const startX = cx * CHUNK_SIZE;
        const startY = cy * CHUNK_SIZE;

        const seed = chunkSeed(this.context.state.getSnapshot().mapSeed, cx, cy);
        const rng = new Phaser.Math.RandomDataGenerator([seed.toString()]);
        const terrain = this.context.systems.getTerrainSystem();
        const entityFactory = this.context.systems.getEntityFactory();

        const treeCount = rng.between(4, 12);
        for (let i = 0; i < treeCount; i++) {
            const tx = startX + rng.between(20, CHUNK_SIZE - 20);
            const ty = startY + rng.between(20, CHUNK_SIZE - 20);
            // Don't spawn on top of initial spawn area
            const tdx = tx - 400;
            const tdy = ty - 400;
            if (tdx * tdx + tdy * tdy <= SPAWN_TREE_EXCLUSION_SQ) continue;

            // Gate tree spawning: skip water and invalid biomes (density 0)
            const height = terrain.getHeightAt(tx, ty);
            if (!isTerrainValid(height) || height < TERRAIN_CONFIG.WATER_LEVEL) continue;

            const biome = terrain.getBiomeAt(tx, ty);
            const density = MapGenerationSystem.getTreeDensity(biome);
            if (density <= 0 || rng.frac() >= density) continue;

            entityFactory.spawnTree(tx, ty);
        }

        if (rng.frac() < 0.2) {
            const ax = startX + rng.between(50, CHUNK_SIZE - 50);
            const ay = startY + rng.between(50, CHUNK_SIZE - 50);
            const adx = ax - 400;
            const ady = ay - 400;
            if (
                adx * adx + ady * ady > SPAWN_WILDLIFE_EXCLUSION_SQ &&
                isInfiniteWildlifeSpotValid(ax, ay, terrain)
            ) {
                // Delegate to AnimalSystem for species-aware spawning
                this.context.systems.getAnimalSystem().spawnAnimal(ax, ay);
            }
        }

        if (rng.frac() < 0.08) {
            const fx = startX + CHUNK_SIZE / 2;
            const fy = startY + CHUNK_SIZE / 2;
            if (isInfiniteFertileSpotValid(fx, fy, terrain)) {
                const radius = rng.between(80, 150);
                this.context.scene.fertileZones.push(new Phaser.Geom.Circle(fx, fy, radius));

                // Draw layered organic arable meadow and track for SHUTDOWN cleanup
                const fGfx = this.context.scene.add.graphics();
                this.fertileGraphics.push(fGfx);
                fGfx.setDepth(-9500);
                const iso = toIsoInto(this.isoScratch, fx, fy);
                const layers = computeInfiniteMeadowLayers(radius);
                for (let i = 0; i < layers.length; i++) {
                    const layer = layers[i];
                    fGfx.fillStyle(layer.color, layer.alpha);
                    fGfx.fillEllipse(iso.x, iso.y, layer.width, layer.height);
                }
            }
        }

        // Outer-chunk frontier gold veins for Phase 7 satellite mining settlements
        if (shouldGenerateChunkGoldDeposit(cx, cy, rng.frac())) {
            const veinCount = rng.frac() < 0.35 ? 2 : 1;
            const anchorX = startX + rng.between(80, CHUNK_SIZE - 80);
            const anchorY = startY + rng.between(80, CHUNK_SIZE - 80);

            if (isInfiniteGoldMineSpotValid(anchorX, anchorY, terrain)) {
                entityFactory.spawnGoldMine(anchorX, anchorY);
                if (veinCount > 1) {
                    const vx = anchorX + rng.between(-64, 64);
                    const vy = anchorY + rng.between(-64, 64);
                    if (isInfiniteGoldMineSpotValid(vx, vy, terrain)) {
                        entityFactory.spawnGoldMine(vx, vy);
                    }
                }
            }
        }
    }
}
