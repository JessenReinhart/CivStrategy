/**
 * Phaser renderer type id for WebGL. `Phaser.WEBGL === 2` (Phaser.CANVAS is 1,
 * Phaser.AUTO is 0); duplicated here so the check needs no live Phaser import
 * and stays unit-testable with a mocked Phaser module.
 */
const RENDERER_TYPE_WEBGL = 2;

/**
 * Bitmap masks are WebGL-only: `BitmapMask.renderCanvas` is a documented NOOP,
 * so a Game Object clipped by one renders unmasked over its full bounds on the
 * Canvas renderer. Mask-clipped overlays must not be created unless this is
 * true, or the overlay bleeds outside the shape it was meant to be clipped to.
 */
export function supportsBitmapMask(rendererType: number | null | undefined): boolean {
  return rendererType === RENDERER_TYPE_WEBGL;
}

/** `supportsBitmapMask`, read from a live Phaser renderer instance. */
export function rendererSupportsBitmapMask(
  renderer: { type?: number | null } | null | undefined,
): boolean {
  return supportsBitmapMask(renderer?.type);
}
