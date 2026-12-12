import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
    default: {
        BlendModes: {
            NORMAL: 0,
            MULTIPLY: 1,
        },
        Scenes: {
            Events: {
                SHUTDOWN: 'shutdown',
            },
        },
        Math: {
            Clamp: (v: number, min: number, max: number) => Math.min(max, Math.max(min, v)),
        },
    },
}));

import { Season } from '../../types';
import { DAY_LENGTH_GAME_MS, DAY_START_HOUR, calculateDayNightState } from './dayNightMath';
import { DayNightSystem } from './DayNightSystem';

const gameTimeForHour = (hour: number): number =>
    DAY_LENGTH_GAME_MS * (((hour - DAY_START_HOUR + 24) % 24) / 24);

function createMockCanvasTexture() {
    const gradient = { addColorStop: vi.fn() };
    const ctx = {
        createRadialGradient: vi.fn(() => gradient),
        fillStyle: '',
        fillRect: vi.fn(),
        clearRect: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        setTransform: vi.fn(),
        translate: vi.fn(),
        rotate: vi.fn(),
        scale: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        closePath: vi.fn(),
        fill: vi.fn(),
        drawImage: vi.fn(),
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
    };
    const canvas = { width: 2, height: 2 };
    return {
        context: ctx,
        canvas,
        width: 2,
        height: 2,
        setSize: vi.fn((w: number, h: number) => {
            canvas.width = w;
            canvas.height = h;
        }),
        refresh: vi.fn(),
        getSourceImage: vi.fn(() => canvas),
    };
}

function createMockDisplayObject() {
    const obj: Record<string, unknown> = {
        cameraFilter: 0,
        visible: true,
        alpha: 1,
        setOrigin: vi.fn().mockReturnThis(),
        setScrollFactor: vi.fn().mockReturnThis(),
        setBlendMode: vi.fn().mockReturnThis(),
        setDepth: vi.fn().mockReturnThis(),
        setAlpha: vi.fn(function (this: Record<string, unknown>, alpha: number) {
            this.alpha = alpha;
            return this;
        }),
        setVisible: vi.fn(function (this: Record<string, unknown>, visible: boolean) {
            this.visible = visible;
            return this;
        }),
        setPosition: vi.fn().mockReturnThis(),
        setDisplaySize: vi.fn().mockReturnThis(),
        setFillStyle: vi.fn().mockReturnThis(),
        destroy: vi.fn(),
    };
    return obj;
}

function createMockScene(initialSeason: Season, initialGameTimeMs: number) {
    let currentSeason = initialSeason;
    let gameTime = initialGameTimeMs;
    const dataMap = new Map<string, unknown>();
    const texturesMap = new Map<string, ReturnType<typeof createMockCanvasTexture>>();

    const scene = {
        currentSeason,
        stressTestConfig: null,
        uiCamera: { id: 2 },
        worldLayer: {
            cameraFilter: 2,
            add: vi.fn(),
        },
        cameras: {
            main: {
                zoom: 1,
                width: 1280,
                height: 720,
                worldView: { left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720 },
            },
        },
        data: {
            set: vi.fn((key: string, value: unknown) => dataMap.set(key, value)),
            get: vi.fn((key: string) => dataMap.get(key)),
            remove: vi.fn((key: string) => dataMap.delete(key)),
        },
        events: {
            once: vi.fn(),
            off: vi.fn(),
        },
        textures: {
            exists: vi.fn((key: string) => texturesMap.has(key)),
            get: vi.fn((key: string) => texturesMap.get(key)),
            remove: vi.fn((key: string) => texturesMap.delete(key)),
            createCanvas: vi.fn((key: string) => {
                const tex = createMockCanvasTexture();
                texturesMap.set(key, tex);
                return tex;
            }),
        },
        add: {
            image: vi.fn(() => createMockDisplayObject()),
            rectangle: vi.fn(() => createMockDisplayObject()),
        },
        buildings: { getLength: () => 0, getChildren: () => [] },
        units: { getLength: () => 0, getChildren: () => [] },
        treeVisuals: { getChildren: () => [] },
        terrainSystem: null,
        ambientPopulationSystem: null,
        gameState: {
            getSnapshot: () => ({
                gameTime,
                currentSeason,
            }),
        },
    };

    return {
        scene,
        dataMap,
        setSeason(next: Season) {
            currentSeason = next;
            scene.currentSeason = next;
        },
        setGameTime(next: number) {
            gameTime = next;
        },
    };
}

describe('DayNightSystem seasonal wiring', () => {
    it('initializes DayNightState using the active match season from gameState', () => {
        const noonMs = gameTimeForHour(12);
        const { scene } = createMockScene(Season.WINTER, noonMs);

        const system = new DayNightSystem(scene as never);
        const state = system.getState();
        const expected = calculateDayNightState(noonMs, undefined, undefined, Season.WINTER);

        expect(state.sunElevation).toBeCloseTo(expected.sunElevation, 5);
        expect(state.shadowLength).toBeCloseTo(expected.shadowLength, 5);
        expect(state.ambientColor).toBe(expected.ambientColor);
        expect(state.ambientAlpha).toBeCloseTo(expected.ambientAlpha, 5);
    });

    it('immediately refreshes shadows and published state on season transition without skewing cadence gap', () => {
        const noonMs = gameTimeForHour(12);
        const { scene, dataMap, setSeason } = createMockScene(Season.SUMMER, noonMs);

        const system = new DayNightSystem(scene as never);

        // Initial cadence refresh at t = 1000ms
        system.update(1000, noonMs);
        const summerState = system.getState();
        const afterFirstRefresh = system.getDiagnostics();
        expect(afterFirstRefresh.shadowRefreshCount).toBe(1);

        // Second cadence refresh at t = 1250ms establishes a 250ms cadence gap
        system.update(1250, noonMs);
        expect(system.getDiagnostics().shadowRefreshCount).toBe(2);
        expect(system.getDiagnostics().minShadowRefreshGapMs).toBe(250);

        // Change season only 50ms later (well inside the 200ms refresh gate)
        setSeason(Season.WINTER);
        system.update(1300, noonMs);

        const winterState = system.getState();
        const afterSeasonChange = system.getDiagnostics();

        expect(winterState.shadowLength).toBeGreaterThan(summerState.shadowLength * 2);
        expect(winterState.sunElevation).toBeLessThan(summerState.sunElevation);
        expect(winterState.ambientColor).not.toBe(summerState.ambientColor);
        expect(afterSeasonChange.shadowRefreshCount).toBe(3);
        expect(afterSeasonChange.minShadowRefreshGapMs).toBe(250);
        expect(dataMap.get('dayNightState')).toEqual(winterState);
    });
});
