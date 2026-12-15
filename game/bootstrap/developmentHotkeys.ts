import Phaser from 'phaser';
import { UnitType } from '../../types';

/**
 * Hidden stress/debug keybindings belong to stress-test sessions only. Normal
 * matches expose a different hotkey set (see components/controlsHelpContent.ts),
 * so these keys must stay inert unless a stress config launched the scene.
 */

export interface DevelopmentHotkeyKeyboard {
  on(event: string, handler: () => void): unknown;
}

export interface DevelopmentHotkeyDebugText {
  setVisible(visible: boolean): unknown;
}

export interface DevelopmentHotkeyScene {
  stressTestConfig?: unknown;
  input: { keyboard?: DevelopmentHotkeyKeyboard | null };
  mapWidth: number;
  mapHeight: number;
  enemyAI?: { baseX?: number; baseY?: number } | null;
  entityFactory: {
    spawnUnit(type: UnitType, x: number, y: number, owner: number): unknown;
  };
  unitSystem: {
    commandMove(units: unknown[], target: unknown): void;
  };
  debugMode?: boolean;
  showUnitIndicators?: boolean;
}

export const STRESS_SPAWN_KEYS: Readonly<Record<string, number>> = {
  F5: 500,
  F6: 1000,
  F7: 2000,
};

/** True only when the scene was launched by a stress-test configuration. */
export function shouldInstallDevelopmentHotkeys(stressTestConfig: unknown): boolean {
  return Boolean(stressTestConfig);
}

/**
 * Registers F3 (debug overlay), I (unit indicators) and F5/F6/F7 (spawn 500 /
 * 1000 / 2000 units and command-move them). Returns false and registers
 * nothing for a normal match, so stray F-keys cannot mutate live gameplay.
 */
export function installDevelopmentHotkeys(
  scene: DevelopmentHotkeyScene,
  debugText: DevelopmentHotkeyDebugText,
): boolean {
  if (!shouldInstallDevelopmentHotkeys(scene.stressTestConfig)) return false;
  const keyboard = scene.input.keyboard;
  if (!keyboard) return false;

  keyboard.on('keydown-F3', () => {
    scene.debugMode = !scene.debugMode;
    debugText.setVisible(scene.debugMode === true);
  });
  keyboard.on('keydown-I', () => {
    scene.showUnitIndicators = !scene.showUnitIndicators;
  });

  for (const [key, count] of Object.entries(STRESS_SPAWN_KEYS)) {
    keyboard.on(`keydown-${key}`, () => {
      const cx = scene.mapWidth / 2;
      const cy = scene.mapHeight / 2;
      const cols = Math.ceil(Math.sqrt(count));
      const spacing = 24;
      const startX = cx - (cols * spacing) / 2;
      const startY = cy - (cols * spacing) / 2;
      const units: unknown[] = [];
      for (let i = 0; i < count; i++) {
        const x = startX + (i % cols) * spacing + Phaser.Math.Between(-4, 4);
        const y = startY + Math.floor(i / cols) * spacing + Phaser.Math.Between(-4, 4);
        const type = i % 3 === 0 ? UnitType.ARCHER : (i % 3 === 1 ? UnitType.PIKESMAN : UnitType.CAVALRY);
        const unit = scene.entityFactory.spawnUnit(type, x, y, 0);
        if (unit) units.push(unit);
      }
      const tx = scene.enemyAI?.baseX ?? cx + 400;
      const ty = scene.enemyAI?.baseY ?? cy - 50;
      scene.unitSystem.commandMove(units, new Phaser.Math.Vector2(tx, ty));
      scene.debugMode = true;
      debugText.setVisible(true);
      console.warn(`[STRESS] Spawned ${units.length} units, commanding move to (${tx.toFixed(0)}, ${ty.toFixed(0)})`);
    });
  }
  return true;
}
