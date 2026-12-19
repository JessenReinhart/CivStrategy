import { describe, expect, it } from 'vitest';
import { computeRepairTick, getRepairShortfall, REPAIR_DURATION_MS } from './buildingRepair';

const COST = { wood: 100, food: 0, gold: 50 };

describe('computeRepairTick', () => {
    it('is a no-op once the building is already at full HP', () => {
        const result = computeRepairTick({
            hp: 200, maxHp: 200, cost: COST,
            resources: { wood: 1000, food: 1000, gold: 1000 },
            deltaMs: 1000,
        });

        expect(result.hpDelta).toBe(0);
        expect(result.complete).toBe(true);
        expect(result.resourceStarved).toBe(false);
    });

    it('restores HP proportional to elapsed time when resources are plentiful', () => {
        const result = computeRepairTick({
            hp: 0, maxHp: 200, cost: COST,
            resources: { wood: 1000, food: 1000, gold: 1000 },
            deltaMs: REPAIR_DURATION_MS / 2,
        });

        // Half the repair duration elapsed -> half the missing HP restored.
        expect(result.hpDelta).toBeCloseTo(100, 5);
        expect(result.resourceDelta.wood).toBeCloseTo(50, 5);
        expect(result.resourceDelta.gold).toBeCloseTo(25, 5);
        expect(result.complete).toBe(false);
        expect(result.resourceStarved).toBe(false);
    });

    it('never restores more HP than is missing, even with a huge deltaMs', () => {
        const result = computeRepairTick({
            hp: 180, maxHp: 200, cost: COST,
            resources: { wood: 1000, food: 1000, gold: 1000 },
            deltaMs: REPAIR_DURATION_MS * 10,
        });

        expect(result.hpDelta).toBeCloseTo(20, 5);
        expect(result.complete).toBe(true);
    });

    it('scales progress down (not to zero) when only one resource is short', () => {
        const result = computeRepairTick({
            hp: 0, maxHp: 200, cost: COST,
            // Full repair would need 100 wood; only 25 available -> 25% progress.
            resources: { wood: 25, food: 1000, gold: 1000 },
            deltaMs: REPAIR_DURATION_MS,
        });

        expect(result.hpDelta).toBeCloseTo(50, 5); // 25% of the missing 200 HP
        expect(result.resourceDelta.wood).toBeCloseTo(25, 5);
        expect(result.resourceStarved).toBe(true);
        expect(result.complete).toBe(false);
    });

    it('makes no progress and does not throw when a required resource is fully exhausted', () => {
        const result = computeRepairTick({
            hp: 0, maxHp: 200, cost: COST,
            resources: { wood: 0, food: 0, gold: 1000 },
            deltaMs: REPAIR_DURATION_MS,
        });

        expect(result.hpDelta).toBe(0);
        expect(result.resourceDelta.wood).toBe(0);
        expect(result.resourceStarved).toBe(true);
        expect(result.complete).toBe(false);
    });

    it('never deducts resources when the building has a zero-cost definition', () => {
        const result = computeRepairTick({
            hp: 0, maxHp: 200, cost: { wood: 0, food: 0, gold: 0 },
            resources: { wood: 0, food: 0, gold: 0 },
            deltaMs: REPAIR_DURATION_MS,
        });

        expect(result.hpDelta).toBeCloseTo(200, 5);
        expect(result.progressRatio).toBeCloseTo(1, 5);
        expect(result.resourceStarved).toBe(false);
        expect(result.complete).toBe(true);
    });

    it('reports normalized post-tick progressRatio for HUD health bar feedback', () => {
        const halfway = computeRepairTick({
            hp: 50, maxHp: 200, cost: COST,
            resources: { wood: 1000, food: 1000, gold: 1000 },
            deltaMs: REPAIR_DURATION_MS / 4,
        });
        expect(halfway.progressRatio).toBeCloseTo(0.5, 5);
    });

    it('guards against non-finite deltaMs, durationMs, hp/maxHp, cost, and resources without producing NaN', () => {
        const nanDelta = computeRepairTick({
            hp: 50, maxHp: 200, cost: COST,
            resources: { wood: 100, food: 100, gold: 100 },
            deltaMs: Number.NaN,
        });
        expect(nanDelta.hpDelta).toBe(0);
        expect(nanDelta.resourceDelta).toEqual({ wood: 0, food: 0, gold: 0 });
        expect(nanDelta.progressRatio).toBeCloseTo(0.25, 5);
        expect(nanDelta.complete).toBe(false);

        const zeroMaxHp = computeRepairTick({
            hp: -10, maxHp: 0, cost: COST,
            resources: { wood: 100, food: 100, gold: 100 },
            deltaMs: 1000,
        });
        expect(zeroMaxHp.hpDelta).toBe(0);
        expect(zeroMaxHp.resourceDelta).toEqual({ wood: 0, food: 0, gold: 0 });
        expect(zeroMaxHp.progressRatio).toBe(1);
        expect(zeroMaxHp.complete).toBe(true);

        const nanResource = computeRepairTick({
            hp: 0, maxHp: 200,
            cost: { wood: 100, food: Number.NaN, gold: -20 },
            resources: { wood: Number.NaN, food: 100, gold: 100 },
            deltaMs: REPAIR_DURATION_MS,
        });
        expect(nanResource.hpDelta).toBe(0);
        expect(nanResource.resourceDelta).toEqual({ wood: 0, food: 0, gold: 0 });
        expect(nanResource.resourceStarved).toBe(true);
    });
});

describe('getRepairShortfall', () => {
    it('returns null on non-finite hp/maxHp and sanitizes non-finite costs/resources', () => {
        expect(getRepairShortfall({
            hp: Number.NaN, maxHp: 200, cost: COST,
            resources: { wood: 0, food: 0, gold: 0 },
        })).toBeNull();

        expect(getRepairShortfall({
            hp: 50, maxHp: Number.NaN, cost: COST,
            resources: { wood: 0, food: 0, gold: 0 },
        })).toBeNull();

        const shortfall = getRepairShortfall({
            hp: 100, maxHp: 200,
            cost: { wood: 100, food: Number.NaN, gold: 50 },
            resources: { wood: Number.NaN, food: 0, gold: 25 },
        });
        expect(shortfall).not.toBeNull();
        expect(shortfall?.wood).toBeCloseTo(50, 5);
        expect(shortfall?.food).toBe(0);
        expect(shortfall?.gold).toBe(0);
    });
});
