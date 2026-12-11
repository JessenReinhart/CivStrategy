import { describe, expect, it, vi } from 'vitest';
import {
  BATTERING_RAM_STACK_SPEC,
  CART_FOOD_STACK_SPEC,
  CART_WOOD_STACK_SPEC,
  WAR_CHARIOT_STACK_SPEC,
  computeSliceLayouts,
  worldVectorToIsoAngle,
} from '../runtime/SpriteStackModel';
import {
  createSpriteStack,
  ensureSpriteStackTextures,
  getSliceTextureKey,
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
  const textures = new Map<string, { refresh: ReturnType<typeof vi.fn>; setFilter: ReturnType<typeof vi.fn> }>();
  const createdImages: Array<{
    x: number;
    y: number;
    key: string;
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
    depth: number;
    visible: boolean;
    alpha: number;
    children: unknown[];
    destroyed: boolean;
    add: ReturnType<typeof vi.fn>;
    setPosition: ReturnType<typeof vi.fn>;
    setDepth: ReturnType<typeof vi.fn>;
    setVisible: ReturnType<typeof vi.fn>;
    setAlpha: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
  }> = [];

  const createCanvas = vi.fn((key: string) => {
    const ctx = createMockCanvasContext();
    const tex = {
      getContext: () => ctx,
      refresh: vi.fn(),
      setFilter: vi.fn(),
    };
    textures.set(key, tex);
    return tex;
  });

  const scene: SpriteStackSceneLike = {
    textures: {
      exists: (key: string) => textures.has(key),
      createCanvas: createCanvas as unknown as NonNullable<SpriteStackSceneLike['textures']>['createCanvas'],
    },
    add: {
      container: vi.fn((x = 0, y = 0) => {
        const c = {
          x,
          y,
          depth: 0,
          visible: true,
          alpha: 1,
          children: [] as unknown[],
          destroyed: false,
          add: vi.fn((child: unknown) => {
            c.children.push(child);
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
      image: vi.fn((x: number, y: number, key: string) => {
        const img = {
          x,
          y,
          key,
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
      ellipse: vi.fn(() => ({
        destroy: vi.fn(),
      }) as unknown as Phaser.GameObjects.Ellipse),
    },
    worldLayer: { add: vi.fn() },
    uiCamera: { ignore: vi.fn() },
  };

  return { scene, createCanvas, textures, createdImages, createdContainers };
}

describe('SpriteStackRenderer', () => {
  it('returns false / null cleanly in headless scenes without canvas texture support', () => {
    const headlessScene: SpriteStackSceneLike = {};
    expect(ensureSpriteStackTextures(headlessScene, CART_FOOD_STACK_SPEC)).toBe(false);
    expect(createSpriteStack(headlessScene, CART_FOOD_STACK_SPEC)).toBeNull();
  });

  it('bakes each unique slice texture once and caches across instances', () => {
    const { scene, createCanvas, textures } = createMockScene();

    expect(ensureSpriteStackTextures(scene, BATTERING_RAM_STACK_SPEC, 0x3b82f6)).toBe(true);
    expect(createCanvas).toHaveBeenCalledTimes(BATTERING_RAM_STACK_SPEC.slices.length);
    expect(textures.has(getSliceTextureKey(BATTERING_RAM_STACK_SPEC.id, 0, 0x3b82f6))).toBe(true);

    // Calling again for the same spec & accent performs zero extra canvas bakes
    expect(ensureSpriteStackTextures(scene, BATTERING_RAM_STACK_SPEC, 0x3b82f6)).toBe(true);
    expect(createCanvas).toHaveBeenCalledTimes(BATTERING_RAM_STACK_SPEC.slices.length);
  });

  it('creates stacked layers with vertical elevation, AO tints, and synchronized 360-degree rotation', () => {
    const { scene, createdImages, createdContainers } = createMockScene();
    const stack = createSpriteStack(scene, WAR_CHARIOT_STACK_SPEC, {
      x: 120,
      y: 80,
      factionAccentColor: 0xef4444,
    });

    expect(stack).not.toBeNull();
    const expectedLayers = computeSliceLayouts(WAR_CHARIOT_STACK_SPEC).length;
    expect(stack!.getLayerCount()).toBe(expectedLayers);
    expect(createdImages).toHaveLength(expectedLayers);
    expect(createdContainers).toHaveLength(1);

    // Layers stack strictly upward (decreasing Y)
    for (let i = 1; i < createdImages.length; i++) {
      expect(createdImages[i].y).toBeLessThan(createdImages[i - 1].y);
    }

    // Rotating to a world heading updates every slice image to the exact 2:1 isometric angle
    expect(stack!.setWorldHeading(1, 0)).toBe(true);
    const expectedIso = worldVectorToIsoAngle(1, 0)!;
    expect(stack!.getHeading()).toBeCloseTo(expectedIso, 5);
    for (const img of createdImages) {
      expect(img.rotation).toBeCloseTo(expectedIso, 5);
    }

    // Tint override applies and clears back to per-layer AO tints
    stack!.setTintOverride(0xff8800);
    for (const img of createdImages) {
      expect(img.tint).toBe(0xff8800);
    }
    stack!.setTintOverride(null);
    expect(createdImages[0].tint).toBeLessThan(createdImages[createdImages.length - 1].tint);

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
});
