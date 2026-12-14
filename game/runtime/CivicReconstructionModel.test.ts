import { describe, expect, it } from 'vitest';
import { REPAIR_DURATION_MS } from '../buildingRepair';
import type { ProductionChainSummary } from '../../types';
import {
  CRAFTED_GOODS_REPAIR_SPEED_BONUS,
  CRAFTSMEN_REPAIR_SPEED_BONUS,
  DIRT_ROAD_REPAIR_SPEED_BONUS,
  evaluateReconstructionPace,
  formatReconstructionCue,
  hasActiveCraftedGoodsChain,
  MAX_RECONSTRUCTION_SPEED_MULTIPLIER,
  PAVED_ROAD_REPAIR_SPEED_BONUS,
  UNDER_RAID_REPAIR_SPEED_PENALTY,
} from './CivicReconstructionModel';

describe('CivicReconstructionModel', () => {
  describe('evaluateReconstructionPace', () => {
    it('returns an exact 1.0x neutral baseline when no Living City modifiers apply', () => {
      const pace = evaluateReconstructionPace();

      expect(pace.speedMultiplier).toBe(1);
      expect(pace.effectiveDurationMs).toBe(REPAIR_DURATION_MS);
      expect(pace.percentDelta).toBe(0);
      expect(pace.isAccelerated).toBe(false);
      expect(pace.isSlowed).toBe(false);
      expect(pace.factors).toEqual([]);
      expect(pace.districtName).toBeNull();
    });

    it('treats footpath (tier 1) and non-craftsmen districts as neutral baseline', () => {
      const pace = evaluateReconstructionPace({
        districtArchetype: 'farmlands',
        districtStatus: 'thriving',
        districtName: 'Greenfields',
        roadTier: 1,
        craftedGoodsActive: false,
      });

      expect(pace.speedMultiplier).toBe(1);
      expect(pace.effectiveDurationMs).toBe(REPAIR_DURATION_MS);
      expect(pace.factors).toEqual([]);
      expect(pace.districtName).toBe('Greenfields');
    });

    it('applies Craftsmen Quarter bonus (+35%) when not under attack', () => {
      const pace = evaluateReconstructionPace({
        districtArchetype: 'craftsmen',
        districtStatus: 'thriving',
        districtName: 'Ironworks',
      });

      expect(pace.speedMultiplier).toBe(1 + CRAFTSMEN_REPAIR_SPEED_BONUS);
      expect(pace.effectiveDurationMs).toBe(
        Math.round(REPAIR_DURATION_MS / (1 + CRAFTSMEN_REPAIR_SPEED_BONUS)),
      );
      expect(pace.percentDelta).toBe(35);
      expect(pace.isAccelerated).toBe(true);
      expect(pace.factors.map((f) => f.id)).toEqual(['craftsmen_quarter']);
    });

    it('applies dirt road (+10%) and paved road (+25%) logistics bonuses', () => {
      const dirt = evaluateReconstructionPace({ roadTier: 2 });
      expect(dirt.speedMultiplier).toBe(1 + DIRT_ROAD_REPAIR_SPEED_BONUS);
      expect(dirt.percentDelta).toBe(10);
      expect(dirt.factors.map((f) => f.id)).toEqual(['dirt_road']);

      const paved = evaluateReconstructionPace({ roadTier: 3 });
      expect(paved.speedMultiplier).toBe(1 + PAVED_ROAD_REPAIR_SPEED_BONUS);
      expect(paved.percentDelta).toBe(25);
      expect(paved.factors.map((f) => f.id)).toEqual(['paved_road']);
    });

    it('applies Crafted Goods supply chain bonus (+15%) and stacks up to 1.75x cap', () => {
      const fullStack = evaluateReconstructionPace({
        districtArchetype: 'craftsmen',
        districtStatus: 'thriving',
        roadTier: 3,
        craftedGoodsActive: true,
      });

      const expected =
        1 +
        CRAFTSMEN_REPAIR_SPEED_BONUS +
        PAVED_ROAD_REPAIR_SPEED_BONUS +
        CRAFTED_GOODS_REPAIR_SPEED_BONUS;
      expect(expected).toBeCloseTo(MAX_RECONSTRUCTION_SPEED_MULTIPLIER, 6);
      expect(fullStack.speedMultiplier).toBe(MAX_RECONSTRUCTION_SPEED_MULTIPLIER);
      expect(fullStack.percentDelta).toBe(75);
      expect(fullStack.effectiveDurationMs).toBe(
        Math.round(REPAIR_DURATION_MS / MAX_RECONSTRUCTION_SPEED_MULTIPLIER),
      );
      expect(fullStack.factors.map((f) => f.id)).toEqual([
        'craftsmen_quarter',
        'paved_road',
        'crafted_goods',
      ]);
    });

    it('slows repairs by 30% under raid and suppresses Craftsmen Quarter bonus while besieged', () => {
      const raidedCraftsmen = evaluateReconstructionPace({
        districtArchetype: 'craftsmen',
        districtStatus: 'under_attack',
      });

      expect(raidedCraftsmen.speedMultiplier).toBe(1 - UNDER_RAID_REPAIR_SPEED_PENALTY);
      expect(raidedCraftsmen.percentDelta).toBe(-30);
      expect(raidedCraftsmen.isSlowed).toBe(true);
      expect(raidedCraftsmen.isAccelerated).toBe(false);
      expect(raidedCraftsmen.factors.map((f) => f.id)).toEqual(['under_raid']);
      expect(raidedCraftsmen.effectiveDurationMs).toBe(
        Math.round(REPAIR_DURATION_MS / 0.7),
      );
    });

    it('allows paved road and Crafted Goods logistics to partially offset raid slowdown', () => {
      const supportedUnderRaid = evaluateReconstructionPace({
        districtStatus: 'under_attack',
        roadTier: 3,
        craftedGoodsActive: true,
      });

      // 1 + 0.25 + 0.15 - 0.30 = 1.10
      expect(supportedUnderRaid.speedMultiplier).toBe(1.1);
      expect(supportedUnderRaid.percentDelta).toBe(10);
      expect(supportedUnderRaid.isAccelerated).toBe(true);
      expect(supportedUnderRaid.isSlowed).toBe(false);
    });

    it('handles custom baseDurationMs and ignores non-finite values', () => {
      const custom = evaluateReconstructionPace({
        roadTier: 3,
        baseDurationMs: 20_000,
      });
      expect(custom.effectiveDurationMs).toBe(16_000);

      const invalid = evaluateReconstructionPace({
        roadTier: Number.NaN,
        baseDurationMs: -500,
      });
      expect(invalid.speedMultiplier).toBe(1);
      expect(invalid.effectiveDurationMs).toBe(REPAIR_DURATION_MS);
    });
  });

  describe('hasActiveCraftedGoodsChain', () => {
    it('returns true only when crafted_goods chain status is active', () => {
      const active: ProductionChainSummary = {
        chains: [
          { id: 'provisions', label: 'Provisions', status: 'active', activeLinks: 1, disruptedLinks: 0 },
          { id: 'crafted_goods', label: 'Crafted Goods', status: 'active', activeLinks: 2, disruptedLinks: 0 },
        ],
        foodBonusPerTick: 1,
        goldBonusPerTick: 2,
        happinessBonus: 2,
        trainingSpeedMultiplier: 1,
      };
      const disrupted: ProductionChainSummary = {
        ...active,
        chains: [
          { id: 'crafted_goods', label: 'Crafted Goods', status: 'disrupted', activeLinks: 0, disruptedLinks: 1 },
        ],
      };

      expect(hasActiveCraftedGoodsChain(active)).toBe(true);
      expect(hasActiveCraftedGoodsChain(disrupted)).toBe(false);
      expect(hasActiveCraftedGoodsChain(null)).toBe(false);
      expect(hasActiveCraftedGoodsChain(undefined)).toBe(false);
    });
  });

  describe('formatReconstructionCue', () => {
    it('returns null for neutral 1.0x pace', () => {
      expect(formatReconstructionCue(evaluateReconstructionPace())).toBeNull();
    });

    it('formats top two positive factors in emerald when accelerated', () => {
      const cue = formatReconstructionCue(
        evaluateReconstructionPace({
          districtArchetype: 'craftsmen',
          districtStatus: 'thriving',
          roadTier: 3,
          craftedGoodsActive: true,
        }),
      );

      expect(cue).toEqual({
        text: 'Rebuilding +75% · Craftsmen · Paved Road',
        color: '#6ee7b7',
      });
    });

    it('formats raid slowdown in soft red when slowed', () => {
      const cue = formatReconstructionCue(
        evaluateReconstructionPace({
          districtStatus: 'under_attack',
          roadTier: 2,
        }),
      );

      expect(cue).toEqual({
        text: 'Rebuilding -20% · Under Raid',
        color: '#fca5a5',
      });
    });
  });
});
