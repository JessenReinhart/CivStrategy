import { describe, expect, it, vi } from 'vitest';

import { BuildingType } from '../../types';
import type { MainScene } from '../MainScene';
import { UrbanWarfareOverlaySystem } from './UrbanWarfareOverlaySystem';

/**
 * Spawned and restored buildings store their definition under `def`
 * (`EntityFactory.spawnBuilding` calls `b.setData('def', def)`), not as a bare
 * `type` data key. These mocks use that real shape so the overlay's building
 * lookups cannot silently read `undefined` again.
 */
function makeRealBuilding(overrides: {
  x?: number;
  y?: number;
  owner?: number;
  type: BuildingType;
  width?: number;
  height?: number;
  repairing?: boolean;
  hp?: number;
  maxHp?: number;
  constructionComplete?: boolean;
}) {
  const data: Record<string, unknown> = {
    owner: overrides.owner ?? 0,
    def: {
      type: overrides.type,
      width: overrides.width ?? 32,
      height: overrides.height ?? 32,
    },
    constructionComplete: overrides.constructionComplete ?? true,
    repairing: overrides.repairing ?? false,
    hp: overrides.hp ?? 200,
    maxHp: overrides.maxHp ?? 200,
    underAttack: false,
  };
  return {
    x: overrides.x ?? 100,
    y: overrides.y ?? 100,
    active: true,
    getData: (key: string) => data[key],
  };
}

function createHarness(options: {
  buildings: ReturnType<typeof makeRealBuilding>[];
  townBellActive?: boolean;
}) {
  const graphics = {
    setDepth: vi.fn().mockReturnThis(),
    clear: vi.fn(),
    fillStyle: vi.fn(),
    fillEllipse: vi.fn(),
    lineStyle: vi.fn(),
    strokeEllipse: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    strokePath: vi.fn(),
    destroy: vi.fn(),
  };
  const scene = {
    add: { graphics: vi.fn(() => graphics) },
    cameras: { main: { zoom: 1, worldView: { left: -2000, right: 2000, top: -2000, bottom: 2000 } } },
    units: { getChildren: () => [] },
    buildings: { getChildren: () => options.buildings },
    terrainSystem: { getHeightAt: () => 0.4, getRoadTierAt: () => 0 },
    emergentDistrictSystem: { getDistrictAt: () => null },
    logisticsCartSystem: { getProductionChains: () => null },
    villagerSystem: { isTownBellActive: () => options.townBellActive === true },
  };
  return { system: new UrbanWarfareOverlaySystem(scene as unknown as MainScene), graphics };
}

describe('UrbanWarfareOverlaySystem building definition lookups', () => {
  it('draws the Town Bell beacon on a player Town Center and Castle whose type is stored under def', () => {
    const buildings = [
      makeRealBuilding({ x: 100, y: 100, type: BuildingType.TOWN_CENTER }),
      makeRealBuilding({ x: 240, y: 120, type: BuildingType.CASTLE }),
      makeRealBuilding({ x: 160, y: 160, type: BuildingType.HOUSE }),
    ];
    const { system, graphics } = createHarness({ buildings, townBellActive: true });

    system.update(900);

    expect(system.getLastCivicCueCount()).toBe(2);
    // 2 strongholds * (anchor ring + expanding wave ring)
    expect(graphics.strokeEllipse).toHaveBeenCalledTimes(4);
    expect(graphics.strokePath).toHaveBeenCalledTimes(2);
    system.destroy();
  });

  it('sizes the reconstruction ring from the footprint in def instead of a 64px default', () => {
    const repairingTownCenter = makeRealBuilding({
      x: 120,
      y: 100,
      type: BuildingType.TOWN_CENTER,
      width: 200,
      height: 100,
      repairing: true,
      hp: 50,
      maxHp: 200,
    });
    const { system, graphics } = createHarness({ buildings: [repairingTownCenter] });

    system.update(1000);

    expect(system.getLastCivicCueCount()).toBe(1);
    // rx = max(26, 200 * 0.48) = 96, ry = max(15, 100 * 0.28) = 28
    const ringCall = graphics.strokeEllipse.mock.calls[0];
    expect(ringCall[2]).toBeCloseTo(192);
    expect(ringCall[3]).toBeCloseTo(56);
    system.destroy();
  });

  it('still accepts a bare type data key from lightweight hosts and rejects prototype keys', () => {
    const makeBareBuilding = (type: string) => ({
      x: 100,
      y: 100,
      active: true,
      getData: (key: string) => {
        if (key === 'owner') return 0;
        if (key === 'type') return type;
        if (key === 'constructionComplete') return true;
        if (key === 'repairing') return false;
        return undefined;
      },
    });
    const { system, graphics } = createHarness({
      buildings: [makeBareBuilding(BuildingType.TOWN_CENTER) as unknown as ReturnType<typeof makeRealBuilding>],
      townBellActive: true,
    });

    system.update(900);
    expect(system.getLastCivicCueCount()).toBe(1);

    const prototypeHost = createHarness({
      buildings: [makeBareBuilding('toString') as unknown as ReturnType<typeof makeRealBuilding>],
      townBellActive: true,
    });
    prototypeHost.system.update(900);
    expect(prototypeHost.system.getLastCivicCueCount()).toBe(0);
    expect(prototypeHost.graphics.strokeEllipse).not.toHaveBeenCalled();
    expect(graphics.strokeEllipse).toHaveBeenCalled();
    system.destroy();
    prototypeHost.system.destroy();
  });
});
