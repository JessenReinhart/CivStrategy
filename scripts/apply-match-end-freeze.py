"""Apply the match-end simulation freeze slice (#558) to the branch tree."""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

SERVICES = ROOT / "game/runtime/SimulationServices.ts"
RUNTIME = ROOT / "game/runtime/SimulationRuntime.ts"
TESTS = ROOT / "game/runtime/SimulationRuntime.test.ts"
CHANGELOG = ROOT / "CHANGELOG.d/2026-12-11-match-end-freeze.md"


def patch(path: Path, replacements):
    text = path.read_text(encoding="utf-8")
    for old, new, expected in replacements:
        found = text.count(old)
        if found != expected:
            raise SystemExit(f"{path}: expected {expected} of {old[:50]!r}, found {found}")
        text = text.replace(old, new)
    path.write_text(text, encoding="utf-8")


patch(SERVICES, [(
    "import type { GameContext, GameSceneAccessor } from './GameContext';\n"
    "\n"
    "/** Capabilities consumed by the simulation coordinator. */\n"
    "export interface SimulationServices {\n"
    "  readonly spatial: {",
    "import type { GameContext, GameSceneAccessor } from './GameContext';\n"
    "import { GameResult } from '../../types';\n"
    "\n"
    "/** Capabilities consumed by the simulation coordinator. */\n"
    "export interface SimulationServices {\n"
    "  /**\n"
    "   * Match session gate. A decided result makes the battle history, so the\n"
    "   * coordinator must stop advancing world actors behind the result banner.\n"
    "   */\n"
    "  readonly session: {\n"
    "    readonly isPlaying: boolean;\n"
    "  };\n"
    "\n"
    "  readonly spatial: {",
    1,
), (
    "  return {\n"
    "    spatial: {\n"
    "      get shouldUpdate() {",
    "  return {\n"
    "    session: {\n"
    "      // Only an explicit decided result stops the world. Lightweight hosts and\n"
    "      // pre-bootstrap frames have no result yet and must keep simulating.\n"
    "      get isPlaying() {\n"
    "        const result = context.state?.getSnapshot?.().gameResult\n"
    "          ?? (context.scene as { gameResult?: GameResult } | undefined)?.gameResult;\n"
    "        return result === undefined || result === GameResult.PLAYING;\n"
    "      },\n"
    "    },\n"
    "    spatial: {\n"
    "      get shouldUpdate() {",
    1,
)])

patch(RUNTIME, [(
    "  update(context: SimulationContext): void {\n"
    "    const { services, now, dt, profile } = context;\n"
    "\n"
    "    if (services.spatial.shouldUpdate) {",
    "  update(context: SimulationContext): void {\n"
    "    const { services, now, dt, profile } = context;\n"
    "\n"
    "    // The result and the final report are published on the progression window\n"
    "    // that decides the match. Nothing after that may keep rewriting the world\n"
    "    // the player is reading, so combat, movement and civilian work stop here.\n"
    "    if (!services.session.isPlaying) return;\n"
    "\n"
    "    if (services.spatial.shouldUpdate) {",
    1,
)])

patch(TESTS, [(
    "import { createMainSceneSimulationBridge } from './MainSceneSimulationBridge';\n"
    "import type { SimulationContext } from './SimulationContext';\n"
    "import type { SimulationServices } from './SimulationServices';\n"
    "import type { MainScene } from '../MainScene';",
    "import { createMainSceneSimulationBridge } from './MainSceneSimulationBridge';\n"
    "import { createSimulationServices } from './SimulationServices';\n"
    "import type { GameContext } from './GameContext';\n"
    "import type { SimulationContext } from './SimulationContext';\n"
    "import type { SimulationServices } from './SimulationServices';\n"
    "import type { MainScene } from '../MainScene';\n"
    "import { GameResult } from '../../types';",
    1,
), (
    "  const services: SimulationServices = {\n"
    "    spatial: {",
    "  const services: SimulationServices = {\n"
    "    session: { isPlaying: true },\n"
    "    spatial: {",
    1,
), (
    "    const services: SimulationServices = {\n"
    "      spatial: {",
    "    const services: SimulationServices = {\n"
    "      session: { isPlaying: true },\n"
    "      spatial: {",
    2,
), (
    "    expect(labels).toEqual([\n"
    "      'updateUnitSpatialHash',\n"
    "      'villagerSystem',\n"
    "      'animalSystem',\n"
    "      'liquidCombat',\n"
    "      'unitSystem',\n"
    "      'squadSyncPositions',\n"
    "      'squadSystem',\n"
    "    ]);\n"
    "  });\n"
    "});",
    "    expect(labels).toEqual([\n"
    "      'updateUnitSpatialHash',\n"
    "      'villagerSystem',\n"
    "      'animalSystem',\n"
    "      'liquidCombat',\n"
    "      'unitSystem',\n"
    "      'squadSyncPositions',\n"
    "      'squadSystem',\n"
    "    ]);\n"
    "  });\n"
    "\n"
    "  it('stops every simulation stage once the match result is decided', () => {\n"
    "    const services = createServices(true);\n"
    "    const events = (services as SimulationServices & { events: string[] }).events;\n"
    "    (services.session as { isPlaying: boolean }).isPlaying = false;\n"
    "\n"
    "    new SimulationRuntime().update(createContext(services));\n"
    "\n"
    "    expect(events).toEqual([]);\n"
    "  });\n"
    "\n"
    "  it('derives the session gate from the authoritative game result', () => {\n"
    "    const servicesFor = (gameResult: GameResult) => createSimulationServices({\n"
    "      state: { getSnapshot: () => ({ gameResult }) },\n"
    "      entities: {},\n"
    "      systems: {},\n"
    "      events: {},\n"
    "      scene: {},\n"
    "    } as unknown as GameContext);\n"
    "\n"
    "    expect(servicesFor(GameResult.PLAYING).session.isPlaying).toBe(true);\n"
    "    expect(servicesFor(GameResult.WON).session.isPlaying).toBe(false);\n"
    "    expect(servicesFor(GameResult.LOST).session.isPlaying).toBe(false);\n"
    "  });\n"
    "});",
    1,
)])

CHANGELOG.write_text(
    "- _Fix:_ The simulation now stops the moment a match result is decided, so the battle no longer keeps fighting, killing and gathering behind the victory/defeat banner after the final report was published (#558).\n",
    encoding="utf-8",
)

print("MATCH_END_FREEZE_APPLIED")
