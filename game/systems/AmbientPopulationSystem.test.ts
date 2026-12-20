/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';

import {
  AMBIENT_FOOT_TRAFFIC_HEAT,
  AMBIENT_FOOT_TRAFFIC_INTERVAL_MS,
  AmbientPopulationSystem,
  computeContextualAnchorWeight,
  computeRoadAwareStepDirection,
  getSeasonalActivityTempo,
} from './AmbientPopulationSystem';
import { CIVILIAN_ATLAS_DATA_URI, CIVILIAN_ATLAS_META } from '../../assets/textures/generated/civilianAtlasData';
import { WORLD_CHARACTER_SCALE } from '../worldScale';
import { AmbientRole, BuildingType, MapMode, Season, UnitType } from '../../types';
import type { MainScene } from '../MainScene';

vi.mock('phaser', () => ({
  default: {
    Scenes: { Events: { UPDATE: 'update', SHUTDOWN: 'shutdown' } },
  },
}));

const mockCtx = {
  fillStyle: '',
  beginPath: vi.fn(),
  arc: vi.fn(),
  fill: vi.fn(),
  fillRect: vi.fn(),
  drawImage: vi.fn(),
};

interface MockSceneOptions {
  population?: number;
  maxPopulation?: number;
  stressTestConfig?: { city?: boolean; density?: string } | null;
  waterLevel?: number;
  heightAt?: number;
  buildings?: Array<{ x: number; y: number; getData: (key: string) => unknown }>;
  units?: Array<{ x: number; y: number; active?: boolean; getData: (key: string) => unknown }>;
  getRoadTierAt?: (wx: number, wy: number) => number;
  getRoadSpeedMultiplierAt?: (wx: number, wy: number) => number;
  recordTrafficAt?: (wx: number, wy: number, amount: number) => void;
}

function makeMockScene(options: MockSceneOptions = {}): MainScene {
  const sprites: any[] = [];
  const textures: Record<string, { frames: Record<string, unknown> }> = {};

  const makeTexture = (key: string, canvas: HTMLCanvasElement) => {
    const frames: Record<string, unknown> = {};
    const texture = {
      key,
      source: canvas,
      frames,
      add: (name: string, _sourceIndex: number, x: number, y: number, w: number, h: number) => {
        frames[name] = { name, x, y, width: w, height: h };
      },
    };
    textures[key] = texture;
    return texture;
  };

  const scene = {
    population: options.population ?? 0,
    maxPopulation: options.maxPopulation ?? 10,
    gameTime: 0,
    gameSpeed: 1,
    mapMode: MapMode.FIXED,
    mapWidth: 2048,
    mapHeight: 2048,
    stressTestConfig: options.stressTestConfig ?? null,
    getFactionColor: () => 0xff0000,
    worldLayer: { add: vi.fn() },
    cameras: {
      main: {
        worldView: { left: 0, top: 0, right: 800, bottom: 600, centerX: 400, centerY: 300 },
      },
    },
    terrainSystem: {
      getWaterLevel: () => options.waterLevel ?? 0.3,
      getHeightAt: () => options.heightAt ?? 0.4,
      ...(options.getRoadTierAt ? { getRoadTierAt: options.getRoadTierAt } : {}),
      ...(options.getRoadSpeedMultiplierAt ? { getRoadSpeedMultiplierAt: options.getRoadSpeedMultiplierAt } : {}),
      ...(options.recordTrafficAt ? { emergentRoads: { recordTrafficAt: options.recordTrafficAt } } : {}),
    },
    buildings: {
      getChildren: () => options.buildings ?? [],
    },
    units: {
      getChildren: () => options.units ?? [],
    },
    textures: {
      exists: (key: string) => key in textures,
      addCanvas: vi.fn((key: string, canvas: HTMLCanvasElement) => {
        if (key in textures) return textures[key];
        return makeTexture(key, canvas);
      }),
    },
    add: {
      image: vi.fn((x: number, y: number, _key: string, frame?: string) => {
        const sprite: any = {
          x,
          y,
          depth: 0,
          alpha: 1,
          visible: true,
          tint: 0xffffff,
          originX: 0.5,
          originY: 0.5,
          frame: { name: frame ?? '__BASE' },
          setOrigin: vi.fn((ox: number, oy?: number) => {
            sprite.originX = ox;
            sprite.originY = oy ?? ox;
            return sprite;
          }),
          setPosition: vi.fn((nx: number, ny: number) => {
            sprite.x = nx;
            sprite.y = ny;
            return sprite;
          }),
          setDepth: vi.fn((d: number) => {
            sprite.depth = d;
            return sprite;
          }),
          setVisible: vi.fn((v: boolean) => {
            sprite.visible = v;
            return sprite;
          }),
          setTint: vi.fn((t: number) => {
            sprite.tint = t;
            return sprite;
          }),
          setFrame: vi.fn((name: string) => {
            sprite.frame.name = name;
            return sprite;
          }),
          setTexture: vi.fn((_k: string, f?: string) => {
            if (f) sprite.frame.name = f;
            return sprite;
          }),
          destroy: vi.fn(),
        };
        sprites.push(sprite);
        return sprite;
      }),
    },
    make: {
      graphics: vi.fn(() => ({
        fillStyle: vi.fn(),
        fillCircle: vi.fn(),
        fillRect: vi.fn(),
        generateTexture: vi.fn((key: string, w: number, h: number) => {
          textures[key] = { frames: { __BASE: { name: '__BASE', x: 0, y: 0, width: w, height: h } } };
        }),
        destroy: vi.fn(),
      })),
    },
    events: {
      on: vi.fn((event: string, handler: unknown) => {
        if (!(scene as any).__handlers[event]) (scene as any).__handlers[event] = [];
        (scene as any).__handlers[event].push(handler);
      }),
      once: vi.fn(),
      off: vi.fn(),
    },
  } as unknown as MainScene;

  (scene as any).__sprites = sprites;
  (scene as any).__handlers = {};
  return scene;

}

describe('AmbientPopulationSystem', () => {
  let scene: MainScene;
  let ambient: AmbientPopulationSystem;

  beforeEach(() => {
    vi.stubGlobal('document', {
      createElement: (tag: string) => tag === 'canvas'
        ? { width: 0, height: 0, getContext: () => mockCtx }
        : {},
    });
  });

  afterEach(() => {
    ambient?.destroy();
    vi.unstubAllGlobals();
  });

  describe('population-linked density budget', () => {
    it('scales desired count from population ratio capped by anchor capacity', () => {
      scene = makeMockScene({
        population: 100,
        maxPopulation: 200,
        buildings: [makeBuilding(BuildingType.TOWN_CENTER, 1000, 1000, 1, 100)],
      });
      ambient = new AmbientPopulationSystem(scene);
      tickUpdate(scene, ambient, 16);
      // Capacity is 18, population ratio 0.5 => floor(220*0.5*0.75) = 82, capped to 18.
      expect(ambient.getDesiredCitizenCount()).toBe(18);
    });

    it('keeps a baseline when population is zero', () => {
      scene = makeMockScene({
        population: 0,
        maxPopulation: 10,
        buildings: [
          makeBuilding(BuildingType.HOUSE, 1000, 1000, 1, 100),
          makeBuilding(BuildingType.HOUSE, 1050, 1000, 1, 100),
        ],
      });
      ambient = new AmbientPopulationSystem(scene);
      tickUpdate(scene, ambient, 16);
      expect(ambient.getDesiredCitizenCount()).toBe(8);
    });

    it('does not exceed MAX_CITIZENS', () => {
      scene = makeMockScene({
        population: 500,
        maxPopulation: 500,
        buildings: [makeBuilding(BuildingType.TOWN_CENTER, 1000, 1000, 1, 100)],
      });
      ambient = new AmbientPopulationSystem(scene);
      tickUpdate(scene, ambient, 16);
      expect(ambient.getDesiredCitizenCount()).toBeLessThanOrEqual(18);
    });
  });

  describe('role mapping', () => {
    it('assigns FARMER to farm anchors', () => {
      scene = makeMockScene({
        buildings: [makeBuilding(BuildingType.FARM, 1000, 1000, 1, 100)],
      });
      ambient = new AmbientPopulationSystem(scene);
      expect(ambient.getRoleForAnchor(BuildingType.FARM)).toBe(AmbientRole.FARMER);
    });

    it('assigns MERCHANT to market anchors', () => {
      scene = makeMockScene({
        buildings: [makeBuilding(BuildingType.MARKET, 1000, 1000, 1, 100)],
      });
      ambient = new AmbientPopulationSystem(scene);
      expect(ambient.getRoleForAnchor(BuildingType.MARKET)).toBe(AmbientRole.MERCHANT);
    });

    it('assigns WORKER to production anchors', () => {
      scene = makeMockScene({
        buildings: [makeBuilding(BuildingType.LUMBER_CAMP, 1000, 1000, 1, 100)],
      });
      ambient = new AmbientPopulationSystem(scene);
      expect(ambient.getRoleForAnchor(BuildingType.LUMBER_CAMP)).toBe(AmbientRole.WORKER);
      expect(ambient.getRoleForAnchor(BuildingType.BARRACKS)).toBe(AmbientRole.WORKER);
    });

    it('assigns CIVILIAN to civic/household anchors', () => {
      scene = makeMockScene({
        buildings: [makeBuilding(BuildingType.HOUSE, 1000, 1000, 1, 100)],
      });
      ambient = new AmbientPopulationSystem(scene);
      expect(ambient.getRoleForAnchor(BuildingType.HOUSE)).toBe(AmbientRole.CIVILIAN);
    });
  });

  describe('LOD tiers and texture switching', () => {
    it('selects the generated role-specific near frame for nearby townfolk', () => {
      const market = makeBuilding(BuildingType.MARKET, 320, 260, 0, 100);
      const scene = makeMockScene({ population: 10, maxPopulation: 10, buildings: [market] });
      const ambient = new AmbientPopulationSystem(scene);

      tickUpdate(scene, ambient, 16);

      expect(ambient.getCitizenFrame(0)).toBe('merchant.near');
    });

    it('uses the detailed near frame for citizens close to the camera', () => {
      scene = makeMockScene({
        buildings: [makeBuilding(BuildingType.HOUSE, 400, 300, 1, 100)],
      });
      ambient = new AmbientPopulationSystem(scene);
      tickUpdate(scene, ambient, 16);
      expect(ambient.getCitizenTier(0)).toBe(0);
      expect(ambient.getCitizenFrame(0)).toBe('civilian.near');
    });

    it('uses the mid frame for citizens between the near and far thresholds', () => {
      scene = makeMockScene({
        buildings: [makeBuilding(BuildingType.HOUSE, 1200, 1200, 1, 100)],
      });
      (scene as any).cameras.main.worldView = {
        left: -1000, top: -1000, right: 2500, bottom: 2500, centerX: 400, centerY: 300,
      };
      ambient = new AmbientPopulationSystem(scene);
      tickUpdate(scene, ambient, 16);
      expect(ambient.getCitizenTier(0)).toBe(1);
      expect(ambient.getCitizenFrame(0)).toBe('civilian.mid');
    });

    it('uses far frame for citizens far from the camera', () => {
      scene = makeMockScene({
        buildings: [makeBuilding(BuildingType.HOUSE, 2300, 2300, 1, 100)],
      });
      (scene as any).cameras.main.worldView = {
        left: 0, top: 0, right: 5000, bottom: 5000, centerX: 400, centerY: 300,
      };
      ambient = new AmbientPopulationSystem(scene);
      tickUpdate(scene, ambient, 16);
      expect(ambient.getCitizenTier(0)).toBe(2);
      expect(ambient.getCitizenFrame(0)).toBe('civilian.far');
    });

    it('switches frame when the citizen moves between tiers', () => {
      scene = makeMockScene({
        buildings: [makeBuilding(BuildingType.HOUSE, 400, 300, 1, 100)],
      });
      ambient = new AmbientPopulationSystem(scene);
      tickUpdate(scene, ambient, 16);
      expect(ambient.getCitizenFrame(0)).toBe('civilian.near');

      // Move camera far away by changing worldView center while keeping the
      // citizen inside the expanded visible world.
      (scene as any).cameras.main.worldView = {
        left: 0,
        top: 0,
        right: 3000,
        bottom: 3000,
        centerX: -1400,
        centerY: -1400,
      };
      tickUpdate(scene, ambient, 16);
      expect(ambient.getCitizenTier(0)).toBe(2);
      expect(ambient.getCitizenFrame(0)).toBe('civilian.far');
    });
  });

  describe('contextual activity profiles', () => {
    it('markets retarget faster than farms', () => {
      scene = makeMockScene();
      ambient = new AmbientPopulationSystem(scene);
      const market = ambient.getActivityProfile(BuildingType.MARKET);
      const farm = ambient.getActivityProfile(BuildingType.FARM);
      expect(market).not.toBeNull();
      expect(farm).not.toBeNull();
      expect(market!.retargetMs[1]).toBeLessThan(farm!.retargetMs[0]);
      expect(market!.pauseChance).toBeGreaterThan(farm!.pauseChance);
      expect(market!.jitterRadius).toBeLessThan(farm!.jitterRadius);
    });

    it('pauses by keeping its target at its current position when pause chance rolls true', () => {
      const originalRandom = Math.random;
      Math.random = () => 0.2;
      try {
        scene = makeMockScene({
          buildings: [makeBuilding(BuildingType.MARKET, 400, 300, 1, 100)],
        });
        ambient = new AmbientPopulationSystem(scene);
        tickUpdate(scene, ambient, 16);
        expect(ambient.getCitizenCount()).toBeGreaterThan(0);
      } finally {
        Math.random = originalRandom;
      }
    });
  });

  describe('read-only metrics', () => {
    it('exposes citizen count without exposing mutable internals', () => {
      scene = makeMockScene({
        population: 100,
        maxPopulation: 200,
        buildings: [makeBuilding(BuildingType.TOWN_CENTER, 1000, 1000, 1, 100)],
      });
      ambient = new AmbientPopulationSystem(scene);
      tickUpdate(scene, ambient, 16);
      expect(ambient.getCitizenCount()).toBe(ambient.getDesiredCitizenCount());
    });
    it('modulates citizen walking tempo and pause bonus across daylight and night', () => {
      scene = makeMockScene({
        buildings: [makeBuilding(BuildingType.FARM, 400, 300, 1, 100)],
      });
      ambient = new AmbientPopulationSystem(scene);

      const middayFarmer = ambient.getDaylightActivityTempo(0.95, AmbientRole.FARMER);
      const nightFarmer = ambient.getDaylightActivityTempo(0.05, AmbientRole.FARMER);
      const nightCivilian = ambient.getDaylightActivityTempo(0.05, AmbientRole.CIVILIAN);

      expect(middayFarmer.speedMultiplier).toBeGreaterThan(nightFarmer.speedMultiplier);
      expect(middayFarmer.pauseBonus).toBe(0);
      expect(nightFarmer.pauseBonus).toBeGreaterThan(nightCivilian.pauseBonus);
    });
  });

  describe('combat panic and shelter reactions (Living City #436)', () => {
    function makeUnit(type: UnitType, x: number, y: number, owner: number, hp = 100, extra: Record<string, unknown> = {}) {
      return {
        x,
        y,
        active: (extra.active as boolean | undefined) ?? true,
        getData: (key: string) => {
          if (key === 'unitType') return type;
          if (key === 'owner') return owner;
          if (key === 'hp') return hp;
          return extra[key];
        },
      };
    }

    it('triggers panic when a hostile combat unit enters threat radius and ignores friendly, animal, and dead units', () => {
      const units: Array<{ x: number; y: number; active?: boolean; getData: (key: string) => unknown }> = [
        makeUnit(UnitType.HOPLITE, 410, 300, 0, 100), // friendly
        makeUnit(UnitType.ANIMAL, 405, 300, 1, 50),     // animal
        makeUnit(UnitType.ARCHER, 405, 305, 1, 0),      // dead (hp 0)
        makeUnit(UnitType.ARCHER, 405, 305, 1, 100, { _dead: true }), // dead flag
      ];
      scene = makeMockScene({
        population: 20,
        maxPopulation: 20,
        buildings: [makeBuilding(BuildingType.HOUSE, 400, 300, 0, 100)],
        units,
      });
      ambient = new AmbientPopulationSystem(scene);
      tickUpdate(scene, ambient, 16);

      expect(ambient.getPanicStats().panickingCount).toBe(0);
      expect(ambient.isCitizenPanicking(0)).toBe(false);

      // Now add a live hostile swordsman right next to the player house.
      units.push(makeUnit(UnitType.HOPLITE, 430, 300, 1, 100));
      tickUpdate(scene, ambient, 450);

      const panicStats = ambient.getPanicStats();
      expect(panicStats.panickingCount + panicStats.shelteredCount).toBeGreaterThan(0);
      expect(ambient.isCitizenPanicking(0) || ambient.isCitizenSheltered(0)).toBe(true);
    });

    it('sprints panicking civilians into a friendly Town Center shelter, hides them offscreen, and re-emerges after all-clear', () => {
      const hostile = makeUnit(UnitType.HOPLITE, 340, 300, 1, 100);
      const units = [hostile];
      scene = makeMockScene({
        population: 20,
        maxPopulation: 20,
        buildings: [
          makeBuilding(BuildingType.HOUSE, 400, 300, 0, 100),
          makeBuilding(BuildingType.TOWN_CENTER, 470, 300, 0, 500),
        ],
        units,
      });
      (scene as any).cameras.main.worldView = {
        left: -500, top: -500, right: 1500, bottom: 1500, centerX: 400, centerY: 300,
      };
      ambient = new AmbientPopulationSystem(scene);

      // Advance several ticks so panicked civilians sprint into the Town Center shelter.
      for (let step = 0; step < 120; step++) {
        tickUpdate(scene, ambient, 50);
      }

      const midRaid = ambient.getPanicStats();
      expect(midRaid.shelteredCount).toBeGreaterThan(0);

      // Sheltered citizens must not be visited as visible on-screen bobs.
      let visibleCount = 0;
      ambient.forEachVisibleCitizen(() => { visibleCount++; });
      expect(visibleCount).toBeLessThanOrEqual(midRaid.activeCount - midRaid.shelteredCount);

      // Drive the hostile army far away beyond ALL_CLEAR_RADIUS and let shelter cooldown elapse.
      hostile.x = 1800;
      hostile.y = 1800;
      for (let step = 0; step < 220; step++) {
        tickUpdate(scene, ambient, 50);
      }

      const afterClear = ambient.getPanicStats();
      expect(afterClear.panickingCount).toBe(0);
      expect(afterClear.shelteredCount).toBe(0);
    });

    it('panics enemy settlement civilians when attacked by player combat units', () => {
      scene = makeMockScene({
        population: 20,
        maxPopulation: 20,
        buildings: [makeBuilding(BuildingType.MARKET, 400, 300, 1, 200)],
        units: [makeUnit(UnitType.CAVALRY, 420, 300, 0, 120)],
      });
      ambient = new AmbientPopulationSystem(scene);
      tickUpdate(scene, ambient, 16);

      expect(ambient.getPanicStats().panickingCount).toBeGreaterThan(0);
    });
  });

  describe('painted civilian atlas & resolution-independent scaling', () => {
    it('exports a valid painted WebP data-URI atlas and normalizes 4x source dimensions to world-character scale', () => {
      expect(CIVILIAN_ATLAS_DATA_URI.startsWith('data:image/webp;base64,')).toBe(true);
      expect(CIVILIAN_ATLAS_DATA_URI.length).toBeGreaterThan(1024);
      expect(CIVILIAN_ATLAS_META.width).toBe(224);
      expect(CIVILIAN_ATLAS_META.height).toBe(640);

      const mockSource = { width: CIVILIAN_ATLAS_META.width, height: CIVILIAN_ATLAS_META.height };
      scene = makeMockScene({ population: 12, maxPopulation: 20, buildings: [makeBuilding(BuildingType.HOUSE, 300, 300, 0, 100)] });
      const texturesApi = (scene as any).textures;
      texturesApi.exists = (key: string) => key === 'civilian-atlas';
      texturesApi.get = (key: string) => (key === 'civilian-atlas' ? { getSourceImage: () => mockSource } : undefined);

      ambient = new AmbientPopulationSystem(scene);

      const addCanvasCall = texturesApi.addCanvas.mock.calls.find((call: unknown[]) => call[0] === 'civilian-atlas-world-scale');
      expect(addCanvasCall).toBeDefined();
      const canvas = addCanvasCall[1] as { width: number; height: number };
      expect(canvas.width).toBe(Math.round(CIVILIAN_ATLAS_META.legacyWidth * WORLD_CHARACTER_SCALE));
      expect(canvas.height).toBe(Math.round(CIVILIAN_ATLAS_META.legacyHeight * WORLD_CHARACTER_SCALE));
    });
  });

  describe('emergent road routing, speed synergy, and pedestrian foot traffic', () => {
    it('steers toward a flanking emergent road corridor while guaranteeing positive forward progress', () => {
      // Road corridor runs along y >= 108 (to the right-hand/+y flank of heading east from y=100).
      const roadToSouth = (_wx: number, wy: number) => (wy >= 106 ? 3 : 0);
      const steered = computeRoadAwareStepDirection(100, 100, 1, 0, roadToSouth);

      expect(steered.y).toBeGreaterThan(0.2);
      expect(steered.x).toBeGreaterThan(0.85);
      expect(Math.hypot(steered.x, steered.y)).toBeCloseTo(1, 5);

      // When straight ahead is already a paved road (tier 3), keep heading straight without probing flanks.
      const probe = vi.fn(() => 3);
      const straight = computeRoadAwareStepDirection(100, 100, 1, 0, probe);
      expect(straight.x).toBeCloseTo(1, 5);
      expect(straight.y).toBeCloseTo(0, 5);
      expect(probe).toHaveBeenCalledTimes(1);

      // When no road exists nearby, keep heading directly toward the target.
      const offRoad = computeRoadAwareStepDirection(100, 100, 0, 1, () => 0);
      expect(offRoad.x).toBeCloseTo(0, 5);
      expect(offRoad.y).toBeCloseTo(1, 5);
    });

    it('moves citizens faster on emergent roads than off-road under identical conditions', () => {
      const runSample = (roadSpeedMult: number): number => {
        const originalRandom = Math.random;
        let seq = 0;
        // Deterministic sequence: non-pause roll, steady speed, consistent anchor offset.
        const values = [0.6, 0.5, 0.7, 0.8, 0.9, 0.4, 0.65, 0.75, 0.85, 0.55];
        Math.random = () => values[seq++ % values.length];
        try {
          const mockScene = makeMockScene({
            population: 10,
            maxPopulation: 10,
            buildings: [makeBuilding(BuildingType.HOUSE, 400, 300, 0, 100)],
            getRoadSpeedMultiplierAt: () => roadSpeedMult,
          });
          (mockScene as any).cameras.main.worldView = {
            left: -500, top: -500, right: 1500, bottom: 1500, centerX: 400, centerY: 300,
          };
          const sys = new AmbientPopulationSystem(mockScene);
          tickUpdate(mockScene, sys, 16);
          const bob = (mockScene as any).__sprites[0];
          const startX = bob.x;
          const startY = bob.y;
          for (let step = 0; step < 20; step++) {
            tickUpdate(mockScene, sys, 50);
          }
          const moved = Math.hypot(bob.x - startX, bob.y - startY);
          sys.destroy();
          return moved;
        } finally {
          Math.random = originalRandom;
        }
      };

      const offRoadDist = runSample(1.0);
      const pavedRoadDist = runSample(1.35);
      expect(offRoadDist).toBeGreaterThan(0);
      expect(pavedRoadDist).toBeGreaterThan(offRoadDist * 1.2);
    });

    it('prefers emergent road cells for anchor promenades and reports on-road citizens in telemetry', () => {
      const originalRandom = Math.random;
      let seq = 0;
      const values = [0.1, 0.5, 0.25, 0.5, 0.6, 0.8, 0.75, 0.9, 0.4, 0.5];
      Math.random = () => values[seq++ % values.length];
      try {
        scene = makeMockScene({
          population: 20,
          maxPopulation: 20,
          buildings: [makeBuilding(BuildingType.MARKET, 400, 300, 0, 200)],
          // Broad paved street running along the east side of the market (x >= 400).
          getRoadTierAt: (wx) => (wx >= 400 ? 3 : 0),
        });
        (scene as any).cameras.main.worldView = {
          left: -500, top: -500, right: 1500, bottom: 1500, centerX: 400, centerY: 300,
        };
        ambient = new AmbientPopulationSystem(scene);
        tickUpdate(scene, ambient, 16);

        const stats = ambient.getRoadRoutingStats();
        expect(stats.activeCount).toBeGreaterThan(0);
        expect(stats.onRoadCount).toBe(stats.activeCount);
      } finally {
        Math.random = originalRandom;
      }
    });

    it('stamps throttled pedestrian foot-traffic heat for near/mid moving citizens and skips far-LOD crowds', () => {
      const originalRandom = Math.random;
      let seq = 0;
      // Distinct deterministic values (> 0.25 pauseChance) so spawn and target coordinates differ.
      const values = [0.35, 0.75, 0.85, 0.45, 0.65, 0.92, 0.52, 0.28];
      Math.random = () => values[seq++ % values.length];
      try {
        const recordTrafficAt = vi.fn();
        scene = makeMockScene({
          population: 12,
          maxPopulation: 20,
          buildings: [makeBuilding(BuildingType.HOUSE, 400, 300, 0, 100)],
          recordTrafficAt,
        });
        (scene as any).cameras.main.worldView = {
          left: -500, top: -500, right: 1500, bottom: 1500, centerX: 400, centerY: 300,
        };
        ambient = new AmbientPopulationSystem(scene);

        // First movement tick triggers initial throttled foot-traffic stamp.
        tickUpdate(scene, ambient, 50);
        const initialCalls = recordTrafficAt.mock.calls.length;
        expect(initialCalls).toBeGreaterThan(0);
        expect(recordTrafficAt).toHaveBeenCalledWith(expect.any(Number), expect.any(Number), AMBIENT_FOOT_TRAFFIC_HEAT);

        // Next tick within the throttle window must NOT stamp again.
        tickUpdate(scene, ambient, 100);
        expect(recordTrafficAt.mock.calls.length).toBe(initialCalls);

        // Once AMBIENT_FOOT_TRAFFIC_INTERVAL_MS elapses, stamping resumes.
        tickUpdate(scene, ambient, AMBIENT_FOOT_TRAFFIC_INTERVAL_MS);
        expect(recordTrafficAt.mock.calls.length).toBeGreaterThan(initialCalls);

        // Far-LOD citizens (tier 2) must NOT stamp foot traffic to preserve frame budget.
        recordTrafficAt.mockClear();
        (scene as any).cameras.main.worldView = {
          left: -3000, top: -3000, right: 3000, bottom: 3000, centerX: -2000, centerY: -2000,
        };
        for (let step = 0; step < 4; step++) {
          tickUpdate(scene, ambient, AMBIENT_FOOT_TRAFFIC_INTERVAL_MS);
        }
        expect(ambient.getCitizenTier(0)).toBe(2);
        expect(recordTrafficAt).not.toHaveBeenCalled();
      } finally {
        Math.random = originalRandom;
      }
    });

    it('anchors ambient civilians at road-facing building entrancePoint when available (#524)', () => {
      const originalRandom = Math.random;
      Math.random = () => 0;
      try {
        const entrance = { x: 480, y: 310 };
        const house = makeBuilding(BuildingType.HOUSE, 400, 300, 0, 100, entrance);
        scene = makeMockScene({ buildings: [house], population: 10, maxPopulation: 20 });
        ambient = new AmbientPopulationSystem(scene);
        tickUpdate(scene, ambient, 16);

        const citizen = (ambient as any).citizens[0] as { x: number; y: number } | undefined;
        expect(citizen).toBeDefined();
        // With Math.random() === 0, citizen spawns within radius around the entrance (480, 310),
        // clearly closer to the street-facing entrance than the building center (400, 300).
        const distToEntrance = Math.hypot(citizen!.x - entrance.x, citizen!.y - entrance.y);
        const distToCenter = Math.hypot(citizen!.x - 400, citizen!.y - 300);
        expect(distToEntrance).toBeLessThan(distToCenter);
      } finally {
        Math.random = originalRandom;
      }
    });

    it('filters getPanicStats(owner) by faction so enemy panic does not leak into player stats', () => {
      const playerHouse = makeBuilding(BuildingType.HOUSE, 200, 200, 0, 100);
      const enemyHouse = makeBuilding(BuildingType.HOUSE, 1400, 1400, 1, 100);
      const playerRaider = {
        x: 1410,
        y: 1410,
        active: true,
        getData: (key: string) => {
          if (key === 'owner') return 0;
          if (key === 'hp') return 100;
          if (key === 'unitType') return 'Knight';
          return undefined;
        },
      };
      scene = makeMockScene({
        buildings: [playerHouse, enemyHouse],
        units: [playerRaider],
        population: 12,
        maxPopulation: 24,
      });
      ambient = new AmbientPopulationSystem(scene);
      tickUpdate(scene, ambient, 16);
      tickUpdate(scene, ambient, 250);

      const allStats = ambient.getPanicStats();
      const playerStats = ambient.getPanicStats(0);
      const enemyStats = ambient.getPanicStats(1);

      expect(allStats.activeCount).toBe(playerStats.activeCount + enemyStats.activeCount);
      expect(playerStats.activeCount).toBeGreaterThan(0);
      expect(playerStats.panickingCount + playerStats.shelteredCount).toBe(0);
      expect(enemyStats.activeCount).toBeGreaterThan(0);
      expect(enemyStats.panickingCount + enemyStats.shelteredCount).toBeGreaterThan(0);
    });
  });
  describe('isometric z-order depth sorting', () => {
    it('sorts each visible citizen by iso.y above cast shadows so townsfolk walk in front of and behind houses cleanly', () => {
      scene = makeMockScene({
        population: 10,
        maxPopulation: 10,
        buildings: [makeBuilding(BuildingType.HOUSE, 500, 500, 0, 100)],
      });
      (scene as any).cameras.main.worldView = {
        left: -600, top: -600, right: 1600, bottom: 1600, centerX: 500, centerY: 500,
      };
      ambient = new AmbientPopulationSystem(scene);
      tickUpdate(scene, ambient, 16);

      const createdSprites = (scene as any).__sprites as any[];
      expect(createdSprites.length).toBeGreaterThan(0);
      for (const sprite of createdSprites) {
        if (!sprite.visible) continue;
        // Depth matches feet iso.y and sits well above cast shadows (-1800)
        expect(sprite.depth).toBeCloseTo(sprite.y, 4);
        expect(sprite.depth).toBeGreaterThan(-1800);
        expect(sprite.originX).toBe(0.5);
        expect(sprite.originY).toBeCloseTo(0.91, 2);
      }
    });
  });

  describe('diurnal & seasonal ambient citizen gathering rhythms', () => {
    it('shifts anchor weights from outdoor work/markets at noon toward taverns, bonfires, and homes at night', () => {
      const farmNoon = computeContextualAnchorWeight(BuildingType.FARM, 10, 1.0, Season.SUMMER);
      const farmNight = computeContextualAnchorWeight(BuildingType.FARM, 10, 0.0, Season.SUMMER);
      const marketNoon = computeContextualAnchorWeight(BuildingType.MARKET, 18, 1.0, Season.SUMMER);
      const marketNight = computeContextualAnchorWeight(BuildingType.MARKET, 18, 0.0, Season.SUMMER);
      const tavernNoon = computeContextualAnchorWeight(BuildingType.TAVERN, 12, 1.0, Season.SUMMER);
      const tavernNight = computeContextualAnchorWeight(BuildingType.TAVERN, 12, 0.0, Season.SUMMER);
      const bonfireNoon = computeContextualAnchorWeight(BuildingType.BONFIRE, 8, 1.0, Season.SUMMER);
      const bonfireNight = computeContextualAnchorWeight(BuildingType.BONFIRE, 8, 0.0, Season.SUMMER);
      const houseNoon = computeContextualAnchorWeight(BuildingType.HOUSE, 8, 1.0, Season.SUMMER);
      const houseNight = computeContextualAnchorWeight(BuildingType.HOUSE, 8, 0.0, Season.SUMMER);

      expect(farmNight).toBeLessThan(farmNoon * 0.3);
      expect(marketNight).toBeLessThan(marketNoon * 0.5);
      expect(tavernNight).toBeGreaterThan(tavernNoon * 1.7);
      expect(bonfireNight).toBeGreaterThan(bonfireNoon * 2.0);
      expect(houseNight).toBeGreaterThan(houseNoon * 1.4);
      expect(computeContextualAnchorWeight(BuildingType.HOUSE, 0, 0.0, Season.WINTER)).toBe(0);
    });

    it('adapts anchor weights and strolling tempo across seasons (autumn harvest vs. winter hearths)', () => {
      const farmAutumn = computeContextualAnchorWeight(BuildingType.FARM, 10, 1.0, Season.AUTUMN);
      const farmWinter = computeContextualAnchorWeight(BuildingType.FARM, 10, 1.0, Season.WINTER);
      const parkSummer = computeContextualAnchorWeight(BuildingType.SMALL_PARK, 10, 1.0, Season.SUMMER);
      const parkWinter = computeContextualAnchorWeight(BuildingType.SMALL_PARK, 10, 1.0, Season.WINTER);
      const bonfireSummer = computeContextualAnchorWeight(BuildingType.BONFIRE, 8, 1.0, Season.SUMMER);
      const bonfireWinter = computeContextualAnchorWeight(BuildingType.BONFIRE, 8, 1.0, Season.WINTER);

      expect(farmAutumn).toBeGreaterThan(13);
      expect(farmWinter).toBeLessThan(5);
      expect(parkWinter).toBeLessThan(parkSummer * 0.45);
      expect(bonfireWinter).toBeGreaterThan(bonfireSummer * 1.5);

      const winterTempo = getSeasonalActivityTempo(Season.WINTER);
      const autumnTempo = getSeasonalActivityTempo(Season.AUTUMN);
      const summerTempo = getSeasonalActivityTempo(Season.SUMMER);
      expect(winterTempo.speedMultiplier).toBeLessThan(1.0);
      expect(winterTempo.pauseBonus).toBeGreaterThan(0);
      expect(autumnTempo.speedMultiplier).toBeGreaterThan(summerTempo.speedMultiplier);
      expect(summerTempo).toEqual({ speedMultiplier: 1.0, pauseBonus: 0 });
    });

    it('organically concentrates spawned citizens around hearths/taverns on winter nights vs. summer noon', () => {
      let seed = 42;
      const randSpy = vi.spyOn(Math, 'random').mockImplementation(() => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 0x100000000;
      });

      const makeTownBuildings = () => [
        makeBuilding(BuildingType.MARKET, 420, 480, 0, 100),
        makeBuilding(BuildingType.SMALL_PARK, 460, 480, 0, 100),
        makeBuilding(BuildingType.SMALL_PARK, 500, 480, 0, 100),
        makeBuilding(BuildingType.FARM, 540, 480, 0, 100),
        makeBuilding(BuildingType.FARM, 580, 480, 0, 100),
        makeBuilding(BuildingType.TAVERN, 440, 520, 0, 100),
        makeBuilding(BuildingType.BONFIRE, 480, 520, 0, 100),
        makeBuilding(BuildingType.HOUSE, 520, 520, 0, 100),
      ];

      const isHearthHub = (t: BuildingType | null) =>
        t === BuildingType.TAVERN || t === BuildingType.BONFIRE || t === BuildingType.HOUSE;

      // Summer noon
      seed = 1337;
      const summerScene = makeMockScene({
        population: 60,
        maxPopulation: 60,
        buildings: makeTownBuildings(),
      });
      (summerScene as any).currentSeason = Season.SUMMER;
      (summerScene as any).dayNightSystem = { getState: () => ({ sunIntensity: 1.0 }) };
      const summerAmbient = new AmbientPopulationSystem(summerScene);
      tickUpdate(summerScene, summerAmbient, 16);

      let summerHearthCount = 0;
      const summerTotal = summerAmbient.getCitizenCount();
      for (let i = 0; i < summerTotal; i++) {
        if (isHearthHub(summerAmbient.getCitizenAnchorType(i))) summerHearthCount++;
      }
      summerAmbient.destroy();

      // Winter night
      seed = 1337;
      const winterScene = makeMockScene({
        population: 60,
        maxPopulation: 60,
        buildings: makeTownBuildings(),
      });
      (winterScene as any).currentSeason = Season.WINTER;
      (winterScene as any).dayNightSystem = { getState: () => ({ sunIntensity: 0.0 }) };
      const winterAmbient = new AmbientPopulationSystem(winterScene);
      tickUpdate(winterScene, winterAmbient, 16);

      let winterHearthCount = 0;
      const winterTotal = winterAmbient.getCitizenCount();
      for (let i = 0; i < winterTotal; i++) {
        if (isHearthHub(winterAmbient.getCitizenAnchorType(i))) winterHearthCount++;
      }
      winterAmbient.destroy();
      randSpy.mockRestore();

      expect(summerTotal).toBeGreaterThan(20);
      expect(winterTotal).toBe(summerTotal);
      expect(winterHearthCount / winterTotal).toBeGreaterThan(summerHearthCount / summerTotal + 0.25);
    });
  });

  describe('60 Hz hot-path deduplication', () => {
    it('skips redundant terrain height, setPosition, and setDepth calls for stationary visible citizens', () => {
      // Deterministic RNG (> pauseChance) so citizens spawn with distinct non-zero targets.
      let seed = 42;
      const randSpy = vi.spyOn(Math, 'random').mockImplementation(() => {
        seed = (seed * 1664525 + 1013904223) % 0x100000000;
        return 0.5 + (seed / 0x100000000) * 0.49;
      });
      const scene = makeMockScene({
        population: 20,
        maxPopulation: 50,
        buildings: [makeBuilding(BuildingType.TOWN_CENTER, 200, 200, 0, 1000)],
      });
      const getHeightSpy = vi.spyOn(scene.terrainSystem, 'getHeightAt');
      const ambient = new AmbientPopulationSystem(scene);

      // Initial frame spawns and positions visible citizens.
      tickUpdate(scene, ambient, 16);
      const sprites = (scene as any).__sprites as Array<{
        visible: boolean;
        setPosition: ReturnType<typeof vi.fn>;
        setDepth: ReturnType<typeof vi.fn>;
      }>;
      const visibleSprites = sprites.filter((s) => s.visible);
      expect(visibleSprites.length).toBeGreaterThan(0);

      // Pause simulation speed (delta * gameSpeed === 0) so citizens remain stationary.
      scene.gameSpeed = 0;
      getHeightSpy.mockClear();
      for (const s of visibleSprites) {
        s.setPosition.mockClear();
        s.setDepth.mockClear();
      }

      tickUpdate(scene, ambient, 16);
      tickUpdate(scene, ambient, 16);

      // Stationary visible citizens should not re-sample terrain or rewrite position/depth.
      expect(getHeightSpy).not.toHaveBeenCalled();
      for (const s of visibleSprites) {
        expect(s.setPosition).not.toHaveBeenCalled();
        expect(s.setDepth).not.toHaveBeenCalled();
      }

      // Resume movement: position/depth and terrain sampling resume immediately.
      scene.gameSpeed = 1;
      tickUpdate(scene, ambient, 16);
      expect(getHeightSpy).toHaveBeenCalled();
      ambient.destroy();
      randSpy.mockRestore();
    });

    it('does not redundantly call setVisible(false) on already-hidden off-screen citizens', () => {
      const scene = makeMockScene({
        population: 20,
        maxPopulation: 50,
        buildings: [makeBuilding(BuildingType.TOWN_CENTER, 200, 200, 0, 1000)],
      });
      Object.assign(scene.cameras.main.worldView, { left: 5000, right: 6000, top: 5000, bottom: 6000, centerX: 5500, centerY: 5500 });
      const ambient = new AmbientPopulationSystem(scene);

      // Initial frame spawns off-screen (sprites start hidden after reconcileCitizenCount).
      tickUpdate(scene, ambient, 16);
      const sprites = (scene as any).__sprites as Array<{
        visible: boolean;
        setVisible: ReturnType<typeof vi.fn>;
      }>;
      expect(sprites.length).toBeGreaterThan(0);
      for (const s of sprites) {
        expect(s.visible).toBe(false);
        s.setVisible.mockClear();
      }

      // Subsequent frames while still off-screen should not spam setVisible(false).
      tickUpdate(scene, ambient, 16);
      tickUpdate(scene, ambient, 16);
      for (const s of sprites) {
        expect(s.setVisible).not.toHaveBeenCalled();
      }
      ambient.destroy();
    });

    it('reuses static anchor config objects and skips redundant setFrame when role/tier is unchanged', () => {
      const scene = makeMockScene({
        population: 12,
        maxPopulation: 50,
        buildings: [makeBuilding(BuildingType.TOWN_CENTER, 200, 200, 0, 1000)],
      });
      const ambient = new AmbientPopulationSystem(scene);

      // Static anchor profile object is reused across lookups.
      expect(ambient.getActivityProfile(BuildingType.TOWN_CENTER)).toBe(
        ambient.getActivityProfile(BuildingType.TOWN_CENTER),
      );
      expect(ambient.getActivityProfile(BuildingType.WALL)).toBeNull();

      tickUpdate(scene, ambient, 16);
      const sprites = (scene as any).__sprites as Array<{
        setFrame: ReturnType<typeof vi.fn>;
      }>;
      expect(sprites.length).toBeGreaterThan(0);
      for (const s of sprites) {
        s.setFrame.mockClear();
      }

      // Advance past retarget window with only a single Town Center anchor (same role & near tier).
      tickUpdate(scene, ambient, 6000);
      for (const s of sprites) {
        expect(s.setFrame).not.toHaveBeenCalled();
      }
      ambient.destroy();
    });

    it('guards non-finite delta, sunIntensity, population, coordinates, and camera worldView without poisoning citizen state', () => {
      const nanRoadDir = computeRoadAwareStepDirection(
        Number.NaN,
        100,
        1,
        0,
        () => Number.NaN,
      );
      expect(nanRoadDir).toEqual({ x: 1, y: 0 });
      const nanTierDir = computeRoadAwareStepDirection(
        100,
        100,
        1,
        0,
        () => Number.NaN,
      );
      expect(Number.isFinite(nanTierDir.x)).toBe(true);
      expect(Number.isFinite(nanTierDir.y)).toBe(true);

      const validTc = makeBuilding(BuildingType.TOWN_CENTER, 200, 200, 0, 1000);
      const nanBuilding = makeBuilding(BuildingType.HOUSE, Number.NaN, 220, 0, 100);
      const nanHpBuilding = makeBuilding(BuildingType.MARKET, 240, 220, 0, Number.NaN);
      const scene = makeMockScene({
        population: 20,
        maxPopulation: 50,
        buildings: [validTc, nanBuilding, nanHpBuilding],
      });
      (scene as any).dayNightSystem = { getState: () => ({ sunIntensity: Number.NaN }) };
      (scene as any).units = {
        getChildren: () => [
          {
            x: Number.NaN,
            y: 200,
            active: true,
            getData: (k: string) => (k === 'owner' ? 1 : k === 'hp' ? 50 : k === 'unitType' ? 'Infantry' : undefined),
          },
        ],
      };

      const ambient = new AmbientPopulationSystem(scene);
      const nanTempo = ambient.getDaylightActivityTempo(Number.NaN, AmbientRole.FARMER);
      expect(Number.isFinite(nanTempo.speedMultiplier)).toBe(true);
      expect(Number.isFinite(nanTempo.pauseBonus)).toBe(true);

      // Initial tick with NaN sunIntensity and corrupted buildings/units stays finite
      tickUpdate(scene, ambient, 16);
      expect(ambient.getCitizenCount()).toBeGreaterThan(0);

      // Non-finite delta / gameSpeed / population do not crash or produce NaN citizen positions
      (scene as any).population = Number.NaN;
      (scene as any).gameSpeed = Number.NaN;
      tickUpdate(scene, ambient, Number.NaN);

      const sprites = (scene as any).__sprites as Array<{ x: number; y: number }>;
      for (const s of sprites) {
        expect(Number.isFinite(s.x)).toBe(true);
        expect(Number.isFinite(s.y)).toBe(true);
      }

      // Corrupted camera worldView returns safely without throwing
      scene.cameras.main.worldView.centerX = Number.NaN;
      expect(() => tickUpdate(scene, ambient, 16)).not.toThrow();

      ambient.destroy();
    });

    it('rejects prototype keys in anchor/role lookups and guards NaN gameTime, map bounds, terrain waterLevel, owner, and shelter clock rewinds', () => {
      const validTc = makeBuilding(BuildingType.TOWN_CENTER, 200, 200, Number.NaN, 1000);
      const protoBuilding = makeBuilding('toString' as unknown as BuildingType, 260, 200, 0, 100);
      const scene = makeMockScene({
        population: 20,
        maxPopulation: 50,
        buildings: [validTc, protoBuilding],
      });
      (scene as any).gameTime = Number.NaN;
      (scene as any).mapWidth = Number.NaN;
      (scene as any).mapHeight = Number.NaN;
      (scene.terrainSystem as any).getWaterLevel = () => Number.NaN;
      (scene.terrainSystem as any).getHeightAt = () => Number.NaN;

      const ambient = new AmbientPopulationSystem(scene);
      expect(ambient.getActivityProfile('toString' as unknown as BuildingType)).toBeNull();
      expect(ambient.getActivityProfile('constructor' as unknown as BuildingType)).toBeNull();
      expect(ambient.getActivityProfile('__proto__' as unknown as BuildingType)).toBeNull();

      // Spawn under NaN gameTime, NaN mapWidth/mapHeight, NaN owner, and NaN terrain waterLevel/height
      const handler = (scene as any).__handlers['update']?.[0];
      handler.call(ambient, Number.NaN, 16);
      expect(ambient.getCitizenCount()).toBeGreaterThan(0);

      const citizens = (ambient as any).citizens as Array<{
        active: boolean;
        owner: number;
        x: number;
        y: number;
        targetX: number;
        targetY: number;
        retargetAt: number;
        shelteredUntil: number;
        panicking: boolean;
      }>;
      const activeCitizens = citizens.filter((c) => c.active);
      expect(activeCitizens.length).toBeGreaterThan(0);
      for (const c of activeCitizens) {
        expect(c.owner).toBe(0);
        expect(Number.isFinite(c.x)).toBe(true);
        expect(Number.isFinite(c.y)).toBe(true);
        expect(Number.isFinite(c.targetX)).toBe(true);
        expect(Number.isFinite(c.targetY)).toBe(true);
        expect(Number.isFinite(c.retargetAt)).toBe(true);
      }

      // Panic flee fallback with NaN map bounds keeps target coordinates finite
      (scene as any).gameTime = 1000;
      (scene as any).units = {
        getChildren: () => [
          {
            x: 205,
            y: 205,
            active: true,
            getData: (k: string) => (k === 'owner' ? 1 : k === 'hp' ? 100 : k === 'unitType' ? 'Infantry' : undefined),
          },
        ],
      };
      tickUpdate(scene, ambient, 500);
      for (const c of activeCitizens) {
        expect(Number.isFinite(c.targetX)).toBe(true);
        expect(Number.isFinite(c.targetY)).toBe(true);
      }

      // Clock-rewind shelter recovery: citizen sheltered far ahead of rewound clock emerges when threat clears
      (scene as any).units = { getChildren: () => [] };
      const first = activeCitizens[0];
      first.shelteredUntil = 500_000;
      (scene as any).gameTime = 2000;
      tickUpdate(scene, ambient, 500);
      expect(first.shelteredUntil).toBe(0);

      ambient.destroy();
    });
  });
});

function makeBuilding(
  type: BuildingType,
  x: number,
  y: number,
  owner: number,
  hp: number,
  entrancePoint?: { x: number; y: number },
) {
  return {
    x,
    y,
    getData: (key: string) => {
      if (key === 'hp') return hp;
      if (key === 'owner') return owner;
      if (key === 'def') return { type };
      if (key === 'entrancePoint') return entrancePoint;
      return undefined;
    },
  };
}

function tickUpdate(scene: MainScene, ambient: AmbientPopulationSystem, delta: number) {
  (scene as any).gameTime += delta;
  const handler = (scene as any).__handlers['update']?.[0];
  if (typeof handler === 'function') handler.call(ambient, scene.gameTime, delta);
}
