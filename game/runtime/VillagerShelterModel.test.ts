import { describe, expect, it } from 'vitest';
import { BuildingType } from '../../types';
import {
  VILLAGER_ALL_CLEAR_RADIUS,
  VILLAGER_SHELTER_CALM_MS,
  VILLAGER_THREAT_RADIUS,
  computeEmergencyFleePoint,
  findNearestHostileThreat,
  isShelterSafeToResume,
  isStrongholdShelter,
  isUnfinishedShelterBuilding,
  isVillagerShelterBuilding,
  selectBestVillagerShelter,
  selectTownBellShelter,
  shouldAutoResumeFromShelter,
  type HostileMilitaryPoint,
  type ShelterBuildingCandidate,
} from './VillagerShelterModel';

describe('VillagerShelterModel', () => {
  it('identifies valid shelter buildings and stronghold priority', () => {
    expect(isVillagerShelterBuilding(BuildingType.TOWN_CENTER)).toBe(true);
    expect(isVillagerShelterBuilding(BuildingType.CASTLE)).toBe(true);
    expect(isVillagerShelterBuilding(BuildingType.HOUSE)).toBe(true);
    expect(isVillagerShelterBuilding(BuildingType.FARM)).toBe(false);
    expect(isVillagerShelterBuilding(BuildingType.LUMBER_CAMP)).toBe(false);
    expect(isVillagerShelterBuilding(undefined)).toBe(false);

    expect(isStrongholdShelter(BuildingType.TOWN_CENTER)).toBe(true);
    expect(isStrongholdShelter(BuildingType.CASTLE)).toBe(true);
    expect(isStrongholdShelter(BuildingType.HOUSE)).toBe(false);
  });

  it('finds the nearest hostile military unit within radius while ignoring friendly units', () => {
    const units: HostileMilitaryPoint[] = [
      { x: 110, y: 100, owner: 0 }, // friendly — ignored
      { x: 210, y: 100, owner: 1 }, // dist 110
      { x: 160, y: 100, owner: 1 }, // dist 60 (closest)
    ];

    const threat = findNearestHostileThreat(100, 100, 0, units, VILLAGER_THREAT_RADIUS);
    expect(threat).not.toBeNull();
    expect(threat?.x).toBe(160);
    expect(threat?.y).toBe(100);
    expect(threat?.distSq).toBe(3600);
  });

  it('returns null when all hostile units are outside threat radius', () => {
    const units: HostileMilitaryPoint[] = [
      { x: 100 + VILLAGER_THREAT_RADIUS + 20, y: 100, owner: 1 },
    ];
    expect(findNearestHostileThreat(100, 100, 0, units)).toBeNull();
  });

  it('enforces hysteresis and calm window before resuming work from shelter', () => {
    const edgeRaider: HostileMilitaryPoint[] = [
      { x: 100 + VILLAGER_THREAT_RADIUS + 20, y: 100, owner: 1 }, // outside threat, inside all-clear
    ];
    expect(VILLAGER_ALL_CLEAR_RADIUS).toBeGreaterThan(VILLAGER_THREAT_RADIUS);
    expect(isShelterSafeToResume(100, 100, 0, edgeRaider, VILLAGER_SHELTER_CALM_MS + 500)).toBe(false);

    const farRaider: HostileMilitaryPoint[] = [
      { x: 100 + VILLAGER_ALL_CLEAR_RADIUS + 30, y: 100, owner: 1 },
    ];
    expect(isShelterSafeToResume(100, 100, 0, farRaider, VILLAGER_SHELTER_CALM_MS - 1)).toBe(false);
    expect(isShelterSafeToResume(100, 100, 0, farRaider, VILLAGER_SHELTER_CALM_MS)).toBe(true);
    expect(isShelterSafeToResume(Number.NaN, 100, 0, [], VILLAGER_SHELTER_CALM_MS)).toBe(false);
  });

  it('prefers a nearby Town Center or Castle stronghold over a slightly closer House', () => {
    const candidates: ShelterBuildingCandidate<string>[] = [
      { building: 'house-1', type: BuildingType.HOUSE, x: 180, y: 100 }, // dist 80
      { building: 'tc-1', type: BuildingType.TOWN_CENTER, x: 250, y: 100 }, // dist 150, -140 bonus => 10
    ];

    // Threat is to the west (x=40), so both shelters are away from the raider
    const chosen = selectBestVillagerShelter(100, 100, 40, 100, candidates);
    expect(chosen?.building).toBe('tc-1');
  });

  it('avoids choosing a shelter that requires running directly through the approaching raider', () => {
    const candidates: ShelterBuildingCandidate<string>[] = [
      { building: 'behind-raider', type: BuildingType.HOUSE, x: 220, y: 100 }, // directly east, behind raider
      { building: 'safe-west', type: BuildingType.HOUSE, x: 20, y: 100 }, // west, away from raider (dist 80 vs 120)
    ];

    // Raider is directly east at (150, 100)
    const chosen = selectBestVillagerShelter(100, 100, 150, 100, candidates);
    expect(chosen?.building).toBe('safe-west');
  });

  it('ignores non-shelter buildings, non-finite candidates, and invalid search radii', () => {
    const candidates: ShelterBuildingCandidate<string>[] = [
      { building: 'farm', type: BuildingType.FARM, x: 120, y: 100 },
      { building: 'bad-tc', type: BuildingType.TOWN_CENTER, x: Number.NaN, y: 100 },
      { building: 'far-tc', type: BuildingType.TOWN_CENTER, x: 2000, y: 100 },
    ];
    expect(selectBestVillagerShelter(100, 100, 60, 100, candidates)).toBeNull();
    expect(
      selectBestVillagerShelter(
        100,
        100,
        60,
        100,
        [{ building: 'near-tc', type: BuildingType.TOWN_CENTER, x: 120, y: 100 }],
        Number.NaN,
      ),
    ).toBeNull();
    expect(
      selectTownBellShelter(
        100,
        100,
        [{ building: 'near-tc', type: BuildingType.TOWN_CENTER, x: 120, y: 100 }],
        null,
        -100,
      ),
    ).toBeNull();
  });

  it('computes a clamped finite emergency flee point away from the raider even with non-finite inputs', () => {
    const point = computeEmergencyFleePoint(100, 100, 140, 100, 1000, 1000, 150);
    expect(point.x).toBe(32); // 100 - 150 = -50 -> clamped to 32
    expect(point.y).toBe(100);

    const openPoint = computeEmergencyFleePoint(500, 500, 450, 500, 2000, 2000, 150);
    expect(openPoint.x).toBe(650);
    expect(openPoint.y).toBe(500);

    const guardedPoint = computeEmergencyFleePoint(
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NaN,
      Number.NaN,
      1000,
      1000,
      Number.NaN,
    );
    expect(Number.isFinite(guardedPoint.x)).toBe(true);
    expect(Number.isFinite(guardedPoint.y)).toBe(true);
    expect(guardedPoint.x).toBeGreaterThanOrEqual(32);
    expect(guardedPoint.x).toBeLessThanOrEqual(1000 - 32);
    expect(guardedPoint.y).toBeGreaterThanOrEqual(32);
    expect(guardedPoint.y).toBeLessThanOrEqual(1000 - 32);
  });

  it('selectTownBellShelter prefers strongholds when called calmly and respects threat direction during raids (#667)', () => {
    const candidates: ShelterBuildingCandidate<string>[] = [
      { building: 'house-near', type: BuildingType.HOUSE, x: 160, y: 100 },
      { building: 'tc-stronghold', type: BuildingType.TOWN_CENTER, x: 240, y: 100 },
    ];
    // Without immediate threat, prefers Town Center stronghold over closer House
    expect(selectTownBellShelter(100, 100, candidates, null)?.building).toBe('tc-stronghold');

    // With a raider directly between villager and Town Center, picks the safe west shelter
    const threatCandidates: ShelterBuildingCandidate<string>[] = [
      { building: 'behind-raider', type: BuildingType.HOUSE, x: 220, y: 100 },
      { building: 'safe-west', type: BuildingType.HOUSE, x: 20, y: 100 },
    ];
    expect(
      selectTownBellShelter(100, 100, threatCandidates, { x: 150, y: 100, distSq: 2500 })?.building,
    ).toBe('safe-west');
  });

  it('shouldAutoResumeFromShelter holds villagers indoors while Town Bell is active (#667)', () => {
    expect(shouldAutoResumeFromShelter(true, 100, 100, 0, [], 10_000)).toBe(false);
    expect(shouldAutoResumeFromShelter(false, 100, 100, 0, [], VILLAGER_SHELTER_CALM_MS)).toBe(true);
  });

  it('skips houses still under construction when choosing a raid or Town Bell shelter', () => {
    const makeHouse = (constructionComplete: boolean) => ({
      getData: (key: string) => (key === 'constructionComplete' ? constructionComplete : undefined),
    });
    const unfinishedHouse = makeHouse(false);
    const finishedHouse = makeHouse(true);

    expect(isUnfinishedShelterBuilding(unfinishedHouse)).toBe(true);
    expect(isUnfinishedShelterBuilding(finishedHouse)).toBe(false);
    expect(isUnfinishedShelterBuilding('house-id')).toBe(false);
    expect(isUnfinishedShelterBuilding(null)).toBe(false);

    // The unfinished House is much closer, but only the finished one is a shelter.
    const candidates = [
      { building: unfinishedHouse, type: BuildingType.HOUSE, x: 110, y: 100 },
      { building: finishedHouse, type: BuildingType.HOUSE, x: 160, y: 100 },
    ];
    expect(selectBestVillagerShelter(100, 100, 40, 100, candidates)?.building).toBe(finishedHouse);
    expect(selectTownBellShelter(100, 100, candidates, null)?.building).toBe(finishedHouse);

    // With only an unfinished House nearby, raid shelter returns null so the
    // villager uses the open-field flee fallback instead of hiding in it.
    expect(
      selectBestVillagerShelter(100, 100, 40, 100, [{ building: unfinishedHouse, type: BuildingType.HOUSE, x: 110, y: 100 }]),
    ).toBeNull();
  });
});
