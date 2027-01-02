import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AudioSettings, AudioSettingsPanel } from './AudioSettings';
import { GraphicsQualityControl } from './GraphicsQualityControl';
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

  it('lets the dialog take programmatic focus when it opens (#1005)', () => {
    const markup = renderPanel();
    expect(markup).toContain('role="dialog"');
    expect(markup).toContain('tabindex="-1"');
  });

  it('exports memoized AudioSettings, AudioSettingsPanel, and GraphicsQualityControl with stable displayNames (#791)', () => {
    expect(AudioSettings.displayName).toBe('AudioSettings');
    expect(AudioSettingsPanel.displayName).toBe('AudioSettingsPanel');
    expect(GraphicsQualityControl.displayName).toBe('GraphicsQualityControl');

    const gfxMarkup = renderToStaticMarkup(
      <GraphicsQualityControl status={{ setting: 'auto', level: 'high', reason: 'default' }} />,
    );
    expect(gfxMarkup).toContain('role="radiogroup"');
    expect(gfxMarkup).toContain('Auto');
    expect(gfxMarkup).toContain('High');
    expect(gfxMarkup).toContain('Low');
    expect(renderToStaticMarkup(<GraphicsQualityControl status={null} />)).toBe('');
  });
});
