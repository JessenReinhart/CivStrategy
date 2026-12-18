/**
 * Idle-villager finder (AoE-style): the hotkey and HUD button cycle through the player's idle
 * villagers one at a time instead of always returning the same one, so a player with several
 * idle workers can reach each in turn.
 */
export const SELECT_IDLE_VILLAGER_EVENT = 'select-idle-villager-ui';

/** HUD count refresh cadence; idle state changes slowly relative to frames. */
export const IDLE_COUNT_PUBLISH_INTERVAL_MS = 250;

/**
 * Next villager after `lastId` in list order, wrapping around. If `lastId` is no longer idle
 * (assigned a job, died) the cycle restarts at the first idle villager.
 */
export function pickNextIdleVillager<T extends { id: string }>(idle: readonly T[], lastId: string | null): T | null {
    if (idle.length === 0) return null;
    if (lastId === null) return idle[0];
    const index = idle.findIndex((v) => v.id === lastId);
    return idle[(index + 1) % idle.length];
}

type CountListener = (count: number) => void;
let currentCount = 0;
const listeners = new Set<CountListener>();

export function publishIdleVillagerCount(count: number): void {
    const normalized = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
    if (normalized === currentCount) return;
    currentCount = normalized;
    listeners.forEach((listener) => listener(normalized));
}

export function currentIdleVillagerCount(): number {
    return currentCount;
}

export function subscribeIdleVillagerCount(listener: CountListener): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
