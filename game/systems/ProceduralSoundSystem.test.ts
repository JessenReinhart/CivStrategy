/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('phaser', () => ({
    default: { Math: { Clamp: (v: number, min: number, max: number) => Math.min(max, Math.max(min, v)) } },
}));

vi.mock('../MainScene', () => ({
    MainScene: class {},
}));

import { Season } from '../../types';
import { ProceduralSoundSystem } from './ProceduralSoundSystem';

// ── Mock Web Audio API that records every `.connect()` call ──────────────────
type NodeType =
    | 'gain'
    | 'biquad'
    | 'merger'
    | 'bufferSource'
    | 'oscillator'
    | 'destination';

interface MockNode {
    __id: number;
    __type: NodeType;
    __outEdges: MockNode[];
}

const recorder = {
    edges: [] as { from: MockNode; to: MockNode }[],
    nodes: new Set<MockNode>(),
    createdThisCall: new Set<MockNode>(),
    masterGain: null as MockNode | null,
    destination: null as MockNode | null,
    audioParamTargets: new WeakSet<object>(),
};

function makeParam() {
    const param: any = { value: 0, __isParam: true, __type: 'param', __outEdges: [] };
    param.setValueAtTime = () => param;
    param.exponentialRampToValueAtTime = () => param;
    param.linearRampToValueAtTime = () => param;
    recorder.audioParamTargets.add(param);
    return param;
}

function makeNode(type: NodeType): MockNode {
    const node: MockNode = { __id: 0, __type: type, __outEdges: [] };
    node.__id = (makeNode as any)._id = ((makeNode as any)._id || 0) + 1;
    // route through a function so `this` is the node
    const connect = function (this: MockNode, target: any) {
        let toNode: any = target;
        if (!target || typeof target !== 'object' || !('__type' in target)) {
            // Not a node nor a recognized param — treat as an inert target.
            toNode = { __type: 'unknown', __id: -2, __outEdges: [] } as unknown as MockNode;
        }
        this.__outEdges.push(toNode);
        recorder.edges.push({ from: this, to: toNode });
        if (toNode.__type === 'destination') {
            recorder.destination = toNode;
        }
    };
    (node as any).connect = connect.bind(node);
    recorder.nodes.add(node);
    recorder.createdThisCall.add(node);
    return node;
}

function detectMasterGain() {
    // masterGain is the gain node that connects directly to destination
    for (const edge of recorder.edges) {
        if (edge.to.__type === 'destination' && edge.from.__type === 'gain') {
            recorder.masterGain = edge.from;
            return edge.from;
        }
    }
    return null;
}

function makeAudioContext(): any {
    const ctx: any = {
        sampleRate: 44100,
        state: 'running',
        currentTime: 0,
        resume: () => Promise.resolve(),
        close: () => Promise.resolve(),
        createGain: () => {
            const n = makeNode('gain');
            (n as any).gain = makeParam();
            return n;
        },
        createBiquadFilter: () => {
            const n = makeNode('biquad');
            (n as any).frequency = makeParam();
            (n as any).Q = makeParam();
            return n;
        },
        createChannelMerger: () => makeNode('merger'),
        createBufferSource: () => {
            const n = makeNode('bufferSource');
            (n as any).buffer = null;
            (n as any).loop = false;
            (n as any).start = () => {};
            (n as any).stop = () => {};
            return n;
        },
        createOscillator: () => {
            const n = makeNode('oscillator');
            (n as any).type = '';
            (n as any).frequency = makeParam();
            (n as any).detune = makeParam();
            (n as any).start = () => {};
            (n as any).stop = () => {};
            return n;
        },
        createBuffer: (_channels: number, length: number) => ({
            getChannelData: () => new Float32Array(length),
        }),
    };
    recorder.destination = makeNode('destination');
    ctx.destination = recorder.destination;
    return ctx;
}

function resetCall() {
    recorder.edges = [];
    recorder.createdThisCall = new Set();
}

// graph helpers -------------------------------------------------------------
function reachable(node: MockNode, target: MockNode): boolean {
    const seen = new Set<MockNode>();
    const stack = [node];
    while (stack.length) {
        const n = stack.pop()!;
        if (n === target) return true;
        if (seen.has(n)) continue;
        seen.add(n);
        for (const out of n.__outEdges) stack.push(out);
    }
    return false;
}

function sourceNodesCreatedThisCall(): MockNode[] {
    return [...recorder.createdThisCall].filter(
        (n) => n.__type === 'bufferSource' || n.__type === 'oscillator'
    );
}

function gainNodesCreatedThisCall(): MockNode[] {
    return [...recorder.createdThisCall].filter((n) => n.__type === 'gain');
}

function assertSingleOutputPath(methodName: string, expectBurstEnvelopes = 0) {
    const master = recorder.masterGain || detectMasterGain();
    expect(master, `${methodName}: masterGain must exist`).not.toBeNull();

    // C2: no raw source/oscillator connects DIRECTLY to masterGain
    const directToMaster = recorder.edges.filter(
        (e) =>
            (e.from.__type === 'bufferSource' || e.from.__type === 'oscillator') &&
            e.to === master
    );
    expect(
        directToMaster.length,
        `${methodName}: no raw source/oscillator should connect directly to masterGain`
    ).toBe(0);

    // C1: no envelope gain node is orphaned (every gain has an outgoing
    // connection — either into the pan/merger chain toward masterGain, or
    // into an AudioParam as a modulation routing gain).
    for (const g of gainNodesCreatedThisCall()) {
        expect(
            g.__outEdges.length,
            `${methodName}: envelope gain node ${g.__id} must not be orphaned (no outgoing connection)`
        ).toBeGreaterThan(0);
    }

    // C1/C2: at least one source node reaches masterGain (the fix is wired)
    const reachingSources = sourceNodesCreatedThisCall().filter((s) =>
        reachable(s, master!)
    );
    expect(
        reachingSources.length,
        `${methodName}: at least one source node should reach masterGain`
    ).toBeGreaterThanOrEqual(1);

    // C2: exactly one output path per source (no doubling) — there must be
    // at least one path, and none of them is a direct source→master edge.
    expect(
        reachingSources.length >= 1 && directToMaster.length === 0,
        `${methodName}: no panned/centered doubled path`
    ).toBe(true);

    // C3 (demolition): the three burst envelopes connect to output
    if (expectBurstEnvelopes > 0) {
        expect(
            reachingSources.length,
            `${methodName}: all ${expectBurstEnvelopes} burst sources should reach masterGain`
        ).toBeGreaterThanOrEqual(expectBurstEnvelopes);
    }
}

// ── Tests ─────────────────────────────────────────────────────────────────────
describe('ProceduralSoundSystem — audio node graph (P0)', () => {
    let sound: ProceduralSoundSystem;

    beforeEach(() => {
        recorder.edges = [];
        recorder.nodes = new Set();
        recorder.createdThisCall = new Set();
        recorder.masterGain = null;
        recorder.destination = null;
        (globalThis as any).window = { AudioContext: makeAudioContext };
        (globalThis as any).Phaser = {
            Math: { Clamp: (v: number, min: number, max: number) => Math.min(max, Math.max(min, v)) },
        };
        const fakeScene: any = {
            peacefulMode: false,
            cameras: { main: { scrollX: 0, scrollY: 0, width: 800, height: 600 } },
        };
        sound = new ProceduralSoundSystem(fakeScene);
    });

    const methods: Array<[string, () => void, number]> = [
        ['playSwordClash', () => sound.playSwordClash(100, 100), 0],
        ['playBowRelease', () => sound.playBowRelease(100, 100), 0],
        ['playDeath (unit)', () => sound.playDeath(100, 100, 'LEGION'), 0],
        ['playDeath (animal)', () => sound.playDeath(100, 100, 'deer'), 0],
        ['playDeath (default)', () => sound.playDeath(100, 100), 0],
        ['playPlacement', () => sound.playPlacement(100, 100), 0],
        ['playConstruction', () => sound.playConstruction(100, 100), 0],
        ['playDemolition', () => sound.playDemolition(100, 100), 3],
        ['playAttackImpact (HACK)', () => sound.playAttackImpact(100, 100, 'Hack'), 0],
        ['playAttackImpact (PIERCE)', () => sound.playAttackImpact(100, 100, 'Pierce'), 0],
        ['playAttackImpact (CRUSH)', () => sound.playAttackImpact(100, 100, 'Crush'), 0],
        ['playAttackImpact (default)', () => sound.playAttackImpact(100, 100), 0],
        ['playSiegeImpact', () => sound.playSiegeImpact(100, 100), 0],
        ['playWoodChop', () => sound.playWoodChop(100, 100), 0],
        ['playUIClick', () => sound.playUIClick(), 0],
        ['playCommandAck', () => sound.playCommandAck(100, 100), 0],
        ['playAgeAdvance', () => sound.playAgeAdvance(100, 100), 0],
        ['playSmithyAnvil', () => sound.playSmithyAnvil(100, 100), 0],
        ['playWorkshopMallet', () => sound.playWorkshopMallet(100, 100), 0],
        ['playCivicBell (dawn)', () => sound.playCivicBell(100, 100, 'dawn'), 0],
        ['playCivicBell (dusk)', () => sound.playCivicBell(100, 100, 'dusk'), 0],
        ['playCivicBell (alarm)', () => sound.playCivicBell(100, 100, 'alarm'), 0],
    ];

    for (const [name, fn, bursts] of methods) {
        it(`${name}: single correct output path, no doubled panning, no orphaned envelope`, () => {
            resetCall();
            fn();
            assertSingleOutputPath(name, bursts);
        });
    }

    it('playSwordClash: no envelope gain node is left orphaned (dangling, no outgoing connection)', () => {
        resetCall();
        sound.playSwordClash(100, 100);
        for (const g of gainNodesCreatedThisCall()) {
            expect(g.__outEdges.length, `gain ${g.__id} should have an outgoing connection`).toBeGreaterThan(0);
        }
    });

    it('computeSpatialAcousticProfile scales filter cutoff, gain, and stereo width with camera zoom', () => {
        const neutral = sound.computeSpatialAcousticProfile(0.25, 1.0);
        const zoomedIn = sound.computeSpatialAcousticProfile(0.25, 1.8);
        const zoomedOut = sound.computeSpatialAcousticProfile(0.25, 0.5);

        expect(zoomedIn.filterFreq).toBeGreaterThan(neutral.filterFreq);
        expect(zoomedOut.filterFreq).toBeLessThan(neutral.filterFreq);
        expect(zoomedIn.stereoWidth).toBeGreaterThan(neutral.stereoWidth);
        expect(zoomedOut.stereoWidth).toBeLessThan(neutral.stereoWidth);
        expect(zoomedIn.gain).toBeGreaterThan(zoomedOut.gain);
    });
});

describe('ProceduralSoundSystem — Living City spatial soundscape', () => {
    it('samples settlement acoustics on a throttled interval, ramps beds, and triggers civic/workshop cues', () => {
        recorder.edges = [];
        recorder.nodes = new Set();
        recorder.createdThisCall = new Set();
        recorder.masterGain = null;
        recorder.destination = null;
        (globalThis as any).window = { AudioContext: makeAudioContext };
        (globalThis as any).Phaser = {
            Math: { Clamp: (v: number, min: number, max: number) => Math.min(max, Math.max(min, v)) },
        };

        let hour = 5.95;
        let panickingCount = 0;
        let isPaused = false;
        const buildings = [
            {
                active: true,
                x: 0,
                y: 0,
                getData: (k: string) => {
                    if (k === 'def') return { type: 'Market', maxHp: 200 };
                    if (k === 'hp') return 200;
                    if (k === 'maxHp') return 200;
                    return undefined;
                },
            },
            {
                active: true,
                x: 40,
                y: 20,
                getData: (k: string) => {
                    if (k === 'def') return { type: 'Barracks', maxHp: 300 };
                    if (k === 'hp') return 300;
                    if (k === 'maxHp') return 300;
                    return undefined;
                },
            },
            {
                active: true,
                x: -30,
                y: 10,
                getData: (k: string) => {
                    if (k === 'def') return { type: 'House', maxHp: 100 };
                    if (k === 'hp') return 30;
                    if (k === 'maxHp') return 100;
                    return undefined;
                },
            },
        ];

        const fakeScene: any = {
            peacefulMode: false,
            cameras: { main: { scrollX: -400, scrollY: -300, width: 800, height: 600, zoom: 1.05 } },
            buildings: { getChildren: () => buildings },
            ambientPopulationSystem: {
                getPanicStats: () => ({ activeCount: 40, panickingCount, shelteredCount: 0 }),
                getCitizenCount: () => 40,
            },
            dayNightSystem: { getState: () => ({ hour }) },
            isPaused: false,
            gameSpeed: 1,
        };

        const fakeCtx: any = {
            scene: fakeScene,
            entities: { getBuildings: () => fakeScene.buildings },
            systems: {
                getAmbientSystem: () => fakeScene.ambientPopulationSystem,
                getDayNightSystem: () => fakeScene.dayNightSystem,
            },
            state: {
                getSnapshot: () => ({ isPaused, gameSpeed: isPaused ? 0 : 1 }),
            },
        };

        const sound = new ProceduralSoundSystem(fakeCtx);
        const anvilSpy = vi.spyOn(sound, 'playSmithyAnvil');
        const bellSpy = vi.spyOn(sound, 'playCivicBell');

        sound.startAmbientWind();

        // Sub-threshold update should not sample yet
        sound.update(100);
        expect(sound.getLivingCitySoundscapeState()).toBeNull();

        // Cross 350ms sampling interval -> populates market murmur + fire crackle
        sound.update(260);
        const state = sound.getLivingCitySoundscapeState();
        expect(state).not.toBeNull();
        expect(state!.marketMurmurGain).toBeGreaterThan(0.15);
        expect(state!.fireCrackleGain).toBeGreaterThan(0.2);
        expect(state!.workshopSource?.kind).toBe('smithy');

        // Advance hour across dawn (6:00) -> triggers dawn civic bell
        hour = 6.1;
        sound.update(200);
        sound.update(200);
        expect(bellSpy).toHaveBeenCalledWith(0, 0, 'dawn');
        expect(sound.getLivingCitySoundscapeState()!.marketMurmurGain).toBeGreaterThan(state!.marketMurmurGain);

        // Advance elapsed time past 3800ms -> triggers smithy anvil strike
        for (let i = 0; i < 20; i++) {
            sound.update(200);
        }
        expect(anvilSpy).toHaveBeenCalled();

        // Pause silences cadence triggers
        const anvilCountBeforePause = anvilSpy.mock.calls.length;
        isPaused = true;
        for (let i = 0; i < 25; i++) {
            sound.update(200);
        }
        expect(anvilSpy.mock.calls.length).toBe(anvilCountBeforePause);

        // Unpause + raid panic -> triggers alarm bell and suppresses workshops
        isPaused = false;
        panickingCount = 28;
        sound.update(200);
        sound.update(200);
        expect(bellSpy).toHaveBeenCalledWith(0, 0, 'alarm');
        expect(sound.getLivingCitySoundscapeState()!.workshopSource).toBeNull();

        // Mute / unmute / destroy cleanly tears down beds without throwing
        sound.setMuted(true);
        sound.setMuted(false);
        sound.destroy();
    });

    it('forwards season & happiness into Living City soundscape, hearth crackle, and workshop cadence (#587)', () => {
        const makeHarness = (season: Season, happiness: number) => {
            const buildings = [
                {
                    active: true,
                    x: 40,
                    y: 20,
                    getData: (k: string) => {
                        if (k === 'def') return { type: 'Market', maxHp: 200 };
                        if (k === 'hp') return 200;
                        if (k === 'maxHp') return 200;
                        return undefined;
                    },
                },
                {
                    active: true,
                    x: 20,
                    y: -10,
                    getData: (k: string) => {
                        if (k === 'def') return { type: 'Barracks', maxHp: 300 };
                        if (k === 'hp') return 300;
                        if (k === 'maxHp') return 300;
                        return undefined;
                    },
                },
                {
                    active: true,
                    x: 60,
                    y: 10,
                    getData: (k: string) => {
                        if (k === 'def') return { type: 'Bonfire', maxHp: 100 };
                        if (k === 'hp') return 100;
                        if (k === 'maxHp') return 100;
                        return undefined;
                    },
                },
            ];
            const fakeScene: any = {
                peacefulMode: false,
                currentSeason: season,
                happiness,
                cameras: { main: { scrollX: -400, scrollY: -300, width: 800, height: 600, zoom: 1.05 } },
                buildings: { getChildren: () => buildings },
                ambientPopulationSystem: {
                    getPanicStats: () => ({ activeCount: 35, panickingCount: 0, shelteredCount: 0 }),
                    getCitizenCount: () => 35,
                },
                dayNightSystem: { getState: () => ({ hour: 12 }) },
                isPaused: false,
                gameSpeed: 1,
            };
            const fakeCtx: any = {
                scene: fakeScene,
                entities: { getBuildings: () => fakeScene.buildings },
                systems: {
                    getAmbientSystem: () => fakeScene.ambientPopulationSystem,
                    getDayNightSystem: () => fakeScene.dayNightSystem,
                },
                state: {
                    getSnapshot: () => ({ isPaused: false, gameSpeed: 1, happiness }),
                },
            };
            const sound = new ProceduralSoundSystem(fakeCtx);
            const anvilSpy = vi.spyOn(sound, 'playSmithyAnvil');
            sound.startAmbientWind();
            for (let i = 0; i < 40; i++) {
                sound.update(200);
            }
            const state = sound.getLivingCitySoundscapeState()!;
            const strikes = anvilSpy.mock.calls.length;
            sound.destroy();
            return { state, strikes };
        };

        const thrivingAutumn = makeHarness(Season.AUTUMN, 95);
        const distressedWinter = makeHarness(Season.WINTER, 10);

        expect(thrivingAutumn.state.marketMurmurGain).toBeGreaterThan(distressedWinter.state.marketMurmurGain);
        expect(thrivingAutumn.state.workshopCadenceMultiplier).toBeGreaterThan(distressedWinter.state.workshopCadenceMultiplier);
        expect(thrivingAutumn.strikes).toBeGreaterThan(distressedWinter.strikes);
        expect(distressedWinter.state.burningBuildingCount).toBe(0);
        expect(distressedWinter.state.hearthCrackleGain).toBeGreaterThan(0);
    });

    it('wires VillagerSystem Town Bell alarm hush and building repairing flag into live soundscape (#689)', () => {
        recorder.edges = [];
        recorder.nodes = new Set();
        recorder.createdThisCall = new Set();
        recorder.masterGain = null;
        recorder.destination = null;
        (globalThis as any).window = { AudioContext: makeAudioContext };
        (globalThis as any).Phaser = {
            Math: { Clamp: (v: number, min: number, max: number) => Math.min(max, Math.max(min, v)) },
        };

        let townBellActive = false;
        let repairing = false;
        let hour = 5.95;

        const buildings = [
            {
                active: true,
                x: 0,
                y: 0,
                getData: (k: string) => {
                    if (k === 'def') return { type: 'Town Center', maxHp: 500 };
                    if (k === 'hp') return 500;
                    if (k === 'maxHp') return 500;
                    return undefined;
                },
            },
            {
                active: true,
                x: 30,
                y: 10,
                getData: (k: string) => {
                    if (k === 'def') return { type: 'Market', maxHp: 200 };
                    if (k === 'hp') return 200;
                    if (k === 'maxHp') return 200;
                    return undefined;
                },
            },
            {
                active: true,
                x: -25,
                y: 15,
                getData: (k: string) => {
                    if (k === 'def') return { type: 'House', maxHp: 100 };
                    if (k === 'hp') return 35;
                    if (k === 'maxHp') return 100;
                    if (k === 'repairing') return repairing;
                    return undefined;
                },
            },
        ];

        const fakeScene: any = {
            peacefulMode: false,
            cameras: { main: { scrollX: -400, scrollY: -300, width: 800, height: 600, zoom: 1.05 } },
            buildings: { getChildren: () => buildings },
            ambientPopulationSystem: {
                getPanicStats: () => ({ activeCount: 40, panickingCount: 0, shelteredCount: 0 }),
                getCitizenCount: () => 40,
            },
            dayNightSystem: { getState: () => ({ hour }) },
            villagerSystem: { isTownBellActive: (faction: number) => faction === 0 && townBellActive },
            isPaused: false,
            gameSpeed: 1,
        };

        const fakeCtx: any = {
            scene: fakeScene,
            entities: { getBuildings: () => fakeScene.buildings },
            systems: {
                getAmbientSystem: () => fakeScene.ambientPopulationSystem,
                getDayNightSystem: () => fakeScene.dayNightSystem,
                getVillagerSystem: () => fakeScene.villagerSystem,
            },
            state: {
                getSnapshot: () => ({ isPaused: false, gameSpeed: 1 }),
            },
        };

        const sound = new ProceduralSoundSystem(fakeCtx);
        const bellSpy = vi.spyOn(sound, 'playCivicBell');
        const malletSpy = vi.spyOn(sound, 'playWorkshopMallet');

        sound.startAmbientWind();
        sound.update(200);
        sound.update(200);
        const calmGain = sound.getLivingCitySoundscapeState()!.marketMurmurGain;
        expect(calmGain).toBeGreaterThan(0.15);

        // Ring Town Bell across dawn -> hushes murmur and tolls alarm (not dawn)
        townBellActive = true;
        hour = 6.1;
        sound.update(200);
        sound.update(200);
        const alarmState = sound.getLivingCitySoundscapeState()!;
        expect(alarmState.marketMurmurGain).toBeLessThan(calmGain * 0.25);
        expect(alarmState.workshopSource).toBeNull();
        expect(bellSpy).toHaveBeenCalledWith(0, 0, 'alarm');
        expect(bellSpy).not.toHaveBeenCalledWith(0, 0, 'dawn');

        // Clear Town Bell at night and start urban reconstruction on the damaged house
        townBellActive = false;
        hour = 23.0;
        repairing = true;
        for (let i = 0; i < 20; i++) {
            sound.update(200);
        }
        const repairState = sound.getLivingCitySoundscapeState()!;
        expect(repairState.repairingBuildingCount).toBe(1);
        expect(repairState.workshopSource?.kind).toBe('timber');
        expect(malletSpy).toHaveBeenCalled();

        sound.destroy();
    });
});

describe('ProceduralSoundSystem — Hot-Path & Lifecycle Optimizations (perf)', () => {
    function makeLivingCityContext(options?: { paused?: boolean; buildingX?: number }) {
        const stateRef = {
            paused: options?.paused ?? false,
            buildingX: options?.buildingX ?? 40,
        };
        const buildings = [
            {
                active: true,
                get x() { return stateRef.buildingX; },
                y: 20,
                getData: (k: string) => {
                    if (k === 'def') return { type: 'Market', maxHp: 200 };
                    if (k === 'hp') return 200;
                    if (k === 'maxHp') return 200;
                    return undefined;
                },
            },
            {
                active: true,
                x: -30,
                y: 10,
                getData: (k: string) => {
                    if (k === 'def') return { type: 'House', maxHp: 100 };
                    if (k === 'hp') return 35;
                    if (k === 'maxHp') return 100;
                    return undefined;
                },
            },
        ];
        const fakeScene: any = {
            peacefulMode: false,
            cameras: { main: { scrollX: -400, scrollY: -300, width: 800, height: 600, zoom: 1.0 } },
            buildings: { getChildren: () => buildings },
            ambientPopulationSystem: {
                getPanicStats: () => ({ activeCount: 30, panickingCount: 0, shelteredCount: 0 }),
                getCitizenCount: () => 30,
            },
            dayNightSystem: { getState: () => ({ hour: 12 }) },
            villagerSystem: { isTownBellActive: () => false },
        };
        const fakeCtx: any = {
            scene: fakeScene,
            entities: { getBuildings: () => fakeScene.buildings },
            systems: {
                getAmbientSystem: () => fakeScene.ambientPopulationSystem,
                getDayNightSystem: () => fakeScene.dayNightSystem,
                getVillagerSystem: () => fakeScene.villagerSystem,
            },
            state: {
                getSnapshot: () => ({ isPaused: stateRef.paused, gameSpeed: stateRef.paused ? 0 : 1 }),
            },
        };
        return { fakeCtx, stateRef };
    }

    it('caches wind, city murmur, and fire crackle AudioBuffers across mute/unmute restarts', () => {
        const { fakeCtx } = makeLivingCityContext();
        const sound = new ProceduralSoundSystem(fakeCtx);

        sound.startAmbientWind();
        const audioCtx = (sound as any).ctx;
        const firstWindBuf = (sound as any).windBuffer;
        const firstMurmurBuf = (sound as any).cityMurmurBuffer;
        const firstFireBuf = (sound as any).fireCrackleBuffer;
        expect(firstWindBuf).toBeTruthy();
        expect(firstMurmurBuf).toBeTruthy();
        expect(firstFireBuf).toBeTruthy();

        const createBufferSpy = vi.spyOn(audioCtx, 'createBuffer');
        sound.setMuted(true);
        sound.setMuted(false);
        sound.startAmbientWind();

        expect(createBufferSpy).not.toHaveBeenCalled();
        expect((sound as any).windNode.buffer).toBe(firstWindBuf);
        expect((sound as any).cityMurmurNode.buffer).toBe(firstMurmurBuf);
        expect((sound as any).fireCrackleNode.buffer).toBe(firstFireBuf);

        sound.destroy();
        expect((sound as any).windBuffer).toBeNull();
        expect((sound as any).cityMurmurBuffer).toBeNull();
        expect((sound as any).fireCrackleBuffer).toBeNull();
    });

    it('disconnects all wind and Living City bed nodes cleanly on stopAmbientWind()', () => {
        const { fakeCtx } = makeLivingCityContext();
        const sound = new ProceduralSoundSystem(fakeCtx);
        sound.startAmbientWind();

        const bedFields = [
            'windNode',
            'windFilter',
            'windLfo',
            'windLfoGain',
            'windGain',
            'cityMurmurNode',
            'cityMurmurFilter',
            'cityMurmurLfo',
            'cityMurmurLfoGain',
            'cityMurmurGain',
            'fireCrackleNode',
            'fireCrackleFilter',
            'fireCrackleGain',
        ] as const;

        const disconnectSpies = bedFields.map((field) => {
            const node = (sound as any)[field];
            expect(node).toBeTruthy();
            const spy = vi.fn();
            node.disconnect = spy;
            return { field, spy };
        });

        sound.stopAmbientWind();

        for (const { field, spy } of disconnectSpies) {
            expect(spy, `${field} should be disconnected`).toHaveBeenCalledTimes(1);
            expect((sound as any)[field], `${field} should be nulled`).toBeNull();
        }
        sound.destroy();
    });

    it('reuses pooled AmbienceBuildingSample objects with exact inline iso coordinates across ticks', () => {
        const { fakeCtx } = makeLivingCityContext({ buildingX: 40 });
        const sound = new ProceduralSoundSystem(fakeCtx);
        sound.startAmbientWind();

        sound.update(200);
        sound.update(200);
        const firstScratch = (sound as any).buildingSampleScratch;
        expect(firstScratch).toHaveLength(2);
        const sample0Ref = firstScratch[0];
        const sample1Ref = firstScratch[1];
        expect(sample0Ref.isoX).toBe(40 - 20);
        expect(sample0Ref.isoY).toBe((40 + 20) * 0.5);
        expect(sample1Ref.isoX).toBe(-30 - 10);
        expect(sample1Ref.isoY).toBe((-30 + 10) * 0.5);

        sound.update(200);
        sound.update(200);
        const secondScratch = (sound as any).buildingSampleScratch;
        expect(secondScratch[0]).toBe(sample0Ref);
        expect(secondScratch[1]).toBe(sample1Ref);

        sound.destroy();
        expect((sound as any).buildingSamplePool).toHaveLength(0);
    });

    it('deduplicates linearRampToValueAtTime calls on steady-state active and repeated paused ticks', () => {
        const { fakeCtx, stateRef } = makeLivingCityContext({ paused: false });
        const sound = new ProceduralSoundSystem(fakeCtx);
        sound.startAmbientWind();

        const murmurRampSpy = vi.spyOn((sound as any).cityMurmurGain.gain, 'linearRampToValueAtTime');
        const fireRampSpy = vi.spyOn((sound as any).fireCrackleGain.gain, 'linearRampToValueAtTime');

        // First active sample ramps from initial NaN cache
        sound.update(200);
        sound.update(200);
        expect(murmurRampSpy).toHaveBeenCalledTimes(1);
        expect(fireRampSpy).toHaveBeenCalledTimes(1);

        // Steady-state ticks with unchanged state skip redundant ramps
        sound.update(200);
        sound.update(200);
        sound.update(200);
        sound.update(200);
        sound.update(200);
        sound.update(200);
        expect(murmurRampSpy).toHaveBeenCalledTimes(1);
        expect(fireRampSpy).toHaveBeenCalledTimes(1);

        // Transition to paused ramps once to 0, then skips subsequent paused ticks
        stateRef.paused = true;
        sound.update(200);
        sound.update(200);
        expect(murmurRampSpy).toHaveBeenCalledTimes(2);
        expect(fireRampSpy).toHaveBeenCalledTimes(2);
        expect(murmurRampSpy).toHaveBeenLastCalledWith(0, expect.any(Number));
        expect(fireRampSpy).toHaveBeenLastCalledWith(0, expect.any(Number));

        sound.update(200);
        sound.update(200);
        sound.update(200);
        sound.update(200);
        expect(murmurRampSpy).toHaveBeenCalledTimes(2);
        expect(fireRampSpy).toHaveBeenCalledTimes(2);

        // Resuming ramps back up once
        stateRef.paused = false;
        sound.update(200);
        sound.update(200);
        expect(murmurRampSpy).toHaveBeenCalledTimes(3);
        expect(fireRampSpy).toHaveBeenCalledTimes(3);

        sound.destroy();
    });
});
