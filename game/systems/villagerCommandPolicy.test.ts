import { describe, expect, it } from 'vitest';

import {
  canBuildingAcceptResource,
  findOptimalDropsite,
  formatVillagerCarryBadge,
  getVillagerCarryCommandPolicy,
  type DropsiteCandidate,
} from './villagerCommandPolicy';

describe('villager carried-resource command policy', () => {
  const currentDropsite = {};
  const anotherBuilding = {};

  it('allows normal commands when the villager has no pending load', () => {
    expect(getVillagerCarryCommandPolicy({
      carryAmount: 0,
      carryType: null,
      jobBuilding: currentDropsite,
    }, anotherBuilding)).toBe('allow');
  });

  it('allows normal commands when carryAmount is non-finite or carryType is blank', () => {
    expect(getVillagerCarryCommandPolicy({
      carryAmount: Number.POSITIVE_INFINITY,
      carryType: 'wood',
      jobBuilding: currentDropsite,
    }, anotherBuilding)).toBe('allow');

    expect(getVillagerCarryCommandPolicy({
      carryAmount: Number.NaN,
      carryType: 'gold',
      jobBuilding: currentDropsite,
    }, anotherBuilding)).toBe('allow');

    expect(getVillagerCarryCommandPolicy({
      carryAmount: 5,
      carryType: '   ',
      jobBuilding: currentDropsite,
    }, anotherBuilding)).toBe('allow');
  });

  it('keeps the current deposit trip when the current dropsite is clicked again', () => {
    expect(getVillagerCarryCommandPolicy({
      carryAmount: 5,
      carryType: 'gold',
      jobBuilding: currentDropsite,
    }, currentDropsite)).toBe('keep-current');
  });

  it('defers a different job or ground rally until the carried load is deposited', () => {
    const villager = {
      carryAmount: 5,
      carryType: 'gold',
      jobBuilding: currentDropsite,
    };

    expect(getVillagerCarryCommandPolicy(villager, anotherBuilding)).toBe('defer');
    expect(getVillagerCarryCommandPolicy(villager, null)).toBe('defer');
  });

  it('matches valid dropsite buildings per resource category', () => {
    expect(canBuildingAcceptResource('Town Center', 'gold')).toBe(true);
    expect(canBuildingAcceptResource('Town Center', 'wood')).toBe(true);
    expect(canBuildingAcceptResource('Lumber Camp', 'wood')).toBe(true);
    expect(canBuildingAcceptResource('Lumber Camp', 'food')).toBe(false);
    expect(canBuildingAcceptResource("Hunter's Lodge", 'food')).toBe(true);
    expect(canBuildingAcceptResource('Quarry', 'stone')).toBe(true);
  });

  it('treats player Markets and Castles as dropsites for wood, food, and gold', () => {
    expect(canBuildingAcceptResource('Market', 'wood')).toBe(true);
    expect(canBuildingAcceptResource('Market', 'food')).toBe(true);
    expect(canBuildingAcceptResource('Market', 'gold')).toBe(true);
    expect(canBuildingAcceptResource('Castle', 'wood')).toBe(true);
    expect(canBuildingAcceptResource('Castle', 'food')).toBe(true);
    expect(canBuildingAcceptResource('Castle', 'gold')).toBe(true);
    expect(canBuildingAcceptResource('Castle', 'gem')).toBe(false);
  });

  it('selects the nearest living dropsite that accepts the carried resource', () => {
    const candidates: DropsiteCandidate[] = [
      { id: 'tc-1', type: 'Town Center', x: 500, y: 500, hp: 1200 },
      { id: 'lc-destroyed', type: 'Lumber Camp', x: 110, y: 110, hp: 0 },
      { id: 'lc-near', type: 'Lumber Camp', x: 180, y: 160, hp: 400 },
      { id: 'hl-near', type: "Hunter's Lodge", x: 120, y: 120, hp: 400 },
    ];

    const bestWood = findOptimalDropsite(100, 100, 'wood', candidates);
    expect(bestWood?.id).toBe('lc-near');

    const bestGold = findOptimalDropsite(100, 100, 'gold', candidates);
    expect(bestGold?.id).toBe('tc-1');
  });

  it('skips candidates with non-finite hp/coordinates and handles non-finite villager coordinates', () => {
    const candidates: DropsiteCandidate[] = [
      { id: 'lc-nan-hp', type: 'Lumber Camp', x: 105, y: 105, hp: Number.NaN },
      { id: 'lc-nan-pos', type: 'Lumber Camp', x: Number.NaN, y: 105, hp: 400 },
      { id: 'lc-inf-pos', type: 'Lumber Camp', x: 105, y: Number.POSITIVE_INFINITY, hp: 400 },
      { id: 'lc-valid', type: 'Lumber Camp', x: 200, y: 200, hp: 400 },
    ];

    expect(findOptimalDropsite(100, 100, '  WOOD ', candidates)?.id).toBe('lc-valid');
    expect(findOptimalDropsite(Number.NaN, 100, 'wood', candidates)).toBeNull();
    expect(findOptimalDropsite(100, Number.POSITIVE_INFINITY, 'wood', candidates)).toBeNull();
    expect(findOptimalDropsite(100, 100, '   ', candidates)).toBeNull();
  });

  it('routes gold to a closer Market or Castle dropsite instead of only Town Centers', () => {
    const candidates: DropsiteCandidate[] = [
      { id: 'tc-far', type: 'Town Center', x: 500, y: 500, hp: 1200 },
      { id: 'market-near', type: 'Market', x: 130, y: 120, hp: 400 },
      { id: 'castle-mid', type: 'Castle', x: 240, y: 200, hp: 600 },
    ];

    const bestGold = findOptimalDropsite(100, 100, 'gold', candidates);
    expect(bestGold?.id).toBe('market-near');

    const bestWood = findOptimalDropsite(100, 100, 'wood', candidates);
    expect(bestWood?.id).toBe('market-near');

    const noMarket = findOptimalDropsite(100, 100, 'gold', [
      { id: 'tc-only', type: 'Town Center', x: 500, y: 500, hp: 1200 },
    ]);
    expect(noMarket?.id).toBe('tc-only');
  });

  it('ignores unknown and prototype building types instead of throwing', () => {
    for (const badType of ['Unknown Shed', 'constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      expect(canBuildingAcceptResource(badType, 'wood')).toBe(false);
    }

    const candidates: DropsiteCandidate[] = [
      { id: 'proto', type: 'constructor', x: 101, y: 101, hp: 400 },
      { id: 'unknown', type: 'Unknown Shed', x: 102, y: 102, hp: 400 },
      { id: 'tc', type: 'Town Center', x: 300, y: 300, hp: 1200 },
    ];

    const best = findOptimalDropsite(100, 100, 'wood', candidates);
    expect(best?.id).toBe('tc');
  });

  it('formats carried resource badges cleanly and returns null when empty or malformed', () => {
    expect(formatVillagerCarryBadge('wood', 10)).toBe('+10 WOOD');
    expect(formatVillagerCarryBadge('gold', 0)).toBeNull();
    expect(formatVillagerCarryBadge(null, 8)).toBeNull();
    expect(formatVillagerCarryBadge('wood', Number.POSITIVE_INFINITY)).toBeNull();
    expect(formatVillagerCarryBadge('wood', Number.NaN)).toBeNull();
    expect(formatVillagerCarryBadge('   ', 10)).toBeNull();
  });
});
