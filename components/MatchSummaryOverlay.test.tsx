import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Age, GameResult, VictoryType } from '../types';
import { MatchSummaryCard, MatchSummaryOverlay } from './MatchSummaryOverlay';
import { formatMatchDuration } from '../utils/matchTimeFormat';
import { isMatchSummaryDismissKey } from '../utils/matchSummaryKeyboard';

const summary = {
    matchTimeSeconds: 754,
    age: Age.TOWN,
    population: 14,
    maxPopulation: 22,
    buildings: 6,
    army: 9,
    villagers: 5,
    territoryPercent: null,
    result: GameResult.WON,
    victoryType: VictoryType.CONQUEST,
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
        expect(markup).not.toContain('Living City &amp; Realm');
    });

    it('renders Living City & Realm accomplishments when present (#632)', () => {
        const markup = renderToStaticMarkup(
            <MatchSummaryCard
                summary={{
                    ...summary,
                    livingCity: {
                        districts: 3,
                        thrivingDistricts: 2,
                        topDistrictName: 'Grand Bazaar',
                        satellites: 2,
                        connectedSatellites: 2,
                        roadTiles: 48,
                        pavedRoadTiles: 12,
                        convoyDeliveries: 28,
                        convoyRaids: 1,
                        escortSaves: 3,
                    },
                }}
                onDismiss={vi.fn()}
            />,
        );

        expect(markup).toContain('Living City &amp; Realm');
        expect(markup).toContain('✦ Grand Bazaar');
        expect(markup).toContain('3 (2 thriving)');
        expect(markup).toContain('2 / 2 linked');
        expect(markup).toContain('48 (12 paved)');
        expect(markup).toContain('28 delivered · 1 raided');
        expect(markup).toContain('Escort saves');
        expect(markup).toContain('>3<');
    });

    it('states how the match ended so the player can read the result without the banner', () => {
        const victory = renderToStaticMarkup(<MatchSummaryCard summary={summary} onDismiss={vi.fn()} />);
        expect(victory).toContain('Victory');
        expect(victory).toContain('The enemy civilization has fallen');

        const defeat = renderToStaticMarkup(
            <MatchSummaryCard summary={{ ...summary, result: GameResult.LOST }} onDismiss={vi.fn()} />,
        );
        expect(defeat).toContain('Defeat');
        expect(defeat).toContain('Your civilization has been destroyed');
    });

    it('leaves the outcome out when the match is still running', () => {
        const markup = renderToStaticMarkup(
            <MatchSummaryCard summary={{ ...summary, result: GameResult.PLAYING }} onDismiss={vi.fn()} />,
        );

        expect(markup).not.toContain('Victory');
        expect(markup).not.toContain('Defeat');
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

    it('tells the player the report can be dismissed with the mouse or Escape', () => {
        const markup = renderToStaticMarkup(<MatchSummaryCard summary={summary} onDismiss={vi.fn()} />);
        expect(markup).toContain('title="Dismiss match report (Esc)"');
        expect(markup).toContain('aria-keyshortcuts="Escape"');
    });
});

describe('match summary dismissal keyboard', () => {
    const escape = { key: 'Escape', target: { tagName: 'BODY' } };

    it('accepts a plain Escape press', () => {
        expect(isMatchSummaryDismissKey(escape)).toBe(true);
    });

    it('ignores other keys, repeats, modified presses and handled events', () => {
        expect(isMatchSummaryDismissKey({ ...escape, key: 'Enter' })).toBe(false);
        expect(isMatchSummaryDismissKey({ ...escape, repeat: true })).toBe(false);
        expect(isMatchSummaryDismissKey({ ...escape, ctrlKey: true })).toBe(false);
        expect(isMatchSummaryDismissKey({ ...escape, metaKey: true })).toBe(false);
        expect(isMatchSummaryDismissKey({ ...escape, altKey: true })).toBe(false);
        expect(isMatchSummaryDismissKey({ ...escape, defaultPrevented: true })).toBe(false);
    });

    it('ignores Escape typed inside a text field', () => {
        expect(isMatchSummaryDismissKey({ ...escape, target: { tagName: 'INPUT' } })).toBe(false);
        expect(isMatchSummaryDismissKey({ ...escape, target: { tagName: 'TEXTAREA' } })).toBe(false);
        expect(isMatchSummaryDismissKey({ ...escape, target: { tagName: 'TAG', isContentEditable: true } })).toBe(false);
    });
});
