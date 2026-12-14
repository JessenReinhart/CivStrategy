import Phaser from 'phaser';

import type { MainScene } from '../MainScene';
import { BuildingType, Season, UnitStance, UnitState, type VillagerData } from '../../types';
import {
  MILITIA_LEVY_FOOD_COST,
  MILITIA_LEVY_HAPPINESS_PENALTY,
  MILITIA_LEVY_UNIT_TYPE,
  MILITIA_LEVY_WOOD_COST,
  evaluateMilitiaLevyStatus,
  selectMilitiaRecruit,
  selectMilitiaStronghold,
  type MilitiaLevyStatus,
  type MilitiaRecruitCandidate,
  type MilitiaStrongholdCandidate,
} from '../runtime/MilitiaLevyModel';
import {
  evaluateWorkplacePriority,
  isWorkforceFocusPolicy,
  matchWorkplaceDistrict,
  type WorkforceDistrictRef,
  type WorkforceFocusPolicy,
  type WorkforcePriorityContext,
  type WorkforcePriorityTier,
  type WorkforceStaffingReason,
} from '../runtime/WorkforcePriorityModel';
import { canBuildingAcceptResource } from './villagerCommandPolicy';
import { toIsoElev } from '../utils/iso';

export const WORKFORCE_EVENTS = {
  SNAPSHOT: 'workforce-snapshot',
  REQUEST_SNAPSHOT: 'request-workforce-snapshot',
  SET_TARGET: 'set-workforce-target',
  SET_FOCUS: 'set-workforce-focus',
  FOCUS_BUILDING: 'focus-workforce-building',
  CALL_MILITIA: 'call-militia-levy',
} as const;

export interface WorkforceBuildingSnapshot {
  id: string;
  type: string;
  name: string;
  capacity: number;
  target: number;
  filled: number;
  efficiencyPct?: number;
  acceptedResources?: string[];
  districtName?: string;
  priorityTier?: WorkforcePriorityTier;
  staffingReason?: WorkforceStaffingReason;
}

export interface WorkforceSnapshot {
  totalVillagers: number;
  assignedVillagers: number;
  idleVillagers: number;
  filledSlots: number;
  openSlots: number;
  enabledSlots: number;
  totalSlots: number;
  workforceFocus?: WorkforceFocusPolicy;
  militiaLevy?: MilitiaLevyStatus;
  buildings: WorkforceBuildingSnapshot[];
}

type WorkBuilding = Phaser.GameObjects.GameObject & {
  x: number;
  y: number;
};

type LivingCityWorkforceScene = MainScene & {
  workforceSystem?: StrongholdWorkforceSystem;
  emergentDistrictSystem?: {
    getDistricts?: () => readonly WorkforceDistrictRef[];
  };
  gameState?: {
    getSnapshot?: () => {
      currentSeason?: Season;
      resources?: { food?: number };
      population?: number;
    };
  };
};

/**
 * Stronghold-style workforce controller.
 *
 * Villagers remain physical agents in the city, but the player no longer
 * selects or commands them directly. Production buildings expose worker
 * slots and this system fills those slots from the idle workforce pool,
 * prioritizing survival chains in Winter/food crises and deferring new hires
 * into actively raided districts.
 */
export class StrongholdWorkforceSystem {
  private readonly targets = new Map<WorkBuilding, number>();
  private nextBuildingId = 1;
  private lastSnapshotKey = '';
  private workforceFocus: WorkforceFocusPolicy = 'balanced';
  private lastMilitiaLevyAtMs = Number.NEGATIVE_INFINITY;

  constructor(private readonly scene: MainScene) {
    (scene as LivingCityWorkforceScene).workforceSystem = this;

    // MainScene already calls economySystem.assignJobs() once per economy tick.
    // Replace that legacy one-villager-per-building allocator with the slot
    // controller while preserving the existing simulation cadence.
    scene.economySystem.assignJobs = () => this.reconcile();

    scene.game.events.on(WORKFORCE_EVENTS.SET_TARGET, this.handleSetTarget, this);
    scene.game.events.on(WORKFORCE_EVENTS.SET_FOCUS, this.handleSetFocus, this);
    scene.game.events.on(WORKFORCE_EVENTS.REQUEST_SNAPSHOT, this.handleSnapshotRequest, this);
    scene.game.events.on(WORKFORCE_EVENTS.FOCUS_BUILDING, this.handleFocusBuilding, this);
    scene.game.events.on(WORKFORCE_EVENTS.CALL_MILITIA, this.handleCallMilitia, this);

    scene.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      scene.game.events.off(WORKFORCE_EVENTS.SET_TARGET, this.handleSetTarget, this);
      scene.game.events.off(WORKFORCE_EVENTS.SET_FOCUS, this.handleSetFocus, this);
      scene.game.events.off(WORKFORCE_EVENTS.REQUEST_SNAPSHOT, this.handleSnapshotRequest, this);
      scene.game.events.off(WORKFORCE_EVENTS.FOCUS_BUILDING, this.handleFocusBuilding, this);
      scene.game.events.off(WORKFORCE_EVENTS.CALL_MILITIA, this.handleCallMilitia, this);
      this.targets.clear();
      if ((scene as LivingCityWorkforceScene).workforceSystem === this) {
        (scene as LivingCityWorkforceScene).workforceSystem = undefined;
      }
    });
  }

  public getWorkforceFocus(): WorkforceFocusPolicy {
    return this.workforceFocus;
  }

  public setWorkforceFocus(
    policy: WorkforceFocusPolicy,
    options?: { reconcile?: boolean },
  ): boolean {
    if (!isWorkforceFocusPolicy(policy)) return false;
    const shouldReconcile = options?.reconcile ?? true;
    if (this.workforceFocus === policy) {
      if (shouldReconcile) {
        this.publishSnapshot(true);
      }
      return true;
    }
    this.workforceFocus = policy;
    if (shouldReconcile) {
      this.reconcile();
      this.scene.economySystem.updateStats?.();
    }
    return true;
  }

  private handleSetFocus(payload: { policy?: WorkforceFocusPolicy } | WorkforceFocusPolicy): void {
    const policy = typeof payload === 'string' ? payload : payload?.policy;
    if (isWorkforceFocusPolicy(policy)) {
      this.setWorkforceFocus(policy);
    }
  }

  public reconcile(): void {
    const buildings = this.getWorkBuildings();
    this.removeDestroyedBuildings(buildings);

    // First normalize all existing assignments and release workers from slots
    // the player has disabled.
    for (const building of buildings) {
      const capacity = this.getCapacity(building);
      const target = this.ensureTarget(building, capacity);
      const workers = this.getWorkersFor(building);

      if (workers.length > target) {
        for (const worker of workers.slice(target)) {
          this.releaseWorker(worker);
        }
      }
    }

    // Then fill enabled vacancies from the shared idle workforce pool in
    // seasonal/food-crisis priority order, deferring raided workplaces.
    const idle = this.scene.villagerSystem
      .getIdleVillagers(0)
      .filter((villager) => !villager.jobBuilding);

    const priorityContext = this.buildPriorityContext();
    const districts = this.getDistricts();

    const prioritized = buildings.map((building, index) => {
      const capacity = this.getCapacity(building);
      const target = this.ensureTarget(building, capacity);
      const workers = this.getWorkersFor(building);
      const district = matchWorkplaceDistrict(building.x, building.y, districts);
      const decision = this.evaluateBuilding(building, workers.length, target, district, priorityContext);
      return { building, index, target, workers, decision };
    });

    prioritized.sort((a, b) => {
      if (b.decision.priorityScore !== a.decision.priorityScore) {
        return b.decision.priorityScore - a.decision.priorityScore;
      }
      return a.index - b.index;
    });

    for (const entry of prioritized) {
      const { building, target, workers, decision } = entry;
      const needed = decision.deferHiring ? 0 : Math.max(0, target - workers.length);

      for (let i = 0; i < needed && idle.length > 0; i++) {
        const nearestIndex = this.findNearestWorkerIndex(idle, building);
        const worker = idle.splice(nearestIndex, 1)[0];
        this.scene.villagerSystem.assignJob(worker, building);
      }

      // Keep the old EconomySystem's production/vacancy checks compatible.
      const currentWorkers = this.getWorkersFor(building);
      building.setData('assignedWorker', currentWorkers[0]);
    }

    this.publishSnapshot();
  }

  public publishSnapshot(force = false): void {
    const snapshot = this.createSnapshot();
    const key = JSON.stringify(snapshot);
    if (!force && key === this.lastSnapshotKey) return;
    this.lastSnapshotKey = key;
    this.scene.game.events.emit(WORKFORCE_EVENTS.SNAPSHOT, snapshot);
  }

  private handleSnapshotRequest(): void {
    this.publishSnapshot(true);
  }

  public focusBuilding(buildingId: string): boolean {
    if (!buildingId) return false;
    const building = this.getWorkBuildings().find(
      (candidate) => this.getBuildingId(candidate) === buildingId,
    );
    const cam = this.scene.cameras?.main;
    if (!building || !cam?.centerOn) return false;

    const h = this.scene.terrainSystem?.getHeightAt?.(building.x, building.y) ?? 0;
    const iso = toIsoElev(building.x, building.y, h);
    cam.centerOn(iso.x, iso.y);
    return true;
  }

  private handleFocusBuilding(payload: { buildingId?: string } | string): void {
    const buildingId = typeof payload === 'string' ? payload : payload?.buildingId;
    if (buildingId) {
      this.focusBuilding(buildingId);
    }
  }

  private handleCallMilitia(): void {
    this.callMilitiaLevy();
  }

  public getMilitiaLevyStatus(): MilitiaLevyStatus {
    const ext = this.scene as LivingCityWorkforceScene;
    const snap = ext.gameState?.getSnapshot?.();
    const villagers = this.scene.villagerSystem.getAllVillagers().filter((v) => v.owner === 0);
    const resources = snap?.resources ?? this.scene.resources;
    const food = Number(resources?.food ?? 0);
    const wood = Number(resources?.wood ?? 0);
    const gameTimeMs = Number((this.scene as MainScene & { gameTime?: number }).gameTime ?? 0);

    return evaluateMilitiaLevyStatus({
      villagerCount: villagers.length,
      food,
      wood,
      hasStronghold: this.findMilitiaStronghold() !== null,
      gameTimeMs,
      lastLevyAtMs: this.lastMilitiaLevyAtMs,
    });
  }

  public callMilitiaLevy(): boolean {
    const status = this.getMilitiaLevyStatus();
    if (!status.available) {
      this.publishSnapshot(true);
      return false;
    }

    const stronghold = this.findMilitiaStronghold();
    if (!stronghold) {
      this.publishSnapshot(true);
      return false;
    }

    const recruit = this.pickMilitiaRecruit();
    if (!recruit) {
      this.publishSnapshot(true);
      return false;
    }

    const spawned = this.scene.entityFactory?.spawnUnit?.(
      MILITIA_LEVY_UNIT_TYPE,
      stronghold.x + 28,
      stronghold.y + 28,
      0,
    );
    if (!spawned) {
      return false;
    }

    spawned.setData?.('stance', UnitStance.DEFENSIVE);
    this.scene.villagerSystem.destroyVillager(recruit);

    if (this.scene.resources) {
      this.scene.resources.food = Math.max(0, this.scene.resources.food - MILITIA_LEVY_FOOD_COST);
      this.scene.resources.wood = Math.max(0, this.scene.resources.wood - MILITIA_LEVY_WOOD_COST);
    }
    if (typeof this.scene.happiness === 'number' && Number.isFinite(this.scene.happiness)) {
      this.scene.happiness = Math.max(0, this.scene.happiness - MILITIA_LEVY_HAPPINESS_PENALTY);
    }

    this.lastMilitiaLevyAtMs = Number((this.scene as MainScene & { gameTime?: number }).gameTime ?? 0);

    const sound = (this.scene as MainScene & {
      soundSystem?: { playCivicBell?: (x: number, y: number, mode: 'dawn' | 'dusk' | 'alarm') => void };
    }).soundSystem;
    sound?.playCivicBell?.(stronghold.x, stronghold.y, 'alarm');

    const feedback = (this.scene as MainScene & {
      feedbackSystem?: {
        showFloatingText?: (x: number, y: number, text: string, color?: string) => void;
        addNotification?: (
          text: string,
          severity?: 'info' | 'warning' | 'danger' | 'success',
          duration?: number,
          personality?: string,
          senderName?: string,
          location?: { x: number; y: number },
        ) => void;
      };
    }).feedbackSystem;
    feedback?.showFloatingText?.(stronghold.x, stronghold.y - 44, 'Militia Levy!', '#fbbf24');
    feedback?.addNotification?.(
      'Militia levy raised — 1 citizen mobilized to defend the settlement.',
      'warning',
      4500,
      undefined,
      undefined,
      { x: stronghold.x, y: stronghold.y },
    );

    this.reconcile();
    this.scene.economySystem.updateStats?.();
    this.publishSnapshot(true);
    return true;
  }

  private findMilitiaStronghold(): MilitiaStrongholdCandidate<WorkBuilding> | null {
    const candidates: MilitiaStrongholdCandidate<WorkBuilding>[] = [];
    for (const candidate of this.scene.buildings.getChildren() as WorkBuilding[]) {
      if (candidate.getData('owner') !== 0) continue;
      if (Number(candidate.getData('hp') ?? 0) <= 0) continue;
      const type = candidate.getData('def')?.type as BuildingType | undefined;
      if (type !== BuildingType.TOWN_CENTER && type !== BuildingType.CASTLE) continue;
      candidates.push({ building: candidate, type, x: candidate.x, y: candidate.y });
    }
    return selectMilitiaStronghold(candidates);
  }

  private pickMilitiaRecruit(): VillagerData | null {
    const villagers = this.scene.villagerSystem.getAllVillagers().filter((v) => v.owner === 0);
    if (villagers.length === 0) return null;

    const priorityContext = this.buildPriorityContext();
    const districts = this.getDistricts();
    const candidates: MilitiaRecruitCandidate<VillagerData>[] = villagers.map((villager) => {
      const job = villager.jobBuilding as WorkBuilding | undefined;
      if (!job) {
        return { villager, isIdle: true, workplacePriorityScore: 0 };
      }
      const capacity = this.getCapacity(job);
      const target = this.ensureTarget(job, capacity);
      const workers = this.getWorkersFor(job);
      const district = matchWorkplaceDistrict(job.x, job.y, districts);
      const decision = this.evaluateBuilding(job, workers.length, target, district, priorityContext);
      return { villager, isIdle: false, workplacePriorityScore: decision.priorityScore };
    });

    return selectMilitiaRecruit(candidates);
  }

  private handleSetTarget(payload: { buildingId?: string; target?: number }): void {
    if (!payload?.buildingId || !Number.isFinite(payload.target)) return;

    const building = this.getWorkBuildings().find(
      (candidate) => this.getBuildingId(candidate) === payload.buildingId,
    );
    if (!building) return;

    const capacity = this.getCapacity(building);
    const target = Phaser.Math.Clamp(Math.round(payload.target as number), 0, capacity);
    this.targets.set(building, target);
    building.setData('workforceTarget', target);
    this.reconcile();
    this.scene.economySystem.updateStats();
  }

  private buildPriorityContext(): WorkforcePriorityContext {
    const ext = this.scene as LivingCityWorkforceScene;
    const snap = ext.gameState?.getSnapshot?.();
    const season = snap?.currentSeason ?? this.scene.currentSeason;
    const foodStockpile = snap?.resources?.food ?? this.scene.resources?.food;
    const populationCount =
      snap?.population
      ?? this.scene.villagerSystem.getAllVillagers().filter((v) => v.owner === 0).length;

    return {
      season,
      foodStockpile,
      populationCount,
      focusPolicy: this.workforceFocus,
    };
  }

  private getDistricts(): readonly WorkforceDistrictRef[] {
    const ext = this.scene as LivingCityWorkforceScene;
    return ext.emergentDistrictSystem?.getDistricts?.() ?? [];
  }

  private evaluateBuilding(
    building: WorkBuilding,
    existingWorkers: number,
    targetWorkers: number,
    district: WorkforceDistrictRef | undefined,
    context: WorkforcePriorityContext,
  ) {
    const def = building.getData('def');
    const hp = Number(building.getData('hp') ?? 0);
    const maxHp = Number(building.getData('maxHp') ?? def?.maxHp ?? 0);
    const hpRatio = maxHp > 0 ? hp / maxHp : 1;

    return evaluateWorkplacePriority(
      {
        buildingType: String(def?.type ?? 'Workplace'),
        hpRatio,
        existingWorkers,
        targetWorkers,
        districtStatus: district?.status,
        isUnderAttack: Boolean(building.getData('underAttack')),
      },
      context,
    );
  }

  private createSnapshot(): WorkforceSnapshot {
    const buildings = this.getWorkBuildings();
    const villagers = this.scene.villagerSystem.getAllVillagers().filter((villager) => villager.owner === 0);
    const priorityContext = this.buildPriorityContext();
    const districts = this.getDistricts();

    const rows = buildings.map((building) => {
      const capacity = this.getCapacity(building);
      const target = this.ensureTarget(building, capacity);
      const filled = Math.min(capacity, this.getWorkersFor(building).length);
      const def = building.getData('def');
      const type = String(def?.type ?? 'Workplace');
      const efficiencyPct = target <= 0
        ? 0
        : Math.round((Math.min(filled, target) / target) * 100);
      const acceptedResources = ['wood', 'food', 'stone', 'gold', 'iron'].filter((res) =>
        canBuildingAcceptResource(type, res),
      );
      const district = matchWorkplaceDistrict(building.x, building.y, districts);
      const decision = this.evaluateBuilding(building, filled, target, district, priorityContext);

      return {
        id: this.getBuildingId(building),
        type,
        name: String(def?.name ?? def?.type ?? 'Workplace'),
        capacity,
        target,
        filled,
        efficiencyPct,
        acceptedResources,
        ...(district ? { districtName: district.name } : {}),
        priorityTier: decision.tier,
        ...(decision.reason ? { staffingReason: decision.reason } : {}),
      } satisfies WorkforceBuildingSnapshot;
    });

    const tierRank: Record<WorkforcePriorityTier, number> = {
      deferred: 0,
      critical: 1,
      high: 2,
      normal: 3,
    };
    const orderedRows = rows
      .map((row, index) => ({ row, index }))
      .sort((a, b) => {
        const rankA = tierRank[a.row.priorityTier ?? 'normal'];
        const rankB = tierRank[b.row.priorityTier ?? 'normal'];
        if (rankA !== rankB) return rankA - rankB;
        return a.index - b.index;
      })
      .map((entry) => entry.row);

    const assignedVillagers = villagers.filter((villager) => Boolean(villager.jobBuilding)).length;
    const totalSlots = rows.reduce((sum, row) => sum + row.capacity, 0);
    const enabledSlots = rows.reduce((sum, row) => sum + row.target, 0);
    const filledSlots = rows.reduce((sum, row) => sum + Math.min(row.filled, row.target), 0);

    return {
      totalVillagers: villagers.length,
      assignedVillagers,
      idleVillagers: Math.max(0, villagers.length - assignedVillagers),
      filledSlots,
      openSlots: Math.max(0, enabledSlots - filledSlots),
      enabledSlots,
      totalSlots,
      workforceFocus: this.workforceFocus,
      militiaLevy: this.getMilitiaLevyStatus(),
      buildings: orderedRows,
    };
  }

  private getWorkBuildings(): WorkBuilding[] {
    return this.scene.buildings.getChildren().filter((candidate) => {
      const def = candidate.getData('def');
      const isGoldDropsite = def?.type === BuildingType.TOWN_CENTER;
      return candidate.getData('owner') === 0
        && ((def?.workerNeeds ?? 0) > 0 || isGoldDropsite)
        && candidate.getData('hp') > 0;
    }) as WorkBuilding[];
  }

  private getCapacity(building: WorkBuilding): number {
    const def = building.getData('def');
    // Gold gathering is already implemented as a Town Center anchored villager
    // job. Surface that legacy job as a real workforce slot instead of letting
    // gold production bypass the management model.
    if (def?.type === BuildingType.TOWN_CENTER) return 1;
    return Math.max(0, Math.floor(def?.workerNeeds ?? 0));
  }

  private ensureTarget(building: WorkBuilding, capacity: number): number {
    const existing = this.targets.get(building);
    if (existing !== undefined) return Phaser.Math.Clamp(existing, 0, capacity);

    const restoredTarget = building.getData('workforceTarget');
    const target = typeof restoredTarget === 'number' && Number.isFinite(restoredTarget)
      ? Phaser.Math.Clamp(Math.round(restoredTarget), 0, capacity)
      : capacity;

    // Stronghold behavior: newly available workplaces request all of their
    // worker slots automatically. A persisted player target overrides that
    // default when a saved building is recreated.
    this.targets.set(building, target);
    building.setData('workforceTarget', target);
    return target;
  }

  private getWorkersFor(building: WorkBuilding): VillagerData[] {
    return this.scene.villagerSystem
      .getAllVillagers()
      .filter((villager) => villager.owner === 0 && villager.jobBuilding === building);
  }

  private releaseWorker(villager: VillagerData): void {
    const rally = this.findNearestBonfire(villager);
    this.scene.villagerSystem.sendToRallyPoint(
      villager,
      rally?.x ?? villager.x,
      rally?.y ?? villager.y,
    );

    // If pathfinding rejects even the rally/current-position request, force a
    // safe idle state so a disabled slot can never be silently refilled.
    if (villager.jobBuilding) {
      villager.jobBuilding = undefined;
      villager.targetResource = undefined;
      villager.path = undefined;
      villager.pathStep = 0;
      villager.rallyPoint = undefined;
      villager.state = UnitState.IDLE;
    }
  }

  private findNearestBonfire(villager: VillagerData): WorkBuilding | undefined {
    let nearest: WorkBuilding | undefined;
    let bestDistance = Number.POSITIVE_INFINITY;

    for (const candidate of this.scene.buildings.getChildren() as WorkBuilding[]) {
      if (candidate.getData('owner') !== villager.owner) continue;
      if (candidate.getData('def')?.type !== BuildingType.BONFIRE) continue;
      const distance = Phaser.Math.Distance.Squared(villager.x, villager.y, candidate.x, candidate.y);
      if (distance < bestDistance) {
        bestDistance = distance;
        nearest = candidate;
      }
    }

    return nearest;
  }

  private findNearestWorkerIndex(villagers: VillagerData[], building: WorkBuilding): number {
    let bestIndex = 0;
    let bestDistance = Number.POSITIVE_INFINITY;

    for (let i = 0; i < villagers.length; i++) {
      const villager = villagers[i];
      const distance = Phaser.Math.Distance.Squared(villager.x, villager.y, building.x, building.y);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestIndex = i;
      }
    }

    return bestIndex;
  }

  private getBuildingId(building: WorkBuilding): string {
    let id = building.getData('workforceId') as string | undefined;
    if (!id) {
      id = `workplace-${this.nextBuildingId++}`;
      building.setData('workforceId', id);
    }
    return id;
  }

  private removeDestroyedBuildings(current: WorkBuilding[]): void {
    const live = new Set(current);
    for (const building of this.targets.keys()) {
      if (!live.has(building)) this.targets.delete(building);
    }
  }
}
