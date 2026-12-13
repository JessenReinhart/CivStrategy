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
import { toIso, toCartesian } from '../utils/iso';
import { chunkSeed } from '../utils/seed';
import { isTerrainValid } from '../utils/terrain';
import { MapGenerationSystem } from './MapGenerationSystem';

export class InfiniteMapSystem {
    private readonly context: GameContext<MainScene>;
    private generatedChunks: Set<string> = new Set();
    private lastUpdate = -500;

    constructor(ctx: GameContext<MainScene> | MainScene) {
        this.context = normalizeGameContext(ctx);
        this.update();
    }

    public getGeneratedChunkCount(): number {
        return this.generatedChunks.size;
    }

    public hasGeneratedChunk(cx: number, cy: number): boolean {
        return this.generatedChunks.has(`${cx},${cy}`);
    }

    public update() {
        const now = this.context.scene.time.now;
        if (now - this.lastUpdate < 500) return; // Only check chunks twice a second
        this.lastUpdate = now;

        const cam = this.context.scene.cameras.main;

        // Convert Camera Center (Iso) to Logic (Cartesian) to find the correct chunk
        const center = toCartesian(cam.worldView.centerX, cam.worldView.centerY);

        const chunkX = Math.floor(center.x / CHUNK_SIZE);
        const chunkY = Math.floor(center.y / CHUNK_SIZE);

        // Range for immediate generation
        for (let y = chunkY - 2; y <= chunkY + 2; y++) {
            for (let x = chunkX - 2; x <= chunkX + 2; x++) {
                this.generateChunk(x, y);
            }
        }
    }

    private generateChunk(cx: number, cy: number) {
        const key = `${cx},${cy}`;
        if (this.generatedChunks.has(key)) return;
        this.generatedChunks.add(key);

        const startX = cx * CHUNK_SIZE;
        const startY = cy * CHUNK_SIZE;

        const seed = chunkSeed(this.context.state.getSnapshot().mapSeed, cx, cy);
        const rng = new Phaser.Math.RandomDataGenerator([seed.toString()]);
        const terrain = this.context.systems.getTerrainSystem();

        const treeCount = rng.between(4, 12);
        for (let i = 0; i < treeCount; i++) {
            const tx = startX + rng.between(20, CHUNK_SIZE - 20);
            const ty = startY + rng.between(20, CHUNK_SIZE - 20);
            // Don't spawn on top of initial spawn area
            if (Phaser.Math.Distance.Between(tx, ty, 400, 400) <= 300) continue;

            // Gate tree spawning: skip water and invalid biomes (density 0)
            const height = terrain.getHeightAt(tx, ty);
            if (!isTerrainValid(height) || height < TERRAIN_CONFIG.WATER_LEVEL) continue;

            const biome = terrain.getBiomeAt(tx, ty);
            const density = MapGenerationSystem.TREE_DENSITY[biome] ?? 0;
            if (density <= 0 || rng.frac() >= density) continue;

            this.context.systems.getEntityFactory().spawnTree(tx, ty);
        }

        if (rng.frac() < 0.2) {
            const ax = startX + rng.between(50, CHUNK_SIZE - 50);
            const ay = startY + rng.between(50, CHUNK_SIZE - 50);
            if (
                Phaser.Math.Distance.Between(ax, ay, 400, 400) > 400 &&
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

                // Draw layered organic arable meadow
                const fGfx = this.context.scene.add.graphics();
                fGfx.setDepth(-9500);
                const iso = toIso(fx, fy);
                const layers = computeInfiniteMeadowLayers(radius);
                for (const layer of layers) {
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
                this.context.systems.getEntityFactory().spawnGoldMine(anchorX, anchorY);
                if (veinCount > 1) {
                    const vx = anchorX + rng.between(-64, 64);
                    const vy = anchorY + rng.between(-64, 64);
                    if (isInfiniteGoldMineSpotValid(vx, vy, terrain)) {
                        this.context.systems.getEntityFactory().spawnGoldMine(vx, vy);
                    }
                }
            }
        }
    }
}
