/**
 * Phaser.Textures.FilterMode.NEAREST numeric value.
 * Kept as a numeric constant to avoid runtime Phaser imports in headless unit tests.
 */
export const TEXTURE_FILTER_NEAREST = 1;

/**
 * Disables 2D canvas bilinear/bicubic antialiasing so low-resolution small sprites
 * (townsfolk, contextual clutter props, logistics carts) stay sharp when rasterized
 * or rescaled into world-scale atlas textures.
 */
export function disableCanvasAntialiasing(ctx: Pick<CanvasRenderingContext2D, 'imageSmoothingEnabled'>): void {
  ctx.imageSmoothingEnabled = false;
}

/**
 * Forces nearest-neighbor GPU texture sampling on a Phaser texture so small sprites
 * stay crisp under camera zoom and fractional world coordinates instead of blurring
 * via WebGL LINEAR filtering.
 */
export function applyNearestTextureFilter(texture: unknown): void {
  const filterable = texture as { setFilter?: (mode: number) => unknown } | null | undefined;
  if (typeof filterable?.setFilter === 'function') {
    filterable.setFilter(TEXTURE_FILTER_NEAREST);
  }
}
