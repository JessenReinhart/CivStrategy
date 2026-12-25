import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { IdleVillagerButton } from './IdleVillagerButton';
import { publishIdleVillagerCount } from '../game/systems/idleVillagers';
import { publishControlGroupSummaries } from '../game/systems/controlGroups';

afterEach(() => {
    publishIdleVillagerCount(0);
    publishControlGroupSummaries([]);
});

describe('IdleVillagerButton', () => {
    it('renders nothing when no villagers are idle', () => {
        publishIdleVillagerCount(0);
        const html = renderToStaticMarkup(<IdleVillagerButton />);
        expect(html).toBe('');
    });

    it('teaches the 2 hotkey while control group 2 is free', () => {
        publishIdleVillagerCount(3);
        publishControlGroupSummaries([]);
        const html = renderToStaticMarkup(<IdleVillagerButton />);

        expect(html).toContain('data-testid="idle-villager-button"');
        expect(html).toContain('3 idle villagers · click or press 2 to select the next');
        expect(html).toContain('aria-label="Select next idle villager (3 idle)"');
    });

    it('drops the 2 hotkey hint once control group 2 is bound', () => {
        publishIdleVillagerCount(2);
        publishControlGroupSummaries([{ slot: 2, count: 4, leadType: 'Archer' }]);
        const html = renderToStaticMarkup(<IdleVillagerButton />);

        expect(html).toContain('2 idle villagers · click to select the next (2 is bound to control group 2)');
        expect(html).not.toContain('press 2');
    });

    it('keeps the 2 hotkey hint when a different slot is bound', () => {
        publishIdleVillagerCount(1);
        publishControlGroupSummaries([
            { slot: 1, count: 2, leadType: 'Legion' },
            { slot: 3, count: 5, leadType: 'Archer' },
        ]);
        const html = renderToStaticMarkup(<IdleVillagerButton />);

        expect(html).toContain('1 idle villager · click or press 2 to select the next');
    });
});
