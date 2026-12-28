import { describe, expect, it } from 'vitest';

import { BuildingType } from '../../types';
import {
  formatMissingResearchHostMessage,
  resolveResearchHostType,
  type ResearchHostBuildingLike,
} from './ResearchHostRules';

function building(type: BuildingType, data: Record<string, unknown> = {}): ResearchHostBuildingLike {
  const values: Record<string, unknown> = {
    def: { type },
    owner: 0,
    hp: 400,
    constructionComplete: true,
    ...data,
  };
  return {
    active: true,
    getData: (key: string) => values[key],
  };
}

describe('ResearchHostRules', () => {
  it('prefers the tech host order and requires a finished player building', () => {
    const hosts = [BuildingType.BARRACKS, BuildingType.TOWN_CENTER];
    expect(resolveResearchHostType(hosts, [building(BuildingType.TOWN_CENTER), building(BuildingType.BARRACKS)]))
      .toBe(BuildingType.BARRACKS);
    expect(resolveResearchHostType(hosts, [building(BuildingType.TOWN_CENTER)])).toBe(BuildingType.TOWN_CENTER);
    expect(resolveResearchHostType(hosts, [building(BuildingType.HOUSE)])).toBeNull();
  });

  function raw(values: Record<string, unknown>): ResearchHostBuildingLike {
    return { active: true, getData: (key: string) => values[key] };
  }

  it('ignores inactive, enemy, unfinished, destroyed, and malformed buildings', () => {
    const hosts = [BuildingType.BARRACKS];
    const def = { type: BuildingType.BARRACKS };
    expect(resolveResearchHostType(hosts, [{ active: false, getData: (key: string) => ({ def, owner: 0 })[key] }])).toBeNull();
    expect(resolveResearchHostType(hosts, [building(BuildingType.BARRACKS, { owner: 1 })])).toBeNull();
    expect(resolveResearchHostType(hosts, [building(BuildingType.BARRACKS, { constructionComplete: false })])).toBeNull();
    expect(resolveResearchHostType(hosts, [building(BuildingType.BARRACKS, { hp: 0 })])).toBeNull();
    expect(resolveResearchHostType(hosts, [raw({ def, owner: 0, hp: Number.NaN })])).toBe(BuildingType.BARRACKS);
    expect(resolveResearchHostType(hosts, [raw({ def })])).toBeNull();
    expect(resolveResearchHostType(hosts, undefined)).toBeNull();
    expect(resolveResearchHostType([], [building(BuildingType.BARRACKS)])).toBeNull();
  });

  it('formats a readable requirement message for one, two, or many host types', () => {
    expect(formatMissingResearchHostMessage('Iron Working', [BuildingType.BARRACKS]))
      .toBe('Iron Working requires a completed Barracks.');
    expect(formatMissingResearchHostMessage('Fortification', [BuildingType.BARRACKS, BuildingType.TOWN_CENTER]))
      .toBe('Fortification requires a completed Barracks or Town Center.');
    expect(formatMissingResearchHostMessage('Test', [BuildingType.BARRACKS, BuildingType.TOWN_CENTER, BuildingType.CATHEDRAL]))
      .toBe('Test requires a completed Barracks, Town Center or Cathedral.');
    expect(formatMissingResearchHostMessage('Test', [])).toBe('Test requires a completed Town Center.');
  });
});
