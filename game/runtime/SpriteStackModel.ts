import { UnitType } from '../../types';

/**
 * Pure, deterministic sprite-stacking model for pseudo-3D rendering in CivStrategy's
 * 2:1 isometric projection.
 *
 * Architected to serve both:
 * - `dynamic` moving entities (supply carts, battering rams, war chariots, future siege engines)
 * - `static` architectural segments (upcoming wall segments, corners, gates, towers)
 *
 * Coordinate convention inside each slice canvas:
 * - Local `+X` is forward (front of vehicle / outward wall normal).
 * - Local `+Y` is right side.
 * - Origin `(sliceWidth / 2, sliceHeight / 2)` is the pivot.
 * - Slices are ordered bottom-to-top (`index 0` = ground contact / wheels, `index N-1` = roof / crest).
 */

export type SpriteStackMode = 'dynamic' | 'static';

export type SpriteStackPrimitive =
  | {
      kind: 'rect';
      x: number;
      y: number;
      w: number;
      h: number;
      fill: string;
      stroke?: string;
      lineWidth?: number;
      factionAccent?: boolean;
    }
  | {
      kind: 'ellipse';
      cx: number;
      cy: number;
      rx: number;
      ry: number;
      fill: string;
      stroke?: string;
      lineWidth?: number;
      factionAccent?: boolean;
    }
  | {
      kind: 'circle';
      cx: number;
      cy: number;
      r: number;
      fill: string;
      stroke?: string;
      lineWidth?: number;
      factionAccent?: boolean;
    }
  | {
      kind: 'polygon';
      points: ReadonlyArray<readonly [number, number]>;
      fill: string;
      stroke?: string;
      lineWidth?: number;
      factionAccent?: boolean;
    }
  | {
      kind: 'line';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      stroke: string;
      lineWidth: number;
      factionAccent?: boolean;
    };

export interface SpriteStackSlice {
  /** Primitives drawn in local slice coordinates where (0, 0) is the center pivot. */
  primitives: readonly SpriteStackPrimitive[];
  /** Number of consecutive vertical layers using this slice definition (default 1). */
  repeat?: number;
}

export interface SpriteStackShadowSpec {
  rx: number;
  ry: number;
  offsetY?: number;
  alpha?: number;
}

export interface SpriteStackSpec {
  id: string;
  mode: SpriteStackMode;
  sliceWidth: number;
  sliceHeight: number;
  /** Vertical screen pixels lifted per stacked slice layer. */
  layerStepY: number;
  /** Vertical foreshortening factor applied to rotated slices (0.5 for 2:1 isometric). */
  isoForeshortenY: number;
  /** Uniform screen-space scale multiplier applied to slice width/height. */
  baseScale: number;
  /** Default isometric screen-space angle in radians (useful for static walls/gates). */
  defaultIsoAngle?: number;
  /** Ambient-occlusion shade multiplier on the lowest slice (default 0.80). */
  minShade?: number;
  /** Ambient-occlusion shade multiplier on the highest slice (default 1.00). */
  maxShade?: number;
  /** Optional ground contact shadow ellipse beneath slice 0. */
  shadow?: SpriteStackShadowSpec;
  /** Ordered bottom-to-top slice layers. */
  slices: readonly SpriteStackSlice[];
}

export interface ExpandedSliceLayer {
  layerIndex: number;
  sourceSliceIndex: number;
  slice: SpriteStackSlice;
  offsetY: number;
  scaleX: number;
  scaleY: number;
  tint: number;
}

export const DEFAULT_ISO_FORESHORTEN_Y = 0.5;
export const DEFAULT_MIN_SHADE = 0.8;
export const DEFAULT_MAX_SHADE = 1.0;
export const MAX_SLICE_REPEAT = 64;

const TWO_PI = Math.PI * 2;

/**
 * Wrap any radian angle into `[-Math.PI, Math.PI]` in O(1) time.
 */
export function normalizeAngle(rad: number): number {
  if (!Number.isFinite(rad)) return 0;
  const wrapped = ((((rad + Math.PI) % TWO_PI) + TWO_PI) % TWO_PI) - Math.PI;
  if (wrapped === -Math.PI && rad > 0) return Math.PI;
  return wrapped === 0 ? 0 : wrapped;
}

/**
 * Project a Cartesian world-space direction vector `(dx, dy)` into CivStrategy's
 * 2:1 isometric screen-space angle (`isoX = x - y`, `isoY = (x + y) * 0.5`).
 *
 * Returns `null` when the vector is degenerate (length <= epsilon).
 */
export function worldVectorToIsoAngle(dx: number, dy: number, epsilon = 1e-4): number | null {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  const safeEpsilon = Number.isFinite(epsilon) && epsilon >= 0 ? epsilon : 1e-4;
  if (Math.hypot(dx, dy) <= safeEpsilon) return null;
  const isoDx = dx - dy;
  const isoDy = (dx + dy) * 0.5;
  return Math.atan2(isoDy, isoDx);
}

/**
 * Project a Cartesian world-space angle (radians, e.g. `SquadSystem.formationAngle`)
 * into CivStrategy's 2:1 isometric screen-space angle.
 */
export function worldAngleToIsoAngle(worldAngleRad: number): number {
  if (!Number.isFinite(worldAngleRad)) return 0;
  const dx = Math.cos(worldAngleRad);
  const dy = Math.sin(worldAngleRad);
  return worldVectorToIsoAngle(dx, dy) ?? 0;
}

/**
 * Convert a screen-space 2:1 isometric heading (`isoAngleRad`) into the un-foreshortened
 * horizontal plane rotation needed before vertical isometric foreshortening (`S(1, foreshorten)`).
 *
 * Ensures that `S(1, foreshorten) * R(planeAngle) * (1, 0)` points along `isoAngleRad`
 * without squishing vehicle width into a thin sliver when traveling diagonally/vertically.
 */
export function isoAngleToSlicePlaneAngle(
  isoAngleRad: number,
  isoForeshortenY = DEFAULT_ISO_FORESHORTEN_Y,
): number {
  if (!Number.isFinite(isoAngleRad)) return 0;
  const foreshorten =
    Number.isFinite(isoForeshortenY) && isoForeshortenY > 0.05
      ? isoForeshortenY
      : DEFAULT_ISO_FORESHORTEN_Y;
  return normalizeAngle(
    Math.atan2(Math.sin(isoAngleRad) / foreshorten, Math.cos(isoAngleRad)),
  );
}

/**
 * Shortest-arc angular step from `current` toward `target`, clamped by `maxStep` radians.
 */
export function stepIsoAngle(current: number, target: number, maxStep: number): number {
  const curr = normalizeAngle(current);
  const tgt = normalizeAngle(target);
  if (!Number.isFinite(maxStep) || maxStep <= 0) return curr;
  const diff = normalizeAngle(tgt - curr);
  if (Math.abs(diff) <= maxStep) return tgt;
  return normalizeAngle(curr + Math.sign(diff) * maxStep);
}

/**
 * Compute a subtle vertical ambient-occlusion greyscale tint (`0xRRGGBB`)
 * so lower layers read slightly darker and upper layers catch more light.
 */
export function computeSliceShadeTint(
  layerIndex: number,
  totalLayers: number,
  minShade = DEFAULT_MIN_SHADE,
  maxShade = DEFAULT_MAX_SHADE,
): number {
  const rawMin = Number.isFinite(minShade) ? minShade : DEFAULT_MIN_SHADE;
  const rawMax = Number.isFinite(maxShade) ? maxShade : DEFAULT_MAX_SHADE;
  const safeMin = Math.max(0.2, Math.min(1, rawMin));
  const safeMax = Math.max(safeMin, Math.min(1, rawMax));
  const safeTotal = Number.isFinite(totalLayers) ? Math.floor(totalLayers) : 1;
  const safeIndex = Number.isFinite(layerIndex) ? layerIndex : 0;
  const t = safeTotal <= 1 ? 1 : Math.max(0, Math.min(1, safeIndex / (safeTotal - 1)));
  const brightness = safeMin + (safeMax - safeMin) * t;
  const channel = Math.max(0, Math.min(255, Math.round(brightness * 255)));
  return (channel << 16) | (channel << 8) | channel;
}

/**
 * Expand a `SpriteStackSpec` (honoring `slice.repeat`) into concrete per-layer
 * screen offsets, foreshortened scales, and depth-shading tints.
 */
export function computeSliceLayouts(spec: SpriteStackSpec): ExpandedSliceLayer[] {
  const expanded: Array<{ sourceSliceIndex: number; slice: SpriteStackSlice }> = [];
  for (let s = 0; s < spec.slices.length; s++) {
    const slice = spec.slices[s];
    const rawRepeat = slice.repeat ?? 1;
    const repeat = Number.isFinite(rawRepeat)
      ? Math.min(MAX_SLICE_REPEAT, Math.max(1, Math.floor(rawRepeat)))
      : 1;
    for (let r = 0; r < repeat; r++) {
      expanded.push({ sourceSliceIndex: s, slice });
    }
  }

  const total = expanded.length;
  const minShade = spec.minShade ?? DEFAULT_MIN_SHADE;
  const maxShade = spec.maxShade ?? DEFAULT_MAX_SHADE;
  const foreshorten =
    Number.isFinite(spec.isoForeshortenY) && spec.isoForeshortenY > 0
      ? spec.isoForeshortenY
      : DEFAULT_ISO_FORESHORTEN_Y;
  const layerStepY = Number.isFinite(spec.layerStepY) ? spec.layerStepY : 0;
  const baseScale = Number.isFinite(spec.baseScale) && spec.baseScale > 0 ? spec.baseScale : 1;

  return expanded.map((entry, layerIndex) => ({
    layerIndex,
    sourceSliceIndex: entry.sourceSliceIndex,
    slice: entry.slice,
    offsetY: -layerIndex * layerStepY,
    scaleX: baseScale,
    scaleY: baseScale * foreshorten,
    tint: computeSliceShadeTint(layerIndex, total, minShade, maxShade),
  }));
}

/**
 * Convert a numeric RGB color (`0x3b82f6`) to a CSS `#rrggbb` hex string.
 */
export function colorNumberToCssHex(color: number): string {
  if (!Number.isFinite(color)) return '#000000';
  const clamped = Math.max(0, Math.min(0xffffff, Math.floor(color)));
  return `#${clamped.toString(16).padStart(6, '0')}`;
}

// ─── Vehicle Stack Specifications ─────────────────────────────────────────────

export type SupplyCartCargoType = 'food' | 'wood' | 'goods' | 'military';

function createSupplyCartBaseSlices(wheelRim: string, bedFill: string): SpriteStackSlice[] {
  return [
    // Layers 0-1: 4 sturdy spoked wheels + wide axles + front draft shafts (+X)
    {
      primitives: [
        // Front & rear axles
        { kind: 'rect', x: -9, y: -11.5, w: 3.5, h: 23, fill: '#3d2817' },
        { kind: 'rect', x: 5.5, y: -11.5, w: 3.5, h: 23, fill: '#3d2817' },
        // 4 wider wooden wheels (left/right, front/rear)
        { kind: 'rect', x: -11.5, y: -13.5, w: 7.5, h: 4, fill: '#4a2e16', stroke: wheelRim, lineWidth: 1.1 },
        { kind: 'rect', x: -11.5, y: 9.5, w: 7.5, h: 4, fill: '#4a2e16', stroke: wheelRim, lineWidth: 1.1 },
        { kind: 'rect', x: 4, y: -13.5, w: 7.5, h: 4, fill: '#4a2e16', stroke: wheelRim, lineWidth: 1.1 },
        { kind: 'rect', x: 4, y: 9.5, w: 7.5, h: 4, fill: '#4a2e16', stroke: wheelRim, lineWidth: 1.1 },
        // Front draft shafts extending forward (+X)
        { kind: 'rect', x: 11, y: -6, w: 9, h: 2.4, fill: '#6d4423' },
        { kind: 'rect', x: 11, y: 3.6, w: 9, h: 2.4, fill: '#6d4423' },
        { kind: 'rect', x: 18, y: -6, w: 2.2, h: 12, fill: '#57351a' },
      ],
      repeat: 2,
    },
    // Layer 2: Broad, solid timber wagon bed
    {
      primitives: [
        { kind: 'rect', x: -13, y: -10, w: 25, h: 20, fill: bedFill, stroke: '#3d2511', lineWidth: 1.1 },
        { kind: 'line', x1: -12, y1: -4, x2: 11, y2: -4, stroke: '#5a381d', lineWidth: 1.1 },
        { kind: 'line', x1: -12, y1: 0, x2: 11, y2: 0, stroke: '#5a381d', lineWidth: 1 },
        { kind: 'line', x1: -12, y1: 4, x2: 11, y2: 4, stroke: '#5a381d', lineWidth: 1.1 },
      ],
    },
    // Layers 3-4: Chunky raised wagon side-rails & corner stakes
    {
      primitives: [
        { kind: 'rect', x: -13, y: -10, w: 25, h: 3, fill: '#8f5d32', stroke: '#422813', lineWidth: 0.9 },
        { kind: 'rect', x: -13, y: 7, w: 25, h: 3, fill: '#8f5d32', stroke: '#422813', lineWidth: 0.9 },
        { kind: 'rect', x: -13, y: -10, w: 3, h: 20, fill: '#7d4f28' },
        { kind: 'rect', x: 9, y: -10, w: 3, h: 20, fill: '#7d4f28' },
      ],
      repeat: 2,
    },
  ];
}

export const CART_FOOD_STACK_SPEC: SpriteStackSpec = {
  id: 'stack_cart_food',
  mode: 'dynamic',
  sliceWidth: 48,
  sliceHeight: 34,
  layerStepY: 1.75,
  isoForeshortenY: DEFAULT_ISO_FORESHORTEN_Y,
  baseScale: 0.88,
  minShade: 0.78,
  maxShade: 1.0,
  shadow: { rx: 16, ry: 9, offsetY: 2.5, alpha: 0.36 },
  slices: [
    ...createSupplyCartBaseSlices('#6e4824', '#7a4f2a'),
    // Lower plump grain sacks filling the wide wagon bed
    {
      primitives: [
        { kind: 'ellipse', cx: -5.5, cy: -4, rx: 6.5, ry: 4.8, fill: '#d9a441', stroke: '#8c6118', lineWidth: 1.1 },
        { kind: 'ellipse', cx: 3.5, cy: -3.5, rx: 6, ry: 4.6, fill: '#e5b84b', stroke: '#8c6118', lineWidth: 1.1 },
        { kind: 'ellipse', cx: -4.5, cy: 4, rx: 6.5, ry: 4.8, fill: '#cfa03c', stroke: '#8c6118', lineWidth: 1.1 },
        { kind: 'ellipse', cx: 4.5, cy: 3.8, rx: 6, ry: 4.6, fill: '#e8c15a', stroke: '#8c6118', lineWidth: 1.1 },
      ],
      repeat: 2,
    },
    // Top mounded golden grain sacks & tied sheaf crest
    {
      primitives: [
        { kind: 'ellipse', cx: -0.5, cy: 0, rx: 8.2, ry: 5.8, fill: '#f4d36c', stroke: '#9c7120', lineWidth: 1.1 },
        { kind: 'line', x1: -0.5, y1: -5.6, x2: -0.5, y2: 5.6, stroke: '#9c7120', lineWidth: 1.3 },
      ],
    },
  ],
};

export const CART_WOOD_STACK_SPEC: SpriteStackSpec = {
  id: 'stack_cart_wood',
  mode: 'dynamic',
  sliceWidth: 48,
  sliceHeight: 34,
  layerStepY: 1.75,
  isoForeshortenY: DEFAULT_ISO_FORESHORTEN_Y,
  baseScale: 0.88,
  minShade: 0.78,
  maxShade: 1.0,
  shadow: { rx: 16, ry: 9, offsetY: 2.5, alpha: 0.36 },
  slices: [
    ...createSupplyCartBaseSlices('#5c3b1e', '#6f4725'),
    // Bottom row of thick timber logs running lengthwise (+X)
    {
      primitives: [
        { kind: 'rect', x: -14, y: -7.6, w: 27, h: 4.6, fill: '#7c4e29', stroke: '#3e2410', lineWidth: 1 },
        { kind: 'rect', x: -14, y: -2.3, w: 27, h: 4.6, fill: '#8c5a30', stroke: '#3e2410', lineWidth: 1 },
        { kind: 'rect', x: -14, y: 3.0, w: 27, h: 4.6, fill: '#744825', stroke: '#3e2410', lineWidth: 1 },
        // Pale sawn log ends at front
        { kind: 'rect', x: 11, y: -7, w: 1.8, h: 3.4, fill: '#d8b484' },
        { kind: 'rect', x: 11, y: -1.7, w: 1.8, h: 3.4, fill: '#e0be90' },
        { kind: 'rect', x: 11, y: 3.6, w: 1.8, h: 3.4, fill: '#d2ad7b' },
      ],
      repeat: 2,
    },
    // Upper pyramid of 2 logs
    {
      primitives: [
        { kind: 'rect', x: -13, y: -5.2, w: 25, h: 4.6, fill: '#9a6538', stroke: '#452812', lineWidth: 1 },
        { kind: 'rect', x: -13, y: 0.6, w: 25, h: 4.6, fill: '#8f5c31', stroke: '#452812', lineWidth: 1 },
        { kind: 'rect', x: 10, y: -4.6, w: 1.8, h: 3.4, fill: '#e6c598' },
        { kind: 'rect', x: 10, y: 1.2, w: 1.8, h: 3.4, fill: '#dec092' },
      ],
    },
    // Top ridge log
    {
      primitives: [
        { kind: 'rect', x: -12, y: -2.3, w: 23, h: 4.6, fill: '#a97242', stroke: '#4a2b14', lineWidth: 1 },
        { kind: 'rect', x: 9, y: -1.7, w: 1.8, h: 3.4, fill: '#eed0a6' },
      ],
    },
  ],
};

export const CART_GOODS_STACK_SPEC: SpriteStackSpec = {
  id: 'stack_cart_goods',
  mode: 'dynamic',
  sliceWidth: 48,
  sliceHeight: 34,
  layerStepY: 1.75,
  isoForeshortenY: DEFAULT_ISO_FORESHORTEN_Y,
  baseScale: 0.88,
  minShade: 0.78,
  maxShade: 1.0,
  shadow: { rx: 16, ry: 9, offsetY: 2.5, alpha: 0.36 },
  slices: [
    ...createSupplyCartBaseSlices('#6e4824', '#7a4f2a'),
    // Lower merchant crates + barrels
    {
      primitives: [
        { kind: 'rect', x: -11, y: -7.5, w: 10, h: 15, fill: '#3b82f6', stroke: '#1e3a8a', lineWidth: 1.1 },
        { kind: 'rect', x: 0, y: -7.5, w: 10, h: 15, fill: '#60a5fa', stroke: '#1e3a8a', lineWidth: 1.1 },
      ],
      repeat: 2,
    },
    // Arched cloth canopy base
    {
      primitives: [
        { kind: 'rect', x: -12, y: -8, w: 23, h: 16, fill: '#e2e8f0', stroke: '#64748b', lineWidth: 1.1 },
        { kind: 'line', x1: -5.5, y1: -8, x2: -5.5, y2: 8, stroke: '#3b82f6', lineWidth: 2.4 },
        { kind: 'line', x1: 3.5, y1: -8, x2: 3.5, y2: 8, stroke: '#3b82f6', lineWidth: 2.4 },
      ],
    },
    // Canopy crown
    {
      primitives: [
        { kind: 'rect', x: -11, y: -5.2, w: 21, h: 10.4, fill: '#f8fafc', stroke: '#94a3b8', lineWidth: 1 },
        { kind: 'line', x1: -5.5, y1: -5.2, x2: -5.5, y2: 5.2, stroke: '#2563eb', lineWidth: 2.4 },
        { kind: 'line', x1: 3.5, y1: -5.2, x2: 3.5, y2: 5.2, stroke: '#2563eb', lineWidth: 2.4 },
      ],
    },
  ],
};

export const CART_MILITARY_STACK_SPEC: SpriteStackSpec = {
  id: 'stack_cart_military',
  mode: 'dynamic',
  sliceWidth: 48,
  sliceHeight: 34,
  layerStepY: 1.75,
  isoForeshortenY: DEFAULT_ISO_FORESHORTEN_Y,
  baseScale: 0.88,
  minShade: 0.78,
  maxShade: 1.0,
  shadow: { rx: 16, ry: 9, offsetY: 2.5, alpha: 0.38 },
  slices: [
    ...createSupplyCartBaseSlices('#94a3b8', '#5c3c24'),
    // Iron-banded supply chests & spear shafts
    {
      primitives: [
        { kind: 'rect', x: -11, y: -7.5, w: 11, h: 15, fill: '#7f1d1d', stroke: '#cbd5e1', lineWidth: 1.2 },
        { kind: 'rect', x: 1, y: -7.5, w: 9, h: 15, fill: '#475569', stroke: '#cbd5e1', lineWidth: 1.1 },
      ],
      repeat: 2,
    },
    // Top war-chest & strapped shields/spears
    {
      primitives: [
        { kind: 'rect', x: -9, y: -5.8, w: 17, h: 11.6, fill: '#b91c1c', stroke: '#e2e8f0', lineWidth: 1.1 },
        { kind: 'line', x1: -13, y1: 0, x2: 13, y2: 0, stroke: '#e2e8f0', lineWidth: 1.6 },
      ],
    },
  ],
};

/**
 * Battering Ram (`UnitType.RAM`):
 * Heavy 4-wheel siege chassis, protruding iron-headed ramming beam (+X),
 * timber A-frame armor, and pitched protective roof tapering to a ridge beam.
 */
export const BATTERING_RAM_STACK_SPEC: SpriteStackSpec = {
  id: 'stack_vehicle_ram',
  mode: 'dynamic',
  sliceWidth: 64,
  sliceHeight: 40,
  layerStepY: 1.65,
  isoForeshortenY: DEFAULT_ISO_FORESHORTEN_Y,
  baseScale: 0.92,
  minShade: 0.74,
  maxShade: 1.0,
  shadow: { rx: 24, ry: 12.5, offsetY: 4, alpha: 0.42 },
  slices: [
    // Layers 0-1: 4 heavy iron-rimmed siege wheels & thick axles
    {
      primitives: [
        { kind: 'rect', x: -13, y: -13, w: 5, h: 26, fill: '#332010' },
        { kind: 'rect', x: 7, y: -13, w: 5, h: 26, fill: '#332010' },
        { kind: 'rect', x: -16, y: -16, w: 10, h: 4, fill: '#4a2e16', stroke: '#94a3b8', lineWidth: 1.2 },
        { kind: 'rect', x: -16, y: 12, w: 10, h: 4, fill: '#4a2e16', stroke: '#94a3b8', lineWidth: 1.2 },
        { kind: 'rect', x: 4, y: -16, w: 10, h: 4, fill: '#4a2e16', stroke: '#94a3b8', lineWidth: 1.2 },
        { kind: 'rect', x: 4, y: 12, w: 10, h: 4, fill: '#4a2e16', stroke: '#94a3b8', lineWidth: 1.2 },
      ],
      repeat: 2,
    },
    // Layers 2-3: Heavy timber siege frame + suspended iron-headed battering beam projecting forward (+X)
    {
      primitives: [
        // Outer oak frame
        { kind: 'rect', x: -18, y: -13, w: 34, h: 26, fill: '#5d3a1e', stroke: '#2c190a', lineWidth: 1.2 },
        // Massive central ramming log projecting forward
        { kind: 'rect', x: -15, y: -3.5, w: 38, h: 7, fill: '#7c4f28', stroke: '#361f0d', lineWidth: 1 },
        // Iron bands along the log
        { kind: 'rect', x: 14, y: -3.8, w: 2.5, h: 7.6, fill: '#94a3b8' },
        // Forged iron ram head at +X tip
        {
          kind: 'polygon',
          points: [
            [20, -5],
            [28, -3],
            [30, 0],
            [28, 3],
            [20, 5],
          ],
          fill: '#cbd5e1',
          stroke: '#334155',
          lineWidth: 1.2,
        },
      ],
      repeat: 2,
    },
    // Layers 4-5: Lower pitched timber roof skirts + faction side trim
    {
      primitives: [
        { kind: 'rect', x: -18, y: -11.5, w: 35, h: 23, fill: '#6e4523', stroke: '#331d0c', lineWidth: 1.1 },
        // Iron reinforcement straps
        { kind: 'rect', x: -10, y: -11.5, w: 2.5, h: 23, fill: '#64748b' },
        { kind: 'rect', x: 5, y: -11.5, w: 2.5, h: 23, fill: '#64748b' },
        // Faction shield/trim stripes on flanks
        { kind: 'rect', x: -5, y: -11.5, w: 8, h: 2.2, fill: '#3b82f6', factionAccent: true },
        { kind: 'rect', x: -5, y: 9.3, w: 8, h: 2.2, fill: '#3b82f6', factionAccent: true },
      ],
      repeat: 2,
    },
    // Layers 6-7: Mid pitched roof (narrower)
    {
      primitives: [
        { kind: 'rect', x: -17, y: -8.5, w: 33, h: 17, fill: '#7e502a', stroke: '#3a210e', lineWidth: 1 },
        { kind: 'rect', x: -10, y: -8.5, w: 2.5, h: 17, fill: '#94a3b8' },
        { kind: 'rect', x: 5, y: -8.5, w: 2.5, h: 17, fill: '#94a3b8' },
      ],
      repeat: 2,
    },
    // Layer 8: Upper pitched roof
    {
      primitives: [
        { kind: 'rect', x: -16, y: -5, w: 31, h: 10, fill: '#8f5d33', stroke: '#422610', lineWidth: 1 },
        { kind: 'rect', x: -10, y: -5, w: 2.5, h: 10, fill: '#cbd5e1' },
        { kind: 'rect', x: 5, y: -5, w: 2.5, h: 10, fill: '#cbd5e1' },
      ],
    },
    // Layer 9: Central ridge beam & faction crest
    {
      primitives: [
        { kind: 'rect', x: -16, y: -2, w: 31, h: 4, fill: '#a97242', stroke: '#4a2b14', lineWidth: 0.9 },
        { kind: 'rect', x: -14, y: -1.5, w: 5, h: 3, fill: '#3b82f6', factionAccent: true },
      ],
    },
  ],
};

/**
 * War Chariot (`UnitType.CHARIOT`):
 * Twin spoked bronze wheels, forward chariot pole & yoke (+X),
 * curved armored parapet with faction trim, and charioteer silhouette.
 */
export const WAR_CHARIOT_STACK_SPEC: SpriteStackSpec = {
  id: 'stack_vehicle_chariot',
  mode: 'dynamic',
  sliceWidth: 48,
  sliceHeight: 32,
  layerStepY: 1.5,
  isoForeshortenY: DEFAULT_ISO_FORESHORTEN_Y,
  baseScale: 0.78,
  minShade: 0.78,
  maxShade: 1.0,
  shadow: { rx: 15, ry: 8, offsetY: 3, alpha: 0.36 },
  slices: [
    // Layers 0-1: Twin spoked bronze wheels + axle + forward chariot pole/yoke (+X)
    {
      primitives: [
        // Rear axle
        { kind: 'rect', x: -7, y: -11, w: 3.5, h: 22, fill: '#573619' },
        // Twin wheels (left & right)
        { kind: 'rect', x: -11, y: -14, w: 11, h: 3.2, fill: '#7c4f24', stroke: '#d97706', lineWidth: 1.1 },
        { kind: 'rect', x: -11, y: 10.8, w: 11, h: 3.2, fill: '#7c4f24', stroke: '#d97706', lineWidth: 1.1 },
        // Bronze hubcaps / scythe tips
        { kind: 'rect', x: -6.5, y: -15.5, w: 2.5, h: 2, fill: '#fbbf24' },
        { kind: 'rect', x: -6.5, y: 13.5, w: 2.5, h: 2, fill: '#fbbf24' },
        // Forward pole & crossbar yoke (+X)
        { kind: 'rect', x: 0, y: -1.4, w: 19, h: 2.8, fill: '#855327' },
        { kind: 'rect', x: 15, y: -8, w: 3, h: 16, fill: '#b45309', stroke: '#fbbf24', lineWidth: 0.8 },
      ],
      repeat: 2,
    },
    // Layer 2: Chariot floorboard
    {
      primitives: [
        {
          kind: 'polygon',
          points: [
            [-11, -8],
            [4, -8],
            [9, -4],
            [9, 4],
            [4, 8],
            [-11, 8],
          ],
          fill: '#6e4522',
          stroke: '#3b2310',
          lineWidth: 1,
        },
      ],
    },
    // Layers 3-4: Curved bronze-armored cab parapet (open at rear -X) + faction trim
    {
      primitives: [
        {
          kind: 'polygon',
          points: [
            [-9, -8.5],
            [4, -8.5],
            [9.5, -4],
            [9.5, 4],
            [4, 8.5],
            [-9, 8.5],
            [-9, 5.5],
            [2, 5.5],
            [5.5, 2.5],
            [5.5, -2.5],
            [2, -5.5],
            [-9, -5.5],
          ],
          fill: '#b45309',
          stroke: '#fbbf24',
          lineWidth: 1.1,
        },
        // Faction shield panel on front prow
        { kind: 'rect', x: 5.5, y: -4, w: 3.5, h: 8, fill: '#3b82f6', factionAccent: true },
      ],
      repeat: 2,
    },
    // Layer 5: Upper parapet rim + charioteer torso
    {
      primitives: [
        { kind: 'rect', x: 4, y: -5, w: 4, h: 10, fill: '#f59e0b', stroke: '#78350f', lineWidth: 0.8 },
        { kind: 'ellipse', cx: -2, cy: 0, rx: 4, ry: 5, fill: '#3b82f6', stroke: '#1e293b', lineWidth: 0.9, factionAccent: true },
      ],
    },
    // Layer 6: Charioteer bronze helm & crest
    {
      primitives: [
        { kind: 'circle', cx: -2, cy: 0, r: 3.2, fill: '#fbbf24', stroke: '#78350f', lineWidth: 0.9 },
        { kind: 'rect', x: -5, y: -1, w: 6, h: 2, fill: '#dc2626', factionAccent: true },
      ],
    },
  ],
};

export const SUPPLY_CART_STACK_SPECS: Record<SupplyCartCargoType, SpriteStackSpec> = {
  food: CART_FOOD_STACK_SPEC,
  wood: CART_WOOD_STACK_SPEC,
  goods: CART_GOODS_STACK_SPEC,
  military: CART_MILITARY_STACK_SPEC,
};

export function getCartStackSpec(cargo: SupplyCartCargoType): SpriteStackSpec {
  return SUPPLY_CART_STACK_SPECS[cargo] ?? CART_FOOD_STACK_SPEC;
}

export function getVehicleStackSpecForUnit(unitType: UnitType): SpriteStackSpec | null {
  switch (unitType) {
    case UnitType.RAM:
      return BATTERING_RAM_STACK_SPEC;
    case UnitType.CHARIOT:
      return WAR_CHARIOT_STACK_SPEC;
    default:
      return null;
  }
}
