import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type Phaser from 'phaser';

import { BuildingType } from '../types';
import { TownBellBadgeView, TownBellControl } from './TownBellControl';

const fakeGame = {} as unknown as Phaser.Game;

describe('TownBellControl (Living City #667)', () => {
  it('renders nothing when calm, no villagers are sheltering, and no player stronghold is selected', () => {
    const html = renderToStaticMarkup(
      <TownBellBadgeView
        snapshot={{ active: false, shelteredCount: 0, hasStronghold: true }}
        isPlayerStrongholdSelected={false}
        onToggle={() => undefined}
      />,
    );
    expect(html).toBe('');
  });

  it('renders Ring Town Bell button when a player stronghold is selected', () => {
    const html = renderToStaticMarkup(
      <TownBellBadgeView
        snapshot={{ active: false, shelteredCount: 0, hasStronghold: true }}
        isPlayerStrongholdSelected={true}
        onToggle={() => undefined}
      />,
    );
    expect(html).toContain('Town Bell');
    expect(html).not.toContain('All Clear');
    expect(html).toContain('Ring Town Bell: recall villagers to nearby Town Centers, Castles, or Houses');
  });

  it('stays visible with All Clear and sheltered count while alarm is active even without a stronghold selected', () => {
    const html = renderToStaticMarkup(
      <TownBellBadgeView
        snapshot={{ active: true, shelteredCount: 5, hasStronghold: true }}
        isPlayerStrongholdSelected={false}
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
        isPlayerStrongholdSelected={false}
        onToggle={() => undefined}
      />,
    );
    expect(html).toContain('Town Bell');
    expect(html).toContain('2 Sheltered');
  });

  it('shows the Town Bell when the player selects their Town Center or their Castle', () => {
    for (const type of [BuildingType.TOWN_CENTER, BuildingType.CASTLE]) {
      const html = renderToStaticMarkup(
        <TownBellControl
          gameInstance={fakeGame}
          selectedBuildingType={type}
          selectedBuildingOwner={0}
        />,
      );
      expect(html).toContain('data-testid="town-bell-control"');
      expect(html).toContain('Town Bell');
    }
  });

  it('hides the Town Bell for an enemy stronghold, a House, or no selection', () => {
    const cases: Array<{ type: BuildingType | null; owner?: number | null }> = [
      { type: BuildingType.TOWN_CENTER, owner: 1 },
      { type: BuildingType.CASTLE, owner: 1 },
      { type: BuildingType.HOUSE, owner: 0 },
      { type: null, owner: null },
    ];
    for (const { type, owner } of cases) {
      const html = renderToStaticMarkup(
        <TownBellControl
          gameInstance={fakeGame}
          selectedBuildingType={type}
          selectedBuildingOwner={owner}
        />,
      );
      expect(html).toBe('');
    }
  });

  it('exports memoized TownBellControl and TownBellBadgeView with stable displayNames', () => {
    expect(TownBellControl.displayName).toBe('TownBellControl');
    expect(TownBellBadgeView.displayName).toBe('TownBellBadgeView');
  });
});
