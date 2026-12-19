import type { BuildingCost } from '../types';
import { getResourceShortfall, type ResourceShortfall } from './systems/resourceShortfall';

/** Time in ms to fully repair a building from 0 HP to max HP, resources permitting. */
export const REPAIR_DURATION_MS = 10_000;

/**
 * Minimum simulation time between two repair-shortfall warnings for one
 * building. A stalled repair keeps ticking every frame, so the warning must be
 * throttled to stay readable and to avoid flooding the floating-text layer.
 */
export const REPAIR_STALL_FEEDBACK_INTERVAL_MS = 15_000;

export interface RepairResources {
    wood: number;
    food: number;
    gold: number;
}

export interface RepairTickInput {
    hp: number;
    maxHp: number;
    cost: BuildingCost;
    resources: RepairResources;
    /** Elapsed simulation time since the last repair tick, in ms. */
    deltaMs: number;
    /** Time to fully repair from 0 to maxHp, resources permitting. */
    durationMs?: number;
}

export interface RepairTickResult {
    /** HP to add to the building this tick (already resource-capped). */
    hpDelta: number;
    /** Resources to deduct this tick (already resource-capped). */
    resourceDelta: RepairResources;
    /** Normalized post-tick health ratio (0..1) for HUD/bar feedback. */
    progressRatio: number;
    /** True once hp + hpDelta reaches maxHp. */
    complete: boolean;
    /** True when progress this tick was limited by available resources. */
    resourceStarved: boolean;
}

const RESOURCE_KEYS: (keyof RepairResources)[] = ['wood', 'food', 'gold'];

function nonNegativeFinite(value: number): number {
    return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Repairing a building from 0 HP to full costs its full build cost, spread
 * linearly over REPAIR_DURATION_MS (mirrors classic RTS repair economics: you
 * pay a fraction of the build cost proportional to the HP restored). Resource
 * shortfalls scale down the tick's progress rather than reverting it, so a
 * partially-affordable tick still makes partial progress instead of stalling
 * completely at a resource boundary.
 */
export function computeRepairTick(input: RepairTickInput): RepairTickResult {
    const maxHp = Number.isFinite(input.maxHp) && input.maxHp > 0 ? input.maxHp : 0;
    const hp = Number.isFinite(input.hp) ? Math.max(0, input.hp) : 0;
    const durationMs = input.durationMs ?? REPAIR_DURATION_MS;
    const safeDeltaMs = Number.isFinite(input.deltaMs) && input.deltaMs > 0 ? input.deltaMs : 0;
    const safeDurationMs = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
    const missingHp = maxHp > 0 ? Math.max(0, maxHp - hp) : 0;

    if (maxHp <= 0 || missingHp <= 0 || safeDeltaMs <= 0 || safeDurationMs <= 0) {
        const safeRatio = maxHp > 0 ? Math.max(0, Math.min(1, hp / maxHp)) : 1;
        return {
            hpDelta: 0,
            resourceDelta: { wood: 0, food: 0, gold: 0 },
            progressRatio: safeRatio,
            complete: maxHp <= 0 || missingHp <= 0,
            resourceStarved: false,
        };
    }

    const desiredHpDelta = Math.min(missingHp, maxHp * (safeDeltaMs / safeDurationMs));
    const costPerHp: RepairResources = {
        wood: nonNegativeFinite(input.cost.wood) / maxHp,
        food: nonNegativeFinite(input.cost.food) / maxHp,
        gold: nonNegativeFinite(input.cost.gold) / maxHp,
    };
    const desiredCost: RepairResources = {
        wood: costPerHp.wood * desiredHpDelta,
        food: costPerHp.food * desiredHpDelta,
        gold: costPerHp.gold * desiredHpDelta,
    };

    let affordableFactor = 1;
    for (const key of RESOURCE_KEYS) {
        if (desiredCost[key] > 0) {
            affordableFactor = Math.min(
                affordableFactor,
                nonNegativeFinite(input.resources[key]) / desiredCost[key],
            );
        }
    }
    affordableFactor = Math.max(0, Math.min(1, affordableFactor));

    const hpDelta = desiredHpDelta * affordableFactor;
    const resourceDelta: RepairResources = {
        wood: desiredCost.wood * affordableFactor,
        food: desiredCost.food * affordableFactor,
        gold: desiredCost.gold * affordableFactor,
    };

    const newHp = Math.min(maxHp, hp + hpDelta);
    return {
        hpDelta,
        resourceDelta,
        progressRatio: Math.max(0, Math.min(1, newHp / maxHp)),
        complete: newHp >= maxHp,
        resourceStarved: affordableFactor < 1,
    };
}

/**
 * Names what the player is missing to finish the repair already in progress.
 *
 * `computeRepairTick` is priced per tick, so its own starved delta is not
 * actionable on its own ("need 0.4 wood"). Pricing the whole outstanding
 * damage gives the player a number they can gather toward.
 */
export function getRepairShortfall(input: {
    hp: number;
    maxHp: number;
    cost: BuildingCost;
    resources: RepairResources;
}): ResourceShortfall | null {
    if (!Number.isFinite(input.maxHp) || input.maxHp <= 0 || !Number.isFinite(input.hp)) {
        return null;
    }
    const clampedHp = Math.max(0, input.hp);
    const missingHp = Math.max(0, input.maxHp - clampedHp);
    if (missingHp <= 0) return null;

    const fraction = missingHp / input.maxHp;
    return getResourceShortfall(
        {
            wood: nonNegativeFinite(input.cost.wood) * fraction,
            food: nonNegativeFinite(input.cost.food) * fraction,
            gold: nonNegativeFinite(input.cost.gold) * fraction,
        },
        {
            wood: nonNegativeFinite(input.resources.wood),
            food: nonNegativeFinite(input.resources.food),
            gold: nonNegativeFinite(input.resources.gold),
        },
    );
}
