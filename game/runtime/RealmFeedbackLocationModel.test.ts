import { describe, expect, it } from 'vitest';
import type { RealmSettlement } from './RealmSettlementModel';
import {
  formatSeasonTransitionMessage,
  resolveUrbanEventLocation,
} from './RealmFeedbackLocationModel';

function makeSettlement(overrides: Partial<RealmSettlement> = {}): RealmSettlement {
  return {
    id: 'settlement_capital',
    owner: 0,
    role: 'capital',
    name: 'Capital',
    centroid: { x: 1000, y: 1000 },
    anchor: { x: 1000, y: 1000 },
    radius: 300,
    buildingCount: 8,
    militaryGarrison: 2,
    status: 'connected',
    ...overrides,
  };
}

describe('RealmFeedbackLocationModel', () => {
  it('returns plain district name inside the capital settlement', () => {
    const capital = makeSettlement();
    const label = resolveUrbanEventLocation({
      x: 1040,
      y: 1020,
      districtName: 'Market District',
      settlements: [capital],
    });
    expect(label).toBe('Market District');
  });

  it('pairs district name with satellite settlement name outside the capital', () => {
    const capital = makeSettlement();
    const satellite = makeSettlement({
      id: 'settlement_north_farm',
      role: 'farming_settlement',
      name: 'North Farmlands',
      centroid: { x: 2400, y: 800 },
      radius: 220,
    });

    const label = resolveUrbanEventLocation({
      x: 2450,
      y: 820,
      districtName: 'Granary Quarter',
      settlements: [capital, satellite],
    });
    expect(label).toBe('Granary Quarter (North Farmlands)');
  });

  it('falls back to satellite settlement name when no formal district exists yet', () => {
    const miningOutpost = makeSettlement({
      id: 'settlement_west_mine',
      role: 'mining_settlement',
      name: 'West Mining Outpost',
      centroid: { x: 400, y: 2000 },
      radius: 160,
      buildingCount: 1,
    });

    const label = resolveUrbanEventLocation({
      x: 460,
      y: 2030,
      districtName: null,
      settlements: [miningOutpost],
    });
    expect(label).toBe('West Mining Outpost');
  });

  it('ignores enemy settlements and returns null in open wilderness or invalid coordinates', () => {
    const enemyTown = makeSettlement({
      id: 'enemy_town',
      owner: 1,
      role: 'satellite_village',
      name: 'Enemy Town',
      centroid: { x: 3000, y: 3000 },
    });

    expect(
      resolveUrbanEventLocation({
        x: 3010,
        y: 3010,
        districtName: null,
        settlements: [enemyTown],
      }),
    ).toBeNull();

    expect(
      resolveUrbanEventLocation({
        x: Number.NaN,
        y: 1000,
        districtName: 'Market District',
        settlements: [makeSettlement()],
      }),
    ).toBeNull();
  });

  it('formats seasonal transition bulletins case-insensitively with a safe fallback', () => {
    expect(formatSeasonTransitionMessage('Spring')).toContain('Spring has arrived');
    expect(formatSeasonTransitionMessage('SUMMER')).toContain('Summer has arrived');
    expect(formatSeasonTransitionMessage('autumn')).toContain('Autumn has arrived');
    expect(formatSeasonTransitionMessage('Winter')).toContain('Winter has arrived');
    expect(formatSeasonTransitionMessage('Monsoon')).toBe('Season changed to Monsoon');
  });

  it('guards malformed settlement entries, NaN radii, and empty/non-string season inputs', () => {
    const malformed = [
      null as unknown as RealmSettlement,
      makeSettlement({ id: 'bad', centroid: { x: Number.NaN, y: 2000 }, radius: 500 }),
      makeSettlement({
        id: 'nan_radius_outpost',
        role: 'farming_settlement',
        name: 'East Outpost',
        centroid: { x: 400, y: 2000 },
        radius: Number.NaN,
      }),
    ];

    expect(
      resolveUrbanEventLocation({
        x: 450,
        y: 2000,
        districtName: null,
        settlements: malformed,
      }),
    ).toBe('East Outpost');

    expect(formatSeasonTransitionMessage('   ')).toBe('Season changed');
    expect(formatSeasonTransitionMessage(undefined as unknown as string)).toBe('Season changed');
  });
});
