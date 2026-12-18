/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const loadAllSFXBuffersMock = vi.fn();

vi.mock('./SFXAssetLoader', () => ({
    loadAllSFXBuffers: (...args: any[]) => loadAllSFXBuffersMock(...args),
}));

vi.mock('../MainScene', () => ({
    MainScene: class {},
}));

import { ProceduralSoundSystem } from './ProceduralSoundSystem';

interface TrackedNode {
    type: string;
    stopped: number;
    disconnected: number;
    onended: (() => void) | null;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    start?: ReturnType<typeof vi.fn>;
    stop?: ReturnType<typeof vi.fn>;
    gain?: any;
    frequency?: any;
    Q?: any;
    detune?: any;
    pan?: any;
    threshold?: any;
    knee?: any;
    ratio?: any;
    attack?: any;
    release?: any;
    buffer?: any;
    loop?: boolean;
}

function makeParam() {
    const param: any = { value: 0 };
    param.setValueAtTime = vi.fn(() => param);
    param.exponentialRampToValueAtTime = vi.fn(() => param);
    param.linearRampToValueAtTime = vi.fn(() => param);
    return param;
}

function createAudioMockEnv() {
    const createdContexts: any[] = [];
    const createdSources: TrackedNode[] = [];
    const createdGains: TrackedNode[] = [];
    const createdCompressors: TrackedNode[] = [];

    class MockAudioContext {
        public sampleRate = 44100;
        public state: AudioContextState = 'running';
        public currentTime = 1.0;
        public destination = { type: 'destination' };
        public resume = vi.fn(() => Promise.resolve());
        public close = vi.fn(() => {
            this.state = 'closed';
            return Promise.resolve();
        });

        constructor() {
            createdContexts.push(this);
        }

        private makeNode(type: string): TrackedNode {
            const node: TrackedNode = {
                type,
                stopped: 0,
                disconnected: 0,
                onended: null,
                connect: vi.fn(),
                disconnect: vi.fn(() => {
                    node.disconnected += 1;
                }),
            };
            return node;
        }

        public createGain() {
            const node = this.makeNode('gain');
            node.gain = makeParam();
            createdGains.push(node);
            return node;
        }

        public createDynamicsCompressor() {
            const node = this.makeNode('compressor');
            node.threshold = makeParam();
            node.knee = makeParam();
            node.ratio = makeParam();
            node.attack = makeParam();
            node.release = makeParam();
            createdCompressors.push(node);
            return node;
        }

        public createStereoPanner() {
            const node = this.makeNode('panner');
            node.pan = makeParam();
            return node;
        }

        public createBiquadFilter() {
            const node = this.makeNode('biquad');
            node.frequency = makeParam();
            node.Q = makeParam();
            return node;
        }

        public createBufferSource() {
            const node = this.makeNode('bufferSource');
            node.buffer = null;
            node.loop = false;
            node.start = vi.fn();
            node.stop = vi.fn(() => {
                node.stopped += 1;
            });
            createdSources.push(node);
            return node;
        }

        public createOscillator() {
            const node = this.makeNode('oscillator');
            node.frequency = makeParam();
            node.detune = makeParam();
            node.start = vi.fn();
            node.stop = vi.fn(() => {
                node.stopped += 1;
            });
            createdSources.push(node);
            return node;
        }

        public createBuffer(_channels: number, length: number) {
            return {
                getChannelData: () => new Float32Array(length),
            };
        }
    }

    return {
        MockAudioContext,
        createdContexts,
        createdSources,
        createdGains,
        createdCompressors,
    };
}

function makeScene(withCamera: boolean = true) {
    const listeners = new Map<string, Set<(...args: any[]) => void>>();
    const events = {
        once: vi.fn((event: string, fn: (...args: any[]) => void) => {
            let set = listeners.get(event);
            if (!set) {
                set = new Set();
                listeners.set(event, set);
            }
            set.add(fn);
        }),
        off: vi.fn((event: string, fn: (...args: any[]) => void) => {
            listeners.get(event)?.delete(fn);
        }),
        emit: (event: string, ...args: any[]) => {
            const set = listeners.get(event);
            if (!set) return;
            for (const fn of [...set]) {
                set.delete(fn);
                fn(...args);
            }
        },
        listenerCount: (event: string) => listeners.get(event)?.size ?? 0,
    };

    return {
        events,
        cameras: withCamera
            ? { main: { scrollX: 0, scrollY: 0, width: 1280, height: 720, zoom: 1.0 } }
            : {},
    } as any;
}

describe('ProceduralSoundSystem lifecycle & headless resilience', () => {
    const origWindow = (globalThis as any).window;
    const origPhaser = (globalThis as any).Phaser;

    beforeEach(() => {
        loadAllSFXBuffersMock.mockReset();
        loadAllSFXBuffersMock.mockResolvedValue({});
        delete (globalThis as any).Phaser;
    });

    afterEach(() => {
        (globalThis as any).window = origWindow;
        if (origPhaser !== undefined) {
            (globalThis as any).Phaser = origPhaser;
        } else {
            delete (globalThis as any).Phaser;
        }
    });

    it('subscribes to scene shutdown, tears down active voices & master nodes, and prevents post-destroy AudioContext leaks', () => {
        const env = createAudioMockEnv();
        (globalThis as any).window = { AudioContext: env.MockAudioContext };
        const scene = makeScene(true);
        const sfx = new ProceduralSoundSystem(scene);

        expect(scene.events.once).toHaveBeenCalledWith('shutdown', expect.any(Function));
        expect(scene.events.listenerCount('shutdown')).toBe(1);

        // Trigger voices and initialize AudioContext
        sfx.playUIClick();
        sfx.playAttackAlert();
        expect(env.createdContexts).toHaveLength(1);
        const activeCountBefore = (sfx as any).activeSources.length;
        expect(activeCountBefore).toBeGreaterThan(0);

        const activeSnapshot = [...(sfx as any).activeSources] as TrackedNode[];
        const masterGain = (sfx as any).masterGain as TrackedNode;
        const ambienceGain = (sfx as any).ambienceGain as TrackedNode;
        const masterCompressor = (sfx as any).masterCompressor as TrackedNode;

        // Emit scene shutdown — should invoke destroy()
        scene.events.emit('shutdown');

        expect(env.createdContexts[0].close).toHaveBeenCalledTimes(1);
        expect((sfx as any).activeSources).toHaveLength(0);
        for (const src of activeSnapshot) {
            expect(src.stopped).toBeGreaterThanOrEqual(1);
            expect(src.disconnected).toBeGreaterThanOrEqual(1);
            expect(src.onended).toBeNull();
        }
        expect(masterGain.disconnected).toBeGreaterThanOrEqual(1);
        expect(ambienceGain.disconnected).toBeGreaterThanOrEqual(1);
        expect(masterCompressor.disconnected).toBeGreaterThanOrEqual(1);
        expect((sfx as any).masterCompressor).toBeNull();
        expect((sfx as any).sfxLoadAttempted).toBe(false);

        // Post-destroy calls must NOT create a new AudioContext or throw
        sfx.playUIClick();
        sfx.playAttackAlert();
        sfx.setMuted(false);
        sfx.startAmbientWind();
        sfx.update(16);
        sfx.destroy(); // idempotent second destroy

        expect(env.createdContexts).toHaveLength(1);
        expect(env.createdContexts[0].close).toHaveBeenCalledTimes(1);
    });

    it('unsubscribes shutdown listener when destroy() is called manually', () => {
        const env = createAudioMockEnv();
        (globalThis as any).window = { AudioContext: env.MockAudioContext };
        const scene = makeScene(true);
        const sfx = new ProceduralSoundSystem(scene);

        expect(scene.events.listenerCount('shutdown')).toBe(1);
        sfx.destroy();
        expect(scene.events.off).toHaveBeenCalledWith('shutdown', expect.any(Function));
        expect(scene.events.listenerCount('shutdown')).toBe(0);
    });

    it('ignores async loadAllSFXBuffers resolution if destroyed while load is in flight', async () => {
        const env = createAudioMockEnv();
        (globalThis as any).window = { AudioContext: env.MockAudioContext };

        let resolveBuffers!: (buffers: Record<string, any>) => void;
        loadAllSFXBuffersMock.mockImplementationOnce(
            () => new Promise(resolve => { resolveBuffers = resolve; }),
        );

        const scene = makeScene(true);
        const sfx = new ProceduralSoundSystem(scene);
        sfx.playUIClick(); // starts async SFX buffer load

        sfx.destroy();
        resolveBuffers({ click: { duration: 0.1 } });
        await Promise.resolve();
        await Promise.resolve();

        expect((sfx as any).sfxBuffers).toEqual({});
    });

    it('clears onended and disconnects evicted voices when exceeding MAX_CONCURRENT', () => {
        const env = createAudioMockEnv();
        (globalThis as any).window = { AudioContext: env.MockAudioContext };
        const scene = makeScene(true);
        const sfx = new ProceduralSoundSystem(scene);

        for (let i = 0; i < 20; i++) {
            sfx.playUIClick();
        }

        expect((sfx as any).activeSources.length).toBeLessThanOrEqual(16);
        const evicted = env.createdSources[0];
        expect(evicted.stopped).toBeGreaterThanOrEqual(1);
        expect(evicted.disconnected).toBeGreaterThanOrEqual(1);
        expect(evicted.onended).toBeNull();
    });

    it('operates safely without ambient global Phaser or cameras.main', () => {
        const env = createAudioMockEnv();
        (globalThis as any).window = { AudioContext: env.MockAudioContext };
        const scene = makeScene(false);
        const sfx = new ProceduralSoundSystem(scene);

        expect(() => sfx.setVolume(1.5)).not.toThrow();
        expect((sfx as any)._volume).toBe(1);
        expect(() => sfx.setVolume(-0.5)).not.toThrow();
        expect((sfx as any)._volume).toBe(0);

        const profile = sfx.computeSpatialAcousticProfile(0.5, 1.5);
        expect(profile.gain).toBeGreaterThan(0);
        expect(profile.filterFreq).toBeGreaterThan(280);
        expect(profile.stereoWidth).toBeGreaterThan(1);

        expect((sfx as any).getPan(100, 200)).toBe(0);
        expect((sfx as any).getDistanceGain(100, 200)).toEqual({ gain: 1, filterFreq: 3000 });
        expect(() => sfx.playSwordClash(100, 200)).not.toThrow();
    });
});
