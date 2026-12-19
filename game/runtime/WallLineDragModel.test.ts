import { describe, expect, it } from 'vitest';
import {
  MAX_WALL_DRAG_SEGMENTS,
  computeWallLinePoints,
  evaluateWallLinePlan,
  formatWallDragFeedback,
} from './WallLineDragModel';
import {
  computeWallNeighborMask,
  resolveWallTopology,
  WALL_BIT_EAST,
  WALL_BIT_NORTH,
  WALL_BIT_SOUTH,
  WALL_BIT_WEST,
} from './WallConnectivityModel';

describe('WallLineDragModel', () => {
  it('returns a single anchor point when start and end map to the same wall tile', () => {
    expect(computeWallLinePoints(104, 104, 108, 100, 16)).toEqual([{ x: 104, y: 104 }]);
  });

  it('produces flush straight horizontal and vertical wall lines compatible with WallConnectivityModel', () => {
    const eastLine = computeWallLinePoints(104, 104, 152, 104, 16);
    expect(eastLine).toEqual([
      { x: 104, y: 104 },
      { x: 120, y: 104 },
      { x: 136, y: 104 },
      { x: 152, y: 104 },
    ]);

    const nodes = eastLine.map((p) => ({ x: p.x, y: p.y, width: 16, height: 16, owner: 0 }));
    expect(computeWallNeighborMask(nodes[0], nodes)).toBe(WALL_BIT_EAST);
    expect(computeWallNeighborMask(nodes[1], nodes)).toBe(WALL_BIT_EAST | WALL_BIT_WEST);
    expect(computeWallNeighborMask(nodes[3], nodes)).toBe(WALL_BIT_WEST);

    const northLine = computeWallLinePoints(104, 136, 104, 104, 16);
    expect(northLine).toEqual([
      { x: 104, y: 136 },
      { x: 104, y: 120 },
      { x: 104, y: 104 },
    ]);
  });

  it('routes diagonal drags into crisp 90-degree L-shaped connected walls with zero diagonal gaps', () => {
    // Dominant X (3 east, 2 south)
    const lLine = computeWallLinePoints(104, 104, 152, 136, 16);
    expect(lLine).toEqual([
      { x: 104, y: 104 },
      { x: 120, y: 104 },
      { x: 136, y: 104 },
      { x: 152, y: 104 },
      { x: 152, y: 120 },
      { x: 152, y: 136 },
    ]);

    // Every adjacent step must be exact 16px cardinal distance
    for (let i = 1; i < lLine.length; i++) {
      const manhattan = Math.abs(lLine[i].x - lLine[i - 1].x) + Math.abs(lLine[i].y - lLine[i - 1].y);
      expect(manhattan).toBe(16);
    }

    // Corner node at (152, 104) connects WEST + SOUTH cleanly
    const nodes = lLine.map((p) => ({ x: p.x, y: p.y, width: 16, height: 16, owner: 0 }));
    const cornerMask = computeWallNeighborMask(nodes[3], nodes);
    const cornerTopology = resolveWallTopology(cornerMask);
    expect(cornerTopology.shape).toBe('corner');
    expect(cornerTopology.mask).toBe(WALL_BIT_WEST | WALL_BIT_SOUTH);

    // Dominant Y (1 west, 3 north) routes vertical leg first
    const verticalFirst = computeWallLinePoints(104, 152, 88, 104, 16);
    expect(verticalFirst[1]).toEqual({ x: 104, y: 136 });
    expect(verticalFirst[3]).toEqual({ x: 104, y: 104 });
    expect(verticalFirst[4]).toEqual({ x: 88, y: 104 });
    const vNodes = verticalFirst.map((p) => ({ x: p.x, y: p.y, width: 16, height: 16, owner: 0 }));
    expect(computeWallNeighborMask(vNodes[3], vNodes)).toBe(WALL_BIT_SOUTH | WALL_BIT_WEST);
    expect(computeWallNeighborMask(vNodes[1], vNodes)).toBe(WALL_BIT_NORTH | WALL_BIT_SOUTH);
  });

  it('caps drag length at MAX_WALL_DRAG_SEGMENTS for performance safety', () => {
    const longLine = computeWallLinePoints(0, 0, 16 * 120, 0, 16);
    expect(longLine.length).toBe(MAX_WALL_DRAG_SEGMENTS);
  });

  it('tracks blocked tiles and cumulative resource affordability across the planned line', () => {
    const points = computeWallLinePoints(104, 104, 168, 104, 16); // 5 segments
    const plan = evaluateWallLinePlan(
      points,
      { wood: 20, food: 0, gold: 0 },
      { wood: 50, food: 100, gold: 100 }, // affords 2 walls (40 wood)
      (x) => (x === 120 ? { valid: false, reason: 'Tree in way' } : { valid: true }),
    );

    expect(plan.totalSegments).toBe(5);
    expect(plan.buildableCount).toBe(2);
    expect(plan.blockedCount).toBe(1);
    expect(plan.unaffordableCount).toBe(2);
    expect(plan.totalCost).toEqual({ wood: 40, food: 0, gold: 0 });
    expect(plan.segments.map((s) => s.status)).toEqual([
      'buildable',
      'blocked',
      'buildable',
      'unaffordable',
      'unaffordable',
    ]);
    expect(plan.firstErrorReason).toBe('Tree in way');
    expect(formatWallDragFeedback(plan)).toBe('2/5 walls · 40 wood · Release to build');
  });

  it('formats full-line and fully-blocked drag feedback cleanly', () => {
    const points = computeWallLinePoints(104, 104, 136, 104, 16); // 3 segments
    const fullPlan = evaluateWallLinePlan(
      points,
      { wood: 20, food: 0, gold: 0 },
      { wood: 200, food: 0, gold: 0 },
      () => ({ valid: true }),
    );
    expect(formatWallDragFeedback(fullPlan)).toBe('3 walls · 60 wood · Release to build');

    const emptyPlan = evaluateWallLinePlan(
      points,
      { wood: 20, food: 0, gold: 0 },
      { wood: 0, food: 0, gold: 0 },
      () => ({ valid: true }),
    );
    expect(emptyPlan.buildableCount).toBe(0);
    expect(formatWallDragFeedback(emptyPlan)).toContain('wood');
  });

  it('guards non-finite drag coordinates and non-finite resource/cost values', () => {
    expect(computeWallLinePoints(Number.NaN, 100, 200, 100, 16)).toEqual([]);
    expect(computeWallLinePoints(100, 100, Number.POSITIVE_INFINITY, 100, 16)).toEqual([]);

    const plan = evaluateWallLinePlan(
      [{ x: 100, y: 100 }, { x: Number.NaN, y: 100 }],
      { wood: 20, food: Number.NaN, gold: 0 },
      { wood: Number.NaN, food: 0, gold: 0 },
      () => ({ valid: true }),
    );
    expect(plan.totalSegments).toBe(1);
    expect(plan.buildableCount).toBe(0);
    expect(plan.unaffordableCount).toBe(1);
    expect(plan.totalCost).toEqual({ wood: 0, food: 0, gold: 0 });
  });
});
