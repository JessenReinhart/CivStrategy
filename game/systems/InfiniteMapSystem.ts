
import Phaser from 'phaser';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { CHUNK_SIZE, TERRAIN_CONFIG } from '../../constants';
import { toIso, toCartesian } from '../utils/iso';
import { chunkSeed } from '../utils/seed';
import { MapGenerationSystem } from './MapGenerationSystem';

export class InfiniteMapSystem {
    private readonly context: GameContext<MainScene>;
    private generatedChunks: Set<string> = new Set();
    private lastUpdate = 0;

    constructor(ctx: GameContext<MainScene> | MainScene) {
        this.context = normalizeGameContext(ctx);
        this.update();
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

        const treeCount = rng.between(4, 12);
        for (let i = 0; i < treeCount; i++) {
            const tx = startX + rng.between(20, CHUNK_SIZE - 20);
            const ty = startY + rng.between(20, CHUNK_SIZE - 20);
            // Don't spawn on top of initial spawn area
            if (Phaser.Math.Distance.Between(tx, ty, 400, 400) <= 300) continue;

            // Gate tree spawning: skip water and invalid biomes (density 0)
            const height = this.context.systems.getTerrainSystem().getHeightAt(tx, ty);
            if (height < TERRAIN_CONFIG.WATER_LEVEL) continue;

            const biome = this.context.systems.getTerrainSystem().getBiomeAt(tx, ty);
            const density = MapGenerationSystem.TREE_DENSITY[biome] ?? 0;
            if (density <= 0 || rng.frac() >= density) continue;

            this.context.systems.getEntityFactory().spawnTree(tx, ty);
        }

        if (rng.frac() < 0.2) {
            const ax = startX + rng.between(50, CHUNK_SIZE - 50);
            const ay = startY + rng.between(50, CHUNK_SIZE - 50);
            if (Phaser.Math.Distance.Between(ax, ay, 400, 400) > 400) {
                // Delegate to AnimalSystem for species-aware spawning
                this.context.systems.getAnimalSystem().spawnAnimal(ax, ay);
            }
        }

        if (rng.frac() < 0.08) {
            const fx = startX + CHUNK_SIZE / 2;
            const fy = startY + CHUNK_SIZE / 2;
            const radius = rng.between(80, 150);
            this.context.scene.fertileZones.push(new Phaser.Geom.Circle(fx, fy, radius));

            // Draw fertile zone
            const fGfx = this.context.scene.add.graphics();
            fGfx.setDepth(-9500);
            const iso = toIso(fx, fy);
            fGfx.fillStyle(0x3e2723, 0.06);
            fGfx.fillEllipse(iso.x, iso.y, radius * 2, radius);
        }
    }
}
