import { Age, BuildingType, Occupation, WorkforceStats } from '../../types';

export const DEFAULT_HOUSEHOLD_SIZE = 4;
export const DEFAULT_WORKING_AGE_RATIO = 0.65;

/** Minimum share of ambient civilians fleeing/sheltering before urban market commerce dips. */
export const CIVILIAN_PANIC_COMMERCE_THRESHOLD = 0.15;
/** Maximum commerce penalty attributable to active urban raid panic before the global 0.65 floor. */
export const CIVILIAN_PANIC_MAX_COMMERCE_PENALTY = 0.25;
/** Weight applied to migration pressure while citizens are actively fleeing or sheltering indoors. */
export const CIVILIAN_PANIC_MIGRATION_WEIGHT = 0.15;

export const DEFAULT_OCCUPATION_PRIORITY: readonly Occupation[] = [
  Occupation.FARMER,
  Occupation.LABORER,
  Occupation.MERCHANT,
  Occupation.ARTISAN,
  Occupation.SPECIALIST,
] as const;

export interface HouseholdWorkforceConfig {
  /** Average number of citizens per statistical household. Default 4. */
  householdSize?: number;
  /** Fraction of population of working age (15-60). Default 0.65. */
  workingAgeRatio?: number;
  /** Allocation priority during workforce shortage. */
  priorityOrder?: readonly Occupation[];
}

export interface HouseholdWorkforceInputs {
  /** Total current settlement population (owner = 0). */
  population: number;
  /** Maximum population capacity from housing and town centers. */
  maxPopulation: number;
  /** Active military personnel currently in service. */
  militaryPersonnel: number;
  /** Settlement happiness (0-100). */
  happiness: number;
  /** Current stockpiled food. */
  foodStock: number;
  /** Estimated food consumed per cycle. */
  foodDemand?: number;
  /** Specific worker demands by occupation. */
  jobDemands?: Partial<Record<Occupation, number>>;
  /** Explicit number of active civilian workers (used when jobDemands omitted). */
  employedCivilians?: number;
  /** Current settlement age (influences baseline occupation distribution). */
  currentAge?: Age;
  /** Rolling recent player military casualties weighing on urban society. */
  recentMilitaryCasualties?: number;
  /** Active ambient civilians in the player's settlement (denominator for raid panic ratio). */
  activeAmbientCivilians?: number;
  /** Ambient civilians currently fleeing approaching enemies. */
  panickingCivilians?: number;
  /** Ambient civilians currently sheltering indoors from combat. */
  shelteredCivilians?: number;
}

export interface BuildingLike {
  type: BuildingType;
  owner?: number;
  active?: boolean;
}

/**
 * Normative distribution ratios across occupations when no explicit building
 * job demands are provided, varying by historical age.
 */
const AGE_OCCUPATION_WEIGHTS: Record<Age, Record<Occupation, number>> = {
  [Age.VILLAGE]: {
    [Occupation.FARMER]: 0.55,
    [Occupation.LABORER]: 0.30,
    [Occupation.ARTISAN]: 0.08,
    [Occupation.MERCHANT]: 0.05,
    [Occupation.SPECIALIST]: 0.02,
  },
  [Age.TOWN]: {
    [Occupation.FARMER]: 0.40,
    [Occupation.LABORER]: 0.28,
    [Occupation.ARTISAN]: 0.16,
    [Occupation.MERCHANT]: 0.11,
    [Occupation.SPECIALIST]: 0.05,
  },
  [Age.CITY_STATE]: {
    [Occupation.FARMER]: 0.28,
    [Occupation.LABORER]: 0.24,
    [Occupation.ARTISAN]: 0.24,
    [Occupation.MERCHANT]: 0.14,
    [Occupation.SPECIALIST]: 0.10,
  },
};

/**
 * Default worker requirements per building type across statistical occupations.
 *
 * Keep this aligned with the jobs the game can actually staff: FARM,
 * LUMBER_CAMP and HUNTERS_LODGE carry `workerNeeds`, and TOWN_CENTER owns one
 * gold slot. Service buildings (Market, Barracks, Castle, Cathedral, Tavern,
 * Bathhouse, Amphitheater) have no worker slots, so counting them here creates
 * phantom demand, false labor shortfall and unemployment figures that never
 * match villager assignments.
 */
const BUILDING_JOB_REQUIREMENTS: Partial<Record<BuildingType, { occupation: Occupation; count: number }>> = {
  [BuildingType.FARM]: { occupation: Occupation.FARMER, count: 1 },
  [BuildingType.HUNTERS_LODGE]: { occupation: Occupation.FARMER, count: 1 },
  [BuildingType.LUMBER_CAMP]: { occupation: Occupation.LABORER, count: 1 },
  [BuildingType.TOWN_CENTER]: { occupation: Occupation.MERCHANT, count: 1 },
};

/**
 * Living City Phase 3 — Statistical Household and Workforce Model.
 *
 * Implements statistical households, working-age vs dependent demographics,
 * occupation allocation, migration pressure, and military manpower trade-offs
 * without citizen micromanagement.
 */
export class HouseholdWorkforceModel {
  private readonly householdSize: number;
  private readonly workingAgeRatio: number;
  private readonly priorityOrder: readonly Occupation[];
  private lastSnapshot: WorkforceStats | null = null;

  constructor(config: HouseholdWorkforceConfig = {}) {
    const rawHouseholdSize = config.householdSize;
    this.householdSize =
      typeof rawHouseholdSize === 'number' && Number.isFinite(rawHouseholdSize)
        ? Math.max(1, rawHouseholdSize)
        : DEFAULT_HOUSEHOLD_SIZE;
    const rawWorkingAgeRatio = config.workingAgeRatio;
    this.workingAgeRatio =
      typeof rawWorkingAgeRatio === 'number' && Number.isFinite(rawWorkingAgeRatio)
        ? Math.max(0.1, Math.min(1.0, rawWorkingAgeRatio))
        : DEFAULT_WORKING_AGE_RATIO;
    this.priorityOrder = config.priorityOrder ?? DEFAULT_OCCUPATION_PRIORITY;
  }

  private static safeNonNegInt(value: number | undefined, fallback = 0): number {
    return typeof value === 'number' && Number.isFinite(value)
      ? Math.max(0, Math.floor(value))
      : fallback;
  }

  /**
   * Derive workforce demand by occupation from a list of settlement buildings.
   */
  public deriveBuildingJobDemands(buildings: readonly BuildingLike[]): Record<Occupation, number> {
    const demands: Record<Occupation, number> = {
      [Occupation.FARMER]: 0,
      [Occupation.LABORER]: 0,
      [Occupation.ARTISAN]: 0,
      [Occupation.MERCHANT]: 0,
      [Occupation.SPECIALIST]: 0,
    };

    for (const b of buildings) {
      if (!b || b.active === false) continue;
      if (b.owner !== undefined && b.owner !== 0) continue;
      const req =
        typeof b.type === 'string' && Object.prototype.hasOwnProperty.call(BUILDING_JOB_REQUIREMENTS, b.type)
          ? BUILDING_JOB_REQUIREMENTS[b.type]
          : undefined;
      if (req) {
        demands[req.occupation] += req.count;
      }
    }

    return demands;
  }

  /**
   * Calculate demographic breakdown and workforce distribution.
   */
  public calculate(inputs: HouseholdWorkforceInputs): WorkforceStats {
    const population = HouseholdWorkforceModel.safeNonNegInt(inputs.population);
    const maxPopulation = HouseholdWorkforceModel.safeNonNegInt(inputs.maxPopulation);
    const militaryPersonnel = HouseholdWorkforceModel.safeNonNegInt(inputs.militaryPersonnel);

    // 1. Households: derived from population hearth size
    const households = population > 0 ? Math.ceil(population / this.householdSize) : 0;

    // 2. Working-age population vs dependents
    const workingAgePopulation = Math.min(population, Math.round(population * this.workingAgeRatio));
    const dependents = Math.max(0, population - workingAgePopulation);

    // 3. Military manpower relationship: "People who fight are also people who could have worked"
    const availableWorkforce = Math.max(0, workingAgePopulation - militaryPersonnel);

    // 4. Occupation distribution and employment
    const occupationDistribution: Record<Occupation, number> = {
      [Occupation.FARMER]: 0,
      [Occupation.LABORER]: 0,
      [Occupation.ARTISAN]: 0,
      [Occupation.MERCHANT]: 0,
      [Occupation.SPECIALIST]: 0,
    };

    let employedWorkforce = 0;
    let laborShortfall = 0;

    if (inputs.jobDemands) {
      // Allocate available workforce to demand based on priority order
      let remainingWorkforce = availableWorkforce;
      let totalDemand = 0;

      for (const occ of this.priorityOrder) {
        const demand = HouseholdWorkforceModel.safeNonNegInt(inputs.jobDemands[occ]);
        totalDemand += demand;
        const assigned = Math.min(demand, remainingWorkforce);
        occupationDistribution[occ] = assigned;
        remainingWorkforce -= assigned;
        employedWorkforce += assigned;
      }

      // If surplus available workforce remains and there are non-priority demands:
      for (const occ of Object.values(Occupation)) {
        if (this.priorityOrder.includes(occ)) continue;
        const demand = HouseholdWorkforceModel.safeNonNegInt(inputs.jobDemands[occ]);
        totalDemand += demand;
        const assigned = Math.min(demand, remainingWorkforce);
        occupationDistribution[occ] = assigned;
        remainingWorkforce -= assigned;
        employedWorkforce += assigned;
      }

      laborShortfall = Math.max(0, totalDemand - employedWorkforce);
    } else {
      // Normative distribution across age weights
      const targetEmployed = inputs.employedCivilians !== undefined
        ? Math.min(availableWorkforce, HouseholdWorkforceModel.safeNonNegInt(inputs.employedCivilians))
        : availableWorkforce;

      employedWorkforce = targetEmployed;
      laborShortfall = 0;

      const currentAge = inputs.currentAge ?? Age.VILLAGE;
      const weights =
        typeof currentAge === 'string' && Object.prototype.hasOwnProperty.call(AGE_OCCUPATION_WEIGHTS, currentAge)
          ? AGE_OCCUPATION_WEIGHTS[currentAge]
          : AGE_OCCUPATION_WEIGHTS[Age.VILLAGE];

      let allocatedSoFar = 0;
      const occupations = Object.values(Occupation);

      for (let i = 0; i < occupations.length; i++) {
        const occ = occupations[i];
        if (i === occupations.length - 1) {
          // Last bucket gets the remainder to guarantee exact sum
          occupationDistribution[occ] = Math.max(0, employedWorkforce - allocatedSoFar);
        } else {
          // Independent rounding can overshoot the total (for example Villager
          // employed=10 rounds to 6+3+1+1=11). Clamp each bucket to the workers
          // still unallocated so the occupation sum never exceeds employment.
          const remainingWorkforce = Math.max(0, employedWorkforce - allocatedSoFar);
          const count = Math.min(remainingWorkforce, Math.round(employedWorkforce * weights[occ]));
          occupationDistribution[occ] = count;
          allocatedSoFar += count;
        }
      }
    }

    const unemployedWorkforce = Math.max(0, availableWorkforce - employedWorkforce);

    // 5. War exhaustion & urban commerce impact from military casualties / over-mobilization
    const recentMilitaryCasualties = typeof inputs.recentMilitaryCasualties === 'number'
      && Number.isFinite(inputs.recentMilitaryCasualties)
      ? Math.max(0, Math.round(inputs.recentMilitaryCasualties * 100) / 100)
      : 0;
    const mobilizationRate = workingAgePopulation > 0
      ? militaryPersonnel / workingAgePopulation
      : 0;
    const casualtyStress = Math.min(0.7, recentMilitaryCasualties / Math.max(4, workingAgePopulation));
    const overMobilizationStress = mobilizationRate > 0.5
      ? Math.min(0.3, (mobilizationRate - 0.5) * 0.6)
      : 0;
    const warExhaustion = Math.round(Math.min(1, casualtyStress + overMobilizationStress) * 100) / 100;

    const activeAmbientCivilians = HouseholdWorkforceModel.safeNonNegInt(inputs.activeAmbientCivilians);
    const panickingCivilians = HouseholdWorkforceModel.safeNonNegInt(inputs.panickingCivilians);
    const shelteredCivilians = HouseholdWorkforceModel.safeNonNegInt(inputs.shelteredCivilians);
    const affectedCivilians = Math.min(activeAmbientCivilians, panickingCivilians + shelteredCivilians);
    const civilianPanicRatio = activeAmbientCivilians > 0
      ? Math.round(Math.max(0, Math.min(1, affectedCivilians / activeAmbientCivilians)) * 100) / 100
      : 0;

    let commercePenalty = warExhaustion * 0.25;
    if (laborShortfall > 0 && militaryPersonnel > 0) {
      const totalJobDemand = employedWorkforce + laborShortfall;
      const shortfallRatio = totalJobDemand > 0 ? laborShortfall / totalJobDemand : 0;
      commercePenalty += shortfallRatio * 0.15;
    }
    if (civilianPanicRatio >= CIVILIAN_PANIC_COMMERCE_THRESHOLD) {
      const normalizedPanic =
        (civilianPanicRatio - CIVILIAN_PANIC_COMMERCE_THRESHOLD) /
        (1 - CIVILIAN_PANIC_COMMERCE_THRESHOLD);
      commercePenalty += normalizedPanic * CIVILIAN_PANIC_MAX_COMMERCE_PENALTY;
    }
    const commerceEfficiency = Math.round(Math.max(0.65, 1.0 - commercePenalty) * 100) / 100;

    // 6. Migration pressure
    const safeHappiness =
      typeof inputs.happiness === 'number' && Number.isFinite(inputs.happiness)
        ? inputs.happiness
        : 50;
    const safeFoodStock =
      typeof inputs.foodStock === 'number' && Number.isFinite(inputs.foodStock)
        ? inputs.foodStock
        : 0;
    const safeFoodDemand =
      typeof inputs.foodDemand === 'number' && Number.isFinite(inputs.foodDemand)
        ? inputs.foodDemand
        : Math.max(1, population);
    const migrationPressure = this.computeMigrationPressure({
      population,
      maxPopulation,
      happiness: safeHappiness,
      foodStock: safeFoodStock,
      foodDemand: safeFoodDemand,
      workingAgePopulation,
      militaryPersonnel,
      availableWorkforce,
      unemployedWorkforce,
      laborShortfall,
      warExhaustion,
      civilianPanicRatio,
    });

    const snapshot: WorkforceStats = {
      households,
      workingAgePopulation,
      dependents,
      militaryPersonnel,
      availableWorkforce,
      employedWorkforce,
      unemployedWorkforce,
      laborShortfall,
      migrationPressure,
      occupationDistribution,
      recentMilitaryCasualties,
      warExhaustion,
      commerceEfficiency,
      panickingCivilians,
      shelteredCivilians,
      civilianPanicRatio,
    };

    this.lastSnapshot = snapshot;
    return snapshot;
  }

  /**
   * Return the most recently calculated demographic snapshot.
   */
  public getLastSnapshot(): WorkforceStats | null {
    return this.lastSnapshot;
  }

  /**
   * Derived population growth multiplier (applied to tickPopulation).
   * Range [0.2, 1.8].
   */
  public getGrowthMultiplier(stats?: WorkforceStats): number {
    const snap = stats ?? this.lastSnapshot;
    if (!snap || !Number.isFinite(snap.migrationPressure)) return 1.0;
    // Positive pressure boosts growth up to +60%; negative pressure throttles growth down to 20%
    const mult = 1.0 + snap.migrationPressure * 0.6;
    return Math.max(0.2, Math.min(1.8, Math.round(mult * 100) / 100));
  }

  /**
   * Ratio of working-age population still available for civilian economy (0.0 - 1.0).
   * Represents workforce saturation / economic mobilization drain.
   */
  public getWorkforceAvailabilityRate(stats?: WorkforceStats): number {
    const snap = stats ?? this.lastSnapshot;
    if (
      !snap
      || !Number.isFinite(snap.workingAgePopulation)
      || snap.workingAgePopulation <= 0
      || !Number.isFinite(snap.availableWorkforce)
    ) {
      return 0;
    }
    const rate = Math.max(0, Math.min(1, snap.availableWorkforce / snap.workingAgePopulation));
    return Math.round(rate * 100) / 100;
  }

  /**
   * Calculate migration pressure score (-1.0 to +1.0).
   */
  private computeMigrationPressure(data: {
    population: number;
    maxPopulation: number;
    happiness: number;
    foodStock: number;
    foodDemand: number;
    workingAgePopulation: number;
    militaryPersonnel: number;
    availableWorkforce: number;
    unemployedWorkforce: number;
    laborShortfall: number;
    warExhaustion: number;
    civilianPanicRatio: number;
  }): number {
    // 1. Happiness factor (-1.0 to +1.0)
    const happinessFactor = Math.max(-1, Math.min(1, (data.happiness - 50) / 50));

    // 2. Housing headroom factor
    let housingFactor = 0;
    if (data.maxPopulation <= 0) {
      housingFactor = -1.0;
    } else if (data.population < data.maxPopulation) {
      housingFactor = Math.min(1.0, (data.maxPopulation - data.population) / data.maxPopulation);
    } else if (data.population === data.maxPopulation) {
      housingFactor = -0.2; // At capacity: growth slows
    } else {
      // Overcrowded
      housingFactor = Math.max(-1.0, -0.5 - (data.population - data.maxPopulation) / data.maxPopulation);
    }

    // 3. Food reserve factor
    const foodDemand = Math.max(1, data.foodDemand);
    let foodFactor = 0;
    if (data.foodStock <= 0) {
      foodFactor = -1.0; // Starvation
    } else if (data.foodStock < foodDemand) {
      foodFactor = -0.6;
    } else if (data.foodStock >= foodDemand * 5) {
      foodFactor = 0.6; // Ample stores
    } else {
      foodFactor = ((data.foodStock - foodDemand) / (foodDemand * 4)) * 0.6;
    }

    // 4. Employment opportunity vs job shortage
    let employmentFactor = 0;
    if (data.laborShortfall > 0) {
      // Open jobs attract immigrants
      employmentFactor = Math.min(0.4, data.laborShortfall / Math.max(1, data.workingAgePopulation));
    } else if (data.availableWorkforce > 0 && data.unemployedWorkforce / data.availableWorkforce > 0.4) {
      // High unemployment dampens attraction
      employmentFactor = -Math.min(0.4, (data.unemployedWorkforce / data.availableWorkforce - 0.4) * 0.8);
    }

    // 5. Military mobilization drain
    const mobilizationRate = data.workingAgePopulation > 0
      ? data.militaryPersonnel / data.workingAgePopulation
      : 0;
    const warFactor = mobilizationRate > 0.4
      ? -Math.min(0.5, (mobilizationRate - 0.4) * 0.9)
      : 0;

    // Weighted synthesis
    const raw = (
      happinessFactor * 0.35 +
      housingFactor * 0.25 +
      foodFactor * 0.20 +
      employmentFactor * 0.10 +
      warFactor * 0.10 -
      data.warExhaustion * 0.35 -
      data.civilianPanicRatio * CIVILIAN_PANIC_MIGRATION_WEIGHT
    );

    const clamped = Math.max(-1.0, Math.min(1.0, raw));
    return Math.round(clamped * 100) / 100;
  }
}
