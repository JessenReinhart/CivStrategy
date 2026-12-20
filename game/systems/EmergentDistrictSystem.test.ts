/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scenes: {
      Events: {
        UPDATE: 'update',
        SHUTDOWN: 'shutdown',
      },
    },
  },
}));

import { BuildingType } from '../../types';
import { toIsoElev } from '../utils/iso';
import {
  DISTRICT_EVENTS,
  EmergentDistrictSystem,
  formatSettlementWorldLabel,
} from './EmergentDistrictSystem';

function makeBuilding(type: BuildingType, x: number, y: number, hp = 100, maxHp = 100) {
  const data = new Map<string, unknown>([
    ['def', { type, maxHp }],
    ['owner', 0],
    ['hp', hp],
    ['maxHp', maxHp],
    ['assignedWorker', true],
  ]);
  return {
    x,
    y,
    active: true,
    getData: (key: string) => data.get(key),
  };
}

function makeUnit(owner: number, x: number, y: number, unitType = 'Cavalry') {
  const data = new Map<string, unknown>([
    ['owner', owner],
    ['unitType', unitType],
    ['hp', 100],
  ]);
  return {
    x,
    y,
    active: true,
    getData: (key: string) => data.get(key),
  };
}

function makeHarness(buildings: any[] = [], gameTime = 0, units: any[] = []) {
  const gameListeners = new Map<string, Set<(...args: any[]) => void>>();
  const emitted: Array<{ event: string; payload: any }> = [];
  const notifications: Array<{ text: string; severity: string; location?: { x: number; y: number } }> = [];
  const centerOn = vi.fn();
  const createdLabels: any[] = [];
  const createdGraphics: any[] = [];

  const scene: any = {
    gameTime,
    events: { on: vi.fn(), once: vi.fn(), off: vi.fn() },
    game: {
      events: {
        on: (ev: string, fn: (...args: any[]) => void) => {
          if (!gameListeners.has(ev)) gameListeners.set(ev, new Set());
          gameListeners.get(ev)!.add(fn);
        },
        off: (ev: string, fn: (...args: any[]) => void) => {
          gameListeners.get(ev)?.delete(fn);
        },
        emit: (ev: string, payload?: any) => {
          emitted.push({ event: ev, payload });
          gameListeners.get(ev)?.forEach((fn) => fn(payload));
        },
      },
    },
    buildings: { getChildren: () => buildings },
    units: { getChildren: () => units },
    cameras: { main: { zoom: 1, centerOn } },
    terrainSystem: { getHeightAt: () => 0 },
    feedbackSystem: {
      addNotification: (
        text: string,
        severity: string,
        _duration?: number,
        _personality?: string,
        _senderName?: string,
        location?: { x: number; y: number },
      ) => {
        notifications.push({ text, severity, location });
      },
    },
    add: {
      text: vi.fn(() => {
        const label: any = {
          text: '',
          color: '',
          visible: true,
          alpha: 1,
          x: 0,
          y: 0,
          depth: 0,
          setOrigin() { return label; },
          setText: vi.fn((t: string) => { label.text = t; return label; }),
          setColor: vi.fn((c: string) => { label.color = c; return label; }),
          setPosition: vi.fn((x: number, y: number) => { label.x = x; label.y = y; return label; }),
          setDepth: vi.fn((d: number) => { label.depth = d; return label; }),
          setAlpha: vi.fn((a: number) => { label.alpha = a; return label; }),
          setVisible: vi.fn((v: boolean) => { label.visible = v; return label; }),
          destroy: vi.fn(),
        };
        createdLabels.push(label);
        return label;
      }),
      graphics: vi.fn(() => {
        const g: any = {
          depth: 0,
          visible: true,
          clear: vi.fn(() => g),
          setDepth: vi.fn((d: number) => { g.depth = d; return g; }),
          setVisible: vi.fn((v: boolean) => { g.visible = v; return g; }),
          fillStyle: vi.fn(() => g),
          fillEllipse: vi.fn(() => g),
          lineStyle: vi.fn(() => g),
          strokeEllipse: vi.fn(() => g),
          lineBetween: vi.fn(() => g),
          destroy: vi.fn(),
        };
        createdGraphics.push(g);
        return g;
      }),
    },
  };

  const system = new EmergentDistrictSystem(scene);
  return { scene, system, emitted, notifications, centerOn, createdLabels, createdGraphics };
}

describe('EmergentDistrictSystem (Living City Phase 6/7 #458, #484)', () => {
  it('computes districts, supports player renaming, and focuses camera on demand', () => {
    const buildings = [
      makeBuilding(BuildingType.TOWN_CENTER, 400, 400),
      makeBuilding(BuildingType.HOUSE, 460, 420),
      makeBuilding(BuildingType.MARKET, 950, 400),
      makeBuilding(BuildingType.MARKET, 1020, 410),
    ];
    const { scene, system, centerOn, createdLabels } = makeHarness(buildings, 1000);

    system.recompute();
    expect(system.getDistricts()).toHaveLength(2);
    expect(system.getDistrictNameAt(980, 405)).toBe('East Market District');
    expect(createdLabels).toHaveLength(2);

    const marketId = system.getDistricts().find((d) => d.archetype === 'market')!.id;
    scene.game.events.emit(DISTRICT_EVENTS.RENAME, { id: marketId, name: 'Grand Bazaar' });
    expect(system.getDistrictNameAt(980, 405)).toBe('Grand Bazaar');

    scene.game.events.emit(DISTRICT_EVENTS.FOCUS_DISTRICT, marketId);
    expect(centerOn).toHaveBeenCalledTimes(1);

    scene.game.events.emit(DISTRICT_EVENTS.TOGGLE_LABELS, false);
    expect(system.areLabelsVisible()).toBe(false);
    expect(createdLabels.every((l) => l.visible === false)).toBe(true);

    system.destroy();
    expect(createdLabels[0].destroy).toHaveBeenCalledTimes(1);
  });

  it('announces newly formed districts after the initial baseline grace window', () => {
    const buildings = [
      makeBuilding(BuildingType.TOWN_CENTER, 400, 400),
      makeBuilding(BuildingType.HOUSE, 460, 420),
    ];
    const { scene, system, notifications } = makeHarness(buildings, 0);

    // Initial baseline at game start does not spam notifications.
    system.recompute();
    expect(notifications).toHaveLength(0);

    // Later in the match, building a northern farm cluster triggers a district notification.
    scene.gameTime = 12000;
    buildings.push(
      makeBuilding(BuildingType.FARM, 400, 40),
      makeBuilding(BuildingType.FARM, 450, 50),
    );
    system.recompute();

    expect(notifications).toHaveLength(1);
    expect(notifications[0].text).toContain('North Farmlands');
  });

  it('exposes realm settlements and persists custom district names across save/reload hooks', () => {
    const buildings = [
      makeBuilding(BuildingType.TOWN_CENTER, 400, 400),
      makeBuilding(BuildingType.HOUSE, 460, 420),
      makeBuilding(BuildingType.CASTLE, 1500, 400),
    ];
    const { scene, system, centerOn } = makeHarness(buildings, 1000);
    system.recompute();

    const realm = system.getRealmOverview();
    expect(realm.settlements).toHaveLength(2);
    expect(realm.satelliteCount).toBe(1);
    const fort = realm.settlements.find((s) => s.role === 'fort')!;
    expect(fort.name).toBe('East Border Fort');

    scene.game.events.emit(DISTRICT_EVENTS.FOCUS_SETTLEMENT, fort.id);
    expect(centerOn).toHaveBeenCalledTimes(1);

    const civicId = system.getDistricts()[0].id;
    system.renameDistrict(civicId, 'Imperial Forum');
    const savedNames = system.getCustomNames();
    expect(savedNames[civicId]).toBe('Imperial Forum');

    // Simulate reload into a fresh system instance
    const reloaded = makeHarness(buildings, 1000);
    reloaded.system.restoreCustomNames(savedNames);
    expect(reloaded.system.getDistricts()[0].name).toBe('Imperial Forum');

    system.destroy();
    reloaded.system.destroy();
  });

  it('renders pooled world-space banners for satellite settlements with zoom fade, toggle, and cleanup', () => {
    const buildings = [
      makeBuilding(BuildingType.TOWN_CENTER, 400, 400),
      makeBuilding(BuildingType.HOUSE, 460, 420),
      makeBuilding(BuildingType.CASTLE, 1500, 400),
    ];
    const { scene, system, createdLabels } = makeHarness(buildings, 1000);

    system.recompute();
    // 1 district label (Civic Quarter) + 1 satellite settlement banner (East Border Fort)
    expect(createdLabels).toHaveLength(2);
    const satBanner = createdLabels[1];
    expect(satBanner.text).toContain('♜ East Border Fort');
    expect(satBanner.visible).toBe(true);

    // Strategic zoom boosts banner readability; close micro zoom fades it gently
    scene.cameras.main.zoom = 0.6;
    system.update(16);
    expect(satBanner.alpha).toBeCloseTo(0.96, 2);

    scene.cameras.main.zoom = 1.7;
    system.update(16);
    expect(satBanner.alpha).toBeCloseTo(0.25, 2);

    // Toggling labels hides both district and satellite banners
    system.setLabelsVisible(false);
    expect(satBanner.visible).toBe(false);

    system.destroy();
    expect(satBanner.destroy).toHaveBeenCalledTimes(1);
  });

  it('offsets satellite banners cleanly above overlapping district labels', () => {
    const buildings = [
      makeBuilding(BuildingType.TOWN_CENTER, 400, 400),
      makeBuilding(BuildingType.HOUSE, 460, 420),
      // Outlying farm cluster creates both a district label and a farming satellite settlement at the same centroid
      makeBuilding(BuildingType.FARM, 1600, 400),
      makeBuilding(BuildingType.FARM, 1650, 410),
    ];
    const { system, createdLabels } = makeHarness(buildings, 1000);
    system.recompute();

    const farmDistrictLabel = createdLabels.find((l) => l.text.includes('Farmlands'));
    const farmSettlementBanner = createdLabels.find((l) => l.text.includes('🌾'));
    expect(farmDistrictLabel).toBeDefined();
    expect(farmSettlementBanner).toBeDefined();
    expect(farmSettlementBanner.y).toBeLessThan(farmDistrictLabel.y - 20);

    system.destroy();
  });

  it('announces newly founded satellite settlements and throttles under-attack alerts', () => {
    const buildings = [
      makeBuilding(BuildingType.TOWN_CENTER, 400, 400),
      makeBuilding(BuildingType.HOUSE, 460, 420),
    ];
    const units: any[] = [];
    const { scene, system, notifications } = makeHarness(buildings, 0, units);

    system.recompute();
    expect(notifications).toHaveLength(0);

    // Found a satellite fort after the grace period
    scene.gameTime = 15_000;
    buildings.push(makeBuilding(BuildingType.CASTLE, 1500, 400));
    system.recompute();

    const founded = notifications.find((n) => n.text.includes('New settlement founded: East Border Fort'));
    expect(founded).toBeDefined();
    expect(founded?.location).toEqual({ x: 1500, y: 400 });

    // Enemy raider arrives at the satellite fort -> triggers warning alert
    scene.gameTime = 20_000;
    units.push(makeUnit(1, 1510, 410));
    system.recompute();

    const attackAlerts = notifications.filter((n) => n.text === 'East Border Fort is under attack!');
    expect(attackAlerts).toHaveLength(1);
    expect(attackAlerts[0].severity).toBe('warning');
    expect(attackAlerts[0].location).toEqual({ x: 1500, y: 400 });

    // Repeated recompute within cooldown does not spam duplicate attack alerts
    scene.gameTime = 22_000;
    system.recompute();
    expect(notifications.filter((n) => n.text === 'East Border Fort is under attack!')).toHaveLength(1);

    system.destroy();
  });

  it('formats settlement world labels with role glyphs and crisis badges', () => {
    expect(formatSettlementWorldLabel({ name: 'South Port', role: 'port', status: 'connected' })).toBe('⚓ South Port');
    expect(formatSettlementWorldLabel({ name: 'North Mine', role: 'mining_settlement', status: 'raided' })).toBe('⛏ North Mine ⚠');
    expect(formatSettlementWorldLabel({ name: 'East Fort', role: 'fort', status: 'under_attack' })).toBe('♜ East Fort ⚔');
    expect(formatSettlementWorldLabel({ name: 'West Hamlet', role: 'satellite_village', status: 'isolated' })).toBe('⚑ West Hamlet ◌');
  });

  it('caches thriving district bonuses, prefixes thriving world labels with ✦, and drops bonuses during a raid', () => {
    const buildings = [
      makeBuilding(BuildingType.MARKET, 500, 500),
      makeBuilding(BuildingType.MARKET, 560, 510),
      makeBuilding(BuildingType.MARKET, 530, 550),
    ];
    const units: any[] = [];
    const { scene, system, createdLabels } = makeHarness(buildings, 1000, units);
    const snapshots: any[] = [];
    scene.game.events.on(DISTRICT_EVENTS.SNAPSHOT, (snap: any) => snapshots.push(snap));

    system.recompute();

    expect(system.getDistrictBonuses().thrivingCount).toBe(1);
    expect(system.getDistrictBonuses().goldBonusPerTick).toBe(2);
    expect(snapshots[snapshots.length - 1]?.bonuses?.goldBonusPerTick).toBe(2);
    expect(createdLabels[0]?.text).toContain('✦ ');

    // Enemy raiding unit enters the Market District -> under_attack pauses the bonus
    units.push({
      x: 540,
      y: 520,
      active: true,
      getData: (k: string) => (k === 'owner' ? 1 : k === 'hp' ? 100 : k === 'unitType' ? 'Hoplite' : undefined),
    });
    system.recompute();

    expect(system.getDistrictBonuses().thrivingCount).toBe(0);
    expect(system.getDistrictBonuses().disruptedCount).toBe(1);
    expect(system.getDistrictBonuses().goldBonusPerTick).toBe(0);
    expect(createdLabels[0]?.text).toContain('⚔ ');

    system.destroy();
  });

  it('caches realm satellite bonuses and drops them when a satellite is attacked', () => {
    const buildings = [
      makeBuilding(BuildingType.TOWN_CENTER, 400, 400),
      makeBuilding(BuildingType.HOUSE, 460, 420),
      makeBuilding(BuildingType.FARM, 1200, 400),
      makeBuilding(BuildingType.FARM, 1260, 420),
    ];
    const units: any[] = [];
    const { scene, system } = makeHarness(buildings, 1000, units);
    const snapshots: any[] = [];
    scene.game.events.on(DISTRICT_EVENTS.SNAPSHOT, (snap: any) => snapshots.push(snap));

    system.recompute();

    expect(system.getRealmBonuses().activeSatelliteCount).toBe(1);
    expect(system.getRealmBonuses().foodBonusPerTick).toBe(2);
    expect(snapshots[snapshots.length - 1]?.realmBonuses?.foodBonusPerTick).toBe(2);

    // Enemy raiding unit threatens the Farming Settlement -> bonus suspends immediately
    units.push({
      x: 1230,
      y: 410,
      active: true,
      getData: (k: string) => (k === 'owner' ? 1 : k === 'hp' ? 100 : k === 'unitType' ? 'Hoplite' : undefined),
    });
    system.recompute();

    expect(system.getRealmBonuses().activeSatelliteCount).toBe(0);
    expect(system.getRealmBonuses().disruptedSatelliteCount).toBe(1);
    expect(system.getRealmBonuses().foodBonusPerTick).toBe(0);

    system.destroy();
  });

  it('exposes urban district combat modifiers that hold during raids, collapse under heavy damage, and restore on repair', () => {
    const hpState = { b1: 400, b2: 400 };
    const buildings = [
      {
        x: 500,
        y: 500,
        active: true,
        getData: (k: string) =>
          k === 'def'
            ? { type: BuildingType.BARRACKS }
            : k === 'owner'
              ? 0
              : k === 'hp'
                ? hpState.b1
                : k === 'maxHp'
                  ? 400
                  : undefined,
      },
      {
        x: 570,
        y: 520,
        active: true,
        getData: (k: string) =>
          k === 'def'
            ? { type: BuildingType.CASTLE }
            : k === 'owner'
              ? 0
              : k === 'hp'
                ? hpState.b2
                : k === 'maxHp'
                  ? 400
                  : undefined,
      },
    ];
    const units: any[] = [];
    const { system } = makeHarness(buildings, 1000, units);

    system.recompute();
    const intact = system.getCombatModifiersAt(535, 510, 0);
    expect(intact.archetype).toBe('military');
    expect(intact.defenseBonus).toBe(0.2);
    expect(system.getCombatModifiersAt(535, 510, 1).defenseBonus).toBe(0);

    // Raiders enter the Military Quarter while buildings remain intact -> defense holds
    units.push({
      x: 540,
      y: 515,
      active: true,
      getData: (k: string) => (k === 'owner' ? 1 : k === 'hp' ? 100 : undefined),
    });
    system.recompute();
    expect(system.getCombatModifiersAt(535, 510, 0).defenseBonus).toBe(0.2);

    // Heavy siege damage drops avgHpRatio below 0.75 -> tactical cover collapses
    hpState.b1 = 200;
    hpState.b2 = 240;
    system.recompute();
    expect(system.getCombatModifiersAt(535, 510, 0).defenseBonus).toBe(0);

    // Repairing back above 75% restores tactical cover
    hpState.b1 = 360;
    hpState.b2 = 380;
    system.recompute();
    expect(system.getCombatModifiersAt(535, 510, 0).defenseBonus).toBe(0.2);

    system.destroy();
  });

  it('renders a single pooled ground overlay for district rings, satellite control borders, and dashed supply routes', () => {
    const buildings = [
      makeBuilding(BuildingType.TOWN_CENTER, 400, 400),
      makeBuilding(BuildingType.HOUSE, 460, 420),
      makeBuilding(BuildingType.CASTLE, 1500, 400),
    ];
    const { scene, system, createdGraphics } = makeHarness(buildings, 1000);

    system.recompute();
    expect(createdGraphics).toHaveLength(1);
    const overlay = createdGraphics[0];
    expect(overlay.depth).toBeCloseTo(-9998.35, 2);
    expect(overlay.visible).toBe(true);
    // 1 district ring + 1 satellite control ring = 2 filled ellipses, >= 2 stroked ellipses, and dashed supply segments
    expect(overlay.fillEllipse).toHaveBeenCalledTimes(2);
    expect(overlay.strokeEllipse.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(overlay.lineBetween.mock.calls.length).toBeGreaterThan(0);

    // Peaceful steady state: sub-second updates perform ZERO redundant redraws
    const clearCallsAfterRecompute = overlay.clear.mock.calls.length;
    system.update(16);
    system.update(16);
    system.update(16);
    expect(overlay.clear.mock.calls.length).toBe(clearCallsAfterRecompute);

    // Camera zoom change triggers a single clean opacity redraw
    scene.cameras.main.zoom = 0.65;
    system.update(16);
    expect(overlay.clear.mock.calls.length).toBe(clearCallsAfterRecompute + 1);

    // Toggling labels hides & clears the ground overlay; destroy cleans it up
    system.setLabelsVisible(false);
    expect(overlay.visible).toBe(false);

    system.destroy();
    expect(overlay.destroy).toHaveBeenCalledTimes(1);
  });

  it('throttles warning pulse redraws when a district is under attack', () => {
    const buildings = [
      makeBuilding(BuildingType.TOWN_CENTER, 400, 400),
      makeBuilding(BuildingType.HOUSE, 460, 420),
    ];
    const enemies = [makeUnit(1, 430, 410)];
    const { system, createdGraphics } = makeHarness(buildings, 1000, enemies);

    system.recompute();
    const overlay = createdGraphics[0];
    const baseClears = overlay.clear.mock.calls.length;

    // 50ms < 100ms pulse cadence -> no redraw yet
    system.update(50);
    expect(overlay.clear.mock.calls.length).toBe(baseClears);

    // Another 60ms crosses 100ms cadence -> exactly one pulse redraw
    system.update(60);
    expect(overlay.clear.mock.calls.length).toBe(baseClears + 1);

    system.destroy();
  });

  it('pans camera to regional supply route midpoint via FOCUS_ROUTE and cleans up listener on destroy (#629)', () => {
    const buildings = [
      makeBuilding(BuildingType.TOWN_CENTER, 400, 400),
      makeBuilding(BuildingType.HOUSE, 460, 420),
      makeBuilding(BuildingType.CASTLE, 1600, 800),
    ];
    const { scene, system } = makeHarness(buildings, 1000);
    system.recompute();

    const routes = system.getRealmOverview().regionalRoutes;
    expect(routes.length).toBeGreaterThanOrEqual(1);
    const route = routes[0];

    scene.game.events.emit(DISTRICT_EVENTS.FOCUS_ROUTE, route.id);

    const midX = (route.fromX + route.toX) / 2;
    const midY = (route.fromY + route.toY) / 2;
    const expectedIso = toIsoElev(midX, midY, 0);
    expect(scene.cameras.main.centerOn).toHaveBeenCalledWith(expectedIso.x, expectedIso.y);
    expect(system.focusRoute('nonexistent-route')).toBe(false);

    system.destroy();
    scene.cameras.main.centerOn.mockClear();
    scene.game.events.emit(DISTRICT_EVENTS.FOCUS_ROUTE, route.id);
    expect(scene.cameras.main.centerOn).not.toHaveBeenCalled();
  });

  it('publishes convoySecurity telemetry, pans focusRoute to active ambush coordinates, and handles FOCUS_AMBUSH (#664)', () => {
    const buildings = [
      makeBuilding(BuildingType.TOWN_CENTER, 400, 400),
      makeBuilding(BuildingType.HOUSE, 460, 420),
      makeBuilding(BuildingType.CASTLE, 1600, 800),
    ];
    const { scene, system } = makeHarness(buildings, 1000);
    system.recompute();
    const route = system.getRealmOverview().regionalRoutes[0];
    expect(route).toBeDefined();

    // Attach mock logistics system exposing live player escort + ambush site
    (scene as unknown as Record<string, unknown>).logisticsCartSystem = {
      getDisruptedRouteIds: () => new Set<string>([route.id]),
      getActiveCartSnapshots: () => [
        { routeId: 'local-1', owner: 0, cargo: 'food', x: 500, y: 500, progress: 0.5, returning: false, escorted: true, escortCount: 2 },
        { routeId: 'enemy-1', owner: 1, cargo: 'wood', x: 900, y: 900, progress: 0.5, returning: false, escorted: true, escortCount: 1 },
      ],
      getActiveAmbushSites: () => [
        { routeId: route.id, owner: 0, x: 910, y: 610, isRegional: true, remainingMs: 5500 },
        { routeId: 'enemy-ambush', owner: 1, x: 100, y: 100, isRegional: false, remainingMs: 5500 },
      ],
    };

    const snapshots: Array<{ convoySecurity?: { activeConvoys: number; escortedConvoys: number; activeAmbushes: Array<{ routeId: string }> } }> = [];
    scene.game.events.on(DISTRICT_EVENTS.SNAPSHOT, (snap: { convoySecurity?: { activeConvoys: number; escortedConvoys: number; activeAmbushes: Array<{ routeId: string }> } }) => {
      snapshots.push(snap);
    });

    system.recompute();

    const latest = snapshots[snapshots.length - 1];
    expect(latest.convoySecurity?.activeConvoys).toBe(1);
    expect(latest.convoySecurity?.escortedConvoys).toBe(1);
    expect(latest.convoySecurity?.activeAmbushes).toHaveLength(1);
    expect(latest.convoySecurity?.activeAmbushes[0].routeId).toBe(route.id);

    // focusRoute should jump to exact ambush coordinates (910, 610) rather than generic midpoint
    scene.cameras.main.centerOn.mockClear();
    scene.game.events.emit(DISTRICT_EVENTS.FOCUS_ROUTE, route.id);
    const ambushIso = toIsoElev(910, 610, 0);
    expect(scene.cameras.main.centerOn).toHaveBeenCalledWith(ambushIso.x, ambushIso.y);

    // FOCUS_AMBUSH pans directly to any ambush coordinate
    scene.cameras.main.centerOn.mockClear();
    scene.game.events.emit(DISTRICT_EVENTS.FOCUS_AMBUSH, { x: 520, y: 480 });
    const directIso = toIsoElev(520, 480, 0);
    expect(scene.cameras.main.centerOn).toHaveBeenCalledWith(directIso.x, directIso.y);

    system.destroy();
    scene.cameras.main.centerOn.mockClear();
    scene.game.events.emit(DISTRICT_EVENTS.FOCUS_AMBUSH, { x: 520, y: 480 });
    expect(scene.cameras.main.centerOn).not.toHaveBeenCalled();
  });

  it('deduplicates pooled label setText/setColor GPU uploads on unchanged recomputes (#723)', () => {
    const buildings = [
      makeBuilding(BuildingType.TOWN_CENTER, 400, 400),
      makeBuilding(BuildingType.HOUSE, 460, 420),
      makeBuilding(BuildingType.CASTLE, 1500, 400),
    ];
    const { system, createdLabels } = makeHarness(buildings, 1000);

    system.recompute();
    expect(createdLabels.length).toBeGreaterThanOrEqual(2);
    const districtLabel = createdLabels[0];
    const satelliteLabel = createdLabels[1];
    expect(districtLabel.setText).toHaveBeenCalledTimes(1);
    expect(districtLabel.setColor).toHaveBeenCalledTimes(1);
    expect(satelliteLabel.setText).toHaveBeenCalledTimes(1);

    // Repeating recompute with identical world state performs ZERO extra setText/setColor calls
    system.recompute();
    system.recompute();
    expect(districtLabel.setText).toHaveBeenCalledTimes(1);
    expect(districtLabel.setColor).toHaveBeenCalledTimes(1);
    expect(satelliteLabel.setText).toHaveBeenCalledTimes(1);
    expect(satelliteLabel.setColor).toHaveBeenCalledTimes(1);

    // Renaming the district updates its text immediately
    const districtId = system.getDistricts()[0].id;
    system.renameDistrict(districtId, 'Forum Quarter');
    expect(districtLabel.setText).toHaveBeenCalledTimes(2);
    expect(districtLabel.text).toContain('Forum Quarter');

    system.destroy();
  });

  it('caches 60Hz zoom alpha so steady-zoom frames perform zero setAlpha() calls (#723)', () => {
    const buildings = [
      makeBuilding(BuildingType.TOWN_CENTER, 400, 400),
      makeBuilding(BuildingType.HOUSE, 460, 420),
      makeBuilding(BuildingType.CASTLE, 1500, 400),
    ];
    const { scene, system, createdLabels } = makeHarness(buildings, 1000);

    system.recompute();
    const districtLabel = createdLabels[0];
    const satelliteLabel = createdLabels[1];
    districtLabel.setAlpha.mockClear();
    satelliteLabel.setAlpha.mockClear();

    // Steady zoom across 60Hz sub-second frames -> 0 setAlpha calls
    system.update(16);
    system.update(16);
    system.update(16);
    expect(districtLabel.setAlpha).toHaveBeenCalledTimes(0);
    expect(satelliteLabel.setAlpha).toHaveBeenCalledTimes(0);

    // Crossing zoom threshold (> 1.2) updates alpha exactly once
    scene.cameras.main.zoom = 1.35;
    system.update(16);
    expect(districtLabel.setAlpha).toHaveBeenCalledTimes(1);
    expect(satelliteLabel.setAlpha).toHaveBeenCalledTimes(1);

    // Staying at new zoom performs 0 further setAlpha calls
    system.update(16);
    expect(districtLabel.setAlpha).toHaveBeenCalledTimes(1);
    expect(satelliteLabel.setAlpha).toHaveBeenCalledTimes(1);

    system.destroy();
  });

  it('scans units in a single pass per recompute and skips allocating empty territory overlays (#723)', () => {
    const units = [makeUnit(0, 410, 410), makeUnit(1, 900, 900)];
    const { scene, system, createdGraphics } = makeHarness([], 1000, units);
    const getChildrenSpy = vi.spyOn(scene.units, 'getChildren');

    system.recompute();
    // Single-pass unit scan: getChildren called once (not twice for enemy + realm)
    expect(getChildrenSpy).toHaveBeenCalledTimes(1);
    // No districts, satellites, or regional routes -> zero Graphics objects allocated
    expect(createdGraphics).toHaveLength(0);

    system.update(16);
    expect(createdGraphics).toHaveLength(0);

    system.destroy();
  });
  it('skips redundant territory overlay redraws and HUD snapshot emissions on unchanged 1Hz recomputes (#821)', () => {
    const buildings = [
      makeBuilding(BuildingType.TOWN_CENTER, 400, 400),
      makeBuilding(BuildingType.HOUSE, 460, 420),
      makeBuilding(BuildingType.CASTLE, 1500, 400),
    ];
    const { scene, system, createdGraphics } = makeHarness(buildings, 1000);
    const snapshots: unknown[] = [];
    scene.game.events.on(DISTRICT_EVENTS.SNAPSHOT, (snap: unknown) => snapshots.push(snap));

    system.recompute();
    expect(snapshots).toHaveLength(1);
    expect(createdGraphics).toHaveLength(1);
    const g = createdGraphics[0];
    const initialClears = g.clear.mock.calls.length;

    // Repeated unchanged 1Hz recomputes emit 0 redundant snapshots and perform 0 overlay clears
    system.recompute();
    system.recompute();
    expect(snapshots).toHaveLength(1);
    expect(g.clear.mock.calls.length).toBe(initialClears);

    // Explicit REQUEST_SNAPSHOT always emits immediately
    scene.game.events.emit(DISTRICT_EVENTS.REQUEST_SNAPSHOT);
    expect(snapshots).toHaveLength(2);

    // restoreCustomNames forces a fresh recompute & snapshot even when names are unchanged
    system.restoreCustomNames(undefined);
    expect(snapshots).toHaveLength(3);

    system.destroy();
  });

  it('prefers smooth inputManager.focusCameraOn over cameras.main.centerOn for district, settlement, route, and ambush focus (#821)', () => {
    const buildings = [
      makeBuilding(BuildingType.TOWN_CENTER, 400, 400),
      makeBuilding(BuildingType.HOUSE, 460, 420),
      makeBuilding(BuildingType.MARKET, 430, 460),
      makeBuilding(BuildingType.FARM, 1400, 400),
      makeBuilding(BuildingType.FARM, 1460, 420),
    ];
    const { scene, system, centerOn } = makeHarness(buildings, 1000);
    const focusCameraOn = vi.fn();
    scene.inputManager = { focusCameraOn };

    system.recompute();
    const districtId = system.getDistricts()[0].id;
    const satellite = system.getRealmOverview().settlements.find((s) => s.role !== 'capital')!;
    const route = system.getRealmOverview().regionalRoutes[0];

    expect(system.focusDistrict(districtId)).toBe(true);
    expect(system.focusSettlement(satellite.id)).toBe(true);
    expect(system.focusRoute(route.id)).toBe(true);
    expect(system.focusAmbush(700, 500)).toBe(true);

    expect(focusCameraOn).toHaveBeenCalledTimes(4);
    expect(centerOn).not.toHaveBeenCalled();

    system.destroy();
  });

  it('guards non-finite deltas, corrupted building/unit coordinates, NaN zoom, and post-destroy mutations', () => {
    const validTc = makeBuilding(BuildingType.TOWN_CENTER, 400, 400);
    const validHouse = makeBuilding(BuildingType.HOUSE, 460, 420);
    const nanCoordBuilding = makeBuilding(BuildingType.MARKET, Number.NaN, 440);
    const nanHpBuilding = makeBuilding(BuildingType.FARM, 430, 460, Number.NaN, 100);
    const nanCoordEnemy = makeUnit(1, Number.NaN, 410);
    const nanHpEnemy = {
      x: 415,
      y: 415,
      active: true,
      getData: (key: string) => (key === 'owner' ? 1 : key === 'hp' ? Number.NaN : key === 'unitType' ? 'Cavalry' : undefined),
    };
    const { scene, system, createdLabels, createdGraphics, centerOn } = makeHarness(
      [validTc, validHouse, nanCoordBuilding, nanHpBuilding],
      1000,
      [nanCoordEnemy, nanHpEnemy],
    );

    const recomputeSpy = vi.spyOn(system, 'recompute');
    system.recompute();
    recomputeSpy.mockClear();

    // Corrupted buildings and units are ignored; valid district stays finite and calm
    const districts = system.getDistricts();
    expect(districts).toHaveLength(1);
    expect(Number.isFinite(districts[0].centroid.x)).toBe(true);
    expect(Number.isFinite(districts[0].centroid.y)).toBe(true);
    expect(districts[0].status).not.toBe('under_attack');

    // Non-finite delta does not poison updateAccumulator into 60Hz recompute spam
    system.update(Number.NaN);
    system.update(Number.POSITIVE_INFINITY);
    system.update(16);
    expect(recomputeSpy).not.toHaveBeenCalled();

    // Non-finite camera zoom falls back cleanly without poisoning label alpha
    scene.cameras.main.zoom = Number.NaN;
    system.update(16);
    for (const label of createdLabels) {
      expect(Number.isFinite(label.alpha)).toBe(true);
    }

    // Non-finite focus coordinates are rejected cleanly
    centerOn.mockClear();
    expect(system.focusAmbush(Number.NaN, 400)).toBe(false);
    expect(centerOn).not.toHaveBeenCalled();

    // Post-destroy mutations are safe no-ops and never re-allocate labels or overlays
    const districtId = districts[0].id;
    const labelsBeforeDestroy = createdLabels.length;
    const graphicsBeforeDestroy = createdGraphics.length;
    system.destroy();
    expect(system.renameDistrict(districtId, 'Ghost Quarter')).toBe(false);
    expect(system.renameSettlement('settlement_0', 'Ghost Town')).toBe(false);
    expect(system.focusDistrict(districtId)).toBe(false);
    system.setLabelsVisible(false);
    system.restoreCustomNames({ [districtId]: 'Restored' });
    system.restoreCustomSettlementNames({ settlement_0: 'Restored' });
    expect(createdLabels.length).toBe(labelsBeforeDestroy);
    expect(createdGraphics.length).toBe(graphicsBeforeDestroy);
  });

  it('guards prototype-key label formatting, NaN terrain heights, malformed rename/convoy payloads, and NaN/rewound gameTime', () => {
    expect(Object.isFrozen(DISTRICT_EVENTS)).toBe(true);

    // Prototype keys in role must fall back to default flag glyph instead of native Function strings
    const protoLabel = formatSettlementWorldLabel({
      name: 'Outpost',
      role: 'toString' as unknown as 'satellite_village',
      status: 'connected',
    });
    expect(protoLabel).toBe('⚑ Outpost');
    expect(protoLabel).not.toContain('function');

    const ctorLabel = formatSettlementWorldLabel({
      name: undefined as unknown as string,
      role: 'constructor' as unknown as 'satellite_village',
      status: 'raided',
    });
    expect(ctorLabel).toBe('⚑  ⚠');

    // NaN terrain height must never poison label positions/depths or territory overlay ellipses
    const buildings = [
      makeBuilding(BuildingType.TOWN_CENTER, 400, 400),
      makeBuilding(BuildingType.HOUSE, 460, 420),
      makeBuilding(BuildingType.CASTLE, 1500, 400),
    ];
    const { scene, system, createdLabels, createdGraphics } = makeHarness(buildings, Number.NaN);
    scene.terrainSystem = {
      getHeightAt: () => Number.NaN,
    };
    // Malformed convoy snapshots with missing routeId must not crash signature hashing
    scene.logisticsCartSystem = {
      getActiveCartSnapshots: () => [
        { owner: 0, escorted: true, routeId: undefined },
        { owner: 0, escorted: true, routeId: '' },
      ],
      getActiveAmbushSites: () => [
        { owner: 0, routeId: undefined, x: 500, y: 500, isRegional: true, remainingMs: 4000 },
      ],
    };

    expect(() => system.recompute()).not.toThrow();
    expect(createdLabels.length).toBeGreaterThanOrEqual(2);
    for (const label of createdLabels) {
      expect(Number.isFinite(label.x)).toBe(true);
      expect(Number.isFinite(label.y)).toBe(true);
      expect(Number.isFinite(label.depth)).toBe(true);
    }
    expect(createdGraphics.length).toBe(1);
    const ellipseCalls = createdGraphics[0].fillEllipse.mock.calls;
    expect(ellipseCalls.length).toBeGreaterThan(0);
    for (const [ex, ey] of ellipseCalls) {
      expect(Number.isFinite(ex)).toBe(true);
      expect(Number.isFinite(ey)).toBe(true);
    }

    // Non-string rename inputs and array restore payloads are rejected safely
    const districtId = system.getDistricts()[0].id;
    expect(system.renameDistrict(districtId, null as unknown as string)).toBe(false);
    expect(system.renameDistrict(null as unknown as string, 'Valid')).toBe(false);
    expect(system.renameSettlement('settlement_0', undefined as unknown as string)).toBe(false);
    expect(() => system.restoreCustomNames(['bad'] as unknown as Record<string, string>)).not.toThrow();
    expect(system.getCustomNames()).toEqual({});
    expect(() => system.restoreCustomSettlementNames(['bad'] as unknown as Record<string, string>)).not.toThrow();
    expect(system.getCustomSettlementNames()).toEqual({});

    system.destroy();
  });

});
