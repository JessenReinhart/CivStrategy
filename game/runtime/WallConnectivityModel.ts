import {
  DEFAULT_ISO_FORESHORTEN_Y,
  SpriteStackPrimitive,
  SpriteStackSlice,
  SpriteStackSpec,
  worldVectorToIsoAngle,
} from './SpriteStackModel';

/**
 * Pure, deterministic neighbor-connectivity and pseudo-3D fortification model
 * for `BuildingType.WALL` segments.
 *
 * Cardinal bitmask in cartesian world space:
 * - NORTH (`-Y`, iso NE): 1
 * - EAST  (`+X`, iso SE): 2
 * - SOUTH (`+Y`, iso SW): 4
 * - WEST  (`-X`, iso NW): 8
 *
 * Because `SpriteStackRenderer` rotates slices in the un-foreshortened horizontal
 * plane before applying `scaleY = 0.5`, the 4 world cardinal axes map to exact
 * 90-degree clockwise steps (`N = -45 deg`, `E = +45 deg`, `S = +135 deg`,
 * `W = -135 deg`). All 16 neighbor masks therefore collapse cleanly into 6
 * canonical static `SpriteStackSpec` meshes.
 */

export const WALL_BIT_NORTH = 1;
export const WALL_BIT_EAST = 2;
export const WALL_BIT_SOUTH = 4;
export const WALL_BIT_WEST = 8;

export type WallShape = 'pillar' | 'end' | 'straight' | 'corner' | 'tee' | 'cross';

export interface WallPlacementNode {
  x: number;
  y: number;
  width: number;
  height: number;
  owner: number;
}

export interface WallTopology {
  mask: number;
  shape: WallShape;
  isoAngle: number;
}

/**
 * Distance between adjacent 16x16 wall centers in the un-foreshortened slice
 * plane is `16 * sqrt(2) ~= 22.63 px` (half-distance `11.31 px`). Arms extend
 * to `12.5 px` so neighboring masonry welds cleanly without subpixel cracks.
 */
export const WALL_ARM_REACH_PX = 12.5;
export const WALL_SLICE_SIZE = 32;
export const WALL_LAYER_STEP_Y = 2.0;

const ISO_ANGLE_NORTH = worldVectorToIsoAngle(0, -1) ?? 0;
const ISO_ANGLE_EAST = worldVectorToIsoAngle(1, 0) ?? 0;
const ISO_ANGLE_SOUTH = worldVectorToIsoAngle(0, 1) ?? 0;
const ISO_ANGLE_WEST = worldVectorToIsoAngle(-1, 0) ?? 0;

/**
 * Compute the 4-neighbor cardinal bitmask for `target` against all active wall
 * nodes. Only same-owner walls within flush cardinal adjacency connect;
 * diagonal neighbors do not trigger false connections.
 */
function isValidWallNode(node: WallPlacementNode | null | undefined): node is WallPlacementNode {
  return (
    node != null &&
    Number.isFinite(node.x) &&
    Number.isFinite(node.y) &&
    Number.isFinite(node.width) &&
    Number.isFinite(node.height) &&
    node.width > 0 &&
    node.height > 0 &&
    Number.isFinite(node.owner)
  );
}

export function computeWallNeighborMask(
  target: WallPlacementNode,
  neighbors: readonly WallPlacementNode[],
): number {
  if (!isValidWallNode(target)) return 0;

  let mask = 0;
  const maxStepX = target.width * 1.45;
  const maxStepY = target.height * 1.45;
  const alignTolX = target.width * 0.45;
  const alignTolY = target.height * 0.45;
  const minSep = 1;

  for (let i = 0; i < neighbors.length; i++) {
    const other = neighbors[i];
    if (!other || other.owner !== target.owner) continue;
    if (!Number.isFinite(other.x) || !Number.isFinite(other.y)) continue;

    const dx = other.x - target.x;
    const dy = other.y - target.y;
    const absDx = Math.abs(dx);
    const absDy = Math.abs(dy);

    if (absDx < minSep && absDy < minSep) continue;

    if (absDy <= alignTolY && absDx >= minSep && absDx <= maxStepX) {
      if (dx > 0) {
        mask |= WALL_BIT_EAST;
      } else {
        mask |= WALL_BIT_WEST;
      }
    } else if (absDx <= alignTolX && absDy >= minSep && absDy <= maxStepY) {
      if (dy > 0) {
        mask |= WALL_BIT_SOUTH;
      } else {
        mask |= WALL_BIT_NORTH;
      }
    }
  }

  return mask;
}

/**
 * Check whether two same-owner wall nodes are immediate cardinal neighbors.
 * Used on spawn/destroy/demolish to refresh only the up-to-4 affected adjacent
 * walls without touching distant fortifications.
 */
export function isCardinalWallNeighbor(
  a: WallPlacementNode,
  b: WallPlacementNode,
): boolean {
  if (!isValidWallNode(a) || !b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return false;
  if (a.owner !== b.owner) return false;
  const dx = Math.abs(a.x - b.x);
  const dy = Math.abs(a.y - b.y);
  if (dx < 1 && dy < 1) return false;
  const horizontal = dy <= a.height * 0.45 && dx <= a.width * 1.45;
  const vertical = dx <= a.width * 0.45 && dy <= a.height * 1.45;
  return horizontal || vertical;
}

/**
 * Deterministically resolve any 4-bit cardinal neighbor mask (`0..15`) into a
 * canonical `WallShape` and isometric orientation angle.
 *
 * Canonical local slice-space arm directions before rotation:
 * - `end`:      +X
 * - `straight`: +X, -X
 * - `corner`:   +X, +Y  (+Y is 90 deg clockwise from +X: N->E->S->W)
 * - `tee`:      +X, +Y, -X (open on -Y)
 * - `cross`:    +X, +Y, -X, -Y
 * - `pillar`:   symmetric bastion pier
 */
export function resolveWallTopology(rawMask: number): WallTopology {
  const mask = Number.isFinite(rawMask) ? Math.trunc(rawMask) & 0x0f : 0;
  switch (mask) {
    case 0:
      return { mask, shape: 'pillar', isoAngle: ISO_ANGLE_EAST };
    // Single-neighbor ends
    case WALL_BIT_NORTH:
      return { mask, shape: 'end', isoAngle: ISO_ANGLE_NORTH };
    case WALL_BIT_EAST:
      return { mask, shape: 'end', isoAngle: ISO_ANGLE_EAST };
    case WALL_BIT_SOUTH:
      return { mask, shape: 'end', isoAngle: ISO_ANGLE_SOUTH };
    case WALL_BIT_WEST:
      return { mask, shape: 'end', isoAngle: ISO_ANGLE_WEST };
    // Straight curtain walls
    case WALL_BIT_NORTH | WALL_BIT_SOUTH:
      return { mask, shape: 'straight', isoAngle: ISO_ANGLE_SOUTH };
    case WALL_BIT_EAST | WALL_BIT_WEST:
      return { mask, shape: 'straight', isoAngle: ISO_ANGLE_EAST };
    // Reinforced L-corners (+X and +Y clockwise)
    case WALL_BIT_NORTH | WALL_BIT_EAST:
      return { mask, shape: 'corner', isoAngle: ISO_ANGLE_NORTH };
    case WALL_BIT_EAST | WALL_BIT_SOUTH:
      return { mask, shape: 'corner', isoAngle: ISO_ANGLE_EAST };
    case WALL_BIT_SOUTH | WALL_BIT_WEST:
      return { mask, shape: 'corner', isoAngle: ISO_ANGLE_SOUTH };
    case WALL_BIT_WEST | WALL_BIT_NORTH:
      return { mask, shape: 'corner', isoAngle: ISO_ANGLE_WEST };
    // 3-way T-junctions (+X, +Y, -X; missing -Y)
    case WALL_BIT_NORTH | WALL_BIT_EAST | WALL_BIT_SOUTH:
      return { mask, shape: 'tee', isoAngle: ISO_ANGLE_NORTH };
    case WALL_BIT_EAST | WALL_BIT_SOUTH | WALL_BIT_WEST:
      return { mask, shape: 'tee', isoAngle: ISO_ANGLE_EAST };
    case WALL_BIT_SOUTH | WALL_BIT_WEST | WALL_BIT_NORTH:
      return { mask, shape: 'tee', isoAngle: ISO_ANGLE_SOUTH };
    case WALL_BIT_WEST | WALL_BIT_NORTH | WALL_BIT_EAST:
      return { mask, shape: 'tee', isoAngle: ISO_ANGLE_WEST };
    // 4-way fortified crossroads
    case WALL_BIT_NORTH | WALL_BIT_EAST | WALL_BIT_SOUTH | WALL_BIT_WEST:
    default:
      return { mask: 15, shape: 'cross', isoAngle: ISO_ANGLE_EAST };
  }
}

type ArmDirection = '+x' | '-x' | '+y' | '-y';

interface WallSliceBuilderOptions {
  arms: readonly ArmDirection[];
  hasBastionPier: boolean;
}

function pushArmRect(
  out: SpriteStackPrimitive[],
  dir: ArmDirection,
  reach: number,
  halfThick: number,
  fill: string,
  stroke?: string,
): void {
  const lineWidth = stroke ? 0.9 : undefined;
  switch (dir) {
    case '+x':
      out.push({ kind: 'rect', x: 0, y: -halfThick, w: reach, h: halfThick * 2, fill, stroke, lineWidth });
      break;
    case '-x':
      out.push({ kind: 'rect', x: -reach, y: -halfThick, w: reach, h: halfThick * 2, fill, stroke, lineWidth });
      break;
    case '+y':
      out.push({ kind: 'rect', x: -halfThick, y: 0, w: halfThick * 2, h: reach, fill, stroke, lineWidth });
      break;
    case '-y':
      out.push({ kind: 'rect', x: -halfThick, y: -reach, w: halfThick * 2, h: reach, fill, stroke, lineWidth });
      break;
  }
}

function pushArmMerlons(
  out: SpriteStackPrimitive[],
  dir: ArmDirection,
  fill: string,
  stroke: string,
): void {
  // Place stone merlons along both parapet faces of each wall arm, leaving an
  // inner walkway channel and crisp embrasure gaps.
  const positions = [5.0, 9.6];
  const mLen = 2.8;
  const mThick = 2.1;
  const faceOffset = 2.6;

  for (let i = 0; i < positions.length; i++) {
    const p = positions[i];
    switch (dir) {
      case '+x':
        out.push({ kind: 'rect', x: p - mLen / 2, y: -faceOffset - mThick, w: mLen, h: mThick, fill, stroke, lineWidth: 0.7 });
        out.push({ kind: 'rect', x: p - mLen / 2, y: faceOffset, w: mLen, h: mThick, fill, stroke, lineWidth: 0.7 });
        break;
      case '-x':
        out.push({ kind: 'rect', x: -p - mLen / 2, y: -faceOffset - mThick, w: mLen, h: mThick, fill, stroke, lineWidth: 0.7 });
        out.push({ kind: 'rect', x: -p - mLen / 2, y: faceOffset, w: mLen, h: mThick, fill, stroke, lineWidth: 0.7 });
        break;
      case '+y':
        out.push({ kind: 'rect', x: -faceOffset - mThick, y: p - mLen / 2, w: mThick, h: mLen, fill, stroke, lineWidth: 0.7 });
        out.push({ kind: 'rect', x: faceOffset, y: p - mLen / 2, w: mThick, h: mLen, fill, stroke, lineWidth: 0.7 });
        break;
      case '-y':
        out.push({ kind: 'rect', x: -faceOffset - mThick, y: -p - mLen / 2, w: mThick, h: mLen, fill, stroke, lineWidth: 0.7 });
        out.push({ kind: 'rect', x: faceOffset, y: -p - mLen / 2, w: mThick, h: mLen, fill, stroke, lineWidth: 0.7 });
        break;
    }
  }
}

function buildWallSlices(opts: WallSliceBuilderOptions): SpriteStackSlice[] {
  const { arms, hasBastionPier } = opts;
  const pierHalf = 6.2;

  // Slice 0: Heavy travertine stone plinth / footing
  const plinth: SpriteStackPrimitive[] = [];
  for (let i = 0; i < arms.length; i++) {
    pushArmRect(plinth, arms[i], WALL_ARM_REACH_PX + 0.5, 5.4, '#726b63', '#44403c');
  }
  if (hasBastionPier) {
    plinth.push({
      kind: 'rect',
      x: -(pierHalf + 1.0),
      y: -(pierHalf + 1.0),
      w: (pierHalf + 1.0) * 2,
      h: (pierHalf + 1.0) * 2,
      fill: '#78716c',
      stroke: '#44403c',
      lineWidth: 1.0,
    });
  } else {
    plinth.push({ kind: 'rect', x: -5.4, y: -5.4, w: 10.8, h: 10.8, fill: '#726b63' });
  }

  // Slice 1: Lower coursed Roman ashlar masonry (repeat 2)
  const lowerMasonry: SpriteStackPrimitive[] = [];
  for (let i = 0; i < arms.length; i++) {
    pushArmRect(lowerMasonry, arms[i], WALL_ARM_REACH_PX, 4.6, '#968f84', '#57534e');
  }
  if (hasBastionPier) {
    lowerMasonry.push({
      kind: 'rect',
      x: -pierHalf,
      y: -pierHalf,
      w: pierHalf * 2,
      h: pierHalf * 2,
      fill: '#9f988d',
      stroke: '#57534e',
      lineWidth: 0.9,
    });
  } else {
    lowerMasonry.push({ kind: 'rect', x: -4.6, y: -4.6, w: 9.2, h: 9.2, fill: '#968f84' });
  }

  // Slice 2: Upper sunlit ashlar masonry (repeat 2)
  const upperMasonry: SpriteStackPrimitive[] = [];
  for (let i = 0; i < arms.length; i++) {
    pushArmRect(upperMasonry, arms[i], WALL_ARM_REACH_PX, 4.4, '#b3aca0', '#6b655e');
  }
  if (hasBastionPier) {
    upperMasonry.push({
      kind: 'rect',
      x: -(pierHalf - 0.2),
      y: -(pierHalf - 0.2),
      w: (pierHalf - 0.2) * 2,
      h: (pierHalf - 0.2) * 2,
      fill: '#bab3a7',
      stroke: '#6b655e',
      lineWidth: 0.9,
    });
  } else {
    upperMasonry.push({ kind: 'rect', x: -4.4, y: -4.4, w: 8.8, h: 8.8, fill: '#b3aca0' });
  }

  // Slice 3: Corbelled stone cornice + warm oak parapet walkway
  const parapetDeck: SpriteStackPrimitive[] = [];
  for (let i = 0; i < arms.length; i++) {
    pushArmRect(parapetDeck, arms[i], WALL_ARM_REACH_PX, 4.8, '#c6bfb2', '#78716c');
    pushArmRect(parapetDeck, arms[i], WALL_ARM_REACH_PX, 2.5, '#8c6239');
  }
  if (hasBastionPier) {
    parapetDeck.push({
      kind: 'rect',
      x: -(pierHalf + 0.3),
      y: -(pierHalf + 0.3),
      w: (pierHalf + 0.3) * 2,
      h: (pierHalf + 0.3) * 2,
      fill: '#ccc5b8',
      stroke: '#78716c',
      lineWidth: 0.9,
    });
    parapetDeck.push({
      kind: 'rect',
      x: -(pierHalf - 2.0),
      y: -(pierHalf - 2.0),
      w: (pierHalf - 2.0) * 2,
      h: (pierHalf - 2.0) * 2,
      fill: '#9a6d42',
      stroke: '#6d4c2c',
      lineWidth: 0.7,
    });
    // Subtle faction-colored heraldic inlay on bastion deck
    parapetDeck.push({
      kind: 'rect',
      x: -2.2,
      y: -2.2,
      w: 4.4,
      h: 4.4,
      fill: '#991b1b',
      factionAccent: true,
    });
  } else {
    parapetDeck.push({ kind: 'rect', x: -4.8, y: -4.8, w: 9.6, h: 9.6, fill: '#c6bfb2' });
    parapetDeck.push({ kind: 'rect', x: -2.5, y: -2.5, w: 5.0, h: 5.0, fill: '#8c6239' });
  }

  // Slice 4: Crenellated stone merlons (repeat 2)
  const merlons: SpriteStackPrimitive[] = [];
  for (let i = 0; i < arms.length; i++) {
    pushArmMerlons(merlons, arms[i], '#cdc6ba', '#78716c');
  }
  if (hasBastionPier) {
    const c = pierHalf - 0.2;
    const m = 3.1;
    merlons.push(
      { kind: 'rect', x: -c, y: -c, w: m, h: m, fill: '#d2cbc0', stroke: '#78716c', lineWidth: 0.8 },
      { kind: 'rect', x: c - m, y: -c, w: m, h: m, fill: '#d2cbc0', stroke: '#78716c', lineWidth: 0.8 },
      { kind: 'rect', x: -c, y: c - m, w: m, h: m, fill: '#d2cbc0', stroke: '#78716c', lineWidth: 0.8 },
      { kind: 'rect', x: c - m, y: c - m, w: m, h: m, fill: '#d2cbc0', stroke: '#78716c', lineWidth: 0.8 },
    );
  } else {
    // Central merlon pair on straight curtain walls
    merlons.push(
      { kind: 'rect', x: -1.4, y: -4.7, w: 2.8, h: 2.1, fill: '#cdc6ba', stroke: '#78716c', lineWidth: 0.7 },
      { kind: 'rect', x: -1.4, y: 2.6, w: 2.8, h: 2.1, fill: '#cdc6ba', stroke: '#78716c', lineWidth: 0.7 },
    );
  }

  // Slice 5: Sunlit travertine capstone highlights
  const capstones: SpriteStackPrimitive[] = [];
  for (let i = 0; i < arms.length; i++) {
    pushArmMerlons(capstones, arms[i], '#e4dfd4', '#a8a29e');
  }
  if (hasBastionPier) {
    const c = pierHalf - 0.2;
    const m = 3.1;
    capstones.push(
      { kind: 'rect', x: -c, y: -c, w: m, h: m, fill: '#e7e2d8', stroke: '#a8a29e', lineWidth: 0.7 },
      { kind: 'rect', x: c - m, y: -c, w: m, h: m, fill: '#e7e2d8', stroke: '#a8a29e', lineWidth: 0.7 },
      { kind: 'rect', x: -c, y: c - m, w: m, h: m, fill: '#e7e2d8', stroke: '#a8a29e', lineWidth: 0.7 },
      { kind: 'rect', x: c - m, y: c - m, w: m, h: m, fill: '#e7e2d8', stroke: '#a8a29e', lineWidth: 0.7 },
    );
  } else {
    capstones.push(
      { kind: 'rect', x: -1.4, y: -4.7, w: 2.8, h: 2.1, fill: '#e4dfd4', stroke: '#a8a29e', lineWidth: 0.7 },
      { kind: 'rect', x: -1.4, y: 2.6, w: 2.8, h: 2.1, fill: '#e4dfd4', stroke: '#a8a29e', lineWidth: 0.7 },
    );
  }

  return [
    { primitives: plinth, repeat: 1 },
    { primitives: lowerMasonry, repeat: 2 },
    { primitives: upperMasonry, repeat: 2 },
    { primitives: parapetDeck, repeat: 1 },
    { primitives: merlons, repeat: 2 },
    { primitives: capstones, repeat: 1 },
  ];
}

function makeWallSpec(id: string, opts: WallSliceBuilderOptions): SpriteStackSpec {
  return {
    id,
    mode: 'static',
    sliceWidth: WALL_SLICE_SIZE,
    sliceHeight: WALL_SLICE_SIZE,
    layerStepY: WALL_LAYER_STEP_Y,
    isoForeshortenY: DEFAULT_ISO_FORESHORTEN_Y,
    baseScale: 1.0,
    defaultIsoAngle: ISO_ANGLE_EAST,
    minShade: 0.74,
    shadow: { rx: 14, ry: 7.5, offsetY: 2, alpha: 0.28 },
    slices: buildWallSlices(opts),
  };
}

export const WALL_PILLAR_STACK_SPEC: SpriteStackSpec = makeWallSpec('wall_pillar', {
  arms: [],
  hasBastionPier: true,
});

export const WALL_END_STACK_SPEC: SpriteStackSpec = makeWallSpec('wall_end', {
  arms: ['+x'],
  hasBastionPier: true,
});

export const WALL_STRAIGHT_STACK_SPEC: SpriteStackSpec = makeWallSpec('wall_straight', {
  arms: ['+x', '-x'],
  hasBastionPier: false,
});

export const WALL_CORNER_STACK_SPEC: SpriteStackSpec = makeWallSpec('wall_corner', {
  arms: ['+x', '+y'],
  hasBastionPier: true,
});

export const WALL_TEE_STACK_SPEC: SpriteStackSpec = makeWallSpec('wall_tee', {
  arms: ['+x', '+y', '-x'],
  hasBastionPier: true,
});

export const WALL_CROSS_STACK_SPEC: SpriteStackSpec = makeWallSpec('wall_cross', {
  arms: ['+x', '+y', '-x', '-y'],
  hasBastionPier: true,
});

export const WALL_STACK_SPECS: Readonly<Record<WallShape, SpriteStackSpec>> = {
  pillar: WALL_PILLAR_STACK_SPEC,
  end: WALL_END_STACK_SPEC,
  straight: WALL_STRAIGHT_STACK_SPEC,
  corner: WALL_CORNER_STACK_SPEC,
  tee: WALL_TEE_STACK_SPEC,
  cross: WALL_CROSS_STACK_SPEC,
};

export function getWallStackSpec(shape: WallShape): SpriteStackSpec {
  return WALL_STACK_SPECS[shape];
}
