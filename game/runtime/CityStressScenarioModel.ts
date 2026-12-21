import { Age, BuildingType, UnitType } from '../../types';

export type CityStressDensity = 'high' | 'medium' | 'low';

export type CityStressZone = 'civic' | 'market' | 'residential' | 'military' | 'rural';

export interface CityStressBuildingPlan {
  readonly type: BuildingType;
  readonly x: number;
  readonly y: number;
  readonly zone: CityStressZone;
}

export interface CityStressVillagerPlan {
  readonly x: number;
  readonly y: number;
}

export interface CityStressRoadSpoke {
  readonly fromX: number;
  readonly fromY: number;
  readonly toX: number;
  readonly toY: number;
  readonly heat: number;
}

export interface CityStressArmyUnitPlan {
  readonly owner: 0 | 1;
  readonly unitType: UnitType;
  readonly x: number;
  readonly y: number;
  readonly rallyX: number;
  readonly rallyY: number;
}

export interface CityStressPlanOptions {
  readonly centerX: number;
  readonly centerY: number;
  readonly density?: CityStressDensity;
  readonly enableEnemies?: boolean;
  /** Optional total combat unit override when `enableEnemies` is true. */
  readonly combatUnitCount?: number;
  /** Deterministic PRNG seed so stress runs are reproducible across sessions. */
  readonly seed?: number;
}

export interface CityStressPlan {
  readonly density: CityStressDensity;
  readonly seed: number;
  readonly targetAge: Age;
  readonly enableEnemies: boolean;
  readonly statisticalPopulation: number;
  readonly maxPopulation: number;
  readonly buildings: readonly CityStressBuildingPlan[];
  readonly villagers: readonly CityStressVillagerPlan[];
  readonly roadSpokes: readonly CityStressRoadSpoke[];
  readonly combatUnits: readonly CityStressArmyUnitPlan[];
}

export interface CityStressTelemetrySnapshot {
  readonly density: CityStressDensity;
  readonly enableEnemies: boolean;
  readonly buildings: number;
  readonly population: number;
  readonly maxPopulation: number;
  readonly ambientCitizens: number;
  readonly panickingCivilians: number;
  readonly shelteredCivilians: number;
  readonly props: number;
  readonly activeCarts: number;
  readonly districts: number;
  readonly combatUnits: number;
  readonly roadCells: number;
}

export const CITY_STRESS_DEFAULT_SEED = 11601;

const DENSITY_CONFIG: Readonly<Record<CityStressDensity, {
  readonly scale: number;
  readonly statisticalPopulation: number;
  readonly maxPopulation: number;
  readonly villagerCount: number;
  readonly defaultCombatUnits: number;
}>> = {
  low: {
    scale: 0.45,
    statisticalPopulation: 120,
    maxPopulation: 160,
    villagerCount: 24,
    defaultCombatUnits: 60,
  },
  medium: {
    scale: 0.72,
    statisticalPopulation: 185,
    maxPopulation: 240,
    villagerCount: 36,
    defaultCombatUnits: 100,
  },
  high: {
    scale: 1.0,
    statisticalPopulation: 260,
    maxPopulation: 340,
    villagerCount: 48,
    defaultCombatUnits: 160,
  },
};

function createSeededRng(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function scaledCount(base: number, scale: number, minimum = 1): number {
  return Math.max(minimum, Math.round(base * scale));
}

function clampCombatCount(raw: number | undefined, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return fallback;
  }
  return Math.max(12, Math.min(1200, Math.round(raw)));
}

/**
 * Generates a deterministic, multi-quarter Living City layout (Civic/Market
 * core, dense Residential ring, Military garrison quarter, and Rural
 * outskirts), pre-warmed road spokes, layered population targets, and optional
 * combined siege combat forces.
 *
 * Pure function with zero Phaser dependencies so layouts can be verified and
 * diffed in unit tests before launching a live browser or GPU profile.
 */
export function buildCityStressPlan(options: CityStressPlanOptions): CityStressPlan {
  const density: CityStressDensity =
    options.density && options.density in DENSITY_CONFIG ? options.density : 'high';
  const seed = typeof options.seed === 'number' && Number.isFinite(options.seed)
    ? Math.trunc(options.seed)
    : CITY_STRESS_DEFAULT_SEED;
  const enableEnemies = options.enableEnemies === true;
  const cfg = DENSITY_CONFIG[density];
  const rng = createSeededRng(seed ^ (density === 'high' ? 0x11 : density === 'medium' ? 0x22 : 0x33));
  const centerX = Number.isFinite(options.centerX) ? options.centerX : 0;
  const centerY = Number.isFinite(options.centerY) ? options.centerY : 0;

  const buildings: CityStressBuildingPlan[] = [];
  const roadSpokes: CityStressRoadSpoke[] = [];

  const pushArcRing = (
    types: readonly BuildingType[],
    zone: CityStressZone,
    baseRadius: number,
    radiusJitter: number,
    startAngle: number,
    arcSpan: number,
  ) => {
    const count = types.length;
    if (count === 0) return;
    for (let i = 0; i < count; i++) {
      const frac = count === 1 ? 0.5 : i / count;
      const angle = startAngle + frac * arcSpan + (rng() - 0.5) * 0.14;
      const radius = baseRadius + (rng() - 0.5) * radiusJitter;
      buildings.push({
        type: types[i],
        x: Math.round(centerX + Math.cos(angle) * radius),
        y: Math.round(centerY + Math.sin(angle) * radius),
        zone,
      });
    }
  };

  // 1. Inner Civic & Market Core (plaza + market square + tavern + bonfire)
  const marketCount = scaledCount(4, cfg.scale, 2);
  const civicTypes: BuildingType[] = [
    BuildingType.BONFIRE,
    BuildingType.TAVERN,
    ...Array.from({ length: scaledCount(2, cfg.scale, 1) }, () => BuildingType.SMALL_PARK),
  ];
  pushArcRing(civicTypes, 'civic', 125, 24, 0.25, Math.PI * 2);

  const marketTypes = Array.from({ length: marketCount }, () => BuildingType.MARKET);
  pushArcRing(marketTypes, 'market', 175, 28, -Math.PI * 0.85, Math.PI * 1.1);

  // 2. Dense Residential Ring (clustered houses for emergent residential districts)
  const houseCount = scaledCount(14, cfg.scale, 6);
  const innerHouses = Math.ceil(houseCount * 0.5);
  const outerHouses = houseCount - innerHouses;
  pushArcRing(
    Array.from({ length: innerHouses }, () => BuildingType.HOUSE),
    'residential',
    235,
    30,
    -Math.PI * 0.2,
    Math.PI * 1.65,
  );
  pushArcRing(
    Array.from({ length: outerHouses }, () => BuildingType.HOUSE),
    'residential',
    305,
    34,
    0.1,
    Math.PI * 1.75,
  );

  // 3. Military Quarter on the eastern approach (defensive line facing raiders)
  const barracksCount = scaledCount(3, cfg.scale, 1);
  pushArcRing(
    Array.from({ length: barracksCount }, () => BuildingType.BARRACKS),
    'military',
    320,
    24,
    -0.55,
    1.1,
  );

  // 4. Rural Outskirts (Farms, Lumber Camps, Hunter's Lodges feeding logistics carts)
  const ruralTypes: BuildingType[] = [
    ...Array.from({ length: scaledCount(6, cfg.scale, 3) }, () => BuildingType.FARM),
    ...Array.from({ length: scaledCount(3, cfg.scale, 1) }, () => BuildingType.LUMBER_CAMP),
    ...Array.from({ length: scaledCount(2, cfg.scale, 1) }, () => BuildingType.HUNTERS_LODGE),
  ];
  pushArcRing(ruralTypes, 'rural', 405, 42, 0.65, Math.PI * 1.65);

  // 5. Pre-warmed arterial road spokes connecting Town Center to all quarters
  const spokeAngles = [0, Math.PI * 0.35, Math.PI * 0.72, Math.PI * 1.08, Math.PI * 1.48, Math.PI * 1.82];
  for (let i = 0; i < spokeAngles.length; i++) {
    const angle = spokeAngles[i];
    const length = i === 0 ? 430 : 390;
    roadSpokes.push({
      fromX: Math.round(centerX),
      fromY: Math.round(centerY),
      toX: Math.round(centerX + Math.cos(angle) * length),
      toY: Math.round(centerY + Math.sin(angle) * length),
      heat: i === 0 || i === 3 ? 6.5 : 4.2,
    });
  }

  // 6. Layered villagers: bounded heavyweight workers vs. high statistical pop
  const villagers: CityStressVillagerPlan[] = [];
  for (let i = 0; i < cfg.villagerCount; i++) {
    const angle = (i / cfg.villagerCount) * Math.PI * 2 + (rng() - 0.5) * 0.2;
    const radius = 65 + Math.sqrt(rng()) * 210;
    villagers.push({
      x: Math.round(centerX + Math.cos(angle) * radius),
      y: Math.round(centerY + Math.sin(angle) * radius),
    });
  }

  // 7. Optional combined City + Siege Combat forces (defenders vs. approaching raiders)
  const combatUnits: CityStressArmyUnitPlan[] = [];
  if (enableEnemies) {
    const totalCombat = clampCombatCount(options.combatUnitCount, cfg.defaultCombatUnits);
    const defenderCount = Math.floor(totalCombat / 2);
    const attackerCount = totalCombat - defenderCount;
    const spacing = 16;

    const defCols = Math.max(4, Math.ceil(Math.sqrt(defenderCount)));
    const defOriginX = centerX + 360;
    const defOriginY = centerY - (Math.ceil(defenderCount / defCols) * spacing) / 2;
    for (let i = 0; i < defenderCount; i++) {
      const col = i % defCols;
      const row = Math.floor(i / defCols);
      const unitType = i % 4 === 0
        ? UnitType.ARCHER
        : (i % 4 === 1 ? UnitType.LEGION : UnitType.PIKESMAN);
      combatUnits.push({
        owner: 0,
        unitType,
        x: Math.round(defOriginX + col * spacing + (rng() - 0.5) * 4),
        y: Math.round(defOriginY + row * spacing + (rng() - 0.5) * 4),
        rallyX: Math.round(centerX + 490),
        rallyY: Math.round(centerY),
      });
    }

    const atkCols = Math.max(4, Math.ceil(Math.sqrt(attackerCount)));
    const atkOriginX = centerX + 520;
    const atkOriginY = centerY - (Math.ceil(attackerCount / atkCols) * spacing) / 2;
    for (let i = 0; i < attackerCount; i++) {
      const col = i % atkCols;
      const row = Math.floor(i / atkCols);
      const unitType = i % 4 === 0
        ? UnitType.CAVALRY
        : (i % 4 === 1 ? UnitType.LEGION : UnitType.PIKESMAN);
      combatUnits.push({
        owner: 1,
        unitType,
        x: Math.round(atkOriginX + col * spacing + (rng() - 0.5) * 4),
        y: Math.round(atkOriginY + row * spacing + (rng() - 0.5) * 4),
        rallyX: Math.round(centerX + 260),
        rallyY: Math.round(centerY),
      });
    }
  }

  return {
    density,
    seed,
    targetAge: Age.TOWN,
    enableEnemies,
    statisticalPopulation: cfg.statisticalPopulation,
    maxPopulation: cfg.maxPopulation,
    buildings,
    villagers,
    roadSpokes,
    combatUnits,
  };
}
