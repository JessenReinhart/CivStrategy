import { afterEach, describe, expect, it, vi } from 'vitest';
import { Age, VictoryType } from '../../types';
import type { GameContext } from './GameContext';
import {
    MATCH_SUMMARY_EVENT,
    buildMatchSummary,
    publishMatchSummary,
    subscribeMatchSummary,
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
}): GameContext {
    return {
        state: {
            getSnapshot: () => ({
                population: 14,
                maxPopulation: 22,
                currentAge: Age.TOWN,
                gameTime: 754,
                victoryType: options.victoryType,
                playerTerritoryPercent: options.playerTerritoryPercent ?? 0,
            }),
        },
        entities: {
            getUnits: () => asGroup(options.units ?? []),
            getBuildings: () => asGroup(options.buildings ?? []),
        },
        systems: {},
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
        });
    });

    it('includes the held territory for a dominance win', () => {
        const summary = buildMatchSummary(
            summaryContext({ victoryType: VictoryType.DOMINANCE, playerTerritoryPercent: 0.62 }),
        );

        expect(summary.territoryPercent).toBe(0.62);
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
});
