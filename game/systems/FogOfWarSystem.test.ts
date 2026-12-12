/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scenes: {
      Events: {
        POST_UPDATE: 'postupdate',
      },
    },
  },
}));

import { Season, UnitType } from '../../types';
import { resolveFogAtmosphere } from '../runtime/FogAtmosphereModel';
import { FogOfWarSystem } from './FogOfWarSystem';

function makeCanvasTextureMock() {
  const ctx: any = {
    createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    putImageData: vi.fn(),
    clearRect: vi.fn(),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    fillRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    fillStyle: '',
    globalCompositeOperation: 'source-over',
  };
  return {
    context: ctx,
    refresh: vi.fn(),
    destroy: vi.fn(),
  };
}

function makeFogHarness(options?: {
  season?: Season;
  timeOfDay?: number;
  units?: any[];
  buildings?: any[];
  caravans?: Array<{
    routeId: string;
    owner: number;
    cargo: string;
    x: number;
    y: number;
    progress: number;
    returning: boolean;
  }>;
  inForest?: (x: number, y: number) => boolean;
}) {
  const createdTextures = new Set<string>();
  const visionBrush: any = {
    setOrigin: vi.fn(() => visionBrush),
    setScale: vi.fn(() => visionBrush),
    setRotation: vi.fn(() => visionBrush),
    setPosition: vi.fn(() => visionBrush),
  };
  const fogCloudLayer: any = {
    setOrigin: vi.fn(() => fogCloudLayer),
    setTint: vi.fn(() => fogCloudLayer),
    setAlpha: vi.fn(() => fogCloudLayer),
    setTileScale: vi.fn(() => fogCloudLayer),
    setSize: vi.fn(() => fogCloudLayer),
    setTilePosition: vi.fn(() => fogCloudLayer),
  };
  const screenRT: any = {
    width: 320,
    height: 180,
    clear: vi.fn(() => screenRT),
    fill: vi.fn(() => screenRT),
    setScale: vi.fn(() => screenRT),
    setPosition: vi.fn(() => screenRT),
    setScrollFactor: vi.fn(() => screenRT),
    setOrigin: vi.fn(() => screenRT),
    setDepth: vi.fn(() => screenRT),
    setVisible: vi.fn(() => screenRT),
    draw: vi.fn(() => screenRT),
    erase: vi.fn(() => screenRT),
    resize: vi.fn(() => screenRT),
  };
  const exploredImage: any = {
    setOrigin: vi.fn(() => exploredImage),
    setAlpha: vi.fn(() => exploredImage),
    setScale: vi.fn(() => exploredImage),
    setPosition: vi.fn(() => exploredImage),
    setVisible: vi.fn(() => exploredImage),
  };

  let currentSeason = options?.season ?? Season.SPRING;
  let currentHour = options?.timeOfDay ?? 12;

  const scene: any = {
    currentSeason,
    mapPixelSize: 4000,
    cameras: {
      main: {
        width: 1280,
        height: 720,
        zoom: 1,
        scrollX: -640,
        scrollY: -360,
      },
    },
    scale: { width: 1280, height: 720, on: vi.fn() },
    events: { on: vi.fn(), off: vi.fn() },
    textures: {
      exists: (k: string) => createdTextures.has(k),
      remove: (k: string) => createdTextures.delete(k),
      createCanvas: (k: string) => {
        createdTextures.add(k);
        return makeCanvasTextureMock();
      },
    },
    make: {
      image: vi.fn(({ key }: { key: string }) =>
        key === 'fog-explored-mask' ? exploredImage : visionBrush,
      ),
      tileSprite: vi.fn(() => fogCloudLayer),
    },
    add: {
      renderTexture: vi.fn(() => screenRT),
    },
    uiCamera: { ignore: vi.fn() },
    units: { getChildren: () => options?.units ?? [] },
    buildings: { getChildren: () => options?.buildings ?? [] },
    terrainSystem: {
      isForestAt: options?.inForest ?? (() => false),
    },
    villagerSystem: { getAllVillagers: () => [] },
    animalSystem: { getAnimals: () => [] },
    logisticsCartSystem: {
      getActiveCartSnapshots: () => options?.caravans ?? [],
    },
    dayNightSystem: {
      getState: () => ({ hour: currentHour }),
    },
  };

  const system = new FogOfWarSystem(scene);
  return {
    scene,
    system,
    screenRT,
    fogCloudLayer,
    visionBrush,
    setSeason: (s: Season) => {
      currentSeason = s;
      scene.currentSeason = s;
    },
    setTimeOfDay: (h: number) => {
      currentHour = h;
    },
  };
}

describe('FogOfWarSystem (Living City Phase 5/7 atmosphere & caravan vision)', () => {
  it('applies seasonal and diurnal shroud palettes without redundant tint churn', () => {
    const { system, screenRT, fogCloudLayer, setSeason, setTimeOfDay } = makeFogHarness({
      season: Season.SPRING,
      timeOfDay: 12,
    });

    const springDay = resolveFogAtmosphere(Season.SPRING, 12);
    system.update();
    expect(screenRT.fill).toHaveBeenLastCalledWith(springDay.baseFillColor, springDay.baseFillAlpha);
    expect(fogCloudLayer.setTint).toHaveBeenLastCalledWith(springDay.cloudTint);
    const tintCallsAfterFirst = fogCloudLayer.setTint.mock.calls.length;

    // Second update in the same season/band does not re-apply identical tint/alpha
    system.update();
    expect(fogCloudLayer.setTint.mock.calls.length).toBe(tintCallsAfterFirst);

    // Transition to Winter Night shifts both base fill and cloud tint cleanly
    setSeason(Season.WINTER);
    setTimeOfDay(23);
    const winterNight = resolveFogAtmosphere(Season.WINTER, 23);
    system.update();
    expect(screenRT.fill).toHaveBeenLastCalledWith(winterNight.baseFillColor, winterNight.baseFillAlpha);
    expect(fogCloudLayer.setTint).toHaveBeenLastCalledWith(winterNight.cloudTint);
    expect(fogCloudLayer.setTint.mock.calls.length).toBe(tintCallsAfterFirst + 1);
  });

  it('reveals fog for active player logistics caravans while ignoring enemy caravans', () => {
    const { system, screenRT, visionBrush } = makeFogHarness({
      caravans: [
        { routeId: 'r1', owner: 0, cargo: 'food', x: 100, y: 100, progress: 0.4, returning: false },
        { routeId: 'r2', owner: 1, cargo: 'goods', x: 120, y: 120, progress: 0.5, returning: false },
      ],
    });

    system.update();
    // Exactly 1 player caravan reveals live fog (+ 1 explored-lift erase); enemy caravan is excluded
    expect(system.getProfileSnapshot().eraseCalls).toBe(1);
    const brushErases = screenRT.erase.mock.calls.filter(([obj]: [unknown]) => obj === visionBrush);
    expect(brushErases).toHaveLength(1);
  });

  it('attenuates outdoor unit scouting at night while preserving full vision for lit settlements', () => {
    const unit = {
      x: 50,
      y: 50,
      unitType: UnitType.HOPLITE,
      getData: (k: string) => (k === 'owner' ? 0 : undefined),
    };
    const building = {
      x: 50,
      y: 50,
      getData: (k: string) => (k === 'owner' ? 0 : k === 'def' ? { visionRadius: 200 } : undefined),
    };

    const dayHarness = makeFogHarness({ season: Season.SPRING, timeOfDay: 12, units: [unit] });
    dayHarness.system.update();
    const dayUnitScale = dayHarness.visionBrush.setScale.mock.calls[0][0];

    const nightHarness = makeFogHarness({ season: Season.SPRING, timeOfDay: 23, units: [unit] });
    nightHarness.system.update();
    const nightUnitScale = nightHarness.visionBrush.setScale.mock.calls[0][0];
    expect(nightUnitScale).toBeLessThan(dayUnitScale);

    // Lit buildings keep full 1.0x vision across day and night
    const dayBldg = makeFogHarness({ season: Season.SPRING, timeOfDay: 12, buildings: [building] });
    dayBldg.system.update();
    const nightBldg = makeFogHarness({ season: Season.SPRING, timeOfDay: 23, buildings: [building] });
    nightBldg.system.update();
    expect(nightBldg.visionBrush.setScale.mock.calls[0][0]).toBeCloseTo(
      dayBldg.visionBrush.setScale.mock.calls[0][0],
      5,
    );
  });
});
