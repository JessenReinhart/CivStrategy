#!/usr/bin/env python3
"""One-shot publisher: applies the fog explored save slice to a branch checkout."""
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def read(name: str) -> str:
    return (ROOT / 'scripts' / name).read_text().strip('\n')


def append_block(path: Path, fragment: str) -> None:
    path.write_text(path.read_text().rstrip() + '\n\n' + fragment + '\n')


def replace_once(path: Path, old: str, new: str) -> None:
    text = path.read_text()
    if text.count(old) != 1:
        raise SystemExit(f'{path}: expected exactly one match, found {text.count(old)}')
    path.write_text(text.replace(old, new))


FOG_IMPORT_OLD = """import {
    computeExploredMaskLayout,
    isoToMaskPixel,
    maskDrawTransform,
    type ExploredMaskLayout,
} from '../utils/fogExploredMemory';"""

FOG_IMPORT_NEW = """import {
    computeExploredMaskLayout,
    decodeExploredMemory,
    encodeExploredMemory,
    isoToMaskPixel,
    maskDrawTransform,
    type ExploredMaskLayout,
    type SerializedExploredMemory,
} from '../utils/fogExploredMemory';"""

FOG_METHODS = """    /**
     * Capture the explored memory for a save. The lifted shroud is durable
     * player knowledge: without it a reload drops the player back into a fully
     * unknown map and every scouted mine, forest, and enemy camp is lost.
     */
    public serializeExplored(): SerializedExploredMemory | null {
        if (!this.exploredTexture || !this.exploredLayout) return null;
        const { width, height } = this.exploredLayout;
        if (width <= 0 || height <= 0) return null;

        const pixels = this.exploredTexture.context.getImageData(0, 0, width, height).data;
        const explored = new Uint8Array(width * height);
        for (let i = 0; i < explored.length; i++) {
            if (pixels[i * 4 + 3] > 0) explored[i] = 1;
        }
        return encodeExploredMemory(explored, width, height);
    }

    /** Repaint the explored mask from a save. Returns false for a missing or unusable payload. */
    public restoreExplored(raw: unknown): boolean {
        if (!this.exploredTexture || !this.exploredLayout) return false;
        const { width, height } = this.exploredLayout;
        const explored = decodeExploredMemory(raw, width, height);
        if (!explored) return false;

        const image = this.exploredTexture.context.createImageData(width, height);
        for (let i = 0; i < explored.length; i++) {
            if (!explored[i]) continue;
            const pixel = i * 4;
            image.data[pixel] = 255;
            image.data[pixel + 1] = 255;
            image.data[pixel + 2] = 255;
            image.data[pixel + 3] = 255;
        }
        this.exploredTexture.context.putImageData(image, 0, 0);
        this.exploredTexture.refresh();
        this.exploredDirty = false;
        return true;
    }

"""

FOG_TEST_IMPORT_OLD = """    isoToMaskPixel,
    maskDrawTransform,
} from './fogExploredMemory';"""
FOG_TEST_IMPORT_NEW = """    decodeExploredMemory,
    encodeExploredMemory,
    isoToMaskPixel,
    maskDrawTransform,
} from './fogExploredMemory';"""

SAVE_IMPORT_OLD = "import { sanitizeControlGroups, type SerializedControlGroup } from './controlGroups';"
SAVE_IMPORT_NEW = (
    "import { sanitizeControlGroups, type SerializedControlGroup } from './controlGroups';\n"
    "import type { SerializedExploredMemory } from '../utils/fogExploredMemory';"
)

SAVE_TYPE_OLD = """  controlGroups?: SerializedControlGroup[];
  camera?: SerializedCameraViewport;
};"""
SAVE_TYPE_NEW = """  controlGroups?: SerializedControlGroup[];
  camera?: SerializedCameraViewport;
  fogExplored?: SerializedExploredMemory;
};"""

SAVE_SERIALIZE_OLD = "    ...(camera ? { camera } : {}),"
SAVE_SERIALIZE_NEW = (
    "    ...(camera ? { camera } : {}),\n"
    "    ...(() => { const explored = scene.fogOfWar?.serializeExplored?.(); return explored ? { fogExplored: explored } : {}; })(),"
)

SAVE_DESERIALIZE_OLD = """  restoreResourceNodes(scene, save);

  // 4. Restore research state"""
SAVE_DESERIALIZE_NEW = """  restoreResourceNodes(scene, save);

  // 3b. Reload the shroud the player already lifted. The explored mask is
  // durable knowledge, so a continued game must not start over fully unknown.
  restoreExploredFog(scene, save);

  // 4. Restore research state"""

SAVE_HELPER = """function restoreExploredFog(scene: MainScene, save: SaveGame): void {
  const explored = (save as SaveGameWithResourceNodes).fogExplored;
  if (!explored) return;
  // Optional: fog of war can be disabled for the match or absent in tests.
  scene.fogOfWar?.restoreExplored?.(explored);
}

function restoreResourceNodes(scene: MainScene, save: SaveGame): void {"""


def main() -> None:
    fog = ROOT / 'game/systems/FogOfWarSystem.ts'
    replace_once(fog, FOG_IMPORT_OLD, FOG_IMPORT_NEW)
    head, sep, tail = fog.read_text().rpartition('}')
    if not sep or tail.strip():
        raise SystemExit('FogOfWarSystem: unexpected file ending')
    fog.write_text(head + FOG_METHODS + sep + tail)

    memory = ROOT / 'game/utils/fogExploredMemory.ts'
    append_block(memory, read('fog-pack-code.txt'))

    memory_test = ROOT / 'game/utils/fogExploredMemory.test.ts'
    replace_once(memory_test, FOG_TEST_IMPORT_OLD, FOG_TEST_IMPORT_NEW)
    append_block(memory_test, read('fog-pack-test.txt'))

    save_system = ROOT / 'game/systems/SaveSystem.ts'
    replace_once(save_system, SAVE_IMPORT_OLD, SAVE_IMPORT_NEW)
    replace_once(save_system, SAVE_TYPE_OLD, SAVE_TYPE_NEW)
    replace_once(save_system, SAVE_SERIALIZE_OLD, SAVE_SERIALIZE_NEW)
    replace_once(save_system, SAVE_DESERIALIZE_OLD, SAVE_DESERIALIZE_NEW)
    replace_once(
        save_system,
        'function restoreResourceNodes(scene: MainScene, save: SaveGame): void {',
        SAVE_HELPER,
    )

    test_file = ROOT / 'game/systems/SaveSystem.deserialize.test.ts'
    append_block(test_file, read('fog-save-test.txt'))

    for leftover in ('fog-pack-code.txt', 'fog-pack-test.txt', 'fog-save-test.txt', 'apply-fog-save.py'):
        (ROOT / 'scripts' / leftover).unlink(missing_ok=True)

    print('applied fog explored save slice')


if __name__ == '__main__':
    main()
