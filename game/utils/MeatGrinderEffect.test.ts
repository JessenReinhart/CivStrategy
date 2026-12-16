import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import type Phaser from 'phaser';
import {
  computeClashShakeIntensity,
  resetMeatGrinderState,
  triggerMeatGrinder,
} from './MeatGrinderEffect';

interface MockEmitter {
  active: boolean;
  scene: unknown;
  setDepth: ReturnType<typeof vi.fn>;
  explode: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
}

interface MockTimer {
  remove: ReturnType<typeof vi.fn>;
  fire: () => void;
}

function createMockScene(options: { hasSmokeTexture?: boolean; bloomIntensity?: number } = {}) {
  const shutdownListeners = new Set<() => void>();
  const createdEmitters: MockEmitter[] = [];
  const createdTimers: MockTimer[] = [];

  const scene = {
    bloomIntensity: options.bloomIntensity ?? 1.0,
    events: {
      once: vi.fn((event: string, fn: () => void) => {
        if (event === 'shutdown') shutdownListeners.add(fn);
      }),
      off: vi.fn((event: string, fn: () => void) => {
        if (event === 'shutdown') shutdownListeners.delete(fn);
      }),
      emitShutdown: () => {
        const snapshot = [...shutdownListeners];
        shutdownListeners.clear();
        for (const fn of snapshot) fn();
      },
    },
    cameras: {
      main: {
        scrollX: 0,
        scrollY: 0,
        width: 800,
        height: 600,
        shake: vi.fn(),
      },
    },
    textures: {
      exists: vi.fn((key: string) => (options.hasSmokeTexture ?? true) && key === 'smoke'),
    },
    add: {
      particles: vi.fn(() => {
        const emitter: MockEmitter = {
          active: true,
          scene,
          setDepth: vi.fn(),
          explode: vi.fn(),
          destroy: vi.fn(() => {
            emitter.active = false;
            emitter.scene = undefined;
          }),
        };
        createdEmitters.push(emitter);
        return emitter;
      }),
    },
    time: {
      delayedCall: vi.fn((_delay: number, cb: () => void) => {
        let cancelled = false;
        const timer: MockTimer = {
          remove: vi.fn(() => {
            cancelled = true;
          }),
          fire: () => {
            if (!cancelled) cb();
          },
        };
        createdTimers.push(timer);
        return timer;
      }),
    },
    atmosphericSystem: {
      setBloomIntensity: vi.fn(),
    },
    proceduralSound: {
      playSwordClash: vi.fn(),
    },
  };

  return { scene, createdEmitters, createdTimers, shutdownListeners };
}

describe('MeatGrinderEffect (#789)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('attenuates camera shake intensity smoothly with distance and clamps out-of-range values', () => {
    expect(computeClashShakeIntensity(0)).toBeCloseTo(0.0045, 6);
    expect(computeClashShakeIntensity(250)).toBeCloseTo(0.00285, 6);
    expect(computeClashShakeIntensity(500)).toBe(0);
    expect(computeClashShakeIntensity(700)).toBe(0);
    expect(computeClashShakeIntensity(-10)).toBe(0);
    expect(computeClashShakeIntensity(Number.NaN)).toBe(0);
  });

  it('pools dust & spark emitters across clashes and throttles visuals while keeping clash audio', () => {
    const { scene, createdEmitters } = createMockScene();
    const phaserScene = scene as unknown as Phaser.Scene;

    // First clash creates 2 emitters (dust + sparks) and triggers shake, bloom, audio
    triggerMeatGrinder(phaserScene, 400, 100);
    expect(scene.add.particles).toHaveBeenCalledTimes(2);
    expect(createdEmitters[0].explode).toHaveBeenCalledTimes(1);
    expect(createdEmitters[1].explode).toHaveBeenCalledTimes(1);
    expect(scene.cameras.main.shake).toHaveBeenCalledTimes(1);
    expect(scene.proceduralSound.playSwordClash).toHaveBeenCalledTimes(1);

    // Within 400ms cooldown: audio still fires, visuals/shake do not stack
    vi.advanceTimersByTime(150);
    triggerMeatGrinder(phaserScene, 400, 100);
    expect(scene.add.particles).toHaveBeenCalledTimes(2);
    expect(createdEmitters[0].explode).toHaveBeenCalledTimes(1);
    expect(scene.cameras.main.shake).toHaveBeenCalledTimes(1);
    expect(scene.proceduralSound.playSwordClash).toHaveBeenCalledTimes(2);

    // After 400ms cooldown: reuses existing emitters without allocating new ones
    vi.advanceTimersByTime(300);
    triggerMeatGrinder(phaserScene, 410, 110);
    expect(scene.add.particles).toHaveBeenCalledTimes(2);
    expect(createdEmitters[0].explode).toHaveBeenCalledTimes(2);
    expect(createdEmitters[1].explode).toHaveBeenCalledTimes(2);

    resetMeatGrinderState(phaserScene);
  });

  it('recreates emitters cleanly if an existing emitter was destroyed externally', () => {
    const { scene, createdEmitters } = createMockScene();
    const phaserScene = scene as unknown as Phaser.Scene;

    triggerMeatGrinder(phaserScene, 400, 100);
    expect(createdEmitters).toHaveLength(2);

    // Simulate Phaser destroying GameObjects externally before state reset
    createdEmitters[0].destroy();
    createdEmitters[1].destroy();

    vi.advanceTimersByTime(500);
    triggerMeatGrinder(phaserScene, 400, 100);
    expect(createdEmitters).toHaveLength(4);
    expect(createdEmitters[2].explode).toHaveBeenCalledTimes(1);
    expect(createdEmitters[3].explode).toHaveBeenCalledTimes(1);

    resetMeatGrinderState(phaserScene);
  });

  it('cleans up emitters, cancels pending bloom timer, and resets bloom guard on scene SHUTDOWN', () => {
    const { scene, createdEmitters, createdTimers } = createMockScene({ bloomIntensity: 1.2 });
    const phaserScene = scene as unknown as Phaser.Scene;

    triggerMeatGrinder(phaserScene, 400, 100);
    expect(scene.atmosphericSystem.setBloomIntensity).toHaveBeenCalledWith(1.5);
    expect(createdTimers).toHaveLength(1);

    // Scene shuts down mid-bloom-pulse (within 600ms)
    scene.events.emitShutdown();
    expect(createdTimers[0].remove).toHaveBeenCalledWith(false);
    expect(createdEmitters[0].destroy).toHaveBeenCalledTimes(1);
    expect(createdEmitters[1].destroy).toHaveBeenCalledTimes(1);

    // Even if a stale timer callback fires after shutdown, it does not touch atmosphericSystem
    scene.atmosphericSystem.setBloomIntensity.mockClear();
    createdTimers[0].fire();
    expect(scene.atmosphericSystem.setBloomIntensity).not.toHaveBeenCalled();

    // After scene restart (same scene object reused), clash VFX & bloom pulse work immediately
    triggerMeatGrinder(phaserScene, 400, 100);
    expect(createdEmitters).toHaveLength(4);
    expect(createdEmitters[2].explode).toHaveBeenCalledTimes(1);
    expect(scene.atmosphericSystem.setBloomIntensity).toHaveBeenCalledWith(1.5);

    resetMeatGrinderState(phaserScene);
  });
});
