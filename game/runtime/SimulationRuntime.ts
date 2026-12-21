import type { SimulationContext } from './SimulationContext';

/** Coordinates the per-frame simulation pipeline without depending on MainScene. */
export class SimulationRuntime {
  update(context: SimulationContext): void {
    const { services, now, dt, profile } = context;

    // The result and the final report are published on the progression window
    // that decides the match. Nothing after that may keep rewriting the world
    // the player is reading, so combat, movement and civilian work stop here.
    if (!services.session.isPlaying) return;

    if (services.spatial.shouldUpdate) {
      profile('updateUnitSpatialHash', () => {
        services.spatial.updateUnitSpatialHash();
      });
    }

    profile('villagerSystem', () => {
      services.villagers.update(now, dt);
    });

    profile('animalSystem', () => {
      services.animals.update(now, dt);
    });

    // Liquid combat must see fresh spatial data before the unit bucket pass.
    profile('liquidCombat', () => {
      services.liquidCombat.precompute();
    });

    profile('unitSystem', () => {
      services.units.update(now, dt);
      services.skirmishKite?.apply(now, dt);
      services.urbanWarfareOverlay?.update(now);
    });

    profile('squadSyncPositions', () => {
      services.squads.syncPositions();
    });

    profile('squadSystem', () => {
      services.squads.update(dt);
    });
  }
}
