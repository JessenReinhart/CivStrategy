import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AudioSettingsPanel } from './AudioSettings';
import { DEFAULT_AUDIO_SETTINGS } from '../game/systems/audioSettings';

const renderPanel = (
  settings = DEFAULT_AUDIO_SETTINGS,
  onChange: (patch: { volume?: number; muted?: boolean }) => void = () => undefined,
) => renderToStaticMarkup(
  <AudioSettingsPanel settings={{ ...settings }} onChange={onChange} onClose={() => undefined} />,
);

describe('AudioSettingsPanel', () => {
  it('renders a labelled master slider at the stored level', () => {
    const markup = renderPanel({ volume: 0.35, muted: false });
    expect(markup).toContain('Master volume');
    expect(markup).toContain('id="audio-settings-volume"');
    expect(markup).toContain('value="0.35"');
    expect(markup).toContain('35%');
    expect(markup).toContain('Volume 35%');
  });

  it('exposes mute as an accessible switch that reflects the current state', () => {
    const on = renderPanel({ volume: 0.35, muted: false });
    expect(on).toContain('role="switch"');
    expect(on).toContain('aria-checked="false"');
    expect(on).toContain('Sound on');

    const muted = renderPanel({ volume: 0.35, muted: true });
    expect(muted).toContain('aria-checked="true"');
    expect(muted).toContain('Muted');
    expect(muted).toContain('Muted — no music or effects');
    // The slider keeps its stored level while muted so unmuting restores it.
    expect(muted).toContain('value="0.35"');
  });

  it('keeps the close control labelled for screen readers', () => {
    expect(renderPanel()).toContain('aria-label="Close audio settings"');
  });
});
