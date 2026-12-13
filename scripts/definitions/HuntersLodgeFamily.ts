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

export type HuntersLodgeAge = 'village' | 'town' | 'city';
export type HuntersLodgeFaction = 'roman' | string;

export interface HuntersLodgeFootprint {
  width: number;
  height: number;
}

export interface HuntersLodgeDefinition {
  /** Stable asset key; callers may use this for manifest metadata. */
  key?: string;
  faction?: HuntersLodgeFaction;
  age: HuntersLodgeAge;
  footprint?: HuntersLodgeFootprint;
  /** Variant index controls lodge placement, roof palette, and camp prop layout. */
  variant?: number;
  seed?: number;
}

export interface GeneratedHuntersLodgeSprite {
  readonly key: string;
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8ClampedArray;
  readonly png: Uint8Array;
  readonly definition: Readonly<HuntersLodgeDefinition>;
  readonly metadata: {
    kind: 'hunters_lodge';
    faction: HuntersLodgeFaction;
    age: HuntersLodgeAge;
    variant: number;
    seed: number;
    footprint: HuntersLodgeFootprint;
    tags: readonly string[];
  };
}

export interface HuntersLodgeContactSheet {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8ClampedArray;
  readonly png: Uint8Array;
  readonly keys: readonly string[];
}

export const HUNTERS_LODGE_SPRITE_WIDTH = 128;
export const HUNTERS_LODGE_SPRITE_HEIGHT = 128;
export const HUNTERS_LODGE_DIMENSIONS = {
  width: HUNTERS_LODGE_SPRITE_WIDTH,
  height: HUNTERS_LODGE_SPRITE_HEIGHT,
} as const;
export const DEFAULT_HUNTERS_LODGE_FAMILY_SEED = 0x48554e54;

const VILLAGE_WALLS: readonly Rgb[] = [
  color('#7c5a3c'), // Seasoned forest pine log cabin
  color('#6d4f35'), // Smoked cedar timber walls
  color('#947452'), // Wattle-and-daub woodland hut
];

const TOWN_WALLS: readonly Rgb[] = [
  color('#c2b6a2'), // Roman limestone & dark oak framing
  color('#b5a790'), // Warm ashlar gamekeeper lodge
  color('#cbbda7'), // Sunlit plaster royal hunting hall
];

const VILLAGE_ROOFS: readonly Rgb[] = [
  color('#3f6134'), // Deep forest-moss pine shingle
  color('#5c462e'), // Bark & weathered cedar shake
  color('#4c6b3a'), // Woodland turf-and-reed thatch
];

const TOWN_ROOFS: readonly Rgb[] = [
  color('#8f3825'), // Roman terracotta tile
  color('#3d5a45'), // Hunter-green glazed slate
  color('#7b3d2b'), // Kiln-fired russet ridge tile
];

const PELT_TONES: readonly Rgb[] = [
  color('#b87a44'), // Tanned stag hide
  color('#8c5332'), // Russet boar pelt
  color('#c99a5e'), // Buckskin leather
];

const BANNER_ACCENTS: readonly Rgb[] = [
  color('#285e3a'), // Forester emerald
  color('#9e2b22'), // Roman crimson
  color('#b37b26'), // Huntmaster gold
];

interface HuntingGladeConfig extends PartConfig {
  earth: Rgb;
  moss: Rgb;
  border: Rgb;
  stoneEdge?: boolean;
}

/**
 * Renders the isometric forest clearing with packed loam, mossy grass tufts,
 * pine-needle scatter, and either a woodland rim or Roman stone curbing.
 */
const huntingGlade: SpritePart<HuntingGladeConfig> = (renderer, b, config, seed) => {
  const rng = createRng(seed);
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;

  const top = { x: cx, y: b.y };
  const right = { x: b.x + b.width, y: cy };
  const bottom = { x: cx, y: b.y + b.height };
  const left = { x: b.x, y: cy };

  // Outer clearing rim / stone curb
  renderer.fillPolygon([top, right, bottom, left], withAlpha(config.border, 255));

  // Inner packed earth glade
  const inset = config.stoneEdge ? 4 : 3;
  const innerTop = { x: cx, y: b.y + inset };
  const innerRight = { x: b.x + b.width - inset * 1.6, y: cy };
  const innerBottom = { x: cx, y: b.y + b.height - inset };
  const innerLeft = { x: b.x + inset * 1.6, y: cy };
  renderer.fillPolygon([innerTop, innerRight, innerBottom, innerLeft], withAlpha(config.earth, 255));

  // Top-left sunlit highlight & bottom-right shadow rim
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

  // Moss patches, leaf litter, and trodden trail flecks inside the diamond
  const mossLight = lighten(config.moss, 0.14);
  const earthDark = darken(config.earth, 0.18);
  for (let i = 0; i < 38; i++) {
    const u = rng.next() * 0.8 + 0.1;
    const v = rng.next() * 0.8 + 0.1;
    const px = Math.round(innerTop.x + (u - v) * (b.width * 0.41));
    const py = Math.round(innerTop.y + (u + v) * (b.height * 0.41));
    const pick = rng.next();
    const c = pick < 0.38 ? config.moss : pick < 0.62 ? mossLight : earthDark;
    renderer.fillRect(px, py, pick < 0.45 ? 2 : 1, 1, withAlpha(c, 215));
  }

  // Flagstone entry slabs on Town+ gamekeeper lodges
  if (config.stoneEdge) {
    const stone = color('#989286');
    const stoneHi = lighten(stone, 0.16);
    for (let i = 0; i < 4; i++) {
      const sx = Math.round(cx - 12 + i * 7);
      const sy = Math.round(cy + 8 + (i % 2) * 3);
      renderer.fillRect(sx, sy, 5, 3, withAlpha(stone, 235));
      renderer.fillRect(sx, sy, 4, 1, withAlpha(stoneHi, 230));
    }
  }
};

interface PeltDryingRackConfig extends PartConfig {
  frame: Rgb;
  pelt: Rgb;
  secondaryPelt?: Rgb;
}

/**
 * Renders a wooden A-frame hide-drying rack with stretched tanned pelts and
 * cord ties — the signature readable silhouette prop of a Hunter's Lodge.
 */
const peltDryingRack: SpritePart<PeltDryingRackConfig> = (renderer, b, config) => {
  const frameDark = darken(config.frame, 0.25);
  const frameLight = lighten(config.frame, 0.14);
  const peltHi = lighten(config.pelt, 0.16);
  const peltShade = darken(config.pelt, 0.2);
  const cord = color('#d4c29a');

  // Ground shadow
  renderer.fillRect(b.x + 2, b.y + b.height - 3, b.width - 2, 3, withAlpha(color('#191714'), 120));

  // Left and right timber uprights + top crossbar
  const postLeft = b.x + 3;
  const postRight = b.x + b.width - 5;
  const topY = b.y + 2;
  const baseY = b.y + b.height - 2;

  renderer.fillRect(postLeft, topY, 2, baseY - topY, withAlpha(frameDark, 255));
  renderer.fillRect(postLeft, topY, 1, baseY - topY, withAlpha(frameLight, 235));
  renderer.fillRect(postRight, topY, 2, baseY - topY, withAlpha(frameDark, 255));
  renderer.fillRect(postRight, topY, 1, baseY - topY, withAlpha(frameLight, 235));
  renderer.fillRect(postLeft - 2, topY + 1, b.width - 2, 2, withAlpha(config.frame, 255));
  renderer.fillRect(postLeft - 2, topY + 1, b.width - 2, 1, withAlpha(frameLight, 240));

  // Stretched main hide slung inside the frame
  const hideX = postLeft + 3;
  const hideY = topY + 4;
  const hideW = Math.max(8, postRight - postLeft - 5);
  const hideH = Math.max(7, baseY - topY - 8);

  // Corner cord lashings
  renderer.line(postLeft + 1, topY + 2, hideX, hideY, withAlpha(cord, 235), 1);
  renderer.line(postRight, topY + 2, hideX + hideW - 1, hideY, withAlpha(cord, 235), 1);
  renderer.line(postLeft + 1, baseY - 3, hideX, hideY + hideH - 1, withAlpha(cord, 220), 1);
  renderer.line(postRight, baseY - 3, hideX + hideW - 1, hideY + hideH - 1, withAlpha(cord, 220), 1);

  // Hide body with tapered waist and warm top-left lighting
  renderer.fillRect(hideX, hideY, hideW, hideH, withAlpha(config.pelt, 255));
  renderer.fillRect(hideX + 1, hideY, hideW - 2, Math.max(2, Math.floor(hideH * 0.4)), withAlpha(peltHi, 235));
  renderer.fillRect(hideX + Math.floor(hideW * 0.55), hideY + 2, Math.ceil(hideW * 0.45), hideH - 2, withAlpha(peltShade, 200));

  // Optional smaller secondary hide draped beside it
  if (config.secondaryPelt && hideW >= 12) {
    const subX = hideX + Math.floor(hideW * 0.52);
    renderer.fillRect(subX, hideY + 1, Math.floor(hideW * 0.45), hideH - 2, withAlpha(config.secondaryPelt, 255));
    renderer.fillRect(subX, hideY + 1, Math.floor(hideW * 0.45), 2, withAlpha(lighten(config.secondaryPelt, 0.16), 235));
  }
};

interface ArcheryTargetConfig extends PartConfig {
  stand: Rgb;
  straw: Rgb;
  bullseye: Rgb;
}

/**
 * Renders a round woven-straw archery target on a wooden tripod stand.
 */
const archeryTarget: SpritePart<ArcheryTargetConfig> = (renderer, b, config) => {
  const cx = Math.round(b.x + b.width / 2);
  const cy = Math.round(b.y + b.height * 0.42);
  const r = Math.max(4, Math.min(Math.floor(b.width * 0.36), Math.floor(b.height * 0.34)));

  // Shadow & wooden tripod legs
  renderer.fillRect(cx - r, b.y + b.height - 3, r * 2, 2, withAlpha(color('#1a1714'), 120));
  renderer.line(cx - 2, cy + r - 1, cx - r + 1, b.y + b.height - 2, withAlpha(darken(config.stand, 0.2), 255), 1);
  renderer.line(cx + 2, cy + r - 1, cx + r - 1, b.y + b.height - 2, withAlpha(darken(config.stand, 0.25), 255), 1);
  renderer.line(cx, cy + r - 1, cx, b.y + b.height - 1, withAlpha(config.stand, 255), 1);

  // Concentric straw target rings (outer straw -> white ring -> crimson bullseye)
  const strawShade = darken(config.straw, 0.22);
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      const dist = Math.hypot(dx, dy);
      if (dist > r + 0.3) continue;
      let pxColor = config.straw;
      if (dist > r - 1.2) {
        pxColor = strawShade;
      } else if (dist <= 1.6) {
        pxColor = config.bullseye;
      } else if (dist <= r * 0.56) {
        pxColor = color('#ece5d5');
      }
      renderer.setPixel(cx + dx, cy + dy, withAlpha(pxColor, 255));
    }
  }
};

interface CampfireHearthConfig extends PartConfig {
  stone: Rgb;
  ember: Rgb;
  flame: Rgb;
  withTripod?: boolean;
}

/**
 * Renders a stone-ringed hunter's cooking fire with glowing embers and optional
 * smoking tripod spit.
 */
const campfireHearth: SpritePart<CampfireHearthConfig> = (renderer, b, config) => {
  const cx = Math.round(b.x + b.width / 2);
  const cy = Math.round(b.y + b.height * 0.65);

  // Stone ring
  const stoneDark = darken(config.stone, 0.25);
  const stoneLight = lighten(config.stone, 0.18);
  renderer.fillRect(cx - 6, cy - 2, 12, 5, withAlpha(stoneDark, 240));
  renderer.fillRect(cx - 5, cy - 2, 10, 3, withAlpha(config.stone, 255));
  renderer.fillRect(cx - 4, cy - 2, 4, 1, withAlpha(stoneLight, 235));

  // Ash bed & glowing embers
  renderer.fillRect(cx - 3, cy - 1, 6, 3, withAlpha(color('#2d2522'), 255));
  renderer.fillRect(cx - 2, cy - 1, 4, 2, withAlpha(config.ember, 255));

  // Flickering flame tongue
  renderer.fillRect(cx - 1, cy - 4, 3, 3, withAlpha(config.flame, 245));
  renderer.fillRect(cx, cy - 6, 1, 3, withAlpha(color('#fff1a8'), 245));

  // Optional wooden tripod & roasting spit
  if (config.withTripod) {
    const pole = color('#573d26');
    renderer.line(cx - 6, cy + 2, cx, cy - 8, withAlpha(pole, 255), 1);
    renderer.line(cx + 6, cy + 2, cx, cy - 8, withAlpha(pole, 255), 1);
    renderer.fillRect(cx - 2, cy - 4, 4, 2, withAlpha(color('#703b25'), 255));
  }
};

interface AntlerTrophyConfig extends PartConfig {
  horn: Rgb;
  plaque: Rgb;
}

/**
 * Renders a carved stag-antler trophy mounted over the lodge entrance gable.
 */
const antlerTrophy: SpritePart<AntlerTrophyConfig> = (renderer, b, config) => {
  const cx = Math.round(b.x + b.width / 2);
  const cy = Math.round(b.y + b.height - 3);
  const hornLight = lighten(config.horn, 0.16);

  // Wooden shield plaque
  renderer.fillRect(cx - 2, cy - 2, 5, 4, withAlpha(config.plaque, 255));
  renderer.fillRect(cx - 1, cy - 1, 3, 2, withAlpha(hornLight, 235));

  // Sweeping symmetrical antlers
  renderer.line(cx - 1, cy - 2, cx - 5, cy - 5, withAlpha(config.horn, 255), 1);
  renderer.line(cx - 3, cy - 4, cx - 4, cy - 7, withAlpha(hornLight, 245), 1);
  renderer.line(cx + 1, cy - 2, cx + 5, cy - 5, withAlpha(config.horn, 255), 1);
  renderer.line(cx + 3, cy - 4, cx + 4, cy - 7, withAlpha(hornLight, 245), 1);
};

function box(x: number, y: number, width: number, height: number): PartBox {
  return { x, y, width, height };
}

function buildHuntersLodgeLayers(def: Required<HuntersLodgeDefinition>): AnySpriteLayer[] {
  const isTownOrHigher = def.age === 'town' || def.age === 'city';
  const variant = Math.max(0, def.variant);

  const wallPalette = isTownOrHigher ? TOWN_WALLS : VILLAGE_WALLS;
  const roofPalette = isTownOrHigher ? TOWN_ROOFS : VILLAGE_ROOFS;
  const wall = wallPalette[variant % wallPalette.length];
  const roof = roofPalette[variant % roofPalette.length];
  const pelt = PELT_TONES[variant % PELT_TONES.length];
  const secondaryPelt = PELT_TONES[(variant + 1) % PELT_TONES.length];
  const trim = isTownOrHigher ? color('#d8ceb8') : color('#573c25');

  const layers: AnySpriteLayer[] = [];

  // 1. Isometric forest glade clearing
  layers.push({
    part: huntingGlade,
    box: box(8, 64, 112, 52),
    config: {
      earth: isTownOrHigher ? color('#8e7b60') : color('#756248'),
      moss: isTownOrHigher ? color('#5a7545') : color('#4b6b38'),
      border: isTownOrHigher ? color('#847d70') : color('#4a5f34'),
      stoneEdge: isTownOrHigher,
    },
    seed: 1,
  });

  // 2. Back perimeter split-rail fence / stone palisade framing the glade
  layers.push({
    part: fence,
    box: box(16, 56, 32, 14),
    config: {
      color: isTownOrHigher ? color('#8a8275') : color('#6c4e31'),
      posts: 4,
    },
    seed: 2,
  });
  layers.push({
    part: fence,
    box: box(80, 56, 32, 14),
    config: {
      color: isTownOrHigher ? color('#8a8275') : color('#6c4e31'),
      posts: 4,
    },
    seed: 3,
  });

  // 3. Lodge cabin / gamekeeper hall placement varies across the 3 variants
  const lodgeWidth = isTownOrHigher ? 44 + (variant % 2) * 4 : 38 + (variant % 2) * 3;
  const lodgeHeight = isTownOrHigher ? 28 : 22;
  const lodgeX = variant % 3 === 0 ? 34 : variant % 3 === 1 ? 42 : 48;
  const lodgeY = isTownOrHigher ? 36 : 42;

  // 4. Timber sleeper base (Village) or Roman dressed limestone plinth (Town+)
  layers.push({
    part: foundation,
    box: box(lodgeX - 2, lodgeY + lodgeHeight - 2, lodgeWidth + 4, isTownOrHigher ? 9 : 6),
    config: {
      color: isTownOrHigher ? color('#7d776c') : color('#5d4b37'),
      height: isTownOrHigher ? 8 : 5,
    },
    seed: 4,
  });

  // 5. Lodge walls (log/wattle in Village -> limestone & timber framing in Town+)
  layers.push({
    part: wallMaterial,
    box: box(lodgeX, lodgeY, lodgeWidth, lodgeHeight),
    config: {
      color: wall,
      style: isTownOrHigher ? 'stone' : 'timber',
      trim,
    },
    seed: 5,
  });

  // 6. Stone smokehouse chimney with gentle hearth smoke
  const chimneyX = variant % 3 === 2 ? lodgeX + 6 : lodgeX + lodgeWidth - 11;
  layers.push({
    part: chimney,
    box: box(chimneyX, lodgeY - 17, 7, 19),
    config: {
      color: isTownOrHigher ? darken(wall, 0.24) : color('#675748'),
      smoke: true,
    },
    seed: 6,
  });

  // 7. Pitched woodland shingle or Roman terracotta/hunter-slate roof
  const roofHeight = isTownOrHigher ? 18 : 15;
  const hipRoof = isTownOrHigher && variant % 3 === 1;
  layers.push({
    part: roofMaterial,
    box: box(
      lodgeX - (hipRoof ? 3 : 5),
      lodgeY - roofHeight + 4,
      lodgeWidth + (hipRoof ? 6 : 10),
      roofHeight,
    ),
    config: {
      color: roof,
      style: hipRoof ? 'hip' : 'gable',
      ridge: true,
    },
    seed: 7,
  });

  // 8. Carved stag-antler trophy mounted over the lodge gable
  layers.push({
    part: antlerTrophy,
    box: box(Math.round(lodgeX + lodgeWidth / 2 - 6), lodgeY - 6, 12, 10),
    config: {
      horn: color('#dfd2b5'),
      plaque: color('#4d321c'),
    },
    seed: 8,
  });

  // 9. Lodge oak door
  const doorW = isTownOrHigher ? 12 : 9;
  const doorH = isTownOrHigher ? 14 : 11;
  layers.push({
    part: door,
    box: box(Math.round(lodgeX + lodgeWidth / 2 - doorW / 2), lodgeY + lodgeHeight - doorH, doorW, doorH),
    config: {
      color: color('#4b2f1a'),
      trim,
      arch: isTownOrHigher,
      knob: true,
    },
    seed: 9,
  });

  // 10. Warm glowing hearth windows
  const winY = lodgeY + Math.max(4, Math.round(lodgeHeight * 0.24));
  layers.push({
    part: window,
    box: box(lodgeX + 4, winY, 6, 6),
    config: { frame: trim, glass: color('#2e3d4c'), crossbar: true, glow: true },
    seed: 10,
  });
  if (lodgeWidth >= 38) {
    layers.push({
      part: window,
      box: box(lodgeX + lodgeWidth - 10, winY, 6, 6),
      config: { frame: trim, glass: color('#2e3d4c'), crossbar: true, glow: isTownOrHigher },
      seed: 11,
    });
  }

  // 11. Foreground hide-drying rack (signature Hunter's Lodge silhouette)
  const rackX = variant % 3 === 2 ? 22 : 74;
  layers.push({
    part: peltDryingRack,
    box: box(rackX, 66, 28, 22),
    config: {
      frame: color('#614226'),
      pelt,
      secondaryPelt: isTownOrHigher ? secondaryPelt : undefined,
    },
    seed: 12,
  });

  // 12. Archery target or secondary hide rack on opposite side of the clearing
  const oppositeX = variant % 3 === 2 ? 80 : 24;
  if (variant % 3 !== 1 || isTownOrHigher) {
    layers.push({
      part: archeryTarget,
      box: box(oppositeX, 68, 20, 20),
      config: {
        stand: color('#5d3f24'),
        straw: color('#cfb06b'),
        bullseye: color('#b33025'),
      },
      seed: 13,
    });
  } else {
    layers.push({
      part: peltDryingRack,
      box: box(oppositeX, 70, 22, 18),
      config: {
        frame: color('#5a3d23'),
        pelt: secondaryPelt,
      },
      seed: 13,
    });
  }

  // 13. Stone-ringed campfire / meat-curing hearth in the center-front yard
  const fireX = variant % 3 === 0 ? 52 : variant % 3 === 1 ? 56 : 58;
  layers.push({
    part: campfireHearth,
    box: box(fireX, 78, 18, 16),
    config: {
      stone: color('#7c766d'),
      ember: color('#d65b24'),
      flame: color('#f2a538'),
      withTripod: !isTownOrHigher || variant % 2 === 0,
    },
    seed: 14,
  });

  // 14. Utility salt barrel & game supply crate
  layers.push({
    part: crate,
    box: box(variant % 2 === 0 ? 20 : 92, 78, 10, 10),
    config: { color: color('#996f41') },
    seed: 15,
  });
  layers.push({
    part: barrel,
    box: box(variant % 2 === 0 ? 94 : 20, 77, 8, 10),
    config: { color: color('#785130'), bands: color('#4c525b') },
    seed: 16,
  });

  // 15. Forester / Roman guild banner beside Town+ gamekeeper lodges
  if (isTownOrHigher) {
    const bannerX = variant % 3 === 2 ? lodgeX - 10 : lodgeX + lodgeWidth + 2;
    layers.push({
      part: banner,
      box: box(bannerX, lodgeY + 4, 9, 22),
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

export function normalizeHuntersLodgeDefinition(
  definition: HuntersLodgeDefinition,
  seedOverride?: number,
): Required<HuntersLodgeDefinition> {
  const faction = definition.faction ?? 'roman';
  const variant = Math.max(0, definition.variant ?? 0);
  const seed = seedOverride ?? definition.seed ?? DEFAULT_HUNTERS_LODGE_FAMILY_SEED + variant * 17;
  const variantNumber = String(variant + 1).padStart(2, '0');
  const key = definition.key ?? `hunters_lodge_${faction}_${definition.age}_${variantNumber}`;
  return {
    key,
    faction,
    age: definition.age,
    footprint: definition.footprint ?? { width: 32, height: 32 },
    variant,
    seed,
  };
}

export function generateHuntersLodgeSprite(
  definition: HuntersLodgeDefinition,
  seedOverride?: number,
): GeneratedHuntersLodgeSprite {
  const normalized = normalizeHuntersLodgeDefinition(definition, seedOverride);
  const layers = buildHuntersLodgeLayers(normalized);
  const canvas: SpriteCanvas = renderParts(
    HUNTERS_LODGE_SPRITE_WIDTH,
    HUNTERS_LODGE_SPRITE_HEIGHT,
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
      kind: 'hunters_lodge',
      faction: normalized.faction,
      age: normalized.age,
      variant: normalized.variant,
      seed: normalized.seed,
      footprint: normalized.footprint,
      tags: ['building', 'hunters_lodge', 'economy', 'food', 'woodland', normalized.faction, normalized.age],
    },
  };
}

export function generateHuntersLodgeFamily(
  baseSeed = DEFAULT_HUNTERS_LODGE_FAMILY_SEED,
): GeneratedHuntersLodgeSprite[] {
  const definitions: HuntersLodgeDefinition[] = [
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
  return definitions.map((definition) => generateHuntersLodgeSprite(definition, definition.seed));
}

/**
 * Builds a deterministic visual-review contact sheet (3x2 grid with crisp cell
 * framing and neutral backdrop) for inspecting all Hunter's Lodge variants side-by-side.
 */
export function buildHuntersLodgeContactSheet(
  sprites: readonly GeneratedHuntersLodgeSprite[] = generateHuntersLodgeFamily(),
): HuntersLodgeContactSheet {
  const count = Math.max(1, sprites.length);
  const columns = Math.min(3, count);
  const rows = Math.ceil(count / columns);
  const margin = 16;
  const cellSize = HUNTERS_LODGE_SPRITE_WIDTH + 16;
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
