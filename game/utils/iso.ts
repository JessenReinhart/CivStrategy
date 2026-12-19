export interface Point2D {
  x: number;
  y: number;
}

export type TerrainHeightSampler = (x: number, y: number) => number;

/** In-place variant of toIso to avoid allocation in hot loops. */
export const toIsoInto = (out: Point2D, x: number, y: number): Point2D => {
  out.x = x - y;
  out.y = (x + y) * 0.5;
  return out;
};

/** In-place variant of toCartesian to avoid allocation in hot loops. */
export const toCartesianInto = (out: Point2D, isoX: number, isoY: number): Point2D => {
  out.x = isoY + isoX * 0.5;
  out.y = isoY - isoX * 0.5;
  return out;
};

export const toIso = (x: number, y: number): { x: number, y: number } => {
  return {
    x: x - y,
    y: (x + y) * 0.5
  };
};

import { TERRAIN_CONFIG } from '../../constants';

const computeElevationLift = (terrainHeight: number, heightRef: number): number => {
  const safeRef = Number.isFinite(heightRef) ? heightRef : TERRAIN_CONFIG.WATER_LEVEL;
  if (!Number.isFinite(terrainHeight)) return 0;
  return Math.max(0, terrainHeight - safeRef) * TERRAIN_CONFIG.HEIGHT_LIFT;
};

/**
 * toIso with terrain height lift — elevates tile/screen-Y by height × HEIGHT_LIFT.
 * Discrete band: round to half-band so adjacent cells on same band show flat plateau.
 * Pass terrainHeight from TerrainSystem (0–1 range).
 */
export const toIsoElev = (
  x: number, y: number, terrainHeight: number, heightRef: number = TERRAIN_CONFIG.WATER_LEVEL,
): { x: number; y: number } => {
  const lift = computeElevationLift(terrainHeight, heightRef);
  return { x: x - y, y: (x + y) * 0.5 - lift };
};

/** In-place variant of toIsoElev to avoid allocation in hot loops. */
export const toIsoElevInto = (
  out: Point2D,
  x: number,
  y: number,
  terrainHeight: number,
  heightRef: number = TERRAIN_CONFIG.WATER_LEVEL,
): Point2D => {
  const lift = computeElevationLift(terrainHeight, heightRef);
  out.x = x - y;
  out.y = (x + y) * 0.5 - lift;
  return out;
};

/**
 * Depth-sort key with elevation: base iso Y + lift.
 */
export const isoElevDepth = (
  x: number, y: number, terrainHeight: number, heightRef: number = TERRAIN_CONFIG.WATER_LEVEL,
): number => {
  const base = (x + y) * 0.5;
  const lift = computeElevationLift(terrainHeight, heightRef);
  return base - lift;
};

export const toCartesian = (isoX: number, isoY: number): { x: number, y: number } => {
  return {
    x: isoY + isoX * 0.5,
    y: isoY - isoX * 0.5
  };
};

const ELEV_SEARCH_STEPS = 20;
const ELEV_BISECT_ITERS = 8;

/**
 * Inverse of `toIsoElev`: resolves the Cartesian ground point `(x, y)` whose
 * elevated isometric projection `toIsoElev(x, y, getHeight(x, y), heightRef)`
 * lands at `(isoX, isoY)`.
 *
 * Because `isoX = x - y` is invariant to terrain elevation, every candidate lies
 * on the 1D ray `x(s) = s + isoX * 0.5`, `y(s) = s - isoX * 0.5` for
 * `s in [isoY, isoY + maxLift]`. Marching from front (`sHi`) to back (`sLo`)
 * selects the frontmost visible terrain surface on hills/cliffs, then bisects
 * to sub-pixel precision (< 0.03px).
 */
export const toCartesianElev = (
  isoX: number,
  isoY: number,
  getHeight?: TerrainHeightSampler,
  heightRef: number = TERRAIN_CONFIG.WATER_LEVEL,
): Point2D => {
  if (!getHeight || !Number.isFinite(isoX) || !Number.isFinite(isoY)) {
    return toCartesian(isoX, isoY);
  }

  const safeRef = Number.isFinite(heightRef) ? heightRef : TERRAIN_CONFIG.WATER_LEVEL;
  const halfIsoX = isoX * 0.5;
  const maxLift = Math.max(0, 1 - safeRef) * TERRAIN_CONFIG.HEIGHT_LIFT;
  if (maxLift <= 0) {
    return toCartesian(isoX, isoY);
  }

  const sampleResidual = (s: number): number => {
    const rawH = getHeight(s + halfIsoX, s - halfIsoX);
    const h = Number.isFinite(rawH) ? rawH : 0;
    const lift = Math.max(0, h - safeRef) * TERRAIN_CONFIG.HEIGHT_LIFT;
    return (s - lift) - isoY;
  };

  const sLo = isoY;
  const sHi = isoY + maxLift;
  let prevS = sHi;
  if (sampleResidual(prevS) <= 0) {
    return { x: prevS + halfIsoX, y: prevS - halfIsoX };
  }

  let bracketLo = sLo;
  let bracketHi = sHi;
  let foundBracket = false;

  for (let i = 1; i <= ELEV_SEARCH_STEPS; i++) {
    const currS = sHi - (maxLift * i) / ELEV_SEARCH_STEPS;
    const currR = sampleResidual(currS);
    if (currR === 0) {
      return { x: currS + halfIsoX, y: currS - halfIsoX };
    }
    if (currR < 0) {
      bracketLo = currS;
      bracketHi = prevS;
      foundBracket = true;
      break;
    }
    prevS = currS;
  }

  if (!foundBracket) {
    return toCartesian(isoX, isoY);
  }

  for (let i = 0; i < ELEV_BISECT_ITERS; i++) {
    const midS = (bracketLo + bracketHi) * 0.5;
    if (sampleResidual(midS) >= 0) {
      bracketHi = midS;
    } else {
      bracketLo = midS;
    }
  }

  const finalS = (bracketLo + bracketHi) * 0.5;
  return { x: finalS + halfIsoX, y: finalS - halfIsoX };
};
