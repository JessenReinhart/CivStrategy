import {
  DOMINANCE_CONTROL_THRESHOLD,
  DOMINANCE_HOLD_TIME_MS,
  DOMINANCE_MIN_BUILDINGS,
  MAP_PRESETS,
} from '../../constants';
import { BuildingType, GameResult, MapMode, MapPreset, VictoryType } from '../../types';
import type { GameContext } from './GameContext';
import type { MainScene } from '../MainScene';
import {
  getSuppliedFortTerritoryProjections,
  type RealmOverview,
} from './RealmSettlementModel';

const DOMINANCE_SAMPLE_SIZE = 128;
const DEFAULT_BUILDING_INFLUENCE_RADIUS = 256;
export const MILITARY_CONTROL_RADIUS = 160;
const DISTANCE_TIE_EPSILON = 0.0001;

type InfluenceBuilding = {
  x: number;
  y: number;
  active?: boolean;
  getData(key: string): unknown;
};

type BuildingDefinition = {
  type?: BuildingType;
  territoryRadius?: number;
};

export type DominanceTarget = MainScene | GameContext;

// Reusable module-scoped scratch buffers to avoid per-tick TypedArray/array allocations
// on large Realm maps while keeping checkSpatialDominance deterministic.
let scratchCapacity = 0;
let scratchLand = new Uint8Array(0);
let scratchOwnerBySample = new Int8Array(0);
let scratchNearestDistSq = new Float64Array(0);
let scratchMilOwnerBySample = new Int8Array(0);
let scratchMilNearestDistSq = new Float64Array(0);
const scratchActiveBuildings: InfluenceBuilding[] = [];

function ensureDominanceScratchCapacity(sampleCount: number): void {
  if (sampleCount <= scratchCapacity) return;
  scratchCapacity = sampleCount;
  scratchLand = new Uint8Array(sampleCount);
  scratchOwnerBySample = new Int8Array(sampleCount);
  scratchNearestDistSq = new Float64Array(sampleCount);
  scratchMilOwnerBySample = new Int8Array(sampleCount);
  scratchMilNearestDistSq = new Float64Array(sampleCount);
}

function resetDominance(target: DominanceTarget): void {
  const asContext = target as Partial<GameContext>;
  if (asContext.state) {
    asContext.state.setDominanceProgress(0);
    asContext.state.setPlayerTerritoryPercent(0);
  }
  if ('dominanceProgress' in target) {
    (target as { dominanceProgress: number }).dominanceProgress = 0;
  }
  if ('playerTerritoryPercent' in target) {
    (target as { playerTerritoryPercent: number }).playerTerritoryPercent = 0;
  }
  if (asContext.scene && typeof asContext.scene === 'object') {
    if ('dominanceProgress' in asContext.scene) {
      (asContext.scene as { dominanceProgress: number }).dominanceProgress = 0;
    }
    if ('playerTerritoryPercent' in asContext.scene) {
      (asContext.scene as { playerTerritoryPercent: number }).playerTerritoryPercent = 0;
    }
  }
}

function getBuildingInfluenceRadius(building: InfluenceBuilding): number {
  const def = building.getData('def') as BuildingDefinition | undefined;
  const rawRadius = def?.territoryRadius;
  const safeRadius = typeof rawRadius === 'number' && Number.isFinite(rawRadius) && rawRadius > 0
    ? rawRadius
    : 0;
  return Math.max(safeRadius, DEFAULT_BUILDING_INFLUENCE_RADIUS);
}

/**
 * Measures finite-map territorial dominance using unique land samples rather
 * than building counts. Overlapping structures therefore cannot multiply the
 * same patch of control, and water never inflates the controllable denominator.
 */
export function checkSpatialDominance(target: DominanceTarget): void {
  const asContext = target as Partial<GameContext>;
  const snapshot = asContext.state?.getSnapshot();
  const sceneAccessor = asContext.scene as Record<string, unknown> | undefined;

  const gameResult =
    snapshot?.gameResult ??
    (target as { gameResult?: GameResult }).gameResult ??
    (sceneAccessor?.gameResult as GameResult | undefined);

  if (gameResult !== GameResult.PLAYING) return;

  const mapMode =
    snapshot?.mapMode ??
    (target as { mapMode?: MapMode }).mapMode ??
    (sceneAccessor?.mapMode as MapMode | undefined);

  if (mapMode === MapMode.INFINITE) {
    resetDominance(target);
    return;
  }

  // Progression can be exercised by lightweight bridge hosts before world groups
  // exist. An incomplete world must never be able to advance a victory state.
  const buildingGroup =
    asContext.entities?.buildings ??
    (target as { buildings?: Phaser.GameObjects.Group | null }).buildings ??
    (sceneAccessor?.buildings as Phaser.GameObjects.Group | null | undefined);

  if (!buildingGroup) {
    resetDominance(target);
    return;
  }

  const rawBuildings = buildingGroup.getChildren() as unknown as InfluenceBuilding[];
  scratchActiveBuildings.length = 0;
  let playerExpansionBuildingCount = 0;

  for (let i = 0; i < rawBuildings.length; i++) {
    const building = rawBuildings[i];
    if (!building || building.active === false) continue;
    if (!Number.isFinite(building.x) || !Number.isFinite(building.y)) continue;
    // A House under construction gives no population or happiness yet, so it
    // must not grant territory or satisfy the player expansion gate either.
    if (building.getData('constructionComplete') === false) continue;
    const owner = building.getData('owner');
    const hp = building.getData('hp');
    if ((owner !== 0 && owner !== 1) || typeof hp !== 'number' || !Number.isFinite(hp) || hp <= 0) {
      continue;
    }
    scratchActiveBuildings.push(building);
    if (owner === 0) {
      const def = building.getData('def') as BuildingDefinition | undefined;
      if (def?.type !== BuildingType.TOWN_CENTER) {
        playerExpansionBuildingCount++;
      }
    }
  }

  if (scratchActiveBuildings.length === 0) {
    resetDominance(target);
    return;
  }

  // Player dominance is earned through player expansion. Enemy structures can
  // contest spatial control, but must never satisfy the player's anti-rush gate.
  if (playerExpansionBuildingCount < DOMINANCE_MIN_BUILDINGS) {
    scratchActiveBuildings.length = 0;
    resetDominance(target);
    return;
  }

  const mapWidth =
    snapshot?.mapWidth ??
    (target as { mapWidth?: number }).mapWidth ??
    (sceneAccessor?.mapWidth as number | undefined) ??
    0;
  const mapHeight =
    snapshot?.mapHeight ??
    (target as { mapHeight?: number }).mapHeight ??
    (sceneAccessor?.mapHeight as number | undefined) ??
    0;

  if (
    !Number.isFinite(mapWidth) ||
    !Number.isFinite(mapHeight) ||
    mapWidth <= 0 ||
    mapHeight <= 0
  ) {
    scratchActiveBuildings.length = 0;
    resetDominance(target);
    return;
  }

  const cols = Math.max(1, Math.ceil(mapWidth / DOMINANCE_SAMPLE_SIZE));
  const rows = Math.max(1, Math.ceil(mapHeight / DOMINANCE_SAMPLE_SIZE));
  const sampleCount = cols * rows;

  ensureDominanceScratchCapacity(sampleCount);
  const land = scratchLand;
  const ownerBySample = scratchOwnerBySample;
  const nearestDistanceSq = scratchNearestDistSq;
  let landSamples = 0;

  const mapPreset =
    snapshot?.mapPreset ??
    (target as { mapPreset?: MapPreset }).mapPreset ??
    (sceneAccessor?.mapPreset as MapPreset | undefined) ??
    MapPreset.STANDARD;
  const waterLevel = MAP_PRESETS[mapPreset]?.waterLevel ?? 0.3;

  const terrainSystem =
    asContext.systems?.terrainSystem ??
    (target as { terrainSystem?: { getHeightAt(x: number, y: number): number } }).terrainSystem ??
    (sceneAccessor?.terrainSystem as { getHeightAt(x: number, y: number): number } | undefined);

  for (let gy = 0; gy < rows; gy++) {
    const y = Math.min(mapHeight - 1, gy * DOMINANCE_SAMPLE_SIZE + DOMINANCE_SAMPLE_SIZE / 2);
    const rowOffset = gy * cols;
    for (let gx = 0; gx < cols; gx++) {
      const index = rowOffset + gx;
      const x = Math.min(mapWidth - 1, gx * DOMINANCE_SAMPLE_SIZE + DOMINANCE_SAMPLE_SIZE / 2);
      if (terrainSystem && terrainSystem.getHeightAt(x, y) < waterLevel) {
        land[index] = 0;
        continue;
      }
      land[index] = 1;
      ownerBySample[index] = -1;
      nearestDistanceSq[index] = Number.POSITIVE_INFINITY;
      landSamples++;
    }
  }

  if (landSamples === 0) {
    scratchActiveBuildings.length = 0;
    resetDominance(target);
    return;
  }

  for (let bIndex = 0; bIndex < scratchActiveBuildings.length; bIndex++) {
    const building = scratchActiveBuildings[bIndex];
    const owner = building.getData('owner') as 0 | 1;
    const radius = getBuildingInfluenceRadius(building);
    const radiusSq = radius * radius;

    const minCol = Math.max(0, Math.floor((building.x - radius) / DOMINANCE_SAMPLE_SIZE));
    const maxCol = Math.min(cols - 1, Math.floor((building.x + radius) / DOMINANCE_SAMPLE_SIZE));
    const minRow = Math.max(0, Math.floor((building.y - radius) / DOMINANCE_SAMPLE_SIZE));
    const maxRow = Math.min(rows - 1, Math.floor((building.y + radius) / DOMINANCE_SAMPLE_SIZE));

    for (let gy = minRow; gy <= maxRow; gy++) {
      const y = Math.min(mapHeight - 1, gy * DOMINANCE_SAMPLE_SIZE + DOMINANCE_SAMPLE_SIZE / 2);
      const rowOffset = gy * cols;
      for (let gx = minCol; gx <= maxCol; gx++) {
        const index = rowOffset + gx;
        if (!land[index]) continue;

        const x = Math.min(mapWidth - 1, gx * DOMINANCE_SAMPLE_SIZE + DOMINANCE_SAMPLE_SIZE / 2);
        const dx = x - building.x;
        const dy = y - building.y;
        const distanceSq = dx * dx + dy * dy;
        if (distanceSq > radiusSq) continue;

        const nearest = nearestDistanceSq[index];
        if (distanceSq + DISTANCE_TIE_EPSILON < nearest) {
          nearestDistanceSq[index] = distanceSq;
          ownerBySample[index] = owner;
        } else if (
          Math.abs(distanceSq - nearest) <= DISTANCE_TIE_EPSILON &&
          ownerBySample[index] !== owner
        ) {
          ownerBySample[index] = -1;
        }
      }
    }
  }
  scratchActiveBuildings.length = 0;

  // EPIC #116 Phase 7: Supplied, garrisoned Border Forts project expanded
  // frontier territory; cutting their supply route or vacating their garrison
  // immediately collapses the extra reach.
  const districtSystem =
    asContext.systems?.emergentDistrictSystem ??
    (asContext.systems as { getEmergentDistrictSystem?: () => { getRealmOverview?(): RealmOverview } | undefined } | undefined)?.getEmergentDistrictSystem?.() ??
    (target as { emergentDistrictSystem?: { getRealmOverview?(): RealmOverview } }).emergentDistrictSystem ??
    (sceneAccessor?.emergentDistrictSystem as { getRealmOverview?(): RealmOverview } | undefined);
  const realmOverview = districtSystem?.getRealmOverview?.();
  if (realmOverview) {
    const fortProjections = getSuppliedFortTerritoryProjections(realmOverview);
    for (let fIndex = 0; fIndex < fortProjections.length; fIndex++) {
      const fort = fortProjections[fIndex];
      if (
        (fort.owner !== 0 && fort.owner !== 1) ||
        !Number.isFinite(fort.x) ||
        !Number.isFinite(fort.y) ||
        !Number.isFinite(fort.radius) ||
        fort.radius <= 0
      ) {
        continue;
      }
      const radius = fort.radius;
      const radiusSq = radius * radius;
      const minCol = Math.max(0, Math.floor((fort.x - radius) / DOMINANCE_SAMPLE_SIZE));
      const maxCol = Math.min(cols - 1, Math.floor((fort.x + radius) / DOMINANCE_SAMPLE_SIZE));
      const minRow = Math.max(0, Math.floor((fort.y - radius) / DOMINANCE_SAMPLE_SIZE));
      const maxRow = Math.min(rows - 1, Math.floor((fort.y + radius) / DOMINANCE_SAMPLE_SIZE));

      for (let gy = minRow; gy <= maxRow; gy++) {
        const y = Math.min(mapHeight - 1, gy * DOMINANCE_SAMPLE_SIZE + DOMINANCE_SAMPLE_SIZE / 2);
        const rowOffset = gy * cols;
        for (let gx = minCol; gx <= maxCol; gx++) {
          const index = rowOffset + gx;
          if (!land[index]) continue;

          const x = Math.min(mapWidth - 1, gx * DOMINANCE_SAMPLE_SIZE + DOMINANCE_SAMPLE_SIZE / 2);
          const dx = x - fort.x;
          const dy = y - fort.y;
          const distanceSq = dx * dx + dy * dy;
          if (distanceSq > radiusSq) continue;

          const nearest = nearestDistanceSq[index];
          if (distanceSq + DISTANCE_TIE_EPSILON < nearest) {
            nearestDistanceSq[index] = distanceSq;
            ownerBySample[index] = fort.owner;
          } else if (
            Math.abs(distanceSq - nearest) <= DISTANCE_TIE_EPSILON &&
            ownerBySample[index] !== fort.owner
          ) {
            ownerBySample[index] = -1;
          }
        }
      }
    }
  }

  // EPIC #116 Phase 7: Active military presence contributes tactical territorial
  // control on frontier land and can contest undefended opposing territory.
  const unitGroup =
    asContext.entities?.units ??
    (target as { units?: Phaser.GameObjects.Group | null }).units ??
    (sceneAccessor?.units as Phaser.GameObjects.Group | null | undefined);

  if (unitGroup) {
    const rawUnits = unitGroup.getChildren() as unknown as InfluenceBuilding[];
    const milOwnerBySample = scratchMilOwnerBySample;
    const milNearestDistSq = scratchMilNearestDistSq;
    let milInitialized = false;
    const milRadiusSq = MILITARY_CONTROL_RADIUS * MILITARY_CONTROL_RADIUS;

    for (let uIndex = 0; uIndex < rawUnits.length; uIndex++) {
      const unit = rawUnits[uIndex];
      if (!unit || unit.active === false) continue;
      if (!Number.isFinite(unit.x) || !Number.isFinite(unit.y)) continue;
      const owner = unit.getData('owner');
      const hp = unit.getData('hp');
      const unitType = unit.getData('unitType') as string | undefined;
      if (
        (owner !== 0 && owner !== 1)
        || typeof hp !== 'number'
        || !Number.isFinite(hp)
        || hp <= 0
        || unitType === 'Villager'
        || unitType === 'Animal'
      ) {
        continue;
      }

      if (!milInitialized) {
        milOwnerBySample.fill(-1, 0, sampleCount);
        milNearestDistSq.fill(Number.POSITIVE_INFINITY, 0, sampleCount);
        milInitialized = true;
      }

      const minCol = Math.max(0, Math.floor((unit.x - MILITARY_CONTROL_RADIUS) / DOMINANCE_SAMPLE_SIZE));
      const maxCol = Math.min(cols - 1, Math.floor((unit.x + MILITARY_CONTROL_RADIUS) / DOMINANCE_SAMPLE_SIZE));
      const minRow = Math.max(0, Math.floor((unit.y - MILITARY_CONTROL_RADIUS) / DOMINANCE_SAMPLE_SIZE));
      const maxRow = Math.min(rows - 1, Math.floor((unit.y + MILITARY_CONTROL_RADIUS) / DOMINANCE_SAMPLE_SIZE));

      for (let gy = minRow; gy <= maxRow; gy++) {
        const y = Math.min(mapHeight - 1, gy * DOMINANCE_SAMPLE_SIZE + DOMINANCE_SAMPLE_SIZE / 2);
        const rowOffset = gy * cols;
        for (let gx = minCol; gx <= maxCol; gx++) {
          const index = rowOffset + gx;
          if (!land[index]) continue;
          const x = Math.min(mapWidth - 1, gx * DOMINANCE_SAMPLE_SIZE + DOMINANCE_SAMPLE_SIZE / 2);
          const dx = x - unit.x;
          const dy = y - unit.y;
          const distanceSq = dx * dx + dy * dy;
          if (distanceSq > milRadiusSq) continue;

          const nearest = milNearestDistSq[index];
          if (distanceSq + DISTANCE_TIE_EPSILON < nearest) {
            milNearestDistSq[index] = distanceSq;
            milOwnerBySample[index] = owner;
          } else if (
            Math.abs(distanceSq - nearest) <= DISTANCE_TIE_EPSILON
            && milOwnerBySample[index] !== owner
          ) {
            milOwnerBySample[index] = -1;
          }
        }
      }
    }

    if (milInitialized) {
      for (let index = 0; index < sampleCount; index++) {
        if (!land[index]) continue;
        const milOwner = milOwnerBySample[index];
        if (milOwner === -1) continue;
        if (ownerBySample[index] === -1) {
          // Unclaimed frontier land is secured by the closest military force.
          ownerBySample[index] = milOwner;
        } else if (ownerBySample[index] !== milOwner) {
          // Hostile military presence inside undefended territory contests control.
          ownerBySample[index] = -1;
        }
      }
    }
  }

  let playerControlledSamples = 0;
  for (let index = 0; index < sampleCount; index++) {
    if (land[index] && ownerBySample[index] === 0) playerControlledSamples++;
  }

  const playerTerritoryPercent = playerControlledSamples / landSamples;
  if (asContext.state) {
    asContext.state.setPlayerTerritoryPercent(playerTerritoryPercent);
  }
  if ('playerTerritoryPercent' in target) {
    (target as { playerTerritoryPercent: number }).playerTerritoryPercent = playerTerritoryPercent;
  }
  if (sceneAccessor && 'playerTerritoryPercent' in sceneAccessor) {
    sceneAccessor.playerTerritoryPercent = playerTerritoryPercent;
  }

  if (playerTerritoryPercent < DOMINANCE_CONTROL_THRESHOLD) {
    if (asContext.state) {
      asContext.state.setDominanceProgress(0);
    }
    if ('dominanceProgress' in target) {
      (target as { dominanceProgress: number }).dominanceProgress = 0;
    }
    if (sceneAccessor && 'dominanceProgress' in sceneAccessor) {
      sceneAccessor.dominanceProgress = 0;
    }
    return;
  }

  const rawDominance =
    snapshot?.dominanceProgress ??
    (target as { dominanceProgress?: number }).dominanceProgress ??
    (sceneAccessor?.dominanceProgress as number | undefined) ??
    0;
  const currentDominance = Number.isFinite(rawDominance) && rawDominance > 0 ? rawDominance : 0;
  const newDominance = currentDominance + 1000;

  if (asContext.state) {
    asContext.state.setDominanceProgress(newDominance);
  }
  if ('dominanceProgress' in target) {
    (target as { dominanceProgress: number }).dominanceProgress = newDominance;
  }
  if (sceneAccessor && 'dominanceProgress' in sceneAccessor) {
    sceneAccessor.dominanceProgress = newDominance;
  }

  const feedbackSystem =
    asContext.systems?.feedbackSystem ??
    (target as { feedbackSystem?: { addNotification(text: string, type?: string, duration?: number): void } }).feedbackSystem ??
    (sceneAccessor?.feedbackSystem as { addNotification(text: string, type?: string, duration?: number): void } | undefined);

  const notifyFn =
    (target as { notify?: (text: string, type?: string, duration?: number) => void }).notify ??
    (sceneAccessor?.notify as ((text: string, type?: string, duration?: number) => void) | undefined);

  if (newDominance >= DOMINANCE_HOLD_TIME_MS) {
    if (asContext.state) {
      asContext.state.setVictoryType(VictoryType.DOMINANCE);
      asContext.state.setGameResult(GameResult.WON);
    }
    if ('victoryType' in target) {
      (target as { victoryType: VictoryType }).victoryType = VictoryType.DOMINANCE;
    }
    if ('gameResult' in target) {
      (target as { gameResult: GameResult }).gameResult = GameResult.WON;
    }
    if (sceneAccessor) {
      if ('victoryType' in sceneAccessor) sceneAccessor.victoryType = VictoryType.DOMINANCE;
      if ('gameResult' in sceneAccessor) sceneAccessor.gameResult = GameResult.WON;
    }
    feedbackSystem?.addNotification('🏆 Dominance Victory! You control the realm!', 'success', 30000);
    notifyFn?.('🏆 Dominance Victory! You control the realm!', 'success', 30000);
  } else if (
    newDominance >= DOMINANCE_HOLD_TIME_MS * 0.5 &&
    newDominance < DOMINANCE_HOLD_TIME_MS * 0.5 + 1000
  ) {
    feedbackSystem?.addNotification('⚠️ Dominance: 30 seconds until victory!', 'warning', 5000);
    notifyFn?.('⚠️ Dominance: 30 seconds until victory!', 'warning', 5000);
  }
}
