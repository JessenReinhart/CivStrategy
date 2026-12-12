"""One-shot publisher for the minimap army command patch (#599)."""
from pathlib import Path

MINIMAP = Path("game/systems/MinimapSystem.ts")
TEST = Path("game/systems/MinimapSystem.test.ts")
CHANGELOG = Path("CHANGELOG.d/2026-12-12-minimap-army-command.md")

MM_OLD = """    private onPointerDown(pointer: Phaser.Input.Pointer) {
        if (pointer.leftButtonDown() && this.isPointerOnMinimap(pointer)) {
            this.isDragging = true;
            this.moveCameraToMinimapPos(pointer.x, pointer.y);
        }
    }
"""

MM_NEW = """    private onPointerDown(pointer: Phaser.Input.Pointer) {
        if (!this.isPointerOnMinimap(pointer)) return;
        if (pointer.rightButtonDown()) {
            this.commandSelectionToMinimapPos(pointer);
            return;
        }
        if (pointer.leftButtonDown()) {
            this.isDragging = true;
            this.moveCameraToMinimapPos(pointer.x, pointer.y);
        }
    }

    /**
     * RTS convention: right-clicking the minimap sends the current selection to
     * that spot. Overrides the minimap's own right-button behavior only;
     * `InputManager` ignores every pointer that lands on the minimap, so this is
     * the only place such an order can be issued.
     */
    private commandSelectionToMinimapPos(pointer: Phaser.Input.Pointer) {
        const buildingManager = this.context.systems.getBuildingManager?.();
        if (buildingManager?.previewBuildingType || buildingManager?.isDemolishMode) return;

        const selection = this.context.scene.inputManager?.selectedUnits ?? [];
        const units = selection.filter((unit) => unit.active !== false);
        if (units.length === 0) return;

        const unitSystem = this.context.systems.getUnitSystem?.();
        if (!unitSystem) return;

        const mini = this.screenToMinimap(pointer.x, pointer.y);
        const worldPos = this.getWorldFromMinimap(mini.x, mini.y);
        // `UnitSystem` reads only `x`/`y` from an order target; a plain point
        // keeps the real Phaser runtime out of this otherwise headless system.
        const target = { x: worldPos.x, y: worldPos.y } as Phaser.Math.Vector2;
        unitSystem.commandMove(units, target, pointer.event?.shiftKey === true);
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
"""

INPUT_OLD = """    input: {
      on: vi.fn(),
      off: vi.fn(),
    },
"""

INPUT_NEW = """    input: {
      on: vi.fn(),
      off: vi.fn(),
    },
    inputManager: {
      selectedUnits: options?.selectedUnits ?? [],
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

TAIL_OLD = """    minimap.destroy();
  });
});
"""

TAIL_NEW = """    minimap.destroy();
  });
});

describe('MinimapSystem army command', () => {
  const MAP_HEIGHT = 720;
  const MAP_SIZE = 192;
  const PADDING = 24;
  const centre = {
    x: PADDING + MAP_SIZE / 2,
    y: MAP_HEIGHT - MAP_SIZE / 2 - PADDING,
  };

  function pointer(buttons: { left?: boolean; right?: boolean }, shiftKey = false) {
    return {
      x: centre.x,
      y: centre.y,
      isDown: true,
      leftButtonDown: () => buttons.left === true,
      rightButtonDown: () => buttons.right === true,
      event: { shiftKey },
    };
  }

  it('right-click on the minimap moves only the live selection to that world point', () => {
    const commandMove = vi.fn();
    const live = { active: true };
    const dead = { active: false };
    const { ctx } = makeMockMinimapContext({ selectedUnits: [live, dead], unitSystem: { commandMove } });
    const minimap = new MinimapSystem(ctx as never);

    (minimap as unknown as { onPointerDown(p: unknown): void }).onPointerDown(pointer({ right: true }));

    expect(commandMove).toHaveBeenCalledTimes(1);
    const [units, target, queue] = commandMove.mock.calls[0];
    expect(units).toEqual([live]);
    // Centre of a fixed 2048 x 2048 map is 1024,1024 in cartesian space.
    expect(target.x).toBeCloseTo(1024, 3);
    expect(target.y).toBeCloseTo(1024, 3);
    expect(queue).toBe(false);

    minimap.destroy();
  });

  it('shift right-click queues the order instead of replacing it', () => {
    const commandMove = vi.fn();
    const { ctx } = makeMockMinimapContext({ selectedUnits: [{ active: true }], unitSystem: { commandMove } });
    const minimap = new MinimapSystem(ctx as never);

    (minimap as unknown as { onPointerDown(p: unknown): void }).onPointerDown(pointer({ right: true }, true));

    expect(commandMove.mock.calls[0][2]).toBe(true);
    minimap.destroy();
  });

  it('left-click still pans the camera and issues no order', () => {
    const commandMove = vi.fn();
    const { ctx } = makeMockMinimapContext({ selectedUnits: [{ active: true }], unitSystem: { commandMove } });
    const minimap = new MinimapSystem(ctx as never);

    (minimap as unknown as { onPointerDown(p: unknown): void }).onPointerDown(pointer({ left: true }));

    expect(commandMove).not.toHaveBeenCalled();
    expect(ctx.scene.cameras.main.centerOn).toHaveBeenCalledTimes(1);
    minimap.destroy();
  });

  it('right-click with nothing selected does nothing', () => {
    const commandMove = vi.fn();
    const { ctx } = makeMockMinimapContext({ selectedUnits: [], unitSystem: { commandMove } });
    const minimap = new MinimapSystem(ctx as never);

    (minimap as unknown as { onPointerDown(p: unknown): void }).onPointerDown(pointer({ right: true }));

    expect(commandMove).not.toHaveBeenCalled();
    minimap.destroy();
  });

  it('does not command units while a building preview or demolish mode is active', () => {
    const commandMove = vi.fn();
    const { ctx } = makeMockMinimapContext({
      selectedUnits: [{ active: true }],
      unitSystem: { commandMove },
      buildingManager: { previewBuildingType: 'House' },
    });
    const minimap = new MinimapSystem(ctx as never);

    (minimap as unknown as { onPointerDown(p: unknown): void }).onPointerDown(pointer({ right: true }));

    expect(commandMove).not.toHaveBeenCalled();
    minimap.destroy();
  });
});
"""

CHANGELOG_TEXT = """- **Right-click the minimap to move the selected army (#599):** Picking units and right-clicking a far corner of the minimap now issues a move order to that world point (Shift queues the order, like a map right-click) instead of doing nothing. Left-click and drag still pans the camera, and the order is refused while a building preview or demolish mode is active so placement clicks stay predictable.
"""


def apply(path: Path, old: str, new: str) -> None:
    text = path.read_text(encoding="utf-8")
    count = text.count(old)
    if count != 1:
        raise SystemExit(f"{path}: expected exactly one anchor, found {count}")
    path.write_text(text.replace(old, new), encoding="utf-8", newline="\n")


apply(MINIMAP, MM_OLD, MM_NEW)
apply(TEST, OPTS_OLD, OPTS_NEW)
apply(TEST, INPUT_OLD, INPUT_NEW)
apply(TEST, SYS_OLD, SYS_NEW)
apply(TEST, TAIL_OLD, TAIL_NEW)
CHANGELOG.write_text(CHANGELOG_TEXT, encoding="utf-8", newline="\n")
print("patched")
