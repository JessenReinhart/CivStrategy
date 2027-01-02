import { AGE_CONFIGS, getNextAge } from '../../constants';
import type { Age, AgeConfig, BuildingType, Resources } from '../../types';

/**
 * Player-visible state of one building for age-advancement requirements.
 * Houses under construction pay out their bonuses only when they finish, so
 * they must not satisfy an age requirement before that same boundary.
 */
export interface AgeAdvanceBuilding {
  owner: number | undefined;
  type: BuildingType | undefined;
  hp: number | undefined;
  constructionComplete: boolean | undefined;
}

export type AgeAdvanceEvaluation =
  | { ok: true; nextAge: Age; config: AgeConfig }
  | { ok: false; reason: 'no-next-age' }
  | { ok: false; reason: 'resources' | 'buildings'; message: string };

export function countCompletedPlayerBuildings(
  buildings: readonly AgeAdvanceBuilding[],
  type: BuildingType,
): number {
  let count = 0;
  for (const building of buildings) {
    if (building.owner !== 0 || building.type !== type) continue;
    if (building.constructionComplete === false) continue;
    if (typeof building.hp !== 'number' || !(building.hp > 0)) continue;
    count++;
  }
  return count;
}

export function evaluateAgeAdvance(
  currentAge: Age,
  resources: Pick<Resources, 'food' | 'gold'>,
  buildings: readonly AgeAdvanceBuilding[],
): AgeAdvanceEvaluation {
  const nextAge = getNextAge(currentAge);
  if (!nextAge) return { ok: false, reason: 'no-next-age' };
  const config = AGE_CONFIGS[nextAge];
  if (resources.food < config.cost.food || resources.gold < config.cost.gold) {
    return {
      ok: false,
      reason: 'resources',
      message: `Need ${config.cost.food}F ${config.cost.gold}G to advance!`,
    };
  }
  for (const req of config.requiredBuildings) {
    if (countCompletedPlayerBuildings(buildings, req.type) < req.count) {
      return {
        ok: false,
        reason: 'buildings',
        message: `Need ${req.count}x ${req.type} built to advance!`,
      };
    }
  }
  return { ok: true, nextAge, config };
}
