import { describe, expect, it } from 'vitest';

import {
  LOGISTICS_CART_ATLAS_DATA_URI,
  LOGISTICS_CART_ATLAS_META,
} from './logisticsCartAtlasData';

describe('Painted Roman logistics cart atlas (#475)', () => {
  it('exports a valid non-trivial RIFF/WEBP base64 data URI', () => {
    const prefix = 'data:image/webp;base64,';
    expect(LOGISTICS_CART_ATLAS_DATA_URI.startsWith(prefix)).toBe(true);

    const payload = LOGISTICS_CART_ATLAS_DATA_URI.slice(prefix.length);
    expect(payload.length).toBeGreaterThan(4000);
    expect(/^[A-Za-z0-9+/]+=*$/.test(payload)).toBe(true);

    const binary = atob(payload);
    expect(binary.length).toBeGreaterThan(3000);
    expect(binary.slice(0, 4)).toBe('RIFF');
    expect(binary.slice(8, 12)).toBe('WEBP');
  });

  it('declares consistent 4-cargo atlas geometry and world scale metadata', () => {
    expect(LOGISTICS_CART_ATLAS_META.cargoOrder).toEqual(['food', 'wood', 'goods', 'military']);
    expect(LOGISTICS_CART_ATLAS_META.width).toBe(LOGISTICS_CART_ATLAS_META.frameWidth * 4);
    expect(LOGISTICS_CART_ATLAS_META.height).toBe(LOGISTICS_CART_ATLAS_META.frameHeight);
    expect(LOGISTICS_CART_ATLAS_META.worldWidth).toBeGreaterThan(24);
    expect(LOGISTICS_CART_ATLAS_META.worldHeight).toBeGreaterThan(20);
    expect(LOGISTICS_CART_ATLAS_META.farSize).toBe(8);
  });
});
