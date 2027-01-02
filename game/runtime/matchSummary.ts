import { Age, GameResult, VictoryType } from '../../types';
import type { GameContext } from './GameContext';

/**
 * End-of-match Living City & Realm highlights captured once when the match
 * concludes. Omitted when no Living City activity occurred (e.g. minimal
 * test harnesses or immediate early surrender).
 */
export interface LivingCityMatchSummary {
  districts: number;
  thrivingDistricts: number;
  topDistrictName: string | null;
  satellites: number;
  connectedSatellites: number;
  roadTiles: number;
  pavedRoadTiles: number;
  convoyDeliveries: number;
  convoyRaids: number;
  escortSaves: number;
}

/**
 * Result-screen snapshot: what the player built and held when the match ended.
 * `territoryPercent` is only meaningful for a dominance win, so it stays null
 * for conquest and defeat.
 */
export interface MatchSummary {
  matchTimeSeconds: number;
  age: Age;
  population: number;
  maxPopulation: number;
  /** Completed player buildings standing when the match ended. */
  buildings: number;
  army: number;
  villagers: number;
  territoryPercent: number | null;
  /** How the match ended; null while it is still running. */
  result: GameResult | null;
  victoryType: VictoryType | null;
  /** Optional Living City & Realm snapshot when settlement activity occurred. */
  livingCity?: LivingCityMatchSummary;
}

/** Window event that carries the summary from the simulation to the React overlay. */
export const MATCH_SUMMARY_EVENT = 'civstrategy:match-summary';

/**
 * Window event that scopes the report to one match. The report overlay lives
 * above the React app for the whole session, so it must be told when the match
 * it describes is gone (back to menu, or a new match).
 */
export const MATCH_SUMMARY_CLEARED_EVENT = 'civstrategy:match-summary-cleared';

export interface MatchOutcome {
  label: 'Victory' | 'Defeat';
  detail: string;
}

/** Player-facing wording for the result banner; null while the match is live. */
export function describeMatchOutcome(
  result: GameResult | null,
  victoryType: VictoryType | null,
): MatchOutcome | null {
  if (result === GameResult.WON) {
    return {
      label: 'Victory',
      detail: victoryType === VictoryType.DOMINANCE
        ? 'Territorial dominance achieved'
        : 'The enemy civilization has fallen',
    };
  }
  if (result === GameResult.LOST) {
    return { label: 'Defeat', detail: 'Your civilization has been destroyed' };
  }
  return null;
}

type EntityView = {
  active?: boolean;
  unitType?: string;
  getData?(key: string): unknown;
};

function activeEntities(collect: () => unknown): EntityView[] {
  const group = collect() as { getChildren?: () => unknown[] } | null | undefined;
  const children = group?.getChildren?.() ?? [];
  return children.filter(
    (child): child is EntityView => !!child && typeof child === 'object',
  );
}

function ownerOf(entity: EntityView): unknown {
  return entity.getData?.('owner');
}

/**
 * A player House is a build site while `constructionComplete === false`: it
 * has no roof, gives no housing and does not count as territory yet. The
 * end-of-match report must not list it as a finished building.
 */
function isUnfinishedBuilding(entity: EntityView): boolean {
  return entity.getData?.('constructionComplete') === false;
}

function safeNonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

/**
 * Collects Living City & Realm accomplishments from optional runtime systems.
 * Returns undefined when no Living City activity was recorded so minimal
 * matches and legacy harnesses stay uncluttered.
 */
export function collectLivingCityMatchSummary(
  context: GameContext,
): LivingCityMatchSummary | undefined {
  const systems = context.systems;
  if (!systems) return undefined;

  const districtSystem = systems.getEmergentDistrictSystem?.();
  const rawDistricts = districtSystem?.getDistricts?.() ?? [];
  const districts = rawDistricts.length;
  let thrivingDistricts = 0;
  let topDistrictName: string | null = null;
  let topScore = -1;

  for (let i = 0; i < rawDistricts.length; i++) {
    const d = rawDistricts[i];
    if (d.status === 'thriving') thrivingDistricts++;
    const score = (d.prosperity ?? 0) * 100 + (d.buildingCount ?? 0);
    if (d.name && score > topScore) {
      topScore = score;
      topDistrictName = d.name;
    }
  }

  const realm = districtSystem?.getRealmOverview?.();
  const satellites = safeNonNegativeInt(realm?.satelliteCount);
  const connectedSatellites = Math.min(satellites, safeNonNegativeInt(realm?.connectedSatellites));

  const roadStats = systems.getTerrainSystem?.()?.emergentRoads?.getStats?.();
  const roadTiles = safeNonNegativeInt(roadStats?.totalActiveCells);
  const pavedRoadTiles = Math.min(roadTiles, safeNonNegativeInt(roadStats?.pavedCells));

  const logisticsStats = systems.getLogisticsCartSystem?.()?.getStats?.();
  const convoyDeliveries = safeNonNegativeInt(logisticsStats?.totalDeliveries);
  const convoyRaids = safeNonNegativeInt(logisticsStats?.totalRaids);
  const escortSaves = safeNonNegativeInt(logisticsStats?.totalEscortSaves);

  const hasAnySignal =
    districts > 0 ||
    satellites > 0 ||
    roadTiles > 0 ||
    convoyDeliveries > 0 ||
    convoyRaids > 0 ||
    escortSaves > 0;

  if (!hasAnySignal) return undefined;

  return {
    districts,
    thrivingDistricts,
    topDistrictName,
    satellites,
    connectedSatellites,
    roadTiles,
    pavedRoadTiles,
    convoyDeliveries,
    convoyRaids,
    escortSaves,
  };
}

interface VillagerView {
  readonly owner?: number;
  readonly visual?: { readonly active?: boolean } | null;
}

interface VillagerSystemView {
  getVillagersByOwner?(owner: number): readonly VillagerView[];
  getAllVillagers?(): readonly VillagerView[];
}

/**
 * Player villagers live in VillagerSystem, not the military units group. Returns
 * null only when no villager system is available so legacy hosts can fall back
 * to counting Villager entries in the units group.
 */
function countPlayerVillagersFromSystem(context: GameContext): number | null {
  const systems = context.systems as GameContext['systems'] & {
    getVillagerSystem?: () => VillagerSystemView | null | undefined;
  };
  const villagerSystem = systems?.getVillagerSystem?.();
  if (!villagerSystem) return null;

  let villagers: readonly VillagerView[] | undefined;
  if (typeof villagerSystem.getVillagersByOwner === 'function') {
    villagers = villagerSystem.getVillagersByOwner(0);
  } else if (typeof villagerSystem.getAllVillagers === 'function') {
    villagers = villagerSystem.getAllVillagers();
  }
  if (!Array.isArray(villagers)) return null;

  let count = 0;
  for (let i = 0; i < villagers.length; i++) {
    const villager = villagers[i];
    if (!villager) continue;
    if (villager.owner !== undefined && villager.owner !== 0) continue;
    if (villager.visual && villager.visual.active === false) continue;
    count++;
  }
  return count;
}

/**
 * Counts the player's surviving forces. Villagers come from VillagerSystem (the
 * authoritative civilian store); every other living owned unit type is army.
 */
export function buildMatchSummary(context: GameContext): MatchSummary {
  const snapshot = context.state.getSnapshot();
  // The simulation clock is in milliseconds. The report stores whole seconds.
  const rawGameTimeMs = snapshot.gameTime;
  const gameTimeMs =
    typeof rawGameTimeMs === 'number' && Number.isFinite(rawGameTimeMs)
      ? Math.max(0, rawGameTimeMs)
      : 0;

  let army = 0;
  let unitVillagers = 0;
  for (const entity of activeEntities(() => context.entities.getUnits())) {
    if (entity.active === false || ownerOf(entity) !== 0) continue;
    const type = (entity.getData?.('unitType') ?? entity.unitType) as string | undefined;
    if (type === 'Villager') unitVillagers++;
    else if (type && type !== 'Animal') army++;
  }
  const systemVillagers = countPlayerVillagersFromSystem(context);
  const villagers = systemVillagers ?? unitVillagers;

  const buildings = activeEntities(() => context.entities.getBuildings()).filter(
    (entity) =>
      entity.active !== false
      && ownerOf(entity) === 0
      && !isUnfinishedBuilding(entity),
  ).length;

  const livingCity = collectLivingCityMatchSummary(context);

  return {
    matchTimeSeconds: Math.round(gameTimeMs / 1000),
    age: snapshot.currentAge ?? Age.VILLAGE,
    population: snapshot.population,
    maxPopulation: snapshot.maxPopulation,
    buildings,
    army,
    villagers,
    territoryPercent:
      snapshot.victoryType === VictoryType.DOMINANCE ? snapshot.playerTerritoryPercent : null,
    result: snapshot.gameResult ?? null,
    victoryType: snapshot.victoryType ?? null,
    ...(livingCity ? { livingCity } : {}),
  };
}

/** Publishes the summary to the UI once, when the match result is final. */
export function publishMatchSummary(context: GameContext): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<MatchSummary>(MATCH_SUMMARY_EVENT, { detail: buildMatchSummary(context) }));
}

/** Subscribes to published summaries. Returns an unsubscribe function. */
export function subscribeMatchSummary(listener: (summary: MatchSummary) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (event: Event) => listener((event as CustomEvent<MatchSummary>).detail);
  window.addEventListener(MATCH_SUMMARY_EVENT, handler);
  return () => window.removeEventListener(MATCH_SUMMARY_EVENT, handler);
}

/** Drops the report because the match session it described has ended. */
export function clearMatchSummary(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(MATCH_SUMMARY_CLEARED_EVENT));
}

/** Subscribes to session-end clears. Returns an unsubscribe function. */
export function subscribeMatchSummaryCleared(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => listener();
  window.addEventListener(MATCH_SUMMARY_CLEARED_EVENT, handler);
  return () => window.removeEventListener(MATCH_SUMMARY_CLEARED_EVENT, handler);
}
