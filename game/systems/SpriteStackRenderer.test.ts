import { describe, expect, it, vi } from 'vitest';
import {
  BATTERING_RAM_STACK_SPEC,
  CART_FOOD_STACK_SPEC,
  CART_WOOD_STACK_SPEC,
  WAR_CHARIOT_STACK_SPEC,
  computeSliceLayouts,
  isoAngleToSlicePlaneAngle,
  worldVectorToIsoAngle,
} from '../runtime/SpriteStackModel';
import {
  createSpriteStack,
  drawPrimitiveToCanvas,
  ensureSpriteStackTextures,
  getSliceFrameName,
  getStackAtlasTextureKey,
  type SpriteStackSceneLike,
} from './SpriteStackRenderer';

function createMockCanvasContext(): CanvasRenderingContext2D {
  return {
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    translate: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    ellipse: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
  } as unknown as CanvasRenderingContext2D;
}

function createMockScene() {
  const textures = new Map<
    string,
    {
      frames: Set<string>;
      add: ReturnType<typeof vi.fn>;
      has: (frame: string) => boolean;
      refresh: ReturnType<typeof vi.fn>;
      setFilter: ReturnType<typeof vi.fn>;
    }
  >();
  const createdImages: Array<{
    x: number;
    y: number;
    key: string;
    frame?: string | number;
    rotation: number;
    scaleX: number;
    scaleY: number;
    tint: number;
    destroyed: boolean;
    setOrigin: ReturnType<typeof vi.fn>;
    setScale: ReturnType<typeof vi.fn>;
    setTint: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
  }> = [];
  const createdContainers: Array<{
    x: number;
    y: number;
    scaleX: number;
    scaleY: number;
    depth: number;
    visible: boolean;
    alpha: number;
    children: unknown[];
    destroyed: boolean;
    add: ReturnType<typeof vi.fn>;
    setScale: ReturnType<typeof vi.fn>;
    setPosition: ReturnType<typeof vi.fn>;
    setDepth: ReturnType<typeof vi.fn>;
    setVisible: ReturnType<typeof vi.fn>;
    setAlpha: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
  }> = [];

  const createCanvas = vi.fn((key: string) => {
    const ctx = createMockCanvasContext();
    const frames = new Set<string>();
    const tex = {
      frames,
      getContext: () => ctx,
      add: vi.fn((name: string) => {
        frames.add(name);
      }),
      has: (name: string) => frames.has(name),
      refresh: vi.fn(),
      setFilter: vi.fn(),
    };
    textures.set(key, tex);
    return tex;
  });

  const addEllipse = vi.fn(() => ({
    destroy: vi.fn(),
  }) as unknown as Phaser.GameObjects.Ellipse);

  const scene: SpriteStackSceneLike = {
    textures: {
      exists: (key: string) => textures.has(key),
      get: (key: string) => textures.get(key),
      createCanvas: createCanvas as unknown as NonNullable<SpriteStackSceneLike['textures']>['createCanvas'],
    },
    add: {
      container: vi.fn((x = 0, y = 0) => {
        const c = {
          x,
          y,
          scaleX: 1,
          scaleY: 1,
          depth: 0,
          visible: true,
          alpha: 1,
          children: [] as unknown[],
          destroyed: false,
          add: vi.fn((child: unknown) => {
            c.children.push(child);
            return c;
          }),
          setScale: vi.fn((sx: number, sy?: number) => {
            c.scaleX = sx;
            c.scaleY = sy ?? sx;
            return c;
          }),
          setPosition: vi.fn((nx: number, ny: number) => {
            c.x = nx;
            c.y = ny;
            return c;
          }),
          setDepth: vi.fn((d: number) => {
            c.depth = d;
            return c;
          }),
          setVisible: vi.fn((v: boolean) => {
            c.visible = v;
            return c;
          }),
          setAlpha: vi.fn((a: number) => {
            c.alpha = a;
            return c;
          }),
          destroy: vi.fn(() => {
            c.destroyed = true;
          }),
        };
        createdContainers.push(c);
        return c as unknown as Phaser.GameObjects.Container;
      }),
      image: vi.fn((x: number, y: number, key: string, frame?: string | number) => {
        const img = {
          x,
          y,
          key,
          frame,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          tint: 0xffffff,
          destroyed: false,
          setOrigin: vi.fn(() => img),
          setScale: vi.fn((sx: number, sy?: number) => {
            img.scaleX = sx;
            img.scaleY = sy ?? sx;
            return img;
          }),
          setTint: vi.fn((t: number) => {
            img.tint = t;
            return img;
          }),
          destroy: vi.fn(() => {
            img.destroyed = true;
          }),
        };
        createdImages.push(img);
        return img as unknown as Phaser.GameObjects.Image;
      }),
      ellipse: addEllipse,
    },
    worldLayer: { add: vi.fn() },
    uiCamera: { ignore: vi.fn() },
  };

  return { scene, createCanvas, textures, createdImages, createdContainers, addEllipse };
}

describe('SpriteStackRenderer', () => {
  it('returns false / null cleanly in headless scenes without canvas texture support', () => {
    const headlessScene: SpriteStackSceneLike = {};
    expect(ensureSpriteStackTextures(headlessScene, CART_FOOD_STACK_SPEC)).toBe(false);
    expect(createSpriteStack(headlessScene, CART_FOOD_STACK_SPEC)).toBeNull();
  });

  it('bakes all slices and contact shadow into a single cached atlas texture', () => {
    const { scene, createCanvas, textures } = createMockScene();

    expect(ensureSpriteStackTextures(scene, BATTERING_RAM_STACK_SPEC, 0x3b82f6)).toBe(true);
    expect(createCanvas).toHaveBeenCalledTimes(1);
    const atlasKey = getStackAtlasTextureKey(BATTERING_RAM_STACK_SPEC.id, 0x3b82f6);
    const atlasTex = textures.get(atlasKey);
    expect(atlasTex).toBeDefined();
    expect(atlasTex!.has(getSliceFrameName(0))).toBe(true);
    expect(atlasTex!.has('shadow')).toBe(true);

    // Calling again for the same spec & accent performs zero extra canvas bakes
    expect(ensureSpriteStackTextures(scene, BATTERING_RAM_STACK_SPEC, 0x3b82f6)).toBe(true);
    expect(createCanvas).toHaveBeenCalledTimes(1);
  });

  it('creates batched stacked layers with vertical elevation, AO tints, and synchronized 360-degree rotation', () => {
    const { scene, createdImages, createdContainers, addEllipse } = createMockScene();
    const stack = createSpriteStack(scene, WAR_CHARIOT_STACK_SPEC, {
      x: 120,
      y: 80,
      factionAccentColor: 0xef4444,
    });

    expect(stack).not.toBeNull();
    const expectedLayers = computeSliceLayouts(WAR_CHARIOT_STACK_SPEC).length;
    expect(stack!.getLayerCount()).toBe(expectedLayers);
    // Contact shadow is baked into the atlas instead of emitting an Ellipse Shape
    expect(addEllipse).not.toHaveBeenCalled();
    expect(createdImages).toHaveLength(expectedLayers + 1);
    // Root vehicle container + foreshortened slice-plane container
    expect(createdContainers).toHaveLength(2);
    expect(createdContainers[1].scaleX).toBe(1);
    expect(createdContainers[1].scaleY).toBeCloseTo(WAR_CHARIOT_STACK_SPEC.isoForeshortenY, 5);

    const sliceImages = createdImages.filter((img) => img.frame !== 'shadow');
    expect(sliceImages).toHaveLength(expectedLayers);

    // Every image shares the same batched atlas texture key
    const expectedAtlasKey = getStackAtlasTextureKey(WAR_CHARIOT_STACK_SPEC.id, 0xef4444);
    for (const img of createdImages) {
      expect(img.key).toBe(expectedAtlasKey);
    }

    // Layers stack strictly upward (decreasing Y)
    for (let i = 1; i < sliceImages.length; i++) {
      expect(sliceImages[i].y).toBeLessThan(sliceImages[i - 1].y);
    }

    // Rotating to a world heading updates every slice image to the un-foreshortened plane angle
    // while keeping slice scales uniform so rotated vehicles never squish thin
    expect(stack!.setWorldHeading(1, 0)).toBe(true);
    const expectedIso = worldVectorToIsoAngle(1, 0)!;
    const expectedPlaneAngle = isoAngleToSlicePlaneAngle(expectedIso, WAR_CHARIOT_STACK_SPEC.isoForeshortenY);
    expect(stack!.getHeading()).toBeCloseTo(expectedIso, 5);
    for (const img of sliceImages) {
      expect(img.rotation).toBeCloseTo(expectedPlaneAngle, 5);
      expect(img.scaleX).toBeCloseTo(img.scaleY, 5);
    }

    // Tint override applies and clears back to per-layer AO tints
    stack!.setTintOverride(0xff8800);
    for (const img of sliceImages) {
      expect(img.tint).toBe(0xff8800);
    }
    stack!.setTintOverride(null);
    expect(sliceImages[0].tint).toBeLessThan(sliceImages[sliceImages.length - 1].tint);

    stack!.destroy();
    expect(stack!.isDestroyed()).toBe(true);
    expect(createdContainers[0].destroyed).toBe(true);
    for (const img of createdImages) {
      expect(img.destroyed).toBe(true);
    }
  });

  it('supports swapping specs cleanly when recycling a pooled vehicle slot', () => {
    const { scene } = createMockScene();
    const stack = createSpriteStack(scene, CART_FOOD_STACK_SPEC)!;
    expect(stack.getSpecId()).toBe(CART_FOOD_STACK_SPEC.id);

    const swapped = stack.setSpec(CART_WOOD_STACK_SPEC);
    expect(swapped).toBe(true);
    expect(stack.getSpecId()).toBe(CART_WOOD_STACK_SPEC.id);
    expect(stack.getLayerCount()).toBe(computeSliceLayouts(CART_WOOD_STACK_SPEC).length);
  });

  it('deduplicates unchanged 60Hz setPosition, setDepth, and setAlpha calls and ignores non-finite values', () => {
    const { scene, createdContainers } = createMockScene();
    const stack = createSpriteStack(scene, CART_FOOD_STACK_SPEC, { x: 120, y: 80 })!;
    const rootContainer = createdContainers[0];

    // Initial coordinates already match container (120, 80) -> skipped
    stack.setPosition(120, 80);
    expect(rootContainer.setPosition).not.toHaveBeenCalled();

    // New coordinates fire once; repeated identical calls are skipped
    stack.setPosition(150, 95);
    stack.setPosition(150, 95);
    stack.setPosition(Number.NaN, 95);
    stack.setPosition(150, Number.POSITIVE_INFINITY);
    expect(rootContainer.setPosition).toHaveBeenCalledTimes(1);
    expect(rootContainer.setPosition).toHaveBeenCalledWith(150, 95);

    // Depth updates fire only when changed and ignore non-finite values
    stack.setDepth(420);
    stack.setDepth(420);
    stack.setDepth(Number.NaN);
    expect(rootContainer.setDepth).toHaveBeenCalledTimes(1);
    expect(rootContainer.setDepth).toHaveBeenCalledWith(420);
    stack.setDepth(435);
    expect(rootContainer.setDepth).toHaveBeenCalledTimes(2);

    // Alpha updates fire only when changed and ignore non-finite values
    stack.setAlpha(0.75);
    stack.setAlpha(0.75);
    stack.setAlpha(Number.NaN);
    expect(rootContainer.setAlpha).toHaveBeenCalledTimes(1);
    expect(rootContainer.setAlpha).toHaveBeenCalledWith(0.75);
    stack.setAlpha(1);
    expect(rootContainer.setAlpha).toHaveBeenCalledTimes(2);
  });

  it('returns false cleanly when a spec has zero slices', () => {
    const { scene, createCanvas } = createMockScene();
    const emptySpec = { ...CART_FOOD_STACK_SPEC, id: 'empty_test_spec', slices: [] };
    expect(ensureSpriteStackTextures(scene, emptySpec)).toBe(false);
    expect(createCanvas).not.toHaveBeenCalled();
  });

  it('cleans up unused or failed atlas canvases on null context and per-slice fallback', () => {
    const atlasKey = getStackAtlasTextureKey(CART_FOOD_STACK_SPEC.id, 0x112233);
    const removedKeys: string[] = [];
    const store = new Map<string, { has?: (frame: string) => boolean }>();

    // Case 1: getContext() returns null on atlas bake -> removes atlasKey and returns false
    const nullCtxScene: SpriteStackSceneLike = {
      textures: {
        exists: (key: string) => store.has(key),
        get: (key: string) => store.get(key),
        remove: vi.fn((key: string) => {
          removedKeys.push(key);
          store.delete(key);
        }),
        createCanvas: vi.fn((key: string) => {
          const tex = {
            getContext: () => null,
            add: vi.fn(),
            has: () => false,
            refresh: vi.fn(),
          };
          store.set(key, tex);
          return tex as unknown as Phaser.Textures.CanvasTexture;
        }),
      },
    };
    expect(ensureSpriteStackTextures(nullCtxScene, CART_FOOD_STACK_SPEC, 0x112233)).toBe(false);
    expect(removedKeys).toContain(atlasKey);
    expect(store.has(atlasKey)).toBe(false);

    // Case 2: fallback path when CanvasTexture.add is absent removes unused atlasKey before baking per-slice
    const fallbackRemoved: string[] = [];
    const fallbackStore = new Map<string, { getContext: () => CanvasRenderingContext2D; has?: (frame: string) => boolean; refresh: ReturnType<typeof vi.fn> }>();
    const fallbackScene: SpriteStackSceneLike = {
      textures: {
        exists: (key: string) => fallbackStore.has(key),
        get: (key: string) => fallbackStore.get(key),
        remove: vi.fn((key: string) => {
          fallbackRemoved.push(key);
          fallbackStore.delete(key);
        }),
        createCanvas: vi.fn((key: string) => {
          const ctx = createMockCanvasContext();
          const tex = {
            getContext: () => ctx,
            refresh: vi.fn(),
          };
          fallbackStore.set(key, tex);
          return tex as unknown as Phaser.Textures.CanvasTexture;
        }),
      },
    };
    expect(ensureSpriteStackTextures(fallbackScene, CART_FOOD_STACK_SPEC, 0x112233)).toBe(true);
    expect(fallbackRemoved).toContain(atlasKey);
    expect(fallbackStore.has(atlasKey)).toBe(false);
    expect(fallbackStore.size).toBe(CART_FOOD_STACK_SPEC.slices.length);
  });

  it('guards all mutators when parent container is externally deactivated (active === false)', () => {
    const { scene, createdContainers, createdImages } = createMockScene();
    const stack = createSpriteStack(scene, CART_FOOD_STACK_SPEC, {
      x: 50,
      y: 60,
      factionAccentColor: 0x3b82f6,
    })!;
    const rootContainer = createdContainers[0] as typeof createdContainers[0] & { active?: boolean };
    const imageCountBefore = createdImages.length;

    // Simulate Phaser externally destroying/deactivating the container
    rootContainer.active = false;
    expect(stack.isDestroyed()).toBe(true);

    rootContainer.setPosition.mockClear();
    rootContainer.setDepth.mockClear();
    rootContainer.setVisible.mockClear();
    rootContainer.setAlpha.mockClear();
    const headingBefore = stack.getHeading();

    expect(stack.setSpec(CART_WOOD_STACK_SPEC)).toBe(false);
    expect(stack.setWorldHeading(1, 0)).toBe(false);
    expect(stack.smoothTurnToWorldHeading(1, 0, 0.5)).toBe(false);
    stack.setHeading(1.2);
    stack.smoothTurnToIsoAngle(1.2, 0.5);
    stack.setPosition(200, 300);
    stack.setDepth(999);
    stack.setVisible(false);
    stack.setAlpha(0.2);
    stack.setTintOverride(0xff0000);

    expect(stack.getSpecId()).toBe(CART_FOOD_STACK_SPEC.id);
    expect(stack.getHeading()).toBe(headingBefore);
    expect(createdImages).toHaveLength(imageCountBefore);
    expect(rootContainer.setPosition).not.toHaveBeenCalled();
    expect(rootContainer.setDepth).not.toHaveBeenCalled();
    expect(rootContainer.setVisible).not.toHaveBeenCalled();
    expect(rootContainer.setAlpha).not.toHaveBeenCalled();
  });

  it('validates scaleMultiplier, maxStepRad, tintOverride, and deduplicates normalized setSpec accent keys', () => {
    const { scene, createdImages } = createMockScene();
    const stack = createSpriteStack(scene, CART_FOOD_STACK_SPEC, {
      x: 10,
      y: 20,
      factionAccentColor: 0x3b82f6,
      scaleMultiplier: Number.POSITIVE_INFINITY,
    })!;

    // Non-finite scaleMultiplier falls back to 1 (no Infinity scale)
    for (const img of createdImages) {
      expect(Number.isFinite(img.scaleX)).toBe(true);
      expect(Number.isFinite(img.scaleY)).toBe(true);
    }

    // Non-finite / non-positive maxStepRad short-circuits smooth turns
    const initialHeading = stack.getHeading();
    stack.smoothTurnToIsoAngle(initialHeading + 1.0, 0);
    stack.smoothTurnToIsoAngle(initialHeading + 1.0, -0.5);
    stack.smoothTurnToIsoAngle(initialHeading + 1.0, Number.NaN);
    expect(stack.smoothTurnToWorldHeading(1, 0, 0)).toBe(false);
    expect(stack.smoothTurnToWorldHeading(1, 0, Number.NaN)).toBe(false);
    expect(stack.getHeading()).toBe(initialHeading);

    // Non-finite tintOverride is ignored
    const sliceImage = createdImages.find((img) => img.frame !== 'shadow')!;
    sliceImage.setTint.mockClear();
    stack.setTintOverride(Number.NaN);
    stack.setTintOverride(Number.POSITIVE_INFINITY);
    expect(sliceImage.setTint).not.toHaveBeenCalled();

    // Normalized accent key equivalence skips redundant layer rebuild in setSpec()
    const imagesBefore = createdImages.length;
    expect(stack.setSpec(CART_FOOD_STACK_SPEC, 0x3b82f6 + 0.4)).toBe(true);
    expect(createdImages).toHaveLength(imagesBefore);

    // destroy() resets cached transform/tint fields
    stack.setPosition(100, 120);
    stack.setDepth(50);
    stack.setAlpha(0.5);
    stack.setTintOverride(0xff8800);
    stack.destroy();
    expect(Number.isNaN((stack as unknown as { lastX: number }).lastX)).toBe(true);
    expect(Number.isNaN((stack as unknown as { lastDepth: number }).lastDepth)).toBe(true);
    expect(Number.isNaN((stack as unknown as { lastAlpha: number }).lastAlpha)).toBe(true);
    expect((stack as unknown as { tintOverride: number | null }).tintOverride).toBeNull();
  });

  it('skips non-finite or non-positive primitive dimensions without throwing Canvas2D errors', () => {
    const ctx = createMockCanvasContext();

    drawPrimitiveToCanvas(ctx, { kind: 'rect', x: 0, y: 0, w: -5, h: 10, fill: '#fff' });
    drawPrimitiveToCanvas(ctx, { kind: 'ellipse', cx: 0, cy: 0, rx: -3, ry: 4, fill: '#fff' });
    drawPrimitiveToCanvas(ctx, { kind: 'circle', cx: 0, cy: 0, r: Number.NaN, fill: '#fff' });
    drawPrimitiveToCanvas(ctx, { kind: 'polygon', points: [[0, 0], [Number.NaN, 1], [2, 2]], fill: '#fff' });
    drawPrimitiveToCanvas(ctx, { kind: 'line', x1: 0, y1: 0, x2: 5, y2: 5, stroke: '#fff', lineWidth: 0 });

    expect(ctx.fillRect).not.toHaveBeenCalled();
    expect(ctx.ellipse).not.toHaveBeenCalled();
    expect(ctx.arc).not.toHaveBeenCalled();
    expect(ctx.fill).not.toHaveBeenCalled();
    expect(ctx.stroke).not.toHaveBeenCalled();
  });

  it('rejects non-finite slice dimensions and rolls back partial per-slice textures on mid-loop failure', () => {
    const { scene, createCanvas } = createMockScene();
    const invalidSpec = { ...CART_FOOD_STACK_SPEC, id: 'invalid_dim_spec', sliceWidth: Number.NaN };
    expect(ensureSpriteStackTextures(scene, invalidSpec)).toBe(false);
    expect(createCanvas).not.toHaveBeenCalled();

    // Per-slice fallback where slice 0 succeeds and slice 1 fails -> rolls back slice 0
    const store = new Map<string, { getContext: () => CanvasRenderingContext2D | null; has?: (frame: string) => boolean; refresh: ReturnType<typeof vi.fn> }>();
    let sliceAttempt = 0;
    const partialFailScene: SpriteStackSceneLike = {
      textures: {
        exists: (key: string) => store.has(key),
        get: (key: string) => store.get(key),
        remove: vi.fn((key: string) => {
          store.delete(key);
        }),
        createCanvas: vi.fn((key: string) => {
          if (key.endsWith('_atlas')) {
            // No .add() -> triggers per-slice fallback
            const tex = { getContext: () => createMockCanvasContext(), refresh: vi.fn() };
            store.set(key, tex);
            return tex as unknown as Phaser.Textures.CanvasTexture;
          }
          sliceAttempt++;
          if (sliceAttempt === 2) {
            return null; // Fail on second slice
          }
          const tex = { getContext: () => createMockCanvasContext(), refresh: vi.fn() };
          store.set(key, tex);
          return tex as unknown as Phaser.Textures.CanvasTexture;
        }),
      },
    };

    expect(ensureSpriteStackTextures(partialFailScene, CART_FOOD_STACK_SPEC, 0x224466)).toBe(false);
    // Partial slice 0 was rolled back so the cache is not poisoned
    expect(store.size).toBe(0);
    // Retrying does not falsely report cached success
    expect(ensureSpriteStackTextures(partialFailScene, CART_FOOD_STACK_SPEC, 0x224466)).toBe(true);
  });

  it('sanitizes non-finite spawn coordinates, initialIsoAngle, isoForeshortenY, and clamps setAlpha to [0, 1]', () => {
    const { scene, createdContainers } = createMockScene();
    const badForeshortenSpec = {
      ...CART_FOOD_STACK_SPEC,
      id: 'bad_foreshorten_spec',
      isoForeshortenY: Number.POSITIVE_INFINITY,
    };

    const stack = createSpriteStack(scene, badForeshortenSpec, {
      x: Number.NaN,
      y: Number.POSITIVE_INFINITY,
      initialIsoAngle: Number.NaN,
    })!;

    const rootContainer = createdContainers[0];
    const slicePlane = createdContainers[1];
    expect(rootContainer.x).toBe(0);
    expect(rootContainer.y).toBe(0);
    expect(Number.isFinite(stack.getHeading())).toBe(true);
    expect(Number.isFinite(slicePlane.scaleY)).toBe(true);
    expect(slicePlane.scaleY).toBeLessThan(1);

    // Clamping + deduplication on setAlpha
    stack.setAlpha(1.5);
    stack.setAlpha(1);
    stack.setAlpha(-0.5);
    stack.setAlpha(0);
    expect(rootContainer.setAlpha).toHaveBeenCalledTimes(2);
    expect(rootContainer.setAlpha).toHaveBeenNthCalledWith(1, 1);
    expect(rootContainer.setAlpha).toHaveBeenNthCalledWith(2, 0);
  });

  it('skips invalid/NaN shadow specs, sanitizes non-finite shadow offsetY/alpha, and guards nullish specs or polygon points', () => {
    const ctx = createMockCanvasContext();
    drawPrimitiveToCanvas(ctx, null as unknown as Parameters<typeof drawPrimitiveToCanvas>[1]);
    drawPrimitiveToCanvas(ctx, {
      kind: 'polygon',
      points: [null as unknown as [number, number], [1, 2], [3, 4]],
      fill: '#fff',
    });
    expect(ctx.fill).not.toHaveBeenCalled();

    const { scene, createdImages } = createMockScene();
    expect(ensureSpriteStackTextures(scene, null as unknown as typeof CART_FOOD_STACK_SPEC)).toBe(false);

    // Invalid shadow (rx <= 0) must NOT emit a broken shadow image referencing missing 'shadow' frame
    const badShadowSpec = {
      ...CART_FOOD_STACK_SPEC,
      id: 'bad_shadow_spec',
      shadow: { rx: -4, ry: 8, offsetY: Number.NaN, alpha: Number.NaN },
    };
    const badShadowStack = createSpriteStack(scene, badShadowSpec)!;
    expect(badShadowStack).not.toBeNull();
    expect(createdImages.some((img) => img.frame === 'shadow')).toBe(false);
    expect(badShadowStack.setSpec(null as unknown as typeof CART_FOOD_STACK_SPEC)).toBe(false);

    // Valid shadow with NaN offsetY falls back cleanly to finite offsetY = 2
    createdImages.length = 0;
    const nanOffsetShadowSpec = {
      ...CART_FOOD_STACK_SPEC,
      id: 'nan_offset_shadow_spec',
      shadow: { rx: 10, ry: 6, offsetY: Number.NaN, alpha: Number.NaN },
    };
    const okShadowStack = createSpriteStack(scene, nanOffsetShadowSpec)!;
    const shadowImg = createdImages.find((img) => img.frame === 'shadow');
    expect(shadowImg).toBeDefined();
    expect(Number.isFinite(shadowImg!.y)).toBe(true);
    expect(shadowImg!.y).toBe(2);

    badShadowStack.destroy();
    okShadowStack.destroy();
  });
});
