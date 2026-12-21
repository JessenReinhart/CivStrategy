import { describe, it, expect } from 'vitest';
import { UnitType, UnitState, GameUnit } from '../../types';
import {
    clampPhysicsDtSec,
    computeArriveVelocity,
    computeDirectionalCombat,
    computePriorityAvoidance,
    computeSkirmishRetreatVector,
    FLANK_DAMAGE_MULT,
    getUnitPhysicsProfile,
    REAR_DAMAGE_MULT,
    resolveChargeImpact,
    rotateAngleToward,
    stepKinematicVelocity,
    updateChargeMomentum,
} from './UnitPhysicsEngine';

function makeMockUnit(overrides: Partial<GameUnit> & { data?: Record<string, unknown>; vx?: number; vy?: number } = {}): GameUnit {
    const store = new Map<string, unknown>(Object.entries(overrides.data ?? {}));
    return {
        x: overrides.x ?? 0,
        y: overrides.y ?? 0,
        scene: {} as never,
        unitType: overrides.unitType ?? UnitType.PIKESMAN,
        state: overrides.state ?? UnitState.IDLE,
        target: null,
        path: overrides.path ?? null,
        pathStep: 0,
        pathCreatedAt: 0,
        active: overrides.active ?? true,
        body: { velocity: { x: overrides.vx ?? 0, y: overrides.vy ?? 0 } },
        getData(key: string) { return store.get(key); },
        setData(key: string, value: unknown) { store.set(key, value); return this; },
    };
}

describe('UnitPhysicsEngine (Total War kinematics, avoidance, charge, bracing, flanking, skirmish)', () => {
    it('clamps invalid or spiked frame deltas to safe physics bounds', () => {
        expect(clampPhysicsDtSec(undefined)).toBeCloseTo(1 / 60, 5);
        expect(clampPhysicsDtSec(NaN)).toBeCloseTo(1 / 60, 5);
        expect(clampPhysicsDtSec(0)).toBeCloseTo(1 / 60, 5);
        expect(clampPhysicsDtSec(16.666)).toBeCloseTo(0.016666, 5);
        expect(clampPhysicsDtSec(500)).toBe(0.05); // tab-switch spike clamp
    });

    it('ramps down desired speed smoothly inside the final-waypoint braking radius', () => {
        const out = { x: 0, y: 0 };
        const profile = getUnitPhysicsProfile(UnitType.PIKESMAN);
        const farDist = computeArriveVelocity(0, 0, 200, 0, 120, profile.deceleration, true, out);
        expect(farDist).toBeCloseTo(200, 2);
        expect(out.x).toBeCloseTo(120, 2);

        const nearDist = computeArriveVelocity(0, 0, 8, 0, 120, profile.deceleration, true, out);
        expect(nearDist).toBeCloseTo(8, 2);
        expect(out.x).toBeGreaterThan(0);
        expect(out.x).toBeLessThan(120);
    });

    it('integrates velocity frame-rate independently and respects acceleration/deceleration limits', () => {
        const profile = getUnitPhysicsProfile(UnitType.CAVALRY);
        const out = { x: 0, y: 0 };
        stepKinematicVelocity(0, 0, 180, 0, 180, profile, 0.016, out);
        expect(out.x).toBeCloseTo(profile.acceleration * 0.016, 2);
        expect(out.y).toBe(0);

        // Full deceleration from 180 toward 0
        stepKinematicVelocity(180, 0, 0, 0, 180, profile, 0.1, out);
        expect(out.x).toBeCloseTo(180 - profile.deceleration * 0.1, 2);
    });

    it('rotates facing angles along the shortest arc', () => {
        const next = rotateAngleToward(Math.PI - 0.1, -Math.PI + 0.1, 0.15);
        // Should wrap cleanly across +/-PI rather than rotating the long way around
        expect(Math.abs(Math.abs(next) - Math.PI)).toBeLessThan(0.12);
    });

    it('builds charge momentum over run-up distance and decays when stopped', () => {
        const cav = getUnitPhysicsProfile(UnitType.CAVALRY);
        let mom = 0;
        for (let i = 0; i < 30; i++) {
            mom = updateChargeMomentum(mom, 170, 180, cav, 0.016);
        }
        expect(mom).toBeGreaterThan(0.9);

        const decayed = updateChargeMomentum(mom, 0, 180, cav, 0.3);
        expect(decayed).toBeLessThan(mom);
    });

    it('detects front, flank (+30%), and rear (+60%) directional combat zones', () => {
        // Defender at (100, 100) facing East (angle 0)
        const front = computeDirectionalCombat(140, 100, 100, 100, 0);
        expect(front.arc).toBe('front');
        expect(front.damageMultiplier).toBe(1.0);

        const flank = computeDirectionalCombat(100, 140, 100, 100, 0);
        expect(flank.arc).toBe('flank');
        expect(flank.damageMultiplier).toBe(FLANK_DAMAGE_MULT);

        const rear = computeDirectionalCombat(60, 100, 100, 100, 0);
        expect(rear.arc).toBe('rear');
        expect(rear.damageMultiplier).toBe(REAR_DAMAGE_MULT);
    });

    it('resolves cavalry charge bonus + mass knockback vs braced spear counter-charge', () => {
        // Unbraced archer hit by full-momentum cavalry charge -> big bonus + heavy knockback
        const unbraced = resolveChargeImpact(UnitType.CAVALRY, 1.0, UnitType.ARCHER, false, 'front');
        expect(unbraced.braced).toBe(false);
        expect(unbraced.attackerDamageMult).toBeGreaterThan(1.5);
        expect(unbraced.knockbackSpeed).toBeGreaterThan(80);

        // Braced pikeman facing frontal cavalry charge -> negates charge + reflects counter-charge
        const bracedFront = resolveChargeImpact(UnitType.CAVALRY, 1.0, UnitType.PIKESMAN, true, 'front');
        expect(bracedFront.braced).toBe(true);
        expect(bracedFront.attackerDamageMult).toBe(1.0);
        expect(bracedFront.knockbackSpeed).toBe(0);
        expect(bracedFront.counterChargeReflectRatio).toBeGreaterThan(0.4);

        // Braced pikeman hit from the REAR -> bracing fails!
        const bracedRear = resolveChargeImpact(UnitType.CAVALRY, 1.0, UnitType.PIKESMAN, true, 'rear');
        expect(bracedRear.braced).toBe(false);
        expect(bracedRear.attackerDamageMult).toBeGreaterThan(1.5);
    });

    it('applies order-priority and mass-weighted reciprocal avoidance so newer/heavier units part idle allies', () => {
        const cavMoving = makeMockUnit({
            x: 100, y: 100,
            unitType: UnitType.CAVALRY,
            path: [{ x: 200, y: 100 } as never],
            vx: 150, vy: 0,
            data: { owner: 0, orderSeq: 10 },
        });
        const idleInfantry = makeMockUnit({
            x: 110, y: 100,
            unitType: UnitType.PIKESMAN,
            state: UnitState.IDLE,
            vx: 0, vy: 0,
            data: { owner: 0, orderSeq: 1 },
        });

        const cavAvoid = { x: 0, y: 0 };
        const infAvoid = { x: 0, y: 0 };
        computePriorityAvoidance(cavMoving, 150, 0, [idleInfantry], false, cavAvoid);
        computePriorityAvoidance(idleInfantry, 0, 0, [cavMoving], false, infAvoid);

        // Idle lighter infantry yields significantly harder than moving heavy cavalry
        expect(Math.hypot(infAvoid.x, infAvoid.y)).toBeGreaterThan(Math.hypot(cavAvoid.x, cavAvoid.y) * 3);
    });

    it('computes safe Skirmish Mode kite direction away from closing enemy melee', () => {
        const enemyEast = makeMockUnit({ x: 140, y: 100, unitType: UnitType.CAVALRY, data: { owner: 1 } });
        const allyWest = makeMockUnit({ x: 60, y: 100, unitType: UnitType.PIKESMAN, data: { owner: 0 } });
        const out = { x: 0, y: 0 };

        const shouldFlee = computeSkirmishRetreatVector(100, 100, 0, [enemyEast, allyWest], 85, out);
        expect(shouldFlee).toBe(true);
        expect(out.x).toBeLessThan(-0.9); // Retreats West away from East threat
        expect(Math.abs(out.y)).toBeLessThan(0.1);
    });

    it('guards prototype lookups and non-finite inputs across kinematics, avoidance, charge, and skirmish', () => {
        // Prototype property names must fall back to DEFAULT_PHYSICS_PROFILE instead of Object.prototype
        const protoProfile = getUnitPhysicsProfile('toString');
        expect(typeof protoProfile.mass).toBe('number');
        expect(protoProfile.mass).toBeGreaterThan(0);

        const out = { x: 99, y: 99 };
        expect(computeArriveVelocity(0, 0, 100, 0, Number.NaN, 500, true, out)).toBe(0);
        expect(out).toEqual({ x: 0, y: 0 });
        expect(computeArriveVelocity(0, 0, 10, 0, 120, Number.NaN, true, out)).toBeCloseTo(10, 4);
        expect(Number.isFinite(out.x)).toBe(true);

        // Non-finite dtSec / maxSpeed must not poison velocity
        stepKinematicVelocity(20, -10, 100, 0, Number.NaN, protoProfile, Number.NaN, out);
        expect(out).toEqual({ x: 20, y: -10 });

        // Non-finite / negative dtSec and speed in charge momentum must stay finite in [0, 1]
        const cav = getUnitPhysicsProfile(UnitType.CAVALRY);
        expect(updateChargeMomentum(0.5, Number.NaN, 180, cav, 0.016)).toBeCloseTo(0.5 - 0.016 * 1.8, 5);
        expect(updateChargeMomentum(0.5, 180, 180, cav, -0.5)).toBe(0.5);
        expect(updateChargeMomentum(0.5, 180, Number.NaN, cav, 0.016)).toBe(0);

        // Non-finite coordinates in directional combat default to front 1.0x
        expect(computeDirectionalCombat(Number.NaN, 0, 0, 0, 0)).toEqual({ arc: 'front', damageMultiplier: 1.0 });

        // Non-finite neighbor coordinates/velocities must be skipped without NaN-poisoning avoidance
        const unit = makeMockUnit({ x: 100, y: 100, unitType: UnitType.PIKESMAN, data: { owner: 0 } });
        const badNeighbor = makeMockUnit({
            x: Number.NaN, y: 100,
            unitType: UnitType.PIKESMAN,
            vx: Number.NaN, vy: Number.POSITIVE_INFINITY,
            data: { owner: 0 },
        });
        const goodNeighbor = makeMockUnit({ x: 105, y: 100, unitType: UnitType.PIKESMAN, data: { owner: 0 } });
        computePriorityAvoidance(unit, Number.NaN, 0, [badNeighbor, goodNeighbor], false, out);
        expect(Number.isFinite(out.x)).toBe(true);
        expect(Number.isFinite(out.y)).toBe(true);
        expect(out.x).toBeLessThan(0);

        // Non-finite dangerRadius or enemy coordinates must not NaN-poison skirmish retreat
        expect(computeSkirmishRetreatVector(100, 100, 0, [goodNeighbor], Number.NaN, out)).toBe(false);
        expect(out).toEqual({ x: 0, y: 0 });
        const badEnemy = makeMockUnit({ x: Number.NaN, y: 100, unitType: UnitType.CAVALRY, data: { owner: 1 } });
        const goodEnemy = makeMockUnit({ x: 130, y: 100, unitType: UnitType.CAVALRY, data: { owner: 1 } });
        expect(computeSkirmishRetreatVector(100, 100, 0, [badEnemy, goodEnemy], 80, out)).toBe(true);
        expect(Number.isFinite(out.x)).toBe(true);
        expect(Number.isFinite(out.y)).toBe(true);
        expect(out.x).toBeLessThan(-0.9);
    });
});
