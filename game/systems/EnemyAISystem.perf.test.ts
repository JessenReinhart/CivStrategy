import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
      },
    },
    Math: {
      Between: vi.fn(() => 0),
      Distance: {
        Between: (x1: number, y1: number, x2: number, y2: number) => Math.hypot(x2 - x1, y2 - y1),
      },
      Vector2: class Vector2 {
        public x: number;
        public y: number;
        constructor(x = 0, y = 0) {
          this.x = x;
          this.y = y;
        }
      },
    },
  },
}));

vi.mock('../MainScene', () => ({ MainScene: class {} }));

import { Age, BuildingType, MapMode, Season, UnitStance, UnitState, UnitType } from '../../types';
import { TRADE_INCOME, CATHEDRAL_TRADE_BONUS_MULTIPLIER, TECH_DEFS } from '../../constants';
import { EnemyAISystem } from './EnemyAISystem';
import type { GameContext } from '../runtime/GameContext';
import type { MainScene } from '../MainScene';

interface MockUnit {
  active?: boolean;
  x: number;
  y: number;
  state: UnitState;
  unitType: UnitType;
  getData: (key: string) => unknown;
  setData: (key: string, value: unknown) => void;
}

function makeMockUnit(
  owner: number,
  unitType: UnitType,
  x: number,
  y: number,
  state: UnitState = UnitState.IDLE,
  hp = 100,
): MockUnit {
  const data: Record<string, unknown> = {
    owner,
    unitType,
    hp,
    stance: UnitStance.HOLD,
  };
  return {
    x,
    y,
    state,
    unitType,
    getData: (key: string) => data[key],
    setData: (key: string, value: unknown) => {
      data[key] = value;
    },
  };
}

function makeMockBuilding(owner: number, type: BuildingType, x: number, y: number, hp = 300) {
  const data: Record<string, unknown> = {
    owner,
    def: { type },
    hp,
  };
  return {
    active: true,
    scene: {},
    x,
    y,
    getData: (key: string) => data[key],
    setData: (key: string, value: unknown) => {
      data[key] = value;
    },
  };
}

function createHarness(options: {
  aiDisabled?: boolean;
  peacefulMode?: boolean;
  gameTime?: number;
  treatyLength?: number;
  currentSeason?: Season;
  units?: MockUnit[];
  worldBuildings?: ReturnType<typeof makeMockBuilding>[];
  researchManager?: {
    getActive: (owner: number) => unknown;
    isCompleted: (owner: number, techId: string) => boolean;
    tryStart: (...args: unknown[]) => { ok: boolean };
  } | null;
}) {
  const getSnapshot = vi.fn(() => ({
    mapMode: MapMode.FIXED,
    mapWidth: 3200,
    mapHeight: 3200,
    aiDisabled: options.aiDisabled ?? false,
    peacefulMode: options.peacefulMode ?? false,
    gameTime: options.gameTime ?? 180_000,
    treatyLength: options.treatyLength ?? 60_000,
    currentSeason: options.currentSeason ?? Season.SPRING,
    enemyFaction: 'NONE',
  }));

  const getBuildingChildren = vi.fn(() => options.worldBuildings ?? []);
  const getUnitChildren = vi.fn(() => options.units ?? []);
  const commandMove = vi.fn();
  const commandAttackMove = vi.fn();
  const commandAttack = vi.fn();
  const notifyEnemyApproaching = vi.fn();
  const eventsOnce = vi.fn();
  const eventsOff = vi.fn();

  const ctx = {
    state: { getSnapshot },
    entities: {
      getUnits: () => ({ getChildren: getUnitChildren }),
      getBuildings: () => ({ getChildren: getBuildingChildren }),
    },
    systems: {
      getUnitSystem: () => ({
        commandMove,
        commandAttackMove,
        commandAttack,
      }),
      getFeedbackSystem: () => ({
        addNotification: vi.fn(),
        notifyAITaunt: vi.fn(),
        notifyEnemyApproaching,
      }),
      getResearchManager: () => options.researchManager ?? null,
    },
    events: { emit: vi.fn(), on: vi.fn(), once: eventsOnce, off: eventsOff },
    scene: {},
  } as unknown as GameContext<MainScene>;

  const ai = new EnemyAISystem(ctx);
  getSnapshot.mockClear();
  getBuildingChildren.mockClear();
  getUnitChildren.mockClear();

  return {
    ai,
    getSnapshot,
    getBuildingChildren,
    getUnitChildren,
    commandAttack,
    commandAttackMove,
    notifyEnemyApproaching,
    eventsOnce,
    eventsOff,
  };
}

describe('EnemyAISystem hot-path performance guardrails', () => {
  it('hoists state.getSnapshot() to a single call on idle 60Hz update() frames', () => {
    const { ai, getSnapshot } = createHarness({});
    const internals = ai as unknown as {
      lastEconomyTick: number;
      lastBuildTick: number;
      lastRecruitTick: number;
      lastDefenseTick: number;
      lastAttackTick: number;
      lastThreatCheck: number;
      nextAttackTime: number;
      nextRaidTime: number;
    };
    internals.lastEconomyTick = 10_000;
    internals.lastBuildTick = 10_000;
    internals.lastRecruitTick = 10_000;
    internals.lastDefenseTick = 10_000;
    internals.lastAttackTick = 10_000;
    internals.lastThreatCheck = 10_000;
    internals.nextAttackTime = 200_000;
    internals.nextRaidTime = 200_000;

    ai.update(10_500, 16);

    expect(getSnapshot).toHaveBeenCalledTimes(1);
  });

  it('hoists state.getSnapshot() in tickEconomy() and skips world-building scan when AI has no Market or is not peaceful', () => {
    const { ai, getSnapshot, getBuildingChildren } = createHarness({
      peacefulMode: false,
      gameTime: 180_000,
      treatyLength: 60_000,
      worldBuildings: [makeMockBuilding(0, BuildingType.MARKET, 400, 400)],
    });
    const internals = ai as unknown as { tickEconomy: () => void };

    // No AI Market & not peaceful -> 1 snapshot call, 0 world building scans
    ai.buildings = [
      makeMockBuilding(1, BuildingType.LUMBER_CAMP, 200, 200) as unknown as Phaser.GameObjects.GameObject,
      makeMockBuilding(1, BuildingType.FARM, 240, 200) as unknown as Phaser.GameObjects.GameObject,
    ];
    internals.tickEconomy();

    expect(getSnapshot).toHaveBeenCalledTimes(1);
    expect(getBuildingChildren).not.toHaveBeenCalled();

    // Add AI Market + Cathedral in peaceful mode -> scans world buildings once and awards cathedral-boosted trade gold
    const peacefulHarness = createHarness({
      peacefulMode: true,
      worldBuildings: [makeMockBuilding(0, BuildingType.MARKET, 400, 400)],
    });
    const peacefulInternals = peacefulHarness.ai as unknown as { tickEconomy: () => void };
    peacefulHarness.ai.buildings = [
      makeMockBuilding(1, BuildingType.MARKET, 200, 200) as unknown as Phaser.GameObjects.GameObject,
      makeMockBuilding(1, BuildingType.CATHEDRAL, 260, 200) as unknown as Phaser.GameObjects.GameObject,
    ];
    const goldBefore = peacefulHarness.ai.resources.gold;
    peacefulInternals.tickEconomy();

    expect(peacefulHarness.getSnapshot).toHaveBeenCalledTimes(1);
    expect(peacefulHarness.getBuildingChildren).toHaveBeenCalledTimes(1);
    expect(peacefulHarness.ai.resources.gold).toBeGreaterThanOrEqual(
      goldBefore + TRADE_INCOME * CATHEDRAL_TRADE_BONUS_MULTIPLIER,
    );
  });

  it('scans world buildings only once in findBestAttackTarget() while preserving exact target priority order', () => {
    const tc = makeMockBuilding(0, BuildingType.TOWN_CENTER, 1000, 1000);
    const farBarracks = makeMockBuilding(0, BuildingType.BARRACKS, 900, 900);
    const nearBarracks = makeMockBuilding(0, BuildingType.BARRACKS, 300, 300);
    const house = makeMockBuilding(0, BuildingType.HOUSE, 250, 250);
    const playerUnit = makeMockUnit(0, UnitType.PIKESMAN, 350, 350);

    // Priority 1: Town Center beats everything in a single building pass
    const h1 = createHarness({ worldBuildings: [house, farBarracks, nearBarracks, tc] });
    h1.ai.baseX = 200;
    h1.ai.baseY = 200;
    const find1 = (h1.ai as unknown as { findBestAttackTarget: () => unknown }).findBestAttackTarget();
    expect(find1).toBe(tc);
    expect(h1.getBuildingChildren).toHaveBeenCalledTimes(1);

    // Priority 2: Nearest Barracks when no live TC
    const h2 = createHarness({ worldBuildings: [house, farBarracks, nearBarracks] });
    h2.ai.baseX = 200;
    h2.ai.baseY = 200;
    const find2 = (h2.ai as unknown as { findBestAttackTarget: () => unknown }).findBestAttackTarget();
    expect(find2).toBe(nearBarracks);
    expect(h2.getBuildingChildren).toHaveBeenCalledTimes(1);

    // Priority 3: Nearest enemy unit when no TC or Barracks
    const h3 = createHarness({ worldBuildings: [house], units: [playerUnit] });
    h3.ai.baseX = 200;
    h3.ai.baseY = 200;
    (h3.ai as unknown as { refreshMilitaryCache: () => void }).refreshMilitaryCache();
    const find3 = (h3.ai as unknown as { findBestAttackTarget: () => unknown }).findBestAttackTarget();
    expect(find3).toBe(playerUnit);
    expect(h3.getBuildingChildren).toHaveBeenCalledTimes(1);

    // Priority 4: Any remaining player building when no TC, Barracks, or units
    const h4 = createHarness({ worldBuildings: [house], units: [] });
    const find4 = (h4.ai as unknown as { findBestAttackTarget: () => unknown }).findBestAttackTarget();
    expect(find4).toBe(house);
    expect(h4.getBuildingChildren).toHaveBeenCalledTimes(1);
  });

  it('reuses military cache array instances in place across refreshMilitaryCache() calls', () => {
    const units = [
      makeMockUnit(1, UnitType.PIKESMAN, 200, 200),
      makeMockUnit(0, UnitType.ARCHER, 600, 600),
    ];
    const { ai } = createHarness({ units });
    const internals = ai as unknown as {
      myMilitaryCache: MockUnit[];
      enemyUnitCache: MockUnit[];
      refreshMilitaryCache: () => void;
    };
    const myRef = internals.myMilitaryCache;
    const enemyRef = internals.enemyUnitCache;

    internals.refreshMilitaryCache();
    internals.refreshMilitaryCache();

    expect(internals.myMilitaryCache).toBe(myRef);
    expect(internals.enemyUnitCache).toBe(enemyRef);
    expect(internals.myMilitaryCache).toHaveLength(1);
    expect(internals.enemyUnitCache).toHaveLength(1);
  });

  it('evaluates only unlocked ages in highest-age-first order in tryResearchTech()', () => {
    const allTechs = Object.values(TECH_DEFS);
    const villageTech = allTechs.find((t) => t.requiredAge === Age.VILLAGE);
    const townTech = allTechs.find((t) => t.requiredAge === Age.TOWN);
    const cityTech = allTechs.find((t) => t.requiredAge === Age.CITY_STATE);
    expect(villageTech).toBeDefined();
    expect(townTech).toBeDefined();
    expect(cityTech).toBeDefined();

    // Case 1: In Age.VILLAGE, AI must skip Town/City-State techs and start a Village tech
    const villageTryStart = vi.fn((..._args: unknown[]) => ({ ok: true }));
    const hVillage = createHarness({
      researchManager: {
        getActive: () => null,
        isCompleted: () => false,
        tryStart: villageTryStart,
      },
    });
    hVillage.ai.resources = { wood: 9999, food: 9999, gold: 9999 };
    const villageInternals = hVillage.ai as unknown as {
      aiCurrentAge: Age;
      tryResearchTech: () => void;
    };
    villageInternals.aiCurrentAge = Age.VILLAGE;
    villageInternals.tryResearchTech();

    expect(villageTryStart).toHaveBeenCalledTimes(1);
    const startedVillageTechId = villageTryStart.mock.calls[0][1] as string;
    expect(TECH_DEFS[startedVillageTechId as keyof typeof TECH_DEFS].requiredAge).toBe(Age.VILLAGE);

    // Case 2: In Age.CITY_STATE with all City-State techs completed, AI falls back to unlocked Town/Village techs
    const cityTryStart = vi.fn((..._args: unknown[]) => ({ ok: true }));
    const hCity = createHarness({
      researchManager: {
        getActive: () => null,
        isCompleted: (_owner: number, techId: string) =>
          TECH_DEFS[techId as keyof typeof TECH_DEFS].requiredAge === Age.CITY_STATE,
        tryStart: cityTryStart,
      },
    });
    hCity.ai.resources = { wood: 9999, food: 9999, gold: 9999 };
    const cityInternals = hCity.ai as unknown as {
      aiCurrentAge: Age;
      tryResearchTech: () => void;
    };
    cityInternals.aiCurrentAge = Age.CITY_STATE;
    cityInternals.tryResearchTech();

    expect(cityTryStart).toHaveBeenCalledTimes(1);
    const startedFallbackTechId = cityTryStart.mock.calls[0][1] as string;
    expect(TECH_DEFS[startedFallbackTechId as keyof typeof TECH_DEFS].requiredAge).toBe(Age.TOWN);
  });

  it('skips inactive (active === false) units and buildings across cache, target, and threat scans', () => {
    const inactiveSoldier = { ...makeMockUnit(1, UnitType.PIKESMAN, 200, 200), active: false };
    const activeSoldier = makeMockUnit(1, UnitType.PIKESMAN, 220, 220);
    const inactiveTC = { ...makeMockBuilding(0, BuildingType.TOWN_CENTER, 210, 210), active: false };
    const activeHouse = makeMockBuilding(0, BuildingType.HOUSE, 800, 800);

    const { ai, notifyEnemyApproaching } = createHarness({
      units: [inactiveSoldier, activeSoldier],
      worldBuildings: [inactiveTC, activeHouse],
    });
    const internals = ai as unknown as {
      myMilitaryCache: MockUnit[];
      refreshMilitaryCache: () => void;
      findBestAttackTarget: () => unknown;
      checkPlayerThreats: () => void;
    };

    internals.refreshMilitaryCache();
    expect(internals.myMilitaryCache).toEqual([activeSoldier]);

    // Inactive TC must be ignored so target falls through to active house, and threat check ignores inactive TC
    expect(internals.findBestAttackTarget()).toBe(activeHouse);
    internals.checkPlayerThreats();
    expect(notifyEnemyApproaching).not.toHaveBeenCalled();
  });

  it('reuses idleTroopsScratch across tickAttack() dispatches', () => {
    const soldiers = Array.from({ length: 12 }, (_, i) =>
      makeMockUnit(1, UnitType.PIKESMAN, 200 + i * 10, 200),
    );
    const targetTC = makeMockBuilding(0, BuildingType.TOWN_CENTER, 1000, 1000);
    const { ai, commandAttack } = createHarness({
      units: soldiers,
      worldBuildings: [targetTC],
    });
    const internals = ai as unknown as {
      refreshMilitaryCache: () => void;
      tickAttack: () => void;
      idleTroopsScratch: MockUnit[];
    };
    const scratchRef = internals.idleTroopsScratch;
    internals.refreshMilitaryCache();
    internals.tickAttack();
    internals.tickAttack();

    expect(commandAttack).toHaveBeenCalledTimes(2);
    expect(commandAttack.mock.calls[0][0]).toBe(scratchRef);
    expect(commandAttack.mock.calls[1][0]).toBe(scratchRef);
  });

  it('wires SHUTDOWN teardown idempotently and guards update()/tickLivingCityRaid() after destroy()', () => {
    const units = [makeMockUnit(1, UnitType.PIKESMAN, 200, 200)];
    const { ai, getSnapshot, eventsOnce, eventsOff } = createHarness({ units });
    expect(eventsOnce).toHaveBeenCalledWith('shutdown', expect.any(Function));

    const internals = ai as unknown as {
      myMilitaryCache: MockUnit[];
      enemyUnitCache: MockUnit[];
      attackTarget: unknown;
      refreshMilitaryCache: () => void;
    };
    ai.buildings = [makeMockBuilding(1, BuildingType.FARM, 200, 200) as unknown as Phaser.GameObjects.GameObject];
    internals.refreshMilitaryCache();
    internals.attackTarget = makeMockBuilding(0, BuildingType.TOWN_CENTER, 900, 900);

    // Triggering SHUTDOWN callback invokes destroy(); repeated destroy() is idempotent
    const shutdownHandler = eventsOnce.mock.calls[0][1] as () => void;
    shutdownHandler();
    ai.destroy();

    expect(eventsOff).toHaveBeenCalledTimes(1);
    expect(ai.buildings).toHaveLength(0);
    expect(internals.myMilitaryCache).toHaveLength(0);
    expect(internals.enemyUnitCache).toHaveLength(0);
    expect(internals.attackTarget).toBeNull();

    // Post-destroy update() and tickLivingCityRaid() are no-ops
    getSnapshot.mockClear();
    ai.update(50_000, 16);
    expect(ai.tickLivingCityRaid(200_000)).toBeNull();
    expect(getSnapshot).not.toHaveBeenCalled();
  });
});
