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
import { DISTRICT_EVENTS, EmergentDistrictSystem } from './EmergentDistrictSystem';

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

function makeHarness(buildings: any[] = [], gameTime = 0) {
  const gameListeners = new Map<string, Set<(...args: any[]) => void>>();
  const emitted: Array<{ event: string; payload: any }> = [];
  const notifications: Array<{ text: string; severity: string }> = [];
  const centerOn = vi.fn();
  const createdLabels: any[] = [];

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
    units: { getChildren: () => [] },
    cameras: { main: { zoom: 1, centerOn } },
    terrainSystem: { getHeightAt: () => 0 },
    feedbackSystem: {
      addNotification: (text: string, severity: string) => {
        notifications.push({ text, severity });
      },
    },
    add: {
      text: vi.fn(() => {
        const label: any = {
          text: '',
          visible: true,
          alpha: 1,
          x: 0,
          y: 0,
          depth: 0,
          setOrigin() { return label; },
          setText(t: string) { label.text = t; return label; },
          setColor() { return label; },
          setPosition(x: number, y: number) { label.x = x; label.y = y; return label; },
          setDepth(d: number) { label.depth = d; return label; },
          setAlpha(a: number) { label.alpha = a; return label; },
          setVisible(v: boolean) { label.visible = v; return label; },
          destroy: vi.fn(),
        };
        createdLabels.push(label);
        return label;
      }),
    },
  };

  const system = new EmergentDistrictSystem(scene);
  return { scene, system, emitted, notifications, centerOn, createdLabels };
}

describe('EmergentDistrictSystem (Living City Phase 6 #458)', () => {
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
});
