import { EVENTS } from '../constants';
import { BuildingType, UnitType } from '../types';
import { evaluateAgeAdvance, type AgeAdvanceBuilding } from './runtime/AgeAdvanceRequirementModel';
import { toIso } from './utils/iso';
import { createGameLoadFailureDetail, dispatchGameLoadProgress } from '../utils/gameLoading';
import { bootstrapPlayerScene } from './bootstrap/PlayerSceneBootstrap';
import { stripDevelopmentHotkeys } from './bootstrap/normalMatchHotkeys';
import { MainScene } from './MainScene';
import {
  getPlayerTrainingSelectedBuilding,
  handlePlayerTrainingRequest,
} from './playerTrainingRequest';
import { treatyMinutesToMilliseconds } from './treatyDuration';
import { installPauseControl } from './runtime/pauseState';
import {
  collectCityStressTelemetry,
  runCityStressScenario,
} from './runtime/CityStressRuntime';
import type { CityStressTelemetrySnapshot } from './runtime/CityStressScenarioModel';

export class PlayerMainScene extends MainScene {
  override init(data: Parameters<MainScene['init']>[0]): void {
    super.init(data);
    // Match setup's public contract: treatyLength is supplied in minutes,
    // while combat systems consume the live scene value in milliseconds.
    this.treatyLength = treatyMinutesToMilliseconds(data.treatyLength);
  }

  override setupCityStress(): void {
    runCityStressScenario(this);
  }

  private collectAgeAdvanceBuildings(): AgeAdvanceBuilding[] {
    return this.buildings.getChildren().map((building) => {
      const def = building.getData('def') as { type?: BuildingType } | undefined;
      return {
        owner: building.getData('owner') as number | undefined,
        type: def?.type,
        hp: building.getData('hp') as number | undefined,
        constructionComplete: building.getData('constructionComplete') as boolean | undefined,
      };
    });
  }

  override startAgeAdvancement(): void {
    if (this.isAdvancing) return;
    const result = evaluateAgeAdvance(
      this.currentAge,
      this.resources,
      this.collectAgeAdvanceBuildings(),
    );
    if (!result.ok) {
      if (result.reason !== 'no-next-age') {
        this.feedbackSystem.showFloatingText(
          this.cameras.main.worldView.centerX,
          this.cameras.main.worldView.centerY,
          result.message,
          '#ff6b6b',
        );
      }
      return;
    }
    const { nextAge, config } = result;
    this.gameState.spendResources({ food: config.cost.food, gold: config.cost.gold });
    this.isAdvancing = true;
    this.nextAge = nextAge;
    this.ageProgress = 0;
    const tc = this.buildings.getChildren().find(
      (b) => b.getData('owner') === 0 && b.getData('def')?.type === BuildingType.TOWN_CENTER,
    ) as unknown as { x: number; y: number } | undefined;
    if (tc) {
      this.proceduralSound.playAgeAdvance(tc.x, tc.y);
      const iso = toIso(tc.x, tc.y);
      this.feedbackSystem.showFloatingText(iso.x, iso.y - 40, 'Researching ' + config.name + '...', '#facc15');
    }
  }

  public getCityStressTelemetry(): CityStressTelemetrySnapshot {
    return collectCityStressTelemetry(this);
  }

  override create(): void {
    // React owns the loading UI. Rendering the half-built Phaser world during
    // every cooperative yield wastes the main thread and can freeze low-memory
    // browsers even though generation itself is time-sliced. Keep this scene
    // out of the render pass until bootstrap has completed.
    this.scene.setVisible(false);

    void bootstrapPlayerScene(this)
      .then(() => {
        // Hidden stress/debug keys (F3, I, F5/F6/F7) keep their bindings only in
        // stress sessions; strip them before the normal match becomes playable.
        stripDevelopmentHotkeys(this.input.keyboard, this.stressTestConfig);
        // Pause is a live-match state: only expose it once the world is playable,
        // and let it leave with the scene so it never lingers on the menu.
        installPauseControl(this);
        this.scene.setVisible(true);
      })
      .catch((error: unknown) => {
        console.error('[PlayerMainScene] World bootstrap failed:', error);
        dispatchGameLoadProgress(createGameLoadFailureDetail(error));
      });
  }

  override update(time: number, delta: number): void {
    // Phaser does not await an async create lifecycle. Keep the simulation
    // dormant while cooperative bootstrap yields to the browser.
    if (!this.isReady) return;

    const selectedBuilding = this.inputManager.selectedBuilding;
    if (selectedBuilding?.active === false) {
      // Building destruction invalidates the selection immediately. Keeping a
      // dead Phaser object selected leaves React advertising actions that no
      // longer have an authoritative world entity behind them.
      this.inputManager.selectedBuilding = null;
      this.game.events.emit(EVENTS.BUILDING_SELECTED, null);
    }

    super.update(time, delta);
    this.graphicsQuality?.update(performance.now(), document.visibilityState === 'hidden');
  }

  override handleUnitSpawnRequest(type: UnitType): void {
    handlePlayerTrainingRequest({
      // Queued units already own a population slot.
      population: this.population + this.getQueuedTrainingPopulation(),
      maxPopulation: this.maxPopulation,
      onPopulationCap: () => {
        this.feedbackSystem.showFloatingText(
          this.cameras.main.worldView.centerX,
          this.cameras.main.worldView.centerY,
          'Population cap reached! Build a House.',
          '#ff6b6b',
        );
      },
      train: () => {
        const selectedBuilding = this.inputManager.selectedBuilding;
        this.inputManager.selectedBuilding = getPlayerTrainingSelectedBuilding(selectedBuilding);
        try {
          super.handleUnitSpawnRequest(type);
        } finally {
          if (selectedBuilding?.active === false) {
            // Training can race the next scene update after destruction. Keep
            // this fallback guard so a dead building cannot be restored even
            // when the request lands before the lifecycle cleanup frame.
            this.inputManager.selectedBuilding = null;
            this.game.events.emit(EVENTS.BUILDING_SELECTED, null);
          } else {
            this.inputManager.selectedBuilding = selectedBuilding;
          }
        }
      },
    });
  }
}
