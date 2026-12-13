import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { generateHouseFamily, generateHouseSprite } from '../definitions/HouseFamily.ts';
import {
  buildMarketContactSheet,
  DEFAULT_MARKET_FAMILY_SEED,
  generateMarketFamily,
  generateMarketSprite,
} from '../definitions/MarketFamily.ts';
import {
  buildBarracksContactSheet,
  DEFAULT_BARRACKS_FAMILY_SEED,
  generateBarracksFamily,
  generateBarracksSprite,
} from '../definitions/BarracksFamily.ts';
import {
  buildFarmContactSheet,
  DEFAULT_FARM_FAMILY_SEED,
  generateFarmFamily,
  generateFarmSprite,
} from '../definitions/FarmFamily.ts';
import {
  buildLumberCampContactSheet,
  DEFAULT_LUMBER_CAMP_FAMILY_SEED,
  generateLumberCampFamily,
  generateLumberCampSprite,
} from '../definitions/LumberCampFamily.ts';
import {
  buildHuntersLodgeContactSheet,
  DEFAULT_HUNTERS_LODGE_FAMILY_SEED,
  generateHuntersLodgeFamily,
  generateHuntersLodgeSprite,
} from '../definitions/HuntersLodgeFamily.ts';
import { generateCivilianAtlas } from '../definitions/CivilianSpriteFamily.ts';
import { generatePropFamily } from '../definitions/PropFamily.ts';

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

describe('Living City sprite pipeline', () => {
  it('generates identical house bytes for the same definition and seed', () => {
    const definition = { age: 'town' as const, faction: 'roman', variant: 2, seed: 90210 };
    const first = generateHouseSprite(definition).png;
    const second = generateHouseSprite(definition).png;
    expect(sha256(first)).toBe(sha256(second));
    expect(first).toEqual(second);
  });

  it('creates a coherent family with distinct village and town variants', () => {
    const family = generateHouseFamily(42);
    expect(family).toHaveLength(8);
    expect(new Set(family.map((sprite) => sprite.key)).size).toBe(8);
    expect(family.every((sprite) => sprite.width === 128 && sprite.height === 128)).toBe(true);
    expect(new Set(family.map((sprite) => sha256(sprite.png))).size).toBeGreaterThan(1);
    expect(family.some((sprite) => sprite.metadata.corner)).toBe(true);
  });

  it('keeps civilian and prop atlas generation deterministic', () => {
    const civiliansA = generateCivilianAtlas(116);
    const civiliansB = generateCivilianAtlas(116);
    expect(civiliansA.png).toEqual(civiliansB.png);
    expect(civiliansA.frames).toHaveLength(15);
    expect(generatePropFamily(0x517a9d31).map((sprite) => sha256(sprite.pixels))).toEqual(
      generatePropFamily(0x517a9d31).map((sprite) => sha256(sprite.pixels)),
    );
  });

  it('generates a deterministic modular Market family and visual review contact sheet (#583)', () => {
    const singleDef = { age: 'town' as const, faction: 'roman', variant: 1, seed: DEFAULT_MARKET_FAMILY_SEED + 17 };
    const singleA = generateMarketSprite(singleDef);
    const singleB = generateMarketSprite(singleDef);
    expect(sha256(singleA.png)).toBe(sha256(singleB.png));
    expect(singleA.png).toEqual(singleB.png);

    const family = generateMarketFamily(DEFAULT_MARKET_FAMILY_SEED);
    expect(family).toHaveLength(4);
    expect(family.map((s) => s.key)).toEqual([
      'market_roman_village_01',
      'market_roman_village_02',
      'market_roman_town_01',
      'market_roman_town_02',
    ]);
    expect(family.every((s) => s.width === 128 && s.height === 128)).toBe(true);
    expect(new Set(family.map((s) => sha256(s.png))).size).toBe(4);
    expect(family.filter((s) => s.metadata.age === 'village')).toHaveLength(2);
    expect(family.filter((s) => s.metadata.age === 'town')).toHaveLength(2);

    const sheetA = buildMarketContactSheet(family);
    const sheetB = buildMarketContactSheet(family);
    expect(sheetA.keys).toEqual(family.map((s) => s.key));
    expect(sheetA.width).toBeGreaterThanOrEqual(256);
    expect(sheetA.height).toBeGreaterThanOrEqual(256);
    expect(sha256(sheetA.png)).toBe(sha256(sheetB.png));
    // Verify PNG signature bytes
    expect(Array.from(sheetA.png.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  });

  it('generates a deterministic modular Barracks family and visual review contact sheet (#620)', () => {
    const singleDef = { age: 'town' as const, faction: 'roman', variant: 1, seed: DEFAULT_BARRACKS_FAMILY_SEED + 17 };
    const singleA = generateBarracksSprite(singleDef);
    const singleB = generateBarracksSprite(singleDef);
    expect(sha256(singleA.png)).toBe(sha256(singleB.png));
    expect(singleA.png).toEqual(singleB.png);

    const family = generateBarracksFamily(DEFAULT_BARRACKS_FAMILY_SEED);
    expect(family).toHaveLength(4);
    expect(family.map((s) => s.key)).toEqual([
      'barracks_roman_village_01',
      'barracks_roman_village_02',
      'barracks_roman_town_01',
      'barracks_roman_town_02',
    ]);
    expect(family.every((s) => s.width === 128 && s.height === 128)).toBe(true);
    expect(new Set(family.map((s) => sha256(s.png))).size).toBe(4);
    expect(family.filter((s) => s.metadata.age === 'village')).toHaveLength(2);
    expect(family.filter((s) => s.metadata.age === 'town')).toHaveLength(2);

    const sheetA = buildBarracksContactSheet(family);
    const sheetB = buildBarracksContactSheet(family);
    expect(sheetA.keys).toEqual(family.map((s) => s.key));
    expect(sheetA.width).toBeGreaterThanOrEqual(256);
    expect(sheetA.height).toBeGreaterThanOrEqual(256);
    expect(sha256(sheetA.png)).toBe(sha256(sheetB.png));
    expect(Array.from(sheetA.png.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  });

  it('generates a deterministic modular Farm family and visual review contact sheet (#625)', () => {
    const singleDef = { age: 'town' as const, faction: 'roman', variant: 1, seed: DEFAULT_FARM_FAMILY_SEED + 17 };
    const singleA = generateFarmSprite(singleDef);
    const singleB = generateFarmSprite(singleDef);
    expect(sha256(singleA.png)).toBe(sha256(singleB.png));
    expect(singleA.png).toEqual(singleB.png);

    const family = generateFarmFamily(DEFAULT_FARM_FAMILY_SEED);
    expect(family).toHaveLength(6);
    expect(family.map((s) => s.key)).toEqual([
      'farm_roman_village_01',
      'farm_roman_village_02',
      'farm_roman_village_03',
      'farm_roman_town_01',
      'farm_roman_town_02',
      'farm_roman_town_03',
    ]);
    expect(family.every((s) => s.width === 128 && s.height === 128)).toBe(true);
    expect(new Set(family.map((s) => sha256(s.png))).size).toBe(6);
    expect(family.filter((s) => s.metadata.age === 'village')).toHaveLength(3);
    expect(family.filter((s) => s.metadata.age === 'town')).toHaveLength(3);

    const sheetA = buildFarmContactSheet(family);
    const sheetB = buildFarmContactSheet(family);
    expect(sheetA.keys).toEqual(family.map((s) => s.key));
    expect(sheetA.width).toBeGreaterThanOrEqual(384);
    expect(sheetA.height).toBeGreaterThanOrEqual(256);
    expect(sha256(sheetA.png)).toBe(sha256(sheetB.png));
    expect(Array.from(sheetA.png.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  });

  it('generates a deterministic modular Lumber Camp family and visual review contact sheet (#639)', () => {
    const singleDef = { age: 'town' as const, faction: 'roman', variant: 1, seed: DEFAULT_LUMBER_CAMP_FAMILY_SEED + 17 };
    const singleA = generateLumberCampSprite(singleDef);
    const singleB = generateLumberCampSprite(singleDef);
    expect(sha256(singleA.png)).toBe(sha256(singleB.png));
    expect(singleA.png).toEqual(singleB.png);

    const family = generateLumberCampFamily(DEFAULT_LUMBER_CAMP_FAMILY_SEED);
    expect(family).toHaveLength(6);
    expect(family.map((s) => s.key)).toEqual([
      'lumber_camp_roman_village_01',
      'lumber_camp_roman_village_02',
      'lumber_camp_roman_village_03',
      'lumber_camp_roman_town_01',
      'lumber_camp_roman_town_02',
      'lumber_camp_roman_town_03',
    ]);
    expect(family.every((s) => s.width === 128 && s.height === 128)).toBe(true);
    expect(new Set(family.map((s) => sha256(s.png))).size).toBe(6);
    expect(family.filter((s) => s.metadata.age === 'village')).toHaveLength(3);
    expect(family.filter((s) => s.metadata.age === 'town')).toHaveLength(3);

    const sheetA = buildLumberCampContactSheet(family);
    const sheetB = buildLumberCampContactSheet(family);
    expect(sheetA.keys).toEqual(family.map((s) => s.key));
    expect(sheetA.width).toBeGreaterThanOrEqual(384);
    expect(sheetA.height).toBeGreaterThanOrEqual(256);
    expect(sha256(sheetA.png)).toBe(sha256(sheetB.png));
    expect(Array.from(sheetA.png.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  });

  it("generates a deterministic modular Hunter's Lodge family and visual review contact sheet (#643)", () => {
    const singleDef = { age: 'town' as const, faction: 'roman', variant: 1, seed: DEFAULT_HUNTERS_LODGE_FAMILY_SEED + 17 };
    const singleA = generateHuntersLodgeSprite(singleDef);
    const singleB = generateHuntersLodgeSprite(singleDef);
    expect(sha256(singleA.png)).toBe(sha256(singleB.png));
    expect(singleA.png).toEqual(singleB.png);

    const family = generateHuntersLodgeFamily(DEFAULT_HUNTERS_LODGE_FAMILY_SEED);
    expect(family).toHaveLength(6);
    expect(family.map((s) => s.key)).toEqual([
      'hunters_lodge_roman_village_01',
      'hunters_lodge_roman_village_02',
      'hunters_lodge_roman_village_03',
      'hunters_lodge_roman_town_01',
      'hunters_lodge_roman_town_02',
      'hunters_lodge_roman_town_03',
    ]);
    expect(family.every((s) => s.width === 128 && s.height === 128)).toBe(true);
    expect(new Set(family.map((s) => sha256(s.png))).size).toBe(6);
    expect(family.filter((s) => s.metadata.age === 'village')).toHaveLength(3);
    expect(family.filter((s) => s.metadata.age === 'town')).toHaveLength(3);

    const sheetA = buildHuntersLodgeContactSheet(family);
    const sheetB = buildHuntersLodgeContactSheet(family);
    expect(sheetA.keys).toEqual(family.map((s) => s.key));
    expect(sheetA.width).toBeGreaterThanOrEqual(384);
    expect(sheetA.height).toBeGreaterThanOrEqual(256);
    expect(sha256(sheetA.png)).toBe(sha256(sheetB.png));
    expect(Array.from(sheetA.png.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  });
});
