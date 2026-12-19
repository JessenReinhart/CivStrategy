import { describe, expect, it } from 'vitest';
import {
  MARKET_BUY_PRICES,
  MARKET_SELL_PRICES,
  MARKET_TRADE_AMOUNT,
} from '../../constants';
import {
  evaluateMarketExchangeQuote,
  formatMarketExchangeCue,
  MARKET_DISTRICT_RATE_BONUS,
  MARKET_PAVED_ROAD_RATE_BONUS,
  MARKET_RAID_TARIFF_PENALTY,
  MAX_MARKET_RATE_ADVANTAGE,
} from './MarketExchangeModel';

describe('MarketExchangeModel', () => {
  describe('evaluateMarketExchangeQuote', () => {
    it('preserves exact baseline buy and sell prices when no Living City modifiers apply', () => {
      const wood = evaluateMarketExchangeQuote('wood');
      expect(wood.buyPrice).toBe(MARKET_BUY_PRICES.wood);
      expect(wood.sellPrice).toBe(MARKET_SELL_PRICES.wood);
      expect(wood.rateAdvantage).toBe(0);
      expect(wood.percentDelta).toBe(0);
      expect(wood.isFavorable).toBe(false);
      expect(wood.isDisrupted).toBe(false);
      expect(wood.factors).toEqual([]);

      const food = evaluateMarketExchangeQuote('food', 50);
      expect(food.buyPrice).toBe(Math.round(MARKET_BUY_PRICES.food * 0.5));
      expect(food.sellPrice).toBe(Math.round(MARKET_SELL_PRICES.food * 0.5));
    });

    it('applies Market District (+10%) and Paved Road (+5%) bonuses', () => {
      const quote = evaluateMarketExchangeQuote('wood', MARKET_TRADE_AMOUNT, {
        districtArchetype: 'market',
        districtStatus: 'thriving',
        districtName: 'Grand Bazaar',
        roadTier: 3,
      });

      const expectedAdvantage = MARKET_DISTRICT_RATE_BONUS + MARKET_PAVED_ROAD_RATE_BONUS;
      expect(quote.rateAdvantage).toBeCloseTo(expectedAdvantage, 6);
      expect(quote.percentDelta).toBe(15);
      expect(quote.buyPrice).toBe(Math.round(MARKET_BUY_PRICES.wood * (1 - expectedAdvantage)));
      expect(quote.sellPrice).toBe(Math.round(MARKET_SELL_PRICES.wood * (1 + expectedAdvantage)));
      expect(quote.sellPrice).toBeLessThan(quote.buyPrice);
      expect(quote.isFavorable).toBe(true);
      expect(quote.factors.map((f) => f.id)).toEqual(['market_district', 'paved_road']);
      expect(quote.districtName).toBe('Grand Bazaar');
    });

    it('caps full stack (Market District + Paved Road + Regional Trade) at +18% and prevents arbitrage', () => {
      const quote = evaluateMarketExchangeQuote('food', MARKET_TRADE_AMOUNT, {
        districtArchetype: 'market',
        districtStatus: 'thriving',
        roadTier: 3,
        connectedSatellites: 2,
        raidedRoutes: 0,
      });

      expect(quote.rateAdvantage).toBe(MAX_MARKET_RATE_ADVANTAGE);
      expect(quote.percentDelta).toBe(18);
      expect(quote.buyPrice).toBe(49);
      expect(quote.sellPrice).toBe(47);
      expect(quote.sellPrice).toBeLessThan(quote.buyPrice);
    });

    it('enforces strict non-arbitrage even on tiny trade amounts (both neutral and modified)', () => {
      for (const amount of [1, 2, 3, 5, 10, 25, 100, 500]) {
        const neutral = evaluateMarketExchangeQuote('wood', amount);
        expect(neutral.sellPrice).toBeLessThan(neutral.buyPrice);
        expect(neutral.sellPrice).toBeGreaterThanOrEqual(1);

        const favorable = evaluateMarketExchangeQuote('wood', amount, {
          districtArchetype: 'market',
          districtStatus: 'thriving',
          roadTier: 3,
          connectedSatellites: 3,
        });
        expect(favorable.sellPrice).toBeLessThan(favorable.buyPrice);
        expect(favorable.sellPrice).toBeGreaterThanOrEqual(1);
        expect(favorable.buyPrice).toBeLessThanOrEqual(neutral.buyPrice);
      }
    });

    it('applies Raid Tariff (-15%) and suppresses Market District and Regional Trade bonuses during raids', () => {
      const districtRaided = evaluateMarketExchangeQuote('wood', MARKET_TRADE_AMOUNT, {
        districtArchetype: 'market',
        districtStatus: 'under_attack',
        connectedSatellites: 2,
      });

      expect(districtRaided.rateAdvantage).toBe(-MARKET_RAID_TARIFF_PENALTY);
      expect(districtRaided.percentDelta).toBe(-15);
      expect(districtRaided.isDisrupted).toBe(true);
      expect(districtRaided.buyPrice).toBe(69);
      expect(districtRaided.sellPrice).toBe(34);
      expect(districtRaided.factors.map((f) => f.id)).toEqual(['raid_tariff']);

      const routeRaided = evaluateMarketExchangeQuote('food', MARKET_TRADE_AMOUNT, {
        districtArchetype: 'market',
        districtStatus: 'thriving',
        roadTier: 3,
        connectedSatellites: 2,
        raidedRoutes: 1,
      });
      // Paved road (+5%) partially offsets Raid Tariff (-15%) => -10%
      expect(routeRaided.rateAdvantage).toBe(-0.10);
      expect(routeRaided.percentDelta).toBe(-10);
      expect(routeRaided.isDisrupted).toBe(true);
    });

    it('handles non-finite inputs and unexpected resource keys safely', () => {
      const quote = evaluateMarketExchangeQuote('wood', Number.NaN, {
        roadTier: Number.NaN,
        connectedSatellites: -3,
        raidedRoutes: Number.NaN,
      });

      expect(quote.amount).toBe(MARKET_TRADE_AMOUNT);
      expect(quote.buyPrice).toBe(MARKET_BUY_PRICES.wood);
      expect(quote.sellPrice).toBe(MARKET_SELL_PRICES.wood);

      const fallback = evaluateMarketExchangeQuote('stone' as unknown as 'wood', 100);
      expect(Number.isFinite(fallback.buyPrice)).toBe(true);
      expect(Number.isFinite(fallback.sellPrice)).toBe(true);
      expect(fallback.sellPrice).toBeLessThan(fallback.buyPrice);
    });
  });

  describe('formatMarketExchangeCue', () => {
    it('returns null when no Living City modifiers apply', () => {
      expect(formatMarketExchangeCue(evaluateMarketExchangeQuote('wood'))).toBeNull();
    });

    it('formats favorable Living City trades in emerald with top two factors', () => {
      const cue = formatMarketExchangeCue(
        evaluateMarketExchangeQuote('wood', MARKET_TRADE_AMOUNT, {
          districtArchetype: 'market',
          districtStatus: 'thriving',
          roadTier: 3,
          connectedSatellites: 1,
        }),
      );

      expect(cue).toEqual({
        text: 'Trade +18% · Market District · Paved Road',
        color: '#6ee7b7',
      });
    });

    it('formats raid-disrupted trades in soft red', () => {
      const cue = formatMarketExchangeCue(
        evaluateMarketExchangeQuote('food', MARKET_TRADE_AMOUNT, {
          districtStatus: 'under_attack',
        }),
      );

      expect(cue).toEqual({
        text: 'Trade -15% · Raid Tariff',
        color: '#fca5a5',
      });
    });
  });
});
