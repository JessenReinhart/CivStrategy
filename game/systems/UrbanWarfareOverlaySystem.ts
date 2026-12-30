import type Phaser from 'phaser';
import { BUILDINGS, TERRAIN_CONFIG } from '../../constants';
import { BuildingType, Season, UnitState, UnitType, type GameUnit } from '../../types';
import type { MainScene } from '../MainScene';
import {
  evaluateReconstructionPace,
  hasActiveCraftedGoodsChain,
  type ReconstructionContext,
} from '../runtime/CivicReconstructionModel';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { sampleAdjacentRoadTier } from '../runtime/SelectedBuildingContextModel';
import {
  MAX_CIVIC_BUILDING_CUES,
  MAX_URBAN_TACTICAL_CUES,
  URBAN_TACTICAL_MIN_ZOOM,
  URBAN_TACTICAL_VIEW_PADDING,
  computeReconstructionProgressRatio,
  computeTownBellWaveProgress,
  computeUrbanCuePulseAlpha,
  resolveDistrictDefenseAuraStyle,
  resolveReconstructionOverlayStyle,
  resolveRoadMarchCueStyle,
  resolveTownBellBeaconStyle,
} from '../runtime/UrbanWarfareVisualModel';

const COMBAT_UNIT_TYPES: ReadonlySet<UnitType> = new Set([
  UnitType.PIKESMAN,
  UnitType.ARCHER,
  UnitType.CAVALRY,
  UnitType.LEGION,
  UnitType.SLINGER,
  UnitType.AXEMAN,
  UnitType.HOPLITE,
  UnitType.CHARIOT,
  UnitType.RAM,
]);

const OVERLAY_DEPTH = -3999;
const MAX_UNIT_POPULATION_FOR_OVERLAY = 500;
const BUILDING_VIEW_EXTRA_PADDING = 48;
const REPAIR_BAR_WIDTH = 36;
const REPAIR_BAR_HEIGHT = 4;

type BuildingLike = Phaser.GameObjects.GameObject & {
  x?: number;
  y?: number;
  active?: boolean;
};

/**
 * Dedicated world-space tactical & civic overlay for Living City urban warfare:
 * - Friendly intact district defense bastion auras (+20% Military / +15% Civic / +10% Urban)
 * - Paved Roman road march pace chevrons for moving player military units
 * - Town Bell civic alarm beacons on player Town Centers & Castles
 * - Active urban reconstruction rings & progress bars color-coded by live repair pace
 *
 * Uses a single reusable Phaser Graphics object, zero per-frame allocations,
 * camera frustum & zoom LOD culling, and hard per-frame cue caps to protect
 * the 60 FPS large-battle guardrail.
 */
export class UrbanWarfareOverlaySystem {
  private readonly context: GameContext<MainScene>;
  private graphics?: Phaser.GameObjects.Graphics;
  private graphicsDirty = false;
  private destroyed = false;
  private lastCueCount = 0;
  private lastCivicCueCount = 0;
  // Reusable scratch buffers for single-pass Pass 0 -> Pass 1 unit filtering (zero per-frame allocations).
  private readonly nonPriorityUnits: GameUnit[] = [];
  private readonly nonPriorityIndices: number[] = [];
  // Cached static elevated isometric coordinates for buildings (buildings never move).
  private readonly buildingIsoCache = new WeakMap<BuildingLike, { x: number; y: number }>();
  private activeTerrainForRoadSample?: ReturnType<NonNullable<GameContext<MainScene>['systems']['getTerrainSystem']>>;
  private readonly boundGetRoadTierAt = (rx: number, ry: number): number => {
    const terrain = this.activeTerrainForRoadSample;
    if (!terrain) return 0;
    if (typeof terrain.getRoadTierAt === 'function') {
      return terrain.getRoadTierAt(rx, ry);
    }
    return terrain.emergentRoads?.getRoadTierAt?.(rx, ry) ?? 0;
  };
  private readonly reconstructionContextScratch: {
    districtArchetype: ReconstructionContext['districtArchetype'];
    districtStatus: ReconstructionContext['districtStatus'];
    districtName: ReconstructionContext['districtName'];
    roadTier: number;
    craftedGoodsActive: boolean;
    isUnderAttack: boolean;
  } = {
    districtArchetype: undefined,
    districtStatus: undefined,
    districtName: undefined,
    roadTier: 0,
    craftedGoodsActive: false,
    isUnderAttack: false,
  };

  constructor(ctx: GameContext | GameContext<MainScene> | MainScene) {
    this.context = normalizeGameContext(ctx) as unknown as GameContext<MainScene>;
    this.context.events?.once?.('shutdown', this.destroy, this);
  }

  public getLastCueCount(): number {
    return this.lastCueCount;
  }

  public getLastCivicCueCount(): number {
    return this.lastCivicCueCount;
  }

  private ensureGraphics(): Phaser.GameObjects.Graphics | undefined {
    if (!this.graphics && typeof this.context.scene.add?.graphics === 'function') {
      this.graphics = this.context.scene.add.graphics().setDepth(OVERLAY_DEPTH);
      (this.context.scene as unknown as {
        uiCamera?: { ignore?: (obj: Phaser.GameObjects.GameObject) => void };
      }).uiCamera?.ignore?.(this.graphics);
    }
    return this.graphics;
  }

  private clearGraphicsIfDirty(): void {
    if (this.graphicsDirty) {
      this.graphics?.clear();
      this.graphicsDirty = false;
    }
  }

  private isPlayerTownBellActive(): boolean {
    const villagerSystem =
      this.context.systems.getVillagerSystem?.() ??
      (this.context.scene as unknown as {
        villagerSystem?: { isTownBellActive?: (owner?: number) => boolean };
      }).villagerSystem;
    return villagerSystem?.isTownBellActive?.(0) === true;
  }

  private renderUnitCue(
    u: GameUnit,
    unitIndex: number,
    inCombat: boolean,
    time: number,
    season: Season | undefined,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    terrain: ReturnType<NonNullable<GameContext<MainScene>['systems']['getTerrainSystem']>> | undefined,
    districtSystem: ReturnType<NonNullable<GameContext<MainScene>['systems']['getEmergentDistrictSystem']>> | undefined,
    g: Phaser.GameObjects.Graphics,
  ): boolean {
    if (!Number.isFinite(u.x) || !Number.isFinite(u.y)) {
      return false;
    }
    // isoX is elevation-invariant; reject horizontally off-screen units before probing terrain height.
    const isoX = u.x - u.y;
    if (isoX < minX || isoX > maxX) {
      return false;
    }

    const rawElev = terrain?.getHeightAt?.(u.x, u.y);
    const elev = typeof rawElev === 'number' && Number.isFinite(rawElev) ? rawElev : 0;
    const lift = Math.max(0, elev - TERRAIN_CONFIG.WATER_LEVEL) * TERRAIN_CONFIG.HEIGHT_LIFT;
    const isoY = (u.x + u.y) * 0.5 - lift;
    if (isoY < minY || isoY > maxY) {
      return false;
    }

    // 1a. Friendly intact district defense bastion aura
    const districtMods = districtSystem?.getCombatModifiersAt?.(u.x, u.y, 0);
    const auraStyle = districtMods
      ? resolveDistrictDefenseAuraStyle(
        0,
        districtMods.defenseBonus,
        districtMods.archetype,
        inCombat,
      )
      : null;

    // 1b. Paved Roman road march pace chevron
    const state = u.state as UnitState;
    const body = u.body as Phaser.Physics.Arcade.Body | undefined;
    const rawVx = body?.velocity?.x;
    const rawVy = body?.velocity?.y;
    const vx = typeof rawVx === 'number' && Number.isFinite(rawVx) ? rawVx : 0;
    const vy = typeof rawVy === 'number' && Number.isFinite(rawVy) ? rawVy : 0;
    const speedSq = vx * vx + vy * vy;
    const hasActivePath = Boolean(u.path && u.pathStep < u.path.length);
    const isMoving =
      state === UnitState.MOVING_TO_RALLY ||
      state === UnitState.ATTACK_MOVE ||
      hasActivePath ||
      Boolean(u.flowTarget) ||
      speedSq > 16;

    const roadTier = isMoving ? (terrain?.getRoadTierAt?.(u.x, u.y) ?? 0) : 0;
    const marchStyle = isMoving && roadTier > 0
      ? resolveRoadMarchCueStyle(0, roadTier, true, season)
      : null;

    if (!auraStyle && !marchStyle) {
      return false;
    }

    let drewForUnit = false;

    if (auraStyle) {
      const pulseAlpha = computeUrbanCuePulseAlpha(
        auraStyle.strokeAlpha,
        auraStyle.pulseAmplitude,
        time,
        unitIndex,
      );
      const cy = isoY + 2;
      if (typeof g.fillStyle === 'function' && typeof g.fillEllipse === 'function') {
        g.fillStyle(auraStyle.fillColor, auraStyle.fillAlpha);
        g.fillEllipse(isoX, cy, auraStyle.radiusX * 2, auraStyle.radiusY * 2);
      }
      if (typeof g.lineStyle === 'function' && typeof g.strokeEllipse === 'function') {
        g.lineStyle(auraStyle.lineWidth, auraStyle.strokeColor, pulseAlpha);
        g.strokeEllipse(isoX, cy, auraStyle.radiusX * 2, auraStyle.radiusY * 2);
      }
      if (
        auraStyle.showBastionTicks &&
        typeof g.beginPath === 'function' &&
        typeof g.moveTo === 'function' &&
        typeof g.lineTo === 'function' &&
        typeof g.strokePath === 'function'
      ) {
        const tick = 3.5;
        g.lineStyle(auraStyle.lineWidth, auraStyle.accentColor, pulseAlpha);
        g.beginPath();
        g.moveTo(isoX - auraStyle.radiusX - tick, cy);
        g.lineTo(isoX - auraStyle.radiusX + 1, cy);
        g.moveTo(isoX + auraStyle.radiusX - 1, cy);
        g.lineTo(isoX + auraStyle.radiusX + tick, cy);
        g.moveTo(isoX, cy - auraStyle.radiusY - tick * 0.7);
        g.lineTo(isoX, cy - auraStyle.radiusY + 1);
        g.moveTo(isoX, cy + auraStyle.radiusY - 1);
        g.lineTo(isoX, cy + auraStyle.radiusY + tick * 0.7);
        g.strokePath();
      }
      drewForUnit = true;
    }

    if (
      marchStyle &&
      typeof g.lineStyle === 'function' &&
      typeof g.beginPath === 'function' &&
      typeof g.moveTo === 'function' &&
      typeof g.lineTo === 'function' &&
      typeof g.strokePath === 'function'
    ) {
      let dirWx = vx;
      let dirWy = vy;
      if (dirWx * dirWx + dirWy * dirWy <= 1) {
        const nextPt = hasActivePath ? u.path![u.pathStep] : u.flowTarget;
        if (nextPt && Number.isFinite(nextPt.x) && Number.isFinite(nextPt.y)) {
          dirWx = nextPt.x - u.x;
          dirWy = nextPt.y - u.y;
        }
      }
      const isoDx = dirWx - dirWy;
      const isoDy = (dirWx + dirWy) * 0.5;
      const isoLen = Math.hypot(isoDx, isoDy);
      const nx = isoLen > 0.001 ? isoDx / isoLen : 1;
      const ny = isoLen > 0.001 ? isoDy / isoLen : 0;
      const px = -ny;
      const py = nx;

      const tipX = isoX - nx * marchStyle.trailOffset;
      const tipY = isoY + 3 - ny * marchStyle.trailOffset;
      const tailX = tipX - nx * marchStyle.wingLength;
      const tailY = tipY - ny * marchStyle.wingLength;
      const wing = marchStyle.wingLength * 0.65;

      const chevronAlpha = computeUrbanCuePulseAlpha(
        marchStyle.chevronAlpha,
        marchStyle.pulseAmplitude,
        time,
        unitIndex + 7,
      );
      g.lineStyle(marchStyle.lineWidth, marchStyle.chevronColor, chevronAlpha);
      g.beginPath();
      g.moveTo(tailX + px * wing, tailY + py * wing);
      g.lineTo(tipX, tipY);
      g.lineTo(tailX - px * wing, tailY - py * wing);
      g.strokePath();
      drewForUnit = true;
    }

    return drewForUnit;
  }

  public update(time: number): void {
    if (this.destroyed) return;
    const safeTime = Number.isFinite(time) ? time : 0;

    const unitsGroup = this.context.entities.getUnits?.();
    const buildingsGroup =
      this.context.entities.getBuildings?.() ??
      (this.context.scene as unknown as { buildings?: Phaser.GameObjects.Group }).buildings;

    const hasUnitsGroup = Boolean(unitsGroup && typeof unitsGroup.getChildren === 'function');
    const hasBuildingsGroup = Boolean(buildingsGroup && typeof buildingsGroup.getChildren === 'function');

    if (!hasUnitsGroup && !hasBuildingsGroup) {
      this.clearGraphicsIfDirty();
      this.lastCueCount = 0;
      this.lastCivicCueCount = 0;
      return;
    }

    const units = hasUnitsGroup ? (unitsGroup!.getChildren() as unknown as GameUnit[]) : [];
    const buildings = hasBuildingsGroup ? (buildingsGroup!.getChildren() as unknown as BuildingLike[]) : [];
    const stressConfig = (this.context.scene as unknown as {
      stressTestConfig?: { peaceful?: boolean };
    }).stressTestConfig;
    const peacefulStress = Boolean(stressConfig?.peaceful);

    if (peacefulStress || units.length >= MAX_UNIT_POPULATION_FOR_OVERLAY) {
      this.clearGraphicsIfDirty();
      this.lastCueCount = 0;
      this.lastCivicCueCount = 0;
      return;
    }

    const g = this.ensureGraphics();
    if (!g) {
      this.lastCueCount = 0;
      this.lastCivicCueCount = 0;
      return;
    }
    this.clearGraphicsIfDirty();

    const cam = this.context.scene.cameras?.main;
    if (cam && typeof cam.zoom === 'number' && (!Number.isFinite(cam.zoom) || cam.zoom < URBAN_TACTICAL_MIN_ZOOM)) {
      this.lastCueCount = 0;
      this.lastCivicCueCount = 0;
      return;
    }

    const terrain = this.context.systems.getTerrainSystem?.();
    const districtSystem = this.context.systems.getEmergentDistrictSystem?.();

    const worldView = cam?.worldView;
    const hasViewBounds =
      worldView != null &&
      Number.isFinite(worldView.left) &&
      Number.isFinite(worldView.right) &&
      Number.isFinite(worldView.top) &&
      Number.isFinite(worldView.bottom);
    const minX = hasViewBounds ? worldView.left - URBAN_TACTICAL_VIEW_PADDING : -Infinity;
    const maxX = hasViewBounds ? worldView.right + URBAN_TACTICAL_VIEW_PADDING : Infinity;
    const minY = hasViewBounds ? worldView.top - URBAN_TACTICAL_VIEW_PADDING : -Infinity;
    const maxY = hasViewBounds ? worldView.bottom + URBAN_TACTICAL_VIEW_PADDING : Infinity;

    const season =
      (this.context.scene as unknown as { currentSeason?: Season }).currentSeason ??
      this.context.state?.getSnapshot?.()?.currentSeason;
    let rendered = 0;

    // 1. Military unit urban warfare tactical cues (district bastions + paved-road march chevrons)
    if (units.length > 0 && (terrain || districtSystem)) {
      this.nonPriorityUnits.length = 0;
      this.nonPriorityIndices.length = 0;

      // Pass 0 prioritizes selected & actively engaged defenders while buffering visible non-priority combat units.
      for (let i = 0; i < units.length && rendered < MAX_URBAN_TACTICAL_CUES; i++) {
        const u = units[i];
        if (
          !u ||
          u.active === false ||
          !Number.isFinite(u.x) ||
          !Number.isFinite(u.y) ||
          typeof u.getData !== 'function' ||
          u.getData('owner') !== 0 ||
          !COMBAT_UNIT_TYPES.has(u.unitType)
        ) {
          continue;
        }
        const unitHp = u.getData('hp');
        if (typeof unitHp === 'number' && unitHp <= 0) {
          continue;
        }

        const state = u.state as UnitState;
        const inCombat =
          state === UnitState.ATTACKING ||
          state === UnitState.CHASING ||
          state === UnitState.ATTACK_MOVE;
        const isPriority = Boolean(u.isSelected || inCombat);
        if (!isPriority) {
          // Pre-cull horizontally off-screen non-priority units before buffering for Pass 1.
          const isoX = u.x - u.y;
          if (isoX < minX || isoX > maxX) {
            continue;
          }
          this.nonPriorityUnits.push(u);
          this.nonPriorityIndices.push(i);
          continue;
        }

        if (
          this.renderUnitCue(
            u,
            i,
            inCombat,
            safeTime,
            season,
            minX,
            maxX,
            minY,
            maxY,
            terrain,
            districtSystem,
            g,
          )
        ) {
          rendered++;
        }
      }

      // Pass 1 covers remaining visible non-priority troops without re-scanning non-player/non-combat units.
      for (let j = 0; j < this.nonPriorityUnits.length && rendered < MAX_URBAN_TACTICAL_CUES; j++) {
        if (
          this.renderUnitCue(
            this.nonPriorityUnits[j],
            this.nonPriorityIndices[j],
            false,
            safeTime,
            season,
            minX,
            maxX,
            minY,
            maxY,
            terrain,
            districtSystem,
            g,
          )
        ) {
          rendered++;
        }
      }
      this.nonPriorityUnits.length = 0;
      this.nonPriorityIndices.length = 0;
    }

    // 2. Civic building cues (Town Bell alarm beacons + active urban reconstruction overlays)
    let civicRendered = 0;
    if (buildings.length > 0) {
      const townBellActive = this.isPlayerTownBellActive();
      const bMinX = hasViewBounds ? minX - BUILDING_VIEW_EXTRA_PADDING : -Infinity;
      const bMaxX = hasViewBounds ? maxX + BUILDING_VIEW_EXTRA_PADDING : Infinity;
      const bMinY = hasViewBounds ? minY - BUILDING_VIEW_EXTRA_PADDING : -Infinity;
      const bMaxY = hasViewBounds ? maxY + BUILDING_VIEW_EXTRA_PADDING : Infinity;

      const hasRoadTierSampler =
        typeof terrain?.getRoadTierAt === 'function' ||
        typeof terrain?.emergentRoads?.getRoadTierAt === 'function';
      this.activeTerrainForRoadSample = hasRoadTierSampler ? terrain : undefined;
      const roadTierSampler = hasRoadTierSampler ? this.boundGetRoadTierAt : undefined;
      let craftedGoodsActive: boolean | undefined;

      for (let i = 0; i < buildings.length && civicRendered < MAX_CIVIC_BUILDING_CUES; i++) {
        const b = buildings[i];
        if (!b || b.active === false || typeof b.getData !== 'function') {
          continue;
        }
        if (b.getData('owner') !== 0 || b.getData('constructionComplete') === false) {
          continue;
        }

        const bx = b.x;
        const by = b.y;
        if (typeof bx !== 'number' || typeof by !== 'number' || !Number.isFinite(bx) || !Number.isFinite(by)) {
          continue;
        }

        // Spawned and restored buildings carry their definition under `def`
        // (`def.type`, `def.width`, `def.height`); lightweight hosts may store
        // the bare type directly.
        const def = b.getData('def') as
          | { type?: BuildingType; width?: number; height?: number }
          | undefined;
        const rawType = def?.type ?? b.getData('type');
        const buildingType =
          typeof rawType === 'string' && Object.prototype.hasOwnProperty.call(BUILDINGS, rawType)
            ? (rawType as BuildingType)
            : undefined;
        const bellStyle = resolveTownBellBeaconStyle(0, buildingType, townBellActive);
        const isRepairing = b.getData('repairing') === true;
        if (!bellStyle && !isRepairing) {
          continue;
        }

        // Elevation-invariant horizontal cull before consulting cache or terrain height.
        const rawIsoX = bx - by;
        if (rawIsoX < bMinX || rawIsoX > bMaxX) {
          continue;
        }

        let cachedIso = this.buildingIsoCache.get(b);
        if (!cachedIso) {
          const rawElev = terrain?.getHeightAt?.(bx, by);
          const elev = typeof rawElev === 'number' && Number.isFinite(rawElev) ? rawElev : 0;
          const lift = Math.max(0, elev - TERRAIN_CONFIG.WATER_LEVEL) * TERRAIN_CONFIG.HEIGHT_LIFT;
          cachedIso = { x: rawIsoX, y: (bx + by) * 0.5 - lift };
          this.buildingIsoCache.set(b, cachedIso);
        }
        const isoX = cachedIso.x;
        const isoY = cachedIso.y;
        if (isoY < bMinY || isoY > bMaxY) {
          continue;
        }

        let drewForBuilding = false;

        // 2a. Town Bell civic alarm beacon on Town Centers & Castles
        if (bellStyle) {
            const wave = computeTownBellWaveProgress(safeTime, i);
            const waveAlpha = bellStyle.waveMaxAlpha * (1 - wave);
            const waveRx = bellStyle.radiusX + wave * bellStyle.waveExpansion;
            const waveRy = bellStyle.radiusY + wave * bellStyle.waveExpansion * 0.58;
            const anchorAlpha = computeUrbanCuePulseAlpha(bellStyle.baseStrokeAlpha, 0.14, safeTime, i);

            if (typeof g.fillStyle === 'function' && typeof g.fillEllipse === 'function') {
              g.fillStyle(bellStyle.fillColor, bellStyle.fillAlpha);
              g.fillEllipse(isoX, isoY, bellStyle.radiusX * 2, bellStyle.radiusY * 2);
            }
            if (typeof g.lineStyle === 'function' && typeof g.strokeEllipse === 'function') {
              g.lineStyle(bellStyle.lineWidth, bellStyle.ringColor, anchorAlpha);
              g.strokeEllipse(isoX, isoY, bellStyle.radiusX * 2, bellStyle.radiusY * 2);

              if (waveAlpha > 0.02) {
                g.lineStyle(bellStyle.lineWidth * 0.9, bellStyle.waveColor, waveAlpha);
                g.strokeEllipse(isoX, isoY, waveRx * 2, waveRy * 2);
              }
            }
            if (
              typeof g.lineStyle === 'function' &&
              typeof g.beginPath === 'function' &&
              typeof g.moveTo === 'function' &&
              typeof g.lineTo === 'function' &&
              typeof g.strokePath === 'function'
            ) {
              const tick = 6;
              g.lineStyle(bellStyle.lineWidth, bellStyle.ringColor, anchorAlpha);
              g.beginPath();
              g.moveTo(isoX - bellStyle.radiusX - tick, isoY);
              g.lineTo(isoX - bellStyle.radiusX + 2, isoY);
              g.moveTo(isoX + bellStyle.radiusX - 2, isoY);
              g.lineTo(isoX + bellStyle.radiusX + tick, isoY);
              g.moveTo(isoX, isoY - bellStyle.radiusY - tick * 0.65);
              g.lineTo(isoX, isoY - bellStyle.radiusY + 2);
              g.moveTo(isoX, isoY + bellStyle.radiusY - 2);
              g.lineTo(isoX, isoY + bellStyle.radiusY + tick * 0.65);
              g.strokePath();
            }
            drewForBuilding = true;
        }

        // 2b. Active urban reconstruction ring & progress bar
        if (isRepairing) {
          const rawHp = b.getData('hp');
          const rawMaxHp = b.getData('maxHp');
          if (
            typeof rawHp === 'number' &&
            typeof rawMaxHp === 'number' &&
            Number.isFinite(rawHp) &&
            Number.isFinite(rawMaxHp) &&
            rawMaxHp > 0 &&
            rawHp < rawMaxHp
          ) {
            if (craftedGoodsActive === undefined) {
              craftedGoodsActive = hasActiveCraftedGoodsChain(
                this.context.systems.getLogisticsCartSystem?.()?.getProductionChains?.(0),
              );
            }
            const district = districtSystem?.getDistrictAt?.(bx, by) ?? null;
            const roadTier = sampleAdjacentRoadTier(bx, by, roadTierSampler);
            const paceInput = this.reconstructionContextScratch;
            paceInput.districtArchetype = district?.archetype;
            paceInput.districtStatus = district?.status;
            paceInput.districtName = district?.name;
            paceInput.roadTier = roadTier;
            paceInput.craftedGoodsActive = craftedGoodsActive;
            paceInput.isUnderAttack = b.getData('underAttack') === true;
            const pace = evaluateReconstructionPace(paceInput);
            const reconStyle = resolveReconstructionOverlayStyle(0, true, rawHp, rawMaxHp, pace);

            if (reconStyle) {
              const rx = Math.max(26, (def?.width ?? 64) * 0.48);
              const ry = Math.max(15, (def?.height ?? 64) * 0.28);
              const pulseAlpha = computeUrbanCuePulseAlpha(
                reconStyle.strokeAlpha,
                reconStyle.pulseAmplitude,
                safeTime,
                i + 13,
              );

              if (typeof g.fillStyle === 'function' && typeof g.fillEllipse === 'function') {
                g.fillStyle(reconStyle.fillColor, reconStyle.fillAlpha);
                g.fillEllipse(isoX, isoY, rx * 2, ry * 2);
              }
              if (typeof g.lineStyle === 'function' && typeof g.strokeEllipse === 'function') {
                g.lineStyle(reconStyle.lineWidth, reconStyle.ringColor, pulseAlpha);
                g.strokeEllipse(isoX, isoY, rx * 2, ry * 2);
                if (reconStyle.showDoubleRing) {
                  g.lineStyle(1.25, reconStyle.barFillColor, pulseAlpha * 0.65);
                  g.strokeEllipse(isoX, isoY, (rx + 5) * 2, (ry + 3) * 2);
                }
              }

              if (typeof g.fillStyle === 'function' && typeof g.fillRect === 'function') {
                const progress = computeReconstructionProgressRatio(rawHp, rawMaxHp);
                const barX = isoX - REPAIR_BAR_WIDTH / 2;
                const barY = isoY + ry + 5;
                g.fillStyle(reconStyle.barTrackColor, 0.85);
                g.fillRect(barX - 1, barY - 1, REPAIR_BAR_WIDTH + 2, REPAIR_BAR_HEIGHT + 2);
                if (progress > 0) {
                  g.fillStyle(reconStyle.barFillColor, 0.95);
                  g.fillRect(barX, barY, Math.max(2, Math.round(REPAIR_BAR_WIDTH * progress)), REPAIR_BAR_HEIGHT);
                }
              }
              drewForBuilding = true;
            }
          }
        }

        if (drewForBuilding) {
          civicRendered++;
        }
      }
    }

    this.activeTerrainForRoadSample = undefined;
    if (rendered > 0 || civicRendered > 0) {
      this.graphicsDirty = true;
    }
    this.lastCueCount = rendered;
    this.lastCivicCueCount = civicRendered;
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.context.events?.off?.('shutdown', this.destroy, this);
    this.activeTerrainForRoadSample = undefined;
    this.reconstructionContextScratch.districtArchetype = undefined;
    this.reconstructionContextScratch.districtStatus = undefined;
    this.reconstructionContextScratch.districtName = undefined;
    this.reconstructionContextScratch.roadTier = 0;
    this.reconstructionContextScratch.craftedGoodsActive = false;
    this.reconstructionContextScratch.isUnderAttack = false;
    this.graphics?.destroy();
    this.graphics = undefined;
    this.graphicsDirty = false;
    this.nonPriorityUnits.length = 0;
    this.nonPriorityIndices.length = 0;
    this.lastCueCount = 0;
    this.lastCivicCueCount = 0;
  }
}
