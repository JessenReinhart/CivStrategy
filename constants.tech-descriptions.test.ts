import { describe, expect, it } from 'vitest';
import { TECH_DEFS } from './constants';
import { TechId } from './types';

describe('research description accuracy', () => {
  it('states the Fortification HP bonus that the research applies (+25%, not +20%)', () => {
    const fortification = TECH_DEFS[TechId.FORTIFICATION];
    const hpMod = fortification.modifications.find((mod) => mod.path === 'Building/HP');
    expect(hpMod?.multiply).toBe(1.25);
    expect(fortification.description).toBe('All buildings +25% HP');
  });

  it('matches every "+N% HP" description to its Building/HP multiplier', () => {
    for (const tech of Object.values(TECH_DEFS)) {
      const match = /\+(\d+)% HP/.exec(tech.description);
      if (!match) continue;
      const hpMod = tech.modifications.find((mod) => mod.path === 'Building/HP');
      expect(hpMod, `${tech.name} advertises ${match[0]} but has no Building/HP modifier`).toBeDefined();
      expect(Math.round(((hpMod?.multiply ?? 1) - 1) * 100), tech.name).toBe(Number(match[1]));
    }
  });
});
