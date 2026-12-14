import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Math: {
      Distance: {
        Between: (x1: number, y1: number, x2: number, y2: number) => Math.hypot(x2 - x1, y2 - y1),
      },
    },
  },
}));
vi.mock('../MainScene', () => ({ MainScene: class {} }));

import type { BuildingDef, ProductionChainSummary } from '../../types';
import { BuildingType } from '../../types';
import type { MainScene } from '../MainScene';
import type { EmergentDistrict } from '../runtime/EmergentDistrictModel';
import { REPAIR_DURATION_MS } from '../buildingRepair';
import { BuildingManager } from './BuildingManager';

function makeDef(overrides: Partial<BuildingDef> = {}): BuildingDef {
  return {
    type: BuildingType.HOUSE,
    name: 'House',
    width: 48,
    height: 48,
    cost: { wood: 100, food: 0, gold: 50 },
    maxHp: 200,
    ...overrides,
  } as BuildingDef;
}

function makeBuilding(options: {
  x?: number;
  y?: number;
  hp?: number;
  maxHp?: number;
  repairing?: boolean;
  repairLastTick?: number;
  underAttack?: boolean;
} = {}) {
  const def = makeDef({ maxHp: options.maxHp ?? 200 });
  const barFill = { scaleX: 1, fillColor: 0x22c55e };
  const hpBar = {
    setVisible: vi.fn(),
    getByName: () => barFill,
  };
  const visual = { getData: (key: string) => (key === 'hpBar' ? hpBar : undefined) };
  const data = new Map<string, unknown>([
    ['owner', 0],
    ['def', def],
    ['hp', options.hp ?? 100],
    ['maxHp', options.maxHp ?? 200],
    ['constructionComplete', true],
    ['repairing', options.repairing ?? false],
    ['repairLastTick', options.repairLastTick ?? 0],
    ['underAttack', options.underAttack ?? false],
    ['_healthWarned', true],
  ]);
  return {
    x: options.x ?? 400,
    y: options.y ?? 300,
    def,
    visual,
    getData: (key: string) => data.get(key),
    setData: (key: string, value: unknown) => {
      data.set(key, value);
      return value;
    },
  };
}

function makeLivingCityManager(options: {
  building: ReturnType<typeof makeBuilding>;
  gameTime: number;
  resources?: { wood: number; food: number; gold: number };
  district?: Partial<EmergentDistrict> | null;
  roadTier?: number;
  craftedGoodsStatus?: 'active' | 'disrupted' | 'inactive';
}) {
  const showFloatingText = vi.fn();
  const notifyBuildingRepaired = vi.fn();
  const chainSummary: ProductionChainSummary | undefined = options.craftedGoodsStatus
    ? {
        chains: [
          {
            id: 'crafted_goods',
            label: 'Crafted Goods',
            status: options.craftedGoodsStatus,
            activeLinks: options.craftedGoodsStatus === 'active' ? 2 : 0,
            disruptedLinks: options.craftedGoodsStatus === 'disrupted' ? 1 : 0,
          },
        ],
        foodBonusPerTick: 0,
        goldBonusPerTick: 2,
        happinessBonus: 2,
        trainingSpeedMultiplier: 1,
      }
    : undefined;

  const scene = {
    gameTime: options.gameTime,
    resources: options.resources ?? { wood: 1000, food: 1000, gold: 1000 },
    buildings: { getChildren: () => [options.building] },
    feedbackSystem: { notifyBuildingRepaired, showFloatingText },
    emergentDistrictSystem: options.district
      ? {
          getDistrictAt: vi.fn().mockReturnValue({
            id: 'dist-1',
            archetype: 'craftsmen',
            defaultName: 'Craftsmen Quarter',
            name: 'Ironworks',
            isCustomNamed: false,
            centroid: { x: 400, y: 300 },
            radius: 200,
            buildingCount: 4,
            avgHpRatio: 0.7,
            prosperity: 80,
            status: 'thriving',
            ...options.district,
          }),
        }
      : undefined,
    terrainSystem:
      typeof options.roadTier === 'number'
        ? { getRoadTierAt: vi.fn().mockReturnValue(options.roadTier) }
        : undefined,
    logisticsCartSystem: chainSummary
      ? { getProductionChains: vi.fn().mockReturnValue(chainSummary) }
      : undefined,
  } as unknown as MainScene;

  const manager = Object.create(BuildingManager.prototype) as BuildingManager;
  Object.assign(manager as unknown as Record<string, unknown>, { scene });
  return { manager, scene, showFloatingText, notifyBuildingRepaired };
}

describe('BuildingManager Living City urban reconstruction', () => {
  it('accelerates repair rate with Craftsmen Quarter + paved road + Crafted Goods while keeping total resource cost invariant', () => {
    const building = makeBuilding({ hp: 100, maxHp: 200, repairing: true, repairLastTick: 0 });
    const resources = { wood: 1000, food: 1000, gold: 1000 };
    const { manager, scene } = makeLivingCityManager({
      building,
      gameTime: 0,
      resources,
      district: { archetype: 'craftsmen', status: 'thriving' },
      roadTier: 3,
      craftedGoodsStatus: 'active',
    });

    // At 1.75x speed, repairing 50% HP (100 -> 200) takes ~2857ms instead of 5000ms.
    scene.gameTime = 3000;
    (manager as unknown as { updateRepairs: () => void }).updateRepairs();

    expect(building.getData('hp')).toBe(200);
    expect(building.getData('repairing')).toBe(false);
    // Resource cost for repairing 50% HP stays exactly 50% of building cost (50 wood, 25 gold).
    expect(resources.wood).toBeCloseTo(950, 5);
    expect(resources.gold).toBeCloseTo(975, 5);
  });

  it('emits an emerald floating reconstruction cue when requestRepair starts in an accelerated zone', () => {
    const building = makeBuilding({ x: 420, y: 310, hp: 100, maxHp: 200 });
    const { manager, showFloatingText } = makeLivingCityManager({
      building,
      gameTime: 5000,
      district: { archetype: 'craftsmen', status: 'thriving' },
      roadTier: 3,
    });

    manager.requestRepair(building as unknown as Phaser.GameObjects.GameObject);

    expect(showFloatingText).toHaveBeenCalledWith(
      420,
      276,
      'Rebuilding +60% · Craftsmen · Paved Road',
      '#6ee7b7',
    );
  });

  it('slows repair progress under raid and emits a red warning cue on requestRepair', () => {
    const building = makeBuilding({ x: 400, y: 300, hp: 100, maxHp: 200 });
    const { manager, scene, showFloatingText } = makeLivingCityManager({
      building,
      gameTime: 1000,
      district: { archetype: 'craftsmen', status: 'under_attack' },
    });

    manager.requestRepair(building as unknown as Phaser.GameObjects.GameObject);
    expect(showFloatingText).toHaveBeenCalledWith(
      400,
      266,
      'Rebuilding -30% · Under Raid',
      '#fca5a5',
    );

    // Advance by half of baseline REPAIR_DURATION_MS: at 0.7x speed, recovers ~70 HP instead of 100 HP.
    scene.gameTime = 1000 + REPAIR_DURATION_MS / 2;
    (manager as unknown as { updateRepairs: () => void }).updateRepairs();

    expect(building.getData('hp')).toBeCloseTo(170, 0);
    expect(building.getData('repairing')).toBe(true);
  });

  it('stays silent on requestRepair when no Living City modifiers apply', () => {
    const building = makeBuilding({ hp: 100, maxHp: 200 });
    const { manager, showFloatingText } = makeLivingCityManager({
      building,
      gameTime: 5000,
    });

    manager.requestRepair(building as unknown as Phaser.GameObjects.GameObject);

    expect(showFloatingText).not.toHaveBeenCalled();
  });
});
