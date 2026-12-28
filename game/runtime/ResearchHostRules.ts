import { BUILDINGS } from '../../constants';
import type { BuildingType } from '../../types';

/** Minimal building record the research host rule reads from the scene. */
export interface ResearchHostBuildingLike {
  active?: boolean;
  getData?: (key: string) => unknown;
}

function matchesHostType(
  building: ResearchHostBuildingLike,
  hostTypes: readonly BuildingType[],
): BuildingType | null {
  if (!building || building.active === false) return null;
  const getData = building.getData;
  if (typeof getData !== 'function') return null;
  const def = getData('def') as { type?: unknown } | undefined;
  const type = def?.type as BuildingType | undefined;
  if (!type || !hostTypes.includes(type)) return null;
  if (getData('owner') !== 0) return null;
  if (getData('constructionComplete') === false) return null;
  const hp = getData('hp');
  if (typeof hp === 'number' && Number.isFinite(hp) && hp <= 0) return null;
  return type;
}

/**
 * Picks the host building type for a player research start from the buildings
 * the player actually owns. Returns null when the player owns no finished,
 * standing building of any type listed in the tech's `hostBuildingTypes`.
 */
export function resolveResearchHostType(
  hostTypes: readonly BuildingType[] | undefined,
  buildings: readonly ResearchHostBuildingLike[] | undefined,
): BuildingType | null {
  if (!hostTypes || hostTypes.length === 0 || !buildings || buildings.length === 0) return null;
  for (let h = 0; h < hostTypes.length; h++) {
    const wanted = hostTypes[h];
    for (let i = 0; i < buildings.length; i++) {
      if (matchesHostType(buildings[i], hostTypes) === wanted) return wanted;
    }
  }
  return null;
}

/** Builds the player-facing warning shown when no host building exists. */
export function formatMissingResearchHostMessage(
  techName: string,
  hostTypes: readonly BuildingType[],
): string {
  const names = hostTypes.map((type) => BUILDINGS[type]?.name ?? String(type));
  let list: string;
  if (names.length === 0) list = 'Town Center';
  else if (names.length === 1) list = names[0];
  else if (names.length === 2) list = `${names[0]} or ${names[1]}`;
  else list = `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
  return `${techName} requires a completed ${list}.`;
}
