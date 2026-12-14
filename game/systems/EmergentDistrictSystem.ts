import Phaser from 'phaser';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import type { BuildingDef } from '../../types';
import { toIsoElev } from '../utils/iso';
import {
  detectEmergentDistricts,
  EMPTY_DISTRICT_BONUS_SUMMARY,
  evaluateDistrictBonuses,
  evaluateDistrictCombatModifiers,
  findDistrictAt,
  getDistrictArchetypeEffectLabel,
  type DistrictBonusSummary,
  type DistrictBuildingInput,
  type DistrictCombatModifiers,
  type DistrictEnemyInput,
  type EmergentDistrict,
} from '../runtime/EmergentDistrictModel';
import {
  detectRealmOverview,
  EMPTY_REALM_SATELLITE_BONUSES,
  evaluateRealmSatelliteBonuses,
  type RealmOverview,
  type RealmSatelliteBonuses,
  type RealmSettlement,
  type RealmUnitInput,
  type SettlementRole,
  type SettlementStatus,
} from '../runtime/RealmSettlementModel';
import {
  needsOverlayPulse,
  OVERLAY_PULSE_INTERVAL_MS,
  resolveDistrictRingStyle,
  resolveOverlayZoomOpacity,
  resolveRegionalRouteStyle,
  resolveSettlementControlRingStyle,
  sampleDashedIsoPolyline,
  TERRITORY_OVERLAY_DEPTH,
} from '../runtime/DistrictOverlayModel';
import {
  resolveRouteFocusTarget,
  type RealmConvoyAmbushAlert,
  type RealmConvoySecuritySnapshot,
} from '../runtime/RealmPanelSummaryModel';
import { MAP_PRESETS } from '../../constants';
import { MapPreset } from '../../types';

export const DISTRICT_EVENTS = {
  SNAPSHOT: 'districts:snapshot',
  REQUEST_SNAPSHOT: 'districts:request-snapshot',
  RENAME: 'districts:rename',
  RENAME_SETTLEMENT: 'districts:rename-settlement',
  FOCUS_DISTRICT: 'districts:focus',
  FOCUS_SETTLEMENT: 'districts:focus-settlement',
  FOCUS_ROUTE: 'districts:focus-route',
  FOCUS_AMBUSH: 'districts:focus-ambush',
  TOGGLE_LABELS: 'districts:toggle-labels',
} as const;

export interface DistrictSnapshot {
  readonly districts: readonly EmergentDistrict[];
  readonly bonuses?: DistrictBonusSummary;
  readonly realm?: RealmOverview;
  readonly realmBonuses?: RealmSatelliteBonuses;
  readonly convoySecurity?: RealmConvoySecuritySnapshot;
  readonly labelsVisible: boolean;
}

const EMPTY_REALM: RealmOverview = {
  settlements: [],
  regionalRoutes: [],
  satelliteCount: 0,
  connectedSatellites: 0,
  raidedRoutes: 0,
};

const DISTRICT_UPDATE_INTERVAL_MS = 1000;
const FORMATION_NOTIFY_GRACE_MS = 5000;
const MAX_WORLD_LABELS = 16;
const MAX_SETTLEMENT_LABELS = 10;
const SETTLEMENT_ALERT_COOLDOWN_MS = 20_000;

const STATUS_LABEL_COLOR: Record<EmergentDistrict['status'], string> = {
  thriving: '#fde68a',
  stable: '#e7e5e4',
  damaged: '#fdba74',
  under_attack: '#fca5a5',
};

const SETTLEMENT_STATUS_COLOR: Record<SettlementStatus, string> = {
  connected: '#fcd34d',
  isolated: '#cbd5e1',
  raided: '#fdba74',
  under_attack: '#fca5a5',
};

const SETTLEMENT_ROLE_GLYPH: Record<SettlementRole, string> = {
  capital: '♛',
  fort: '♜',
  port: '⚓',
  mining_settlement: '⛏',
  farming_settlement: '🌾',
  satellite_village: '⚑',
};

export function formatSettlementWorldLabel(settlement: Pick<RealmSettlement, 'name' | 'role' | 'status'>): string {
  const glyph = SETTLEMENT_ROLE_GLYPH[settlement.role] ?? '⚑';
  const statusTag =
    settlement.status === 'under_attack'
      ? ' ⚔'
      : settlement.status === 'raided'
        ? ' ⚠'
        : settlement.status === 'isolated'
          ? ' ◌'
          : '';
  return `${glyph} ${settlement.name}${statusTag}`;
}

/**
 * Runtime manager for EPIC #116 Phase 6 — Emergent Districts.
 *
 * Recomputes functional settlement clusters on a 1s cadence (zero per-frame
 * clustering, zero Arcade bodies, zero pathfinding calls), renders pooled
 * zoom-faded world-space banners above district centroids, announces newly
 * formed districts, and answers `getDistrictNameAt(x, y)` for combat alerts.
 */
export class EmergentDistrictSystem {
  private readonly context: GameContext<MainScene>;
  private districts: EmergentDistrict[] = [];
  private districtBonuses: DistrictBonusSummary = EMPTY_DISTRICT_BONUS_SUMMARY;
  private realm: RealmOverview = EMPTY_REALM;
  private realmBonuses: RealmSatelliteBonuses = EMPTY_REALM_SATELLITE_BONUSES;
  private readonly customNames = new Map<string, string>();
  private readonly customSettlementNames = new Map<string, string>();
  private readonly announcedIds = new Set<string>();
  private readonly announcedSettlementIds = new Set<string>();
  private readonly previousDistrictStatus = new Map<string, EmergentDistrict['status']>();
  private readonly districtAlertCooldownUntil = new Map<string, number>();
  private readonly previousSettlementStatus = new Map<string, SettlementStatus>();
  private readonly settlementAlertCooldownUntil = new Map<string, number>();
  private labelPool: Phaser.GameObjects.Text[] = [];
  private settlementLabelPool: Phaser.GameObjects.Text[] = [];
  private territoryOverlay: Phaser.GameObjects.Graphics | null = null;
  private overlayPulsePhase = 0;
  private overlayPulseAccumulator = 0;
  private lastOverlayOpacity = -1;
  private overlayDirty = true;
  private labelsVisible = true;
  private updateAccumulator = DISTRICT_UPDATE_INTERVAL_MS;
  private initializedBaseline = false;
  private destroyed = false;

  private readonly onUpdate: (time: number, delta: number) => void;
  private readonly onShutdown: () => void;
  private readonly onRequestSnapshot: () => void;
  private readonly onRename: (payload: { id?: string; name?: string }) => void;
  private readonly onRenameSettlement: (payload: { id?: string; name?: string }) => void;
  private readonly onFocusDistrict: (districtId: string) => void;
  private readonly onFocusSettlement: (settlementId: string) => void;
  private convoySecurity?: RealmConvoySecuritySnapshot;
  private readonly onFocusRoute: (routeId: string) => void;
  private readonly onFocusAmbush: (payload: { x?: number; y?: number }) => void;
  private readonly onToggleLabels: (visible?: boolean) => void;

  constructor(ctx: GameContext<MainScene> | MainScene) {
    this.context = normalizeGameContext(ctx);

    this.onUpdate = (_time: number, delta: number) => this.update(delta);
    this.onShutdown = () => this.destroy();
    this.onRequestSnapshot = () => this.emitSnapshot();
    this.onRename = (payload) => {
      if (payload?.id) {
        this.renameDistrict(payload.id, payload.name ?? '');
      }
    };
    this.onRenameSettlement = (payload) => {
      if (payload?.id) {
        this.renameSettlement(payload.id, payload.name ?? '');
      }
    };
    this.onFocusDistrict = (districtId) => {
      if (districtId) {
        this.focusDistrict(districtId);
      }
    };
    this.onFocusSettlement = (settlementId) => {
      if (settlementId) {
        this.focusSettlement(settlementId);
      }
    };
    this.onFocusRoute = (routeId) => {
      if (routeId) {
        this.focusRoute(routeId);
      }
    };
    this.onFocusAmbush = (payload) => {
      if (payload && Number.isFinite(payload.x) && Number.isFinite(payload.y)) {
        this.focusAmbush(payload.x as number, payload.y as number);
      }
    };
    this.onToggleLabels = (visible) => {
      this.setLabelsVisible(typeof visible === 'boolean' ? visible : !this.labelsVisible);
    };

    const sceneEvents = this.context.scene?.events;
    sceneEvents?.on?.(Phaser.Scenes.Events.UPDATE, this.onUpdate);
    sceneEvents?.once?.(Phaser.Scenes.Events.SHUTDOWN, this.onShutdown);

    const gameEvents = this.context.scene?.game?.events;
    gameEvents?.on?.(DISTRICT_EVENTS.REQUEST_SNAPSHOT, this.onRequestSnapshot);
    gameEvents?.on?.(DISTRICT_EVENTS.RENAME, this.onRename);
    gameEvents?.on?.(DISTRICT_EVENTS.RENAME_SETTLEMENT, this.onRenameSettlement);
    gameEvents?.on?.(DISTRICT_EVENTS.FOCUS_DISTRICT, this.onFocusDistrict);
    gameEvents?.on?.(DISTRICT_EVENTS.FOCUS_SETTLEMENT, this.onFocusSettlement);
    gameEvents?.on?.(DISTRICT_EVENTS.FOCUS_ROUTE, this.onFocusRoute);
    gameEvents?.on?.(DISTRICT_EVENTS.FOCUS_AMBUSH, this.onFocusAmbush);
    gameEvents?.on?.(DISTRICT_EVENTS.TOGGLE_LABELS, this.onToggleLabels);
  }

  public update(delta: number): void {
    if (this.destroyed) return;
    const safeDelta = Math.max(0, delta);
    this.updateAccumulator += safeDelta;
    if (this.updateAccumulator < DISTRICT_UPDATE_INTERVAL_MS) {
      this.updateLabelZoomFade();
      this.tickTerritoryOverlay(safeDelta);
      return;
    }
    this.updateAccumulator = 0;
    this.recompute();
  }

  public recompute(): readonly EmergentDistrict[] {
    if (this.destroyed) return this.districts;
    this.updateAccumulator = 0;

    const buildingInputs = this.collectPlayerBuildings();
    const enemyInputs = this.collectEnemyUnits();

    const next = detectEmergentDistricts(buildingInputs, enemyInputs, {
      previousDistricts: this.districts,
      customNames: this.customNames,
    });

    const gameTime = this.context.state?.getSnapshot?.().gameTime ?? 0;
    const wasInitialized = this.initializedBaseline;
    if (!wasInitialized) {
      for (let i = 0; i < next.length; i++) {
        this.announcedIds.add(next[i].id);
      }
      this.initializedBaseline = true;
    } else if (gameTime >= FORMATION_NOTIFY_GRACE_MS) {
      for (let i = 0; i < next.length; i++) {
        const d = next[i];
        if (!this.announcedIds.has(d.id)) {
          this.announcedIds.add(d.id);
          this.context.systems?.getFeedbackSystem?.()?.addNotification?.(
            `New district formed: ${d.name}`,
            'info',
            4500,
            undefined,
            undefined,
            d.centroid,
          );
        }
      }
    }

    this.districts = next;
    this.districtBonuses = evaluateDistrictBonuses(next);
    this.processDistrictAlerts(wasInitialized, gameTime);
    const terrain = this.context.systems?.getTerrainSystem?.();
    const mapPreset = this.context.state?.getSnapshot?.().mapPreset ?? MapPreset.STANDARD;
    const waterLevel = MAP_PRESETS[mapPreset]?.waterLevel ?? 0.3;
    const disruptedRouteIds = this.context.systems?.getLogisticsCartSystem?.()?.getDisruptedRouteIds?.();
    this.realm = detectRealmOverview(buildingInputs, this.collectRealmUnits(), {
      owner: 0,
      isWaterAt: terrain?.getHeightAt
        ? (x, y) => terrain.getHeightAt(x, y) < waterLevel
        : undefined,
      disruptedRouteIds,
      previousSettlements: this.realm.settlements,
      customSettlementNames: this.customSettlementNames,
    });
    this.realmBonuses = evaluateRealmSatelliteBonuses(this.realm);
    this.convoySecurity = this.collectConvoySecurity();
    this.processSettlementAlerts(wasInitialized, gameTime);
    this.syncWorldLabels();
    this.overlayDirty = true;
    this.syncTerritoryOverlay();
    this.emitSnapshot();
    return this.districts;
  }

  public getDistricts(): readonly EmergentDistrict[] {
    return this.districts;
  }

  public getDistrictBonuses(): DistrictBonusSummary {
    return this.districtBonuses;
  }

  public getRealmOverview(): RealmOverview {
    return this.realm;
  }

  public getRealmBonuses(): RealmSatelliteBonuses {
    return this.realmBonuses;
  }

  public getDistrictAt(x: number, y: number): EmergentDistrict | null {
    return findDistrictAt(this.districts, x, y);
  }

  public getDistrictNameAt(x: number, y: number): string | null {
    return this.getDistrictAt(x, y)?.name ?? null;
  }

  public getCombatModifiersAt(x: number, y: number, owner: number): DistrictCombatModifiers {
    return evaluateDistrictCombatModifiers(this.districts, x, y, owner);
  }

  public renameDistrict(id: string, rawName: string): boolean {
    const trimmed = rawName.trim().slice(0, 32);
    const exists = this.districts.some((d) => d.id === id);
    if (!exists) return false;

    if (trimmed.length === 0) {
      this.customNames.delete(id);
    } else {
      this.customNames.set(id, trimmed);
    }

    this.districts = this.districts.map((d) => {
      if (d.id !== id) return d;
      const custom = this.customNames.get(id);
      return {
        ...d,
        name: custom ?? d.defaultName,
        isCustomNamed: Boolean(custom),
      };
    });

    this.syncWorldLabels();
    this.emitSnapshot();
    return true;
  }

  public renameSettlement(id: string, rawName: string): boolean {
    const trimmed = rawName.trim().slice(0, 32);
    const exists = this.realm.settlements.some((s) => s.id === id);
    if (!exists) return false;

    if (trimmed.length === 0) {
      this.customSettlementNames.delete(id);
    } else {
      this.customSettlementNames.set(id, trimmed);
    }

    const updatedNameById = new Map<string, string>();
    const updatedSettlements = this.realm.settlements.map((s) => {
      if (s.id !== id) {
        updatedNameById.set(s.id, s.name);
        return s;
      }
      const custom = this.customSettlementNames.get(id);
      const nextName = custom ?? s.defaultName ?? s.name;
      updatedNameById.set(s.id, nextName);
      return {
        ...s,
        name: nextName,
        isCustomNamed: Boolean(custom),
      };
    });

    const updatedRoutes = this.realm.regionalRoutes.map((route) => ({
      ...route,
      fromName: updatedNameById.get(route.fromSettlementId) ?? route.fromName,
      toName: updatedNameById.get(route.toSettlementId) ?? route.toName,
    }));

    this.realm = {
      ...this.realm,
      settlements: updatedSettlements,
      regionalRoutes: updatedRoutes,
    };

    this.syncWorldLabels();
    this.emitSnapshot();
    return true;
  }

  public focusDistrict(id: string): boolean {
    const district = this.districts.find((d) => d.id === id);
    const cam = this.context.scene?.cameras?.main;
    if (!district || !cam?.centerOn) return false;

    const h = this.context.systems?.getTerrainSystem?.()?.getHeightAt?.(district.centroid.x, district.centroid.y) ?? 0;
    const iso = toIsoElev(district.centroid.x, district.centroid.y, h);
    cam.centerOn(iso.x, iso.y);
    return true;
  }

  public focusSettlement(id: string): boolean {
    const settlement = this.realm.settlements.find((s) => s.id === id);
    const cam = this.context.scene?.cameras?.main;
    if (!settlement || !cam?.centerOn) return false;

    const h = this.context.systems?.getTerrainSystem?.()?.getHeightAt?.(settlement.centroid.x, settlement.centroid.y) ?? 0;
    const iso = toIsoElev(settlement.centroid.x, settlement.centroid.y, h);
    cam.centerOn(iso.x, iso.y);
    return true;
  }

  public focusRoute(id: string): boolean {
    const route = this.realm.regionalRoutes.find((r) => r.id === id);
    const cam = this.context.scene?.cameras?.main;
    if (!route || !cam?.centerOn) return false;

    const target = resolveRouteFocusTarget(route, this.convoySecurity);
    const h = this.context.systems?.getTerrainSystem?.()?.getHeightAt?.(target.x, target.y) ?? 0;
    const iso = toIsoElev(target.x, target.y, h);
    cam.centerOn(iso.x, iso.y);
    return true;
  }

  public focusAmbush(x: number, y: number): boolean {
    const cam = this.context.scene?.cameras?.main;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !cam?.centerOn) return false;

    const h = this.context.systems?.getTerrainSystem?.()?.getHeightAt?.(x, y) ?? 0;
    const iso = toIsoElev(x, y, h);
    cam.centerOn(iso.x, iso.y);
    return true;
  }

  public setLabelsVisible(visible: boolean): void {
    this.labelsVisible = visible;
    this.syncWorldLabels();
    this.overlayDirty = true;
    this.syncTerritoryOverlay();
    this.emitSnapshot();
  }

  public areLabelsVisible(): boolean {
    return this.labelsVisible;
  }

  public getCustomNames(): Record<string, string> {
    const result: Record<string, string> = {};
    this.customNames.forEach((value, key) => {
      result[key] = value;
    });
    return result;
  }

  public restoreCustomNames(names: Record<string, string> | undefined): void {
    this.customNames.clear();
    if (names && typeof names === 'object') {
      for (const [id, name] of Object.entries(names)) {
        if (typeof name !== 'string') continue;
        const trimmed = name.trim().slice(0, 32);
        if (trimmed.length > 0) {
          this.customNames.set(id, trimmed);
        }
      }
    }
    // Always recompute so legacy saves clear prior-session districts/realm immediately.
    this.recompute();
  }

  public getCustomSettlementNames(): Record<string, string> {
    const result: Record<string, string> = {};
    this.customSettlementNames.forEach((value, key) => {
      result[key] = value;
    });
    return result;
  }

  public restoreCustomSettlementNames(names: Record<string, string> | undefined): void {
    this.customSettlementNames.clear();
    if (names && typeof names === 'object') {
      for (const [id, name] of Object.entries(names)) {
        if (typeof name !== 'string') continue;
        const trimmed = name.trim().slice(0, 32);
        if (trimmed.length > 0) {
          this.customSettlementNames.set(id, trimmed);
        }
      }
    }
    this.recompute();
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;

    const sceneEvents = this.context.scene?.events;
    sceneEvents?.off?.(Phaser.Scenes.Events.UPDATE, this.onUpdate);
    sceneEvents?.off?.(Phaser.Scenes.Events.SHUTDOWN, this.onShutdown);

    const gameEvents = this.context.scene?.game?.events;
    gameEvents?.off?.(DISTRICT_EVENTS.REQUEST_SNAPSHOT, this.onRequestSnapshot);
    gameEvents?.off?.(DISTRICT_EVENTS.RENAME, this.onRename);
    gameEvents?.off?.(DISTRICT_EVENTS.RENAME_SETTLEMENT, this.onRenameSettlement);
    gameEvents?.off?.(DISTRICT_EVENTS.FOCUS_DISTRICT, this.onFocusDistrict);
    gameEvents?.off?.(DISTRICT_EVENTS.FOCUS_SETTLEMENT, this.onFocusSettlement);
    gameEvents?.off?.(DISTRICT_EVENTS.FOCUS_ROUTE, this.onFocusRoute);
    gameEvents?.off?.(DISTRICT_EVENTS.FOCUS_AMBUSH, this.onFocusAmbush);
    gameEvents?.off?.(DISTRICT_EVENTS.TOGGLE_LABELS, this.onToggleLabels);

    for (let i = 0; i < this.labelPool.length; i++) {
      this.labelPool[i]?.destroy?.();
    }
    this.labelPool = [];

    for (let i = 0; i < this.settlementLabelPool.length; i++) {
      this.settlementLabelPool[i]?.destroy?.();
    }
    this.settlementLabelPool = [];

    this.territoryOverlay?.destroy?.();
    this.territoryOverlay = null;
  }

  private collectConvoySecurity(): RealmConvoySecuritySnapshot | undefined {
    const logistics = this.context.systems?.getLogisticsCartSystem?.();
    if (!logistics) return undefined;

    const carts = logistics.getActiveCartSnapshots?.() ?? [];
    let activeConvoys = 0;
    let escortedConvoys = 0;
    const escortedRouteIds: string[] = [];

    for (let i = 0; i < carts.length; i++) {
      const cart = carts[i];
      if (!cart || cart.owner !== 0) continue;
      activeConvoys++;
      if (cart.escorted) {
        escortedConvoys++;
        if (!escortedRouteIds.includes(cart.routeId)) {
          escortedRouteIds.push(cart.routeId);
        }
      }
    }

    const ambushSites = logistics.getActiveAmbushSites?.() ?? [];
    const activeAmbushes: RealmConvoyAmbushAlert[] = [];
    for (let i = 0; i < ambushSites.length; i++) {
      const site = ambushSites[i];
      if (!site || site.owner !== 0 || site.remainingMs <= 0) continue;
      activeAmbushes.push({
        routeId: site.routeId,
        x: site.x,
        y: site.y,
        isRegional: site.isRegional,
        remainingMs: site.remainingMs,
      });
    }

    if (activeConvoys === 0 && activeAmbushes.length === 0) {
      return undefined;
    }

    return {
      activeConvoys,
      escortedConvoys,
      escortedRouteIds,
      activeAmbushes,
    };
  }

  private emitSnapshot(): void {
    const snapshot: DistrictSnapshot = {
      districts: this.districts,
      bonuses: this.districtBonuses,
      realm: this.realm,
      realmBonuses: this.realmBonuses,
      convoySecurity: this.convoySecurity,
      labelsVisible: this.labelsVisible,
    };
    this.context.scene?.game?.events?.emit?.(DISTRICT_EVENTS.SNAPSHOT, snapshot);
  }

  private collectPlayerBuildings(): DistrictBuildingInput[] {
    const children = this.context.entities?.getBuildings?.()?.getChildren?.() ?? [];
    const list: DistrictBuildingInput[] = [];

    for (let i = 0; i < children.length; i++) {
      const b = children[i] as Phaser.GameObjects.Image;
      if (!b || b.active === false) continue;
      const owner = b.getData?.('owner') as number | undefined;
      if (owner !== 0) continue;
      const def = b.getData?.('def') as BuildingDef | undefined;
      if (!def?.type) continue;

      const maxHp = (b.getData?.('maxHp') as number | undefined) ?? def.maxHp ?? 100;
      const hp = (b.getData?.('hp') as number | undefined) ?? maxHp;
      const hasWorker = Boolean(b.getData?.('assignedWorker'));

      list.push({
        type: def.type,
        x: b.x,
        y: b.y,
        owner: 0,
        active: true,
        hp,
        maxHp,
        hasWorker,
      });
    }
    return list;
  }

  private collectEnemyUnits(): DistrictEnemyInput[] {
    const children = this.context.entities?.getUnits?.()?.getChildren?.() ?? [];
    const list: DistrictEnemyInput[] = [];

    for (let i = 0; i < children.length; i++) {
      const u = children[i] as Phaser.GameObjects.Image;
      if (!u || u.active === false) continue;
      const owner = u.getData?.('owner') as number | undefined;
      if (owner === undefined || owner === 0 || owner < 0) continue;
      const hp = (u.getData?.('hp') as number | undefined) ?? 1;
      if (hp <= 0) continue;

      list.push({ x: u.x, y: u.y, owner, active: true, hp });
    }
    return list;
  }

  private collectRealmUnits(): RealmUnitInput[] {
    const children = this.context.entities?.getUnits?.()?.getChildren?.() ?? [];
    const list: RealmUnitInput[] = [];

    for (let i = 0; i < children.length; i++) {
      const u = children[i] as Phaser.GameObjects.Image;
      if (!u || u.active === false) continue;
      const owner = u.getData?.('owner') as number | undefined;
      if (owner === undefined || owner < 0) continue;
      const hp = (u.getData?.('hp') as number | undefined) ?? 1;
      if (hp <= 0) continue;
      const unitType = u.getData?.('unitType') as string | undefined;
      if (unitType === 'Animal') continue;
      const isMilitary = unitType !== 'Villager';
      list.push({ x: u.x, y: u.y, owner, active: true, hp, isMilitary });
    }
    return list;
  }

  private processDistrictAlerts(wasInitialized: boolean, gameTime: number): void {
    const feedback = this.context.systems?.getFeedbackSystem?.();
    const activeIds = new Set<string>();

    for (let i = 0; i < this.districts.length; i++) {
      const district = this.districts[i];
      activeIds.add(district.id);

      const prevStatus = this.previousDistrictStatus.get(district.id);
      this.previousDistrictStatus.set(district.id, district.status);

      if (!wasInitialized || prevStatus === undefined) continue;
      if (gameTime < FORMATION_NOTIFY_GRACE_MS) continue;

      if (prevStatus !== 'thriving' && district.status === 'thriving') {
        const cooldownUntil = this.districtAlertCooldownUntil.get(district.id) ?? -Infinity;
        if (gameTime >= cooldownUntil) {
          this.districtAlertCooldownUntil.set(district.id, gameTime + SETTLEMENT_ALERT_COOLDOWN_MS);
          const effect = getDistrictArchetypeEffectLabel(district.archetype);
          feedback?.addNotification?.(`${district.name} is thriving — ${effect} active!`, 'info', 4500, undefined, undefined, district.centroid);
        }
      }
    }

    for (const id of Array.from(this.previousDistrictStatus.keys())) {
      if (!activeIds.has(id)) {
        this.previousDistrictStatus.delete(id);
      }
    }
  }

  private processSettlementAlerts(wasInitialized: boolean, gameTime: number): void {
    const feedback = this.context.systems?.getFeedbackSystem?.();
    const activeIds = new Set<string>();

    for (let i = 0; i < this.realm.settlements.length; i++) {
      const settlement = this.realm.settlements[i];
      if (settlement.role === 'capital') continue;
      activeIds.add(settlement.id);

      const prevStatus = this.previousSettlementStatus.get(settlement.id);
      this.previousSettlementStatus.set(settlement.id, settlement.status);

      if (!wasInitialized) {
        this.announcedSettlementIds.add(settlement.id);
        continue;
      }

      if (!this.announcedSettlementIds.has(settlement.id)) {
        this.announcedSettlementIds.add(settlement.id);
        if (gameTime >= FORMATION_NOTIFY_GRACE_MS) {
          feedback?.addNotification?.(`New settlement founded: ${settlement.name}`, 'info', 4500, undefined, undefined, settlement.centroid);
        }
        continue;
      }

      if (settlement.status !== prevStatus && (settlement.status === 'under_attack' || settlement.status === 'raided')) {
        const cooldownUntil = this.settlementAlertCooldownUntil.get(settlement.id) ?? 0;
        if (gameTime >= cooldownUntil) {
          this.settlementAlertCooldownUntil.set(settlement.id, gameTime + SETTLEMENT_ALERT_COOLDOWN_MS);
          const msg =
            settlement.status === 'under_attack'
              ? `${settlement.name} is under attack!`
              : `Supply route to ${settlement.name} raided!`;
          feedback?.addNotification?.(msg, 'warning', 4500, undefined, undefined, settlement.centroid);
        }
      }
    }

    for (const id of Array.from(this.previousSettlementStatus.keys())) {
      if (!activeIds.has(id)) {
        this.previousSettlementStatus.delete(id);
      }
    }
  }

  private computeZoomAlpha(): number {
    if (!this.labelsVisible) return 0;
    const zoom = this.context.scene?.cameras?.main?.zoom ?? 1;
    // Fade gently when zoomed very tight (<0.42 is strategic overview, >1.45 is close micro).
    if (zoom > 1.55) return 0.25;
    if (zoom > 1.2) return 0.55;
    return 0.88;
  }

  private computeSettlementZoomAlpha(): number {
    if (!this.labelsVisible) return 0;
    const zoom = this.context.scene?.cameras?.main?.zoom ?? 1;
    if (zoom > 1.55) return 0.25;
    if (zoom > 1.2) return 0.58;
    if (zoom <= 0.72) return 0.96;
    return 0.9;
  }

  private updateLabelZoomFade(): void {
    if (this.labelPool.length > 0) {
      const alpha = this.computeZoomAlpha();
      for (let i = 0; i < this.labelPool.length; i++) {
        const label = this.labelPool[i];
        if (label.visible) {
          label.setAlpha(alpha);
        }
      }
    }

    if (this.settlementLabelPool.length > 0) {
      const sAlpha = this.computeSettlementZoomAlpha();
      for (let i = 0; i < this.settlementLabelPool.length; i++) {
        const label = this.settlementLabelPool[i];
        if (label.visible) {
          label.setAlpha(sAlpha);
        }
      }
    }
  }

  private syncWorldLabels(): void {
    const add = this.context.scene?.add;
    if (!add?.text) return;

    const count = Math.min(this.districts.length, MAX_WORLD_LABELS);
    const alpha = this.computeZoomAlpha();
    const terrain = this.context.systems?.getTerrainSystem?.();
    const districtIsoPositions: Array<{ x: number; y: number }> = [];

    for (let i = 0; i < count; i++) {
      const d = this.districts[i];
      let label = this.labelPool[i];
      if (!label) {
        label = add.text(0, 0, '', {
          fontFamily: 'Georgia, serif',
          fontSize: '13px',
          fontStyle: 'bold',
          color: '#e7e5e4',
          backgroundColor: 'rgba(20, 17, 14, 0.72)',
          padding: { x: 7, y: 3 },
          stroke: '#0c0a09',
          strokeThickness: 3,
        });
        label.setOrigin?.(0.5, 0.5);
        this.context.scene?.worldLayer?.add?.(label);
        this.context.scene?.uiCamera?.ignore?.(label);
        this.labelPool.push(label);
      }

      const h = terrain?.getHeightAt?.(d.centroid.x, d.centroid.y) ?? 0;
      const iso = toIsoElev(d.centroid.x, d.centroid.y, h);
      const statusPrefix = d.status === 'under_attack' ? '⚔ ' : d.status === 'damaged' ? '⚠ ' : d.status === 'thriving' ? '✦ ' : '';
      const labelY = iso.y - 46;
      districtIsoPositions.push({ x: iso.x, y: labelY });

      label
        .setText(`${statusPrefix}${d.name}`)
        .setColor?.(STATUS_LABEL_COLOR[d.status])
        .setPosition(iso.x, labelY)
        .setDepth(iso.y + 4000)
        .setAlpha(alpha)
        .setVisible(this.labelsVisible);
    }

    for (let i = count; i < this.labelPool.length; i++) {
      this.labelPool[i]?.setVisible?.(false);
    }

    // Pooled diegetic world-space banners for satellite settlements (role !== 'capital')
    const satellites = this.realm.settlements.filter((s) => s.role !== 'capital');
    const satCount = Math.min(satellites.length, MAX_SETTLEMENT_LABELS);
    const satAlpha = this.computeSettlementZoomAlpha();

    for (let i = 0; i < satCount; i++) {
      const s = satellites[i];
      let banner = this.settlementLabelPool[i];
      if (!banner) {
        banner = add.text(0, 0, '', {
          fontFamily: 'Georgia, serif',
          fontSize: '14px',
          fontStyle: 'bold',
          color: '#fcd34d',
          backgroundColor: 'rgba(28, 22, 16, 0.84)',
          padding: { x: 9, y: 4 },
          stroke: '#0c0a09',
          strokeThickness: 3,
        });
        banner.setOrigin?.(0.5, 0.5);
        this.context.scene?.worldLayer?.add?.(banner);
        this.context.scene?.uiCamera?.ignore?.(banner);
        this.settlementLabelPool.push(banner);
      }

      const h = terrain?.getHeightAt?.(s.centroid.x, s.centroid.y) ?? 0;
      const iso = toIsoElev(s.centroid.x, s.centroid.y, h);
      let bannerY = iso.y - 52;
      for (let j = 0; j < districtIsoPositions.length; j++) {
        const dp = districtIsoPositions[j];
        if (Math.abs(dp.x - iso.x) < 64 && Math.abs(dp.y - bannerY) < 28) {
          bannerY = dp.y - 28;
        }
      }

      banner
        .setText(formatSettlementWorldLabel(s))
        .setColor?.(SETTLEMENT_STATUS_COLOR[s.status])
        .setPosition(iso.x, bannerY)
        .setDepth(iso.y + 4200)
        .setAlpha(satAlpha)
        .setVisible(this.labelsVisible);
    }

    for (let i = satCount; i < this.settlementLabelPool.length; i++) {
      this.settlementLabelPool[i]?.setVisible?.(false);
    }
  }

  private tickTerritoryOverlay(delta: number): void {
    const zoom = this.context.scene?.cameras?.main?.zoom ?? 1;
    const opacity = resolveOverlayZoomOpacity(zoom, this.labelsVisible);

    if (!this.labelsVisible || opacity <= 0) {
      if (this.territoryOverlay && this.lastOverlayOpacity !== 0) {
        this.territoryOverlay.clear?.();
        this.territoryOverlay.setVisible?.(false);
        this.lastOverlayOpacity = 0;
      }
      return;
    }

    const zoomChanged = Math.abs(opacity - this.lastOverlayOpacity) > 0.015;
    let pulseTicked = false;

    if (needsOverlayPulse(this.districts, this.realm)) {
      this.overlayPulseAccumulator += delta;
      if (this.overlayPulseAccumulator >= OVERLAY_PULSE_INTERVAL_MS) {
        this.overlayPulsePhase =
          (this.overlayPulsePhase + (this.overlayPulseAccumulator / 1000) * 4.2) % (Math.PI * 2);
        this.overlayPulseAccumulator = 0;
        pulseTicked = true;
      }
    } else {
      this.overlayPulseAccumulator = 0;
    }

    if (this.overlayDirty || zoomChanged || pulseTicked) {
      this.syncTerritoryOverlay();
    }
  }

  private syncTerritoryOverlay(): void {
    const add = this.context.scene?.add;
    if (!add?.graphics) return;

    const zoom = this.context.scene?.cameras?.main?.zoom ?? 1;
    const opacity = resolveOverlayZoomOpacity(zoom, this.labelsVisible);

    if (!this.labelsVisible || opacity <= 0) {
      if (this.territoryOverlay) {
        this.territoryOverlay.clear?.();
        this.territoryOverlay.setVisible?.(false);
      }
      this.lastOverlayOpacity = 0;
      this.overlayDirty = false;
      return;
    }

    if (!this.territoryOverlay) {
      const g = add.graphics();
      g.setDepth?.(TERRITORY_OVERLAY_DEPTH);
      this.context.scene?.worldLayer?.add?.(g);
      this.context.scene?.uiCamera?.ignore?.(g);
      this.territoryOverlay = g;
    }

    const g = this.territoryOverlay;
    g.clear?.();
    g.setVisible?.(true);
    this.lastOverlayOpacity = opacity;
    this.overlayDirty = false;

    const terrain = this.context.systems?.getTerrainSystem?.();

    // 1. Inter-settlement regional supply corridors (dashed lines)
    for (let i = 0; i < this.realm.regionalRoutes.length; i++) {
      const route = this.realm.regionalRoutes[i];
      const hFrom = terrain?.getHeightAt?.(route.fromX, route.fromY) ?? 0;
      const hTo = terrain?.getHeightAt?.(route.toX, route.toY) ?? 0;
      const fromIso = toIsoElev(route.fromX, route.fromY, hFrom);
      const toIso = toIsoElev(route.toX, route.toY, hTo);
      const style = resolveRegionalRouteStyle(route, this.overlayPulsePhase);
      const segments = sampleDashedIsoPolyline(
        fromIso.x,
        fromIso.y,
        toIso.x,
        toIso.y,
        style.dashLength,
        style.gapLength,
        style.phaseOffset,
      );
      if (segments.length === 0) continue;

      g.lineStyle?.(style.lineWidth, style.strokeColor, style.strokeAlpha * opacity);
      for (let s = 0; s < segments.length; s++) {
        const seg = segments[s];
        g.lineBetween?.(seg.x1, seg.y1, seg.x2, seg.y2);
      }
    }

    // 2. Emergent district ground auras & territory ellipses
    const districtCount = Math.min(this.districts.length, MAX_WORLD_LABELS);
    for (let i = 0; i < districtCount; i++) {
      const d = this.districts[i];
      const h = terrain?.getHeightAt?.(d.centroid.x, d.centroid.y) ?? 0;
      const iso = toIsoElev(d.centroid.x, d.centroid.y, h);
      const style = resolveDistrictRingStyle(d, this.overlayPulsePhase);
      const width = style.isoRadiusX * 2;
      const height = style.isoRadiusY * 2;

      g.fillStyle?.(style.fillColor, style.fillAlpha * opacity);
      g.fillEllipse?.(iso.x, iso.y, width, height);

      g.lineStyle?.(style.lineWidth, style.strokeColor, style.strokeAlpha * opacity);
      g.strokeEllipse?.(iso.x, iso.y, width, height);

      if (style.accentInnerRing) {
        g.lineStyle?.(
          style.lineWidth * 0.7,
          style.strokeColor,
          style.strokeAlpha * 0.55 * opacity,
        );
        g.strokeEllipse?.(iso.x, iso.y, width * 0.86, height * 0.86);
      }
    }

    // 3. Satellite settlement strategic control rings
    const satellites = this.realm.settlements.filter((s) => s.role !== 'capital');
    const satCount = Math.min(satellites.length, MAX_SETTLEMENT_LABELS);
    for (let i = 0; i < satCount; i++) {
      const s = satellites[i];
      const h = terrain?.getHeightAt?.(s.centroid.x, s.centroid.y) ?? 0;
      const iso = toIsoElev(s.centroid.x, s.centroid.y, h);
      const style = resolveSettlementControlRingStyle(s, this.overlayPulsePhase);
      const width = style.isoRadiusX * 2;
      const height = style.isoRadiusY * 2;

      g.fillStyle?.(style.fillColor, style.fillAlpha * opacity);
      g.fillEllipse?.(iso.x, iso.y, width, height);

      g.lineStyle?.(style.lineWidth, style.strokeColor, style.strokeAlpha * opacity);
      g.strokeEllipse?.(iso.x, iso.y, width, height);
    }
  }
}
