import type {
  GameStats,
  LogisticsSummary,
  ProductionChainState,
  StorageStats,
  WorkforceStats,
} from '../../types';

export const TOGGLE_WORKFORCE_PANEL_EVENT = 'toggle-workforce-panel-ui';

export const STORAGE_NEAR_CAP_THRESHOLD = 0.85;
export const STORAGE_HIGHLIGHT_THRESHOLD = 0.9;
export const WAR_EXHAUSTION_WARNING_THRESHOLD = 0.2;
export const CIVILIAN_PANIC_WARNING_THRESHOLD = 0.15;

export type LivingCityPillTone = 'danger' | 'warning' | 'positive';

export interface LivingCityRibbonPill {
  readonly id: string;
  readonly label: string;
  readonly tone: LivingCityPillTone;
  readonly tooltip: string;
  readonly ariaLabel: string;
}

export interface LivingCityHudTelemetry {
  readonly woodTooltip: string;
  readonly foodTooltip: string;
  readonly goldTooltip: string;
  readonly populationTooltip: string;
  readonly moraleTooltip: string;
  readonly woodNearCap: boolean;
  readonly foodNearCap: boolean;
  readonly goldNearCap: boolean;
  readonly statusPill: LivingCityRibbonPill | null;
}

function finiteOrZero(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function nonNegativeFinite(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function formatSigned(value: number): string {
  const rounded = Math.round(finiteOrZero(value));
  return rounded >= 0 ? `+${rounded}` : `${rounded}`;
}

function formatPercent(ratio: number): string {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  return `${Math.round(clamped * 100)}%`;
}

function findChain(
  logistics: LogisticsSummary | undefined,
  id: ProductionChainState['id'],
): ProductionChainState | undefined {
  const chains = logistics?.productionChains?.chains;
  if (!chains) return undefined;
  for (let i = 0; i < chains.length; i++) {
    if (chains[i].id === id) return chains[i];
  }
  return undefined;
}

function countChainsByStatus(
  chains: readonly ProductionChainState[] | undefined,
  status: ProductionChainState['status'],
): number {
  if (!chains) return 0;
  let count = 0;
  for (let i = 0; i < chains.length; i++) {
    if (chains[i].status === status) count++;
  }
  return count;
}

function formatStorageFragment(
  used: number,
  cap: number,
  utilization: number,
): string {
  return `Storage ${Math.round(nonNegativeFinite(used))}/${Math.round(nonNegativeFinite(cap))} (${formatPercent(utilization)})`;
}

function formatWarehouseBonusFragment(storage: StorageStats | undefined): string | null {
  if (!storage || !Number.isFinite(storage.storageBonusMult) || storage.storageBonusMult <= 1.001) {
    return null;
  }
  const bonusPct = Math.round((storage.storageBonusMult - 1) * 100);
  return bonusPct > 0 ? `Warehouse distribution +${bonusPct}%` : null;
}

function formatMigrationLabel(pressure: number): string {
  if (!Number.isFinite(pressure)) return 'Steady';
  if (pressure >= 0.2) return 'Growing';
  if (pressure <= -0.15) return 'Strained';
  return 'Steady';
}

function buildWoodTooltip(stats: GameStats): string {
  const parts: string[] = [
    `Wood: ${Math.round(finiteOrZero(stats.resources.wood))} (${formatSigned(stats.rates.wood)}/tick)`,
  ];
  const storage = stats.storage;
  if (storage && nonNegativeFinite(storage.capacity.wood) > 0) {
    parts.push(
      formatStorageFragment(
        storage.used.wood,
        storage.capacity.wood,
        storage.utilization.wood,
      ),
    );
  }
  const warehouseBonus = formatWarehouseBonusFragment(storage);
  if (warehouseBonus) parts.push(warehouseBonus);

  const goodsChain = findChain(stats.logistics, 'crafted_goods');
  if (goodsChain && goodsChain.status !== 'inactive') {
    const activeLinks = Math.round(nonNegativeFinite(goodsChain.activeLinks));
    parts.push(
      goodsChain.status === 'disrupted'
        ? 'Goods chain disrupted'
        : `Goods chain active (${activeLinks} links)`,
    );
  }
  return parts.join(' • ');
}

function buildFoodTooltip(stats: GameStats): string {
  const foodProd = finiteOrZero(stats.rates.food);
  const foodUpkeep = finiteOrZero(stats.rates.foodConsumption);
  const netFood = foodProd - foodUpkeep;
  const parts: string[] = [
    `Food: ${Math.round(finiteOrZero(stats.resources.food))} (${formatSigned(netFood)}/tick; +${Math.round(foodProd)} prod, -${Math.round(foodUpkeep)} upkeep)`,
  ];
  const storage = stats.storage;
  if (storage && nonNegativeFinite(storage.capacity.food) > 0) {
    parts.push(
      formatStorageFragment(
        storage.used.food,
        storage.capacity.food,
        storage.utilization.food,
      ),
    );
  }
  const provisions = findChain(stats.logistics, 'provisions');
  const foodBonus = nonNegativeFinite(stats.logistics?.productionChains?.foodBonusPerTick);
  if (provisions && provisions.status !== 'inactive') {
    if (provisions.status === 'disrupted') {
      parts.push('Provisions chain disrupted');
    } else if (foodBonus > 0) {
      parts.push(`Provisions +${Math.round(foodBonus)}/tick`);
    } else {
      parts.push('Provisions chain active');
    }
  }
  return parts.join(' • ');
}

function buildGoldTooltip(stats: GameStats): string {
  const parts: string[] = [
    `Gold: ${Math.round(finiteOrZero(stats.resources.gold))} (${formatSigned(stats.rates.gold)}/tick)`,
  ];
  const storage = stats.storage;
  if (storage && nonNegativeFinite(storage.capacity.gold) > 0) {
    parts.push(
      formatStorageFragment(
        storage.used.gold,
        storage.capacity.gold,
        storage.utilization.gold,
      ),
    );
  }
  const goodsBonus = nonNegativeFinite(stats.logistics?.productionChains?.goldBonusPerTick);
  const craftedGoods = findChain(stats.logistics, 'crafted_goods');
  if (craftedGoods && craftedGoods.status !== 'inactive') {
    if (craftedGoods.status === 'disrupted') {
      parts.push('Goods chain disrupted');
    } else if (goodsBonus > 0) {
      parts.push(`Crafted Goods +${Math.round(goodsBonus)}/tick`);
    } else {
      parts.push('Goods chain active');
    }
  }
  const commerce = stats.workforce?.commerceEfficiency;
  if (typeof commerce === 'number' && Number.isFinite(commerce) && commerce < 0.995) {
    parts.push(`Commerce efficiency ${formatPercent(commerce)}`);
  }
  return parts.join(' • ');
}

function buildPopulationTooltip(stats: GameStats): string {
  const pop = Math.round(nonNegativeFinite(stats.population));
  const maxPop = Math.round(nonNegativeFinite(stats.maxPopulation));
  const parts: string[] = [`Population: ${pop}/${maxPop}`];
  const wf = stats.workforce;
  if (wf) {
    const households = Math.round(nonNegativeFinite(wf.households));
    const employed = Math.round(nonNegativeFinite(wf.employedWorkforce));
    const available = Math.round(nonNegativeFinite(wf.availableWorkforce));
    const military = Math.round(nonNegativeFinite(wf.militaryPersonnel));
    const shortfall = Math.round(nonNegativeFinite(wf.laborShortfall));
    parts.push(`${households} households`);
    parts.push(`${employed}/${available} workforce`);
    if (military > 0) {
      parts.push(`${military} mobilized`);
    }
    if (shortfall > 0) {
      parts.push(`${shortfall} labor shortfall`);
    }
    parts.push(`Migration: ${formatMigrationLabel(wf.migrationPressure)}`);
  }
  return parts.join(' • ');
}

function buildMoraleTooltip(stats: GameStats): string {
  const change = finiteOrZero(stats.happinessChange);
  const delta = change !== 0 ? ` (${formatSigned(change)})` : '';
  const parts: string[] = [`Morale: ${Math.round(finiteOrZero(stats.happiness))}%${delta}`];
  const happinessBonus = nonNegativeFinite(stats.logistics?.productionChains?.happinessBonus);
  if (happinessBonus > 0) {
    parts.push(`Provisions +${Math.round(happinessBonus)} morale`);
  }
  const wf = stats.workforce;
  if (wf) {
    const panicking =
      Math.round(nonNegativeFinite(wf.panickingCivilians)) +
      Math.round(nonNegativeFinite(wf.shelteredCivilians));
    if (panicking > 0) {
      parts.push(`${panicking} citizens sheltering/fleeing`);
    }
    if (
      typeof wf.warExhaustion === 'number' &&
      Number.isFinite(wf.warExhaustion) &&
      wf.warExhaustion >= WAR_EXHAUSTION_WARNING_THRESHOLD
    ) {
      parts.push(`War exhaustion ${formatPercent(wf.warExhaustion)}`);
    }
  }
  return parts.join(' • ');
}

function getPeakStorageUtilization(storage: StorageStats | undefined): {
  resource: 'Wood' | 'Food' | 'Gold';
  utilization: number;
} | null {
  if (!storage) return null;
  let bestResource: 'Wood' | 'Food' | 'Gold' | null = null;
  let bestUtil = Number.NEGATIVE_INFINITY;

  const wood = storage.utilization.wood;
  if (Number.isFinite(wood) && wood > bestUtil) {
    bestUtil = wood;
    bestResource = 'Wood';
  }
  const food = storage.utilization.food;
  if (Number.isFinite(food) && food > bestUtil) {
    bestUtil = food;
    bestResource = 'Food';
  }
  const gold = storage.utilization.gold;
  if (Number.isFinite(gold) && gold > bestUtil) {
    bestUtil = gold;
    bestResource = 'Gold';
  }

  return bestResource ? { resource: bestResource, utilization: bestUtil } : null;
}

function buildSocietySummaryLine(
  wf: WorkforceStats | undefined,
  storage: StorageStats | undefined,
  logistics: LogisticsSummary | undefined,
): string {
  const lines: string[] = [];
  if (logistics) {
    const chains = logistics.productionChains?.chains;
    const activeChains = countChainsByStatus(chains, 'active');
    const disruptedChains = countChainsByStatus(chains, 'disrupted');
    const activeCarts = Math.round(nonNegativeFinite(logistics.activeCarts));
    const disruptedRoutes = Math.round(nonNegativeFinite(logistics.disruptedRoutes));
    const convoyText = `${activeCarts} active convoy${activeCarts === 1 ? '' : 's'}`;
    if (disruptedRoutes > 0) {
      lines.push(`${disruptedRoutes} raided route${disruptedRoutes === 1 ? '' : 's'} (${convoyText})`);
    } else if (activeChains > 0 || activeCarts > 0) {
      lines.push(
        activeChains > 0
          ? `${activeChains} active chain${activeChains === 1 ? '' : 's'}, ${convoyText}`
          : convoyText,
      );
    }
    if (disruptedChains > 0) {
      lines.push(`${disruptedChains} chain${disruptedChains === 1 ? '' : 's'} disrupted`);
    }
  }
  if (wf) {
    const panicTotal =
      Math.round(nonNegativeFinite(wf.panickingCivilians)) +
      Math.round(nonNegativeFinite(wf.shelteredCivilians));
    if (panicTotal > 0) {
      lines.push(`${panicTotal} civilian${panicTotal === 1 ? '' : 's'} fleeing/sheltering`);
    }
    const laborShortfall = Math.round(nonNegativeFinite(wf.laborShortfall));
    if (laborShortfall > 0) {
      lines.push(`Labor shortfall: ${laborShortfall}`);
    }
    if (
      typeof wf.warExhaustion === 'number' &&
      Number.isFinite(wf.warExhaustion) &&
      wf.warExhaustion >= WAR_EXHAUSTION_WARNING_THRESHOLD
    ) {
      lines.push(`War exhaustion ${formatPercent(wf.warExhaustion)}`);
    }
  }
  const peak = getPeakStorageUtilization(storage);
  if (peak && peak.utilization >= STORAGE_NEAR_CAP_THRESHOLD) {
    lines.push(`${peak.resource} storage at ${formatPercent(peak.utilization)}`);
  }
  lines.push('Click or press V to open Workforce ledger');
  return lines.join(' • ');
}

/**
 * Resolves a single compact, priority-ordered Living City status pill for the
 * top HUD ribbon. Returns `null` when the settlement has no active warnings,
 * chains, or convoys so the starter HUD stays uncluttered.
 */
export function resolveLivingCityRibbonPill(stats: GameStats): LivingCityRibbonPill | null {
  const { workforce, storage, logistics } = stats;
  const tooltip = buildSocietySummaryLine(workforce, storage, logistics);

  const disruptedRoutes = Math.round(nonNegativeFinite(logistics?.disruptedRoutes));
  if (disruptedRoutes > 0) {
    const label = disruptedRoutes === 1 ? 'Route Raided' : `${disruptedRoutes} Routes Raided`;
    return {
      id: 'raided-routes',
      label,
      tone: 'danger',
      tooltip,
      ariaLabel: `${label}. Open Workforce ledger`,
    };
  }

  const panicking = Math.round(nonNegativeFinite(workforce?.panickingCivilians));
  const sheltered = Math.round(nonNegativeFinite(workforce?.shelteredCivilians));
  const panicTotal = panicking + sheltered;
  const panicRatio = nonNegativeFinite(workforce?.civilianPanicRatio);
  if (panicTotal > 0 && (panicRatio >= CIVILIAN_PANIC_WARNING_THRESHOLD || panicking > 0)) {
    // Sheltered citizens are indoors, not fleeing; report each group by what
    // it is actually doing so the ribbon never mislabels a safe shelter.
    const label =
      panicking > 0 && sheltered > 0
        ? `Fleeing ${panicking} · Sheltering ${sheltered}`
        : panicking > 0
          ? `Citizens Fleeing (${panicking})`
          : `Citizens Sheltering (${sheltered})`;
    return {
      id: 'civilian-panic',
      label,
      tone: 'danger',
      tooltip,
      ariaLabel: `${label}. Open Workforce ledger`,
    };
  }

  const warExhaustion = nonNegativeFinite(workforce?.warExhaustion);
  const laborShortfall = Math.round(nonNegativeFinite(workforce?.laborShortfall));
  if (warExhaustion >= WAR_EXHAUSTION_WARNING_THRESHOLD || laborShortfall > 0) {
    const label =
      warExhaustion >= WAR_EXHAUSTION_WARNING_THRESHOLD
        ? `War Strain ${formatPercent(warExhaustion)}`
        : `Labor -${laborShortfall}`;
    return {
      id: 'workforce-strain',
      label,
      tone: 'warning',
      tooltip,
      ariaLabel: `${label}. Open Workforce ledger`,
    };
  }

  const peakStorage = getPeakStorageUtilization(storage);
  if (peakStorage && peakStorage.utilization >= STORAGE_NEAR_CAP_THRESHOLD) {
    const label =
      peakStorage.utilization >= 0.99
        ? `${peakStorage.resource} Full`
        : `${peakStorage.resource} ${formatPercent(peakStorage.utilization)}`;
    return {
      id: 'storage-near-cap',
      label,
      tone: 'warning',
      tooltip,
      ariaLabel: `${label}. Open Workforce ledger`,
    };
  }

  const activeChains = countChainsByStatus(logistics?.productionChains?.chains, 'active');
  const activeCarts = Math.round(nonNegativeFinite(logistics?.activeCarts));
  if (activeChains > 0 || activeCarts > 0) {
    const parts: string[] = [];
    if (activeChains > 0) {
      parts.push(`${activeChains} Chain${activeChains === 1 ? '' : 's'}`);
    }
    if (activeCarts > 0) {
      parts.push(`${activeCarts} Cart${activeCarts === 1 ? '' : 's'}`);
    }
    const label = parts.join(' · ');
    return {
      id: 'logistics-active',
      label,
      tone: 'positive',
      tooltip,
      ariaLabel: `${label}. Open Workforce ledger`,
    };
  }

  return null;
}

/**
 * Pure selector computing all Living City top-ribbon tooltips, storage
 * near-cap highlights, and the compact status pill from a `GameStats` snapshot.
 */
export function buildLivingCityHudTelemetry(stats: GameStats): LivingCityHudTelemetry {
  const storage = stats.storage;
  const woodUtil = storage?.utilization.wood;
  const foodUtil = storage?.utilization.food;
  const goldUtil = storage?.utilization.gold;
  return {
    woodTooltip: buildWoodTooltip(stats),
    foodTooltip: buildFoodTooltip(stats),
    goldTooltip: buildGoldTooltip(stats),
    populationTooltip: buildPopulationTooltip(stats),
    moraleTooltip: buildMoraleTooltip(stats),
    woodNearCap: typeof woodUtil === 'number' && Number.isFinite(woodUtil) && woodUtil >= STORAGE_HIGHLIGHT_THRESHOLD,
    foodNearCap: typeof foodUtil === 'number' && Number.isFinite(foodUtil) && foodUtil >= STORAGE_HIGHLIGHT_THRESHOLD,
    goldNearCap: typeof goldUtil === 'number' && Number.isFinite(goldUtil) && goldUtil >= STORAGE_HIGHLIGHT_THRESHOLD,
    statusPill: resolveLivingCityRibbonPill(stats),
  };
}
