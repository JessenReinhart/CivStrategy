import React from 'react';
import type Phaser from 'phaser';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({ default: {} }));

import type { EmergentDistrict } from '../game/runtime/EmergentDistrictModel';
import type { DistrictSnapshot } from '../game/systems/EmergentDistrictSystem';
import { DistrictListContent, DistrictPanel } from './DistrictPanel';
import { handleRenameInputKeyDown, hasDistrictChipChanged } from '../utils/districtPanelHelpers';

const sampleDistricts: EmergentDistrict[] = [
  {
    id: 'district_civic_2_2',
    archetype: 'civic',
    defaultName: 'Civic Quarter',
    name: 'Civic Quarter',
    isCustomNamed: false,
    centroid: { x: 420, y: 410 },
    radius: 150,
    buildingCount: 4,
    avgHpRatio: 1,
    prosperity: 88,
    status: 'thriving',
  },
  {
    id: 'district_market_5_2',
    archetype: 'market',
    defaultName: 'East Market District',
    name: 'Grand Bazaar',
    isCustomNamed: true,
    centroid: { x: 980, y: 405 },
    radius: 130,
    buildingCount: 2,
    avgHpRatio: 0.65,
    prosperity: 42,
    status: 'under_attack',
  },
];

describe('DistrictPanel list rendering (Living City Phase 6 #458)', () => {
  it('renders empty state guidance when no emergent districts exist yet', () => {
    const markup = renderToStaticMarkup(<DistrictListContent districts={[]} />);
    expect(markup).toContain('Build clusters of 2+ structures');
  });

  it('renders district names, prosperity, building counts, and status pills', () => {
    const markup = renderToStaticMarkup(<DistrictListContent districts={sampleDistricts} />);

    expect(markup).toContain('Civic Quarter');
    expect(markup).toContain('4 buildings');
    expect(markup).toContain('Prosperity 88%');
    expect(markup).toContain('Thriving');

    expect(markup).toContain('Grand Bazaar');
    expect(markup).toContain('2 buildings');
    expect(markup).toContain('Prosperity 42%');
    expect(markup).toContain('Under Attack');
  });

  it('renders realm settlements with supply status and garrison counts', () => {
    const markup = renderToStaticMarkup(
      <DistrictListContent
        districts={sampleDistricts}
        realm={{
          settlements: [
            {
              id: 'settlement_0_capital_2_2',
              owner: 0,
              role: 'capital',
              name: 'Capital',
              centroid: { x: 420, y: 410 },
              anchor: { x: 420, y: 410 },
              radius: 180,
              buildingCount: 6,
              militaryGarrison: 4,
              status: 'connected',
            },
            {
              id: 'settlement_0_farming_settlement_2_0',
              owner: 0,
              role: 'farming_settlement',
              name: 'North Farming Settlement',
              centroid: { x: 420, y: 50 },
              anchor: { x: 420, y: 50 },
              radius: 130,
              buildingCount: 3,
              militaryGarrison: 0,
              status: 'raided',
            },
          ],
          regionalRoutes: [],
          satelliteCount: 1,
          connectedSatellites: 0,
          raidedRoutes: 1,
        }}
      />,
    );

    expect(markup).toContain('Realm (2)');
    expect(markup).toContain('North Farming Settlement');
    expect(markup).toContain('Route Raided');
    expect(markup).toContain('4 garrison');
  });

  it('renders active thriving bonus badges, paused raid state, and stable unlock hints', () => {
    const withStable: EmergentDistrict[] = [
      ...sampleDistricts,
      {
        id: 'district_craftsmen_1_3',
        archetype: 'craftsmen',
        defaultName: 'West Craftsmen Quarter',
        name: 'West Craftsmen Quarter',
        isCustomNamed: false,
        centroid: { x: 200, y: 600 },
        radius: 120,
        buildingCount: 2,
        avgHpRatio: 1,
        prosperity: 70,
        status: 'stable',
      },
    ];
    const markup = renderToStaticMarkup(<DistrictListContent districts={withStable} />);

    expect(markup).toContain('✦ Active: +1 Happiness');
    expect(markup).toContain('Bonus paused (+2 Gold/s)');
    expect(markup).toContain('Thriving unlocks +2 Wood/s');
  });

  it('renders active, paused, and isolated satellite settlement role bonuses in RealmSettlementList', () => {
    const markup = renderToStaticMarkup(
      <DistrictListContent
        districts={[]}
        realm={{
          settlements: [
            {
              id: 'settlement_0_capital_1_1',
              owner: 0,
              role: 'capital',
              name: 'Capital',
              centroid: { x: 400, y: 400 },
              anchor: { x: 400, y: 400 },
              radius: 220,
              buildingCount: 6,
              militaryGarrison: 3,
              status: 'connected',
            },
            {
              id: 'settlement_0_port_4_1',
              owner: 0,
              role: 'port',
              name: 'East Harbor Port',
              centroid: { x: 1100, y: 400 },
              anchor: { x: 1100, y: 400 },
              radius: 130,
              buildingCount: 2,
              militaryGarrison: 0,
              status: 'connected',
            },
            {
              id: 'settlement_0_fort_4_4',
              owner: 0,
              role: 'fort',
              name: 'South Border Fort',
              centroid: { x: 1100, y: 1100 },
              anchor: { x: 1100, y: 1100 },
              radius: 140,
              buildingCount: 1,
              militaryGarrison: 0,
              status: 'connected',
            },
            {
              id: 'settlement_0_farming_1_4',
              owner: 0,
              role: 'farming_settlement',
              name: 'South Farming Settlement',
              centroid: { x: 400, y: 1100 },
              anchor: { x: 400, y: 1100 },
              radius: 130,
              buildingCount: 3,
              militaryGarrison: 0,
              status: 'raided',
            },
            {
              id: 'settlement_0_mining_9_1',
              owner: 0,
              role: 'mining_settlement',
              name: 'Far Mining Outpost',
              centroid: { x: 3500, y: 400 },
              anchor: { x: 3500, y: 400 },
              radius: 120,
              buildingCount: 1,
              militaryGarrison: 0,
              status: 'isolated',
            },
          ],
          regionalRoutes: [],
          satelliteCount: 4,
          connectedSatellites: 2,
          raidedRoutes: 1,
        }}
      />,
    );

    expect(markup).toContain('✦ Active: +2 Gold/s Maritime Trade');
    expect(markup).toContain('(garrison to project territory)');
    expect(markup).toContain('Bonus paused (+2 Food/s)');
    expect(markup).toContain('Link to Capital for +1 Wood/s, +1 Gold/s');
  });

  it('renders tactical urban cover badges for intact, under-attack, and broken districts', () => {
    const tacticalDistricts: EmergentDistrict[] = [
      ...sampleDistricts,
      {
        id: 'district_military_3_1',
        archetype: 'military',
        defaultName: 'North Military Quarter',
        name: 'North Military Quarter',
        isCustomNamed: false,
        centroid: { x: 620, y: 180 },
        radius: 150,
        buildingCount: 3,
        avgHpRatio: 0.92,
        prosperity: 58,
        status: 'under_attack',
      },
    ];
    const markup = renderToStaticMarkup(<DistrictListContent districts={tacticalDistricts} />);

    // Intact Civic Quarter shows passive tactical cover
    expect(markup).toContain('🛡 +12% DEF');
    // Intact Military Quarter under attack highlights active defending aura
    expect(markup).toContain('🛡 Defending: +20% DEF');
    // Damaged Grand Bazaar (<75% HP) shows broken cover
    expect(markup).toContain('🛡 Cover broken (&lt;75% HP)');
  });

  it('renders inline settlement rename controls and active edit form in RealmSettlementList', () => {
    const realm = {
      settlements: [
        {
          id: 'settlement_0_capital_1_1',
          owner: 0,
          role: 'capital' as const,
          name: 'Roma',
          defaultName: 'Capital',
          isCustomNamed: true,
          centroid: { x: 400, y: 400 },
          anchor: { x: 400, y: 400 },
          radius: 160,
          buildingCount: 5,
          militaryGarrison: 2,
          status: 'connected' as const,
        },
        {
          id: 'settlement_0_fort_5_2',
          owner: 0,
          role: 'fort' as const,
          name: 'East Border Fort',
          defaultName: 'East Border Fort',
          isCustomNamed: false,
          centroid: { x: 1300, y: 400 },
          anchor: { x: 1300, y: 400 },
          radius: 130,
          buildingCount: 2,
          militaryGarrison: 4,
          status: 'connected' as const,
        },
      ],
      regionalRoutes: [],
      satelliteCount: 1,
      connectedSatellites: 1,
      raidedRoutes: 0,
    };

    const markup = renderToStaticMarkup(
      <DistrictListContent
        districts={sampleDistricts}
        realm={realm}
        editingSettlementId="settlement_0_fort_5_2"
        settlementDraftName="Castra Orientis"
        onStartEditSettlement={() => {}}
      />,
    );

    expect(markup).toContain('title="Rename settlement"');
    expect(markup).toContain('aria-label="Rename settlement"');
    expect(markup).toContain('value="Castra Orientis"');
    expect(markup).toContain('title="Save settlement name"');
  });

  it('renders aggregated realm & district yield summary, raided-first regional routes, and route focus cues (#629)', () => {
    const markup = renderToStaticMarkup(
      <DistrictListContent
        districts={sampleDistricts}
        bonuses={{
          thrivingCount: 1,
          disruptedCount: 1,
          foodBonusPerTick: 2,
          woodBonusPerTick: 0,
          goldBonusPerTick: 2,
          happinessBonus: 1,
          trainingSpeedMultiplier: 1.1,
        }}
        realmBonuses={{
          activeSatelliteCount: 1,
          disruptedSatelliteCount: 1,
          foodBonusPerTick: 2,
          woodBonusPerTick: 1,
          goldBonusPerTick: 0,
          happinessBonus: 0,
          trainingSpeedMultiplier: 1.0,
          suppliedFortCount: 1,
        }}
        realm={{
          settlements: [
            {
              id: 'settlement_0_capital_1_1',
              owner: 0,
              role: 'capital',
              name: 'Capital',
              centroid: { x: 400, y: 400 },
              anchor: { x: 400, y: 400 },
              radius: 160,
              buildingCount: 4,
              militaryGarrison: 2,
              status: 'connected',
            },
          ],
          regionalRoutes: [
            {
              id: 'route-active',
              owner: 0,
              fromSettlementId: 'sat-mine',
              toSettlementId: 'settlement_0_capital_1_1',
              fromName: 'East Mining Outpost',
              toName: 'Capital',
              cargo: 'wood',
              fromX: 1200,
              fromY: 400,
              toX: 400,
              toY: 400,
              distance: 800,
              disrupted: false,
            },
            {
              id: 'route-raided',
              owner: 0,
              fromSettlementId: 'sat-farm',
              toSettlementId: 'settlement_0_capital_1_1',
              fromName: 'North Farming Settlement',
              toName: 'Capital',
              cargo: 'food',
              fromX: 400,
              fromY: 100,
              toX: 400,
              toY: 400,
              distance: 300,
              disrupted: true,
            },
          ],
          satelliteCount: 2,
          connectedSatellites: 1,
          raidedRoutes: 1,
        }}
        onFocusRoute={() => undefined}
      />,
    );

    // Yield summary chips + paused count
    expect(markup).toContain('Active Realm Bonuses');
    expect(markup).toContain('+4 Food/s');
    expect(markup).toContain('+1 Wood/s');
    expect(markup).toContain('+2 Gold/s');
    expect(markup).toContain('+1 Happiness');
    expect(markup).toContain('+10% Training');
    expect(markup).toContain('1 Fort');
    expect(markup).toContain('2 paused');

    // Regional Supply Routes section with raided-first ordering & focus button title
    expect(markup).toContain('Supply Routes (2)');
    expect(markup).toContain('1 raided');
    expect(markup).toContain('Food convoy');
    expect(markup).toContain('Wood convoy');
    expect(markup).toContain('Focus camera on North Farming Settlement to Capital route');
    expect(markup.indexOf('North Farming Settlement → Capital')).toBeLessThan(
      markup.indexOf('East Mining Outpost → Capital'),
    );

    // Under-attack district surfaces before thriving district
    expect(markup.indexOf('Grand Bazaar')).toBeLessThan(markup.indexOf('Civic Quarter'));
  });

  it('renders convoy escort coverage pill, Escorted/Ambush route badges, and active ambush quick-focus buttons', () => {
    const markup = renderToStaticMarkup(
      <DistrictListContent
        districts={[]}
        realm={{
          settlements: [],
          regionalRoutes: [
            {
              id: 'route-escorted',
              owner: 0,
              distance: 1080,
              fromSettlementId: 'sat-1',
              fromName: 'East Mining Outpost',
              toSettlementId: 'cap-1',
              toName: 'Capital',
              fromX: 1400,
              fromY: 800,
              toX: 400,
              toY: 400,
              cargo: 'wood',
              disrupted: false,
            },
            {
              id: 'route-ambushed',
              owner: 0,
              distance: 1200,
              fromSettlementId: 'sat-2',
              fromName: 'North Farming Settlement',
              toSettlementId: 'cap-1',
              toName: 'Capital',
              fromX: 400,
              fromY: 1600,
              toX: 400,
              toY: 400,
              cargo: 'food',
              disrupted: true,
            },
          ],
          satelliteCount: 2,
          connectedSatellites: 1,
          raidedRoutes: 1,
        }}
        convoySecurity={{
          activeConvoys: 2,
          escortedConvoys: 1,
          escortedRouteIds: ['route-escorted'],
          activeAmbushes: [
            { routeId: 'route-ambushed', x: 640, y: 920, isRegional: true, remainingMs: 5000 },
          ],
        }}
        onFocusRoute={() => undefined}
        onFocusAmbush={() => undefined}
      />,
    );

    expect(markup).toContain('1 Ambush');
    expect(markup).toContain('Regional Ambush');
    expect(markup).toContain('Escorted');
    expect(markup).toContain('Ambush');
    expect(markup).toContain('Focus camera on active ambush along North Farming Settlement to Capital');
  });
});

describe('DistrictPanel memoization', () => {
  it('exports a memoized component with a stable displayName', () => {
    expect(DistrictPanel.displayName).toBe('DistrictPanel');
  });
});

describe('DistrictPanel closed-drawer re-render gating & rename Escape isolation (#853)', () => {
  const baseSnapshot: DistrictSnapshot = {
    districts: [
      {
        id: 'district_civic_2_2',
        archetype: 'civic',
        defaultName: 'Civic Quarter',
        name: 'Civic Quarter',
        isCustomNamed: false,
        centroid: { x: 420, y: 410 },
        radius: 150,
        buildingCount: 4,
        avgHpRatio: 1,
        prosperity: 88,
        status: 'thriving',
      },
    ],
    labelsVisible: true,
    realm: {
      settlements: [],
      regionalRoutes: [],
      satelliteCount: 1,
      connectedSatellites: 1,
      raidedRoutes: 0,
    },
  };

  it('skips closed-drawer re-renders when only prosperity, names, or label visibility change', () => {
    expect(hasDistrictChipChanged(baseSnapshot, baseSnapshot)).toBe(false);

    const routineTick: DistrictSnapshot = {
      ...baseSnapshot,
      labelsVisible: false,
      districts: [
        {
          ...baseSnapshot.districts[0],
          name: 'High Civic Quarter',
          prosperity: 94,
          buildingCount: 5,
        },
      ],
    };
    expect(hasDistrictChipChanged(baseSnapshot, routineTick)).toBe(false);
  });

  it('triggers chip updates when quarter count, satellite count, or alert badge changes', () => {
    const addedQuarter: DistrictSnapshot = {
      ...baseSnapshot,
      districts: [...baseSnapshot.districts, sampleDistricts[1]],
    };
    expect(hasDistrictChipChanged(baseSnapshot, addedQuarter)).toBe(true);

    const addedSatellite: DistrictSnapshot = {
      ...baseSnapshot,
      realm: {
        ...baseSnapshot.realm!,
        satelliteCount: 2,
      },
    };
    expect(hasDistrictChipChanged(baseSnapshot, addedSatellite)).toBe(true);

    const raidStarted: DistrictSnapshot = {
      ...baseSnapshot,
      districts: [
        {
          ...baseSnapshot.districts[0],
          status: 'under_attack',
        },
      ],
    };
    expect(hasDistrictChipChanged(baseSnapshot, raidStarted)).toBe(true);

    const ambushStarted: DistrictSnapshot = {
      ...baseSnapshot,
      convoySecurity: {
        activeConvoys: 1,
        escortedConvoys: 0,
        escortedRouteIds: [],
        activeAmbushes: [
          { routeId: 'route-1', x: 500, y: 500, isRegional: true, remainingMs: 4000 },
        ],
      },
    };
    expect(hasDistrictChipChanged(baseSnapshot, ambushStarted)).toBe(true);
  });

  it('isolates Escape inside rename inputs via preventDefault and stopPropagation', () => {
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    const onCancel = vi.fn();

    expect(
      handleRenameInputKeyDown({ key: 'Escape', preventDefault, stopPropagation }, onCancel),
    ).toBe(true);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(stopPropagation).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('leaves non-Escape keys untouched inside rename inputs', () => {
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    const onCancel = vi.fn();

    expect(
      handleRenameInputKeyDown({ key: 'Enter', preventDefault, stopPropagation }, onCancel),
    ).toBe(false);
    expect(
      handleRenameInputKeyDown({ key: 'n', preventDefault, stopPropagation }, onCancel),
    ).toBe(false);
    expect(preventDefault).not.toHaveBeenCalled();
    expect(stopPropagation).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('exposes aria-expanded="false" on the collapsed Realm toggle button', () => {
    const fakeGame = {
      events: {
        on: vi.fn(),
        off: vi.fn(),
        emit: vi.fn(),
      },
    } as unknown as Phaser.Game;

    const markup = renderToStaticMarkup(<DistrictPanel gameInstance={fakeGame} />);
    expect(markup).toContain('aria-expanded="false"');
  });
});
