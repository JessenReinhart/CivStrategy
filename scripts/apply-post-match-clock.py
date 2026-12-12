"""One-shot publisher for the post-match progression clock fix (#593).

Applies the reviewed patch to the branch checkout, verifies each anchor occurs
exactly once, then leaves the tree ready for the workflow to commit.
"""
from pathlib import Path

RUNTIME = Path("game/runtime/ProgressionRuntime.ts")
TEST = Path("game/runtime/ProgressionRuntime.test.ts")
CHANGELOG = Path("CHANGELOG.d/2026-12-12-post-match-progression-clock.md")

RUNTIME_OLD_1 = """    if (services.isStressMode) return;

    this.accumulatedTime += dt;
"""

RUNTIME_NEW_1 = """    if (services.isStressMode) return;

    // The result overlay has no continue path, so once the final snapshot is
    // published the progression clock must stop. Otherwise seasons keep
    // rolling and depleted gold mines keep respawning behind the result screen.
    if (!services.session.isPlaying && this.finalStatsPublished) {
      this.accumulatedTime = 0;
      return;
    }

    this.accumulatedTime += dt;
"""

RUNTIME_OLD_2 = """      // Seasonal clock (1-second tick aligned with economy). The scene owns
      // the (serialized) seasonTimer storage; the runtime owns the cadence.
      const seasonMs = services.season.elapsed + 1000;
      if (seasonMs >= SEASON_DURATION_MS) {
        services.season.change();
        services.season.setElapsed(seasonMs - SEASON_DURATION_MS);
      } else {
        services.season.setElapsed(seasonMs);
      }

      // Respawn depleted gold mines (runs regardless of game state).
      services.world.respawnGoldMines(now);
"""

RUNTIME_NEW_2 = """      // World maintenance only runs while the match is live: the seasonal
      // clock changes terrain tint and ambience, and a respawned gold mine is
      // a new harvestable node, so neither may advance after the result.
      if (services.session.isPlaying) {
        // Seasonal clock (1-second tick aligned with economy). The scene owns
        // the (serialized) seasonTimer storage; the runtime owns the cadence.
        const seasonMs = services.season.elapsed + 1000;
        if (seasonMs >= SEASON_DURATION_MS) {
          services.season.change();
          services.season.setElapsed(seasonMs - SEASON_DURATION_MS);
        } else {
          services.season.setElapsed(seasonMs);
        }

        services.world.respawnGoldMines(now);
      }
"""

TEST_OLD = """    expect(services.events).toContain('victoryCheck');
    expect(services.events).toContain('respawnGoldMines');
    expect(services.events).not.toContain('economyTick');
    expect(services.events).not.toContain('researchTick');
    expect(services.events).not.toContain('assignJobs');
    expect(services.events).not.toContain('fireGarrison');
  });
"""

TEST_NEW = """    expect(services.events).toContain('victoryCheck');
    expect(services.events).not.toContain('respawnGoldMines');
    expect(services.events).not.toContain('seasonSetElapsed');
    expect(services.events).not.toContain('economyTick');
    expect(services.events).not.toContain('researchTick');
    expect(services.events).not.toContain('assignJobs');
    expect(services.events).not.toContain('fireGarrison');
  });

  it('stops the progression clock after the result snapshot is published', () => {
    const services = createServices({ isPlaying: false });
    const runtime = new ProgressionRuntime();

    // The first window after the match ends still publishes the final snapshot
    // that opens the result screen, but it must not roll the season or respawn mines.
    runtime.update(createContext(services, 1000, 1000));
    expect(services.events).toContain('victoryCheck');
    expect(services.events).not.toContain('seasonSetElapsed');
    expect(services.events).not.toContain('respawnGoldMines');

    services.events.length = 0;
    runtime.update(createContext(services, 2000, 1000));
    runtime.update(createContext(services, 70000, 68000));

    expect(services.events).toEqual([]);
    expect(services.season.elapsed).toBe(0);
  });
"""

CHANGELOG_TEXT = """- **The world clock now stops when the match ends (#593):** After the victory/defeat banner appears, the season no longer rolls over and depleted gold mines no longer respawn behind the result screen. Once the final Match Summary snapshot is published, the progression clock stops advancing the world, so the frozen scene the player sees is the state they actually finished the match with.
"""


def apply(path: Path, old: str, new: str) -> None:
    text = path.read_text(encoding="utf-8")
    count = text.count(old)
    if count != 1:
        raise SystemExit(f"{path}: expected exactly one anchor, found {count}")
    path.write_text(text.replace(old, new), encoding="utf-8", newline="\n")


apply(RUNTIME, RUNTIME_OLD_1, RUNTIME_NEW_1)
apply(RUNTIME, RUNTIME_OLD_2, RUNTIME_NEW_2)
apply(TEST, TEST_OLD, TEST_NEW)
CHANGELOG.write_text(CHANGELOG_TEXT, encoding="utf-8", newline="\n")
print("patched", RUNTIME, TEST, CHANGELOG)
