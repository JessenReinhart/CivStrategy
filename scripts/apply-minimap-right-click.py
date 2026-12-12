"""One-shot publisher for the minimap right-click army command (#599)."""
from pathlib import Path

MINIMAP = Path("game/systems/MinimapSystem.ts")
TEST = Path("game/systems/MinimapSystem.test.ts")
CHANGELOG = Path("CHANGELOG.d/2026-12-12-minimap-army-command.md")

FIELD_OLD = """    private fogBrush: Phaser.GameObjects.Graphics;
    private isDragging = false;
"""

FIELD_NEW = """    private fogBrush: Phaser.GameObjects.Graphics;
    private isDragging = false;
    private documentContextMenu: ((event: MouseEvent) => void) | null = null;
"""

SETUP_OLD = """    private setupInput() {
        this.context.scene.input.on('pointerdown', this.onPointerDown, this);
        this.context.scene.input.on('pointermove', this.onPointerMove, this);
        this.context.scene.input.on('pointerup', this.onPointerUp, this);
    }
"""

SETUP_NEW = """    private setupInput() {
        this.context.scene.input.on('pointerdown', this.onPointerDown, this);
        this.context.scene.input.on('pointermove', this.onPointerMove, this);
        this.context.scene.input.on('pointerup', this.onPointerUp, this);

        // The HUD draws its own minimap panel directly above the canvas, so
        // Phaser never receives pointers that land on the minimap. The browser
        // still dispatches `contextmenu` on that panel, so the order is issued
        // from the bubbling document event after a hit-test in game space.
        const canvas = this.context.scene.game?.canvas;
        const ownerDocument = canvas?.ownerDocument;
        if (ownerDocument?.addEventListener) {
            this.documentContextMenu = (event: MouseEvent) => this.handleDocumentContextMenu(event);
            ownerDocument.addEventListener('contextmenu', this.documentContextMenu, true);
        }
    }

    private handleDocumentContextMenu(event: MouseEvent) {
        const scale = this.context.scene.scale;
        const gameX = scale.transformX(event.clientX);
        const gameY = scale.transformY(event.clientY);
        if (!this.isPointerOnMinimap({ x: gameX, y: gameY } as Phaser.Input.Pointer)) return;
        event.preventDefault();
        this.commandSelectionAt(gameX, gameY, event.shiftKey === true);
    }
"""

DOWN_OLD = """    private onPointerDown(pointer: Phaser.Input.Pointer) {
        if (pointer.leftButtonDown() && this.isPointerOnMinimap(pointer)) {
            this.isDragging = true;
            this.moveCameraToMinimapPos(pointer.x, pointer.y);
        }
    }
"""

DOWN_NEW = """    private onPointerDown(pointer: Phaser.Input.Pointer) {
        if (!this.isPointerOnMinimap(pointer)) return;
        if (pointer.rightButtonDown()) {
            this.commandSelectionAt(pointer.x, pointer.y, pointer.event?.shiftKey === true);
            return;
        }
        if (pointer.leftButtonDown()) {
            this.isDragging = true;
            this.moveCameraToMinimapPos(pointer.x, pointer.y);
        }
    }

    /**
     * Sends the live selection to the world point under a minimap position.
     * This is the usual RTS order for a right-click on the minimap, so it uses
     * the same `UnitSystem.commandMove` path as a map right-click.
     */
    private commandSelectionAt(gameX: number, gameY: number, queue: boolean) {
        const buildingManager = this.context.systems.getBuildingManager?.();
        if (buildingManager?.previewBuildingType || buildingManager?.isDemolishMode) return;

        const selection = this.context.scene.inputManager?.selectedUnits ?? [];
        const units = selection.filter((unit) => unit.active !== false);
        if (units.length === 0) return;

        const unitSystem = this.context.systems.getUnitSystem?.();
        if (!unitSystem) return;

        const mini = this.screenToMinimap(gameX, gameY);
        const worldPos = this.getWorldFromMinimap(mini.x, mini.y);
        // `UnitSystem` reads only `x`/`y` from an order target; a plain point
        // keeps the real Phaser runtime out of this otherwise headless system.
        const target = { x: worldPos.x, y: worldPos.y } as Phaser.Math.Vector2;
        unitSystem.commandMove(units, target, queue);
    }
"""

DESTROY_OLD = """    public destroy() {
        this.context.scene.input.off('pointerdown', this.onPointerDown, this);
        this.context.scene.input.off('pointermove', this.onPointerMove, this);
        this.context.scene.input.off('pointerup', this.onPointerUp, this);
"""

DESTROY_NEW = """    public destroy() {
        this.context.scene.input.off('pointerdown', this.onPointerDown, this);
        this.context.scene.input.off('pointermove', this.onPointerMove, this);
        this.context.scene.input.off('pointerup', this.onPointerUp, this);
        const ownerDocument = this.context.scene.game?.canvas?.ownerDocument;
        if (this.documentContextMenu && ownerDocument?.removeEventListener) {
            ownerDocument.removeEventListener('contextmenu', this.documentContextMenu, true);
            this.documentContextMenu = null;
        }
"""

OPTS_OLD = """  omitOptionalSystems?: boolean;
}) {
"""

OPTS_NEW = """  omitOptionalSystems?: boolean;
  selectedUnits?: Array<{ active?: boolean }>;
  unitSystem?: { commandMove: ReturnType<typeof vi.fn> };
  buildingManager?: { previewBuildingType?: string | null; isDemolishMode?: boolean };
}) {
  const documentListeners = new Map<string, (event: unknown) => void>();
"""

SCENE_OLD = """  const scene = {
    fertileZones: [],
    scale: { width: 1280, height: 720 },
"""

SCENE_NEW = """  const scene = {
    fertileZones: [],
    game: {
      canvas: {
        ownerDocument: {
          addEventListener: (type: string, fn: (event: unknown) => void) => documentListeners.set(type, fn),
          removeEventListener: (type: string) => documentListeners.delete(type),
        },
      },
    },
    inputManager: {
      selectedUnits: options?.selectedUnits ?? [],
    },
    scale: {
      width: 1280,
      height: 720,
      transformX: (x: number) => x,
      transformY: (y: number) => y,
    },
"""

SYS_OLD = """      getFeedbackSystem: () => undefined,
    },
"""

SYS_NEW = """      getFeedbackSystem: () => undefined,
      getUnitSystem: () => options?.unitSystem,
      getBuildingManager: () => options?.buildingManager ?? {},
    },
"""

RET_OLD = """  return { ctx, createdGraphics, createdRTs };
"""

RET_NEW = """  return { ctx, createdGraphics, createdRTs, documentListeners };
"""

CHANGELOG_TEXT = """- **Right-click the minimap to move the selected army (#599):** Picking units and right-clicking the HUD minimap now issues a move order to that world point (Shift queues the order, like a map right-click) instead of doing nothing. The HUD's minimap panel sits above the canvas, so the order is read from the page `contextmenu` event; left-click and drag still pan the camera, and the order is refused during building placement so placement clicks stay predictable.
"""

from pathlib import Path as _Path  # noqa: F401

TESTS = open("scripts/minimap-army-command.tests.txt", encoding="utf-8").read()


def apply(path: _Path, old: str, new: str) -> None:
    text = path.read_text(encoding="utf-8")
    count = text.count(old)
    if count != 1:
        raise SystemExit(f"{path}: expected exactly one anchor, found {count}")
    path.write_text(text.replace(old, new), encoding="utf-8", newline="\n")


apply(MINIMAP, FIELD_OLD, FIELD_NEW)
apply(MINIMAP, SETUP_OLD, SETUP_NEW)
apply(MINIMAP, DOWN_OLD, DOWN_NEW)
apply(MINIMAP, DESTROY_OLD, DESTROY_NEW)
apply(TEST, OPTS_OLD, OPTS_NEW)
apply(TEST, SCENE_OLD, SCENE_NEW)
apply(TEST, SYS_OLD, SYS_NEW)
apply(TEST, RET_OLD, RET_NEW)
TEST.write_text(TEST.read_text(encoding="utf-8").rstrip("\n") + "\n" + TESTS, encoding="utf-8", newline="\n")
CHANGELOG.write_text(CHANGELOG_TEXT, encoding="utf-8", newline="\n")
print("patched")
