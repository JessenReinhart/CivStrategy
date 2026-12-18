/**
 * Frame-rate independent exponential smoothing for camera pan and zoom.
 *
 * Pure math, no Phaser dependency, so the damping behaviour is unit-testable
 * with a plain fake camera. `InputManager` owns the damping targets and
 * applies the values produced here to the Phaser camera every frame.
 */

export const CAMERA_ZOOM_MIN = 0.5;
export const CAMERA_ZOOM_MAX = 2.0;

/** Wheel deltaY is proportional to notches; 0.0015 per unit matches the old linear step at 1x. */
export const CAMERA_WHEEL_ZOOM_RATE = 0.0015;

/** Keyboard pan speed in world pixels per millisecond at zoom 1 (matches the pre-smoothing speed). */
export const CAMERA_PAN_SPEED = 1.0;

/**
 * Damping rate (per second) while a pan key is held. Higher = snappier ramp-up.
 * ~10/s reaches full speed in roughly 0.3s with no overshoot.
 */
export const CAMERA_PAN_DAMPING_PER_SEC = 10;

/** Slower damping rate (per second) after keys release, for a gentle glide to rest. */
export const CAMERA_PAN_RELEASE_DAMPING_PER_SEC = 8;

/** Damping rate (per second) applied in log-zoom space, so zoom speed feels constant at every scale. */
export const CAMERA_ZOOM_DAMPING_PER_SEC = 10;

/** Snap velocity to zero below this many world pixels per millisecond once keys release. */
export const CAMERA_PAN_VELOCITY_EPSILON = 0.005;

/** Snap zoom to the target once the remaining zoom error is under this value. */
export const CAMERA_ZOOM_SNAP_EPSILON = 0.0005;

/** Duration (ms) of the eased pan used when a shortcut jumps the camera to a focus point. */
export const CAMERA_FOCUS_PAN_DURATION_MS = 450;

/** Fraction of an exponential decay remaining after `deltaMs` at the given rate. */
export function dampFactor(ratePerSec: number, deltaMs: number): number {
    if (!Number.isFinite(ratePerSec) || ratePerSec <= 0 || !Number.isFinite(deltaMs) || deltaMs <= 0) {
        return 1;
    }
    return Math.exp(-ratePerSec * deltaMs / 1000);
}

/** Move `current` toward `target` with frame-rate independent exponential damping. */
export function damp(current: number, target: number, ratePerSec: number, deltaMs: number): number {
    if (!Number.isFinite(target)) return Number.isFinite(current) ? current : 0;
    if (!Number.isFinite(current)) return target;
    return target + (current - target) * dampFactor(ratePerSec, deltaMs);
}

/** Damp zoom in log space so equal wheel steps feel equal at every zoom level. */
export function dampZoom(currentZoom: number, targetZoom: number, deltaMs: number): number {
    const safeTarget = Number.isFinite(targetZoom) ? Math.max(targetZoom, 0.01) : 1;
    if (!Number.isFinite(currentZoom)) return safeTarget;
    // Guard only against log(0); scripted zooms below CAMERA_ZOOM_MIN (e.g.
    // the battle-royale overview) must still damp smoothly back, not snap.
    const logCurrent = Math.log(Math.max(currentZoom, 0.01));
    const logTarget = Math.log(safeTarget);
    return Math.exp(damp(logCurrent, logTarget, CAMERA_ZOOM_DAMPING_PER_SEC, deltaMs));
}

/**
 * Target zoom for one wheel event. Exponential in deltaY (multiplicative rather
 * than additive) and clamped, so a trackpad burst cannot overshoot the limits.
 */
export function nextZoomTarget(currentTarget: number, deltaY: number): number {
    const safeBase = Number.isFinite(currentTarget) && currentTarget > 0 ? currentTarget : 1;
    if (!Number.isFinite(deltaY)) {
        return Math.min(CAMERA_ZOOM_MAX, Math.max(CAMERA_ZOOM_MIN, safeBase));
    }
    const factor = Math.exp(-deltaY * CAMERA_WHEEL_ZOOM_RATE);
    const next = safeBase * factor;
    return Math.min(CAMERA_ZOOM_MAX, Math.max(CAMERA_ZOOM_MIN, next));
}

/**
 * Scroll offset that keeps the world point currently under
 * (`screenX`, `screenY`) fixed beneath that screen point when zoom changes
 * from `fromZoom` to `toZoom`.
 *
 * An unrotated Phaser camera renders the world point at screen point s as
 * W = scroll + half + (s - half) / zoom, where half is half the view size
 * (see `Camera#preRender`: midPoint = scroll + halfWidth). Holding W fixed
 * while zoom steps from `fromZoom` to `toZoom` therefore gives
 * newScroll = scroll + (s - half) * (1 / fromZoom - 1 / toZoom).
 */
export function scrollForZoomStep(
    currentScrollX: number,
    currentScrollY: number,
    screenX: number,
    screenY: number,
    viewWidth: number,
    viewHeight: number,
    fromZoom: number,
    toZoom: number,
): { x: number; y: number } {
    const safeScrollX = Number.isFinite(currentScrollX) ? currentScrollX : 0;
    const safeScrollY = Number.isFinite(currentScrollY) ? currentScrollY : 0;
    if (
        !Number.isFinite(screenX)
        || !Number.isFinite(screenY)
        || !Number.isFinite(viewWidth)
        || !Number.isFinite(viewHeight)
        || !Number.isFinite(fromZoom)
        || !Number.isFinite(toZoom)
    ) {
        return { x: safeScrollX, y: safeScrollY };
    }
    const from = Math.max(fromZoom, 0.01);
    const to = Math.max(toZoom, 0.01);
    const shift = 1 / from - 1 / to;
    return {
        x: safeScrollX + (screenX - viewWidth / 2) * shift,
        y: safeScrollY + (screenY - viewHeight / 2) * shift,
    };
}
