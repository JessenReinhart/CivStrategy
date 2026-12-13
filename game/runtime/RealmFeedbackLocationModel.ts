import type { RealmSettlement } from './RealmSettlementModel';

export const SETTLEMENT_LOCATION_MARGIN = 96;

export interface UrbanEventLocationInput {
  readonly x: number;
  readonly y: number;
  readonly districtName?: string | null;
  readonly settlements?: readonly RealmSettlement[];
  readonly playerOwner?: number;
}

/**
 * Resolve a concise, player-facing urban location label for notifications and raid alerts.
 * - Inside a district of a satellite settlement: "<District> (<Settlement>)"
 * - Inside a capital district (or when settlement name matches): "<District>"
 * - Outside any formal district but inside a satellite settlement/outpost: "<Settlement>"
 * - Outside all districts and settlements: null
 */
export function resolveUrbanEventLocation(input: UrbanEventLocationInput): string | null {
  const { x, y } = input;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;

  const districtName = input.districtName?.trim() || null;
  const settlements = input.settlements;
  const ownerFilter = input.playerOwner ?? 0;

  let matchedSettlement: RealmSettlement | null = null;
  if (settlements && settlements.length > 0) {
    let bestDistSq = Number.POSITIVE_INFINITY;
    for (const settlement of settlements) {
      if (settlement.owner !== ownerFilter) continue;
      const dx = x - settlement.centroid.x;
      const dy = y - settlement.centroid.y;
      const distSq = dx * dx + dy * dy;
      const reach = Math.max(120, settlement.radius) + SETTLEMENT_LOCATION_MARGIN;
      if (distSq <= reach * reach && distSq < bestDistSq) {
        bestDistSq = distSq;
        matchedSettlement = settlement;
      }
    }
  }

  if (districtName) {
    if (
      matchedSettlement &&
      matchedSettlement.role !== 'capital' &&
      matchedSettlement.name.trim().length > 0 &&
      matchedSettlement.name.trim().toLowerCase() !== districtName.toLowerCase()
    ) {
      return `${districtName} (${matchedSettlement.name.trim()})`;
    }
    return districtName;
  }

  if (matchedSettlement && matchedSettlement.name.trim().length > 0) {
    return matchedSettlement.name.trim();
  }

  return null;
}

/**
 * Format a Living City seasonal transition notification with atmospheric and economic context.
 */
export function formatSeasonTransitionMessage(season: string): string {
  const normalized = season.trim().toLowerCase();
  switch (normalized) {
    case 'spring':
      return 'Spring has arrived — fields green and herds return.';
    case 'summer':
      return 'Summer has arrived — full harvest and bustling roads.';
    case 'autumn':
      return 'Autumn has arrived — harvest peak before winter frost.';
    case 'winter':
      return 'Winter has arrived — farms lie fallow and hearths burn brighter.';
    default:
      return `Season changed to ${season}`;
  }
}
