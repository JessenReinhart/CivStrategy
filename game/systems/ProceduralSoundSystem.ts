import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { BuildingDef, BuildingType, DamageType, Season } from '../../types';
import {
    computeLivingCitySoundscape,
    detectCivicBellTransition,
    type AmbienceBuildingSample,
    type CivicBellMode,
    type LivingCitySoundscapeState,
} from '../runtime/LivingCityAmbienceModel';
import { loadAllSFXBuffers, SFXBufferMap } from './SFXAssetLoader';

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

/**
 * ProceduralSoundSystem — Hybrid SFX via Web Audio API.
 *
 * Prefers AI-generated MP3 buffers (ElevenLabs) when loaded;
 * falls back to procedural synthesis. Zero runtime dependency on
 * either path — both are self-contained.
 *
 * Node graph contract: every procedural effect builds `source → [filter] → gain`
 * (the envelope `gain` is the chain tail). Scheduling (`start`/`stop` +
 * `activeSources` eviction) is separated from connection. The chain tail
 * is wired to output via `applyPan`, which is the SOLE connection to
 * `masterGain` — no raw source/oscillator ever connects directly to it.
 */
export class ProceduralSoundSystem {
    private readonly context: GameContext<MainScene>;
    private get scene(): MainScene {
        return this.context.scene;
    }
    private ctx: AudioContext | null = null;
    private masterGain: GainNode | null = null;
    private masterCompressor: DynamicsCompressorNode | null = null;
    private ambienceGain: GainNode | null = null;
    private windNode: AudioBufferSourceNode | null = null;
    private windFilter: BiquadFilterNode | null = null;
    private windLfo: OscillatorNode | null = null;
    private windLfoGain: GainNode | null = null;
    private windGain: GainNode | null = null;
    // Living City continuous ambient beds (city murmur + raid fire crackle)
    private cityMurmurNode: AudioBufferSourceNode | null = null;
    private cityMurmurFilter: BiquadFilterNode | null = null;
    private cityMurmurLfo: OscillatorNode | null = null;
    private cityMurmurLfoGain: GainNode | null = null;
    private cityMurmurGain: GainNode | null = null;
    private cityMurmurPanner: StereoPannerNode | null = null;
    private fireCrackleNode: AudioBufferSourceNode | null = null;
    private fireCrackleFilter: BiquadFilterNode | null = null;
    private fireCrackleGain: GainNode | null = null;
    private fireCracklePanner: StereoPannerNode | null = null;
    private readonly LIVING_CITY_SAMPLE_INTERVAL_MS = 350;
    private ambienceSampleElapsedMs = 0;
    private ambienceClockMs = 0;
    private workshopCadenceElapsedMs = 0;
    private workshopCadenceStep = 0;
    private lastDayNightHour: number | null = null;
    private lastAlarmBellAtMs = -30_000;
    private lastSoundscapeState: LivingCitySoundscapeState | null = null;
    private buildingSampleScratch: AmbienceBuildingSample[] = [];
    private buildingSamplePool: { -readonly [K in keyof AmbienceBuildingSample]: AmbienceBuildingSample[K] }[] = [];
    private lastMurmurGain = Number.NaN;
    private lastMurmurPan = Number.NaN;
    private lastFireGain = Number.NaN;
    private lastFirePan = Number.NaN;
    private static readonly PARAM_RAMP_EPSILON = 1e-4;
    private initialized = false;
    private activeSources: AudioBufferSourceNode[] = [];
    private readonly MAX_CONCURRENT = 16;

    // Pre-generated noise buffers (created once at init)
    private noiseBufferShort: AudioBuffer | null = null;
    private noiseBufferMedium: AudioBuffer | null = null;
    private noiseBufferLong: AudioBuffer | null = null;
    // Lazily cached ambient bed buffers (reused across mute/unmute & restarts)
    private windBuffer: AudioBuffer | null = null;
    private cityMurmurBuffer: AudioBuffer | null = null;
    private fireCrackleBuffer: AudioBuffer | null = null;
    private sfxBuffers: SFXBufferMap = {};
    private sfxLoadAttempted = false;

    private _muted = false;
    private _volume = 0.6;
    private destroyed = false;
    private readonly handleSceneShutdown = (): void => {
        this.destroy();
    };

    constructor(ctx: GameContext<MainScene> | MainScene) {
        this.context = normalizeGameContext(ctx);
        this.scene?.events?.once?.('shutdown', this.handleSceneShutdown);
    }

    /**
     * Lazy-initialize AudioContext on first user interaction.
     * Browsers block AudioContext creation until a user gesture.
     */
    private ensureAudioContext(): AudioContext | null {
        if (this.destroyed || this._muted) return null;
        if (!this.ctx) {
            try {
                const AudioCtx =
                    window.AudioContext ||
                    (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
                if (!AudioCtx) return null;
                this.ctx = new AudioCtx();
                this.masterGain = this.ctx.createGain();
                this.masterGain.gain.value = this._volume;

                // R26: master DynamicsCompressorNode to catch summing peaks and prevent center-bump
                if (typeof this.ctx.createDynamicsCompressor === 'function') {
                    this.masterCompressor = this.ctx.createDynamicsCompressor();
                    this.masterCompressor.threshold.value = -12;
                    this.masterCompressor.knee.value = 8;
                    this.masterCompressor.ratio.value = 4;
                    this.masterCompressor.attack.value = 0.003;
                    this.masterCompressor.release.value = 0.15;
                    this.masterGain.connect(this.masterCompressor);
                    this.masterCompressor.connect(this.ctx.destination);
                } else {
                    this.masterGain.connect(this.ctx.destination);
                }

                this.ambienceGain = this.ctx.createGain();
                this.ambienceGain.gain.value = 0.15;
                this.ambienceGain.connect(this.masterGain);

                this.preGenerateNoiseBuffers();
                this.loadSFXBuffers();
            } catch (e) {
                console.warn('[ProceduralSound] AudioContext not available:', e);
                return null;
            }
        }
        if (this.ctx.state === 'suspended') {
            this.ctx.resume();
        }
        return this.ctx;
    }

    private preGenerateNoiseBuffers(): void {
        // R24: built once at startup and reused; never rebuild on restart.
        if (this.noiseBufferLong) return;
        const ctx = this.ctx!;
        const sampleRate = ctx.sampleRate;

        // Short noise burst (5-50ms) — for impacts, clicks, transients
        this.noiseBufferShort = ctx.createBuffer(1, sampleRate * 0.05, sampleRate);
        this.fillNoiseBuffer(this.noiseBufferShort, true);

        // Medium noise (50-200ms) — for swishes, chops, body sounds
        this.noiseBufferMedium = ctx.createBuffer(1, sampleRate * 0.2, sampleRate);
        this.fillNoiseBuffer(this.noiseBufferMedium, false);

        // Long noise (200ms-1s) — for rumbles, demolition, ambient
        this.noiseBufferLong = ctx.createBuffer(1, sampleRate * 1.0, sampleRate);
        this.fillNoiseBuffer(this.noiseBufferLong, false);
    }

    private fillNoiseBuffer(buffer: AudioBuffer, shortBurst: boolean): void {
        const data = buffer.getChannelData(0);
        for (let i = 0; i < data.length; i++) {
            if (shortBurst) {
                const envelope = Math.exp(-i / (data.length * 0.15));
                data[i] = (Math.random() * 2 - 1) * envelope;
            } else {
                data[i] = Math.random() * 2 - 1;
            }
        }
    }

    /**
     * Trim and evict finished source nodes to prevent memory leaks and to
     * enforce the MAX_CONCURRENT cap.
     */
    private cleanupFinishedSources(): void {
        while (this.activeSources.length > this.MAX_CONCURRENT) {
            const oldest = this.activeSources.shift();
            if (oldest) {
                oldest.onended = null;
                try { oldest.stop(); } catch { /* already stopped */ }
                try { oldest.disconnect(); } catch { /* already disconnected */ }
            }
        }
    }

    /** R1: called from `onended` to disconnect a finished voice and drop its chain. */
    private releaseSource(source: AudioBufferSourceNode): void {
        const idx = this.activeSources.indexOf(source);
        if (idx >= 0) this.activeSources.splice(idx, 1);
        try { source.disconnect(); } catch { /* already disconnected */ }
    }

    /**
     * Schedule a source node: evict the oldest if at capacity, then start/stop
     * it and track it in `activeSources`. This does NOT connect the node to
     * anything — connection is the caller's responsibility (via `applyPan`).
     */
    private scheduleSource(source: AudioBufferSourceNode | OscillatorNode, duration: number): void {
        this.cleanupFinishedSources();

        if (this.activeSources.length >= this.MAX_CONCURRENT) {
            const oldest = this.activeSources.shift();
            if (oldest) {
                oldest.onended = null;
                try { oldest.stop(); } catch { /* already stopped */ }
                try { oldest.disconnect(); } catch { /* already disconnected */ }
            }
        }

        const startTime = this.ctx!.currentTime;
        source.start(startTime);
        source.stop(startTime + duration + 0.1);
        source.onended = () => this.releaseSource(source as AudioBufferSourceNode);
        this.activeSources.push(source as AudioBufferSourceNode);
    }

    private safeExpRamp(param: AudioParam, target: number, time: number): void {
        param.exponentialRampToValueAtTime(Math.max(1e-4, target), time);
    }

    /**
     * Create a filtered noise burst with configurable envelope.
     * Builds `source → filter → gain` and returns the envelope `gain` (the
     * chain tail) for the caller to route through `applyPan`.
     */
    private noiseBurst(
        filterType: BiquadFilterType,
        frequency: number,
        q: number,
        attackSec: number,
        decaySec: number,
        volume: number,
        buffer: AudioBuffer | null = null
    ): GainNode {
        const ctx = this.ctx!;
        const source = ctx.createBufferSource();
        source.buffer = buffer || this.noiseBufferMedium!;

        const filter = ctx.createBiquadFilter();
        filter.type = filterType;
        filter.frequency.value = frequency;
        filter.Q.value = q;

        const gain = ctx.createGain();
        const now = ctx.currentTime;
        gain.gain.setValueAtTime(0.001, now);
        this.safeExpRamp(gain.gain, volume, now + attackSec);
        gain.gain.exponentialRampToValueAtTime(0.001, now + attackSec + decaySec);

        source.connect(filter);
        filter.connect(gain);

        this.scheduleSource(source, attackSec + decaySec + 0.05);
        return gain;
    }

    /**
     * Create an oscillator-based tone with envelope.
     * Builds `osc → gain` and returns the envelope `gain` (the chain tail).
     */
    private tone(
        type: OscillatorType,
        frequency: number,
        attackSec: number,
        decaySec: number,
        volume: number,
        detune: number = 0
    ): GainNode {
        const ctx = this.ctx!;
        const osc = ctx.createOscillator();
        osc.type = type;
        osc.frequency.value = frequency;
        if (detune) osc.detune.value = detune;

        const gain = ctx.createGain();
        const now = ctx.currentTime;
        gain.gain.setValueAtTime(0.001, now);
        this.safeExpRamp(gain.gain, volume, now + attackSec);
        gain.gain.exponentialRampToValueAtTime(0.001, now + attackSec + decaySec);

        osc.connect(gain);

        this.scheduleSource(osc, attackSec + decaySec + 0.05);
        return gain;
    }

    /**
     * Compute zoom-aware spatial acoustic profile (gain, lowpass cutoff, stereo width)
     * from normalized screen distance [0, 1] and camera zoom level.
     * Close-up tactical views widen stereo separation and preserve crisp highs;
     * strategic zoomed-out views soften high-frequency harshness and narrow pan spread.
     */
    private computeStereoWidth(cameraZoom: number): number {
        const safeZoom = Number.isFinite(cameraZoom) && cameraZoom > 0
            ? clamp(cameraZoom, 0.4, 2.5)
            : 1.0;
        return clamp(1 + (safeZoom - 1.0) * 0.22, 0.72, 1.22);
    }

    public computeSpatialAcousticProfile(
        distanceRatio: number,
        cameraZoom: number = 1.0,
    ): { gain: number; filterFreq: number; stereoWidth: number } {
        const t = clamp(distanceRatio, 0, 1);
        const safeZoom = Number.isFinite(cameraZoom) && cameraZoom > 0
            ? clamp(cameraZoom, 0.4, 2.5)
            : 1.0;
        const zoomDelta = safeZoom - 1.0;
        const zoomGainFactor = clamp(1 + zoomDelta * 0.12, 0.85, 1.15);
        const zoomFilterFactor = clamp(1 + zoomDelta * 0.18, 0.78, 1.25);
        const stereoWidth = clamp(1 + zoomDelta * 0.22, 0.72, 1.22);
        const baseGain = 1 - t * 0.85;
        const baseFilter = 3000 - t * 2600;
        return {
            gain: clamp(baseGain * zoomGainFactor, 0.05, 1.15),
            filterFreq: Math.round(clamp(baseFilter * zoomFilterFactor, 280, 4200)),
            stereoWidth,
        };
    }

    /**
     * Get stereo pan value (-1 = full left, 1 = full right) based on world position.
     */
    private getPan(worldX: number, worldY: number): number {
        const cam = this.scene?.cameras?.main;
        if (!cam || !Number.isFinite(cam.width) || cam.width <= 0) return 0;
        const isoX = worldX - worldY;
        const screenX = isoX - cam.scrollX;
        const screenMid = cam.width * 0.5;
        const rawPan = (screenX - screenMid) / (cam.width * 0.4);
        const stereoWidth = this.computeStereoWidth(typeof cam.zoom === 'number' ? cam.zoom : 1.0);
        return clamp(rawPan * stereoWidth, -1, 1);
    }

    /**
     * Get distance-based gain and filter cutoff for spatial audio.
     */
    private getDistanceGain(worldX: number, worldY: number): { gain: number; filterFreq: number } {
        const cam = this.scene?.cameras?.main;
        if (!cam || !Number.isFinite(cam.width) || !Number.isFinite(cam.height) || (cam.width <= 0 && cam.height <= 0)) {
            return { gain: 1, filterFreq: 3000 };
        }
        const isoX = worldX - worldY;
        const isoY = (worldX + worldY) * 0.5;
        const screenX = isoX - cam.scrollX;
        const screenY = isoY - cam.scrollY;
        const centerX = cam.width * 0.5;
        const centerY = cam.height * 0.5;
        const dx = screenX - centerX;
        const dy = screenY - centerY;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const maxDist = Math.max(cam.width, cam.height) * 0.6;
        const t = maxDist > 0 ? clamp(dist / maxDist, 0, 1) : 0;
        const profile = this.computeSpatialAcousticProfile(t, typeof cam.zoom === 'number' ? cam.zoom : 1.0);
        return {
            gain: profile.gain,
            filterFreq: profile.filterFreq,
        };
    }

    /**
     * Apply stereo panning to the chain's tail node (the envelope `gain`).
     * This is the SOLE connection to `masterGain` — no separate centered path.
     */
    private applyPan(pan: number, gainNode: GainNode): void {
        const ctx = this.ctx!;
        // R26: prefer StereoPannerNode (equal-power pan law, no +6 dB center bump).
        // Fall back to the merger-based split when the browser/mock lacks it.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const pannerCtx = ctx as any;
        if (typeof pannerCtx.createStereoPanner === 'function') {
            const panner = pannerCtx.createStereoPanner() as StereoPannerNode;
            panner.pan.value = clamp(pan, -1, 1);
            gainNode.connect(panner);
            panner.connect(this.masterGain!);
            return;
        }
        const merger = ctx.createChannelMerger(2);
        const leftGain = ctx.createGain();
        const rightGain = ctx.createGain();
        leftGain.gain.value = clamp(1 - pan, 0, 1);
        rightGain.gain.value = clamp(1 + pan, 0, 1);
        gainNode.connect(leftGain);
        gainNode.connect(rightGain);
        leftGain.connect(merger, 0, 0);
        rightGain.connect(merger, 0, 1);
        merger.connect(this.masterGain!);
    }

    /**
     * Async-load AI-generated SFX buffers. Fire-and-forget; procedural
     * fallback runs until buffers arrive.
     */
    private loadSFXBuffers(): void {
        if (this.destroyed || this.sfxLoadAttempted || !this.ctx) return;
        this.sfxLoadAttempted = true;
        const targetCtx = this.ctx;
        loadAllSFXBuffers(targetCtx).then(buffers => {
            if (this.destroyed || this.ctx !== targetCtx) return;
            this.sfxBuffers = buffers;
        }).catch(e => {
            if (this.destroyed || this.ctx !== targetCtx) return;
            console.warn('[SFXAssets] Load failed, using procedural fallback:', e);
        });
    }
    private playBuffer(
        key: string,
        worldX?: number,
        worldY?: number,
        volume: number = 0.35
    ): boolean {
        const buf = this.sfxBuffers[key];
        if (!buf) return false;
        const ctx = this.ctx!;

        const source = ctx.createBufferSource();
        source.buffer = buf;

        const gain = ctx.createGain();
        const now = ctx.currentTime;

        if (worldX !== undefined && worldY !== undefined) {
            const { gain: distGain, filterFreq } = this.getDistanceGain(worldX, worldY);
            const pan = this.getPan(worldX, worldY);

            gain.gain.setValueAtTime(volume * distGain, now);

            // Apply distance-based lowpass filtering
            const filter = ctx.createBiquadFilter();
            filter.type = 'lowpass';
            filter.frequency.value = filterFreq;
            source.connect(filter);
            filter.connect(gain);

            // Spatial pan
            this.applyPan(pan, gain);
        } else {
            // No spatial (UI sounds)
            gain.gain.setValueAtTime(volume, now);
            source.connect(gain);
            this.applyPan(0, gain);
        }

        this.scheduleSource(source, buf.duration);
        return true;
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // PUBLIC SOUND EFFECTS
    // ═══════════════════════════════════════════════════════════════════════════
    //
    // peacefulMode (combat-only suppression) — INTENTIONAL product behavior:
    // In peaceful mode only COMBAT sounds (sword/bow/death/demolition) are
    // suppressed. Non-combat gameplay and UI/ambience sounds — placement,
    // construction, wood chop, UI click, command ack, age advance — remain
    // audible so the world still feels alive. Do NOT extend the guard to those
    // methods; that asymmetry is by design, not a bug.

    /**
     * Melee sword/shield clash — metallic ring + noise body.
     */
    public playSwordClash(worldX: number, worldY: number): void {
        const ctx = this.ensureAudioContext();
        if (!ctx || this.scene.peacefulMode) return;
        if (this.playBuffer('sword-clash', worldX, worldY, 0.35)) return;

        const { gain: distGain,  filterFreq } = this.getDistanceGain(worldX, worldY);
        const pan = this.getPan(worldX, worldY);
        const volume = 0.35 * distGain;

        const source1 = this.noiseBurst('bandpass', Math.min(filterFreq, 1200), 8, 0.01, 0.25, volume * 0.7);
        const source2 = this.noiseBurst('lowpass', 400, 1, 0.005, 0.3, volume * 0.5);
        const source3 = this.noiseBurst('highpass', 3000, 1, 0.002, 0.04, volume * 0.3);
        const osc = this.tone('triangle', 600, 0.01, 0.15, volume * 0.2, -100);

        this.applyPan(pan, source1);
        this.applyPan(pan, source2);
        this.applyPan(pan, source3);
        this.applyPan(pan, osc);
    }

    /**
     * Bow release — quick snap + string twang.
     */
    public playBowRelease(worldX: number, worldY: number): void {
        const ctx = this.ensureAudioContext();
        if (!ctx || this.scene.peacefulMode) return;
        if (this.playBuffer('bow-release', worldX, worldY, 0.25)) return;

        const { gain: distGain,  filterFreq } = this.getDistanceGain(worldX, worldY);
        const pan = this.getPan(worldX, worldY);
        const volume = 0.25 * distGain;

        const snap = this.noiseBurst('bandpass', Math.min(filterFreq, 2500), 3, 0.002, 0.06, volume);
        const string = this.tone('triangle', 280, 0.005, 0.18, volume * 0.6);
        const body = this.tone('sine', 140, 0.01, 0.25, volume * 0.2);

        this.applyPan(pan, snap);
        this.applyPan(pan, string);
        this.applyPan(pan, body);
    }

    /**
     * Unit death — low rumble + fading exhale.
     */
    public playDeath(worldX: number, worldY: number, unitType?: string): void {
        const ctx = this.ensureAudioContext();
        if (!ctx || this.scene.peacefulMode) return;
        if (this.playBuffer('unit-fallen', worldX, worldY, 0.30)) return;

        const { gain: distGain,  filterFreq } = this.getDistanceGain(worldX, worldY);
        const pan = this.getPan(worldX, worldY);
        const isAnimal = unitType === 'deer' || unitType === 'wolf' || unitType === 'boar' || unitType === 'rabbit';

        // Heavy units: deeper, longer death sound. Light/animal: shorter, higher.
        const heavyUnits = ['HOPLITE', 'LEGION', 'RAM'];
        const isHeavy = unitType ? heavyUnits.includes(unitType) : false;

        const volume = isHeavy ? 0.4 : isAnimal ? 0.2 : 0.3;
        const finalVol = volume * distGain;
        const rumbleFreq = isHeavy ? 250 : isAnimal ? 600 : 350;
        const rumbleDecay = isHeavy ? 1.0 : isAnimal ? 0.4 : 0.7;
        const exhaleFreq = isHeavy ? 600 : isAnimal ? 1200 : 800;
        const oscStartFreq = isHeavy ? 60 : isAnimal ? 150 : 80;
        const oscEndFreq = isHeavy ? 25 : isAnimal ? 60 : 30;
        const oscDecay = isHeavy ? 0.8 : isAnimal ? 0.35 : 0.6;

        const rumble = this.noiseBurst('lowpass', Math.min(filterFreq, rumbleFreq), 2, 0.15, rumbleDecay, finalVol);
        const exhale = this.noiseBurst('bandpass', exhaleFreq, 2, 0.1, rumbleDecay * 0.7, finalVol * 0.4);

        const ctx2 = this.ctx!;
        const osc = ctx2.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(oscStartFreq, ctx2.currentTime);
        osc.frequency.exponentialRampToValueAtTime(oscEndFreq, ctx2.currentTime + oscDecay);
        const oscGain = ctx2.createGain();
        oscGain.gain.setValueAtTime(finalVol * 0.3, ctx2.currentTime);
        oscGain.gain.exponentialRampToValueAtTime(0.001, ctx2.currentTime + oscDecay + 0.1);
        osc.connect(oscGain);
        this.scheduleSource(osc, oscDecay + 0.2);

        this.applyPan(pan, rumble);
        this.applyPan(pan, exhale);
        this.applyPan(pan, oscGain);
    }

    /**
     * Building placement — heavy stone/earth thud.
     */
    public playPlacement(worldX: number, worldY: number): void {
        const ctx = this.ensureAudioContext();
        if (!ctx) return;
        if (this.playBuffer('building-placement', worldX, worldY, 0.40)) return;

        const { gain: distGain,  filterFreq } = this.getDistanceGain(worldX, worldY);
        const pan = this.getPan(worldX, worldY);
        const volume = 0.4 * distGain;

        const thud = this.tone('sine', 60, 0.01, 0.5, volume);
        const earth = this.noiseBurst('lowpass', Math.min(filterFreq, 200), 1, 0.02, 0.4, volume * 0.6);
        const stone = this.noiseBurst('bandpass', Math.min(filterFreq, 1500), 2, 0.005, 0.1, volume * 0.3);

        this.applyPan(pan, thud);
        this.applyPan(pan, earth);
        this.applyPan(pan, stone);
    }

    /**
     * Construction hammer rhythm — rhythmic thud sequence.
     */
    public playConstruction(worldX: number, worldY: number): void {
        const ctx = this.ensureAudioContext();
        if (!ctx) return;
        if (this.playBuffer('construction', worldX, worldY, 0.25)) return;

        const { gain: distGain,  filterFreq } = this.getDistanceGain(worldX, worldY);
        const pan = this.getPan(worldX, worldY);
        const volume = 0.25 * distGain;
        const now = ctx.currentTime;

        for (let i = 0; i < 3; i++) {
            const t = now + i * 0.08;
            const thud = ctx.createOscillator();
            thud.type = 'sine';
            thud.frequency.value = 50 + i * 10;
            const g = ctx.createGain();
            g.gain.setValueAtTime(0.001, t);
            g.gain.exponentialRampToValueAtTime(volume, t + 0.01);
            g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
            thud.connect(g);
            this.scheduleSource(thud, 0.15);
            this.applyPan(pan, g);
        }

        const creak = this.noiseBurst('bandpass', Math.min(filterFreq, 800), 3, 0.02, 0.15, volume * 0.4);
        this.applyPan(pan, creak);
    }

    /**
     * Demolition / building destruction — heavier crumbling bursts.
     */
    public playDemolition(worldX: number, worldY: number): void {
        const ctx = this.ensureAudioContext();
        if (!ctx || this.scene.peacefulMode) return;
        if (this.playBuffer('demolition', worldX, worldY, 0.60)) return;

        const { gain: distGain,  filterFreq } = this.getDistanceGain(worldX, worldY);
        const pan = this.getPan(worldX, worldY);
        const volume = 0.6 * distGain;
        const now = ctx.currentTime;

        for (let i = 0; i < 3; i++) {
            const t = now + i * 0.15;
            const burst = ctx.createBufferSource();
            burst.buffer = this.noiseBufferLong!;
            const filter = ctx.createBiquadFilter();
            filter.type = 'lowpass';
            filter.frequency.value = Math.max(100, filterFreq - i * 500);
            filter.Q.value = 2;
            const g = ctx.createGain();
            g.gain.setValueAtTime(0.001, t);
            g.gain.exponentialRampToValueAtTime(volume * (1 - i * 0.2), t + 0.04);
            g.gain.exponentialRampToValueAtTime(0.001, t + 0.7 + i * 0.15);
            burst.connect(filter);
            filter.connect(g);
            this.applyPan(pan, g);
            this.scheduleSource(burst, 0.85 + i * 0.15);
        }

        const grind = this.noiseBurst('bandpass', 200, 4, 0.05, 0.6, volume * 0.35);
        this.applyPan(pan, grind);

        const thud = this.tone('sine', 35, 0.02, 0.8, volume * 0.6);
        this.applyPan(pan, thud);
    }

    /**
     * Damage-type-specific attack impact sound.
     * HACK (swords, axes): metallic clash — high-freq burst + quick decay.
     * PIERCE (arrows, javelins): sharp twang — very short click.
     * CRUSH (rams, slingers): heavy thud — low-freq impact + longer decay.
     */
    public playAttackImpact(worldX: number, worldY: number, damageType?: string): void {
        const ctx = this.ensureAudioContext();
        if (!ctx || this.scene.peacefulMode) return;
        if (this.playBuffer('attack-impact', worldX, worldY, 0.30)) return;

        const { gain: distGain,  filterFreq } = this.getDistanceGain(worldX, worldY);
        const pan = this.getPan(worldX, worldY);

        switch (damageType) {
            case DamageType.HACK: {
                // Metallic clash — sword/axe clang
                const volume = 0.35 * distGain;
                const clash = this.noiseBurst('bandpass', Math.min(filterFreq, 800), 8, 0.01, 0.2, volume * 0.7);
                const ring = this.tone('triangle', 800, 0.01, 0.12, volume * 0.25, -100);
                this.applyPan(pan, clash);
                this.applyPan(pan, ring);
                break;
            }
            case DamageType.PIERCE: {
                // Sharp twang — arrow/javelin impact
                const volume = 0.2 * distGain;
                const twang = this.noiseBurst('bandpass', Math.min(filterFreq, 1200), 5, 0.002, 0.06, volume);
                const click = this.tone('triangle', 1200, 0.005, 0.04, volume * 0.3);
                this.applyPan(pan, twang);
                this.applyPan(pan, click);
                break;
            }
            case DamageType.CRUSH: {
                // Heavy thud — slinger/ram impact
                const volume = 0.4 * distGain;
                const thud = this.tone('sine', 200, 0.01, 0.35, volume);
                const crunch = this.noiseBurst('lowpass', 400, 2, 0.01, 0.3, volume * 0.5);
                this.applyPan(pan, thud);
                this.applyPan(pan, crunch);
                break;
            }
            default:
                // Fallback: generic sword clash
                this.playSwordClash(worldX, worldY);
                break;
        }
    }

    /**
     * Siege impact — heavy thud + wood creak. Distinct from generic CRUSH.
     */
    public playSiegeImpact(worldX: number, worldY: number): void {
        const ctx = this.ensureAudioContext();
        if (!ctx || this.scene.peacefulMode) return;
        if (this.playBuffer('siege-impact', worldX, worldY, 0.50)) return;

        const { gain: distGain,  filterFreq } = this.getDistanceGain(worldX, worldY);
        const pan = this.getPan(worldX, worldY);
        const volume = 0.5 * distGain;

        // Low-frequency thud
        const thud = this.tone('sine', 120, 0.01, 0.5, volume);
        const impact = this.noiseBurst('lowpass', Math.min(filterFreq, 250), 2, 0.02, 0.4, volume * 0.6);

        // Wood creak — sawtooth with LFO modulating pitch
        const ctx2 = this.ctx!;
        const creak = ctx2.createOscillator();
        creak.type = 'sawtooth';
        creak.frequency.value = 180;
        const lfo = ctx2.createOscillator();
        lfo.type = 'sine';
        lfo.frequency.value = 6;
        const lfoGain = ctx2.createGain();
        lfoGain.gain.value = 25;
        lfo.connect(lfoGain);
        lfoGain.connect(creak.frequency);
        const creakGain = ctx2.createGain();
        creakGain.gain.setValueAtTime(0.001, ctx2.currentTime);
        creakGain.gain.exponentialRampToValueAtTime(volume * 0.35, ctx2.currentTime + 0.02);
        creakGain.gain.exponentialRampToValueAtTime(0.001, ctx2.currentTime + 0.4);
        creak.connect(creakGain);
        this.scheduleSource(creak, 0.45);
        this.scheduleSource(lfo, 0.45);

        this.applyPan(pan, thud);
        this.applyPan(pan, impact);
        this.applyPan(pan, creakGain);
    }
    /**
     * Wood chop — sharp transient + woody resonance.
     */
    public playWoodChop(worldX: number, worldY: number): void {
        const ctx = this.ensureAudioContext();
        if (!ctx) return;
        if (this.playBuffer('wood-chop', worldX, worldY, 0.30)) return;

        const { gain: distGain,  filterFreq } = this.getDistanceGain(worldX, worldY);
        const pan = this.getPan(worldX, worldY);
        const volume = 0.3 * distGain;

        const impact = this.noiseBurst('bandpass', Math.min(filterFreq, 3000), 5, 0.003, 0.05, volume);

        const ctx2 = this.ctx!;
        const osc = ctx2.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.value = 120;
        const lfo = ctx2.createOscillator();
        lfo.type = 'sine';
        lfo.frequency.value = 8;
        const lfoGain = ctx2.createGain();
        lfoGain.gain.value = 15;
        lfo.connect(lfoGain);
        lfoGain.connect(osc.frequency);
        const g = ctx2.createGain();
        g.gain.setValueAtTime(0.001, ctx2.currentTime);
        g.gain.exponentialRampToValueAtTime(volume * 0.5, ctx2.currentTime + 0.01);
        g.gain.exponentialRampToValueAtTime(0.001, ctx2.currentTime + 0.2);
        osc.connect(g);
        this.scheduleSource(osc, 0.25);
        this.scheduleSource(lfo, 0.25);
        this.applyPan(pan, g);

        const crack = this.noiseBurst('highpass', 2000, 1, 0.002, 0.08, volume * 0.3);

        this.applyPan(pan, impact);
        this.applyPan(pan, crack);
    }

    /**
     * UI click — subtle, low tick.
     */
    public playUIClick(): void {
        const ctx = this.ensureAudioContext();
        if (!ctx) return;
        if (this.playBuffer('ui-click', undefined, undefined, 0.08)) return;

        const volume = 0.08;

        const tick = this.noiseBurst('highpass', 3000, 1, 0.001, 0.02, volume);
        const click = this.tone('sine', 1200, 0.002, 0.03, volume * 0.5);

        this.applyPan(0, tick);
        this.applyPan(0, click);
    }

    /**
     * Attack alert — two short low horn blasts. Deliberately non-positional:
     * the alert is about something the player cannot see, so distance
     * attenuation would make it quietest exactly when it matters most.
     */
    public playAttackAlert(): void {
        const ctx = this.ensureAudioContext();
        if (!ctx) return;
        if (this.playBuffer('attack-alert', undefined, undefined, 0.22)) return;

        const now = ctx.currentTime;
        const blast = (start: number, freq: number) => {
            const osc = ctx.createOscillator();
            osc.type = 'sawtooth';
            osc.frequency.setValueAtTime(freq * 0.94, now + start);
            osc.frequency.exponentialRampToValueAtTime(freq, now + start + 0.08);
            const lowpass = ctx.createBiquadFilter();
            lowpass.type = 'lowpass';
            lowpass.frequency.value = 900;
            const g = ctx.createGain();
            g.gain.setValueAtTime(0.001, now);
            g.gain.setValueAtTime(0.001, now + start);
            g.gain.exponentialRampToValueAtTime(0.18, now + start + 0.05);
            g.gain.setValueAtTime(0.18, now + start + 0.22);
            g.gain.exponentialRampToValueAtTime(0.001, now + start + 0.38);
            osc.connect(lowpass);
            lowpass.connect(g);
            this.scheduleSource(osc, start + 0.42);
            this.applyPan(0, g);
        };
        blast(0, 196);
        blast(0.45, 147);
    }

    /**
     * Command acknowledgement — soft military tone.
     */
    public playCommandAck(worldX: number, worldY: number): void {
        const ctx = this.ensureAudioContext();
        if (!ctx) return;
        if (this.playBuffer('command-ack', worldX, worldY, 0.12)) return;

        const { gain: distGain } = this.getDistanceGain(worldX, worldY);
        const pan = this.getPan(worldX, worldY);
        const volume = 0.12 * distGain;

        const ctx2 = this.ctx!;
        const osc = ctx2.createOscillator();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(440, ctx2.currentTime);
        osc.frequency.exponentialRampToValueAtTime(330, ctx2.currentTime + 0.08);
        const g = ctx2.createGain();
        g.gain.setValueAtTime(0.001, ctx2.currentTime);
        g.gain.exponentialRampToValueAtTime(volume, ctx2.currentTime + 0.01);
        g.gain.exponentialRampToValueAtTime(0.001, ctx2.currentTime + 0.12);
        osc.connect(g);
        this.scheduleSource(osc, 0.15);

        this.applyPan(pan, g);
    }

    /**
     * Age advancement — dramatic low horn swell.
     */
    public playAgeAdvance(worldX: number, worldY: number): void {
        const ctx = this.ensureAudioContext();
        if (!ctx) return;
        if (this.playBuffer('age-advance', worldX, worldY, 0.45)) return;

        const { gain: distGain,  filterFreq } = this.getDistanceGain(worldX, worldY);
        const pan = this.getPan(worldX, worldY);
        const volume = 0.45 * distGain;
        const now = ctx.currentTime;

        const ctx2 = this.ctx!;
        const osc1 = ctx2.createOscillator();
        osc1.type = 'sawtooth';
        osc1.frequency.setValueAtTime(80, now);
        osc1.frequency.exponentialRampToValueAtTime(180, now + 1.5);
        const filter1 = ctx2.createBiquadFilter();
        filter1.type = 'lowpass';
        filter1.frequency.setValueAtTime(200, now);
        filter1.frequency.exponentialRampToValueAtTime(Math.min(filterFreq, 2500), now + 1.5);
        filter1.Q.value = 2;
        const g1 = ctx2.createGain();
        g1.gain.setValueAtTime(0.001, now);
        g1.gain.exponentialRampToValueAtTime(volume, now + 0.5);
        g1.gain.setValueAtTime(volume, now + 1.5);
        g1.gain.exponentialRampToValueAtTime(0.001, now + 3.0);
        osc1.connect(filter1);
        filter1.connect(g1);
        this.scheduleSource(osc1, 3.2);

        const osc2 = ctx2.createOscillator();
        osc2.type = 'sawtooth';
        osc2.frequency.setValueAtTime(400, now);
        osc2.frequency.exponentialRampToValueAtTime(900, now + 1.5);
        const g2 = ctx2.createGain();
        g2.gain.setValueAtTime(0.001, now);
        g2.gain.exponentialRampToValueAtTime(volume * 0.25, now + 0.8);
        g2.gain.setValueAtTime(volume * 0.25, now + 1.5);
        g2.gain.exponentialRampToValueAtTime(0.001, now + 2.5);
        osc2.connect(g2);
        this.scheduleSource(osc2, 2.7);

        const rumble = ctx2.createOscillator();
        rumble.type = 'sine';
        rumble.frequency.value = 40;
        const rg = ctx2.createGain();
        rg.gain.setValueAtTime(0.001, now);
        rg.gain.exponentialRampToValueAtTime(volume * 0.6, now + 0.3);
        rg.gain.exponentialRampToValueAtTime(0.001, now + 2.0);
        rumble.connect(rg);
        this.scheduleSource(rumble, 2.2);

        this.applyPan(pan, g1);
        this.applyPan(pan, g2);
        this.applyPan(pan, rg);
    }

    /**
     * Synthesized animal call with spatial audio.
     * Wolf howl suppressed in peaceful mode (predatory);
     * deer, boar, rabbit are ambient and play regardless.
     */
    public playAnimalCall(species: string, worldX: number, worldY: number): void {
        const ctx = this.ensureAudioContext();
        if (!ctx) return;

        const { gain: distGain } = this.getDistanceGain(worldX, worldY);
        const pan = this.getPan(worldX, worldY);
        const now = ctx.currentTime;

        switch (species) {
            case 'deer': {
                if (this.playBuffer('animal-deer', worldX, worldY, 0.15)) break;
                // Short noise snort + low sine body
                const volume = 0.15 * distGain;
                const snort = this.noiseBurst('bandpass', 800, 3, 0.01, 0.15, volume);
                const body = this.tone('sine', 120, 0.01, 0.05, volume * 0.6);
                this.applyPan(pan, snort);
                this.applyPan(pan, body);
                break;
            }
            case 'wolf': {
                // Predatory — skip in peaceful mode
                if (this.scene.peacefulMode) return;
                if (this.playBuffer('animal-wolf', worldX, worldY, 0.20)) break;
                const volume = 0.2 * distGain;
                // Sine sweep 300→600Hz over 0.4s
                const osc = ctx.createOscillator();
                osc.type = 'sine';
                osc.frequency.setValueAtTime(300, now);
                osc.frequency.exponentialRampToValueAtTime(600, now + 0.4);
                const gain = ctx.createGain();
                gain.gain.setValueAtTime(0.001, now);
                gain.gain.exponentialRampToValueAtTime(volume, now + 0.05);
                gain.gain.exponentialRampToValueAtTime(0.001, now + 0.65);
                osc.connect(gain);
                this.scheduleSource(osc, 0.7);
                this.applyPan(pan, gain);
                break;
            }
            case 'boar': {
                // Two quick low noise bursts spaced 0.1s apart
                const volume = 0.12 * distGain;
                const burst1 = this.noiseBurst('lowpass', 250, 2, 0.01, 0.08, volume);
                this.applyPan(pan, burst1);
                // Second burst — 0.1s offset (noiseBurst starts immediately, so manual)
                const src2 = ctx.createBufferSource();
                src2.buffer = this.noiseBufferMedium!;
                const filt2 = ctx.createBiquadFilter();
                filt2.type = 'lowpass';
                filt2.frequency.value = 250;
                filt2.Q.value = 2;
                const gain2 = ctx.createGain();
                gain2.gain.setValueAtTime(0.001, now + 0.1);
                gain2.gain.exponentialRampToValueAtTime(volume, now + 0.11);
                gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
                src2.connect(filt2);
                filt2.connect(gain2);
                this.scheduleSource(src2, 0.2);
                this.applyPan(pan, gain2);
                break;
            }
            case 'rabbit': {
                // High-pitched squeak
                const volume = 0.08 * distGain;
                const squeak = this.tone('sine', 900, 0.005, 0.06, volume);
                this.applyPan(pan, squeak);
                break;
            }
        }
    }

    /**
     * Research completed — magical ascending chime.
     */
    public playResearchComplete(worldX: number, worldY: number): void {
        const ctx = this.ensureAudioContext();
        if (!ctx) return;
        if (this.playBuffer('research-complete', worldX, worldY, 0.30)) return;

        // Procedural fallback: ascending sine sweep
        const { gain: distGain } = this.getDistanceGain(worldX, worldY);
        const pan = this.getPan(worldX, worldY);
        const volume = 0.30 * distGain;
        const now = ctx.currentTime;
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(400, now);
        osc.frequency.exponentialRampToValueAtTime(800, now + 0.5);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.001, now);
        g.gain.exponentialRampToValueAtTime(volume, now + 0.05);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.6);
        osc.connect(g);
        this.scheduleSource(osc, 0.7);
        this.applyPan(pan, g);
    }

    /**
     * Resource gathered — short positive chime.
     */
    public playResourceGather(worldX: number, worldY: number): void {
        const ctx = this.ensureAudioContext();
        if (!ctx) return;
        if (this.playBuffer('resource-gather', worldX, worldY, 0.15)) return;

        // Procedural fallback: quick tick
        const { gain: distGain } = this.getDistanceGain(worldX, worldY);
        const pan = this.getPan(worldX, worldY);
        const volume = 0.15 * distGain;
        const tick = this.tone('sine', 800, 0.002, 0.08, volume);
        this.applyPan(pan, tick);
    }

    /**
     * Diegetic smithy anvil strike for active military workshops (Barracks / Castle).
     */
    public playSmithyAnvil(worldX: number, worldY: number): void {
        const ctx = this.ensureAudioContext();
        if (!ctx) return;

        const { gain: distGain } = this.getDistanceGain(worldX, worldY);
        const pan = this.getPan(worldX, worldY);
        const volume = 0.085 * distGain;

        const ring = this.tone('sine', 1320, 0.002, 0.24, volume);
        const harmonic = this.tone('triangle', 2680, 0.002, 0.14, volume * 0.45);
        const strike = this.noiseBurst('bandpass', 1800, 3.0, 0.002, 0.04, volume * 0.4, this.noiseBufferShort);

        this.applyPan(pan, ring);
        this.applyPan(pan, harmonic);
        this.applyPan(pan, strike);
    }

    /**
     * Diegetic wooden mallet / carpenter knock for rural timber and farm workshops.
     */
    public playWorkshopMallet(worldX: number, worldY: number): void {
        const ctx = this.ensureAudioContext();
        if (!ctx) return;

        const { gain: distGain } = this.getDistanceGain(worldX, worldY);
        const pan = this.getPan(worldX, worldY);
        const volume = 0.08 * distGain;

        const woodBody = this.tone('triangle', 260, 0.003, 0.09, volume);
        const knock = this.noiseBurst('bandpass', 720, 2.2, 0.002, 0.055, volume * 0.65, this.noiseBufferShort);

        this.applyPan(pan, woodBody);
        this.applyPan(pan, knock);
    }

    /**
     * Diegetic Roman bronze civic bell for dawn/dusk transitions or raid panic alarm.
     */
    public playCivicBell(worldX: number, worldY: number, mode: CivicBellMode = 'dawn'): void {
        const ctx = this.ensureAudioContext();
        if (!ctx) return;

        const { gain: distGain } = this.getDistanceGain(worldX, worldY);
        const pan = this.getPan(worldX, worldY);
        const baseVolume = (mode === 'alarm' ? 0.14 : 0.095) * distGain;

        const fundamentalFreq = mode === 'alarm' ? 440 : (mode === 'dusk' ? 293.66 : 329.63);
        const overtoneFreq = mode === 'alarm' ? 587.33 : fundamentalFreq * 2.01;
        const decaySec = mode === 'alarm' ? 0.65 : 1.15;

        const fundamental = this.tone('sine', fundamentalFreq, 0.008, decaySec, baseVolume);
        const overtone = this.tone('triangle', overtoneFreq, 0.006, decaySec * 0.65, baseVolume * 0.42);
        const clapper = this.noiseBurst('bandpass', 1600, 2.5, 0.002, 0.035, baseVolume * 0.35, this.noiseBufferShort);

        this.applyPan(pan, fundamental);
        this.applyPan(pan, overtone);
        this.applyPan(pan, clapper);
    }

    /**
     * Expose latest throttled Living City soundscape sample for diagnostics/tests.
     */
    public getLivingCitySoundscapeState(): LivingCitySoundscapeState | null {
        return this.lastSoundscapeState;
    }

    private getOrCreateCityMurmurBuffer(ctx: AudioContext): AudioBuffer {
        if (!this.cityMurmurBuffer) {
            const murmurLen = ctx.sampleRate * 4;
            const murmurBuf = ctx.createBuffer(1, murmurLen, ctx.sampleRate);
            const murmurData = murmurBuf.getChannelData(0);
            let b0 = 0;
            let b1 = 0;
            for (let i = 0; i < murmurLen; i++) {
                const white = Math.random() * 2 - 1;
                b0 = 0.96 * b0 + white * 0.08;
                b1 = 0.85 * b1 + white * 0.15;
                murmurData[i] = (b0 + b1) * 1.4;
            }
            this.cityMurmurBuffer = murmurBuf;
        }
        return this.cityMurmurBuffer;
    }

    private getOrCreateFireCrackleBuffer(ctx: AudioContext): AudioBuffer {
        if (!this.fireCrackleBuffer) {
            const fireLen = ctx.sampleRate * 3;
            const fireBuf = ctx.createBuffer(1, fireLen, ctx.sampleRate);
            const fireData = fireBuf.getChannelData(0);
            for (let i = 0; i < fireLen; i++) {
                const base = (Math.random() * 2 - 1) * 0.12;
                const spark = Math.random() < 0.0025 ? (Math.random() * 2 - 1) * 0.95 : 0;
                fireData[i] = base + spark;
            }
            this.fireCrackleBuffer = fireBuf;
        }
        return this.fireCrackleBuffer;
    }

    private getOrCreateWindBuffer(ctx: AudioContext): AudioBuffer {
        if (!this.windBuffer) {
            const bufferSize = ctx.sampleRate * 4;
            const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
            const data = buffer.getChannelData(0);
            let lastOut = 0;
            for (let i = 0; i < bufferSize; i++) {
                const white = Math.random() * 2 - 1;
                data[i] = (lastOut + (0.02 * white)) / 1.02;
                lastOut = data[i];
                data[i] *= 3.5;
            }
            this.windBuffer = buffer;
        }
        return this.windBuffer;
    }

    private static safeDisconnect(node: AudioNode | null): void {
        if (!node) return;
        try {
            if (typeof node.disconnect === 'function') {
                node.disconnect();
            }
        } catch {
            /* already disconnected */
        }
    }

    private static rampParamIfChanged(
        param: AudioParam,
        target: number,
        prev: number,
        endTime: number,
    ): number {
        if (!Number.isNaN(prev) && Math.abs(target - prev) <= ProceduralSoundSystem.PARAM_RAMP_EPSILON) {
            return prev;
        }
        param.linearRampToValueAtTime(target, endTime);
        return target;
    }

    private startLivingCityBeds(): void {
        this.stopLivingCityBeds();
        const ctx = this.ctx;
        if (!ctx || this._muted) return;

        const destination = this.ambienceGain || this.masterGain;
        if (!destination) return;
        const startTime = ctx.currentTime;

        // 1. Warm market / settlement murmur bed (pink-filtered noise + slow LFO)
        const murmurBuf = this.getOrCreateCityMurmurBuffer(ctx);

        const murmurNode = ctx.createBufferSource();
        murmurNode.buffer = murmurBuf;
        murmurNode.loop = true;

        const murmurFilter = ctx.createBiquadFilter();
        murmurFilter.type = 'bandpass';
        murmurFilter.frequency.value = 520;
        murmurFilter.Q.value = 0.85;

        const murmurLfo = ctx.createOscillator();
        murmurLfo.type = 'sine';
        murmurLfo.frequency.value = 0.22;
        const murmurLfoGain = ctx.createGain();
        murmurLfoGain.gain.value = 140;
        murmurLfo.connect(murmurLfoGain);
        murmurLfoGain.connect(murmurFilter.frequency);

        const murmurGain = ctx.createGain();
        murmurGain.gain.value = 0;

        murmurNode.connect(murmurFilter);
        murmurFilter.connect(murmurGain);

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const pannerCtx = ctx as any;
        if (typeof pannerCtx.createStereoPanner === 'function') {
            const panner = pannerCtx.createStereoPanner() as StereoPannerNode;
            panner.pan.value = 0;
            murmurGain.connect(panner);
            panner.connect(destination);
            this.cityMurmurPanner = panner;
        } else {
            murmurGain.connect(destination);
            this.cityMurmurPanner = null;
        }

        murmurNode.start(startTime);
        murmurLfo.start(startTime);

        this.cityMurmurNode = murmurNode;
        this.cityMurmurFilter = murmurFilter;
        this.cityMurmurLfo = murmurLfo;
        this.cityMurmurLfoGain = murmurLfoGain;
        this.cityMurmurGain = murmurGain;

        // 2. Raid / battle-damage fire crackle bed (sparse crackle impulses + warm hiss)
        const fireBuf = this.getOrCreateFireCrackleBuffer(ctx);

        const fireNode = ctx.createBufferSource();
        fireNode.buffer = fireBuf;
        fireNode.loop = true;

        const fireFilter = ctx.createBiquadFilter();
        fireFilter.type = 'bandpass';
        fireFilter.frequency.value = 2200;
        fireFilter.Q.value = 1.3;

        const fireGain = ctx.createGain();
        fireGain.gain.value = 0;

        fireNode.connect(fireFilter);
        fireFilter.connect(fireGain);

        if (typeof pannerCtx.createStereoPanner === 'function') {
            const panner = pannerCtx.createStereoPanner() as StereoPannerNode;
            panner.pan.value = 0;
            fireGain.connect(panner);
            panner.connect(destination);
            this.fireCracklePanner = panner;
        } else {
            fireGain.connect(destination);
            this.fireCracklePanner = null;
        }

        fireNode.start(startTime);

        this.fireCrackleNode = fireNode;
        this.fireCrackleFilter = fireFilter;
        this.fireCrackleGain = fireGain;
        this.lastMurmurGain = Number.NaN;
        this.lastMurmurPan = Number.NaN;
        this.lastFireGain = Number.NaN;
        this.lastFirePan = Number.NaN;
    }

    private stopLivingCityBeds(): void {
        try { this.cityMurmurNode?.stop(); } catch { /* already stopped */ }
        try { this.cityMurmurLfo?.stop(); } catch { /* already stopped */ }
        try { this.fireCrackleNode?.stop(); } catch { /* already stopped */ }
        ProceduralSoundSystem.safeDisconnect(this.cityMurmurNode);
        ProceduralSoundSystem.safeDisconnect(this.cityMurmurFilter);
        ProceduralSoundSystem.safeDisconnect(this.cityMurmurLfo);
        ProceduralSoundSystem.safeDisconnect(this.cityMurmurLfoGain);
        ProceduralSoundSystem.safeDisconnect(this.cityMurmurGain);
        ProceduralSoundSystem.safeDisconnect(this.cityMurmurPanner);
        ProceduralSoundSystem.safeDisconnect(this.fireCrackleNode);
        ProceduralSoundSystem.safeDisconnect(this.fireCrackleFilter);
        ProceduralSoundSystem.safeDisconnect(this.fireCrackleGain);
        ProceduralSoundSystem.safeDisconnect(this.fireCracklePanner);
        this.cityMurmurNode = null;
        this.cityMurmurFilter = null;
        this.cityMurmurLfo = null;
        this.cityMurmurLfoGain = null;
        this.cityMurmurGain = null;
        this.cityMurmurPanner = null;
        this.fireCrackleNode = null;
        this.fireCrackleFilter = null;
        this.fireCrackleGain = null;
        this.fireCracklePanner = null;
        this.lastMurmurGain = Number.NaN;
        this.lastMurmurPan = Number.NaN;
        this.lastFireGain = Number.NaN;
        this.lastFirePan = Number.NaN;
    }

    private updateLivingCityAmbience(deltaMs: number): void {
        if (this._muted) return;
        const safeDelta = Number.isFinite(deltaMs) && deltaMs > 0 ? Math.min(deltaMs, 250) : 16;
        this.ambienceSampleElapsedMs += safeDelta;
        this.ambienceClockMs += safeDelta;
        if (this.ambienceSampleElapsedMs < this.LIVING_CITY_SAMPLE_INTERVAL_MS) return;
        const stepMs = this.ambienceSampleElapsedMs;
        this.ambienceSampleElapsedMs = 0;

        const cam = this.scene?.cameras?.main;
        const buildingsGroup = this.context.entities?.getBuildings?.();
        if (!cam || !buildingsGroup?.getChildren) return;

        const snapshot = this.context.state?.getSnapshot?.();
        const isPaused = Boolean(snapshot?.isPaused) || snapshot?.gameSpeed === 0;
        const now = this.ctx?.currentTime ?? 0;

        if (isPaused) {
            if (this.cityMurmurGain) {
                this.lastMurmurGain = ProceduralSoundSystem.rampParamIfChanged(
                    this.cityMurmurGain.gain,
                    0,
                    this.lastMurmurGain,
                    now + 0.2,
                );
            }
            if (this.fireCrackleGain) {
                this.lastFireGain = ProceduralSoundSystem.rampParamIfChanged(
                    this.fireCrackleGain.gain,
                    0,
                    this.lastFireGain,
                    now + 0.2,
                );
            }
            return;
        }

        const children = buildingsGroup.getChildren();
        const scratch = this.buildingSampleScratch;
        const pool = this.buildingSamplePool;
        let sampleCount = 0;

        for (let i = 0; i < children.length; i++) {
            const b = children[i] as Phaser.GameObjects.GameObject & { x?: number; y?: number; active?: boolean };
            if (!b || b.active === false) continue;
            const def = b.getData?.('def') as BuildingDef | undefined;
            if (!def || !def.type) continue;
            const worldX = typeof b.x === 'number' ? b.x : 0;
            const worldY = typeof b.y === 'number' ? b.y : 0;
            const isoX = worldX - worldY;
            const isoY = (worldX + worldY) * 0.5;
            const maxHp = (b.getData?.('maxHp') as number | undefined) ?? def.maxHp ?? 100;
            const hp = (b.getData?.('hp') as number | undefined) ?? maxHp;
            let sample = pool[sampleCount];
            if (!sample) {
                sample = {
                    type: def.type as BuildingType,
                    worldX,
                    worldY,
                    isoX,
                    isoY,
                    hp,
                    maxHp,
                    underConstruction: false,
                    repairing: false,
                };
                pool[sampleCount] = sample;
            } else {
                sample.type = def.type as BuildingType;
                sample.worldX = worldX;
                sample.worldY = worldY;
                sample.isoX = isoX;
                sample.isoY = isoY;
                sample.hp = hp;
                sample.maxHp = maxHp;
            }
            sample.underConstruction = b.getData?.('constructionComplete') === false;
            sample.repairing = b.getData?.('repairing') === true;
            scratch[sampleCount] = sample;
            sampleCount++;
        }
        scratch.length = sampleCount;

        const ambientPop = this.context.systems?.getAmbientSystem?.();
        const panicStats = ambientPop?.getPanicStats?.(0);
        const ambientCitizenCount = panicStats?.activeCount ?? ambientPop?.getCitizenCount?.() ?? 0;
        const panicRatio = panicStats && panicStats.activeCount > 0
            ? panicStats.panickingCount / panicStats.activeCount
            : 0;

        const dayNightState = this.context.systems?.getDayNightSystem?.()?.getState?.();
        const hour = typeof dayNightState?.hour === 'number' ? dayNightState.hour : 12;
        const season = (snapshot as { currentSeason?: Season } | undefined)?.currentSeason
            ?? (this.scene as { currentSeason?: Season } | undefined)?.currentSeason;
        const happiness = typeof snapshot?.happiness === 'number'
            ? snapshot.happiness
            : typeof (this.scene as { happiness?: number } | undefined)?.happiness === 'number'
                ? (this.scene as { happiness?: number }).happiness
                : undefined;

        const villagerSystem = this.context.systems?.getVillagerSystem?.()
            ?? (this.scene as { villagerSystem?: { isTownBellActive?: (owner?: number) => boolean } } | undefined)?.villagerSystem;
        const townBellActive = villagerSystem?.isTownBellActive?.(0) === true;

        const state = computeLivingCitySoundscape({
            cameraIsoX: cam.scrollX + cam.width / 2,
            cameraIsoY: cam.scrollY + cam.height / 2,
            cameraWidth: cam.width,
            cameraHeight: cam.height,
            cameraZoom: typeof cam.zoom === 'number' ? cam.zoom : 1.0,
            buildings: scratch,
            ambientCitizenCount,
            panicRatio,
            hour,
            season,
            happiness,
            townBellActive,
        });
        this.lastSoundscapeState = state;

        // Smoothly ramp continuous ambient beds (skip redundant ramps when targets are unchanged)
        if (this.cityMurmurGain && this.ctx) {
            this.lastMurmurGain = ProceduralSoundSystem.rampParamIfChanged(
                this.cityMurmurGain.gain,
                state.marketMurmurGain * 0.24,
                this.lastMurmurGain,
                now + 0.32,
            );
            if (this.cityMurmurPanner) {
                this.lastMurmurPan = ProceduralSoundSystem.rampParamIfChanged(
                    this.cityMurmurPanner.pan,
                    state.marketPan,
                    this.lastMurmurPan,
                    now + 0.32,
                );
            }
        }
        if (this.fireCrackleGain && this.ctx) {
            this.lastFireGain = ProceduralSoundSystem.rampParamIfChanged(
                this.fireCrackleGain.gain,
                state.fireCrackleGain * 0.22,
                this.lastFireGain,
                now + 0.32,
            );
            if (this.fireCracklePanner) {
                this.lastFirePan = ProceduralSoundSystem.rampParamIfChanged(
                    this.fireCracklePanner.pan,
                    state.firePan,
                    this.lastFirePan,
                    now + 0.32,
                );
            }
        }

        // Civic dawn/dusk/alarm bell transitions
        const bellMode = detectCivicBellTransition({
            prevHour: this.lastDayNightHour,
            currentHour: hour,
            panicRatio,
            hasCivicAnchor: state.civicAnchor !== null,
            lastAlarmAtMs: this.lastAlarmBellAtMs,
            nowMs: this.ambienceClockMs,
            townBellActive,
        });
        this.lastDayNightHour = hour;
        if (bellMode && state.civicAnchor) {
            if (bellMode === 'alarm') {
                this.lastAlarmBellAtMs = this.ambienceClockMs;
            }
            this.playCivicBell(state.civicAnchor.worldX, state.civicAnchor.worldY, bellMode);
        }

        // Periodic diegetic workshop / smithy cadence when zoomed into an active district
        if (state.workshopSource && state.workshopActivityGain > 0.12) {
            this.workshopCadenceElapsedMs += stepMs;
            const baseCadenceMs = 3800 + (this.workshopCadenceStep % 3) * 800;
            const targetCadenceMs = Math.round(baseCadenceMs / (state.workshopCadenceMultiplier || 1));
            if (this.workshopCadenceElapsedMs >= targetCadenceMs) {
                this.workshopCadenceElapsedMs = 0;
                this.workshopCadenceStep++;
                if (state.workshopSource.kind === 'smithy') {
                    this.playSmithyAnvil(state.workshopSource.worldX, state.workshopSource.worldY);
                } else {
                    this.playWorkshopMallet(state.workshopSource.worldX, state.workshopSource.worldY);
                }
            }
        } else {
            this.workshopCadenceElapsedMs = 0;
        }
    }

    /**
     * Start continuous ambient wind loop.
     */
    public startAmbientWind(): void {
        // Stop any existing wind loop first so restart / setMuted(false)
        // cannot stack windNode + windLfo loops (P2b).
        this.stopAmbientWind();

        const ctx = this.ensureAudioContext();
        if (!ctx) return;

        const buffer = this.getOrCreateWindBuffer(ctx);

        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.loop = true;

        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 500;
        filter.Q.value = 1;

        const lfo = ctx.createOscillator();
        lfo.type = 'sine';
        lfo.frequency.value = 0.15;
        const lfoGain = ctx.createGain();
        lfoGain.gain.value = 200;
        lfo.connect(lfoGain);
        lfoGain.connect(filter.frequency);

        const gain = ctx.createGain();
        gain.gain.value = 0.06;

        source.connect(filter);
        filter.connect(gain);
        gain.connect(this.ambienceGain || this.masterGain!);

        const startTime = ctx.currentTime;
        source.start(startTime);
        lfo.start(startTime);

        this.windNode = source;
        this.windFilter = filter;
        this.windLfo = lfo;
        this.windLfoGain = lfoGain;
        this.windGain = gain;

        this.startLivingCityBeds();
    }
    /**
     * Adjust wind character based on season.
     */
    public setSeasonalWind(season: string): void {
        if (!this.windFilter) return;
        const ctx = this.ctx;
        if (!ctx) return;
        const now = ctx.currentTime;
        switch (season) {
            case 'Spring':
                this.windFilter.frequency.linearRampToValueAtTime(400, now + 0.5);
                break;
            case 'Summer':
                this.windFilter.frequency.linearRampToValueAtTime(300, now + 0.5);
                break;
            case 'Autumn':
                this.windFilter.frequency.linearRampToValueAtTime(700, now + 0.5);
                break;
            case 'Winter':
                this.windFilter.frequency.linearRampToValueAtTime(900, now + 0.5);
                break;
        }
    }

    /**
     * Stop ambient wind.
     */
    public stopAmbientWind(): void {
        try { this.windNode?.stop(); } catch { /* already stopped */ }
        try { this.windLfo?.stop(); } catch { /* already stopped */ }
        ProceduralSoundSystem.safeDisconnect(this.windNode);
        ProceduralSoundSystem.safeDisconnect(this.windFilter);
        ProceduralSoundSystem.safeDisconnect(this.windLfo);
        ProceduralSoundSystem.safeDisconnect(this.windLfoGain);
        ProceduralSoundSystem.safeDisconnect(this.windGain);
        this.windNode = null;
        this.windFilter = null;
        this.windLfo = null;
        this.windLfoGain = null;
        this.windGain = null;
        this.stopLivingCityBeds();
    }

    /**
     * Set master volume (0.0 to 1.0).
     */
    public setVolume(volume: number): void {
        this._volume = clamp(volume, 0, 1);
        if (this.masterGain) {
            this.masterGain.gain.value = this._volume;
        }
    }

    /**
     * Mute/unmute all sounds.
     */
    public setMuted(muted: boolean): void {
        this._muted = muted;
        if (this.destroyed) return;
        if (muted) {
            if (this.masterGain) this.masterGain.gain.value = 0;
            this.stopAmbientWind();
        } else {
            if (this.masterGain) this.masterGain.gain.value = this._volume;
            this.startAmbientWind();
        }
    }

    /**
     * Call once per frame to clean up completed audio nodes.
     */
    public update(deltaMs?: number): void {
        if (this.destroyed || !this.ctx || this.ctx.state === 'closed') return;
        this.cleanupFinishedSources();
        const sceneDelta = (this.scene as unknown as { game?: { loop?: { delta?: number } } })?.game?.loop?.delta;
        const resolvedDelta = typeof deltaMs === 'number' && Number.isFinite(deltaMs)
            ? deltaMs
            : (typeof sceneDelta === 'number' && Number.isFinite(sceneDelta) && sceneDelta > 0
                ? Math.min(sceneDelta, 100)
                : 16);
        this.updateLivingCityAmbience(resolvedDelta);
    }

    /**
     * Fully destroy the audio context and all nodes.
     */
    public destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.scene?.events?.off?.('shutdown', this.handleSceneShutdown);
        this.stopAmbientWind();
        for (let i = 0; i < this.activeSources.length; i++) {
            const src = this.activeSources[i];
            src.onended = null;
            try { src.stop(); } catch { /* already stopped */ }
            try { src.disconnect(); } catch { /* already disconnected */ }
        }
        this.activeSources.length = 0;
        try { this.ambienceGain?.disconnect(); } catch { /* already disconnected */ }
        try { this.masterGain?.disconnect(); } catch { /* already disconnected */ }
        try { this.masterCompressor?.disconnect(); } catch { /* already disconnected */ }
        if (this.ctx && this.ctx.state !== 'closed') {
            try { this.ctx.close(); } catch { /* already closed */ }
        }
        this.ctx = null;
        this.masterGain = null;
        this.masterCompressor = null;
        this.ambienceGain = null;
        this.noiseBufferShort = null;
        this.noiseBufferMedium = null;
        this.noiseBufferLong = null;
        this.windBuffer = null;
        this.cityMurmurBuffer = null;
        this.fireCrackleBuffer = null;
        this.buildingSampleScratch.length = 0;
        this.buildingSamplePool.length = 0;
        this.sfxBuffers = {};
        this.sfxLoadAttempted = false;
        this.lastSoundscapeState = null;
        this.lastDayNightHour = null;
    }
}
