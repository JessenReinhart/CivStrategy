import { BuildingType, Season } from '../../types';

export type WorkforcePriorityTier = 'critical' | 'high' | 'normal' | 'deferred';

export type WorkforceFocusPolicy = 'balanced' | 'harvest' | 'timber' | 'commerce';

export const WORKFORCE_FOCUS_POLICIES: readonly WorkforceFocusPolicy[] = [
  'balanced',
  'harvest',
  'timber',
  'commerce',
];

const WORKFORCE_FOCUS_SET = new Set<string>(WORKFORCE_FOCUS_POLICIES);

export function isWorkforceFocusPolicy(value: unknown): value is WorkforceFocusPolicy {
  return typeof value === 'string' && WORKFORCE_FOCUS_SET.has(value);
}

export type WorkforceStaffingReason =
  | 'under_attack'
  | 'food_crisis'
  | 'winter_food'
  | 'policy_focus'
  | 'essential_chain';

export interface WorkforceDistrictRef {
  readonly id?: string;
  readonly name: string;
  readonly centroid: { readonly x: number; readonly y: number };
  readonly radius: number;
  readonly status?: string;
}

export interface WorkforcePriorityContext {
  readonly season?: Season;
  readonly foodStockpile?: number;
  readonly populationCount?: number;
  readonly focusPolicy?: WorkforceFocusPolicy;
}

export interface WorkforceBuildingCandidate {
  readonly buildingType: string;
  readonly hpRatio: number;
  readonly existingWorkers: number;
  readonly targetWorkers: number;
  readonly districtStatus?: string;
  readonly isUnderAttack?: boolean;
}

export interface WorkforceAllocationDecision {
  readonly priorityScore: number;
  readonly deferHiring: boolean;
  readonly tier: WorkforcePriorityTier;
  readonly reason?: WorkforceStaffingReason;
}

const CRITICAL_HP_RATIO = 0.35;
const MIN_FOOD_CRISIS_THRESHOLD = 80;
const FOOD_PER_CITIZEN_RESERVE = 12;
const DISTRICT_MATCH_MARGIN = 48;

const FOOD_WORKPLACES = new Set<string>([
  BuildingType.FARM,
  BuildingType.HUNTERS_LODGE,
]);

const FUEL_WORKPLACES = new Set<string>([
  BuildingType.LUMBER_CAMP,
]);

const CORE_CIVIC_WORKPLACES = new Set<string>([
  BuildingType.TOWN_CENTER,
  BuildingType.MARKET,
]);

/**
 * Finds the closest emergent district containing a workplace coordinate
 * (within district radius + margin), returning undefined if outside all districts
 * or when coordinates are non-finite.
 */
export function matchWorkplaceDistrict(
  x: number,
  y: number,
  districts: readonly WorkforceDistrictRef[] | undefined,
): WorkforceDistrictRef | undefined {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !districts || districts.length === 0) {
    return undefined;
  }
  let best: WorkforceDistrictRef | undefined;
  let bestDistSq = Number.POSITIVE_INFINITY;

  for (const district of districts) {
    if (
      !district
      || !district.centroid
      || !Number.isFinite(district.centroid.x)
      || !Number.isFinite(district.centroid.y)
    ) {
      continue;
    }
    const dx = x - district.centroid.x;
    const dy = y - district.centroid.y;
    const distSq = dx * dx + dy * dy;
    const rawRadius = district.radius;
    const safeRadius = Number.isFinite(rawRadius) ? Math.max(0, rawRadius) : 0;
    const maxRadius = safeRadius + DISTRICT_MATCH_MARGIN;
    if (distSq <= maxRadius * maxRadius && distSq < bestDistSq) {
      bestDistSq = distSq;
      best = district;
    }
  }

  return best;
}

/**
 * Evaluates hiring priority and raid-safety deferral for a workplace slot.
 * Pure, deterministic, and zero-allocation in hot paths.
 */
export function evaluateWorkplacePriority(
  candidate: WorkforceBuildingCandidate,
  context: WorkforcePriorityContext = {},
): WorkforceAllocationDecision {
  const safeHpRatio = Number.isFinite(candidate.hpRatio) ? candidate.hpRatio : 1;
  const underRaid =
    Boolean(candidate.isUnderAttack)
    || candidate.districtStatus === 'under_attack'
    || safeHpRatio < CRITICAL_HP_RATIO;

  if (underRaid) {
    return {
      priorityScore: -1000,
      deferHiring: true,
      tier: 'deferred',
      reason: 'under_attack',
    };
  }

  const isFood = FOOD_WORKPLACES.has(candidate.buildingType);
  const isFuel = FUEL_WORKPLACES.has(candidate.buildingType);
  const isCoreCivic = CORE_CIVIC_WORKPLACES.has(candidate.buildingType);

  let score = 0;
  if (isFood) score += 20;
  else if (isFuel) score += 16;
  else if (isCoreCivic) score += 12;
  else score += 8;

  // Modest spread bonus so unstaffed active workplaces get their first worker
  // before multi-slot buildings absorb the entire idle pool.
  const existingWorkers = Number.isFinite(candidate.existingWorkers) ? candidate.existingWorkers : 0;
  const targetWorkers = Number.isFinite(candidate.targetWorkers) ? candidate.targetWorkers : 0;
  if (existingWorkers === 0 && targetWorkers > 0) {
    score += 15;
  }

  const population = Math.max(0, Number.isFinite(context.populationCount) ? (context.populationCount ?? 0) : 0);
  const hasFoodData = typeof context.foodStockpile === 'number' && Number.isFinite(context.foodStockpile);
  const foodThreshold = Math.max(MIN_FOOD_CRISIS_THRESHOLD, population * FOOD_PER_CITIZEN_RESERVE);
  const isFoodCrisis = hasFoodData && (context.foodStockpile as number) < foodThreshold;

  if (isFood && isFoodCrisis) {
    return {
      priorityScore: score + 100,
      deferHiring: false,
      tier: 'critical',
      reason: 'food_crisis',
    };
  }

  const focusPolicy = context.focusPolicy ?? 'balanced';
  const matchesPolicyFocus =
    (focusPolicy === 'harvest' && isFood)
    || (focusPolicy === 'timber' && isFuel)
    || (focusPolicy === 'commerce' && isCoreCivic);
  const policyBonus = matchesPolicyFocus ? 35 : 0;

  if (context.season === Season.WINTER) {
    if (isFood) {
      return {
        priorityScore: score + 45 + policyBonus,
        deferHiring: false,
        tier: 'high',
        reason: 'winter_food',
      };
    }
    if (isFuel) {
      return {
        priorityScore: score + 25 + policyBonus,
        deferHiring: false,
        tier: 'high',
        reason: 'winter_food',
      };
    }
  }

  if (matchesPolicyFocus) {
    return {
      priorityScore: score + policyBonus,
      deferHiring: false,
      tier: 'high',
      reason: 'policy_focus',
    };
  }

  if (isFood || isFuel) {
    return {
      priorityScore: score,
      deferHiring: false,
      tier: 'normal',
      reason: 'essential_chain',
    };
  }

  return {
    priorityScore: score,
    deferHiring: false,
    tier: 'normal',
  };
}
