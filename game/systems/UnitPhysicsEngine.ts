import { UnitType, UnitState, GameUnit } from '../../types';

/**
 * Total War-inspired RTS unit physics, steering, and tactical combat kinematics.
 *
 * Design principles (grounded in Reynolds steering, ORCA/RVO priority weighting,
 * and Total War regiment mass/charge/bracing/flanking mechanics):
 *  1. Frame-rate independent kinematics (`dtSec` clamped to [0.001, 0.05]).
 *  2. Zero velocity resets on new orders — smooth high-authority acceleration from
 *     current velocity with turn-rate inertia and arrival braking (no overshoot/ping-pong).
 *  3. Priority-weighted reciprocal avoidance — newly ordered units (`orderSeq`) and
 *     heavier units smoothly part idle or older-order allies without deadlocks.
 *  4. Momentum-based charges, mass-ratio knockback, stationary spear/pike bracing,
 *     and directional flank (+30%) / rear (+60%) combat multipliers.
 */

export interface UnitPhysicsProfile {
    /** Inertial mass: governs push authority and knockback resistance. */
    readonly mass: number;
    /** Forward/steering acceleration in world px/s². */
    readonly acceleration: number;
    /** Braking deceleration in world px/s² when arriving or reversing. */
    readonly deceleration: number;
    /** Maximum angular turn speed in radians/sec. */
    readonly turnRateRadPerSec: number;
    /** Personal collision radius in world px. */
    readonly radius: number;
    /** Peak damage multiplier from a full-momentum charge (1.0 = no bonus). */
    readonly chargeBonus: number;
    /** Speed ratio (0..1) required to build charge momentum. */
    readonly chargeMinSpeedRatio: number;
    /** Run-up distance (world px) required to reach 100% charge momentum. */
    readonly chargeDistancePx: number;
    /** Whether stationary/guarding units of this type brace against frontal charges. */
    readonly canBrace: boolean;
    /** Whether this unit type can use Skirmish Mode auto-kiting. */
    readonly isRanged: boolean;
    /** Speed multiplier when running / charging (double-right-click or R toggle). */
    readonly runSpeedMult: number;
}

export const DEFAULT_PHYSICS_PROFILE: UnitPhysicsProfile = {
    mass: 1.5,
    acceleration: 420,
    deceleration: 560,
    turnRateRadPerSec: 9.0,
    radius: 9,
    chargeBonus: 1.15,
    chargeMinSpeedRatio: 0.72,
    chargeDistancePx: 55,
    canBrace: false,
    isRanged: false,
    runSpeedMult: 1.32,
};

export const UNIT_PHYSICS_PROFILES: Record<UnitType, UnitPhysicsProfile> = {
    [UnitType.VILLAGER]: {
        mass: 1.0,
        acceleration: 440,
        deceleration: 600,
        turnRateRadPerSec: 12.0,
        radius: 8,
        chargeBonus: 1.0,
        chargeMinSpeedRatio: 0.85,
        chargeDistancePx: 80,
        canBrace: false,
        isRanged: false,
        runSpeedMult: 1.25,
    },
    [UnitType.ANIMAL]: {
        mass: 1.1,
        acceleration: 380,
        deceleration: 500,
        turnRateRadPerSec: 10.0,
        radius: 8,
        chargeBonus: 1.05,
        chargeMinSpeedRatio: 0.8,
        chargeDistancePx: 60,
        canBrace: false,
        isRanged: false,
        runSpeedMult: 1.3,
    },
    [UnitType.SLINGER]: {
        mass: 1.05,
        acceleration: 460,
        deceleration: 620,
        turnRateRadPerSec: 11.5,
        radius: 8,
        chargeBonus: 1.0,
        chargeMinSpeedRatio: 0.85,
        chargeDistancePx: 80,
        canBrace: false,
        isRanged: true,
        runSpeedMult: 1.32,
    },
    [UnitType.ARCHER]: {
        mass: 1.1,
        acceleration: 460,
        deceleration: 620,
        turnRateRadPerSec: 11.0,
        radius: 8.5,
        chargeBonus: 1.0,
        chargeMinSpeedRatio: 0.85,
        chargeDistancePx: 80,
        canBrace: false,
        isRanged: true,
        runSpeedMult: 1.32,
    },
    [UnitType.AXEMAN]: {
        mass: 1.5,
        acceleration: 440,
        deceleration: 580,
        turnRateRadPerSec: 9.5,
        radius: 9,
        chargeBonus: 1.28,
        chargeMinSpeedRatio: 0.7,
        chargeDistancePx: 50,
        canBrace: false,
        isRanged: false,
        runSpeedMult: 1.35,
    },
    [UnitType.PIKESMAN]: {
        mass: 1.75,
        acceleration: 400,
        deceleration: 560,
        turnRateRadPerSec: 8.5,
        radius: 9.5,
        chargeBonus: 1.12,
        chargeMinSpeedRatio: 0.75,
        chargeDistancePx: 60,
        canBrace: true,
        isRanged: false,
        runSpeedMult: 1.28,
    },
    [UnitType.LEGION]: {
        mass: 2.1,
        acceleration: 390,
        deceleration: 550,
        turnRateRadPerSec: 8.0,
        radius: 10,
        chargeBonus: 1.25,
        chargeMinSpeedRatio: 0.72,
        chargeDistancePx: 52,
        canBrace: true,
        isRanged: false,
        runSpeedMult: 1.28,
    },
    [UnitType.HOPLITE]: {
        mass: 2.4,
        acceleration: 360,
        deceleration: 540,
        turnRateRadPerSec: 7.2,
        radius: 10.5,
        chargeBonus: 1.1,
        chargeMinSpeedRatio: 0.78,
        chargeDistancePx: 65,
        canBrace: true,
        isRanged: false,
        runSpeedMult: 1.24,
    },
    [UnitType.CAVALRY]: {
        mass: 4.5,
        acceleration: 520,
        deceleration: 460,
        turnRateRadPerSec: 5.8,
        radius: 11.5,
        chargeBonus: 1.65,
        chargeMinSpeedRatio: 0.65,
        chargeDistancePx: 58,
        canBrace: false,
        isRanged: false,
        runSpeedMult: 1.38,
    },
    [UnitType.CHARIOT]: {
        mass: 5.5,
        acceleration: 470,
        deceleration: 410,
        turnRateRadPerSec: 4.5,
        radius: 12.5,
        chargeBonus: 1.55,
        chargeMinSpeedRatio: 0.65,
        chargeDistancePx: 64,
        canBrace: false,
        isRanged: true,
        runSpeedMult: 1.36,
    },
    [UnitType.RAM]: {
        mass: 9.0,
        acceleration: 180,
        deceleration: 300,
        turnRateRadPerSec: 2.8,
        radius: 15,
        chargeBonus: 1.35,
        chargeMinSpeedRatio: 0.7,
        chargeDistancePx: 75,
        canBrace: false,
        isRanged: false,
        runSpeedMult: 1.15,
    },
};

export function getUnitPhysicsProfile(unitType: UnitType | string | undefined): UnitPhysicsProfile {
    if (unitType && Object.prototype.hasOwnProperty.call(UNIT_PHYSICS_PROFILES, unitType)) {
        return UNIT_PHYSICS_PROFILES[unitType as UnitType];
    }
    return DEFAULT_PHYSICS_PROFILE;
}

/** Clamp raw Phaser frame delta (ms) to a safe dt in seconds. */
export function clampPhysicsDtSec(deltaMs: number | undefined): number {
    if (typeof deltaMs !== 'number' || !Number.isFinite(deltaMs) || deltaMs <= 0) {
        return 1 / 60;
    }
    return Math.min(0.05, Math.max(0.001, deltaMs / 1000));
}

/** Normalize an angle in radians to (-PI, PI]. */
export function wrapAngleRad(angle: number): number {
    if (!Number.isFinite(angle)) return 0;
    let a = angle % (Math.PI * 2);
    if (a > Math.PI) a -= Math.PI * 2;
    else if (a <= -Math.PI) a += Math.PI * 2;
    return a;
}

/** Smoothly rotate `current` toward `target` by at most `maxStep` radians. */
export function rotateAngleToward(current: number, target: number, maxStep: number): number {
    if (!Number.isFinite(current)) return Number.isFinite(target) ? wrapAngleRad(target) : 0;
    if (!Number.isFinite(target) || !Number.isFinite(maxStep) || maxStep <= 0) return wrapAngleRad(current);
    const diff = wrapAngleRad(target - current);
    if (Math.abs(diff) <= maxStep) return wrapAngleRad(target);
    return wrapAngleRad(current + Math.sign(diff) * maxStep);
}

export interface Vec2Out {
    x: number;
    y: number;
}

/**
 * Reynolds Arrival steering: computes desired velocity toward `(targetX, targetY)`,
 * smoothly ramping speed down inside the braking radius so units stop crisply on
 * their formation slot without overshooting or ping-ponging.
 */
export function computeArriveVelocity(
    x: number,
    y: number,
    targetX: number,
    targetY: number,
    maxSpeed: number,
    deceleration: number,
    isFinalWaypoint: boolean,
    out: Vec2Out,
): number {
    const dx = targetX - x;
    const dy = targetY - y;
    const distSq = dx * dx + dy * dy;
    if (distSq < 1e-6 || !Number.isFinite(distSq) || !Number.isFinite(maxSpeed) || maxSpeed <= 0) {
        out.x = 0;
        out.y = 0;
        return 0;
    }
    const dist = Math.sqrt(distSq);
    let desiredSpeed = maxSpeed;

    if (isFinalWaypoint) {
        // Braking distance d = v² / (2a), with a tight floor so short nudges stay snappy
        const safeDecel = Number.isFinite(deceleration) ? Math.max(100, deceleration) : 100;
        const slowingRadius = Math.max(12, Math.min(48, (maxSpeed * maxSpeed) / (2 * safeDecel)));
        if (dist < slowingRadius) {
            desiredSpeed = maxSpeed * (dist / slowingRadius);
            // Prevent infinite asymptotic creep in the final few pixels
            if (desiredSpeed < 18 && dist > 2) {
                desiredSpeed = Math.min(maxSpeed, 18);
            }
        }
    }

    const inv = desiredSpeed / dist;
    out.x = dx * inv;
    out.y = dy * inv;
    return dist;
}

/**
 * Frame-rate independent kinematic velocity step.
 * Accelerates toward `(desiredVx, desiredVy)` using profile acceleration/deceleration
 * and applies turn-rate damping when pivoting sharply (giving heavy cavalry/rams
 * grounded weight while keeping infantry crisp and responsive).
 */
export function stepKinematicVelocity(
    curVx: number,
    curVy: number,
    desiredVx: number,
    desiredVy: number,
    maxSpeed: number,
    profile: UnitPhysicsProfile,
    dtSec: number,
    out: Vec2Out,
): void {
    const safeVx = Number.isFinite(curVx) ? curVx : 0;
    const safeVy = Number.isFinite(curVy) ? curVy : 0;
    const safeDesVx = Number.isFinite(desiredVx) ? desiredVx : 0;
    const safeDesVy = Number.isFinite(desiredVy) ? desiredVy : 0;
    const safeDt = Number.isFinite(dtSec) && dtSec > 0 ? dtSec : 0;
    const cap = Number.isFinite(maxSpeed) && maxSpeed > 0 ? maxSpeed : 0;

    if (safeDt === 0) {
        out.x = safeVx;
        out.y = safeVy;
        return;
    }

    const dvx = safeDesVx - safeVx;
    const dvy = safeDesVy - safeVy;
    const dvLenSq = dvx * dvx + dvy * dvy;

    if (dvLenSq < 1e-6) {
        out.x = safeDesVx;
        out.y = safeDesVy;
        return;
    }

    const curSpeedSq = safeVx * safeVx + safeVy * safeVy;
    const desSpeedSq = safeDesVx * safeDesVx + safeDesVy * safeDesVy;
    const isBraking = desSpeedSq < curSpeedSq;

    // Sharp turn damping: when reversing or turning > 90°, allow faster braking
    // so units pivot cleanly without huge wide loops.
    const dot = safeVx * safeDesVx + safeVy * safeDesVy;
    const rawRate = (isBraking || dot < 0) ? profile.deceleration : profile.acceleration;
    const rate = Number.isFinite(rawRate) && rawRate > 0 ? rawRate : 0;
    const maxDeltaV = rate * safeDt;
    const dvLen = Math.sqrt(dvLenSq);

    let nextVx: number;
    let nextVy: number;
    if (dvLen <= maxDeltaV) {
        nextVx = safeDesVx;
        nextVy = safeDesVy;
    } else {
        const scale = maxDeltaV / dvLen;
        nextVx = safeVx + dvx * scale;
        nextVy = safeVy + dvy * scale;
    }

    // Clamp to maxSpeed (allow slight overshoot headroom only if already faster from knockback)
    if (cap > 0) {
        const nextSpeedSq = nextVx * nextVx + nextVy * nextVy;
        if (nextSpeedSq > cap * cap) {
            const curSpeed = Math.sqrt(curSpeedSq);
            const safeDecel = Number.isFinite(profile.deceleration) && profile.deceleration > 0 ? profile.deceleration : 0;
            const effectiveCap = curSpeed > cap
                ? Math.max(cap, curSpeed - safeDecel * safeDt)
                : cap;
            const nextSpeed = Math.sqrt(nextSpeedSq);
            if (nextSpeed > effectiveCap) {
                const s = effectiveCap / nextSpeed;
                nextVx *= s;
                nextVy *= s;
            }
        }
    }

    out.x = nextVx;
    out.y = nextVy;
}

/**
 * Update charge momentum (0..1) based on distance covered at speed.
 * Builds up smoothly when running/chasing toward an enemy; decays quickly when slowed/stopped.
 */
export function updateChargeMomentum(
    currentMomentum: number,
    speed: number,
    maxSpeed: number,
    profile: UnitPhysicsProfile,
    dtSec: number,
): number {
    const cur = Number.isFinite(currentMomentum) ? Math.max(0, Math.min(1, currentMomentum)) : 0;
    if (!Number.isFinite(maxSpeed) || maxSpeed <= 0 || profile.chargeBonus <= 1.0) return 0;
    if (!Number.isFinite(dtSec) || dtSec <= 0) return cur;

    const safeSpeed = Number.isFinite(speed) && speed > 0 ? speed : 0;
    const speedRatio = safeSpeed / maxSpeed;
    if (speedRatio >= profile.chargeMinSpeedRatio) {
        const distCovered = safeSpeed * dtSec;
        const gain = distCovered / Math.max(15, profile.chargeDistancePx);
        return Math.min(1, cur + gain);
    }
    // Rapid decay when halted or bogged down in melee
    return Math.max(0, cur - dtSec * 1.8);
}

/**
 * Total War directional attack zone relative to defender facing.
 */
export type AttackArc = 'front' | 'flank' | 'rear';

export interface DirectionalCombatResult {
    readonly arc: AttackArc;
    readonly damageMultiplier: number;
}

export const FLANK_DAMAGE_MULT = 1.30;
export const REAR_DAMAGE_MULT = 1.60;

/**
 * Compute Total War directional flanking/rear bonus from attacker position
 * relative to defender position and `defenderFacingRad`.
 */
export function computeDirectionalCombat(
    attackerX: number,
    attackerY: number,
    defenderX: number,
    defenderY: number,
    defenderFacingRad: number | undefined,
): DirectionalCombatResult {
    if (typeof defenderFacingRad !== 'number' || !Number.isFinite(defenderFacingRad)) {
        return { arc: 'front', damageMultiplier: 1.0 };
    }
    const dx = attackerX - defenderX;
    const dy = attackerY - defenderY;
    const lenSq = dx * dx + dy * dy;
    if (!Number.isFinite(lenSq) || lenSq < 1e-6) {
        return { arc: 'front', damageMultiplier: 1.0 };
    }
    const inv = 1 / Math.sqrt(lenSq);
    const toAttackerX = dx * inv;
    const toAttackerY = dy * inv;
    const faceX = Math.cos(defenderFacingRad);
    const faceY = Math.sin(defenderFacingRad);
    const dot = faceX * toAttackerX + faceY * toAttackerY;

    if (dot < -0.5) {
        return { arc: 'rear', damageMultiplier: REAR_DAMAGE_MULT };
    }
    if (dot <= 0.35) {
        return { arc: 'flank', damageMultiplier: FLANK_DAMAGE_MULT };
    }
    return { arc: 'front', damageMultiplier: 1.0 };
}

export interface ChargeImpactResult {
    /** Effective damage multiplier for the charging attacker (>= 1.0). */
    readonly attackerDamageMult: number;
    /** Whether the defender successfully braced and negated the charge. */
    readonly braced: boolean;
    /** Counter-charge reflection damage factor dealt to the charger if braced vs cavalry/chariot. */
    readonly counterChargeReflectRatio: number;
    /** Knockback impulse magnitude (px/s) applied to the defender. */
    readonly knockbackSpeed: number;
}

/**
 * Resolve Total War charge impact: mass-ratio knockback, momentum-scaled charge bonus,
 * and stationary spear/pike bracing that negates frontal charges and punishes cavalry.
 */
export function resolveChargeImpact(
    attackerType: UnitType,
    attackerMomentum: number,
    defenderType: UnitType,
    defenderBracing: boolean,
    attackArc: AttackArc,
): ChargeImpactResult {
    const atkProfile = getUnitPhysicsProfile(attackerType);
    const defProfile = getUnitPhysicsProfile(defenderType);
    const momentum = Math.max(0, Math.min(1, Number.isFinite(attackerMomentum) ? attackerMomentum : 0));

    if (momentum < 0.2 || atkProfile.chargeBonus <= 1.0) {
        return {
            attackerDamageMult: 1.0,
            braced: false,
            counterChargeReflectRatio: 0,
            knockbackSpeed: 0,
        };
    }

    // Bracing only works against FRONTAL charges by braced-capable stationary units
    const effectiveBraced = defenderBracing && defProfile.canBrace && attackArc === 'front';
    if (effectiveBraced) {
        const isMounted = attackerType === UnitType.CAVALRY || attackerType === UnitType.CHARIOT;
        return {
            attackerDamageMult: 1.0,
            braced: true,
            counterChargeReflectRatio: isMounted ? 0.55 * momentum : 0.2 * momentum,
            knockbackSpeed: 0,
        };
    }

    const attackerDamageMult = 1.0 + (atkProfile.chargeBonus - 1.0) * momentum;
    const massRatio = Math.min(3.0, Math.max(0.25, atkProfile.mass / Math.max(0.5, defProfile.mass)));
    const knockbackSpeed = Math.min(180, 45 * massRatio * momentum);

    return {
        attackerDamageMult,
        braced: false,
        counterChargeReflectRatio: 0,
        knockbackSpeed,
    };
}

/**
 * Compute priority-weighted reciprocal separation + soft collision avoidance force
 * for `unit` against local `neighbors`.
 *
 * - Newly ordered units (`orderSeq`) push idle or older-order allies smoothly aside.
 * - Heavy units (cavalry, rams) resist being deflected by light infantry.
 * - Combat units compress tighter (`combatTightness`) for dense Total War front lines.
 */
export function computePriorityAvoidance(
    unit: GameUnit,
    unitVx: number,
    unitVy: number,
    neighbors: readonly GameUnit[],
    isCombat: boolean,
    out: Vec2Out,
): void {
    out.x = 0;
    out.y = 0;
    const count = neighbors.length;
    if (count === 0 || !Number.isFinite(unit.x) || !Number.isFinite(unit.y)) return;

    const safeUnitVx = Number.isFinite(unitVx) ? unitVx : 0;
    const safeUnitVy = Number.isFinite(unitVy) ? unitVy : 0;
    const myProfile = getUnitPhysicsProfile(unit.unitType);
    const myOrderSeq = (unit.getData?.('orderSeq') as number | undefined) ?? 0;
    const myOwner = (unit.getData?.('owner') as number | undefined) ?? -1;
    const myIdle = unit.state === UnitState.IDLE && !unit.path && !unit.flowTarget;
    const spacingScale = isCombat ? 0.68 : 1.0;

    let fx = 0;
    let fy = 0;

    for (let i = 0; i < count; i++) {
        const other = neighbors[i];
        if (!other || other === unit || other.active === false) continue;
        if (!Number.isFinite(other.x) || !Number.isFinite(other.y)) continue;

        const dx = unit.x - other.x;
        const dy = unit.y - other.y;
        const distSq = dx * dx + dy * dy;
        if (!Number.isFinite(distSq)) continue;

        const otherProfile = getUnitPhysicsProfile(other.unitType);
        const minDist = (myProfile.radius + otherProfile.radius) * spacingScale;
        const minDistSq = minDist * minDist;

        if (distSq >= minDistSq) continue;

        let nx: number;
        let ny: number;
        let dist: number;
        if (distSq < 1e-4) {
            // Deterministic tie-breaker when two units spawn on the exact same pixel
            const angle = ((i * 2.39996) % (Math.PI * 2));
            nx = Math.cos(angle);
            ny = Math.sin(angle);
            dist = 0.01;
        } else {
            dist = Math.sqrt(distSq);
            nx = dx / dist;
            ny = dy / dist;
        }

        const overlap = (minDist - dist) / minDist; // 0..1
        // Smooth quadratic ramp: gentle at edge, firm at core overlap
        const basePush = overlap * (0.45 + 1.35 * overlap) * 140;

        // Mass weighting: heavier units deflect less
        const totalMass = myProfile.mass + otherProfile.mass;
        let weight = otherProfile.mass / Math.max(0.1, totalMass);

        // Friendly order-priority weighting: newer orders push through older/idle allies
        const otherOwner = (other.getData?.('owner') as number | undefined) ?? -1;
        if (myOwner === otherOwner && myOwner >= 0) {
            const otherOrderSeq = (other.getData?.('orderSeq') as number | undefined) ?? 0;
            const otherIdle = other.state === UnitState.IDLE && !other.path && !other.flowTarget;
            if (!myIdle && otherIdle) {
                weight *= 0.35; // Moving unit parts idle ally smoothly
            } else if (myIdle && !otherIdle) {
                weight *= 1.65; // Idle ally yields to moving comrade
            } else if (myOrderSeq > otherOrderSeq) {
                weight *= 0.55; // Newer micro-command takes right-of-way
            } else if (myOrderSeq < otherOrderSeq) {
                weight *= 1.35;
            }
        }

        // Tangential slide component when approaching head-on to prevent symmetrical deadlock
        const otherBody = other.body as { velocity?: { x: number; y: number } } | undefined;
        const rawOtherVx = otherBody?.velocity?.x;
        const rawOtherVy = otherBody?.velocity?.y;
        const otherVx = typeof rawOtherVx === 'number' && Number.isFinite(rawOtherVx) ? rawOtherVx : 0;
        const otherVy = typeof rawOtherVy === 'number' && Number.isFinite(rawOtherVy) ? rawOtherVy : 0;
        const relVx = safeUnitVx - otherVx;
        const relVy = safeUnitVy - otherVy;
        const closingSpeed = -(relVx * nx + relVy * ny);
        let slideX = 0;
        let slideY = 0;
        if (closingSpeed > 15 && !isCombat) {
            // Deterministic right-hand rule tangent (-ny, nx)
            const slideMag = Math.min(45, closingSpeed * 0.25) * overlap;
            slideX = -ny * slideMag;
            slideY = nx * slideMag;
        }

        fx += nx * basePush * weight + slideX;
        fy += ny * basePush * weight + slideY;
    }

    // Clamp total avoidance acceleration so dense crowds never explode
    const maxAvoid = 220;
    const fLenSq = fx * fx + fy * fy;
    if (fLenSq > maxAvoid * maxAvoid) {
        const s = maxAvoid / Math.sqrt(fLenSq);
        fx *= s;
        fy *= s;
    }

    out.x = fx;
    out.y = fy;
}

/**
 * Compute a safe kite/retreat direction for a ranged unit in Skirmish Mode
 * when hostile melee units close within `dangerRadius`.
 * Returns true if the unit should skirmish away, writing normalized flee dir to `out`.
 */
export function computeSkirmishRetreatVector(
    unitX: number,
    unitY: number,
    unitOwner: number,
    neighbors: readonly GameUnit[],
    dangerRadius: number,
    out: Vec2Out,
): boolean {
    if (!Number.isFinite(unitX) || !Number.isFinite(unitY) || !Number.isFinite(dangerRadius) || dangerRadius <= 0) {
        out.x = 0;
        out.y = 0;
        return false;
    }

    const rSq = dangerRadius * dangerRadius;
    let sumX = 0;
    let sumY = 0;
    let threats = 0;

    for (let i = 0; i < neighbors.length; i++) {
        const other = neighbors[i];
        if (!other || other.active === false) continue;
        if (!Number.isFinite(other.x) || !Number.isFinite(other.y)) continue;
        const otherOwner = other.getData?.('owner') as number | undefined;
        if (otherOwner === undefined || otherOwner < 0 || otherOwner === unitOwner) continue;
        if (other.unitType === UnitType.VILLAGER || other.unitType === UnitType.ANIMAL) continue;

        const dx = unitX - other.x;
        const dy = unitY - other.y;
        const distSq = dx * dx + dy * dy;
        if (!Number.isFinite(distSq) || distSq > rSq || distSq < 1e-4) continue;

        const dist = Math.sqrt(distSq);
        const weight = 1 - dist / dangerRadius + 0.25;
        sumX += (dx / dist) * weight;
        sumY += (dy / dist) * weight;
        threats++;
    }

    if (threats === 0) {
        out.x = 0;
        out.y = 0;
        return false;
    }

    const len = Math.sqrt(sumX * sumX + sumY * sumY);
    if (len < 1e-4) {
        out.x = 1;
        out.y = 0;
        return true;
    }
    out.x = sumX / len;
    out.y = sumY / len;
    return true;
}
