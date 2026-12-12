import { describe, expect, it, vi } from 'vitest';
import {
  TEXTURE_FILTER_NEAREST,
  applyNearestTextureFilter,
  disableCanvasAntialiasing,
} from './crispSpriteTexture';

describe('crispSpriteTexture', () => {
  it('disables 2D canvas image smoothing to prevent small-sprite blur', () => {
    const ctx = { imageSmoothingEnabled: true };
    disableCanvasAntialiasing(ctx);
    expect(ctx.imageSmoothingEnabled).toBe(false);
  });

  it('applies NEAREST texture filtering when supported and safely no-ops otherwise', () => {
    const setFilter = vi.fn();
    applyNearestTextureFilter({ setFilter });
    expect(setFilter).toHaveBeenCalledTimes(1);
    expect(setFilter).toHaveBeenCalledWith(TEXTURE_FILTER_NEAREST);

    expect(() => applyNearestTextureFilter(null)).not.toThrow();
    expect(() => applyNearestTextureFilter(undefined)).not.toThrow();
    expect(() => applyNearestTextureFilter({})).not.toThrow();
  });
});
