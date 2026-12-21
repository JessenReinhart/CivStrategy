import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => {
    class MockImage {
        public x = 0;
        public y = 0;
        public displayWidth = 64;
        public displayHeight = 64;
        public originX = 0.5;
        public originY = 0.5;
        public flipX = false;
        public active = true;
        public visible = true;
        public alpha = 1;
        public texture = { key: 'house_tier1' };
        constructor(props: Record<string, unknown> = {}) {
            Object.assign(this, props);
        }
    }

    return {
        default: {
            BlendModes: {
                NORMAL: 0,
                MULTIPLY: 1,
            },
            GameObjects: {
                Image: MockImage,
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
    };
});

import Phaser from 'phaser';
import { BuildingType, Season } from '../../types';
import { DAY_LENGTH_GAME_MS, DAY_START_HOUR, calculateDayNightState } from './dayNightMath';
import { BUILDING_SPRITE_VISUALS, getBuildingSpriteVisual } from './BuildingSpriteVisuals';
import { DayNightSystem } from './DayNightSystem';

const gameTimeForHour = (hour: number): number =>
    DAY_LENGTH_GAME_MS * (((hour - DAY_START_HOUR + 24) % 24) / 24);

function createMockCanvasTexture() {
    const gradient = { addColorStop: vi.fn() };
    const ctx = {
        createRadialGradient: vi.fn(() => gradient),
        createLinearGradient: vi.fn(() => gradient),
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
    const createdImages: ReturnType<typeof createMockDisplayObject>[] = [];
    const createdRectangles: ReturnType<typeof createMockDisplayObject>[] = [];

    const scene = {
        currentSeason,
        stressTestConfig: null as Record<string, unknown> | null,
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
            image: vi.fn(() => {
                const img = createMockDisplayObject();
                createdImages.push(img);
                return img;
            }),
            rectangle: vi.fn(() => {
                const rect = createMockDisplayObject();
                createdRectangles.push(rect);
                return rect;
            }),
        },
        buildings: { getLength: () => 0, getChildren: () => [] as unknown[] },
        units: { getLength: () => 0, getChildren: () => [] as unknown[] },
        treeVisuals: { getChildren: () => [] as unknown[] },
        villagerSystem: null as { getAllVillagers: () => unknown[] } | null,
        ambientSystem: null as { forEachVisibleCitizen: (cb: (x: number, y: number, alpha: number) => void) => void } | null,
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
        texturesMap,
        createdImages,
        createdRectangles,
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

describe('DayNightSystem hot-path caching and zero-alloc shadow quads', () => {
    it('returns a frozen state snapshot without cloning between unchanged updates', () => {
        const noonMs = gameTimeForHour(12);
        const { scene } = createMockScene(Season.SPRING, noonMs);

        const system = new DayNightSystem(scene as never);
        const first = system.getState();
        const second = system.getState();

        expect(Object.isFrozen(first)).toBe(true);
        expect(second).toBe(first);

        // Steady-state update with same gameTimeMs and season reuses the exact frozen snapshot
        system.update(16, noonMs);
        expect(system.getState()).toBe(first);

        // Advancing gameTimeMs produces a new frozen snapshot
        const afternoonMs = gameTimeForHour(15);
        system.update(32, afternoonMs);
        const third = system.getState();
        expect(Object.isFrozen(third)).toBe(true);
        expect(third).not.toBe(first);
    });

    it('skips redundant visibility and ambient overlay Phaser mutations on steady-state frames', () => {
        const noonMs = gameTimeForHour(12);
        const { scene, createdImages, createdRectangles } = createMockScene(Season.SPRING, noonMs);

        const system = new DayNightSystem(scene as never);
        const overlay = createdRectangles[0];
        const shadowImg0 = createdImages[0];
        const shadowImg1 = createdImages[1];

        // Clear constructor calls
        (overlay.setVisible as ReturnType<typeof vi.fn>).mockClear();
        (overlay.setPosition as ReturnType<typeof vi.fn>).mockClear();
        (overlay.setDisplaySize as ReturnType<typeof vi.fn>).mockClear();
        (overlay.setFillStyle as ReturnType<typeof vi.fn>).mockClear();
        (shadowImg0.setVisible as ReturnType<typeof vi.fn>).mockClear();
        (shadowImg1.setVisible as ReturnType<typeof vi.fn>).mockClear();

        // First update initializes cached ambient overlay state; visibility is already true
        system.update(100, noonMs);
        expect(overlay.setVisible).not.toHaveBeenCalled();
        expect(shadowImg0.setVisible).not.toHaveBeenCalled();
        expect(shadowImg1.setVisible).not.toHaveBeenCalled();
        expect(overlay.setPosition).toHaveBeenCalledTimes(1);
        expect(overlay.setDisplaySize).toHaveBeenCalledTimes(1);
        expect(overlay.setFillStyle).toHaveBeenCalledTimes(1);

        // Subsequent steady-state updates perform zero Phaser overlay/visibility mutations
        system.update(116, noonMs);
        system.update(132, noonMs);
        expect(overlay.setVisible).not.toHaveBeenCalled();
        expect(overlay.setPosition).toHaveBeenCalledTimes(1);
        expect(overlay.setDisplaySize).toHaveBeenCalledTimes(1);
        expect(overlay.setFillStyle).toHaveBeenCalledTimes(1);

        // Panning the camera updates only position (not size or fill style)
        scene.cameras.main.worldView.left = 120;
        scene.cameras.main.worldView.right = 1400;
        system.update(148, noonMs);
        expect(overlay.setPosition).toHaveBeenCalledTimes(2);
        expect(overlay.setDisplaySize).toHaveBeenCalledTimes(1);
        expect(overlay.setFillStyle).toHaveBeenCalledTimes(1);

        // Toggling stressTestConfig hides visuals once and skips repeated hidden updates
        scene.stressTestConfig = { enabled: true };
        system.update(164, noonMs);
        system.update(180, noonMs);
        expect(overlay.setVisible).toHaveBeenCalledTimes(1);
        expect(overlay.setVisible).toHaveBeenCalledWith(false);
        expect(shadowImg0.setVisible).toHaveBeenCalledTimes(1);
        expect(shadowImg1.setVisible).toHaveBeenCalledTimes(1);
    });

    it('stamps building, tree, villager, soldier, and ambient citizen shadows with scalar quads', () => {
        const afternoonMs = gameTimeForHour(15);
        const { scene, texturesMap } = createMockScene(Season.AUTUMN, afternoonMs);

        const BuildingImage = Phaser.GameObjects.Image as unknown as new (
            props: Record<string, unknown>,
        ) => Record<string, unknown>;
        const houseSprite = new BuildingImage({
            x: 0,
            y: 0,
            displayWidth: 96,
            displayHeight: 84,
            originX: 0.5,
            originY: 0.75,
            flipX: false,
            texture: { key: 'building_house' },
        });
        const buildingVisual = {
            active: true,
            visible: true,
            alpha: 1,
            x: 320,
            y: 260,
            list: [houseSprite],
            getData: (key: string) => (key === 'buildingSprite' ? houseSprite : undefined),
        };
        const mockBuilding = {
            active: true,
            visual: buildingVisual,
            getData: (key: string) => {
                if (key === 'hp') return 100;
                if (key === 'def') return { type: BuildingType.HOUSE };
                return undefined;
            },
        };

        const mockTree = {
            active: true,
            visible: true,
            alpha: 1,
            x: 500,
            y: 340,
            displayWidth: 72,
            texture: { key: 'tree' },
        };

        const mockVillager = {
            visual: {
                active: true,
                visible: true,
                alpha: 1,
                x: 410,
                y: 300,
                getData: () => ({ displayWidth: 30 }),
            },
        };

        const mockSoldierSprite = {
            active: true,
            visible: true,
            alpha: 1,
            x: 12,
            y: -6,
            displayWidth: 32,
        };
        const mockUnit = {
            active: true,
            getData: (key: string) => {
                if (key === 'squadContainer') {
                    return { active: true, visible: true, alpha: 1, x: 620, y: 380 };
                }
                if (key === 'soldierSprites') {
                    return [mockSoldierSprite];
                }
                return undefined;
            },
        };

        scene.buildings = {
            getLength: () => 1,
            getChildren: () => [mockBuilding],
        };
        scene.treeVisuals = {
            getChildren: () => [mockTree],
        };
        scene.villagerSystem = {
            getAllVillagers: () => [mockVillager],
        };
        scene.units = {
            getLength: () => 1,
            getChildren: () => [mockUnit],
        };
        scene.ambientSystem = {
            forEachVisibleCitizen: (cb) => {
                cb(460, 310, 0.9);
            },
        };

        const system = new DayNightSystem(scene as never);
        system.update(1000, afternoonMs);

        const diag = system.getDiagnostics();
        expect(diag.lastDrawnBuildings).toBe(1);
        expect(diag.lastStampedBuildingContacts).toBe(1);
        expect(diag.lastStampedBuildingSilhouettes).toBe(1);
        expect(diag.lastStampedTreeContacts).toBe(1);
        expect(diag.lastStampedTreeProjections).toBe(1);
        expect(diag.lastStampedUnitContacts).toBe(3);
        expect(diag.lastStampedUnitProjections).toBe(3);

        // Verify scalar quad path calls on the active shadow buffer canvas
        const shadowTex = texturesMap.get('day-night-shadow-buffer-0');
        expect(shadowTex).toBeDefined();
        // 2 building penumbra quads + 1 building gradient quad + 1 tree trunk quad + 3 unit quads = 7 quads
        expect(shadowTex!.context.beginPath).toHaveBeenCalledTimes(7);
        expect(shadowTex!.context.moveTo).toHaveBeenCalledTimes(7);
        expect(shadowTex!.context.lineTo).toHaveBeenCalledTimes(21);
        expect(shadowTex!.context.closePath).toHaveBeenCalledTimes(7);
        expect(shadowTex!.context.fill).toHaveBeenCalledTimes(7);
        expect(shadowTex!.context.createLinearGradient).toHaveBeenCalledTimes(1);
    });

    it('uses constant fill/stop strings with globalAlpha and caches blob trig across identical-angle stamps', () => {
        const afternoonMs = gameTimeForHour(15);
        const { scene, texturesMap } = createMockScene(Season.AUTUMN, afternoonMs);

        const BuildingImage = Phaser.GameObjects.Image as unknown as new (
            props: Record<string, unknown>,
        ) => Record<string, unknown>;

        const makeHouse = (x: number, y: number) => {
            const sprite = new BuildingImage({
                x: 0,
                y: 0,
                displayWidth: 96,
                displayHeight: 84,
                originX: 0.5,
                originY: 0.75,
                flipX: false,
                texture: { key: 'building_house' },
            });
            return {
                active: true,
                visual: {
                    active: true,
                    visible: true,
                    alpha: 1,
                    x,
                    y,
                    list: [sprite],
                    getData: (key: string) => (key === 'buildingSprite' ? sprite : undefined),
                },
                getData: (key: string) => {
                    if (key === 'hp') return 100;
                    if (key === 'def') return { type: BuildingType.HOUSE };
                    return undefined;
                },
            };
        };

        scene.buildings = {
            getLength: () => 3,
            getChildren: () => [makeHouse(200, 200), makeHouse(340, 260), makeHouse(480, 320)],
        };
        scene.treeVisuals = {
            getChildren: () => [
                { active: true, visible: true, alpha: 1, x: 520, y: 300, displayWidth: 72, texture: { key: 'tree' } },
                { active: true, visible: true, alpha: 1, x: 580, y: 320, displayWidth: 68, texture: { key: 'tree' } },
            ],
        };

        const cosSpy = vi.spyOn(Math, 'cos');
        const sinSpy = vi.spyOn(Math, 'sin');
        const system = new DayNightSystem(scene as never);
        cosSpy.mockClear();
        sinSpy.mockClear();

        system.update(1000, afternoonMs);

        const shadowTex = texturesMap.get('day-night-shadow-buffer-0');
        expect(shadowTex).toBeDefined();
        const grad = shadowTex!.context.createLinearGradient.mock.results[0]?.value as {
            addColorStop: ReturnType<typeof vi.fn>;
        };
        expect(grad.addColorStop).toHaveBeenCalledWith(0, 'rgba(8, 12, 18, 1)');
        expect(grad.addColorStop).toHaveBeenCalledWith(0.55, 'rgba(8, 12, 18, 0.64)');
        expect(grad.addColorStop).toHaveBeenCalledWith(1, 'rgba(8, 12, 18, 0)');

        // All 3 houses share one shadowHeightScale and all 7 projected blobs share one solar angle:
        // cos/sin should be computed only for the 3 distinct projection calculations + 1 cached blob rotation (<= 6 total).
        expect(cosSpy.mock.calls.length).toBeLessThanOrEqual(6);
        expect(sinSpy.mock.calls.length).toBeLessThanOrEqual(6);

        cosSpy.mockRestore();
        sinSpy.mockRestore();
    });

    it('skips dead/inactive units and faded or hidden squad containers without falling through to unit.visual (#874)', () => {
        const afternoonMs = gameTimeForHour(15);
        const { scene } = createMockScene(Season.SUMMER, afternoonMs);

        const deadVillager = {
            active: true,
            getData: (key: string) => (key === 'hp' ? 0 : undefined),
            visual: { active: true, visible: true, alpha: 1, x: 300, y: 300, getData: () => ({ displayWidth: 28 }) },
        };
        const inactiveVillager = {
            active: false,
            getData: () => 50,
            visual: { active: true, visible: true, alpha: 1, x: 320, y: 300, getData: () => ({ displayWidth: 28 }) },
        };
        const liveVillager = {
            active: true,
            getData: (key: string) => (key === 'hp' ? 40 : undefined),
            visual: { active: true, visible: true, alpha: 1, x: 340, y: 300, getData: () => ({ displayWidth: 28 }) },
        };

        const deadUnit = {
            active: true,
            getData: (key: string) => (key === 'hp' ? 0 : undefined),
            visual: { active: true, visible: true, alpha: 1, x: 400, y: 300 },
        };
        const fadedSquadUnit = {
            active: true,
            getData: (key: string) => {
                if (key === 'hp') return 100;
                if (key === 'squadContainer') return { active: true, visible: true, alpha: 0.005, x: 420, y: 300 };
                if (key === 'soldierSprites') return [{ active: true, visible: true, alpha: 1, x: 0, y: 0, displayWidth: 30 }];
                return undefined;
            },
            visual: { active: true, visible: true, alpha: 1, x: 420, y: 300 },
        };
        const hiddenSquadUnit = {
            active: true,
            getData: (key: string) => {
                if (key === 'hp') return 100;
                if (key === 'squadContainer') return { active: true, visible: false, alpha: 1, x: 440, y: 300 };
                if (key === 'soldierSprites') return [{ active: true, visible: true, alpha: 1, x: 0, y: 0, displayWidth: 30 }];
                return undefined;
            },
            // Must NOT fall through to unit.visual when squad container is hidden
            visual: { active: true, visible: true, alpha: 1, x: 440, y: 300 },
        };

        scene.villagerSystem = {
            getAllVillagers: () => [deadVillager, inactiveVillager, liveVillager],
        };
        scene.units = {
            getLength: () => 3,
            getChildren: () => [deadUnit, fadedSquadUnit, hiddenSquadUnit],
        };

        const system = new DayNightSystem(scene as never);
        system.update(1000, afternoonMs);

        const diag = system.getDiagnostics();
        expect(diag.lastStampedUnitContacts).toBe(1);
        expect(diag.lastStampedUnitProjections).toBe(1);
    });

    it('reuses bound ambient citizen callback, caches solar projections across identical-sun refreshes, and deduplicates crossfade alpha (#874)', () => {
        const afternoonMs = gameTimeForHour(15);
        const { scene, createdImages } = createMockScene(Season.AUTUMN, afternoonMs);

        const seenCallbacks: Array<(x: number, y: number, alpha: number) => void> = [];
        scene.ambientSystem = {
            forEachVisibleCitizen: (cb) => {
                seenCallbacks.push(cb);
                cb(460, 310, 0.9);
            },
        };
        scene.treeVisuals = {
            getChildren: () => [
                { active: true, visible: true, alpha: 1, x: 520, y: 300, displayWidth: 72, texture: { key: 'tree' } },
            ],
        };

        const system = new DayNightSystem(scene as never);

        // First refresh computes projections once
        system.update(1000, afternoonMs);

        const cosSpy = vi.spyOn(Math, 'cos');
        const sinSpy = vi.spyOn(Math, 'sin');

        // Second refresh at identical gameTimeMs/season reuses cached projections with 0 trig recomputations
        system.update(1300, afternoonMs);
        expect(cosSpy).not.toHaveBeenCalled();
        expect(sinSpy).not.toHaveBeenCalled();
        expect(seenCallbacks).toHaveLength(2);
        expect(seenCallbacks[1]).toBe(seenCallbacks[0]);

        cosSpy.mockRestore();
        sinSpy.mockRestore();

        // Crossfade deduplicates setAlpha when sceneTimeMs repeats (e.g. paused frame)
        const img0 = createdImages[0];
        const img1 = createdImages[1];
        (img0.setAlpha as ReturnType<typeof vi.fn>).mockClear();
        (img1.setAlpha as ReturnType<typeof vi.fn>).mockClear();

        system.update(1350, afternoonMs);
        expect(img0.setAlpha).toHaveBeenCalledTimes(1);
        expect(img1.setAlpha).toHaveBeenCalledTimes(1);

        // Repeating the exact same timestamp skips redundant setAlpha mutations
        system.update(1350, afternoonMs);
        expect(img0.setAlpha).toHaveBeenCalledTimes(1);
        expect(img1.setAlpha).toHaveBeenCalledTimes(1);

        // Teardown clears generatedTextureKeys and is safely idempotent
        system.destroy();
        system.destroy();
        expect(() => system.update(1600, afternoonMs)).not.toThrow();
        const internal = system as unknown as {
            generatedTextureKeys: string[];
            cachedTreeProjection: unknown;
            cachedUnitProjection: unknown;
            cachedAmbientProjection: unknown;
            ambientShadowBuffer: unknown;
        };
        expect(internal.generatedTextureKeys).toHaveLength(0);
        expect(internal.cachedTreeProjection).toBeNull();
        expect(internal.cachedUnitProjection).toBeNull();
        expect(internal.cachedAmbientProjection).toBeNull();
        expect(internal.ambientShadowBuffer).toBeNull();
    });

    it('guards prototype building visual lookups, non-finite timestamps/camera bounds, and NaN ambient citizen shadows', () => {
        expect(Object.isFrozen(BUILDING_SPRITE_VISUALS)).toBe(true);
        expect(getBuildingSpriteVisual('toString')).toBeUndefined();
        expect(getBuildingSpriteVisual('constructor')).toBeUndefined();
        expect(getBuildingSpriteVisual('__proto__')).toBeUndefined();

        const afternoonMs = gameTimeForHour(15);
        const { scene, createdRectangles, createdImages } = createMockScene(Season.SPRING, afternoonMs);
        const protoBuilding = {
            active: true,
            getData: (key: string) => {
                if (key === 'hp') return 100;
                if (key === 'def') return { type: 'toString' };
                return undefined;
            },
            visual: { active: true, visible: true, alpha: 1, x: 400, y: 300, list: [] },
        };
        scene.buildings = {
            getLength: () => 2,
            getChildren: () => [null, protoBuilding],
        };
        scene.ambientSystem = {
            forEachVisibleCitizen: (cb) => {
                cb(Number.NaN, 310, 0.9);
                cb(460, 310, Number.NaN);
                cb(460, 310, 0.9);
            },
        };

        const system = new DayNightSystem(scene as never);

        // Non-finite sceneTimeMs must bail cleanly without poisoning refresh or crossfade state
        system.update(Number.NaN, afternoonMs);
        expect(system.getDiagnostics().shadowRefreshCount).toBe(0);

        // Non-finite camera zoom must skip overlay/shadow buffer layout without setting NaN transforms
        const ambientRect = createdRectangles[0];
        (ambientRect.setPosition as ReturnType<typeof vi.fn>).mockClear();
        scene.cameras.main.zoom = Number.NaN;
        system.update(1000, afternoonMs);
        expect(ambientRect.setPosition).not.toHaveBeenCalled();
        expect(system.getDiagnostics().shadowRefreshCount).toBe(0);

        // Restore valid zoom: prototype building is skipped safely, NaN citizen callbacks are skipped,
        // and the single valid ambient citizen shadow still stamps cleanly
        scene.cameras.main.zoom = 1;
        system.update(1300, Number.NaN);
        expect(system.getDiagnostics().shadowRefreshCount).toBe(1);
        expect(system.getDiagnostics().lastDrawnBuildings).toBe(0);
        expect(system.getDiagnostics().lastStampedUnitProjections).toBe(1);
        expect(createdImages[0].setAlpha).toHaveBeenCalledWith(1);

        system.destroy();
    });
});
