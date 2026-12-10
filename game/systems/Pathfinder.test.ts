import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => {
    class Vector2 {
        constructor(public x: number, public y: number) {}
    }

    return {
        default: {
            Math: {
                Vector2,
                Clamp: (value: number, min: number, max: number) => Math.min(max, Math.max(min, value)),
            },
        },
    };
});

import { Pathfinder, PATHFINDER_COST_SCALE, computeRoadCostFactor } from './Pathfinder';

describe('Pathfinder flow-field generation', () => {
    it('refreshes an active shared flow field after the building grid changes', () => {
        const pathfinder = new Pathfinder(320, 320);
        const flowField = pathfinder.generateFlowField(272, 272);
        const initialVersion = pathfinder.getCacheStats().gridVersion;

        expect(flowField.version).toBe(initialVersion);
        expect(pathfinder.getFlowDirection(flowField, 48, 48)).not.toBeNull();

        pathfinder.markGrid(160, 160, 32, 32, true);
        const blockedVersion = pathfinder.getCacheStats().gridVersion;
        const generatedBeforeRefresh = pathfinder.flowFieldsGenerated;

        expect(blockedVersion).toBe(initialVersion + 1);
        expect(flowField.version).toBe(initialVersion);

        expect(pathfinder.getFlowDirection(flowField, 48, 48)).not.toBeNull();
        expect(pathfinder.flowFieldsGenerated).toBe(generatedBeforeRefresh + 1);
        expect(flowField.version).toBe(blockedVersion);

        pathfinder.markGrid(160, 160, 32, 32, true);
        expect(pathfinder.getCacheStats().gridVersion).toBe(blockedVersion);

        pathfinder.markGrid(160, 160, 32, 32, false);
        const reopenedVersion = pathfinder.getCacheStats().gridVersion;
        const generatedBeforeReopenRefresh = pathfinder.flowFieldsGenerated;

        expect(reopenedVersion).toBe(blockedVersion + 1);
        expect(pathfinder.getFlowDirection(flowField, 48, 48)).not.toBeNull();
        expect(pathfinder.flowFieldsGenerated).toBe(generatedBeforeReopenRefresh + 1);
        expect(flowField.version).toBe(reopenedVersion);
    });

    it('preserves fine-grained biome and emergent road tier costs without collapsing to integer 1', () => {
        expect(computeRoadCostFactor(1.0)).toBe(1.0);
        expect(computeRoadCostFactor(1.05)).toBeLessThan(1.0);
        expect(computeRoadCostFactor(1.12)).toBeLessThan(computeRoadCostFactor(1.05));
        expect(computeRoadCostFactor(1.22)).toBeLessThan(computeRoadCostFactor(1.12));

        const pathfinder = new Pathfinder(256, 128);
        pathfinder.updateTerrainCosts({
            getBiomeAt: (wx) => {
                if (wx < 32) return 'sand';
                if (wx < 160) return 'grass';
                return 'forest';
            },
            isRiverAt: (wx) => wx >= 224,
            getRoadSpeedMultiplierAt: (wx) => {
                if (wx >= 64 && wx < 96) return 1.05;  // worn trail
                if (wx >= 96 && wx < 128) return 1.12; // dirt road
                if (wx >= 128 && wx < 160) return 1.22; // paved road
                return 1.0;
            },
        });

        const sandCost = pathfinder.getCellCost(16, 16);
        const grassCost = pathfinder.getCellCost(48, 16);
        const trailCost = pathfinder.getCellCost(80, 16);
        const dirtCost = pathfinder.getCellCost(112, 16);
        const pavedCost = pathfinder.getCellCost(144, 16);
        const forestCost = pathfinder.getCellCost(176, 16);
        const riverCost = pathfinder.getCellCost(240, 16);

        expect(grassCost).toBe(PATHFINDER_COST_SCALE);
        expect(sandCost).toBeLessThan(grassCost);
        expect(forestCost).toBeGreaterThan(grassCost);
        expect(riverCost).toBeGreaterThan(forestCost);
        expect(trailCost).toBeLessThan(grassCost);
        expect(dirtCost).toBeLessThan(trailCost);
        expect(pavedCost).toBeLessThan(dirtCost);
    });

    it('routes flow-field armies onto an adjacent paved road corridor and only invalidates on actual road changes', () => {
        const pathfinder = new Pathfinder(512, 160);
        let pavedCorridorActive = false;

        const terrain = {
            getBiomeAt: () => 'grass',
            getRoadSpeedMultiplierAt: (_wx: number, wy: number) => (
                pavedCorridorActive && wy >= 32 && wy < 64 ? 1.22 : 1.0
            ),
        };

        pathfinder.updateTerrainCosts(terrain);
        const versionAfterInit = pathfinder.getCacheStats().gridVersion;

        // No-op road sync must not bump gridVersion or thrash flow fields
        expect(pathfinder.syncRoadCosts(terrain)).toBe(false);
        expect(pathfinder.getCacheStats().gridVersion).toBe(versionAfterInit);

        // Activate a paved avenue along row gy=1 (y in [32, 64))
        pavedCorridorActive = true;
        expect(pathfinder.syncRoadCosts(terrain)).toBe(true);
        const versionAfterRoad = pathfinder.getCacheStats().gridVersion;
        expect(versionAfterRoad).toBe(versionAfterInit + 1);

        // Repeat sync with identical roads is a no-op
        expect(pathfinder.syncRoadCosts(terrain)).toBe(false);
        expect(pathfinder.getCacheStats().gridVersion).toBe(versionAfterRoad);

        // Army marching east from (48, 80) (row gy=2) toward (464, 80) should steer north onto the paved avenue (gy=1)
        const flowField = pathfinder.generateFlowField(464, 80);
        const dir = pathfinder.getFlowDirection(flowField, 48, 80);
        expect(dir).not.toBeNull();
        expect(dir!.x).toBeGreaterThan(0);
        expect(dir!.y).toBeLessThan(0);
    });
});
