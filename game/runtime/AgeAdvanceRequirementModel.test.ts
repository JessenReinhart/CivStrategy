import { describe, expect, it } from 'vitest';
import { Age, BuildingType } from '../../types';
import {
  countCompletedPlayerBuildings,
  evaluateAgeAdvance,
  type AgeAdvanceBuilding,
} from './AgeAdvanceRequirementModel';

function building(overrides: Partial<AgeAdvanceBuilding> = {}): AgeAdvanceBuilding {
  return {
    owner: 0,
    type: BuildingType.HOUSE,
    hp: 200,
    constructionComplete: true,
    ...overrides,
  };
}

const richResources = { food: 5000, gold: 5000 };

describe('age advance requirements', () => {
  it('counts only living completed buildings owned by the player', () => {
    const buildings = [
      building(),
      building({ constructionComplete: undefined }),
      building({ constructionComplete: false }),
      building({ hp: 0 }),
      building({ owner: 1 }),
      building({ type: BuildingType.BARRACKS }),
    ];
    expect(countCompletedPlayerBuildings(buildings, BuildingType.HOUSE)).toBe(2);
  });

  it('blocks Town Age while the only House is still under construction', () => {
    const result = evaluateAgeAdvance(Age.VILLAGE, richResources, [
      building({ type: BuildingType.BARRACKS }),
      building({ constructionComplete: false }),
    ]);
    expect(result).toEqual({
      ok: false,
      reason: 'buildings',
      message: 'Need 1x House built to advance!',
    });
  });

  it('allows Town Age once the required Barracks and House are finished', () => {
    const result = evaluateAgeAdvance(Age.VILLAGE, richResources, [
      building({ type: BuildingType.BARRACKS }),
      building(),
    ]);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.nextAge).toBe(Age.TOWN);
  });

  it('blocks City-State until two finished Barracks and three finished Houses exist', () => {
    const almostReady = [
      building({ type: BuildingType.BARRACKS }),
      building({ type: BuildingType.BARRACKS, constructionComplete: false }),
      building(),
      building(),
      building({ constructionComplete: false }),
    ];
    const blocked = evaluateAgeAdvance(Age.TOWN, richResources, almostReady);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok && blocked.reason === 'buildings') {
      expect(blocked.message).toBe('Need 2x Barracks built to advance!');
    }

    const ready = evaluateAgeAdvance(Age.TOWN, richResources, [
      ...almostReady,
      building({ type: BuildingType.BARRACKS }),
      building(),
    ]);
    expect(ready.ok).toBe(true);
    if (ready.ok) expect(ready.nextAge).toBe(Age.CITY_STATE);
  });

  it('reports missing resources before missing buildings', () => {
    const result = evaluateAgeAdvance(
      Age.VILLAGE,
      { food: 599, gold: 5000 },
      [],
    );
    expect(result).toEqual({
      ok: false,
      reason: 'resources',
      message: 'Need 600F 400G to advance!',
    });
  });

  it('reports no next age at the final age', () => {
    expect(evaluateAgeAdvance(Age.CITY_STATE, richResources, [])).toEqual({
      ok: false,
      reason: 'no-next-age',
    });
  });
});
