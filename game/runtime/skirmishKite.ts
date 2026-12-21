import { FORMATION_BONUSES, UNIT_SPEED } from '../../constants';
import {
  FormationType,
  GameUnit,
  UnitState,
  UnitType,
} from '../../types';
import type { GameContext } from './GameContext';
import {
  clampPhysicsDtSec,
  computeSkirmishRetreatVector,
  getUnitPhysicsProfile,
  stepKinematicVelocity,
  type Vec2Out,
} from '../systems/UnitPhysicsEngine';

interface SpatialHashQueryLike {
  query(x: number, y: number, radius: number): unknown[];
  queryInto?<T>(x: number, y: number, radius: number, out: T[]): T[];
}

interface UnitBodyLike {
  enable?: boolean;
  velocity?: { x: number; y: number };
  setVelocity?: (x: number, y: number) => void;
}

const SKIRMISH_DANGER_RADIUS = 85;
const neighborScratch: GameUnit[] = [];
const fleeDirScratch: Vec2Out = { x: 0, y: 0 };
const nextVelocityScratch: Vec2Out = { x: 0, y: 0 };

function resolveSkirmishSpeed(context: GameContext, unit: GameUnit, owner: number): number {
  const baseSpeed = UNIT_SPEED[unit.unitType] || 100;
  const formation = (unit.getData('formation') as FormationType) || FormationType.BOX;
  const formationMultiplier = FORMATION_BONUSES[formation]?.speed || 1;
  const terrainModifier = context.systems.getTerrainSystem?.()?.getMovementModifier?.(unit.x, unit.y) ?? 1;
  const researchMoveMult = context.systems
    .getResearchManager?.()
    ?.getSnapshot?.(owner)?.movementSpeedMult ?? 1;

  const safeBase = Number.isFinite(baseSpeed) && baseSpeed > 0 ? baseSpeed : 100;
  const safeFormation = Number.isFinite(formationMultiplier) && formationMultiplier > 0 ? formationMultiplier : 1;
  const safeTerrain = Number.isFinite(terrainModifier) && terrainModifier > 0 ? terrainModifier : 1;
  const safeResearch = Number.isFinite(researchMoveMult) && researchMoveMult > 0 ? researchMoveMult : 1;
  return safeBase * safeFormation * safeTerrain * safeResearch * getUnitPhysicsProfile(unit.unitType).runSpeedMult;
}

/**
 * Keep Skirmish Mode ranged units kiting while they chase or attack.
 *
 * `UnitSystem.update` handles idle skirmishers inside its rotating unit pass.
 * This pass runs immediately after it, so a ranged unit that already entered
 * CHASING/ATTACKING still retreats from nearby melee threats instead of
 * standing its ground until the idle branch runs again.
 */
export function applySkirmishKite(context: GameContext, _now: number, dtMs: number): void {
  const units = context.entities.getUnits?.()?.getChildren?.() as unknown as GameUnit[] | undefined;
  if (!units || units.length === 0) return;
  const spatialHash = context.entities.getUnitSpatialHash?.() as unknown as SpatialHashQueryLike | null | undefined;
  if (!spatialHash) return;

  const dtSec = clampPhysicsDtSec(dtMs);
  for (let i = 0; i < units.length; i++) {
    const unit = units[i];
    if (!unit || unit.active === false) continue;
    if (unit.state === UnitState.IDLE) continue;
    if (unit.getData('holdGround') === true) continue;
    if (unit.getData('skirmishMode') !== true) continue;
    if (unit.unitType === UnitType.VILLAGER || unit.unitType === UnitType.ANIMAL) continue;
    if (!getUnitPhysicsProfile(unit.unitType).isRanged) continue;

    const owner = (unit.getData('owner') as number | undefined) ?? -1;
    if (owner < 0) continue;

    const body = unit.body as UnitBodyLike | undefined;
    if (!body || body.enable === false || !body.velocity || typeof body.setVelocity !== 'function') continue;

    const neighbors = typeof spatialHash.queryInto === 'function'
      ? spatialHash.queryInto<GameUnit>(unit.x, unit.y, SKIRMISH_DANGER_RADIUS, neighborScratch)
      : (spatialHash.query(unit.x, unit.y, SKIRMISH_DANGER_RADIUS) as GameUnit[]);

    const shouldFlee = computeSkirmishRetreatVector(
      unit.x,
      unit.y,
      owner,
      neighbors,
      SKIRMISH_DANGER_RADIUS,
      fleeDirScratch,
    );
    if (typeof spatialHash.queryInto === 'function') {
      neighborScratch.length = 0;
    }
    if (!shouldFlee) continue;

    const speed = resolveSkirmishSpeed(context, unit, owner);
    const profile = getUnitPhysicsProfile(unit.unitType);
    const desiredVx = fleeDirScratch.x * speed;
    const desiredVy = fleeDirScratch.y * speed;
    stepKinematicVelocity(
      body.velocity.x,
      body.velocity.y,
      desiredVx,
      desiredVy,
      speed,
      profile,
      dtSec,
      nextVelocityScratch,
    );
    body.setVelocity(nextVelocityScratch.x, nextVelocityScratch.y);
  }
}
