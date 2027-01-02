import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scenes: { Events: { SHUTDOWN: 'shutdown' } },
  },
}));

import { TECH_DEFS } from '../../constants';
import { Age, BuildingType, TechId } from '../../types';
import { ResearchManager } from './ResearchManager';

interface FakeBuilding {
  active: boolean;
  data: Map<string, unknown>;
  getData(key: string): unknown;
  setData(key: string, value: unknown): void;
}

function makeBuilding(owner: number, hp: number, maxHp: number, active = true): FakeBuilding {
  const data = new Map<string, unknown>([
    ['owner', owner],
    ['hp', hp],
    ['maxHp', maxHp],
  ]);
  return {
    active,
    data,
    getData(key: string) {
      return data.get(key);
    },
    setData(key: string, value: unknown) {
      data.set(key, value);
    },
  };
}

function makeScene(buildings: FakeBuilding[]) {
  return {
    resources: { wood: 2000, food: 2000, gold: 2000 },
    events: { emit: vi.fn() },
    buildings: { getChildren: () => buildings },
  };
}

const FORTIFICATION_MS = TECH_DEFS[TechId.FORTIFICATION].researchTimeMs;

describe('ResearchManager building max-HP research retrofit', () => {
  it('scales standing player buildings when Fortification completes', () => {
    const damaged = makeBuilding(0, 60, 100);
    const full = makeBuilding(0, 200, 200);
    const enemy = makeBuilding(1, 100, 100);
    const inactive = makeBuilding(0, 50, 100, false);
    const scene = makeScene([damaged, full, enemy, inactive]);
    const rm = new ResearchManager(scene as never);
    rm.setCompleted(0, [TechId.IRON_WORKING]);

    expect(
      rm.tryStart(0, TechId.FORTIFICATION, Age.CITY_STATE, BuildingType.TOWN_CENTER),
    ).toEqual({ ok: true });
    expect(rm.tick(FORTIFICATION_MS)).toBe(false);

    // ×1.25 from the tech modification: full stays full, damage fraction is kept.
    expect(damaged.getData('maxHp')).toBe(125);
    expect(damaged.getData('hp')).toBe(75);
    expect(full.getData('maxHp')).toBe(250);
    expect(full.getData('hp')).toBe(250);
    // Other owners and inactive entities are untouched.
    expect(enemy.getData('maxHp')).toBe(100);
    expect(enemy.getData('hp')).toBe(100);
    expect(inactive.getData('maxHp')).toBe(100);
    expect(inactive.getData('hp')).toBe(50);
    expect(rm.getSnapshot(0).buildingHpMult).toBeCloseTo(1.25);
  });

  it('does not touch buildings when an unrelated research completes', () => {
    const house = makeBuilding(0, 80, 100);
    const scene = makeScene([house]);
    const rm = new ResearchManager(scene as never);

    expect(
      rm.tryStart(0, TechId.WOODCUTTING_I, Age.VILLAGE, BuildingType.TOWN_CENTER),
    ).toEqual({ ok: true });
    rm.tick(TECH_DEFS[TechId.WOODCUTTING_I].researchTimeMs);

    expect(house.getData('maxHp')).toBe(100);
    expect(house.getData('hp')).toBe(80);
  });

  it('applies only the completing player\'s Fortification to their own buildings', () => {
    const playerHouse = makeBuilding(0, 100, 100);
    const aiHouse = makeBuilding(1, 100, 100);
    const scene = makeScene([playerHouse, aiHouse]);
    const rm = new ResearchManager(scene as never);
    rm.setCompleted(1, [TechId.IRON_WORKING]);
    const aiPool = { wood: 2000, food: 2000, gold: 2000 };

    expect(
      rm.tryStart(1, TechId.FORTIFICATION, Age.CITY_STATE, BuildingType.TOWN_CENTER, null, aiPool),
    ).toEqual({ ok: true });
    rm.tick(FORTIFICATION_MS);

    expect(aiHouse.getData('maxHp')).toBe(125);
    expect(aiHouse.getData('hp')).toBe(125);
    expect(playerHouse.getData('maxHp')).toBe(100);
    expect(playerHouse.getData('hp')).toBe(100);
  });

  it('ignores buildings without numeric HP and scenes without a building group', () => {
    const malformedData = new Map<string, unknown>([['owner', 0]]);
    const malformed: FakeBuilding = {
      active: true,
      data: malformedData,
      getData: (key: string) => malformedData.get(key),
      setData: (key: string, value: unknown) => { malformedData.set(key, value); },
    };
    const scene = makeScene([malformed]);
    const rm = new ResearchManager(scene as never);
    rm.setCompleted(0, [TechId.IRON_WORKING]);
    rm.tryStart(0, TechId.FORTIFICATION, Age.CITY_STATE, BuildingType.TOWN_CENTER);
    expect(() => rm.tick(FORTIFICATION_MS)).not.toThrow();
    expect(malformed.data.has('maxHp')).toBe(false);

    const bareScene = { resources: { wood: 2000, food: 2000, gold: 2000 }, events: { emit: vi.fn() } };
    const bareRm = new ResearchManager(bareScene as never);
    bareRm.setCompleted(0, [TechId.IRON_WORKING]);
    bareRm.tryStart(0, TechId.FORTIFICATION, Age.CITY_STATE, BuildingType.TOWN_CENTER);
    expect(() => bareRm.tick(FORTIFICATION_MS)).not.toThrow();
  });
});
