import { BuildingType } from '../../types';

export interface ProsperityCrowdProfile {
  readonly densityMultiplier: number;
  readonly speedMultiplier: number;
  readonly pauseBonus: number;
  readonly leisureAnchorMultiplier: number;
  readonly hearthAnchorMultiplier: number;
}

export const NEUTRAL_PROSPERITY_PROFILE: ProsperityCrowdProfile = {
  densityMultiplier: 1.0,
  speedMultiplier: 1.0,
  pauseBonus: 0,
  leisureAnchorMultiplier: 1.0,
  hearthAnchorMultiplier: 1.0,
};

/** Radians of stride phase accumulated per world pixel walked while calm. */
export const AMBIENT_CALM_STRIDE_RATE = 0.42;
/** Radians of stride phase accumulated per world pixel sprinted while panicking. */
export const AMBIENT_PANIC_STRIDE_RATE = 0.65;
/** Deadzone on isometric horizontal delta to prevent facing flip jitter on vertical paths. */
export const AMBIENT_FACING_DEADZONE = 0.05;

/**
 * Translates settlement happiness (0-100) into street-life density, stroll tempo,
 * and civic vs. hearth anchor multipliers.
 *
 * Returns an exact `1.0x` / `0` neutral singleton when happiness is absent or in
 * the neutral band (`45..74`) so default and legacy test baselines remain invariant.
 */
export function resolveProsperityCrowdProfile(happiness: number | undefined): ProsperityCrowdProfile {
  if (typeof happiness !== 'number' || !Number.isFinite(happiness)) {
    return NEUTRAL_PROSPERITY_PROFILE;
  }
  const h = Math.max(0, Math.min(100, happiness));
  if (h >= 45 && h < 75) {
    return NEUTRAL_PROSPERITY_PROFILE;
  }
  if (h >= 75) {
    const t = (h - 75) / 25;
    return {
      densityMultiplier: 1 + t * 0.18,
      speedMultiplier: 1 + t * 0.08,
      pauseBonus: -t * 0.04,
      leisureAnchorMultiplier: 1 + t * 0.25,
      hearthAnchorMultiplier: 1.0,
    };
  }
  const t = (45 - h) / 45;
  return {
    densityMultiplier: 1 - t * 0.28,
    speedMultiplier: 1 - t * 0.14,
    pauseBonus: t * 0.10,
    leisureAnchorMultiplier: 1 - t * 0.35,
    hearthAnchorMultiplier: 1 + t * 0.30,
  };
}

/**
 * Returns the prosperity-driven destination anchor multiplier for a building type:
 * thriving cities bustle around markets, plazas, taverns, parks, and amphitheaters;
 * distressed cities quiet outdoor venues and pull townsfolk toward houses and hearths.
 */
export function resolveProsperityAnchorMultiplier(
  type: BuildingType,
  happiness: number | undefined,
): number {
  const profile = resolveProsperityCrowdProfile(happiness);
  if (profile === NEUTRAL_PROSPERITY_PROFILE) return 1.0;

  switch (type) {
    case BuildingType.MARKET:
    case BuildingType.SMALL_PARK:
    case BuildingType.AMPHITHEATER:
    case BuildingType.TAVERN:
    case BuildingType.BATHHOUSE:
    case BuildingType.CATHEDRAL:
      return profile.leisureAnchorMultiplier;
    case BuildingType.HOUSE:
    case BuildingType.BONFIRE:
      return profile.hearthAnchorMultiplier;
    case BuildingType.TOWN_CENTER:
      return 1 + (profile.leisureAnchorMultiplier - 1) * 0.5 + (profile.hearthAnchorMultiplier - 1) * 0.4;
    default:
      return 1.0;
  }
}

/**
 * Computes foot-anchored stride sway rotation (radians) for a moving ambient citizen.
 *
 * Keeps sprite feet (`originY = 0.91`), `iso.y` depth sorting, and cast shadows
 * grounded without vertical hopping.
 * - Near LOD (`tier 0`): crisp walk sway (`±0.07 rad`), urgent sprint (`±0.15 rad`) during raid panic.
 * - Mid LOD (`tier 1`): subtle sway (`±0.035 rad` calm, `±0.08 rad` panic).
 * - Far LOD (`tier >= 2`) or stationary: exact `0`.
 */
export function resolveCitizenStrideRotation(
  walkPhase: number,
  tier: number,
  panicking: boolean,
  isMoving: boolean,
): number {
  if (!isMoving || !Number.isFinite(tier) || tier < 0 || tier >= 2 || !Number.isFinite(walkPhase)) {
    return 0;
  }
  const maxRad = tier === 0
    ? (panicking ? 0.15 : 0.07)
    : (panicking ? 0.08 : 0.035);
  return Math.sin(walkPhase) * maxRad;
}

/**
 * Computes foot-anchored vertical stride lift (`scaleY >= 1.0`) for a moving citizen.
 * - Near LOD (`tier 0`): `1.0..1.07` calm walk, `1.0..1.13` urgent panic sprint.
 * - Mid LOD (`tier 1`): `1.0..1.03` calm, `1.0..1.07` panic.
 * - Far LOD (`tier >= 2`) or stationary: exact `1.0`.
 */
export function resolveCitizenStrideScaleY(
  walkPhase: number,
  tier: number,
  panicking: boolean,
  isMoving: boolean,
): number {
  if (!isMoving || !Number.isFinite(tier) || tier < 0 || tier >= 2 || !Number.isFinite(walkPhase)) {
    return 1.0;
  }
  const lift = tier === 0
    ? (panicking ? 0.13 : 0.07)
    : (panicking ? 0.07 : 0.03);
  return 1 + Math.abs(Math.sin(walkPhase)) * lift;
}

/**
 * Resolves isometric horizontal facing (`true` = flipped left, `false` = facing right)
 * from a world-space movement direction vector, returning `null` inside the vertical
 * deadzone or for non-finite direction components so sprites do not flicker.
 */
export function resolveCitizenIsoFacingFlip(moveDirX: number, moveDirY: number): boolean | null {
  if (!Number.isFinite(moveDirX) || !Number.isFinite(moveDirY)) return null;
  const isoDx = moveDirX - moveDirY;
  if (isoDx < -AMBIENT_FACING_DEADZONE) return true;
  if (isoDx > AMBIENT_FACING_DEADZONE) return false;
  return null;
}
