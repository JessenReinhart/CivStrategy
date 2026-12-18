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

function formatSigned(value: number): string {
  const rounded = Math.round(value);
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
  return logistics?.productionChains?.chains.find((chain) => chain.id === id);
}

function formatStorageFragment(
  used: number,
  cap: number,
  utilization: number,
): string {
  return `Storage ${Math.round(used)}/${Math.round(cap)} (${formatPercent(utilization)})`;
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
    `Wood: ${Math.round(stats.resources.wood)} (${formatSigned(stats.rates.wood)}/tick)`,
  ];
  const storage = stats.storage;
  if (storage && storage.capacity.wood > 0) {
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
    parts.push(
      goodsChain.status === 'disrupted'
        ? 'Goods chain disrupted'
        : `Goods chain active (${goodsChain.activeLinks} links)`,
    );
  }
  return parts.join(' • ');
}

function buildFoodTooltip(stats: GameStats): string {
  const netFood = stats.rates.food - stats.rates.foodConsumption;
  const parts: string[] = [
    `Food: ${Math.round(stats.resources.food)} (${formatSigned(netFood)}/tick; +${Math.round(stats.rates.food)} prod, -${Math.round(stats.rates.foodConsumption)} upkeep)`,
  ];
  const storage = stats.storage;
  if (storage && storage.capacity.food > 0) {
    parts.push(
      formatStorageFragment(
        storage.used.food,
        storage.capacity.food,
        storage.utilization.food,
      ),
    );
  }
  const provisions = findChain(stats.logistics, 'provisions');
  const foodBonus = stats.logistics?.productionChains?.foodBonusPerTick ?? 0;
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
    `Gold: ${Math.round(stats.resources.gold)} (${formatSigned(stats.rates.gold)}/tick)`,
  ];
  const storage = stats.storage;
  if (storage && storage.capacity.gold > 0) {
    parts.push(
      formatStorageFragment(
        storage.used.gold,
        storage.capacity.gold,
        storage.utilization.gold,
      ),
    );
  }
  const goodsBonus = stats.logistics?.productionChains?.goldBonusPerTick ?? 0;
  if (goodsBonus > 0) {
    parts.push(`Crafted Goods +${Math.round(goodsBonus)}/tick`);
  }
  const commerce = stats.workforce?.commerceEfficiency;
  if (typeof commerce === 'number' && Number.isFinite(commerce) && commerce < 0.995) {
    parts.push(`Commerce efficiency ${formatPercent(commerce)}`);
  }
  return parts.join(' • ');
}

function buildPopulationTooltip(stats: GameStats): string {
  const parts: string[] = [`Population: ${stats.population}/${stats.maxPopulation}`];
  const wf = stats.workforce;
  if (wf) {
    parts.push(`${wf.households} households`);
    parts.push(`${wf.employedWorkforce}/${wf.availableWorkforce} workforce`);
    if (wf.militaryPersonnel > 0) {
      parts.push(`${wf.militaryPersonnel} mobilized`);
    }
    if (wf.laborShortfall > 0) {
      parts.push(`${wf.laborShortfall} labor shortfall`);
    }
    parts.push(`Migration: ${formatMigrationLabel(wf.migrationPressure)}`);
  }
  return parts.join(' • ');
}

function buildMoraleTooltip(stats: GameStats): string {
  const delta = stats.happinessChange !== 0 ? ` (${formatSigned(stats.happinessChange)})` : '';
  const parts: string[] = [`Morale: ${Math.round(stats.happiness)}%${delta}`];
  const happinessBonus = stats.logistics?.productionChains?.happinessBonus ?? 0;
  if (happinessBonus > 0) {
    parts.push(`Provisions +${Math.round(happinessBonus)} morale`);
  }
  const wf = stats.workforce;
  if (wf) {
    const panicking = (wf.panickingCivilians ?? 0) + (wf.shelteredCivilians ?? 0);
    if (panicking > 0) {
      parts.push(`${panicking} citizens sheltering/fleeing`);
    }
    if (typeof wf.warExhaustion === 'number' && wf.warExhaustion >= WAR_EXHAUSTION_WARNING_THRESHOLD) {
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
  const entries: Array<{ resource: 'Wood' | 'Food' | 'Gold'; utilization: number }> = [
    { resource: 'Wood', utilization: storage.utilization.wood },
    { resource: 'Food', utilization: storage.utilization.food },
    { resource: 'Gold', utilization: storage.utilization.gold },
  ];
  let best = entries[0];
  for (let i = 1; i < entries.length; i++) {
    if (entries[i].utilization > best.utilization) {
      best = entries[i];
    }
  }
  return Number.isFinite(best.utilization) ? best : null;
}

function buildSocietySummaryLine(
  wf: WorkforceStats | undefined,
  storage: StorageStats | undefined,
  logistics: LogisticsSummary | undefined,
): string {
  const lines: string[] = [];
  if (logistics) {
    const activeChains = logistics.productionChains?.chains.filter((c) => c.status === 'active').length ?? 0;
    const disruptedChains = logistics.productionChains?.chains.filter((c) => c.status === 'disrupted').length ?? 0;
    const convoyText = `${logistics.activeCarts} active convoy${logistics.activeCarts === 1 ? '' : 's'}`;
    if (logistics.disruptedRoutes > 0) {
      lines.push(`${logistics.disruptedRoutes} raided route${logistics.disruptedRoutes === 1 ? '' : 's'} (${convoyText})`);
    } else if (activeChains > 0 || logistics.activeCarts > 0) {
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
    const panicTotal = (wf.panickingCivilians ?? 0) + (wf.shelteredCivilians ?? 0);
    if (panicTotal > 0) {
      lines.push(`${panicTotal} civilian${panicTotal === 1 ? '' : 's'} fleeing/sheltering`);
    }
    if (wf.laborShortfall > 0) {
      lines.push(`Labor shortfall: ${wf.laborShortfall}`);
    }
    if (typeof wf.warExhaustion === 'number' && wf.warExhaustion >= WAR_EXHAUSTION_WARNING_THRESHOLD) {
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

  if (logistics && logistics.disruptedRoutes > 0) {
    const count = logistics.disruptedRoutes;
    const label = count === 1 ? 'Route Raided' : `${count} Routes Raided`;
    return {
      id: 'raided-routes',
      label,
      tone: 'danger',
      tooltip,
      ariaLabel: `${label}. Open Workforce ledger`,
    };
  }

  const panicking = workforce?.panickingCivilians ?? 0;
  const sheltered = workforce?.shelteredCivilians ?? 0;
  const panicTotal = panicking + sheltered;
  const panicRatio = workforce?.civilianPanicRatio ?? 0;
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

  const warExhaustion = workforce?.warExhaustion ?? 0;
  const laborShortfall = workforce?.laborShortfall ?? 0;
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

  const activeChains =
    logistics?.productionChains?.chains.filter((chain) => chain.status === 'active').length ?? 0;
  const activeCarts = logistics?.activeCarts ?? 0;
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
  return {
    woodTooltip: buildWoodTooltip(stats),
    foodTooltip: buildFoodTooltip(stats),
    goldTooltip: buildGoldTooltip(stats),
    populationTooltip: buildPopulationTooltip(stats),
    moraleTooltip: buildMoraleTooltip(stats),
    woodNearCap: Boolean(storage && storage.utilization.wood >= STORAGE_HIGHLIGHT_THRESHOLD),
    foodNearCap: Boolean(storage && storage.utilization.food >= STORAGE_HIGHLIGHT_THRESHOLD),
    goldNearCap: Boolean(storage && storage.utilization.gold >= STORAGE_HIGHLIGHT_THRESHOLD),
    statusPill: resolveLivingCityRibbonPill(stats),
  };
}
