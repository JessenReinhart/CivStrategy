import { describe, expect, it, vi } from 'vitest';
import { UrbanWarfareOverlaySystem } from './UrbanWarfareOverlaySystem';

function makeBuilding(overrides: {
  x?: number;
  y?: number;
  type?: string;
  hp?: unknown;
  maxHp?: unknown;
  repairing?: boolean;
}) {
  const data: Record<string, unknown> = {
    owner: 0,
    constructionComplete: true,
    type: overrides.type ?? 'HOUSE',
    hp: overrides.hp,
    maxHp: overrides.maxHp,
    repairing: overrides.repairing ?? true,
  };
  return {
    active: true,
    x: overrides.x ?? 200,
    y: overrides.y ?? 200,
    getData: (key: string) => data[key],
  };
}

describe('UrbanWarfareOverlaySystem repairing-building guards', () => {
  it('skips logistics, district, and road-tier queries when repairing building HP is null, non-finite, or already full', () => {
    const getProductionChains = vi.fn(() => null);
    const getDistrictAt = vi.fn(() => null);
    const getRoadTierAt = vi.fn(() => 3);
    const fillRect = vi.fn();
    const graphics = {
      setDepth: vi.fn().mockReturnThis(),
      clear: vi.fn(),
      fillStyle: vi.fn(),
      fillEllipse: vi.fn(),
      lineStyle: vi.fn(),
      strokeEllipse: vi.fn(),
      fillRect,
      destroy: vi.fn(),
    };

    const buildings = [
      makeBuilding({ hp: null, maxHp: 100 }),
      makeBuilding({ hp: undefined, maxHp: 100 }),
      makeBuilding({ hp: Number.NaN, maxHp: 100 }),
      makeBuilding({ hp: 100, maxHp: 100 }),
    ];

    const scene = {
      add: { graphics: vi.fn(() => graphics) },
      events: { once: vi.fn(), off: vi.fn() },
      cameras: { main: { zoom: 1, worldView: { left: -1000, right: 1000, top: -1000, bottom: 1000 } } },
      units: { getChildren: () => [] },
      buildings: { getChildren: () => buildings },
      terrainSystem: { getHeightAt: () => 0.4, getRoadTierAt },
      emergentDistrictSystem: { getDistrictAt },
      logisticsCartSystem: { getProductionChains },
    };

    const system = new UrbanWarfareOverlaySystem(scene as never);
    system.update(1_000);

    expect(system.getLastCivicCueCount()).toBe(0);
    expect(fillRect).not.toHaveBeenCalled();
    expect(getProductionChains).not.toHaveBeenCalled();
    expect(getDistrictAt).not.toHaveBeenCalled();
    expect(getRoadTierAt).not.toHaveBeenCalled();

    system.destroy();
  });

  it('handles Object.prototype buildingType values safely when rendering a valid repairing building', () => {
    const fillEllipse = vi.fn();
    const graphics = {
      setDepth: vi.fn().mockReturnThis(),
      clear: vi.fn(),
      fillStyle: vi.fn(),
      fillEllipse,
      lineStyle: vi.fn(),
      strokeEllipse: vi.fn(),
      fillRect: vi.fn(),
      destroy: vi.fn(),
    };

    const scene = {
      add: { graphics: vi.fn(() => graphics) },
      events: { once: vi.fn(), off: vi.fn() },
      cameras: { main: { zoom: 1, worldView: { left: -1000, right: 1000, top: -1000, bottom: 1000 } } },
      units: { getChildren: () => [] },
      buildings: { getChildren: () => [makeBuilding({ type: 'toString', hp: 50, maxHp: 100 })] },
      terrainSystem: { getHeightAt: () => 0.4, getRoadTierAt: () => 0 },
      emergentDistrictSystem: { getDistrictAt: () => null },
      logisticsCartSystem: { getProductionChains: () => null },
    };

    const system = new UrbanWarfareOverlaySystem(scene as never);
    expect(() => system.update(1_000)).not.toThrow();
    expect(system.getLastCivicCueCount()).toBe(1);
    expect(fillEllipse).toHaveBeenCalled();
    system.destroy();
  });
});
