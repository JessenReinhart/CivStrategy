import { BuildingType } from '../../types';
import type { DistrictArchetype, EmergentDistrict } from './EmergentDistrictModel';
import { SETTLEMENT_CLUSTER_RADIUS, type RealmSettlement } from './RealmSettlementModel';

export type PlacementContextRingTone = 'none' | 'synergy' | 'outpost' | 'danger';

export interface UrbanPlacementContextInput {
  readonly x: number;
  readonly y: number;
  readonly buildingType: BuildingType;
  readonly districts?: readonly EmergentDistrict[];
  readonly settlements?: readonly RealmSettlement[];
  readonly clusterRadius?: number;
}

export interface UrbanPlacementContextResult {
  readonly label?: string;
  readonly ringTone: PlacementContextRingTone;
  readonly districtName?: string;
  readonly settlementName?: string;
  readonly hasSynergy: boolean;
  readonly underAttack: boolean;
  readonly foundsOutpost: boolean;
}

/** Extra detection padding around a district's outer radius when hovering nearby. */
export const DISTRICT_PREVIEW_MARGIN_PX = 90;

/** Extra detection padding around a settlement's radius when hovering nearby. */
export const SETTLEMENT_PREVIEW_MARGIN_PX = 100;

const BUILDING_ARCHETYPE: Partial<Record<BuildingType, DistrictArchetype>> = {
  [BuildingType.TOWN_CENTER]: 'civic',
  [BuildingType.CATHEDRAL]: 'civic',
  [BuildingType.AMPHITHEATER]: 'civic',
  [BuildingType.BATHHOUSE]: 'civic',
  [BuildingType.TAVERN]: 'civic',
  [BuildingType.SMALL_PARK]: 'civic',
  [BuildingType.BONFIRE]: 'civic',
  [BuildingType.MARKET]: 'market',
  [BuildingType.LUMBER_CAMP]: 'craftsmen',
  [BuildingType.FARM]: 'farmlands',
  [BuildingType.HUNTERS_LODGE]: 'farmlands',
  [BuildingType.HOUSE]: 'residential',
  [BuildingType.BARRACKS]: 'military',
  [BuildingType.CASTLE]: 'military',
  [BuildingType.WALL]: 'military',
};

const NEUTRAL_PLACEMENT_CONTEXT: UrbanPlacementContextResult = Object.freeze({
  ringTone: 'none',
  hasSynergy: false,
  underAttack: false,
  foundsOutpost: false,
});

/**
 * Returns the emergent district archetype associated with a building type,
 * matching `EmergentDistrictModel`.
 */
export function resolveBuildingArchetype(buildingType: BuildingType): DistrictArchetype | null {
  if (
    typeof buildingType === 'string'
    && Object.prototype.hasOwnProperty.call(BUILDING_ARCHETYPE, buildingType)
  ) {
    return BUILDING_ARCHETYPE[buildingType] ?? null;
  }
  return null;
}

function resolveOutpostFoundingLabel(buildingType: BuildingType): string | null {
  switch (buildingType) {
    case BuildingType.CASTLE:
    case BuildingType.BARRACKS:
      return 'Founds Border Fort';
    case BuildingType.LUMBER_CAMP:
      return 'Founds Timber Outpost';
    case BuildingType.MARKET:
      return 'Founds Mining Outpost';
    case BuildingType.TOWN_CENTER:
      return 'Founds Satellite Village';
    default:
      return null;
  }
}

/**
 * Evaluates Living City district membership, archetype synergy, raid danger,
 * and realm-scale satellite outpost founding for a hovered building placement.
 */
export function evaluateUrbanPlacementContext(
  input: UrbanPlacementContextInput,
): UrbanPlacementContextResult {
  if (!Number.isFinite(input.x) || !Number.isFinite(input.y)) {
    return NEUTRAL_PLACEMENT_CONTEXT;
  }

  const districts = input.districts ?? [];
  const settlements = input.settlements ?? [];
  const clusterRadius =
    typeof input.clusterRadius === 'number' && Number.isFinite(input.clusterRadius) && input.clusterRadius > 0
      ? input.clusterRadius
      : SETTLEMENT_CLUSTER_RADIUS;
  const buildingArchetype = resolveBuildingArchetype(input.buildingType);

  // 1. Check emergent districts first (nearest matching district within radius + margin).
  let bestDistrict: EmergentDistrict | null = null;
  let bestDistrictDist = Infinity;
  for (let i = 0; i < districts.length; i++) {
    const d = districts[i];
    if (!d || !d.centroid || !Number.isFinite(d.centroid.x) || !Number.isFinite(d.centroid.y)) {
      continue;
    }
    const radius = Number.isFinite(d.radius) ? Math.max(0, d.radius) : 0;
    const dist = Math.hypot(input.x - d.centroid.x, input.y - d.centroid.y);
    if (dist <= radius + DISTRICT_PREVIEW_MARGIN_PX && dist < bestDistrictDist) {
      bestDistrictDist = dist;
      bestDistrict = d;
    }
  }

  if (bestDistrict) {
    const hasSynergy = buildingArchetype !== null && buildingArchetype === bestDistrict.archetype;
    const underAttack = bestDistrict.status === 'under_attack';
    const tags: string[] = [`In ${bestDistrict.name}`];
    if (underAttack) {
      tags.push('Under attack');
    } else if (hasSynergy) {
      tags.push('District synergy');
    }
    const ringTone: PlacementContextRingTone = underAttack
      ? 'danger'
      : hasSynergy
        ? 'synergy'
        : 'none';
    return {
      label: tags.join(' · '),
      ringTone,
      districtName: bestDistrict.name,
      hasSynergy,
      underAttack,
      foundsOutpost: false,
    };
  }

  // 2. Otherwise check realm-scale settlements (inside existing settlement vs. founding a new outpost).
  if (settlements.length > 0) {
    let nearestSettlement: RealmSettlement | null = null;
    let nearestDist = Infinity;
    for (let i = 0; i < settlements.length; i++) {
      const s = settlements[i];
      if (!s || !s.centroid || !Number.isFinite(s.centroid.x) || !Number.isFinite(s.centroid.y)) {
        continue;
      }
      const dist = Math.hypot(input.x - s.centroid.x, input.y - s.centroid.y);
      if (dist < nearestDist) {
        nearestDist = dist;
        nearestSettlement = s;
      }
    }

    if (nearestSettlement) {
      const settlementRadius = Number.isFinite(nearestSettlement.radius)
        ? Math.max(0, nearestSettlement.radius)
        : 0;
      const coverageRadius = Math.max(
        settlementRadius + SETTLEMENT_PREVIEW_MARGIN_PX,
        clusterRadius,
      );
      if (nearestDist <= coverageRadius) {
        const underAttack = nearestSettlement.status === 'under_attack';
        const tags: string[] = [`In ${nearestSettlement.name}`];
        if (underAttack) {
          tags.push('Under attack');
        } else if (nearestSettlement.status === 'raided') {
          tags.push('Raided route');
        }
        return {
          label: tags.join(' · '),
          ringTone: underAttack ? 'danger' : 'none',
          settlementName: nearestSettlement.name,
          hasSynergy: false,
          underAttack,
          foundsOutpost: false,
        };
      }

      // Beyond all existing settlement clusters: check if this building founds a new satellite outpost.
      const outpostLabel = resolveOutpostFoundingLabel(input.buildingType);
      if (outpostLabel) {
        return {
          label: outpostLabel,
          ringTone: 'outpost',
          hasSynergy: false,
          underAttack: false,
          foundsOutpost: true,
        };
      }

      return {
        label: 'Frontier site',
        ringTone: 'none',
        hasSynergy: false,
        underAttack: false,
        foundsOutpost: false,
      };
    }
  }

  return NEUTRAL_PLACEMENT_CONTEXT;
}
