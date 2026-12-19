import type { BuildingCost, Resources } from '../../types';
import { getResourceShortfall } from '../systems/resourceShortfall';

/**
 * Pure, deterministic model for drag-to-build connected wall lines.
 *
 * Produces flush cardinal coordinates (`step = wall.width`, 16px) so every
 * consecutive segment satisfies `WallConnectivityModel` adjacency with zero
 * diagonal gaps, evaluates tile validity + cumulative resource affordability,
 * and formats concise HUD feedback.
 */

export const MAX_WALL_DRAG_SEGMENTS = 48;

export interface WallLinePoint {
  readonly x: number;
  readonly y: number;
}

export type WallSegmentStatus = 'buildable' | 'blocked' | 'unaffordable';

export interface WallLineSegment {
  readonly x: number;
  readonly y: number;
  readonly status: WallSegmentStatus;
  readonly reason?: string;
}

export interface WallLinePlan {
  readonly segments: readonly WallLineSegment[];
  readonly totalSegments: number;
  readonly buildableCount: number;
  readonly blockedCount: number;
  readonly unaffordableCount: number;
  readonly totalCost: BuildingCost;
  readonly firstErrorReason?: string;
}

function sanitizeAmount(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
}

/**
 * Generates an orthogonal cardinal sequence of flush wall centers from
 * `(startX, startY)` toward `(endX, endY)` with spacing `step`.
 *
 * When dragged diagonally, routes along the dominant axis first and turns
 * cleanly at a 90-degree corner so 3D Roman stone battlements connect into a
 * crisp straight wall or L-shaped bastion corner.
 */
export function computeWallLinePoints(
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  step: number = 16,
  maxSegments: number = MAX_WALL_DRAG_SEGMENTS,
): WallLinePoint[] {
  if (
    !Number.isFinite(startX)
    || !Number.isFinite(startY)
    || !Number.isFinite(endX)
    || !Number.isFinite(endY)
  ) {
    return [];
  }

  const safeStep = Number.isFinite(step) && step > 0 ? step : 16;
  const safeCap = Math.max(1, Math.floor(Number.isFinite(maxSegments) ? maxSegments : MAX_WALL_DRAG_SEGMENTS));

  const stepsX = Math.round((endX - startX) / safeStep);
  const stepsY = Math.round((endY - startY) / safeStep);
  const absX = Math.abs(stepsX);
  const absY = Math.abs(stepsY);
  const dirX = stepsX >= 0 ? 1 : -1;
  const dirY = stepsY >= 0 ? 1 : -1;

  const points: WallLinePoint[] = [{ x: startX, y: startY }];
  if (absX === 0 && absY === 0) {
    return points;
  }

  let curX = startX;
  let curY = startY;

  if (absX >= absY) {
    for (let i = 0; i < absX && points.length < safeCap; i++) {
      curX += dirX * safeStep;
      points.push({ x: curX, y: curY });
    }
    for (let j = 0; j < absY && points.length < safeCap; j++) {
      curY += dirY * safeStep;
      points.push({ x: curX, y: curY });
    }
  } else {
    for (let j = 0; j < absY && points.length < safeCap; j++) {
      curY += dirY * safeStep;
      points.push({ x: curX, y: curY });
    }
    for (let i = 0; i < absX && points.length < safeCap; i++) {
      curX += dirX * safeStep;
      points.push({ x: curX, y: curY });
    }
  }

  return points;
}

/**
 * Evaluates spatial/territory validity and cumulative resource affordability
 * across every segment in a planned wall drag line.
 */
export function evaluateWallLinePlan(
  points: readonly WallLinePoint[],
  unitCost: BuildingCost,
  availableResources: Resources,
  checkTileValidity: (x: number, y: number) => { valid: boolean; reason?: string },
): WallLinePlan {
  const safeCost: BuildingCost = {
    wood: sanitizeAmount(unitCost?.wood),
    food: sanitizeAmount(unitCost?.food),
    gold: sanitizeAmount(unitCost?.gold),
  };
  const remaining: Resources = {
    wood: sanitizeAmount(availableResources?.wood),
    food: sanitizeAmount(availableResources?.food),
    gold: sanitizeAmount(availableResources?.gold),
  };

  const segments: WallLineSegment[] = [];
  let buildableCount = 0;
  let blockedCount = 0;
  let unaffordableCount = 0;
  let totalWood = 0;
  let totalFood = 0;
  let totalGold = 0;
  let firstErrorReason: string | undefined;

  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;

    const tile = checkTileValidity(pt.x, pt.y);
    if (!tile.valid) {
      blockedCount += 1;
      const reason = tile.reason ?? 'Blocked';
      if (!firstErrorReason) firstErrorReason = reason;
      segments.push({ x: pt.x, y: pt.y, status: 'blocked', reason });
      continue;
    }

    const shortfall = getResourceShortfall(safeCost, remaining);
    if (shortfall) {
      unaffordableCount += 1;
      if (!firstErrorReason) firstErrorReason = shortfall.message;
      segments.push({ x: pt.x, y: pt.y, status: 'unaffordable', reason: shortfall.message });
      continue;
    }

    remaining.wood -= safeCost.wood;
    remaining.food -= safeCost.food;
    remaining.gold -= safeCost.gold;
    totalWood += safeCost.wood;
    totalFood += safeCost.food;
    totalGold += safeCost.gold;
    buildableCount += 1;
    segments.push({ x: pt.x, y: pt.y, status: 'buildable' });
  }

  return {
    segments,
    totalSegments: segments.length,
    buildableCount,
    blockedCount,
    unaffordableCount,
    totalCost: { wood: totalWood, food: totalFood, gold: totalGold },
    firstErrorReason,
  };
}

function formatCostSummary(cost: BuildingCost): string {
  const parts: string[] = [];
  if (cost.wood > 0) parts.push(`${cost.wood} wood`);
  if (cost.food > 0) parts.push(`${cost.food} food`);
  if (cost.gold > 0) parts.push(`${cost.gold} gold`);
  return parts.join(', ');
}

/**
 * Formats concise HUD text for an active wall-line drag preview.
 */
export function formatWallDragFeedback(plan: WallLinePlan): string {
  if (plan.buildableCount <= 0) {
    return plan.firstErrorReason ?? 'Unable to build wall line';
  }

  const costText = formatCostSummary(plan.totalCost);
  const countText =
    plan.buildableCount === plan.totalSegments
      ? `${plan.buildableCount} ${plan.buildableCount === 1 ? 'wall' : 'walls'}`
      : `${plan.buildableCount}/${plan.totalSegments} walls`;

  return costText
    ? `${countText} · ${costText} · Release to build`
    : `${countText} · Release to build`;
}
