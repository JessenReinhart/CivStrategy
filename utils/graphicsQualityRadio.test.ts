import { describe, expect, it } from 'vitest';
import { GRAPHICS_QUALITY_SETTINGS } from '../game/systems/graphicsQuality';
import {
  getGraphicsQualityTabIndex,
  resolveGraphicsQualityRadioKey,
} from './graphicsQualityRadio';

const settings = GRAPHICS_QUALITY_SETTINGS;

describe('graphicsQualityRadio helpers', () => {
  it('moves forward and wraps with ArrowRight/ArrowDown', () => {
    for (let i = 0; i < settings.length; i++) {
      const next = settings[(i + 1) % settings.length];
      expect(resolveGraphicsQualityRadioKey({ key: 'ArrowRight' }, i)).toEqual({
        index: (i + 1) % settings.length,
        setting: next,
      });
      expect(resolveGraphicsQualityRadioKey({ key: 'ArrowDown' }, i)).toEqual({
        index: (i + 1) % settings.length,
        setting: next,
      });
    }
  });

  it('moves backward and wraps with ArrowLeft/ArrowUp', () => {
    for (let i = 0; i < settings.length; i++) {
      const prev = settings[(i - 1 + settings.length) % settings.length];
      expect(resolveGraphicsQualityRadioKey({ key: 'ArrowLeft' }, i)).toEqual({
        index: (i - 1 + settings.length) % settings.length,
        setting: prev,
      });
      expect(resolveGraphicsQualityRadioKey({ key: 'ArrowUp' }, i)).toEqual({
        index: (i - 1 + settings.length) % settings.length,
        setting: prev,
      });
    }
  });

  it('jumps to the first and last settings with Home and End', () => {
    expect(resolveGraphicsQualityRadioKey({ key: 'Home' }, 2)).toEqual({
      index: 0,
      setting: settings[0],
    });
    expect(resolveGraphicsQualityRadioKey({ key: 'End' }, 0)).toEqual({
      index: settings.length - 1,
      setting: settings[settings.length - 1],
    });
  });

  it('ignores unrelated, modified, prevented, and out-of-range index keys', () => {
    expect(resolveGraphicsQualityRadioKey({ key: 'Enter' }, 0)).toBeNull();
    expect(resolveGraphicsQualityRadioKey({ key: ' ' }, 0)).toBeNull();
    expect(resolveGraphicsQualityRadioKey({ key: 'ArrowRight', shiftKey: true }, 0)).toBeNull();
    expect(resolveGraphicsQualityRadioKey({ key: 'ArrowRight', altKey: true }, 0)).toBeNull();
    expect(resolveGraphicsQualityRadioKey({ key: 'ArrowRight', ctrlKey: true }, 0)).toBeNull();
    expect(resolveGraphicsQualityRadioKey({ key: 'ArrowRight', metaKey: true }, 0)).toBeNull();
    expect(resolveGraphicsQualityRadioKey({ key: 'ArrowRight', defaultPrevented: true }, 0)).toBeNull();
    expect(resolveGraphicsQualityRadioKey({ key: 'ArrowRight' }, -1)).toEqual({ index: 0, setting: settings[0] });
    expect(resolveGraphicsQualityRadioKey({ key: 'ArrowRight' }, Number.NaN)).toEqual({ index: 1, setting: settings[1] });
  });

  it('keeps only the active radio in the tab order', () => {
    for (const active of settings) {
      for (const setting of settings) {
        expect(getGraphicsQualityTabIndex(setting, active)).toBe(setting === active ? 0 : -1);
      }
    }
  });
});
