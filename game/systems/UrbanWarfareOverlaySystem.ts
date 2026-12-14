import type Phaser from 'phaser';
import { Season, UnitState, UnitType, type GameUnit } from '../../types';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import {
  MAX_URBAN_TACTICAL_CUES,
  URBAN_TACTICAL_MIN_ZOOM,
  URBAN_TACTICAL_VIEW_PADDING,
  computeUrbanCuePulseAlpha,
  resolveDistrictDefenseAuraStyle,
  resolveRoadMarchCueStyle,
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

/**
 * Dedicated world-space tactical overlay for Living City urban warfare:
 * - Friendly intact district defense bastion auras (+20% Military / +15% Civic / +10% Urban)
 * - Paved Roman road march pace chevrons for moving player military units
 *
 * Uses a single reusable Phaser Graphics object, zero per-frame allocations,
 * camera frustum & zoom LOD culling, and a hard per-frame cue cap to protect
 * the 60 FPS large-battle guardrail.
 */
export class UrbanWarfareOverlaySystem {
  private readonly context: GameContext<MainScene>;
  private graphics?: Phaser.GameObjects.Graphics;
  private lastCueCount = 0;

  constructor(ctx: GameContext | GameContext<MainScene> | MainScene) {
    this.context = normalizeGameContext(ctx) as unknown as GameContext<MainScene>;
  }

  public getLastCueCount(): number {
    return this.lastCueCount;
  }

  private ensureGraphics(): Phaser.GameObjects.Graphics | undefined {
    if (!this.graphics && typeof this.context.scene.add?.graphics === 'function') {
      this.graphics = this.context.scene.add.graphics().setDepth(OVERLAY_DEPTH);
    }
    return this.graphics;
  }

  public update(time: number): void {
    const unitsGroup = this.context.entities.getUnits?.();
    if (!unitsGroup || typeof unitsGroup.getChildren !== 'function') {
      this.graphics?.clear();
      this.lastCueCount = 0;
      return;
    }

    const units = unitsGroup.getChildren() as unknown as GameUnit[];
    const stressConfig = (this.context.scene as unknown as {
      stressTestConfig?: { peaceful?: boolean };
    }).stressTestConfig;
    const peacefulStress = Boolean(stressConfig?.peaceful);

    if (peacefulStress || units.length >= MAX_UNIT_POPULATION_FOR_OVERLAY) {
      this.graphics?.clear();
      this.lastCueCount = 0;
      return;
    }

    const g = this.ensureGraphics();
    if (!g) {
      this.lastCueCount = 0;
      return;
    }
    g.clear();

    const cam = this.context.scene.cameras?.main;
    if (cam && typeof cam.zoom === 'number' && cam.zoom < URBAN_TACTICAL_MIN_ZOOM) {
      this.lastCueCount = 0;
      return;
    }

    const terrain = this.context.systems.getTerrainSystem?.();
    const districtSystem = this.context.systems.getEmergentDistrictSystem?.();
    if (!terrain && !districtSystem) {
      this.lastCueCount = 0;
      return;
    }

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

        // 1. Friendly intact district defense bastion aura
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

        // 2. Paved Roman road march pace chevron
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

    this.lastCueCount = rendered;
  }

  public destroy(): void {
    this.graphics?.destroy();
    this.graphics = undefined;
    this.lastCueCount = 0;
  }
}
