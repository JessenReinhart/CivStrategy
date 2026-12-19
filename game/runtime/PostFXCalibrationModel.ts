export type PostFXQualityPreset = 'low' | 'medium' | 'high';

/**
 * Phaser's FXBokeh / TiltShift fragment shader runs:
 *   col = contrast > 0.0 ? col * col * (1.0 + contrast) : col;
 * Setting contrast to 0 disables the quadratic contrast distortion so toggling
 * tilt-shift only adds depth-of-field blur without shifting scene contrast.
 */
export const TILT_SHIFT_NEUTRAL_CONTRAST = 0;

/** Below this user multiplier (0% on HUD slider), bypass Bloom completely. */
export const BLOOM_OFF_EPSILON = 0.01;

/** Energy-conserving Gaussian blur weight (0.204164 * 1.0 + 0.795836 = 1.0). */
export const BLOOM_BLUR_STRENGTH = 1.0;

/** Subtle warm sunlit highlight tint for bloom. */
export const BLOOM_COLOR = 0xfff8ee;

export const BLOOM_STEPS = 4;

export const VIGNETTE_CONFIG = {
  x: 0.5,
  y: 0.5,
  radius: 0.85,
  strength: 0.16,
} as const;

export const COLOR_GRADE_CONFIG = {
  saturation: 0.12,
  redScale: 1.03,
  greenScale: 1.01,
  blueScale: 0.97,
  contrast: 1.08,
} as const;

export interface BloomParametersInput {
  userMultiplier: number;
  zoom: number;
  timeMs?: number;
  preset?: PostFXQualityPreset;
}

export interface ResolvedBloomParameters {
  active: boolean;
  strength: number;
  blurStrength: number;
  offsetX: number;
  offsetY: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

const PRESET_BLOOM_SCALE: Record<PostFXQualityPreset, number> = {
  low: 0.5,
  medium: 0.85,
  high: 1.0,
};

/**
 * Calibrates Phaser.FX.Bloom for LinearBlend.frag:
 *   gl_FragColor = mix(frame1, frame2 * uStrength, 0.5);
 *
 * Because Phaser mixes 50% original + 50% (blurred * strength):
 * - When intensity is ~0%, we deactivate the controller (`active = false`) so
 *   the 50% mix never halves scene brightness.
 * - When active, `blurStrength = 1.0` keeps the 8-pass blur energy-conserving
 *   and `strength` stays >= 0.88 so pure whites remain crisp (~1.0) while
 *   increasing `userMultiplier` (0..3) visibly boosts both glow intensity and
 *   halo radius (`offsetX`/`offsetY`).
 */
/**
 * Zero-allocation variant of `resolveBloomParameters` that writes directly into
 * a caller-owned `out` object for 60Hz hot paths.
 */
export function resolveBloomParametersInto(
  userMultiplier: number,
  zoom: number,
  timeMs: number | undefined,
  preset: PostFXQualityPreset | undefined,
  out: ResolvedBloomParameters,
): ResolvedBloomParameters {
  const safeMultiplier = Number.isFinite(userMultiplier)
    ? clamp(userMultiplier, 0, 3.0)
    : 1.0;

  if (safeMultiplier <= BLOOM_OFF_EPSILON) {
    out.active = false;
    out.strength = 0;
    out.blurStrength = BLOOM_BLUR_STRENGTH;
    out.offsetX = 0;
    out.offsetY = 0;
    return out;
  }

  const presetScale = (preset && PRESET_BLOOM_SCALE[preset]) || PRESET_BLOOM_SCALE.high;
  const effectiveIntensity = safeMultiplier * presetScale;
  const safeZoom = Number.isFinite(zoom) ? zoom : 1.0;
  const zoomProgress = clamp((safeZoom - 0.5) / 1.5, 0, 1);
  const zoomBoost = lerp(0.06, 0.0, zoomProgress);
  const pulse =
    typeof timeMs === 'number' && Number.isFinite(timeMs)
      ? Math.sin(timeMs * 0.002) * 0.015
      : 0;

  const strength = clamp(0.88 + effectiveIntensity * 0.28 + zoomBoost + pulse, 0.85, 1.85);
  const offset = clamp(0.5 + effectiveIntensity * 0.75, 0.5, 2.75);

  out.active = true;
  out.strength = strength;
  out.blurStrength = BLOOM_BLUR_STRENGTH;
  out.offsetX = offset;
  out.offsetY = offset;
  return out;
}

export function resolveBloomParameters(input: BloomParametersInput): ResolvedBloomParameters {
  return resolveBloomParametersInto(
    input.userMultiplier,
    input.zoom,
    input.timeMs,
    input.preset,
    {
      active: false,
      strength: 0,
      blurStrength: BLOOM_BLUR_STRENGTH,
      offsetX: 0,
      offsetY: 0,
    },
  );
}

export interface ColorMatrixLike {
  saturate(value: number, multiply?: boolean): unknown;
  multiply(matrix: number[], multiply?: boolean): unknown;
}

/**
 * Applies a calibrated painterly color grade that preserves clean white level (~1.0)
 * and deep blacks without washed-out gray ceilings or crushed channels.
 */
export function applyCalibratedColorGrade(colorMatrix: ColorMatrixLike): void {
  const { saturation, redScale, greenScale, blueScale, contrast } = COLOR_GRADE_CONFIG;
  const contrastOffset = -0.5 * (contrast - 1) * 255;

  colorMatrix.saturate(saturation);
  colorMatrix.multiply([
    redScale, 0, 0, 0, 0,
    0, greenScale, 0, 0, 0,
    0, 0, blueScale, 0, 0,
    0, 0, 0, 1, 0,
  ], true);
  colorMatrix.multiply([
    contrast, 0, 0, 0, contrastOffset,
    0, contrast, 0, 0, contrastOffset,
    0, 0, contrast, 0, contrastOffset,
    0, 0, 0, 1, 0,
  ], true);
}
