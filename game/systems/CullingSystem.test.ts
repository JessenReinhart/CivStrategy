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
import { resolveTreeSeasonalTint } from '../runtime/SeasonalFoliageModel';
import { CullingSystem } from './CullingSystem';

interface MockVisual {
  x: number;
  y: number;
  visible: boolean;
  active: boolean;
  alpha: number;
  tint: number;
  rotation: number;
  texture: string;
  setPosition: ReturnType<typeof vi.fn>;
  setDepth: ReturnType<typeof vi.fn>;
  setTexture: ReturnType<typeof vi.fn>;
  setScale: ReturnType<typeof vi.fn>;
  setOrigin: ReturnType<typeof vi.fn>;
  setTint: ReturnType<typeof vi.fn>;
  setAlpha: ReturnType<typeof vi.fn>;
  setVisible: ReturnType<typeof vi.fn>;
  setActive: ReturnType<typeof vi.fn>;
  setRotation: ReturnType<typeof vi.fn>;
}

function createMockVisual(): MockVisual {
  const v: MockVisual = {
    x: 0,
    y: 0,
    visible: false,
    active: false,
    alpha: 1,
    tint: 0xffffff,
    rotation: 0,
    texture: 'tree',
    setPosition: vi.fn((x: number, y: number) => {
      v.x = x;
      v.y = y;
      return v;
    }),
    setDepth: vi.fn(() => v),
    setTexture: vi.fn((tex: string) => {
      v.texture = tex;
      return v;
    }),
    setScale: vi.fn(() => v),
    setOrigin: vi.fn(() => v),
    setTint: vi.fn((tint: number) => {
      v.tint = tint;
      return v;
    }),
    setAlpha: vi.fn((alpha: number) => {
      v.alpha = alpha;
      return v;
    }),
    setVisible: vi.fn((visible: boolean) => {
      v.visible = visible;
      return v;
    }),
    setActive: vi.fn((active: boolean) => {
      v.active = active;
      return v;
    }),
    setRotation: vi.fn((rot: number) => {
      v.rotation = rot;
      return v;
    }),
  };
  return v;
}

function createMockTreeEntity(
  x: number,
  y: number,
  data: Record<string, unknown> = {},
) {
  const store = new Map<string, unknown>(Object.entries(data));
  return {
    x,
    y,
    visual: undefined as MockVisual | undefined,
    getData: vi.fn((key: string) => store.get(key)),
    setData: vi.fn((key: string, val: unknown) => store.set(key, val)),
  };
}

function createMockScene(
  initialSeason: Season,
  trees: ReturnType<typeof createMockTreeEntity>[],
) {
  let currentSeason = initialSeason;
  const pool: MockVisual[] = [];

  const scene = {
    currentSeason,
    stressTestConfig: null,
    cameras: {
      main: {
        scrollX: 0,
        scrollY: 0,
        zoom: 1,
        worldView: {
          x: -2000,
          y: -2000,
          right: 2000,
          bottom: 2000,
          width: 4000,
          height: 4000,
        },
      },
    },
    tweens: {
      killTweensOf: vi.fn(),
      add: vi.fn(() => ({ stop: vi.fn() })),
    },
    treeSpatialHash: {
      query: vi.fn(() => trees),
    },
    treeVisuals: {
      getFirstDead: vi.fn(() => pool.find(v => !v.active) ?? null),
      create: vi.fn(() => {
        const v = createMockVisual();
        pool.push(v);
        return v;
      }),
      killAndHide: vi.fn((v: MockVisual) => {
        v.active = false;
        v.visible = false;
      }),
    },
    terrainSystem: {
      getHeightAt: vi.fn(() => 0),
    },
    atmosphericSystem: {
      getSeasonalWindMultiplier: vi.fn(() => 1.2),
    },
    units: {
      getChildren: vi.fn(() => [] as unknown[]),
    },
    uiCamera: { ignore: vi.fn() },
    worldLayer: { add: vi.fn() },
    gameState: {
      getSnapshot: () => ({ currentSeason }),
    },
  };

  return {
    scene,
    setSeason(next: Season) {
      currentSeason = next;
      scene.currentSeason = next;
    },
  };
}

describe('CullingSystem seasonal woodland tinting & rolling wind sway', () => {
  it('applies seasonal canopy tints on entry and re-tints live visible trees on season change while preserving mines and stumps', () => {
    const livingTreeA = createMockTreeEntity(100, 120, { visualTexture: 'tree' });
    const livingTreeB = createMockTreeEntity(220, 190, { visualTexture: 'tree' });
    const stump = createMockTreeEntity(140, 140, { visualTexture: 'stump', isChopped: true });
    const goldMine = createMockTreeEntity(180, 160, {
      visualTexture: 'mine',
      visualTint: 0xffd700,
    });

    const { scene, setSeason } = createMockScene(Season.SUMMER, [
      livingTreeA,
      livingTreeB,
      stump,
      goldMine,
    ]);
    const culling = new CullingSystem(scene as never);

    // Trigger initial viewport cull
    culling.update(1000, 250);

    expect(livingTreeA.visual?.tint).toBe(
      resolveTreeSeasonalTint({ season: Season.SUMMER, x: 100, y: 120 }),
    );
    expect(goldMine.visual?.tint).toBe(0xffd700);
    expect(stump.visual?.tint).toBe(0xffffff);

    // Transition to Autumn without moving camera and well inside 200ms cull timer
    setSeason(Season.AUTUMN);
    culling.update(1050, 16);

    const autumnTintA = resolveTreeSeasonalTint({ season: Season.AUTUMN, x: 100, y: 120 });
    expect(livingTreeA.visual?.tint).toBe(autumnTintA);
    expect(goldMine.visual?.tint).toBe(0xffd700);
    expect(stump.visual?.tint).toBe(0xffffff);

    // Transition to Winter
    setSeason(Season.WINTER);
    culling.update(1100, 16);

    const winterTintA = resolveTreeSeasonalTint({ season: Season.WINTER, x: 100, y: 120 });
    expect(livingTreeA.visual?.tint).toBe(winterTintA);
    expect(winterTintA).not.toBe(autumnTintA);
    expect(goldMine.visual?.tint).toBe(0xffd700);
  });

  it('sways living trees out-of-phase in rolling gusts while keeping stumps and mines stationary', () => {
    const treeA = createMockTreeEntity(100, 120, { visualTexture: 'tree' });
    const treeB = createMockTreeEntity(260, 210, { visualTexture: 'tree' });
    const stump = createMockTreeEntity(140, 140, { visualTexture: 'stump', isChopped: true });
    const goldMine = createMockTreeEntity(180, 160, {
      visualTexture: 'mine',
      visualTint: 0xffd700,
    });

    const { scene } = createMockScene(Season.AUTUMN, [treeA, treeB, stump, goldMine]);
    const culling = new CullingSystem(scene as never);

    culling.update(1000, 250);
    const rotA1 = treeA.visual!.rotation;
    const rotB1 = treeB.visual!.rotation;

    expect(rotA1).not.toBe(rotB1);
    expect(stump.visual!.rotation).toBe(0);
    expect(goldMine.visual!.rotation).toBe(0);

    // Advance time and verify rolling phase progresses without querying getData on stumps/mines
    stump.getData.mockClear();
    goldMine.getData.mockClear();
    treeA.getData.mockClear();
    culling.update(2500, 16);
    expect(treeA.visual!.rotation).not.toBe(rotA1);
    expect(stump.visual!.rotation).toBe(0);
    expect(goldMine.visual!.rotation).toBe(0);
    expect(stump.getData).not.toHaveBeenCalled();
    expect(goldMine.getData).not.toHaveBeenCalled();
    expect(treeA.getData).not.toHaveBeenCalledWith('visualTexture');
  });

  it('prunes chopped trees from the 60Hz swaying set and skips wind queries when only stumps/mines are visible', () => {
    const tree = createMockTreeEntity(100, 120, { visualTexture: 'tree' });
    const mine = createMockTreeEntity(180, 160, { visualTexture: 'mine', visualTint: 0xffd700 });
    const { scene } = createMockScene(Season.SUMMER, [tree, mine]);
    const culling = new CullingSystem(scene as never);

    culling.update(1000, 250);
    expect(scene.atmosphericSystem.getSeasonalWindMultiplier).toHaveBeenCalledTimes(1);

    // Chop the living tree while it stays in view; next frame prunes it from swayingTrees
    tree.setData('isChopped', true);
    culling.update(1016, 16);
    expect(scene.atmosphericSystem.getSeasonalWindMultiplier).toHaveBeenCalledTimes(2);

    // Now only the mine and chopped tree remain -> wind sway short-circuits completely
    culling.update(1032, 16);
    expect(scene.atmosphericSystem.getSeasonalWindMultiplier).toHaveBeenCalledTimes(2);
  });

  it('tracks unit fade state without DataManager getData/setData churn on large-army instant culling', () => {
    const { scene } = createMockScene(Season.SUMMER, []);
    const visualGetData = vi.fn();
    const visualSetData = vi.fn();
    const unitVisual = Object.assign(createMockVisual(), {
      x: 50,
      y: 50,
      visible: false,
      alpha: 1,
      getData: visualGetData,
      setData: visualSetData,
    });
    // Build >120 units to trigger instantUnitCull fast path
    const units = Array.from({ length: 125 }, (_, i) => ({
      x: i === 0 ? 50 : 9000,
      y: i === 0 ? 50 : 9000,
      visual: i === 0 ? unitVisual : undefined,
      getData: vi.fn((key: string) => (key === 'isoX' || key === 'isoY' ? (i === 0 ? 50 : 9000) : undefined)),
    }));
    scene.units.getChildren.mockReturnValue(units);

    const culling = new CullingSystem(scene as never);
    culling.update(1000, 250);

    expect(unitVisual.visible).toBe(true);
    expect(visualGetData).not.toHaveBeenCalled();
    expect(visualSetData).not.toHaveBeenCalled();
    expect(scene.tweens.add).not.toHaveBeenCalled();
  });

  it('caches per-tree elevated isometric coordinates across pan exit and re-entry cycles (#716)', () => {
    const tree = createMockTreeEntity(100, 120, { visualTexture: 'tree' });
    const { scene } = createMockScene(Season.SUMMER, [tree]);
    const culling = new CullingSystem(scene as never);

    // First entry queries terrain height once
    culling.update(1000, 250);
    expect(tree.visual).toBeDefined();
    expect(scene.terrainSystem.getHeightAt).toHaveBeenCalledTimes(1);

    // Pan away so the tree exits view and releases its pooled visual
    scene.cameras.main.scrollX = 9000;
    scene.cameras.main.worldView = {
      x: 8000,
      y: 8000,
      right: 12000,
      bottom: 12000,
      width: 4000,
      height: 4000,
    };
    culling.update(1300, 16);
    expect(tree.visual).toBeUndefined();

    // Pan back so the tree re-enters view — cached projection avoids re-querying terrain height
    scene.cameras.main.scrollX = 0;
    scene.cameras.main.worldView = {
      x: -2000,
      y: -2000,
      right: 2000,
      bottom: 2000,
      width: 4000,
      height: 4000,
    };
    culling.update(1600, 16);
    expect(tree.visual).toBeDefined();
    expect(scene.terrainSystem.getHeightAt).toHaveBeenCalledTimes(1);
  });

  it('skips tweens.killTweensOf when no fadeTween is active but stops and kills active fade tweens on interruption (#716)', () => {
    const tree = createMockTreeEntity(100, 120, { visualTexture: 'tree' });
    const { scene } = createMockScene(Season.SUMMER, [tree]);
    const stopSpy = vi.fn();
    scene.tweens.add = vi.fn(() => ({ stop: stopSpy }));

    const culling = new CullingSystem(scene as never);

    // Newly acquired pooled visual has no prior fadeTween -> killTweensOf should NOT be called
    culling.update(1000, 250);
    expect(scene.tweens.killTweensOf).not.toHaveBeenCalled();

    // Exiting while fade-in tween is still active -> stop() and killTweensOf() both fire
    scene.cameras.main.scrollX = 9000;
    scene.cameras.main.worldView = {
      x: 8000,
      y: 8000,
      right: 12000,
      bottom: 12000,
      width: 4000,
      height: 4000,
    };
    culling.update(1100, 16);
    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(scene.tweens.killTweensOf).toHaveBeenCalledTimes(1);
  });

  it('short-circuits animateTrees when no trees are visible (#716)', () => {
    const { scene } = createMockScene(Season.SUMMER, []);
    const culling = new CullingSystem(scene as never);

    culling.update(1000, 250);
    culling.update(1016, 16);

    expect(scene.atmosphericSystem.getSeasonalWindMultiplier).not.toHaveBeenCalled();
  });

  it('stops active fade tweens on destroy() and guards subsequent update() calls (#716)', () => {
    const tree = createMockTreeEntity(100, 120, { visualTexture: 'tree' });
    const { scene } = createMockScene(Season.SUMMER, [tree]);
    const stopSpy = vi.fn();
    scene.tweens.add = vi.fn(() => ({ stop: stopSpy }));

    const culling = new CullingSystem(scene as never);
    culling.update(1000, 250);
    expect(scene.treeSpatialHash.query).toHaveBeenCalledTimes(1);

    culling.destroy();
    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(scene.tweens.killTweensOf).toHaveBeenCalledTimes(1);

    // Subsequent updates after destroy() are clean no-ops
    scene.cameras.main.scrollX = 500;
    culling.update(2000, 300);
    expect(scene.treeSpatialHash.query).toHaveBeenCalledTimes(1);
  });

  it('prefers treeSpatialHash.queryInto(), reuses the scratch array across passes, and clears retained refs (#797)', () => {
    const tree = createMockTreeEntity(100, 120, { visualTexture: 'tree' });
    const { scene } = createMockScene(Season.SUMMER, [tree]);
    const capturedScratchRefs: unknown[][] = [];
    const queryInto = vi.fn((_x: number, _y: number, _r: number, out: unknown[]) => {
      capturedScratchRefs.push(out);
      out.length = 0;
      out.push(tree);
      return out;
    });
    (scene.treeSpatialHash as { queryInto?: typeof queryInto }).queryInto = queryInto;

    const culling = new CullingSystem(scene as never);
    culling.update(1000, 250);

    // Trigger a second culling pass via camera movement
    scene.cameras.main.scrollX = 100;
    culling.update(1200, 16);

    expect(scene.treeSpatialHash.query).not.toHaveBeenCalled();
    expect(queryInto).toHaveBeenCalledTimes(2);
    expect(capturedScratchRefs[0]).toBe(capturedScratchRefs[1]);
    expect(capturedScratchRefs[0].length).toBe(0);
    expect(tree.visual).toBeDefined();
  });

  it('ignores non-finite or negative delta without poisoning the 200ms cull timer', () => {
    const tree = createMockTreeEntity(100, 120, { visualTexture: 'tree' });
    const { scene } = createMockScene(Season.SUMMER, [tree]);
    const culling = new CullingSystem(scene as never);

    // Initial pass at t=1000
    culling.update(1000, 250);
    expect(scene.treeSpatialHash.query).toHaveBeenCalledTimes(1);

    // Non-finite and negative deltas must not latch cullTimer to NaN or negative
    culling.update(1016, Number.NaN);
    culling.update(1032, Number.POSITIVE_INFINITY);
    culling.update(1048, -500);
    expect(scene.treeSpatialHash.query).toHaveBeenCalledTimes(1);

    // Subsequent valid deltas totaling >200ms still trigger the periodic cull
    culling.update(1160, 110);
    culling.update(1270, 110);
    expect(scene.treeSpatialHash.query).toHaveBeenCalledTimes(2);
  });

  it('skips culling on non-finite camera worldView or scroll/zoom and keeps tree sway finite on bad time/wind', () => {
    const tree = createMockTreeEntity(100, 120, { visualTexture: 'tree' });
    const { scene } = createMockScene(Season.SUMMER, [tree]);
    const culling = new CullingSystem(scene as never);

    culling.update(1000, 250);
    expect(tree.visual).toBeDefined();
    const prevRotation = tree.visual!.rotation;

    // Transient non-finite camera state must not hide visible trees or poison lastScrollX
    scene.cameras.main.scrollX = Number.NaN;
    scene.cameras.main.worldView = {
      x: Number.NaN,
      y: -2000,
      right: 2000,
      bottom: 2000,
      width: 4000,
      height: 4000,
    };
    culling.update(Number.NaN, 250);
    expect(tree.visual).toBeDefined();
    expect(tree.visual!.rotation).toBe(prevRotation);

    // Non-finite wind multiplier falls back to 1 instead of producing NaN rotation
    scene.atmosphericSystem.getSeasonalWindMultiplier.mockReturnValue(Number.NaN);
    culling.update(1500, 16);
    expect(Number.isFinite(tree.visual!.rotation)).toBe(true);
  });

  it('guards non-finite terrain elevation, building visual coords, and uninitialized unit isoX/isoY', () => {
    const nanTree = createMockTreeEntity(Number.NaN, 120, { visualTexture: 'tree' });
    const validTree = createMockTreeEntity(100, 120, { visualTexture: 'tree' });
    const { scene } = createMockScene(Season.SUMMER, [nanTree, validTree]);
    scene.terrainSystem.getHeightAt.mockReturnValue(Number.NaN);

    const nanBuildingVisual = { x: Number.NaN, y: 100, visible: true, setVisible: vi.fn() };
    (scene as { buildings?: unknown }).buildings = {
      getChildren: () => [{ visual: nanBuildingVisual }],
    };

    const hiddenUnitVisual = Object.assign(createMockVisual(), {
      x: 50,
      y: 50,
      visible: false,
      alpha: 1,
    });
    const unitWithUninitIso = {
      x: Number.NaN,
      y: Number.NaN,
      visual: hiddenUnitVisual,
      getData: vi.fn(() => undefined),
    };
    scene.units.getChildren.mockReturnValue([unitWithUninitIso]);

    const culling = new CullingSystem(scene as never);
    culling.update(1000, 250);

    expect(nanTree.visual).toBeUndefined();
    expect(validTree.visual).toBeDefined();
    expect(Number.isFinite(validTree.visual!.x)).toBe(true);
    expect(Number.isFinite(validTree.visual!.y)).toBe(true);
    expect(nanBuildingVisual.setVisible).not.toHaveBeenCalled();
    // Newly spawned unit with finite visual in viewport must not be permanently skipped by farBounds
    expect(hiddenUnitVisual.visible).toBe(true);
  });
});
