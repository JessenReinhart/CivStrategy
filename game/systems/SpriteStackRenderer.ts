import type Phaser from 'phaser';
import {
  SpriteStackPrimitive,
  SpriteStackSpec,
  colorNumberToCssHex,
  computeSliceLayouts,
  normalizeAngle,
  stepIsoAngle,
  worldVectorToIsoAngle,
} from '../runtime/SpriteStackModel';

const HEADING_UPDATE_EPSILON = 0.004;
/** Supersample factor when baking vector slice primitives into cached textures for crisp edges. */
const SLICE_BAKE_SUPERSAMPLE = 2;
/** Phaser.Textures.FilterMode.LINEAR numeric value (avoids runtime Phaser import in headless tests). */
const TEXTURE_FILTER_LINEAR = 0;

export interface SpriteStackSceneLike {
  textures?: {
    exists?: (key: string) => boolean;
    createCanvas?: (key: string, width: number, height: number) => Phaser.Textures.CanvasTexture | null;
  };
  add?: {
    container?: (x?: number, y?: number) => Phaser.GameObjects.Container;
    image?: (x: number, y: number, texture: string) => Phaser.GameObjects.Image;
    ellipse?: (
      x?: number,
      y?: number,
      width?: number,
      height?: number,
      fillColor?: number,
      fillAlpha?: number,
    ) => Phaser.GameObjects.Ellipse;
  };
  worldLayer?: { add?: (child: Phaser.GameObjects.GameObject) => unknown };
  uiCamera?: { ignore?: (child: Phaser.GameObjects.GameObject) => unknown };
}

export interface SpriteStackOptions {
  x?: number;
  y?: number;
  factionAccentColor?: number;
  parentContainer?: Phaser.GameObjects.Container;
  addToWorldLayer?: boolean;
  initialIsoAngle?: number;
  scaleMultiplier?: number;
}

export function getAccentKey(factionAccentColor?: number): string {
  if (typeof factionAccentColor !== 'number' || !Number.isFinite(factionAccentColor)) {
    return 'default';
  }
  const clamped = Math.max(0, Math.min(0xffffff, Math.floor(factionAccentColor)));
  return clamped.toString(16).padStart(6, '0');
}

export function getSliceTextureKey(
  specId: string,
  sourceSliceIndex: number,
  factionAccentColor?: number,
): string {
  return `__sstack_${specId}_${getAccentKey(factionAccentColor)}_s${sourceSliceIndex}`;
}

export function drawPrimitiveToCanvas(
  ctx: CanvasRenderingContext2D,
  primitive: SpriteStackPrimitive,
  accentCssHex?: string,
): void {
  const resolveColor = (base: string, isAccent?: boolean): string =>
    isAccent && accentCssHex ? accentCssHex : base;

  ctx.save();
  switch (primitive.kind) {
    case 'rect': {
      ctx.fillStyle = resolveColor(primitive.fill, primitive.factionAccent);
      ctx.fillRect(primitive.x, primitive.y, primitive.w, primitive.h);
      if (primitive.stroke) {
        ctx.strokeStyle = resolveColor(primitive.stroke, false);
        ctx.lineWidth = primitive.lineWidth ?? 1;
        ctx.strokeRect(primitive.x, primitive.y, primitive.w, primitive.h);
      }
      break;
    }
    case 'ellipse': {
      ctx.beginPath();
      ctx.ellipse(primitive.cx, primitive.cy, primitive.rx, primitive.ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = resolveColor(primitive.fill, primitive.factionAccent);
      ctx.fill();
      if (primitive.stroke) {
        ctx.strokeStyle = resolveColor(primitive.stroke, false);
        ctx.lineWidth = primitive.lineWidth ?? 1;
        ctx.stroke();
      }
      break;
    }
    case 'circle': {
      ctx.beginPath();
      ctx.arc(primitive.cx, primitive.cy, primitive.r, 0, Math.PI * 2);
      ctx.fillStyle = resolveColor(primitive.fill, primitive.factionAccent);
      ctx.fill();
      if (primitive.stroke) {
        ctx.strokeStyle = resolveColor(primitive.stroke, false);
        ctx.lineWidth = primitive.lineWidth ?? 1;
        ctx.stroke();
      }
      break;
    }
    case 'polygon': {
      if (primitive.points.length < 3) break;
      ctx.beginPath();
      ctx.moveTo(primitive.points[0][0], primitive.points[0][1]);
      for (let i = 1; i < primitive.points.length; i++) {
        ctx.lineTo(primitive.points[i][0], primitive.points[i][1]);
      }
      ctx.closePath();
      ctx.fillStyle = resolveColor(primitive.fill, primitive.factionAccent);
      ctx.fill();
      if (primitive.stroke) {
        ctx.strokeStyle = resolveColor(primitive.stroke, false);
        ctx.lineWidth = primitive.lineWidth ?? 1;
        ctx.stroke();
      }
      break;
    }
    case 'line': {
      ctx.beginPath();
      ctx.moveTo(primitive.x1, primitive.y1);
      ctx.lineTo(primitive.x2, primitive.y2);
      ctx.strokeStyle = resolveColor(primitive.stroke, primitive.factionAccent);
      ctx.lineWidth = primitive.lineWidth;
      ctx.lineCap = 'round';
      ctx.stroke();
      break;
    }
  }
  ctx.restore();
}

/**
 * Lazily bakes all unique slice textures for `spec` (and optional `factionAccentColor`)
 * into Phaser's texture cache. Returns `false` cleanly in headless test environments
 * where `scene.textures.createCanvas` is unavailable.
 */
export function ensureSpriteStackTextures(
  scene: SpriteStackSceneLike | null | undefined,
  spec: SpriteStackSpec,
  factionAccentColor?: number,
): boolean {
  if (!scene?.textures?.createCanvas || !scene.textures.exists) {
    return false;
  }

  const accentCssHex =
    typeof factionAccentColor === 'number' && Number.isFinite(factionAccentColor)
      ? colorNumberToCssHex(factionAccentColor)
      : undefined;

  const canvasW = Math.max(4, Math.round(spec.sliceWidth * SLICE_BAKE_SUPERSAMPLE));
  const canvasH = Math.max(4, Math.round(spec.sliceHeight * SLICE_BAKE_SUPERSAMPLE));

  for (let s = 0; s < spec.slices.length; s++) {
    const key = getSliceTextureKey(spec.id, s, factionAccentColor);
    if (scene.textures.exists(key)) continue;

    const canvasTex = scene.textures.createCanvas(key, canvasW, canvasH);
    if (!canvasTex) return false;
    const ctx = canvasTex.getContext();
    if (!ctx) return false;

    ctx.clearRect(0, 0, canvasW, canvasH);
    ctx.save();
    ctx.scale(SLICE_BAKE_SUPERSAMPLE, SLICE_BAKE_SUPERSAMPLE);
    ctx.translate(spec.sliceWidth * 0.5, spec.sliceHeight * 0.5);

    const slice = spec.slices[s];
    for (let p = 0; p < slice.primitives.length; p++) {
      drawPrimitiveToCanvas(ctx, slice.primitives[p], accentCssHex);
    }

    ctx.restore();
    canvasTex.refresh();
    if (typeof (canvasTex as unknown as { setFilter?: (mode: number) => void }).setFilter === 'function') {
      (canvasTex as unknown as { setFilter: (mode: number) => void }).setFilter(TEXTURE_FILTER_LINEAR);
    }
  }

  return true;
}

/**
 * Runtime instance of a pseudo-3D stacked sprite.
 *
 * Manages a ground contact shadow plus `N` stacked `Phaser.GameObjects.Image`
 * layers inside a lightweight container. Rotating the stack updates only `rotation`
 * on each slice image (zero allocations per frame).
 */
export class SpriteStackInstance {
  private readonly scene: SpriteStackSceneLike;
  private readonly container: Phaser.GameObjects.Container;
  private readonly scaleMultiplier: number;
  private spec: SpriteStackSpec;
  private factionAccentColor?: number;
  private shadow: Phaser.GameObjects.Ellipse | null = null;
  private layers: Phaser.GameObjects.Image[] = [];
  private layerShadeTints: number[] = [];
  private isoAngle: number;
  private tintOverride: number | null = null;
  private destroyed = false;

  constructor(
    scene: SpriteStackSceneLike,
    container: Phaser.GameObjects.Container,
    spec: SpriteStackSpec,
    options: SpriteStackOptions = {},
  ) {
    this.scene = scene;
    this.container = container;
    this.spec = spec;
    this.factionAccentColor = options.factionAccentColor;
    this.scaleMultiplier =
      typeof options.scaleMultiplier === 'number' && options.scaleMultiplier > 0
        ? options.scaleMultiplier
        : 1;
    this.isoAngle = normalizeAngle(options.initialIsoAngle ?? spec.defaultIsoAngle ?? 0);

    this.buildVisualLayers();
  }

  private clearVisualLayers(): void {
    if (this.shadow) {
      this.shadow.destroy();
      this.shadow = null;
    }
    for (let i = 0; i < this.layers.length; i++) {
      this.layers[i].destroy();
    }
    this.layers.length = 0;
    this.layerShadeTints.length = 0;
  }

  private buildVisualLayers(): void {
    this.clearVisualLayers();

    if (this.spec.shadow && this.scene.add?.ellipse) {
      const sh = this.spec.shadow;
      const shadow = this.scene.add.ellipse(
        0,
        (sh.offsetY ?? 2) * this.scaleMultiplier,
        sh.rx * 2 * this.scaleMultiplier,
        sh.ry * 2 * this.scaleMultiplier,
        0x000000,
        sh.alpha ?? 0.35,
      );
      this.container.add(shadow);
      this.shadow = shadow;
    }

    if (!this.scene.add?.image) return;
    const layouts = computeSliceLayouts(this.spec);
    const invSuper = 1 / SLICE_BAKE_SUPERSAMPLE;

    for (let i = 0; i < layouts.length; i++) {
      const layout = layouts[i];
      const texKey = getSliceTextureKey(
        this.spec.id,
        layout.sourceSliceIndex,
        this.factionAccentColor,
      );
      const img = this.scene.add.image(0, layout.offsetY * this.scaleMultiplier, texKey);
      img.setOrigin(0.5, 0.5);
      img.setScale(
        layout.scaleX * this.scaleMultiplier * invSuper,
        layout.scaleY * this.scaleMultiplier * invSuper,
      );
      img.rotation = this.isoAngle;
      const tint = this.tintOverride ?? layout.tint;
      if (typeof img.setTint === 'function') {
        img.setTint(tint);
      }
      this.container.add(img);
      this.layers.push(img);
      this.layerShadeTints.push(layout.tint);
    }
  }

  public setSpec(nextSpec: SpriteStackSpec, factionAccentColor?: number): boolean {
    if (this.destroyed) return false;
    const nextAccent = factionAccentColor !== undefined ? factionAccentColor : this.factionAccentColor;
    if (nextSpec.id === this.spec.id && nextAccent === this.factionAccentColor) {
      return true;
    }
    if (!ensureSpriteStackTextures(this.scene, nextSpec, nextAccent)) {
      return false;
    }
    this.spec = nextSpec;
    this.factionAccentColor = nextAccent;
    this.buildVisualLayers();
    return true;
  }

  public setHeading(isoAngle: number): void {
    if (this.destroyed || !Number.isFinite(isoAngle)) return;
    const normalized = normalizeAngle(isoAngle);
    if (Math.abs(normalizeAngle(normalized - this.isoAngle)) < HEADING_UPDATE_EPSILON) {
      return;
    }
    this.isoAngle = normalized;
    for (let i = 0; i < this.layers.length; i++) {
      this.layers[i].rotation = normalized;
    }
  }

  public setWorldHeading(dx: number, dy: number): boolean {
    const isoAngle = worldVectorToIsoAngle(dx, dy);
    if (isoAngle === null) return false;
    this.setHeading(isoAngle);
    return true;
  }

  public smoothTurnToIsoAngle(targetIsoAngle: number, maxStepRad: number): void {
    if (this.destroyed || !Number.isFinite(targetIsoAngle)) return;
    const next = stepIsoAngle(this.isoAngle, targetIsoAngle, maxStepRad);
    this.setHeading(next);
  }

  public smoothTurnToWorldHeading(dx: number, dy: number, maxStepRad: number): boolean {
    const targetIsoAngle = worldVectorToIsoAngle(dx, dy);
    if (targetIsoAngle === null) return false;
    this.smoothTurnToIsoAngle(targetIsoAngle, maxStepRad);
    return true;
  }

  public setPosition(x: number, y: number): void {
    if (this.destroyed) return;
    this.container.setPosition(x, y);
  }

  public setDepth(depth: number): void {
    if (this.destroyed) return;
    if (typeof this.container.setDepth === 'function') {
      this.container.setDepth(depth);
    }
  }

  public setVisible(visible: boolean): void {
    if (this.destroyed) return;
    if (this.container.visible !== visible) {
      this.container.setVisible(visible);
    }
  }

  public setAlpha(alpha: number): void {
    if (this.destroyed) return;
    if (typeof this.container.setAlpha === 'function') {
      this.container.setAlpha(alpha);
    }
  }

  public setTintOverride(color: number | null): void {
    if (this.destroyed) return;
    if (this.tintOverride === color) return;
    this.tintOverride = color;
    for (let i = 0; i < this.layers.length; i++) {
      const layer = this.layers[i];
      if (typeof layer.setTint === 'function') {
        layer.setTint(color ?? this.layerShadeTints[i]);
      }
    }
  }

  public getHeading(): number {
    return this.isoAngle;
  }

  public getLayerCount(): number {
    return this.layers.length;
  }

  public getSpecId(): string {
    return this.spec.id;
  }

  public getContainer(): Phaser.GameObjects.Container {
    return this.container;
  }

  public isDestroyed(): boolean {
    return this.destroyed || (this.container as unknown as { active?: boolean })?.active === false;
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.clearVisualLayers();
    this.container.destroy();
  }
}

/**
 * Factory helper that bakes textures (if needed) and constructs a `SpriteStackInstance`.
 * Returns `null` safely if the scene lacks canvas texture / container creation support
 * (e.g., headless unit-test mocks).
 */
export function createSpriteStack(
  scene: SpriteStackSceneLike | null | undefined,
  spec: SpriteStackSpec,
  options: SpriteStackOptions = {},
): SpriteStackInstance | null {
  if (!scene?.add?.container || !scene.add.image) {
    return null;
  }
  if (!ensureSpriteStackTextures(scene, spec, options.factionAccentColor)) {
    return null;
  }

  const container = scene.add.container(options.x ?? 0, options.y ?? 0);
  if (options.parentContainer) {
    options.parentContainer.add(container);
  } else if (options.addToWorldLayer !== false) {
    scene.worldLayer?.add?.(container);
    scene.uiCamera?.ignore?.(container);
  }

  return new SpriteStackInstance(scene, container, spec, options);
}
