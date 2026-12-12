import Phaser from 'phaser';

import { EVENTS } from '../../constants';
import type { MainScene } from '../MainScene';

/**
 * Wires the HUD "Stop repair" command to the selected building's repair flag.
 *
 * Repair state lives on the building (`repairing`), and BuildingManager already
 * owns cancelRepair. The bridge only resolves the current selection, so the
 * panel stays a projection. Cancelling is free: repair is paid per tick, not
 * up front.
 */
export function installRepairCommandBridge(scene: MainScene): void {
  const cancelSelectedRepair = () => {
    const building = scene.inputManager?.selectedBuilding;
    if (!building || building.active === false) return;
    if (building.getData('owner') !== 0) return;
    if (!building.getData('repairing')) return;

    scene.buildingManager.cancelRepair(building);
    // Publish immediately so the panel returns to "Repair" on the same click
    // instead of waiting for the next economy tick (or never while paused).
    scene.economySystem?.updateStats?.();
  };

  scene.game.events.on(EVENTS.CANCEL_REPAIR, cancelSelectedRepair);
  scene.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
    scene.game.events.off(EVENTS.CANCEL_REPAIR, cancelSelectedRepair);
  });
}
