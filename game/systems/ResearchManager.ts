import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import {
  Age,
  ActiveResearch,
  BuildingType,
  PlayerTechSnapshot,
  TechDef,
  TechId,
} from '../../types';
import { EVENTS, TECH_DEFS } from '../../constants';
import { getResourceShortfall } from './resourceShortfall';

const AGE_ORDER: readonly Age[] = [Age.VILLAGE, Age.TOWN, Age.CITY_STATE];
const ALL_TECH_DEFS: readonly TechDef[] = Object.values(TECH_DEFS);

function getTechDef(techId: unknown): TechDef | undefined {
  return typeof techId === 'string' && Object.prototype.hasOwnProperty.call(TECH_DEFS, techId)
    ? TECH_DEFS[techId as TechId]
    : undefined;
}

/** Minimal view of a building entity needed to retrofit a max-HP research bonus. */
interface HpUpgradableBuilding {
  active?: boolean;
  getData?(key: string): unknown;
  setData?(key: string, value: unknown): unknown;
}

/**
 * Sole mutator for per-player tech state.
 * Ages stay on MainScene; this owns research timers, escrow, and snapshots.
 */
export class ResearchManager {
  private readonly context: GameContext<MainScene>;
  private get scene(): MainScene {
    return this.context.scene;
  }
  private completed = new Map<number, Set<TechId>>();
  private active = new Map<number, ActiveResearch>();
  private snapshots = new Map<number, PlayerTechSnapshot>();
  private readonly activePlayerIdsScratch: number[] = [];

  constructor(ctx: GameContext<MainScene> | MainScene) {
    this.context = normalizeGameContext(ctx);
  }

  public getSnapshot(playerId: number): PlayerTechSnapshot {
    const existing = this.snapshots.get(playerId);
    if (existing) return existing;
    const snap: PlayerTechSnapshot = {
      completed: new Set(this.completedOf(playerId)),
      active: this.active.get(playerId) ?? null,
      gatherMult: { wood: 1, food: 1, gold: 1 },
      damageMult: 1,
      armorAdd: 0,
      movementSpeedMult: 1,
      buildingHpMult: 1,
    };
    this.snapshots.set(playerId, snap);
    return snap;
  }

  public isCompleted(playerId: number, techId: TechId): boolean {
    return this.completedOf(playerId).has(techId);
  }

  public getActive(playerId: number): ActiveResearch | null {
    return this.active.get(playerId) ?? null;
  }

  /** Techs the player can start at this age on this host building type. */
  public getAvailableTechs(playerId: number, age: Age, hostType: BuildingType): TechDef[] {
    return ALL_TECH_DEFS.filter((def) => this.canStart(playerId, def.id, age, hostType, false).ok);
  }

  public tryStart(
    playerId: number,
    techId: TechId,
    age: Age,
    hostType: BuildingType,
    hostBuildingKey: string | null = null,
    resources: { wood: number; food: number; gold: number } | null = null
  ): { ok: true } | { ok: false; reason: string } {
    const check = this.canStart(playerId, techId, age, hostType, true, resources);
    if (!check.ok) return check;

    const def = getTechDef(techId)!;
    if (resources) {
        resources.wood -= def.cost.wood;
        resources.food -= def.cost.food;
        resources.gold -= def.cost.gold;
    } else if (playerId === 0) {
        if (this.scene.gameState) {
            this.scene.gameState.spendResources({ wood: def.cost.wood, food: def.cost.food, gold: def.cost.gold });
        } else {
            this.scene.resources.wood -= def.cost.wood;
            this.scene.resources.food -= def.cost.food;
            this.scene.resources.gold -= def.cost.gold;
        }
    }

    this.active.set(playerId, {
      techId: def.id,
      remainingMs: def.researchTimeMs,
      totalMs: def.researchTimeMs,
      hostBuildingKey,
      escrow: { ...def.cost },
    });
    this.rebuildSnapshot(playerId);
    return { ok: true };
  }

  public cancel(playerId: number): boolean {
    const active = this.active.get(playerId);
    if (!active) return false;
    if (playerId === 0) {
      if (this.scene.gameState) {
        this.scene.gameState.addResources(active.escrow);
      } else {
        this.scene.resources.wood += active.escrow.wood;
        this.scene.resources.food += active.escrow.food;
        this.scene.resources.gold += active.escrow.gold;
      }
    }
    this.active.delete(playerId);
    this.rebuildSnapshot(playerId);
    return true;
  }

  /** Tick all active research by dt ms. Completes when remainingMs hits 0.
   *  Does not rebuild snapshots while only remainingMs changes — UI reads active live.
   *  Returns true if any player still has active research (for UI progress refresh).
   */
  public tick(dt: number): boolean {
    if (!Number.isFinite(dt) || dt <= 0 || this.active.size === 0) return this.active.size > 0;
    const playerIds = this.activePlayerIdsScratch;
    playerIds.length = 0;
    for (const playerId of this.active.keys()) {
      playerIds.push(playerId);
    }
    for (let i = 0; i < playerIds.length; i++) {
      const playerId = playerIds[i];
      const active = this.active.get(playerId);
      if (!active) continue;
      if (!Number.isFinite(active.remainingMs)) {
        const fallbackTotal = Number.isFinite(active.totalMs) && active.totalMs > 0
          ? active.totalMs
          : (getTechDef(active.techId)?.researchTimeMs ?? 1);
        active.remainingMs = fallbackTotal;
      }
      active.remainingMs -= dt;
      if (active.remainingMs <= 0) {
        this.complete(playerId);
      }
    }
    playerIds.length = 0;
    return this.active.size > 0;
  }

  private complete(playerId: number): void {
    const active = this.active.get(playerId);
    if (!active) return;
    const previousSnapshot = this.snapshots.get(playerId);
    this.completedOf(playerId).add(active.techId);
    this.active.delete(playerId);
    this.rebuildSnapshot(playerId);
    if (previousSnapshot) {
      const nextHpMult = this.snapshots.get(playerId)?.buildingHpMult ?? 1;
      this.applyBuildingHpUpgrade(playerId, previousSnapshot.buildingHpMult, nextHpMult);
    }
    this.scene.events.emit(EVENTS.RESEARCH_COMPLETED, { playerId, techId: active.techId });
  }

  /**
   * `EntityFactory` reads `buildingHpMult` only when a building spawns, so a
   * research such as Fortification used to boost new construction alone. When
   * the completed research raises the multiplier, scale every standing building
   * of that player by the same ratio (max HP and current HP alike, so full
   * buildings stay full and damaged ones keep their damage fraction).
   */
  private applyBuildingHpUpgrade(playerId: number, previousMult: number, nextMult: number): void {
    if (!Number.isFinite(previousMult) || !Number.isFinite(nextMult) || previousMult <= 0) return;
    if (nextMult <= previousMult) return;
    const ratio = nextMult / previousMult;
    const group = (this.scene as unknown as {
      buildings?: { getChildren?: () => unknown[] };
    }).buildings;
    const buildings = typeof group?.getChildren === 'function' ? group.getChildren() : null;
    if (!Array.isArray(buildings)) return;
    for (let i = 0; i < buildings.length; i++) {
      const building = buildings[i] as HpUpgradableBuilding | null | undefined;
      if (!building || building.active === false) continue;
      if (building.getData?.('owner') !== playerId) continue;
      const maxHp = Number(building.getData?.('maxHp'));
      const hp = Number(building.getData?.('hp'));
      if (!Number.isFinite(maxHp) || maxHp <= 0) continue;
      const upgradedMaxHp = Math.round(maxHp * ratio);
      if (upgradedMaxHp <= maxHp) continue;
      const upgradedHp = Number.isFinite(hp) && hp > 0
        ? Math.min(upgradedMaxHp, Math.round(hp * ratio))
        : hp;
      building.setData?.('maxHp', upgradedMaxHp);
      building.setData?.('hp', upgradedHp);
    }
  }

  private canStart(
    playerId: number,
    techId: TechId,
    age: Age,
    hostType: BuildingType,
    checkResources: boolean,
    resources: { wood: number; food: number; gold: number } | null = null
  ): { ok: true } | { ok: false; reason: string } {
    const def = getTechDef(techId);
    if (!def) return { ok: false, reason: 'Unknown tech' };
    if (this.isCompleted(playerId, techId)) return { ok: false, reason: 'Already researched' };
    if (this.active.has(playerId)) return { ok: false, reason: 'Research already in progress' };

    if (AGE_ORDER.indexOf(age) < AGE_ORDER.indexOf(def.requiredAge)) {
      return { ok: false, reason: 'Age requirement not met' };
    }
    if (!def.hostBuildingTypes.includes(hostType)) {
      return { ok: false, reason: 'Wrong building' };
    }
    for (const pre of def.prereqs) {
      if (!this.isCompleted(playerId, pre)) return { ok: false, reason: 'Missing prerequisite: ' + pre };
    }
    if (checkResources && (playerId === 0 || resources)) {
      const pool = resources ?? this.scene.gameState?.getSnapshot?.()?.resources ?? this.scene.resources;
      const shortfall = getResourceShortfall(def.cost, pool);
      if (shortfall) {
        return { ok: false, reason: shortfall.message };
      }
    }
    return { ok: true };
  }

  private completedOf(playerId: number): Set<TechId> {
    let set = this.completed.get(playerId);
    if (!set) {
      set = new Set();
      this.completed.set(playerId, set);
    }
    return set;
  }

  private rebuildSnapshot(playerId: number): void {
    const completed = this.completedOf(playerId);
    const active = this.active.get(playerId) ?? null;
    const snap: PlayerTechSnapshot = {
      completed: new Set(completed),
      active,
      gatherMult: { wood: 1, food: 1, gold: 1 },
      damageMult: 1,
      armorAdd: 0,
      movementSpeedMult: 1,
      buildingHpMult: 1,
    };

    for (const techId of completed) {
      const def = getTechDef(techId);
      if (!def) continue;
      for (const mod of def.modifications) {
        if (mod.path === 'Gather/Wood') {
          if (mod.multiply !== undefined) snap.gatherMult.wood *= mod.multiply;
          if (mod.add !== undefined) snap.gatherMult.wood += mod.add;
        } else if (mod.path === 'Gather/Food') {
          if (mod.multiply !== undefined) snap.gatherMult.food *= mod.multiply;
          if (mod.add !== undefined) snap.gatherMult.food += mod.add;
        } else if (mod.path === 'Gather/Gold') {
          if (mod.multiply !== undefined) snap.gatherMult.gold *= mod.multiply;
          if (mod.add !== undefined) snap.gatherMult.gold += mod.add;
        } else if (mod.path === 'Combat/Damage') {
          if (mod.multiply !== undefined) snap.damageMult *= mod.multiply;
          if (mod.add !== undefined) snap.damageMult += mod.add;
        } else if (mod.path === 'Combat/Armor') {
          if (mod.add !== undefined) snap.armorAdd += mod.add;
        } else if (mod.path === 'Gather/All') {
          if (mod.multiply !== undefined) {
            snap.gatherMult.wood *= mod.multiply;
            snap.gatherMult.food *= mod.multiply;
            snap.gatherMult.gold *= mod.multiply;
          }
        } else if (mod.path === 'Movement/Speed') {
          if (mod.multiply !== undefined) snap.movementSpeedMult *= mod.multiply;
        } else if (mod.path === 'Building/HP') {
          if (mod.multiply !== undefined) snap.buildingHpMult *= mod.multiply;
        }
        // Unknown paths: fail-soft
      }
    }
    // Custom tech effects not expressible via modification paths
    if (completed.has(TechId.SIEGE_ENGINEERING)) snap.siegeBuildingDmgMult = 1.25;
    if (completed.has(TechId.CIVIL_SERVICE)) {
      snap.popGrowthMult = 1.5;
      snap.happinessDecayMult = 0.7;
    }
    this.snapshots.set(playerId, snap);
  }

  // ─── Save/Load public accessors ─────────────────────────────────────
  public getCompleted(playerId: number): TechId[] {
    return [...this.completedOf(playerId)];
  }

  public setCompleted(playerId: number, techs: TechId[]): void {
    const set = this.completed.get(playerId) ?? new Set();
    set.clear();
    if (Array.isArray(techs)) {
      for (const t of techs) {
        if (getTechDef(t)) set.add(t);
      }
    }
    this.completed.set(playerId, set);
  }

  public setActiveResearch(playerId: number, techId: TechId, remainingMs: number): void {
    const def = getTechDef(techId);
    if (!def || this.isCompleted(playerId, techId)) return;
    const clampedRemainingMs = Number.isFinite(remainingMs)
      ? Math.max(1, Math.min(def.researchTimeMs, remainingMs))
      : def.researchTimeMs;
    this.active.set(playerId, {
      techId,
      remainingMs: clampedRemainingMs,
      totalMs: def.researchTimeMs,
      hostBuildingKey: null,
      escrow: { ...def.cost },
    });
  }

  /** Clear active research during state restoration without refunding escrow. */
  public clearActiveResearch(playerId: number): void {
    this.active.delete(playerId);
  }

  public rebuildSnapshotPublic(playerId: number): void {
    this.rebuildSnapshot(playerId);
  }
}
