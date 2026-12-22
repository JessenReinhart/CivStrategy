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
import { toIsoElevInto, type Point2D } from '../utils/iso';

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

interface PlayerBuildingScan {
  workBuildings: WorkBuilding[];
  bonfires: WorkBuilding[];
  hasStronghold: boolean;
}

interface PlayerVillagerScan {
  villagers: VillagerData[];
  workersByBuilding: Map<WorkBuilding, VillagerData[]>;
  assignedCount: number;
}

interface PrecomputedSnapshotContext {
  buildingScan: PlayerBuildingScan;
  villagerScan: PlayerVillagerScan;
  priorityContext: WorkforcePriorityContext;
  districts: readonly WorkforceDistrictRef[];
  districtByBuilding?: Map<WorkBuilding, WorkforceDistrictRef | undefined>;
}

const ACCEPTED_RESOURCE_TYPES = ['wood', 'food', 'stone', 'gold', 'iron'] as const;
const acceptedResourcesCache = new Map<string, string[]>();

const TIER_RANK: Record<WorkforcePriorityTier, number> = {
  deferred: 0,
  critical: 1,
  high: 2,
  normal: 3,
};

interface PrioritizedBuildingEntry {
  building: WorkBuilding;
  index: number;
  target: number;
  decision: ReturnType<typeof evaluateWorkplacePriority>;
}

interface IndexedSnapshotRow {
  row: WorkforceBuildingSnapshot;
  index: number;
}

function isAliveBuilding(candidate: WorkBuilding): boolean {
  const hp = Number(candidate.getData('hp') ?? 0);
  return Number.isFinite(hp) && hp > 0;
}

function getAcceptedResources(type: string): string[] {
  let cached = acceptedResourcesCache.get(type);
  if (!cached) {
    cached = ACCEPTED_RESOURCE_TYPES.filter((res) => canBuildingAcceptResource(type, res));
    acceptedResourcesCache.set(type, cached);
  }
  return cached;
}

function buildSnapshotKey(snapshot: WorkforceSnapshot): string {
  const levy = snapshot.militiaLevy;
  const levyKey = levy
    ? `${levy.available ? 1 : 0},${levy.cooldownRemainingMs},${levy.foodCost},${levy.woodCost},${levy.happinessPenalty},${levy.unitType},${levy.reason ?? ''}`
    : '';

  let key = `${snapshot.totalVillagers}|${snapshot.assignedVillagers}|${snapshot.idleVillagers}|${snapshot.filledSlots}|${snapshot.openSlots}|${snapshot.enabledSlots}|${snapshot.totalSlots}|${snapshot.workforceFocus ?? ''}|${levyKey}`;
  const rows = snapshot.buildings;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    key += `;${row.id},${row.type},${row.name},${row.capacity},${row.target},${row.filled},${row.efficiencyPct ?? ''},${row.districtName ?? ''},${row.priorityTier ?? ''},${row.staffingReason ?? ''}`;
  }
  return key;
}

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
  private static readonly SHUTDOWN_EVENT = Phaser.Scenes?.Events?.SHUTDOWN ?? 'shutdown';
  private static readonly MAX_POOLED_WORKER_LISTS = 256;

  private readonly targets = new Map<WorkBuilding, number>();
  private readonly liveBuildingScratch = new Set<WorkBuilding>();
  private readonly workBuildingsScratch: WorkBuilding[] = [];
  private readonly bonfiresScratch: WorkBuilding[] = [];
  private readonly villagersScratch: VillagerData[] = [];
  private readonly idleScratch: VillagerData[] = [];
  private readonly workersByBuildingScratch = new Map<WorkBuilding, VillagerData[]>();
  private readonly workerListPool: VillagerData[][] = [];
  private readonly districtByBuildingScratch = new Map<WorkBuilding, WorkforceDistrictRef | undefined>();
  private readonly scoreCacheScratch = new Map<WorkBuilding, number>();
  private readonly prioritizedScratch: PrioritizedBuildingEntry[] = [];
  private readonly indexedRowsScratch: IndexedSnapshotRow[] = [];
  private readonly militiaStrongholdCandidatesScratch: MilitiaStrongholdCandidate<WorkBuilding>[] = [];
  private readonly militiaRecruitCandidatesScratch: MilitiaRecruitCandidate<VillagerData>[] = [];
  private readonly isoScratch: Point2D = { x: 0, y: 0 };
  private readonly onShutdown = (): void => {
    this.destroy();
  };
  private destroyed = false;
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

    scene.events?.once?.(StrongholdWorkforceSystem.SHUTDOWN_EVENT, this.onShutdown);
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.scene.game?.events?.off?.(WORKFORCE_EVENTS.SET_TARGET, this.handleSetTarget, this);
    this.scene.game?.events?.off?.(WORKFORCE_EVENTS.SET_FOCUS, this.handleSetFocus, this);
    this.scene.game?.events?.off?.(WORKFORCE_EVENTS.REQUEST_SNAPSHOT, this.handleSnapshotRequest, this);
    this.scene.game?.events?.off?.(WORKFORCE_EVENTS.FOCUS_BUILDING, this.handleFocusBuilding, this);
    this.scene.game?.events?.off?.(WORKFORCE_EVENTS.CALL_MILITIA, this.handleCallMilitia, this);
    this.scene.events?.off?.(StrongholdWorkforceSystem.SHUTDOWN_EVENT, this.onShutdown);
    this.targets.clear();
    this.liveBuildingScratch.clear();
    this.resetWorkersByBuildingScratch();
    this.workerListPool.length = 0;
    this.workBuildingsScratch.length = 0;
    this.bonfiresScratch.length = 0;
    this.villagersScratch.length = 0;
    this.idleScratch.length = 0;
    this.districtByBuildingScratch.clear();
    this.scoreCacheScratch.clear();
    this.prioritizedScratch.length = 0;
    this.indexedRowsScratch.length = 0;
    this.militiaStrongholdCandidatesScratch.length = 0;
    this.militiaRecruitCandidatesScratch.length = 0;
    this.lastSnapshotKey = '';
    if ((this.scene as LivingCityWorkforceScene).workforceSystem === this) {
      (this.scene as LivingCityWorkforceScene).workforceSystem = undefined;
    }
  }

  public getWorkforceFocus(): WorkforceFocusPolicy {
    return this.workforceFocus;
  }

  public setWorkforceFocus(
    policy: WorkforceFocusPolicy,
    options?: { reconcile?: boolean },
  ): boolean {
    if (this.destroyed || !isWorkforceFocusPolicy(policy)) return false;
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

  public reconcile(forceSnapshot = false): void {
    if (this.destroyed) return;
    const buildingScan = this.scanPlayerBuildings();
    const buildings = buildingScan.workBuildings;
    this.removeDestroyedBuildings(buildings);

    const villagerScan = this.scanPlayerVillagers();
    const { workersByBuilding } = villagerScan;

    // First normalize all existing assignments and release workers from slots
    // the player has disabled.
    for (let b = 0; b < buildings.length; b++) {
      const building = buildings[b];
      const capacity = this.getCapacity(building);
      const target = this.ensureTarget(building, capacity);
      const workers = workersByBuilding.get(building);

      if (workers && workers.length > target) {
        for (let i = target; i < workers.length; i++) {
          this.releaseWorker(workers[i], buildingScan.bonfires);
          villagerScan.assignedCount = Math.max(0, villagerScan.assignedCount - 1);
        }
        workers.length = target;
      }
    }

    // Then fill enabled vacancies from the shared idle workforce pool in
    // seasonal/food-crisis priority order, deferring raided workplaces.
    const rawIdle = this.scene.villagerSystem.getIdleVillagers(0);
    const idle = this.idleScratch;
    idle.length = 0;
    for (let i = 0; i < rawIdle.length; i++) {
      const villager = rawIdle[i];
      if (!villager.jobBuilding) idle.push(villager);
    }

    const priorityContext = this.buildPriorityContext(villagerScan.villagers.length);
    const districts = this.getDistricts();
    const districtByBuilding = this.districtByBuildingScratch;
    districtByBuilding.clear();

    const prioritized = this.prioritizedScratch;
    prioritized.length = 0;

    for (let index = 0; index < buildings.length; index++) {
      const building = buildings[index];
      const capacity = this.getCapacity(building);
      const target = this.ensureTarget(building, capacity);
      const workers = workersByBuilding.get(building);
      const workerCount = workers ? workers.length : 0;
      const district = matchWorkplaceDistrict(building.x, building.y, districts);
      districtByBuilding.set(building, district);
      const decision = this.evaluateBuilding(building, workerCount, target, district, priorityContext);
      prioritized.push({ building, index, target, decision });
    }

    prioritized.sort((a, b) => {
      if (b.decision.priorityScore !== a.decision.priorityScore) {
        return b.decision.priorityScore - a.decision.priorityScore;
      }
      return a.index - b.index;
    });

    for (let e = 0; e < prioritized.length; e++) {
      const { building, target, decision } = prioritized[e];
      let workers = workersByBuilding.get(building);
      const currentCount = workers ? workers.length : 0;
      const needed = decision.deferHiring ? 0 : Math.max(0, target - currentCount);

      for (let i = 0; i < needed && idle.length > 0; i++) {
        const nearestIndex = this.findNearestWorkerIndex(idle, building);
        const worker = idle[nearestIndex];
        const lastIdx = idle.length - 1;
        if (nearestIndex !== lastIdx) {
          idle[nearestIndex] = idle[lastIdx];
        }
        idle.pop();

        this.scene.villagerSystem.assignJob(worker, building);
        if (worker.jobBuilding === building) {
          if (!workers) {
            workers = this.acquireWorkerList();
            workersByBuilding.set(building, workers);
          }
          workers.push(worker);
          villagerScan.assignedCount++;
        }
      }

      // Keep the old EconomySystem's production/vacancy checks compatible.
      building.setData('assignedWorker', workers && workers.length > 0 ? workers[0] : undefined);
    }

    prioritized.length = 0;
    idle.length = 0;
    this.publishSnapshot(forceSnapshot, {
      buildingScan,
      villagerScan,
      priorityContext,
      districts,
      districtByBuilding,
    });
    districtByBuilding.clear();
  }

  public publishSnapshot(force = false, precomputed?: PrecomputedSnapshotContext): void {
    if (this.destroyed) return;
    const snapshot = this.createSnapshot(precomputed);
    const key = buildSnapshotKey(snapshot);
    if (!force && key === this.lastSnapshotKey) return;
    this.lastSnapshotKey = key;
    this.scene.game.events.emit(WORKFORCE_EVENTS.SNAPSHOT, snapshot);
  }

  private handleSnapshotRequest(): void {
    if (this.destroyed) return;
    this.publishSnapshot(true);
  }

  public focusBuilding(buildingId: string): boolean {
    if (this.destroyed || !buildingId) return false;
    const building = this.findWorkBuildingById(buildingId);
    const cam = this.scene.cameras?.main;
    if (!building || !cam?.centerOn) return false;

    if (!Number.isFinite(building.x) || !Number.isFinite(building.y)) return false;
    const rawH = this.scene.terrainSystem?.getHeightAt?.(building.x, building.y) ?? 0;
    const h = Number.isFinite(rawH) ? rawH : 0;
    const iso = toIsoElevInto(this.isoScratch, building.x, building.y, h);
    if (!Number.isFinite(iso.x) || !Number.isFinite(iso.y)) return false;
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

  public getMilitiaLevyStatus(
    precomputed?: { villagerCount: number; hasStronghold: boolean },
  ): MilitiaLevyStatus {
    const ext = this.scene as LivingCityWorkforceScene;
    const snap = ext.gameState?.getSnapshot?.();
    const villagerCount = precomputed
      ? precomputed.villagerCount
      : this.countPlayerVillagers();
    const hasStronghold = precomputed
      ? precomputed.hasStronghold
      : this.findMilitiaStronghold() !== null;
    const resources = snap?.resources ?? this.scene.resources;
    const food = Number(resources?.food ?? 0);
    const wood = Number(resources?.wood ?? 0);
    const rawGameTimeMs = Number((this.scene as MainScene & { gameTime?: number }).gameTime ?? 0);
    const gameTimeMs = Number.isFinite(rawGameTimeMs) ? rawGameTimeMs : 0;

    return evaluateMilitiaLevyStatus({
      villagerCount,
      food,
      wood,
      hasStronghold,
      gameTimeMs,
      lastLevyAtMs: this.lastMilitiaLevyAtMs,
    });
  }

  public callMilitiaLevy(): boolean {
    if (this.destroyed) return false;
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
      const currentFood = Number.isFinite(this.scene.resources.food) ? this.scene.resources.food : 0;
      const currentWood = Number.isFinite(this.scene.resources.wood) ? this.scene.resources.wood : 0;
      this.scene.resources.food = Math.max(0, currentFood - MILITIA_LEVY_FOOD_COST);
      this.scene.resources.wood = Math.max(0, currentWood - MILITIA_LEVY_WOOD_COST);
    }
    if (typeof this.scene.happiness === 'number' && Number.isFinite(this.scene.happiness)) {
      this.scene.happiness = Math.max(0, this.scene.happiness - MILITIA_LEVY_HAPPINESS_PENALTY);
    }

    const rawLevyTime = Number((this.scene as MainScene & { gameTime?: number }).gameTime ?? 0);
    this.lastMilitiaLevyAtMs = Number.isFinite(rawLevyTime) ? rawLevyTime : 0;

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

    this.reconcile(true);
    this.scene.economySystem.updateStats?.();
    return true;
  }

  private findMilitiaStronghold(): MilitiaStrongholdCandidate<WorkBuilding> | null {
    const candidates = this.militiaStrongholdCandidatesScratch;
    candidates.length = 0;
    const allBuildings = this.scene.buildings.getChildren() as WorkBuilding[];
    for (let i = 0; i < allBuildings.length; i++) {
      const candidate = allBuildings[i];
      if (candidate.getData('owner') !== 0) continue;
      if (!isAliveBuilding(candidate)) continue;
      if (!Number.isFinite(candidate.x) || !Number.isFinite(candidate.y)) continue;
      const type = candidate.getData('def')?.type as BuildingType | undefined;
      if (type !== BuildingType.TOWN_CENTER && type !== BuildingType.CASTLE) continue;
      candidates.push({ building: candidate, type, x: candidate.x, y: candidate.y });
    }
    const selected = selectMilitiaStronghold(candidates);
    candidates.length = 0;
    return selected;
  }

  private pickMilitiaRecruit(): VillagerData | null {
    const villagerScan = this.scanPlayerVillagers();
    const { villagers, workersByBuilding } = villagerScan;
    if (villagers.length === 0) return null;

    const priorityContext = this.buildPriorityContext(villagers.length);
    const districts = this.getDistricts();
    const scoreCache = this.scoreCacheScratch;
    scoreCache.clear();
    const candidates = this.militiaRecruitCandidatesScratch;
    candidates.length = 0;

    for (let i = 0; i < villagers.length; i++) {
      const villager = villagers[i];
      const job = villager.jobBuilding as WorkBuilding | undefined;
      if (!job) {
        candidates.push({ villager, isIdle: true, workplacePriorityScore: 0 });
        continue;
      }
      let score = scoreCache.get(job);
      if (score === undefined) {
        const capacity = this.getCapacity(job);
        const target = this.ensureTarget(job, capacity);
        const workerCount = workersByBuilding.get(job)?.length ?? 0;
        const district = matchWorkplaceDistrict(job.x, job.y, districts);
        score = this.evaluateBuilding(job, workerCount, target, district, priorityContext).priorityScore;
        scoreCache.set(job, score);
      }
      candidates.push({ villager, isIdle: false, workplacePriorityScore: score });
    }

    scoreCache.clear();
    const selected = selectMilitiaRecruit(candidates);
    candidates.length = 0;
    return selected;
  }

  private handleSetTarget(payload: { buildingId?: string; target?: number }): void {
    if (this.destroyed || !payload?.buildingId || !Number.isFinite(payload.target)) return;

    const building = this.findWorkBuildingById(payload.buildingId);
    if (!building) return;

    const capacity = this.getCapacity(building);
    const target = Phaser.Math.Clamp(Math.round(payload.target as number), 0, capacity);
    this.targets.set(building, target);
    building.setData('workforceTarget', target);
    this.reconcile();
    this.scene.economySystem.updateStats?.();
  }

  private buildPriorityContext(playerVillagerCount?: number): WorkforcePriorityContext {
    const ext = this.scene as LivingCityWorkforceScene;
    const snap = ext.gameState?.getSnapshot?.();
    const season = snap?.currentSeason ?? this.scene.currentSeason;
    const foodStockpile = snap?.resources?.food ?? this.scene.resources?.food;
    const populationCount =
      snap?.population
      ?? playerVillagerCount
      ?? this.countPlayerVillagers();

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
    const hpRatio = Number.isFinite(hp) && Number.isFinite(maxHp) && maxHp > 0
      ? Math.max(0, Math.min(1, hp / maxHp))
      : 1;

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

  private createSnapshot(precomputed?: PrecomputedSnapshotContext): WorkforceSnapshot {
    const buildingScan = precomputed?.buildingScan ?? this.scanPlayerBuildings();
    const villagerScan = precomputed?.villagerScan ?? this.scanPlayerVillagers();
    const buildings = buildingScan.workBuildings;
    const { villagers, workersByBuilding, assignedCount } = villagerScan;
    const priorityContext = precomputed?.priorityContext ?? this.buildPriorityContext(villagers.length);
    const districts = precomputed?.districts ?? this.getDistricts();

    const indexedRows = this.indexedRowsScratch;
    indexedRows.length = 0;
    let totalSlots = 0;
    let enabledSlots = 0;
    let filledSlots = 0;

    for (let index = 0; index < buildings.length; index++) {
      const building = buildings[index];
      const capacity = this.getCapacity(building);
      const target = this.ensureTarget(building, capacity);
      const workerCount = workersByBuilding.get(building)?.length ?? 0;
      const filled = Math.min(capacity, workerCount);
      const def = building.getData('def');
      const type = String(def?.type ?? 'Workplace');
      const efficiencyPct = target <= 0
        ? 0
        : Math.round((Math.min(filled, target) / target) * 100);
      const acceptedResources = getAcceptedResources(type);
      const district = precomputed?.districtByBuilding
        ? precomputed.districtByBuilding.get(building)
        : matchWorkplaceDistrict(building.x, building.y, districts);
      const decision = this.evaluateBuilding(building, filled, target, district, priorityContext);

      totalSlots += capacity;
      enabledSlots += target;
      filledSlots += Math.min(filled, target);

      const row: WorkforceBuildingSnapshot = {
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
      };
      indexedRows.push({ row, index });
    }

    indexedRows.sort((a, b) => {
      const rankA = TIER_RANK[a.row.priorityTier ?? 'normal'];
      const rankB = TIER_RANK[b.row.priorityTier ?? 'normal'];
      if (rankA !== rankB) return rankA - rankB;
      return a.index - b.index;
    });

    const orderedRows = new Array<WorkforceBuildingSnapshot>(indexedRows.length);
    for (let i = 0; i < indexedRows.length; i++) {
      orderedRows[i] = indexedRows[i].row;
    }
    indexedRows.length = 0;

    return {
      totalVillagers: villagers.length,
      assignedVillagers: assignedCount,
      idleVillagers: Math.max(0, villagers.length - assignedCount),
      filledSlots,
      openSlots: Math.max(0, enabledSlots - filledSlots),
      enabledSlots,
      totalSlots,
      workforceFocus: this.workforceFocus,
      militiaLevy: this.getMilitiaLevyStatus({
        villagerCount: villagers.length,
        hasStronghold: buildingScan.hasStronghold,
      }),
      buildings: orderedRows,
    };
  }

  private acquireWorkerList(): VillagerData[] {
    return this.workerListPool.pop() ?? [];
  }

  private resetWorkersByBuildingScratch(): void {
    const pool = this.workerListPool;
    const maxPool = StrongholdWorkforceSystem.MAX_POOLED_WORKER_LISTS;
    for (const list of this.workersByBuildingScratch.values()) {
      list.length = 0;
      if (pool.length < maxPool) {
        pool.push(list);
      }
    }
    this.workersByBuildingScratch.clear();
  }

  private scanPlayerBuildings(): PlayerBuildingScan {
    const allBuildings = this.scene.buildings.getChildren() as WorkBuilding[];
    const workBuildings = this.workBuildingsScratch;
    const bonfires = this.bonfiresScratch;
    workBuildings.length = 0;
    bonfires.length = 0;
    let hasStronghold = false;

    for (let i = 0; i < allBuildings.length; i++) {
      const candidate = allBuildings[i];
      if (candidate.getData('owner') !== 0) continue;
      if (!isAliveBuilding(candidate)) continue;
      const def = candidate.getData('def');
      const type = def?.type as BuildingType | undefined;

      if (type === BuildingType.BONFIRE) {
        bonfires.push(candidate);
      }

      if (
        (type === BuildingType.TOWN_CENTER || type === BuildingType.CASTLE) &&
        Number.isFinite(candidate.x) &&
        Number.isFinite(candidate.y)
      ) {
        hasStronghold = true;
      }

      if (this.getCapacity(candidate) > 0) {
        workBuildings.push(candidate);
      }
    }

    return { workBuildings, bonfires, hasStronghold };
  }

  private findWorkBuildingById(buildingId: string): WorkBuilding | undefined {
    const allBuildings = this.scene.buildings.getChildren() as WorkBuilding[];
    for (let i = 0; i < allBuildings.length; i++) {
      const candidate = allBuildings[i];
      if (candidate.getData('owner') !== 0) continue;
      if (!isAliveBuilding(candidate)) continue;
      if (this.getCapacity(candidate) <= 0) continue;
      if (this.getBuildingId(candidate) === buildingId) {
        return candidate;
      }
    }
    return undefined;
  }

  private scanPlayerVillagers(): PlayerVillagerScan {
    const allVillagers = this.scene.villagerSystem.getAllVillagers();
    const villagers = this.villagersScratch;
    villagers.length = 0;
    this.resetWorkersByBuildingScratch();
    const workersByBuilding = this.workersByBuildingScratch;
    let assignedCount = 0;

    for (let i = 0; i < allVillagers.length; i++) {
      const villager = allVillagers[i];
      if (villager.owner !== 0) continue;
      villagers.push(villager);
      const job = villager.jobBuilding as WorkBuilding | undefined;
      if (job) {
        assignedCount++;
        let list = workersByBuilding.get(job);
        if (!list) {
          list = this.acquireWorkerList();
          workersByBuilding.set(job, list);
        }
        list.push(villager);
      }
    }

    return { villagers, workersByBuilding, assignedCount };
  }

  private countPlayerVillagers(): number {
    const allVillagers = this.scene.villagerSystem.getAllVillagers();
    let count = 0;
    for (let i = 0; i < allVillagers.length; i++) {
      if (allVillagers[i].owner === 0) count++;
    }
    return count;
  }

  private getCapacity(building: WorkBuilding): number {
    const def = building.getData('def');
    // Gold gathering is already implemented as a Town Center anchored villager
    // job. Surface that legacy job as a real workforce slot instead of letting
    // gold production bypass the management model.
    if (def?.type === BuildingType.TOWN_CENTER) return 1;
    const rawNeeds = Number(def?.workerNeeds ?? 0);
    return Number.isFinite(rawNeeds) && rawNeeds > 0 ? Math.floor(rawNeeds) : 0;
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

  private releaseWorker(villager: VillagerData, bonfires?: readonly WorkBuilding[]): void {
    const rally = this.findNearestBonfire(villager, bonfires);
    const targetX = rally && Number.isFinite(rally.x)
      ? rally.x
      : (Number.isFinite(villager.x) ? villager.x : 0);
    const targetY = rally && Number.isFinite(rally.y)
      ? rally.y
      : (Number.isFinite(villager.y) ? villager.y : 0);
    this.scene.villagerSystem.sendToRallyPoint(villager, targetX, targetY);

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

  private findNearestBonfire(
    villager: VillagerData,
    precomputedBonfires?: readonly WorkBuilding[],
  ): WorkBuilding | undefined {
    let nearest: WorkBuilding | undefined;
    let bestDistance = Number.POSITIVE_INFINITY;

    const hasFiniteVillager = Number.isFinite(villager.x) && Number.isFinite(villager.y);
    if (precomputedBonfires) {
      for (let i = 0; i < precomputedBonfires.length; i++) {
        const candidate = precomputedBonfires[i];
        if (!Number.isFinite(candidate.x) || !Number.isFinite(candidate.y)) continue;
        if (!hasFiniteVillager) return candidate;
        const distance = Phaser.Math.Distance.Squared(villager.x, villager.y, candidate.x, candidate.y);
        if (Number.isFinite(distance) && distance < bestDistance) {
          bestDistance = distance;
          nearest = candidate;
        }
      }
      return nearest;
    }

    const allBuildings = this.scene.buildings.getChildren() as WorkBuilding[];
    for (let i = 0; i < allBuildings.length; i++) {
      const candidate = allBuildings[i];
      if (candidate.getData('owner') !== villager.owner) continue;
      if (!isAliveBuilding(candidate)) continue;
      if (candidate.getData('def')?.type !== BuildingType.BONFIRE) continue;
      if (!Number.isFinite(candidate.x) || !Number.isFinite(candidate.y)) continue;
      if (!hasFiniteVillager) return candidate;
      const distance = Phaser.Math.Distance.Squared(villager.x, villager.y, candidate.x, candidate.y);
      if (Number.isFinite(distance) && distance < bestDistance) {
        bestDistance = distance;
        nearest = candidate;
      }
    }

    return nearest;
  }

  private findNearestWorkerIndex(villagers: VillagerData[], building: WorkBuilding): number {
    if (!Number.isFinite(building.x) || !Number.isFinite(building.y)) return 0;
    let bestIndex = 0;
    let bestDistance = Number.POSITIVE_INFINITY;

    for (let i = 0; i < villagers.length; i++) {
      const villager = villagers[i];
      if (!Number.isFinite(villager.x) || !Number.isFinite(villager.y)) continue;
      const distance = Phaser.Math.Distance.Squared(villager.x, villager.y, building.x, building.y);
      if (Number.isFinite(distance) && distance < bestDistance) {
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
    const live = this.liveBuildingScratch;
    live.clear();
    for (let i = 0; i < current.length; i++) {
      live.add(current[i]);
    }
    for (const building of this.targets.keys()) {
      if (!live.has(building)) this.targets.delete(building);
    }
    live.clear();
  }
}
