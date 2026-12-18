import { describe, it, expect } from 'vitest';
import { GameStateService, type GameStateSnapshot } from './GameStateService';

const initialState: GameStateSnapshot = {
  resources: { wood: 250, food: 300, gold: 150 },
  population: 0,
  maxPopulation: 10,
  happiness: 100,
  taxRate: 0,
  peacefulMode: false,
  treatyLength: 0,
  dominanceProgress: 0,
  playerTerritoryPercent: 0,
};

function makeService(dev = true): GameStateService {
  return new GameStateService(initialState, dev);
}

describe('GameStateService', () => {
  it('guards happiness into [0,100] and marks the key dirty', () => {
    const svc = makeService();
    svc.setHappiness(-5);
    expect(svc.getSnapshot().happiness).toBe(0);
    expect(svc.getDirtyKeys().has('happiness')).toBe(true);
    expect(svc.consumeDirty()).toContain('happiness');
    expect(svc.getDirtyKeys().size).toBe(0);

    svc.setHappiness(140);
    expect(svc.getSnapshot().happiness).toBe(100);
  });

  it('rejects negative population as an invariant in dev', () => {
    const svc = makeService();
    expect(() => svc.setPopulation(-1)).toThrow(/population cannot be negative/);
  });

  it('clamped population floors transient underflow to zero', () => {
    const svc = makeService();
    svc.setPopulationClamped(3);
    expect(svc.getSnapshot().population).toBe(3);
    svc.setPopulationClamped(-1);
    expect(svc.getSnapshot().population).toBe(0);
  });

  it('clamps tax rate to [0,5]', () => {
    const svc = makeService();
    svc.setTaxRate(99);
    expect(svc.getSnapshot().taxRate).toBe(5);
  });

  it('spends resources only when fully affordable', () => {
    const svc = makeService();
    expect(svc.spendResources({ wood: 999 })).toBe(false);
    expect(svc.getSnapshot().resources.wood).toBe(250);

    expect(svc.spendResources({ wood: 100, food: 50 })).toBe(true);
    expect(svc.getSnapshot().resources.wood).toBe(150);
    expect(svc.getSnapshot().resources.food).toBe(250);
  });

  it('rejects negative or non-finite spendResources amounts without minting resources', () => {
    const devSvc = makeService(true);
    expect(() => devSvc.spendResources({ gold: -100 })).toThrow(/spend amount cannot be negative/);
    expect(devSvc.getSnapshot().resources.gold).toBe(150);
    expect(() => devSvc.spendResources({ wood: Number.NaN })).toThrow(/must be finite/);

    const prodSvc = makeService(false);
    expect(prodSvc.spendResources({ gold: -100 })).toBe(false);
    expect(prodSvc.spendResources({ wood: Number.POSITIVE_INFINITY })).toBe(false);
    expect(prodSvc.getSnapshot().resources).toEqual({ wood: 250, food: 300, gold: 150 });
    expect(prodSvc.getDirtyKeys().size).toBe(0);
  });

  it('does not mark resources dirty on no-op spendResources or addResources calls', () => {
    const svc = makeService();
    svc.addResources({});
    svc.addResources({ wood: 0, food: 0, gold: 0 });
    expect(svc.getDirtyKeys().has('resources')).toBe(false);

    expect(svc.spendResources({})).toBe(true);
    expect(svc.spendResources({ wood: 0, gold: 0 })).toBe(true);
    expect(svc.getDirtyKeys().has('resources')).toBe(false);
  });

  it('addResources rejects negative totals as a dev invariant and stays atomic on failure', () => {
    const devSvc = makeService(true);
    expect(() => devSvc.addResources({ wood: 50, food: 25, gold: -200 })).toThrow(/cannot go negative/);
    expect(devSvc.getSnapshot().resources).toEqual({ wood: 250, food: 300, gold: 150 });
    expect(devSvc.getDirtyKeys().has('resources')).toBe(false);

    const prodSvc = makeService(false);
    prodSvc.addResources({ wood: 50, gold: -200 });
    prodSvc.addResources({ wood: 50, gold: Number.NaN });
    expect(prodSvc.getSnapshot().resources).toEqual({ wood: 250, food: 300, gold: 150 });
    expect(prodSvc.getDirtyKeys().has('resources')).toBe(false);
  });

  it('setResources validates atomically, rejects negatives, and skips dirty mark when unchanged', () => {
    const devSvc = makeService(true);
    devSvc.setResources({ wood: 250, food: 300, gold: 150 });
    expect(devSvc.getDirtyKeys().has('resources')).toBe(false);

    expect(() => devSvc.setResources({ wood: 500, food: 400, gold: -1 })).toThrow(/cannot be negative/);
    expect(devSvc.getSnapshot().resources).toEqual({ wood: 250, food: 300, gold: 150 });
    expect(devSvc.getDirtyKeys().has('resources')).toBe(false);

    const prodSvc = makeService(false);
    prodSvc.setResources({ wood: 500, food: 400, gold: -1 });
    prodSvc.setResources({ wood: 500, food: Number.NaN, gold: 200 });
    expect(prodSvc.getSnapshot().resources).toEqual({ wood: 250, food: 300, gold: 150 });
    expect(prodSvc.getDirtyKeys().has('resources')).toBe(false);

    prodSvc.setResources({ wood: 400, food: 350, gold: 200 });
    expect(prodSvc.getSnapshot().resources).toEqual({ wood: 400, food: 350, gold: 200 });
    expect(prodSvc.getDirtyKeys().has('resources')).toBe(true);
  });

  it('ignores NaN, Infinity, and invalid numeric inputs in production mode without poisoning state', () => {
    const prodSvc = makeService(false);
    let notifications = 0;
    prodSvc.subscribe('happiness', (s) => s.happiness, () => {
      notifications++;
    });
    expect(notifications).toBe(1);

    prodSvc.setHappiness(Number.NaN);
    prodSvc.setHappiness(Number.POSITIVE_INFINITY);
    prodSvc.setTaxRate(Number.NaN);
    prodSvc.setPopulation(1.5);
    prodSvc.setPopulation(-4);
    prodSvc.setPopulationClamped(Number.NaN);
    prodSvc.setMaxPopulation(-10);
    prodSvc.setTreatyLength(-5);
    prodSvc.setGameSpeed(Number.NaN);
    prodSvc.setGameTime(Number.POSITIVE_INFINITY);
    prodSvc.setSeasonTimer(Number.NaN);
    prodSvc.setBloomIntensity(Number.NEGATIVE_INFINITY);
    prodSvc.setAgeProgress(Number.NaN);
    prodSvc.setDominanceProgress(Number.NaN);
    prodSvc.setPlayerTerritoryPercent(Number.NaN);
    prodSvc.setMapWidth(Number.NaN);
    prodSvc.setMapHeight(Number.NaN);
    prodSvc.setMapSeed(Number.NaN);

    const snap = prodSvc.getSnapshot();
    expect(snap.happiness).toBe(100);
    expect(snap.taxRate).toBe(0);
    expect(snap.population).toBe(0);
    expect(snap.maxPopulation).toBe(10);
    expect(snap.treatyLength).toBe(0);
    expect(snap.gameSpeed).toBe(1);
    expect(snap.gameTime).toBe(0);
    expect(snap.seasonTimer).toBe(0);
    expect(snap.bloomIntensity).toBe(1.0);
    expect(snap.ageProgress).toBe(0);
    expect(snap.dominanceProgress).toBe(0);
    expect(snap.playerTerritoryPercent).toBe(0);
    expect(snap.mapWidth).toBe(2048);
    expect(snap.mapHeight).toBe(2048);
    expect(snap.mapSeed).toBe(0);
    expect(notifications).toBe(1);
    expect(prodSvc.getDirtyKeys().size).toBe(0);
  });

  it('subscribe emits immediately and only on actual slice change, and clearListeners resets subscribers and dirty state', () => {
    const svc = makeService();
    let count = 0;
    let seen = svc.getSnapshot().happiness;
    const unsub = svc.subscribe('happiness', (s) => s.happiness, (v) => {
      count++;
      seen = v;
    });

    expect(count).toBe(1);
    svc.setHappiness(100); // already 100 -> no change
    expect(count).toBe(1);

    svc.setHappiness(80);
    expect(count).toBe(2);
    expect(seen).toBe(80);

    unsub();
    svc.setHappiness(60);
    expect(count).toBe(2);

    let clearedCount = 0;
    svc.subscribe('taxRate', (s) => s.taxRate, () => {
      clearedCount++;
    });
    expect(clearedCount).toBe(1);
    expect(svc.getDirtyKeys().size).toBeGreaterThan(0);

    svc.clearListeners();
    expect(svc.getDirtyKeys().size).toBe(0);
    svc.setTaxRate(3);
    expect(clearedCount).toBe(1);
  });

  it('freezes snapshots in dev mode', () => {
    const svc = makeService();
    const snap = svc.getSnapshot();
    expect(Object.isFrozen(snap)).toBe(true);
    expect(Object.isFrozen(snap.resources)).toBe(true);
  });
});
