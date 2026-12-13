import { encodeSprite, renderParts, type AnySpriteLayer, type SpriteCanvas } from '../sprite-pipeline.ts';
import {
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
  lighten,
  roofMaterial,
  wallMaterial,
  window,
  withAlpha,
} from '../sprite-parts/index.ts';
import type { PartBox, PartConfig, Rgb, SpritePart } from '../sprite-parts/types.ts';

export type LumberCampAge = 'village' | 'town' | 'city';
export type LumberCampFaction = 'roman' | string;

export interface LumberCampFootprint {
  width: number;
  height: number;
}

export interface LumberCampDefinition {
  /** Stable asset key; callers may use this for manifest metadata. */
  key?: string;
  faction?: LumberCampFaction;
  age: LumberCampAge;
  footprint?: LumberCampFootprint;
  /** Variant index controls shed placement, roof palette, and timber yard layout. */
  variant?: number;
  seed?: number;
}

export interface GeneratedLumberCampSprite {
  readonly key: string;
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8ClampedArray;
  readonly png: Uint8Array;
  readonly definition: Readonly<LumberCampDefinition>;
  readonly metadata: {
    kind: 'lumber_camp';
    faction: LumberCampFaction;
    age: LumberCampAge;
    variant: number;
    seed: number;
    footprint: LumberCampFootprint;
    tags: readonly string[];
  };
}

export interface LumberCampContactSheet {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8ClampedArray;
  readonly png: Uint8Array;
  readonly keys: readonly string[];
}

export const LUMBER_CAMP_SPRITE_WIDTH = 128;
export const LUMBER_CAMP_SPRITE_HEIGHT = 128;
export const LUMBER_CAMP_DIMENSIONS = {
  width: LUMBER_CAMP_SPRITE_WIDTH,
  height: LUMBER_CAMP_SPRITE_HEIGHT,
} as const;
export const DEFAULT_LUMBER_CAMP_FAMILY_SEED = 0x4c554d42;

const VILLAGE_WALLS: readonly Rgb[] = [
  color('#8c6642'), // Rough-hewn pine timber
  color('#7a593a'), // Weathered dark oak
  color('#a4855c'), // Timber & daub woodcutter shed
];

const TOWN_WALLS: readonly Rgb[] = [
  color('#bfb4a0'), // Roman dressed limestone & timber beams
  color('#b2a690'), // Warm ashlar carpenter depot
  color('#c8bca6'), // Sunlit plaster sawmill lodge
];

const VILLAGE_ROOFS: readonly Rgb[] = [
  color('#56783b'), // Mossy forest-timber shingle
  color('#705130'), // Split cedar shake
  color('#637a42'), // Pine-bark & moss lean-to
];

const TOWN_ROOFS: readonly Rgb[] = [
  color('#9c3c28'), // Roman terracotta tile
  color('#7a4b32'), // Kiln-dried timber & clay ridge
  color('#8c3524'), // Imperial workshop tile
];

const BANNER_ACCENTS: readonly Rgb[] = [
  color('#a82e24'), // Roman crimson
  color('#2c5f3b'), // Forester emerald
  color('#b87c28'), // Guild ochre
];

interface TimberYardConfig extends PartConfig {
  earth: Rgb;
  shavings: Rgb;
  border: Rgb;
  stoneEdge?: boolean;
}

/**
 * Renders the isometric timber-yard clearing with packed earth, scattered
 * woodchips/sawdust, and either a mossy woodland rim or Roman stone curbing.
 */
const timberYard: SpritePart<TimberYardConfig> = (renderer, b, config, seed) => {
  const rng = createRng(seed);
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;

  const top = { x: cx, y: b.y };
  const right = { x: b.x + b.width, y: cy };
  const bottom = { x: cx, y: b.y + b.height };
  const left = { x: b.x, y: cy };

  // Outer clearing border / stone curb
  renderer.fillPolygon([top, right, bottom, left], withAlpha(config.border, 255));

  // Inner packed earth clearing
  const inset = config.stoneEdge ? 4 : 3;
  const innerTop = { x: cx, y: b.y + inset };
  const innerRight = { x: b.x + b.width - inset * 1.6, y: cy };
  const innerBottom = { x: cx, y: b.y + b.height - inset };
  const innerLeft = { x: b.x + inset * 1.6, y: cy };
  renderer.fillPolygon([innerTop, innerRight, innerBottom, innerLeft], withAlpha(config.earth, 255));

  // Subtle top-left sunlit rim & bottom-right edge shadow
  renderer.line(
    innerTop.x,
    innerTop.y,
    innerLeft.x,
    innerLeft.y,
    withAlpha(lighten(config.border, 0.18), 220),
    1,
  );
  renderer.line(
    innerBottom.x,
    innerBottom.y,
    innerRight.x,
    innerRight.y,
    withAlpha(darken(config.border, 0.25), 220),
    1,
  );

  // Scattered sawdust & woodchip patches inside the diamond
  const chipLight = lighten(config.shavings, 0.16);
  const chipDark = darken(config.earth, 0.16);
  for (let i = 0; i < 36; i++) {
    const u = rng.next() * 0.8 + 0.1;
    const v = rng.next() * 0.8 + 0.1;
    // Map (u, v) in [0,1]^2 into diamond coordinates
    const px = Math.round(
      innerTop.x + (innerRight.x - innerTop.x) * u + (innerLeft.x - innerTop.x) * v - (innerTop.x - innerTop.x),
    );
    const py = Math.round(
      innerTop.y + (innerRight.y - innerTop.y) * u + (innerLeft.y - innerTop.y) * v,
    );
    const chipColor = rng.next() > 0.35 ? (rng.next() > 0.5 ? config.shavings : chipLight) : chipDark;
    renderer.fillRect(px, py, rng.next() > 0.5 ? 2 : 1, 1, withAlpha(chipColor, 200));
  }
};

interface LogStackConfig extends PartConfig {
  bark: Rgb;
  heartwood: Rgb;
  tiers: number;
  length: number;
}

/**
 * Renders a stacked pyramid of felled timber logs with bright cut-end wood rings
 * and vertical retaining stakes.
 */
const logStack: SpritePart<LogStackConfig> = (renderer, b, config) => {
  const barkDark = darken(config.bark, 0.28);
  const barkLight = lighten(config.bark, 0.14);
  const ringDark = darken(config.heartwood, 0.22);
  const stakeColor = darken(config.bark, 0.35);

  const logRadius = 3;
  const logStepX = 5;
  const logStepY = 4;
  const tiers = Math.max(2, Math.min(3, config.tiers));
  const len = Math.max(10, Math.min(22, config.length));

  // Ground contact shadow
  renderer.fillRect(b.x + 1, b.y + b.height - 4, len + tiers * logStepX + 2, 4, withAlpha(color('#1a140e'), 110));

  for (let tier = 0; tier < tiers; tier++) {
    const count = tiers + 1 - tier;
    const baseY = b.y + b.height - 5 - tier * logStepY;
    const baseX = b.x + Math.round(tier * (logStepX / 2));

    for (let i = 0; i < count; i++) {
      const lx = baseX + i * logStepX;
      // Log cylindrical shaft extending up-right slightly
      renderer.fillPolygon(
        [
          { x: lx, y: baseY - logRadius },
          { x: lx + len, y: baseY - logRadius - 3 },
          { x: lx + len, y: baseY + logRadius - 3 },
          { x: lx, y: baseY + logRadius },
        ],
        withAlpha(config.bark, 255),
      );
      // Sunlit top ridge along log shaft
      renderer.line(lx, baseY - logRadius, lx + len, baseY - logRadius - 3, withAlpha(barkLight, 230), 1);
      // Shaded underside
      renderer.line(lx, baseY + logRadius, lx + len, baseY + logRadius - 3, withAlpha(barkDark, 230), 1);
      // Cut end face (warm heartwood disc)
      renderer.fillRect(lx - 1, baseY - logRadius + 1, 4, logRadius * 2 - 1, withAlpha(config.heartwood, 255));
      renderer.fillRect(lx, baseY, 2, 1, withAlpha(ringDark, 230));
    }
  }

  // Timber retaining stakes at ends
  renderer.fillRect(b.x - 1, b.y + b.height - 13, 2, 10, withAlpha(stakeColor, 255));
  renderer.fillRect(b.x + (tiers + 1) * logStepX, b.y + b.height - 13, 2, 10, withAlpha(stakeColor, 255));
};

interface ChoppingBlockConfig extends PartConfig {
  bark: Rgb;
  cutTop: Rgb;
  withAxe?: boolean;
}

/**
 * Renders a heavy oak chopping stump with an embedded iron axe and split billets.
 */
const choppingBlock: SpritePart<ChoppingBlockConfig> = (renderer, b, config) => {
  const cx = Math.round(b.x + b.width / 2);
  const cy = Math.round(b.y + b.height - 5);

  // Ground shadow
  renderer.fillRect(cx - 5, cy + 1, 12, 3, withAlpha(color('#1a140e'), 110));
  // Stump trunk
  renderer.fillRect(cx - 4, cy - 6, 8, 8, withAlpha(config.bark, 255));
  renderer.fillRect(cx + 1, cy - 6, 3, 8, withAlpha(darken(config.bark, 0.25), 255));
  // Freshly cut top face
  renderer.fillRect(cx - 4, cy - 8, 8, 3, withAlpha(config.cutTop, 255));
  renderer.fillRect(cx - 2, cy - 7, 4, 1, withAlpha(darken(config.cutTop, 0.18), 220));

  // Split firewood billets beside stump
  renderer.fillRect(cx - 9, cy - 1, 4, 2, withAlpha(config.cutTop, 255));
  renderer.fillRect(cx + 5, cy, 4, 2, withAlpha(config.bark, 255));

  if (config.withAxe) {
    // Iron axe blade embedded in top of block
    renderer.fillRect(cx - 1, cy - 11, 4, 4, withAlpha(color('#9aa7b4'), 255));
    renderer.fillRect(cx - 1, cy - 11, 2, 2, withAlpha(color('#cfd8e0'), 255));
    // Angled wooden axe handle
    renderer.line(cx + 2, cy - 10, cx + 8, cy - 16, withAlpha(color('#6b4423'), 255), 2);
  }
};

interface SawbuckRackConfig extends PartConfig {
  frame: Rgb;
  plank: Rgb;
}

/**
 * Renders a Town+ carpenter's sawbuck / milled-plank drying rack.
 */
const sawbuckRack: SpritePart<SawbuckRackConfig> = (renderer, b, config) => {
  const x0 = Math.round(b.x);
  const y0 = Math.round(b.y + b.height - 6);
  const frameDark = darken(config.frame, 0.24);
  const plankLight = lighten(config.plank, 0.16);

  // Shadow
  renderer.fillRect(x0, y0 + 2, 22, 3, withAlpha(color('#1a140e'), 100));

  // Left & right A-frame trestle legs
  renderer.line(x0 + 2, y0 + 2, x0 + 6, y0 - 7, withAlpha(frameDark, 255), 2);
  renderer.line(x0 + 8, y0 + 2, x0 + 4, y0 - 7, withAlpha(config.frame, 255), 2);
  renderer.line(x0 + 14, y0 + 1, x0 + 18, y0 - 8, withAlpha(frameDark, 255), 2);
  renderer.line(x0 + 20, y0 + 1, x0 + 16, y0 - 8, withAlpha(config.frame, 255), 2);

  // Milled lumber planks resting across the sawbuck
  renderer.fillPolygon(
    [
      { x: x0, y: y0 - 7 },
      { x: x0 + 22, y: y0 - 10 },
      { x: x0 + 22, y: y0 - 6 },
      { x: x0, y: y0 - 3 },
    ],
    withAlpha(config.plank, 255),
  );
  renderer.line(x0, y0 - 7, x0 + 22, y0 - 10, withAlpha(plankLight, 240), 1);
  renderer.line(x0, y0 - 5, x0 + 22, y0 - 8, withAlpha(darken(config.plank, 0.2), 200), 1);
};

function box(x: number, y: number, width: number, height: number): PartBox {
  return { x, y, width, height };
}

function buildLumberCampLayers(def: Required<LumberCampDefinition>): AnySpriteLayer[] {
  const isTownOrHigher = def.age === 'town' || def.age === 'city';
  const variant = Math.max(0, def.variant);

  const wallPalette = isTownOrHigher ? TOWN_WALLS : VILLAGE_WALLS;
  const roofPalette = isTownOrHigher ? TOWN_ROOFS : VILLAGE_ROOFS;
  const wall = wallPalette[variant % wallPalette.length];
  const roof = roofPalette[variant % roofPalette.length];
  const trim = darken(wall, 0.28);
  const bark = color('#69472b');
  const heartwood = color('#d9b576');

  // Vary shed placement (left / center / right) so adjacent camps look organic
  const shedWidth = isTownOrHigher ? (variant % 3 === 1 ? 46 : 42) : (variant % 3 === 1 ? 38 : 34);
  const shedHeight = isTownOrHigher ? 25 : 19;
  const shedX = variant % 3 === 0 ? 20 : variant % 3 === 1 ? Math.round(64 - shedWidth / 2) : 108 - shedWidth;
  const shedY = isTownOrHigher ? 27 : 33;

  const layers: AnySpriteLayer[] = [];

  // 1. Isometric timber-yard clearing spanning the camp footprint
  layers.push({
    part: timberYard,
    box: box(12, 48, 104, 58),
    config: {
      earth: isTownOrHigher ? color('#7a6244') : color('#6b5034'),
      shavings: color('#d6b472'),
      border: isTownOrHigher ? color('#8d8676') : color('#4b6634'),
      stoneEdge: isTownOrHigher,
    },
    seed: 1,
  });

  // 2. Timber split-rail fences framing the rear edges of the yard
  layers.push({
    part: fence,
    box: box(16, 60, 20, 11),
    config: { color: color('#5f3e24'), posts: 4, rails: 2 },
    seed: 2,
  });
  layers.push({
    part: fence,
    box: box(92, 60, 20, 11),
    config: { color: color('#5f3e24'), posts: 4, rails: 2 },
    seed: 3,
  });

  // 3. Shed foundation plinth (packed timber in Village, dressed stone in Town+)
  layers.push({
    part: foundation,
    box: box(shedX - 4, shedY + shedHeight - 2, shedWidth + 8, 8),
    config: {
      color: isTownOrHigher ? color('#8d8575') : color('#6f5335'),
      depth: isTownOrHigher ? 7 : 5,
    },
    seed: 4,
  });

  // 4. Woodcutter shed / sawmill lodge main walls
  layers.push({
    part: wallMaterial,
    box: box(shedX, shedY, shedWidth, shedHeight),
    config: {
      color: wall,
      style: isTownOrHigher ? (variant % 3 === 2 ? 'plaster' : 'stone') : variant % 3 === 2 ? 'plaster' : 'wood',
    },
    seed: 5,
  });

  // 5. Workshop hearth chimney on Town+ sawmills and variant 0 village sheds
  if (isTownOrHigher || variant % 3 === 0) {
    layers.push({
      part: chimney,
      box: box(shedX + shedWidth - 11, shedY - 15, 7, 13),
      config: {
        color: isTownOrHigher ? darken(wall, 0.24) : color('#6b523e'),
        smoke: isTownOrHigher,
      },
      seed: 6,
    });
  }

  // 6. Pitched forest-shingle or Roman terracotta workshop roof
  const roofHeight = isTownOrHigher ? 18 : 14;
  const hipRoof = isTownOrHigher && variant % 3 === 1;
  layers.push({
    part: roofMaterial,
    box: box(
      shedX - (hipRoof ? 3 : 5),
      shedY - roofHeight + 4,
      shedWidth + (hipRoof ? 6 : 10),
      roofHeight,
    ),
    config: {
      color: roof,
      style: hipRoof ? 'hip' : 'gable',
      ridge: true,
    },
    seed: 7,
  });

  // 8. Workshop door
  const doorW = isTownOrHigher ? 12 : 9;
  const doorH = isTownOrHigher ? 14 : 11;
  layers.push({
    part: door,
    box: box(Math.round(shedX + shedWidth / 2 - doorW / 2), shedY + shedHeight - doorH, doorW, doorH),
    config: {
      color: color('#4d311c'),
      trim,
      arch: isTownOrHigher,
      knob: true,
    },
    seed: 9,
  });

  // 9. Workshop shuttered windows
  const winY = shedY + Math.max(4, Math.round(shedHeight * 0.22));
  layers.push({
    part: window,
    box: box(shedX + 4, winY, 6, 6),
    config: { frame: trim, glass: color('#2c3c4c'), crossbar: true, glow: isTownOrHigher },
    seed: 10,
  });
  if (shedWidth >= 38) {
    layers.push({
      part: window,
      box: box(shedX + shedWidth - 10, winY, 6, 6),
      config: { frame: trim, glass: color('#2c3c4c'), crossbar: true, glow: isTownOrHigher },
      seed: 11,
    });
  }

  // 10. Foreground stacked timber log piles (signature Lumber Camp silhouette)
  const primaryLogX = variant % 3 === 2 ? 26 : 68;
  layers.push({
    part: logStack,
    box: box(primaryLogX, 66, 36, 20),
    config: {
      bark,
      heartwood,
      tiers: isTownOrHigher ? 3 : 2,
      length: isTownOrHigher ? 18 : 14,
    },
    seed: 12,
  });

  // Secondary cross-yard timber stack or milled sawbuck rack
  const workYardX = variant % 3 === 2 ? 72 : 28;
  if (isTownOrHigher) {
    layers.push({
      part: sawbuckRack,
      box: box(workYardX, 66, 24, 16),
      config: {
        frame: color('#614025'),
        plank: color('#cfa767'),
      },
      seed: 13,
    });
  } else {
    layers.push({
      part: logStack,
      box: box(workYardX, 72, 28, 16),
      config: {
        bark: darken(bark, 0.1),
        heartwood,
        tiers: 2,
        length: 11,
      },
      seed: 13,
    });
  }

  // 11. Chopping block with embedded woodcutter's axe
  const blockX = variant % 3 === 1 ? 56 : variant % 3 === 0 ? 48 : 66;
  layers.push({
    part: choppingBlock,
    box: box(blockX, 76, 18, 18),
    config: {
      bark,
      cutTop: lighten(heartwood, 0.08),
      withAxe: true,
    },
    seed: 14,
  });

  // 12. Utility barrels and timber supply crates
  layers.push({
    part: crate,
    box: box(variant % 2 === 0 ? 22 : 90, 74, 10, 10),
    config: { color: color('#9e7445') },
    seed: 15,
  });
  layers.push({
    part: barrel,
    box: box(variant % 2 === 0 ? 92 : 22, 75, 8, 10),
    config: { color: color('#7e5633'), bands: color('#4d535c') },
    seed: 16,
  });

  // 13. Roman guild/faction standard planted beside Town+ timber depots
  if (isTownOrHigher) {
    const bannerX = variant % 3 === 2 ? shedX - 10 : shedX + shedWidth + 2;
    layers.push({
      part: banner,
      box: box(bannerX, shedY + 4, 9, 22),
      config: {
        color: BANNER_ACCENTS[variant % BANNER_ACCENTS.length],
        trim: color('#e3c168'),
        pole: color('#594028'),
      },
      seed: 17,
    });
  }

  return layers;
}

export function normalizeLumberCampDefinition(
  definition: LumberCampDefinition,
  seedOverride?: number,
): Required<LumberCampDefinition> {
  const faction = definition.faction ?? 'roman';
  const variant = Math.max(0, definition.variant ?? 0);
  const seed = seedOverride ?? definition.seed ?? DEFAULT_LUMBER_CAMP_FAMILY_SEED + variant * 17;
  const variantNumber = String(variant + 1).padStart(2, '0');
  const key = definition.key ?? `lumber_camp_${faction}_${definition.age}_${variantNumber}`;
  return {
    key,
    faction,
    age: definition.age,
    footprint: definition.footprint ?? { width: 32, height: 32 },
    variant,
    seed,
  };
}

export function generateLumberCampSprite(
  definition: LumberCampDefinition,
  seedOverride?: number,
): GeneratedLumberCampSprite {
  const normalized = normalizeLumberCampDefinition(definition, seedOverride);
  const layers = buildLumberCampLayers(normalized);
  const canvas: SpriteCanvas = renderParts(
    LUMBER_CAMP_SPRITE_WIDTH,
    LUMBER_CAMP_SPRITE_HEIGHT,
    layers,
    normalized.seed,
  );
  const png = encodeSprite(canvas);

  return {
    key: normalized.key,
    width: canvas.width,
    height: canvas.height,
    pixels: canvas.pixels,
    png,
    definition: normalized,
    metadata: {
      kind: 'lumber_camp',
      faction: normalized.faction,
      age: normalized.age,
      variant: normalized.variant,
      seed: normalized.seed,
      footprint: normalized.footprint,
      tags: ['building', 'lumber_camp', 'economy', 'wood', normalized.faction, normalized.age],
    },
  };
}

export function generateLumberCampFamily(
  baseSeed = DEFAULT_LUMBER_CAMP_FAMILY_SEED,
): GeneratedLumberCampSprite[] {
  const definitions: LumberCampDefinition[] = [
    ...[0, 1, 2].map((variant) => ({
      faction: 'roman',
      age: 'village' as const,
      variant,
      seed: baseSeed + variant,
    })),
    ...[0, 1, 2].map((variant) => ({
      faction: 'roman',
      age: 'town' as const,
      variant,
      seed: baseSeed + 16 + variant,
    })),
  ];
  return definitions.map((definition) => generateLumberCampSprite(definition, definition.seed));
}

/**
 * Builds a deterministic visual-review contact sheet (3x2 grid with crisp cell
 * framing and neutral backdrop) for inspecting all Lumber Camp variants side-by-side.
 */
export function buildLumberCampContactSheet(
  sprites: readonly GeneratedLumberCampSprite[] = generateLumberCampFamily(),
): LumberCampContactSheet {
  const count = Math.max(1, sprites.length);
  const columns = Math.min(3, count);
  const rows = Math.ceil(count / columns);
  const margin = 16;
  const cellSize = LUMBER_CAMP_SPRITE_WIDTH + 16;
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
