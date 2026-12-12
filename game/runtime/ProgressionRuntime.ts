import type { ProgressionContext } from './ProgressionContext';
import { CASTLE_GARRISON_FIRE_INTERVAL, SEASON_DURATION_MS } from '../../constants';

const MAX_ONE_SECOND_WINDOWS_PER_UPDATE = 5;
const MAX_POP_WINDOWS_PER_UPDATE = 3;

/**
 * Coordinates the time-based progression pipeline without depending on
 * MainScene: the 1s economy/research/victory/season/world-maintenance window,
 * the 8s population window, the seasonal clock, the garrison fire interval,
 * the auto-save cadence, and per-frame age advancement progress.
 *
 * Cadence decisions and ordering live here; all scene-specific side effects
 * are delegated through {ProgressionServices}. Frame counters that are not
 * part of the serialized episode stay in this module; `seasonTimer` remains
 * scene-owned (it is serialized) and is read/written through the service.
 */
export class ProgressionRuntime {
  private accumulatedTime = 0; // 1s window accumulator (game-scaled dt)
  private accumulatedPopTime = 0; // 8s population window accumulator
  private autoSaveTickCounter = 0;
  private lastGarrisonFireTime = 0;
  private finalStatsPublished = false;

  update(context: ProgressionContext): void {
    const { services, now, dt } = context;

    // Non-critical systems are skipped entirely in stress mode.
    if (services.isStressMode) return;

    // The result overlay has no continue path, so once the final snapshot is
    // published the progression clock must stop. Otherwise seasons keep
    // rolling and depleted gold mines keep respawning behind the result screen.
    if (!services.session.isPlaying && this.finalStatsPublished) {
      this.accumulatedTime = 0;
      return;
    }

    this.accumulatedTime += dt;

    // ── 1s economy/progression window ───────────────────────────────
    // A frame can represent multiple elapsed game seconds after a browser or
    // rendering stall. Catch those windows up now, but cap work per rendered
    // frame so a long suspended-tab delta cannot create an unbounded spike.
    let processedWindows = 0;
    while (this.accumulatedTime >= 1000 && processedWindows < MAX_ONE_SECOND_WINDOWS_PER_UPDATE) {
      this.accumulatedTime -= 1000;
      processedWindows++;

      // Win/lose + dominance (the checks themselves early-return when the
      // game is no longer PLAYING).
      services.victory.check();

      if (services.session.isPlaying) {
        services.economy.tick();
        services.research.tick(1000);
        services.economy.assignJobs();
      } else if (!this.finalStatsPublished) {
        // The session just stopped being PLAYING. The 1s economy tick is the
        // regular stats publisher, and it stops here, so the final snapshot
        // (which opens the victory/defeat screen) must be pushed once now.
        // Publishing here covers every end path: conquest, defeat and
        // territorial dominance. This flag keeps it to a single emit.
        services.economy.publishStats?.();
        this.finalStatsPublished = true;
      }

      // World maintenance only runs while the match is live: the seasonal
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

      // Castle garrison firing, clamped to its own 3s interval.
      if (services.session.isPlaying && now - this.lastGarrisonFireTime >= CASTLE_GARRISON_FIRE_INTERVAL) {
        this.lastGarrisonFireTime = now;
        services.world.fireGarrison();
      }

      // Auto-save every 60 seconds.
      this.autoSaveTickCounter++;
      if (this.autoSaveTickCounter >= 60) {
        this.autoSaveTickCounter = 0;
        services.autoSave.save();
      }
    }

    // ── Per-frame progression while playing ───────────────────────────
    if (services.session.isPlaying) {
      this.accumulatedPopTime += dt;
      let processedPop = 0;
      while (this.accumulatedPopTime >= 8000 && processedPop < MAX_POP_WINDOWS_PER_UPDATE) {
        this.accumulatedPopTime -= 8000;
        processedPop++;
        services.population.tick();
      }
      if (this.accumulatedPopTime >= 8000) this.accumulatedPopTime = 0;

      // Age advancement progress ticking (player only).
      if (services.age.isAdvancing && services.age.nextAge) {
        services.age.progress(dt);
      }
    }
  }
}
