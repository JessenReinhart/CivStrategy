import { describe, expect, it } from 'vitest';
import { Season } from '../../types';
import type { DistrictArchetype, DistrictStatus } from './EmergentDistrictModel';
import {
  resolveCaravanMinimapStyle,
  resolveDistrictMinimapStyle,
  resolveMinimapSeasonPalette,
} from './MinimapVisualModel';

describe('MinimapVisualModel', () => {
  it('returns frozen pre-allocated palettes for all seasons and preserves Spring baseline', () => {
    const spring = resolveMinimapSeasonPalette(Season.SPRING);
    const defaultPalette = resolveMinimapSeasonPalette(undefined);
    const summer = resolveMinimapSeasonPalette(Season.SUMMER);
    const autumn = resolveMinimapSeasonPalette(Season.AUTUMN);
    const winter = resolveMinimapSeasonPalette(Season.WINTER);

    expect(defaultPalette).toBe(spring);
    expect(Object.isFrozen(spring)).toBe(true);
    expect(spring).toEqual({
      groundColor: 0x064e3b,
      fertileColor: 0x451a03,
      fertileAlpha: 0.5,
      treeColor: 0x022c22,
      treeAlpha: 0.8,
    });

    // Distinct seasonal visual identity
    const groundColors = new Set([
      spring.groundColor,
      summer.groundColor,
      autumn.groundColor,
      winter.groundColor,
    ]);
    expect(groundColors.size).toBe(4);
    expect(autumn.treeColor).not.toBe(spring.treeColor);
    expect(winter.groundColor).not.toBe(summer.groundColor);
  });

  it('returns frozen archetype/status styles with siege alerts only on under_attack', () => {
    const archetypes: DistrictArchetype[] = [
      'civic',
      'market',
      'craftsmen',
      'farmlands',
      'residential',
      'military',
    ];
    const statuses: DistrictStatus[] = ['thriving', 'stable', 'damaged', 'under_attack'];

    const fillColors = new Set<number>();
    for (const archetype of archetypes) {
      const thriving = resolveDistrictMinimapStyle(archetype, 'thriving');
      const stable = resolveDistrictMinimapStyle(archetype, 'stable');
      const damaged = resolveDistrictMinimapStyle(archetype, 'damaged');
      const underAttack = resolveDistrictMinimapStyle(archetype, 'under_attack');

      expect(Object.isFrozen(thriving)).toBe(true);
      expect(resolveDistrictMinimapStyle(archetype, 'stable')).toBe(stable);
      expect(thriving.fillAlpha).toBeGreaterThan(stable.fillAlpha);
      expect(damaged.strokeColor).toBe(0xf97316);
      expect(underAttack.strokeColor).toBe(0xef4444);
      expect(underAttack.pulseAlert).toBe(true);
      expect(thriving.pulseAlert).toBe(false);
      expect(stable.pulseAlert).toBe(false);
      expect(damaged.pulseAlert).toBe(false);
      fillColors.add(stable.fillColor);

      for (const status of statuses) {
        const s = resolveDistrictMinimapStyle(archetype, status);
        expect(s.strokeWidth).toBeGreaterThan(0);
      }
    }

    // All 6 archetypes have distinct signature colors
    expect(fillColors.size).toBe(6);
  });

  it('returns distinct frozen caravan styles for player, other, and disrupted convoys', () => {
    const player = resolveCaravanMinimapStyle(0, false);
    const enemy = resolveCaravanMinimapStyle(1, false);
    const disrupted = resolveCaravanMinimapStyle(0, true);

    expect(Object.isFrozen(player)).toBe(true);
    expect(resolveCaravanMinimapStyle(0, false)).toBe(player);
    expect(disrupted.color).toBe(0xef4444);
    expect(disrupted.radius).toBeGreaterThan(player.radius);
    expect(player.color).not.toBe(enemy.color);
  });
});
