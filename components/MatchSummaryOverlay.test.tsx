import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Age } from '../types';
import { MatchSummaryCard, MatchSummaryOverlay } from './MatchSummaryOverlay';
import { formatMatchDuration } from '../utils/matchTimeFormat';

const summary = {
    matchTimeSeconds: 754,
    age: Age.TOWN,
    population: 14,
    maxPopulation: 22,
    buildings: 6,
    army: 9,
    villagers: 5,
    territoryPercent: null,
};

describe('MatchSummaryCard', () => {
    it('formats the elapsed match time as minutes and seconds', () => {
        expect(formatMatchDuration(754)).toBe('12:34');
        expect(formatMatchDuration(3725)).toBe('1:02:05');
        expect(formatMatchDuration(-5)).toBe('0:00');
    });

    it('shows the player totals from the finished match', () => {
        const markup = renderToStaticMarkup(<MatchSummaryCard summary={summary} onDismiss={vi.fn()} />);

        expect(markup).toContain('Match Summary');
        expect(markup).toContain('12:34');
        expect(markup).toContain(Age.TOWN);
        expect(markup).toContain('14 / 22');
        expect(markup).toContain('>6<');
        expect(markup).toContain('>9<');
        expect(markup).toContain('>5<');
        expect(markup).not.toContain('Territory');
    });

    it('adds the held territory only when the match ended by dominance', () => {
        const markup = renderToStaticMarkup(
            <MatchSummaryCard summary={{ ...summary, territoryPercent: 0.62 }} onDismiss={vi.fn()} />,
        );

        expect(markup).toContain('Territory');
        expect(markup).toContain('62%');
    });

    it('renders nothing until a match summary arrives', () => {
        expect(renderToStaticMarkup(<MatchSummaryOverlay />)).toBe('');
    });
});
