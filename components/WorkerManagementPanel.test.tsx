import React from 'react';
import type Phaser from 'phaser';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({ default: {} }));

import { Occupation, UnitType, type WorkforceStats } from '../types';
import type { WorkforceSnapshot } from '../game/systems/StrongholdWorkforceSystem';
import { countRaidPausedWorkplaces, hasWorkforceChipChanged } from '../utils/workerPanelHelpers';
import {
  MilitiaLevyBar,
  SocietySummarySection,
  WorkerManagementPanel,
  WorkforceFocusBar,
  WorkplaceRow,
} from './WorkerManagementPanel';

const baseWorkforce: WorkforceStats = {
  households: 6,
  workingAgePopulation: 16,
  dependents: 8,
  militaryPersonnel: 4,
  availableWorkforce: 12,
  employedWorkforce: 10,
  unemployedWorkforce: 2,
  laborShortfall: 0,
  migrationPressure: 0.52,
  occupationDistribution: {
    [Occupation.FARMER]: 4,
    [Occupation.LABORER]: 3,
    [Occupation.ARTISAN]: 2,
    [Occupation.MERCHANT]: 1,
    [Occupation.SPECIALIST]: 0,
  },
  recentMilitaryCasualties: 0,
  warExhaustion: 0,
  commerceEfficiency: 1,
};

describe('WorkerManagementPanel society summary', () => {
  it.each([
    [0.6, 'Booming'],
    [0.25, 'Growing'],
    [0, 'Stable'],
    [-0.25, 'Stagnant'],
    [-0.6, 'Strained'],
  ])('renders migration trend %f as %s', (migrationPressure, expectedLabel) => {
    const markup = renderToStaticMarkup(
      <SocietySummarySection workforce={{ ...baseWorkforce, migrationPressure }} />,
    );
    expect(markup).toContain(expectedLabel);
  });

  it('renders households, mobilized manpower, migration trend, and active occupations', () => {
    const markup = renderToStaticMarkup(<SocietySummarySection workforce={baseWorkforce} />);

    expect(markup).toContain('6 hearths');
    expect(markup).toContain('4 mobilized');
    expect(markup).toContain('Booming');
    expect(markup).toContain('Farmers 4');
    expect(markup).toContain('Laborers 3');
    expect(markup).toContain('Artisans 2');
    expect(markup).toContain('Merchants 1');
    expect(markup).not.toContain('Specialists');
    expect(markup).not.toContain('War strain');
  });

  it('surfaces war strain, recent losses, and commerce impact when casualties hit', () => {
    const markup = renderToStaticMarkup(
      <SocietySummarySection
        workforce={{
          ...baseWorkforce,
          migrationPressure: -0.5,
          recentMilitaryCasualties: 5,
          warExhaustion: 0.42,
          commerceEfficiency: 0.89,
        }}
      />,
    );

    expect(markup).toContain('Strained');
    expect(markup).toContain('War strain (42%)');
    expect(markup).toContain('5 recent losses');
    expect(markup).toContain('Commerce 89%');
  });

  it('renders logistics cart counts, raided route warnings, and storage hub capacity', () => {
    const markup = renderToStaticMarkup(
      <SocietySummarySection
        workforce={baseWorkforce}
        storage={{
          capacity: { wood: 1400, food: 1475, gold: 1400 },
          used: { wood: 300, food: 500, gold: 200 },
          utilization: { wood: 0.21, food: 0.34, gold: 0.14 },
          hubCount: 2,
          storageBonusMult: 1.05,
        }}
        logistics={{
          activeRoutes: 5,
          activeCarts: 4,
          disruptedRoutes: 1,
          totalDeliveries: 12,
          totalRaids: 1,
        }}
      />,
    );

    expect(markup).toContain('4 supply carts');
    expect(markup).toContain('1 raided');
    expect(markup).toContain('2 hubs · 1475 cap');
  });

  it('renders active and raided production chain badges in the logistics summary', () => {
    const markup = renderToStaticMarkup(
      <SocietySummarySection
        workforce={baseWorkforce}
        logistics={{
          activeRoutes: 4,
          activeCarts: 3,
          disruptedRoutes: 1,
          totalDeliveries: 10,
          totalRaids: 1,
          productionChains: {
            chains: [
              { id: 'provisions', label: 'Provisions', status: 'active', activeLinks: 2, disruptedLinks: 0 },
              { id: 'crafted_goods', label: 'Goods', status: 'disrupted', activeLinks: 0, disruptedLinks: 1 },
              { id: 'armaments', label: 'Armaments', status: 'active', activeLinks: 1, disruptedLinks: 0 },
            ],
            foodBonusPerTick: 4,
            goldBonusPerTick: 0,
            happinessBonus: 1,
            trainingSpeedMultiplier: 1.2,
          },
        }}
      />,
    );

    expect(markup).toContain('Provisions +4f');
    expect(markup).toContain('Goods · raided');
    expect(markup).toContain('Armaments +20%');
  });

  it('surfaces fleeing and sheltering civilian raid panic alongside commerce disruption', () => {
    const markup = renderToStaticMarkup(
      <SocietySummarySection
        workforce={{
          ...baseWorkforce,
          panickingCivilians: 4,
          shelteredCivilians: 6,
          civilianPanicRatio: 0.65,
          commerceEfficiency: 0.85,
        }}
      />,
    );

    expect(markup).toContain('Raid panic (4 fleeing, 6 sheltering)');
    expect(markup).toContain('Commerce 85%');
  });
});

describe('WorkerManagementPanel workplace rows', () => {
  it('renders district attribution, raid-paused badge, and camera focus button', () => {
    const markup = renderToStaticMarkup(
      <WorkplaceRow
        workplace={{
          id: 'b-1',
          type: 'Farm',
          name: 'Farm',
          capacity: 2,
          target: 2,
          filled: 0,
          efficiencyPct: 0,
          acceptedResources: ['food'],
          districtName: 'South Farmlands',
          priorityTier: 'deferred',
          staffingReason: 'under_attack',
        }}
        onSetTarget={() => undefined}
        onFocusBuilding={() => undefined}
      />,
    );

    expect(markup).toContain('South Farmlands');
    expect(markup).toContain('Raid paused');
    expect(markup).toContain('Focus camera on Farm');
    expect(markup).toContain('Focus camera on Farm in South Farmlands');
  });

  it('surfaces Food crisis and Winter priority badges while keeping normal rows quiet', () => {
    const crisisMarkup = renderToStaticMarkup(
      <WorkplaceRow
        workplace={{
          id: 'b-2',
          type: 'Farm',
          name: 'Farm',
          capacity: 2,
          target: 2,
          filled: 2,
          efficiencyPct: 100,
          districtName: 'North Farmlands',
          priorityTier: 'critical',
          staffingReason: 'food_crisis',
        }}
        onSetTarget={() => undefined}
      />,
    );
    expect(crisisMarkup).toContain('Food crisis');

    const winterMarkup = renderToStaticMarkup(
      <WorkplaceRow
        workplace={{
          id: 'b-3',
          type: 'Lumber Camp',
          name: 'Lumber Camp',
          capacity: 2,
          target: 2,
          filled: 1,
          efficiencyPct: 50,
          priorityTier: 'high',
          staffingReason: 'winter_food',
        }}
        onSetTarget={() => undefined}
      />,
    );
    expect(winterMarkup).toContain('Winter priority');

    const normalMarkup = renderToStaticMarkup(
      <WorkplaceRow
        workplace={{
          id: 'b-4',
          type: 'Market',
          name: 'Market',
          capacity: 2,
          target: 2,
          filled: 2,
          efficiencyPct: 100,
          priorityTier: 'normal',
          staffingReason: 'essential_chain',
        }}
        onSetTarget={() => undefined}
      />,
    );
    expect(normalMarkup).not.toContain('Raid paused');
    expect(normalMarkup).not.toContain('Food crisis');
    expect(normalMarkup).not.toContain('Winter priority');
  });

  it('renders Policy focus badge for workplaces elevated by a Workforce Focus decree', () => {
    const markup = renderToStaticMarkup(
      <WorkplaceRow
        workplace={{
          id: 'b-5',
          type: 'Market',
          name: 'Market',
          capacity: 2,
          target: 2,
          filled: 1,
          efficiencyPct: 50,
          priorityTier: 'high',
          staffingReason: 'policy_focus',
        }}
        onSetTarget={() => undefined}
      />,
    );
    expect(markup).toContain('Policy focus');
  });
});

describe('WorkerManagementPanel Workforce Focus bar', () => {
  it('renders all four policy decrees and marks the active policy with aria-pressed', () => {
    const markup = renderToStaticMarkup(
      <WorkforceFocusBar activeFocus="timber" onSelectFocus={() => undefined} />,
    );

    expect(markup).toContain('Workforce Focus');
    expect(markup).toContain('Balanced');
    expect(markup).toContain('Harvest');
    expect(markup).toContain('Timber');
    expect(markup).toContain('Commerce');
    expect(markup).toMatch(/aria-pressed="true"[^>]*>Timber<\/button>/);
    expect(markup).toMatch(/aria-pressed="false"[^>]*>Balanced<\/button>/);
  });
});

describe('WorkerManagementPanel Militia Levy bar', () => {
  it('renders enabled Raise Militia button with resource & happiness trade-off when ready', () => {
    const markup = renderToStaticMarkup(
      <MilitiaLevyBar
        status={{
          available: true,
          cooldownRemainingMs: 0,
          foodCost: 30,
          woodCost: 20,
          happinessPenalty: 4,
          unitType: UnitType.PIKESMAN,
        }}
        onCallMilitia={() => undefined}
      />,
    );

    expect(markup).toContain('Militia Levy');
    expect(markup).toContain('Raise Militia');
    expect(markup).toContain('30f · 20w · 1 worker · -4 mood');
    expect(markup).not.toContain('disabled=""');
  });

  it('renders countdown and disabled state during cooldown or worker shortage', () => {
    const coolingMarkup = renderToStaticMarkup(
      <MilitiaLevyBar
        status={{
          available: false,
          cooldownRemainingMs: 18_200,
          foodCost: 30,
          woodCost: 20,
          happinessPenalty: 4,
          unitType: UnitType.PIKESMAN,
          reason: 'cooldown',
        }}
        onCallMilitia={() => undefined}
      />,
    );

    expect(coolingMarkup).toContain('Muster ready in 19s');
    expect(coolingMarkup).toContain('>19s</button>');
    expect(coolingMarkup).toContain('disabled=""');

    const lowWorkersMarkup = renderToStaticMarkup(
      <MilitiaLevyBar
        status={{
          available: false,
          cooldownRemainingMs: 0,
          foodCost: 30,
          woodCost: 20,
          happinessPenalty: 4,
          unitType: UnitType.PIKESMAN,
          reason: 'insufficient_workers',
        }}
        onCallMilitia={() => undefined}
      />,
    );

    expect(lowWorkersMarkup).toContain('Keep at least 2 civilians');
    expect(lowWorkersMarkup).toContain('disabled=""');
  });
});

describe('WorkerManagementPanel memoization', () => {
  it('exports a memoized component with a stable displayName', () => {
    expect(WorkerManagementPanel.displayName).toBe('WorkerManagementPanel');
  });
});

describe('WorkerManagementPanel closed-drawer re-render gating & memoization (#855)', () => {
  const baseSnapshot: WorkforceSnapshot = {
    totalVillagers: 6,
    assignedVillagers: 4,
    idleVillagers: 2,
    filledSlots: 4,
    openSlots: 1,
    enabledSlots: 5,
    totalSlots: 6,
    workforceFocus: 'balanced',
    buildings: [
      {
        id: 'b-farm-1',
        type: 'Farm',
        name: 'Farm',
        capacity: 3,
        target: 3,
        filled: 2,
        efficiencyPct: 67,
        priorityTier: 'normal',
        staffingReason: 'essential_chain',
      },
      {
        id: 'b-lumber-1',
        type: 'Lumber Camp',
        name: 'Lumber Camp',
        capacity: 3,
        target: 2,
        filled: 2,
        efficiencyPct: 100,
        priorityTier: 'normal',
        staffingReason: 'essential_chain',
      },
    ],
  };

  it('counts raid-paused workplaces without double-counting deferred + under_attack rows', () => {
    expect(countRaidPausedWorkplaces(baseSnapshot.buildings)).toBe(0);
    expect(
      countRaidPausedWorkplaces([
        { ...baseSnapshot.buildings[0], priorityTier: 'deferred', staffingReason: 'under_attack' },
        { ...baseSnapshot.buildings[1], priorityTier: 'normal', staffingReason: 'under_attack' },
      ]),
    ).toBe(2);
  });

  it('skips closed/collapsed re-renders when only efficiency, focus, or militia cooldowns change', () => {
    expect(hasWorkforceChipChanged(baseSnapshot, baseSnapshot)).toBe(false);

    const routineTick: WorkforceSnapshot = {
      ...baseSnapshot,
      workforceFocus: 'harvest',
      buildings: [
        { ...baseSnapshot.buildings[0], efficiencyPct: 95, priorityTier: 'high', staffingReason: 'policy_focus' },
        baseSnapshot.buildings[1],
      ],
      militiaLevy: {
        available: false,
        reason: 'cooldown',
        cooldownRemainingMs: 12000,
        foodCost: 25,
        woodCost: 15,
        happinessPenalty: 4,
        unitType: UnitType.PIKESMAN,
      },
    };
    expect(hasWorkforceChipChanged(baseSnapshot, routineTick)).toBe(false);
  });

  it('triggers chip updates when assigned, idle, openSlots (unraided), or raid-paused counts change', () => {
    expect(
      hasWorkforceChipChanged(baseSnapshot, { ...baseSnapshot, assignedVillagers: 5 }),
    ).toBe(true);
    expect(
      hasWorkforceChipChanged(baseSnapshot, { ...baseSnapshot, idleVillagers: 1 }),
    ).toBe(true);
    expect(
      hasWorkforceChipChanged(baseSnapshot, { ...baseSnapshot, openSlots: 2 }),
    ).toBe(true);

    const raided: WorkforceSnapshot = {
      ...baseSnapshot,
      buildings: [
        { ...baseSnapshot.buildings[0], priorityTier: 'deferred', staffingReason: 'under_attack' },
        baseSnapshot.buildings[1],
      ],
    };
    expect(hasWorkforceChipChanged(baseSnapshot, raided)).toBe(true);
    // While raid-paused badge is shown instead of OPEN, openSlots changes alone do not alter the chip.
    expect(hasWorkforceChipChanged(raided, { ...raided, openSlots: 4 })).toBe(false);
  });

  it('exposes aria-expanded="false" on the collapsed Workforce chip and memoized subcomponents', () => {
    const fakeGame = {
      events: {
        on: vi.fn(),
        off: vi.fn(),
        emit: vi.fn(),
      },
    } as unknown as Phaser.Game;

    const markup = renderToStaticMarkup(<WorkerManagementPanel gameInstance={fakeGame} />);
    expect(markup).toContain('aria-expanded="false"');
    expect(WorkplaceRow.displayName).toBe('WorkplaceRow');
    expect(WorkforceFocusBar.displayName).toBe('WorkforceFocusBar');
    expect(MilitiaLevyBar.displayName).toBe('MilitiaLevyBar');
    expect(SocietySummarySection.displayName).toBe('SocietySummarySection');
  });
});
