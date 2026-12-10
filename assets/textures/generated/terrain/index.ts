import { TERRAIN_SAND_DATA_URI } from './terrainSandData';
import { TERRAIN_SWAMP_DATA_URI } from './terrainSwampData';
import { TERRAIN_GRASS_DATA_URI } from './terrainGrassData';
import { TERRAIN_JUNGLE_DATA_URI } from './terrainJungleData';
import { TERRAIN_FOREST_DATA_URI } from './terrainForestData';
import { TERRAIN_TUNDRA_DATA_URI } from './terrainTundraData';
import { TERRAIN_SCRUB_DATA_URI } from './terrainScrubData';
import { TERRAIN_STONE_DATA_URI } from './terrainStoneData';

export const TERRAIN_TEXTURE_META = {
  width: 384,
  height: 384,
  format: 'webp',
  seamless: true,
} as const;

export const TERRAIN_BIOME_TEXTURES = {
  terrain_sand: TERRAIN_SAND_DATA_URI,
  terrain_swamp: TERRAIN_SWAMP_DATA_URI,
  terrain_grass: TERRAIN_GRASS_DATA_URI,
  terrain_jungle: TERRAIN_JUNGLE_DATA_URI,
  terrain_forest: TERRAIN_FOREST_DATA_URI,
  terrain_tundra: TERRAIN_TUNDRA_DATA_URI,
  terrain_scrub: TERRAIN_SCRUB_DATA_URI,
  terrain_stone: TERRAIN_STONE_DATA_URI,
} as const;

export type TerrainBiomeTextureKey = keyof typeof TERRAIN_BIOME_TEXTURES;

export {
  TERRAIN_SAND_DATA_URI,
  TERRAIN_SWAMP_DATA_URI,
  TERRAIN_GRASS_DATA_URI,
  TERRAIN_JUNGLE_DATA_URI,
  TERRAIN_FOREST_DATA_URI,
  TERRAIN_TUNDRA_DATA_URI,
  TERRAIN_SCRUB_DATA_URI,
  TERRAIN_STONE_DATA_URI,
};
