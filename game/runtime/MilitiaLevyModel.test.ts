import { describe, expect, it } from 'vitest';

import { BuildingType, UnitType } from '../../types';
import {
  MILITIA_LEVY_COOLDOWN_MS,
  MILITIA_LEVY_FOOD_COST,
  MILITIA_LEVY_HAPPINESS_PENALTY,
  MILITIA_LEVY_MIN_CIVILIAN_RESERVE,
  MILITIA_LEVY_WOOD_COST,
  evaluateMilitiaLevyStatus,
  formatMilitiaLevyBlockReason,
  selectMilitiaRecruit,
  selectMilitiaStronghold,
} from './MilitiaLevyModel';

describe('MilitiaLevyModel', () => {
  it('marks levy available when stronghold, worker reserve, resources, and cooldown are satisfied', () => {
    const status = evaluateMilitiaLevyStatus({
      villagerCount: MILITIA_LEVY_MIN_CIVILIAN_RESERVE + 1,
      food: MILITIA_LEVY_FOOD_COST,
      wood: MILITIA_LEVY_WOOD_COST,
      hasStronghold: true,
      gameTimeMs: 10_000,
      lastLevyAtMs: Number.NEGATIVE_INFINITY,
    });

    expect(status).toEqual({
      available: true,
      cooldownRemainingMs: 0,
      foodCost: MILITIA_LEVY_FOOD_COST,
      woodCost: MILITIA_LEVY_WOOD_COST,
      happinessPenalty: MILITIA_LEVY_HAPPINESS_PENALTY,
      unitType: UnitType.PIKESMAN,
    });
    expect(formatMilitiaLevyBlockReason(status)).toContain('Mobilize 1 worker');
  });

  it('enforces game-time cooldown before other checks and clears once elapsed', () => {
    const cooling = evaluateMilitiaLevyStatus({
      villagerCount: 6,
      food: 200,
      wood: 200,
      hasStronghold: true,
      gameTimeMs: 50_000,
      lastLevyAtMs: 30_000,
    });
    expect(cooling.available).toBe(false);
    expect(cooling.reason).toBe('cooldown');
    expect(cooling.cooldownRemainingMs).toBe(MILITIA_LEVY_COOLDOWN_MS - 20_000);
    expect(formatMilitiaLevyBlockReason(cooling)).toBe('Muster ready in 25s');

    const ready = evaluateMilitiaLevyStatus({
      villagerCount: 6,
      food: 200,
      wood: 200,
      hasStronghold: true,
      gameTimeMs: 30_000 + MILITIA_LEVY_COOLDOWN_MS,
      lastLevyAtMs: 30_000,
    });
    expect(ready.available).toBe(true);
    expect(ready.cooldownRemainingMs).toBe(0);
  });

  it('clears the cooldown when the simulation clock moves back before the last levy', () => {
    const loadedOlderSave = evaluateMilitiaLevyStatus({
      villagerCount: 6,
      food: 200,
      wood: 200,
      hasStronghold: true,
      gameTimeMs: 120_000,
      lastLevyAtMs: 300_000,
    });
    expect(loadedOlderSave.available).toBe(true);
    expect(loadedOlderSave.cooldownRemainingMs).toBe(0);

    const blockedByReserve = evaluateMilitiaLevyStatus({
      villagerCount: MILITIA_LEVY_MIN_CIVILIAN_RESERVE,
      food: 200,
      wood: 200,
      hasStronghold: true,
      gameTimeMs: 120_000,
      lastLevyAtMs: 300_000,
    });
    expect(blockedByReserve.available).toBe(false);
    expect(blockedByReserve.reason).toBe('insufficient_workers');
  });

  it('keeps the full cooldown at the exact levy timestamp', () => {
    const sameInstant = evaluateMilitiaLevyStatus({
      villagerCount: 6,
      food: 200,
      wood: 200,
      hasStronghold: true,
      gameTimeMs: 300_000,
      lastLevyAtMs: 300_000,
    });
    expect(sameInstant.available).toBe(false);
    expect(sameInstant.reason).toBe('cooldown');
    expect(sameInstant.cooldownRemainingMs).toBe(MILITIA_LEVY_COOLDOWN_MS);
  });

  it('blocks when no stronghold exists, worker reserve would drop too low, or resources are short', () => {
    const noStronghold = evaluateMilitiaLevyStatus({
      villagerCount: 5,
      food: 100,
      wood: 100,
      hasStronghold: false,
      gameTimeMs: 60_000,
      lastLevyAtMs: Number.NEGATIVE_INFINITY,
    });
    expect(noStronghold.available).toBe(false);
    expect(noStronghold.reason).toBe('no_stronghold');
    expect(formatMilitiaLevyBlockReason(noStronghold)).toContain('Town Center or Castle');

    const lowWorkers = evaluateMilitiaLevyStatus({
      villagerCount: MILITIA_LEVY_MIN_CIVILIAN_RESERVE,
      food: 100,
      wood: 100,
      hasStronghold: true,
      gameTimeMs: 60_000,
      lastLevyAtMs: Number.NEGATIVE_INFINITY,
    });
    expect(lowWorkers.available).toBe(false);
    expect(lowWorkers.reason).toBe('insufficient_workers');
    expect(formatMilitiaLevyBlockReason(lowWorkers)).toContain('Keep at least');

    const lowFood = evaluateMilitiaLevyStatus({
      villagerCount: 5,
      food: MILITIA_LEVY_FOOD_COST - 1,
      wood: MILITIA_LEVY_WOOD_COST,
      hasStronghold: true,
      gameTimeMs: 60_000,
      lastLevyAtMs: Number.NEGATIVE_INFINITY,
    });
    expect(lowFood.available).toBe(false);
    expect(lowFood.reason).toBe('insufficient_resources');
    expect(formatMilitiaLevyBlockReason(lowFood)).toContain('30 food & 20 wood');
  });

  it('blocks non-finite worker/resource inputs and formats non-finite cooldowns safely', () => {
    const nanWorkers = evaluateMilitiaLevyStatus({
      villagerCount: Number.NaN,
      food: 200,
      wood: 200,
      hasStronghold: true,
      gameTimeMs: 60_000,
      lastLevyAtMs: Number.NEGATIVE_INFINITY,
    });
    expect(nanWorkers.available).toBe(false);
    expect(nanWorkers.reason).toBe('insufficient_workers');

    const nanResources = evaluateMilitiaLevyStatus({
      villagerCount: 6,
      food: Number.NaN,
      wood: 200,
      hasStronghold: true,
      gameTimeMs: 60_000,
      lastLevyAtMs: Number.NEGATIVE_INFINITY,
    });
    expect(nanResources.available).toBe(false);
    expect(nanResources.reason).toBe('insufficient_resources');

    expect(
      formatMilitiaLevyBlockReason({
        available: false,
        cooldownRemainingMs: Number.NaN,
        foodCost: MILITIA_LEVY_FOOD_COST,
        woodCost: MILITIA_LEVY_WOOD_COST,
        happinessPenalty: MILITIA_LEVY_HAPPINESS_PENALTY,
        unitType: UnitType.PIKESMAN,
        reason: 'cooldown',
      }),
    ).toBe('Muster ready in 1s');
  });

  it('prefers Town Center over Castle for militia muster and ignores non-strongholds or non-finite coords', () => {
    const badTc = { building: 'bad-tc', type: BuildingType.TOWN_CENTER, x: Number.NaN, y: 200 };
    const castle = { building: 'castle', type: BuildingType.CASTLE, x: 100, y: 100 };
    const tc = { building: 'tc', type: BuildingType.TOWN_CENTER, x: 200, y: 200 };
    const farm = { building: 'farm', type: BuildingType.FARM, x: 50, y: 50 };

    expect(selectMilitiaStronghold([badTc, farm, castle, tc])?.building).toBe('tc');
    expect(selectMilitiaStronghold([badTc, farm, castle])?.building).toBe('castle');
    expect(selectMilitiaStronghold([farm])).toBeNull();
  });

  it('recruits idle villagers first and otherwise drafts from the lowest-priority workplace (ignoring NaN priority)', () => {
    expect(
      selectMilitiaRecruit([
        { villager: 'farmWorker', isIdle: false, workplacePriorityScore: 90 },
        { villager: 'idleWorker', isIdle: true, workplacePriorityScore: 0 },
        { villager: 'lumberWorker', isIdle: false, workplacePriorityScore: 40 },
      ]),
    ).toBe('idleWorker');

    expect(
      selectMilitiaRecruit([
        { villager: 'corruptWorker', isIdle: false, workplacePriorityScore: Number.NaN },
        { villager: 'farmWorker', isIdle: false, workplacePriorityScore: 90 },
        { villager: 'lumberWorker', isIdle: false, workplacePriorityScore: 40 },
        { villager: 'marketWorker', isIdle: false, workplacePriorityScore: 55 },
      ]),
    ).toBe('lumberWorker');

    expect(selectMilitiaRecruit([])).toBeNull();
  });
});
