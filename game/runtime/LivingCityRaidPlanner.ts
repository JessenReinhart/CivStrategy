import { Season, UnitType } from '../../types';

export type RaidAIPersonality = 'aggressor' | 'defender' | 'economist' | 'balanced';
export type RaidCargoType = 'food' | 'wood' | 'goods' | 'military';
export type RaidTargetKind = 'convoy' | 'satellite' | 'district';

export interface RaidConvoyInput {
  readonly routeId: string;
  readonly owner: number;
  readonly cargo: RaidCargoType;
  readonly x: number;
  readonly y: number;
}

export interface RaidSettlementInput {
  readonly id: string;
  readonly name: string;
  readonly role: string;
  readonly status?: string;
  readonly militaryGarrison?: number;
  readonly buildingCount: number;
  readonly centroid: { readonly x: number; readonly y: number };
}

export interface RaidDistrictInput {
  readonly id: string;
  readonly name: string;
  readonly archetype: string;
  readonly status: 'thriving' | 'stable' | 'damaged' | 'under_attack';
  readonly buildingCount: number;
  readonly centroid: { readonly x: number; readonly y: number };
}

export interface RaidUnitCandidate {
  readonly index: number;
  readonly unitType: UnitType;
  readonly x: number;
  readonly y: number;
  readonly isIdle: boolean;
}

export interface LivingCityRaidInputs {
  readonly personality: RaidAIPersonality;
  readonly season: Season;
  readonly peacefulMode: boolean;
  readonly gameTime: number;
  readonly treatyLength: number;
  readonly baseUnderThreat: boolean;
  readonly aiBase: { readonly x: number; readonly y: number };
  readonly playerCapital?: { readonly x: number; readonly y: number } | null;
  readonly totalMilitaryCount: number;
  readonly idleMilitaryCandidates: readonly RaidUnitCandidate[];
  readonly activeConvoys: readonly RaidConvoyInput[];
  readonly settlements: readonly RaidSettlementInput[];
  readonly districts: readonly RaidDistrictInput[];
}

export interface RaidPlan {
  readonly kind: RaidTargetKind;
  readonly targetId: string;
  readonly targetLabel: string;
  readonly x: number;
  readonly y: number;
  readonly squadIndices: readonly number[];
  readonly score: number;
  readonly cooldownMs: number;
}

interface PersonalityRaidProfile {
  readonly cooldownMs: number;
  readonly minHomeReserve: number;
  readonly minSquadSize: number;
  readonly maxSquadSize: number;
  readonly convoyWeight: number;
  readonly satelliteWeight: number;
  readonly districtWeight: number;
}

interface ScoredRaidCandidate {
  readonly kind: RaidTargetKind;
  readonly targetId: string;
  readonly targetLabel: string;
  readonly x: number;
  readonly y: number;
  readonly score: number;
}

const PERSONALITY_PROFILES: Record<RaidAIPersonality, PersonalityRaidProfile> = {
  aggressor: {
    cooldownMs: 45_000,
    minHomeReserve: 2,
    minSquadSize: 2,
    maxSquadSize: 4,
    convoyWeight: 1.15,
    satelliteWeight: 1.15,
    districtWeight: 1.05,
  },
  balanced: {
    cooldownMs: 65_000,
    minHomeReserve: 3,
    minSquadSize: 2,
    maxSquadSize: 3,
    convoyWeight: 1.0,
    satelliteWeight: 1.0,
    districtWeight: 0.95,
  },
  economist: {
    cooldownMs: 70_000,
    minHomeReserve: 3,
    minSquadSize: 2,
    maxSquadSize: 3,
    convoyWeight: 1.3,
    satelliteWeight: 1.0,
    districtWeight: 1.15,
  },
  defender: {
    cooldownMs: 95_000,
    minHomeReserve: 4,
    minSquadSize: 2,
    maxSquadSize: 3,
    convoyWeight: 0.95,
    satelliteWeight: 0.9,
    districtWeight: 0.85,
  },
};

const RAID_UNIT_PRIORITY: Partial<Record<UnitType, number>> = {
  [UnitType.CAVALRY]: 100,
  [UnitType.CHARIOT]: 95,
  [UnitType.ARCHER]: 75,
  [UnitType.SLINGER]: 70,
  [UnitType.AXEMAN]: 65,
  [UnitType.LEGION]: 55,
  [UnitType.PIKESMAN]: 50,
  [UnitType.HOPLITE]: 45,
};

const CARGO_VALUE_SCORE: Record<RaidCargoType, number> = {
  goods: 92,
  military: 86,
  food: 76,
  wood: 70,
};

const RAIDABLE_DISTRICT_ARCHETYPES = new Set(['market', 'craftsmen', 'farmlands']);

const MIN_CAPITAL_EXPOSURE_DIST = 260;

function hypot(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax - bx;
  const dy = ay - by;
  return Math.sqrt(dx * dx + dy * dy);
}

function resolvePersonalityProfile(personality: RaidAIPersonality): PersonalityRaidProfile {
  if (
    typeof personality === 'string'
    && Object.prototype.hasOwnProperty.call(PERSONALITY_PROFILES, personality)
  ) {
    return PERSONALITY_PROFILES[personality];
  }
  return PERSONALITY_PROFILES.balanced;
}

function resolveRaidUnitPriority(unitType: UnitType): number {
  if (
    typeof unitType === 'string'
    && Object.prototype.hasOwnProperty.call(RAID_UNIT_PRIORITY, unitType)
  ) {
    return RAID_UNIT_PRIORITY[unitType] ?? 0;
  }
  return 0;
}

function resolveCargoValueScore(cargo: RaidCargoType): number {
  if (
    typeof cargo === 'string'
    && Object.prototype.hasOwnProperty.call(CARGO_VALUE_SCORE, cargo)
  ) {
    return CARGO_VALUE_SCORE[cargo];
  }
  return 70;
}

/**
 * Computes seasonal + personality raid cooldown so Autumn ramps harassment
 * and Winter slows raiding tempo.
 */
export function computeRaidCooldownMs(personality: RaidAIPersonality, season: Season): number {
  const base = resolvePersonalityProfile(personality).cooldownMs;
  if (season === Season.AUTUMN) return Math.round(base * 0.75);
  if (season === Season.WINTER) return Math.round(base * 1.45);
  return base;
}

/**
 * Selects a compact, fast raiding squad from idle military units while
 * preserving the personality's home garrison reserve and excluding slow siege rams.
 */
export function selectRaidSquad(
  candidates: readonly RaidUnitCandidate[],
  totalMilitaryCount: number,
  personality: RaidAIPersonality,
): number[] {
  if (!Number.isFinite(totalMilitaryCount) || totalMilitaryCount <= 0) return [];
  const profile = resolvePersonalityProfile(personality);
  const availableSurplus = Math.floor(totalMilitaryCount) - profile.minHomeReserve;
  if (availableSurplus < profile.minSquadSize) return [];

  const eligible = candidates
    .filter((u) => Boolean(u) && u.isIdle && resolveRaidUnitPriority(u.unitType) > 0)
    .sort((a, b) => {
      const prioDiff = resolveRaidUnitPriority(b.unitType) - resolveRaidUnitPriority(a.unitType);
      if (prioDiff !== 0) return prioDiff;
      return a.index - b.index;
    });

  if (eligible.length < profile.minSquadSize) return [];

  const count = Math.min(profile.maxSquadSize, availableSurplus, eligible.length);
  return eligible.slice(0, count).map((u) => u.index);
}

/**
 * Plans a single deterministic Living City raid against an active player supply
 * convoy, vulnerable satellite settlement, or exposed economic district.
 */
export function planLivingCityRaid(inputs: LivingCityRaidInputs): RaidPlan | null {
  if (inputs.peacefulMode) return null;
  if (
    !Number.isFinite(inputs.gameTime)
    || !Number.isFinite(inputs.treatyLength)
    || inputs.gameTime < inputs.treatyLength
  ) {
    return null;
  }
  if (inputs.baseUnderThreat) return null;
  if (!inputs.aiBase || !Number.isFinite(inputs.aiBase.x) || !Number.isFinite(inputs.aiBase.y)) {
    return null;
  }

  const profile = resolvePersonalityProfile(inputs.personality);
  const squadIndices = selectRaidSquad(
    inputs.idleMilitaryCandidates,
    inputs.totalMilitaryCount,
    inputs.personality,
  );
  if (squadIndices.length === 0) return null;

  const rawCapital = inputs.playerCapital;
  const capital =
    rawCapital && Number.isFinite(rawCapital.x) && Number.isFinite(rawCapital.y)
      ? rawCapital
      : null;

  let best: ScoredRaidCandidate | null = null;
  const consider = (candidate: ScoredRaidCandidate): void => {
    if (!Number.isFinite(candidate.score)) return;
    if (
      !best
      || candidate.score > best.score
      || (candidate.score === best.score && candidate.targetId.localeCompare(best.targetId) < 0)
    ) {
      best = candidate;
    }
  };

  // 1. Active player logistics convoys (owner === 0)
  for (let i = 0; i < inputs.activeConvoys.length; i++) {
    const cart = inputs.activeConvoys[i];
    if (!cart || cart.owner !== 0 || !Number.isFinite(cart.x) || !Number.isFinite(cart.y)) continue;
    const distFromAI = hypot(inputs.aiBase.x, inputs.aiBase.y, cart.x, cart.y);
    const distPenalty = Math.min(35, distFromAI / 120);
    const capitalDist = capital ? hypot(capital.x, capital.y, cart.x, cart.y) : MIN_CAPITAL_EXPOSURE_DIST;
    const exposureBonus = capitalDist >= MIN_CAPITAL_EXPOSURE_DIST ? 14 : -10;
    const baseScore = resolveCargoValueScore(cart.cargo) + exposureBonus - distPenalty;
    const score = Math.round(baseScore * profile.convoyWeight * 100) / 100;
    consider({
      kind: 'convoy',
      targetId: cart.routeId,
      targetLabel: 'supply convoy',
      x: cart.x,
      y: cart.y,
      score,
    });
  }

  // 2. Player satellite settlements (any non-capital role)
  for (let i = 0; i < inputs.settlements.length; i++) {
    const settlement = inputs.settlements[i];
    if (
      !settlement
      || settlement.role === 'capital'
      || !Number.isFinite(settlement.buildingCount)
      || settlement.buildingCount <= 0
      || !settlement.centroid
      || !Number.isFinite(settlement.centroid.x)
      || !Number.isFinite(settlement.centroid.y)
    ) {
      continue;
    }
    const distFromAI = hypot(inputs.aiBase.x, inputs.aiBase.y, settlement.centroid.x, settlement.centroid.y);
    const distPenalty = Math.min(35, distFromAI / 130);
    const isolatedBonus = settlement.status === 'isolated' ? 12 : settlement.status === 'raided' ? 6 : 0;
    const safeGarrison =
      typeof settlement.militaryGarrison === 'number' && Number.isFinite(settlement.militaryGarrison)
        ? Math.max(0, settlement.militaryGarrison)
        : 0;
    const garrisonPenalty = Math.min(30, safeGarrison * 8);
    const roleBonus = settlement.role === 'fort' ? -14 : 8;
    const baseScore = 82 + isolatedBonus + roleBonus - garrisonPenalty - distPenalty;
    const score = Math.round(baseScore * profile.satelliteWeight * 100) / 100;
    consider({
      kind: 'satellite',
      targetId: settlement.id,
      targetLabel: settlement.name,
      x: settlement.centroid.x,
      y: settlement.centroid.y,
      score,
    });
  }

  // 3. Exposed economic districts outside the capital core
  for (let i = 0; i < inputs.districts.length; i++) {
    const district = inputs.districts[i];
    if (
      !district
      || !RAIDABLE_DISTRICT_ARCHETYPES.has(district.archetype)
      || !Number.isFinite(district.buildingCount)
      || district.buildingCount <= 0
      || !district.centroid
      || !Number.isFinite(district.centroid.x)
      || !Number.isFinite(district.centroid.y)
    ) {
      continue;
    }
    if (capital) {
      const distFromCapital = hypot(capital.x, capital.y, district.centroid.x, district.centroid.y);
      if (distFromCapital < MIN_CAPITAL_EXPOSURE_DIST) continue;
    }
    const distFromAI = hypot(inputs.aiBase.x, inputs.aiBase.y, district.centroid.x, district.centroid.y);
    const distPenalty = Math.min(35, distFromAI / 130);
    const archetypeBonus = district.archetype === 'market' ? 12 : district.archetype === 'craftsmen' ? 8 : 6;
    const statusBonus = district.status === 'thriving' ? 8 : district.status === 'damaged' ? 6 : 0;
    const baseScore = 68 + archetypeBonus + statusBonus - distPenalty;
    const score = Math.round(baseScore * profile.districtWeight * 100) / 100;
    consider({
      kind: 'district',
      targetId: district.id,
      targetLabel: district.name,
      x: district.centroid.x,
      y: district.centroid.y,
      score,
    });
  }

  if (!best) return null;

  const selected: ScoredRaidCandidate = best;
  return {
    kind: selected.kind,
    targetId: selected.targetId,
    targetLabel: selected.targetLabel,
    x: selected.x,
    y: selected.y,
    squadIndices,
    score: selected.score,
    cooldownMs: computeRaidCooldownMs(inputs.personality, inputs.season),
  };
}
