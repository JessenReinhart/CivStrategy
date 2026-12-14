/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({ default: {} }));

import { Age } from '../../types';
import {
  ROAD_MILESTONE_DIRT_CELLS,
  ROAD_MILESTONE_PAVED_CELLS,
} from '../runtime/RoadMilestoneModel';
import {
  EmergentRoadSystem,
  ROAD_CELL_SIZE,
  ROAD_HEAT_THRESHOLDS,
  ROAD_SAMPLE_INTERVAL_MS,
  RoadTier,
  type RoadTerrainProbe,
} from './EmergentRoadSystem';

function makeFlatTerrain(): RoadTerrainProbe {
  return {
    getHeightAt: () => 0.45,
    getWaterLevel: () => 0.25,
    getSlopeAt: () => ({ slope: 0.02, isBuildable: true }),
  };
}

function makeHarness(opts: {
  age?: Age;
  districts?: Array<{ id: string; name?: string; archetype: string; status: string; centroid: { x: number; y: number } }>;
} = {}) {
  const addNotification = vi.fn();
  const showFloatingText = vi.fn();
  const playCivicBell = vi.fn();
  let currentAge = opts.age ?? Age.VILLAGE;

  const ctx: any = {
    scene: {
      currentAge,
      soundSystem: { playCivicBell },
      events: { on: vi.fn(), off: vi.fn(), once: vi.fn() },
    },
    state: {
      getSnapshot: () => ({ currentAge }),
    },
    entities: {
      getBuildings: () => ({ getChildren: () => [] }),
      getUnits: () => ({ getChildren: () => [] }),
    },
    systems: {
      getVillagerSystem: () => ({ getAllVillagers: () => [] }),
      getEmergentDistrictSystem: () => ({
        getDistricts: () => opts.districts ?? [],
      }),
      getFeedbackSystem: () => ({
        addNotification,
        showFloatingText,
      }),
    },
  };

  const roads = new EmergentRoadSystem(ctx, makeFlatTerrain(), 1024, 1024);
  return {
    roads,
    addNotification,
    showFloatingText,
    playCivicBell,
    setAge(next: Age) {
      currentAge = next;
      ctx.scene.currentAge = next;
    },
  };
}

describe('EmergentRoadSystem — Organic Road & Plaza Milestones', () => {
  it('emits clickable Dirt Road and Paved Avenue milestones once with world anchor and bell audio', () => {
    const h = makeHarness({ age: Age.VILLAGE });

    // Wear 6 distinct cells to DIRT_ROAD
    for (let i = 0; i < ROAD_MILESTONE_DIRT_CELLS; i++) {
      const wx = 120 + i * ROAD_CELL_SIZE;
      h.roads.recordTrafficAt(wx, 200, ROAD_HEAT_THRESHOLDS.DIRT_ROAD + 1, Age.VILLAGE);
    }

    h.roads.update(ROAD_SAMPLE_INTERVAL_MS);

    expect(h.roads.getUnlockedRoadMilestones()).toEqual(['first_dirt_road']);
    expect(h.addNotification).toHaveBeenCalledTimes(1);
    expect(h.addNotification).toHaveBeenCalledWith(
      expect.stringContaining('first Dirt Road'),
      'info',
      4800,
      undefined,
      undefined,
      expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }),
    );
    expect(h.showFloatingText).toHaveBeenCalledWith(
      expect.any(Number),
      expect.any(Number),
      'Dirt Road Formed',
      '#d6b482',
    );
    expect(h.playCivicBell).not.toHaveBeenCalled();

    // Subsequent update does not duplicate the milestone
    h.roads.update(ROAD_SAMPLE_INTERVAL_MS * 2);
    expect(h.addNotification).toHaveBeenCalledTimes(1);

    // Advance to Town Age and wear 4 cells up to PAVED_ROAD
    h.setAge(Age.TOWN);
    for (let i = 0; i < ROAD_MILESTONE_PAVED_CELLS; i++) {
      const wx = 120 + i * ROAD_CELL_SIZE;
      h.roads.recordTrafficAt(wx, 200, ROAD_HEAT_THRESHOLDS.PAVED_ROAD_TOWN, Age.TOWN);
    }
    h.roads.update(ROAD_SAMPLE_INTERVAL_MS * 3);

    expect(h.roads.getUnlockedRoadMilestones()).toEqual(['first_dirt_road', 'first_paved_artery']);
    expect(h.addNotification).toHaveBeenCalledTimes(2);
    expect(h.addNotification).toHaveBeenLastCalledWith(
      expect.stringContaining('Cobblestone Avenue paved'),
      'success',
      4800,
      undefined,
      undefined,
      expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }),
    );
    expect(h.showFloatingText).toHaveBeenLastCalledWith(
      expect.any(Number),
      expect.any(Number),
      'Paved Avenue!',
      '#fde68a',
    );
    expect(h.playCivicBell).toHaveBeenCalledTimes(1);
    expect(h.playCivicBell).toHaveBeenCalledWith(expect.any(Number), expect.any(Number), 'dawn');

    h.roads.destroy();
  });

  it('announces thriving district Paved Plaza promotion once at the district centroid', () => {
    const h = makeHarness({
      age: Age.TOWN,
      districts: [
        {
          id: 'civic-1',
          name: 'Civic Quarter',
          archetype: 'civic',
          status: 'thriving',
          centroid: { x: 320, y: 320 },
        },
      ],
    });

    // Run 10 decay/age cycles so plaza reaches PAVED_ROAD_TOWN (24.0)
    for (let i = 0; i < 12; i++) {
      h.roads.runDecayAndAgeRefresh(Age.TOWN);
    }

    expect(h.roads.getRoadTierAt(320, 320)).toBe(RoadTier.PAVED_ROAD);
    const plazaCalls = h.addNotification.mock.calls.filter(
      (call) => typeof call[0] === 'string' && call[0].includes('Paved Plaza formed in Civic Quarter'),
    );
    expect(plazaCalls).toHaveLength(1);
    expect(plazaCalls[0][5]).toEqual({ x: 320, y: 320 });
    expect(h.showFloatingText).toHaveBeenCalledWith(320, 320 - 36, 'Paved Plaza!', '#fde68a');
    expect(h.playCivicBell).toHaveBeenCalledWith(320, 320, 'dawn');

    h.roads.destroy();
  });

  it('silently seeds already-achieved milestones on save restore without emitting stale alerts', () => {
    const source = makeHarness({ age: Age.TOWN });
    for (let i = 0; i < 8; i++) {
      source.roads.recordTrafficAt(120 + i * ROAD_CELL_SIZE, 200, ROAD_HEAT_THRESHOLDS.PAVED_ROAD_TOWN + 1, Age.TOWN);
    }
    const saved = source.roads.serializeState();
    source.roads.destroy();

    const restored = makeHarness({ age: Age.TOWN });
    expect(restored.roads.restoreState(saved, Age.TOWN)).toBe(true);
    expect(restored.roads.getUnlockedRoadMilestones()).toEqual(['first_dirt_road', 'first_paved_artery']);
    expect(restored.addNotification).not.toHaveBeenCalled();
    expect(restored.showFloatingText).not.toHaveBeenCalled();
    expect(restored.playCivicBell).not.toHaveBeenCalled();

    // Subsequent update does not re-fire restored milestones
    restored.roads.update(ROAD_SAMPLE_INTERVAL_MS);
    expect(restored.addNotification).not.toHaveBeenCalled();

    restored.roads.destroy();
  });
});
