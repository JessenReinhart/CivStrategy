export type RoadMilestoneId =
  | 'first_dirt_road'
  | 'first_paved_artery'
  | 'connected_road_network';

export interface RoadMilestoneCounts {
  readonly dirtCells: number;
  readonly pavedCells: number;
}

export interface RoadMilestoneDescriptor {
  readonly id: RoadMilestoneId;
  readonly message: string;
  readonly floatingText: string;
  readonly floatingColor: string;
  readonly severity: 'info' | 'success';
  readonly playBell: boolean;
  readonly prefersPavedAnchor: boolean;
}

export interface DistrictPlazaMilestoneDescriptor {
  readonly message: string;
  readonly floatingText: string;
  readonly floatingColor: string;
  readonly severity: 'success';
  readonly playBell: boolean;
}

/** Minimum dirt + paved cells before announcing the settlement's first Dirt Road. */
export const ROAD_MILESTONE_DIRT_CELLS = 6;

/** Minimum paved cells before announcing the settlement's first Paved Stone Avenue. */
export const ROAD_MILESTONE_PAVED_CELLS = 4;

/** Minimum dirt + paved cells before announcing a connected urban road network. */
export const ROAD_MILESTONE_CONNECTED_CELLS = 36;

const MILESTONE_CATALOG: readonly RoadMilestoneDescriptor[] = [
  {
    id: 'first_dirt_road',
    message: 'Busy foot traffic has worn your first Dirt Road — carts and troops move faster along streets.',
    floatingText: 'Dirt Road Formed',
    floatingColor: '#d6b482',
    severity: 'info',
    playBell: false,
    prefersPavedAnchor: false,
  },
  {
    id: 'first_paved_artery',
    message: 'Cobblestone Avenue paved — paved roads boost trade chain yields and military march speed!',
    floatingText: 'Paved Avenue!',
    floatingColor: '#fde68a',
    severity: 'success',
    playBell: true,
    prefersPavedAnchor: true,
  },
  {
    id: 'connected_road_network',
    message: 'Settlement streets now form a connected urban road network.',
    floatingText: 'Road Network!',
    floatingColor: '#a7f3d0',
    severity: 'success',
    playBell: false,
    prefersPavedAnchor: true,
  },
];

function isMilestoneReached(id: RoadMilestoneId, counts: RoadMilestoneCounts): boolean {
  const dirt = Math.max(0, Number.isFinite(counts.dirtCells) ? counts.dirtCells : 0);
  const paved = Math.max(0, Number.isFinite(counts.pavedCells) ? counts.pavedCells : 0);
  const established = dirt + paved;

  switch (id) {
    case 'first_dirt_road':
      return established >= ROAD_MILESTONE_DIRT_CELLS;
    case 'first_paved_artery':
      return paved >= ROAD_MILESTONE_PAVED_CELLS;
    case 'connected_road_network':
      return established >= ROAD_MILESTONE_CONNECTED_CELLS;
  }
}

/**
 * Evaluates which emergent road milestones have been newly reached since `unlocked`,
 * returning them in deterministic progression order.
 */
export function evaluateRoadMilestones(
  counts: RoadMilestoneCounts,
  unlocked: ReadonlySet<RoadMilestoneId>,
): RoadMilestoneDescriptor[] {
  const newlyUnlocked: RoadMilestoneDescriptor[] = [];
  for (let i = 0; i < MILESTONE_CATALOG.length; i++) {
    const milestone = MILESTONE_CATALOG[i];
    if (unlocked.has(milestone.id)) continue;
    if (isMilestoneReached(milestone.id, counts)) {
      newlyUnlocked.push(milestone);
    }
  }
  return newlyUnlocked;
}

/**
 * Computes the set of road milestones already satisfied by a seeded or restored road grid
 * so save/reload and initial desire-path seeding never spam stale notifications.
 */
export function computeInitialUnlockedMilestones(
  counts: RoadMilestoneCounts,
): Set<RoadMilestoneId> {
  const seeded = new Set<RoadMilestoneId>();
  for (let i = 0; i < MILESTONE_CATALOG.length; i++) {
    const milestone = MILESTONE_CATALOG[i];
    if (isMilestoneReached(milestone.id, counts)) {
      seeded.add(milestone.id);
    }
  }
  return seeded;
}

/**
 * Formats the world-space and event-feed announcement when a thriving urban district
 * promotes its central plaza to Roman cobblestones.
 */
export function formatDistrictPlazaMilestone(
  districtName?: string,
): DistrictPlazaMilestoneDescriptor {
  const cleanName = typeof districtName === 'string' ? districtName.trim() : '';
  const message = cleanName.length > 0
    ? `Paved Plaza formed in ${cleanName} — bustling streets now shine with Roman cobblestones.`
    : 'Paved Plaza formed in your bustling urban district.';

  return {
    message,
    floatingText: 'Paved Plaza!',
    floatingColor: '#fde68a',
    severity: 'success',
    playBell: true,
  };
}
