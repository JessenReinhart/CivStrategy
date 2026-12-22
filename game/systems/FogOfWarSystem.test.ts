/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scenes: {
      Events: {
        POST_UPDATE: 'postupdate',
        SHUTDOWN: 'shutdown',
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
    getImageData: vi.fn((_x: number, _y: number, w: number, h: number) => ({
      data: new Uint8ClampedArray(w * h * 4),
    })),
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
  mapWidth?: number;
  mapHeight?: number;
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
  const createdTextures = new Map<string, ReturnType<typeof makeCanvasTextureMock>>();
  const visionBrush: any = {
    setOrigin: vi.fn(() => visionBrush),
    setScale: vi.fn(() => visionBrush),
    setRotation: vi.fn(() => visionBrush),
    setPosition: vi.fn(() => visionBrush),
    destroy: vi.fn(),
  };
  const fogCloudLayer: any = {
    setOrigin: vi.fn(() => fogCloudLayer),
    setTint: vi.fn(() => fogCloudLayer),
    setAlpha: vi.fn(() => fogCloudLayer),
    setTileScale: vi.fn(() => fogCloudLayer),
    setSize: vi.fn(() => fogCloudLayer),
    setTilePosition: vi.fn(() => fogCloudLayer),
    destroy: vi.fn(),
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
    destroy: vi.fn(),
  };
  const exploredImage: any = {
    setOrigin: vi.fn(() => exploredImage),
    setAlpha: vi.fn(() => exploredImage),
    setScale: vi.fn(() => exploredImage),
    setPosition: vi.fn(() => exploredImage),
    setVisible: vi.fn(() => exploredImage),
    destroy: vi.fn(),
  };

  let currentSeason = options?.season ?? Season.SPRING;
  let currentHour = options?.timeOfDay ?? 12;

  const scene: any = {
    currentSeason,
    mapWidth: options?.mapWidth ?? 2048,
    mapHeight: options?.mapHeight ?? 2048,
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
    scale: { width: 1280, height: 720, on: vi.fn(), off: vi.fn() },
    events: { on: vi.fn(), once: vi.fn(), off: vi.fn() },
    textures: {
      exists: (k: string) => createdTextures.has(k),
      remove: (k: string) => createdTextures.delete(k),
      createCanvas: (k: string) => {
        const mock = makeCanvasTextureMock();
        createdTextures.set(k, mock);
        return mock;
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
  const exploredCanvas = createdTextures.get('fog-explored-mask')!;
  return {
    scene,
    system,
    screenRT,
    fogCloudLayer,
    visionBrush,
    exploredImage,
    exploredCanvas,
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

  it('skips redundant explored-mask Canvas2D stamps and WebGL refresh() uploads for stationary entities and camera pans (#695)', () => {
    const unit = {
      x: 400,
      y: 400,
      unitType: UnitType.HOPLITE,
      getData: (k: string) => (k === 'owner' ? 0 : undefined),
    };
    const building = {
      x: 600,
      y: 600,
      getData: (k: string) => (k === 'owner' ? 0 : k === 'def' ? { visionRadius: 250 } : undefined),
    };

    const { system, scene, exploredCanvas, fogCloudLayer } = makeFogHarness({
      units: [unit],
      buildings: [building],
    });

    // Clear init calls so we measure only update() activity
    exploredCanvas.refresh.mockClear();
    exploredCanvas.context.arc.mockClear();
    exploredCanvas.context.save.mockClear();
    exploredCanvas.context.restore.mockClear();
    fogCloudLayer.setSize.mockClear();

    // First update: reveals both entities in a single batched Canvas2D save/restore and refreshes once
    system.update();
    expect(exploredCanvas.refresh).toHaveBeenCalledTimes(1);
    expect(exploredCanvas.context.arc).toHaveBeenCalledTimes(2);
    expect(exploredCanvas.context.save).toHaveBeenCalledTimes(1);
    expect(exploredCanvas.context.restore).toHaveBeenCalledTimes(1);
    expect(fogCloudLayer.setSize).toHaveBeenCalledTimes(0);
    expect(system.getProfileSnapshot().exploredStamps).toBe(2);
    expect(system.getProfileSnapshot().exploredRefreshed).toBe(true);

    // Subsequent updates (simulating 60 FPS camera pans) with stationary entities:
    // zero Canvas2D stamps and zero WebGL texture uploads
    scene.cameras.main.scrollX += 120;
    system.update();
    scene.cameras.main.scrollY += 80;
    system.update();

    expect(exploredCanvas.refresh).toHaveBeenCalledTimes(1);
    expect(exploredCanvas.context.arc).toHaveBeenCalledTimes(2);
    expect(system.getProfileSnapshot().exploredStamps).toBe(0);
    expect(system.getProfileSnapshot().exploredRefreshed).toBe(false);

    // Moving the unit into unexplored terrain triggers a single new stamp and refresh
    unit.x = 1200;
    unit.y = 400;
    system.update();
    expect(exploredCanvas.refresh).toHaveBeenCalledTimes(2);
    expect(exploredCanvas.context.arc).toHaveBeenCalledTimes(3);
    expect(system.getProfileSnapshot().exploredStamps).toBe(1);
    expect(system.getProfileSnapshot().exploredRefreshed).toBe(true);
  });

  it('round-trips serializeExplored()/restoreExplored() without getImageData readback and skips re-stamping restored areas (#695)', () => {
    const sourceBuilding = {
      x: 700,
      y: 700,
      getData: (k: string) => (k === 'owner' ? 0 : k === 'def' ? { visionRadius: 400 } : undefined),
    };
    const innerBuilding = {
      x: 700,
      y: 700,
      getData: (k: string) => (k === 'owner' ? 0 : k === 'def' ? { visionRadius: 150 } : undefined),
    };

    const sourceHarness = makeFogHarness({ buildings: [sourceBuilding] });
    sourceHarness.system.update();

    const serialized = sourceHarness.system.serializeExplored();
    expect(serialized).not.toBeNull();
    // Serializes directly from exploredCells without stalling on ctx.getImageData()
    expect(sourceHarness.exploredCanvas.context.getImageData).not.toHaveBeenCalled();

    const targetHarness = makeFogHarness({ buildings: [innerBuilding] });
    expect(targetHarness.system.restoreExplored(serialized)).toBe(true);

    targetHarness.exploredCanvas.refresh.mockClear();
    targetHarness.exploredCanvas.context.arc.mockClear();

    // Building strictly inside already-restored territory triggers zero redundant stamps or GPU uploads
    targetHarness.system.update();
    expect(targetHarness.exploredCanvas.refresh).toHaveBeenCalledTimes(0);
    expect(targetHarness.exploredCanvas.context.arc).toHaveBeenCalledTimes(0);
    expect(targetHarness.system.getProfileSnapshot().exploredStamps).toBe(0);
    expect(targetHarness.system.getProfileSnapshot().exploredRefreshed).toBe(false);
  });

  it('reuses profile snapshot in place and skips redundant screenRT scale/position writes during constant-zoom pans', () => {
    const { system, scene, screenRT } = makeFogHarness();
    screenRT.setScale.mockClear();
    screenRT.setPosition.mockClear();

    const snapBefore = system.getProfileSnapshot();
    system.update();
    expect(system.getProfileSnapshot()).toBe(snapBefore);

    // At zoom 1, initial scale (4) and offset (0, 0) already match -> zero redundant RT transform calls
    expect(screenRT.setScale).not.toHaveBeenCalled();
    expect(screenRT.setPosition).not.toHaveBeenCalled();

    // Panning at constant zoom skips RT scale/position writes
    scene.cameras.main.scrollX += 200;
    system.update();
    expect(system.getProfileSnapshot()).toBe(snapBefore);
    expect(screenRT.setScale).not.toHaveBeenCalled();
    expect(screenRT.setPosition).not.toHaveBeenCalled();

    // Changing zoom triggers exactly one RT scale + position update
    scene.cameras.main.zoom = 0.5;
    system.update();
    expect(screenRT.setScale).toHaveBeenCalledTimes(1);
    expect(screenRT.setPosition).toHaveBeenCalledTimes(1);
  });

  it('destroys all owned Phaser GameObjects and guards post-destroy update() calls', () => {
    const { system, screenRT, visionBrush, fogCloudLayer, exploredImage, exploredCanvas } = makeFogHarness();

    system.destroy();
    expect(screenRT.destroy).toHaveBeenCalledTimes(1);
    expect(exploredCanvas.destroy).toHaveBeenCalledTimes(1);
    expect(visionBrush.destroy).toHaveBeenCalledTimes(1);
    expect(fogCloudLayer.destroy).toHaveBeenCalledTimes(1);
    expect(exploredImage.destroy).toHaveBeenCalledTimes(1);

    // Idempotent second destroy and post-destroy update() are safe no-ops
    screenRT.clear.mockClear();
    system.destroy();
    system.update();
    expect(screenRT.destroy).toHaveBeenCalledTimes(1);
    expect(screenRT.clear).not.toHaveBeenCalled();
  });

  it('deduplicates clustered vision erases in the same 24px iso cell while allowing larger-radius reveals (#799)', () => {
    const cluster = [
      { x: 100, y: 100, unitType: UnitType.HOPLITE, getData: (k: string) => (k === 'owner' ? 0 : undefined) },
      { x: 102, y: 101, unitType: UnitType.HOPLITE, getData: (k: string) => (k === 'owner' ? 0 : undefined) },
      { x: 104, y: 102, unitType: UnitType.HOPLITE, getData: (k: string) => (k === 'owner' ? 0 : undefined) },
      { x: 103, y: 101, unitType: UnitType.HOPLITE, getData: (k: string) => (k === 'owner' ? 0 : undefined) },
    ];
    const wideBuilding = {
      x: 100,
      y: 100,
      getData: (k: string) => (k === 'owner' ? 0 : k === 'def' ? { territoryRadius: 320 } : undefined),
    };

    const { system, screenRT, visionBrush } = makeFogHarness({
      units: cluster,
      buildings: [wideBuilding],
    });

    system.update();

    // 4 stacked hoplites collapse to 1 erase, plus 1 wider erase for the building in the same cell = 2 total
    expect(system.getProfileSnapshot().eraseCalls).toBe(2);
    const brushErases = screenRT.erase.mock.calls.filter(([obj]: [unknown]) => obj === visionBrush);
    expect(brushErases).toHaveLength(2);
  });

  it('caches static player-building forest/def lookups across repeated fog redraws and invalidates if moved (#799)', () => {
    const inForestSpy = vi.fn(() => false);
    const getDataSpy = vi.fn((k: string) => (k === 'owner' ? 0 : k === 'def' ? { visionRadius: 240 } : undefined));
    const building = { x: 200, y: 200, getData: getDataSpy };

    const { system } = makeFogHarness({
      buildings: [building],
      inForest: inForestSpy,
    });

    system.update();
    expect(inForestSpy).toHaveBeenCalledTimes(1);
    const defCallsAfterFirst = getDataSpy.mock.calls.filter(([k]) => k === 'def').length;
    expect(defCallsAfterFirst).toBe(1);

    // Subsequent redraws hit the static building vision cache
    system.update();
    system.update();
    expect(inForestSpy).toHaveBeenCalledTimes(1);
    expect(getDataSpy.mock.calls.filter(([k]) => k === 'def').length).toBe(1);

    // Moving the building invalidates the cache entry
    building.x = 300;
    system.update();
    expect(inForestSpy).toHaveBeenCalledTimes(2);
    expect(getDataSpy.mock.calls.filter(([k]) => k === 'def').length).toBe(2);
  });

  it('subscribes to scene SHUTDOWN for automatic idempotent destroy() cleanup (#799)', () => {
    const { scene, screenRT } = makeFogHarness();

    expect(scene.events.once).toHaveBeenCalledWith('shutdown', expect.any(Function), expect.anything());
    const shutdownCall = scene.events.once.mock.calls.find(([ev]: [string]) => ev === 'shutdown');
    const [_, handler, ctx] = shutdownCall;

    handler.call(ctx);
    expect(screenRT.destroy).toHaveBeenCalledTimes(1);
    expect(scene.events.off).toHaveBeenCalledWith('shutdown', handler, ctx);

    // Calling again is an idempotent no-op
    handler.call(ctx);
    expect(screenRT.destroy).toHaveBeenCalledTimes(1);
  });

  it('guards non-positive/non-finite camera zoom and viewport dimensions without corrupting screenRT', () => {
    const { system, scene, screenRT } = makeFogHarness();
    screenRT.clear.mockClear();
    screenRT.setScale.mockClear();
    screenRT.setPosition.mockClear();

    scene.cameras.main.zoom = 0;
    system.update();
    scene.cameras.main.zoom = Number.NaN;
    system.update();
    scene.cameras.main.zoom = 1;
    scene.cameras.main.width = 0;
    system.update();
    scene.cameras.main.width = 1280;
    scene.cameras.main.height = Number.NaN;
    system.update();

    expect(screenRT.clear).not.toHaveBeenCalled();
    expect(screenRT.setScale).not.toHaveBeenCalled();
    expect(screenRT.setPosition).not.toHaveBeenCalled();
  });

  it('clamps zero/non-finite resize dimensions to at least 1px and triggers immediate redraw on next POST_UPDATE', () => {
    const { scene, system, screenRT } = makeFogHarness();
    system.update();
    screenRT.clear.mockClear();

    const resizeCall = scene.scale.on.mock.calls.find(([ev]: [string]) => ev === 'resize');
    const postUpdateCall = scene.events.on.mock.calls.find(([ev]: [string]) => ev === 'postupdate');
    expect(resizeCall).toBeDefined();
    expect(postUpdateCall).toBeDefined();

    // Simulate zero/non-finite resize (e.g., minimized tab)
    scene.scale.width = 0;
    scene.scale.height = Number.NaN;
    resizeCall[1].call(resizeCall[2]);

    const lastRtArgs = scene.add.renderTexture.mock.calls[scene.add.renderTexture.mock.calls.length - 1];
    expect(lastRtArgs[2]).toBe(1);
    expect(lastRtArgs[3]).toBe(1);

    // Next POST_UPDATE repaints immediately even though camera scroll/zoom did not change
    postUpdateCall[1].call(postUpdateCall[2]);
    expect(screenRT.clear).toHaveBeenCalledTimes(1);
  });

  it('skips deactivated units/buildings, rejects non-finite worldRadius, and guards restoreExplored() after destroy()', () => {
    const inactiveUnit = {
      x: 100,
      y: 100,
      active: false,
      unitType: UnitType.HOPLITE,
      getData: (k: string) => (k === 'owner' ? 0 : undefined),
    };
    const inactiveBuilding = {
      x: 200,
      y: 200,
      active: false,
      getData: (k: string) => (k === 'owner' ? 0 : k === 'def' ? { visionRadius: 300 } : undefined),
    };

    const { system, exploredCanvas } = makeFogHarness({
      units: [inactiveUnit],
      buildings: [inactiveBuilding],
    });

    system.update();
    expect(system.getProfileSnapshot().eraseCalls).toBe(0);

    // Direct guard check on revealVision for NaN / Infinity worldRadius
    const revealVision = (system as any).revealVision.bind(system);
    expect(revealVision(0, 0, Number.NaN, -500, 500, -500, 500)).toBe(false);
    expect(revealVision(0, 0, Number.POSITIVE_INFINITY, -500, 500, -500, 500)).toBe(false);

    const payload = system.serializeExplored();
    system.destroy();
    exploredCanvas.context.putImageData.mockClear();
    expect(system.restoreExplored(payload)).toBe(false);
    expect(exploredCanvas.context.putImageData).not.toHaveBeenCalled();
  });

  it('guards non-finite camera scroll, prototype unitType vision lookups, and non-finite entity coordinates', () => {
    const inForestSpy = vi.fn(() => false);
    const protoUnit = {
      x: 100,
      y: 100,
      active: true,
      unitType: 'toString' as unknown as UnitType,
      getData: (k: string) => (k === 'owner' ? 0 : undefined),
    };
    const nanUnit = {
      x: Number.NaN,
      y: 100,
      active: true,
      unitType: UnitType.HOPLITE,
      getData: (k: string) => (k === 'owner' ? 0 : undefined),
    };
    const nanBuilding = {
      x: Number.NaN,
      y: 200,
      active: true,
      getData: (k: string) => (k === 'owner' ? 0 : k === 'def' ? { visionRadius: 300 } : undefined),
    };

    const { system, scene, screenRT } = makeFogHarness({
      units: [null, protoUnit, nanUnit],
      buildings: [undefined, nanBuilding],
      inForest: inForestSpy,
    });
    screenRT.clear.mockClear();

    // Non-finite camera scroll must bail out without corrupting screenRT
    scene.cameras.main.scrollX = Number.NaN;
    system.update();
    scene.cameras.main.scrollX = 0;
    scene.cameras.main.scrollY = Number.POSITIVE_INFINITY;
    system.update();
    expect(screenRT.clear).not.toHaveBeenCalled();

    // Restore valid scroll: protoUnit falls back cleanly to finite default vision (150),
    // while null/NaN entities are skipped before terrainSystem.isForestAt() is queried
    scene.cameras.main.scrollY = 0;
    system.update();
    expect(screenRT.clear).toHaveBeenCalledTimes(1);
    expect(inForestSpy).toHaveBeenCalledTimes(1);
    expect(inForestSpy).toHaveBeenCalledWith(100, 100);
    expect(system.getProfileSnapshot().eraseCalls).toBe(1);
  });
});
