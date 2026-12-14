import type Phaser from 'phaser';
import { BUILDINGS } from '../../constants';
import { BuildingType, Season, UnitState, UnitType, type GameUnit } from '../../types';
import type { MainScene } from '../MainScene';
import {
  evaluateReconstructionPace,
  hasActiveCraftedGoodsChain,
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
import { toIsoElev } from '../utils/iso';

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
  private lastCueCount = 0;
  private lastCivicCueCount = 0;

  constructor(ctx: GameContext | GameContext<MainScene> | MainScene) {
    this.context = normalizeGameContext(ctx) as unknown as GameContext<MainScene>;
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
    }
    return this.graphics;
  }

  private isPlayerTownBellActive(): boolean {
    const villagerSystem =
      this.context.systems.getVillagerSystem?.() ??
      (this.context.scene as unknown as {
        villagerSystem?: { isTownBellActive?: (owner?: number) => boolean };
      }).villagerSystem;
    return villagerSystem?.isTownBellActive?.(0) === true;
  }

  public update(time: number): void {
    const unitsGroup = this.context.entities.getUnits?.();
    const buildingsGroup =
      this.context.entities.getBuildings?.() ??
      (this.context.scene as unknown as { buildings?: Phaser.GameObjects.Group }).buildings;

    const hasUnitsGroup = Boolean(unitsGroup && typeof unitsGroup.getChildren === 'function');
    const hasBuildingsGroup = Boolean(buildingsGroup && typeof buildingsGroup.getChildren === 'function');

    if (!hasUnitsGroup && !hasBuildingsGroup) {
      this.graphics?.clear();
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
      this.graphics?.clear();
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
    g.clear();

    const cam = this.context.scene.cameras?.main;
    if (cam && typeof cam.zoom === 'number' && cam.zoom < URBAN_TACTICAL_MIN_ZOOM) {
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

    const season = (this.context.scene as unknown as { currentSeason?: Season }).currentSeason;
    let rendered = 0;

    // 1. Military unit urban warfare tactical cues (district bastions + paved-road march chevrons)
    if (units.length > 0 && (terrain || districtSystem)) {
      // Pass 0 prioritizes selected & actively engaged defenders; Pass 1 covers remaining visible troops.
      for (let pass = 0; pass < 2 && rendered < MAX_URBAN_TACTICAL_CUES; pass++) {
        for (let i = 0; i < units.length && rendered < MAX_URBAN_TACTICAL_CUES; i++) {
          const u = units[i];
          if (!u || u.getData('owner') !== 0 || !COMBAT_UNIT_TYPES.has(u.unitType)) {
            continue;
          }

          const state = u.state as UnitState;
          const inCombat =
            state === UnitState.ATTACKING ||
            state === UnitState.CHASING ||
            state === UnitState.ATTACK_MOVE;
          const isPriority = Boolean(u.isSelected || inCombat);
          if ((pass === 0 && !isPriority) || (pass === 1 && isPriority)) {
            continue;
          }

          const elev = terrain?.getHeightAt?.(u.x, u.y) ?? 0;
          const iso = toIsoElev(u.x, u.y, elev);
          if (iso.x < minX || iso.x > maxX || iso.y < minY || iso.y > maxY) {
            continue;
          }

          let drewForUnit = false;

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

          if (auraStyle) {
            const pulseAlpha = computeUrbanCuePulseAlpha(
              auraStyle.strokeAlpha,
              auraStyle.pulseAmplitude,
              time,
              i,
            );
            const cy = iso.y + 2;
            if (typeof g.fillStyle === 'function' && typeof g.fillEllipse === 'function') {
              g.fillStyle(auraStyle.fillColor, auraStyle.fillAlpha);
              g.fillEllipse(iso.x, cy, auraStyle.radiusX * 2, auraStyle.radiusY * 2);
            }
            if (typeof g.lineStyle === 'function' && typeof g.strokeEllipse === 'function') {
              g.lineStyle(auraStyle.lineWidth, auraStyle.strokeColor, pulseAlpha);
              g.strokeEllipse(iso.x, cy, auraStyle.radiusX * 2, auraStyle.radiusY * 2);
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
              g.moveTo(iso.x - auraStyle.radiusX - tick, cy);
              g.lineTo(iso.x - auraStyle.radiusX + 1, cy);
              g.moveTo(iso.x + auraStyle.radiusX - 1, cy);
              g.lineTo(iso.x + auraStyle.radiusX + tick, cy);
              g.moveTo(iso.x, cy - auraStyle.radiusY - tick * 0.7);
              g.lineTo(iso.x, cy - auraStyle.radiusY + 1);
              g.moveTo(iso.x, cy + auraStyle.radiusY - 1);
              g.lineTo(iso.x, cy + auraStyle.radiusY + tick * 0.7);
              g.strokePath();
            }
            drewForUnit = true;
          }

          // 1b. Paved Roman road march pace chevron
          const body = u.body as Phaser.Physics.Arcade.Body | undefined;
          const vx = body?.velocity?.x ?? 0;
          const vy = body?.velocity?.y ?? 0;
          const speedSq = vx * vx + vy * vy;
          const hasActivePath = Boolean(u.path && u.pathStep < u.path.length);
          const isMoving =
            state === UnitState.MOVING_TO_RALLY ||
            state === UnitState.ATTACK_MOVE ||
            hasActivePath ||
            Boolean(u.flowTarget) ||
            speedSq > 16;

          const roadTier = isMoving ? (terrain?.getRoadTierAt?.(u.x, u.y) ?? 0) : 0;
          const marchStyle = resolveRoadMarchCueStyle(0, roadTier, isMoving, season);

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
              if (nextPt) {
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

            const tipX = iso.x - nx * marchStyle.trailOffset;
            const tipY = iso.y + 3 - ny * marchStyle.trailOffset;
            const tailX = tipX - nx * marchStyle.wingLength;
            const tailY = tipY - ny * marchStyle.wingLength;
            const wing = marchStyle.wingLength * 0.65;

            const chevronAlpha = computeUrbanCuePulseAlpha(
              marchStyle.chevronAlpha,
              marchStyle.pulseAmplitude,
              time,
              i + 7,
            );
            g.lineStyle(marchStyle.lineWidth, marchStyle.chevronColor, chevronAlpha);
            g.beginPath();
            g.moveTo(tailX + px * wing, tailY + py * wing);
            g.lineTo(tipX, tipY);
            g.lineTo(tailX - px * wing, tailY - py * wing);
            g.strokePath();
            drewForUnit = true;
          }

          if (drewForUnit) {
            rendered++;
          }
        }
      }
    }

    // 2. Civic building cues (Town Bell alarm beacons + active urban reconstruction overlays)
    let civicRendered = 0;
    if (buildings.length > 0) {
      const townBellActive = this.isPlayerTownBellActive();
      const bMinX = hasViewBounds ? minX - BUILDING_VIEW_EXTRA_PADDING : -Infinity;
      const bMaxX = hasViewBounds ? maxX + BUILDING_VIEW_EXTRA_PADDING : Infinity;
      const bMinY = hasViewBounds ? minY - BUILDING_VIEW_EXTRA_PADDING : -Infinity;
      const bMaxY = hasViewBounds ? maxY + BUILDING_VIEW_EXTRA_PADDING : Infinity;

      const getRoadTierAt = terrain?.getRoadTierAt
        ? (rx: number, ry: number) => terrain.getRoadTierAt(rx, ry)
        : terrain?.emergentRoads?.getRoadTierAt
          ? (rx: number, ry: number) => terrain.emergentRoads.getRoadTierAt(rx, ry)
          : undefined;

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

        const buildingType = b.getData('type') as BuildingType | undefined;
        const bellStyle = resolveTownBellBeaconStyle(0, buildingType, townBellActive);
        const isRepairing = b.getData('repairing') === true;
        if (!bellStyle && !isRepairing) {
          continue;
        }

        const elev = terrain?.getHeightAt?.(bx, by) ?? 0;
        const iso = toIsoElev(bx, by, elev);
        if (iso.x < bMinX || iso.x > bMaxX || iso.y < bMinY || iso.y > bMaxY) {
          continue;
        }

        let drewForBuilding = false;

        // 2a. Town Bell civic alarm beacon on Town Centers & Castles
        if (bellStyle) {
          const wave = computeTownBellWaveProgress(time, i);
          const waveAlpha = bellStyle.waveMaxAlpha * (1 - wave);
          const waveRx = bellStyle.radiusX + wave * bellStyle.waveExpansion;
          const waveRy = bellStyle.radiusY + wave * bellStyle.waveExpansion * 0.58;
          const anchorAlpha = computeUrbanCuePulseAlpha(bellStyle.baseStrokeAlpha, 0.14, time, i);

          if (typeof g.fillStyle === 'function' && typeof g.fillEllipse === 'function') {
            g.fillStyle(bellStyle.fillColor, bellStyle.fillAlpha);
            g.fillEllipse(iso.x, iso.y, bellStyle.radiusX * 2, bellStyle.radiusY * 2);
          }
          if (typeof g.lineStyle === 'function' && typeof g.strokeEllipse === 'function') {
            g.lineStyle(bellStyle.lineWidth, bellStyle.ringColor, anchorAlpha);
            g.strokeEllipse(iso.x, iso.y, bellStyle.radiusX * 2, bellStyle.radiusY * 2);

            if (waveAlpha > 0.02) {
              g.lineStyle(bellStyle.lineWidth * 0.9, bellStyle.waveColor, waveAlpha);
              g.strokeEllipse(iso.x, iso.y, waveRx * 2, waveRy * 2);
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
            g.moveTo(iso.x - bellStyle.radiusX - tick, iso.y);
            g.lineTo(iso.x - bellStyle.radiusX + 2, iso.y);
            g.moveTo(iso.x + bellStyle.radiusX - 2, iso.y);
            g.lineTo(iso.x + bellStyle.radiusX + tick, iso.y);
            g.moveTo(iso.x, iso.y - bellStyle.radiusY - tick * 0.65);
            g.lineTo(iso.x, iso.y - bellStyle.radiusY + 2);
            g.moveTo(iso.x, iso.y + bellStyle.radiusY - 2);
            g.lineTo(iso.x, iso.y + bellStyle.radiusY + tick * 0.65);
            g.strokePath();
          }
          drewForBuilding = true;
        }

        // 2b. Active urban reconstruction ring & progress bar
        if (isRepairing) {
          const hp = Number(b.getData('hp'));
          const maxHp = Number(b.getData('maxHp'));
          if (craftedGoodsActive === undefined) {
            craftedGoodsActive = hasActiveCraftedGoodsChain(
              this.context.systems.getLogisticsCartSystem?.()?.getProductionChains?.(0),
            );
          }
          const district = districtSystem?.getDistrictAt?.(bx, by) ?? null;
          const roadTier = sampleAdjacentRoadTier(bx, by, getRoadTierAt);
          const pace = evaluateReconstructionPace({
            districtArchetype: district?.archetype,
            districtStatus: district?.status,
            districtName: district?.name,
            roadTier,
            craftedGoodsActive,
            isUnderAttack: b.getData('underAttack') === true,
          });
          const reconStyle = resolveReconstructionOverlayStyle(0, true, hp, maxHp, pace);

          if (reconStyle) {
            const def = buildingType ? BUILDINGS[buildingType] : undefined;
            const rx = Math.max(26, (def?.width ?? 64) * 0.48);
            const ry = Math.max(15, (def?.height ?? 64) * 0.28);
            const pulseAlpha = computeUrbanCuePulseAlpha(
              reconStyle.strokeAlpha,
              reconStyle.pulseAmplitude,
              time,
              i + 13,
            );

            if (typeof g.fillStyle === 'function' && typeof g.fillEllipse === 'function') {
              g.fillStyle(reconStyle.fillColor, reconStyle.fillAlpha);
              g.fillEllipse(iso.x, iso.y, rx * 2, ry * 2);
            }
            if (typeof g.lineStyle === 'function' && typeof g.strokeEllipse === 'function') {
              g.lineStyle(reconStyle.lineWidth, reconStyle.ringColor, pulseAlpha);
              g.strokeEllipse(iso.x, iso.y, rx * 2, ry * 2);
              if (reconStyle.showDoubleRing) {
                g.lineStyle(1.25, reconStyle.barFillColor, pulseAlpha * 0.65);
                g.strokeEllipse(iso.x, iso.y, (rx + 5) * 2, (ry + 3) * 2);
              }
            }

            if (typeof g.fillStyle === 'function' && typeof g.fillRect === 'function') {
              const progress = computeReconstructionProgressRatio(hp, maxHp);
              const barX = iso.x - REPAIR_BAR_WIDTH / 2;
              const barY = iso.y + ry + 5;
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

        if (drewForBuilding) {
          civicRendered++;
        }
      }
    }

    this.lastCueCount = rendered;
    this.lastCivicCueCount = civicRendered;
  }

  public destroy(): void {
    this.graphics?.destroy();
    this.graphics = undefined;
    this.lastCueCount = 0;
    this.lastCivicCueCount = 0;
  }
}
