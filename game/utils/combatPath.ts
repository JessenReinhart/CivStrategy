/**
 * Pure helpers for chase/attack path stability.
 * Keeps UnitSystem from thrashing (repath reset + idle-on-stale mid-chase).
 */

export interface PathPoint {
  x: number;
  y: number;
}

export interface ChaseRepathInput {
  /** Current path (null/empty = none). */
  path: PathPoint[] | null | undefined;
  /** Index of next waypoint on path. */
  pathStep: number;
  /** ms since last successful repath. */
  timeSinceRecalc: number;
  /** How far the chase target moved since last repath (world units). */
  targetMoved: number;
  /** Distance unit → target. */
  distToTarget: number;
  /** Attack range — inside this, no repath needed. */
  range: number;
}

/** Min time between chase repaths (ms). */
export const CHASE_REPATH_MIN_MS = 450;
/** Far-range repath interval when target barely moved. */
export const CHASE_REPATH_FAR_MS = 2500;
/** Target must move this far (world) to force early repath. */
export const CHASE_TARGET_MOVE_THRESH = 28;
/** Path end within this of target counts as "good enough". */
const CHASE_PATH_END_SLACK = 10;
const RESUME_NEAR_DIST_SQ = 36; // 6^2

function hasPath(path: PathPoint[] | null | undefined): boolean {
  return !!(path && path.length > 1);
}

/**
 * Pick path index to resume after repath.
 * Prefer the closest waypoint still roughly ahead toward the path end —
 * never force step 0 (that walks back to the start cell = thrash).
 */
export function findResumePathStep(
  path: PathPoint[],
  unitX: number,
  unitY: number,
): number {
  if (path.length <= 1 || !Number.isFinite(unitX) || !Number.isFinite(unitY)) return 0;

  let best = 0;
  let bestDistSq = Infinity;
  for (let i = 0; i < path.length; i++) {
    const p = path[i];
    const dx = unitX - p.x;
    const dy = unitY - p.y;
    const dSq = dx * dx + dy * dy;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      best = i;
    }
  }

  // If already essentially on best (< 6px), advance to next so we don't sit/oscillate
  if (bestDistSq < RESUME_NEAR_DIST_SQ && best < path.length - 1) {
    return best + 1;
  }
  return best;
}

/**
 * Decide whether a chasing unit should recompute its path.
 * Avoids 150ms full resets that send units walking back to path[0].
 */
export function shouldRepathChase(input: ChaseRepathInput): boolean {
  const { path, pathStep, timeSinceRecalc, targetMoved, distToTarget, range } = input;

  if (distToTarget <= range) return false;

  const hasP = hasPath(path);
  const exhausted = !hasP || pathStep >= (path?.length ?? 0);

  // Failed or exhausted chase paths still need retries, but not every update.
  // While this backoff is active UnitSystem keeps using its direct-closing fallback.
  if (exhausted) return timeSinceRecalc >= CHASE_REPATH_MIN_MS;

  // Keep an existing path alive while closing the final approach. Repathing
  // here can replace a nearly-complete path with a cell-center endpoint and
  // strand the unit outside attack range.
  if (distToTarget - range < 6 && hasP) return false;

  // Target relocated — repath, but never faster than CHASE_REPATH_MIN_MS
  if (targetMoved >= CHASE_TARGET_MOVE_THRESH && timeSinceRecalc >= CHASE_REPATH_MIN_MS) {
    return true;
  }

  // Periodic refresh for long chases (target may have shifted slowly)
  if (timeSinceRecalc >= CHASE_REPATH_FAR_MS) return true;

  return false;
}

/**
 * Stale-path policy. Mid-chase must NOT drop to IDLE (that causes
 * scan/re-acquire thrash). Clear path so next tick repaths while staying CHASING.
 */
export type StalePathAction = 'keep' | 'clear_repath' | 'clear_idle';

export function stalePathAction(
  pathAgeMs: number,
  staleLifetimeMs: number,
  isChasingOrAttacking: boolean,
): StalePathAction {
  if (pathAgeMs <= staleLifetimeMs) return 'keep';
  if (isChasingOrAttacking) return 'clear_repath';
  return 'clear_idle';
}

/**
 * True if path's last waypoint is close enough to the target that we
 * can keep following instead of repathing for tiny target jitter.
 */
export function pathEndNearTarget(
  path: PathPoint[],
  targetX: number,
  targetY: number,
  slack: number = CHASE_PATH_END_SLACK,
): boolean {
  if (path.length === 0 || !Number.isFinite(targetX) || !Number.isFinite(targetY)) return false;
  const safeSlack = Number.isFinite(slack) ? Math.max(0, slack) : CHASE_PATH_END_SLACK;
  const end = path[path.length - 1];
  const dx = end.x - targetX;
  const dy = end.y - targetY;
  // Use larger slack >= attack range so units can finish approach without immediate repath.
  return dx * dx + dy * dy <= safeSlack * safeSlack;
}

/**
 * Predicts the optimal intercept / lead point when pursuing a moving target.
 * Solves for arrival lead time based on chaser speed and target velocity,
 * capped to maxLeadSec so long-distance paths do not wildly overshoot.
 */
export function predictChaseInterceptPoint(
  chaserX: number,
  chaserY: number,
  chaserSpeed: number,
  targetX: number,
  targetY: number,
  targetVx: number,
  targetVy: number,
  maxLeadSec: number = 2.0,
): PathPoint {
  const safeTargetX = Number.isFinite(targetX) ? targetX : 0;
  const safeTargetY = Number.isFinite(targetY) ? targetY : 0;
  if (
    !Number.isFinite(chaserX)
    || !Number.isFinite(chaserY)
    || !Number.isFinite(chaserSpeed)
    || chaserSpeed <= 0
    || !Number.isFinite(targetVx)
    || !Number.isFinite(targetVy)
  ) {
    return { x: safeTargetX, y: safeTargetY };
  }
  const targetSpeedSq = targetVx * targetVx + targetVy * targetVy;
  if (targetSpeedSq < 1e-4) return { x: safeTargetX, y: safeTargetY };

  const safeMaxLead = Number.isFinite(maxLeadSec) ? Math.max(0, maxLeadSec) : 2.0;
  if (safeMaxLead === 0) return { x: safeTargetX, y: safeTargetY };

  const dx = safeTargetX - chaserX;
  const dy = safeTargetY - chaserY;
  const dist = Math.hypot(dx, dy);

  const leadTimeSec = Math.min(safeMaxLead, Math.max(0, dist / chaserSpeed));
  return {
    x: safeTargetX + targetVx * leadTimeSec,
    y: safeTargetY + targetVy * leadTimeSec,
  };
}
