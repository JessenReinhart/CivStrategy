import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Geom: {
      Rectangle: class MockRectangle {
        x = 0;
        y = 0;
        width = 0;
        height = 0;
        setTo(x: number, y: number, w: number, h: number) {
          this.x = x;
          this.y = y;
          this.width = w;
          this.height = h;
          return this;
        }
        contains(px: number, py: number) {
          return px >= this.x && px <= this.x + this.width && py >= this.y && py <= this.y + this.height;
        }
      },
    },
  },
}));

import { Season } from '../../types';
import { SpatialHash } from '../utils/SpatialHash';
import { CullingSystem } from './CullingSystem';

describe('SpatialHash zero-allocation fast paths', () => {
  it('handles negative and positive cell coordinates identically and avoids redundant spatialKey writes when stationary', () => {
    const hash = new SpatialHash(64);
    const store = new Map<string, unknown>();
    const setData = vi.fn((k: string, v: unknown) => {
      if (v === undefined) store.delete(k);
      else store.set(k, v);
    });
    const entity = {
      x: -130,
      y: -70,
      getData: (k: string) => store.get(k),
      setData,
    };

    hash.insert(entity);
    expect(store.get('spatialKey')).toBe('-3,-2');
    expect(setData).toHaveBeenCalledTimes(1);

    // Stationary updates inside the same cell should not rewrite spatialKey
    entity.x = -129;
    entity.y = -65;
    hash.update(entity);
    hash.update(entity);
    expect(setData).toHaveBeenCalledTimes(1);
    expect(hash.query(-130, -70, 32)).toEqual([entity]);

    // Moving across a cell boundary updates bucket and spatialKey
    entity.x = 70;
    entity.y = 135;
    hash.update(entity);
    expect(store.get('spatialKey')).toBe('1,2');
    expect(hash.query(-130, -70, 32)).toEqual([]);
    expect(hash.query(70, 135, 32)).toEqual([entity]);
  });
});

describe('CullingSystem building culling & large-army tween bypass', () => {
  const createMockFadeable = (x: number, y: number, visible = true, alpha = 1) => {
    const data = new Map<string, unknown>();
    const obj = {
      x,
      y,
      visible,
      alpha,
      fadeTween: undefined as unknown,
      getData: (k: string) => data.get(k),
      setData: (k: string, v: unknown) => data.set(k, v),
      setVisible: vi.fn((v: boolean) => {
        obj.visible = v;
        return obj;
      }),
      setAlpha: vi.fn((a: number) => {
        obj.alpha = a;
        return obj;
      }),
    };
    return obj;
  };

  it('culls off-screen buildings while preserving construction alpha and avoiding redundant setVisible calls', () => {
    const onScreenVisual = createMockFadeable(100, 100, true, 0.55);
    const edgeVisual = createMockFadeable(650, 100, true, 1); // within 260px padding of right=500
    const offScreenVisual = createMockFadeable(2500, 2500, true, 0.55);

    const scene = {
      currentSeason: Season.SUMMER,
      stressTestConfig: null,
      cameras: {
        main: {
          scrollX: 0,
          scrollY: 0,
          zoom: 1,
          worldView: { x: 0, y: 0, right: 500, bottom: 500, width: 500, height: 500 },
        },
      },
      tweens: { killTweensOf: vi.fn(), add: vi.fn(() => ({ stop: vi.fn() })) },
      treeSpatialHash: { query: vi.fn(() => []) },
      treeVisuals: { getFirstDead: vi.fn(() => null), create: vi.fn(), killAndHide: vi.fn() },
      terrainSystem: { getHeightAt: vi.fn(() => 0) },
      atmosphericSystem: { getSeasonalWindMultiplier: vi.fn(() => 1) },
      units: { getChildren: vi.fn(() => []) },
      buildings: {
        getChildren: vi.fn(() => [
          { visual: onScreenVisual },
          { visual: edgeVisual },
          { visual: offScreenVisual },
        ]),
      },
      gameState: { getSnapshot: () => ({ currentSeason: Season.SUMMER }) },
    };

    const culling = new CullingSystem(scene as never);
    culling.update(1000, 250);

    expect(onScreenVisual.visible).toBe(true);
    expect(onScreenVisual.setVisible).not.toHaveBeenCalled(); // already visible
    expect(onScreenVisual.alpha).toBe(0.55);

    expect(edgeVisual.visible).toBe(true); // preserved by 260px roof/shadow padding

    expect(offScreenVisual.visible).toBe(false);
    expect(offScreenVisual.setVisible).toHaveBeenCalledTimes(1);
    expect(offScreenVisual.alpha).toBe(0.55); // construction alpha untouched

    // Second cull pass without changes does not re-call setVisible
    culling.update(1300, 250);
    expect(offScreenVisual.setVisible).toHaveBeenCalledTimes(1);
  });

  it('bypasses fade tween storms when unit count exceeds threshold', () => {
    const units = Array.from({ length: 130 }, (_, i) => {
      const visual = createMockFadeable(i < 65 ? 100 : 1200, 100, true, 1);
      return {
        x: visual.x,
        y: visual.y,
        visual,
        getData: () => undefined,
      };
    });

    const addTween = vi.fn(() => ({ stop: vi.fn() }));
    const scene = {
      currentSeason: Season.SUMMER,
      stressTestConfig: null,
      cameras: {
        main: {
          scrollX: 0,
          scrollY: 0,
          zoom: 1,
          worldView: { x: 0, y: 0, right: 500, bottom: 500, width: 500, height: 500 },
        },
      },
      tweens: { killTweensOf: vi.fn(), add: addTween },
      treeSpatialHash: { query: vi.fn(() => []) },
      treeVisuals: { getFirstDead: vi.fn(() => null), create: vi.fn(), killAndHide: vi.fn() },
      terrainSystem: { getHeightAt: vi.fn(() => 0) },
      atmosphericSystem: { getSeasonalWindMultiplier: vi.fn(() => 1) },
      units: { getChildren: vi.fn(() => units) },
      gameState: { getSnapshot: () => ({ currentSeason: Season.SUMMER }) },
    };

    const culling = new CullingSystem(scene as never);
    culling.update(1000, 250);

    // Off-screen units are hidden immediately with zero tween allocations
    expect(addTween).not.toHaveBeenCalled();
    expect(units[0].visual.visible).toBe(true);
    expect(units[100].visual.visible).toBe(false);
  });
});
