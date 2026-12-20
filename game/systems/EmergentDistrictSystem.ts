import Phaser from 'phaser';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import type { BuildingDef } from '../../types';
import { isoElevDepth } from '../utils/iso';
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

export const DISTRICT_EVENTS = Object.freeze({
  SNAPSHOT: 'districts:snapshot',
  REQUEST_SNAPSHOT: 'districts:request-snapshot',
  RENAME: 'districts:rename',
  RENAME_SETTLEMENT: 'districts:rename-settlement',
  FOCUS_DISTRICT: 'districts:focus',
  FOCUS_SETTLEMENT: 'districts:focus-settlement',
  FOCUS_ROUTE: 'districts:focus-route',
  FOCUS_AMBUSH: 'districts:focus-ambush',
  TOGGLE_LABELS: 'districts:toggle-labels',
} as const);

export interface DistrictSnapshot {
  readonly districts: readonly EmergentDistrict[];
  readonly bonuses?: DistrictBonusSummary;
  readonly realm?: RealmOverview;
  readonly realmBonuses?: RealmSatelliteBonuses;
  readonly convoySecurity?: RealmConvoySecuritySnapshot;
  readonly labelsVisible: boolean;
}

const EMPTY_REALM: RealmOverview = Object.freeze({
  settlements: Object.freeze([]),
  regionalRoutes: Object.freeze([]),
  satelliteCount: 0,
  connectedSatellites: 0,
  raidedRoutes: 0,
});

const DISTRICT_UPDATE_INTERVAL_MS = 1000;
const FORMATION_NOTIFY_GRACE_MS = 5000;
const MAX_WORLD_LABELS = 16;
const MAX_SETTLEMENT_LABELS = 10;
const SETTLEMENT_ALERT_COOLDOWN_MS = 20_000;
const SCENE_UPDATE_EVENT = Phaser.Scenes?.Events?.UPDATE ?? 'update';
const SCENE_SHUTDOWN_EVENT = Phaser.Scenes?.Events?.SHUTDOWN ?? 'shutdown';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

function hashIntA(h: number, value: number): number {
  return Math.imul((h ^ (value | 0)) >>> 0, 16777619) >>> 0;
}

function hashIntB(h: number, value: number): number {
  return Math.imul((h ^ ((value | 0) + 0x9e3779b9)) >>> 0, 2246822519) >>> 0;
}

function hashStrA(h: number, text: string): number {
  for (let i = 0; i < text.length; i++) {
    h = Math.imul((h ^ text.charCodeAt(i)) >>> 0, 16777619) >>> 0;
  }
  return Math.imul((h ^ 0xff) >>> 0, 16777619) >>> 0;
}

function hashStrB(h: number, text: string): number {
  for (let i = 0; i < text.length; i++) {
    h = Math.imul((h ^ text.charCodeAt(i)) >>> 0, 2246822519) >>> 0;
  }
  return Math.imul((h ^ 0x5a) >>> 0, 2246822519) >>> 0;
}

const STATUS_LABEL_COLOR: Readonly<Record<EmergentDistrict['status'], string>> = Object.freeze({
  thriving: '#fde68a',
  stable: '#e7e5e4',
  damaged: '#fdba74',
  under_attack: '#fca5a5',
});

const SETTLEMENT_STATUS_COLOR: Readonly<Record<SettlementStatus, string>> = Object.freeze({
  connected: '#fcd34d',
  isolated: '#cbd5e1',
  raided: '#fdba74',
  under_attack: '#fca5a5',
});

const SETTLEMENT_ROLE_GLYPH: Readonly<Record<SettlementRole, string>> = Object.freeze({
  capital: '♛',
  fort: '♜',
  port: '⚓',
  mining_settlement: '⛏',
  farming_settlement: '🌾',
  satellite_village: '⚑',
});

function lookupOwnString<K extends string>(
  table: Readonly<Record<K, string>>,
  key: string,
  fallback: string,
): string {
  if (typeof key !== 'string' || !Object.prototype.hasOwnProperty.call(table, key)) {
    return fallback;
  }
  return table[key as K];
}

export function formatSettlementWorldLabel(settlement: Pick<RealmSettlement, 'name' | 'role' | 'status'>): string {
  const glyph = lookupOwnString(SETTLEMENT_ROLE_GLYPH, settlement.role, '⚑');
  const statusTag =
    settlement.status === 'under_attack'
      ? ' ⚔'
      : settlement.status === 'raided'
        ? ' ⚠'
        : settlement.status === 'isolated'
          ? ' ◌'
          : '';
  const safeName = typeof settlement.name === 'string' ? settlement.name : '';
  return `${glyph} ${safeName}${statusTag}`;
}

interface PooledLabelState {
  text: string;
  color: string;
  x: number;
  y: number;
  depth: number;
  alpha: number;
  visible: boolean;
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
  private labelStates: PooledLabelState[] = [];
  private settlementLabelPool: Phaser.GameObjects.Text[] = [];
  private settlementLabelStates: PooledLabelState[] = [];
  private lastDistrictLabelAlpha = -1;
  private lastSettlementLabelAlpha = -1;
  private territoryOverlay: Phaser.GameObjects.Graphics | null = null;
  private territoryOverlayVisible = false;
  private overlayPulsePhase = 0;
  private overlayPulseAccumulator = 0;
  private lastOverlayOpacity = -1;
  private overlayDirty = true;
  private overlayNeedsPulse = false;
  private readonly buildingInputPool: Mutable<DistrictBuildingInput>[] = [];
  private readonly buildingInputScratch: DistrictBuildingInput[] = [];
  private readonly enemyUnitPool: Mutable<DistrictEnemyInput>[] = [];
  private readonly enemyUnitScratch: DistrictEnemyInput[] = [];
  private readonly realmUnitPool: Mutable<RealmUnitInput>[] = [];
  private readonly realmUnitScratch: RealmUnitInput[] = [];
  private readonly activeIdScratch = new Set<string>();
  private readonly escortedRouteIdSet = new Set<string>();
  private readonly districtIsoXScratch: number[] = [];
  private readonly districtIsoYScratch: number[] = [];
  private cachedTerrainRef: unknown;
  private cachedWaterLevel = NaN;
  private cachedIsWaterAt: ((x: number, y: number) => boolean) | undefined;
  private hasVisualSignature = false;
  private lastVisualSigA = 0;
  private lastVisualSigB = 0;
  private hasSnapshotSignature = false;
  private lastSnapshotSigA = 0;
  private lastSnapshotSigB = 0;
  private readonly sigScratch = { a: 0, b: 0 };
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
    sceneEvents?.on?.(SCENE_UPDATE_EVENT, this.onUpdate);
    sceneEvents?.once?.(SCENE_SHUTDOWN_EVENT, this.onShutdown);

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
    const safeDelta = Number.isFinite(delta) ? Math.max(0, delta) : 0;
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
    this.collectUnits(this.enemyUnitScratch, this.realmUnitScratch);

    const next = detectEmergentDistricts(buildingInputs, this.enemyUnitScratch, {
      previousDistricts: this.districts,
      customNames: this.customNames,
    });

    const rawGameTime = this.context.state?.getSnapshot?.().gameTime;
    const gameTime = typeof rawGameTime === 'number' && Number.isFinite(rawGameTime) ? rawGameTime : 0;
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
    const presetConfig = Object.prototype.hasOwnProperty.call(MAP_PRESETS, mapPreset)
      ? MAP_PRESETS[mapPreset]
      : undefined;
    const rawWaterLevel = presetConfig?.waterLevel;
    const waterLevel = typeof rawWaterLevel === 'number' && Number.isFinite(rawWaterLevel) ? rawWaterLevel : 0.3;
    const disruptedRouteIds = this.context.systems?.getLogisticsCartSystem?.()?.getDisruptedRouteIds?.();
    this.realm = detectRealmOverview(buildingInputs, this.realmUnitScratch, {
      owner: 0,
      isWaterAt: this.getCachedIsWaterAt(terrain, waterLevel),
      disruptedRouteIds,
      previousSettlements: this.realm.settlements,
      customSettlementNames: this.customSettlementNames,
    });
    this.buildingInputScratch.length = 0;
    this.enemyUnitScratch.length = 0;
    this.realmUnitScratch.length = 0;
    this.realmBonuses = evaluateRealmSatelliteBonuses(this.realm);
    this.convoySecurity = this.collectConvoySecurity();
    this.processSettlementAlerts(wasInitialized, gameTime);
    this.overlayNeedsPulse = needsOverlayPulse(this.districts, this.realm);

    const visualSig = this.computeVisualSignature();
    const visualChanged =
      !this.hasVisualSignature ||
      visualSig.a !== this.lastVisualSigA ||
      visualSig.b !== this.lastVisualSigB;
    if (visualChanged) {
      this.hasVisualSignature = true;
      this.lastVisualSigA = visualSig.a;
      this.lastVisualSigB = visualSig.b;
      this.syncWorldLabels();
      this.overlayDirty = true;
      this.syncTerritoryOverlay();
    } else if (this.overlayDirty) {
      this.syncTerritoryOverlay();
    }

    const snapSig = this.computeSnapshotSignature(visualSig.a, visualSig.b);
    const snapshotChanged =
      !this.hasSnapshotSignature ||
      snapSig.a !== this.lastSnapshotSigA ||
      snapSig.b !== this.lastSnapshotSigB;
    if (snapshotChanged) {
      this.hasSnapshotSignature = true;
      this.lastSnapshotSigA = snapSig.a;
      this.lastSnapshotSigB = snapSig.b;
      this.emitSnapshot();
    }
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
    if (this.destroyed || typeof id !== 'string' || typeof rawName !== 'string') return false;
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
    this.recordCurrentSignatures();
    this.emitSnapshot();
    return true;
  }

  public renameSettlement(id: string, rawName: string): boolean {
    if (this.destroyed || typeof id !== 'string' || typeof rawName !== 'string') return false;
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
    this.recordCurrentSignatures();
    this.emitSnapshot();
    return true;
  }

  private focusWorldPoint(worldX: number, worldY: number): boolean {
    if (this.destroyed || !Number.isFinite(worldX) || !Number.isFinite(worldY)) return false;
    const scene = this.context.scene;
    const inputManager = scene?.inputManager as { focusCameraOn?: (x: number, y: number) => void } | undefined;
    const cam = scene?.cameras?.main;
    const hasGlide = typeof inputManager?.focusCameraOn === 'function';
    const hasCenter = typeof cam?.centerOn === 'function';
    if (!hasGlide && !hasCenter) return false;

    const h = this.sampleSafeTerrainHeight(this.context.systems?.getTerrainSystem?.(), worldX, worldY);
    const isoX = worldX - worldY;
    const isoY = isoElevDepth(worldX, worldY, h);
    if (hasGlide) {
      inputManager!.focusCameraOn!(isoX, isoY);
    } else {
      cam!.centerOn(isoX, isoY);
    }
    return true;
  }

  public focusDistrict(id: string): boolean {
    const district = this.districts.find((d) => d.id === id);
    if (!district) return false;
    return this.focusWorldPoint(district.centroid.x, district.centroid.y);
  }

  public focusSettlement(id: string): boolean {
    const settlement = this.realm.settlements.find((s) => s.id === id);
    if (!settlement) return false;
    return this.focusWorldPoint(settlement.centroid.x, settlement.centroid.y);
  }

  public focusRoute(id: string): boolean {
    const route = this.realm.regionalRoutes.find((r) => r.id === id);
    if (!route) return false;
    const target = resolveRouteFocusTarget(route, this.convoySecurity);
    return this.focusWorldPoint(target.x, target.y);
  }

  public focusAmbush(x: number, y: number): boolean {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    return this.focusWorldPoint(x, y);
  }

  public setLabelsVisible(visible: boolean): void {
    if (this.destroyed) return;
    this.labelsVisible = visible;
    this.syncWorldLabels();
    this.overlayDirty = true;
    this.syncTerritoryOverlay();
    this.recordCurrentSignatures();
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
    if (this.destroyed) return;
    this.customNames.clear();
    this.districtAlertCooldownUntil.clear();
    if (names && typeof names === 'object' && !Array.isArray(names)) {
      for (const [id, name] of Object.entries(names)) {
        if (!id || typeof name !== 'string') continue;
        const trimmed = name.trim().slice(0, 32);
        if (trimmed.length > 0) {
          this.customNames.set(id, trimmed);
        }
      }
    }
    // Always recompute & emit so loaded saves refresh labels, overlays, and HUD state immediately.
    this.hasVisualSignature = false;
    this.hasSnapshotSignature = false;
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
    if (this.destroyed) return;
    this.hasVisualSignature = false;
    this.hasSnapshotSignature = false;
    this.customSettlementNames.clear();
    this.settlementAlertCooldownUntil.clear();
    if (names && typeof names === 'object' && !Array.isArray(names)) {
      for (const [id, name] of Object.entries(names)) {
        if (!id || typeof name !== 'string') continue;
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
    sceneEvents?.off?.(SCENE_UPDATE_EVENT, this.onUpdate);
    sceneEvents?.off?.(SCENE_SHUTDOWN_EVENT, this.onShutdown);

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
    this.labelStates = [];

    for (let i = 0; i < this.settlementLabelPool.length; i++) {
      this.settlementLabelPool[i]?.destroy?.();
    }
    this.settlementLabelPool = [];
    this.settlementLabelStates = [];
    this.lastDistrictLabelAlpha = -1;
    this.lastSettlementLabelAlpha = -1;

    this.territoryOverlay?.destroy?.();
    this.territoryOverlay = null;
    this.territoryOverlayVisible = false;
    this.overlayNeedsPulse = false;

    this.announcedIds.clear();
    this.announcedSettlementIds.clear();
    this.previousDistrictStatus.clear();
    this.districtAlertCooldownUntil.clear();
    this.previousSettlementStatus.clear();
    this.settlementAlertCooldownUntil.clear();
    this.buildingInputPool.length = 0;
    this.buildingInputScratch.length = 0;
    this.enemyUnitPool.length = 0;
    this.enemyUnitScratch.length = 0;
    this.realmUnitPool.length = 0;
    this.realmUnitScratch.length = 0;
    this.activeIdScratch.clear();
    this.escortedRouteIdSet.clear();
    this.districtIsoXScratch.length = 0;
    this.districtIsoYScratch.length = 0;
    this.cachedTerrainRef = undefined;
    this.cachedWaterLevel = NaN;
    this.cachedIsWaterAt = undefined;
    this.hasVisualSignature = false;
    this.hasSnapshotSignature = false;
  }

  private collectConvoySecurity(): RealmConvoySecuritySnapshot | undefined {
    const logistics = this.context.systems?.getLogisticsCartSystem?.();
    if (!logistics) return undefined;

    const carts = logistics.getActiveCartSnapshots?.() ?? [];
    let activeConvoys = 0;
    let escortedConvoys = 0;
    const escortedRouteIds: string[] = [];
    const seenRouteIds = this.escortedRouteIdSet;
    seenRouteIds.clear();

    for (let i = 0; i < carts.length; i++) {
      const cart = carts[i];
      if (!cart || cart.owner !== 0) continue;
      activeConvoys++;
      if (cart.escorted) {
        escortedConvoys++;
        if (typeof cart.routeId === 'string' && cart.routeId.length > 0 && !seenRouteIds.has(cart.routeId)) {
          seenRouteIds.add(cart.routeId);
          escortedRouteIds.push(cart.routeId);
        }
      }
    }
    seenRouteIds.clear();

    const ambushSites = logistics.getActiveAmbushSites?.() ?? [];
    const activeAmbushes: RealmConvoyAmbushAlert[] = [];
    for (let i = 0; i < ambushSites.length; i++) {
      const site = ambushSites[i];
      if (
        !site
        || site.owner !== 0
        || typeof site.routeId !== 'string'
        || !Number.isFinite(site.remainingMs)
        || site.remainingMs <= 0
        || !Number.isFinite(site.x)
        || !Number.isFinite(site.y)
      ) continue;
      activeAmbushes.push({
        routeId: site.routeId,
        x: site.x,
        y: site.y,
        isRegional: Boolean(site.isRegional),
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
    if (this.destroyed) return;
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

  private sampleSafeTerrainHeight(
    terrain: { getHeightAt?: (x: number, y: number) => number } | undefined,
    x: number,
    y: number,
  ): number {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return 0;
    const rawH = terrain?.getHeightAt?.(x, y);
    return typeof rawH === 'number' && Number.isFinite(rawH) ? rawH : 0;
  }

  private getCachedIsWaterAt(
    terrain: { getHeightAt?: (x: number, y: number) => number } | undefined,
    waterLevel: number,
  ): ((x: number, y: number) => boolean) | undefined {
    const safeWaterLevel = Number.isFinite(waterLevel) ? waterLevel : 0;
    if (terrain === this.cachedTerrainRef && safeWaterLevel === this.cachedWaterLevel) {
      return this.cachedIsWaterAt;
    }
    this.cachedTerrainRef = terrain;
    this.cachedWaterLevel = safeWaterLevel;
    this.cachedIsWaterAt = typeof terrain?.getHeightAt === 'function'
      ? (x: number, y: number) => {
          if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
          const h = terrain.getHeightAt!(x, y);
          return Number.isFinite(h) && h < safeWaterLevel;
        }
      : undefined;
    return this.cachedIsWaterAt;
  }

  private computeVisualSignature(): { a: number; b: number } {
    let a = 2166136261;
    let b = 0x811c9dc5 ^ 0x9e3779b9;
    const vis = this.labelsVisible ? 1 : 0;
    a = hashIntA(a, vis);
    b = hashIntB(b, vis);

    const districts = this.districts;
    a = hashIntA(a, districts.length);
    b = hashIntB(b, districts.length);
    for (let i = 0; i < districts.length; i++) {
      const d = districts[i];
      a = hashStrA(a, d.id);
      b = hashStrB(b, d.id);
      a = hashStrA(a, d.name);
      b = hashStrB(b, d.name);
      a = hashStrA(a, d.archetype);
      b = hashStrB(b, d.archetype);
      a = hashStrA(a, d.status);
      b = hashStrB(b, d.status);
      a = hashIntA(a, Math.round(d.centroid.x));
      b = hashIntB(b, Math.round(d.centroid.x));
      a = hashIntA(a, Math.round(d.centroid.y));
      b = hashIntB(b, Math.round(d.centroid.y));
      a = hashIntA(a, Math.round(d.radius));
      b = hashIntB(b, Math.round(d.radius));
      a = hashIntA(a, d.buildingCount);
      b = hashIntB(b, d.buildingCount);
    }

    const settlements = this.realm.settlements;
    a = hashIntA(a, settlements.length);
    b = hashIntB(b, settlements.length);
    for (let i = 0; i < settlements.length; i++) {
      const s = settlements[i];
      a = hashStrA(a, s.id);
      b = hashStrB(b, s.id);
      a = hashStrA(a, s.name);
      b = hashStrB(b, s.name);
      a = hashStrA(a, s.role);
      b = hashStrB(b, s.role);
      a = hashStrA(a, s.status);
      b = hashStrB(b, s.status);
      a = hashIntA(a, Math.round(s.centroid.x));
      b = hashIntB(b, Math.round(s.centroid.x));
      a = hashIntA(a, Math.round(s.centroid.y));
      b = hashIntB(b, Math.round(s.centroid.y));
      a = hashIntA(a, Math.round(s.radius));
      b = hashIntB(b, Math.round(s.radius));
      a = hashIntA(a, s.buildingCount);
      b = hashIntB(b, s.buildingCount);
    }

    const routes = this.realm.regionalRoutes;
    a = hashIntA(a, routes.length);
    b = hashIntB(b, routes.length);
    for (let i = 0; i < routes.length; i++) {
      const r = routes[i];
      a = hashStrA(a, r.id);
      b = hashStrB(b, r.id);
      a = hashStrA(a, r.fromName);
      b = hashStrB(b, r.fromName);
      a = hashStrA(a, r.toName);
      b = hashStrB(b, r.toName);
      a = hashIntA(a, Math.round(r.fromX));
      b = hashIntB(b, Math.round(r.fromX));
      a = hashIntA(a, Math.round(r.fromY));
      b = hashIntB(b, Math.round(r.fromY));
      a = hashIntA(a, Math.round(r.toX));
      b = hashIntB(b, Math.round(r.toX));
      a = hashIntA(a, Math.round(r.toY));
      b = hashIntB(b, Math.round(r.toY));
      a = hashIntA(a, r.disrupted ? 1 : 0);
      b = hashIntB(b, r.disrupted ? 1 : 0);
    }

    this.sigScratch.a = a;
    this.sigScratch.b = b;
    return this.sigScratch;
  }

  private computeSnapshotSignature(visA: number, visB: number): { a: number; b: number } {
    let a = visA;
    let b = visB;
    const db = this.districtBonuses;
    a = hashIntA(a, db.thrivingCount);
    b = hashIntB(b, db.thrivingCount);
    a = hashIntA(a, db.disruptedCount);
    b = hashIntB(b, db.disruptedCount);
    a = hashIntA(a, db.foodBonusPerTick);
    b = hashIntB(b, db.foodBonusPerTick);
    a = hashIntA(a, db.woodBonusPerTick);
    b = hashIntB(b, db.woodBonusPerTick);
    a = hashIntA(a, db.goldBonusPerTick);
    b = hashIntB(b, db.goldBonusPerTick);
    a = hashIntA(a, db.happinessBonus);
    b = hashIntB(b, db.happinessBonus);
    a = hashIntA(a, Math.round(db.trainingSpeedMultiplier * 100));
    b = hashIntB(b, Math.round(db.trainingSpeedMultiplier * 100));

    const rb = this.realmBonuses;
    a = hashIntA(a, rb.activeSatelliteCount);
    b = hashIntB(b, rb.activeSatelliteCount);
    a = hashIntA(a, rb.disruptedSatelliteCount);
    b = hashIntB(b, rb.disruptedSatelliteCount);
    a = hashIntA(a, rb.foodBonusPerTick);
    b = hashIntB(b, rb.foodBonusPerTick);
    a = hashIntA(a, rb.woodBonusPerTick);
    b = hashIntB(b, rb.woodBonusPerTick);
    a = hashIntA(a, rb.goldBonusPerTick);
    b = hashIntB(b, rb.goldBonusPerTick);
    a = hashIntA(a, rb.happinessBonus);
    b = hashIntB(b, rb.happinessBonus);
    a = hashIntA(a, Math.round(rb.trainingSpeedMultiplier * 100));
    b = hashIntB(b, Math.round(rb.trainingSpeedMultiplier * 100));
    a = hashIntA(a, rb.suppliedFortCount);
    b = hashIntB(b, rb.suppliedFortCount);

    const cs = this.convoySecurity;
    if (cs) {
      a = hashIntA(a, 1);
      b = hashIntB(b, 1);
      a = hashIntA(a, cs.activeConvoys);
      b = hashIntB(b, cs.activeConvoys);
      a = hashIntA(a, cs.escortedConvoys);
      b = hashIntB(b, cs.escortedConvoys);
      a = hashIntA(a, cs.escortedRouteIds.length);
      b = hashIntB(b, cs.escortedRouteIds.length);
      for (let i = 0; i < cs.escortedRouteIds.length; i++) {
        a = hashStrA(a, cs.escortedRouteIds[i]);
        b = hashStrB(b, cs.escortedRouteIds[i]);
      }
      a = hashIntA(a, cs.activeAmbushes.length);
      b = hashIntB(b, cs.activeAmbushes.length);
      for (let i = 0; i < cs.activeAmbushes.length; i++) {
        const amb = cs.activeAmbushes[i];
        a = hashStrA(a, amb.routeId);
        b = hashStrB(b, amb.routeId);
        a = hashIntA(a, Math.round(amb.x));
        b = hashIntB(b, Math.round(amb.x));
        a = hashIntA(a, Math.round(amb.y));
        b = hashIntB(b, Math.round(amb.y));
        a = hashIntA(a, amb.isRegional ? 1 : 0);
        b = hashIntB(b, amb.isRegional ? 1 : 0);
        a = hashIntA(a, Math.ceil(amb.remainingMs / 1000));
        b = hashIntB(b, Math.ceil(amb.remainingMs / 1000));
      }
    } else {
      a = hashIntA(a, 0);
      b = hashIntB(b, 0);
    }

    this.sigScratch.a = a;
    this.sigScratch.b = b;
    return this.sigScratch;
  }

  private recordCurrentSignatures(): void {
    const visualSig = this.computeVisualSignature();
    this.hasVisualSignature = true;
    this.lastVisualSigA = visualSig.a;
    this.lastVisualSigB = visualSig.b;
    const snapSig = this.computeSnapshotSignature(visualSig.a, visualSig.b);
    this.hasSnapshotSignature = true;
    this.lastSnapshotSigA = snapSig.a;
    this.lastSnapshotSigB = snapSig.b;
  }

  private collectPlayerBuildings(): DistrictBuildingInput[] {
    const children = this.context.entities?.getBuildings?.()?.getChildren?.() ?? [];
    const list = this.buildingInputScratch;
    const pool = this.buildingInputPool;
    let count = 0;

    for (let i = 0; i < children.length; i++) {
      const b = children[i] as Phaser.GameObjects.Image;
      if (!b || b.active === false) continue;
      if (!Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;
      const owner = b.getData?.('owner') as number | undefined;
      if (owner !== 0) continue;
      const def = b.getData?.('def') as BuildingDef | undefined;
      if (!def?.type) continue;

      const rawMaxHp = (b.getData?.('maxHp') as number | undefined) ?? def.maxHp ?? 100;
      const maxHp = Number.isFinite(rawMaxHp) && rawMaxHp > 0 ? rawMaxHp : 100;
      const rawHp = b.getData?.('hp') as number | undefined;
      if (typeof rawHp === 'number' && (!Number.isFinite(rawHp) || rawHp <= 0)) continue;
      const hp = rawHp ?? maxHp;
      const hasWorker = Boolean(b.getData?.('assignedWorker'));

      let entry = pool[count];
      if (!entry) {
        entry = {
          type: def.type,
          x: b.x,
          y: b.y,
          owner: 0,
          active: true,
          hp,
          maxHp,
          hasWorker,
        };
        pool[count] = entry;
      } else {
        entry.type = def.type;
        entry.x = b.x;
        entry.y = b.y;
        entry.hp = hp;
        entry.maxHp = maxHp;
        entry.hasWorker = hasWorker;
      }
      list[count] = entry;
      count++;
    }
    list.length = count;
    return list;
  }

  private collectUnits(enemyOut: DistrictEnemyInput[], realmOut: RealmUnitInput[]): void {
    const children = this.context.entities?.getUnits?.()?.getChildren?.() ?? [];
    const enemyPool = this.enemyUnitPool;
    const realmPool = this.realmUnitPool;
    let enemyCount = 0;
    let realmCount = 0;

    for (let i = 0; i < children.length; i++) {
      const u = children[i] as Phaser.GameObjects.Image;
      if (!u || u.active === false) continue;
      if (!Number.isFinite(u.x) || !Number.isFinite(u.y)) continue;
      const owner = u.getData?.('owner') as number | undefined;
      if (owner === undefined || !Number.isFinite(owner) || owner < 0) continue;
      const hp = (u.getData?.('hp') as number | undefined) ?? 1;
      if (!Number.isFinite(hp) || hp <= 0) continue;

      if (owner > 0) {
        let eEntry = enemyPool[enemyCount];
        if (!eEntry) {
          eEntry = { x: u.x, y: u.y, owner, active: true, hp };
          enemyPool[enemyCount] = eEntry;
        } else {
          eEntry.x = u.x;
          eEntry.y = u.y;
          eEntry.owner = owner;
          eEntry.hp = hp;
        }
        enemyOut[enemyCount] = eEntry;
        enemyCount++;
      }
      const unitType = u.getData?.('unitType') as string | undefined;
      if (unitType === 'Animal') continue;
      const isMilitary = unitType !== 'Villager';
      let rEntry = realmPool[realmCount];
      if (!rEntry) {
        rEntry = { x: u.x, y: u.y, owner, active: true, hp, isMilitary };
        realmPool[realmCount] = rEntry;
      } else {
        rEntry.x = u.x;
        rEntry.y = u.y;
        rEntry.owner = owner;
        rEntry.hp = hp;
        rEntry.isMilitary = isMilitary;
      }
      realmOut[realmCount] = rEntry;
      realmCount++;
    }
    enemyOut.length = enemyCount;
    realmOut.length = realmCount;
  }

  private processDistrictAlerts(wasInitialized: boolean, gameTime: number): void {
    const feedback = this.context.systems?.getFeedbackSystem?.();
    const activeIds = this.activeIdScratch;
    activeIds.clear();

    for (let i = 0; i < this.districts.length; i++) {
      const district = this.districts[i];
      activeIds.add(district.id);

      const prevStatus = this.previousDistrictStatus.get(district.id);
      this.previousDistrictStatus.set(district.id, district.status);

      if (!wasInitialized || prevStatus === undefined) continue;
      if (gameTime < FORMATION_NOTIFY_GRACE_MS) continue;

      if (prevStatus !== 'thriving' && district.status === 'thriving') {
        const cooldownUntil = this.districtAlertCooldownUntil.get(district.id) ?? -Infinity;
        if (gameTime >= cooldownUntil || gameTime < cooldownUntil - SETTLEMENT_ALERT_COOLDOWN_MS) {
          this.districtAlertCooldownUntil.set(district.id, gameTime + SETTLEMENT_ALERT_COOLDOWN_MS);
          const effect = getDistrictArchetypeEffectLabel(district.archetype);
          feedback?.addNotification?.(`${district.name} is thriving — ${effect} active!`, 'info', 4500, undefined, undefined, district.centroid);
        }
      }
    }

    for (const id of this.previousDistrictStatus.keys()) {
      if (!activeIds.has(id)) {
        this.previousDistrictStatus.delete(id);
        this.districtAlertCooldownUntil.delete(id);
      }
    }
    activeIds.clear();
  }

  private processSettlementAlerts(wasInitialized: boolean, gameTime: number): void {
    const feedback = this.context.systems?.getFeedbackSystem?.();
    const activeIds = this.activeIdScratch;
    activeIds.clear();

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
        const cooldownUntil = this.settlementAlertCooldownUntil.get(settlement.id) ?? -Infinity;
        if (gameTime >= cooldownUntil || gameTime < cooldownUntil - SETTLEMENT_ALERT_COOLDOWN_MS) {
          this.settlementAlertCooldownUntil.set(settlement.id, gameTime + SETTLEMENT_ALERT_COOLDOWN_MS);
          const msg =
            settlement.status === 'under_attack'
              ? `${settlement.name} is under attack!`
              : `Supply route to ${settlement.name} raided!`;
          feedback?.addNotification?.(msg, 'warning', 4500, undefined, undefined, settlement.centroid);
        }
      }
    }

    for (const id of this.previousSettlementStatus.keys()) {
      if (!activeIds.has(id)) {
        this.previousSettlementStatus.delete(id);
        this.settlementAlertCooldownUntil.delete(id);
      }
    }
    activeIds.clear();
  }

  private computeZoomAlpha(): number {
    if (!this.labelsVisible) return 0;
    const rawZoom = this.context.scene?.cameras?.main?.zoom;
    const zoom = typeof rawZoom === 'number' && Number.isFinite(rawZoom) ? rawZoom : 1;
    // Fade gently when zoomed very tight (<0.42 is strategic overview, >1.45 is close micro).
    if (zoom > 1.55) return 0.25;
    if (zoom > 1.2) return 0.55;
    return 0.88;
  }

  private computeSettlementZoomAlpha(): number {
    if (!this.labelsVisible) return 0;
    const rawZoom = this.context.scene?.cameras?.main?.zoom;
    const zoom = typeof rawZoom === 'number' && Number.isFinite(rawZoom) ? rawZoom : 1;
    if (zoom > 1.55) return 0.25;
    if (zoom > 1.2) return 0.58;
    if (zoom <= 0.72) return 0.96;
    return 0.9;
  }

  private updateLabelZoomFade(): void {
    if (this.labelPool.length > 0) {
      const alpha = this.computeZoomAlpha();
      if (alpha !== this.lastDistrictLabelAlpha) {
        this.lastDistrictLabelAlpha = alpha;
        for (let i = 0; i < this.labelPool.length; i++) {
          const label = this.labelPool[i];
          const state = this.labelStates[i];
          if (label.visible) {
            label.setAlpha(alpha);
            if (state) state.alpha = alpha;
          }
        }
      }
    }

    if (this.settlementLabelPool.length > 0) {
      const sAlpha = this.computeSettlementZoomAlpha();
      if (sAlpha !== this.lastSettlementLabelAlpha) {
        this.lastSettlementLabelAlpha = sAlpha;
        for (let i = 0; i < this.settlementLabelPool.length; i++) {
          const label = this.settlementLabelPool[i];
          const state = this.settlementLabelStates[i];
          if (label.visible) {
            label.setAlpha(sAlpha);
            if (state) state.alpha = sAlpha;
          }
        }
      }
    }
  }

  private applyPooledLabel(
    label: Phaser.GameObjects.Text,
    state: PooledLabelState,
    text: string,
    color: string,
    x: number,
    y: number,
    depth: number,
    alpha: number,
    visible: boolean,
  ): void {
    if (state.text !== text) {
      label.setText(text);
      state.text = text;
    }
    if (state.color !== color) {
      label.setColor?.(color);
      state.color = color;
    }
    if (state.x !== x || state.y !== y) {
      label.setPosition(x, y);
      state.x = x;
      state.y = y;
    }
    if (state.depth !== depth) {
      label.setDepth(depth);
      state.depth = depth;
    }
    if (state.alpha !== alpha) {
      label.setAlpha(alpha);
      state.alpha = alpha;
    }
    if (state.visible !== visible) {
      label.setVisible(visible);
      state.visible = visible;
    }
  }

  private syncWorldLabels(): void {
    const add = this.context.scene?.add;
    if (!add?.text) return;

    const count = Math.min(this.districts.length, MAX_WORLD_LABELS);
    const alpha = this.computeZoomAlpha();
    this.lastDistrictLabelAlpha = alpha;
    const terrain = this.context.systems?.getTerrainSystem?.();
    const districtIsoX = this.districtIsoXScratch;
    const districtIsoY = this.districtIsoYScratch;
    districtIsoX.length = 0;
    districtIsoY.length = 0;

    for (let i = 0; i < count; i++) {
      const d = this.districts[i];
      let label = this.labelPool[i];
      let state = this.labelStates[i];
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
        state = { text: '', color: '', x: NaN, y: NaN, depth: NaN, alpha: NaN, visible: false };
        this.labelStates.push(state);
      }

      const h = this.sampleSafeTerrainHeight(terrain, d.centroid.x, d.centroid.y);
      const isoX = d.centroid.x - d.centroid.y;
      const isoY = isoElevDepth(d.centroid.x, d.centroid.y, h);
      const statusPrefix = d.status === 'under_attack' ? '⚔ ' : d.status === 'damaged' ? '⚠ ' : d.status === 'thriving' ? '✦ ' : '';
      const labelY = isoY - 46;
      districtIsoX.push(isoX);
      districtIsoY.push(labelY);

      this.applyPooledLabel(
        label,
        state,
        `${statusPrefix}${d.name}`,
        lookupOwnString(STATUS_LABEL_COLOR, d.status, '#e7e5e4'),
        isoX,
        labelY,
        isoY + 4000,
        alpha,
        this.labelsVisible,
      );
    }

    for (let i = count; i < this.labelPool.length; i++) {
      const state = this.labelStates[i];
      if (!state || state.visible) {
        this.labelPool[i]?.setVisible?.(false);
        if (state) state.visible = false;
      }
    }

    // Pooled diegetic world-space banners for satellite settlements (role !== 'capital')
    const satAlpha = this.computeSettlementZoomAlpha();
    this.lastSettlementLabelAlpha = satAlpha;
    let satIndex = 0;

    for (let i = 0; i < this.realm.settlements.length && satIndex < MAX_SETTLEMENT_LABELS; i++) {
      const s = this.realm.settlements[i];
      if (s.role === 'capital') continue;
      let banner = this.settlementLabelPool[satIndex];
      let state = this.settlementLabelStates[satIndex];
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
        state = { text: '', color: '', x: NaN, y: NaN, depth: NaN, alpha: NaN, visible: false };
        this.settlementLabelStates.push(state);
      }

      const h = this.sampleSafeTerrainHeight(terrain, s.centroid.x, s.centroid.y);
      const isoX = s.centroid.x - s.centroid.y;
      const isoY = isoElevDepth(s.centroid.x, s.centroid.y, h);
      let bannerY = isoY - 52;
      for (let j = 0; j < districtIsoX.length; j++) {
        if (Math.abs(districtIsoX[j] - isoX) < 64 && Math.abs(districtIsoY[j] - bannerY) < 28) {
          bannerY = districtIsoY[j] - 28;
        }
      }

      this.applyPooledLabel(
        banner,
        state,
        formatSettlementWorldLabel(s),
        lookupOwnString(SETTLEMENT_STATUS_COLOR, s.status, '#cbd5e1'),
        isoX,
        bannerY,
        isoY + 4200,
        satAlpha,
        this.labelsVisible,
      );
      satIndex++;
    }

    for (let i = satIndex; i < this.settlementLabelPool.length; i++) {
      const state = this.settlementLabelStates[i];
      if (!state || state.visible) {
        this.settlementLabelPool[i]?.setVisible?.(false);
        if (state) state.visible = false;
      }
    }

    districtIsoX.length = 0;
    districtIsoY.length = 0;
  }

  private hasSatelliteSettlements(): boolean {
    for (let i = 0; i < this.realm.settlements.length; i++) {
      if (this.realm.settlements[i].role !== 'capital') return true;
    }
    return false;
  }

  private tickTerritoryOverlay(delta: number): void {
    const rawZoom = this.context.scene?.cameras?.main?.zoom;
    const zoom = typeof rawZoom === 'number' && Number.isFinite(rawZoom) ? rawZoom : 1;
    const opacity = resolveOverlayZoomOpacity(zoom, this.labelsVisible);

    if (!this.labelsVisible || opacity <= 0) {
      if (this.territoryOverlay && this.territoryOverlayVisible) {
        this.territoryOverlay.clear?.();
        this.territoryOverlay.setVisible?.(false);
        this.territoryOverlayVisible = false;
        this.lastOverlayOpacity = 0;
      }
      return;
    }

    const zoomChanged = Math.abs(opacity - this.lastOverlayOpacity) > 0.015;
    let pulseTicked = false;

    if (this.overlayNeedsPulse) {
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

    const rawZoom = this.context.scene?.cameras?.main?.zoom;
    const zoom = typeof rawZoom === 'number' && Number.isFinite(rawZoom) ? rawZoom : 1;
    const opacity = resolveOverlayZoomOpacity(zoom, this.labelsVisible);
    const hasOverlayContent =
      this.districts.length > 0
      || this.realm.regionalRoutes.length > 0
      || this.hasSatelliteSettlements();

    if (!this.labelsVisible || opacity <= 0 || !hasOverlayContent) {
      if (this.territoryOverlay && this.territoryOverlayVisible) {
        this.territoryOverlay.clear?.();
        this.territoryOverlay.setVisible?.(false);
        this.territoryOverlayVisible = false;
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
    this.territoryOverlayVisible = true;
    this.lastOverlayOpacity = opacity;
    this.overlayDirty = false;

    const terrain = this.context.systems?.getTerrainSystem?.();

    // 1. Inter-settlement regional supply corridors (dashed lines)
    for (let i = 0; i < this.realm.regionalRoutes.length; i++) {
      const route = this.realm.regionalRoutes[i];
      const hFrom = this.sampleSafeTerrainHeight(terrain, route.fromX, route.fromY);
      const hTo = this.sampleSafeTerrainHeight(terrain, route.toX, route.toY);
      const fromIsoX = route.fromX - route.fromY;
      const fromIsoY = isoElevDepth(route.fromX, route.fromY, hFrom);
      const toIsoX = route.toX - route.toY;
      const toIsoY = isoElevDepth(route.toX, route.toY, hTo);
      const style = resolveRegionalRouteStyle(route, this.overlayPulsePhase);
      const segments = sampleDashedIsoPolyline(
        fromIsoX,
        fromIsoY,
        toIsoX,
        toIsoY,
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
      const h = this.sampleSafeTerrainHeight(terrain, d.centroid.x, d.centroid.y);
      const isoX = d.centroid.x - d.centroid.y;
      const isoY = isoElevDepth(d.centroid.x, d.centroid.y, h);
      const style = resolveDistrictRingStyle(d, this.overlayPulsePhase);
      const width = style.isoRadiusX * 2;
      const height = style.isoRadiusY * 2;

      g.fillStyle?.(style.fillColor, style.fillAlpha * opacity);
      g.fillEllipse?.(isoX, isoY, width, height);

      g.lineStyle?.(style.lineWidth, style.strokeColor, style.strokeAlpha * opacity);
      g.strokeEllipse?.(isoX, isoY, width, height);

      if (style.accentInnerRing) {
        g.lineStyle?.(
          style.lineWidth * 0.7,
          style.strokeColor,
          style.strokeAlpha * 0.55 * opacity,
        );
        g.strokeEllipse?.(isoX, isoY, width * 0.86, height * 0.86);
      }
    }

    // 3. Satellite settlement strategic control rings
    let satDrawn = 0;
    for (let i = 0; i < this.realm.settlements.length && satDrawn < MAX_SETTLEMENT_LABELS; i++) {
      const s = this.realm.settlements[i];
      if (s.role === 'capital') continue;
      const h = this.sampleSafeTerrainHeight(terrain, s.centroid.x, s.centroid.y);
      const isoX = s.centroid.x - s.centroid.y;
      const isoY = isoElevDepth(s.centroid.x, s.centroid.y, h);
      const style = resolveSettlementControlRingStyle(s, this.overlayPulsePhase);
      const width = style.isoRadiusX * 2;
      const height = style.isoRadiusY * 2;

      g.fillStyle?.(style.fillColor, style.fillAlpha * opacity);
      g.fillEllipse?.(isoX, isoY, width, height);

      g.lineStyle?.(style.lineWidth, style.strokeColor, style.strokeAlpha * opacity);
      g.strokeEllipse?.(isoX, isoY, width, height);
      satDrawn++;
    }
  }
}
