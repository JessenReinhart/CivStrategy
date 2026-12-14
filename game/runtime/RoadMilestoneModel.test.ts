import { describe, expect, it } from 'vitest';

import {
  ROAD_MILESTONE_CONNECTED_CELLS,
  ROAD_MILESTONE_DIRT_CELLS,
  ROAD_MILESTONE_PAVED_CELLS,
  computeInitialUnlockedMilestones,
  evaluateRoadMilestones,
  formatDistrictPlazaMilestone,
  type RoadMilestoneId,
} from './RoadMilestoneModel';

describe('RoadMilestoneModel', () => {
  it('stays quiet below the first dirt road threshold', () => {
    const unlocked = new Set<RoadMilestoneId>();
    const results = evaluateRoadMilestones(
      { dirtCells: ROAD_MILESTONE_DIRT_CELLS - 1, pavedCells: 0 },
      unlocked,
    );
    expect(results).toEqual([]);
  });

  it('unlocks Dirt Road, Paved Avenue, and Connected Road Network in deterministic order without duplicates', () => {
    const unlocked = new Set<RoadMilestoneId>();

    const first = evaluateRoadMilestones(
      { dirtCells: ROAD_MILESTONE_DIRT_CELLS, pavedCells: 0 },
      unlocked,
    );
    expect(first.map((m) => m.id)).toEqual(['first_dirt_road']);
    expect(first[0].playBell).toBe(false);
    unlocked.add(first[0].id);

    // Repeating at the same count does not re-emit
    expect(evaluateRoadMilestones({ dirtCells: ROAD_MILESTONE_DIRT_CELLS, pavedCells: 0 }, unlocked)).toEqual([]);

    const second = evaluateRoadMilestones(
      { dirtCells: 10, pavedCells: ROAD_MILESTONE_PAVED_CELLS },
      unlocked,
    );
    expect(second.map((m) => m.id)).toEqual(['first_paved_artery']);
    expect(second[0].playBell).toBe(true);
    expect(second[0].prefersPavedAnchor).toBe(true);
    unlocked.add(second[0].id);

    const third = evaluateRoadMilestones(
      { dirtCells: ROAD_MILESTONE_CONNECTED_CELLS - ROAD_MILESTONE_PAVED_CELLS, pavedCells: ROAD_MILESTONE_PAVED_CELLS },
      unlocked,
    );
    expect(third.map((m) => m.id)).toEqual(['connected_road_network']);
  });

  it('counts paved cells toward established road thresholds', () => {
    const unlocked = new Set<RoadMilestoneId>();
    const results = evaluateRoadMilestones(
      { dirtCells: 0, pavedCells: ROAD_MILESTONE_DIRT_CELLS },
      unlocked,
    );
    expect(results.map((m) => m.id)).toEqual(['first_dirt_road', 'first_paved_artery']);
  });

  it('computes initial unlocked milestones silently for save restoration', () => {
    const seeded = computeInitialUnlockedMilestones({
      dirtCells: 30,
      pavedCells: 8,
    });
    expect([...seeded]).toEqual([
      'first_dirt_road',
      'first_paved_artery',
      'connected_road_network',
    ]);
    expect(evaluateRoadMilestones({ dirtCells: 30, pavedCells: 8 }, seeded)).toEqual([]);
  });

  it('formats district plaza milestone copy with and without a district name', () => {
    const named = formatDistrictPlazaMilestone('Civic Quarter');
    expect(named.message).toContain('Paved Plaza formed in Civic Quarter');
    expect(named.floatingText).toBe('Paved Plaza!');
    expect(named.playBell).toBe(true);

    const fallback = formatDistrictPlazaMilestone('   ');
    expect(fallback.message).toContain('Paved Plaza formed in your bustling urban district');
  });
});
