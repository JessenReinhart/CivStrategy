import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
    default: {
        Math: {
            Vector2: class Vector2 {
                constructor(public x = 0, public y = 0) {}
                set(x: number, y: number) { this.x = x; this.y = y; return this; }
            },
        },
        Scenes: { Events: { SHUTDOWN: 'shutdown' } },
    },
}));

vi.mock('../MainScene', () => ({ MainScene: class MainScene {} }));

import { InputManager } from './InputManager';
import { CAMERA_ZOOM_MAX, CAMERA_ZOOM_MIN } from './CameraSmoothing';
import { ControlGroupRegistry } from './controlGroups';

type FakeCamera = {
    zoom: number;
    scrollX: number;
    scrollY: number;
    width: number;
    height: number;
    setZoom: (z: number) => void;
    centerOn: ReturnType<typeof vi.fn>;
    pan?: ReturnType<typeof vi.fn>;
    panEffect?: { isRunning: boolean; reset: ReturnType<typeof vi.fn> };
};

function makeManager(camera: FakeCamera, keys?: {
    left?: { isDown: boolean }; right?: { isDown: boolean };
    up?: { isDown: boolean }; down?: { isDown: boolean };
}) {
    const key = (down: boolean) => ({ isDown: down });
    const scene = {
        game: { events: { emit: vi.fn() } },
        cameras: { main: camera },
        cursors: {
            left: keys?.left ?? key(false), right: keys?.right ?? key(false),
            up: keys?.up ?? key(false), down: keys?.down ?? key(false),
        },
        wasd: { A: key(false), D: key(false), W: key(false), S: key(false) },
    };
    const manager = Object.create(InputManager.prototype) as InputManager;
    Object.defineProperty(manager, 'scene', { value: scene });
    manager.selectedUnits = [];
    manager.selectedBuilding = null;
    return manager;
}

function makeCamera(overrides: Partial<FakeCamera> = {}): FakeCamera {
    const camera: FakeCamera = {
        zoom: 1,
        scrollX: 0,
        scrollY: 0,
        width: 800,
        height: 600,
        setZoom(z: number) { camera.zoom = z; },
        centerOn: vi.fn(),
        ...overrides,
    };
    return camera;
}

const zoomOf = (manager: InputManager) =>
    (manager as unknown as { context: { scene: { cameras: { main: FakeCamera } } } }).context.scene.cameras.main;

describe('InputManager smoothed camera', () => {
    it('wheel zoom eases toward the target over several frames instead of snapping', () => {
        const camera = makeCamera();
        const manager = makeManager(camera);
        (manager as unknown as { handleZoom(d: number, x: number, y: number): void }).handleZoom(-120, 400, 300);

        manager.update(16);
        expect(camera.zoom).toBeGreaterThan(1);
        expect(camera.zoom).toBeLessThan(1.2); // target ~1.197, not reached in one frame

        for (let i = 0; i < 300; i++) manager.update(16);
        expect(camera.zoom).toBeCloseTo(Math.exp(120 * 0.0015), 2);
    });

    it('wheel zoom clamps at the configured limits', () => {
        const camera = makeCamera();
        const manager = makeManager(camera);
        const handleZoom = (manager as unknown as { handleZoom(d: number, x?: number, y?: number): void }).handleZoom.bind(manager);
        handleZoom(-100000);
        for (let i = 0; i < 600; i++) manager.update(16);
        expect(camera.zoom).toBe(CAMERA_ZOOM_MAX);

        handleZoom(100000);
        for (let i = 0; i < 600; i++) manager.update(16);
        expect(camera.zoom).toBe(CAMERA_ZOOM_MIN);
    });

    it('keeps the world point under the cursor fixed while the zoom eases', () => {
        const camera = makeCamera({ scrollX: 100, scrollY: 50 });
        const manager = makeManager(camera);
        const cursorX = 640;
        const cursorY = 480;
        const worldUnderCursor = () => ({
            x: camera.scrollX + camera.width / 2 + (cursorX - camera.width / 2) / camera.zoom,
            y: camera.scrollY + camera.height / 2 + (cursorY - camera.height / 2) / camera.zoom,
        });
        const before = worldUnderCursor();

        (manager as unknown as { handleZoom(d: number, x: number, y: number): void }).handleZoom(-240, cursorX, cursorY);
        for (let i = 0; i < 40; i++) {
            manager.update(16);
            const now = worldUnderCursor();
            expect(now.x).toBeCloseTo(before.x, 6);
            expect(now.y).toBeCloseTo(before.y, 6);
        }
    });

    it('keyboard pan ramps up gradually and glides to rest after release', () => {
        const keys = { right: { isDown: true } };
        const camera = makeCamera();
        const manager = makeManager(camera, keys);

        manager.update(16);
        const firstStep = camera.scrollX;
        expect(firstStep).toBeGreaterThan(0);
        expect(firstStep).toBeLessThan(16); // full speed would be 16px per frame

        manager.update(16);
        const secondStep = camera.scrollX - firstStep;
        expect(secondStep).toBeGreaterThan(firstStep); // accelerating

        for (let i = 0; i < 120; i++) manager.update(16);
        const cruiseStart = camera.scrollX;
        manager.update(16);
        expect(camera.scrollX - cruiseStart).toBeCloseTo(16, 0); // ~full speed

        keys.right.isDown = false;
        const releasedAt = camera.scrollX;
        manager.update(16);
        const glideStep = camera.scrollX - releasedAt;
        expect(glideStep).toBeGreaterThan(0);
        expect(glideStep).toBeLessThan(16); // decelerating, not a hard stop

        for (let i = 0; i < 600; i++) manager.update(16);
        const settled = camera.scrollX;
        manager.update(16);
        expect(camera.scrollX).toBe(settled); // fully at rest
        expect(settled).toBeGreaterThan(releasedAt);
    });

    it('focusCameraOn pans smoothly when the camera supports it, else centers instantly', () => {
        const pan = vi.fn();
        const camera = makeCamera({ pan });
        const manager = makeManager(camera);
        manager.focusCameraOn(500, 400);
        expect(pan).toHaveBeenCalledWith(500, 400, 450, 'Sine.easeInOut');
        expect(camera.centerOn).not.toHaveBeenCalled();

        const stubCamera = makeCamera();
        const stubManager = makeManager(stubCamera);
        stubManager.focusCameraOn(500, 400);
        expect(stubCamera.centerOn).toHaveBeenCalledWith(500, 400);
    });

    it('a running scripted pan owns the scroll until a key interrupts it', () => {
        const reset = vi.fn(() => { panEffect.isRunning = false; });
        const panEffect = { isRunning: true, reset };
        const camera = makeCamera({ panEffect });
        const keys = { right: { isDown: false } };
        const manager = makeManager(camera, keys);

        manager.update(16);
        expect(camera.scrollX).toBe(0); // scripted pan not fought

        keys.right.isDown = true;
        manager.update(16);
        expect(reset).toHaveBeenCalledOnce();
        expect(camera.scrollX).toBeGreaterThan(0); // manual input wins
    });

    it('cancelCameraMotion stops scripted pans and clears pending zoom', () => {
        const reset = vi.fn();
        const camera = makeCamera({ panEffect: { isRunning: true, reset } });
        const manager = makeManager(camera);
        (manager as unknown as { handleZoom(d: number): void }).handleZoom(-120);
        manager.cancelCameraMotion();
        expect(reset).toHaveBeenCalledOnce();
        manager.update(16);
        expect(camera.zoom).toBe(1); // pending zoom target discarded
        expect(zoomOf(manager).zoom).toBe(1);
    });

    it('short-circuits idle camera updates and prunes selection/control groups in place without allocations (#739)', () => {
        const setZoom = vi.fn();
        const camera = makeCamera({ setZoom });
        const manager = makeManager(camera);

        const u1 = { active: true, unitType: 'pikesman' };
        const u2 = { active: true, unitType: 'archer' };
        const selectedArr = [u1, u2];
        manager.selectedUnits = selectedArr as never;

        const registry = new ControlGroupRegistry<{ active: boolean; unitType: string }>();
        registry.assign(1, [u1, u2]);
        (manager as unknown as { controlGroups: typeof registry }).controlGroups = registry;
        const emitSpy = vi.spyOn(manager as unknown as { emitSelectionChanged(): void }, 'emitSelectionChanged').mockImplementation(() => undefined);
        const publishSpy = vi.spyOn(manager as unknown as { publishControlGroups(): void }, 'publishControlGroups').mockImplementation(() => undefined);

        // Steady-state idle frames: selectedUnits array identity is preserved, no events emitted, no camera zoom writes
        for (let i = 0; i < 10; i++) {
            manager.update(16);
        }
        expect(manager.selectedUnits).toBe(selectedArr);
        expect(manager.selectedUnits).toHaveLength(2);
        expect(emitSpy).not.toHaveBeenCalled();
        expect(publishSpy).not.toHaveBeenCalled();
        expect(setZoom).not.toHaveBeenCalled();

        // When u1 dies, both selectedUnits and control group slot 1 compact in place and emit once
        u1.active = false;
        manager.update(16);
        expect(manager.selectedUnits).toBe(selectedArr);
        expect(manager.selectedUnits).toEqual([u2]);
        expect(emitSpy).toHaveBeenCalledTimes(1);
        expect(publishSpy).toHaveBeenCalledTimes(1);
        expect(registry.summaries()).toEqual([{ slot: 1, count: 1, leadType: 'archer' }]);

        // Subsequent frame with remaining living unit does not re-emit
        manager.update(16);
        expect(emitSpy).toHaveBeenCalledTimes(1);
        expect(publishSpy).toHaveBeenCalledTimes(1);

        // When last unit dies, group slot 1 is removed cleanly
        u2.active = false;
        manager.update(16);
        expect(manager.selectedUnits).toHaveLength(0);
        expect(registry.summaries()).toEqual([]);
        expect(emitSpy).toHaveBeenCalledTimes(2);
        expect(publishSpy).toHaveBeenCalledTimes(2);
    });
});
