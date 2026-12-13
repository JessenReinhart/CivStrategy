import { describe, expect, it, vi } from 'vitest';

import { Season, UnitState, UnitType, type GameUnit } from '../../types';
import type { DistrictCombatModifiers } from '../runtime/EmergentDistrictModel';
import {
  MAX_URBAN_TACTICAL_CUES,
  PAVED_ROAD_CUE_TIER,
  URBAN_TACTICAL_MIN_ZOOM,
} from '../runtime/UrbanWarfareVisualModel';
import type { MainScene } from '../MainScene';
import { UrbanWarfareOverlaySystem } from './UrbanWarfareOverlaySystem';

interface MockGraphics {
  clear: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  setDepth: ReturnType<typeof vi.fn>;
  fillStyle: ReturnType<typeof vi.fn>;
  fillEllipse: ReturnType<typeof vi.fn>;
  lineStyle: ReturnType<typeof vi.fn>;
  strokeEllipse: ReturnType<typeof vi.fn>;
  beginPath: ReturnType<typeof vi.fn>;
  moveTo: ReturnType<typeof vi.fn>;
  lineTo: ReturnType<typeof vi.fn>;
  strokePath: ReturnType<typeof vi.fn>;
}

function makeMockGraphics(): MockGraphics {
  const g: MockGraphics = {
    clear: vi.fn(),
    destroy: vi.fn(),
    setDepth: vi.fn(),
    fillStyle: vi.fn(),
    fillEllipse: vi.fn(),
    lineStyle: vi.fn(),
    strokeEllipse: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    strokePath: vi.fn(),
  };
  g.setDepth.mockReturnValue(g);
  return g;
}

function makeUnit(overrides: Partial<{
  x: number;
  y: number;
  owner: number;
  unitType: UnitType;
  state: UnitState;
  isSelected: boolean;
  vx: number;
  vy: number;
}> = {}): GameUnit {
  const owner = overrides.owner ?? 0;
  return {
    x: overrides.x ?? 100,
    y: overrides.y ?? 100,
    unitType: overrides.unitType ?? UnitType.LEGION,
    state: overrides.state ?? UnitState.IDLE,
    isSelected: overrides.isSelected ?? false,
    path: null,
    pathStep: 0,
    pathCreatedAt: 0,
    body: { velocity: { x: overrides.vx ?? 0, y: overrides.vy ?? 0 } },
    getData: (key: string) => (key === 'owner' ? owner : undefined),
  } as unknown as GameUnit;
}

function createHarness(options: {
  units: GameUnit[];
  districtMods?: (x: number, y: number, owner: number) => DistrictCombatModifiers;
  roadTierAt?: (x: number, y: number) => number;
  zoom?: number;
  worldView?: { left: number; right: number; top: number; bottom: number };
  season?: Season;
  peacefulStress?: boolean;
}) {
  let graphics: MockGraphics | undefined;
  const scene = {
    currentSeason: options.season ?? Season.SUMMER,
    stressTestConfig: options.peacefulStress ? { peaceful: true } : undefined,
    add: {
      graphics: vi.fn(() => {
        graphics = makeMockGraphics();
        return graphics;
      }),
    },
    cameras: {
      main: {
        zoom: options.zoom ?? 1.0,
        worldView: options.worldView ?? { left: -2000, right: 2000, top: -2000, bottom: 2000 },
      },
    },
    units: {
      getChildren: () => options.units,
    },
    terrainSystem: {
      getHeightAt: () => 0,
      getRoadTierAt: options.roadTierAt ?? (() => 0),
    },
    emergentDistrictSystem: {
      getCombatModifiersAt: options.districtMods ?? (() => ({
        defenseBonus: 0,
        districtId: null,
        districtName: null,
        archetype: null,
        label: null,
      })),
    },
  } as unknown as MainScene;

  const system = new UrbanWarfareOverlaySystem(scene);
  return {
    system,
    getGraphics: () => graphics,
  };
}

describe('UrbanWarfareOverlaySystem', () => {
  it('renders Military Quarter bastion auras with cardinal ticks and ignores enemies/villagers', () => {
    const playerDefender = makeUnit({ x: 100, y: 100, owner: 0, unitType: UnitType.HOPLITE, state: UnitState.ATTACKING });
    const enemyAttacker = makeUnit({ x: 120, y: 100, owner: 1, unitType: UnitType.HOPLITE, state: UnitState.ATTACKING });
    const villager = makeUnit({ x: 110, y: 110, owner: 0, unitType: UnitType.VILLAGER, state: UnitState.IDLE });

    const { system, getGraphics } = createHarness({
      units: [playerDefender, enemyAttacker, villager],
      districtMods: (_x, _y, owner) =>
        owner === 0
          ? {
            defenseBonus: 0.2,
            districtId: 'd_mil',
            districtName: 'Military Quarter',
            archetype: 'military',
            label: '+20% DEF',
          }
          : {
            defenseBonus: 0,
            districtId: null,
            districtName: null,
            archetype: null,
            label: null,
          },
    });

    system.update(1000);
    const g = getGraphics()!;

    expect(system.getLastCueCount()).toBe(1);
    expect(g.fillEllipse).toHaveBeenCalledTimes(1);
    expect(g.strokeEllipse).toHaveBeenCalledTimes(1);
    expect(g.strokePath).toHaveBeenCalledTimes(1);
  });

  it('renders paved-road march pace chevrons only for moving player combat units on paved roads', () => {
    const marchingOnPaved = makeUnit({
      x: 200,
      y: 200,
      owner: 0,
      unitType: UnitType.CAVALRY,
      state: UnitState.MOVING_TO_RALLY,
      vx: 80,
      vy: 40,
    });
    const idleOnPaved = makeUnit({
      x: 220,
      y: 200,
      owner: 0,
      unitType: UnitType.CAVALRY,
      state: UnitState.IDLE,
    });
    const marchingOnDirt = makeUnit({
      x: 400,
      y: 200,
      owner: 0,
      unitType: UnitType.CAVALRY,
      state: UnitState.MOVING_TO_RALLY,
      vx: 80,
      vy: 0,
    });

    const { system, getGraphics } = createHarness({
      units: [marchingOnPaved, idleOnPaved, marchingOnDirt],
      roadTierAt: (x) => (x < 300 ? PAVED_ROAD_CUE_TIER : 2),
      season: Season.WINTER,
    });

    system.update(2500);
    const g = getGraphics()!;

    expect(system.getLastCueCount()).toBe(1);
    expect(g.strokeEllipse).not.toHaveBeenCalled();
    expect(g.strokePath).toHaveBeenCalledTimes(1);
  });

  it('respects camera zoom LOD, frustum culling, and peaceful stress mode bypass', () => {
    const unit = makeUnit({ x: 100, y: 100, owner: 0, unitType: UnitType.LEGION });
    const civicMods = (): DistrictCombatModifiers => ({
      defenseBonus: 0.15,
      districtId: 'd_civic',
      districtName: 'Civic Quarter',
      archetype: 'civic',
      label: '+15% DEF',
    });

    const zoomedOut = createHarness({
      units: [unit],
      zoom: URBAN_TACTICAL_MIN_ZOOM - 0.05,
      districtMods: civicMods,
    });
    zoomedOut.system.update(500);
    expect(zoomedOut.system.getLastCueCount()).toBe(0);
    expect(zoomedOut.getGraphics()?.strokeEllipse).not.toHaveBeenCalled();

    const offscreen = createHarness({
      units: [unit],
      zoom: 1.0,
      worldView: { left: 5000, right: 6000, top: 5000, bottom: 6000 },
      districtMods: civicMods,
    });
    offscreen.system.update(500);
    expect(offscreen.system.getLastCueCount()).toBe(0);
    expect(offscreen.getGraphics()?.strokeEllipse).not.toHaveBeenCalled();

    const peaceful = createHarness({
      units: [unit],
      peacefulStress: true,
      districtMods: civicMods,
    });
    peaceful.system.update(500);
    expect(peaceful.system.getLastCueCount()).toBe(0);
    expect(peaceful.getGraphics()).toBeUndefined();
  });

  it('caps rendered cues at MAX_URBAN_TACTICAL_CUES and cleans up on destroy', () => {
    const units: GameUnit[] = [];
    for (let i = 0; i < MAX_URBAN_TACTICAL_CUES + 30; i++) {
      units.push(
        makeUnit({
          x: 100 + (i % 10) * 12,
          y: 100 + Math.floor(i / 10) * 12,
          owner: 0,
          unitType: UnitType.PIKESMAN,
          isSelected: i >= MAX_URBAN_TACTICAL_CUES,
        }),
      );
    }

    const { system, getGraphics } = createHarness({
      units,
      districtMods: () => ({
        defenseBonus: 0.1,
        districtId: 'd_market',
        districtName: 'Market Quarter',
        archetype: 'market',
        label: '+10% DEF',
      }),
    });

    system.update(3000);
    const g = getGraphics()!;
    expect(system.getLastCueCount()).toBe(MAX_URBAN_TACTICAL_CUES);
    expect(g.strokeEllipse).toHaveBeenCalledTimes(MAX_URBAN_TACTICAL_CUES);

    system.destroy();
    expect(g.destroy).toHaveBeenCalledTimes(1);
    expect(system.getLastCueCount()).toBe(0);
  });
});
