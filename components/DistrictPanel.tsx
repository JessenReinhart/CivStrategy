import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Phaser from 'phaser';
import { Check, Crown, Eye, EyeOff, MapPin, Pencil, Route, Shield, X } from 'lucide-react';

import {
  DISTRICT_TACTICAL_MIN_HP_RATIO,
  getDistrictArchetypeEffectLabel,
  getDistrictTacticalLabel,
  type DistrictBonusSummary,
  type DistrictStatus,
  type EmergentDistrict,
} from '../game/runtime/EmergentDistrictModel';
import {
  getSettlementRoleEffectLabel,
  type InterSettlementRoute,
  type RealmOverview,
  type RealmSatelliteBonuses,
  type RealmSettlement,
  type SettlementStatus,
} from '../game/runtime/RealmSettlementModel';
import {
  buildCombinedRealmYieldSummary,
  buildConvoyLogisticsSummary,
  getRegionalCargoLabel,
  resolveRealmAlertBadge,
  resolveRouteSecurityStatus,
  sortDistrictsByUrgency,
  sortRegionalRoutesByUrgency,
  sortSettlementsByUrgency,
  type RealmConvoySecuritySnapshot,
  type RealmYieldTone,
} from '../game/runtime/RealmPanelSummaryModel';
import { DISTRICT_EVENTS, type DistrictSnapshot } from '../game/systems/EmergentDistrictSystem';
import { handleRenameInputKeyDown, hasDistrictChipChanged } from '../utils/districtPanelHelpers';
import { resolveHudDrawerKeyAction } from '../utils/hudDrawerHotkeys';

interface DistrictPanelProps {
  gameInstance: Phaser.Game;
}

const EMPTY_SNAPSHOT: DistrictSnapshot = {
  districts: [],
  labelsVisible: true,
};


const STATUS_BADGE: Record<DistrictStatus, { label: string; className: string }> = {
  thriving: {
    label: 'Thriving',
    className: 'bg-emerald-950/80 text-emerald-300 ring-1 ring-emerald-500/35',
  },
  stable: {
    label: 'Stable',
    className: 'bg-stone-800/80 text-stone-300 ring-1 ring-stone-600/40',
  },
  damaged: {
    label: 'Damaged',
    className: 'bg-amber-950/80 text-amber-300 ring-1 ring-amber-500/35',
  },
  under_attack: {
    label: 'Under Attack',
    className: 'bg-red-950/85 text-red-300 ring-1 ring-red-500/45',
  },
};

const SETTLEMENT_STATUS_BADGE: Record<SettlementStatus, { label: string; className: string }> = {
  connected: {
    label: 'Supplied',
    className: 'bg-emerald-950/75 text-emerald-300 ring-1 ring-emerald-500/30',
  },
  raided: {
    label: 'Route Raided',
    className: 'bg-amber-950/85 text-amber-300 ring-1 ring-amber-500/40',
  },
  under_attack: {
    label: 'Under Attack',
    className: 'bg-red-950/85 text-red-300 ring-1 ring-red-500/45',
  },
  isolated: {
    label: 'Isolated',
    className: 'bg-stone-800/80 text-stone-400 ring-1 ring-stone-600/40',
  },
};

const YIELD_CHIP_STYLE: Record<RealmYieldTone, string> = {
  food: 'bg-emerald-950/75 text-emerald-300 ring-1 ring-emerald-500/30',
  wood: 'bg-lime-950/75 text-lime-300 ring-1 ring-lime-500/30',
  gold: 'bg-amber-950/75 text-amber-300 ring-1 ring-amber-500/35',
  happiness: 'bg-sky-950/75 text-sky-300 ring-1 ring-sky-500/30',
  military: 'bg-indigo-950/75 text-indigo-200 ring-1 ring-indigo-500/35',
  fort: 'bg-stone-800/90 text-stone-200 ring-1 ring-stone-500/40',
};

export function RealmYieldSummaryStrip({
  bonuses,
  realmBonuses,
}: {
  bonuses?: DistrictBonusSummary;
  realmBonuses?: RealmSatelliteBonuses;
}) {
  const summary = useMemo(
    () => buildCombinedRealmYieldSummary(bonuses, realmBonuses),
    [bonuses, realmBonuses],
  );
  if (!summary.hasAnySignal) return null;

  return (
    <div className="border-b border-stone-700/60 bg-stone-950/60 px-2.5 py-2">
      <div className="mb-1 flex items-center justify-between px-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-stone-400">
        <span>Active Realm Bonuses</span>
        {summary.disruptedCount > 0 && (
          <span className="font-semibold text-amber-300">
            {summary.disruptedCount} paused
          </span>
        )}
      </div>
      {summary.chips.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {summary.chips.map((chip) => (
            <span
              key={chip.id}
              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${YIELD_CHIP_STYLE[chip.tone]}`}
            >
              {chip.label}
            </span>
          ))}
        </div>
      ) : (
        <div className="px-0.5 text-[10px] text-amber-300/85">
          All realm bonuses are currently paused by raids or damage.
        </div>
      )}
    </div>
  );
}

export function RegionalRouteList({
  routes,
  convoySecurity,
  onFocusRoute,
  onFocusAmbush,
}: {
  routes?: readonly InterSettlementRoute[];
  convoySecurity?: RealmConvoySecuritySnapshot;
  onFocusRoute?: (id: string) => void;
  onFocusAmbush?: (x: number, y: number) => void;
}) {
  const orderedRoutes = useMemo(
    () => (routes ? sortRegionalRoutesByUrgency(routes) : []),
    [routes],
  );
  const raidedCount = useMemo(
    () => orderedRoutes.reduce((count, route) => count + (route.disrupted ? 1 : 0), 0),
    [orderedRoutes],
  );
  const convoySummary = useMemo(
    () => buildConvoyLogisticsSummary(convoySecurity),
    [convoySecurity],
  );
  const activeAmbushes = convoySecurity?.activeAmbushes ?? [];
  if (orderedRoutes.length === 0 && activeAmbushes.length === 0) return null;

  return (
    <div className="border-b border-stone-700/60 bg-stone-950/35 px-2.5 py-2">
      <div className="mb-1.5 flex items-center justify-between gap-2 px-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-stone-400">
        <span className="flex items-center gap-1">
          <Route size={11} className="text-amber-300/85" />
          Supply Routes ({orderedRoutes.length})
        </span>
        <div className="flex items-center gap-1.5">
          {convoySummary && (
            <span
              className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider ${
                convoySummary.tone === 'danger'
                  ? 'bg-red-950/85 text-red-300 ring-1 ring-red-500/45'
                  : convoySummary.tone === 'escorted'
                    ? 'bg-cyan-950/80 text-cyan-300 ring-1 ring-cyan-500/35'
                    : 'bg-stone-800/80 text-stone-300 ring-1 ring-stone-600/40'
              }`}
            >
              {convoySummary.label}
            </span>
          )}
          {orderedRoutes.length > 0 && (
            raidedCount > 0 ? (
              <span className="font-semibold text-amber-300">
                {raidedCount} raided
              </span>
            ) : (
              <span className="text-emerald-300/85">All clear</span>
            )
          )}
        </div>
      </div>

      {activeAmbushes.length > 0 && (
        <div className="mb-1.5 flex flex-wrap gap-1">
          {activeAmbushes.map((ambush) => (
            <button
              key={`ambush-${ambush.routeId}`}
              type="button"
              onClick={() => onFocusAmbush?.(ambush.x, ambush.y)}
              title="Pan camera directly to active convoy ambush"
              className="flex items-center gap-1 rounded border border-red-500/45 bg-red-950/60 px-2 py-1 text-[10px] font-semibold text-red-200 transition hover:bg-red-900/75"
            >
              <span>⚔</span>
              <span>{ambush.isRegional ? 'Regional Ambush' : 'Convoy Ambush'}</span>
              <span className="text-[9px] uppercase tracking-wider text-red-300/85">Focus</span>
            </button>
          ))}
        </div>
      )}

      {orderedRoutes.length > 0 && (
        <div className="space-y-1">
          {orderedRoutes.map((route) => {
            const cargoLabel = getRegionalCargoLabel(route.cargo);
            const securityStatus = resolveRouteSecurityStatus(route, convoySecurity);
            return (
              <div
                key={route.id}
                className={`flex items-center justify-between gap-2 rounded border px-2.5 py-1.5 ${
                  securityStatus === 'ambushed'
                    ? 'border-red-500/45 bg-red-950/30'
                    : securityStatus === 'raided'
                      ? 'border-amber-500/40 bg-amber-950/25'
                      : securityStatus === 'escorted'
                        ? 'border-cyan-500/35 bg-cyan-950/20'
                        : 'border-stone-800/80 bg-stone-900/50'
                }`}
              >
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => onFocusRoute?.(route.id)}
                    title={
                      securityStatus === 'ambushed'
                        ? `Focus camera on active ambush along ${route.fromName} to ${route.toName}`
                        : `Focus camera on ${route.fromName} to ${route.toName} route`
                    }
                    className="block w-full truncate text-left text-[11px] font-semibold text-stone-100 transition hover:text-amber-300"
                  >
                    {route.fromName} → {route.toName}
                  </button>
                  <div className="mt-0.5 text-[10px] text-stone-400">
                    {cargoLabel} convoy
                  </div>
                </div>
                {securityStatus === 'ambushed' ? (
                  <span className="shrink-0 rounded bg-red-950/85 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-red-300 ring-1 ring-red-500/45">
                    Ambush
                  </span>
                ) : securityStatus === 'raided' ? (
                  <span className="shrink-0 rounded bg-amber-950/85 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-300 ring-1 ring-amber-500/45">
                    Raided
                  </span>
                ) : securityStatus === 'escorted' ? (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded bg-cyan-950/80 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-cyan-300 ring-1 ring-cyan-500/35">
                    <Shield size={9} />
                    Escorted
                  </span>
                ) : (
                  <span className="shrink-0 rounded bg-emerald-950/75 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-emerald-300 ring-1 ring-emerald-500/30">
                    Active
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function RealmSettlementList({
  realm,
  editingSettlementId,
  settlementDraftName,
  onStartEditSettlement,
  onSettlementDraftChange,
  onCommitEditSettlement,
  onCancelEditSettlement,
  onFocusSettlement,
}: {
  realm?: RealmOverview;
  editingSettlementId?: string | null;
  settlementDraftName?: string;
  onStartEditSettlement?: (settlement: RealmSettlement) => void;
  onSettlementDraftChange?: (value: string) => void;
  onCommitEditSettlement?: (id: string) => void;
  onCancelEditSettlement?: () => void;
  onFocusSettlement?: (id: string) => void;
}) {
  const orderedSettlements = useMemo(
    () => (realm ? sortSettlementsByUrgency(realm.settlements) : []),
    [realm],
  );

  if (!realm || orderedSettlements.length === 0) return null;

  return (
    <div className="border-b border-stone-700/60 bg-stone-950/45 px-2.5 py-2">
      <div className="mb-1.5 flex items-center justify-between px-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-amber-300/90">
        <span className="flex items-center gap-1">
          <Crown size={11} />
          Realm ({orderedSettlements.length})
        </span>
        <span className="tabular-nums text-stone-400">
          {realm.satelliteCount > 0
            ? `${realm.connectedSatellites}/${realm.satelliteCount} linked`
            : 'Capital only'}
        </span>
      </div>
      <div className="space-y-1">
        {orderedSettlements.map((settlement: RealmSettlement) => {
          const badge = SETTLEMENT_STATUS_BADGE[settlement.status];
          const isEditing = editingSettlementId === settlement.id;
          return (
            <div
              key={settlement.id}
              className="flex items-center justify-between gap-2 rounded border border-stone-800/80 bg-stone-900/55 px-2.5 py-1.5"
            >
              <div className="min-w-0 flex-1">
                {isEditing ? (
                  <form
                    className="flex items-center gap-1"
                    onSubmit={(e) => {
                      e.preventDefault();
                      onCommitEditSettlement?.(settlement.id);
                    }}
                  >
                    <input
                      type="text"
                      value={settlementDraftName ?? ''}
                      maxLength={32}
                      autoFocus
                      onChange={(e) => onSettlementDraftChange?.(e.target.value)}
                      onKeyDown={(e) => {
                        handleRenameInputKeyDown(e, onCancelEditSettlement);
                      }}
                      className="w-full rounded border border-amber-400/50 bg-stone-950 px-1.5 py-0.5 text-[11px] text-stone-100 outline-none"
                      aria-label="Rename settlement"
                    />
                    <button
                      type="submit"
                      title="Save settlement name"
                      className="rounded p-1 text-emerald-300 hover:bg-emerald-950/60"
                    >
                      <Check size={12} />
                    </button>
                    <button
                      type="button"
                      title="Cancel"
                      onClick={() => onCancelEditSettlement?.()}
                      className="rounded p-1 text-stone-400 hover:bg-stone-800"
                    >
                      <X size={12} />
                    </button>
                  </form>
                ) : (
                  <div className="flex min-w-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onFocusSettlement?.(settlement.id)}
                      title="Focus camera on settlement"
                      className="truncate text-left text-[11px] font-semibold text-stone-100 transition hover:text-amber-300"
                    >
                      {settlement.name}
                    </button>
                    {onStartEditSettlement && (
                      <button
                        type="button"
                        title="Rename settlement"
                        onClick={() => onStartEditSettlement(settlement)}
                        className="rounded p-0.5 text-stone-500 transition hover:bg-stone-800 hover:text-amber-200"
                      >
                        <Pencil size={10} />
                      </button>
                    )}
                  </div>
                )}
                <div className="text-[10px] tabular-nums text-stone-400">
                  {settlement.buildingCount} {settlement.buildingCount === 1 ? 'structure' : 'structures'}
                  {settlement.militaryGarrison > 0 ? ` · ${settlement.militaryGarrison} garrison` : ''}
                </div>
                {settlement.role !== 'capital' && (
                  <div className="mt-0.5 text-[10px]">
                    {settlement.status === 'connected' ? (
                      <span className="font-semibold text-emerald-300">
                        ✦ Active: {getSettlementRoleEffectLabel(settlement.role)}
                        {settlement.role === 'fort' && settlement.militaryGarrison === 0
                          ? ' (garrison to project territory)'
                          : ''}
                      </span>
                    ) : settlement.status === 'raided' || settlement.status === 'under_attack' ? (
                      <span className="text-amber-300/85">
                        Bonus paused ({getSettlementRoleEffectLabel(settlement.role)})
                      </span>
                    ) : (
                      <span className="text-stone-500">
                        Link to Capital for {getSettlementRoleEffectLabel(settlement.role)}
                      </span>
                    )}
                  </div>
                )}
              </div>
              {settlement.role !== 'capital' || settlement.status === 'under_attack' ? (
                <span className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider ${badge.className}`}>
                  {badge.label}
                </span>
              ) : (
                <span className="shrink-0 rounded bg-amber-950/75 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-300 ring-1 ring-amber-500/35">
                  Capital
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function DistrictListContent({
  districts,
  bonuses,
  realm,
  realmBonuses,
  convoySecurity,
  editingId,
  draftName,
  onStartEdit,
  onDraftChange,
  onCommitEdit,
  onCancelEdit,
  editingSettlementId,
  settlementDraftName,
  onStartEditSettlement,
  onSettlementDraftChange,
  onCommitEditSettlement,
  onCancelEditSettlement,
  onFocus,
  onFocusSettlement,
  onFocusRoute,
  onFocusAmbush,
}: {
  districts: readonly EmergentDistrict[];
  bonuses?: DistrictBonusSummary;
  realm?: RealmOverview;
  realmBonuses?: RealmSatelliteBonuses;
  convoySecurity?: RealmConvoySecuritySnapshot;
  editingId?: string | null;
  draftName?: string;
  onStartEdit?: (district: EmergentDistrict) => void;
  onDraftChange?: (value: string) => void;
  onCommitEdit?: (id: string) => void;
  onCancelEdit?: () => void;
  editingSettlementId?: string | null;
  settlementDraftName?: string;
  onStartEditSettlement?: (settlement: RealmSettlement) => void;
  onSettlementDraftChange?: (value: string) => void;
  onCommitEditSettlement?: (id: string) => void;
  onCancelEditSettlement?: () => void;
  onFocus?: (id: string) => void;
  onFocusSettlement?: (id: string) => void;
  onFocusRoute?: (id: string) => void;
  onFocusAmbush?: (x: number, y: number) => void;
}) {
  const orderedDistricts = useMemo(() => sortDistrictsByUrgency(districts), [districts]);
  return (
    <div className="max-h-[min(420px,calc(100vh-14rem))] overflow-y-auto">
      <RealmYieldSummaryStrip bonuses={bonuses} realmBonuses={realmBonuses} />
      <RealmSettlementList
        realm={realm}
        editingSettlementId={editingSettlementId}
        settlementDraftName={settlementDraftName}
        onStartEditSettlement={onStartEditSettlement}
        onSettlementDraftChange={onSettlementDraftChange}
        onCommitEditSettlement={onCommitEditSettlement}
        onCancelEditSettlement={onCancelEditSettlement}
        onFocusSettlement={onFocusSettlement}
      />
      <RegionalRouteList
        routes={realm?.regionalRoutes}
        convoySecurity={convoySecurity}
        onFocusRoute={onFocusRoute}
        onFocusAmbush={onFocusAmbush}
      />
      {orderedDistricts.length === 0 ? (
        <div className="px-4 py-7 text-center text-xs text-stone-500">
          Build clusters of 2+ structures to form named city districts.
        </div>
      ) : (
        <div className="p-2">
          {orderedDistricts.map((district) => {
            const badge = STATUS_BADGE[district.status];
            const isEditing = editingId === district.id;

            return (
              <div
                key={district.id}
                className="mb-1.5 rounded border border-stone-700/55 bg-stone-900/50 px-3 py-2 last:mb-0"
              >
                <div className="flex items-center justify-between gap-2">
                  {isEditing ? (
                    <form
                      className="flex flex-1 items-center gap-1"
                      onSubmit={(e) => {
                        e.preventDefault();
                        onCommitEdit?.(district.id);
                      }}
                    >
                      <input
                        type="text"
                        value={draftName ?? ''}
                        maxLength={32}
                        autoFocus
                        onChange={(e) => onDraftChange?.(e.target.value)}
                        onKeyDown={(e) => {
                          handleRenameInputKeyDown(e, onCancelEdit);
                        }}
                        className="w-full rounded border border-amber-400/50 bg-stone-950 px-1.5 py-0.5 text-xs text-stone-100 outline-none"
                        aria-label="Rename district"
                      />
                      <button
                        type="submit"
                        title="Save name"
                        className="rounded p-1 text-emerald-300 hover:bg-emerald-950/60"
                      >
                        <Check size={13} />
                      </button>
                      <button
                        type="button"
                        title="Cancel"
                        onClick={() => onCancelEdit?.()}
                        className="rounded p-1 text-stone-400 hover:bg-stone-800"
                      >
                        <X size={13} />
                      </button>
                    </form>
                  ) : (
                    <div className="flex min-w-0 flex-1 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onFocus?.(district.id)}
                        title="Focus camera on district"
                        className="truncate text-left text-xs font-bold text-stone-100 transition hover:text-amber-300"
                      >
                        {district.name}
                      </button>
                      <button
                        type="button"
                        title="Rename district"
                        onClick={() => onStartEdit?.(district)}
                        className="rounded p-0.5 text-stone-500 transition hover:bg-stone-800 hover:text-amber-200"
                      >
                        <Pencil size={11} />
                      </button>
                    </div>
                  )}

                  <span className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider ${badge.className}`}>
                    {badge.label}
                  </span>
                </div>

                <div className="mt-1.5 flex items-center justify-between text-[10px] tabular-nums text-stone-400">
                  <span>
                    {district.buildingCount} {district.buildingCount === 1 ? 'building' : 'buildings'} · Prosperity {district.prosperity}%
                  </span>
                  <span className="uppercase tracking-wider text-stone-500">
                    {district.archetype}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10px]">
                  {district.status === 'thriving' ? (
                    <span className="font-semibold text-emerald-300">
                      ✦ Active: {getDistrictArchetypeEffectLabel(district.archetype)}
                    </span>
                  ) : district.status === 'damaged' || district.status === 'under_attack' ? (
                    <span className="text-amber-300/85">
                      Bonus paused ({getDistrictArchetypeEffectLabel(district.archetype)})
                    </span>
                  ) : (
                    <span className="text-stone-500">
                      Thriving unlocks {getDistrictArchetypeEffectLabel(district.archetype)}
                    </span>
                  )}
                  {district.avgHpRatio < DISTRICT_TACTICAL_MIN_HP_RATIO ? (
                    <span className="shrink-0 text-rose-300/90">
                      🛡 Cover broken (&lt;75% HP)
                    </span>
                  ) : district.status === 'under_attack' ? (
                    <span className="shrink-0 font-semibold text-sky-300">
                      🛡 Defending: {getDistrictTacticalLabel(district.archetype)}
                    </span>
                  ) : (
                    <span className="shrink-0 text-stone-400">
                      🛡 {getDistrictTacticalLabel(district.archetype)}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export const DistrictPanel: React.FC<DistrictPanelProps> = React.memo(({ gameInstance }) => {
  const [snapshot, setSnapshot] = useState<DistrictSnapshot>(EMPTY_SNAPSHOT);
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [editingSettlementId, setEditingSettlementId] = useState<string | null>(null);
  const [settlementDraftName, setSettlementDraftName] = useState('');

  const openRef = useRef(open);
  const editingRef = useRef(false);
  const latestSnapshotRef = useRef<DistrictSnapshot>(EMPTY_SNAPSHOT);
  const committedSnapshotRef = useRef<DistrictSnapshot>(EMPTY_SNAPSHOT);
  const draftNameRef = useRef(draftName);
  const settlementDraftNameRef = useRef(settlementDraftName);
  const labelsVisibleRef = useRef(snapshot.labelsVisible);

  useEffect(() => {
    draftNameRef.current = draftName;
    settlementDraftNameRef.current = settlementDraftName;
    labelsVisibleRef.current = snapshot.labelsVisible;
  }, [draftName, settlementDraftName, snapshot.labelsVisible]);

  useEffect(() => {
    openRef.current = open;
    editingRef.current = open && (editingId !== null || editingSettlementId !== null);
    if (open) {
      if (latestSnapshotRef.current !== committedSnapshotRef.current) {
        committedSnapshotRef.current = latestSnapshotRef.current;
        setSnapshot(latestSnapshotRef.current);
      }
    } else if (editingId !== null || editingSettlementId !== null) {
      setEditingId(null);
      setDraftName('');
      setEditingSettlementId(null);
      setSettlementDraftName('');
    }
  }, [open, editingId, editingSettlementId]);

  useEffect(() => {
    const handleSnapshot = (next: DistrictSnapshot) => {
      const safeNext = next ?? EMPTY_SNAPSHOT;
      latestSnapshotRef.current = safeNext;
      if (!openRef.current && !hasDistrictChipChanged(committedSnapshotRef.current, safeNext)) {
        return;
      }
      committedSnapshotRef.current = safeNext;
      setSnapshot(safeNext);
    };
    gameInstance.events.on(DISTRICT_EVENTS.SNAPSHOT, handleSnapshot);
    gameInstance.events.emit(DISTRICT_EVENTS.REQUEST_SNAPSHOT);

    const handleKeyDown = (event: KeyboardEvent) => {
      const action = resolveHudDrawerKeyAction(event, 'n', openRef.current, editingRef.current);
      if (action === 'toggle') {
        setOpen((prev) => !prev);
      } else if (action === 'close') {
        event.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      gameInstance.events.off(DISTRICT_EVENTS.SNAPSHOT, handleSnapshot);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [gameInstance]);

  const alertBadge = useMemo(
    () => resolveRealmAlertBadge(snapshot.districts, snapshot.realm, snapshot.convoySecurity),
    [snapshot.districts, snapshot.realm, snapshot.convoySecurity],
  );
  const satelliteCount = snapshot.realm?.satelliteCount ?? 0;

  const handleStartEdit = useCallback((district: EmergentDistrict) => {
    setEditingSettlementId(null);
    setSettlementDraftName('');
    setEditingId(district.id);
    setDraftName(district.name);
  }, []);

  const handleCommitEdit = useCallback((id: string) => {
    gameInstance.events.emit(DISTRICT_EVENTS.RENAME, { id, name: draftNameRef.current });
    setEditingId(null);
    setDraftName('');
  }, [gameInstance]);

  const handleCancelEdit = useCallback(() => {
    setEditingId(null);
    setDraftName('');
  }, []);

  const handleStartEditSettlement = useCallback((settlement: RealmSettlement) => {
    setEditingId(null);
    setDraftName('');
    setEditingSettlementId(settlement.id);
    setSettlementDraftName(settlement.name);
  }, []);

  const handleCommitEditSettlement = useCallback((id: string) => {
    gameInstance.events.emit(DISTRICT_EVENTS.RENAME_SETTLEMENT, {
      id,
      name: settlementDraftNameRef.current,
    });
    setEditingSettlementId(null);
    setSettlementDraftName('');
  }, [gameInstance]);

  const handleCancelEditSettlement = useCallback(() => {
    setEditingSettlementId(null);
    setSettlementDraftName('');
  }, []);

  const handleFocus = useCallback((id: string) => {
    gameInstance.events.emit(DISTRICT_EVENTS.FOCUS_DISTRICT, id);
  }, [gameInstance]);

  const handleFocusSettlement = useCallback((id: string) => {
    gameInstance.events.emit(DISTRICT_EVENTS.FOCUS_SETTLEMENT, id);
  }, [gameInstance]);

  const handleFocusRoute = useCallback((id: string) => {
    gameInstance.events.emit(DISTRICT_EVENTS.FOCUS_ROUTE, id);
  }, [gameInstance]);

  const handleFocusAmbush = useCallback((x: number, y: number) => {
    gameInstance.events.emit(DISTRICT_EVENTS.FOCUS_AMBUSH, { x, y });
  }, [gameInstance]);

  const handleToggleLabels = useCallback(() => {
    gameInstance.events.emit(DISTRICT_EVENTS.TOGGLE_LABELS, !labelsVisibleRef.current);
  }, [gameInstance]);

  return (
    // The chip sits left of the Workforce chip. Below 1428px the centred
    // command bar and the selected-building card reach under it, so the chip
    // lifts above the card instead of covering the Demolish action.
    <div className="pointer-events-none fixed bottom-6 right-[236px] z-[80] flex flex-col-reverse items-end gap-2 font-sans text-stone-100 max-[1427px]:bottom-40">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="pointer-events-auto flex min-w-[168px] items-center gap-2.5 rounded-md border border-stone-500/40 bg-stone-950/90 px-3 py-2 text-left shadow-xl backdrop-blur-md transition hover:border-amber-400/50 hover:bg-stone-900/95"
      >
        <div className="flex h-8 w-8 items-center justify-center rounded bg-amber-950/70 text-amber-300 ring-1 ring-amber-500/25">
          <MapPin size={16} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.18em] text-stone-400">
            <span>Realm</span>
            <span className="rounded border border-stone-700/80 bg-stone-900/90 px-1 py-0.2 text-[9px] font-mono text-stone-300">[N]</span>
          </div>
          <div className="mt-0.5 flex items-baseline gap-2">
            <span className="text-sm font-bold tabular-nums text-stone-100">
              {snapshot.districts.length} {snapshot.districts.length === 1 ? 'quarter' : 'quarters'}
              {satelliteCount > 0 ? ` · ${satelliteCount} sat` : ''}
            </span>
          </div>
        </div>
        {alertBadge.kind !== 'none' && (
          <span
            title={alertBadge.title}
            className={
              alertBadge.kind === 'raid'
                ? 'rounded bg-red-500/20 px-1.5 py-0.5 text-[10px] font-bold text-red-300 ring-1 ring-red-400/35'
                : 'rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-200 ring-1 ring-amber-400/40'
            }
          >
            {alertBadge.label}
          </span>
        )}
      </button>

      {open && (
        <section className="pointer-events-auto w-[330px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-md border border-stone-500/40 bg-[#171512]/95 shadow-2xl backdrop-blur-xl">
          <header className="flex items-center gap-2.5 border-b border-stone-700/70 bg-stone-950/70 px-3.5 py-2.5">
            <MapPin size={16} className="text-amber-300" />
            <div className="min-w-0 flex-1">
              <h2 className="text-xs font-bold uppercase tracking-[0.14em] text-stone-100">Realm & Districts</h2>
              <p className="mt-0.5 text-[10px] text-stone-400">Settlements & quarters — click to pan or rename.</p>
            </div>
            <button
              type="button"
              title={snapshot.labelsVisible ? 'Hide map labels' : 'Show map labels'}
              onClick={handleToggleLabels}
              className="rounded p-1.5 text-stone-400 transition hover:bg-stone-800 hover:text-amber-200"
            >
              {snapshot.labelsVisible ? <Eye size={15} /> : <EyeOff size={15} />}
            </button>
            <button
              type="button"
              title="Close"
              onClick={() => setOpen(false)}
              className="rounded p-1.5 text-stone-400 transition hover:bg-stone-800 hover:text-stone-100"
            >
              <X size={15} />
            </button>
          </header>

          <DistrictListContent
            districts={snapshot.districts}
            bonuses={snapshot.bonuses}
            realm={snapshot.realm}
            realmBonuses={snapshot.realmBonuses}
            convoySecurity={snapshot.convoySecurity}
            editingId={editingId}
            draftName={draftName}
            onStartEdit={handleStartEdit}
            onDraftChange={setDraftName}
            onCommitEdit={handleCommitEdit}
            onCancelEdit={handleCancelEdit}
            editingSettlementId={editingSettlementId}
            settlementDraftName={settlementDraftName}
            onStartEditSettlement={handleStartEditSettlement}
            onSettlementDraftChange={setSettlementDraftName}
            onCommitEditSettlement={handleCommitEditSettlement}
            onCancelEditSettlement={handleCancelEditSettlement}
            onFocus={handleFocus}
            onFocusSettlement={handleFocusSettlement}
            onFocusRoute={handleFocusRoute}
            onFocusAmbush={handleFocusAmbush}
          />
        </section>
      )}
    </div>
  );
});

DistrictPanel.displayName = 'DistrictPanel';
