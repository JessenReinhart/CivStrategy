/* eslint-disable @typescript-eslint/no-explicit-any */
import { MainScene } from '../MainScene';
import { toIso } from '../utils/iso';
import { sanitizeTrainQueue, type TrainJob } from './TrainingQueue';
import { sanitizeControlGroups, type SerializedControlGroup } from './controlGroups';
import { isWorkforceFocusPolicy, type WorkforceFocusPolicy } from '../runtime/WorkforcePriorityModel';
import type { SerializedExploredMemory } from '../utils/fogExploredMemory';
import { syncHealthBar, BUILDING_DAMAGE_WARNING_RATIO } from '../healthBar';
import {
  SaveGame, SerializedUnit, SerializedBuilding, SerializedAIState,
  UnitType, UnitState, BuildingType, Age,
  MapSize, FactionType, MapPreset, TechId, UnitStance, FormationType,
} from '../../types';

export const SAVE_KEY = 'civstrategy-save';
export const PENDING_LOAD_KEY = 'civstrategy-pending-load';

const SAVE_VERSION = 1;

type SerializedBuildingWithWaypoint = SerializedBuilding & {
  waypoint?: { x: number; y: number };
};
type SerializedBuildingRuntimeState = SerializedBuildingWithWaypoint & {
  constructionComplete?: boolean;
  constructionRemainingMs?: number;
  workforceTarget?: number;
  /** Player building had an active manual repair when saved. */
  repairing?: boolean;
  /** Barracks production queue; remainingMs is game-time so it survives reload. */
  trainQueue?: TrainJob[];
};

type VillagerCarryType = 'wood' | 'food' | 'gold';
type SerializedVillagerJobBuilding = {
  type: BuildingType;
  x: number;
  y: number;
};
type SerializedVillagerJobGoldMine = {
  x: number;
  y: number;
};
type SerializedVillagerUnit = SerializedUnit & {
  carryAmount?: number;
  carryType?: VillagerCarryType | null;
  jobBuilding?: SerializedVillagerJobBuilding;
  jobGoldMine?: SerializedVillagerJobGoldMine;
};
type SerializedUnitWithCommandToggles = SerializedUnit & {
  holdGround?: boolean;
  skirmishMode?: boolean;
  guardMode?: boolean;
  runMode?: boolean;
};
type RestoredVillager = {
  villager: any;
  saved: SerializedVillagerUnit;
};

type SerializedGoldMineState = {
  x: number;
  y: number;
  goldRemaining: number;
  isDepleted: boolean;
  isChopped: boolean;
  depletedAt?: number;
};

export interface SerializedCameraViewport {
  x: number;
  y: number;
  zoom: number;
}

const CAMERA_MIN_ZOOM = 0.5;
const CAMERA_MAX_ZOOM = 2;

type SaveGameWithResourceNodes = SaveGame & {
  resourceNodes?: {
    goldMines: SerializedGoldMineState[];
  };
  controlGroups?: SerializedControlGroup[];
  camera?: SerializedCameraViewport;
  fogExplored?: SerializedExploredMemory;
  workforceFocus?: WorkforceFocusPolicy;
  formationLocked?: boolean;
  runModeDefault?: boolean;
};

const VILLAGER_CARRY_TYPES = new Set<VillagerCarryType>(['wood', 'food', 'gold']);
const VILLAGER_TRANSIENT_STATES = new Set<UnitState>([
  UnitState.MOVING_TO_WORK,
  UnitState.WORKING,
  UnitState.GATHERING,
  UnitState.CARRYING,
  UnitState.MOVING_TO_RALLY,
]);
const VALID_UNIT_TYPES: ReadonlySet<string> = new Set(Object.values(UnitType));
const VALID_BUILDING_TYPES: ReadonlySet<string> = new Set(Object.values(BuildingType));
const VALID_FORMATIONS: ReadonlySet<string> = new Set(Object.values(FormationType));
const VALID_STANCES: ReadonlySet<string> = new Set(Object.values(UnitStance));

const COORD_BUCKET_OFFSET = 100000;
const COORD_BUCKET_STRIDE = 200000;

function coordBucketKey(rx: number, ry: number): number {
  return (rx + COORD_BUCKET_OFFSET) * COORD_BUCKET_STRIDE + (ry + COORD_BUCKET_OFFSET);
}

function indexByRoundedCoord<T extends { x: number; y: number }>(items: readonly T[]): Map<number, T[]> {
  const buckets = new Map<number, T[]>();
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!isFiniteNumber(item.x) || !isFiniteNumber(item.y)) continue;
    const key = coordBucketKey(Math.round(item.x), Math.round(item.y));
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = [];
      buckets.set(key, bucket);
    }
    bucket.push(item);
  }
  return buckets;
}

function findNearCoord<T extends { x: number; y: number }>(
  buckets: Map<number, T[]>,
  targetX: number,
  targetY: number,
  predicate?: (candidate: T) => boolean,
): T | null {
  if (!isFiniteNumber(targetX) || !isFiniteNumber(targetY)) return null;
  const rx = Math.round(targetX);
  const ry = Math.round(targetY);
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const bucket = buckets.get(coordBucketKey(rx + dx, ry + dy));
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        const candidate = bucket[i];
        if (
          Math.abs(candidate.x - targetX) <= 0.5
          && Math.abs(candidate.y - targetY) <= 0.5
          && (!predicate || predicate(candidate))
        ) {
          return candidate;
        }
      }
    }
  }
  return null;
}

/**
 * Villager work/navigation states depend on runtime-only references such as a
 * path, jobBuilding, targetResource, or rallyPoint. Those references are not
 * part of the save format, so restoring the state without them can leave the
 * villager pathless and stuck. Restart those states from IDLE after a round
 * trip while preserving states that do not require transient work context.
 */
export function normalizeVillagerStateForSaveLoad(state: UnitState): UnitState {
  return VILLAGER_TRANSIENT_STATES.has(state) ? UnitState.IDLE : state;
}

function readSerializedVillagerCarry(unit: SerializedUnit): { amount: number; type: VillagerCarryType | null } {
  const saved = unit as SerializedVillagerUnit;
  const amount = typeof saved.carryAmount === 'number' && Number.isFinite(saved.carryAmount) && saved.carryAmount > 0
    ? saved.carryAmount
    : 0;
  const type = saved.carryType && VILLAGER_CARRY_TYPES.has(saved.carryType)
    ? saved.carryType
    : null;
  return amount > 0 && type ? { amount, type } : { amount: 0, type: null };
}

function clampCameraZoom(zoom: number): number {
  return Math.min(CAMERA_MAX_ZOOM, Math.max(CAMERA_MIN_ZOOM, zoom));
}

/**
 * Captures the camera center in world coordinates matching Phaser's
 * `Camera.centerOn(x, y)` inverse (`scroll + size / 2`) so the saved viewport
 * is exact even before a render frame refreshes `midPoint`.
 */
function captureCameraViewport(camera: unknown): SerializedCameraViewport | undefined {
  if (!isRecord(camera)) return undefined;
  let x: number | undefined;
  let y: number | undefined;

  if (
    isFiniteNumber(camera.scrollX)
    && isFiniteNumber(camera.scrollY)
    && isFiniteNumber(camera.width)
    && isFiniteNumber(camera.height)
  ) {
    x = camera.scrollX + camera.width * 0.5;
    y = camera.scrollY + camera.height * 0.5;
  } else if (isRecord(camera.midPoint) && isFiniteNumber(camera.midPoint.x) && isFiniteNumber(camera.midPoint.y)) {
    x = camera.midPoint.x;
    y = camera.midPoint.y;
  }

  if (x === undefined || y === undefined) return undefined;
  const rawZoom = isFiniteNumber(camera.zoom) && camera.zoom > 0 ? camera.zoom : 1;
  return { x, y, zoom: clampCameraZoom(rawZoom) };
}

/** Untrusted save data: reject non-finite coordinates and clamp zoom to input bounds. */
export function sanitizeCameraViewport(raw: unknown): SerializedCameraViewport | null {
  if (!isRecord(raw)) return null;
  if (!isFiniteNumber(raw.x) || !isFiniteNumber(raw.y) || !isFiniteNumber(raw.zoom) || raw.zoom <= 0) {
    return null;
  }
  return {
    x: raw.x,
    y: raw.y,
    zoom: clampCameraZoom(raw.zoom),
  };
}

// ─── Serialize ──────────────────────────────────────────────────────────

export function serializeGame(scene: MainScene): SaveGame {
  const { units, unitIndexMap } = serializeUnits(scene);
  const controlGroups = serializeControlGroups(scene, unitIndexMap);
  const camera = captureCameraViewport(scene.cameras?.main);
  const save: SaveGameWithResourceNodes = {
    version: SAVE_VERSION,
    timestamp: Date.now(),
    // Init params
    faction: scene.faction,
    enemyFaction: scene.enemyFaction,
    mapMode: scene.mapMode,
    mapSize: getMapSizeFromDimensions(scene.mapWidth, scene.mapHeight),
    fowEnabled: scene.isFowEnabled,
    peacefulMode: scene.peacefulMode,
    treatyLength: scene.treatyLength / 60000, // convert ms back to minutes
    aiDisabled: scene.aiDisabled,
    mapSeed: scene.mapSeed,
    mapPreset: scene.mapPreset,
    // Runtime state
    gameTime: scene.gameTime,
    currentAge: scene.currentAge,
    ageProgress: scene.ageProgress,
    isAdvancing: scene.isAdvancing,
    nextAge: scene.nextAge,
    currentSeason: scene.currentSeason,
    seasonTimer: (scene as any).seasonTimer ?? 0,
    resources: { ...scene.resources },
    population: scene.population,
    happiness: scene.happiness,
    gameSpeed: scene.gameSpeed,
    taxRate: scene.taxRate,
    bloomIntensity: scene.bloomIntensity,
    ...(scene.unitSystem?.currentFormation ? { currentFormation: scene.unitSystem.currentFormation } : {}),
    ...(scene.unitSystem?.currentStance ? { currentStance: scene.unitSystem.currentStance } : {}),
    ...(scene.unitSystem?.formationLocked ? { formationLocked: true } : {}),
    ...(scene.unitSystem?.runModeDefault ? { runModeDefault: true } : {}),
    // Entities
    units,
    buildings: serializeBuildings(scene),
    resourceNodes: serializeResourceNodes(scene),
    ...(controlGroups.length > 0 ? { controlGroups } : {}),
    ...(camera ? { camera } : {}),
    ...(() => { const explored = scene.fogOfWar?.serializeExplored?.(); return explored ? { fogExplored: explored } : {}; })(),
    ...(() => { const names = ((scene as any).systems?.emergentDistrictSystem ?? (scene as any).emergentDistrictSystem)?.getCustomNames?.(); return names && Object.keys(names).length > 0 ? { districtCustomNames: names } : {}; })(),
    ...(() => { const sNames = ((scene as any).systems?.emergentDistrictSystem ?? (scene as any).emergentDistrictSystem)?.getCustomSettlementNames?.(); return sNames && Object.keys(sNames).length > 0 ? { settlementCustomNames: sNames } : {}; })(),
    ...(() => { const roads = scene.terrainSystem?.emergentRoads?.serializeState?.(); return roads && roads.cells.length > 0 ? { emergentRoads: roads } : {}; })(),
    ...(() => { const logistics = ((scene as any).systems?.logisticsCartSystem ?? (scene as any).logisticsCartSystem)?.serializeState?.(scene.gameTime); return logistics && (logistics.totalDeliveries > 0 || logistics.totalRaids > 0 || logistics.disruptedRoutes.length > 0) ? { logisticsState: logistics } : {}; })(),
    ...(() => { const casualties = scene.economySystem?.getRecentMilitaryCasualties?.() ?? 0; return Number.isFinite(casualties) && casualties > 0 ? { recentMilitaryCasualties: casualties } : {}; })(),
    ...(() => { const focus = (scene as any).workforceSystem?.getWorkforceFocus?.(); return isWorkforceFocusPolicy(focus) && focus !== 'balanced' ? { workforceFocus: focus } : {}; })(),
    ...(() => { const bell = (scene as any).villagerSystem?.isTownBellActive?.(0); return bell === true ? { townBellActive: true } : {}; })(),
    // Research
    research: serializeResearch(scene),
    // AI
    aiState: serializeAIState(scene),
    // Victory
    dominanceProgress: scene.dominanceProgress,
    playerTerritoryPercent: scene.playerTerritoryPercent,
    gameResult: scene.gameResult,
    victoryType: scene.victoryType,
  };
  return save;
}

function serializeUnits(scene: MainScene): { units: SerializedUnit[]; unitIndexMap: Map<unknown, number> } {
  const units: SerializedUnitWithCommandToggles[] = [];
  const unitIndexMap = new Map<unknown, number>();

  // Military units from scene.units group
  for (const child of scene.units.getChildren()) {
    const u = child as any;
    if (u.active === false) continue;
    const type: UnitType | undefined = u.getData('unitType') ?? u.unitType;
    if (!type || type === UnitType.ANIMAL) continue;
    const hp: number = u.getData('hp') ?? 0;
    if (hp <= 0) continue;
    unitIndexMap.set(u, units.length);
    units.push({
      type,
      owner: u.getData('owner') ?? 0,
      x: u.x,
      y: u.y,
      hp,
      maxHp: u.getData('maxHp') ?? hp,
      state: (u.state as UnitState) ?? UnitState.IDLE,
      stance: normalizeStance(u.getData('stance')),
      formation: normalizeFormation(u.getData('formation')),
      ...(u.getData('holdGround') === true ? { holdGround: true } : {}),
      ...(u.getData('skirmishMode') === true ? { skirmishMode: true } : {}),
      ...(u.getData('guardMode') === true ? { guardMode: true } : {}),
      ...(u.getData('runMode') === true ? { runMode: true } : {}),
    });
  }

  // Paths and resource targets are runtime-only, but workforce ownership and
  // already-gathered cargo are durable economy state. Persist the assigned
  // building locator for ordinary workers as well as carrying villagers so a
  // load restores the same productive relationship before opportunistic jobs.
  const villagers = scene.villagerSystem?.getAllVillagers() ?? [];
  for (const v of villagers) {
    const carryAmount = Number.isFinite(v.carryAmount) && v.carryAmount > 0 ? v.carryAmount : 0;
    const carryType = carryAmount > 0 && v.carryType ? v.carryType : null;
    const jobDef = v.jobBuilding?.getData?.('def');
    const jobImage = v.jobBuilding ? v.jobBuilding as Phaser.GameObjects.Image : null;
    const isGoldMine = jobImage?.getData?.('isGoldMine') === true;
    const jobBuilding = jobImage && jobDef?.type
      ? {
        type: jobDef.type as BuildingType,
        x: jobImage.x,
        y: jobImage.y,
      }
      : undefined;
    const jobGoldMine = jobImage && isGoldMine && isFiniteNumber(jobImage.x) && isFiniteNumber(jobImage.y)
      ? {
        x: jobImage.x,
        y: jobImage.y,
      }
      : undefined;
    units.push({
      type: UnitType.VILLAGER,
      owner: v.owner,
      x: v.x,
      y: v.y,
      hp: 100,
      maxHp: 100,
      state: carryType ? UnitState.CARRYING : normalizeVillagerStateForSaveLoad(v.state),
      stance: UnitStance.HOLD,
      carryAmount,
      carryType,
      jobBuilding,
      jobGoldMine,
    } as SerializedVillagerUnit);
  }

  return { units, unitIndexMap };
}

function serializeControlGroups(
  scene: MainScene,
  unitIndexMap: Map<unknown, number>,
): SerializedControlGroup[] {
  const entries = (scene.inputManager as { getControlGroupEntries?: () => Array<{ slot: number; members: unknown[] }> } | undefined)
    ?.getControlGroupEntries?.() ?? [];
  const result: SerializedControlGroup[] = [];
  for (const { slot, members } of entries) {
    const unitIndices: number[] = [];
    const seen = new Set<number>();
    for (const member of members) {
      const idx = unitIndexMap.get(member);
      if (idx === undefined || seen.has(idx)) continue;
      seen.add(idx);
      unitIndices.push(idx);
    }
    if (unitIndices.length > 0) {
      result.push({ slot, unitIndices });
    }
  }
  return result;
}

function serializeBuildings(scene: MainScene): SerializedBuilding[] {
  const buildings: SerializedBuilding[] = [];
  for (const child of scene.buildings.getChildren()) {
    const b = child as any;
    if (b.active === false) continue;
    const def = b.getData('def');
    if (!def) continue;
    const hp: number = b.getData('hp') ?? 0;
    if (hp <= 0) continue;
    const waypoint = def.type === BuildingType.BARRACKS
      ? b.getData('waypoint') as { x: number; y: number } | undefined
      : undefined;
    const workforceTarget = b.getData('workforceTarget');
    const constructionComplete = b.getData('constructionComplete');
    const constructionCompletesAt = b.getData('constructionCompletesAt');
    const isUnfinishedPlayerHouse = def.type === BuildingType.HOUSE
      && (b.getData('owner') ?? 0) === 0
      && constructionComplete === false;
    const constructionRemainingMs = isUnfinishedPlayerHouse
      && typeof constructionCompletesAt === 'number'
      && Number.isFinite(constructionCompletesAt)
      ? Math.max(0, constructionCompletesAt - scene.gameTime)
      : undefined;
    buildings.push({
      type: def.type as BuildingType,
      owner: b.getData('owner') ?? 0,
      x: b.x,
      y: b.y,
      hp,
      maxHp: b.getData('maxHp') ?? hp,
      workers: b.getData('workers') ?? 0,
      garrison: def.type === BuildingType.CASTLE ? (b.getData('garrison') ?? {}) : undefined,
      waypoint: waypoint ? { x: waypoint.x, y: waypoint.y } : undefined,
      workforceTarget: typeof workforceTarget === 'number' && Number.isFinite(workforceTarget)
        ? workforceTarget
        : undefined,
      constructionComplete: isUnfinishedPlayerHouse ? false : undefined,
      constructionRemainingMs,
      repairing: b.getData('repairing') === true ? true : undefined,
      trainQueue: def.type === BuildingType.BARRACKS && (b.getData('owner') ?? 0) === 0
        && Array.isArray(b.getData('trainQueue')) && b.getData('trainQueue').length > 0
        ? (b.getData('trainQueue') as TrainJob[]).map((job) => ({ type: job.type, remainingMs: job.remainingMs }))
        : undefined,
    } as SerializedBuildingRuntimeState);
  }
  return buildings;
}

function serializeResourceNodes(scene: MainScene): SaveGameWithResourceNodes['resourceNodes'] {
  const goldMines: SerializedGoldMineState[] = [];
  const resourceNodes = scene.trees?.getChildren?.() ?? [];
  for (const child of resourceNodes) {
    const mine = child as any;
    if (!mine.getData?.('isGoldMine')) continue;
    const rawRemaining = mine.getData('goldRemaining');
    const goldRemaining = typeof rawRemaining === 'number' && Number.isFinite(rawRemaining)
      ? Math.max(0, rawRemaining)
      : 0;
    const rawDepletedAt = mine.getData('depletedAt');
    goldMines.push({
      x: mine.x,
      y: mine.y,
      goldRemaining,
      isDepleted: mine.getData('isDepleted') === true,
      isChopped: mine.getData('isChopped') === true,
      depletedAt: typeof rawDepletedAt === 'number' && Number.isFinite(rawDepletedAt)
        ? rawDepletedAt
        : undefined,
    });
  }
  return { goldMines };
}

function serializeResearch(scene: MainScene) {
  const rm = scene.researchManager;
  if (!rm) {
    return {
      completedPlayer: [] as TechId[],
      activePlayer: null,
      completedAI: [] as TechId[],
      activeAI: null,
    };
  }

  const playerSnap = rm.getSnapshot(0);
  const aiSnap = rm.getSnapshot(1);
  const activePlayer = rm.getActive(0);
  const activeAI = rm.getActive(1);

  return {
    completedPlayer: [...playerSnap.completed],
    activePlayer: activePlayer
      ? { techId: activePlayer.techId, remainingMs: activePlayer.remainingMs }
      : null,
    completedAI: [...aiSnap.completed],
    activeAI: activeAI
      ? { techId: activeAI.techId, remainingMs: activeAI.remainingMs }
      : null,
  };
}

function serializeAIState(scene: MainScene): SerializedAIState {
  const ai = scene.enemyAI;
  if (!ai) {
    return {
      personality: 'balanced',
      currentAge: Age.VILLAGE,
      ageProgress: 0,
      resources: { wood: 500, food: 500, gold: 500 },
      baseX: 200,
      baseY: 200,
      buildIndex: 0,
      selectedBlueprint: [],
      nextAttackTime: 0,
      lastEconomyTick: 0,
      lastBuildTick: 0,
      lastRecruitTick: 0,
      lastDefenseTick: 0,
      lastThreatCheck: 0,
      lastAttackTick: 0,
      lastTauntTime: 0,
      hasSpawnedStartingForest: false,
      personalityBonusBuildings: 0,
      aiCurrentAge: Age.VILLAGE,
      aiAgeProgress: 0,
      aiIsAdvancing: false,
    };
  }
  return ai.serializeState();
}

function getMapSizeFromDimensions(width: number, _height: number): MapSize {
  if (width <= 1024) return MapSize.SMALL;
  if (width <= 2048) return MapSize.MEDIUM;
  if (width <= 4096) return MapSize.LARGE;
  return MapSize.HUGE;
}

// ─── Deserialize ────────────────────────────────────────────────────────

export function deserializeGame(scene: MainScene, save: SaveGame): void {
  // Selection owns live Phaser object references. Release them before replacing
  // the world so post-load commands cannot target entities from the old session.
  scene.inputManager?.clearSelection();
  scene.inputManager?.deselectBuilding();
  // Exit active placement or demolish modes so pre-load cursors/ghosts cannot
  // carry over into the reloaded world.
  scene.buildingManager?.cancelBuildMode?.();
  if (scene.buildingManager?.isDemolishMode) {
    scene.buildingManager.toggleDemolishMode(false);
  }

  // 1. Destroy all existing entities
  destroyAllEntities(scene);

  // 2. Restore scalar state
  restoreScalarState(scene, save);

  // 3. Restore mutable finite resource nodes generated by the seeded world.
  // Older version-1 saves do not have this optional payload and keep the
  // generated defaults, preserving backward compatibility.
  restoreResourceNodes(scene, save);

  // 3b. Reload the shroud the player already lifted. The explored mask is
  // durable knowledge, so a continued game must not start over fully unknown.
  restoreExploredFog(scene, save);

  // 4. Restore research state
  restoreResearch(scene, save);

  // 5. Respawn buildings (before units, so pathfinder grid is correct)
  respawnBuildings(scene, save);
  // Territory borders and effect rings are cached until dirtied; mark dirty so
  // the reloaded building set redraws on the next frame.
  scene.buildingManager?.markTerritoryDirty?.();

  // Completed building spawns rebuild derived bonuses. Unfinished player Houses
  // are immediately returned to their saved construction state by respawnBuildings,
  // so their population payoff remains withheld across the round trip.
  scene.happiness = save.happiness;

  // 6. Restore AI state (after buildings are respawned so AI building array repopulates)
  restoreAIState(scene, save);
  // Re-evaluate deterministic age/corner house variants once all buildings and
  // faction ages are restored so reloaded cities match their pre-save layout.
  scene.entityFactory?.refreshHouseVariantsForOwner?.(0, save.currentAge);
  scene.entityFactory?.refreshHouseVariantsForOwner?.(1, save.aiState?.aiCurrentAge ?? save.currentAge);
  const restoredRoads = scene.terrainSystem?.emergentRoads?.restoreState?.(save.emergentRoads, save.currentAge) === true;
  if (!restoredRoads) {
    scene.terrainSystem?.updateEmergentRoads?.(save.gameTime ?? 0);
  }
  scene.entityFactory?.refreshRoadFacingBuildings?.();
  scene.entityFactory?.refreshConnectedWalls?.();
  // Restore logistics disruptions before recomputing districts/realm so raided satellite routes appear immediately.
  ((scene as any).systems?.logisticsCartSystem ?? (scene as any).logisticsCartSystem)?.restoreState?.(save.logisticsState, save.gameTime ?? 0);
  ((scene as any).systems?.emergentDistrictSystem ?? (scene as any).emergentDistrictSystem)?.restoreCustomNames?.(save.districtCustomNames);
  ((scene as any).systems?.emergentDistrictSystem ?? (scene as any).emergentDistrictSystem)?.restoreCustomSettlementNames?.(save.settlementCustomNames);
  // 7. Respawn units (after buildings and AI state)
  const { restoredVillagers, restoredUnitsByIndex } = respawnUnits(scene, save);

  // Military Phaser projections are normally synchronized during the simulation
  // frame, but load consumers can observe camera/input state before that frame.
  scene.squadSystem?.syncPositions();

  // Rebuild RTS control groups (or clear stale groups for legacy saves) so the
  // HUD ControlGroupBar and 1-9 hotkeys match the restored army immediately.
  restoreControlGroups(scene, save, restoredUnitsByIndex);

  // 8. Rebuild durable workforce ownership and restore settlement-wide focus
  // decree before ordinary assignment. This keeps saved worker/building
  // relationships stable while ensuring vacant slots obey the restored decree
  // without a redundant reconcile pass.
  reconnectVillagerJobs(scene, restoredVillagers);
  const savedFocus = (save as SaveGameWithResourceNodes).workforceFocus;
  (scene as any).workforceSystem?.setWorkforceFocus?.(
    isWorkforceFocusPolicy(savedFocus) ? savedFocus : 'balanced',
    { reconcile: false },
  );
  scene.economySystem?.assignJobs?.();

  // 9. Restore demographic casualty memory and recompute economy stats
  scene.economySystem?.setRecentMilitaryCasualties?.(save.recentMilitaryCasualties ?? 0);
  (scene as any).villagerSystem?.setTownBellActive?.(Boolean(save.townBellActive), 0, { silent: true });
  scene.economySystem?.updateStats();

  // 10. Restore saved camera viewport, falling back to map center for legacy saves.
  const savedCamera = sanitizeCameraViewport((save as SaveGameWithResourceNodes).camera);
  const mainCam = scene.cameras?.main;
  if (mainCam) {
    if (savedCamera) {
      mainCam.setZoom?.(savedCamera.zoom);
      mainCam.centerOn(savedCamera.x, savedCamera.y);
      const uiCam = (scene as any).uiCamera;
      if (uiCam) {
        uiCam.zoom = savedCamera.zoom;
        if (typeof uiCam.centerOn === 'function') {
          uiCam.centerOn(savedCamera.x, savedCamera.y);
        } else if (isFiniteNumber(mainCam.scrollX) && isFiniteNumber(mainCam.scrollY)) {
          uiCam.scrollX = mainCam.scrollX;
          uiCam.scrollY = mainCam.scrollY;
        }
      }
    } else {
      const center = getIsoCenter(scene);
      mainCam.centerOn(center.x, center.y);
    }
  }
}

function cleanupEntityAttachedVisuals(entity: any, isBuilding: boolean): void {
  if (typeof entity?.getData !== 'function') return;
  const clear = (key: string) => {
    if (typeof entity.setData === 'function') entity.setData(key, null);
  };

  const glowTween = entity.getData('glowTween');
  if (glowTween) {
    glowTween.stop?.();
    clear('glowTween');
  }
  const glowOverlays = entity.getData('glowOverlays');
  if (Array.isArray(glowOverlays)) {
    for (let i = 0; i < glowOverlays.length; i++) {
      glowOverlays[i]?.destroy?.();
    }
    clear('glowOverlays');
  }

  if (isBuilding) {
    const vacantIcon = entity.getData('vacantIcon');
    if (vacantIcon) {
      vacantIcon.destroy?.();
      clear('vacantIcon');
    }
    const noResIcon = entity.getData('noResIcon');
    if (noResIcon) {
      noResIcon.destroy?.();
      clear('noResIcon');
    }
    const wallStack = entity.getData('wallStack');
    if (wallStack) {
      wallStack.destroy?.();
      clear('wallStack');
    }
    const bonfireTween = entity.getData('bonfireTween');
    if (bonfireTween) {
      bonfireTween.stop?.();
      clear('bonfireTween');
    }
  } else {
    const vehicleStack = entity.getData('vehicleStack');
    if (vehicleStack) {
      vehicleStack.destroy?.();
      clear('vehicleStack');
    }
  }
}

function destroyAllEntities(scene: MainScene): void {
  // Destroy military units (including SquadSystem containers, pools, and banners)
  const unitChildren = [...scene.units.getChildren()];
  for (const child of unitChildren) {
    const u = child as any;
    scene.squadSystem?.destroySquad?.(u);
    cleanupEntityAttachedVisuals(u, false);
    // Clean up visual
    if (u.visual) {
      u.visual.destroy();
    }
    scene.unitSpatialHash?.remove?.(u);
    scene.units.remove(u, true, true);
  }

  // Destroy villagers
  const villagers = [...scene.villagerSystem.getAllVillagers()];
  for (const v of villagers) {
    scene.villagerSystem.destroyVillager(v);
  }

  // Gold mines live in scene.trees and persist across entity resets; clear any
  // stale worker reservation before reconnecting restored villagers.
  for (const child of scene.trees?.getChildren?.() ?? []) {
    const node = child as any;
    if (node.getData?.('isGoldMine') === true && node.getData?.('assignedWorker')) {
      node.setData('assignedWorker', null);
    }
  }

  // Destroy buildings (with pathfinder, spatial hash, and attached visual cleanup)
  const buildingsSpatialHash = (scene as any).buildingsSpatialHash as { remove?: (entity: any) => void } | undefined;
  const buildingChildren = [...scene.buildings.getChildren()];
  for (const child of buildingChildren) {
    const b = child as any;
    const def = b.getData?.('def');
    if (def) {
      scene.pathfinder?.markGrid?.(b.x, b.y, def.width, def.height, false);
    }
    buildingsSpatialHash?.remove?.(b);
    cleanupEntityAttachedVisuals(b, true);
    // Clean up visual container
    if (b.visual) {
      b.visual.destroy();
    }
    scene.buildings.remove(b, true, true);
  }
}

function restoreScalarState(scene: MainScene, save: SaveGame): void {
  scene.gameTime = save.gameTime;
  scene.currentAge = save.currentAge;
  scene.ageProgress = save.ageProgress;
  (scene as any).isAdvancing = save.isAdvancing;
  (scene as any).nextAge = save.nextAge;
  scene.currentSeason = save.currentSeason;
  (scene as any).seasonTimer = save.seasonTimer;
  scene.resources = { ...save.resources };
  scene.population = 0; // Will be rebuilt by spawning units
  scene.maxPopulation = 8; // Match MainScene.init(); buildings rebuild derived bonuses.
  scene.happiness = save.happiness;
  // Single source of truth for speed restore (T1): delegate to the scene's
  // setGameSpeed when present so physics/tween clocks stay in lockstep.
  // Fall back to the raw shape for lightweight deserialize tests.
  const restoredSpeed = Number.isFinite(save.gameSpeed) && save.gameSpeed > 0 ? save.gameSpeed : 1;
  if (typeof (scene as MainScene & { setGameSpeed?: (speed: number) => void }).setGameSpeed === 'function') {
    (scene as MainScene & { setGameSpeed: (speed: number) => void }).setGameSpeed(restoredSpeed);
  } else {
    scene.gameSpeed = restoredSpeed;
    // `gameSpeed` scales simulation dt. Arcade physics timeScale is the
    // reciprocal of the sim multiplier (clamped), while tweens use the direct
    // multiplier. Restore all clocks together so Continue cannot resume with a
    // mixed-speed world.
    if (scene.physics?.world) scene.physics.world.timeScale = 1 / Math.max(restoredSpeed, 0.1);
    if (scene.tweens) scene.tweens.timeScale = restoredSpeed;
  }
  scene.taxRate = save.taxRate ?? 0;
  scene.bloomIntensity = save.bloomIntensity ?? 1.0;
  scene.enemyFaction = save.enemyFaction;
  scene.dominanceProgress = save.dominanceProgress;
  scene.playerTerritoryPercent = save.playerTerritoryPercent;
  scene.gameResult = save.gameResult;
  (scene as any).victoryType = save.victoryType;
  if (scene.unitSystem) {
    scene.unitSystem.currentFormation = normalizeFormation(save.currentFormation);
    scene.unitSystem.currentStance = normalizeStance(save.currentStance);
    const saveExtras = save as SaveGameWithResourceNodes;
    scene.unitSystem.formationLocked = saveExtras.formationLocked === true;
    scene.unitSystem.runModeDefault = saveExtras.runModeDefault === true;
  }

  // Sync pathfinding, atmosphere, and wind audio to the restored season.
  scene.pathfinder?.updateTerrainCosts(scene.terrainSystem, save.currentSeason);
  scene.atmosphericSystem?.applySeasonalTint?.(save.currentSeason);
  scene.atmosphericSystem?.setBloomIntensity?.(scene.bloomIntensity);
  scene.proceduralSound?.setSeasonalWind?.(save.currentSeason);
}

function restoreExploredFog(scene: MainScene, save: SaveGame): void {
  const explored = (save as SaveGameWithResourceNodes).fogExplored;
  if (!explored) return;
  // Optional: fog of war can be disabled for the match or absent in tests.
  scene.fogOfWar?.restoreExplored?.(explored);
}

function restoreResourceNodes(scene: MainScene, save: SaveGame): void {
  const savedMines = (save as SaveGameWithResourceNodes).resourceNodes?.goldMines;
  if (!savedMines?.length) return;

  const liveMines: any[] = [];
  const treeChildren = scene.trees?.getChildren?.() ?? [];
  for (let i = 0; i < treeChildren.length; i++) {
    const child = treeChildren[i] as any;
    if (child.getData?.('isGoldMine') === true) liveMines.push(child);
  }
  const mineBuckets = indexByRoundedCoord(liveMines);

  for (const saved of savedMines) {
    const mine = findNearCoord(mineBuckets, saved.x, saved.y);
    if (!mine) continue;

    const remaining = Number.isFinite(saved.goldRemaining) ? Math.max(0, saved.goldRemaining) : 0;
    mine.setData('goldRemaining', remaining);
    mine.setData('isDepleted', saved.isDepleted === true);
    mine.setData('isChopped', saved.isChopped === true);
    mine.setData('depletedAt', Number.isFinite(saved.depletedAt) ? saved.depletedAt : 0);

    if (saved.isDepleted || saved.isChopped || remaining <= 0) {
      mine.setData('visualTexture', 'stump');
      mine.setData('visualTint', 0xffffff);
      mine.setData('visualScale', 0.075);
      const visual = mine.visual;
      if (visual?.active) {
        visual.setTexture('stump');
        visual.setTint(0xffffff);
        visual.setScale(0.075);
      }
    }
  }
}

function restoreResearch(scene: MainScene, save: SaveGame): void {
  const rm = scene.researchManager;
  if (!rm) return;

  // Player research: set completed techs
  rm.setCompleted(0, save.research.completedPlayer);
  // Player active research
  if (save.research.activePlayer) {
    rm.setActiveResearch(0, save.research.activePlayer.techId, save.research.activePlayer.remainingMs);
  } else {
    rm.clearActiveResearch(0);
  }
  // AI research
  rm.setCompleted(1, save.research.completedAI);
  if (save.research.activeAI) {
    rm.setActiveResearch(1, save.research.activeAI.techId, save.research.activeAI.remainingMs);
  } else {
    // `activeAI` is optional so older version-1 saves remain loadable. Treat a
    // missing field the same as no active AI research and clear stale runtime state.
    rm.clearActiveResearch(1);
  }
  rm.rebuildSnapshotPublic(0);
  rm.rebuildSnapshotPublic(1);
}

function restoreAIState(scene: MainScene, save: SaveGame): void {
  const ai = scene.enemyAI;
  if (!ai) return;
  ai.restoreState(save.aiState);
}

function respawnBuildings(scene: MainScene, save: SaveGame): void {
  for (const b of save.buildings) {
    const building = scene.entityFactory.spawnBuilding(b.type, b.x, b.y, b.owner);
    building.setData('hp', b.hp);
    building.setData('maxHp', b.maxHp);
    if (b.workers !== undefined) {
      building.setData('workers', b.workers);
    }
    if (b.type === BuildingType.CASTLE && b.garrison !== undefined) {
      building.setData('garrison', b.garrison);
    }
    const runtimeState = b as SerializedBuildingRuntimeState;
    if (typeof runtimeState.workforceTarget === 'number' && Number.isFinite(runtimeState.workforceTarget)) {
      building.setData('workforceTarget', runtimeState.workforceTarget);
    }
    const waypoint = runtimeState.waypoint;
    if (b.type === BuildingType.BARRACKS && waypoint) {
      building.setData('waypoint', { x: waypoint.x, y: waypoint.y });
      // The flag marker is a projection of this data; rebuild it so a reloaded rally point stays visible.
      (building as { setWaypoint?: (x: number, y: number, silent?: boolean) => void }).setWaypoint?.(waypoint.x, waypoint.y, true);
    }
    if (b.type === BuildingType.BARRACKS && b.owner === 0) {
      const queue = sanitizeTrainQueue(runtimeState.trainQueue);
      if (queue.length > 0) building.setData('trainQueue', queue);
    }
    if (b.type === BuildingType.HOUSE && b.owner === 0 && runtimeState.constructionComplete === false) {
      scene.buildingManager.beginPlayerHouseConstruction(building, runtimeState.constructionRemainingMs);
    }
    restoreBuildingDamageState(scene, building, runtimeState);
    // assignedWorker is a runtime object reference and is rebuilt after villagers respawn.
  }
}

/**
 * Damage and repair are part of the durable building state the player left.
 * - The HP bar is a projection of `hp`, so it is redrawn here rather than
 *   waiting for the next hit.
 * - The one-shot "badly damaged" warning has already fired for any building
 *   at or below the warning ratio, so the latch is re-armed accordingly and
 *   the next hit after reload does not re-announce it.
 * - An active repair resumes from the loaded simulation clock: only the
 *   `repairing` flag is durable, and the tick baseline is the restored
 *   `scene.gameTime`, so time spent outside the game never grants HP or
 *   charges resources.
 */
function restoreBuildingDamageState(
  scene: MainScene,
  building: any,
  saved: SerializedBuildingRuntimeState,
): void {
  const ratio = saved.maxHp > 0 ? saved.hp / saved.maxHp : 1;
  if (ratio <= BUILDING_DAMAGE_WARNING_RATIO) building.setData('_healthWarned', true);
  const canResumeRepair = saved.repairing === true
    && saved.owner === 0
    && saved.hp < saved.maxHp
    && building.getData('constructionComplete') !== false;
  if (canResumeRepair) {
    building.setData('repairing', true);
    building.setData('repairLastTick', scene.gameTime);
  }
  syncHealthBar(building);
  scene.entityFactory?.syncBuildingDamageVisual?.(building);
}

function respawnUnits(
  scene: MainScene,
  save: SaveGame,
): { restoredVillagers: RestoredVillager[]; restoredUnitsByIndex: Array<any | null> } {
  const restoredVillagers: RestoredVillager[] = [];
  const restoredUnitsByIndex: Array<any | null> = [];
  for (const u of save.units) {
    if (u.type === UnitType.VILLAGER) {
      const villager = scene.villagerSystem.spawnVillager(u.x, u.y, u.owner);
      const saved = u as SerializedVillagerUnit;
      const carry = readSerializedVillagerCarry(u);
      villager.carryAmount = carry.amount;
      villager.carryType = carry.type;
      // Preserve already-gathered carry across the round trip. Its old object
      // references are rebuilt separately before normal job assignment.
      villager.state = carry.amount > 0 ? UnitState.CARRYING : normalizeVillagerStateForSaveLoad(u.state);
      restoredVillagers.push({ villager, saved });
      restoredUnitsByIndex.push(null);
      // VillagerData doesn't have hp or stance, skip
    } else {
      const unit = scene.entityFactory.spawnUnit(u.type, u.x, u.y, u.owner);
      if (unit) {
        const stance = normalizeStance(u.stance);
        const formation = normalizeFormation(u.formation);
        unit.setData('hp', u.hp);
        unit.setData('maxHp', u.maxHp);
        const savedCommand = u as SerializedUnitWithCommandToggles;
        unit.setData('stance', stance);
        unit.setData('formation', formation);
        if (savedCommand.holdGround === true) {
          unit.setData('holdGround', true);
          unit.setData('holdPosition', { x: u.x, y: u.y });
        }
        if (savedCommand.skirmishMode === true) unit.setData('skirmishMode', true);
        if (savedCommand.guardMode === true) unit.setData('guardMode', true);
        if (savedCommand.runMode === true) unit.setData('runMode', true);
        scene.squadSystem?.applyFormation?.(unit as any, formation);
        syncHealthBar(unit as any);
        // State is handled by UnitSystem, defaults to IDLE
      }
      // Only player-owned military units are eligible for RTS control groups.
      restoredUnitsByIndex.push(unit && u.owner === 0 ? unit : null);
    }
  }
  return { restoredVillagers, restoredUnitsByIndex };
}

function restoreControlGroups(
  scene: MainScene,
  save: SaveGame,
  restoredUnitsByIndex: ReadonlyArray<any | null>,
): void {
  const inputManager = scene.inputManager as {
    restoreControlGroups?: (entries: ReadonlyArray<{ slot: number; members: readonly any[] }>) => void;
  } | undefined;
  if (!inputManager?.restoreControlGroups) return;

  const sanitized = sanitizeControlGroups(
    (save as SaveGameWithResourceNodes).controlGroups,
    restoredUnitsByIndex.length,
  );
  const resolved: Array<{ slot: number; members: any[] }> = [];
  for (const { slot, unitIndices } of sanitized) {
    const members = unitIndices
      .map((idx) => restoredUnitsByIndex[idx])
      .filter((unit): unit is NonNullable<typeof unit> => unit !== null);
    if (members.length > 0) {
      resolved.push({ slot, members });
    }
  }
  inputManager.restoreControlGroups(resolved);
}

function reconnectVillagerJobs(scene: MainScene, restoredVillagers: RestoredVillager[]): void {
  const compatibleBuildingType: Record<VillagerCarryType, BuildingType> = {
    wood: BuildingType.LUMBER_CAMP,
    food: BuildingType.FARM,
    gold: BuildingType.TOWN_CENTER,
  };
  const buildings = scene.buildings.getChildren() as Phaser.GameObjects.Image[];
  const goldMines: Phaser.GameObjects.Image[] = [];
  const treeChildren = scene.trees?.getChildren?.() ?? [];
  for (let i = 0; i < treeChildren.length; i++) {
    const child = treeChildren[i] as any;
    if (child.getData?.('isGoldMine') === true) goldMines.push(child);
  }
  const buildingBuckets = indexByRoundedCoord(buildings);
  const goldMineBuckets = indexByRoundedCoord(goldMines);

  for (const { villager, saved } of restoredVillagers) {
    if (villager.jobBuilding) continue;

    const savedGoldMine = saved.jobGoldMine;
    if (savedGoldMine && isFiniteNumber(savedGoldMine.x) && isFiniteNumber(savedGoldMine.y)) {
      const mine = findNearCoord(
        goldMineBuckets,
        savedGoldMine.x,
        savedGoldMine.y,
        (candidate) => candidate.active !== false && !candidate.getData('assignedWorker'),
      );

      if (mine) {
        const carryingGold = villager.state === UnitState.CARRYING
          && villager.carryType === 'gold'
          && villager.carryAmount > 0;
        const isDepleted = mine.getData('isDepleted') === true;
        if (carryingGold || !isDepleted) {
          mine.setData('assignedWorker', villager);
          villager.jobBuilding = mine;
          if (!carryingGold) {
            villager.state = UnitState.WORKING;
          }
          continue;
        }
      }
    }

    const savedJob = saved.jobBuilding;
    const exact = savedJob
      ? findNearCoord(
        buildingBuckets,
        savedJob.x,
        savedJob.y,
        (building) => {
          const def = building.getData('def');
          return building.getData('owner') === villager.owner
            && def?.type === savedJob.type
            && !building.getData('assignedWorker');
        },
      )
      : null;

    if (exact) {
      exact.setData('assignedWorker', villager);
      villager.jobBuilding = exact;
      if (villager.state !== UnitState.CARRYING) {
        // Work/navigation targets are transient, so resume a saved building job
        // from its safe dispatch state. The next simulation tick rebuilds the
        // appropriate lumber/farm/lodge loop from the restored relationship.
        villager.state = UnitState.WORKING;
      }
      continue;
    }

    if (villager.state !== UnitState.CARRYING || !villager.carryType || villager.carryAmount <= 0) {
      continue;
    }

    const targetType = compatibleBuildingType[villager.carryType as VillagerCarryType];
    const isSharedDropsite = targetType === BuildingType.TOWN_CENTER;
    let closest: Phaser.GameObjects.Image | null = null;
    let closestDistance = Number.POSITIVE_INFINITY;

    // Older version-1 saves have no dropsite locator. If the exact saved site
    // no longer exists, fall back to the nearest compatible owned building so
    // durable carry still remains recoverable instead of becoming orphaned.
    for (const building of buildings) {
      const def = building.getData('def');
      if (building.getData('owner') !== villager.owner || def?.type !== targetType) {
        continue;
      }
      if (!isSharedDropsite && building.getData('assignedWorker')) {
        continue;
      }
      const dx = building.x - villager.x;
      const dy = building.y - villager.y;
      const distance = dx * dx + dy * dy;
      if (distance < closestDistance) {
        closestDistance = distance;
        closest = building;
      }
    }

    if (closest) {
      if (!isSharedDropsite) {
        closest.setData('assignedWorker', villager);
      }
      villager.jobBuilding = closest;
    }
  }
}

function getIsoCenter(scene: MainScene): { x: number; y: number } {
  return toIso(scene.mapWidth / 2, scene.mapHeight / 2);
}

// ─── localStorage ───────────────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function hasFiniteResources(value: unknown): boolean {
  return isRecord(value)
    && isFiniteNumber(value.wood)
    && isFiniteNumber(value.food)
    && isFiniteNumber(value.gold);
}

function isSerializedUnitShape(value: unknown): boolean {
  return isRecord(value)
    && typeof value.type === 'string'
    && VALID_UNIT_TYPES.has(value.type)
    && value.type !== UnitType.ANIMAL
    && isFiniteNumber(value.owner)
    && isFiniteNumber(value.x)
    && isFiniteNumber(value.y)
    && isFiniteNumber(value.hp)
    && isFiniteNumber(value.maxHp)
    && typeof value.state === 'string'
    && typeof value.stance === 'string'
    && isOptionalString(value.formation)
    && isOptionalBoolean(value.holdGround)
    && isOptionalBoolean(value.skirmishMode)
    && isOptionalBoolean(value.guardMode)
    && isOptionalBoolean(value.runMode);
}

function normalizeFormation(value: unknown): FormationType {
  return typeof value === 'string' && VALID_FORMATIONS.has(value)
    ? (value as FormationType)
    : FormationType.BOX;
}

function normalizeStance(value: unknown): UnitStance {
  return typeof value === 'string' && VALID_STANCES.has(value)
    ? (value as UnitStance)
    : UnitStance.HOLD;
}

function isSerializedBuildingShape(value: unknown): boolean {
  return isRecord(value)
    && typeof value.type === 'string'
    && VALID_BUILDING_TYPES.has(value.type)
    && isFiniteNumber(value.owner)
    && isFiniteNumber(value.x)
    && isFiniteNumber(value.y)
    && isFiniteNumber(value.hp)
    && isFiniteNumber(value.maxHp)
    && isOptionalBoolean(value.repairing);
}

function isBlueprintItemShape(value: unknown): boolean {
  return isRecord(value)
    && typeof value.type === 'string'
    && VALID_BUILDING_TYPES.has(value.type)
    && isFiniteNumber(value.x)
    && isFiniteNumber(value.y);
}

function isOptionalFiniteNumber(value: unknown): boolean {
  return value === undefined || isFiniteNumber(value);
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string';
}

function isOptionalBoolean(value: unknown): boolean {
  return value === undefined || typeof value === 'boolean';
}

function isRestorableAIStateShape(value: unknown): boolean {
  return isRecord(value)
    && typeof value.personality === 'string'
    && typeof value.currentAge === 'string'
    && isFiniteNumber(value.ageProgress)
    && hasFiniteResources(value.resources)
    && isFiniteNumber(value.baseX)
    && isFiniteNumber(value.baseY)
    && isFiniteNumber(value.buildIndex)
    && Array.isArray(value.selectedBlueprint)
    && value.selectedBlueprint.every(isBlueprintItemShape)
    && isOptionalFiniteNumber(value.nextAttackTime)
    && isOptionalFiniteNumber(value.lastEconomyTick)
    && isOptionalFiniteNumber(value.lastBuildTick)
    && isOptionalFiniteNumber(value.lastRecruitTick)
    && isOptionalFiniteNumber(value.lastDefenseTick)
    && isOptionalFiniteNumber(value.lastThreatCheck)
    && isOptionalFiniteNumber(value.lastAttackTick)
    && isOptionalFiniteNumber(value.lastTauntTime)
    && isOptionalBoolean(value.hasSpawnedStartingForest)
    && isOptionalFiniteNumber(value.personalityBonusBuildings)
    && isOptionalString(value.aiCurrentAge)
    && isOptionalFiniteNumber(value.aiAgeProgress)
    && isOptionalBoolean(value.aiIsAdvancing);
}

/**
 * Version equality is not sufficient evidence that arbitrary JSON can safely
 * initialize and restore a playable world. Validate fields consumed before or
 * during world replacement so malformed storage fails closed before Continue.
 */
export function isCurrentSaveShape(value: unknown): value is SaveGame {
  if (!isRecord(value) || value.version !== SAVE_VERSION) return false;

  return isFiniteNumber(value.timestamp)
    && typeof value.faction === 'string'
    && typeof value.enemyFaction === 'string'
    && typeof value.mapMode === 'string'
    && typeof value.mapSize === 'string'
    && typeof value.fowEnabled === 'boolean'
    && typeof value.peacefulMode === 'boolean'
    && isFiniteNumber(value.treatyLength)
    && typeof value.aiDisabled === 'boolean'
    && isFiniteNumber(value.mapSeed)
    && typeof value.mapPreset === 'string'
    && isFiniteNumber(value.gameTime)
    && typeof value.currentAge === 'string'
    && isFiniteNumber(value.ageProgress)
    && typeof value.isAdvancing === 'boolean'
    && (value.nextAge === null || typeof value.nextAge === 'string')
    && typeof value.currentSeason === 'string'
    && isFiniteNumber(value.seasonTimer)
    && hasFiniteResources(value.resources)
    && isFiniteNumber(value.population)
    && isFiniteNumber(value.happiness)
    && isFiniteNumber(value.gameSpeed)
    && value.gameSpeed > 0
    && isOptionalFiniteNumber(value.taxRate)
    && isOptionalFiniteNumber(value.bloomIntensity)
    && isOptionalString(value.currentFormation)
    && isOptionalString(value.currentStance)
    && isOptionalBoolean(value.formationLocked)
    && isOptionalBoolean(value.runModeDefault)
    && isOptionalFiniteNumber(value.recentMilitaryCasualties)
    && (value.townBellActive === undefined || typeof value.townBellActive === 'boolean')
    && Array.isArray(value.units)
    && value.units.every(isSerializedUnitShape)
    && Array.isArray(value.buildings)
    && value.buildings.every(isSerializedBuildingShape)
    && isRecord(value.research)
    && Array.isArray(value.research.completedPlayer)
    && Array.isArray(value.research.completedAI)
    && isRestorableAIStateShape(value.aiState)
    && isFiniteNumber(value.dominanceProgress)
    && isFiniteNumber(value.playerTerritoryPercent)
    && typeof value.gameResult === 'string'
    && typeof value.victoryType === 'string';
}

function parseStoredSave(raw: string): SaveGame | null {
  const parsed: unknown = JSON.parse(raw);
  if (isCurrentSaveShape(parsed)) return parsed;

  if (isRecord(parsed) && parsed.version !== SAVE_VERSION) {
    console.warn('[SaveSystem] Incompatible save version:', parsed.version);
  } else {
    console.warn('[SaveSystem] Invalid save structure.');
  }
  return null;
}

export function saveToLocalStorage(save: SaveGame): void {
  localStorage.setItem(SAVE_KEY, JSON.stringify(save));
}

export function loadFromLocalStorage(): SaveGame | null {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return null;
    return parseStoredSave(raw);
  } catch (e) {
    console.error('[SaveSystem] Failed to load:', e);
    return null;
  }
}

export function hasSave(): boolean {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    return raw ? parseStoredSave(raw) !== null : false;
  } catch {
    return false;
  }
}

export function getSaveMeta(): { timestamp: number; faction: FactionType; mapSeed: number; mapPreset: MapPreset; currentAge: Age } | null {
  const save = loadFromLocalStorage();
  if (!save) return null;
  return {
    timestamp: save.timestamp,
    faction: save.faction,
    mapSeed: save.mapSeed,
    mapPreset: save.mapPreset,
    currentAge: save.currentAge,
  };
}

export function clearSave(): void {
  try {
    localStorage.removeItem(SAVE_KEY);
    localStorage.removeItem(PENDING_LOAD_KEY);
  } catch {
    // Storage can be unavailable under browser privacy/security policies.
  }
}

export function setPendingLoad(): void {
  try {
    localStorage.setItem(PENDING_LOAD_KEY, 'true');
  } catch {
    // Loading cannot be queued when storage is unavailable.
  }
}

export function isPendingLoad(): boolean {
  try {
    return localStorage.getItem(PENDING_LOAD_KEY) === 'true';
  } catch {
    return false;
  }
}

export function clearPendingLoad(): void {
  try {
    localStorage.removeItem(PENDING_LOAD_KEY);
  } catch {
    // Nothing to clear when storage is unavailable.
  }
}
