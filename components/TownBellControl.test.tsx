import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { TownBellBadgeView, TownBellControl } from './TownBellControl';

describe('TownBellControl (Living City #667)', () => {
  it('renders nothing when calm, no villagers are sheltering, and player Town Center is not selected', () => {
    const html = renderToStaticMarkup(
      <TownBellBadgeView
        snapshot={{ active: false, shelteredCount: 0, hasStronghold: true }}
        isPlayerTownCenterSelected={false}
        onToggle={() => undefined}
      />,
    );
    expect(html).toBe('');
  });

  it('renders Ring Town Bell button when player Town Center is selected', () => {
    const html = renderToStaticMarkup(
      <TownBellBadgeView
        snapshot={{ active: false, shelteredCount: 0, hasStronghold: true }}
        isPlayerTownCenterSelected={true}
        onToggle={() => undefined}
      />,
    );
    expect(html).toContain('Town Bell');
    expect(html).not.toContain('All Clear');
    expect(html).toContain('Ring Town Bell: recall villagers to nearby Town Centers, Castles, or Houses');
  });

  it('stays visible with All Clear and sheltered count while alarm is active even without Town Center selected', () => {
    const html = renderToStaticMarkup(
      <TownBellBadgeView
        snapshot={{ active: true, shelteredCount: 5, hasStronghold: true }}
        isPlayerTownCenterSelected={false}
        onToggle={() => undefined}
      />,
    );
    expect(html).toContain('All Clear');
    expect(html).toContain('Alarm Active · 5 Sheltered');
    expect(html).toContain('Sound All Clear: return sheltered villagers to their previous jobs');
  });

  it('surfaces sheltered count pill during local raid shelter-seeking even before Town Bell is rung', () => {
    const html = renderToStaticMarkup(
      <TownBellBadgeView
        snapshot={{ active: false, shelteredCount: 2, hasStronghold: true }}
        isPlayerTownCenterSelected={false}
        onToggle={() => undefined}
      />,
    );
    expect(html).toContain('Town Bell');
    expect(html).toContain('2 Sheltered');
  });

  it('exports memoized TownBellControl and TownBellBadgeView with stable displayNames', () => {
    expect(TownBellControl.displayName).toBe('TownBellControl');
    expect(TownBellBadgeView.displayName).toBe('TownBellBadgeView');
  });
});
