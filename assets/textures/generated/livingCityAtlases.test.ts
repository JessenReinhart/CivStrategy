import { describe, it, expect } from 'vitest';

import { CIVIC_BUILDING_SPRITES } from './civicBuildingSpritesData';
import { CIVILIAN_ATLAS_DATA_URI, CIVILIAN_ATLAS_META } from './civilianAtlasData';
import { LOGISTICS_CART_ATLAS_DATA_URI, LOGISTICS_CART_ATLAS_META } from './logisticsCartAtlasData';
import { PROPS_ATLAS_DATA_URI, PROPS_ATLAS_META } from './propsAtlasData';

function decodeAndVerifyWebpDataUri(label: string, uri: string): Uint8Array {
  const prefix = 'data:image/webp;base64,';
  expect(uri.startsWith(prefix), `${label} must be a WebP data URI`).toBe(true);
  const b64 = uri.slice(prefix.length);
  expect(b64.length % 4, `${label} base64 must not be truncated`).toBe(0);

  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }

  expect(binary.slice(0, 4), `${label} RIFF header`).toBe('RIFF');
  expect(binary.slice(8, 12), `${label} WEBP signature`).toBe('WEBP');

  const riffPayloadSize =
    bytes[4] | (bytes[5] << 8) | (bytes[6] << 16) | (bytes[7] << 24);
  expect(
    bytes.length,
    `${label} decoded byte length must exactly match RIFF chunk header (no truncation)`,
  ).toBe(riffPayloadSize + 8);

  return bytes;
}

describe('Living City generated WebP sprite atlases integrity', () => {
  it('exports complete, non-truncated RIFF/WEBP payloads for civilians, props, and logistics carts', () => {
    const civ = decodeAndVerifyWebpDataUri('civilianAtlasData', CIVILIAN_ATLAS_DATA_URI);
    const props = decodeAndVerifyWebpDataUri('propsAtlasData', PROPS_ATLAS_DATA_URI);
    const carts = decodeAndVerifyWebpDataUri('logisticsCartAtlasData', LOGISTICS_CART_ATLAS_DATA_URI);

    expect(civ.length).toBeGreaterThan(10_000);
    expect(props.length).toBeGreaterThan(20_000);
    expect(carts.length).toBeGreaterThan(5_000);
  });

  it('preserves canonical metadata dimensions for all Living City atlases', () => {
    expect(CIVILIAN_ATLAS_META.width).toBe(224);
    expect(CIVILIAN_ATLAS_META.height).toBe(640);
    expect(PROPS_ATLAS_META.width).toBe(512);
    expect(PROPS_ATLAS_META.height).toBe(512);
    expect(LOGISTICS_CART_ATLAS_META.width).toBe(320);
    expect(LOGISTICS_CART_ATLAS_META.height).toBe(64);
  });

  it('exports complete, non-truncated painterly WebP payloads for all civic buildings', () => {
    const tavern = decodeAndVerifyWebpDataUri('civicBuildingSprites.tavern', CIVIC_BUILDING_SPRITES.tavern);
    const bathhouse = decodeAndVerifyWebpDataUri('civicBuildingSprites.bathhouse', CIVIC_BUILDING_SPRITES.bathhouse);
    const amphitheater = decodeAndVerifyWebpDataUri('civicBuildingSprites.amphitheater', CIVIC_BUILDING_SPRITES.amphitheater);

    expect(tavern.length).toBeGreaterThan(10_000);
    expect(bathhouse.length).toBeGreaterThan(10_000);
    expect(amphitheater.length).toBeGreaterThan(10_000);
  });
});
