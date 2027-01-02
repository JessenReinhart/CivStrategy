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

  // Cartography moves military units (UnitSystem reads Movement/Speed); villagers
  // walk at a fixed VILLAGER_SPEED and carry capacity is not a research modifier.
  it('states the Cartography speed bonus that the research applies (+10%, not carry capacity)', () => {
    const cartography = TECH_DEFS[TechId.CARRIAGE];
    const speedMod = cartography.modifications.find((mod) => mod.path === 'Movement/Speed');
    expect(speedMod?.multiply).toBe(1.1);
    expect(cartography.description).toBe('All military units +10% movement speed');
  });

  // Logistics Corps applies Gather/All; no dropsite radius or watchtower range
  // modifier exists in the research snapshot.
  it('states the Logistics Corps gathering bonus that the research applies (+15%, not dropsite or watchtower range)', () => {
    const logistics = TECH_DEFS[TechId.LOGISTICS];
    const gatherMod = logistics.modifications.find((mod) => mod.path === 'Gather/All');
    expect(gatherMod?.multiply).toBe(1.15);
    expect(logistics.description).toBe('All resource gathering +15%');
  });

  it('states the exact percentage of every multiplicative research modifier', () => {
    for (const tech of Object.values(TECH_DEFS)) {
      for (const mod of tech.modifications) {
        if (mod.multiply === undefined) continue;
        const percent = Math.round((mod.multiply - 1) * 100);
        expect(
          tech.description,
          `${tech.name} applies ${mod.path} x${mod.multiply} but does not advertise +${percent}%`,
        ).toContain(`+${percent}%`);
      }
    }
  });
});
