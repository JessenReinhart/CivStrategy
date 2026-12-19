import { BuildingType } from '../../types';

/** Safety-floor duration (ms) an ambient citizen stays indoors after arriving at a Town Bell shelter. */
export const AMBIENT_BELL_SHELTER_DURATION_MS = 12_000;

/** Retarget interval (ms) while an ambient citizen is hurrying toward a Town Bell shelter. */
export const AMBIENT_BELL_RETARGET_INTERVAL_MS = 1_500;

export type AmbientTownBellAction =
  | 'hold_shelter'
  | 'emerge_all_clear'
  | 'seek_shelter'
  | 'normal';

export interface AmbientTownBellEvaluationInput {
  readonly townBellActive: boolean;
  readonly wasTownBellActive: boolean;
  readonly isSheltered: boolean;
  readonly hasLocalThreat: boolean;
}

export interface BellShelterAnchor {
  readonly x: number;
  readonly y: number;
  readonly owner: number;
  readonly type: BuildingType;
}

export type CartTownBellMode =
  | 'disrupted'
  | 'sheltered_in_depot'
  | 'escorted_transit'
  | 'normal';

export interface CartTownBellEvaluationInput {
  readonly townBellActive: boolean;
  readonly escortCount: number;
  readonly isDisrupted: boolean;
}

/**
 * Pure per-citizen Town Bell state transition evaluator.
 * - Sheltered citizens remain indoors as long as the Town Bell rings.
 * - On All Clear (bell transitions active -> inactive), sheltered citizens emerge
 *   immediately unless an enemy threat is still directly outside.
 * - Unsheltered citizens seek shelter whenever the Town Bell is active.
 */
export function evaluateAmbientTownBellAction(
  input: AmbientTownBellEvaluationInput,
): AmbientTownBellAction {
  if (input.isSheltered) {
    if (input.townBellActive) {
      return 'hold_shelter';
    }
    if (input.wasTownBellActive && !input.hasLocalThreat) {
      return 'emerge_all_clear';
    }
    return 'normal';
  }

  if (input.townBellActive) {
    return 'seek_shelter';
  }

  return 'normal';
}

/**
 * Selects the nearest friendly shelter anchor for an ambient citizen recalled by
 * the Town Bell. Prefers strong civic/residential shelters (Town Center, Castle,
 * House), falling back to the nearest friendly building anchor of any type.
 * Zero allocations; deterministic tie-breaking by first index.
 */
export function selectBellShelterAnchorIndex(
  citizenX: number,
  citizenY: number,
  citizenOwner: number,
  anchors: readonly BellShelterAnchor[],
): number {
  if (!Number.isFinite(citizenX) || !Number.isFinite(citizenY)) {
    return -1;
  }

  let bestPrimaryIndex = -1;
  let bestPrimaryDistSq = Number.POSITIVE_INFINITY;
  let bestFallbackIndex = -1;
  let bestFallbackDistSq = Number.POSITIVE_INFINITY;

  for (let i = 0; i < anchors.length; i++) {
    const anchor = anchors[i];
    if (!anchor || anchor.owner !== citizenOwner) continue;
    if (!Number.isFinite(anchor.x) || !Number.isFinite(anchor.y)) continue;
    const dx = anchor.x - citizenX;
    const dy = anchor.y - citizenY;
    const distSq = dx * dx + dy * dy;

    const isStrongShelter =
      anchor.type === BuildingType.TOWN_CENTER
      || anchor.type === BuildingType.CASTLE
      || anchor.type === BuildingType.HOUSE;

    if (isStrongShelter) {
      if (distSq < bestPrimaryDistSq) {
        bestPrimaryDistSq = distSq;
        bestPrimaryIndex = i;
      }
    } else if (distSq < bestFallbackDistSq) {
      bestFallbackDistSq = distSq;
      bestFallbackIndex = i;
    }
  }

  return bestPrimaryIndex >= 0 ? bestPrimaryIndex : bestFallbackIndex;
}

/**
 * Evaluates how a supply cart or regional convoy should behave under Town Bell:
 * - Already disrupted routes stay disrupted until their cooldown expires.
 * - Unescorted carts shelter safely in depot while the Town Bell rings so they
 *   do not roll blindly into raiders.
 * - Military-escorted convoys (`escortCount > 0`) press through under protection.
 */
export function evaluateCartTownBellMode(
  input: CartTownBellEvaluationInput,
): CartTownBellMode {
  if (input.isDisrupted) {
    return 'disrupted';
  }
  if (!input.townBellActive) {
    return 'normal';
  }
  const safeEscorts = Number.isFinite(input.escortCount) ? input.escortCount : 0;
  return safeEscorts > 0 ? 'escorted_transit' : 'sheltered_in_depot';
}
