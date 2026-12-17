import type {
  WorkforceBuildingSnapshot,
  WorkforceSnapshot,
} from '../game/systems/StrongholdWorkforceSystem';

/**
 * Counts workplaces whose hiring is currently paused by a raid without
 * allocating an intermediate filtered array.
 */
export function countRaidPausedWorkplaces(
  buildings: readonly WorkforceBuildingSnapshot[],
): number {
  let count = 0;
  for (let i = 0; i < buildings.length; i++) {
    const b = buildings[i];
    if (b.priorityTier === 'deferred' || b.staffingReason === 'under_attack') {
      count++;
    }
  }
  return count;
}

/**
 * Returns true only when a Workforce snapshot change affects the collapsed
 * Workforce chip (assigned villagers, idle villagers, raid-paused count, or
 * open slots when no workplace is raid-paused). Used to skip React re-renders
 * while the drawer is closed or collapsed during routine efficiency/cooldown ticks.
 */
export function hasWorkforceChipChanged(
  prev: WorkforceSnapshot,
  next: WorkforceSnapshot,
): boolean {
  if (prev === next) return false;
  if (prev.assignedVillagers !== next.assignedVillagers) return true;
  if (prev.idleVillagers !== next.idleVillagers) return true;

  const prevRaidPaused = countRaidPausedWorkplaces(prev.buildings);
  const nextRaidPaused = countRaidPausedWorkplaces(next.buildings);
  if (prevRaidPaused !== nextRaidPaused) return true;

  // The OPEN badge is only displayed when no workplaces are raid-paused.
  if (prevRaidPaused === 0 && prev.openSlots !== next.openSlots) return true;
  return false;
}
