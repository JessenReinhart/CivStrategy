import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Phaser from 'phaser';
import { BriefcaseBusiness, ChevronDown, ChevronUp, Home, MapPin, Minus, Plus, Shield, Swords, Users, X } from 'lucide-react';

import { EVENTS } from '../constants';
import { resolveHudDrawerKeyAction } from '../utils/hudDrawerHotkeys';
import { countRaidPausedWorkplaces, hasWorkforceChipChanged } from '../utils/workerPanelHelpers';
import { TOGGLE_WORKFORCE_PANEL_EVENT } from '../game/runtime/LivingCityHudModel';
import { Occupation, type GameStats, type LogisticsSummary, type ProductionChainState, type StorageStats, type WorkforceStats } from '../types';
import {
  WORKFORCE_EVENTS,
  type WorkforceBuildingSnapshot,
  type WorkforceSnapshot,
} from '../game/systems/StrongholdWorkforceSystem';
import type {
  WorkforceFocusPolicy,
  WorkforcePriorityTier,
  WorkforceStaffingReason,
} from '../game/runtime/WorkforcePriorityModel';
import {
  formatMilitiaLevyBlockReason,
  type MilitiaLevyStatus,
} from '../game/runtime/MilitiaLevyModel';

interface WorkerManagementPanelProps {
  gameInstance: Phaser.Game;
}

const EMPTY_SNAPSHOT: WorkforceSnapshot = {
  totalVillagers: 0,
  assignedVillagers: 0,
  idleVillagers: 0,
  filledSlots: 0,
  openSlots: 0,
  enabledSlots: 0,
  totalSlots: 0,
  workforceFocus: 'balanced',
  buildings: [],
};

const WORKFORCE_FOCUS_OPTIONS: ReadonlyArray<{
  policy: WorkforceFocusPolicy;
  label: string;
  title: string;
}> = [
  { policy: 'balanced', label: 'Balanced', title: 'Standard balanced labor allocation' },
  { policy: 'harvest', label: 'Harvest', title: 'Prioritize Farms and Hunter’s Lodges for food reserves' },
  { policy: 'timber', label: 'Timber', title: 'Prioritize Lumber Camps for construction wood' },
  { policy: 'commerce', label: 'Commerce', title: 'Prioritize Town Center and Markets for gold flow' },
];

const OCCUPATION_LABELS: ReadonlyArray<{ key: Occupation; label: string }> = [
  { key: Occupation.FARMER, label: 'Farmers' },
  { key: Occupation.LABORER, label: 'Laborers' },
  { key: Occupation.ARTISAN, label: 'Artisans' },
  { key: Occupation.MERCHANT, label: 'Merchants' },
  { key: Occupation.SPECIALIST, label: 'Specialists' },
];

interface MigrationTrendDescriptor {
  label: string;
  toneClass: string;
}

function describeMigrationTrend(pressure: number): MigrationTrendDescriptor {
  if (pressure >= 0.45) {
    return { label: 'Booming', toneClass: 'bg-emerald-950/80 text-emerald-300 ring-1 ring-emerald-500/35' };
  }
  if (pressure >= 0.15) {
    return { label: 'Growing', toneClass: 'bg-teal-950/75 text-teal-300 ring-1 ring-teal-500/30' };
  }
  if (pressure > -0.15) {
    return { label: 'Stable', toneClass: 'bg-stone-800/80 text-stone-300 ring-1 ring-stone-600/40' };
  }
  if (pressure > -0.45) {
    return { label: 'Stagnant', toneClass: 'bg-amber-950/80 text-amber-300 ring-1 ring-amber-500/35' };
  }
  return { label: 'Strained', toneClass: 'bg-red-950/80 text-red-300 ring-1 ring-red-500/35' };
}

function formatChainBadge(
  chain: ProductionChainState,
  summary: NonNullable<LogisticsSummary['productionChains']>,
): { text: string; title: string } {
  if (chain.status === 'disrupted') {
    return {
      text: `${chain.label} · raided`,
      title: `${chain.label} chain disrupted by enemy raid`,
    };
  }
  switch (chain.id) {
    case 'provisions':
      return {
        text: `${chain.label} +${summary.foodBonusPerTick}f`,
        title: `Farm/Lodge → Market → Town: +${summary.foodBonusPerTick} food/tick, +${summary.happinessBonus} happiness`,
      };
    case 'crafted_goods':
      return {
        text: `${chain.label} +${summary.goldBonusPerTick}g`,
        title: `Lumber → Market/Town → Commerce: +${summary.goldBonusPerTick} gold/tick`,
      };
    case 'armaments': {
      const pct = Math.round((summary.trainingSpeedMultiplier - 1) * 100);
      return {
        text: `${chain.label} +${pct}%`,
        title: `Supply Hub → Barracks/Castle: +${pct}% Barracks training speed`,
      };
    }
  }
}

export const WorkforceFocusBar: React.FC<{
  activeFocus: WorkforceFocusPolicy;
  onSelectFocus: (policy: WorkforceFocusPolicy) => void;
}> = React.memo(({
  activeFocus,
  onSelectFocus,
}) => {
  return (
    <div className="border-b border-stone-700/60 bg-stone-950/40 px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[9px] font-bold uppercase tracking-[0.16em] text-stone-400">
          Workforce Focus
        </span>
        <div className="flex items-center gap-1" role="group" aria-label="Workforce Focus policy">
          {WORKFORCE_FOCUS_OPTIONS.map((option) => {
            const active = activeFocus === option.policy;
            return (
              <button
                key={option.policy}
                type="button"
                aria-pressed={active}
                title={option.title}
                onClick={() => onSelectFocus(option.policy)}
                className={[
                  'rounded px-2 py-0.5 text-[10px] font-semibold transition',
                  active
                    ? 'bg-amber-500/25 text-amber-200 ring-1 ring-amber-400/50'
                    : 'bg-stone-900/80 text-stone-400 hover:bg-stone-800 hover:text-stone-200',
                ].join(' ')}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
});
WorkforceFocusBar.displayName = 'WorkforceFocusBar';

export const MilitiaLevyBar: React.FC<{
  status: MilitiaLevyStatus;
  onCallMilitia: () => void;
}> = React.memo(({
  status,
  onCallMilitia,
}) => {
  const hint = formatMilitiaLevyBlockReason(status);
  const cooldownSecs = status.cooldownRemainingMs > 0
    ? Math.max(1, Math.ceil(status.cooldownRemainingMs / 1000))
    : 0;

  return (
    <div className="border-b border-stone-700/60 bg-stone-950/50 px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[9px] font-bold uppercase tracking-[0.16em] text-stone-400">
            <Swords size={11} className="text-amber-300/90" />
            <span>Militia Levy</span>
          </div>
          <div className="mt-0.5 text-[10px] tabular-nums text-stone-400">
            {status.available
              ? `${status.foodCost}f · ${status.woodCost}w · 1 worker · -${status.happinessPenalty} mood`
              : hint}
          </div>
        </div>
        <button
          type="button"
          disabled={!status.available}
          title={hint}
          onClick={onCallMilitia}
          className={[
            'shrink-0 rounded px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider transition',
            status.available
              ? 'bg-amber-600/85 text-stone-950 ring-1 ring-amber-400/60 hover:bg-amber-500'
              : 'cursor-not-allowed bg-stone-900/80 text-stone-500 ring-1 ring-stone-700/60',
          ].join(' ')}
        >
          {cooldownSecs > 0 ? `${cooldownSecs}s` : 'Raise Militia'}
        </button>
      </div>
    </div>
  );
});
MilitiaLevyBar.displayName = 'MilitiaLevyBar';

export const SocietySummarySection: React.FC<{
  workforce: WorkforceStats;
  storage?: StorageStats | null;
  logistics?: LogisticsSummary | null;
}> = React.memo(({ workforce, storage, logistics }) => {
  const trend = describeMigrationTrend(workforce.migrationPressure);
  const warExhaustion = workforce.warExhaustion ?? 0;
  const commercePct = Math.round((workforce.commerceEfficiency ?? 1) * 100);
  const recentCasualties = Math.round(workforce.recentMilitaryCasualties ?? 0);
  const panickingCivilians = Math.max(0, Math.round(workforce.panickingCivilians ?? 0));
  const shelteredCivilians = Math.max(0, Math.round(workforce.shelteredCivilians ?? 0));
  const hasCivilianPanic = panickingCivilians > 0 || shelteredCivilians > 0;
  const panicDetails = [
    panickingCivilians > 0 ? `${panickingCivilians} fleeing` : null,
    shelteredCivilians > 0 ? `${shelteredCivilians} sheltering` : null,
  ].filter(Boolean).join(', ');
  const showStrainBanner =
    hasCivilianPanic || warExhaustion >= 0.1 || workforce.laborShortfall > 0 || commercePct < 100;

  return (
    <div className="border-b border-stone-700/60 bg-stone-950/55 px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-3 text-[11px] text-stone-300">
          <span className="inline-flex items-center gap-1 font-semibold tabular-nums" title="Statistical households">
            <Home size={12} className="text-amber-300/90" />
            {workforce.households} {workforce.households === 1 ? 'hearth' : 'hearths'}
          </span>
          <span className="inline-flex items-center gap-1 tabular-nums text-stone-400" title="Mobilized military personnel">
            <Shield size={12} className="text-sky-300/90" />
            {workforce.militaryPersonnel} mobilized
          </span>
        </div>
        <span className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider ${trend.toneClass}`}>
          {trend.label}
        </span>
      </div>

      <div className="mt-2 flex flex-wrap gap-1">
        {OCCUPATION_LABELS.map(({ key, label }) => {
          const count = workforce.occupationDistribution[key] ?? 0;
          if (count <= 0) return null;
          return (
            <span
              key={key}
              className="rounded border border-stone-700/60 bg-stone-900/75 px-1.5 py-0.5 text-[10px] tabular-nums text-stone-300"
            >
              {label} {count}
            </span>
          );
        })}
      </div>

      {showStrainBanner && (
        <div
          className={`mt-2 flex flex-wrap items-center justify-between gap-1.5 rounded border px-2 py-1 text-[10px] ${
            hasCivilianPanic
              ? 'border-red-500/35 bg-red-950/40 text-red-200'
              : 'border-amber-500/25 bg-amber-950/35 text-amber-200'
          }`}
        >
          <span>
            {hasCivilianPanic
              ? `Raid panic (${panicDetails})`
              : warExhaustion >= 0.1
                ? `War strain (${Math.round(warExhaustion * 100)}%)${recentCasualties > 0 ? ` • ${recentCasualties} recent losses` : ''}`
                : `Labor shortfall (${workforce.laborShortfall} unfilled)`}
          </span>
          <span className="font-bold tabular-nums">Commerce {commercePct}%</span>
        </div>
      )}

      {(storage || logistics) && (
        <div className="mt-2 rounded border border-stone-700/50 bg-stone-900/70 px-2 py-1 text-[10px] text-stone-300">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="tabular-nums">
              {logistics
                ? `${logistics.activeCarts} supply ${logistics.activeCarts === 1 ? 'cart' : 'carts'}`
                : 'Supply lines'}
              {logistics && logistics.disruptedRoutes > 0 ? (
                <span className="ml-1.5 font-semibold text-amber-300">• {logistics.disruptedRoutes} raided</span>
              ) : null}
            </span>
            {storage && (
              <span className="font-semibold tabular-nums text-stone-200" title="Settlement storage hub capacity">
                {storage.hubCount} {storage.hubCount === 1 ? 'hub' : 'hubs'} · {storage.capacity.food} cap
              </span>
            )}
          </div>
          {logistics?.productionChains && logistics.productionChains.chains.some((c) => c.status !== 'inactive') && (
            <div className="mt-1.5 flex flex-wrap gap-1 border-t border-stone-800/80 pt-1.5">
              {logistics.productionChains.chains
                .filter((chain) => chain.status !== 'inactive')
                .map((chain) => {
                  const summary = logistics.productionChains!;
                  const badge = formatChainBadge(chain, summary);
                  return (
                    <span
                      key={chain.id}
                      title={badge.title}
                      className={[
                        'rounded px-1.5 py-0.5 text-[9px] font-semibold tabular-nums',
                        chain.status === 'active'
                          ? 'bg-emerald-950/75 text-emerald-300 ring-1 ring-emerald-500/30'
                          : 'bg-red-950/75 text-red-300 ring-1 ring-red-500/35',
                      ].join(' ')}
                    >
                      {badge.text}
                    </span>
                  );
                })}
            </div>
          )}
        </div>
      )}
    </div>
  );
});
SocietySummarySection.displayName = 'SocietySummarySection';

function WorkerSlots({ workplace }: { workplace: WorkforceBuildingSnapshot }) {
  const slots = useMemo(
    () => Array.from({ length: workplace.capacity }, (_, index) => ({
      index,
      enabled: index < workplace.target,
      filled: index < workplace.filled,
    })),
    [workplace.capacity, workplace.filled, workplace.target],
  );

  return (
    <div className="flex items-center gap-1" aria-label={`${workplace.filled} of ${workplace.capacity} worker slots filled`}>
      {slots.map((slot) => (
        <span
          key={slot.index}
          title={slot.filled ? 'Filled worker slot' : slot.enabled ? 'Open worker slot' : 'Disabled worker slot'}
          className={[
            'block h-3 w-3 rounded-sm border transition-colors',
            slot.filled
              ? 'border-amber-300/90 bg-amber-300 shadow-[0_0_8px_rgba(252,211,77,0.35)]'
              : slot.enabled
                ? 'border-stone-400/70 bg-stone-950/80'
                : 'border-stone-700/60 bg-stone-900/30 opacity-40',
          ].join(' ')}
        />
      ))}
    </div>
  );
}

interface WorkplacePriorityBadge {
  label: string;
  title: string;
  badgeClass: string;
  rowClass: string;
}

function describeWorkplacePriority(
  tier?: WorkforcePriorityTier,
  reason?: WorkforceStaffingReason,
): WorkplacePriorityBadge | null {
  if (tier === 'deferred' || reason === 'under_attack') {
    return {
      label: 'Raid paused',
      title: 'Hiring paused while workplace or district is under raid',
      badgeClass: 'bg-red-950/85 text-red-200 ring-1 ring-red-500/45',
      rowClass: 'border-red-500/40 bg-red-950/20',
    };
  }
  if (tier === 'critical' || reason === 'food_crisis') {
    return {
      label: 'Food crisis',
      title: 'Top staffing priority while settlement food reserves are critical',
      badgeClass: 'bg-amber-950/85 text-amber-200 ring-1 ring-amber-500/40',
      rowClass: 'border-amber-500/35 bg-amber-950/15',
    };
  }
  if (reason === 'winter_food') {
    return {
      label: 'Winter priority',
      title: 'Elevated Winter staffing priority for food and fuel',
      badgeClass: 'bg-sky-950/80 text-sky-200 ring-1 ring-sky-500/35',
      rowClass: 'border-stone-700/55 bg-stone-900/45',
    };
  }
  if (reason === 'policy_focus' || tier === 'high') {
    return {
      label: 'Policy focus',
      title: 'Elevated staffing priority from active Workforce Focus decree',
      badgeClass: 'bg-emerald-950/80 text-emerald-200 ring-1 ring-emerald-500/35',
      rowClass: 'border-emerald-500/25 bg-emerald-950/10',
    };
  }
  return null;
}

export const WorkplaceRow: React.FC<{
  workplace: WorkforceBuildingSnapshot;
  onSetTarget: (buildingId: string, target: number) => void;
  onFocusBuilding?: (buildingId: string) => void;
}> = React.memo(({
  workplace,
  onSetTarget,
  onFocusBuilding,
}) => {
  const priorityBadge = describeWorkplacePriority(workplace.priorityTier, workplace.staffingReason);

  return (
    <div
      className={`mb-1.5 rounded border px-3 py-2.5 last:mb-0 ${
        priorityBadge?.rowClass ?? 'border-stone-700/55 bg-stone-900/45'
      }`}
    >
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => onFocusBuilding?.(workplace.id)}
              title={`Focus camera on ${workplace.name}`}
              className="truncate text-left text-xs font-bold text-stone-200 transition hover:text-amber-200"
            >
              {workplace.name}
            </button>
            {typeof workplace.efficiencyPct === 'number' && (
              <span
                className={[
                  'rounded px-1.5 py-0.2 text-[9px] font-bold tabular-nums',
                  workplace.efficiencyPct >= 100
                    ? 'bg-emerald-950/70 text-emerald-300 ring-1 ring-emerald-500/30'
                    : workplace.efficiencyPct > 0
                      ? 'bg-amber-950/70 text-amber-300 ring-1 ring-amber-500/30'
                      : 'bg-stone-800/80 text-stone-400',
                ].join(' ')}
              >
                {workplace.efficiencyPct}%
              </span>
            )}
            {priorityBadge && (
              <span
                title={priorityBadge.title}
                className={`rounded px-1.5 py-0.2 text-[9px] font-bold uppercase tracking-wider ${priorityBadge.badgeClass}`}
              >
                {priorityBadge.label}
              </span>
            )}
          </div>
          {workplace.districtName && (
            <button
              type="button"
              onClick={() => onFocusBuilding?.(workplace.id)}
              title={`Focus camera on ${workplace.name} in ${workplace.districtName}`}
              className="mt-0.5 inline-flex max-w-full items-center gap-1 truncate text-[10px] text-stone-400 transition hover:text-amber-200"
            >
              <MapPin size={10} className="shrink-0 text-stone-500" />
              <span className="truncate">{workplace.districtName}</span>
            </button>
          )}
          <div className="mt-1.5 flex items-center gap-2">
            <WorkerSlots workplace={workplace} />
            <span className="text-[10px] tabular-nums text-stone-500">
              {workplace.filled}/{workplace.capacity}
            </span>
            {workplace.acceptedResources && workplace.acceptedResources.length > 0 && (
              <span className="truncate text-[9px] uppercase tracking-wider text-stone-500">
                • {workplace.acceptedResources.join('/')}
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center overflow-hidden rounded border border-stone-600/60 bg-stone-950/70">
          <button
            type="button"
            title="Close one worker slot"
            disabled={workplace.target <= 0}
            onClick={() => onSetTarget(workplace.id, workplace.target - 1)}
            className="flex h-7 w-7 items-center justify-center text-stone-300 transition hover:bg-red-950/60 hover:text-red-300 disabled:cursor-not-allowed disabled:opacity-25"
          >
            <Minus size={13} />
          </button>
          <span className="min-w-8 border-x border-stone-700/60 px-1 text-center text-[11px] font-bold tabular-nums text-amber-200">
            {workplace.target}
          </span>
          <button
            type="button"
            title="Open one worker slot"
            disabled={workplace.target >= workplace.capacity}
            onClick={() => onSetTarget(workplace.id, workplace.target + 1)}
            className="flex h-7 w-7 items-center justify-center text-stone-300 transition hover:bg-emerald-950/60 hover:text-emerald-300 disabled:cursor-not-allowed disabled:opacity-25"
          >
            <Plus size={13} />
          </button>
        </div>
      </div>
    </div>
  );
});
WorkplaceRow.displayName = 'WorkplaceRow';

export const WorkerManagementPanel: React.FC<WorkerManagementPanelProps> = React.memo(({ gameInstance }) => {
  const [snapshot, setSnapshot] = useState<WorkforceSnapshot>(EMPTY_SNAPSHOT);
  const [society, setSociety] = useState<WorkforceStats | null>(null);
  const [storage, setStorage] = useState<StorageStats | null>(null);
  const [logistics, setLogistics] = useState<LogisticsSummary | null>(null);
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);

  // Track visibility in refs so closed/collapsed drawers skip React re-renders on
  // high-frequency EVENTS.UPDATE_STATS and routine WORKFORCE_EVENTS.SNAPSHOT ticks,
  // flushing the latest buffered snapshots immediately when expanded.
  const openRef = useRef(open);
  const collapsedRef = useRef(collapsed);
  const latestSnapshotRef = useRef<WorkforceSnapshot>(EMPTY_SNAPSHOT);
  const committedSnapshotRef = useRef<WorkforceSnapshot>(EMPTY_SNAPSHOT);
  const latestStatsRef = useRef<{
    society: WorkforceStats | null;
    storage: StorageStats | null;
    logistics: LogisticsSummary | null;
  }>({ society: null, storage: null, logistics: null });

  useEffect(() => {
    openRef.current = open;
    collapsedRef.current = collapsed;
    if (open && !collapsed) {
      if (latestSnapshotRef.current !== committedSnapshotRef.current) {
        committedSnapshotRef.current = latestSnapshotRef.current;
        setSnapshot(latestSnapshotRef.current);
      }
      const latest = latestStatsRef.current;
      if (latest.society) setSociety(latest.society);
      if (latest.storage) setStorage(latest.storage);
      if (latest.logistics) setLogistics(latest.logistics);
    } else if (!open && collapsed) {
      setCollapsed(false);
    }
  }, [open, collapsed]);

  useEffect(() => {
    const update = (next: WorkforceSnapshot) => {
      const safeNext = next ?? EMPTY_SNAPSHOT;
      latestSnapshotRef.current = safeNext;
      if (
        (!openRef.current || collapsedRef.current) &&
        !hasWorkforceChipChanged(committedSnapshotRef.current, safeNext)
      ) {
        return;
      }
      committedSnapshotRef.current = safeNext;
      setSnapshot(safeNext);
    };
    const updateStats = (stats: GameStats) => {
      const latest = latestStatsRef.current;
      if (stats?.workforce) latest.society = stats.workforce;
      if (stats?.storage) latest.storage = stats.storage;
      if (stats?.logistics) latest.logistics = stats.logistics;
      if (!openRef.current || collapsedRef.current) return;
      if (stats?.workforce) setSociety(stats.workforce);
      if (stats?.storage) setStorage(stats.storage);
      if (stats?.logistics) setLogistics(stats.logistics);
    };
    gameInstance.events.on(WORKFORCE_EVENTS.SNAPSHOT, update);
    gameInstance.events.on(EVENTS.UPDATE_STATS, updateStats);
    gameInstance.events.emit(WORKFORCE_EVENTS.REQUEST_SNAPSHOT);

    const handleKeyDown = (event: KeyboardEvent) => {
      const action = resolveHudDrawerKeyAction(event, 'v', openRef.current);
      if (action === 'toggle') {
        setOpen((prev) => !prev);
      } else if (action === 'close') {
        event.preventDefault();
        setOpen(false);
      }
    };
    const handleTogglePanel = () => {
      setOpen((prev) => !prev);
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener(TOGGLE_WORKFORCE_PANEL_EVENT, handleTogglePanel);

    return () => {
      gameInstance.events.off(WORKFORCE_EVENTS.SNAPSHOT, update);
      gameInstance.events.off(EVENTS.UPDATE_STATS, updateStats);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener(TOGGLE_WORKFORCE_PANEL_EVENT, handleTogglePanel);
    };
  }, [gameInstance]);

  const setTarget = useCallback((buildingId: string, target: number) => {
    gameInstance.events.emit(WORKFORCE_EVENTS.SET_TARGET, { buildingId, target });
  }, [gameInstance]);

  const focusBuilding = useCallback((buildingId: string) => {
    gameInstance.events.emit(WORKFORCE_EVENTS.FOCUS_BUILDING, { buildingId });
  }, [gameInstance]);

  const setWorkforceFocus = useCallback((policy: WorkforceFocusPolicy) => {
    gameInstance.events.emit(WORKFORCE_EVENTS.SET_FOCUS, { policy });
  }, [gameInstance]);

  const callMilitia = useCallback(() => {
    gameInstance.events.emit(WORKFORCE_EVENTS.CALL_MILITIA);
  }, [gameInstance]);

  const activeFocus: WorkforceFocusPolicy = snapshot.workforceFocus ?? 'balanced';

  const raidPausedCount = useMemo(
    () => countRaidPausedWorkplaces(snapshot.buildings),
    [snapshot.buildings],
  );

  const utilizationPct = snapshot.totalVillagers > 0
    ? Math.round((snapshot.assignedVillagers / snapshot.totalVillagers) * 100)
    : 0;

  return (
    <div className="pointer-events-none fixed bottom-6 right-4 z-[80] flex flex-col-reverse items-end gap-2 font-sans text-stone-100">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="pointer-events-auto flex min-w-[210px] items-center gap-3 rounded-md border border-stone-500/40 bg-stone-950/90 px-3 py-2 text-left shadow-xl backdrop-blur-md transition hover:border-amber-400/50 hover:bg-stone-900/95"
      >
        <div className="flex h-8 w-8 items-center justify-center rounded bg-amber-950/70 text-amber-300 ring-1 ring-amber-500/25">
          <Users size={17} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.18em] text-stone-400">
            <span>Workforce</span>
            <span className="rounded border border-stone-700/80 bg-stone-900/90 px-1 py-0.2 text-[9px] font-mono text-stone-300">[V]</span>
          </div>
          <div className="mt-0.5 flex items-baseline gap-2">
            <span className="text-sm font-bold text-stone-100">{snapshot.assignedVillagers} working</span>
            <span className="text-xs text-stone-400">{snapshot.idleVillagers} idle</span>
          </div>
        </div>
        {raidPausedCount > 0 ? (
          <span
            title={`${raidPausedCount} ${raidPausedCount === 1 ? 'workplace has' : 'workplaces have'} hiring paused by raid`}
            className="rounded bg-red-950/85 px-1.5 py-0.5 text-[10px] font-bold text-red-200 ring-1 ring-red-500/45"
          >
            {raidPausedCount} RAID
          </span>
        ) : snapshot.openSlots > 0 ? (
          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-300 ring-1 ring-amber-400/20">
            {snapshot.openSlots} OPEN
          </span>
        ) : null}
      </button>

      {open && (
        <section className="pointer-events-auto w-[360px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-md border border-stone-500/40 bg-[#171512]/95 shadow-2xl backdrop-blur-xl">
          <header className="flex items-center gap-3 border-b border-stone-700/70 bg-stone-950/70 px-4 py-3">
            <BriefcaseBusiness size={18} className="text-amber-300" />
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-bold uppercase tracking-[0.12em] text-stone-100">Worker Management</h2>
              <p className="mt-0.5 text-[11px] text-stone-400">Workers fill enabled building slots automatically.</p>
            </div>
            <button
              type="button"
              aria-expanded={!collapsed}
              title={collapsed ? 'Expand' : 'Collapse'}
              onClick={() => setCollapsed((value) => !value)}
              className="rounded p-1.5 text-stone-400 transition hover:bg-stone-800 hover:text-stone-100"
            >
              {collapsed ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
            </button>
            <button
              type="button"
              title="Close"
              onClick={() => setOpen(false)}
              className="rounded p-1.5 text-stone-400 transition hover:bg-stone-800 hover:text-stone-100"
            >
              <X size={16} />
            </button>
          </header>

          {!collapsed && (
            <>
              <div className="grid grid-cols-3 border-b border-stone-700/60 bg-stone-900/35">
                <div className="px-3 py-2.5 text-center">
                  <div className="text-lg font-bold tabular-nums text-stone-100">{snapshot.totalVillagers}</div>
                  <div className="text-[9px] font-semibold uppercase tracking-wider text-stone-500">Workers</div>
                </div>
                <div className="border-x border-stone-700/60 px-3 py-2.5 text-center">
                  <div className="text-lg font-bold tabular-nums text-emerald-300">{snapshot.filledSlots}</div>
                  <div className="text-[9px] font-semibold uppercase tracking-wider text-stone-500">Filled slots</div>
                </div>
                <div className="px-3 py-2.5 text-center">
                  <div className={`text-lg font-bold tabular-nums ${snapshot.openSlots > 0 ? 'text-amber-300' : 'text-stone-300'}`}>
                    {snapshot.openSlots}
                  </div>
                  <div className="text-[9px] font-semibold uppercase tracking-wider text-stone-500">Unfilled</div>
                </div>
              </div>

              {society && <SocietySummarySection workforce={society} storage={storage} logistics={logistics} />}

              <WorkforceFocusBar activeFocus={activeFocus} onSelectFocus={setWorkforceFocus} />

              {snapshot.militiaLevy && (
                <MilitiaLevyBar status={snapshot.militiaLevy} onCallMilitia={callMilitia} />
              )}

              <div className="max-h-[min(420px,calc(100vh-16rem))] overflow-y-auto p-2">
                {snapshot.buildings.length === 0 ? (
                  <div className="px-4 py-8 text-center text-xs text-stone-500">
                    Build a workplace to create worker slots.
                  </div>
                ) : (
                  snapshot.buildings.map((workplace) => (
                    <WorkplaceRow
                      key={workplace.id}
                      workplace={workplace}
                      onSetTarget={setTarget}
                      onFocusBuilding={focusBuilding}
                    />
                  ))
                )}
              </div>

              <footer className="flex items-center justify-between border-t border-stone-700/60 bg-stone-950/45 px-3 py-2 text-[10px] text-stone-500">
                <span>{snapshot.enabledSlots}/{snapshot.totalSlots} slots enabled ({utilizationPct}% active)</span>
                <span>
                  {raidPausedCount > 0 ? (
                    <span className="font-semibold text-red-300">{raidPausedCount} raid-paused · </span>
                  ) : null}
                  {snapshot.idleVillagers} available workers
                </span>
              </footer>
            </>
          )}
        </section>
      )}
    </div>
  );
});

WorkerManagementPanel.displayName = 'WorkerManagementPanel';
