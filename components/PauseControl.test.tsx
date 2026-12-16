import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PauseControl, PauseIndicator } from './PauseControl';
import { ControlGroupBar } from './ControlGroupBar';
import { ArmyButton } from './ArmyButton';
import { IdleVillagerButton } from './IdleVillagerButton';
import { GameTimeIndicator } from './GameTimeIndicator';

describe('PauseIndicator', () => {
  it('renders nothing outside a live match', () => {
    const html = renderToStaticMarkup(
      <PauseIndicator state={{ active: false, paused: false }} onToggle={vi.fn()} />,
    );
    expect(html).toBe('');
  });

  it('offers a pause command while the match runs', () => {
    const html = renderToStaticMarkup(
      <PauseIndicator state={{ active: true, paused: false }} onToggle={vi.fn()} />,
    );
    expect(html).toContain('aria-label="Pause the match"');
    expect(html).not.toContain('data-testid="paused-indicator"');
  });

  it('shows the frozen state and a mouse resume path when paused', () => {
    const html = renderToStaticMarkup(
      <PauseIndicator state={{ active: true, paused: true }} onToggle={vi.fn()} />,
    );
    expect(html).toContain('data-testid="paused-indicator"');
    expect(html).toContain('PAUSED');
    expect(html).toContain('Resume');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
  });

  it('exports memoized HUD control components with stable displayNames', () => {
    expect(PauseControl.displayName).toBe('PauseControl');
    expect(PauseIndicator.displayName).toBe('PauseIndicator');
    expect(ControlGroupBar.displayName).toBe('ControlGroupBar');
    expect(ArmyButton.displayName).toBe('ArmyButton');
    expect(IdleVillagerButton.displayName).toBe('IdleVillagerButton');
    expect(GameTimeIndicator.displayName).toBe('GameTimeIndicator');
  });
});
