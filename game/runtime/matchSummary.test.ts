import { afterEach, describe, expect, it, vi } from 'vitest';
import { Age, GameResult, VictoryType } from '../../types';
import type { GameContext } from './GameContext';
import {
    MATCH_SUMMARY_CLEARED_EVENT,
    MATCH_SUMMARY_EVENT,
    buildMatchSummary,
    clearMatchSummary,
    collectLivingCityMatchSummary,
    describeMatchOutcome,
    publishMatchSummary,
    subscribeMatchSummary,
    subscribeMatchSummaryCleared,
} from './matchSummary';

type TestEntity = { active?: boolean; unitType?: string; data: Record<string, unknown> };

function entity(data: Record<string, unknown>, extra: Partial<TestEntity> = {}): TestEntity {
    return { active: true, data, ...extra };
}

function asGroup(children: TestEntity[]) {
    return {
        getChildren: () =>
            children.map((child) => ({
                active: child.active,
                unitType: child.unitType,
                getData: (key: string) => child.data[key],
            })),
    };
}

function summaryContext(options: {
    units?: TestEntity[];
    buildings?: TestEntity[];
    victoryType?: VictoryType;
    playerTerritoryPercent?: number;
    result?: GameResult;
    systems?: Record<string, unknown>;
}): GameContext {
    return {
        state: {
            getSnapshot: () => ({
                population: 14,
                maxPopulation: 22,
                currentAge: Age.TOWN,
                gameTime: 754_000,
                gameResult: options.result,
                victoryType: options.victoryType,
                playerTerritoryPercent: options.playerTerritoryPercent ?? 0,
            }),
        },
        entities: {
            getUnits: () => asGroup(options.units ?? []),
            getBuildings: () => asGroup(options.buildings ?? []),
        },
        systems: options.systems ?? {},
        events: {},
        scene: {},
    } as unknown as GameContext;
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('match summary', () => {
    it('reports the surviving player forces and leaves territory out of a conquest win', () => {
        const summary = buildMatchSummary(
            summaryContext({
                units: [
                    entity({ owner: 0, unitType: 'Villager' }),
                    entity({ owner: 0, unitType: 'Villager' }),
                    entity({ owner: 0, unitType: 'Spearman' }),
                    entity({ owner: 0, unitType: 'Archer' }),
                    entity({ owner: 1, unitType: 'Spearman' }),
                    entity({ owner: 0, unitType: 'Animal' }),
                    entity({ owner: 0, unitType: 'Spearman' }, { active: false }),
                ],
                buildings: [
                    entity({ owner: 0 }),
                    entity({ owner: 0 }),
                    entity({ owner: 1 }),
                ],
                victoryType: VictoryType.CONQUEST,
                playerTerritoryPercent: 0.31,
            }),
        );

        expect(summary).toMatchObject({
            matchTimeSeconds: 754,
            age: Age.TOWN,
            population: 14,
            maxPopulation: 22,
            buildings: 2,
            army: 2,
            villagers: 2,
            territoryPercent: null,
            result: null,
            victoryType: VictoryType.CONQUEST,
        });
        expect(summary.livingCity).toBeUndefined();
    });

    it('counts only completed player buildings when an unfinished House is still under construction', () => {
        const summary = buildMatchSummary(
            summaryContext({
                buildings: [
                    entity({ owner: 0, constructionComplete: true }),
                    entity({ owner: 0, constructionComplete: false }), // unfinished House
                    entity({ owner: 0 }), // plain host building without the flag
                    entity({ owner: 1, constructionComplete: false }),
                ],
            }),
        );

        expect(summary.buildings).toBe(2);
    });

    it('counts player villagers from the authoritative VillagerSystem instead of the military units group', () => {
        const summary = buildMatchSummary(
            summaryContext({
                units: [
                    entity({ owner: 0, unitType: 'Spearman' }),
                    entity({ owner: 0, unitType: 'Archer' }),
                    entity({ owner: 1, unitType: 'Spearman' }),
                ],
                systems: {
                    getVillagerSystem: () => ({
                        getVillagersByOwner: (owner: number) => owner === 0 ? [
                            { owner: 0, visual: { active: true } },
                            { owner: 0, visual: { active: true } },
                            { owner: 0, visual: { active: true } },
                        ] : [],
                    }),
                },
            }),
        );

        expect(summary.army).toBe(2);
        expect(summary.villagers).toBe(3);
    });

    it('collects Living City districts, realm satellites, road network, and convoy logistics stats (#632)', () => {
        const ctx = summaryContext({
            result: GameResult.WON,
            victoryType: VictoryType.DOMINANCE,
            playerTerritoryPercent: 0.68,
            systems: {
                getEmergentDistrictSystem: () => ({
                    getDistricts: () => [
                        { name: 'Civic Quarter', status: 'stable', prosperity: 62, buildingCount: 4 },
                        { name: 'Grand Bazaar', status: 'thriving', prosperity: 94, buildingCount: 5 },
                        { name: 'North Farmlands', status: 'thriving', prosperity: 82, buildingCount: 3 },
                    ],
                    getRealmOverview: () => ({
                        satelliteCount: 3,
                        connectedSatellites: 2,
                    }),
                }),
                getTerrainSystem: () => ({
                    emergentRoads: {
                        getStats: () => ({
                            wornCells: 18,
                            dirtCells: 24,
                            pavedCells: 14,
                            totalActiveCells: 56,
                            rebuildCount: 4,
                        }),
                    },
                }),
                getLogisticsCartSystem: () => ({
                    getStats: () => ({
                        totalDeliveries: 42,
                        totalRaids: 3,
                        totalEscortSaves: 2,
                    }),
                }),
            },
        });

        const summary = buildMatchSummary(ctx);
        expect(summary.livingCity).toEqual({
            districts: 3,
            thrivingDistricts: 2,
            topDistrictName: 'Grand Bazaar',
            satellites: 3,
            connectedSatellites: 2,
            roadTiles: 56,
            pavedRoadTiles: 14,
            convoyDeliveries: 42,
            convoyRaids: 3,
            escortSaves: 2,
        });
    });

    it('omits livingCity cleanly when all Living City metrics are zero (#632)', () => {
        const ctx = summaryContext({
            systems: {
                getEmergentDistrictSystem: () => ({
                    getDistricts: () => [],
                    getRealmOverview: () => ({ satelliteCount: 0, connectedSatellites: 0 }),
                }),
                getTerrainSystem: () => ({
                    emergentRoads: {
                        getStats: () => ({ totalActiveCells: 0, pavedCells: 0 }),
                    },
                }),
                getLogisticsCartSystem: () => ({
                    getStats: () => ({ totalDeliveries: 0, totalRaids: 0, totalEscortSaves: 0 }),
                }),
            },
        });

        expect(collectLivingCityMatchSummary(ctx)).toBeUndefined();
    });

    it('converts the simulation millisecond clock into report seconds', () => {
        const context = summaryContext({});
        const withGameTime = (gameTime: number) => ({
            ...context,
            state: { getSnapshot: () => ({ population: 14, maxPopulation: 22, currentAge: Age.TOWN, gameTime }) },
        } as unknown as GameContext);

        expect(buildMatchSummary(withGameTime(125_000)).matchTimeSeconds).toBe(125);
        expect(buildMatchSummary(withGameTime(Number.NaN)).matchTimeSeconds).toBe(0);
    });

    it('includes the held territory for a dominance win', () => {
        const summary = buildMatchSummary(
            summaryContext({
                result: GameResult.WON,
                victoryType: VictoryType.DOMINANCE,
                playerTerritoryPercent: 0.62,
            }),
        );

        expect(summary.territoryPercent).toBe(0.62);
        expect(summary.result).toBe(GameResult.WON);
    });

    it('names the outcome the result screen shows', () => {
        expect(describeMatchOutcome(GameResult.WON, VictoryType.DOMINANCE)).toEqual({
            label: 'Victory',
            detail: 'Territorial dominance achieved',
        });
        expect(describeMatchOutcome(GameResult.WON, VictoryType.CONQUEST)).toEqual({
            label: 'Victory',
            detail: 'The enemy civilization has fallen',
        });
        expect(describeMatchOutcome(GameResult.LOST, VictoryType.CONQUEST)).toEqual({
            label: 'Defeat',
            detail: 'Your civilization has been destroyed',
        });
        expect(describeMatchOutcome(GameResult.PLAYING, null)).toBeNull();
        expect(describeMatchOutcome(null, null)).toBeNull();
    });

    it('publishes the summary on the window event that the HUD overlay listens to', () => {
        const dispatchEvent = vi.fn();
        vi.stubGlobal('window', { dispatchEvent });

        publishMatchSummary(summaryContext({ units: [entity({ owner: 0, unitType: 'Spearman' })] }));

        expect(dispatchEvent).toHaveBeenCalledTimes(1);
        const event = dispatchEvent.mock.calls[0][0] as CustomEvent;
        expect(event.type).toBe(MATCH_SUMMARY_EVENT);
        expect((event.detail as { army: number }).army).toBe(1);
    });

    it('stops delivering summaries after unsubscribe', () => {
        const listeners: Array<(event: Event) => void> = [];
        vi.stubGlobal('window', {
            addEventListener: (_: string, handler: (event: Event) => void) => listeners.push(handler),
            removeEventListener: (_: string, handler: (event: Event) => void) => {
                const index = listeners.indexOf(handler);
                if (index >= 0) listeners.splice(index, 1);
            },
        });

        const received: unknown[] = [];
        const unsubscribe = subscribeMatchSummary((summary) => received.push(summary));

        listeners.slice().forEach((handler) =>
            handler({ type: MATCH_SUMMARY_EVENT, detail: { army: 3 } } as unknown as Event),
        );
        unsubscribe();

        expect(received).toEqual([{ army: 3 }]);
        expect(listeners).toHaveLength(0);
    });

    it('broadcasts a clear when the match session ends', () => {
        const dispatchEvent = vi.fn();
        vi.stubGlobal('window', { dispatchEvent });

        clearMatchSummary();

        expect(dispatchEvent).toHaveBeenCalledTimes(1);
        expect((dispatchEvent.mock.calls[0][0] as CustomEvent).type).toBe(MATCH_SUMMARY_CLEARED_EVENT);
    });

    it('stops delivering clears after unsubscribe', () => {
        const listeners: Array<() => void> = [];
        vi.stubGlobal('window', {
            addEventListener: (_: string, handler: () => void) => listeners.push(handler),
            removeEventListener: (_: string, handler: () => void) => {
                const index = listeners.indexOf(handler);
                if (index >= 0) listeners.splice(index, 1);
            },
        });

        let cleared = 0;
        const unsubscribe = subscribeMatchSummaryCleared(() => { cleared++; });
        listeners.slice().forEach((handler) => handler());
        unsubscribe();

        expect(cleared).toBe(1);
        expect(listeners).toHaveLength(0);
    });
});
