import Phaser from 'phaser';

import { MAP_SIZES } from '../../constants';
import { MapSize } from '../../types';
import { yieldToBrowser } from '../../utils/gameLoading';
import { MainScene } from '../MainScene';
import { rendererSupportsBitmapMask } from '../utils/rendererSupport';
import { toIso } from '../utils/iso';

export interface WaterBootstrapProgress {
  progress: number;
  phase: string;
  detail: string;
  processed?: number;
  total?: number;
}

export interface WaterBootstrapResult {
  waterDepthSprite: Phaser.GameObjects.Sprite | null;
  waterWaveSprite: Phaser.GameObjects.TileSprite | null;
  /** Masked shoreline foam field; hidden by the Low graphics profile. */
  waterFoamLayer: Phaser.GameObjects.Container | null;
  waterMaskBounds: Phaser.Geom.Rectangle | null;
  waterShoreChainData: { px: number; py: number; nx: number; ny: number; ph1: number; ph2: number }[][];
}

/**
 * Foam alpha for one texture pixel: luminance driven, with a radial falloff so
 * sprite edges are fully transparent (no hard square seams). Falloff is a
 * smoothstep from 1 at r <= 0.35 to 0 at r >= 0.5 (r = normalized distance
 * from the sprite center, 0.5 = edge). Returns 0-255.
 */
export function computeFoamAlpha(lum: number, r: number): number {
  let falloff: number;
  if (r <= 0.35) {
    falloff = 1;
  } else if (r >= 0.5) {
    falloff = 0;
  } else {
    const t = (r - 0.35) / 0.15;
    falloff = 1 - t * t * (3 - 2 * t);
  }
  return Math.max(0, Math.min(255, Math.round(lum * falloff)));
}

/**
 * Foam placement stride: at least `baseStep` points apart, widened so the
 * estimated sprite count stays within `maxSprites`. Returns stride >= 1.
 */
export function computeFoamStride(totalPoints: number, baseStep: number, maxSprites: number): number {
  if (totalPoints <= 0 || maxSprites <= 0) return baseStep;
  const capped = Math.ceil(totalPoints / maxSprites);
  return Math.max(baseStep, capped);
}

/** First drawable source image of the `waterFoam` texture, if it is an image/canvas. */
export function getFoamSourceImage(scene: MainScene): CanvasImageSource | null {
  try {
    const src = scene.textures.get('waterFoam').getSourceImage();
    return src instanceof HTMLImageElement || src instanceof HTMLCanvasElement
      ? src
      : null;
  } catch {
    return null;
  }
}

/**
 * Canvas fallback for the masked surface grain: paint the foam texture onto
 * the water-only canvas with `source-atop` so it lands only where water
 * pixels already exist. Static (the TileSprite cannot scroll unmasked), but
 * contained by construction: grain can never reach land. No-op without foam.
 */
export function bakeSurfaceGrain(
  waterCanvas: HTMLCanvasElement,
  foam: CanvasImageSource | null,
  alpha: number,
): void {
  if (!foam) return;
  const ctx = waterCanvas.getContext('2d');
  if (!ctx) return;
  const tile = document.createElement('canvas');
  tile.width = 64;
  tile.height = 32;
  const tileCtx = tile.getContext('2d');
  if (!tileCtx) return;
  tileCtx.drawImage(foam, 0, 0, tile.width, tile.height);
  const pattern = ctx.createPattern(tile, 'repeat');
  if (!pattern) return;
  ctx.save();
  ctx.globalCompositeOperation = 'source-atop';
  ctx.globalAlpha = alpha;
  ctx.fillStyle = pattern;
  ctx.fillRect(0, 0, waterCanvas.width, waterCanvas.height);
  ctx.restore();
}

type WaterPoly = {
  pts: { x: number; y: number }[];
  depth: number;
  shore: boolean;
  isCross: boolean[];
};

/**
 * Builds fixed-map water without monopolizing the browser main thread.
 * Gameplay terrain/pathfinding stay full resolution. Only the water rendering
 * mesh/canvas are adaptively downsampled on large maps.
 */
export class WaterBootstrap {
  private foamSprites: Phaser.GameObjects.Image[] = [];
  /** One masked container for the whole foam field (see the foam block in initialize()). */
  private foamLayer: Phaser.GameObjects.Container | null = null;
  /** Targetless addCounter tweens: killTweensOf cannot reach them, so track explicitly. */
  private foamTweens: Phaser.Tweens.Tween[] = [];
  private foamMaskSprite: Phaser.GameObjects.Sprite | null = null;
  /** Hidden sprite that sources the wave TileSprite's bitmap mask. */
  private waveMaskSprite: Phaser.GameObjects.Sprite | null = null;
  constructor(private readonly scene: MainScene) {}

  /**
   * Destroy prior foam sprites, counter tweens and the mask sprite so re-init
   * never accumulates them. Guards for scene/tweens being undefined during shutdown.
   */
  private disposeFoam(): void {
    for (const tw of this.foamTweens) {
      tw.stop();
      this.scene?.tweens?.remove(tw);
    }
    this.foamTweens = [];
    for (const f of this.foamSprites) f.destroy();
    this.foamSprites = [];
    this.foamLayer?.destroy();
    this.foamLayer = null;
    this.foamMaskSprite?.destroy();
    this.foamMaskSprite = null;
    this.waveMaskSprite?.destroy();
    this.waveMaskSprite = null;
  }

  async initialize(onProgress?: (progress: WaterBootstrapProgress) => void): Promise<WaterBootstrapResult> {
    this.disposeFoam();
    const scene = this.scene;
    const sourceDim = scene.terrainSystem.getGridDimensions();
    const grid = scene.terrainSystem.getHeightMapData();
    const level = scene.terrainSystem.getWaterLevel();
    const maskClip = rendererSupportsBitmapMask(
      (scene.game as { renderer?: { type?: number } } | undefined)?.renderer,
    );

    const isHuge = scene.mapWidth >= MAP_SIZES[MapSize.HUGE];
    const isLarge = scene.mapWidth >= MAP_SIZES[MapSize.LARGE];
    const sampleScale = isHuge ? 8 : isLarge ? 4 : 1;
    const canvasScale = isHuge ? 0.125 : isLarge ? 0.25 : 1;
    const detailedWaterAccents = !isLarge;

    const dim = {
      width: Math.ceil(sourceDim.width / sampleScale),
      height: Math.ceil(sourceDim.height / sampleScale),
      cellSize: sourceDim.cellSize * sampleScale,
    };
    const cellSize = dim.cellSize;

    onProgress?.({
      progress: 0.02,
      phase: 'Shaping coastlines',
      detail: `Tracing water mesh at ${cellSize}px visual resolution`,
      processed: 0,
      total: dim.height,
    });
    await yieldToBrowser();

    const shallowR = 40, shallowG = 175, shallowB = 210;
    const deepR = 12, deepG = 70, deepB = 145;
    const blurPad = 4;
    const sample = (wx: number, wy: number) => scene.terrainSystem.getHeightInterpolated(wx, wy);
    const edgePt = (
      ax: number, ay: number, ha: number,
      bx: number, by: number, hb: number,
    ) => {
      const t = (level - ha) / (hb - ha || 1e-6);
      return toIso(ax + (bx - ax) * t, ay + (by - ay) * t);
    };

    const waterPolys: WaterPoly[] = [];
    let wMinX = Infinity, wMinY = Infinity, wMaxX = -Infinity, wMaxY = -Infinity;
    const expand = (pts: { x: number; y: number }[]) => {
      for (const p of pts) {
        if (p.x < wMinX) wMinX = p.x;
        if (p.x > wMaxX) wMaxX = p.x;
        if (p.y < wMinY) wMinY = p.y;
        if (p.y > wMaxY) wMaxY = p.y;
      }
    };

    let sliceStart = performance.now();
    for (let gy = 0; gy < dim.height; gy++) {
      for (let gx = 0; gx < dim.width; gx++) {
        const wx = gx * cellSize;
        const wy = gy * cellSize;
        const h0 = sample(wx, wy);
        const h1 = sample(wx + cellSize, wy);
        const h2 = sample(wx + cellSize, wy + cellSize);
        const h3 = sample(wx, wy + cellSize);
        const m0 = h0 < level ? 1 : 0;
        const m1 = h1 < level ? 1 : 0;
        const m2 = h2 < level ? 1 : 0;
        const m3 = h3 < level ? 1 : 0;
        const mask = m0 | (m1 << 1) | (m2 << 2) | (m3 << 3);
        if (mask === 0) continue;

        const c0 = toIso(wx, wy);
        const c1 = toIso(wx + cellSize, wy);
        const c2 = toIso(wx + cellSize, wy + cellSize);
        const c3 = toIso(wx, wy + cellSize);
        const e0 = () => edgePt(wx, wy, h0, wx + cellSize, wy, h1);
        const e1 = () => edgePt(wx + cellSize, wy, h1, wx + cellSize, wy + cellSize, h2);
        const e2 = () => edgePt(wx + cellSize, wy + cellSize, h2, wx, wy + cellSize, h3);
        const e3 = () => edgePt(wx, wy + cellSize, h3, wx, wy, h0);

        let depthSum = 0;
        let wetCount = 0;
        for (const height of [h0, h1, h2, h3]) {
          if (height < level) {
            depthSum += (level - height) / level;
            wetCount++;
          }
        }
        const depth = Math.min(1, depthSum / Math.max(1, wetCount));

        if (mask === 5) {
          const a = [c0, e0(), e3()];
          const b = [c2, e1(), e2()];
          waterPolys.push({ pts: a, depth, shore: true, isCross: [false, true, true] });
          waterPolys.push({ pts: b, depth, shore: true, isCross: [false, true, true] });
          expand(a);
          expand(b);
          continue;
        }
        if (mask === 10) {
          const a = [c1, e0(), e1()];
          const b = [c3, e2(), e3()];
          waterPolys.push({ pts: a, depth, shore: true, isCross: [false, true, true] });
          waterPolys.push({ pts: b, depth, shore: true, isCross: [false, true, true] });
          expand(a);
          expand(b);
          continue;
        }

        let pts: { x: number; y: number }[];
        let isCross: boolean[];
        switch (mask) {
          case 1: pts = [c0, e0(), e3()]; isCross = [false, true, true]; break;
          case 2: pts = [c1, e1(), e0()]; isCross = [false, true, true]; break;
          case 3: pts = [c0, c1, e1(), e3()]; isCross = [false, false, true, true]; break;
          case 4: pts = [c2, e2(), e1()]; isCross = [false, true, true]; break;
          case 6: pts = [c1, c2, e2(), e0()]; isCross = [false, false, true, true]; break;
          case 7: pts = [c0, c1, c2, e2(), e3()]; isCross = [false, false, false, true, true]; break;
          case 8: pts = [c3, e3(), e2()]; isCross = [false, true, true]; break;
          case 9: pts = [c0, e0(), e2(), c3]; isCross = [false, true, true, false]; break;
          case 11: pts = [c0, c1, e1(), e2(), c3]; isCross = [false, false, true, true, false]; break;
          case 12: pts = [c2, c3, e3(), e1()]; isCross = [false, false, true, true]; break;
          case 13: pts = [c0, e0(), e1(), c2, c3]; isCross = [false, true, true, false, false]; break;
          case 14: pts = [c1, c2, c3, e3(), e0()]; isCross = [false, false, false, true, true]; break;
          default: pts = [c0, c1, c2, c3]; isCross = [false, false, false, false]; break;
        }
        waterPolys.push({ pts, depth, shore: mask !== 15, isCross });
        expand(pts);
      }

      if (performance.now() - sliceStart >= 8) {
        onProgress?.({
          progress: 0.02 + ((gy + 1) / dim.height) * 0.36,
          phase: 'Shaping coastlines',
          detail: 'Tracing water surface',
          processed: gy + 1,
          total: dim.height,
        });
        await yieldToBrowser();
        sliceStart = performance.now();
      }
    }

    onProgress?.({
      progress: 0.40,
      phase: 'Shaping coastlines',
      detail: `${waterPolys.length.toLocaleString()} water polygons traced`,
      processed: dim.height,
      total: dim.height,
    });
    await yieldToBrowser();

    if (waterPolys.length === 0) {
      await this.finishEnvironment(level, onProgress);
      return {
        waterDepthSprite: null,
        waterWaveSprite: null,
        waterFoamLayer: null,
        waterMaskBounds: null,
        waterShoreChainData: [],
      };
    }

    const waterMaskBounds = new Phaser.Geom.Rectangle(
      wMinX - blurPad,
      wMinY - blurPad,
      Math.ceil(wMaxX - wMinX) + blurPad * 2,
      Math.ceil(wMaxY - wMinY) + blurPad * 2,
    );
    const wb = waterMaskBounds;
    const depthCvs = document.createElement('canvas');
    depthCvs.width = Math.max(1, Math.ceil(wb.width * canvasScale));
    depthCvs.height = Math.max(1, Math.ceil(wb.height * canvasScale));
    const dCtx = depthCvs.getContext('2d')!;

    onProgress?.({
      progress: 0.44,
      phase: 'Rendering water',
      detail: `Rasterizing ${depthCvs.width}×${depthCvs.height} water mask`,
      processed: 0,
      total: waterPolys.length,
    });
    await yieldToBrowser();

    sliceStart = performance.now();
    for (let polyIndex = 0; polyIndex < waterPolys.length; polyIndex++) {
      const poly = waterPolys[polyIndex];
      const t = poly.depth;
      const alpha = poly.shore ? (0.65 + 0.25 * t) : (0.92 + 0.08 * t);
      const r = Math.floor(shallowR + (deepR - shallowR) * t);
      const gg = Math.floor(shallowG + (deepG - shallowG) * t);
      const b = Math.floor(shallowB + (deepB - shallowB) * t);
      dCtx.fillStyle = `rgba(${r},${gg},${b},${alpha})`;
      dCtx.beginPath();
      const p0 = poly.pts[0];
      dCtx.moveTo((p0.x - wb.x) * canvasScale, (p0.y - wb.y) * canvasScale);
      for (let i = 1; i < poly.pts.length; i++) {
        dCtx.lineTo((poly.pts[i].x - wb.x) * canvasScale, (poly.pts[i].y - wb.y) * canvasScale);
      }
      dCtx.closePath();
      dCtx.fill();

      if (performance.now() - sliceStart >= 8) {
        onProgress?.({
          progress: 0.44 + ((polyIndex + 1) / waterPolys.length) * 0.14,
          phase: 'Rendering water',
          detail: 'Painting water depth mask',
          processed: polyIndex + 1,
          total: waterPolys.length,
        });
        await yieldToBrowser();
        sliceStart = performance.now();
      }
    }

    const waterShoreChains = await this.buildShoreChains(waterPolys, wb, onProgress);
    const waterShoreChainData = waterShoreChains.map((chain) => {
      const points: { px: number; py: number; nx: number; ny: number; ph1: number; ph2: number }[] = [];
      for (let i = 0; i < chain.length; i += 2) {
        const px = chain[i], py = chain[i + 1];
        const dx = wb.width * 0.5 - px, dy = wb.height * 0.5 - py;
        const len = Math.sqrt(dx * dx + dy * dy) || 1;
        points.push({ px, py, nx: dx / len, ny: dy / len, ph1: px * 0.015 + py * 0.01, ph2: px * 0.007 - py * 0.013 });
      }
      return points;
    });

    let waterCanvas = depthCvs;
    if (detailedWaterAccents) {
      onProgress?.({ progress: 0.68, phase: 'Rendering water', detail: 'Softening shoreline edges' });
      await yieldToBrowser();
      const softCvs = document.createElement('canvas');
      softCvs.width = depthCvs.width;
      softCvs.height = depthCvs.height;
      const sCtx = softCvs.getContext('2d')!;
      sCtx.filter = 'blur(1px)';
      sCtx.drawImage(depthCvs, 0, 0);
      sCtx.filter = 'none';
      waterCanvas = softCvs;
    }

    if (scene.textures.exists('_waterDepth')) scene.textures.remove('_waterDepth');
    // Bitmap masks are WebGL-only. On Canvas the masked overlays below would
    // paint their foam grain across the whole `wb` rectangle (land included),
    // so bake a static grain into the water-only canvas instead.
    if (!maskClip) bakeSurfaceGrain(waterCanvas, getFoamSourceImage(scene), 0.09);
    scene.textures.addCanvas('_waterDepth', waterCanvas);
    const waterDepthSprite = scene.add.sprite(wb.x, wb.y, '_waterDepth').setOrigin(0);
    waterDepthSprite.setDepth(-9000);
    waterDepthSprite.setDisplaySize(wb.width, wb.height);
    scene.worldLayer.add(waterDepthSprite);

    // Full-bounds surface grain. Only ever masked (never unmasked) on WebGL:
    // its texture is opaque so it must stay clipped to the water shape.
    let waterWaveSprite: Phaser.GameObjects.TileSprite | null = null;
    if (maskClip) {
      waterWaveSprite = scene.add.tileSprite(wb.x, wb.y, wb.width, wb.height, 'waterFoam').setOrigin(0);
      waterWaveSprite.setDepth(-8999);
      // Cycle 5 — calmer surface grain; shoreline foam sprites carry the breakers.
      waterWaveSprite.setAlpha(0.09);
      waterWaveSprite.setTileScale(0.29, 0.145);
      waterWaveSprite.setData('calmBaseAlpha', 0.09);
      scene.worldLayer.add(waterWaveSprite);
    }

    if (detailedWaterAccents && waterShoreChainData.length > 0) {
      const shoreCvs = document.createElement('canvas');
      shoreCvs.width = Math.max(1, Math.ceil(wb.width));
      shoreCvs.height = Math.max(1, Math.ceil(wb.height));
      const sctx = shoreCvs.getContext('2d')!;
      sctx.strokeStyle = 'rgba(255,255,255,0.18)';
      sctx.lineWidth = 2;
      sctx.lineCap = 'round';
      sctx.lineJoin = 'round';
      for (const points of waterShoreChainData) {
        sctx.beginPath();
        for (let i = 0; i < points.length; i++) {
          const point = points[i];
          if (i === 0) sctx.moveTo(point.px, point.py);
          else sctx.lineTo(point.px, point.py);
        }
        sctx.stroke();
      }
      if (scene.textures.exists('_waterShore')) scene.textures.remove('_waterShore');
      scene.textures.addCanvas('_waterShore', shoreCvs);
      const shoreSprite = scene.add.sprite(wb.x, wb.y, '_waterShore').setOrigin(0);
      shoreSprite.setDepth(-8998);
      scene.worldLayer.add(shoreSprite);

      // Cycle 5 — foam sprites: place an animated foam image every Nth shore
      // point so breakers pulse and fade. Individual tweens are cheap (one per
      // sprite, staggered phase).
      // Mask-dependent foam only when masks actually clip (WebGL). On Canvas
      // these Images would render unmasked and drift onto land.
      if (maskClip) {
      // Masking strategy: BITMAP MASK via the water depth canvas. The The
      // `_waterDepth` texture is painted with opaque pixels only on water
      // polygons (land is transparent) and waterDepthSprite stays alive for
      // the scene lifetime, so clipping every foam Image to it guarantees foam
      // never renders over land. Foam Images live in the same worldLayer /
      // camera as the existing masked waterWaveSprite, so the container is
      // identical to a proven bitmap-mask setup. A dedicated hidden mask
      // sprite is used (not waterDepthSprite itself) because Phaser does not
      // render a GameObject that is bound as a bitmap mask source.
      // Texture: waterFoam source is a full-bleed JPEG (no alpha). Carve a
      // runtime canvas with luminance alpha + radial falloff so foam sprites
      // never show hard square seams.
      if (!scene.textures.exists('waterFoamAlpha')) {
        const src = scene.textures.get('waterFoam').getSourceImage();
        if (src instanceof HTMLImageElement || src instanceof HTMLVideoElement || src instanceof HTMLCanvasElement) {
          const c = document.createElement('canvas');
          c.width = (src as HTMLImageElement).width || 64;
          c.height = (src as HTMLImageElement).height || 64;
          const ctx = c.getContext('2d')!;
          ctx.drawImage(src as CanvasImageSource, 0, 0);
          const img = ctx.getImageData(0, 0, c.width, c.height);
          const halfW = c.width * 0.5, halfH = c.height * 0.5;
          for (let y = 0; y < c.height; y++) {
            for (let x = 0; x < c.width; x++) {
              const i = (y * c.width + x) * 4;
              const lum = (img.data[i] * 299 + img.data[i + 1] * 587 + img.data[i + 2] * 114) / 1000;
              const nx = (x + 0.5 - halfW) / halfW;
              const ny = (y + 0.5 - halfH) / halfH;
              const r = Math.sqrt(nx * nx + ny * ny);
              img.data[i + 3] = computeFoamAlpha(lum, r);
              img.data[i] = 255; img.data[i + 1] = 255; img.data[i + 2] = 255;
            }
          }
          ctx.putImageData(img, 0, 0);
          scene.textures.addCanvas('waterFoamAlpha', c);
        }
      }
      const foamKey = scene.textures.exists('waterFoamAlpha') ? 'waterFoamAlpha' : 'waterFoam';

      // Density: chain points are one marching-squares cell apart. FOAM_STEP
      // spaces sprites widely; computeFoamStride widens it further so the total
      // sprite count never exceeds FOAM_MAX_SPRITES on huge shorelines.
      const FOAM_BASE_STEP = 14;
      const FOAM_MAX_SPRITES = 400;
      let totalShorePoints = 0;
      for (const points of waterShoreChainData) totalShorePoints += points.length;
      const foamStride = computeFoamStride(totalShorePoints, FOAM_BASE_STEP, FOAM_MAX_SPRITES);

      // Drift: nx/ny is a unit vector toward the water bounds center, i.e.
      // toward the water body for lakes. The masked sprite therefore drifts
      // ALONG +nx/+ny (waterward, max 2px) so it stays over water; the mask
      // clips any residual overshoot on irregular coasts. (The old -nx drift
      // pushed foam inland onto land.)
      const foamMaskSprite = scene.add.sprite(wb.x, wb.y, '_waterDepth').setOrigin(0).setVisible(false);
      foamMaskSprite.setDisplaySize(wb.width, wb.height);
      this.foamMaskSprite = foamMaskSprite;
      const foamMask = foamMaskSprite.createBitmapMask();

      // One mask for the whole foam field. Phaser runs a stencil pass per masked
      // game object, so masking each of the ~100 foam sprites separately cost
      // seconds per frame on a software rasteriser while the world layer was
      // hidden and the coast itself was cheap (#378). Masking the container
      // clips exactly the same pixels in a single pass.
      const foamLayer = scene.add.container(0, 0).setDepth(-8997);
      foamLayer.setMask(foamMask);
      this.foamLayer = foamLayer;
      scene.worldLayer.add(foamLayer);

      for (const points of waterShoreChainData) {
        for (let i = 0; i < points.length; i += foamStride) {
          const p = points[i];
          const foam = scene.add.image(wb.x + p.px, wb.y + p.py, foamKey);
          foam.setScale(0.12);
          foam.setAlpha(0);
          foam.setData('baseScale', 0.12);
          foamLayer.add(foam);
          this.foamSprites.push(foam);
          if (scene.tweens) {
            const phase = (i * 37) % 1000;
            this.foamTweens.push(scene.tweens.addCounter({
              from: 0, to: 1000, duration: 4200, repeat: -1, delay: phase,
              onUpdate: (tw: Phaser.Tweens.Tween) => {
                // Destroyed/removed this frame (disposeFoam or scene shutdown): no-op.
                if (!foam.scene) return;
                const k = (tw.getValue() ?? 0) / 1000;
                foam.setAlpha(0.35 * Math.sin(k * Math.PI));
                foam.setScale(0.12 + k * 0.08);
                foam.setPosition(wb.x + p.px + p.nx * k * 2, wb.y + p.py + p.ny * k * 2);
              },
            }));
          }
        }
      }
      }
    }

    if (waterWaveSprite) {
      const maskSprite = scene.add.sprite(wb.x, wb.y, '_waterDepth').setOrigin(0).setVisible(false);
      maskSprite.setDisplaySize(wb.width, wb.height);
      this.waveMaskSprite = maskSprite;
      waterWaveSprite.setMask(maskSprite.createBitmapMask());
    }

    onProgress?.({
      progress: 0.76,
      phase: 'Preparing navigation',
      detail: 'Blocking deep water from pathfinding',
    });
    await yieldToBrowser();
    await this.finishEnvironment(level, onProgress);

    // eslint-disable-next-line no-console
    console.log(
      '[Water] adaptive smooth MS water:',
      waterPolys.length,
      '/',
      grid.length,
      `sample=${sampleScale}x canvas=${canvasScale}x`,
    );

    return {
      waterDepthSprite,
      waterWaveSprite,
      waterFoamLayer: this.foamLayer,
      waterMaskBounds,
      waterShoreChainData,
    };
  }

  private async buildShoreChains(
    waterPolys: WaterPoly[],
    wb: Phaser.Geom.Rectangle,
    onProgress?: (progress: WaterBootstrapProgress) => void,
  ): Promise<number[][]> {
    const segSet = new Set<string>();
    const segments: [number, number, number, number][] = [];
    let sliceStart = performance.now();

    for (let polyIndex = 0; polyIndex < waterPolys.length; polyIndex++) {
      const poly = waterPolys[polyIndex];
      const n = poly.pts.length;
      for (let i = 0; i < n; i++) {
        const ni = (i + 1) % n;
        if (!(poly.isCross[i] && poly.isCross[ni])) continue;
        const p1 = poly.pts[i], p2 = poly.pts[ni];
        const lx1 = p1.x - wb.x, ly1 = p1.y - wb.y;
        const lx2 = p2.x - wb.x, ly2 = p2.y - wb.y;
        const key = lx1 < lx2 || (lx1 === lx2 && ly1 < ly2)
          ? `${(lx1 * 10 | 0)},${(ly1 * 10 | 0)},${(lx2 * 10 | 0)},${(ly2 * 10 | 0)}`
          : `${(lx2 * 10 | 0)},${(ly2 * 10 | 0)},${(lx1 * 10 | 0)},${(ly1 * 10 | 0)}`;
        if (segSet.has(key)) continue;
        segSet.add(key);
        segments.push([lx1, ly1, lx2, ly2]);
      }

      if (performance.now() - sliceStart >= 8) {
        onProgress?.({
          progress: 0.58 + ((polyIndex + 1) / waterPolys.length) * 0.08,
          phase: 'Shaping coastlines',
          detail: 'Linking shoreline segments',
          processed: polyIndex + 1,
          total: waterPolys.length,
        });
        await yieldToBrowser();
        sliceStart = performance.now();
      }
    }

    const used = new Uint8Array(segments.length);
    const epMap = new Map<string, number[]>();
    const endpointKey = (x: number, y: number) => `${(x * 10 | 0)},${(y * 10 | 0)}`;
    for (let i = 0; i < segments.length; i++) {
      const [x1, y1, x2, y2] = segments[i];
      let a = epMap.get(endpointKey(x1, y1));
      if (!a) { a = []; epMap.set(endpointKey(x1, y1), a); }
      a.push(i);
      let b = epMap.get(endpointKey(x2, y2));
      if (!b) { b = []; epMap.set(endpointKey(x2, y2), b); }
      b.push(i);
    }

    const chains: number[][] = [];
    sliceStart = performance.now();
    for (let i = 0; i < segments.length; i++) {
      if (used[i]) continue;
      used[i] = 1;
      const chain: number[] = [segments[i][0], segments[i][1], segments[i][2], segments[i][3]];
      let cx = segments[i][2], cy = segments[i][3];
      let forward = true;
      while (forward) {
        forward = false;
        for (const nextIndex of (epMap.get(endpointKey(cx, cy)) || [])) {
          if (used[nextIndex]) continue;
          used[nextIndex] = 1;
          const [sx, sy, ex, ey] = segments[nextIndex];
          if (Math.abs(sx - cx) < 0.2 && Math.abs(sy - cy) < 0.2) {
            chain.push(ex, ey);
            cx = ex;
            cy = ey;
            forward = true;
            break;
          }
          if (Math.abs(ex - cx) < 0.2 && Math.abs(ey - cy) < 0.2) {
            chain.push(sx, sy);
            cx = sx;
            cy = sy;
            forward = true;
            break;
          }
        }
      }
      if (chain.length >= 6) chains.push(chain);

      if (performance.now() - sliceStart >= 8) {
        onProgress?.({
          progress: 0.66,
          phase: 'Shaping coastlines',
          detail: 'Merging shoreline chains',
          processed: i + 1,
          total: segments.length,
        });
        await yieldToBrowser();
        sliceStart = performance.now();
      }
    }

    return chains;
  }

  private async finishEnvironment(
    level: number,
    onProgress?: (progress: WaterBootstrapProgress) => void,
  ): Promise<void> {
    const scene = this.scene;
    scene.pathfinder.applyWaterMask(
      (wx, wy) => scene.terrainSystem.getHeightAt(wx, wy),
      level,
    );

    onProgress?.({ progress: 0.82, phase: 'Growing world', detail: 'Drawing terrain overlays' });
    await yieldToBrowser();
    scene.mapGenerationSystem.createEnvironment();

    onProgress?.({ progress: 0.88, phase: 'Growing world', detail: 'Finding fertile ground' });
    await yieldToBrowser();
    scene.mapGenerationSystem.generateFertileZones();

    onProgress?.({ progress: 0.93, phase: 'Growing world', detail: 'Planting forests and spawning wildlife' });
    await yieldToBrowser();
    await scene.mapGenerationSystem.generateForestsAndAnimalsAsync((work) => {
      const ratio = work.total > 0 ? work.processed / work.total : 0;
      onProgress?.({
        progress: 0.93 + ratio * 0.06,
        phase: 'Growing world',
        detail: work.detail || 'Planting forests and spawning wildlife',
        processed: work.processed,
        total: work.total,
      });
    });

    onProgress?.({ progress: 1, phase: 'World environment ready', detail: 'Terrain, water, forests and wildlife are ready' });
    await yieldToBrowser();
  }
}
