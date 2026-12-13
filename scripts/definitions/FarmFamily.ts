import { encodeSprite, renderParts, type AnySpriteLayer, type SpriteCanvas } from '../sprite-pipeline.ts';
import {
  barrel,
  chimney,
  color,
  crate,
  createRng,
  darken,
  door,
  fence,
  foundation,
  hay,
  lighten,
  porch,
  roofMaterial,
  wallMaterial,
  window,
  withAlpha,
} from '../sprite-parts/index.ts';
import type { PartBox, PartConfig, Rgb, SpritePart } from '../sprite-parts/types.ts';

export type FarmAge = 'village' | 'town' | 'city';
export type FarmFaction = 'roman' | string;

export interface FarmFootprint {
  width: number;
  height: number;
}

export interface FarmDefinition {
  /** Stable asset key; callers may use this for manifest metadata. */
  key?: string;
  faction?: FarmFaction;
  age: FarmAge;
  footprint?: FarmFootprint;
  /** Variant index controls barn placement, crop palette, and yard layout. */
  variant?: number;
  seed?: number;
}

export interface GeneratedFarmSprite {
  readonly key: string;
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8ClampedArray;
  readonly png: Uint8Array;
  readonly definition: Readonly<FarmDefinition>;
  readonly metadata: {
    kind: 'farm';
    faction: FarmFaction;
    age: FarmAge;
    variant: number;
    seed: number;
    footprint: FarmFootprint;
    tags: readonly string[];
  };
}

export interface FarmContactSheet {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8ClampedArray;
  readonly png: Uint8Array;
  readonly keys: readonly string[];
}

export const FARM_SPRITE_WIDTH = 128;
export const FARM_SPRITE_HEIGHT = 128;
export const FARM_DIMENSIONS = { width: FARM_SPRITE_WIDTH, height: FARM_SPRITE_HEIGHT } as const;
export const DEFAULT_FARM_FAMILY_SEED = 0x4641524d;

const VILLAGE_WALLS: readonly Rgb[] = [
  color('#9e7c52'), // Weathered timber
  color('#b89b72'), // Wattle and daub plaster
  color('#8f6e49'), // Dark seasoned oak
];

const TOWN_WALLS: readonly Rgb[] = [
  color('#c6bca8'), // Roman villa limestone plaster
  color('#b8ae9b'), // Warm dressed stone
  color('#cfc3ac'), // Sunlit stucco estate barn
];

const VILLAGE_ROOFS: readonly Rgb[] = [
  color('#a6873c'), // Golden thatch
  color('#8a6835'), // Weathered straw thatch
  color('#755330'), // Split timber shingle
];

const TOWN_ROOFS: readonly Rgb[] = [
  color('#9c3c28'), // Roman terracotta tile
  color('#8c3322'), // Kiln-fired clay tile
  color('#ab4b30'), // Warm Tuscan tile
];

interface CropPalette {
  readonly soil: Rgb;
  readonly crop: Rgb;
  readonly highlight: Rgb;
  readonly border: Rgb;
}

const CROP_PALETTES: readonly CropPalette[] = [
  {
    // Ripening golden wheat
    soil: color('#61442a'),
    crop: color('#c99d34'),
    highlight: color('#e8ca64'),
    border: color('#596b38'),
  },
  {
    // Pale amber barley
    soil: color('#583d25'),
    crop: color('#bfa24a'),
    highlight: color('#dfd07b'),
    border: color('#506434'),
  },
  {
    // Spring-green & gold rye
    soil: color('#5c4128'),
    crop: color('#8e9c38'),
    highlight: color('#c8cf5e'),
    border: color('#4a5f31'),
  },
];

interface CropFieldConfig extends PartConfig {
  soil: Rgb;
  crop: Rgb;
  highlight: Rgb;
  border: Rgb;
  furrows: number;
  stoneEdge?: boolean;
  flipDirection?: boolean;
}

/**
 * Renders an isometric diamond crop plot with plowed soil, directional grain
 * furrows, and an optional Roman stone curbing border for Town+ estates.
 */
const cropField: SpritePart<CropFieldConfig> = (renderer, b, config, seed) => {
  const rng = createRng(seed);
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;

  const top = { x: cx, y: b.y };
  const right = { x: b.x + b.width, y: cy };
  const bottom = { x: cx, y: b.y + b.height };
  const left = { x: b.x, y: cy };

  // Outer turf / stone curbing lip
  renderer.fillPolygon([top, right, bottom, left], withAlpha(config.border, 255));

  // Inner plowed soil diamond
  const inset = config.stoneEdge ? 4 : 3;
  const innerTop = { x: cx, y: b.y + inset };
  const innerRight = { x: b.x + b.width - inset * 1.6, y: cy };
  const innerBottom = { x: cx, y: b.y + b.height - inset };
  const innerLeft = { x: b.x + inset * 1.6, y: cy };
  renderer.fillPolygon([innerTop, innerRight, innerBottom, innerLeft], withAlpha(config.soil, 255));

  // Isometric grain furrows clipped naturally by interpolating opposite edges
  const furrows = Math.max(4, Math.round(config.furrows));
  for (let i = 1; i < furrows; i++) {
    const t = i / furrows;
    const p1 = config.flipDirection
      ? { x: innerTop.x + (innerRight.x - innerTop.x) * t, y: innerTop.y + (innerRight.y - innerTop.y) * t }
      : { x: innerTop.x + (innerLeft.x - innerTop.x) * t, y: innerTop.y + (innerLeft.y - innerTop.y) * t };
    const p2 = config.flipDirection
      ? { x: innerLeft.x + (innerBottom.x - innerLeft.x) * t, y: innerLeft.y + (innerBottom.y - innerLeft.y) * t }
      : { x: innerRight.x + (innerBottom.x - innerRight.x) * t, y: innerRight.y + (innerBottom.y - innerRight.y) * t };

    // Dark furrow trough
    renderer.line(p1.x, p1.y + 1, p2.x, p2.y + 1, withAlpha(darken(config.soil, 0.25), 220), 2);
    // Lush crop stalks
    renderer.line(p1.x, p1.y, p2.x, p2.y, withAlpha(config.crop, 255), 3);
    // Sunlit grain tips
    const jitter = (rng.next() - 0.5) * 1.2;
    renderer.line(p1.x + jitter, p1.y - 1, p2.x + jitter, p2.y - 1, withAlpha(config.highlight, 210), 1);
  }

  // Optional stone-curbed estate border accents
  if (config.stoneEdge) {
    const edgeColor = withAlpha(lighten(config.border, 0.22), 235);
    const shadowEdge = withAlpha(darken(config.border, 0.28), 235);
    renderer.line(left.x, left.y, top.x, top.y, edgeColor, 2);
    renderer.line(top.x, top.y, right.x, right.y, edgeColor, 2);
    renderer.line(left.x, left.y, bottom.x, bottom.y, shadowEdge, 2);
    renderer.line(bottom.x, bottom.y, right.x, right.y, shadowEdge, 2);
  }
};

function normalizedFootprint(footprint: FarmFootprint | undefined): FarmFootprint {
  const width = Number.isFinite(footprint?.width) ? Math.max(2, Math.min(4, footprint!.width)) : 3;
  const height = Number.isFinite(footprint?.height) ? Math.max(2, Math.min(4, footprint!.height)) : 3;
  return { width: Math.round(width), height: Math.round(height) };
}

function box(x: number, y: number, width: number, height: number): PartBox {
  return { x, y, width, height };
}

/**
 * Compose a Roman Farmstead (Village thatched homestead + grain plot or Town+
 * villa-rustica stone granary barn + curbed wheat estate) into a crisp
 * transparent 128x128 RGBA pixel canvas using the Phase 2 modular pipeline.
 */
export function renderFarm(definition: FarmDefinition, seed = definition.seed ?? 0): SpriteCanvas {
  const rng = createRng(seed);
  const age = definition.age;
  const variant = Math.max(0, Math.trunc(definition.variant ?? rng.int(0, 2)));
  const isTownOrHigher = age === 'town' || age === 'city';

  const wallPalette = isTownOrHigher ? TOWN_WALLS : VILLAGE_WALLS;
  const roofPalette = isTownOrHigher ? TOWN_ROOFS : VILLAGE_ROOFS;
  const wall = wallPalette[variant % wallPalette.length];
  const roof = roofPalette[variant % roofPalette.length];
  const trim = lighten(wall, 0.2);
  const cropPalette = CROP_PALETTES[variant % CROP_PALETTES.length];
  const groundBorder = isTownOrHigher ? color('#8f8776') : cropPalette.border;

  // Vary barn placement (left / center / right) so adjacent farms look organic
  const barnWidth = isTownOrHigher ? (variant % 3 === 1 ? 44 : 42) : (variant % 3 === 1 ? 36 : 32);
  const barnHeight = isTownOrHigher ? 24 : 18;
  const barnX = variant % 3 === 0 ? 22 : variant % 3 === 1 ? Math.round(64 - barnWidth / 2) : 106 - barnWidth;
  const barnY = isTownOrHigher ? 28 : 34;

  const layers: AnySpriteLayer[] = [];

  // 1. Isometric plowed crop field spanning the farmstead footprint (centered around y=74)
  layers.push({
    part: cropField,
    box: box(10, 44, 108, 62),
    config: {
      soil: cropPalette.soil,
      crop: cropPalette.crop,
      highlight: cropPalette.highlight,
      border: groundBorder,
      furrows: isTownOrHigher ? 9 : 7,
      stoneEdge: isTownOrHigher,
      flipDirection: variant % 2 === 1,
    },
    seed: 1,
  });

  // 2. Timber split-rail fences along the back-side corners of the plot
  layers.push({
    part: fence,
    box: box(14, 58, 22, 12),
    config: { color: color('#694528'), posts: 4, rails: 2 },
    seed: 2,
  });
  layers.push({
    part: fence,
    box: box(92, 58, 22, 12),
    config: { color: color('#694528'), posts: 4, rails: 2 },
    seed: 3,
  });

  // 3. Barn / homestead foundation plinth
  layers.push({
    part: foundation,
    box: box(barnX - 4, barnY + barnHeight - 2, barnWidth + 8, 8),
    config: { color: isTownOrHigher ? color('#8e8677') : color('#7d613c'), depth: isTownOrHigher ? 7 : 5 },
    seed: 4,
  });

  // 4. Barn / cottage main walls
  layers.push({
    part: wallMaterial,
    box: box(barnX, barnY, barnWidth, barnHeight),
    config: {
      color: wall,
      style: isTownOrHigher ? (variant % 3 === 2 ? 'plaster' : 'stone') : variant % 2 === 0 ? 'wood' : 'plaster',
    },
    seed: 5,
  });

  // 5. Hearth chimney on Town+ estate barns and variant 0 village cottages
  if (isTownOrHigher || variant % 3 === 0) {
    layers.push({
      part: chimney,
      box: box(barnX + barnWidth - 11, barnY - 16, 7, 13),
      config: { color: isTownOrHigher ? darken(wall, 0.24) : color('#735844'), smoke: isTownOrHigher },
      seed: 6,
    });
  }

  // 6. Pitched thatched or Roman terracotta barn roof
  const roofHeight = isTownOrHigher ? 18 : 14;
  layers.push({
    part: roofMaterial,
    box: box(barnX - (isTownOrHigher && variant % 3 === 1 ? 3 : 5), barnY - roofHeight + 4, barnWidth + (isTownOrHigher && variant % 3 === 1 ? 6 : 10), roofHeight),
    config: {
      color: roof,
      style: isTownOrHigher && variant % 3 === 1 ? 'hip' : 'gable',
      ridge: true,
    },
    seed: 7,
  });

  // 7. Barn / granary door
  const doorW = isTownOrHigher ? 12 : 9;
  const doorH = isTownOrHigher ? 14 : 11;
  layers.push({
    part: door,
    box: box(Math.round(barnX + barnWidth / 2 - doorW / 2), barnY + barnHeight - doorH, doorW, doorH),
    config: {
      color: color('#533622'),
      trim,
      arch: isTownOrHigher,
      knob: true,
    },
    seed: 8,
  });

  // 8. Shuttered loft/side windows
  const winY = barnY + Math.max(4, Math.round(barnHeight * 0.24));
  layers.push({
    part: window,
    box: box(barnX + 5, winY, 6, 6),
    config: { frame: trim, glass: color('#2c3c4c'), crossbar: true, glow: isTownOrHigher },
    seed: 9,
  });
  if (barnWidth >= 36) {
    layers.push({
      part: window,
      box: box(barnX + barnWidth - 11, winY, 6, 6),
      config: { frame: trim, glass: color('#2c3c4c'), crossbar: true, glow: isTownOrHigher },
      seed: 10,
    });
  }

  // 9. Town+ loading porch step
  if (isTownOrHigher) {
    layers.push({
      part: porch,
      box: box(barnX + 5, barnY + barnHeight - 1, barnWidth - 10, 7),
      config: { color: darken(groundBorder, 0.12), posts: 3 },
      seed: 11,
    });
  }

  // 10. Harvest props: golden haystacks, grain crates & water barrels
  const hayX = variant % 3 === 2 ? 24 : 88;
  layers.push({
    part: hay,
    box: box(hayX, 54, 15, 10),
    config: { color: color('#c89c36'), accent: color('#ebd06c') },
    seed: 12,
  });
  if (isTownOrHigher || variant % 2 === 1) {
    layers.push({
      part: hay,
      box: box(hayX - 6, 62, 13, 9),
      config: { color: color('#bc9030'), accent: color('#e3c45c') },
      seed: 13,
    });
  }

  const crateX = variant % 3 === 0 ? 84 : 28;
  layers.push({
    part: crate,
    box: box(crateX, 81, 13, 11),
    config: { color: color('#825e38'), accent: color('#c49c64'), count: isTownOrHigher ? 2 : 1 },
    seed: 14,
  });
  layers.push({
    part: barrel,
    box: box(barnX + barnWidth + 1, barnY + barnHeight - 5, 8, 10),
    config: { color: color('#664328'), accent: trim },
    seed: 15,
  });

  return renderParts(FARM_SPRITE_WIDTH, FARM_SPRITE_HEIGHT, layers, seed);
}

/** Render a farm variant and encode its pixels into a deterministic PNG. */
export function generateFarmSprite(
  definition: FarmDefinition,
  seed = definition.seed ?? 0,
): GeneratedFarmSprite {
  const canvas = renderFarm(definition, seed);
  const variant = Math.max(0, Math.trunc(definition.variant ?? createRng(seed).int(0, 2)));
  const faction = definition.faction ?? 'roman';
  const footprint = normalizedFootprint(definition.footprint);
  const key = definition.key ?? `farm_${faction}_${definition.age}_${String(variant + 1).padStart(2, '0')}`;
  return {
    key,
    width: canvas.width,
    height: canvas.height,
    pixels: canvas.pixels,
    png: encodeSprite(canvas),
    definition: { ...definition, seed },
    metadata: {
      kind: 'farm',
      faction,
      age: definition.age,
      variant,
      seed,
      footprint,
      tags: ['building', 'farm', 'agriculture', faction, definition.age],
    },
  };
}

/** Generate the curated 6-variant Roman Farm family (3 village farmsteads + 3 town estate farms). */
export function generateFarmFamily(baseSeed = DEFAULT_FARM_FAMILY_SEED): GeneratedFarmSprite[] {
  const definitions: FarmDefinition[] = [
    ...[0, 1, 2].map((variant) => ({
      key: `farm_roman_village_${String(variant + 1).padStart(2, '0')}`,
      faction: 'roman',
      age: 'village' as const,
      variant,
      seed: baseSeed + variant,
    })),
    ...[0, 1, 2].map((variant) => ({
      key: `farm_roman_town_${String(variant + 1).padStart(2, '0')}`,
      faction: 'roman',
      age: 'town' as const,
      variant,
      seed: baseSeed + 16 + variant,
    })),
  ];
  return definitions.map((definition) => generateFarmSprite(definition, definition.seed));
}

/**
 * Builds a deterministic visual-review contact sheet (3x2 grid with crisp cell
 * framing and neutral backdrop) for inspecting all farm variants side-by-side.
 */
export function buildFarmContactSheet(
  sprites: readonly GeneratedFarmSprite[] = generateFarmFamily(),
): FarmContactSheet {
  const count = Math.max(1, sprites.length);
  const columns = Math.min(3, count);
  const rows = Math.ceil(count / columns);
  const margin = 16;
  const cellSize = FARM_SPRITE_WIDTH + 16;
  const width = margin * 2 + columns * cellSize;
  const height = margin * 2 + rows * cellSize;
  const pixels = new Uint8ClampedArray(width * height * 4);

  // Dark slate backdrop (#1e2024)
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = 30;
    pixels[i + 1] = 32;
    pixels[i + 2] = 36;
    pixels[i + 3] = 255;
  }

  const drawHorizontalLine = (x1: number, x2: number, y: number) => {
    if (y < 0 || y >= height) return;
    for (let x = Math.max(0, x1); x <= Math.min(width - 1, x2); x++) {
      const idx = (y * width + x) * 4;
      pixels[idx] = 64;
      pixels[idx + 1] = 70;
      pixels[idx + 2] = 82;
      pixels[idx + 3] = 255;
    }
  };

  const drawVerticalLine = (x: number, y1: number, y2: number) => {
    if (x < 0 || x >= width) return;
    for (let y = Math.max(0, y1); y <= Math.min(height - 1, y2); y++) {
      const idx = (y * width + x) * 4;
      pixels[idx] = 64;
      pixels[idx + 1] = 70;
      pixels[idx + 2] = 82;
      pixels[idx + 3] = 255;
    }
  };

  for (let r = 0; r <= rows; r++) {
    drawHorizontalLine(margin, width - margin, margin + r * cellSize);
  }
  for (let c = 0; c <= columns; c++) {
    drawVerticalLine(margin + c * cellSize, margin, height - margin);
  }

  for (let i = 0; i < sprites.length; i++) {
    const sprite = sprites[i];
    const col = i % columns;
    const row = Math.floor(i / columns);
    const dstX0 = margin + col * cellSize + Math.floor((cellSize - sprite.width) / 2);
    const dstY0 = margin + row * cellSize + Math.floor((cellSize - sprite.height) / 2);

    for (let sy = 0; sy < sprite.height; sy++) {
      const dy = dstY0 + sy;
      if (dy < 0 || dy >= height) continue;
      for (let sx = 0; sx < sprite.width; sx++) {
        const dx = dstX0 + sx;
        if (dx < 0 || dx >= width) continue;
        const sIdx = (sy * sprite.width + sx) * 4;
        const alpha = sprite.pixels[sIdx + 3];
        if (alpha === 0) continue;
        const dIdx = (dy * width + dx) * 4;
        const a = alpha / 255;
        const invA = 1 - a;
        pixels[dIdx] = Math.round(sprite.pixels[sIdx] * a + pixels[dIdx] * invA);
        pixels[dIdx + 1] = Math.round(sprite.pixels[sIdx + 1] * a + pixels[dIdx + 1] * invA);
        pixels[dIdx + 2] = Math.round(sprite.pixels[sIdx + 2] * a + pixels[dIdx + 2] * invA);
        pixels[dIdx + 3] = 255;
      }
    }
  }

  return {
    width,
    height,
    pixels,
    png: encodeSprite({ width, height, pixels }),
    keys: sprites.map((s) => s.key),
  };
}
