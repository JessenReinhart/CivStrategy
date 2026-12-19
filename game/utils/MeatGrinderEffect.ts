/**
 * MeatGrinderEffect - Grounded, tactical clash effect inspired by Total War.
 * Subtle dust, brief camera tremor, audio is the primary feedback.
 */

import type Phaser from 'phaser';
import { toIsoInto, type Point2D } from './iso';

const CLASH_COOLDOWN_MS = 400;
const CLASH_MAX_SHAKE_DISTANCE_PX = 500;
const CLASH_MAX_SHAKE_INTENSITY = 0.0045;
const CLASH_MIN_SHAKE_INTENSITY = 0.0012;

/**
 * R22: cooldown/bloom state and the two particle emitters are owned per-scene
 * (WeakMap) instead of leaking through module globals. Emitters are pooled so
 * repeated clashes reuse them instead of creating/destroying particle systems,
 * and cleaned up automatically on scene SHUTDOWN so restarted scenes never
 * inherit destroyed emitters or a stuck bloom-pulse flag.
 */
interface ClashEffectState {
    lastClashAt: number;
    bloomPulseActive: boolean;
    bloomBaseline: number | null;
    bloomPulseTimer: Phaser.Time.TimerEvent | null;
    dust: Phaser.GameObjects.Particles.ParticleEmitter | null;
    sparks: Phaser.GameObjects.Particles.ParticleEmitter | null;
    onShutdown: (() => void) | null;
}

const sceneStates = new WeakMap<Phaser.Scene, ClashEffectState>();
const isoScratch: Point2D = { x: 0, y: 0 };

function isEmitterAlive(
    emitter: Phaser.GameObjects.Particles.ParticleEmitter | null,
): emitter is Phaser.GameObjects.Particles.ParticleEmitter {
    return Boolean(emitter && emitter.active !== false && emitter.scene);
}

/**
 * Tear down cached clash particle emitters, pending bloom-pulse timers, and
 * shutdown listeners for a scene. Safe to call multiple times or on a scene
 * that never triggered a clash.
 */
export function resetMeatGrinderState(scene: Phaser.Scene | null | undefined): void {
    if (!scene) return;
    const state = sceneStates.get(scene);
    if (!state) return;

    sceneStates.delete(scene);

    if (state.onShutdown) {
        scene.events?.off?.('shutdown', state.onShutdown);
        state.onShutdown = null;
    }

    if (state.bloomPulseTimer) {
        state.bloomPulseTimer.remove?.(false);
        state.bloomPulseTimer = null;
    }
    if (state.bloomPulseActive && state.bloomBaseline !== null) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const anyScene = scene as any;
        anyScene.atmosphericSystem?.setBloomIntensity?.(state.bloomBaseline);
    }
    state.bloomPulseActive = false;
    state.bloomBaseline = null;
    state.lastClashAt = 0;

    if (isEmitterAlive(state.dust)) {
        state.dust.destroy?.();
    }
    state.dust = null;

    if (isEmitterAlive(state.sparks)) {
        state.sparks.destroy?.();
    }
    state.sparks = null;
}

function getClashState(scene: Phaser.Scene): ClashEffectState {
    let state = sceneStates.get(scene);
    if (!state) {
        const onShutdown = (): void => {
            resetMeatGrinderState(scene);
        };
        state = {
            lastClashAt: 0,
            bloomPulseActive: false,
            bloomBaseline: null,
            bloomPulseTimer: null,
            dust: null,
            sparks: null,
            onShutdown,
        };
        sceneStates.set(scene, state);
        scene.events?.once?.('shutdown', onShutdown);
    }
    return state;
}

/**
 * Compute distance-attenuated camera shake intensity for an isometric clash.
 * Returns 0 when the clash is outside maxDistancePx, or a smooth falloff
 * between CLASH_MIN_SHAKE_INTENSITY and CLASH_MAX_SHAKE_INTENSITY inside it.
 */
export function computeClashShakeIntensity(
    distancePx: number,
    maxDistancePx: number = CLASH_MAX_SHAKE_DISTANCE_PX,
): number {
    if (
        !Number.isFinite(distancePx)
        || !Number.isFinite(maxDistancePx)
        || distancePx < 0
        || maxDistancePx <= 0
        || distancePx >= maxDistancePx
    ) {
        return 0;
    }
    const proximity = 1 - distancePx / maxDistancePx;
    return CLASH_MIN_SHAKE_INTENSITY + (CLASH_MAX_SHAKE_INTENSITY - CLASH_MIN_SHAKE_INTENSITY) * proximity;
}

export function triggerMeatGrinder(scene: Phaser.Scene, worldX: number, worldY: number): void {
    if (!scene || !Number.isFinite(worldX) || !Number.isFinite(worldY)) return;

    const state = getClashState(scene);

    // Cooldown — only one clash per 400ms to prevent effect stacking
    const now = Date.now();
    if (now - state.lastClashAt < CLASH_COOLDOWN_MS) {
        // Still play the audio snippet since it's the primary feedback
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const s = scene as any;
        if (s.proceduralSound) s.proceduralSound.playSwordClash(worldX, worldY);
        return;
    }
    state.lastClashAt = now;

    const iso = toIsoInto(isoScratch, worldX, worldY);

    // 1. Distance-attenuated camera tremor — heavier at screen center, subtle near edges.
    // Prefer cam.worldView center so zoomed cameras measure true world-space distance.
    const cam = scene.cameras?.main;
    if (cam) {
        const wv = cam.worldView;
        const hasWorldView = Boolean(
            wv && Number.isFinite(wv.centerX) && Number.isFinite(wv.centerY) && wv.width > 0 && wv.height > 0,
        );
        const centerX = hasWorldView ? wv.centerX : cam.scrollX + cam.width / 2;
        const centerY = hasWorldView ? wv.centerY : cam.scrollY + cam.height / 2;
        const dx = iso.x - centerX;
        const dy = iso.y - centerY;
        const shakeIntensity = computeClashShakeIntensity(Math.hypot(dx, dy));
        if (shakeIntensity > 0) {
            cam.shake(200, shakeIntensity);
        }
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const anyScene = scene as any;

    // 2. Ground dust plume at clash point (uses 'smoke' texture)
    if (scene.textures?.exists('smoke')) {
        if (!isEmitterAlive(state.dust)) {
            state.dust = scene.add.particles(0, 0, 'smoke', {
                speed: { min: 15, max: 40 },
                angle: { min: 0, max: 360 },
                scale: { start: 0.08, end: 0.25 },
                alpha: { start: 0.45, end: 0 },
                tint: [0x8b7355, 0x9e8c70, 0x7a6a50], // earthy browns
                lifespan: 800,
                emitting: false,
                gravityY: -30, // drift upward gently
            });
            anyScene.uiCamera?.ignore?.(state.dust);
        }
        state.dust.setDepth(iso.y + 500);
        state.dust.explode(8, iso.x, iso.y + 10);

        // Directional metallic clash sparks above the dust plume
        if (!isEmitterAlive(state.sparks)) {
            state.sparks = scene.add.particles(0, 0, 'smoke', {
                speed: { min: 35, max: 85 },
                angle: { min: 200, max: 340 },
                scale: { start: 0.045, end: 0.01 },
                alpha: { start: 0.85, end: 0 },
                tint: [0xffe082, 0xffb74d, 0xffffff],
                lifespan: 340,
                emitting: false,
                gravityY: 90,
            });
            anyScene.uiCamera?.ignore?.(state.sparks);
        }
        state.sparks.setDepth(iso.y + 505);
        state.sparks.explode(6, iso.x, iso.y - 2);
    }

    // 3. Subtle bloom pulse — driven through the atmospheric system. Per-scene
    // guard so overlapping clashes in one scene don't stack, and different
    // scenes don't share a stale flag.
    const baseBloom = anyScene.bloomIntensity;
    if (
        anyScene.atmosphericSystem
        && typeof anyScene.atmosphericSystem.setBloomIntensity === 'function'
        && !state.bloomPulseActive
        && typeof baseBloom === 'number'
        && Number.isFinite(baseBloom)
        && typeof scene.time?.delayedCall === 'function'
    ) {
        state.bloomPulseActive = true;
        state.bloomBaseline = baseBloom;
        anyScene.atmosphericSystem.setBloomIntensity(Math.min(2.0, baseBloom + 0.3));
        state.bloomPulseTimer = scene.time.delayedCall(600, () => {
            state.bloomPulseTimer = null;
            const restoreTo = typeof anyScene.bloomIntensity === 'number' && Number.isFinite(anyScene.bloomIntensity)
                ? anyScene.bloomIntensity
                : state.bloomBaseline;
            state.bloomPulseActive = false;
            state.bloomBaseline = null;
            if (sceneStates.get(scene) !== state) return;
            if (restoreTo !== null) {
                anyScene.atmosphericSystem?.setBloomIntensity?.(restoreTo);
            }
        }) ?? null;
        if (!state.bloomPulseTimer) {
            state.bloomPulseActive = false;
            state.bloomBaseline = null;
            anyScene.atmosphericSystem.setBloomIntensity(baseBloom);
        }
    }

    // 4. Audio — the primary feedback (sword clash + low thud)
    if (anyScene.proceduralSound) {
        anyScene.proceduralSound.playSwordClash(worldX, worldY);
    }
}
