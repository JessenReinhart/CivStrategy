import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { publishArmyCount } from '../game/systems/armySelection';
import { ArmyButton } from './ArmyButton';

describe('ArmyButton', () => {
  afterEach(() => {
    publishArmyCount(0);
  });

  it('does not render when the player has no military units', () => {
    publishArmyCount(0);
    expect(renderToStaticMarkup(<ArmyButton />)).toBe('');
  });

  it('gives the button an accessible name with the count and the F2 shortcut', () => {
    publishArmyCount(3);
    const html = renderToStaticMarkup(<ArmyButton />);

    expect(html).toContain('data-testid="army-button"');
    expect(html).toContain('aria-label="Select the whole army (3 military units)"');
    expect(html).toContain('aria-keyshortcuts="F2"');
    expect(html).toContain('title="3 military units · click or press F2 to select the whole army, again to jump to it"');
    expect(html).toContain('focus-visible:ring-2');
  });

  it('uses a singular label for one unit', () => {
    publishArmyCount(1);
    const html = renderToStaticMarkup(<ArmyButton />);

    expect(html).toContain('aria-label="Select the whole army (1 military unit)"');
    expect(html).toContain('title="1 military unit ·');
  });
});
