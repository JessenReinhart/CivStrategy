"""One-shot publisher for the minimap canvas-bounds guard (#599)."""

from pathlib import Path

MINIMAP = Path("game/systems/MinimapSystem.ts")
TEST = Path("game/systems/MinimapSystem.test.ts")

OLD_HANDLER = """    private handleDocumentContextMenu(event: MouseEvent) {
        const scale = this.context.scene.scale;
        const gameX = scale.transformX(event.clientX);
        const gameY = scale.transformY(event.clientY);
        if (!this.isPointerOnMinimap({ x: gameX, y: gameY } as Phaser.Input.Pointer)) return;
        event.preventDefault();
        this.commandSelectionAt(gameX, gameY, event.shiftKey === true);
    }"""

NEW_HANDLER = """    private handleDocumentContextMenu(event: MouseEvent) {
        const game = this.pageToGamePoint(event.clientX, event.clientY);
        if (!game) return;
        if (!this.isPointerOnMinimap({ x: game.x, y: game.y } as Phaser.Input.Pointer)) return;
        event.preventDefault();
        this.commandSelectionAt(game.x, game.y, event.shiftKey === true);
    }

    /**
     * Converts page coordinates into game coordinates.
     * Reads the canvas bounds directly instead of `ScaleManager.transformX`
     * because `ScaleManager.canvasBounds` is null while the game boots and
     * directly after a scene restart, and reading `.left` from it throws
     * inside a document-level event handler.
     */
    private pageToGamePoint(pageX: number, pageY: number): { x: number; y: number } | null {
        const canvas = this.context.scene.game?.canvas;
        const scale = this.context.scene.scale;
        if (!canvas?.getBoundingClientRect || !scale) return null;
        const rect = canvas.getBoundingClientRect();
        if (!rect || !rect.width || !rect.height) return null;
        const displayWidth = scale.width || rect.width;
        const displayHeight = scale.height || rect.height;
        return {
            x: (pageX - rect.left) * (displayWidth / rect.width),
            y: (pageY - rect.top) * (displayHeight / rect.height),
        };
    }"""

OLD_CANVAS = """      canvas: {
        ownerDocument: {"""

NEW_CANVAS = """      canvas: {
        width: 1280,
        height: 720,
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
        ownerDocument: {"""

OLD_SCALE = """    scale: {
      width: 1280,
      height: 720,
      transformX: (x: number) => x,
      transformY: (y: number) => y,
    },"""

NEW_SCALE = """    scale: {
      width: 1280,
      height: 720,
    },"""

OLD_TEST_ANCHOR = "  it('right-click with nothing selected does nothing', () => {"

NEW_TEST_ANCHOR = """  it('ignores right-clicks while the canvas has no measurable bounds', () => {
    const commandMove = vi.fn();
    const { ctx, documentListeners } = makeMockMinimapContext({
      selectedUnits: [{ active: true }],
      unitSystem: { commandMove },
    });
    (ctx.scene.game.canvas as { getBoundingClientRect: () => unknown }).getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      width: 0,
      height: 0,
    });
    const minimap = new MinimapSystem(ctx as never);

    const event = contextMenuEvent();
    expect(() => documentListeners.get('contextmenu')!(event)).not.toThrow();

    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(commandMove).not.toHaveBeenCalled();
    minimap.destroy();
  });

  it('right-click with nothing selected does nothing', () => {"""


def patch(path: Path, pairs):
    text = path.read_text()
    for old, new in pairs:
        count = text.count(old)
        if count != 1:
            raise SystemExit(f"{path}: expected exactly one match, found {count}: {old[:60]!r}")
        text = text.replace(old, new)
    path.write_text(text)


def main() -> None:
    patch(MINIMAP, [(OLD_HANDLER, NEW_HANDLER)])
    patch(TEST, [(OLD_CANVAS, NEW_CANVAS), (OLD_SCALE, NEW_SCALE), (OLD_TEST_ANCHOR, NEW_TEST_ANCHOR)])
    print("patched minimap bounds guard")


if __name__ == "__main__":
    main()
