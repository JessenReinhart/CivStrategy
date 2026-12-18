import { describe, expect, it } from 'vitest';
import {
  AttackAlertLog,
  attackAlertMessage,
  DEFAULT_ATTACK_ALERT_OPTIONS,
  type AttackAlert,
} from './attackAlerts';

describe('AttackAlertLog', () => {
  it('suppresses on-screen hits and marks that zone acknowledged so panning away stays quiet', () => {
    const log = new AttackAlertLog({ zoneCooldownMs: 10_000, zoneRadius: 300, globalGapMs: 2_000 });

    expect(
      log.report({ kind: 'building', x: 100, y: 100, label: 'Barracks', visibleToPlayer: true }, 1_000),
    ).toBeNull();
    expect(log.latest()).toBeNull();

    // Off-screen hit in the same zone within cooldown stays suppressed
    expect(
      log.report({ kind: 'building', x: 180, y: 120, label: 'Barracks', visibleToPlayer: false }, 5_000),
    ).toBeNull();

    // A different asset kind in the same spot still alerts immediately
    const villagerAlert = log.report(
      { kind: 'villager', x: 110, y: 110, label: 'Villager', visibleToPlayer: false },
      5_500,
    );
    expect(villagerAlert).not.toBeNull();
    expect(villagerAlert?.kind).toBe('villager');

    // After zone cooldown expires, the building zone re-alerts
    const buildingAlert = log.report(
      { kind: 'building', x: 100, y: 100, label: 'Barracks', visibleToPlayer: false },
      11_500,
    );
    expect(buildingAlert).not.toBeNull();
    expect(buildingAlert?.label).toBe('Barracks');
  });

  it('enforces global gap across separate zones and expires minimap pings cleanly', () => {
    const log = new AttackAlertLog({
      zoneCooldownMs: 15_000,
      zoneRadius: 200,
      globalGapMs: 4_000,
      pingDurationMs: 6_000,
    });

    const first = log.report({ kind: 'army', x: 0, y: 0, label: 'Pikemen', visibleToPlayer: false }, 10_000);
    expect(first).not.toBeNull();

    // Separate zone within globalGapMs is suppressed
    expect(
      log.report({ kind: 'army', x: 2_000, y: 2_000, label: 'Archers', visibleToPlayer: false }, 12_000),
    ).toBeNull();

    // Separate zone after globalGapMs alerts
    const second = log.report(
      { kind: 'army', x: 2_000, y: 2_000, label: 'Archers', visibleToPlayer: false },
      14_000,
    );
    expect(second).not.toBeNull();

    // Both pings active at t=15_000; only second active at t=16_500; none at t=20_000
    expect(log.activePings(15_000).map((a) => a.id)).toEqual([first!.id, second!.id]);
    const scratch: AttackAlert[] = [];
    expect(log.activePingsInto(16_500, scratch).map((a) => a.id)).toEqual([second!.id]);
    expect(log.activePings(20_000)).toEqual([]);
    expect(Object.isFrozen(log.activePings(20_000))).toBe(true);
  });

  it('ignores non-finite coordinates or timestamps without poisoning cooldowns or history', () => {
    const log = new AttackAlertLog({ zoneCooldownMs: 10_000, globalGapMs: 4_000, pingDurationMs: 5_000 });

    expect(
      log.report({ kind: 'building', x: Number.NaN, y: 100, label: 'House', visibleToPlayer: false }, 1_000),
    ).toBeNull();
    expect(
      log.report({ kind: 'building', x: 100, y: Number.POSITIVE_INFINITY, label: 'House', visibleToPlayer: false }, 1_000),
    ).toBeNull();
    expect(
      log.report({ kind: 'building', x: 100, y: 100, label: 'House', visibleToPlayer: false }, Number.NaN),
    ).toBeNull();

    // Valid alert afterwards still succeeds normally
    const valid = log.report(
      { kind: 'building', x: 100, y: 100, label: 'House', visibleToPlayer: false },
      2_000,
    );
    expect(valid).not.toBeNull();

    // Non-finite or pre-alert timestamps return no pings without allocating
    expect(log.activePings(Number.NaN)).toEqual([]);
    const scratch: AttackAlert[] = [valid!];
    expect(log.activePingsInto(Number.NaN, scratch)).toEqual([]);
    expect(log.activePingsInto(1_500, scratch)).toEqual([]);
  });

  it('sanitizes invalid constructor options back to defaults', () => {
    const log = new AttackAlertLog({
      zoneCooldownMs: Number.NaN,
      zoneRadius: -50,
      globalGapMs: Number.POSITIVE_INFINITY,
      pingDurationMs: -1,
    });
    expect(log.pingDurationMs).toBe(DEFAULT_ATTACK_ALERT_OPTIONS.pingDurationMs);

    const alert = log.report({ kind: 'convoy', x: 50, y: 50, label: 'Iron', visibleToPlayer: false }, 1_000);
    expect(alert).not.toBeNull();
    log.clear();
    expect(log.latest()).toBeNull();
  });

  it('formats alert messages cleanly including empty or whitespace labels and districts', () => {
    expect(attackAlertMessage({ kind: 'building', label: 'Watchtower' }, 'North Ward')).toBe(
      '⚔️ Watchtower is under attack in North Ward! Press Backspace to view.',
    );
    expect(attackAlertMessage({ kind: 'building', label: '   ' }, '   ')).toBe(
      '⚔️ A building is under attack! Press Backspace to view.',
    );
    expect(attackAlertMessage({ kind: 'villager', label: '' }, 'Millbrook')).toBe(
      '⚔️ Villagers are under attack in Millbrook! Press Backspace to view.',
    );
    expect(attackAlertMessage({ kind: 'convoy', label: 'Flour' })).toBe(
      '⚔️ Supply convoy (Flour) is under attack! Press Backspace to view.',
    );
    expect(attackAlertMessage({ kind: 'convoy', label: '  ' })).toBe(
      '⚔️ Supply convoy is under attack! Press Backspace to view.',
    );
    expect(attackAlertMessage({ kind: 'army', label: 'Legion' })).toBe(
      '⚔️ Your army is under attack! Press Backspace to view.',
    );
  });
});
