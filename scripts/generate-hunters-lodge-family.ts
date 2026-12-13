/* eslint-disable no-console -- CLI generator */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import {
  buildHuntersLodgeContactSheet,
  DEFAULT_HUNTERS_LODGE_FAMILY_SEED,
  generateHuntersLodgeFamily,
} from './definitions/HuntersLodgeFamily.ts';

const moduleDirectory = dirname(fileURLToPath(import.meta.url));
const GENERATED_DIR = join(moduleDirectory, '..', 'assets', 'textures', 'generated');

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i];
    for (let k = 0; k < 8; k++) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(data.length + 12);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) chunk[4 + i] = type.charCodeAt(i);
  chunk.set(data, 8);
  view.setUint32(data.length + 8, crc32(chunk.subarray(4, data.length + 8)), false);
  return chunk;
}

function encodeCompressedPNG(width: number, height: number, pixels: Uint8ClampedArray): Uint8Array {
  const rowLen = width * 4 + 1;
  const raw = new Uint8Array(rowLen * height);
  for (let y = 0; y < height; y++) {
    raw[y * rowLen] = 0;
    raw.set(pixels.subarray(y * width * 4, (y + 1) * width * 4), y * rowLen + 1);
  }
  const compressed = deflateSync(raw, { level: 9 });
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, makePngChunk('IHDR', ihdr), makePngChunk('IDAT', compressed), makePngChunk('IEND', new Uint8Array(0))]);
}

export function emitHuntersLodgeFamilyAssets(
  outDir = GENERATED_DIR,
  options: { readonly writePngs?: boolean; readonly baseSeed?: number } = {},
): { readonly keys: readonly string[]; readonly manifestPath: string } {
  const generatedDir = resolve(outDir);
  const variantsDir = join(generatedDir, 'variants');
  mkdirSync(variantsDir, { recursive: true });

  const sprites = generateHuntersLodgeFamily(options.baseSeed ?? DEFAULT_HUNTERS_LODGE_FAMILY_SEED);
  const manifestAssets = sprites.map((sprite) => {
    const compactPng = encodeCompressedPNG(sprite.width, sprite.height, sprite.pixels);
    const base64 = Buffer.from(compactPng).toString('base64');
    const tsContent =
      `// Generated modular Roman hunter's lodge sprite (${sprite.key}), ${sprite.width}x${sprite.height}.\n` +
      `export default 'data:image/png;base64,${base64}';\n`;
    writeFileSync(join(variantsDir, `${sprite.key}.ts`), tsContent, 'utf8');

    if (options.writePngs) {
      writeFileSync(join(generatedDir, `${sprite.key}.png`), compactPng);
    }

    return {
      key: sprite.key,
      source: `variants/${sprite.key}.ts`,
      width: sprite.width,
      height: sprite.height,
      sourceDefinition: 'scripts/definitions/HuntersLodgeFamily.ts',
      age: sprite.metadata.age,
      faction: sprite.metadata.faction,
      variant: sprite.metadata.variant,
      seed: sprite.metadata.seed,
      tags: sprite.metadata.tags,
    };
  });

  if (options.writePngs) {
    const sheet = buildHuntersLodgeContactSheet(sprites);
    const compactSheet = encodeCompressedPNG(sheet.width, sheet.height, sheet.pixels);
    writeFileSync(join(generatedDir, 'hunters-lodge-contact-sheet.png'), compactSheet);
  }

  const manifestPath = join(generatedDir, 'hunters-lodge-manifest.json');
  writeFileSync(
    manifestPath,
    `${JSON.stringify(
      {
        version: 1,
        family: 'hunters_lodge',
        seed: options.baseSeed ?? DEFAULT_HUNTERS_LODGE_FAMILY_SEED,
        assets: manifestAssets,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  return {
    keys: sprites.map((s) => s.key),
    manifestPath,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const writePngs = process.argv.includes('--write-pngs');
  const result = emitHuntersLodgeFamilyAssets(GENERATED_DIR, { writePngs });
  console.log(`Generated ${result.keys.length} hunter's lodge variants (${result.keys.join(', ')}) -> ${result.manifestPath}`);
}
