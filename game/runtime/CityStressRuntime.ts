import Phaser from 'phaser';
import { BUILDINGS } from '../../constants';
import { BuildingType, UnitType } from '../../types';
import type { MainScene } from '../MainScene';
import {
  buildCityStressPlan,
  type CityStressTelemetrySnapshot,
} from './CityStressScenarioModel';

function canPlaceStressBuilding(scene: MainScene, x: number, y: number, type: BuildingType): boolean {
  const def = BUILDINGS[type];
  if (!def) return false;
  const waterLevel = scene.terrainSystem.getWaterLevel();
  const halfWidth = def.width / 2;
  const halfHeight = def.height / 2;
  const samplePoints: [number, number][] = [
    [x, y],
    [x - halfWidth, y - halfHeight],
    [x + halfWidth, y - halfHeight],
    [x - halfWidth, y + halfHeight],
    [x + halfWidth, y + halfHeight],
  ];
  if (samplePoints.some(([sx, sy]) => scene.terrainSystem.getHeightAt(sx, sy) < waterLevel)) {
    return false;
  }
  if (!scene.terrainSystem.getSlopeAt(x, y).isBuildable) return false;

  const existing = scene.buildings?.getChildren?.() as Phaser.GameObjects.Rectangle[] | undefined;
  if (existing) {
    const pad = 10;
    for (const b of existing) {
      const bDef = b.getData?.('def') as { width?: number; height?: number } | undefined;
      const bw = (bDef?.width ?? 48) / 2 + halfWidth + pad;
      const bh = (bDef?.height ?? 48) / 2 + halfHeight + pad;
      if (Math.abs(b.x - x) < bw && Math.abs(b.y - y) < bh) {
        return false;
      }
    }
  }
  return true;
}

export function collectCityStressTelemetry(scene: MainScene): CityStressTelemetrySnapshot {
  const panic = scene.ambientSystem?.getPanicStats?.() ?? {
    activeCount: scene.getAmbientCitizenCount(),
    panickingCount: 0,
    shelteredCount: 0,
  };
  const systems = (scene as unknown as {
    systems?: {
      logisticsCartSystem?: { getStats?: () => { activeCarts: number } };
      contextualPropSystem?: { getPropCount?: () => number };
      emergentDistrictSystem?: { getDistricts?: () => readonly unknown[] };
    };
  }).systems;
  const logistics = systems?.logisticsCartSystem?.getStats?.();
  const roadStats = scene.terrainSystem?.emergentRoads?.getStats?.();
  const combatUnits = scene.units
    ? (scene.units.getChildren() as Phaser.GameObjects.GameObject[]).filter((u) => {
        const active = (u as { active?: boolean }).active !== false;
        const type = u.getData?.('unitType');
        return active && type !== UnitType.VILLAGER;
      }).length
    : 0;

  return {
    density: scene.stressTestConfig?.density ?? 'high',
    enableEnemies: scene.stressTestConfig?.enableEnemies === true,
    buildings: scene.buildings ? scene.buildings.getChildren().length : 0,
    population: scene.population,
    maxPopulation: scene.maxPopulation,
    ambientCitizens: panic.activeCount,
    panickingCivilians: panic.panickingCount,
    shelteredCivilians: panic.shelteredCount,
    props: systems?.contextualPropSystem?.getPropCount?.() ?? 0,
    activeCarts: logistics?.activeCarts ?? 0,
    districts: systems?.emergentDistrictSystem?.getDistricts?.().length ?? 0,
    combatUnits,
    roadCells: roadStats?.totalActiveCells ?? 0,
  };
}

export function runCityStressScenario(scene: MainScene): CityStressTelemetrySnapshot | null {
  if (!scene.stressTestConfig?.city) return null;

  const density = scene.stressTestConfig.density ?? 'high';
  const enableEnemies = scene.stressTestConfig.enableEnemies === true;
  const centerX = scene.mapWidth / 2;
  const centerY = scene.mapHeight / 2;

  const plan = buildCityStressPlan({
    centerX,
    centerY,
    density,
    enableEnemies,
    combatUnitCount:
      scene.stressTestConfig.unitCount && scene.stressTestConfig.unitCount > 0
        ? scene.stressTestConfig.unitCount
        : undefined,
  });

  scene.terrainSystem.flattenAroundWorld(
    centerX,
    centerY,
    620,
    scene.terrainSystem.getWaterLevel() + 0.06,
  );
  scene.pathfinder.applyWaterMask(
    (wx, wy) => scene.terrainSystem.getHeightAt(wx, wy),
    scene.terrainSystem.getWaterLevel(),
  );

  // Advance to Town Age so modular age-evolving buildings, roads, and props display full fidelity.
  scene.currentAge = plan.targetAge;

  let spawnedBuildings = 0;
  const placedAnchors: Array<{ x: number; y: number; type: BuildingType; owner: number }> = [];
  for (let i = 0; i < plan.buildings.length; i++) {
    const entry = plan.buildings[i];
    let placed = false;
    for (let attempt = 0; attempt < 16 && !placed; attempt++) {
      const ringOffset = attempt === 0 ? 0 : 18 + attempt * 10;
      const offsetAngle = attempt * 1.15;
      const bx = entry.x + Math.cos(offsetAngle) * ringOffset;
      const by = entry.y + Math.sin(offsetAngle) * ringOffset;
      if (!canPlaceStressBuilding(scene, bx, by, entry.type)) continue;
      scene.entityFactory.spawnBuilding(entry.type, bx, by, 0);
      placedAnchors.push({ x: bx, y: by, type: entry.type, owner: 0 });
      spawnedBuildings++;
      placed = true;
    }
  }

  // Pre-warm emergent arterial roads so streets, road-facing props, and carts read immediately.
  const emergentRoads = scene.terrainSystem?.emergentRoads;
  if (emergentRoads) {
    for (const spoke of plan.roadSpokes) {
      const dx = spoke.toX - spoke.fromX;
      const dy = spoke.toY - spoke.fromY;
      const dist = Math.hypot(dx, dy);
      const steps = Math.max(2, Math.ceil(dist / 24));
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        emergentRoads.recordTrafficAt(
          spoke.fromX + dx * t,
          spoke.fromY + dy * t,
          spoke.heat,
          plan.targetAge,
        );
      }
    }
    emergentRoads.seedSettlementPaths(placedAnchors, plan.targetAge);
  }

  // Layered population: bounded heavyweight villagers + high statistical population for pooled ambient crowds.
  scene.population = plan.statisticalPopulation;
  scene.maxPopulation = plan.maxPopulation;
  for (const v of plan.villagers) {
    scene.villagerSystem.spawnVillager(v.x, v.y, 0);
  }

  // Optional combined City + Siege Combat: spawn defending garrison & approaching enemy raiders.
  let spawnedCombatUnits = 0;
  if (plan.enableEnemies && plan.combatUnits.length > 0) {
    scene.peacefulMode = false;
    const defenders: Phaser.GameObjects.GameObject[] = [];
    const attackers: Phaser.GameObjects.GameObject[] = [];
    for (const unitPlan of plan.combatUnits) {
      const unit = scene.entityFactory.spawnUnit(
        unitPlan.unitType,
        unitPlan.x,
        unitPlan.y,
        unitPlan.owner,
      );
      if (unit) {
        spawnedCombatUnits++;
        if (unitPlan.owner === 0) {
          defenders.push(unit);
        } else {
          attackers.push(unit);
        }
      }
    }
    if (attackers.length > 0 && defenders.length > 0) {
      scene.unitSystem.commandAttack(attackers, defenders[0]);
      scene.unitSystem.commandAttack(defenders, attackers[0]);
    }
  }

  const systems = (scene as unknown as {
    systems?: {
      emergentDistrictSystem?: { recompute?: () => void };
      logisticsCartSystem?: { syncRoutes?: (nowMs?: number) => void };
    };
  }).systems;
  systems?.emergentDistrictSystem?.recompute?.();
  systems?.logisticsCartSystem?.syncRoutes?.(scene.gameTime);
  scene.economySystem.updateStats();
  scene.cameras.main.zoomTo(0.42, 1000);
  scene.cameras.main.centerOn(centerX + (plan.enableEnemies ? 120 : 0), centerY);

  const telemetry = collectCityStressTelemetry(scene);
  const banner = plan.enableEnemies
    ? `CITY SIEGE STRESS: ${spawnedBuildings} buildings, ${telemetry.population} pop, ${spawnedCombatUnits} combat units`
    : `LIVING CITY STRESS: ${spawnedBuildings} buildings, ${telemetry.population} pop, ${telemetry.districts} districts`;
  scene.feedbackSystem.showFloatingText(
    centerX,
    centerY,
    banner,
    plan.enableEnemies ? '#ef4444' : '#D4AF37',
  );
  console.warn(
    `[CITY STRESS] Density=${density}, siege=${plan.enableEnemies}, buildings=${spawnedBuildings}, population=${telemetry.population}, ambient=${telemetry.ambientCitizens}, districts=${telemetry.districts}, combatUnits=${spawnedCombatUnits}`,
  );
  return telemetry;
}
