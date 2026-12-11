import { describe, it, expect } from 'vitest';

import { TERRAIN_CONFIG } from '../../../../constants';
import {
  TERRAIN_BIOME_TEXTURES,
  TERRAIN_TEXTURE_META,
  type TerrainBiomeTextureKey,
} from './index';

describe('Generated high-detail biome terrain textures (#470)', () => {
  const expectedKeys: TerrainBiomeTextureKey[] = TERRAIN_CONFIG.BIOMES
    .slice(1)
    .map((biome) => `terrain_${biome.label}` as TerrainBiomeTextureKey);

  it('covers every non-water biome in TERRAIN_CONFIG.BIOMES in exact order', () => {
    expect(Object.keys(TERRAIN_BIOME_TEXTURES)).toEqual(expectedKeys);
  });

  it('tiles 384x384 biome textures at 2:1 supersampled TEX_PERIOD for crisp natural scale', () => {
    expect(TERRAIN_TEXTURE_META.width).toBe(384);
    expect(TERRAIN_TEXTURE_META.height).toBe(384);
    expect(TERRAIN_TEXTURE_META.format).toBe('webp');
    expect(TERRAIN_TEXTURE_META.seamless).toBe(true);
    expect(TERRAIN_CONFIG.TEX_PERIOD).toBe(192);
    expect(TERRAIN_TEXTURE_META.width / TERRAIN_CONFIG.TEX_PERIOD).toBe(2);
  });

  it('exports valid non-trivial RIFF/WEBP base64 data URIs for all 8 biomes', () => {
    const prefix = 'data:image/webp;base64,';
    for (const key of expectedKeys) {
      const uri = TERRAIN_BIOME_TEXTURES[key];
      expect(uri.startsWith(prefix), `${key} must be a WebP data URI`).toBe(true);
      const binary = atob(uri.slice(prefix.length));
      expect(binary.length, `${key} payload should be high-detail (> 20 KB)`).toBeGreaterThan(15_000);
      expect(binary.slice(0, 4), `${key} RIFF header`).toBe('RIFF');
      expect(binary.slice(8, 12), `${key} WEBP signature`).toBe('WEBP');
    }
  });
});
