import { GameResult } from '../../types';
import { currentAudioSettings, subscribeAudioSettings, uiMasterGain } from '../systems/audioSettings';

/**
 * UI Audio — Standalone lazy Web Audio helper for menu click sounds.
 * Initializes AudioContext synchronously on first call (must be from a user gesture).
 * Reuses the same subtle 'ui-click' procedural tone as ProceduralSoundSystem.
 *
 * Clicks fire outside the Phaser scene (main menu, HUD), so this context keeps
 * its own master gain and follows the device audio setting from audioSettings.
 */

let audioContext: AudioContext | null = null;
let masterGain: GainNode | null = null;
let initialized = false;
let unsubscribeAudioSettings: (() => void) | null = null;

function ensureAudioContext(): AudioContext | null {
    if (!initialized) {
        try {
            const AudioCtx =
                window.AudioContext ||
                (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
            if (!AudioCtx) return null;
            const created = new AudioCtx();
            const gain = created.createGain();
            gain.gain.value = uiMasterGain(currentAudioSettings());
            gain.connect(created.destination);
            audioContext = created;
            masterGain = gain;
            initialized = true;
            if (!unsubscribeAudioSettings) {
                unsubscribeAudioSettings = subscribeAudioSettings((settings) => {
                    if (masterGain) masterGain.gain.value = uiMasterGain(settings);
                });
            }
        } catch (e) {
            console.warn('[uiAudio] AudioContext not available:', e);
            return null;
        }
    }
    // The browser suspends the context after the tab is hidden or an audio
    // interruption ends. Resume on every call, not only on first creation, so
    // HUD and menu sounds recover like ProceduralSoundSystem does.
    if (audioContext && audioContext.state === 'suspended') {
        audioContext.resume();
    }
    return audioContext;
}

function noiseBurst(
    filterType: BiquadFilterType,
    frequency: number,
    q: number,
    attackSec: number,
    decaySec: number,
    volume: number,
    ctx: AudioContext
): GainNode {
    const source = ctx.createBufferSource();
    const sampleRate = ctx.sampleRate;
    const length = sampleRate * 0.05;
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
        const envelope = Math.exp(-i / (data.length * 0.15));
        data[i] = (Math.random() * 2 - 1) * envelope;
    }
    source.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.value = frequency;
    filter.Q.value = q;

    const gain = ctx.createGain();
    const now = ctx.currentTime;
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(volume, now + attackSec);
    gain.gain.exponentialRampToValueAtTime(0.001, now + attackSec + decaySec);

    source.connect(filter);
    filter.connect(gain);
    source.start(now);
    source.stop(now + attackSec + decaySec + 0.05);
    return gain;
}

function tone(
    type: OscillatorType,
    frequency: number,
    attackSec: number,
    decaySec: number,
    volume: number,
    ctx: AudioContext,
    startOffsetSec: number = 0
): GainNode {
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = frequency;

    const gain = ctx.createGain();
    const now = ctx.currentTime + startOffsetSec;
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(volume, now + attackSec);
    gain.gain.exponentialRampToValueAtTime(0.001, now + attackSec + decaySec);

    osc.connect(gain);
    osc.start(now);
    osc.stop(now + attackSec + decaySec + 0.05);
    return gain;
}

/**
 * Apply stereo panning and connect the chain tail to masterGain.
 * This is the SOLE connection to masterGain — no direct source→masterGain.
 */
function applyPan(pan: number, gainNode: GainNode): void {
    const ctx = audioContext!;
    const merger = ctx.createChannelMerger(2);
    const leftGain = ctx.createGain();
    const rightGain = ctx.createGain();
    leftGain.gain.value = Math.max(0, Math.min(1, 1 - pan));
    rightGain.gain.value = Math.max(0, Math.min(1, 1 + pan));
    gainNode.connect(leftGain);
    gainNode.connect(rightGain);
    leftGain.connect(merger, 0, 0);
    rightGain.connect(merger, 0, 1);
    merger.connect(masterGain!);
}

/**
 * Play a subtle UI click sound.
 * Safe to call multiple times; AudioContext created lazily on first call.
 */
export function uiClick(): void {
    const ctx = ensureAudioContext();
    if (!ctx || !masterGain) return;
    // A muted master leaves nothing to play: skip building the nodes.
    if (masterGain.gain.value === 0) return;

    const volume = 0.08;

    // Highpass noise burst (same as ProceduralSoundSystem.playUIClick)
    const tickGain = noiseBurst('highpass', 3000, 1, 0.001, 0.02, volume, ctx);
    // Sine tick
    const clickGain = tone('sine', 1200, 0.002, 0.03, volume * 0.5, ctx);

    // Center pan (0) for UI sounds
    applyPan(0, tickGain);
    applyPan(0, clickGain);
}

/**
 * Tactical order acknowledgement cue for unit selection and commands.
 */
export function uiCommandAck(): void {
    const ctx = ensureAudioContext();
    if (!ctx || !masterGain) return;

    const volume = 0.10;
    const ackGain = tone('triangle', 587.33, 0.002, 0.06, volume, ctx);
    applyPan(0, ackGain);
}

/**
 * Tactile error cue for invalid placement or resource shortfalls.
 */
export function uiError(): void {
    const ctx = ensureAudioContext();
    if (!ctx || !masterGain) return;

    const volume = 0.12;
    const errorGain = tone('sine', 130, 0.005, 0.09, volume, ctx);
    applyPan(0, errorGain);
}

/**
 * Match-end cue: a rising four-note fanfare for victory or a falling three-note
 * dirge for defeat. The result overlay plays it once when the match report
 * arrives, and it follows the same master mute/volume channel as HUD clicks.
 */
export function uiMatchOutcome(result: GameResult): void {
    if (result !== GameResult.WON && result !== GameResult.LOST) return;
    const ctx = ensureAudioContext();
    if (!ctx || !masterGain) return;
    if (masterGain.gain.value === 0) return;

    if (result === GameResult.WON) {
        const fanfare: ReadonlyArray<readonly [number, number, number, number]> = [
            [523.25, 0, 0.09, 0.11],
            [659.25, 0.12, 0.09, 0.11],
            [783.99, 0.24, 0.1, 0.11],
            [1046.5, 0.38, 0.36, 0.14],
        ];
        for (const [frequency, delaySec, decaySec, volume] of fanfare) {
            applyPan(0, tone('triangle', frequency, 0.008, decaySec, volume, ctx, delaySec));
        }
        return;
    }

    const dirge: ReadonlyArray<readonly [number, number, number, number]> = [
        [392, 0, 0.16, 0.12],
        [311.13, 0.18, 0.18, 0.12],
        [261.63, 0.38, 0.42, 0.13],
    ];
    for (const [frequency, delaySec, decaySec, volume] of dirge) {
        applyPan(0, tone('sine', frequency, 0.01, decaySec, volume, ctx, delaySec));
    }
}
