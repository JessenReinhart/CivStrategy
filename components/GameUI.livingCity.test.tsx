import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GameUI } from './GameUI';
import {
  Age,
  FormationType,
  GameResult,
  type GameStats,
  MapMode,
  Occupation,
  Season,
  UnitStance,
} from '../types';

const baseStats: GameStats = {
  population: 14,
  maxPopulation: 24,
  happiness: 80,
  happinessChange: 1,
  resources: { wood: 450, food: 380, gold: 210 },
  rates: { wood: 12, food: 16, gold: 8, foodConsumption: 6 },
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
};

const baseOccupations: Record<Occupation, number> = {
  [Occupation.FARMER]: 4,
  [Occupation.LABORER]: 3,
  [Occupation.ARTISAN]: 2,
  [Occupation.MERCHANT]: 1,
  [Occupation.SPECIALIST]: 0,
};

const renderHud = (overrides: Partial<GameStats> = {}) =>
  renderToStaticMarkup(
    <GameUI
      stats={{ ...baseStats, ...overrides }}
      onBuild={() => undefined}
      onSpawnUnit={() => undefined}
      onToggleDemolish={() => undefined}
      onRegrowForest={() => undefined}
      onQuit={() => undefined}
      selectedCount={0}
      selectedBuildingType={null}
      onDemolishSelected={() => undefined}
      currentAge={overrides.currentAge ?? baseStats.currentAge}
      ageProgress={0}
      nextAge={null}
      onAdvanceAge={() => undefined}
    />,
  );

describe('GameUI Living City top-ribbon telemetry', () => {
  it('omits the status pill when Living City telemetry is quiet to avoid early-game clutter', () => {
    const html = renderHud();
    expect(html).not.toContain('data-testid="living-city-hud-pill"');
    expect(html).toContain('Wood: 450 (+12/tick)');
    expect(html).toContain('Food: 380 (+10/tick');
  });

  it('renders a danger pill when supply routes are raided and surfaces storage + chain tooltips', () => {
    const html = renderHud({
      storage: {
        capacity: { wood: 1000, food: 1000, gold: 1000 },
        used: { wood: 920, food: 380, gold: 210 },
        utilization: { wood: 0.92, food: 0.38, gold: 0.21 },
        hubCount: 2,
        storageBonusMult: 1.05,
      },
      logistics: {
        activeRoutes: 3,
        activeCarts: 2,
        disruptedRoutes: 1,
        totalDeliveries: 9,
        totalRaids: 1,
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

    expect(html).toContain('data-testid="living-city-hud-pill"');
    expect(html).toContain('data-pill-id="raided-routes"');
    expect(html).toContain('Route Raided');
    expect(html).toContain('Storage 920/1000 (92%)');
    expect(html).toContain('Warehouse distribution +5%');
    expect(html).toContain('Crafted Goods +6/tick');
  });

  it('renders a positive chains & convoys pill and household breakdown when settlement is thriving', () => {
    const html = renderHud({
      workforce: {
        households: 4,
        workingAgePopulation: 10,
        dependents: 4,
        militaryPersonnel: 2,
        availableWorkforce: 8,
        employedWorkforce: 7,
        unemployedWorkforce: 1,
        laborShortfall: 0,
        migrationPressure: 0.3,
        occupationDistribution: baseOccupations,
      },
      logistics: {
        activeRoutes: 2,
        activeCarts: 3,
        disruptedRoutes: 0,
        totalDeliveries: 14,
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
    });

    expect(html).toContain('data-pill-id="logistics-active"');
    expect(html).toContain('2 Chains · 3 Carts');
    expect(html).toContain('4 households');
    expect(html).toContain('Migration: Growing');
  });
});
