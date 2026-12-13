import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PauseIndicator } from './PauseControl';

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
});
