import { describe, expect, it } from 'vitest';

import { rendererSupportsBitmapMask, supportsBitmapMask } from './rendererSupport';

// Phaser.CANVAS = 1, Phaser.WEBGL = 2, Phaser.AUTO = 0 (resolved to one of the two at boot).
describe('supportsBitmapMask', () => {
  it('accepts the WebGL renderer type', () => {
    expect(supportsBitmapMask(2)).toBe(true);
  });

  it('rejects Canvas, unknown and missing renderer types', () => {
    expect(supportsBitmapMask(1)).toBe(false);
    expect(supportsBitmapMask(0)).toBe(false);
    expect(supportsBitmapMask(undefined)).toBe(false);
    expect(supportsBitmapMask(null)).toBe(false);
  });
});

describe('rendererSupportsBitmapMask', () => {
  it('reads the type off a live renderer instance', () => {
    expect(rendererSupportsBitmapMask({ type: 2 })).toBe(true);
    expect(rendererSupportsBitmapMask({ type: 1 })).toBe(false);
  });

  it('tolerates a missing renderer (tests, partial mocks)', () => {
    expect(rendererSupportsBitmapMask(undefined)).toBe(false);
    expect(rendererSupportsBitmapMask(null)).toBe(false);
    expect(rendererSupportsBitmapMask({})).toBe(false);
  });
});
