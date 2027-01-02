import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ControlsHelp, ControlsHelpPanel } from './ControlsHelp';
import { resolveVisibleControlSections } from './controlsHelpFilters';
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

  it('documents the commands a player otherwise cannot discover without clashing with WASD camera pan', () => {
    const keys = CONTROL_SECTIONS.flatMap((section) => section.entries.map((entry) => entry.keys));

    for (const undiscoverable of [
      'F, then left-click',
      'X / H',
      'Shift + right-click',
      'Right-drag',
      'F2',
      'V',
      'N',
      'B',
      'Ctrl+S',
      'F4',
      'Backspace',
    ]) {
      expect(keys).toContain(undiscoverable);
    }
    for (const reservedWasd of ['W', 'A', 'S', 'D', 'A, then left-click', 'S / H']) {
      expect(keys).not.toContain(reservedWasd);
    }
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('tells the player that double-click selects the same type only on screen', () => {
    const entry = CONTROL_SECTIONS
      .flatMap((section) => section.entries)
      .find((candidate) => candidate.keys === 'Double-click a unit');

    expect(entry).toBeDefined();
    expect(entry!.action).toBe('Select every unit of that type on screen');
  });

  it('includes a dedicated Living City & Realm section with workforce and district hotkeys', () => {
    const livingCitySection = CONTROL_SECTIONS.find((section) => section.title === 'Living City & Realm');
    expect(livingCitySection).toBeDefined();

    const livingCityKeys = livingCitySection!.entries.map((entry) => entry.keys);
    expect(livingCityKeys).toEqual(expect.arrayContaining(['V', 'N', 'B']));

    const html = renderToStaticMarkup(<ControlsHelpPanel onClose={() => {}} />);
    expect(html).toContain('Living City &amp; Realm');
    expect(html).toContain('Realm &amp; Districts');
    expect(html).toContain('Workforce management');
  });

  it('offers category chips that let players isolate one controls section', () => {
    const html = renderToStaticMarkup(<ControlsHelpPanel onClose={() => {}} />);

    expect(html).toContain('aria-label="Filter controls by category"');
    expect(html).toContain('data-testid="controls-section-filter-all"');
    expect(html.match(/data-testid="controls-section-filter"/g)).toHaveLength(CONTROL_SECTIONS.length);
    for (const section of CONTROL_SECTIONS) {
      expect(html).toContain(escapeHtml(section.title));
    }
    expect(resolveVisibleControlSections(null)).toBe(CONTROL_SECTIONS);
    expect(resolveVisibleControlSections('Commands')).toEqual(
      CONTROL_SECTIONS.filter((section) => section.title === 'Commands'),
    );
    expect(resolveVisibleControlSections('Unknown category')).toBe(CONTROL_SECTIONS);
  });

  it('exports memoized ControlsHelp and ControlsHelpPanel with stable displayNames', () => {
    expect(ControlsHelp.displayName).toBe('ControlsHelp');
    expect(ControlsHelpPanel.displayName).toBe('ControlsHelpPanel');
  });
});
