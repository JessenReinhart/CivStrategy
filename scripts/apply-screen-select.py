"""Temporary publisher for the double-click screen-selection slice.

Applies two anchored edits to game/systems/InputManager.ts, then removes this
script and its workflow so the pushed branch tree only holds real files.
"""
import re
import sys
from pathlib import Path

path = Path('game/systems/InputManager.ts')
text = path.read_text(encoding='utf-8')

IMPORT_ANCHOR = "} from './controlGroups';\n"
IMPORT_ADD = (
    "import {\n"
    "    collectUnitsOfTypeInView,\n"
    "    unitTypeKey,\n"
    "    type ScreenSelectionUnit,\n"
    "} from './screenUnitSelection';\n"
)

DOUBLE_CLICK = '''    private handleDoubleClick(pointer: Phaser.Input.Pointer) {
        const targets = this.context.scene.input.hitTestPointer(pointer);
        const unitVisual = targets.find((obj: Phaser.GameObjects.GameObject) => obj.getData && obj.getData('unit'));

        if (unitVisual) {
            const unit = unitVisual.getData('unit') as unknown as ScreenSelectionUnit;
            const type = unitTypeKey(unit);
            if (unit.getData('owner') === 0 && type && this.isSelectable(type as UnitType)) {
                this.selectAllOfType(type as UnitType);
                return;
            }
        }
    }

'''

SELECT_ALL = '''    private selectAllOfType(type: UnitType) {
        this.clearSelection();
        this.deselectBuilding();

        // Double-click selects the same unit type the player can see. Selecting
        // the whole map also grabbed garrisons parked far from the camera, and
        // the next move order dragged them across the map unnoticed.
        const camera = this.context.scene.cameras?.main;
        const worldView = camera?.worldView;
        const view = worldView
            ? { left: worldView.left, right: worldView.right, top: worldView.top, bottom: worldView.bottom }
            : null;
        const sampler = this.getTerrainHeightSampler();
        const project = (x: number, y: number) => toIsoElev(x, y, sampler?.(x, y) ?? 0);

        const matches = collectUnitsOfTypeInView(
            this.context.entities.getUnits().getChildren() as unknown as ScreenSelectionUnit[],
            type,
            0,
            view,
            project,
        );
        for (const unit of matches) {
            unit.setSelected(true);
            this.selectedUnits.push(unit as unknown as Phaser.GameObjects.GameObject);
        }
        this.emitSelectionChanged();
    }

'''


def replace_region(pattern: str, replacement: str, label: str) -> None:
    global text
    matches = list(re.finditer(pattern, text, re.DOTALL))
    if len(matches) != 1:
        sys.exit(f'{label}: expected exactly 1 anchored match, found {len(matches)}')
    match = matches[0]
    text = text[:match.start()] + replacement + text[match.end():]


if text.count(IMPORT_ANCHOR) != 1:
    sys.exit('import anchor: expected exactly 1 match')
text = text.replace(IMPORT_ANCHOR, IMPORT_ANCHOR + IMPORT_ADD, 1)

replace_region(
    r"    private handleDoubleClick\(pointer: Phaser\.Input\.Pointer\) \{.*?\n    \}\n\n    private selectAllOfType",
    DOUBLE_CLICK + '    private selectAllOfType',
    'handleDoubleClick',
)
replace_region(
    r"    private selectAllOfType\(type: UnitType\) \{.*?\n    \}\n\n    private filterSelectionByType",
    SELECT_ALL + '    private filterSelectionByType',
    'selectAllOfType',
)

path.write_text(text, encoding='utf-8')
print('InputManager.ts patched')
