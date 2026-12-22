import { describe, expect, it } from 'vitest';
import { Season } from '../../types';
import type { DistrictArchetype, DistrictStatus } from './EmergentDistrictModel';
import {
  resolveAmbushPulseStyle,
  resolveCaravanMinimapStyle,
  resolveDistrictMinimapStyle,
  resolveMinimapSeasonPalette,
  resolveMoveOrderPingStyle,
  resolveSettlementPulseStyle,
  resolveTownBellPulseStyle,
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

  it('returns distinct frozen caravan styles for player, escorted player, other, and disrupted convoys', () => {
    const player = resolveCaravanMinimapStyle(0, false);
    const escortedPlayer = resolveCaravanMinimapStyle(0, false, true);
    const enemy = resolveCaravanMinimapStyle(1, false);
    const enemyEscorted = resolveCaravanMinimapStyle(1, false, true);
    const disrupted = resolveCaravanMinimapStyle(0, true, true);

    expect(Object.isFrozen(player)).toBe(true);
    expect(Object.isFrozen(escortedPlayer)).toBe(true);
    expect(resolveCaravanMinimapStyle(0, false)).toBe(player);
    expect(resolveCaravanMinimapStyle(0, false, true)).toBe(escortedPlayer);
    expect(player.escortRingColor).toBeUndefined();
    expect(escortedPlayer.escortRingColor).toBe(0x38bdf8);
    expect(escortedPlayer.escortRingRadius).toBeGreaterThan(escortedPlayer.radius);
    expect(enemyEscorted).toBe(enemy);
    expect(disrupted.color).toBe(0xef4444);
    expect(disrupted.radius).toBeGreaterThan(player.radius);
    expect(player.color).not.toBe(enemy.color);
  });

  it('returns frozen alert pulse styles for under_attack/raided settlements and convoy ambush sites', () => {
    const connected = resolveSettlementPulseStyle('connected');
    const isolated = resolveSettlementPulseStyle('isolated');
    const raided = resolveSettlementPulseStyle('raided');
    const underAttack = resolveSettlementPulseStyle('under_attack');

    expect(connected.pulseAlert).toBe(false);
    expect(isolated.pulseAlert).toBe(false);
    expect(connected).toBe(isolated);
    expect(Object.isFrozen(underAttack)).toBe(true);
    expect(raided.pulseAlert).toBe(true);
    expect(raided.color).toBe(0xf59e0b);
    expect(underAttack.pulseAlert).toBe(true);
    expect(underAttack.color).toBe(0xef4444);
    expect(underAttack.expandRadius).toBeGreaterThan(raided.expandRadius);

    const regionalAmbush = resolveAmbushPulseStyle(true);
    const localAmbush = resolveAmbushPulseStyle(false);
    expect(Object.isFrozen(regionalAmbush)).toBe(true);
    expect(regionalAmbush.pulseAlert).toBe(true);
    expect(localAmbush.pulseAlert).toBe(true);
    expect(regionalAmbush.color).toBe(0xef4444);
    expect(localAmbush.color).toBe(0xf97316);
    expect(regionalAmbush.expandRadius).toBeGreaterThan(localAmbush.expandRadius);
  });

  it('returns frozen Town Bell shelter pulse and minimap move-order ping styles (#693)', () => {
    const bellOff = resolveTownBellPulseStyle(false);
    const bellOn = resolveTownBellPulseStyle(true);
    expect(bellOff.pulseAlert).toBe(false);
    expect(bellOn.pulseAlert).toBe(true);
    expect(Object.isFrozen(bellOn)).toBe(true);
    expect(resolveTownBellPulseStyle(true)).toBe(bellOn);
    expect(bellOn.color).toBe(0xfbbf24);

    const directMove = resolveMoveOrderPingStyle(false);
    const queuedMove = resolveMoveOrderPingStyle(true);
    expect(Object.isFrozen(directMove)).toBe(true);
    expect(Object.isFrozen(queuedMove)).toBe(true);
    expect(resolveMoveOrderPingStyle(false)).toBe(directMove);
    expect(resolveMoveOrderPingStyle(true)).toBe(queuedMove);
    expect(directMove.color).toBe(0x4ade80);
    expect(queuedMove.color).toBe(0xfacc15);
    expect(directMove.startRadius).toBeGreaterThan(directMove.endRadius);
    expect(queuedMove.durationMs).toBeGreaterThan(0);
  });

  it('guards resolveDistrictMinimapStyle against Object.prototype keys and unknown inputs', () => {
    const civicStable = resolveDistrictMinimapStyle('civic', 'stable');
    const marketStable = resolveDistrictMinimapStyle('market', 'stable');

    for (const badKey of ['toString', 'constructor', 'valueOf', '__proto__', 'unknown'] as const) {
      expect(resolveDistrictMinimapStyle(badKey as never, 'stable')).toBe(civicStable);
      expect(resolveDistrictMinimapStyle('market', badKey as never)).toBe(marketStable);
      expect(resolveDistrictMinimapStyle(badKey as never, badKey as never)).toBe(civicStable);
    }
  });
});
