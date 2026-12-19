/**
 * SFXAssetLoader — Preloads AI-generated MP3 sound effects as Web Audio buffers.
 * Decoded buffers are stored by key (matching filenames in assets/audio/sfx/).
 * Call loadAllSFXBuffers() once; subsequent playBuffer() calls use cached decoded buffers.
 */
export interface SFXBufferMap {
    [key: string]: AudioBuffer;
}

export const SFX_FILES = [
    'sword-clash',
    'bow-release',
    'unit-fallen',
    'building-placement',
    'construction',
    'demolition',
    'attack-impact',
    'siege-impact',
    'wood-chop',
    'ui-click',
    'command-ack',
    'age-advance',
    'animal-deer',
    'animal-wolf',
    'resource-gather',
    'research-complete',
    'ambient-wind',
] as const;

export type SFXKey = (typeof SFX_FILES)[number];

const BASE_PATH = '/assets/audio/sfx';
const BATCH_SIZE = 4;

function isCancelled(ctx: AudioContext, signal?: AbortSignal): boolean {
    return Boolean(signal?.aborted) || ctx.state === 'closed';
}

/**
 * Fetch and decode an MP3 into an AudioBuffer.
 * Stops early without warning if aborted or if the AudioContext is closed.
 */
async function fetchAndDecode(
    ctx: AudioContext,
    key: string,
    signal?: AbortSignal
): Promise<AudioBuffer | null> {
    if (isCancelled(ctx, signal)) return null;

    const url = `${BASE_PATH}/${key}.mp3`;
    try {
        const res = signal ? await fetch(url, { signal }) : await fetch(url);
        if (isCancelled(ctx, signal)) return null;
        if (!res.ok) {
            console.warn(`[SFXAssets] ${key}: HTTP ${res.status}`);
            return null;
        }
        const arrayBuf = await res.arrayBuffer();
        if (isCancelled(ctx, signal)) return null;
        if (arrayBuf.byteLength === 0) {
            console.warn(`[SFXAssets] ${key}: empty response`);
            return null;
        }
        return await ctx.decodeAudioData(arrayBuf);
    } catch (e) {
        if (isCancelled(ctx, signal)) return null;
        console.warn(`[SFXAssets] Failed to load ${key}:`, e);
        return null;
    }
}

/**
 * Load all SFX files into decoded AudioBuffers.
 * Returns a map of key → AudioBuffer (skips failed loads).
 * Stops remaining batches early if `signal` aborts or `ctx` closes.
 */
export async function loadAllSFXBuffers(
    ctx: AudioContext,
    onProgress?: (loaded: number, total: number) => void,
    signal?: AbortSignal
): Promise<SFXBufferMap> {
    const buffers: SFXBufferMap = {};
    let loaded = 0;
    const total = SFX_FILES.length;

    // Load in parallel batches of 4 to avoid overwhelming the decoder
    for (let i = 0; i < SFX_FILES.length; i += BATCH_SIZE) {
        if (isCancelled(ctx, signal)) break;

        const batch = SFX_FILES.slice(i, i + BATCH_SIZE);
        const results = await Promise.all(
            batch.map(async (key) => {
                const buf = await fetchAndDecode(ctx, key, signal);
                return { key, buf };
            })
        );
        for (const { key, buf } of results) {
            if (buf) buffers[key] = buf;
            loaded++;
        }
        if (isCancelled(ctx, signal)) break;
        onProgress?.(loaded, total);
    }

    return buffers;
}
