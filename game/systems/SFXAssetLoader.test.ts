import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadAllSFXBuffers, SFX_FILES } from './SFXAssetLoader';

function createMockAudioContext(state: AudioContextState = 'running') {
    const ctx = {
        state,
        decodeAudioData: vi.fn((buf: ArrayBuffer) => Promise.resolve({
            duration: buf.byteLength / 1000,
            length: buf.byteLength,
        } as unknown as AudioBuffer)),
    };
    return ctx as unknown as AudioContext & { state: AudioContextState; decodeAudioData: ReturnType<typeof vi.fn> };
}

function okResponse(byteLength = 16) {
    return {
        ok: true,
        status: 200,
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(byteLength)),
    } as unknown as Response;
}

describe('SFXAssetLoader', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('loads all SFX files in batches of 4 and reports progress after each batch', async () => {
        const ctx = createMockAudioContext('running');
        const fetchMock = vi.fn(() => Promise.resolve(okResponse(32)));
        vi.stubGlobal('fetch', fetchMock);

        const progressCalls: Array<[number, number]> = [];
        const buffers = await loadAllSFXBuffers(ctx, (loaded, total) => {
            progressCalls.push([loaded, total]);
        });

        expect(fetchMock).toHaveBeenCalledTimes(SFX_FILES.length);
        expect(ctx.decodeAudioData).toHaveBeenCalledTimes(SFX_FILES.length);
        expect(Object.keys(buffers)).toHaveLength(SFX_FILES.length);
        for (const key of SFX_FILES) {
            expect(buffers[key]).toBeDefined();
        }
        // 17 files in batches of 4 => 4, 8, 12, 16, 17
        expect(progressCalls).toEqual([
            [4, SFX_FILES.length],
            [8, SFX_FILES.length],
            [12, SFX_FILES.length],
            [16, SFX_FILES.length],
            [SFX_FILES.length, SFX_FILES.length],
        ]);
    });

    it('skips HTTP errors, empty payloads, and decode errors without aborting remaining files', async () => {
        const ctx = createMockAudioContext('running');
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

        const fetchMock = vi.fn((url: string) => {
            if (url.endsWith('/sword-clash.mp3')) {
                return Promise.resolve({
                    ok: false,
                    status: 404,
                    arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
                } as unknown as Response);
            }
            if (url.endsWith('/bow-release.mp3')) {
                return Promise.resolve(okResponse(0));
            }
            if (url.endsWith('/unit-fallen.mp3')) {
                return Promise.reject(new Error('network down'));
            }
            return Promise.resolve(okResponse(16));
        });
        vi.stubGlobal('fetch', fetchMock);

        ctx.decodeAudioData.mockImplementation((buf: ArrayBuffer) => {
            if (ctx.decodeAudioData.mock.calls.length === 1) {
                return Promise.reject(new Error('corrupt mp3'));
            }
            return Promise.resolve({ length: buf.byteLength } as unknown as AudioBuffer);
        });

        const buffers = await loadAllSFXBuffers(ctx);

        expect(buffers['sword-clash']).toBeUndefined();
        expect(buffers['bow-release']).toBeUndefined();
        expect(buffers['unit-fallen']).toBeUndefined();
        // 17 total - 3 fetch/empty failures - 1 decode failure = 13 loaded
        expect(Object.keys(buffers)).toHaveLength(SFX_FILES.length - 4);
        expect(warnSpy).toHaveBeenCalledTimes(4);
    });

    it('does not issue any fetches when AudioContext is already closed', async () => {
        const ctx = createMockAudioContext('closed');
        const fetchMock = vi.fn(() => Promise.resolve(okResponse()));
        vi.stubGlobal('fetch', fetchMock);
        const onProgress = vi.fn();

        const buffers = await loadAllSFXBuffers(ctx, onProgress);

        expect(buffers).toEqual({});
        expect(fetchMock).not.toHaveBeenCalled();
        expect(ctx.decodeAudioData).not.toHaveBeenCalled();
        expect(onProgress).not.toHaveBeenCalled();
    });

    it('stops remaining batches and suppresses warnings when AudioContext closes mid-load', async () => {
        const ctx = createMockAudioContext('running');
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const onProgress = vi.fn();

        const fetchMock = vi.fn(() => {
            // Close context during the first batch after 2 fetches
            if (fetchMock.mock.calls.length === 2) {
                ctx.state = 'closed';
            }
            return Promise.resolve(okResponse(16));
        });
        vi.stubGlobal('fetch', fetchMock);

        await loadAllSFXBuffers(ctx, onProgress);

        // Only the first batch (4 items) should have started; remaining batches skipped
        expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(4);
        expect(onProgress).not.toHaveBeenCalled();
        expect(warnSpy).not.toHaveBeenCalled();
    });

    it('forwards AbortSignal to fetch and stops cleanly when aborted mid-load', async () => {
        const ctx = createMockAudioContext('running');
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const controller = new AbortController();
        const onProgress = vi.fn();

        const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
            expect(init?.signal).toBe(controller.signal);
            if (fetchMock.mock.calls.length === 4) {
                controller.abort();
                return Promise.reject(new DOMException('Aborted', 'AbortError'));
            }
            return Promise.resolve(okResponse(16));
        });
        vi.stubGlobal('fetch', fetchMock);

        await loadAllSFXBuffers(ctx, onProgress, controller.signal);

        expect(fetchMock).toHaveBeenCalledTimes(4);
        expect(onProgress).not.toHaveBeenCalled();
        expect(warnSpy).not.toHaveBeenCalled();
    });
});
