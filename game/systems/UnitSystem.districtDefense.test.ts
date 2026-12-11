import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Math: {
      Between: (min: number) => min,
      Clamp: (value: number, min: number, max: number) => Math.min(max, Math.max(min, value)),
      Angle: { Between: () => 0 },
    },
  },
}));
vi.mock('../MainScene', () => ({ MainScene: class {} }));
vi.mock('./FormationSystem', () => ({ FormationSystem: class {} }));

import { UnitSystem } from './UnitSystem';
import { EntityFactory } from './EntityFactory';
import {
  DISTRICT_CIVIC_DEFENSE_BONUS,
  DISTRICT_MILITARY_DEFENSE_BONUS,
  DISTRICT_URBAN_DEFENSE_BONUS,
  evaluateDistrictCombatModifiers,
  type EmergentDistrict,
} from '../runtime/EmergentDistrictModel';
import { BUILDING_ARMOR, UNIT_DAMAGE, UNIT_STATS } from '../../constants';
import { BuildingType, FactionType, FormationType, UnitType } from '../../types';
import type { GameUnit } from '../../types';
import type { MainScene } from '../MainScene';

interface AttackScenarioOptions {
  readonly attackerType?: UnitType;
  readonly attackerOwner?: number;
  readonly attackerPos?: { x: number; y: number };
  readonly targetPos?: { x: number; y: number };
  readonly targetIsBuilding?: boolean;
  readonly districts?: readonly EmergentDistrict[];
}

function makeDistrict(
  archetype: EmergentDistrict['archetype'],
  overrides: Partial<EmergentDistrict> = {},
): EmergentDistrict {
  return {
    id: `district_${archetype}_2_2`,
    archetype,
    defaultName: 'Test District',
    name: 'Test District',
    isCustomNamed: false,
    centroid: { x: 400, y: 400 },
    radius: 180,
    buildingCount: 3,
    avgHpRatio: 1.0,
    prosperity: 85,
    status: 'thriving',
    ...overrides,
  };
}

function runAttackScenario({
  attackerType = UnitType.HOPLITE,
  attackerOwner = 1,
  attackerPos = { x: 380, y: 400 },
  targetPos = { x: 400, y: 400 },
  targetIsBuilding = false,
  districts = [],
}: AttackScenarioOptions): number {
  const targetOwner = 1 - attackerOwner;
  const scene = {
    stressTestConfig: undefined,
    add: { graphics: () => ({ setDepth() { return this; } }) },
    tweens: { add: vi.fn() },
    faction: FactionType.ROMANS,
    enemyFaction: FactionType.ROMANS,
    terrainSystem: {
      getCombatModifiers: () => ({ attackBonus: 0, defenseBonus: 0 }),
      isRiverAt: () => false,
      isForestAt: () => false,
    },
    buildingManager: { getWallsNear: () => [] },
    researchManager: {
      getSnapshot: () => ({ damageMult: 1, armorAdd: 0, siegeBuildingDmgMult: 1 }),
    },
    emergentDistrictSystem: {
      getCombatModifiersAt: (x: number, y: number, owner: number) =>
        evaluateDistrictCombatModifiers(districts, x, y, owner),
    },
    time: { delayedCall: (_delay: number, callback: () => void) => callback() },
    proceduralSound: {
      playBowRelease: vi.fn(),
      playAttackImpact: vi.fn(),
      playSiegeImpact: vi.fn(),
    },
    feedbackSystem: {
      showDamageNumber: vi.fn(),
      showHitSpark: vi.fn(),
      showHitFlash: vi.fn(),
      notifyUnderAttack: vi.fn(),
      notifyBuildingDamaged: vi.fn(),
    },
  } as unknown as MainScene;

  const context = {
    state: {
      getSnapshot: () => ({
        faction: FactionType.ROMANS,
        enemyFaction: FactionType.ROMANS,
        gameTime: 0,
      }),
    },
    entities: {
      getUnits: () => ({ getChildren: () => [] as GameUnit[] }),
      getBuildings: () => ({ getChildren: () => [] }),
      getUnitSpatialHash: () => undefined,
    },
    systems: {
      getTerrainSystem: () => (scene as unknown as { terrainSystem: unknown }).terrainSystem,
      getBuildingManager: () => (scene as unknown as { buildingManager: unknown }).buildingManager,
      getResearchManager: () => (scene as unknown as { researchManager: unknown }).researchManager,
      getEmergentDistrictSystem: () => (scene as unknown as { emergentDistrictSystem: unknown }).emergentDistrictSystem,
      getFeedbackSystem: () => (scene as unknown as { feedbackSystem: unknown }).feedbackSystem,
      getProceduralSound: () => (scene as unknown as { proceduralSound: unknown }).proceduralSound,
    },
    events: {},
    scene,
  } as unknown as MainScene;

  const factory = new EntityFactory(context);

  const startHp = 1000;
  const targetData = new Map<string, unknown>([
    ['hp', startHp],
    ['maxHp', startHp],
    ['owner', targetOwner],
    ['armor', targetIsBuilding ? BUILDING_ARMOR[BuildingType.BARRACKS] : {}],
    ['formation', FormationType.BOX],
    ['def', targetIsBuilding ? { type: BuildingType.BARRACKS } : undefined],
  ]);

  const target = {
    x: targetPos.x,
    y: targetPos.y,
    scene,
    getData: (key: string) => targetData.get(key),
    setData: (key: string, value: unknown) => targetData.set(key, value),
    takeDamage: (amount: number, attackShare?: number) => {
      (factory as unknown as { handleDamage(e: unknown, a: number, unit: boolean, share?: number): void })
        .handleDamage(target, amount, !targetIsBuilding, attackShare);
    },
  } as unknown as GameUnit;

  const attackerData: Record<string, unknown> = {
    hp: UNIT_STATS[attackerType].maxHp,
    maxHp: UNIT_STATS[attackerType].maxHp,
    owner: attackerOwner,
    damage: UNIT_DAMAGE[attackerType],
    range: UNIT_STATS[attackerType].range,
    formation: FormationType.BOX,
  };

  const attacker = {
    x: attackerPos.x,
    y: attackerPos.y,
    scene,
    unitType: attackerType,
    getData: (key: string) => attackerData[key],
    setData: (key: string, value: unknown) => {
      attackerData[key] = value;
    },
  } as unknown as GameUnit;

  const system = new UnitSystem(context);
  const impact = (_origin: unknown, hit: { takeDamage(amount: number): void }, amount: number) => hit.takeDamage(amount);
  const internals = system as unknown as {
    performAttack(unit: GameUnit, target: GameUnit): void;
    fireProjectile: typeof impact;
    scheduleProjectile: typeof impact;
  };
  internals.fireProjectile = impact;
  internals.scheduleProjectile = impact;
  internals.performAttack(attacker, target);

  return startHp - (targetData.get('hp') as number);
}

describe('EntityFactory + UnitSystem urban district tactical defense (EPIC #116 Core Rule 6)', () => {
  it('reduces melee and ranged damage taken by player defenders inside an intact Military Quarter even while under attack', () => {
    const militaryUnderAttack = [makeDistrict('military', { status: 'under_attack', avgHpRatio: 0.9 })];

    const baselineMelee = runAttackScenario({ attackerType: UnitType.HOPLITE, attackerOwner: 1, districts: [] });
    const defendedMelee = runAttackScenario({
      attackerType: UnitType.HOPLITE,
      attackerOwner: 1,
      districts: militaryUnderAttack,
    });
    expect(defendedMelee).toBeCloseTo(baselineMelee * (1 - DISTRICT_MILITARY_DEFENSE_BONUS), 5);

    const baselineRanged = runAttackScenario({ attackerType: UnitType.ARCHER, attackerOwner: 1, districts: [] });
    const defendedRanged = runAttackScenario({
      attackerType: UnitType.ARCHER,
      attackerOwner: 1,
      districts: militaryUnderAttack,
    });
    expect(defendedRanged).toBeCloseTo(baselineRanged * (1 - DISTRICT_MILITARY_DEFENSE_BONUS), 5);
  });

  it('applies tiered defense across Civic Quarter and Market/urban districts without buffing buildings or enemy units', () => {
    const civic = [makeDistrict('civic', { status: 'under_attack', avgHpRatio: 0.85 })];
    const market = [makeDistrict('market', { status: 'stable', avgHpRatio: 1.0 })];

    const baseHit = runAttackScenario({ attackerType: UnitType.ARCHER, attackerOwner: 1, districts: [] });
    const civicHit = runAttackScenario({ attackerType: UnitType.ARCHER, attackerOwner: 1, districts: civic });
    const marketHit = runAttackScenario({ attackerType: UnitType.ARCHER, attackerOwner: 1, districts: market });
    expect(civicHit).toBeCloseTo(baseHit * (1 - DISTRICT_CIVIC_DEFENSE_BONUS), 5);
    expect(marketHit).toBeCloseTo(baseHit * (1 - DISTRICT_URBAN_DEFENSE_BONUS), 5);

    // Buildings do not receive unit district defense reduction
    const baseBuildingHit = runAttackScenario({
      attackerType: UnitType.HOPLITE,
      attackerOwner: 1,
      targetIsBuilding: true,
      districts: [],
    });
    const civicBuildingHit = runAttackScenario({
      attackerType: UnitType.HOPLITE,
      attackerOwner: 1,
      targetIsBuilding: true,
      districts: civic,
    });
    expect(civicBuildingHit).toBe(baseBuildingHit);

    // Enemy defenders standing inside a player district do NOT get player district defense
    const baseEnemyTarget = runAttackScenario({
      attackerType: UnitType.HOPLITE,
      attackerOwner: 0,
      districts: [],
    });
    const enemyTargetInPlayerDistrict = runAttackScenario({
      attackerType: UnitType.HOPLITE,
      attackerOwner: 0,
      districts: civic,
    });
    expect(enemyTargetInPlayerDistrict).toBe(baseEnemyTarget);
  });

  it('collapses urban defense cover when district HP falls below 75%', () => {
    const damagedMilitary = [makeDistrict('military', { status: 'under_attack', avgHpRatio: 0.65 })];

    const baselineMelee = runAttackScenario({ attackerType: UnitType.HOPLITE, attackerOwner: 1, districts: [] });
    const damagedMelee = runAttackScenario({ attackerType: UnitType.HOPLITE, attackerOwner: 1, districts: damagedMilitary });
    expect(damagedMelee).toBe(baselineMelee);

    const baselineRanged = runAttackScenario({ attackerType: UnitType.ARCHER, attackerOwner: 1, districts: [] });
    const damagedRanged = runAttackScenario({ attackerType: UnitType.ARCHER, attackerOwner: 1, districts: damagedMilitary });
    expect(damagedRanged).toBeCloseTo(baselineRanged, 5);
  });
});
