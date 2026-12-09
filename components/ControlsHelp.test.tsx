import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ControlsHelp, ControlsHelpPanel } from './ControlsHelp';
import { CONTROL_SECTIONS } from './controlsHelpContent';

const escapeHtml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

describe('ControlsHelp', () => {
  it('keeps a trigger in the HUD that names its own hotkey', () => {
    const html = renderToStaticMarkup(<ControlsHelp />);

    expect(html).toContain('data-testid="controls-help-button"');
    expect(html).toContain('aria-label="Controls"');
    expect(html).toContain('Controls (F4)');
    expect(html).not.toContain('data-testid="controls-help"');
  });

  it('renders every controls section as a dialog reference', () => {
    const html = renderToStaticMarkup(<ControlsHelpPanel onClose={() => {}} />);

    expect(html).toContain('data-testid="controls-help"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('Close controls');
    for (const section of CONTROL_SECTIONS) {
      expect(html).toContain(escapeHtml(section.title));
      for (const entry of section.entries) expect(html).toContain(escapeHtml(entry.keys));
    }
  });

  it('documents the commands a player otherwise cannot discover', () => {
    const keys = CONTROL_SECTIONS.flatMap((section) => section.entries.map((entry) => entry.keys));

    for (const undiscoverable of ['A, then left-click', 'Shift + right-click', 'Right-drag', 'F4', 'Backspace']) {
      expect(keys).toContain(undiscoverable);
    }
  });
});
