import Phaser from 'phaser';

import { EVENTS } from '../../constants';
import { BuildingDef, UnitType, VillagerData } from '../../types';
import { MainScene } from '../MainScene';
import { toCartesianElev, type TerrainHeightSampler } from '../utils/iso';
import { isTextEntryTarget } from '../utils/textEntry';
import { getVillagerCarryCommandPolicy } from './villagerCommandPolicy';
import {
  IDLE_COUNT_PUBLISH_INTERVAL_MS,
  SELECT_IDLE_VILLAGER_EVENT,
  pickNextIdleVillager,
  publishIdleVillagerCount,
} from './idleVillagers';

const VILLAGER_PICK_RADIUS = 22;
const VILLAGER_PICK_RADIUS_SQ = VILLAGER_PICK_RADIUS * VILLAGER_PICK_RADIUS;
const VILLAGER_DIRECT_PICK_RADIUS = 8;
const VILLAGER_DIRECT_PICK_RADIUS_SQ = VILLAGER_DIRECT_PICK_RADIUS * VILLAGER_DIRECT_PICK_RADIUS;
const LEFT_DRAG_THRESHOLD = 5;
const LEFT_DRAG_THRESHOLD_SQ = LEFT_DRAG_THRESHOLD * LEFT_DRAG_THRESHOLD;
const GOLD_MINE_PICK_RADIUS = 28;
const GOLD_MINE_PICK_RADIUS_SQ = GOLD_MINE_PICK_RADIUS * GOLD_MINE_PICK_RADIUS;

const SCENE_UPDATE_EVENT = Phaser.Scenes?.Events?.UPDATE ?? 'update';
const SCENE_SHUTDOWN_EVENT = Phaser.Scenes?.Events?.SHUTDOWN ?? 'shutdown';

type WorkforceBuilding = Phaser.GameObjects.Rectangle & {
  visual?: Phaser.GameObjects.Container;
};

function isTypingInTextEntry(event?: KeyboardEvent): boolean {
  if (isTextEntryTarget(event?.target)) return true;
  if (typeof document !== 'undefined' && isTextEntryTarget(document.activeElement)) {
    return true;
  }
  return false;
}

/**
 * Player-input owner for the civilian workforce.
 *
 * Villagers intentionally live outside UnitSystem because their gather/carry
 * state machine is different from combat movement. Keep that separation while
 * still making the workforce directly controllable through normal RTS input.
 */
export function installVillagerWorkforceInput(scene: MainScene): void {
  let selectedVillager: VillagerData | null = null;
  let hasLeftPointerStart = false;
  let leftPointerStartX = 0;
  let leftPointerStartY = 0;
  let leftDragMoved = false;
  let cachedTerrainRef: MainScene['terrainSystem'] | undefined;
  let cachedTerrainHeightSampler: TerrainHeightSampler | undefined;

  const getPointerWorld = (pointer: Phaser.Input.Pointer) => (
    scene.cameras.main.getWorldPoint(pointer.x, pointer.y)
  );

  const setSelectionRing = (villager: VillagerData, selected: boolean) => {
    const visual = villager.visual;
    if (!visual) return;

    const existing = visual.getData('workforceSelectionRing') as Phaser.GameObjects.Ellipse | undefined;
    if (!selected) {
      existing?.destroy();
      visual.setData('workforceSelectionRing', undefined);
      return;
    }

    if (existing && (existing as { active?: boolean }).active !== false) return;
    const ring = scene.add.ellipse(0, 4, 22, 11, 0x4ade80, 0.18)
      .setStrokeStyle(2, 0x4ade80, 0.95);
    visual.addAt(ring, 0);
    visual.setData('workforceSelectionRing', ring);
  };

  const clearWorkforceSelection = () => {
    if (!selectedVillager) return;
    if (selectedVillager.visual?.active) setSelectionRing(selectedVillager, false);
    selectedVillager = null;
  };

  const emitWorkforceSelection = () => {
    scene.game.events.emit(EVENTS.SELECTION_CHANGED, {
      count: selectedVillager ? 1 : 0,
      counts: selectedVillager ? { [UnitType.VILLAGER]: 1 } : {},
    });
  };

  const clearWorkforceAndEmit = () => {
    if (!selectedVillager) return;
    clearWorkforceSelection();
    emitWorkforceSelection();
  };

  const selectWorkforceVillager = (villager: VillagerData | null) => {
    clearWorkforceSelection();
    scene.inputManager.clearSelection();
    scene.inputManager.deselectBuilding();
    selectedVillager = villager;
    if (villager) {
      setSelectionRing(villager, true);
      scene.proceduralSound.playUIClick();
    }
    emitWorkforceSelection();
  };

  const findVillagerAtWorld = (worldX: number, worldY: number): { villager: VillagerData | null; distSq: number } => {
    let nearest: VillagerData | null = null;
    let nearestDistSq = VILLAGER_PICK_RADIUS_SQ;

    const villagers = scene.villagerSystem.getVillagersByOwner(0);
    for (let i = 0; i < villagers.length; i++) {
      const villager = villagers[i];
      const visual = villager.visual;
      if (!visual?.active || !visual.visible) continue;
      const dx = worldX - visual.x;
      const dy = worldY - visual.y;
      const distSq = dx * dx + dy * dy;
      if (distSq <= nearestDistSq) {
        nearest = villager;
        nearestDistSq = distSq;
      }
    }

    return { villager: nearest, distSq: nearestDistSq };
  };

  const isAssignableWorkerBuilding = (building: WorkforceBuilding | undefined): building is WorkforceBuilding => {
    if (!building?.active || building.getData('owner') !== 0) return false;
    const def = building.getData('def') as BuildingDef | undefined;
    return Boolean(def?.workerNeeds && building.visual?.active && building.visual.visible);
  };

  const findWorkerBuildingAtPointer = (
    pointer: Phaser.Input.Pointer,
    worldX: number,
    worldY: number,
  ): WorkforceBuilding | null => {
    const hits = scene.input.hitTestPointer(pointer);
    for (let i = 0; i < hits.length; i++) {
      const candidate = hits[i].getData?.('building') as WorkforceBuilding | undefined;
      if (isAssignableWorkerBuilding(candidate)) return candidate;
    }

    // Building art is intentionally larger than its simulation footprint. If
    // Phaser misses the container hit area for one frame, keep a real click on
    // the visible owned worker building from degrading into a ground rally.
    let nearest: WorkforceBuilding | null = null;
    let nearestScore = Infinity;
    const children = scene.buildings.getChildren();
    for (let i = 0; i < children.length; i++) {
      const building = children[i] as WorkforceBuilding;
      if (!isAssignableWorkerBuilding(building)) continue;
      const def = building.getData('def') as BuildingDef;
      const visual = building.visual!;

      const halfWidth = Math.max(18, def.width * 0.75);
      const upwardReach = Math.max(24, def.height);
      const downwardReach = Math.max(10, def.height * 0.35);
      const dx = Math.abs(worldX - visual.x);
      const dy = worldY - visual.y;
      if (dx > halfWidth || dy < -upwardReach || dy > downwardReach) continue;

      const normalizedY = dy < 0 ? Math.abs(dy) / upwardReach : dy / downwardReach;
      const score = (dx / halfWidth) ** 2 + normalizedY ** 2;
      if (score < nearestScore) {
        nearest = building;
        nearestScore = score;
      }
    }

    return nearest;
  };

  const getTerrainHeightSampler = (): TerrainHeightSampler | undefined => {
    const terrain = scene.terrainSystem;
    if (terrain === cachedTerrainRef) {
      return cachedTerrainHeightSampler;
    }
    cachedTerrainRef = terrain;
    if (!terrain) {
      cachedTerrainHeightSampler = undefined;
    } else if (typeof terrain.getHeightInterpolated === 'function') {
      cachedTerrainHeightSampler = (x: number, y: number) => terrain.getHeightInterpolated(x, y);
    } else if (typeof terrain.getHeightAt === 'function') {
      cachedTerrainHeightSampler = (x: number, y: number) => terrain.getHeightAt(x, y);
    } else {
      cachedTerrainHeightSampler = undefined;
    }
    return cachedTerrainHeightSampler;
  };

  const findGoldMineAtWorld = (
    worldX: number,
    worldY: number,
  ): (Phaser.GameObjects.Image & { visual?: Phaser.GameObjects.Image }) | null => {
    const cart = toCartesianElev(worldX, worldY, getTerrainHeightSampler());
    const candidates = (
      scene.treeSpatialHash?.query?.(cart.x, cart.y, 128)
      ?? scene.trees?.getChildren?.()
      ?? []
    ) as Array<Phaser.GameObjects.Image & { visual?: Phaser.GameObjects.Image }>;

    let nearest: (Phaser.GameObjects.Image & { visual?: Phaser.GameObjects.Image }) | null = null;
    let nearestDistSq = GOLD_MINE_PICK_RADIUS_SQ;

    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i];
      if (!candidate?.active || !candidate.getData?.('isGoldMine') || candidate.getData?.('isDepleted')) continue;
      const visual = candidate.visual;
      if (!visual?.active || !visual.visible) continue;
      const dx = worldX - visual.x;
      const dy = worldY - visual.y;
      const distSq = dx * dx + dy * dy;
      if (distSq <= nearestDistSq) {
        nearest = candidate;
        nearestDistSq = distSq;
      }
    }

    return nearest;
  };

  const handleLeftPointerDown = (pointer: Phaser.Input.Pointer) => {
    if (pointer.button !== 0) return;
    hasLeftPointerStart = true;
    leftPointerStartX = pointer.x;
    leftPointerStartY = pointer.y;
    leftDragMoved = false;
  };

  const handleLeftPointerMove = (pointer: Phaser.Input.Pointer) => {
    if (!hasLeftPointerStart || leftDragMoved) return;
    const dx = pointer.x - leftPointerStartX;
    const dy = pointer.y - leftPointerStartY;
    if (dx * dx + dy * dy <= LEFT_DRAG_THRESHOLD_SQ) return;

    leftDragMoved = true;
    // Drag selection belongs to InputManager. Release any prior workforce-only
    // selection without emitting a competing zero-count event on pointerup.
    clearWorkforceSelection();
  };

  const handleLeftPointerUp = (pointer: Phaser.Input.Pointer) => {
    if (pointer.button !== 0) return;
    const dx = pointer.x - leftPointerStartX;
    const dy = pointer.y - leftPointerStartY;
    const wasDrag = leftDragMoved || (hasLeftPointerStart && dx * dx + dy * dy > LEFT_DRAG_THRESHOLD_SQ);
    hasLeftPointerStart = false;
    leftDragMoved = false;
    if (wasDrag) return;
    if (scene.buildingManager.isDemolishMode || scene.buildingManager.previewBuildingType) return;

    const targets = scene.input.hitTestPointer(pointer);
    let hitsMilitaryUnit = false;
    let hitsBuilding = false;
    for (let i = 0; i < targets.length; i++) {
      if (targets[i].getData?.('unit')) {
        hitsMilitaryUnit = true;
      } else if (targets[i].getData?.('building')) {
        hitsBuilding = true;
      }
    }
    const world = getPointerWorld(pointer);
    if (!Number.isFinite(world.x) || !Number.isFinite(world.y)) return;
    const { villager: candidate, distSq } = findVillagerAtWorld(world.x, world.y);
    const directVillagerHit = Boolean(candidate?.visual && distSq <= VILLAGER_DIRECT_PICK_RADIUS_SQ);

    // Civilians use a proximity pick rather than Phaser's interactive unit hit
    // target. A unit or building hit normally wins an ambiguous overlap, but a
    // click on the villager's actual visual center must still select that
    // villager. This keeps workers controllable in dense post-load formations
    // and lets a worker walking past a building never steal the building click.
    const villager = (hitsMilitaryUnit || hitsBuilding) && !directVillagerHit ? null : candidate;
    if (!villager) {
      clearWorkforceAndEmit();
      return;
    }

    // Workforce selection and military/building selection are mutually exclusive.
    selectWorkforceVillager(villager);
  };

  const showPendingCarryFeedback = () => {
    if (!selectedVillager) return;
    scene.feedbackSystem.showFloatingText(
      selectedVillager.x,
      selectedVillager.y,
      'Finish current load first',
      '#facc15',
    );
  };

  const handleRightPointerDown = (pointer: Phaser.Input.Pointer) => {
    if (!pointer.rightButtonDown() || !selectedVillager) return;
    if (
      !scene.villagerSystem.getAllVillagers().includes(selectedVillager)
      || selectedVillager.visual?.active === false
    ) {
      clearWorkforceAndEmit();
      return;
    }

    const world = getPointerWorld(pointer);
    if (!Number.isFinite(world.x) || !Number.isFinite(world.y)) return;
    const building = findWorkerBuildingAtPointer(pointer, world.x, world.y);

    if (building) {
      const carryPolicy = getVillagerCarryCommandPolicy(selectedVillager, building);
      if (carryPolicy === 'keep-current') {
        scene.proceduralSound.playCommandAck(world.x, world.y);
        return;
      }
      if (carryPolicy === 'defer') {
        showPendingCarryFeedback();
        return;
      }

      const assignedWorker = building.getData('assignedWorker') as VillagerData | undefined;

      if (assignedWorker && assignedWorker !== selectedVillager) {
        scene.feedbackSystem.showFloatingText(
          building.x,
          building.y,
          'Already staffed',
          '#facc15',
        );
        return;
      }

      scene.villagerSystem.assignJob(selectedVillager, building);
      scene.proceduralSound.playCommandAck(world.x, world.y);
      scene.economySystem.updateStats();
      return;
    }

    const goldMine = findGoldMineAtWorld(world.x, world.y);
    if (goldMine) {
      const carryPolicy = getVillagerCarryCommandPolicy(selectedVillager, goldMine);
      if (carryPolicy === 'keep-current') {
        scene.proceduralSound.playCommandAck(world.x, world.y);
        return;
      }
      if (carryPolicy === 'defer') {
        showPendingCarryFeedback();
        return;
      }

      const assignedWorker = goldMine.getData('assignedWorker') as VillagerData | undefined;
      if (assignedWorker && assignedWorker !== selectedVillager) {
        scene.feedbackSystem.showFloatingText(
          goldMine.x,
          goldMine.y,
          'Already staffed',
          '#facc15',
        );
        return;
      }

      scene.villagerSystem.assignJob(selectedVillager, goldMine);
      scene.proceduralSound.playCommandAck(world.x, world.y);
      scene.economySystem.updateStats();
      return;
    }

    if (getVillagerCarryCommandPolicy(selectedVillager, null) === 'defer') {
      showPendingCarryFeedback();
      return;
    }

    const cart = toCartesianElev(world.x, world.y, getTerrainHeightSampler());
    scene.villagerSystem.sendToRallyPoint(selectedVillager, cart.x, cart.y);
    scene.proceduralSound.playCommandAck(world.x, world.y);
  };

  let lastIdleSelectedId: string | null = null;
  const selectNextIdleVillager = () => {
    const idleVillager = pickNextIdleVillager(scene.villagerSystem.getIdleVillagers(0), lastIdleSelectedId);
    // No idle villager to pick: keep the current army/building/worker selection
    // instead of clearing it. InputManager already reports the zero count.
    if (!idleVillager) {
      lastIdleSelectedId = null;
      return;
    }
    lastIdleSelectedId = idleVillager.id;
    selectWorkforceVillager(idleVillager);
    const visual = idleVillager?.visual;
    if (visual?.active && Number.isFinite(visual.x) && Number.isFinite(visual.y)) {
      // Glide instead of snap; fall back to centerOn for lightweight scene doubles.
      if (typeof scene.inputManager?.focusCameraOn === 'function') {
        scene.inputManager.focusCameraOn(visual.x, visual.y);
      } else {
        scene.cameras.main.centerOn(visual.x, visual.y);
      }
    }
  };

  // Slot 2 is a control group once the player binds one; the idle finder only owns the bare key.
  const handleIdleVillagerHotkey = (event?: KeyboardEvent) => {
    if (event?.repeat || isTypingInTextEntry(event)) return;
    if (event?.ctrlKey || event?.metaKey || event?.shiftKey || event?.altKey) return;
    if (scene.inputManager.hasControlGroup?.(2)) return;
    selectNextIdleVillager();
  };

  const handleEscapeHotkey = (event?: KeyboardEvent) => {
    if (event?.repeat || isTypingInTextEntry(event)) return;
    clearWorkforceAndEmit();
  };

  let idleCountElapsed = IDLE_COUNT_PUBLISH_INTERVAL_MS;
  const publishIdleCount = (_time?: number, delta = 0) => {
    if (!Number.isFinite(delta) || delta < 0) return;
    idleCountElapsed += delta;
    if (idleCountElapsed < IDLE_COUNT_PUBLISH_INTERVAL_MS) return;
    idleCountElapsed = 0;
    publishIdleVillagerCount(scene.villagerSystem.getIdleVillagers(0).length);
  };

  const keyboard = scene.input.keyboard;
  scene.input.on('pointerdown', handleLeftPointerDown);
  scene.input.on('pointermove', handleLeftPointerMove);
  scene.input.on('pointerup', handleLeftPointerUp);
  scene.input.on('pointerdown', handleRightPointerDown);
  scene.game.events.on('clear-selection', clearWorkforceAndEmit);
  keyboard?.on('keydown-ESC', handleEscapeHotkey);
  keyboard?.on('keydown-TWO', handleIdleVillagerHotkey);
  if (typeof window !== 'undefined') {
    window.addEventListener(SELECT_IDLE_VILLAGER_EVENT, selectNextIdleVillager);
    // Load replaces live villager objects. Capture the player event before React
    // forwards it to Phaser so workforce ownership is released before replacement.
    window.addEventListener('load-game', clearWorkforceAndEmit, { capture: true });
  }
  scene.events.on?.(SCENE_UPDATE_EVENT, publishIdleCount);

  scene.events.once(SCENE_SHUTDOWN_EVENT, () => {
    hasLeftPointerStart = false;
    leftDragMoved = false;
    lastIdleSelectedId = null;
    cachedTerrainRef = undefined;
    cachedTerrainHeightSampler = undefined;
    clearWorkforceSelection();
    scene.input.off('pointerdown', handleLeftPointerDown);
    scene.input.off('pointermove', handleLeftPointerMove);
    scene.input.off('pointerup', handleLeftPointerUp);
    scene.input.off('pointerdown', handleRightPointerDown);
    scene.game.events.off('clear-selection', clearWorkforceAndEmit);
    keyboard?.off('keydown-ESC', handleEscapeHotkey);
    keyboard?.off('keydown-TWO', handleIdleVillagerHotkey);
    if (typeof window !== 'undefined') {
      window.removeEventListener(SELECT_IDLE_VILLAGER_EVENT, selectNextIdleVillager);
      window.removeEventListener('load-game', clearWorkforceAndEmit, { capture: true });
    }
    scene.events.off?.(SCENE_UPDATE_EVENT, publishIdleCount);
    publishIdleVillagerCount(0);
  });
}
