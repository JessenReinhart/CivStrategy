import { describe, expect, it } from 'vitest';

import {
  EMERGENT_ROAD_ATLAS_DATA_URI,
  EMERGENT_ROAD_ATLAS_META,
} from './emergentRoadAtlasData';

describe('Painted Roman emergent road atlas (#477)', () => {
  it('exports a valid non-trivial RIFF/WEBP base64 data URI', () => {
    const prefix = 'data:image/webp;base64,';
    expect(EMERGENT_ROAD_ATLAS_DATA_URI.startsWith(prefix)).toBe(true);

    const payload = EMERGENT_ROAD_ATLAS_DATA_URI.slice(prefix.length);
    expect(payload.length).toBeGreaterThan(4000);
    expect(/^[A-Za-z0-9+/]+=*$/.test(payload)).toBe(true);

    const binary = atob(payload);
    expect(binary.length).toBeGreaterThan(3000);
    expect(binary.slice(0, 4)).toBe('RIFF');
    expect(binary.slice(8, 12)).toBe('WEBP');
  });

  it('declares consistent 3-tier road atlas geometry and world tile dimensions', () => {
    expect(EMERGENT_ROAD_ATLAS_META.tierOrder).toEqual(['worn', 'dirt', 'paved']);
    expect(EMERGENT_ROAD_ATLAS_META.width).toBe(EMERGENT_ROAD_ATLAS_META.frameWidth * 3);
    expect(EMERGENT_ROAD_ATLAS_META.height).toBe(EMERGENT_ROAD_ATLAS_META.frameHeight);
    expect(EMERGENT_ROAD_ATLAS_META.tileWidth).toBeGreaterThanOrEqual(104);
    expect(EMERGENT_ROAD_ATLAS_META.tileHeight).toBeGreaterThanOrEqual(56);
  });
});
