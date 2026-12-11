from pathlib import Path

path = Path('game/MainScene.ts')
src = path.read_text(encoding='utf-8')
if 'shouldAdvancePostMatchWorld' in src:
    print('MainScene already gated')
    raise SystemExit(0)

import_anchor = "import { serializeGame, saveToLocalStorage, loadFromLocalStorage, deserializeGame, isPendingLoad, clearPendingLoad } from './systems/SaveSystem';"
if src.count(import_anchor) != 1:
    raise SystemExit('import anchor missing')
src = src.replace(
    import_anchor,
    import_anchor + "\nimport { shouldAdvancePostMatchWorld } from './runtime/postMatchWorldGate';",
    1,
)

old = """      if (!this.stressTestConfig) {
        t0 = this.profileStart('buildingManager');
        this.buildingManager.update();
        this.profileEnd('buildingManager', t0);
        this.updateTrainingQueues(dt);
"""
new = """      if (!this.stressTestConfig) {
        // The result screen is the record of the finished match: Barracks
        // queues, House construction and repairs must not change the world
        // behind the banner. Simulation actors stop in the simulation
        // coordinator; these two are the scene-owned world mutators.
        if (shouldAdvancePostMatchWorld(this.gameResult)) {
          t0 = this.profileStart('buildingManager');
          this.buildingManager.update();
          this.profileEnd('buildingManager', t0);
          this.updateTrainingQueues(dt);
        }
"""
if src.count(old) != 1:
    raise SystemExit('gate anchor missing')
src = src.replace(old, new, 1)
path.write_text(src, encoding='utf-8')
print('patched MainScene')
