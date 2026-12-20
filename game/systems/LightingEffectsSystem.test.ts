/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, beforeEach, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    BlendModes: {
      MULTIPLY: 'MULTIPLY',
      SCREEN: 'SCREEN',
      ADD: 'ADD',
    },
    Scenes: {
      Events: {
        UPDATE: 'update',
        SHUTDOWN: 'shutdown',
      },
    },
    Math: {
      Clamp: (v: number, min: number, max: number) => Math.min(max, Math.max(min, v)),
    },
    GameObjects: {
      Image: class {},
    },
  },
}));

vi.mock('../MainScene', () => ({
  MainScene: class {},
}));

vi.mock('../utils/iso', () => ({
  toIsoElev: (wx: number, wy: number) => ({ x: wx, y: wy }),
  toIsoElevInto: (out: { x: number; y: number }, wx: number, wy: number) => {
    out.x = wx;
    out.y = wy;
    return out;
  },
}));

import Phaser from 'phaser';
import { BuildingType, Season } from '../../types';
import { RoadTier } from './EmergentRoadSystem';
import { getSettlementLightProfile, LightingEffectsSystem, SETTLEMENT_LIGHT_PROFILES } from './LightingEffectsSystem';

function createMockImage() {
  const img: any = {
    x: 0,
    y: 0,
    displayWidth: 0,
    displayHeight: 0,
    rotation: 0,
    depth: 0,
    alpha: 1,
    tint: 0xffffff,
    visible: true,
    blendMode: '',
    setBlendMode: vi.fn((m: string) => { img.blendMode = m; return img; }),
    setDepth: vi.fn((d: number) => { img.depth = d; return img; }),
    setTint: vi.fn((t: number) => { img.tint = t; return img; }),
    setAlpha: vi.fn((a: number) => { img.alpha = a; return img; }),
    setVisible: vi.fn((v: boolean) => { img.visible = v; return img; }),
    setPosition: vi.fn((x: number, y: number) => { img.x = x; img.y = y; return img; }),
    setDisplaySize: vi.fn((w: number, h: number) => { img.displayWidth = w; img.displayHeight = h; return img; }),
    setRotation: vi.fn((r: number) => { img.rotation = r; return img; }),
    destroy: vi.fn(),
  };
  return img;
}

function createMockBonfireSprite() {
  const sprite = Object.assign(new (Phaser.GameObjects.Image as any)(), {
    active: true,
    x: 4,
    y: -6,
    displayWidth: 80,
    displayHeight: 90,
    texture: { key: 'bonfire' },
  });
  return sprite;
}

function createMockBuilding(opts: {
  type: BuildingType;
  x: number;
  y: number;
  hp?: number;
  maxHp?: number;
  active?: boolean;
  constructionComplete?: boolean;
  visualVisible?: boolean;
  visualAlpha?: number;
  visualList?: any[];
}) {
  const maxHp = opts.maxHp ?? 100;
  const hp = opts.hp ?? maxHp;
  const data: Record<string, any> = {
    def: { type: opts.type, maxHp },
    hp,
    maxHp,
    constructionComplete: opts.constructionComplete ?? true,
  };
  const visual = {
    x: opts.x,
    y: opts.y,
    active: true,
    visible: opts.visualVisible ?? true,
    alpha: opts.visualAlpha ?? 1,
    list: opts.visualList ?? [],
  };
  return {
    active: opts.active ?? true,
    visual,
    getData: (key: string) => data[key],
  };
}

describe('LightingEffectsSystem - Living City dusk/night settlement lights', () => {
  let mockScene: any;
  let updateCallback: ((timeMs: number) => void) | null;
  let buildings: any[];
  let roadCells: Array<{ wx: number; wy: number; tier: RoadTier }>;
  let cartSnapshots: Array<{
    routeId: string;
    owner: number;
    cargo: 'food' | 'wood' | 'goods' | 'military';
    x: number;
    y: number;
    progress: number;
    returning: boolean;
  }>;
  let districtStatusAt: (wx: number, wy: number) => { status: string } | null;
  let dayNightState: {
    hour: number;
    sunIntensity: number;
    sunElevation: number;
    sunAzimuthRad: number;
    ambientAlpha: number;
  };
  let createdImages: any[];

  beforeEach(() => {
    updateCallback = null;
    buildings = [];
    roadCells = [];
    cartSnapshots = [];
    districtStatusAt = () => null;
    createdImages = [];
    dayNightState = {
      hour: 22,
      sunIntensity: 0,
      sunElevation: 0,
      sunAzimuthRad: 0,
      ambientAlpha: 0.56,
    };

    mockScene = {
      stressTestConfig: null,
      textures: {
        exists: vi.fn().mockReturnValue(false),
        remove: vi.fn(),
        createCanvas: vi.fn().mockReturnValue({
          context: {
            createRadialGradient: vi.fn().mockReturnValue({ addColorStop: vi.fn() }),
            fillStyle: '',
            fillRect: vi.fn(),
          },
          refresh: vi.fn(),
        }),
      },
      add: {
        image: vi.fn().mockImplementation(() => {
          const img = createMockImage();
          createdImages.push(img);
          return img;
        }),
      },
      worldLayer: {
        add: vi.fn(),
      },
      cameras: {
        main: {
          worldView: { left: 0, top: 0, width: 800, height: 600 },
        },
      },
      dayNightSystem: {
        getState: () => dayNightState,
      },
      buildings: {
        getChildren: vi.fn(() => buildings),
      },
      terrainSystem: {
        getHeightAt: () => 0,
        emergentRoads: {
          forEachActiveRoadCell: (
            visitor: (wx: number, wy: number, tier: RoadTier) => void,
            minTier: RoadTier = RoadTier.WORN_TRAIL,
          ) => {
            for (const cell of roadCells) {
              if (cell.tier >= minTier) {
                visitor(cell.wx, cell.wy, cell.tier);
              }
            }
          },
        },
      },
      getGameContext: () => ({
        systems: {
          getLogisticsCartSystem: () => ({
            getActiveCartSnapshots: () => cartSnapshots,
          }),
          getEmergentDistrictSystem: () => ({
            getDistrictAt: (wx: number, wy: number) => districtStatusAt(wx, wy),
          }),
        },
      }),
      events: {
        on: vi.fn((event: string, cb: (timeMs: number) => void, ctx?: unknown) => {
          if (event === 'update') {
            updateCallback = (timeMs: number) => cb.call(ctx, timeMs);
          }
        }),
        off: vi.fn(),
        once: vi.fn(),
      },
    };
  });

  it('keeps settlement lights completely off during bright daytime and turns them on at night', () => {
    buildings.push(
      createMockBuilding({ type: BuildingType.TOWN_CENTER, x: 300, y: 260 }),
      createMockBuilding({ type: BuildingType.HOUSE, x: 420, y: 310 }),
    );
    const system = new LightingEffectsSystem(mockScene);

    // Bright noon
    dayNightState = { hour: 12, sunIntensity: 1, sunElevation: 1, sunAzimuthRad: 0, ambientAlpha: 0.05 };
    updateCallback?.(1000);
    expect(system.getActiveSettlementLightCount()).toBe(0);
    expect(system.getSettlementLightPoolSize()).toBe(0);

    // Night falls
    dayNightState = { hour: 22, sunIntensity: 0, sunElevation: 0, sunAzimuthRad: 0, ambientAlpha: 0.56 };
    updateCallback?.(1300);
    expect(system.getActiveSettlementLightCount()).toBe(2);
    expect(system.getSettlementLightPoolSize()).toBe(2);

    // Dawn returns -> lights hide cleanly without destroying pool
    dayNightState = { hour: 11, sunIntensity: 1, sunElevation: 0.9, sunAzimuthRad: 0, ambientAlpha: 0.06 };
    updateCallback?.(1600);
    expect(system.getActiveSettlementLightCount()).toBe(0);
    expect(system.getSettlementLightPoolSize()).toBe(2);
  });

  it('skips off-screen, heavily damaged, under-construction, and non-illuminated buildings', () => {
    buildings.push(
      createMockBuilding({ type: BuildingType.HOUSE, x: 300, y: 260, hp: 30, maxHp: 100 }), // <= 35% HP
      createMockBuilding({ type: BuildingType.HOUSE, x: 320, y: 260, constructionComplete: false }),
      createMockBuilding({ type: BuildingType.HOUSE, x: 2500, y: 2500 }), // off-screen
      createMockBuilding({ type: BuildingType.FARM, x: 350, y: 280 }),
      createMockBuilding({ type: BuildingType.WALL, x: 380, y: 280 }),
      createMockBuilding({ type: BuildingType.SMALL_PARK, x: 400, y: 280 }),
      createMockBuilding({ type: BuildingType.MARKET, x: 440, y: 300 }), // eligible
    );
    const system = new LightingEffectsSystem(mockScene);

    updateCallback?.(1000);
    expect(system.getActiveSettlementLightCount()).toBe(1);
  });

  it('caps settlement lights at 40 and prioritizes landmarks over houses in dense cities', () => {
    // 50 ordinary houses + 1 Town Center landmark at the end
    for (let i = 0; i < 50; i++) {
      buildings.push(createMockBuilding({ type: BuildingType.HOUSE, x: 50 + (i % 10) * 60, y: 50 + Math.floor(i / 10) * 60 }));
    }
    buildings.push(createMockBuilding({ type: BuildingType.TOWN_CENTER, x: 400, y: 300 }));

    const system = new LightingEffectsSystem(mockScene);
    updateCallback?.(1000);

    expect(system.getActiveSettlementLightCount()).toBe(40);
    expect(system.getSettlementLightPoolSize()).toBe(40);

    // The first pooled settlement light (after 5 base directional/glare images) should be the Town Center (x=400, tint=0xffc66e)
    const firstSettlementImage = createdImages[5];
    expect(firstSettlementImage.x).toBe(400);
    expect(firstSettlementImage.tint).toBe(0xffc66e);
  });

  it('hides settlement lights in stress test mode and destroys all pooled images on destroy()', () => {
    buildings.push(createMockBuilding({ type: BuildingType.CASTLE, x: 360, y: 280 }));
    const system = new LightingEffectsSystem(mockScene);
    updateCallback?.(1000);
    expect(system.getActiveSettlementLightCount()).toBe(1);

    mockScene.stressTestConfig = { enabled: true };
    updateCallback?.(1300);
    expect(system.getActiveSettlementLightCount()).toBe(0);

    const settlementImage = createdImages[5];
    system.destroy();
    expect(settlementImage.destroy).toHaveBeenCalledTimes(1);
    expect(system.getSettlementLightPoolSize()).toBe(0);
  });

  it('illuminates Tavern, Bathhouse, and Amphitheater civic structures at night', () => {
    buildings.push(
      createMockBuilding({ type: BuildingType.TAVERN, x: 220, y: 240 }),
      createMockBuilding({ type: BuildingType.BATHHOUSE, x: 340, y: 260 }),
      createMockBuilding({ type: BuildingType.AMPHITHEATER, x: 480, y: 290 }),
    );
    const system = new LightingEffectsSystem(mockScene);
    updateCallback?.(1000);

    expect(system.getActiveSettlementLightCount()).toBe(3);
    expect(system.getActiveRaidFirelightCount()).toBe(0);
  });

  it('casts pooled flickering raid firelight on damaged buildings at dusk/night and caps at 16', () => {
    for (let i = 0; i < 20; i++) {
      buildings.push(
        createMockBuilding({
          type: BuildingType.HOUSE,
          x: 80 + (i % 5) * 90,
          y: 80 + Math.floor(i / 5) * 90,
          hp: i < 4 ? 18 : 42,
          maxHp: 100,
        }),
      );
    }
    const system = new LightingEffectsSystem(mockScene);

    // Bright noon -> no firelight
    dayNightState = { hour: 12, sunIntensity: 1, sunElevation: 1, sunAzimuthRad: 0, ambientAlpha: 0.05 };
    updateCallback?.(1000);
    expect(system.getActiveRaidFirelightCount()).toBe(0);

    // Dusk/night -> capped at 16 pooled firelights
    dayNightState = { hour: 21, sunIntensity: 0.1, sunElevation: 0.05, sunAzimuthRad: 0, ambientAlpha: 0.44 };
    updateCallback?.(1300);
    expect(system.getActiveRaidFirelightCount()).toBe(16);
    expect(system.getRaidFirelightPoolSize()).toBe(16);

    // Stress test mode hides firelights; destroy cleans up pool
    mockScene.stressTestConfig = { enabled: true };
    updateCallback?.(1600);
    expect(system.getActiveRaidFirelightCount()).toBe(0);

    system.destroy();
    expect(system.getRaidFirelightPoolSize()).toBe(0);
  });

  it('lights paved-road braziers at night with spacing, skips dirt roads, and dims raided districts', () => {
    roadCells.push(
      { wx: 100, wy: 100, tier: RoadTier.PAVED_ROAD },
      { wx: 148, wy: 100, tier: RoadTier.PAVED_ROAD }, // too close to (100, 100)
      { wx: 300, wy: 100, tier: RoadTier.PAVED_ROAD }, // spaced > 136px -> raided district
      { wx: 500, wy: 100, tier: RoadTier.DIRT_ROAD }, // not paved -> skipped
      { wx: 2200, wy: 2200, tier: RoadTier.PAVED_ROAD }, // off-screen -> skipped
    );
    districtStatusAt = (wx) => (wx >= 250 ? { status: 'under_attack' } : { status: 'thriving' });

    const system = new LightingEffectsSystem(mockScene);

    // Bright daytime -> O(1) skip, zero pool allocations
    dayNightState = { hour: 12, sunIntensity: 1, sunElevation: 1, sunAzimuthRad: 0, ambientAlpha: 0.05 };
    updateCallback?.(1000);
    expect(system.getActiveRoadBrazierCount()).toBe(0);
    expect(system.getRoadBrazierPoolSize()).toBe(0);

    // Night -> 2 spaced paved-road braziers lit, raided one dimmed & shifted toward ember tint
    dayNightState = { hour: 22, sunIntensity: 0, sunElevation: 0, sunAzimuthRad: 0, ambientAlpha: 0.56 };
    updateCallback?.(1300);
    expect(system.getActiveRoadBrazierCount()).toBe(2);
    expect(system.getRoadBrazierPoolSize()).toBe(2);

    const peacefulBrazier = createdImages[5];
    const raidedBrazier = createdImages[6];
    expect(peacefulBrazier.x).toBe(100);
    expect(raidedBrazier.x).toBe(300);
    expect(raidedBrazier.alpha).toBeLessThan(peacefulBrazier.alpha * 0.4);
    expect(raidedBrazier.tint).not.toBe(peacefulBrazier.tint);

    // Stress test mode hides road braziers; destroy cleans up pool
    mockScene.stressTestConfig = { enabled: true };
    updateCallback?.(1600);
    expect(system.getActiveRoadBrazierCount()).toBe(0);

    system.destroy();
    expect(peacefulBrazier.destroy).toHaveBeenCalledTimes(1);
    expect(system.getRoadBrazierPoolSize()).toBe(0);
  });

  it('tracks moving logistics caravan lanterns at dusk/night, caps at 12, and skips bright daytime', () => {
    for (let i = 0; i < 15; i++) {
      cartSnapshots.push({
        routeId: `route-${i}`,
        owner: 0,
        cargo: i === 0 ? 'military' : 'goods',
        x: 80 + i * 35,
        y: 220,
        progress: 0.4,
        returning: false,
      });
    }
    const system = new LightingEffectsSystem(mockScene);

    // Bright noon -> no caravan lanterns allocated
    dayNightState = { hour: 12, sunIntensity: 1, sunElevation: 1, sunAzimuthRad: 0, ambientAlpha: 0.05 };
    updateCallback?.(1000);
    expect(system.getActiveCaravanLanternCount()).toBe(0);
    expect(system.getCaravanLanternPoolSize()).toBe(0);

    // Night -> capped at 12 and follows cart movement on subsequent frames
    dayNightState = { hour: 22, sunIntensity: 0, sunElevation: 0, sunAzimuthRad: 0, ambientAlpha: 0.56 };
    updateCallback?.(1300);
    expect(system.getActiveCaravanLanternCount()).toBe(12);
    expect(system.getCaravanLanternPoolSize()).toBe(12);

    const firstLantern = createdImages[5];
    const secondLantern = createdImages[6];
    expect(firstLantern.x).toBe(80);
    expect(firstLantern.tint).not.toBe(secondLantern.tint); // military vs goods tint

    // Cart moves between sync intervals -> lantern moves immediately on next frame
    cartSnapshots[0].x = 145;
    updateCallback?.(1350);
    expect(firstLantern.x).toBe(145);

    // Stress test mode hides lanterns; destroy cleans up pool
    mockScene.stressTestConfig = { enabled: true };
    updateCallback?.(1400);
    expect(system.getActiveCaravanLanternCount()).toBe(0);

    system.destroy();
    expect(firstLantern.destroy).toHaveBeenCalledTimes(1);
    expect(system.getCaravanLanternPoolSize()).toBe(0);
  });

  it('modulates settlement light & peaceful road brazier alpha/tint by season and prosperity while keeping raid tint intact (#589)', () => {
    buildings.push(createMockBuilding({ type: BuildingType.TOWN_CENTER, x: 300, y: 260 }));
    roadCells.push(
      { wx: 100, wy: 100, tier: RoadTier.PAVED_ROAD },
      { wx: 320, wy: 100, tier: RoadTier.PAVED_ROAD },
    );
    districtStatusAt = (wx) => (wx >= 250 ? { status: 'under_attack' } : { status: 'thriving' });

    // Thriving Winter night
    mockScene.currentSeason = Season.WINTER;
    mockScene.happiness = 95;
    const system = new LightingEffectsSystem(mockScene);
    updateCallback?.(1000);

    const townLight = createdImages[5];
    const peacefulBrazier = createdImages[6];
    const raidedBrazier = createdImages[7];

    const winterThrivingTownAlpha = townLight.alpha;
    const winterThrivingTownTint = townLight.tint;
    const winterThrivingBrazierAlpha = peacefulBrazier.alpha;
    const winterThrivingBrazierTint = peacefulBrazier.tint;
    const raidTintBefore = raidedBrazier.tint;

    // Switch to Distressed Summer night
    mockScene.currentSeason = Season.SUMMER;
    mockScene.happiness = 10;
    updateCallback?.(1300);

    expect(winterThrivingTownAlpha).toBeGreaterThan(townLight.alpha);
    expect(winterThrivingTownTint).not.toBe(townLight.tint);
    expect(winterThrivingBrazierAlpha).toBeGreaterThan(peacefulBrazier.alpha);
    expect(winterThrivingBrazierTint).not.toBe(peacefulBrazier.tint);
    // Raided road brazier preserves its fixed crimson-ember raid tint
    expect(raidedBrazier.tint).toBe(raidTintBefore);
    expect(raidedBrazier.alpha).toBeLessThan(peacefulBrazier.alpha * 0.4);

    system.destroy();
  });

  it('syncs bonfires, settlement lights, and raid firelights in a single buildings.getChildren() pass', () => {
    buildings.push(
      createMockBuilding({ type: BuildingType.BONFIRE, x: 200, y: 200, visualList: [createMockBonfireSprite()] }),
      createMockBuilding({ type: BuildingType.TOWN_CENTER, x: 300, y: 260 }),
      createMockBuilding({ type: BuildingType.HOUSE, x: 420, y: 310, hp: 25, maxHp: 100 }),
    );
    const system = new LightingEffectsSystem(mockScene);

    updateCallback?.(1000);

    expect(mockScene.buildings.getChildren).toHaveBeenCalledTimes(1);
    expect(system.getActiveSettlementLightCount()).toBe(1);
    expect(system.getActiveRaidFirelightCount()).toBe(1);

    // Next frame within sync interval does not re-scan buildings
    updateCallback?.(1050);
    expect(mockScene.buildings.getChildren).toHaveBeenCalledTimes(1);

    // Next sync interval performs exactly 1 more scan
    updateCallback?.(1300);
    expect(mockScene.buildings.getChildren).toHaveBeenCalledTimes(2);

    system.destroy();
  });

  it('frustum-culls off-screen bonfires without setVisible(true) thrashing and caches bonfire sprite lookup', () => {
    const onScreenSprite = createMockBonfireSprite();
    const offScreenSprite = createMockBonfireSprite();
    const onScreenBonfire = createMockBuilding({
      type: BuildingType.BONFIRE,
      x: 240,
      y: 220,
      visualList: [onScreenSprite],
    });
    const offScreenBonfire = createMockBuilding({
      type: BuildingType.BONFIRE,
      x: 2400,
      y: 2400,
      visualList: [offScreenSprite],
    });
    buildings.push(onScreenBonfire, offScreenBonfire);

    const system = new LightingEffectsSystem(mockScene);
    updateCallback?.(1000);

    // Images 0..4 are directionalShade, directionalLight, 2 sunRays, sunFlare; 5 & 6 are bonfire lights
    const onScreenLight = createdImages[5];
    const offScreenLight = createdImages[6];

    expect(onScreenLight.visible).toBe(true);
    expect(offScreenLight.visible).toBe(false);

    onScreenLight.setVisible.mockClear();
    offScreenLight.setVisible.mockClear();
    offScreenLight.setPosition.mockClear();

    // Mutate visual.list to prove cached sprite is reused without linear re-scan while sprite remains active
    onScreenBonfire.visual.list = [];
    updateCallback?.(1016);
    updateCallback?.(1032);

    expect(onScreenLight.visible).toBe(true);
    expect(offScreenLight.visible).toBe(false);
    // Off-screen bonfire light must never be toggled visible or repositioned on steady-state frames
    expect(offScreenLight.setVisible).not.toHaveBeenCalled();
    expect(offScreenLight.setPosition).not.toHaveBeenCalled();

    system.destroy();
  });

  it('avoids redundant setVisible(false) pool churn across repeated daytime frames', () => {
    buildings.push(
      createMockBuilding({ type: BuildingType.TOWN_CENTER, x: 300, y: 260 }),
      createMockBuilding({ type: BuildingType.HOUSE, x: 420, y: 310, hp: 20, maxHp: 100 }),
    );
    roadCells.push({ wx: 120, wy: 120, tier: RoadTier.PAVED_ROAD });
    cartSnapshots.push({
      routeId: 'route-day-churn',
      owner: 0,
      cargo: 'goods',
      x: 150,
      y: 200,
      progress: 0.5,
      returning: false,
    });

    const system = new LightingEffectsSystem(mockScene);

    // Night: allocate all 4 pools
    updateCallback?.(1000);
    expect(system.getActiveSettlementLightCount()).toBe(1);
    expect(system.getActiveRaidFirelightCount()).toBe(1);
    expect(system.getActiveRoadBrazierCount()).toBe(1);
    expect(system.getActiveCaravanLanternCount()).toBe(1);

    const pooledImages = createdImages.slice(5);
    expect(pooledImages.length).toBe(4);

    // Dawn: transition hides each pool once
    dayNightState = { hour: 12, sunIntensity: 1, sunElevation: 1, sunAzimuthRad: 0, ambientAlpha: 0.05 };
    updateCallback?.(1300);
    expect(system.getActiveSettlementLightCount()).toBe(0);
    expect(system.getActiveRaidFirelightCount()).toBe(0);
    expect(system.getActiveRoadBrazierCount()).toBe(0);
    expect(system.getActiveCaravanLanternCount()).toBe(0);

    for (const img of pooledImages) {
      img.setVisible.mockClear();
    }
    const baseImages = createdImages.slice(0, 5);
    for (const img of baseImages) {
      img.setVisible.mockClear();
    }

    // Repeated daytime frames must perform zero redundant setVisible() calls on base or pooled images
    updateCallback?.(1316);
    updateCallback?.(1332);
    updateCallback?.(1348);

    for (const img of pooledImages) {
      expect(img.setVisible).not.toHaveBeenCalled();
    }
    for (const img of baseImages) {
      expect(img.setVisible).not.toHaveBeenCalled();
    }

    system.destroy();
  });

  it('skips redundant sunlight geometry mutations on steady-state daytime frames while animating water shimmer', () => {
    dayNightState = {
      hour: 7.5,
      sunIntensity: 0.72,
      sunElevation: 0.28,
      sunAzimuthRad: 0.42,
      ambientAlpha: 0.12,
    };

    const system = new LightingEffectsSystem(mockScene);
    updateCallback?.(1000);

    const [directionalShade, directionalLight, primaryRay, secondaryRay, sunFlare] = createdImages.slice(0, 5);
    const clearAllSetters = (img: (typeof createdImages)[number]) => {
      img.setPosition.mockClear();
      img.setDisplaySize.mockClear();
      img.setRotation.mockClear();
      img.setTint.mockClear();
      img.setAlpha.mockClear();
    };
    [directionalShade, directionalLight, primaryRay, secondaryRay, sunFlare].forEach(clearAllSetters);

    // Steady-state daytime frames: camera and solar state unchanged
    updateCallback?.(1016);
    updateCallback?.(1032);

    for (const staticSunImg of [directionalShade, directionalLight, primaryRay, sunFlare]) {
      expect(staticSunImg.setPosition).not.toHaveBeenCalled();
      expect(staticSunImg.setDisplaySize).not.toHaveBeenCalled();
      expect(staticSunImg.setRotation).not.toHaveBeenCalled();
      expect(staticSunImg.setTint).not.toHaveBeenCalled();
      expect(staticSunImg.setAlpha).not.toHaveBeenCalled();
    }

    // Secondary ray still animates shimmer tint/alpha without redundant geometry setters
    expect(secondaryRay.setTint).toHaveBeenCalledTimes(2);
    expect(secondaryRay.setAlpha).toHaveBeenCalledTimes(2);
    expect(secondaryRay.setPosition).not.toHaveBeenCalled();
    expect(secondaryRay.setDisplaySize).not.toHaveBeenCalled();
    expect(secondaryRay.setRotation).not.toHaveBeenCalled();

    // Camera pan invalidates the cached solar geometry immediately
    mockScene.cameras.main.worldView.left += 48;
    updateCallback?.(1048);

    expect(directionalLight.setPosition).toHaveBeenCalledTimes(1);
    expect(directionalShade.setPosition).toHaveBeenCalledTimes(1);
    expect(sunFlare.setPosition).toHaveBeenCalledTimes(1);
    expect(primaryRay.setPosition).toHaveBeenCalledTimes(1);
    expect(secondaryRay.setPosition).toHaveBeenCalledTimes(1);

    system.destroy();
  });

  it('avoids redundant setVisible(true) calls on already-visible pooled and bonfire lights across steady-state night frames', () => {
    buildings.push(
      createMockBuilding({ type: BuildingType.BONFIRE, x: 200, y: 200, visualList: [createMockBonfireSprite()] }),
      createMockBuilding({ type: BuildingType.TOWN_CENTER, x: 300, y: 260 }),
      createMockBuilding({ type: BuildingType.HOUSE, x: 420, y: 310, hp: 20, maxHp: 100 }),
    );
    roadCells.push({ wx: 120, wy: 120, tier: RoadTier.PAVED_ROAD });
    cartSnapshots.push({
      routeId: 'route-steady-night',
      owner: 0,
      cargo: 'goods',
      x: 150,
      y: 200,
      progress: 0.5,
      returning: false,
    });

    const system = new LightingEffectsSystem(mockScene);
    updateCallback?.(1000);

    const [directionalShade, directionalLight, primaryRay, secondaryRay, sunFlare] = createdImages.slice(0, 5);
    const activeNightLights = createdImages.slice(5);
    expect(activeNightLights.length).toBe(5);
    for (const img of activeNightLights) {
      expect(img.visible).toBe(true);
      img.setVisible.mockClear();
    }
    for (const img of [directionalShade, directionalLight, primaryRay, secondaryRay, sunFlare]) {
      img.setPosition.mockClear();
      img.setAlpha.mockClear();
    }

    // Subsequent steady-state night frames should not re-call setVisible(true) or recompute sunlight
    updateCallback?.(1016);
    updateCallback?.(1032);
    updateCallback?.(1048);

    for (const img of activeNightLights) {
      expect(img.visible).toBe(true);
      expect(img.setVisible).not.toHaveBeenCalled();
    }
    for (const img of [directionalShade, directionalLight, primaryRay, secondaryRay, sunFlare]) {
      expect(img.setPosition).not.toHaveBeenCalled();
      expect(img.setAlpha).not.toHaveBeenCalled();
    }

    system.destroy();
  });

  it('skips terrain getHeightAt() for horizontally off-screen road cells and caravan carts (#870)', () => {
    const getHeightAt = vi.fn(() => 0);
    mockScene.terrainSystem.getHeightAt = getHeightAt;

    // worldView is left: 0, top: 0, width: 1280, height: 720 (pad 140 => isoX in [-140, 1420])
    // On-screen cell: isoX = 200 - 100 = 100
    // Horizontally off-screen cell: isoX = 5000 - 100 = 4900 (> 1420)
    roadCells.push(
      { wx: 200, wy: 100, tier: RoadTier.PAVED_ROAD },
      { wx: 5000, wy: 100, tier: RoadTier.PAVED_ROAD },
    );
    // On-screen cart: isoX = 300 - 150 = 150
    // Horizontally off-screen cart: isoX = 100 - 4000 = -3900 (< -140)
    cartSnapshots.push(
      {
        routeId: 'route-onscreen',
        owner: 0,
        cargo: 'goods',
        x: 300,
        y: 150,
        progress: 0.5,
        returning: false,
      },
      {
        routeId: 'route-offscreen',
        owner: 0,
        cargo: 'goods',
        x: 100,
        y: 4000,
        progress: 0.5,
        returning: false,
      },
    );

    const system = new LightingEffectsSystem(mockScene);
    updateCallback?.(1000);

    expect(system.getActiveRoadBrazierCount()).toBe(1);
    expect(system.getActiveCaravanLanternCount()).toBe(1);
    // Only the 1 on-screen road cell and 1 on-screen cart should query terrain height
    expect(getHeightAt).toHaveBeenCalledTimes(2);
    expect(getHeightAt).toHaveBeenCalledWith(200, 100);
    expect(getHeightAt).toHaveBeenCalledWith(300, 150);

    system.destroy();
  });

  it('extinguishes a bonfire light immediately when building.active becomes false between 250ms sync ticks (#870)', () => {
    const bonfire = createMockBuilding({
      type: BuildingType.BONFIRE,
      x: 200,
      y: 200,
      visualList: [createMockBonfireSprite()],
    });
    buildings.push(bonfire);

    const system = new LightingEffectsSystem(mockScene);
    updateCallback?.(1000);

    const bonfireLightImg = createdImages[5];
    expect(bonfireLightImg).toBeDefined();
    expect(bonfireLightImg.visible).toBe(true);

    // Building is deactivated between 250ms sync intervals while its visual is still active
    bonfire.active = false;
    updateCallback?.(1016);
    expect(bonfireLightImg.visible).toBe(false);

    system.destroy();
  });

  it('clears generatedTextureKeys and resets sync/tint cache state on destroy() (#870)', () => {
    const system = new LightingEffectsSystem(mockScene);
    updateCallback?.(1000);

    system.destroy();
    expect((system as unknown as { generatedTextureKeys: string[] }).generatedTextureKeys).toHaveLength(0);
    expect((system as unknown as { lastBonfireSync: number }).lastBonfireSync).toBe(Number.NEGATIVE_INFINITY);
    expect((system as unknown as { hasTintCacheKey: boolean }).hasTintCacheKey).toBe(false);

    // Repeat destroy() is a safe no-op
    system.destroy();
  });

  it('guards prototype light profile keys, non-finite timeMs/worldView, NaN entities, and NaN happiness cache thrashing', () => {
    expect(Object.isFrozen(SETTLEMENT_LIGHT_PROFILES)).toBe(true);
    expect(getSettlementLightProfile('toString')).toBeUndefined();
    expect(getSettlementLightProfile('constructor')).toBeUndefined();
    expect(getSettlementLightProfile('__proto__')).toBeUndefined();

    const protoBuilding = createMockBuilding({
      type: 'toString' as unknown as BuildingType,
      x: 200,
      y: 200,
    });
    const nanBuilding = createMockBuilding({
      type: BuildingType.HOUSE,
      x: Number.NaN,
      y: 200,
    });
    const validHouse = createMockBuilding({
      type: BuildingType.HOUSE,
      x: 240,
      y: 220,
    });
    buildings.push(protoBuilding, nanBuilding, validHouse);

    roadCells.push(
      { wx: Number.NaN, wy: 100, tier: RoadTier.PAVED_ROAD },
      { wx: 220, wy: 120, tier: RoadTier.PAVED_ROAD },
    );
    cartSnapshots.push(
      {
        routeId: 'bad-cart',
        owner: 0,
        cargo: 'goods',
        x: Number.NaN,
        y: 120,
        progress: 0.5,
        returning: false,
      },
      {
        routeId: 'good-cart',
        owner: 0,
        cargo: 'goods',
        x: 260,
        y: 140,
        progress: 0.5,
        returning: false,
      },
    );
    mockScene.terrainSystem.getHeightAt = vi.fn(() => Number.NaN);
    mockScene.happiness = Number.NaN;

    const system = new LightingEffectsSystem(mockScene);
    const directionalLight = createdImages[1];
    directionalLight.setPosition.mockClear();

    // Non-finite timeMs must bail cleanly without poisoning lastBonfireSync or mutating lights
    updateCallback?.(Number.NaN);
    expect(directionalLight.setPosition).not.toHaveBeenCalled();
    expect((system as unknown as { lastBonfireSync: number }).lastBonfireSync).toBe(Number.NEGATIVE_INFINITY);

    // Non-finite worldView must skip sunlight/sync/lanterns without setting NaN transforms
    const originalWidth = mockScene.cameras.main.worldView.width;
    mockScene.cameras.main.worldView.width = Number.NaN;
    updateCallback?.(1000);
    expect(directionalLight.setPosition).not.toHaveBeenCalled();
    expect(system.getActiveSettlementLightCount()).toBe(0);
    expect(system.getActiveCaravanLanternCount()).toBe(0);

    // Restore valid worldView: only valid entities render and NaN happiness stabilizes tint cache
    mockScene.cameras.main.worldView.width = originalWidth;
    updateCallback?.(1200);
    expect(system.getActiveSettlementLightCount()).toBe(1);
    expect(system.getActiveRoadBrazierCount()).toBe(1);
    expect(system.getActiveCaravanLanternCount()).toBe(1);
    expect((system as unknown as { lastTintHappiness: number | undefined }).lastTintHappiness).toBeUndefined();

    const tintCache = (system as unknown as { settlementTintCache: Map<number, number> }).settlementTintCache;
    const clearSpy = vi.spyOn(tintCache, 'clear');
    updateCallback?.(1216);
    expect(clearSpy).not.toHaveBeenCalled();

    system.destroy();
  });
});
