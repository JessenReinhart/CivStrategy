import { describe, expect, it } from 'vitest';
import {
    CAMERA_PAN_DAMPING_PER_SEC,
    CAMERA_WHEEL_ZOOM_RATE,
    CAMERA_ZOOM_DAMPING_PER_SEC,
    CAMERA_ZOOM_MAX,
    CAMERA_ZOOM_MIN,
    damp,
    dampFactor,
    dampZoom,
    nextZoomTarget,
    scrollForZoomStep,
} from './CameraSmoothing';

describe('CameraSmoothing', () => {
    it('damps a value toward the target without overshooting', () => {
        let value = 0;
        for (let i = 0; i < 600; i++) value = damp(value, 100, CAMERA_PAN_DAMPING_PER_SEC, 16.7);
        expect(value).toBeGreaterThan(99.9);
        expect(value).toBeLessThanOrEqual(100);
    });

    it('is frame-rate independent: many small steps match one big step', () => {
        let stepped = 0;
        for (let i = 0; i < 100; i++) stepped = damp(stepped, 100, 5, 10);
        const single = damp(0, 100, 5, 1000);
        expect(stepped).toBeCloseTo(single, 8);
    });

    it('treats negative or zero delta as no time passing', () => {
        expect(damp(10, 100, 5, 0)).toBe(10);
        expect(damp(10, 100, 5, -16)).toBe(10);
    });

    it('damps zoom in log space so equal steps feel equal at any level', () => {
        // One 16.7ms tick covers the same *fraction* of remaining log-zoom
        // whether zoomed in or out.
        const near = dampZoom(0.5, 1.0, 16.7) / 0.5;
        const far = dampZoom(1.0, 2.0, 16.7) / 1.0;
        expect(near).toBeCloseTo(far, 10);
    });

    it('settles zoom to rest instead of jittering around the target', () => {
        let zoom = 0.5;
        for (let i = 0; i < 600; i++) zoom = dampZoom(zoom, 2.0, 16.7);
        expect(zoom).toBeGreaterThan(1.999);
        expect(zoom).toBeLessThanOrEqual(2.0);
    });

    it('scales wheel targets multiplicatively and clamps them', () => {
        expect(nextZoomTarget(1, 100)).toBeLessThan(1);
        expect(nextZoomTarget(1, -100)).toBeGreaterThan(1);
        expect(nextZoomTarget(1, 100)).toBeCloseTo(Math.exp(-100 * CAMERA_WHEEL_ZOOM_RATE), 10);
        expect(nextZoomTarget(CAMERA_ZOOM_MAX, -10000)).toBe(CAMERA_ZOOM_MAX);
        expect(nextZoomTarget(CAMERA_ZOOM_MIN, 10000)).toBe(CAMERA_ZOOM_MIN);
    });

    it('clamps a base zoom outside the wheel limits (e.g. scripted overview zoom)', () => {
        expect(nextZoomTarget(0.35, -100)).toBe(CAMERA_ZOOM_MIN);
    });

    it('keeps the world point under the cursor fixed while zooming', () => {
        // Unrotated Phaser camera: W = scroll + half + (s - half) / zoom.
        const worldAt = (scroll: number, screen: number, half: number, zoom: number) =>
            scroll + half + (screen - half) / zoom;

        const scroll = 120;
        const half = 400;
        const screen = 640; // cursor right of centre
        const fromZoom = 1;
        const toZoom = 1.5;

        const stepped = scrollForZoomStep(scroll, scroll, screen, screen, half * 2, 300, fromZoom, toZoom);
        expect(worldAt(stepped.x, screen, half, toZoom)).toBeCloseTo(worldAt(scroll, screen, half, fromZoom), 9);
    });

    it('leaves scroll untouched when zooming at the screen centre', () => {
        const stepped = scrollForZoomStep(120, 80, 400, 150, 800, 300, 1, 1.5);
        expect(stepped.x).toBeCloseTo(120, 10);
        expect(stepped.y).toBeCloseTo(80, 10);
    });

    it('zooms back up smoothly from a scripted zoom below the wheel minimum', () => {
        let zoom = 0.35;
        for (let i = 0; i < 300; i++) zoom = dampZoom(zoom, nextZoomTarget(zoom, -300), 16.7);
        expect(zoom).toBeGreaterThan(0.6);
        expect(zoom).toBeLessThanOrEqual(CAMERA_ZOOM_MAX);
    });

    it('uses the configured zoom damping rate', () => {
        expect(dampZoom(1, 2, 16.7)).toBeCloseTo(
            Math.exp(Math.log(1) + (Math.log(2) - Math.log(1)) * (1 - Math.exp(-CAMERA_ZOOM_DAMPING_PER_SEC * 16.7 / 1000))),
            10,
        );
    });

    it('guards non-finite deltas, rates, wheel deltas, zoom, and scroll inputs without returning NaN', () => {
        expect(dampFactor(Number.NaN, 16.7)).toBe(1);
        expect(dampFactor(-5, 16.7)).toBe(1);
        expect(dampFactor(10, Number.NaN)).toBe(1);

        expect(damp(10, 100, 10, Number.NaN)).toBe(10);
        expect(damp(Number.NaN, 100, 10, 16.7)).toBe(100);
        expect(damp(10, Number.NaN, 10, 16.7)).toBe(10);

        expect(dampZoom(1, 1.5, Number.NaN)).toBeCloseTo(1, 10);
        expect(dampZoom(Number.NaN, 1.5, 16.7)).toBe(1.5);
        expect(dampZoom(1, Number.NaN, 16.7)).toBeCloseTo(1, 10);

        expect(nextZoomTarget(1.2, Number.NaN)).toBe(1.2);
        expect(nextZoomTarget(Number.NaN, Number.NaN)).toBe(1);
        expect(nextZoomTarget(Number.NaN, -100)).toBeGreaterThan(1);

        expect(scrollForZoomStep(120, 80, Number.NaN, 150, 800, 300, 1, 1.5)).toEqual({ x: 120, y: 80 });
        expect(scrollForZoomStep(Number.NaN, 80, 400, 150, 800, 300, 1, Number.NaN)).toEqual({ x: 0, y: 80 });
    });
});
