import { describe, it, expect, vi } from 'vitest';

/** Minimal AudioContext mock that starts running and can be suspended later. */
class ResumableAudioContext {
    static instances: ResumableAudioContext[] = [];
    state: AudioContextState = 'running';
    sampleRate = 44100;
    currentTime = 0;
    resumeCalls = 0;
    resume = (): Promise<void> => {
        this.resumeCalls++;
        return Promise.resolve();
    };
    close = (): Promise<void> => Promise.resolve();

    constructor() {
        ResumableAudioContext.instances.push(this);
    }

    private param() {
        return {
            value: 0,
            setValueAtTime: () => {},
            exponentialRampToValueAtTime: () => {},
            linearRampToValueAtTime: () => {},
        };
    }

    private node() {
        return { connect: () => {} };
    }

    destination = this.node();
    createGain = () => Object.assign(this.node(), { gain: this.param() });
    createBiquadFilter = () => Object.assign(this.node(), { frequency: this.param(), Q: this.param() });
    createChannelMerger = () => this.node();
    createBufferSource = () => Object.assign(this.node(), { buffer: null, loop: false, start: () => {}, stop: () => {} });
    createOscillator = () => Object.assign(this.node(), { type: '', frequency: this.param(), detune: this.param(), start: () => {}, stop: () => {} });
    createBuffer = (_channels: number, length: number) => ({
        getChannelData: () => new Float32Array(length),
    });
}

// uiAudio keeps module-level singleton state, so import a fresh module per test.
async function installMockAudioContext(): Promise<typeof import('./uiAudio')> {
    ResumableAudioContext.instances = [];
    vi.resetModules();
    vi.stubGlobal('window', { AudioContext: ResumableAudioContext });
    return await import('./uiAudio');
}

describe('uiAudio — context resume after a later suspend', () => {
    it('resumes the context again after it is suspended later in the session', async () => {
        const { uiClick } = await installMockAudioContext();
        uiClick();
        const created = ResumableAudioContext.instances[0];
        expect(created).toBeDefined();
        expect(created!.resumeCalls).toBe(0);

        // The browser suspends the context after the first sound (tab hide, OS interruption).
        created!.state = 'suspended';
        uiClick();
        expect(created!.resumeCalls).toBe(1);
    });
});
