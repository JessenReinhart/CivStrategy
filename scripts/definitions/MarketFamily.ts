import { encodeSprite, renderParts, type AnySpriteLayer, type SpriteCanvas } from '../sprite-pipeline.ts';
import {
  awning,
  banner,
  barrel,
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
} from '../sprite-parts/index.ts';
import type { PartBox, Rgb } from '../sprite-parts/types.ts';

export type MarketAge = 'village' | 'town' | 'city';
export type MarketFaction = 'roman' | string;

export interface MarketFootprint {
  width: number;
  height: number;
}

export interface MarketDefinition {
  /** Stable asset key; callers may use this for manifest metadata. */
  key?: string;
  faction?: MarketFaction;
  age: MarketAge;
  footprint?: MarketFootprint;
  /** Variant index controls curated stall/hall geometry while seed controls details. */
  variant?: number;
  seed?: number;
}

export interface GeneratedMarketSprite {
  readonly key: string;
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8ClampedArray;
  readonly png: Uint8Array;
  readonly definition: Readonly<MarketDefinition>;
  readonly metadata: {
    kind: 'market';
    faction: MarketFaction;
    age: MarketAge;
    variant: number;
    seed: number;
    footprint: MarketFootprint;
    tags: readonly string[];
  };
}

export interface MarketContactSheet {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8ClampedArray;
  readonly png: Uint8Array;
  readonly keys: readonly string[];
}

export const MARKET_SPRITE_WIDTH = 128;
export const MARKET_SPRITE_HEIGHT = 128;
export const MARKET_DIMENSIONS = { width: MARKET_SPRITE_WIDTH, height: MARKET_SPRITE_HEIGHT } as const;
export const DEFAULT_MARKET_FAMILY_SEED = 0x4d41524b;

const VILLAGE_WALLS: readonly Rgb[] = [
  color('#c6a674'),
  color('#b99460'),
];
const TOWN_WALLS: readonly Rgb[] = [
  color('#d7c29e'),
  color('#cbb592'),
];
const MARKET_ROOFS: readonly Rgb[] = [
  color('#9a4722'),
  color('#823a1a'),
  color('#ad5529'),
];
const AWNING_PALETTES: readonly { readonly main: Rgb; readonly stripe: Rgb }[] = [
  { main: color('#a82e2b'), stripe: color('#f2e3c6') }, // Roman crimson & cream
  { main: color('#b87924'), stripe: color('#f5ead0') }, // Ochre saffron & ivory
  { main: color('#8e2929'), stripe: color('#e6be6a') }, // Guild crimson & gold
  { main: color('#2f558a'), stripe: color('#ecd28a') }, // Imperial cobalt & gold
];

function normalizedFootprint(footprint: MarketFootprint | undefined): MarketFootprint {
  const width = Number.isFinite(footprint?.width) ? Math.max(2, Math.min(4, footprint!.width)) : 3;
  const height = Number.isFinite(footprint?.height) ? Math.max(2, Math.min(4, footprint!.height)) : 3;
  return { width: Math.round(width), height: Math.round(height) };
}

function box(x: number, y: number, width: number, height: number): PartBox {
  return { x, y, width, height };
}

/**
 * Compose a Roman Market stall or stone-arcade bazaar into a crisp transparent
 * 128x128 RGBA pixel canvas using the shared Phase 2 modular sprite parts.
 */
export function renderMarket(definition: MarketDefinition, seed = definition.seed ?? 0): SpriteCanvas {
  const rng = createRng(seed);
  const age = definition.age;
  const variant = Math.max(0, Math.trunc(definition.variant ?? rng.int(0, 1)));
  const isTownOrHigher = age === 'town' || age === 'city';
  const bodyWidth = isTownOrHigher ? (variant % 2 === 0 ? 74 : 78) : (variant % 2 === 0 ? 64 : 68);
  const bodyHeight = isTownOrHigher ? (variant % 2 === 0 ? 34 : 36) : 26;
  const bodyX = Math.round(64 - bodyWidth / 2);
  const bodyY = isTownOrHigher ? 52 : 58;

  const wallPalette = isTownOrHigher ? TOWN_WALLS : VILLAGE_WALLS;
  const wall = wallPalette[variant % wallPalette.length];
  const roof = MARKET_ROOFS[(variant + (isTownOrHigher ? 1 : 0)) % MARKET_ROOFS.length];
  const trim = lighten(wall, 0.24);
  const ground = isTownOrHigher ? color('#b5a482') : color('#b08d4d');
  const awningColors = AWNING_PALETTES[(isTownOrHigher ? 2 : 0) + (variant % 2)];

  const layers: AnySpriteLayer[] = [];

  // 1. Cobble/stone plinth or packed earth market square foundation
  layers.push({
    part: foundation,
    box: box(bodyX - 10, bodyY + bodyHeight + 6, bodyWidth + 20, 14),
    config: { color: ground, depth: isTownOrHigher ? 10 : 7 },
    seed: 1,
  });

  // 2. Main market structure wall (timber/plaster in Village, dressed stone in Town+)
  layers.push({
    part: wallMaterial,
    box: box(bodyX, bodyY, bodyWidth, bodyHeight),
    config: {
      color: wall,
      style: isTownOrHigher ? 'stone' : variant % 2 === 0 ? 'wood' : 'plaster',
    },
    seed: 2,
  });

  // 3. Pitched terracotta roof (gable for hall, hip for grand forum emporium)
  const roofHeight = isTownOrHigher ? 26 : 19;
  layers.push({
    part: roofMaterial,
    box: box(bodyX - 9, bodyY - roofHeight + 5, bodyWidth + 18, roofHeight),
    config: {
      color: roof,
      style: isTownOrHigher && variant % 2 === 1 ? 'hip' : 'gable',
      ridge: true,
    },
    seed: 3,
  });

  // 4. Wide merchant entrance / open bazaar archway
  const doorWidth = isTownOrHigher ? 16 : 13;
  const doorHeight = isTownOrHigher ? 19 : 15;
  layers.push({
    part: door,
    box: box(Math.round(64 - doorWidth / 2), bodyY + bodyHeight - doorHeight, doorWidth, doorHeight),
    config: { color: darken(roof, 0.48), trim, arch: isTownOrHigher, knob: !isTownOrHigher },
    seed: 4,
  });

  // 5. Flanking display windows / arcade openings
  const winW = isTownOrHigher ? 10 : 8;
  const winH = isTownOrHigher ? 10 : 7;
  const winY = bodyY + Math.max(5, Math.round(bodyHeight * 0.24));
  layers.push({
    part: window,
    box: box(bodyX + 8, winY, winW, winH),
    config: { frame: trim, glass: color('#284b63'), crossbar: true, glow: isTownOrHigher },
    seed: 5,
  });
  layers.push({
    part: window,
    box: box(bodyX + bodyWidth - winW - 8, winY, winW, winH),
    config: { frame: trim, glass: color('#284b63'), crossbar: true, glow: isTownOrHigher },
    seed: 6,
  });

  // 6. Front portico / stall deck
  layers.push({
    part: porch,
    box: box(bodyX + 6, bodyY + bodyHeight - 2, bodyWidth - 12, 12),
    config: { color: darken(ground, 0.14), posts: isTownOrHigher ? 4 : 3 },
    seed: 7,
  });

  // 7. Signature striped merchant awnings (twin stalls or grand arcade canopy)
  if (variant % 2 === 0) {
    layers.push({
      part: awning,
      box: box(bodyX + 4, bodyY + bodyHeight - 16, bodyWidth - 8, 7),
      config: { color: awningColors.main, stripes: awningColors.stripe },
      seed: 8,
    });
  } else {
    const halfW = Math.floor((bodyWidth - 12) / 2);
    layers.push({
      part: awning,
      box: box(bodyX + 4, bodyY + bodyHeight - 16, halfW, 7),
      config: { color: awningColors.main, stripes: awningColors.stripe },
      seed: 8,
    });
    layers.push({
      part: awning,
      box: box(bodyX + bodyWidth - halfW - 4, bodyY + bodyHeight - 16, halfW, 7),
      config: { color: awningColors.main, stripes: awningColors.stripe },
      seed: 9,
    });
  }

  // 8. Guild / merchant standards
  layers.push({
    part: banner,
    box: box(bodyX - 6, bodyY + 4, 9, 16),
    config: { color: awningColors.main, swallowtail: true },
    seed: 10,
  });
  if (isTownOrHigher) {
    layers.push({
      part: banner,
      box: box(bodyX + bodyWidth - 3, bodyY + 4, 9, 16),
      config: { color: awningColors.main, swallowtail: true },
      seed: 11,
    });
  }

  // 9. Bustling trade goods around the market plinth (crates, barrels, hay, timber fencing)
  layers.push({
    part: crate,
    box: box(bodyX - 4, bodyY + bodyHeight + 3, 12, 9),
    config: { color: color('#8e6f49'), accent: trim, count: 2 },
    seed: 12,
  });
  layers.push({
    part: barrel,
    box: box(bodyX + bodyWidth - 9, bodyY + bodyHeight + 2, 9, 11),
    config: { color: color('#754f2e'), accent: trim },
    seed: 13,
  });

  if (!isTownOrHigher && variant % 2 === 0) {
    layers.push({
      part: hay,
      box: box(bodyX + bodyWidth + 1, bodyY + bodyHeight + 3, 12, 7),
      config: { color: color('#d4a83d'), accent: color('#f0d46e') },
      seed: 14,
    });
  } else if (!isTownOrHigher) {
    layers.push({
      part: fence,
      box: box(bodyX + bodyWidth + 1, bodyY + bodyHeight - 8, 16, 12),
      config: { color: color('#6e4527'), posts: 3, rails: 2 },
      seed: 14,
    });
  } else {
    layers.push({
      part: crate,
      box: box(bodyX + bodyWidth - 20, bodyY + bodyHeight + 4, 10, 8),
      config: { color: color('#9b7950'), accent: awningColors.stripe, count: 1 },
      seed: 14,
    });
  }

  return renderParts(MARKET_SPRITE_WIDTH, MARKET_SPRITE_HEIGHT, layers, seed);
}

/** Render a market variant and encode its pixels into a deterministic PNG. */
export function generateMarketSprite(
  definition: MarketDefinition,
  seed = definition.seed ?? 0,
): GeneratedMarketSprite {
  const canvas = renderMarket(definition, seed);
  const variant = Math.max(0, Math.trunc(definition.variant ?? createRng(seed).int(0, 1)));
  const faction = definition.faction ?? 'roman';
  const footprint = normalizedFootprint(definition.footprint);
  const key = definition.key ?? `market_${faction}_${definition.age}_${String(variant + 1).padStart(2, '0')}`;
  return {
    key,
    width: canvas.width,
    height: canvas.height,
    pixels: canvas.pixels,
    png: encodeSprite(canvas),
    definition: { ...definition, seed },
    metadata: {
      kind: 'market',
      faction,
      age: definition.age,
      variant,
      seed,
      footprint,
      tags: ['building', 'market', faction, definition.age],
    },
  };
}

/** Generate the curated 4-variant Roman Market family (2 village stalls + 2 town bazaars). */
export function generateMarketFamily(baseSeed = DEFAULT_MARKET_FAMILY_SEED): GeneratedMarketSprite[] {
  const definitions: MarketDefinition[] = [
    ...[0, 1].map((variant) => ({
      key: `market_roman_village_${String(variant + 1).padStart(2, '0')}`,
      faction: 'roman',
      age: 'village' as const,
      variant,
      seed: baseSeed + variant,
    })),
    ...[0, 1].map((variant) => ({
      key: `market_roman_town_${String(variant + 1).padStart(2, '0')}`,
      faction: 'roman',
      age: 'town' as const,
      variant,
      seed: baseSeed + 16 + variant,
    })),
  ];
  return definitions.map((definition) => generateMarketSprite(definition, definition.seed));
}

/**
 * Builds a deterministic visual-review contact sheet (2x2 grid with crisp cell
 * framing and neutral backdrop) for inspecting all variants side-by-side.
 */
export function buildMarketContactSheet(
  sprites: readonly GeneratedMarketSprite[] = generateMarketFamily(),
): MarketContactSheet {
  const count = Math.max(1, sprites.length);
  const columns = Math.min(2, count);
  const rows = Math.ceil(count / columns);
  const margin = 16;
  const cellSize = MARKET_SPRITE_WIDTH + 16;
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
