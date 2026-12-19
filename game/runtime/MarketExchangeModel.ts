import {
  MARKET_BUY_PRICES,
  MARKET_SELL_PRICES,
  MARKET_TRADE_AMOUNT,
} from '../../constants';
import type { DistrictArchetype, DistrictStatus } from './EmergentDistrictModel';
import type { RoadTier } from './SelectedBuildingContextModel';

export const MARKET_DISTRICT_RATE_BONUS = 0.10;
export const MARKET_PAVED_ROAD_RATE_BONUS = 0.05;
export const MARKET_REGIONAL_TRADE_RATE_BONUS = 0.05;
export const MARKET_RAID_TARIFF_PENALTY = 0.15;

export const MIN_MARKET_RATE_ADVANTAGE = -0.15;
export const MAX_MARKET_RATE_ADVANTAGE = 0.18;

export type MarketExchangeResource = 'wood' | 'food';

export type MarketExchangeFactorId =
  | 'market_district'
  | 'paved_road'
  | 'regional_trade'
  | 'raid_tariff';

export interface MarketExchangeFactor {
  readonly id: MarketExchangeFactorId;
  readonly label: string;
  readonly delta: number;
}

export interface MarketExchangeContext {
  readonly districtArchetype?: DistrictArchetype | null;
  readonly districtStatus?: DistrictStatus | null;
  readonly districtName?: string | null;
  readonly roadTier?: RoadTier | number;
  readonly connectedSatellites?: number;
  readonly raidedRoutes?: number;
}

export interface MarketExchangeQuote {
  readonly resource: MarketExchangeResource;
  readonly amount: number;
  readonly baseBuyPrice: number;
  readonly baseSellPrice: number;
  readonly buyPrice: number;
  readonly sellPrice: number;
  readonly rateAdvantage: number;
  readonly percentDelta: number;
  readonly isFavorable: boolean;
  readonly isDisrupted: boolean;
  readonly factors: readonly MarketExchangeFactor[];
  readonly districtName: string | null;
}

export interface MarketExchangeCue {
  readonly text: string;
  readonly color: string;
}

function normalizeRoadTier(raw: RoadTier | number | undefined): RoadTier {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 1) return 0;
  if (raw >= 3) return 3;
  if (raw >= 2) return 2;
  return 1;
}

function normalizeCount(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return 0;
  return Math.floor(raw);
}

/**
 * Evaluates Living City dynamic Market Exchange rates for buying or selling
 * Wood/Food. Rewards Markets sited in a thriving Market District, fronting a
 * paved road, and linked to peaceful regional satellites, while applying a
 * wartime raid tariff when the Market district or regional supply routes are
 * under attack.
 *
 * Guarantees:
 * - Exact baseline prices (`MARKET_BUY_PRICES` / `MARKET_SELL_PRICES`) when no
 *   Living City modifiers apply.
 * - Strict non-arbitrage invariant (`sellPrice < buyPrice`) for every valid
 *   combination of modifiers and trade amounts, including tiny trades.
 */
export function evaluateMarketExchangeQuote(
  resource: MarketExchangeResource,
  amount: number = MARKET_TRADE_AMOUNT,
  ctx: MarketExchangeContext = {},
): MarketExchangeQuote {
  const safeAmount =
    typeof amount === 'number' && Number.isFinite(amount)
      ? Math.max(1, Math.round(amount))
      : MARKET_TRADE_AMOUNT;
  const unitRatio = safeAmount / MARKET_TRADE_AMOUNT;

  const rawBuy = MARKET_BUY_PRICES[resource];
  const rawSell = MARKET_SELL_PRICES[resource];
  const safeBuyBase = typeof rawBuy === 'number' && Number.isFinite(rawBuy) ? rawBuy : MARKET_BUY_PRICES.wood;
  const safeSellBase = typeof rawSell === 'number' && Number.isFinite(rawSell) ? rawSell : MARKET_SELL_PRICES.wood;

  // Preserve strict non-arbitrage (sellPrice < buyPrice) even on tiny trades with 0% modifiers.
  const baseBuyPrice = Math.max(2, Math.round(safeBuyBase * unitRatio));
  const baseSellPrice = Math.min(Math.max(1, Math.round(safeSellBase * unitRatio)), baseBuyPrice - 1);

  const roadTier = normalizeRoadTier(ctx.roadTier);
  const connectedSatellites = normalizeCount(ctx.connectedSatellites);
  const raidedRoutes = normalizeCount(ctx.raidedRoutes);
  const underRaid = ctx.districtStatus === 'under_attack' || raidedRoutes > 0;

  const factors: MarketExchangeFactor[] = [];

  if (ctx.districtArchetype === 'market' && !underRaid) {
    factors.push({
      id: 'market_district',
      label: 'Market District',
      delta: MARKET_DISTRICT_RATE_BONUS,
    });
  }

  if (roadTier >= 3) {
    factors.push({
      id: 'paved_road',
      label: 'Paved Road',
      delta: MARKET_PAVED_ROAD_RATE_BONUS,
    });
  }

  if (connectedSatellites > 0 && !underRaid) {
    factors.push({
      id: 'regional_trade',
      label: 'Regional Trade',
      delta: MARKET_REGIONAL_TRADE_RATE_BONUS,
    });
  }

  if (underRaid) {
    factors.push({
      id: 'raid_tariff',
      label: 'Raid Tariff',
      delta: -MARKET_RAID_TARIFF_PENALTY,
    });
  }

  let rawAdvantage = 0;
  for (let i = 0; i < factors.length; i++) {
    rawAdvantage += factors[i].delta;
  }

  const clamped = Math.max(
    MIN_MARKET_RATE_ADVANTAGE,
    Math.min(MAX_MARKET_RATE_ADVANTAGE, rawAdvantage),
  );
  const rateAdvantage = Math.round(clamped * 10_000) / 10_000;
  const percentDelta = Math.round(rateAdvantage * 100);

  let buyPrice = baseBuyPrice;
  let sellPrice = baseSellPrice;

  if (rateAdvantage !== 0) {
    buyPrice = Math.max(2, Math.round(baseBuyPrice * (1 - rateAdvantage)));
    const adjustedSell = Math.max(1, Math.round(baseSellPrice * (1 + rateAdvantage)));
    // Hard non-arbitrage invariant: selling can never yield >= buying cost.
    sellPrice = Math.min(adjustedSell, Math.max(1, buyPrice - 1));
  }

  return {
    resource,
    amount: safeAmount,
    baseBuyPrice,
    baseSellPrice,
    buyPrice,
    sellPrice,
    rateAdvantage,
    percentDelta,
    isFavorable: percentDelta > 0,
    isDisrupted: percentDelta < 0,
    factors,
    districtName: ctx.districtName ?? null,
  };
}

/**
 * Formats a concise floating cue over the Market when Living City bonuses or
 * raid tariffs affect a trade. Returns `null` for neutral baseline trades.
 */
export function formatMarketExchangeCue(
  quote: MarketExchangeQuote,
): MarketExchangeCue | null {
  if (!quote.isFavorable && !quote.isDisrupted) return null;

  const preferredSign = quote.isDisrupted ? -1 : 1;
  const prioritized = [...quote.factors]
    .filter((f) => (preferredSign < 0 ? f.delta < 0 : f.delta > 0))
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
    .slice(0, 2);

  const labels = (prioritized.length > 0 ? prioritized : quote.factors.slice(0, 2))
    .map((f) => f.label);
  const sign = quote.percentDelta > 0 ? `+${quote.percentDelta}%` : `${quote.percentDelta}%`;
  const suffix = labels.length > 0 ? ` · ${labels.join(' · ')}` : '';

  return {
    text: `Trade ${sign}${suffix}`,
    color: quote.isDisrupted ? '#fca5a5' : '#6ee7b7',
  };
}
