import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SEASON_DURATION_MS } from '../constants';
import { Season } from '../types';
import { GameTimeIndicator, GameTimeIndicatorView } from './GameTimeIndicator';

describe('GameTimeIndicator', () => {
  it('renders the default Summer Year 1 HUD clock cleanly when gameInstance is null', () => {
    const html = renderToStaticMarkup(<GameTimeIndicator gameInstance={null} />);

    expect(html).toContain('data-testid="game-time-indicator"');
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="Year 1, Summer, 08:00, Morning"');
    expect(html).toContain('aria-valuetext="Summer 0%, Autumn in 8m 00s"');
    expect(html).toContain('08:00');
    expect(html).toContain('Morning');
    expect(html).toContain('Y1 · Summer');
    expect(html).toContain('Steady harvest');
    expect(html).toContain(`data-season="${Season.SUMMER}"`);
    expect(html).toContain('data-winter-approaching="false"');
  });

  it('surfaces Spring farm fertility bonus and seasonal progress bar', () => {
    const html = renderToStaticMarkup(
      <GameTimeIndicatorView
        snapshot={{
          hour: 12.25,
          sunElevation: 0.9,
          sunIntensity: 0.95,
          season: Season.SPRING,
          seasonTimerMs: SEASON_DURATION_MS * 0.25,
          gameTimeMs: SEASON_DURATION_MS * 4.25,
        }}
      />,
    );

    expect(html).toContain('12:15');
    expect(html).toContain('Midday');
    expect(html).toContain('Y2 · Spring');
    expect(html).toContain('Farms +25%');
    expect(html).toContain('aria-valuenow="25"');
    expect(html).toContain('aria-valuetext="Spring 25%, Summer in 6m 00s"');
    expect(html).toContain('width:25%');
    expect(html).toContain('Sum 6m 00s');
  });

  it('highlights late Autumn with a Winter soon preparation warning', () => {
    const html = renderToStaticMarkup(
      <GameTimeIndicatorView
        snapshot={{
          hour: 18,
          sunElevation: 0.2,
          sunIntensity: 0.3,
          season: Season.AUTUMN,
          seasonTimerMs: SEASON_DURATION_MS * 0.85,
          gameTimeMs: SEASON_DURATION_MS * 2.85,
        }}
      />,
    );

    expect(html).toContain(`data-season="${Season.AUTUMN}"`);
    expect(html).toContain('data-winter-approaching="true"');
    expect(html).toContain('Y1 · Autumn');
    expect(html).toContain('Winter soon · Farms -15%');
    expect(html).toContain('Win 1m 12s');
  });

  it('displays Winter penalties and moonlit night label clearly', () => {
    const html = renderToStaticMarkup(
      <GameTimeIndicatorView
        snapshot={{
          hour: 22.5,
          sunElevation: 0,
          sunIntensity: 0,
          season: Season.WINTER,
          seasonTimerMs: SEASON_DURATION_MS * 0.5,
          gameTimeMs: SEASON_DURATION_MS * 3.5,
        }}
      />,
    );

    expect(html).toContain('22:30');
    expect(html).toContain('Night');
    expect(html).toContain('MOONLIT');
    expect(html).toContain('Y1 · Winter');
    expect(html).toContain('Farms -50% · Slow march');
    expect(html).toContain('Spr 4m 00s');
  });
});
