import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Age, GameResult } from '../types';
import { AgeAdvancementIndicator } from './AgeAdvancementIndicator';

describe('AgeAdvancementIndicator', () => {
  it('renders nothing when no age advancement is in progress', () => {
    const html = renderToStaticMarkup(
      <AgeAdvancementIndicator nextAge={null} ageProgress={0} gameSpeed={1} />,
    );
    expect(html).toBe('');
  });

  it('shows the target age, progress bar and remaining time while advancing', () => {
    const html = renderToStaticMarkup(
      <AgeAdvancementIndicator
        nextAge={Age.TOWN}
        ageProgress={0.25}
        gameSpeed={2}
        gameResult={GameResult.PLAYING}
      />,
    );
    expect(html).toContain('data-testid="age-advancement-indicator"');
    expect(html).toContain('Advancing to Town Age');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="25"');
    expect(html).toContain('aria-valuetext="25%, about 45s left"');
    expect(html).toContain('width:25%');
    expect(html).toContain('45s left');
  });

  it('starts at 0% with the full remaining research time', () => {
    const html = renderToStaticMarkup(
      <AgeAdvancementIndicator nextAge={Age.CITY_STATE} ageProgress={0} gameSpeed={1} />,
    );
    expect(html).toContain('Advancing to City-State Age');
    expect(html).toContain('aria-valuenow="0"');
    expect(html).toContain('width:0%');
    expect(html).toContain('3m 00s left');
  });

  it('hides once the match result is final', () => {
    for (const result of [GameResult.WON, GameResult.LOST]) {
      const html = renderToStaticMarkup(
        <AgeAdvancementIndicator
          nextAge={Age.TOWN}
          ageProgress={0.5}
          gameSpeed={1}
          gameResult={result}
        />,
      );
      expect(html).toBe('');
    }
  });
});
