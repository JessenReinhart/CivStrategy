import { describe, expect, it } from 'vitest';
import {
  applyCalibratedColorGrade,
  BLOOM_BLUR_STRENGTH,
  type PostFXQualityPreset,
  resolveBloomParameters,
  TILT_SHIFT_NEUTRAL_CONTRAST,
} from './PostFXCalibrationModel';

describe('PostFXCalibrationModel', () => {
  it('sets tilt-shift contrast to 0 so FXBokeh does not apply quadratic contrast shift', () => {
    expect(TILT_SHIFT_NEUTRAL_CONTRAST).toBe(0);
  });

  it('disables bloom controller at 0% intensity so Phaser LinearBlend never halves brightness', () => {
    const off = resolveBloomParameters({ userMultiplier: 0, zoom: 1.0, timeMs: 0 });
    expect(off.active).toBe(false);
    expect(off.strength).toBe(0);
  });

  it('produces energy-conserving bloom with clear monotonic visual response across 10%..300%', () => {
    const low = resolveBloomParameters({ userMultiplier: 0.2, zoom: 1.0, timeMs: 0 });
    const mid = resolveBloomParameters({ userMultiplier: 1.0, zoom: 1.0, timeMs: 0 });
    const high = resolveBloomParameters({ userMultiplier: 2.5, zoom: 1.0, timeMs: 0 });

    expect(low.active).toBe(true);
    expect(mid.active).toBe(true);
    expect(high.active).toBe(true);

    // Energy-conserving blur strength prevents 8-pass collapse to dark gray
    expect(mid.blurStrength).toBe(BLOOM_BLUR_STRENGTH);
    expect(mid.blurStrength).toBe(1.0);

    // White level through LinearBlend mix(1, 1 * strength, 0.5) stays >= 0.95 (never washed out at 0.5)
    expect(0.5 + 0.5 * low.strength).toBeGreaterThanOrEqual(0.95);
    expect(0.5 + 0.5 * mid.strength).toBeGreaterThanOrEqual(1.0);

    // Slider produces meaningful, monotonic increases in both glow strength and halo spread
    expect(mid.strength - low.strength).toBeGreaterThan(0.15);
    expect(high.strength - mid.strength).toBeGreaterThan(0.35);
    expect(mid.offsetX).toBeGreaterThan(low.offsetX);
    expect(high.offsetX).toBeGreaterThan(mid.offsetX);
  });

  it('preserves clean white level (~1.0) and neutral midtones in the calibrated color grade', () => {
    // Minimal 5x4 color matrix accumulator matching Phaser.Display.ColorMatrix.multiply semantics
    let m = [
      1, 0, 0, 0, 0,
      0, 1, 0, 0, 0,
      0, 0, 1, 0, 0,
      0, 0, 0, 1, 0,
    ];
    const multiply = (a: number[], doMul = false) => {
      if (!doMul) {
        m = [...a];
        return;
      }
      const c = [...m];
      m = [
        c[0] * a[0] + c[1] * a[5] + c[2] * a[10] + c[3] * a[15],
        c[0] * a[1] + c[1] * a[6] + c[2] * a[11] + c[3] * a[16],
        c[0] * a[2] + c[1] * a[7] + c[2] * a[12] + c[3] * a[17],
        c[0] * a[3] + c[1] * a[8] + c[2] * a[13] + c[3] * a[18],
        c[0] * a[4] + c[1] * a[9] + c[2] * a[14] + c[3] * a[19] + c[4],

        c[5] * a[0] + c[6] * a[5] + c[7] * a[10] + c[8] * a[15],
        c[5] * a[1] + c[6] * a[6] + c[7] * a[11] + c[8] * a[16],
        c[5] * a[2] + c[6] * a[7] + c[7] * a[12] + c[8] * a[17],
        c[5] * a[3] + c[6] * a[8] + c[7] * a[13] + c[8] * a[18],
        c[5] * a[4] + c[6] * a[9] + c[7] * a[14] + c[8] * a[19] + c[9],

        c[10] * a[0] + c[11] * a[5] + c[12] * a[10] + c[13] * a[15],
        c[10] * a[1] + c[11] * a[6] + c[12] * a[11] + c[13] * a[16],
        c[10] * a[2] + c[11] * a[7] + c[12] * a[12] + c[13] * a[17],
        c[10] * a[3] + c[11] * a[8] + c[12] * a[13] + c[13] * a[18],
        c[10] * a[4] + c[11] * a[9] + c[12] * a[14] + c[13] * a[19] + c[14],

        c[15] * a[0] + c[16] * a[5] + c[17] * a[10] + c[18] * a[15],
        c[15] * a[1] + c[16] * a[6] + c[17] * a[11] + c[18] * a[16],
        c[15] * a[2] + c[16] * a[7] + c[17] * a[12] + c[18] * a[17],
        c[15] * a[3] + c[16] * a[8] + c[17] * a[13] + c[18] * a[18],
        c[15] * a[4] + c[16] * a[9] + c[17] * a[14] + c[18] * a[19] + c[19],
      ];
    };
    const mockColorMatrix = {
      saturate(value: number, doMul = false) {
        const x = (value * 2) / 3 + 1;
        const y = (x - 1) * -0.5;
        multiply([
          x, y, y, 0, 0,
          y, x, y, 0, 0,
          y, y, x, 0, 0,
          0, 0, 0, 1, 0,
        ], doMul);
      },
      multiply,
    };

    applyCalibratedColorGrade(mockColorMatrix);

    const evalPixel = (r: number, g: number, b: number) => [
      m[0] * r + m[1] * g + m[2] * b + m[4] / 255,
      m[5] * r + m[6] * g + m[7] * b + m[9] / 255,
      m[10] * r + m[11] * g + m[12] * b + m[14] / 255,
    ];

    const white = evalPixel(1, 1, 1);
    const mid = evalPixel(0.5, 0.5, 0.5);

    // Pure white stays near 1.0 across all channels (no muddy 0.61/0.43/0.25 washout)
    expect(white[0]).toBeGreaterThanOrEqual(0.98);
    expect(white[1]).toBeGreaterThanOrEqual(0.98);
    expect(white[2]).toBeGreaterThanOrEqual(0.95);

    // Midtones stay balanced near 0.5
    expect(mid[0]).toBeGreaterThan(0.45);
    expect(mid[0]).toBeLessThan(0.56);
    expect(mid[2]).toBeGreaterThan(0.44);
  });

  it('guards non-finite timeMs and unknown presets against NaN bloom uniforms', () => {
    const safe = resolveBloomParameters({
      userMultiplier: 1.0,
      zoom: 1.0,
      timeMs: Number.NaN,
      preset: 'ultra' as unknown as PostFXQualityPreset,
    });
    expect(safe.active).toBe(true);
    expect(Number.isFinite(safe.strength)).toBe(true);
    expect(Number.isFinite(safe.offsetX)).toBe(true);
    expect(safe.strength).toBeGreaterThanOrEqual(0.85);
  });
});
