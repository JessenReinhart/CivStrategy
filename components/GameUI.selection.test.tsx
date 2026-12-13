import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GameUI } from './GameUI';
import {
  Age,
  BuildingType,
  FormationType,
  GameResult,
  type GameStats,
  MapMode,
  Season,
  UnitStance,
} from '../types';

const baseStats: GameStats = {
  population: 8,
  maxPopulation: 20,
  happiness: 80,
  happinessChange: 0,
  resources: { wood: 500, food: 500, gold: 500 },
  rates: { wood: 0, food: 0, gold: 0, foodConsumption: 0 },
  taxRate: 0,
  gameSpeed: 1,
  mapMode: MapMode.FIXED,
  peacefulMode: false,
  treatyTimeRemaining: 0,
  bloomIntensity: 1,
  tiltShiftEnabled: false,
  tiltShiftBlur: 1.0,
  currentFormation: FormationType.BOX,
  currentStance: UnitStance.AGGRESSIVE,
  currentAge: Age.VILLAGE,
  ageProgress: 0,
  nextAge: null,
  currentSeason: Season.SUMMER,
  notifications: [],
  activeResearch: null,
  completedTechs: [],
  gameResult: GameResult.PLAYING,
};

const renderSelectedBuilding = (
  type: BuildingType,
  owner: number,
  gameSpeed = baseStats.gameSpeed,
  selectedBuildingInfo?: GameStats['selectedBuildingInfo'],
) => renderToStaticMarkup(
  <GameUI
    stats={{ ...baseStats, gameSpeed, selectedBuildingOwner: owner, selectedBuildingInfo }}
    onBuild={() => undefined}
    onSpawnUnit={() => undefined}
    onToggleDemolish={() => undefined}
    onRegrowForest={() => undefined}
    onQuit={() => undefined}
    selectedCount={0}
    selectedBuildingType={type}
    onDemolishSelected={() => undefined}
    currentAge={Age.VILLAGE}
    ageProgress={0}
    nextAge={null}
    onAdvanceAge={() => undefined}
    onReleaseGarrison={() => undefined}
  />,
);

const renderNotifications = () => renderToStaticMarkup(
  <GameUI
    stats={{
      ...baseStats,
      notifications: [
        { id: 1, text: 'Food stockpile is running low', severity: 'warning', timestamp: Date.now() - 120_000, duration: 300_000 },
        { id: 2, text: 'Enemy forces are approaching!', severity: 'danger', timestamp: Date.now() - 5_000, duration: 300_000 },
      ],
    }}
    onBuild={() => undefined}
    onSpawnUnit={() => undefined}
    onToggleDemolish={() => undefined}
    onRegrowForest={() => undefined}
    onQuit={() => undefined}
    selectedCount={0}
    selectedBuildingType={null}
    onDemolishSelected={() => undefined}
    currentAge={Age.VILLAGE}
    ageProgress={0}
    nextAge={null}
    onAdvanceAge={() => undefined}
  />,
);

describe('GameUI selected building command ownership', () => {
  it('keeps production and waypoint controls visible for a player Barracks', () => {
    const html = renderSelectedBuilding(BuildingType.BARRACKS, 0);

    expect(html).toContain('Pikesman');
    expect(html).toContain('Demolish');
    expect(html).toContain('Right Click map to set waypoint');
    expect(html).not.toContain('Enemy structure · inspection only');
  });

  it('keeps a hostile Barracks inspectable without exposing player commands', () => {
    const html = renderSelectedBuilding(BuildingType.BARRACKS, 1);

    expect(html).toContain('Barracks');
    expect(html).toContain('Enemy structure · inspection only');
    expect(html).not.toContain('Pikesman');
    expect(html).not.toContain('Demolish');
    expect(html).not.toContain('Right Click map to set waypoint');
  });

  it('does not expose other player-only building actions on hostile structures', () => {
    const hostileLumberCamp = renderSelectedBuilding(BuildingType.LUMBER_CAMP, 1);
    const hostileCastle = renderSelectedBuilding(BuildingType.CASTLE, 1);

    expect(hostileLumberCamp).not.toContain('Regrow');
    expect(hostileLumberCamp).not.toContain('Demolish');
    expect(hostileCastle).not.toContain('Release');
    expect(hostileCastle).not.toContain('Demolish');
    expect(hostileCastle).not.toContain('Right Click with units to garrison');
  });

  it('renders a restored authoritative simulation speed instead of an independent UI default', () => {
    const html = renderSelectedBuilding(BuildingType.BARRACKS, 0, 0.75);

    expect(html).toContain('Set speed 0.75×');
    expect(html).toContain('0.75×');
  });

  it('renders the neutral AAA notification feed with inferred event categories and newest first', () => {
    const html = renderNotifications();

    expect(html).toContain('Recent events');
    expect(html).toContain('Economy');
    expect(html).toContain('Military');
    expect(html).toContain('Dismiss notification: Enemy forces are approaching!');
    expect(html.indexOf('Enemy forces are approaching!')).toBeLessThan(html.indexOf('Food stockpile is running low'));
    expect(html).toContain('hud-notification-card');
    expect(html).not.toContain('shrink-toast-bar');
  });

  it('omits the spurious No Worker warning on non-worker buildings while showing storage and Living City context', () => {
    const html = renderSelectedBuilding(BuildingType.MARKET, 0, 1, {
      type: BuildingType.MARKET,
      requiresWorker: false,
      hasWorker: false,
      nearbyResources: 0,
      resourceLabel: '',
      storage: { wood: 150, food: 150, gold: 100, isDropsite: true },
      district: {
        name: 'Market District',
        archetype: 'market',
        status: 'thriving',
        effectLabel: '+1 Gold/s',
      },
      settlement: {
        name: 'East Outpost',
        role: 'satellite_village',
        status: 'connected',
      },
      roadTier: 3,
      supplyRoutes: { connected: 2, raided: 1, regional: 1 },
      hp: 250,
      maxHp: 250,
      isRepairing: false,
    });

    expect(html).not.toContain('⚠ No Worker');
    expect(html).toContain('Storage +150W +150F +100G');
    expect(html).toContain('Market District · +1 Gold/s');
    expect(html).toContain('East Outpost');
    expect(html).toContain('Paved Road');
    expect(html).toContain('2 Convoys · 1 Raided');
  });

  it('keeps worker status and renders Farm soil fertility and Barracks armaments badges', () => {
    const farmHtml = renderSelectedBuilding(BuildingType.FARM, 0, 1, {
      type: BuildingType.FARM,
      requiresWorker: true,
      hasWorker: true,
      nearbyResources: 1,
      resourceLabel: 'fertile land',
      terrainYieldPercent: 125,
      hp: 150,
      maxHp: 150,
      isRepairing: false,
    });

    expect(farmHtml).toContain('✓ Working');
    expect(farmHtml).toContain('Soil 125%');

    const barracksHtml = renderSelectedBuilding(BuildingType.BARRACKS, 0, 1, {
      type: BuildingType.BARRACKS,
      requiresWorker: false,
      hasWorker: false,
      nearbyResources: 0,
      resourceLabel: '',
      armamentsBonusPercent: 15,
      hp: 300,
      maxHp: 300,
      isRepairing: false,
    });

    expect(barracksHtml).not.toContain('⚠ No Worker');
    expect(barracksHtml).toContain('Armaments +15% train');
  });
});
