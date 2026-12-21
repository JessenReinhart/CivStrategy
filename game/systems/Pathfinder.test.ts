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

describe('Pathfinder LOS fast-path, LRU cache, iterative JPS, and budgeted queue', () => {
    it('takes the direct LOS fast-path without invoking JPS when unobstructed', () => {
        const pathfinder = new Pathfinder(640, 640);
        pathfinder.beginFrame();

        const start = { x: 42, y: 58 } as never;
        const end = { x: 518, y: 492 } as never;
        const path = pathfinder.findPath(start, end);

        expect(path).toHaveLength(2);
        expect(path[0]).toEqual({ x: 42, y: 58 });
        expect(path[1]).toEqual({ x: 518, y: 492 });
        expect(pathfinder.frameStats.jpsCalls).toBe(0);
    });

    it('routes around obstacles with iterative JPS, caches the route, and invalidates on markGrid', () => {
        const pathfinder = new Pathfinder(640, 640);
        // Vertical wall at x=320 leaving a gap at the bottom
        for (let y = 32; y <= 448; y += 32) {
            pathfinder.markGrid(320, y, 32, 32, true);
        }

        pathfinder.beginFrame();
        const p1 = pathfinder.findPath({ x: 80, y: 120 } as never, { x: 520, y: 120 } as never);
        expect(p1.length).toBeGreaterThan(2);
        expect(p1[0]).toEqual({ x: 80, y: 120 });
        expect(p1[p1.length - 1]).toEqual({ x: 520, y: 120 });
        expect(pathfinder.frameStats.jpsCalls).toBe(1);
        expect(pathfinder.getCacheStats().pathCaches).toBe(1);

        // Second query in the same start/end cells with different sub-cell pixel offsets hits cache
        const p2 = pathfinder.findPath({ x: 86, y: 124 } as never, { x: 516, y: 118 } as never);
        expect(p2.length).toBe(p1.length);
        expect(p2[0]).toEqual({ x: 86, y: 124 });
        expect(p2[p2.length - 1]).toEqual({ x: 516, y: 118 });
        expect(pathfinder.frameStats.jpsCalls).toBe(1);

        // Mutating the grid clears the path cache
        pathfinder.markGrid(320, 128, 32, 32, false);
        expect(pathfinder.getCacheStats().pathCaches).toBe(0);
    });

    it('supports O(1) queue processing, in-place cancellation, and budget caps', () => {
        const pathfinder = new Pathfinder(640, 640);
        const results: number[] = [];

        const id1 = pathfinder.requestPath({ x: 40, y: 40 } as never, { x: 300, y: 40 } as never, () => results.push(1));
        const id2 = pathfinder.requestPath({ x: 40, y: 80 } as never, { x: 300, y: 80 } as never, () => results.push(2));
        pathfinder.requestPath({ x: 40, y: 120 } as never, { x: 300, y: 120 } as never, () => results.push(3));

        expect(id1).toBeGreaterThanOrEqual(0);
        expect(pathfinder.getCacheStats().queueSize).toBe(3);

        pathfinder.cancelRequest(id2);
        expect(pathfinder.getCacheStats().queueSize).toBe(2);

        pathfinder.processQueueBudgeted(1, 50);
        expect(results).toEqual([1]);
        expect(pathfinder.getCacheStats().queueSize).toBe(1);

        pathfinder.processQueueBudgeted(5, 50);
        expect(results).toEqual([1, 3]);
        expect(pathfinder.getCacheStats().queueSize).toBe(0);
    });
});

describe('Pathfinder zero-alloc flow queries, dirty-checked invalidation, and teardown (#859)', () => {
    it('getFlowDirectionInto writes normalized directions in-place and matches getFlowDirection', () => {
        const pathfinder = new Pathfinder(320, 320);
        const flowField = pathfinder.generateFlowField(272, 272);
        const out = { x: -99, y: -99 };

        // Valid cell
        const allocDir = pathfinder.getFlowDirection(flowField, 48, 48);
        expect(allocDir).not.toBeNull();
        expect(pathfinder.getFlowDirectionInto(flowField, 48, 48, out)).toBe(true);
        expect(out.x).toBeCloseTo(allocDir!.x, 6);
        expect(out.y).toBeCloseTo(allocDir!.y, 6);

        // Destination cell returns (0, 0)
        expect(pathfinder.getFlowDirectionInto(flowField, 272, 272, out)).toBe(true);
        expect(out).toEqual({ x: 0, y: 0 });

        // Out-of-bounds and blocked cells return false
        expect(pathfinder.getFlowDirectionInto(flowField, -10, 48, out)).toBe(false);
        pathfinder.markGrid(48, 48, 32, 32, true);
        expect(pathfinder.getFlowDirectionInto(flowField, 48, 48, out)).toBe(false);

        // Auto-refreshes stale flowField.version for a still-walkable cell
        const expectedVersion = pathfinder.getCacheStats().gridVersion;
        expect(pathfinder.getFlowDirectionInto(flowField, 96, 48, out)).toBe(true);
        expect(flowField.version).toBe(expectedVersion);
    });

    it('skips redundant cache invalidation in updateTerrainCosts and applyWaterMask when nothing changed', () => {
        const pathfinder = new Pathfinder(256, 256);
        const terrain = {
            getBiomeAt: () => 'grass',
            getRoadSpeedMultiplierAt: () => 1.0,
        };

        // Initial grid is already flat grass (PATHFINDER_COST_SCALE = 20): no-op update preserves caches
        pathfinder.generateFlowField(200, 200);
        const v0 = pathfinder.getCacheStats().gridVersion;
        pathfinder.updateTerrainCosts(terrain);
        expect(pathfinder.getCacheStats().gridVersion).toBe(v0);
        expect(pathfinder.getCacheStats().flowFieldCaches).toBe(1);

        // Applying an all-land water mask changes nothing
        pathfinder.applyWaterMask(() => 0.8, 0.3);
        expect(pathfinder.getCacheStats().gridVersion).toBe(v0);
        expect(pathfinder.getCacheStats().flowFieldCaches).toBe(1);

        // Introducing actual water cells invalidates once; repeating the same mask is a no-op
        pathfinder.applyWaterMask((wx) => (wx < 64 ? 0.1 : 0.8), 0.3);
        const v1 = pathfinder.getCacheStats().gridVersion;
        expect(v1).toBe(v0 + 1);
        expect(pathfinder.getCacheStats().flowFieldCaches).toBe(0);

        pathfinder.generateFlowField(200, 200);
        pathfinder.applyWaterMask((wx) => (wx < 64 ? 0.1 : 0.8), 0.3);
        expect(pathfinder.getCacheStats().gridVersion).toBe(v1);
        expect(pathfinder.getCacheStats().flowFieldCaches).toBe(1);
    });

    it('restores base terrain costs when roads decay back to 1.0 in syncRoadCosts', () => {
        const pathfinder = new Pathfinder(256, 128);
        let roadActive = true;
        const terrain = {
            getBiomeAt: () => 'grass',
            getRoadSpeedMultiplierAt: (_wx: number, wy: number) => (roadActive && wy < 32 ? 1.22 : 1.0),
        };

        pathfinder.updateTerrainCosts(terrain);
        expect(pathfinder.getCellCost(16, 16)).toBeLessThan(PATHFINDER_COST_SCALE);

        roadActive = false;
        expect(pathfinder.syncRoadCosts(terrain)).toBe(true);
        expect(pathfinder.getCellCost(16, 16)).toBe(PATHFINDER_COST_SCALE);
        expect(pathfinder.syncRoadCosts(terrain)).toBe(false);
    });

    it('clears queued callbacks and caches cleanly on clearQueue() and destroy()', () => {
        const pathfinder = new Pathfinder(320, 320);
        pathfinder.markGrid(160, 160, 32, 32, true);
        pathfinder.generateFlowField(272, 272);
        pathfinder.findPath({ x: 48, y: 160 } as never, { x: 272, y: 160 } as never);
        expect(pathfinder.getCacheStats().flowFieldCaches).toBe(1);
        expect(pathfinder.getCacheStats().pathCaches).toBe(1);

        const cb = vi.fn();
        pathfinder.requestPath({ x: 32, y: 32 } as never, { x: 272, y: 32 } as never, cb);
        expect(pathfinder.getCacheStats().queueSize).toBe(1);

        pathfinder.destroy();
        expect(pathfinder.getCacheStats().queueSize).toBe(0);
        expect(pathfinder.getCacheStats().flowFieldCaches).toBe(0);
        expect(pathfinder.getCacheStats().pathCaches).toBe(0);

        pathfinder.processQueueBudgeted(10, 50);
        expect(cb).not.toHaveBeenCalled();
    });

    it('guards non-finite inputs in findPath, generateFlowField, markGrid, and processQueueBudgeted', () => {
        const pathfinder = new Pathfinder(320, 320);
        const v0 = pathfinder.getCacheStats().gridVersion;

        // markGrid ignores non-finite or negative dimensions without invalidating caches
        pathfinder.markGrid(Number.NaN, 160, 32, 32, true);
        pathfinder.markGrid(160, 160, -10, 32, true);
        pathfinder.markGrid(160, 160, 32, Number.POSITIVE_INFINITY, true);
        expect(pathfinder.getCacheStats().gridVersion).toBe(v0);

        // findPath returns [] cleanly without polluting pathCache with NaN keys
        expect(pathfinder.findPath({ x: Number.NaN, y: 64 } as never, { x: 256, y: 64 } as never)).toEqual([]);
        expect(pathfinder.findPath({ x: 64, y: 64 } as never, { x: 256, y: Number.POSITIVE_INFINITY } as never)).toEqual([]);
        expect(pathfinder.getCacheStats().pathCaches).toBe(0);

        // generateFlowField falls back to in-bounds cell instead of caching under NaN key
        const ff = pathfinder.generateFlowField(Number.NaN, Number.POSITIVE_INFINITY);
        expect(ff.targetX).toBe(0);
        expect(ff.targetY).toBe(0);
        expect(pathfinder.getCacheStats().flowFieldCaches).toBe(1);
        const ffAgain = pathfinder.generateFlowField(0, 0);
        expect(ffAgain).toBe(ff);

        // processQueueBudgeted ignores NaN / non-positive budgets without draining requests
        const cb = vi.fn();
        pathfinder.requestPath({ x: 32, y: 32 } as never, { x: 272, y: 32 } as never, cb);
        pathfinder.processQueueBudgeted(Number.NaN, 50);
        pathfinder.processQueueBudgeted(0, 50);
        expect(cb).not.toHaveBeenCalled();
        expect(pathfinder.getCacheStats().queueSize).toBe(1);

        pathfinder.processQueueBudgeted(1, 50);
        expect(cb).toHaveBeenCalledTimes(1);
    });

    it('guards prototype biome/season lookups, invalid constructor/waterMask args, large-building flow targets, saddle-point fallback, and invalid queue callbacks', () => {
        // Non-finite / non-positive constructor dimensions fall back safely
        const fallbackPf = new Pathfinder(Number.NaN, -100);
        expect(fallbackPf.isBlocked(48, 48)).toBe(false);
        expect(fallbackPf.getCellCost(48, 48)).toBe(PATHFINDER_COST_SCALE);

        const pathfinder = new Pathfinder(320, 320);

        // Prototype keys for biome and season never throw or write 0-cost cells
        expect(() =>
            pathfinder.updateTerrainCosts(
                {
                    getBiomeAt: () => 'toString',
                    getRoadSpeedMultiplierAt: () => Number.NaN,
                },
                'constructor' as never,
            ),
        ).not.toThrow();
        expect(pathfinder.getCellCost(48, 48)).toBe(PATHFINDER_COST_SCALE);

        // Nullish terrainSystem in updateTerrainCosts and syncRoadCosts is a safe no-op
        expect(() => pathfinder.updateTerrainCosts(null as never)).not.toThrow();
        expect(pathfinder.syncRoadCosts(null as never)).toBe(false);

        // applyWaterMask ignores non-finite waterLevel and NaN heights
        const vBeforeWater = pathfinder.getCacheStats().gridVersion;
        pathfinder.applyWaterMask(() => 0, Number.NaN);
        expect(pathfinder.getCacheStats().gridVersion).toBe(vBeforeWater);
        pathfinder.applyWaterMask(() => Number.NaN, 0.5);
        expect(pathfinder.isBlocked(48, 48)).toBe(false);

        // Large 5x5 blocked building (160x160 centered at 160,160): all 8 immediate neighbors of center are blocked
        pathfinder.markGrid(160, 160, 160, 160, true);
        const ff = pathfinder.generateFlowField(160, 160);
        const marchDir = pathfinder.getFlowDirection(ff, 16, 16);
        expect(marchDir).not.toBeNull();
        expect(Math.hypot(marchDir!.x, marchDir!.y)).toBeCloseTo(1, 5);
        expect(marchDir!.x).toBeGreaterThan(0);

        // Saddle-point bilinear cancellation falls back to primary cell direction instead of returning false
        const saddlePf = new Pathfinder(128, 128);
        const cols = 4;
        const rows = 4;
        const dirX = new Int8Array(cols * rows);
        const dirY = new Int8Array(cols * rows);
        // Cell (1,1) points east (+1, 0), cell (2,1) points west (-1, 0) -> midpoint x=64, y=48 cancels bx to 0
        dirX[1 * cols + 1] = 1;
        dirX[1 * cols + 2] = -1;
        const out = { x: 0, y: 0 };
        expect(saddlePf.getFlowDirectionInto({ dirX, dirY, cols, rows }, 63.9999, 48, out)).toBe(true);
        expect(out.x).toBeCloseTo(1, 3);
        expect(out.y).toBeCloseTo(0, 3);

        // Mismatched dimensions or non-finite query coords return false cleanly
        expect(saddlePf.getFlowDirectionInto({ dirX: new Int8Array(1), dirY: new Int8Array(1), cols: 1, rows: 1 }, 48, 48, out)).toBe(false);
        expect(saddlePf.getFlowDirectionInto({ dirX, dirY, cols, rows }, Number.NaN, 48, out)).toBe(false);
        expect(saddlePf.getFlowDirectionInto(null as never, 48, 48, out)).toBe(false);

        // Out-of-bounds findPath start/end still uses LOS fast-path cleanly
        const openPf = new Pathfinder(320, 320);
        openPf.beginFrame();
        const clampedPath = openPf.findPath({ x: -20, y: 48 } as never, { x: 350, y: 48 } as never);
        expect(clampedPath).toHaveLength(2);
        expect(clampedPath[0]).toEqual({ x: 0, y: 48 });
        expect(clampedPath[1]).toEqual({ x: 319, y: 48 });
        expect(openPf.frameStats.jpsCalls).toBe(0);

        // hasLineOfSight & prunePath guard nullish / non-finite inputs
        expect(openPf.hasLineOfSight(null as never, { x: 48, y: 48 } as never)).toBe(false);
        expect(openPf.hasLineOfSight({ x: Number.NaN, y: 48 } as never, { x: 48, y: 48 } as never)).toBe(false);
        expect(openPf.prunePath(null as never)).toEqual([]);

        // requestPath rejects non-function callbacks without breaking queue processing
        expect(openPf.requestPath({ x: 32, y: 32 } as never, { x: 128, y: 32 } as never, null as never)).toBe(-1);
        expect(openPf.getCacheStats().queueSize).toBe(0);
    });
});
