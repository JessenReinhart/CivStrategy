import { describe, expect, it, vi, beforeEach } from 'vitest';
import { EVENTS } from '../../constants';
import { resetMeatGrinderState, triggerMeatGrinder } from '../utils/MeatGrinderEffect';
import { ClashSystem } from './ClashSystem';

vi.mock('../utils/MeatGrinderEffect', () => ({
  triggerMeatGrinder: vi.fn(),
  resetMeatGrinderState: vi.fn(),
}));

class TestEvents {
  private listeners = new Map<string, Set<(payload: unknown) => void>>();

  on(event: string, handler: (payload: unknown) => void): void {
    let handlers = this.listeners.get(event);
    if (!handlers) {
      handlers = new Set();
      this.listeners.set(event, handlers);
    }
    handlers.add(handler);
  }

  once(event: string, handler: (payload: unknown) => void): void {
    this.on(event, handler);
  }

  off(event: string, handler?: (payload: unknown) => void): void {
    if (!handler) {
      this.listeners.delete(event);
      return;
    }
    this.listeners.get(event)?.delete(handler);
  }

  emit(event: string, payload?: unknown): void {
    for (const handler of [...(this.listeners.get(event) ?? [])]) handler(payload);
  }

  listenerCount(event: string): number {
    return this.listeners.get(event)?.size ?? 0;
  }
}

describe('ClashSystem listener ownership and alerts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ClashSystem.clearClashAlerts();
  });

  it('removes only its own CLASH_START listener during teardown', () => {
    const events = new TestEvents();
    const unrelatedListener = vi.fn();
    events.on(EVENTS.CLASH_START, unrelatedListener);

    const clashSystem = new ClashSystem({ events } as never);
    const beforeTeardown = { x: 12, y: 34 };
    events.emit(EVENTS.CLASH_START, beforeTeardown);

    expect(triggerMeatGrinder).toHaveBeenCalledOnce();
    expect(unrelatedListener).toHaveBeenCalledWith(beforeTeardown);

    clashSystem.destroy();

    const afterTeardown = { x: 56, y: 78 };
    events.emit(EVENTS.CLASH_START, afterTeardown);

    expect(triggerMeatGrinder).toHaveBeenCalledOnce();
    expect(unrelatedListener).toHaveBeenCalledTimes(2);
    expect(unrelatedListener).toHaveBeenLastCalledWith(afterTeardown);
  });

  it('records and filters active clash alerts and ignores invalid or future-stamped inputs', () => {
    ClashSystem.clearClashAlerts();
    ClashSystem.recordClashAlert(100, 200, 1000);
    ClashSystem.recordClashAlert(150, 250, 2500);
    ClashSystem.recordClashAlert(175, 275, 5000); // future timestamp relative to t=3500
    ClashSystem.recordClashAlert(Number.NaN, 250, 2600);
    ClashSystem.recordClashAlert(150, Number.POSITIVE_INFINITY, 2600);
    ClashSystem.recordClashAlert(150, 250, Number.NaN);

    // At t=3500, alert from 1000 is 2500ms old (<=3000ms), alert from 2500 is 1000ms old,
    // and future alert at 5000 is excluded.
    const alertsNow = ClashSystem.getActiveClashAlerts(3500, 3000);
    expect(alertsNow).toHaveLength(2);

    // Invalid query arguments return empty safely
    expect(ClashSystem.getActiveClashAlerts(Number.NaN, 3000)).toEqual([]);
    expect(ClashSystem.getActiveClashAlerts(3500, -100)).toEqual([]);

    // At t=4500, first alert is 3500ms old (>3000ms), so only second alert remains
    const alertsLater = ClashSystem.getActiveClashAlerts(4500, 3000);
    expect(alertsLater).toHaveLength(1);
    expect(alertsLater[0]).toEqual({ x: 150, y: 250, timestamp: 2500 });
  });

  it('ignores malformed or non-finite CLASH_START event payloads', () => {
    const events = new TestEvents();
    const clashSystem = new ClashSystem({ events } as never);

    events.emit(EVENTS.CLASH_START, null);
    events.emit(EVENTS.CLASH_START, { x: Number.NaN, y: 10 });
    events.emit(EVENTS.CLASH_START, { x: 10, y: Number.POSITIVE_INFINITY });

    expect(triggerMeatGrinder).not.toHaveBeenCalled();
    expect(ClashSystem.getActiveClashAlerts(Date.now(), 60_000)).toHaveLength(0);

    clashSystem.destroy();
  });

  it('auto-cleans up on scene SHUTDOWN, resets MeatGrinder state, clears alerts, and is idempotent (#789)', () => {
    const gameEvents = new TestEvents();
    const sceneEvents = new TestEvents();
    const mockScene = { events: sceneEvents };

    const clashSystem = new ClashSystem({
      state: { getSnapshot: () => ({}) },
      events: gameEvents,
      scene: mockScene,
    } as never);
    expect(sceneEvents.listenerCount('shutdown')).toBe(1);

    gameEvents.emit(EVENTS.CLASH_START, { x: 20, y: 40 });
    expect(ClashSystem.getActiveClashAlerts(Date.now(), 60_000)).toHaveLength(1);

    // Scene shutdown triggers automatic teardown
    sceneEvents.emit('shutdown');

    expect(gameEvents.listenerCount(EVENTS.CLASH_START)).toBe(0);
    expect(sceneEvents.listenerCount('shutdown')).toBe(0);
    expect(resetMeatGrinderState).toHaveBeenCalledTimes(1);
    expect(resetMeatGrinderState).toHaveBeenCalledWith(mockScene);
    expect(ClashSystem.getActiveClashAlerts(Date.now(), 60_000)).toHaveLength(0);

    // Second explicit destroy() is a clean no-op
    clashSystem.destroy();
    expect(resetMeatGrinderState).toHaveBeenCalledTimes(1);
  });
});
