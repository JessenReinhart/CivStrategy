import { encodeSprite, renderParts, type AnySpriteLayer, type SpriteCanvas } from '../sprite-pipeline.ts';
import {
  awning,
  banner,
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
} from '../sprite-parts/index.ts';
import type { PartBox, Rgb } from '../sprite-parts/types.ts';

export type BarracksAge = 'village' | 'town' | 'city';
export type BarracksFaction = 'roman' | string;

export interface BarracksFootprint {
  width: number;
  height: number;
}

export interface BarracksDefinition {
  /** Stable asset key; callers may use this for manifest metadata. */
  key?: string;
  faction?: BarracksFaction;
  age: BarracksAge;
  footprint?: BarracksFootprint;
  /** Variant index controls curated hall/castrum geometry while seed controls details. */
  variant?: number;
  seed?: number;
}

export interface GeneratedBarracksSprite {
  readonly key: string;
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8ClampedArray;
  readonly png: Uint8Array;
  readonly definition: Readonly<BarracksDefinition>;
  readonly metadata: {
    kind: 'barracks';
    faction: BarracksFaction;
    age: BarracksAge;
    variant: number;
    seed: number;
    footprint: BarracksFootprint;
    tags: readonly string[];
  };
}

export interface BarracksContactSheet {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8ClampedArray;
  readonly png: Uint8Array;
  readonly keys: readonly string[];
}

export const BARRACKS_SPRITE_WIDTH = 128;
export const BARRACKS_SPRITE_HEIGHT = 128;
export const BARRACKS_DIMENSIONS = { width: BARRACKS_SPRITE_WIDTH, height: BARRACKS_SPRITE_HEIGHT } as const;
export const DEFAULT_BARRACKS_FAMILY_SEED = 0x42415252;

const VILLAGE_WALLS: readonly Rgb[] = [
  color('#9c774d'), // Heavy seasoned timber
  color('#b39369'), // Timber & wattle plaster
];
const TOWN_WALLS: readonly Rgb[] = [
  color('#b9b2a4'), // Dressed Roman ashlar limestone
  color('#a8a092'), // Fortified sandstone/granite castrum
];
const VILLAGE_ROOFS: readonly Rgb[] = [
  color('#6f4929'), // Timber shingle
  color('#82542d'), // Weathered cedar
];
const TOWN_ROOFS: readonly Rgb[] = [
  color('#8f3023'), // Roman legion terracotta
  color('#7b261c'), // Deep imperial crimson tile
];
const LEGION_BANNERS: readonly { readonly main: Rgb; readonly accent: Rgb }[] = [
  { main: color('#9e2424'), accent: color('#e8c166') }, // Roman crimson & gold
  { main: color('#7f1d22'), accent: color('#f0d48a') }, // Cohort burgundy & brass
  { main: color('#a82824'), accent: color('#f2d06b') }, // Legion scarlet & gold
  { main: color('#8a2020'), accent: color('#d9b65c') }, // Praetorian crimson & ochre
];

function normalizedFootprint(footprint: BarracksFootprint | undefined): BarracksFootprint {
  const width = Number.isFinite(footprint?.width) ? Math.max(2, Math.min(4, footprint!.width)) : 3;
  const height = Number.isFinite(footprint?.height) ? Math.max(2, Math.min(4, footprint!.height)) : 3;
  return { width: Math.round(width), height: Math.round(height) };
}

function box(x: number, y: number, width: number, height: number): PartBox {
  return { x, y, width, height };
}

/**
 * Compose a Roman Barracks (Village timber muster hall or Town+ dressed-stone
 * castrum garrison) into a crisp transparent 128x128 RGBA pixel canvas using
 * the shared Phase 2 modular sprite parts.
 */
export function renderBarracks(definition: BarracksDefinition, seed = definition.seed ?? 0): SpriteCanvas {
  const rng = createRng(seed);
  const age = definition.age;
  const variant = Math.max(0, Math.trunc(definition.variant ?? rng.int(0, 1)));
  const isTownOrHigher = age === 'town' || age === 'city';

  const bodyWidth = isTownOrHigher ? (variant % 2 === 0 ? 74 : 78) : (variant % 2 === 0 ? 64 : 68);
  const bodyHeight = isTownOrHigher ? (variant % 2 === 0 ? 36 : 38) : 28;
  const bodyX = Math.round(64 - bodyWidth / 2);
  const bodyY = isTownOrHigher ? 50 : 56;

  const wallPalette = isTownOrHigher ? TOWN_WALLS : VILLAGE_WALLS;
  const roofPalette = isTownOrHigher ? TOWN_ROOFS : VILLAGE_ROOFS;
  const wall = wallPalette[variant % wallPalette.length];
  const roof = roofPalette[variant % roofPalette.length];
  const trim = isTownOrHigher ? lighten(wall, 0.22) : lighten(wall, 0.18);
  const ground = isTownOrHigher ? color('#8e8575') : color('#9b7c4a');
  const legionColors = LEGION_BANNERS[(isTownOrHigher ? 2 : 0) + (variant % 2)];

  const layers: AnySpriteLayer[] = [];

  // 1. Stone castrum plinth or packed-earth muster ground
  layers.push({
    part: foundation,
    box: box(bodyX - 11, bodyY + bodyHeight + 6, bodyWidth + 22, 14),
    config: { color: ground, depth: isTownOrHigher ? 11 : 7 },
    seed: 1,
  });

  // 2. Flanking stone bastion wings (Town+) or palisade yard (Village)
  if (isTownOrHigher) {
    const towerW = 14;
    const towerH = bodyHeight + 10;
    layers.push({
      part: wallMaterial,
      box: box(bodyX - 8, bodyY - 4, towerW, towerH),
      config: { color: darken(wall, 0.08), style: 'stone' },
      seed: 20,
    });
    layers.push({
      part: wallMaterial,
      box: box(bodyX + bodyWidth - towerW + 8, bodyY - 4, towerW, towerH),
      config: { color: darken(wall, 0.08), style: 'stone' },
      seed: 21,
    });
  } else {
    layers.push({
      part: fence,
      box: box(bodyX - 14, bodyY + bodyHeight - 10, 16, 14),
      config: { color: color('#613d22'), posts: 4, rails: 2 },
      seed: 20,
    });
    if (variant % 2 === 1) {
      layers.push({
        part: fence,
        box: box(bodyX + bodyWidth - 2, bodyY + bodyHeight - 10, 16, 14),
        config: { color: color('#613d22'), posts: 4, rails: 2 },
        seed: 21,
      });
    }
  }

  // 3. Main garrison hall wall
  layers.push({
    part: wallMaterial,
    box: box(bodyX, bodyY, bodyWidth, bodyHeight),
    config: {
      color: wall,
      style: isTownOrHigher ? 'stone' : variant % 2 === 0 ? 'wood' : 'plaster',
    },
    seed: 2,
  });

  // 4. Garrison forge / hearth chimney (visible on barracks roof flank)
  layers.push({
    part: chimney,
    box: box(bodyX + bodyWidth - 18, bodyY - (isTownOrHigher ? 24 : 18), 9, 16),
    config: { color: isTownOrHigher ? darken(wall, 0.22) : color('#735844'), smoke: true },
    seed: 15,
  });

  // 5. Pitched roof (timber gable in Village, Roman terracotta gable/hip in Town+)
  const roofHeight = isTownOrHigher ? 25 : 19;
  layers.push({
    part: roofMaterial,
    box: box(bodyX - 8, bodyY - roofHeight + 5, bodyWidth + 16, roofHeight),
    config: {
      color: roof,
      style: isTownOrHigher && variant % 2 === 1 ? 'hip' : 'gable',
      ridge: true,
    },
    seed: 3,
  });

  // 6. Heavy garrison gatehouse door
  const doorWidth = isTownOrHigher ? 18 : 14;
  const doorHeight = isTownOrHigher ? 21 : 16;
  layers.push({
    part: door,
    box: box(Math.round(64 - doorWidth / 2), bodyY + bodyHeight - doorHeight, doorWidth, doorHeight),
    config: {
      color: isTownOrHigher ? color('#4a3222') : darken(roof, 0.38),
      trim,
      arch: isTownOrHigher || variant % 2 === 1,
      knob: true,
    },
    seed: 4,
  });

  // 7. Flanking embrasure / barracks windows
  const winW = isTownOrHigher ? 9 : 7;
  const winH = isTownOrHigher ? 10 : 7;
  const winY = bodyY + Math.max(5, Math.round(bodyHeight * 0.24));
  layers.push({
    part: window,
    box: box(bodyX + 8, winY, winW, winH),
    config: { frame: trim, glass: color('#25364a'), crossbar: true, glow: isTownOrHigher },
    seed: 5,
  });
  layers.push({
    part: window,
    box: box(bodyX + bodyWidth - winW - 8, winY, winW, winH),
    config: { frame: trim, glass: color('#25364a'), crossbar: true, glow: isTownOrHigher },
    seed: 6,
  });

  // 8. Front muster portico / training step
  layers.push({
    part: porch,
    box: box(bodyX + 6, bodyY + bodyHeight - 2, bodyWidth - 12, 12),
    config: { color: darken(ground, 0.14), posts: isTownOrHigher ? 4 : 3 },
    seed: 7,
  });

  // 9. Armory overhang canopy (Town+ variants feature a crimson & gold legion canopy)
  if (isTownOrHigher) {
    layers.push({
      part: awning,
      box: box(bodyX + 6, bodyY + bodyHeight - 16, bodyWidth - 12, 6),
      config: { color: legionColors.main, stripes: legionColors.accent },
      seed: 8,
    });
  } else if (variant % 2 === 0) {
    layers.push({
      part: awning,
      box: box(bodyX + 8, bodyY + bodyHeight - 14, 22, 6),
      config: { color: legionColors.main, stripes: legionColors.accent },
      seed: 8,
    });
  }

  // 10. Legion banners / garrison standards
  layers.push({
    part: banner,
    box: box(bodyX - 6, bodyY + 2, 9, 18),
    config: { color: legionColors.main, swallowtail: true },
    seed: 10,
  });
  if (isTownOrHigher || variant % 2 === 1) {
    layers.push({
      part: banner,
      box: box(bodyX + bodyWidth - 3, bodyY + 2, 9, 18),
      config: { color: legionColors.main, swallowtail: true },
      seed: 11,
    });
  }

  // 11. Military supply crates, barrels & training targets/hay around the muster yard
  layers.push({
    part: crate,
    box: box(bodyX - 4, bodyY + bodyHeight + 3, 12, 9),
    config: { color: color('#7c5d3b'), accent: legionColors.accent, count: 2 },
    seed: 12,
  });
  layers.push({
    part: barrel,
    box: box(bodyX + bodyWidth - 9, bodyY + bodyHeight + 2, 9, 11),
    config: { color: color('#664328'), accent: trim },
    seed: 13,
  });

  if (!isTownOrHigher) {
    layers.push({
      part: hay,
      box: box(bodyX + bodyWidth + 1, bodyY + bodyHeight + 3, 11, 7),
      config: { color: color('#c89c36'), accent: color('#e8ca64') },
      seed: 14,
    });
  } else {
    layers.push({
      part: crate,
      box: box(bodyX + bodyWidth - 21, bodyY + bodyHeight + 4, 10, 8),
      config: { color: color('#876846'), accent: legionColors.accent, count: 1 },
      seed: 14,
    });
  }

  return renderParts(BARRACKS_SPRITE_WIDTH, BARRACKS_SPRITE_HEIGHT, layers, seed);
}

/** Render a barracks variant and encode its pixels into a deterministic PNG. */
export function generateBarracksSprite(
  definition: BarracksDefinition,
  seed = definition.seed ?? 0,
): GeneratedBarracksSprite {
  const canvas = renderBarracks(definition, seed);
  const variant = Math.max(0, Math.trunc(definition.variant ?? createRng(seed).int(0, 1)));
  const faction = definition.faction ?? 'roman';
  const footprint = normalizedFootprint(definition.footprint);
  const key = definition.key ?? `barracks_${faction}_${definition.age}_${String(variant + 1).padStart(2, '0')}`;
  return {
    key,
    width: canvas.width,
    height: canvas.height,
    pixels: canvas.pixels,
    png: encodeSprite(canvas),
    definition: { ...definition, seed },
    metadata: {
      kind: 'barracks',
      faction,
      age: definition.age,
      variant,
      seed,
      footprint,
      tags: ['building', 'barracks', 'military', faction, definition.age],
    },
  };
}

/** Generate the curated 4-variant Roman Barracks family (2 village muster halls + 2 town castrum garrisons). */
export function generateBarracksFamily(baseSeed = DEFAULT_BARRACKS_FAMILY_SEED): GeneratedBarracksSprite[] {
  const definitions: BarracksDefinition[] = [
    ...[0, 1].map((variant) => ({
      key: `barracks_roman_village_${String(variant + 1).padStart(2, '0')}`,
      faction: 'roman',
      age: 'village' as const,
      variant,
      seed: baseSeed + variant,
    })),
    ...[0, 1].map((variant) => ({
      key: `barracks_roman_town_${String(variant + 1).padStart(2, '0')}`,
      faction: 'roman',
      age: 'town' as const,
      variant,
      seed: baseSeed + 16 + variant,
    })),
  ];
  return definitions.map((definition) => generateBarracksSprite(definition, definition.seed));
}

/**
 * Builds a deterministic visual-review contact sheet (2x2 grid with crisp cell
 * framing and neutral backdrop) for inspecting all barracks variants side-by-side.
 */
export function buildBarracksContactSheet(
  sprites: readonly GeneratedBarracksSprite[] = generateBarracksFamily(),
): BarracksContactSheet {
  const count = Math.max(1, sprites.length);
  const columns = Math.min(2, count);
  const rows = Math.ceil(count / columns);
  const margin = 16;
  const cellSize = BARRACKS_SPRITE_WIDTH + 16;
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
