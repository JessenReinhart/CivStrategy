import { describe, expect, it } from 'vitest';

import { BuildingType } from '../../types';
import {
  BASE_STORAGE_CAPACITY,
  calculateSettlementStorage,
  getBuildingStorageContribution,
  isStorageDropsite,
  MAX_STORAGE_BONUS_MULT,
} from './SettlementStorageModel';

describe('SettlementStorageModel (Living City Phase 5 #456)', () => {
  it('provides a safe base capacity fallback when no storage buildings exist', () => {
    const stats = calculateSettlementStorage([], { wood: 100, food: 200, gold: 50 });
    expect(stats.capacity).toEqual({
      wood: BASE_STORAGE_CAPACITY,
      food: BASE_STORAGE_CAPACITY,
      gold: BASE_STORAGE_CAPACITY,
    });
    expect(stats.hubCount).toBe(0);
    expect(stats.storageBonusMult).toBe(1);
    expect(stats.utilization).toEqual({ wood: 0.25, food: 0.5, gold: 0.13 });
  });

  it('aggregates storage capacity across Town Center, Market, Castle, Farm, and Lumber Camp', () => {
    const buildings = [
      { type: BuildingType.TOWN_CENTER, owner: 0, active: true },
      { type: BuildingType.MARKET, owner: 0, active: true },
      { type: BuildingType.CASTLE, owner: 0, active: true },
      { type: BuildingType.FARM, owner: 0, active: true },
      { type: BuildingType.LUMBER_CAMP, owner: 0, active: true },
      { type: BuildingType.MARKET, owner: 0, active: false }, // inactive ignored
    ];

    const stats = calculateSettlementStorage(buildings, { wood: 887, food: 1775, gold: 850 });
    // Base 400 + TC 600 + Market 400 + Castle 300 = 1700 (+75 wood from Lumber Camp, +75 food from Farm)
    expect(stats.capacity).toEqual({ wood: 1775, food: 1775, gold: 1700 });
    expect(stats.hubCount).toBe(3);
    expect(stats.storageBonusMult).toBe(1.1);
    expect(stats.utilization).toEqual({ wood: 0.5, food: 1, gold: 0.5 });
  });

  it('caps the auxiliary storage distribution bonus at MAX_STORAGE_BONUS_MULT', () => {
    const manyHubs = Array.from({ length: 8 }, () => ({ type: BuildingType.MARKET, owner: 0, active: true }));
    const stats = calculateSettlementStorage(manyHubs, { wood: 0, food: 0, gold: 0 });
    expect(stats.storageBonusMult).toBe(MAX_STORAGE_BONUS_MULT);
  });

  it('sanitizes non-finite stockpiles and skips nullish building entries without NaN propagation', () => {
    const stats = calculateSettlementStorage(
      [null as unknown as { type: BuildingType }, { type: BuildingType.MARKET, owner: 0, active: true }],
      { wood: Number.NaN, food: Number.POSITIVE_INFINITY, gold: -50 },
    );
    expect(stats.used).toEqual({ wood: 0, food: 0, gold: 0 });
    expect(stats.utilization).toEqual({ wood: 0, food: 0, gold: 0 });
    expect(stats.hubCount).toBe(1);
  });

  it('identifies Town Center, Market, and Castle as local dropsite hubs', () => {
    expect(isStorageDropsite(BuildingType.TOWN_CENTER)).toBe(true);
    expect(isStorageDropsite(BuildingType.MARKET)).toBe(true);
    expect(isStorageDropsite(BuildingType.CASTLE)).toBe(true);
    expect(isStorageDropsite(BuildingType.FARM)).toBe(false);
    expect(isStorageDropsite(BuildingType.HOUSE)).toBe(false);
    expect(getBuildingStorageContribution(BuildingType.MARKET)).toEqual({
      wood: 400,
      food: 400,
      gold: 400,
      isDropsite: true,
    });
    expect(getBuildingStorageContribution(BuildingType.HOUSE)).toBeNull();
  });

  it('ignores unknown and prototype-key building types instead of producing NaN storage stats', () => {
    const bogusTypes = ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'Unknown Keep'];
    for (const type of bogusTypes) {
      expect(getBuildingStorageContribution(type as BuildingType)).toBeNull();
      expect(isStorageDropsite(type as BuildingType)).toBe(false);
    }

    const stats = calculateSettlementStorage(
      [
        { type: 'constructor' as BuildingType, owner: 0, active: true },
        { type: 'Unknown Keep' as BuildingType, owner: 0, active: true },
        { type: BuildingType.MARKET, owner: 0, active: true },
      ],
      { wood: 100, food: 100, gold: 100 },
    );
    expect(stats.capacity).toEqual({
      wood: BASE_STORAGE_CAPACITY + 400,
      food: BASE_STORAGE_CAPACITY + 400,
      gold: BASE_STORAGE_CAPACITY + 400,
    });
    expect(stats.hubCount).toBe(1);
    expect(stats.storageBonusMult).toBe(1.05);
    expect(Number.isFinite(stats.utilization.wood)).toBe(true);
    expect(Number.isFinite(stats.utilization.food)).toBe(true);
    expect(Number.isFinite(stats.utilization.gold)).toBe(true);
  });
});
