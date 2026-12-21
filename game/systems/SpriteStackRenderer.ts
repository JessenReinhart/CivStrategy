import type Phaser from 'phaser';
import {
  SpriteStackPrimitive,
  SpriteStackSpec,
  colorNumberToCssHex,
  DEFAULT_ISO_FORESHORTEN_Y,
  computeSliceLayouts,
  isoAngleToSlicePlaneAngle,
  normalizeAngle,
  stepIsoAngle,
  worldVectorToIsoAngle,
} from '../runtime/SpriteStackModel';

const HEADING_UPDATE_EPSILON = 0.004;
/** Supersample factor when baking vector slice primitives into cached textures for crisp edges. */
const SLICE_BAKE_SUPERSAMPLE = 2;
/** Phaser.Textures.FilterMode.LINEAR numeric value (avoids runtime Phaser import in headless tests). */
const TEXTURE_FILTER_LINEAR = 0;
const SHADOW_FRAME_NAME = 'shadow';

export interface SpriteStackSceneLike {
  textures?: {
    exists?: (key: string) => boolean;
    get?: (key: string) => { has?: (frame: string) => boolean } | undefined;
    createCanvas?: (key: string, width: number, height: number) => Phaser.Textures.CanvasTexture | null;
    remove?: (key: string) => unknown;
  };
  add?: {
    container?: (x?: number, y?: number) => Phaser.GameObjects.Container;
    image?: (x: number, y: number, texture: string, frame?: string | number) => Phaser.GameObjects.Image;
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

export function getStackAtlasTextureKey(
  specId: string,
  factionAccentColor?: number,
): string {
  return `__sstack_${specId}_${getAccentKey(factionAccentColor)}_atlas`;
}

export function getSliceFrameName(sourceSliceIndex: number): string {
  return `s${sourceSliceIndex}`;
}

export function getSliceTextureKey(
  specId: string,
  sourceSliceIndex: number,
  factionAccentColor?: number,
): string {
  return `__sstack_${specId}_${getAccentKey(factionAccentColor)}_s${sourceSliceIndex}`;
}

function resolvePrimitiveColor(base: string, accentCssHex: string | undefined, isAccent?: boolean): string {
  return isAccent && accentCssHex ? accentCssHex : base;
}

function isValidShadowSpec(shadow: SpriteStackSpec['shadow']): shadow is NonNullable<SpriteStackSpec['shadow']> {
  return Boolean(
    shadow
    && Number.isFinite(shadow.rx)
    && Number.isFinite(shadow.ry)
    && shadow.rx > 0
    && shadow.ry > 0,
  );
}

export function drawPrimitiveToCanvas(
  ctx: CanvasRenderingContext2D,
  primitive: SpriteStackPrimitive,
  accentCssHex?: string,
): void {
  if (!ctx || !primitive) return;
  ctx.save();
  switch (primitive.kind) {
    case 'rect': {
      if (
        !Number.isFinite(primitive.x)
        || !Number.isFinite(primitive.y)
        || !Number.isFinite(primitive.w)
        || !Number.isFinite(primitive.h)
        || primitive.w <= 0
        || primitive.h <= 0
      ) {
        break;
      }
      ctx.fillStyle = resolvePrimitiveColor(primitive.fill, accentCssHex, primitive.factionAccent);
      ctx.fillRect(primitive.x, primitive.y, primitive.w, primitive.h);
      if (primitive.stroke) {
        const lw = primitive.lineWidth ?? 1;
        if (Number.isFinite(lw) && lw > 0) {
          ctx.strokeStyle = resolvePrimitiveColor(primitive.stroke, accentCssHex, false);
          ctx.lineWidth = lw;
          ctx.strokeRect(primitive.x, primitive.y, primitive.w, primitive.h);
        }
      }
      break;
    }
    case 'ellipse': {
      if (
        !Number.isFinite(primitive.cx)
        || !Number.isFinite(primitive.cy)
        || !Number.isFinite(primitive.rx)
        || !Number.isFinite(primitive.ry)
        || primitive.rx <= 0
        || primitive.ry <= 0
      ) {
        break;
      }
      ctx.beginPath();
      ctx.ellipse(primitive.cx, primitive.cy, primitive.rx, primitive.ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = resolvePrimitiveColor(primitive.fill, accentCssHex, primitive.factionAccent);
      ctx.fill();
      if (primitive.stroke) {
        const lw = primitive.lineWidth ?? 1;
        if (Number.isFinite(lw) && lw > 0) {
          ctx.strokeStyle = resolvePrimitiveColor(primitive.stroke, accentCssHex, false);
          ctx.lineWidth = lw;
          ctx.stroke();
        }
      }
      break;
    }
    case 'circle': {
      if (
        !Number.isFinite(primitive.cx)
        || !Number.isFinite(primitive.cy)
        || !Number.isFinite(primitive.r)
        || primitive.r <= 0
      ) {
        break;
      }
      ctx.beginPath();
      ctx.arc(primitive.cx, primitive.cy, primitive.r, 0, Math.PI * 2);
      ctx.fillStyle = resolvePrimitiveColor(primitive.fill, accentCssHex, primitive.factionAccent);
      ctx.fill();
      if (primitive.stroke) {
        const lw = primitive.lineWidth ?? 1;
        if (Number.isFinite(lw) && lw > 0) {
          ctx.strokeStyle = resolvePrimitiveColor(primitive.stroke, accentCssHex, false);
          ctx.lineWidth = lw;
          ctx.stroke();
        }
      }
      break;
    }
    case 'polygon': {
      if (!Array.isArray(primitive.points) || primitive.points.length < 3) break;
      let allFinite = true;
      for (let i = 0; i < primitive.points.length; i++) {
        const pt = primitive.points[i];
        if (!Array.isArray(pt) || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
          allFinite = false;
          break;
        }
      }
      if (!allFinite) break;
      ctx.beginPath();
      ctx.moveTo(primitive.points[0][0], primitive.points[0][1]);
      for (let i = 1; i < primitive.points.length; i++) {
        ctx.lineTo(primitive.points[i][0], primitive.points[i][1]);
      }
      ctx.closePath();
      ctx.fillStyle = resolvePrimitiveColor(primitive.fill, accentCssHex, primitive.factionAccent);
      ctx.fill();
      if (primitive.stroke) {
        const lw = primitive.lineWidth ?? 1;
        if (Number.isFinite(lw) && lw > 0) {
          ctx.strokeStyle = resolvePrimitiveColor(primitive.stroke, accentCssHex, false);
          ctx.lineWidth = lw;
          ctx.stroke();
        }
      }
      break;
    }
    case 'line': {
      if (
        !Number.isFinite(primitive.x1)
        || !Number.isFinite(primitive.y1)
        || !Number.isFinite(primitive.x2)
        || !Number.isFinite(primitive.y2)
        || !Number.isFinite(primitive.lineWidth)
        || primitive.lineWidth <= 0
      ) {
        break;
      }
      ctx.beginPath();
      ctx.moveTo(primitive.x1, primitive.y1);
      ctx.lineTo(primitive.x2, primitive.y2);
      ctx.strokeStyle = resolvePrimitiveColor(primitive.stroke, accentCssHex, primitive.factionAccent);
      ctx.lineWidth = primitive.lineWidth;
      ctx.lineCap = 'round';
      ctx.stroke();
      break;
    }
  }
  ctx.restore();
}

function setCanvasTextureLinearFilter(canvasTex: Phaser.Textures.CanvasTexture): void {
  if (typeof (canvasTex as unknown as { setFilter?: (mode: number) => void }).setFilter === 'function') {
    (canvasTex as unknown as { setFilter: (mode: number) => void }).setFilter(TEXTURE_FILTER_LINEAR);
  }
}

/**
 * Lazily bakes all unique slice textures (and optional contact shadow) for `spec`
 * into a single batched Phaser `CanvasTexture` atlas so every layer of a vehicle
 * shares one GPU texture bind and zero Shape pipeline flushes. Falls back cleanly
 * to per-slice canvases when a test mock omits `CanvasTexture.add`, and returns
 * `false` in headless scenes without `scene.textures.createCanvas`.
 */
export function ensureSpriteStackTextures(
  scene: SpriteStackSceneLike | null | undefined,
  spec: SpriteStackSpec,
  factionAccentColor?: number,
): boolean {
  if (
    !scene?.textures?.createCanvas
    || !scene.textures.exists
    || !spec
    || !Array.isArray(spec.slices)
    || spec.slices.length === 0
    || !Number.isFinite(spec.sliceWidth)
    || !Number.isFinite(spec.sliceHeight)
    || spec.sliceWidth <= 0
    || spec.sliceHeight <= 0
  ) {
    return false;
  }

  const atlasKey = getStackAtlasTextureKey(spec.id, factionAccentColor);
  const firstSliceKey = getSliceTextureKey(spec.id, 0, factionAccentColor);
  if (scene.textures.exists(firstSliceKey)) {
    let allSlicesPresent = true;
    for (let s = 1; s < spec.slices.length; s++) {
      if (!scene.textures.exists(getSliceTextureKey(spec.id, s, factionAccentColor))) {
        allSlicesPresent = false;
        break;
      }
    }
    if (allSlicesPresent) {
      return true;
    }
  }
  if (scene.textures.exists(atlasKey)) {
    const existingAtlas = scene.textures.get?.(atlasKey);
    if (!existingAtlas || typeof existingAtlas.has !== 'function' || existingAtlas.has(getSliceFrameName(0))) {
      return true;
    }
    scene.textures.remove?.(atlasKey);
  }

  const accentCssHex =
    typeof factionAccentColor === 'number' && Number.isFinite(factionAccentColor)
      ? colorNumberToCssHex(factionAccentColor)
      : undefined;

  const hasValidShadow = isValidShadowSpec(spec.shadow);
  const cellLogicalW = Math.max(
    spec.sliceWidth,
    hasValidShadow && spec.shadow ? Math.ceil(spec.shadow.rx * 2 + 2) : 0,
  );
  const cellLogicalH = Math.max(
    spec.sliceHeight,
    hasValidShadow && spec.shadow ? Math.ceil(spec.shadow.ry * 2 + 2) : 0,
  );
  const cellW = Math.max(4, Math.round(cellLogicalW * SLICE_BAKE_SUPERSAMPLE));
  const cellH = Math.max(4, Math.round(cellLogicalH * SLICE_BAKE_SUPERSAMPLE));
  const slotCount = spec.slices.length + (hasValidShadow ? 1 : 0);

  const atlasTex = scene.textures.createCanvas(atlasKey, cellW * slotCount, cellH);
  if (!atlasTex) return false;

  const addFrame = (atlasTex as unknown as {
    add?: (name: string, sourceIndex: number, x: number, y: number, w: number, h: number) => unknown;
  }).add;

  if (typeof addFrame === 'function') {
    const ctx = atlasTex.getContext();
    if (!ctx) {
      scene.textures.remove?.(atlasKey);
      return false;
    }

    ctx.clearRect(0, 0, cellW * slotCount, cellH);

    for (let s = 0; s < spec.slices.length; s++) {
      const slotX = s * cellW;
      ctx.save();
      ctx.translate(slotX + cellW * 0.5, cellH * 0.5);
      ctx.scale(SLICE_BAKE_SUPERSAMPLE, SLICE_BAKE_SUPERSAMPLE);

      const slice = spec.slices[s];
      if (slice && Array.isArray(slice.primitives)) {
        for (let p = 0; p < slice.primitives.length; p++) {
          drawPrimitiveToCanvas(ctx, slice.primitives[p], accentCssHex);
        }
      }

      ctx.restore();
      addFrame.call(atlasTex, getSliceFrameName(s), 0, slotX, 0, cellW, cellH);
    }

    if (hasValidShadow && spec.shadow) {
      const sh = spec.shadow;
      const shadowAlpha = typeof sh.alpha === 'number' && Number.isFinite(sh.alpha)
        ? Math.max(0, Math.min(1, sh.alpha))
        : 0.35;
      const slotX = spec.slices.length * cellW;
      ctx.save();
      ctx.translate(slotX + cellW * 0.5, cellH * 0.5);
      ctx.scale(SLICE_BAKE_SUPERSAMPLE, SLICE_BAKE_SUPERSAMPLE);
      ctx.beginPath();
      ctx.ellipse(0, 0, sh.rx, sh.ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(0, 0, 0, ${shadowAlpha})`;
      ctx.fill();
      ctx.restore();
      addFrame.call(atlasTex, SHADOW_FRAME_NAME, 0, slotX, 0, cellW, cellH);
    }

    atlasTex.refresh();
    setCanvasTextureLinearFilter(atlasTex);
    return true;
  }

  // Clean up the unused atlas canvas before falling back to per-slice textures
  scene.textures.remove?.(atlasKey);

  // Fallback for minimal headless test mocks that do not implement CanvasTexture.add(frame)
  const canvasW = Math.max(4, Math.round(spec.sliceWidth * SLICE_BAKE_SUPERSAMPLE));
  const canvasH = Math.max(4, Math.round(spec.sliceHeight * SLICE_BAKE_SUPERSAMPLE));

  const createdKeys: string[] = [];
  const rollbackCreatedSlices = (): void => {
    for (let i = 0; i < createdKeys.length; i++) {
      scene.textures?.remove?.(createdKeys[i]);
    }
  };

  for (let s = 0; s < spec.slices.length; s++) {
    const key = getSliceTextureKey(spec.id, s, factionAccentColor);
    if (scene.textures.exists(key)) continue;

    const canvasTex = scene.textures.createCanvas(key, canvasW, canvasH);
    if (!canvasTex) {
      rollbackCreatedSlices();
      return false;
    }
    const ctx = canvasTex.getContext();
    if (!ctx) {
      scene.textures.remove?.(key);
      rollbackCreatedSlices();
      return false;
    }
    createdKeys.push(key);

    ctx.clearRect(0, 0, canvasW, canvasH);
    ctx.save();
    ctx.scale(SLICE_BAKE_SUPERSAMPLE, SLICE_BAKE_SUPERSAMPLE);
    ctx.translate(spec.sliceWidth * 0.5, spec.sliceHeight * 0.5);

    const slice = spec.slices[s];
    if (slice && Array.isArray(slice.primitives)) {
      for (let p = 0; p < slice.primitives.length; p++) {
        drawPrimitiveToCanvas(ctx, slice.primitives[p], accentCssHex);
      }
    }

    ctx.restore();
    canvasTex.refresh();
    setCanvasTextureLinearFilter(canvasTex);
  }

  return true;
}

/**
 * Runtime instance of a pseudo-3D stacked sprite.
 *
 * Manages a ground contact shadow plus `N` stacked `Phaser.GameObjects.Image`
 * layers inside a lightweight container. Rotating the stack updates only `rotation`
 * on each slice image (zero allocations per frame), and transform/depth/alpha
 * setters deduplicate unchanged values to avoid redundant 60Hz container writes.
 */
export class SpriteStackInstance {
  private readonly scene: SpriteStackSceneLike;
  private readonly container: Phaser.GameObjects.Container;
  private readonly scaleMultiplier: number;
  private spec: SpriteStackSpec;
  private foreshortenY: number;
  private factionAccentColor?: number;
  private shadow: Phaser.GameObjects.Image | Phaser.GameObjects.Ellipse | null = null;
  private slicePlane: Phaser.GameObjects.Container | null = null;
  private layers: Phaser.GameObjects.Image[] = [];
  private layerShadeTints: number[] = [];
  private isoAngle: number;
  private tintOverride: number | null = null;
  private lastX: number;
  private lastY: number;
  private lastDepth = Number.NaN;
  private lastAlpha = Number.NaN;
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
    this.foreshortenY = this.computeForeshortenY();
    this.factionAccentColor = options.factionAccentColor;
    this.scaleMultiplier =
      typeof options.scaleMultiplier === 'number' && Number.isFinite(options.scaleMultiplier) && options.scaleMultiplier > 0
        ? options.scaleMultiplier
        : 1;
    const rawInitialAngle =
      typeof options.initialIsoAngle === 'number' && Number.isFinite(options.initialIsoAngle)
        ? options.initialIsoAngle
        : typeof spec.defaultIsoAngle === 'number' && Number.isFinite(spec.defaultIsoAngle)
          ? spec.defaultIsoAngle
          : 0;
    this.isoAngle = normalizeAngle(rawInitialAngle);
    this.lastX = typeof container.x === 'number' ? container.x : Number.NaN;
    this.lastY = typeof container.y === 'number' ? container.y : Number.NaN;

    this.buildVisualLayers();
  }

  private computeForeshortenY(): number {
    return Number.isFinite(this.spec.isoForeshortenY) && this.spec.isoForeshortenY > 0.05
      ? this.spec.isoForeshortenY
      : DEFAULT_ISO_FORESHORTEN_Y;
  }

  private clearVisualLayers(): void {
    if (this.shadow) {
      this.shadow.destroy?.();
      this.shadow = null;
    }
    for (let i = 0; i < this.layers.length; i++) {
      this.layers[i]?.destroy?.();
    }
    if (this.slicePlane) {
      this.slicePlane.destroy?.();
      this.slicePlane = null;
    }
    this.layers.length = 0;
    this.layerShadeTints.length = 0;
  }

  private isAtlasModeActive(atlasKey: string): boolean {
    const firstSliceKey = getSliceTextureKey(this.spec.id, 0, this.factionAccentColor);
    if (!this.scene.textures?.exists?.(atlasKey)) return false;
    if (this.scene.textures.exists(firstSliceKey)) return false;
    const atlasTex = this.scene.textures.get?.(atlasKey);
    if (atlasTex && typeof atlasTex.has === 'function') {
      return atlasTex.has(getSliceFrameName(0));
    }
    return true;
  }

  private buildVisualLayers(): void {
    this.clearVisualLayers();

    if (!this.scene.add?.image) return;
    const atlasKey = getStackAtlasTextureKey(this.spec.id, this.factionAccentColor);
    const useAtlas = this.isAtlasModeActive(atlasKey);
    const invSuper = 1 / SLICE_BAKE_SUPERSAMPLE;

    if (isValidShadowSpec(this.spec.shadow)) {
      const sh = this.spec.shadow;
      const offsetY = typeof sh.offsetY === 'number' && Number.isFinite(sh.offsetY) ? sh.offsetY : 2;
      const shadowAlpha = typeof sh.alpha === 'number' && Number.isFinite(sh.alpha)
        ? Math.max(0, Math.min(1, sh.alpha))
        : 0.35;
      if (useAtlas) {
        const atlasTex = this.scene.textures?.get?.(atlasKey);
        const hasShadowFrame = !atlasTex || typeof atlasTex.has !== 'function' || atlasTex.has(SHADOW_FRAME_NAME);
        if (hasShadowFrame) {
          const shadowImg = this.scene.add.image(
            0,
            offsetY * this.scaleMultiplier,
            atlasKey,
            SHADOW_FRAME_NAME,
          );
          shadowImg.setOrigin(0.5, 0.5);
          shadowImg.setScale(this.scaleMultiplier * invSuper, this.scaleMultiplier * invSuper);
          this.container.add(shadowImg);
          this.shadow = shadowImg;
        }
      } else if (this.scene.add.ellipse) {
        const shadow = this.scene.add.ellipse(
          0,
          offsetY * this.scaleMultiplier,
          sh.rx * 2 * this.scaleMultiplier,
          sh.ry * 2 * this.scaleMultiplier,
          0x000000,
          shadowAlpha,
        );
        this.container.add(shadow);
        this.shadow = shadow;
      }
    }

    const layouts = computeSliceLayouts(this.spec);
    const foreshorten = this.foreshortenY;
    const planeAngle = isoAngleToSlicePlaneAngle(this.isoAngle, foreshorten);

    // Apply isometric Y-foreshortening on a parent plane container AFTER each slice's
    // local rotation (`S(1, foreshorten) * R(planeAngle)`) so vehicles keep their full
    // width at every heading instead of squishing thin when pointing vertically/diagonally.
    const slicePlane = this.scene.add.container ? this.scene.add.container(0, 0) : null;
    if (slicePlane) {
      if (typeof slicePlane.setScale === 'function') {
        slicePlane.setScale(1, foreshorten);
      } else {
        (slicePlane as unknown as { scaleX?: number; scaleY?: number }).scaleX = 1;
        (slicePlane as unknown as { scaleX?: number; scaleY?: number }).scaleY = foreshorten;
      }
      this.container.add(slicePlane);
      this.slicePlane = slicePlane;
    }

    for (let i = 0; i < layouts.length; i++) {
      const layout = layouts[i];
      const layerY = slicePlane
        ? (layout.offsetY * this.scaleMultiplier) / foreshorten
        : layout.offsetY * this.scaleMultiplier;
      const img = useAtlas
        ? this.scene.add.image(
            0,
            layerY,
            atlasKey,
            getSliceFrameName(layout.sourceSliceIndex),
          )
        : this.scene.add.image(
            0,
            layerY,
            getSliceTextureKey(this.spec.id, layout.sourceSliceIndex, this.factionAccentColor),
          );
      img.setOrigin(0.5, 0.5);
      if (slicePlane) {
        const uniformScale = layout.scaleX * this.scaleMultiplier * invSuper;
        img.setScale(uniformScale, uniformScale);
        img.rotation = planeAngle;
      } else {
        img.setScale(
          layout.scaleX * this.scaleMultiplier * invSuper,
          layout.scaleY * this.scaleMultiplier * invSuper,
        );
        img.rotation = this.isoAngle;
      }
      const tint = this.tintOverride ?? layout.tint;
      if (typeof img.setTint === 'function') {
        img.setTint(tint);
      }
      (slicePlane ?? this.container).add(img);
      this.layers.push(img);
      this.layerShadeTints.push(layout.tint);
    }
  }

  public setSpec(nextSpec: SpriteStackSpec, factionAccentColor?: number): boolean {
    if (this.isDestroyed() || !nextSpec) return false;
    const nextAccent = factionAccentColor !== undefined ? factionAccentColor : this.factionAccentColor;
    if (nextSpec.id === this.spec.id && getAccentKey(nextAccent) === getAccentKey(this.factionAccentColor)) {
      return true;
    }
    if (!ensureSpriteStackTextures(this.scene, nextSpec, nextAccent)) {
      return false;
    }
    this.spec = nextSpec;
    this.foreshortenY = this.computeForeshortenY();
    this.factionAccentColor = nextAccent;
    this.buildVisualLayers();
    return true;
  }

  public setHeading(isoAngle: number): void {
    if (this.isDestroyed() || !Number.isFinite(isoAngle)) return;
    const normalized = normalizeAngle(isoAngle);
    if (Math.abs(normalizeAngle(normalized - this.isoAngle)) < HEADING_UPDATE_EPSILON) {
      return;
    }
    this.isoAngle = normalized;
    const targetRotation = this.slicePlane
      ? isoAngleToSlicePlaneAngle(normalized, this.foreshortenY)
      : normalized;
    for (let i = 0; i < this.layers.length; i++) {
      this.layers[i].rotation = targetRotation;
    }
  }

  public setWorldHeading(dx: number, dy: number): boolean {
    if (this.isDestroyed()) return false;
    const isoAngle = worldVectorToIsoAngle(dx, dy);
    if (isoAngle === null) return false;
    this.setHeading(isoAngle);
    return true;
  }

  public smoothTurnToIsoAngle(targetIsoAngle: number, maxStepRad: number): void {
    if (this.isDestroyed() || !Number.isFinite(targetIsoAngle) || !Number.isFinite(maxStepRad) || maxStepRad <= 0) {
      return;
    }
    const next = stepIsoAngle(this.isoAngle, targetIsoAngle, maxStepRad);
    this.setHeading(next);
  }

  public smoothTurnToWorldHeading(dx: number, dy: number, maxStepRad: number): boolean {
    if (this.isDestroyed() || !Number.isFinite(maxStepRad) || maxStepRad <= 0) return false;
    const targetIsoAngle = worldVectorToIsoAngle(dx, dy);
    if (targetIsoAngle === null) return false;
    this.smoothTurnToIsoAngle(targetIsoAngle, maxStepRad);
    return true;
  }

  public setPosition(x: number, y: number): void {
    if (this.isDestroyed() || !Number.isFinite(x) || !Number.isFinite(y)) return;
    if (this.lastX === x && this.lastY === y) return;
    this.lastX = x;
    this.lastY = y;
    if (typeof this.container.setPosition === 'function') {
      this.container.setPosition(x, y);
    }
  }

  public setDepth(depth: number): void {
    if (this.isDestroyed() || !Number.isFinite(depth)) return;
    if (this.lastDepth === depth) return;
    this.lastDepth = depth;
    if (typeof this.container.setDepth === 'function') {
      this.container.setDepth(depth);
    }
  }

  public setVisible(visible: boolean): void {
    if (this.isDestroyed()) return;
    if (this.container.visible !== visible && typeof this.container.setVisible === 'function') {
      this.container.setVisible(visible);
    }
  }

  public setAlpha(alpha: number): void {
    if (this.isDestroyed() || !Number.isFinite(alpha)) return;
    const clamped = Math.max(0, Math.min(1, alpha));
    if (this.lastAlpha === clamped) return;
    this.lastAlpha = clamped;
    if (typeof this.container.setAlpha === 'function') {
      this.container.setAlpha(clamped);
    }
  }

  public setTintOverride(color: number | null): void {
    if (this.isDestroyed()) return;
    if (color !== null && (typeof color !== 'number' || !Number.isFinite(color))) return;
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
    this.tintOverride = null;
    this.lastX = Number.NaN;
    this.lastY = Number.NaN;
    this.lastDepth = Number.NaN;
    this.lastAlpha = Number.NaN;
    this.clearVisualLayers();
    this.container?.destroy?.();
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

  const startX = typeof options.x === 'number' && Number.isFinite(options.x) ? options.x : 0;
  const startY = typeof options.y === 'number' && Number.isFinite(options.y) ? options.y : 0;
  const container = scene.add.container(startX, startY);
  if (options.parentContainer) {
    options.parentContainer.add(container);
  } else if (options.addToWorldLayer !== false) {
    scene.worldLayer?.add?.(container);
    scene.uiCamera?.ignore?.(container);
  }

  return new SpriteStackInstance(scene, container, spec, options);
}
