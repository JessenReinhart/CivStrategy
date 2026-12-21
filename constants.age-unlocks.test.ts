import { describe, expect, it } from 'vitest';
import { AGE_CONFIGS } from './constants';
import { Age, UnitType } from './types';

describe('age unit unlocks', () => {
  it('keeps Village Age units trainable after advancing to Town Age', () => {
    const town = AGE_CONFIGS[Age.TOWN].unlocksUnits;

    expect(town).toEqual(expect.arrayContaining(AGE_CONFIGS[Age.VILLAGE].unlocksUnits));
    expect(town).toContain(UnitType.PIKESMAN);
    expect(town).toContain(UnitType.SLINGER);
    expect(town).toContain(UnitType.VILLAGER);
  });

  it('keeps every earlier-age unit trainable in City-State Age', () => {
    const cityState = AGE_CONFIGS[Age.CITY_STATE].unlocksUnits;

    expect(cityState).toEqual(expect.arrayContaining(AGE_CONFIGS[Age.TOWN].unlocksUnits));
    for (const unit of [
      UnitType.VILLAGER,
      UnitType.SLINGER,
      UnitType.PIKESMAN,
      UnitType.ARCHER,
      UnitType.CAVALRY,
      UnitType.AXEMAN,
      UnitType.RAM,
    ]) {
      expect(cityState).toContain(unit);
    }
  });

  it('still unlocks each new age unit only from that age onward', () => {
    expect(AGE_CONFIGS[Age.VILLAGE].unlocksUnits).not.toContain(UnitType.ARCHER);
    expect(AGE_CONFIGS[Age.VILLAGE].unlocksUnits).not.toContain(UnitType.LEGION);
    expect(AGE_CONFIGS[Age.TOWN].unlocksUnits).not.toContain(UnitType.LEGION);
    expect(AGE_CONFIGS[Age.TOWN].unlocksUnits).toContain(UnitType.AXEMAN);
    expect(AGE_CONFIGS[Age.CITY_STATE].unlocksUnits).toContain(UnitType.LEGION);
  });
});
