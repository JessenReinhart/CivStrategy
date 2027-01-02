import { describe, expect, it } from 'vitest';

import {
  Age,
  FormationType,
  GameResult,
  type GameStats,
  MapMode,
  Occupation,
  Season,
  UnitStance,
} from '../../types';
import {
  buildLivingCityHudTelemetry,
  resolveLivingCityRibbonPill,
} from './LivingCityHudModel';

function makeStats(overrides: Partial<GameStats> = {}): GameStats {
  return {
    population: 16,
    maxPopulation: 24,
    happiness: 78,
    happinessChange: 2,
    resources: { wood: 320, food: 410, gold: 250 },
    rates: { wood: 14, food: 18, gold: 9, foodConsumption: 8 },
    taxRate: 0,
    gameSpeed: 1,
    mapMode: MapMode.FIXED,
    peacefulMode: false,
    treatyTimeRemaining: 0,
    bloomIntensity: 1,
    tiltShiftEnabled: false,
    tiltShiftBlur: 1,
    currentFormation: FormationType.BOX,
    currentStance: UnitStance.HOLD,
    currentAge: Age.TOWN,
    ageProgress: 0,
    nextAge: null,
    currentSeason: Season.SUMMER,
    notifications: [],
    activeResearch: null,
    completedTechs: [],
    gameResult: GameResult.PLAYING,
    ...overrides,
  };
}

const baseOccupations: Record<Occupation, number> = {
  [Occupation.FARMER]: 4,
  [Occupation.LABORER]: 3,
  [Occupation.ARTISAN]: 2,
  [Occupation.MERCHANT]: 1,
  [Occupation.SPECIALIST]: 0,
};

describe('LivingCityHudModel', () => {
  it('returns null status pill and clean baseline tooltips when Living City stats are quiet or absent', () => {
    const telemetry = buildLivingCityHudTelemetry(makeStats());
    expect(telemetry.statusPill).toBeNull();
    expect(telemetry.woodNearCap).toBe(false);
    expect(telemetry.foodNearCap).toBe(false);
    expect(telemetry.goldNearCap).toBe(false);
    expect(telemetry.woodTooltip).toContain('Wood: 320 (+14/tick)');
    expect(telemetry.foodTooltip).toContain('Food: 410 (+10/tick');
    expect(telemetry.goldTooltip).toContain('Gold: 250 (+9/tick)');
    expect(telemetry.populationTooltip).toBe('Population: 16/24');
    expect(telemetry.moraleTooltip).toContain('Morale: 78% (+2)');
  });

  it('surfaces raided supply routes at highest priority over panic, strain, storage, and active chains', () => {
    const stats = makeStats({
      workforce: {
        households: 4,
        workingAgePopulation: 10,
        dependents: 6,
        militaryPersonnel: 4,
        availableWorkforce: 6,
        employedWorkforce: 6,
        unemployedWorkforce: 0,
        laborShortfall: 2,
        migrationPressure: -0.2,
        occupationDistribution: baseOccupations,
        warExhaustion: 0.35,
        commerceEfficiency: 0.78,
        panickingCivilians: 5,
        shelteredCivilians: 3,
        civilianPanicRatio: 0.25,
      },
      storage: {
        capacity: { wood: 1000, food: 1000, gold: 1000 },
        used: { wood: 950, food: 400, gold: 300 },
        utilization: { wood: 0.95, food: 0.4, gold: 0.3 },
        hubCount: 2,
        storageBonusMult: 1.05,
      },
      logistics: {
        activeRoutes: 3,
        activeCarts: 4,
        disruptedRoutes: 2,
        totalDeliveries: 12,
        totalRaids: 3,
        productionChains: {
          chains: [
            { id: 'provisions', label: 'Provisions', status: 'disrupted', activeLinks: 1, disruptedLinks: 1 },
            { id: 'crafted_goods', label: 'Goods', status: 'active', activeLinks: 2, disruptedLinks: 0 },
            { id: 'armaments', label: 'Armaments', status: 'inactive', activeLinks: 0, disruptedLinks: 0 },
          ],
          foodBonusPerTick: 2,
          goldBonusPerTick: 6,
          happinessBonus: 1,
          trainingSpeedMultiplier: 1,
        },
      },
    });

    const telemetry = buildLivingCityHudTelemetry(stats);
    expect(telemetry.statusPill?.id).toBe('raided-routes');
    expect(telemetry.statusPill?.tone).toBe('danger');
    expect(telemetry.statusPill?.label).toBe('2 Routes Raided');
    expect(telemetry.statusPill?.tooltip).toContain('2 raided routes');
    expect(telemetry.statusPill?.tooltip).toContain('press V');
    expect(telemetry.woodNearCap).toBe(true);
    expect(telemetry.foodNearCap).toBe(false);
    expect(telemetry.woodTooltip).toContain('Storage 950/1000 (95%)');
    expect(telemetry.woodTooltip).toContain('Warehouse distribution +5%');
    expect(telemetry.foodTooltip).toContain('Provisions chain disrupted');
    expect(telemetry.goldTooltip).toContain('Crafted Goods +6/tick');
    expect(telemetry.goldTooltip).toContain('Commerce efficiency 78%');
    expect(telemetry.populationTooltip).toContain('4 households');
    expect(telemetry.populationTooltip).toContain('2 labor shortfall');
    expect(telemetry.populationTooltip).toContain('Migration: Strained');
    expect(telemetry.moraleTooltip).toContain('8 citizens sheltering/fleeing');
    expect(telemetry.moraleTooltip).toContain('War exhaustion 35%');
  });

  it('surfaces civilian raid panic when no routes are raided', () => {
    const pill = resolveLivingCityRibbonPill(
      makeStats({
        workforce: {
          households: 5,
          workingAgePopulation: 12,
          dependents: 4,
          militaryPersonnel: 2,
          availableWorkforce: 10,
          employedWorkforce: 8,
          unemployedWorkforce: 2,
          laborShortfall: 0,
          migrationPressure: 0.1,
          occupationDistribution: baseOccupations,
          panickingCivilians: 4,
          shelteredCivilians: 2,
          civilianPanicRatio: 0.2,
        },
      }),
    );

    expect(pill?.id).toBe('civilian-panic');
    expect(pill?.tone).toBe('danger');
    expect(pill?.label).toBe('Fleeing 4 · Sheltering 2');
  });

  it('labels sheltered-only civilians as sheltering, not fleeing', () => {
    const pill = resolveLivingCityRibbonPill(
      makeStats({
        workforce: {
          households: 5,
          workingAgePopulation: 12,
          dependents: 4,
          militaryPersonnel: 2,
          availableWorkforce: 10,
          employedWorkforce: 8,
          unemployedWorkforce: 2,
          laborShortfall: 0,
          migrationPressure: 0.1,
          occupationDistribution: baseOccupations,
          panickingCivilians: 0,
          shelteredCivilians: 5,
          civilianPanicRatio: 0.2,
        },
      }),
    );

    expect(pill?.id).toBe('civilian-panic');
    expect(pill?.tone).toBe('danger');
    expect(pill?.label).toBe('Citizens Sheltering (5)');
    expect(pill?.label).not.toContain('Fleeing');
  });

  it('labels fleeing-only civilians with the fleeing count', () => {
    const pill = resolveLivingCityRibbonPill(
      makeStats({
        workforce: {
          households: 5,
          workingAgePopulation: 12,
          dependents: 4,
          militaryPersonnel: 2,
          availableWorkforce: 10,
          employedWorkforce: 8,
          unemployedWorkforce: 2,
          laborShortfall: 0,
          migrationPressure: 0.1,
          occupationDistribution: baseOccupations,
          panickingCivilians: 3,
          shelteredCivilians: 0,
          civilianPanicRatio: 0.1,
        },
      }),
    );

    expect(pill?.id).toBe('civilian-panic');
    expect(pill?.label).toBe('Citizens Fleeing (3)');
  });

  it('surfaces war strain or labor shortfall before storage and active chains', () => {
    const warPill = resolveLivingCityRibbonPill(
      makeStats({
        workforce: {
          households: 5,
          workingAgePopulation: 12,
          dependents: 4,
          militaryPersonnel: 7,
          availableWorkforce: 5,
          employedWorkforce: 5,
          unemployedWorkforce: 0,
          laborShortfall: 0,
          migrationPressure: 0,
          occupationDistribution: baseOccupations,
          warExhaustion: 0.28,
        },
      }),
    );
    expect(warPill?.id).toBe('workforce-strain');
    expect(warPill?.tone).toBe('warning');
    expect(warPill?.label).toBe('War Strain 28%');

    const laborPill = resolveLivingCityRibbonPill(
      makeStats({
        workforce: {
          households: 5,
          workingAgePopulation: 12,
          dependents: 4,
          militaryPersonnel: 4,
          availableWorkforce: 8,
          employedWorkforce: 8,
          unemployedWorkforce: 0,
          laborShortfall: 3,
          migrationPressure: 0.25,
          occupationDistribution: baseOccupations,
        },
      }),
    );
    expect(laborPill?.id).toBe('workforce-strain');
    expect(laborPill?.label).toBe('Labor -3');
  });

  it('surfaces near-cap storage warning when utilization reaches 85%', () => {
    const pill = resolveLivingCityRibbonPill(
      makeStats({
        storage: {
          capacity: { wood: 1000, food: 1000, gold: 1000 },
          used: { wood: 500, food: 910, gold: 300 },
          utilization: { wood: 0.5, food: 0.91, gold: 0.3 },
          hubCount: 1,
          storageBonusMult: 1,
        },
      }),
    );

    expect(pill?.id).toBe('storage-near-cap');
    expect(pill?.tone).toBe('warning');
    expect(pill?.label).toBe('Food 91%');
  });

  it('surfaces positive active chains & convoys summary when city is healthy', () => {
    const pill = resolveLivingCityRibbonPill(
      makeStats({
        logistics: {
          activeRoutes: 2,
          activeCarts: 3,
          disruptedRoutes: 0,
          totalDeliveries: 15,
          totalRaids: 0,
          productionChains: {
            chains: [
              { id: 'provisions', label: 'Provisions', status: 'active', activeLinks: 2, disruptedLinks: 0 },
              { id: 'crafted_goods', label: 'Goods', status: 'active', activeLinks: 1, disruptedLinks: 0 },
              { id: 'armaments', label: 'Armaments', status: 'inactive', activeLinks: 0, disruptedLinks: 0 },
            ],
            foodBonusPerTick: 4,
            goldBonusPerTick: 3,
            happinessBonus: 1,
            trainingSpeedMultiplier: 1,
          },
        },
      }),
    );

    expect(pill?.id).toBe('logistics-active');
    expect(pill?.tone).toBe('positive');
    expect(pill?.label).toBe('2 Chains · 3 Carts');
  });

  it('keeps pill accessible names free of build-bar category words to prevent strict button selector collisions', () => {
    const buildBarCollision = /Economy|Military|Civic|Defense|House|Barracks/i;
    const baseWorkforce = {
      households: 4,
      workingAgePopulation: 10,
      dependents: 6,
      militaryPersonnel: 2,
      availableWorkforce: 8,
      employedWorkforce: 6,
      unemployedWorkforce: 2,
      laborShortfall: 0,
      migrationPressure: 0,
      occupationDistribution: baseOccupations,
      warExhaustion: 0,
      commerceEfficiency: 1,
      panickingCivilians: 0,
      shelteredCivilians: 0,
      civilianPanicRatio: 0,
    };
    const baseLogistics = {
      activeRoutes: 1,
      activeCarts: 0,
      disruptedRoutes: 0,
      totalDeliveries: 0,
      totalRaids: 0,
      productionChains: {
        chains: [],
        foodBonusPerTick: 0,
        goldBonusPerTick: 0,
        happinessBonus: 0,
        trainingSpeedMultiplier: 1,
      },
    };
    const states: GameStats[] = [
      makeStats({ logistics: { ...baseLogistics, disruptedRoutes: 1 } }),
      makeStats({ workforce: { ...baseWorkforce, panickingCivilians: 4, civilianPanicRatio: 0.3 } }),
      makeStats({ workforce: { ...baseWorkforce, panickingCivilians: 4, shelteredCivilians: 2, civilianPanicRatio: 0.3 } }),
      makeStats({ workforce: { ...baseWorkforce, warExhaustion: 0.4 } }),
      makeStats({
        storage: {
          capacity: { wood: 1000, food: 1000, gold: 1000 },
          used: { wood: 900, food: 200, gold: 100 },
          utilization: { wood: 0.9, food: 0.2, gold: 0.1 },
          hubCount: 1,
          storageBonusMult: 1,
        },
      }),
      makeStats({ logistics: { ...baseLogistics, activeCarts: 2 } }),
    ];

    for (const snapshot of states) {
      const pill = resolveLivingCityRibbonPill(snapshot);
      expect(pill).not.toBeNull();
      expect(pill?.label).not.toMatch(buildBarCollision);
      expect(pill?.ariaLabel).not.toMatch(buildBarCollision);
    }
  });

  it('detects peak storage near-cap even when another resource utilization is NaN and sanitizes non-finite HUD fields', () => {
    const telemetry = buildLivingCityHudTelemetry(
      makeStats({
        population: Number.NaN,
        maxPopulation: Number.POSITIVE_INFINITY,
        happiness: Number.NaN,
        happinessChange: Number.NaN,
        resources: { wood: Number.NaN, food: Number.POSITIVE_INFINITY, gold: -5 },
        rates: { wood: Number.NaN, food: Number.NaN, gold: Number.POSITIVE_INFINITY, foodConsumption: Number.NaN },
        storage: {
          capacity: { wood: 1000, food: 1000, gold: 1000 },
          used: { wood: Number.NaN, food: 940, gold: 100 },
          utilization: { wood: Number.NaN, food: 0.94, gold: 0.1 },
          hubCount: 1,
          storageBonusMult: Number.NaN,
        },
        workforce: {
          households: Number.NaN,
          workingAgePopulation: 0,
          dependents: 0,
          militaryPersonnel: Number.NaN,
          availableWorkforce: Number.NaN,
          employedWorkforce: Number.NaN,
          unemployedWorkforce: 0,
          laborShortfall: Number.NaN,
          migrationPressure: Number.NaN,
          occupationDistribution: baseOccupations,
          warExhaustion: Number.NaN,
          panickingCivilians: Number.NaN,
          shelteredCivilians: Number.NaN,
          civilianPanicRatio: Number.NaN,
        },
        logistics: {
          activeRoutes: 1,
          activeCarts: Number.NaN,
          disruptedRoutes: Number.NaN,
          totalDeliveries: 0,
          totalRaids: 0,
        },
      }),
    );

    // Food near-cap must still surface even though Wood utilization is NaN
    expect(telemetry.woodNearCap).toBe(false);
    expect(telemetry.foodNearCap).toBe(true);
    expect(telemetry.goldNearCap).toBe(false);
    expect(telemetry.statusPill?.id).toBe('storage-near-cap');
    expect(telemetry.statusPill?.label).toBe('Food 94%');

    // No tooltip or pill text should ever emit "NaN" or "Infinity"
    for (const text of [
      telemetry.woodTooltip,
      telemetry.foodTooltip,
      telemetry.goldTooltip,
      telemetry.populationTooltip,
      telemetry.moraleTooltip,
      telemetry.statusPill?.tooltip ?? '',
      telemetry.statusPill?.label ?? '',
    ]) {
      expect(text).not.toContain('NaN');
      expect(text).not.toContain('Infinity');
    }
  });

  it('reports a disrupted Goods chain in the Gold tooltip even when a stale bonus is present', () => {
    const telemetry = buildLivingCityHudTelemetry(makeStats({
      logistics: {
        activeRoutes: 2,
        activeCarts: 1,
        disruptedRoutes: 1,
        totalDeliveries: 4,
        totalRaids: 1,
        productionChains: {
          chains: [
            { id: 'provisions', label: 'Provisions', status: 'inactive', activeLinks: 0, disruptedLinks: 0 },
            { id: 'crafted_goods', label: 'Goods', status: 'disrupted', activeLinks: 0, disruptedLinks: 2 },
            { id: 'armaments', label: 'Armaments', status: 'inactive', activeLinks: 0, disruptedLinks: 0 },
          ],
          foodBonusPerTick: 0,
          goldBonusPerTick: 6,
          happinessBonus: 0,
          trainingSpeedMultiplier: 1,
        },
      },
    }));

    expect(telemetry.goldTooltip).toContain('Gold: 250 (+9/tick)');
    expect(telemetry.goldTooltip).toContain('Goods chain disrupted');
    expect(telemetry.goldTooltip).not.toContain('Crafted Goods');
  });

  it('reports an active Goods chain with no bonus and stays quiet when the chain is inactive', () => {
    const activeZero = buildLivingCityHudTelemetry(makeStats({
      logistics: {
        activeRoutes: 1,
        activeCarts: 1,
        disruptedRoutes: 0,
        totalDeliveries: 2,
        totalRaids: 0,
        productionChains: {
          chains: [
            { id: 'provisions', label: 'Provisions', status: 'inactive', activeLinks: 0, disruptedLinks: 0 },
            { id: 'crafted_goods', label: 'Goods', status: 'active', activeLinks: 1, disruptedLinks: 0 },
            { id: 'armaments', label: 'Armaments', status: 'inactive', activeLinks: 0, disruptedLinks: 0 },
          ],
          foodBonusPerTick: 0,
          goldBonusPerTick: 0,
          happinessBonus: 0,
          trainingSpeedMultiplier: 1,
        },
      },
    }));
    expect(activeZero.goldTooltip).toContain('Goods chain active');
    expect(activeZero.goldTooltip).not.toContain('Crafted Goods');

    const inactive = buildLivingCityHudTelemetry(makeStats({
      logistics: {
        activeRoutes: 1,
        activeCarts: 1,
        disruptedRoutes: 0,
        totalDeliveries: 2,
        totalRaids: 0,
        productionChains: {
          chains: [
            { id: 'provisions', label: 'Provisions', status: 'inactive', activeLinks: 0, disruptedLinks: 0 },
            { id: 'crafted_goods', label: 'Goods', status: 'inactive', activeLinks: 0, disruptedLinks: 0 },
            { id: 'armaments', label: 'Armaments', status: 'inactive', activeLinks: 0, disruptedLinks: 0 },
          ],
          foodBonusPerTick: 0,
          goldBonusPerTick: 0,
          happinessBonus: 0,
          trainingSpeedMultiplier: 1,
        },
      },
    }));
    expect(inactive.goldTooltip).toBe('Gold: 250 (+9/tick)');
  });
});
