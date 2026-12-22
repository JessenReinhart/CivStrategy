import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scenes: { Events: { SHUTDOWN: 'shutdown' } },
    Geom: { Rectangle: class { static Contains() { return true; } } },
  },
}));
vi.mock('../MainScene', () => ({ MainScene: class {} }));
import {
  WALL_ARM_REACH_PX,
  WALL_BIT_EAST,
  WALL_BIT_NORTH,
  WALL_BIT_SOUTH,
  WALL_BIT_WEST,
  WALL_SLICE_SIZE,
  WALL_STACK_SPECS,
  computeWallNeighborMask,
  getWallStackSpec,
  isCardinalWallNeighbor,
  resolveWallTopology,
  type WallPlacementNode,
  type WallShape,
} from './WallConnectivityModel';
import {
  DEFAULT_ISO_FORESHORTEN_Y,
  computeSliceLayouts,
  isoAngleToSlicePlaneAngle,
} from './SpriteStackModel';
import { EntityFactory } from '../systems/EntityFactory';
import { BUILDING_SPRITE_VISUALS } from '../systems/BuildingSpriteVisuals';
import { BuildingType } from '../../types';
import { BUILDINGS } from '../../constants';

function makeNode(x: number, y: number, owner = 0): WallPlacementNode {
  return { x, y, width: 16, height: 16, owner };
}

/**
 * Canonical unrotated local arm vectors for each WallShape in slice space.
 */
const CANONICAL_LOCAL_ARMS: Record<WallShape, ReadonlyArray<readonly [number, number]>> = {
  pillar: [],
  end: [[1, 0]],
  straight: [[1, 0], [-1, 0]],
  corner: [[1, 0], [0, 1]],
  tee: [[1, 0], [0, 1], [-1, 0]],
  cross: [[1, 0], [0, 1], [-1, 0], [0, -1]],
};

/**
 * Expected unit vector in the un-foreshortened isometric slice plane
 * `(isoX, isoY / 0.5) = (dx - dy, dx + dy)` for each world cardinal bit.
 */
const CARDINAL_PLANE_UNIT_VECTORS: ReadonlyArray<{ bit: number; vx: number; vy: number }> = [
  { bit: WALL_BIT_NORTH, vx: Math.SQRT1_2, vy: -Math.SQRT1_2 },
  { bit: WALL_BIT_EAST, vx: Math.SQRT1_2, vy: Math.SQRT1_2 },
  { bit: WALL_BIT_SOUTH, vx: -Math.SQRT1_2, vy: Math.SQRT1_2 },
  { bit: WALL_BIT_WEST, vx: -Math.SQRT1_2, vy: -Math.SQRT1_2 },
];

describe('WallConnectivityModel', () => {
  it('computes cardinal neighbor masks for same-owner flush walls and ignores diagonals/enemies', () => {
    const center = makeNode(160, 160, 0);
    const neighbors = [
      center,
      makeNode(176, 160, 0), // East (player)
      makeNode(160, 144, 0), // North (player)
      makeNode(176, 176, 0), // Diagonal SE (ignored)
      makeNode(144, 160, 1), // West enemy wall (ignored)
      makeNode(224, 160, 0), // Distant East (ignored)
    ];

    expect(computeWallNeighborMask(center, neighbors)).toBe(WALL_BIT_NORTH | WALL_BIT_EAST);
    expect(isCardinalWallNeighbor(center, makeNode(176, 160, 0))).toBe(true);
    expect(isCardinalWallNeighbor(center, makeNode(176, 176, 0))).toBe(false);
    expect(isCardinalWallNeighbor(center, makeNode(144, 160, 1))).toBe(false);
  });

  it('maps all 16 neighbor bitmasks so rotated slice arms align exactly with world cardinal neighbors', () => {
    for (let mask = 0; mask < 16; mask++) {
      const topology = resolveWallTopology(mask);
      const planeAngle = isoAngleToSlicePlaneAngle(topology.isoAngle, DEFAULT_ISO_FORESHORTEN_Y);
      const cosA = Math.cos(planeAngle);
      const sinA = Math.sin(planeAngle);

      const rotatedArms = CANONICAL_LOCAL_ARMS[topology.shape].map(([lx, ly]) => [
        lx * cosA - ly * sinA,
        lx * sinA + ly * cosA,
      ]);

      const expectedDirections = CARDINAL_PLANE_UNIT_VECTORS.filter((d) => (mask & d.bit) !== 0);
      expect(rotatedArms).toHaveLength(expectedDirections.length);

      for (const expected of expectedDirections) {
        const matched = rotatedArms.some(
          ([rx, ry]) => Math.hypot(rx - expected.vx, ry - expected.vy) < 1e-5,
        );
        expect(matched, `mask=${mask} shape=${topology.shape} missing bit=${expected.bit}`).toBe(true);
      }
    }
  });

  it('defines 6 static 3D fortification specs with seamless 16x16 seam reach and bounded slices', () => {
    // Half-diagonal spacing between 16x16 isometric wall centers is 8 * sqrt(2) ~= 11.314 px.
    expect(WALL_ARM_REACH_PX).toBeGreaterThan(8 * Math.SQRT2);

    const shapes: WallShape[] = ['pillar', 'end', 'straight', 'corner', 'tee', 'cross'];
    const halfCanvas = WALL_SLICE_SIZE / 2;

    for (const shape of shapes) {
      const spec = getWallStackSpec(shape);
      expect(spec).toBe(WALL_STACK_SPECS[shape]);
      expect(spec.mode).toBe('static');
      expect(spec.sliceWidth).toBe(WALL_SLICE_SIZE);
      expect(spec.sliceHeight).toBe(WALL_SLICE_SIZE);
      expect(computeSliceLayouts(spec).length).toBeGreaterThanOrEqual(8);

      for (const slice of spec.slices) {
        for (const prim of slice.primitives) {
          if (prim.kind === 'rect') {
            expect(prim.x).toBeGreaterThanOrEqual(-halfCanvas);
            expect(prim.x + prim.w).toBeLessThanOrEqual(halfCanvas);
            expect(prim.y).toBeGreaterThanOrEqual(-halfCanvas);
            expect(prim.y + prim.h).toBeLessThanOrEqual(halfCanvas);
          }
        }
      }
    }
  });

  it('guards neighbor connectivity and topology resolution against non-finite or non-positive inputs', () => {
    const valid = makeNode(160, 160, 0);
    const east = makeNode(176, 160, 0);
    const badPos: WallPlacementNode = { x: Number.NaN, y: 160, width: 16, height: 16, owner: 0 };
    const zeroSize: WallPlacementNode = { x: 160, y: 160, width: 0, height: 16, owner: 0 };
    const negSize: WallPlacementNode = { x: 160, y: 160, width: 16, height: -8, owner: 0 };

    expect(computeWallNeighborMask(badPos, [valid, east])).toBe(0);
    expect(computeWallNeighborMask(zeroSize, [valid, east])).toBe(0);
    expect(computeWallNeighborMask(negSize, [valid, east])).toBe(0);
    expect(computeWallNeighborMask(valid, [badPos, east])).toBe(WALL_BIT_EAST);

    expect(isCardinalWallNeighbor(badPos, east)).toBe(false);
    expect(isCardinalWallNeighbor(zeroSize, east)).toBe(false);
    expect(isCardinalWallNeighbor(valid, badPos)).toBe(false);

    expect(resolveWallTopology(Number.NaN).shape).toBe('pillar');
    expect(resolveWallTopology(Number.POSITIVE_INFINITY).shape).toBe('pillar');
  });
});

describe('EntityFactory connected 3D wall lifecycle', () => {
  function createMockWallFactory(options: { qualityLevel?: 'high' | 'low' } = {}) {
    const buildings: Array<Record<string, unknown>> = [];
    const createdTextures = new Map<string, { frames: Set<string> }>();

    const makeMockCtx = () => ({
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      beginPath: vi.fn(),
      ellipse: vi.fn(),
      arc: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
    });

    const makeMockObj = (extra: Record<string, unknown> = {}) => {
      const data = new Map<string, unknown>();
      const obj: Record<string, unknown> = {
        active: true,
        visible: true,
        list: [] as unknown[],
        setData: (k: string, v: unknown) => {
          data.set(k, v);
          return obj;
        },
        getData: (k: string) => data.get(k),
        setOrigin: vi.fn().mockReturnThis(),
        setScale: vi.fn().mockReturnThis(),
        setPosition: vi.fn().mockReturnThis(),
        setDepth: vi.fn().mockReturnThis(),
        setVisible: vi.fn(function (this: Record<string, unknown>, v: boolean) {
          this.visible = v;
          return this;
        }),
        setAlpha: vi.fn().mockReturnThis(),
        setTint: vi.fn().mockReturnThis(),
        setName: vi.fn().mockReturnThis(),
        getByName: vi.fn(() => null),
        setInteractive: vi.fn().mockReturnThis(),
        add: vi.fn(function (this: Record<string, unknown>, child: unknown) {
          const list = this.list as unknown[];
          if (Array.isArray(child)) list.push(...child);
          else list.push(child);
          return this;
        }),
        addAt: vi.fn().mockReturnThis(),
        destroy: vi.fn(function (this: Record<string, unknown>) {
          this.active = false;
          const idx = buildings.indexOf(this);
          if (idx >= 0) buildings.splice(idx, 1);
        }),
        ...extra,
      };
      return obj;
    };

    const scene = {
      textures: {
        exists: (key: string) => key === BUILDING_SPRITE_VISUALS[BuildingType.WALL].key || createdTextures.has(key),
        get: (key: string) => {
          const tex = createdTextures.get(key);
          return tex ? { has: (f: string) => tex.frames.has(f) } : undefined;
        },
        createCanvas: (key: string) => {
          const frames = new Set<string>();
          createdTextures.set(key, { frames });
          return {
            getContext: () => makeMockCtx(),
            add: (name: string) => {
              frames.add(name);
            },
            setFilter: vi.fn(),
            refresh: vi.fn(),
          };
        },
      },
      physics: { add: { existing: vi.fn() } },
      add: {
        rectangle: (x: number, y: number) => makeMockObj({ x, y }),
        container: (x = 0, y = 0) => makeMockObj({ x, y }),
        image: (x = 0, y = 0) => makeMockObj({ x, y, rotation: 0 }),
        graphics: () => makeMockObj(),
        ellipse: () => makeMockObj(),
        text: () => makeMockObj(),
        existing: vi.fn(),
      },
      worldLayer: { add: vi.fn() },
      uiCamera: { ignore: vi.fn() },
      events: { once: vi.fn() },
      getFactionColor: (owner: number) => (owner === 0 ? 0x2563eb : 0xdc2626),
      graphicsQuality: options.qualityLevel
        ? { getStatus: () => ({ level: options.qualityLevel }) }
        : undefined,
    };

    const context = {
      scene,
      events: { on: vi.fn(), off: vi.fn() },
      state: {
        getSnapshot: () => ({
          faction: 'romans',
          enemyFaction: 'carthaginians',
          currentAge: 'Village',
          maxPopulation: 10,
          happiness: 75,
        }),
        setMaxPopulation: vi.fn(),
        setHappiness: vi.fn(),
      },
      entities: {
        getBuildings: () => ({
          add: (b: Record<string, unknown>) => buildings.push(b),
          getChildren: () => buildings,
        }),
        getWorldVisuals: () => ({ add: vi.fn() }),
        getUiGroup: () => ({ add: vi.fn() }),
      },
      systems: {
        getResearchManager: () => undefined,
        getTerrainSystem: () => ({ getHeightAt: () => 0, getRoadTierAt: () => 0 }),
        getPathfinder: () => ({ markGrid: vi.fn() }),
        getFeedbackSystem: () => ({
          notifyBuildingDestroyed: vi.fn(),
          notifyBuildingDamaged: vi.fn(),
          showFloatingText: vi.fn(),
          showDamageAlert: vi.fn(),
          showDamageNumber: vi.fn(),
          showHitSpark: vi.fn(),
          notifyUnderAttack: vi.fn(),
        }),
        getProceduralSound: () => ({ playDemolition: vi.fn() }),
        getBuildingManager: () => ({
          emitExplosionParticles: vi.fn(),
          releaseAssignedWorker: vi.fn(),
          refundQueuedTraining: vi.fn(),
          releaseGarrisonedUnits: vi.fn(),
          markTerritoryDirty: vi.fn(),
        }),
        getEconomySystem: () => ({ updateStats: vi.fn() }),
        getInputManager: () => ({ selectedBuilding: null, deselectBuilding: vi.fn() }),
        getEnemyAI: () => ({ sendTauntOnBuildingDestroyed: vi.fn() }),
      },
    };

    return {
      factory: new EntityFactory(context as never),
      buildings,
      createdTextures,
    };
  }

  it('connects adjacent walls into ends/corners/straights on spawn, tints on damage, and reverts neighbors on breach', () => {
    const { factory } = createMockWallFactory();
    const w = BUILDINGS[BuildingType.WALL].width;

    const wallA = factory.spawnBuilding(BuildingType.WALL, 160, 160, 0) as unknown as {
      getData: (k: string) => unknown;
      visual: { getData: (k: string) => unknown };
      takeDamage: (dmg: number) => void;
    };
    expect(wallA.getData('wallShape')).toBe('pillar');
    const stackA = wallA.visual.getData('wallStack') as {
      getSpecId: () => string;
      setTintOverride: (c: number | null) => void;
    };
    expect(stackA.getSpecId()).toBe('wall_pillar');

    // Place wallB to the East -> wallA and wallB both become connected ends
    const wallB = factory.spawnBuilding(BuildingType.WALL, 160 + w, 160, 0) as unknown as typeof wallA;
    expect(wallA.getData('wallShape')).toBe('end');
    expect(wallB.getData('wallShape')).toBe('end');
    expect(stackA.getSpecId()).toBe('wall_end');

    // Place wallC to the South of wallA -> wallA upgrades to an L-corner (E + S)
    const wallC = factory.spawnBuilding(BuildingType.WALL, 160, 160 + w, 0) as unknown as typeof wallA;
    expect(wallA.getData('wallShape')).toBe('corner');
    expect(wallA.getData('wallMask')).toBe(WALL_BIT_EAST | WALL_BIT_SOUTH);
    expect(stackA.getSpecId()).toBe('wall_corner');
    expect(wallC.getData('wallShape')).toBe('end');

    // Siege damage darkens the 3D wall stack and clears when restored
    const tintSpy = vi.spyOn(stackA, 'setTintOverride');
    factory.syncBuildingDamageVisual(wallA as never);
    wallA.takeDamage(300); // drops below 50% -> light/heavy damage tint
    expect(tintSpy).toHaveBeenCalled();

    // Breaching wallA reverts wallB and wallC back to standalone pillars
    wallA.takeDamage(500);
    expect(wallB.getData('wallShape')).toBe('pillar');
    expect(wallC.getData('wallShape')).toBe('pillar');
  });

  it('skips 3D wall sprite stacks on low graphics quality while preserving topology tracking', () => {
    const { factory, createdTextures } = createMockWallFactory({ qualityLevel: 'low' });
    const w = BUILDINGS[BuildingType.WALL].width;

    const wallA = factory.spawnBuilding(BuildingType.WALL, 160, 160, 0) as unknown as {
      getData: (k: string) => unknown;
      visual: { getData: (k: string) => unknown };
    };
    const wallB = factory.spawnBuilding(BuildingType.WALL, 160 + w, 160, 0) as unknown as typeof wallA;

    expect(wallA.visual.getData('wallStack')).toBeUndefined();
    expect(wallB.visual.getData('wallStack')).toBeUndefined();
    expect(wallA.visual.getData('buildingSprite')).toBeDefined();
    expect(wallB.visual.getData('buildingSprite')).toBeDefined();
    expect(createdTextures.size).toBe(0);
    expect(wallA.getData('wallShape')).toBe('end');
    expect(wallB.getData('wallShape')).toBe('end');
  });
});
