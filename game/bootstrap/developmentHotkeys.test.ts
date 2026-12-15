import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Math: {
      Between: (min: number, max: number) => min + ((max - min) / 2),
      Vector2: class Vector2 {
        constructor(public x: number, public y: number) {}
      },
    },
  },
}));

import { UnitType } from '../../types';
import {
  installDevelopmentHotkeys,
  shouldInstallDevelopmentHotkeys,
  type DevelopmentHotkeyScene,
} from './developmentHotkeys';

function makeHarness(stressTestConfig: unknown) {
  const handlers = new Map<string, () => void>();
  const spawnUnit = vi.fn((type: UnitType, x: number, y: number, owner: number) => ({ type, x, y, owner }));
  const commandMove = vi.fn();
  const setVisible = vi.fn();
  const scene: DevelopmentHotkeyScene & { debugMode?: boolean; showUnitIndicators?: boolean } = {
    stressTestConfig,
    input: {
      keyboard: {
        on: (event: string, handler: () => void) => {
          handlers.set(event, handler);
        },
      },
    },
    mapWidth: 1600,
    mapHeight: 1200,
    enemyAI: { baseX: 900, baseY: 700 },
    entityFactory: { spawnUnit },
    unitSystem: { commandMove },
    debugMode: false,
    showUnitIndicators: true,
  };
  const installed = installDevelopmentHotkeys(scene, { setVisible });
  return { scene, handlers, spawnUnit, commandMove, setVisible, installed };
}

describe('installDevelopmentHotkeys', () => {
  it('only enables development hotkeys for a stress-test configuration', () => {
    expect(shouldInstallDevelopmentHotkeys(null)).toBe(false);
    expect(shouldInstallDevelopmentHotkeys(undefined)).toBe(false);
    expect(shouldInstallDevelopmentHotkeys({ unitCount: 500 })).toBe(true);
    expect(shouldInstallDevelopmentHotkeys({ city: true })).toBe(true);
  });

  it('registers no keys in a normal match so F5/F6/F7 cannot mutate live play', () => {
    const { handlers, installed } = makeHarness(null);
    expect(installed).toBe(false);
    expect(handlers.size).toBe(0);
  });

  it('registers the debug and stress-spawn keys in stress sessions', () => {
    const { handlers, installed } = makeHarness({ unitCount: 500 });
    expect(installed).toBe(true);
    expect([...handlers.keys()].sort()).toEqual(['keydown-F3', 'keydown-F5', 'keydown-F6', 'keydown-F7', 'keydown-I']);
  });

  it('F6 spawns 1000 mixed units and commands them toward the enemy base', () => {
    const { handlers, scene, spawnUnit, commandMove, setVisible } = makeHarness({ unitCount: 500 });
    handlers.get('keydown-F6')?.();

    expect(spawnUnit).toHaveBeenCalledTimes(1000);
    expect(spawnUnit.mock.calls[0]?.[3]).toBe(0);
    expect(new Set(spawnUnit.mock.calls.map(([type]) => type))).toEqual(
      new Set([UnitType.ARCHER, UnitType.PIKESMAN, UnitType.CAVALRY]),
    );
    expect(commandMove).toHaveBeenCalledTimes(1);
    expect(commandMove.mock.calls[0]?.[0]).toHaveLength(1000);
    expect(commandMove.mock.calls[0]?.[1]).toMatchObject({ x: 900, y: 700 });
    expect(scene.debugMode).toBe(true);
    expect(setVisible).toHaveBeenCalledWith(true);
  });

  it('F5/F7 scale to 500 and 2000 units', () => {
    const f5 = makeHarness({ unitCount: 500 });
    f5.handlers.get('keydown-F5')?.();
    expect(f5.spawnUnit).toHaveBeenCalledTimes(500);

    const f7 = makeHarness({ unitCount: 500 });
    f7.handlers.get('keydown-F7')?.();
    expect(f7.spawnUnit).toHaveBeenCalledTimes(2000);
  });

  it('toggles the debug overlay and unit indicators', () => {
    const { handlers, scene, setVisible } = makeHarness({ unitCount: 500 });
    handlers.get('keydown-F3')?.();
    expect(scene.debugMode).toBe(true);
    expect(setVisible).toHaveBeenLastCalledWith(true);
    handlers.get('keydown-F3')?.();
    expect(scene.debugMode).toBe(false);
    expect(setVisible).toHaveBeenLastCalledWith(false);

    expect(scene.showUnitIndicators).toBe(true);
    handlers.get('keydown-I')?.();
    expect(scene.showUnitIndicators).toBe(false);
  });
});
