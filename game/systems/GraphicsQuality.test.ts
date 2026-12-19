import { describe, expect, it, vi } from 'vitest';
import { GraphicsQualityController, detectRendererName } from './GraphicsQualityController';
import {
  GRAPHICS_QUALITY_STORAGE_KEY,
  LowFrameRateWatch,
  currentGraphicsQualityStatus,
  loadGraphicsQualitySetting,
  publishGraphicsQualityStatus,
  resolveGraphicsQuality,
  subscribeGraphicsQualityStatus,
  type GraphicsQualitySetting,
} from './graphicsQuality';

const GPU = 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0)';
const SWIFTSHADER = 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)';

function makeTarget() {
  return {
    setPostFXEnabled: vi.fn(),
    setWaterSurfaceEnabled: vi.fn(),
    notify: vi.fn(),
  };
}

function memoryStorage(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return {
    data,
    getItem: (key: string) => data[key] ?? null,
    setItem: (key: string, value: string) => { data[key] = value; },
  };
}

/** Feeds frames at a fixed rate and reports when the watch fires (ms since start), or null. */
function runFrames(watch: LowFrameRateWatch, fps: number, durationMs: number, start = 0): number | null {
  const step = 1000 / fps;
  for (let t = start; t <= start + durationMs; t += step) {
    if (watch.sample(t)) return t - start;
  }
  return null;
}

describe('graphics quality resolution', () => {
  it('auto picks low on software rasterisers and the canvas fallback, high on real GPUs', () => {
    expect(resolveGraphicsQuality('auto', SWIFTSHADER)).toMatchObject({ level: 'low', reason: 'software-renderer' });
    expect(resolveGraphicsQuality('auto', 'llvmpipe (LLVM 15.0.7, 256 bits)').level).toBe('low');
    expect(resolveGraphicsQuality('auto', null).level).toBe('low');
    expect(resolveGraphicsQuality('auto', GPU)).toMatchObject({ level: 'high', reason: 'default' });
  });

  it('an explicit player choice wins over hardware detection', () => {
    expect(resolveGraphicsQuality('high', SWIFTSHADER)).toMatchObject({ level: 'high', reason: 'player-choice' });
    expect(resolveGraphicsQuality('low', GPU)).toMatchObject({ level: 'low', reason: 'player-choice' });
  });

  it('loads the stored choice, lets a URL override it, and ignores garbage', () => {
    expect(loadGraphicsQualitySetting(memoryStorage(), '')).toBe('auto');
    expect(loadGraphicsQualitySetting(memoryStorage({ [GRAPHICS_QUALITY_STORAGE_KEY]: 'low' }), '')).toBe('low');
    expect(loadGraphicsQualitySetting(memoryStorage({ [GRAPHICS_QUALITY_STORAGE_KEY]: 'ultra' }), '')).toBe('auto');
    expect(loadGraphicsQualitySetting(memoryStorage({ [GRAPHICS_QUALITY_STORAGE_KEY]: 'low' }), '?graphics=high')).toBe('high');
    const throwing = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    expect(loadGraphicsQualitySetting(throwing, '')).toBe('auto');
  });

  it('reads the unmasked WebGL renderer and treats a missing GL context as canvas', () => {
    const gl = {
      getExtension: () => ({ UNMASKED_RENDERER_WEBGL: 0x9246 }),
      getParameter: (p: number) => (p === 0x9246 ? SWIFTSHADER : 'WebKit WebGL'),
      RENDERER: 0x1f01,
    };
    expect(detectRendererName({ gl })).toBe(SWIFTSHADER);
    expect(detectRendererName({})).toBeNull();
  });
});

describe('LowFrameRateWatch', () => {
  it('fires once after sustained low FPS, past the startup grace period', () => {
    const watch = new LowFrameRateWatch();
    const firedAt = runFrames(watch, 2, 30_000);
    expect(firedAt).not.toBeNull();
    expect(firedAt!).toBeGreaterThanOrEqual(LowFrameRateWatch.GRACE_MS + LowFrameRateWatch.WINDOW_MS * LowFrameRateWatch.POOR_WINDOWS_TO_TRIGGER);
    expect(firedAt!).toBeLessThan(15_000);
    expect(runFrames(watch, 2, 30_000, 31_000)).toBeNull();
  });

  it('never fires at playable frame rates', () => {
    expect(runFrames(new LowFrameRateWatch(), 30, 60_000)).toBeNull();
  });

  it('a short hitch between good windows does not accumulate into a downgrade', () => {
    const watch = new LowFrameRateWatch();
    let t = 0;
    for (let cycle = 0; cycle < 10; cycle++) {
      // 4 s of 2 fps then 4 s of 60 fps — never three poor windows in a row.
      for (const [fps, ms] of [[2, 4000], [60, 4000]] as const) {
        const step = 1000 / fps;
        const end = t + ms;
        for (; t < end; t += step) expect(watch.sample(t)).toBe(false);
      }
    }
  });

  it('restarts its measurement while the tab is hidden', () => {
    const watch = new LowFrameRateWatch();
    let t = 0;
    for (; t < 10_000; t += 500) {
      expect(watch.sample(t, t > 6_000 && t < 9_000)).toBe(false);
    }
  });

  it('ignores non-finite timestamps and recovers cleanly from backward clock jumps', () => {
    const watch = new LowFrameRateWatch();
    expect(watch.sample(Number.NaN)).toBe(false);
    expect(watch.sample(Number.POSITIVE_INFINITY)).toBe(false);
    expect(watch.sample(10_000)).toBe(false);
    // Clock jumps backward to 1_000 -> should restart grace/window cleanly and still fire on sustained low FPS
    const firedAt = runFrames(watch, 2, 20_000, 1_000);
    expect(firedAt).not.toBeNull();
  });
});

describe('GraphicsQualityController', () => {
  it('applies the low profile at start on a software renderer and tells the HUD why', () => {
    const target = makeTarget();
    new GraphicsQualityController(target, SWIFTSHADER, 'auto');
    expect(target.setPostFXEnabled).toHaveBeenLastCalledWith(false);
    expect(target.setWaterSurfaceEnabled).toHaveBeenLastCalledWith(false);
    expect(currentGraphicsQualityStatus()).toEqual({ setting: 'auto', level: 'low', reason: 'software-renderer' });
    expect(target.notify).not.toHaveBeenCalled();
  });

  it('auto steps down once during sustained low FPS on a GPU and notifies the player', () => {
    const target = makeTarget();
    const controller = new GraphicsQualityController(target, GPU, 'auto');
    expect(target.setPostFXEnabled).toHaveBeenLastCalledWith(true);

    for (let t = 0; t < 20_000; t += 500) controller.update(t, false);

    expect(controller.getStatus()).toEqual({ setting: 'auto', level: 'low', reason: 'low-frame-rate' });
    expect(target.setPostFXEnabled).toHaveBeenLastCalledWith(false);
    expect(target.setWaterSurfaceEnabled).toHaveBeenLastCalledWith(false);
    expect(target.notify).toHaveBeenCalledTimes(1);
  });

  it('rearms low-FPS protection when the player switches back to Auto after a previous step-down', () => {
    const target = makeTarget();
    const controller = new GraphicsQualityController(target, GPU, 'auto');

    // First sustained low-FPS period steps down to low
    for (let t = 0; t < 20_000; t += 500) controller.update(t, false);
    expect(controller.getStatus()).toEqual({ setting: 'auto', level: 'low', reason: 'low-frame-rate' });
    expect(target.notify).toHaveBeenCalledTimes(1);

    // Player switches to High then back to Auto -> watch must rearm so sustained low FPS steps down again
    controller.setSetting('high');
    controller.setSetting('auto');
    expect(controller.getStatus()).toEqual({ setting: 'auto', level: 'high', reason: 'default' });

    for (let t = 30_000; t < 50_000; t += 500) controller.update(t, false);
    expect(controller.getStatus()).toEqual({ setting: 'auto', level: 'low', reason: 'low-frame-rate' });
    expect(target.notify).toHaveBeenCalledTimes(2);
  });

  it('ignores invalid settings and avoids redundant apply/HUD notifications on no-op changes', () => {
    const target = makeTarget();
    const controller = new GraphicsQualityController(target, GPU, 'high');
    const listener = vi.fn();
    const unsub = subscribeGraphicsQualityStatus(listener);

    target.setPostFXEnabled.mockClear();
    target.setWaterSurfaceEnabled.mockClear();

    controller.setSetting('ultra' as unknown as GraphicsQualitySetting);
    controller.setSetting('high');
    expect(controller.getStatus()).toEqual({ setting: 'high', level: 'high', reason: 'player-choice' });
    expect(target.setPostFXEnabled).not.toHaveBeenCalled();
    expect(target.setWaterSurfaceEnabled).not.toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalled();

    publishGraphicsQualityStatus({ setting: 'high', level: 'high', reason: 'player-choice' });
    expect(listener).not.toHaveBeenCalled();

    controller.setSetting('low');
    expect(listener).toHaveBeenCalledTimes(1);
    unsub();
  });

  it('never overrides an explicit High choice, however slow the frames', () => {
    const target = makeTarget();
    const controller = new GraphicsQualityController(target, GPU, 'high');
    for (let t = 0; t < 30_000; t += 500) controller.update(t, false);
    expect(controller.getStatus().level).toBe('high');
    expect(target.notify).not.toHaveBeenCalled();
  });

  it('a player switching back to High restores effects', () => {
    const target = makeTarget();
    const controller = new GraphicsQualityController(target, SWIFTSHADER, 'auto');
    controller.setSetting('high');
    expect(controller.getStatus()).toEqual({ setting: 'high', level: 'high', reason: 'player-choice' });
    expect(target.setPostFXEnabled).toHaveBeenLastCalledWith(true);
    expect(target.setWaterSurfaceEnabled).toHaveBeenLastCalledWith(true);
  });
});
