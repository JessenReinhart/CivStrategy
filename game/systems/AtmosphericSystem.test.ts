/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('phaser', () => ({
    default: {
        Math: {
            Clamp: (v: number, min: number, max: number) => Math.min(max, Math.max(min, v)),
            Between: (min: number, max: number) => Math.floor(Math.random() * (max - min + 1)) + min,
            FloatBetween: (min: number, max: number) => Math.random() * (max - min) + min,
            Linear: (p0: number, p1: number, t: number) => p0 + t * (p1 - p0),
        },
        Scenes: {
            Events: {
                SHUTDOWN: 'shutdown',
            },
        },
        Geom: {
            Rectangle: {
                Clone: (rect: any) => ({ ...rect }),
            },
        },
    },
}));

vi.mock('../MainScene', () => ({
    MainScene: class {},
}));

import { BuildingType, Season } from '../../types';
import { AtmosphericSystem } from './AtmosphericSystem';
import {
    BLOOM_BLUR_STRENGTH,
    resolveBloomParameters,
    resolveBloomParametersInto,
} from '../runtime/PostFXCalibrationModel';
import {
    resolveDiurnalHearthCadence,
    resolveDiurnalHearthCadenceInto,
} from '../runtime/SeasonalAtmosphereModel';

function createMockSprite() {
    const sprite: any = {
        x: 0,
        y: 0,
        depth: 0,
        alpha: 1,
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        visible: true,
        tint: 0xffffff,
        setDepth: vi.fn((d: number) => {
            sprite.depth = d;
            return sprite;
        }),
        setAlpha: vi.fn((a: number) => {
            sprite.alpha = a;
            return sprite;
        }),
        setScale: vi.fn((sx: number, sy?: number) => {
            sprite.scaleX = sx;
            sprite.scaleY = sy ?? sx;
            return sprite;
        }),
        setRotation: vi.fn((r: number) => {
            sprite.rotation = r;
            return sprite;
        }),
        setTint: vi.fn((t: number) => {
            sprite.tint = t;
            return sprite;
        }),
        setVisible: vi.fn((v: boolean) => {
            sprite.visible = v;
            return sprite;
        }),
        destroy: vi.fn(),
    };
    return sprite;
}

function createMockBuilding(opts: {
    type: BuildingType;
    isoX: number;
    isoY: number;
    hp?: number;
    maxHp?: number;
    active?: boolean;
    constructionComplete?: boolean;
    visualVisible?: boolean;
    depth?: number;
}) {
    const maxHp = opts.maxHp ?? 100;
    const hp = opts.hp ?? maxHp;
    const data: Record<string, any> = {
        def: { type: opts.type, maxHp },
        hp,
        maxHp,
        constructionComplete: opts.constructionComplete ?? true,
        visual: {
            x: opts.isoX,
            y: opts.isoY,
            depth: opts.depth ?? opts.isoY + 40,
            visible: opts.visualVisible ?? true,
        },
    };
    return {
        x: opts.isoX,
        y: opts.isoY,
        active: opts.active ?? true,
        getData: (key: string) => data[key],
    };
}

describe('AtmosphericSystem - Tilt-shift effect', () => {
    let mockScene: any;
    let mockCamera: any;
    let mockPostFX: any;
    let mockTiltShift: any;
    let atmosphericSystem: AtmosphericSystem;

    beforeEach(() => {
        mockTiltShift = {
            blurX: 1,
            blurY: 1,
            radius: 0.2,
            destroy: vi.fn(),
        };

        mockPostFX = {
            addBloom: vi.fn().mockReturnValue({ destroy: vi.fn(), active: true, strength: 1.18, blurStrength: 1.0, offsetX: 1.25, offsetY: 1.25 }),
            addVignette: vi.fn().mockReturnValue({ destroy: vi.fn() }),
            addColorMatrix: vi.fn().mockReturnValue({
                saturate: vi.fn(),
                brightness: vi.fn(),
                multiply: vi.fn(),
            }),
            addTiltShift: vi.fn().mockImplementation(() => mockTiltShift),
            remove: vi.fn(),
        };

        mockCamera = {
            zoom: 1.0,
            worldView: { x: 0, y: 0, width: 800, height: 600 },
            postFX: mockPostFX,
        };

        const mockGraphics = {
            setDepth: vi.fn(),
            clear: vi.fn(),
            fillStyle: vi.fn(),
            fillRect: vi.fn(),
            destroy: vi.fn(),
        };

        mockScene = {
            textures: {
                createCanvas: vi.fn().mockReturnValue({
                    context: {
                        createRadialGradient: vi.fn().mockReturnValue({ addColorStop: vi.fn() }),
                        fillStyle: '',
                        fillRect: vi.fn(),
                    },
                    refresh: vi.fn(),
                }),
            },
            add: {
                sprite: vi.fn().mockImplementation(() => createMockSprite()),
                graphics: vi.fn().mockReturnValue(mockGraphics),
            },
            worldLayer: {
                add: vi.fn(),
                postFX: mockPostFX,
            },
            cameras: {
                main: mockCamera,
            },
            events: {
                once: vi.fn(),
            },
        };

        atmosphericSystem = new AtmosphericSystem(mockScene);
    });

    it('1. setTiltShiftEnabled(true) adds the tilt-shift effect when postFX is enabled', () => {
        expect(mockPostFX.addTiltShift).not.toHaveBeenCalled();

        atmosphericSystem.setTiltShiftEnabled(true);

        expect(mockPostFX.addTiltShift).toHaveBeenCalledTimes(1);
        expect(mockPostFX.addTiltShift).toHaveBeenCalledWith(0.5, 1, 0, 1, 1, 1);
    });

    it('2. isTiltShiftEnabled() reflects current toggle state', () => {
        expect(atmosphericSystem.isTiltShiftEnabled()).toBe(false);

        atmosphericSystem.setTiltShiftEnabled(true);
        expect(atmosphericSystem.isTiltShiftEnabled()).toBe(true);

        atmosphericSystem.setTiltShiftEnabled(false);
        expect(atmosphericSystem.isTiltShiftEnabled()).toBe(false);
    });

    it('3. setTiltShiftBlur(amount) updates user blur setting and effect blurX/blurY when enabled', () => {
        atmosphericSystem.setTiltShiftEnabled(true);
        expect(atmosphericSystem.getTiltShiftBlur()).toBe(1.0);

        atmosphericSystem.setTiltShiftBlur(2.5);
        expect(atmosphericSystem.getTiltShiftBlur()).toBe(2.5);

        // zoom = 1.0, blurFactor = (1 / 1.0) * 2.5 = 2.5
        // blurX = blurY = clamp(2.5 * 1.2, 0, 2.0) = 2.0
        expect(mockTiltShift.blurX).toBeCloseTo(2.0);
        expect(mockTiltShift.blurY).toBeCloseTo(2.0);
    });

    it('4. setTiltShiftEnabled(false) destroys the effect and clears reference', () => {
        atmosphericSystem.setTiltShiftEnabled(true);
        expect(mockPostFX.addTiltShift).toHaveBeenCalledTimes(1);

        atmosphericSystem.setTiltShiftEnabled(false);
        expect(mockTiltShift.destroy).toHaveBeenCalledTimes(1);

        // Calling setTiltShiftBlur should not attempt to update destroyed effect
        mockTiltShift.blurX = -1;
        atmosphericSystem.setTiltShiftBlur(2.0);
        expect(mockTiltShift.blurX).toBe(-1);
    });

    it('5. setPostFXEnabled(false) destroys the tilt-shift effect, and setPostFXEnabled(true) restores it if tiltShiftEnabled was true', () => {
        atmosphericSystem.setTiltShiftEnabled(true);
        expect(mockPostFX.addTiltShift).toHaveBeenCalledTimes(1);

        atmosphericSystem.setPostFXEnabled(false);
        expect(mockTiltShift.destroy).toHaveBeenCalledTimes(1);

        const newMockTiltShift = {
            blurX: 1,
            blurY: 1,
            radius: 0.2,
            destroy: vi.fn(),
        };
        mockPostFX.addTiltShift.mockReturnValue(newMockTiltShift);

        atmosphericSystem.setPostFXEnabled(true);
        expect(mockPostFX.addTiltShift).toHaveBeenCalledTimes(2);
    });

    it('removes bloom, vignette, and colorGrade from worldLayer.postFX while removing tiltShift from camera.postFX', () => {
        const worldPostFX = {
            addBloom: vi.fn().mockReturnValue({ destroy: vi.fn(), strength: 0.04 }),
            addVignette: vi.fn().mockReturnValue({ destroy: vi.fn() }),
            addColorMatrix: vi.fn().mockReturnValue({
                saturate: vi.fn(),
                brightness: vi.fn(),
                multiply: vi.fn(),
                destroy: vi.fn(),
            }),
            remove: vi.fn(),
        };
        const cameraPostFX = {
            addTiltShift: vi.fn().mockReturnValue(mockTiltShift),
            remove: vi.fn(),
        };
        mockScene.worldLayer.postFX = worldPostFX;
        mockScene.cameras.main.postFX = cameraPostFX;

        const system = new AtmosphericSystem(mockScene);
        system.setTiltShiftEnabled(true);
        system.setPostFXEnabled(false);

        expect(worldPostFX.remove).toHaveBeenCalledTimes(3);
        expect(cameraPostFX.remove).toHaveBeenCalledWith(mockTiltShift);
    });

    it('6. Camera zoom scaling updates blur and radius during update()', () => {
        atmosphericSystem.setTiltShiftEnabled(true);

        // Zoom in to 2.0
        mockCamera.zoom = 2.0;
        atmosphericSystem.update(1000, 16.6);

        // zoom = 2.0
        // blurFactor = (1 / 2.0) * 1.0 = 0.5
        // blurX = blurY = clamp(0.5 * 1.2, 0, 2.0) = 0.6
        // radius = clamp(0.35 * 2.0, 0.1, 1.5) = 0.7
        expect(mockTiltShift.blurX).toBeCloseTo(0.6);
        expect(mockTiltShift.blurY).toBeCloseTo(0.6);
        expect(mockTiltShift.radius).toBeCloseTo(0.7);

        // Zoom out to 0.5
        mockCamera.zoom = 0.5;
        atmosphericSystem.update(2000, 16.6);

        // zoom = 0.5
        // blurFactor = (1 / 0.5) * 1.0 = 2.0
        // blurX = blurY = clamp(2.0 * 1.2, 0, 2.0) = 2.0
        // radius = clamp(0.35 * 0.5, 0.1, 1.5) = 0.175
        expect(mockTiltShift.blurX).toBeCloseTo(2.0);
        expect(mockTiltShift.blurY).toBeCloseTo(2.0);
        expect(mockTiltShift.radius).toBeCloseTo(0.175);
    });

    it('7. applySeasonalTint updates seasonal wind multiplier and scales canopy wind sway', () => {
        expect(atmosphericSystem.getSeasonalWindMultiplier()).toBe(1.0);

        atmosphericSystem.applySeasonalTint(Season.SUMMER);
        expect(atmosphericSystem.getSeasonalWindMultiplier()).toBeCloseTo(0.7);
        const summerPeak = Math.max(
            Math.abs(atmosphericSystem.getWindSway(120, 80, 500)),
            Math.abs(atmosphericSystem.getWindSway(120, 80, 1400)),
        );

        atmosphericSystem.applySeasonalTint(Season.WINTER);
        expect(atmosphericSystem.getSeasonalWindMultiplier()).toBeCloseTo(1.6);
        const winterPeak = Math.max(
            Math.abs(atmosphericSystem.getWindSway(120, 80, 500)),
            Math.abs(atmosphericSystem.getWindSway(120, 80, 1400)),
        );

        expect(winterPeak).toBeGreaterThan(summerPeak);
    });
});

describe('AtmosphericSystem - Living City hearth & workshop chimney smoke', () => {
    let mockScene: any;
    let mockCamera: any;
    let spawnedSprites: any[];
    let buildings: any[];

    beforeEach(() => {
        spawnedSprites = [];
        buildings = [];

        const mockPostFX = {
            addBloom: vi.fn().mockReturnValue({ destroy: vi.fn(), strength: 0.04 }),
            addVignette: vi.fn().mockReturnValue({ destroy: vi.fn() }),
            addColorMatrix: vi.fn().mockReturnValue({
                saturate: vi.fn(),
                brightness: vi.fn(),
                multiply: vi.fn(),
                destroy: vi.fn(),
            }),
            remove: vi.fn(),
        };

        mockCamera = {
            zoom: 1.0,
            worldView: { x: 0, y: 0, width: 800, height: 600 },
            postFX: mockPostFX,
        };

        mockScene = {
            textures: {
                exists: vi.fn().mockReturnValue(false),
                createCanvas: vi.fn().mockReturnValue({
                    context: {
                        createRadialGradient: vi.fn().mockReturnValue({ addColorStop: vi.fn() }),
                        fillStyle: '',
                        fillRect: vi.fn(),
                    },
                    refresh: vi.fn(),
                }),
            },
            add: {
                sprite: vi.fn().mockImplementation(() => {
                    const s = createMockSprite();
                    spawnedSprites.push(s);
                    return s;
                }),
                graphics: vi.fn().mockReturnValue({
                    setDepth: vi.fn(),
                    clear: vi.fn(),
                    fillStyle: vi.fn(),
                    fillRect: vi.fn(),
                    destroy: vi.fn(),
                }),
            },
            worldLayer: {
                add: vi.fn(),
                postFX: mockPostFX,
            },
            cameras: {
                main: mockCamera,
            },
            events: {
                once: vi.fn(),
            },
            buildings: {
                getChildren: () => buildings,
            },
        };
    });

    it('emits rising, wind-drifting smoke from healthy in-view hearth buildings and recycles pooled sprites', () => {
        buildings.push(
            createMockBuilding({ type: BuildingType.HOUSE, isoX: 300, isoY: 260 }),
            createMockBuilding({ type: BuildingType.BONFIRE, isoX: 420, isoY: 300 }),
        );
        const system = new AtmosphericSystem(mockScene);

        // Advance enough to emit at least one puff (Spring interval = 270ms)
        system.update(100, 150);
        expect(system.getActiveHearthSmokeCount()).toBe(0);

        system.update(260, 160);
        expect(system.getActiveHearthSmokeCount()).toBe(1);
        expect(system.getHearthSmokePoolSize()).toBe(1);

        const puffSprite = spawnedSprites[0];
        const startX = puffSprite.x;
        const startY = puffSprite.y;

        // Advance simulation: puff should rise (y decreases) and drift downwind (x increases)
        system.update(460, 200);
        expect(puffSprite.y).toBeLessThan(startY);
        expect(puffSprite.x).toBeGreaterThan(startX);
        expect(puffSprite.visible).toBe(true);

        // Advance well past max lifespan (3200ms) with no buildings so puff expires cleanly
        buildings.length = 0;
        for (let t = 660; t <= 4200; t += 200) {
            system.update(t, 200);
        }
        expect(system.getActiveHearthSmokeCount()).toBe(0);
        expect(puffSprite.visible).toBe(false);

        // Re-add building and verify existing pooled sprite is reused without growing pool unnecessarily
        buildings.push(createMockBuilding({ type: BuildingType.HOUSE, isoX: 300, isoY: 260 }));
        system.update(4500, 200);
        system.update(4700, 200);
        expect(system.getActiveHearthSmokeCount()).toBe(1);
        expect(system.getHearthSmokePoolSize()).toBe(1);
    });

    it('skips damaged (<= 50% HP), under-construction, off-screen, and non-hearth buildings', () => {
        buildings.push(
            createMockBuilding({ type: BuildingType.HOUSE, isoX: 300, isoY: 260, hp: 50, maxHp: 100 }),
            createMockBuilding({ type: BuildingType.HOUSE, isoX: 320, isoY: 260, constructionComplete: false }),
            createMockBuilding({ type: BuildingType.HOUSE, isoX: 2500, isoY: 2500 }), // off-screen
            createMockBuilding({ type: BuildingType.FARM, isoX: 350, isoY: 280 }),
            createMockBuilding({ type: BuildingType.WALL, isoX: 380, isoY: 280 }),
            createMockBuilding({ type: BuildingType.SMALL_PARK, isoX: 400, isoY: 280 }),
        );
        const system = new AtmosphericSystem(mockScene);

        for (let t = 0; t < 1200; t += 200) {
            system.update(t, 200);
        }
        expect(system.getActiveHearthSmokeCount()).toBe(0);
        expect(system.getHearthSmokePoolSize()).toBe(0);
    });

    it('enforces the 48-sprite pool cap under heavy settlement density', () => {
        for (let i = 0; i < 20; i++) {
            buildings.push(createMockBuilding({ type: BuildingType.HOUSE, isoX: 100 + i * 25, isoY: 250 }));
        }
        const system = new AtmosphericSystem(mockScene);
        system.applySeasonalTint(Season.WINTER); // fastest 170ms cadence

        // Emit 80 cycles over short steps so many puffs stay alive concurrently
        for (let i = 0; i < 80; i++) {
            system.update(i * 180, 180);
        }
        expect(system.getHearthSmokePoolSize()).toBeLessThanOrEqual(48);
        expect(system.getActiveHearthSmokeCount()).toBeLessThanOrEqual(48);
    });

    it('emits more frequently in WINTER than in SUMMER', () => {
        buildings.push(createMockBuilding({ type: BuildingType.TOWN_CENTER, isoX: 400, isoY: 300 }));

        const winterSystem = new AtmosphericSystem(mockScene);
        winterSystem.applySeasonalTint(Season.WINTER);
        for (let i = 1; i <= 10; i++) {
            winterSystem.update(i * 100, 100);
        }
        const winterActive = winterSystem.getActiveHearthSmokeCount();

        const summerSystem = new AtmosphericSystem(mockScene);
        summerSystem.applySeasonalTint(Season.SUMMER);
        for (let i = 1; i <= 10; i++) {
            summerSystem.update(i * 100, 100);
        }
        const summerActive = summerSystem.getActiveHearthSmokeCount();

        expect(winterActive).toBeGreaterThan(summerActive);
    });

    it('hides puffs when PostFX is disabled or camera zooms out below LOD threshold, and destroys pool on destroy()', () => {
        buildings.push(createMockBuilding({ type: BuildingType.CASTLE, isoX: 400, isoY: 300 }));
        const system = new AtmosphericSystem(mockScene);

        system.update(200, 200);
        system.update(400, 200);
        expect(system.getActiveHearthSmokeCount()).toBe(1);

        // Zoom out below 0.45 LOD threshold -> active puffs hidden
        mockCamera.zoom = 0.35;
        system.update(600, 200);
        expect(system.getActiveHearthSmokeCount()).toBe(0);

        // Zoom back in -> emits again
        mockCamera.zoom = 1.0;
        system.update(900, 200);
        system.update(1100, 200);
        expect(system.getActiveHearthSmokeCount()).toBe(1);

        // Disable PostFX -> hides active puffs
        system.setPostFXEnabled(false);
        expect(system.getActiveHearthSmokeCount()).toBe(0);

        // Destroy -> destroys all pooled sprites and clears pool
        const spritesBeforeDestroy = [...spawnedSprites];
        system.destroy();
        expect(system.getHearthSmokePoolSize()).toBe(0);
        for (const s of spritesBeforeDestroy) {
            expect(s.destroy).toHaveBeenCalled();
        }
    });

    it('emits healthy smoke/steam from Tavern, Bathhouse, and Amphitheater civic buildings', () => {
        buildings.push(
            createMockBuilding({ type: BuildingType.TAVERN, isoX: 250, isoY: 250 }),
            createMockBuilding({ type: BuildingType.BATHHOUSE, isoX: 350, isoY: 260 }),
            createMockBuilding({ type: BuildingType.AMPHITHEATER, isoX: 460, isoY: 280 }),
        );
        const system = new AtmosphericSystem(mockScene);

        for (let i = 1; i <= 6; i++) {
            system.update(i * 200, 200);
        }
        expect(system.getActiveHearthSmokeCount()).toBeGreaterThanOrEqual(3);
        expect(system.getActiveDamageSmokeCount()).toBe(0);
        expect(system.getActiveEmberSparkCount()).toBe(0);
    });

    it('emits pooled dark battle-damage smoke at <= 50% HP, adds rising embers at <= 28% HP, and clears on repair or destroy', () => {
        const damagedHouse = createMockBuilding({ type: BuildingType.HOUSE, isoX: 320, isoY: 260, hp: 45, maxHp: 100 });
        const criticalBarracks = createMockBuilding({ type: BuildingType.BARRACKS, isoX: 460, isoY: 300, hp: 20, maxHp: 100 });
        buildings.push(damagedHouse, criticalBarracks);

        const system = new AtmosphericSystem(mockScene);
        for (let i = 1; i <= 6; i++) {
            system.update(i * 180, 180);
        }

        expect(system.getActiveHearthSmokeCount()).toBe(0);
        expect(system.getActiveDamageSmokeCount()).toBeGreaterThan(0);
        expect(system.getActiveEmberSparkCount()).toBeGreaterThan(0);

        // Zoom out below LOD threshold hides damage smoke & embers
        mockCamera.zoom = 0.35;
        system.update(1400, 180);
        expect(system.getActiveDamageSmokeCount()).toBe(0);
        expect(system.getActiveEmberSparkCount()).toBe(0);

        // Zoom back in & enforce pool caps under heavy raid damage
        mockCamera.zoom = 1.0;
        for (let i = 0; i < 15; i++) {
            buildings.push(createMockBuilding({ type: BuildingType.HOUSE, isoX: 120 + i * 35, isoY: 220, hp: 15, maxHp: 100 }));
        }
        for (let i = 1; i <= 50; i++) {
            system.update(1500 + i * 160, 160);
        }
        expect(system.getDamageSmokePoolSize()).toBeLessThanOrEqual(24);
        expect(system.getEmberSparkPoolSize()).toBeLessThanOrEqual(24);

        // Disable PostFX hides all active damage atmosphere
        system.setPostFXEnabled(false);
        expect(system.getActiveDamageSmokeCount()).toBe(0);
        expect(system.getActiveEmberSparkCount()).toBe(0);

        // Destroy tears down all damage smoke & ember sprites
        const allSprites = [...spawnedSprites];
        system.destroy();
        expect(system.getDamageSmokePoolSize()).toBe(0);
        expect(system.getEmberSparkPoolSize()).toBe(0);
        for (const s of allSprites) {
            expect(s.destroy).toHaveBeenCalled();
        }
    });

    it('emits bounded seasonal weather motes across seasons/dusk, respects zoom/PostFX/stress guards, and destroys cleanly (#556)', () => {
        let currentHour = 12;
        mockScene.dayNightSystem = { getState: () => ({ hour: currentHour }) };
        const system = new AtmosphericSystem(mockScene);

        // Default Spring -> blossoms
        system.update(200, 200);
        expect(system.getCurrentSeasonalMoteMode()).toBe('blossom');
        expect(system.getActiveSeasonalMoteCount()).toBeGreaterThan(0);

        // Summer midday -> pollen; Summer evening -> glowing fireflies
        system.applySeasonalTint(Season.SUMMER);
        system.update(450, 250);
        expect(system.getCurrentSeasonalMoteMode()).toBe('pollen');

        currentHour = 21;
        system.update(700, 250);
        expect(system.getCurrentSeasonalMoteMode()).toBe('firefly');

        // Autumn -> leaves; Winter -> snow (bounded pool <= 36 under sustained updates)
        system.applySeasonalTint(Season.AUTUMN);
        system.update(900, 200);
        expect(system.getCurrentSeasonalMoteMode()).toBe('leaf');

        system.applySeasonalTint(Season.WINTER);
        for (let i = 1; i <= 50; i++) {
            system.update(1000 + i * 150, 150);
        }
        expect(system.getCurrentSeasonalMoteMode()).toBe('snow');
        expect(system.getSeasonalMotePoolSize()).toBeLessThanOrEqual(36);
        expect(system.getActiveSeasonalMoteCount()).toBeGreaterThan(0);

        // Zoom out below LOD threshold hides motes
        mockCamera.zoom = 0.35;
        system.update(9000, 150);
        expect(system.getActiveSeasonalMoteCount()).toBe(0);

        // Zoom back in & stressTestConfig suppresses motes
        mockCamera.zoom = 1.0;
        mockScene.stressTestConfig = { enabled: true };
        system.update(9200, 200);
        expect(system.getActiveSeasonalMoteCount()).toBe(0);
        mockScene.stressTestConfig = undefined;

        // Resume and then disable PostFX -> hides motes
        system.update(9400, 200);
        expect(system.getActiveSeasonalMoteCount()).toBeGreaterThan(0);
        system.setPostFXEnabled(false);
        expect(system.getActiveSeasonalMoteCount()).toBe(0);

        // Destroy cleans up all pooled sprites
        const allSprites = [...spawnedSprites];
        system.destroy();
        expect(system.getSeasonalMotePoolSize()).toBe(0);
        for (const s of allSprites) {
            expect(s.destroy).toHaveBeenCalled();
        }
    });

    it('modulates hearth chimney smoke cadence faster at evening/night than Summer midday (#556)', () => {
        buildings.push(createMockBuilding({ type: BuildingType.HOUSE, isoX: 300, isoY: 260 }));

        const middayScene = {
            ...mockScene,
            dayNightSystem: { getState: () => ({ hour: 13 }) },
        };
        const nightScene = {
            ...mockScene,
            dayNightSystem: { getState: () => ({ hour: 21 }) },
        };

        const middaySys = new AtmosphericSystem(middayScene as any);
        const nightSys = new AtmosphericSystem(nightScene as any);
        middaySys.applySeasonalTint(Season.SUMMER);
        nightSys.applySeasonalTint(Season.SUMMER);

        // Summer midday interval ~403ms vs Summer night interval ~295ms:
        // At 320ms elapsed, night hearth has emitted a puff while midday hearth has not yet
        middaySys.update(160, 160);
        middaySys.update(320, 160);
        nightSys.update(160, 160);
        nightSys.update(320, 160);

        expect(nightSys.getActiveHearthSmokeCount()).toBe(1);
        expect(middaySys.getActiveHearthSmokeCount()).toBe(0);

        middaySys.destroy();
        nightSys.destroy();
    });

    it('modulates hearth smoke cadence, scale, and tint warmth by settlement prosperity and diurnal hour (#591)', () => {
        buildings.push(createMockBuilding({ type: BuildingType.HOUSE, isoX: 300, isoY: 260 }));

        const thrivingSprites: any[] = [];
        const strainedSprites: any[] = [];

        const thrivingScene = {
            ...mockScene,
            happiness: 88,
            dayNightSystem: { getState: () => ({ hour: 19.5 }) },
            add: {
                ...mockScene.add,
                sprite: vi.fn().mockImplementation(() => {
                    const s = createMockSprite();
                    thrivingSprites.push(s);
                    return s;
                }),
            },
        };
        const strainedScene = {
            ...mockScene,
            happiness: 25,
            dayNightSystem: { getState: () => ({ hour: 23.0 }) },
            add: {
                ...mockScene.add,
                sprite: vi.fn().mockImplementation(() => {
                    const s = createMockSprite();
                    strainedSprites.push(s);
                    return s;
                }),
            },
        };

        const thrivingSys = new AtmosphericSystem(thrivingScene as any);
        const strainedSys = new AtmosphericSystem(strainedScene as any);

        // Advance 250ms: thriving evening Spring (~188ms interval) has emitted while strained night (~310ms) has not
        thrivingSys.update(125, 125);
        thrivingSys.update(250, 125);
        strainedSys.update(125, 125);
        strainedSys.update(250, 125);

        expect(thrivingSys.getActiveHearthSmokeCount()).toBe(1);
        expect(strainedSys.getActiveHearthSmokeCount()).toBe(0);

        // Advance further so strained emits too, then compare hearth puff scale & warm-vs-cool tint
        strainedSys.update(420, 170);
        expect(strainedSys.getActiveHearthSmokeCount()).toBe(1);

        const thrivingHearth = thrivingSprites.find((s) => s.setTint.mock.calls.length > 0 && s.scaleX > 0.35);
        const strainedHearth = strainedSprites.find((s) => s.setTint.mock.calls.length > 0 && s.scaleX < 0.35);
        expect(thrivingHearth).toBeDefined();
        expect(strainedHearth).toBeDefined();
        expect(thrivingHearth.scaleX).toBeGreaterThan(strainedHearth.scaleX);
        expect(thrivingHearth.tint).not.toBe(strainedHearth.tint);

        const thrivingRed = (thrivingHearth.tint >> 16) & 0xff;
        const strainedRed = (strainedHearth.tint >> 16) & 0xff;
        expect(thrivingRed).toBeGreaterThan(strainedRed);

        thrivingSys.destroy();
        strainedSys.destroy();
    });

    it('dampens peaceful hearth smoke during an active district raid and suppresses hearths under stressTestConfig (#591)', () => {
        buildings.push(createMockBuilding({ type: BuildingType.HOUSE, isoX: 300, isoY: 260 }));

        const peacefulScene = {
            ...mockScene,
            happiness: 60,
            emergentDistrictSystem: { getDistricts: () => [{ status: 'thriving' }] },
        };
        const raidedScene = {
            ...mockScene,
            happiness: 60,
            emergentDistrictSystem: { getDistricts: () => [{ status: 'under_attack' }] },
        };

        const peacefulSys = new AtmosphericSystem(peacefulScene as any);
        const raidedSys = new AtmosphericSystem(raidedScene as any);

        // Spring neutral = 270ms vs Spring under_attack = 392ms
        peacefulSys.update(150, 150);
        peacefulSys.update(300, 150);
        raidedSys.update(150, 150);
        raidedSys.update(300, 150);

        expect(peacefulSys.getActiveHearthSmokeCount()).toBe(1);
        expect(raidedSys.getActiveHearthSmokeCount()).toBe(0);

        // Enabling stressTestConfig hides active hearth smoke immediately
        (peacefulScene as any).stressTestConfig = { enabled: true };
        peacefulSys.update(450, 150);
        expect(peacefulSys.getActiveHearthSmokeCount()).toBe(0);

        peacefulSys.destroy();
        raidedSys.destroy();
    });

    it('collects hearth and damage smoke candidates in a single buildings.getChildren() pass per frame', () => {
        const getChildrenSpy = vi.fn(() => buildings);
        mockScene.buildings = { getChildren: getChildrenSpy };
        buildings.push(
            createMockBuilding({ type: BuildingType.HOUSE, isoX: 300, isoY: 260, hp: 100, maxHp: 100 }),
            createMockBuilding({ type: BuildingType.BARRACKS, isoX: 440, isoY: 300, hp: 20, maxHp: 100 }),
        );

        const system = new AtmosphericSystem(mockScene);
        system.applySeasonalTint(Season.WINTER); // hearth interval = 170ms; damage = 160ms; ember = 140ms

        // Single 200ms step triggers hearth smoke, damage smoke, AND ember spark emission in one frame
        system.update(200, 200);

        expect(getChildrenSpy).toHaveBeenCalledTimes(1);
        expect(system.getActiveHearthSmokeCount()).toBe(1);
        expect(system.getActiveDamageSmokeCount()).toBe(1);
        expect(system.getActiveEmberSparkCount()).toBe(1);

        // Next short frame below all emission thresholds does not scan buildings at all
        system.update(216, 16);
        expect(getChildrenSpy).toHaveBeenCalledTimes(1);

        system.destroy();
    });

    it('suppresses damage smoke and ember sparks under stressTestConfig without redundant hide churn', () => {
        buildings.push(
            createMockBuilding({ type: BuildingType.BARRACKS, isoX: 400, isoY: 280, hp: 15, maxHp: 100 }),
        );

        const system = new AtmosphericSystem(mockScene);
        system.update(200, 200);
        expect(system.getActiveDamageSmokeCount()).toBe(1);
        expect(system.getActiveEmberSparkCount()).toBe(1);

        // Enabling stressTestConfig hides both damage smoke and ember sparks immediately
        mockScene.stressTestConfig = { enabled: true };
        system.update(400, 200);
        expect(system.getActiveDamageSmokeCount()).toBe(0);
        expect(system.getActiveEmberSparkCount()).toBe(0);

        for (const s of spawnedSprites) {
            s.setVisible.mockClear();
        }
        // Subsequent stress-test frames must not re-toggle sprite visibility
        system.update(600, 200);
        system.update(800, 200);
        for (const s of spawnedSprites) {
            expect(s.setVisible).not.toHaveBeenCalled();
        }

        system.destroy();
    });

    it('destroy() detaches bloom/vignette/colorGrade from worldLayer.postFX and tiltShift from camera.postFX', () => {
        const mockTiltShift = { blurX: 1, blurY: 1, radius: 0.2, destroy: vi.fn() };
        const worldPostFX = {
            addBloom: vi.fn().mockReturnValue({ destroy: vi.fn(), active: true, strength: 1.1 }),
            addVignette: vi.fn().mockReturnValue({ destroy: vi.fn() }),
            addColorMatrix: vi.fn().mockReturnValue({
                saturate: vi.fn(),
                brightness: vi.fn(),
                multiply: vi.fn(),
                destroy: vi.fn(),
            }),
            remove: vi.fn(),
        };
        const cameraPostFX = {
            addTiltShift: vi.fn().mockReturnValue(mockTiltShift),
            remove: vi.fn(),
        };
        const seasonalGraphics = {
            setDepth: vi.fn(),
            clear: vi.fn(),
            fillStyle: vi.fn(),
            fillRect: vi.fn(),
            destroy: vi.fn(),
        };
        mockScene.worldLayer.postFX = worldPostFX;
        mockScene.cameras.main.postFX = cameraPostFX;
        mockScene.add.graphics = vi.fn().mockReturnValue(seasonalGraphics);

        const system = new AtmosphericSystem(mockScene);
        system.setTiltShiftEnabled(true);
        system.destroy();

        expect(worldPostFX.remove).toHaveBeenCalledTimes(3);
        expect(cameraPostFX.remove).toHaveBeenCalledWith(mockTiltShift);
        expect(mockTiltShift.destroy).toHaveBeenCalledTimes(1);
        expect(seasonalGraphics.destroy).toHaveBeenCalledTimes(1);
    });

    it('reuses pooled hearth and damage candidate scratch slots across repeated emission frames', () => {
        buildings.push(
            createMockBuilding({ type: BuildingType.HOUSE, isoX: 280, isoY: 240, hp: 100, maxHp: 100 }),
            createMockBuilding({ type: BuildingType.BARRACKS, isoX: 420, isoY: 290, hp: 18, maxHp: 100 }),
        );

        const system = new AtmosphericSystem(mockScene);
        system.applySeasonalTint(Season.WINTER);

        // First emission pass populates pooled scratch slots
        system.update(200, 200);
        const internals = system as unknown as {
            hearthCandidateScratch: unknown[];
            damageCandidateScratch: unknown[];
            hearthCandidateCount: number;
            damageCandidateCount: number;
        };
        expect(internals.hearthCandidateCount).toBe(1);
        expect(internals.damageCandidateCount).toBe(1);
        const firstHearthSlot = internals.hearthCandidateScratch[0];
        const firstDamageSlot = internals.damageCandidateScratch[0];

        // Subsequent emission passes reuse the exact same slot objects in place
        system.update(400, 200);
        expect(internals.hearthCandidateCount).toBe(1);
        expect(internals.damageCandidateCount).toBe(1);
        expect(internals.hearthCandidateScratch[0]).toBe(firstHearthSlot);
        expect(internals.damageCandidateScratch[0]).toBe(firstDamageSlot);

        system.destroy();
    });

    it('SHUTDOWN runs full idempotent teardown and post-destroy calls are safe no-ops', () => {
        let shutdownHandler: (() => void) | undefined;
        let shutdownCtx: unknown;
        const offSpy = vi.fn();
        mockScene.events = {
            once: vi.fn((event: string, fn: () => void, ctx?: unknown) => {
                if (event === 'shutdown') {
                    shutdownHandler = fn;
                    shutdownCtx = ctx;
                }
            }),
            off: offSpy,
        };

        const mockTiltShift = { blurX: 1, blurY: 1, radius: 0.2, destroy: vi.fn() };
        const bloomFx = { destroy: vi.fn(), active: true, strength: 1.1, blurStrength: 1.0, offsetX: 1.25, offsetY: 1.25 };
        const vignetteFx = { destroy: vi.fn() };
        const colorGradeFx = { saturate: vi.fn(), brightness: vi.fn(), multiply: vi.fn(), destroy: vi.fn() };
        const worldPostFX = {
            addBloom: vi.fn().mockReturnValue(bloomFx),
            addVignette: vi.fn().mockReturnValue(vignetteFx),
            addColorMatrix: vi.fn().mockReturnValue(colorGradeFx),
            remove: vi.fn(),
        };
        const cameraPostFX = {
            addTiltShift: vi.fn().mockReturnValue(mockTiltShift),
            remove: vi.fn(),
        };
        const seasonalGraphics = {
            setDepth: vi.fn(),
            clear: vi.fn(),
            fillStyle: vi.fn(),
            fillRect: vi.fn(),
            destroy: vi.fn(),
        };
        mockScene.worldLayer.postFX = worldPostFX;
        mockScene.cameras.main.postFX = cameraPostFX;
        mockScene.add.graphics = vi.fn().mockReturnValue(seasonalGraphics);

        buildings.push(
            createMockBuilding({ type: BuildingType.HOUSE, isoX: 260, isoY: 220, hp: 100, maxHp: 100 }),
        );

        const system = new AtmosphericSystem(mockScene);
        system.setTiltShiftEnabled(true);
        system.update(200, 200);
        system.update(400, 200);
        expect(system.getActiveHearthSmokeCount()).toBe(1);
        expect(shutdownHandler).toBeDefined();

        // Trigger scene SHUTDOWN
        shutdownHandler!.call(shutdownCtx);
        expect(worldPostFX.remove).toHaveBeenCalledTimes(3);
        expect(bloomFx.destroy).toHaveBeenCalledTimes(1);
        expect(vignetteFx.destroy).toHaveBeenCalledTimes(1);
        expect(colorGradeFx.destroy).toHaveBeenCalledTimes(1);
        expect(cameraPostFX.remove).toHaveBeenCalledWith(mockTiltShift);
        expect(mockTiltShift.destroy).toHaveBeenCalledTimes(1);
        expect(seasonalGraphics.destroy).toHaveBeenCalledTimes(1);
        expect(system.getActiveHearthSmokeCount()).toBe(0);
        expect(offSpy).toHaveBeenCalledWith('shutdown', expect.any(Function), system);

        // Repeat destroy() is idempotent
        system.destroy();
        expect(seasonalGraphics.destroy).toHaveBeenCalledTimes(1);
        expect(bloomFx.destroy).toHaveBeenCalledTimes(1);

        // Post-destroy update/setters are safe no-ops
        seasonalGraphics.clear.mockClear();
        worldPostFX.addBloom.mockClear();
        cameraPostFX.addTiltShift.mockClear();
        system.update(600, 300);
        system.setPostFXEnabled(true);
        system.setTiltShiftEnabled(true);
        system.setBloomIntensity(2.0);
        expect(seasonalGraphics.clear).not.toHaveBeenCalled();
        expect(worldPostFX.addBloom).not.toHaveBeenCalled();
        expect(cameraPostFX.addTiltShift).not.toHaveBeenCalled();
        expect(system.getActiveHearthSmokeCount()).toBe(0);
    });

    it('zero-allocation bloom and hearth cadence helpers match standard resolvers across inputs', () => {
        const bloomOut = { active: false, strength: 0, blurStrength: BLOOM_BLUR_STRENGTH, offsetX: 0, offsetY: 0 };
        for (const [mult, zoom, timeMs, preset] of [
            [0, 1.0, 500, 'high'],
            [1.0, 0.75, 1234, 'medium'],
            [2.4, 1.8, undefined, 'low'],
        ] as const) {
            const expected = resolveBloomParameters({ userMultiplier: mult, zoom, timeMs, preset });
            const actual = resolveBloomParametersInto(mult, zoom, timeMs, preset, bloomOut);
            expect(actual).toBe(bloomOut);
            expect(actual).toEqual(expected);
        }

        const cadenceOut = { intervalMs: 0, alphaMult: 0 };
        for (const [season, hour, happiness, underAttack] of [
            [Season.SPRING, undefined, undefined, 0],
            [Season.SUMMER, 13.0, 82, 0],
            [Season.AUTUMN, 20.5, 35, 1],
            [Season.WINTER, 3.0, 60, 2],
        ] as const) {
            const expected = resolveDiurnalHearthCadence(season, hour, happiness, underAttack);
            const actual = resolveDiurnalHearthCadenceInto(season, hour, happiness, underAttack, cadenceOut);
            expect(actual).toBe(cadenceOut);
            expect(actual).toEqual(expected);
        }
    });
});

describe('AtmosphericSystem - PostFX dedup, pre-cull, and lifecycle hardening', () => {
    function createHardeningScene(overrides?: {
        existingTextures?: Set<string>;
        buildings?: any[];
        getHeightAt?: ReturnType<typeof vi.fn>;
        includeSetBlendMode?: boolean;
    }) {
        const existingTextures = overrides?.existingTextures ?? new Set<string>();
        const buildings = overrides?.buildings ?? [];
        const getHeightAt = overrides?.getHeightAt ?? vi.fn(() => 0.4);
        const createdSprites: any[] = [];
        const bloomFx = { destroy: vi.fn(), active: true, strength: 1.1, blurStrength: 1.0, offsetX: 1.25, offsetY: 1.25 };
        const vignetteFx = { destroy: vi.fn() };
        const colorGradeFx = { saturate: vi.fn(), brightness: vi.fn(), multiply: vi.fn(), destroy: vi.fn() };
        const tiltShiftFx = { blurX: 1, blurY: 1, radius: 0.2, destroy: vi.fn() };

        const worldPostFX = {
            addBloom: vi.fn(() => ({ ...bloomFx, destroy: vi.fn() })),
            addVignette: vi.fn(() => ({ ...vignetteFx, destroy: vi.fn() })),
            addColorMatrix: vi.fn(() => ({ ...colorGradeFx, destroy: vi.fn() })),
            remove: vi.fn(),
        };
        const cameraPostFX = {
            addTiltShift: vi.fn(() => ({ ...tiltShiftFx, destroy: vi.fn() })),
            remove: vi.fn(),
        };
        const seasonalGraphics = {
            setDepth: vi.fn(),
            clear: vi.fn(),
            fillStyle: vi.fn(),
            fillRect: vi.fn(),
            destroy: vi.fn(),
        };
        const createCanvas = vi.fn(() => ({
            context: {
                createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
                fillRect: vi.fn(),
            },
            refresh: vi.fn(),
        }));

        const scene: any = {
            cameras: {
                main: {
                    zoom: 1.0,
                    worldView: { x: 0, y: 0, width: 800, height: 600 },
                    postFX: cameraPostFX,
                },
            },
            worldLayer: {
                postFX: worldPostFX,
                add: vi.fn(),
            },
            add: {
                graphics: vi.fn(() => seasonalGraphics),
                sprite: vi.fn((x: number, y: number, key: string) => {
                    const sprite = createMockSprite();
                    sprite.x = x;
                    sprite.y = y;
                    sprite.textureKey = key;
                    if (overrides?.includeSetBlendMode) {
                        sprite.setBlendMode = vi.fn((mode: number) => {
                            sprite.blendMode = mode;
                            return sprite;
                        });
                    }
                    createdSprites.push(sprite);
                    return sprite;
                }),
            },
            textures: {
                exists: vi.fn((key: string) => existingTextures.has(key)),
                createCanvas,
            },
            events: {
                once: vi.fn(),
                off: vi.fn(),
            },
            buildings: {
                getChildren: () => buildings,
            },
            terrainSystem: {
                getHeightAt,
            },
        };

        return {
            scene,
            worldPostFX,
            cameraPostFX,
            seasonalGraphics,
            createCanvas,
            getHeightAt,
            createdSprites,
        };
    }

    it('deduplicates PostFX controllers when re-enabling PostFX with a partial controller set', () => {
        const { scene, worldPostFX } = createHardeningScene();
        const system = new AtmosphericSystem(scene);

        expect(worldPostFX.addBloom).toHaveBeenCalledTimes(1);
        expect(worldPostFX.addVignette).toHaveBeenCalledTimes(1);
        expect(worldPostFX.addColorMatrix).toHaveBeenCalledTimes(1);

        // Simulate only vignetteEffect being cleared while bloom + colorGrade remain active
        (system as any).vignetteEffect = null;
        system.setPostFXEnabled(true);

        expect(worldPostFX.addBloom).toHaveBeenCalledTimes(1);
        expect(worldPostFX.addVignette).toHaveBeenCalledTimes(2);
        expect(worldPostFX.addColorMatrix).toHaveBeenCalledTimes(1);
    });

    it('skips creating cloud canvas texture when cloud-puff already exists', () => {
        const existing = new Set<string>(['cloud-puff']);
        const { scene, createCanvas } = createHardeningScene({ existingTextures: existing });

        new AtmosphericSystem(scene);

        const createdKeys = createCanvas.mock.calls.map((call: any[]) => call[0]);
        expect(createdKeys).not.toContain('cloud-puff');
        expect(createdKeys).toContain('hearth-smoke-puff');
        expect(createdKeys).toContain('raid-ember-spark');
        expect(createdKeys).toContain('seasonal-weather-mote');
    });

    it('guards destroyed state on setTiltShiftBlur, setQualityPreset, and applySeasonalTint and sanitizes blur input', () => {
        const { scene, cameraPostFX } = createHardeningScene();
        const system = new AtmosphericSystem(scene);

        // Input sanitization while alive
        system.setTiltShiftBlur(-2.5);
        expect(system.getTiltShiftBlur()).toBe(0);
        system.setTiltShiftBlur(Number.NaN);
        expect(system.getTiltShiftBlur()).toBe(1.0);
        system.setTiltShiftBlur(Number.POSITIVE_INFINITY);
        expect(system.getTiltShiftBlur()).toBe(1.0);
        system.setTiltShiftBlur(1.5);
        expect(system.getTiltShiftBlur()).toBe(1.5);

        // Missing cameras.main does not throw
        system.setTiltShiftEnabled(true);
        const savedCam = scene.cameras.main;
        scene.cameras.main = undefined;
        expect(() => system.setTiltShiftBlur(0.8)).not.toThrow();
        scene.cameras.main = savedCam;

        // Teardown resets internal state and blocks post-destroy setters
        system.destroy();
        cameraPostFX.addTiltShift.mockClear();
        const windBefore = system.getSeasonalWindMultiplier();
        const blurBefore = system.getTiltShiftBlur();

        system.setTiltShiftBlur(2.0);
        system.setQualityPreset('high');
        system.applySeasonalTint(Season.WINTER);

        expect(system.getTiltShiftBlur()).toBe(blurBefore);
        expect(system.getSeasonalWindMultiplier()).toBe(windBefore);
        expect(cameraPostFX.addTiltShift).not.toHaveBeenCalled();

        // Internal scalar/accumulator state is cleanly reset
        expect(Number.isNaN((system as any).prevViewX)).toBe(true);
        expect((system as any).lastTiltShiftZoom).toBeNull();
        expect(Number.isNaN((system as any).lastTiltShiftUserBlur)).toBe(true);
        expect((system as any).seasonalTintDirty).toBe(false);
        expect((system as any).seasonalTintHasDraw).toBe(false);
        expect((system as any).hearthEmitAccumulator).toBe(0);
        expect((system as any).damageSmokeEmitAccumulator).toBe(0);
        expect((system as any).emberEmitAccumulator).toBe(0);
        expect((system as any).seasonalMoteEmitAccumulator).toBe(0);
        expect((system as any).buildingCandidatesCollectedThisFrame).toBe(false);
    });

    it('skips redundant seasonalTint.clear() during camera pans when alpha is transparent', () => {
        const { scene, seasonalGraphics } = createHardeningScene();
        const system = new AtmosphericSystem(scene);

        // Default seasonalTintTarget.alpha is 0 (transparent): panning should not call clear()
        scene.cameras.main.worldView.x = 100;
        system.update(100, 16);
        scene.cameras.main.worldView.x = 250;
        system.update(116, 16);
        expect(seasonalGraphics.clear).not.toHaveBeenCalled();
        expect(seasonalGraphics.fillRect).not.toHaveBeenCalled();

        // Applying winter draws the tint
        system.applySeasonalTint(Season.WINTER);
        for (let i = 0; i < 4; i++) {
            system.update(200 + i * 16, 16);
        }
        expect(seasonalGraphics.fillRect).toHaveBeenCalled();
        expect((system as any).seasonalTintHasDraw).toBe(true);

        // Resetting back to transparent clears once, then stays silent on subsequent pans
        (system as any).seasonalTintTarget.alpha = 0;
        (system as any).seasonalTintCurrent.alpha = 0;
        (system as any).seasonalTintDirty = true;
        seasonalGraphics.clear.mockClear();

        system.update(400, 16);
        expect(seasonalGraphics.clear).toHaveBeenCalledTimes(1);
        expect((system as any).seasonalTintHasDraw).toBe(false);

        scene.cameras.main.worldView.x = 400;
        system.update(416, 16);
        expect(seasonalGraphics.clear).toHaveBeenCalledTimes(1);
    });

    it('horizontally pre-culls off-screen buildings before terrain.getHeightAt and safely applies ember additive blend mode', () => {
        const offscreenNoVisual = {
            x: 2400,
            y: 100, // rawIsoX = 2300, well outside [0 - 96, 800 + 96]
            active: true,
            getData: (key: string) => ({
                def: { type: BuildingType.HOUSE, maxHp: 100 },
                hp: 100,
                maxHp: 100,
                constructionComplete: true,
            }[key]),
        };
        const onscreenCriticalNoVisual = {
            x: 500,
            y: 200, // rawIsoX = 300 (in view), isoY = 350 - lift (in view)
            active: true,
            getData: (key: string) => ({
                def: { type: BuildingType.HOUSE, maxHp: 100 },
                hp: 15,
                maxHp: 100,
                constructionComplete: true,
            }[key]),
        };

        const { scene, getHeightAt, createdSprites } = createHardeningScene({
            buildings: [offscreenNoVisual, onscreenCriticalNoVisual],
            includeSetBlendMode: true,
        });

        const system = new AtmosphericSystem(scene);
        // Advance enough delta to trigger both damage smoke and critical ember spark emission
        system.update(200, 200);

        // Only the horizontally in-view building should query terrain elevation
        expect(getHeightAt).toHaveBeenCalledTimes(1);
        expect(getHeightAt).toHaveBeenCalledWith(500, 200);

        // Ember spark acquires safely even when Phaser.BlendModes is undefined in tests
        expect(system.getActiveEmberSparkCount()).toBe(1);
        const emberSprite = createdSprites.find((s) => s.textureKey === 'raid-ember-spark');
        expect(emberSprite).toBeDefined();
        expect(emberSprite.setBlendMode).toHaveBeenCalledWith(1);
    });

    it('guards non-finite delta/time, camera worldView/zoom, building coordinates, and wind sway inputs', () => {
        const nanVisualBuilding = createMockBuilding({
            type: BuildingType.HOUSE,
            isoX: Number.NaN,
            isoY: 240,
            hp: 100,
            maxHp: 100,
        });
        const nanWorldBuilding = {
            x: Number.NaN,
            y: 200,
            active: true,
            getData: (key: string) => ({
                def: { type: BuildingType.HOUSE, maxHp: 100 },
                hp: 15,
                maxHp: 100,
                constructionComplete: true,
            }[key]),
        };
        const validBuilding = createMockBuilding({
            type: BuildingType.HOUSE,
            isoX: 300,
            isoY: 260,
            hp: 100,
            maxHp: 100,
        });

        const { scene, seasonalGraphics } = createHardeningScene({
            buildings: [nanVisualBuilding, nanWorldBuilding, validBuilding],
        });
        const system = new AtmosphericSystem(scene);
        system.setTiltShiftEnabled(true);
        system.applySeasonalTint(Season.WINTER);

        // Baseline valid update
        system.update(100, 16);
        const clouds = (system as any).clouds as Array<{ x: number; y: number }>;
        const cloudXBefore = clouds.map((c) => c.x);
        const tiltShift = (system as any).tiltShiftEffect as { blurX: number; blurY: number; radius: number };
        const blurBefore = tiltShift.blurX;

        // Non-finite time / delta / negative delta must not poison clouds or accumulators
        system.update(Number.NaN, 16);
        system.update(200, Number.NaN);
        system.update(200, -16);
        expect(clouds.map((c) => c.x)).toEqual(cloudXBefore);
        expect(Number.isFinite((system as any).hearthEmitAccumulator)).toBe(true);

        // Non-finite camera worldView must not thrash seasonalTint redraws
        seasonalGraphics.fillRect.mockClear();
        const savedView = scene.cameras.main.worldView;
        scene.cameras.main.worldView = { x: Number.NaN, y: 0, width: 800, height: 600 };
        system.update(300, 16);
        system.update(316, 16);
        expect(seasonalGraphics.fillRect).not.toHaveBeenCalled();
        scene.cameras.main.worldView = undefined;
        expect(() => system.update(332, 16)).not.toThrow();
        scene.cameras.main.worldView = savedView;

        // Non-finite or non-positive zoom must not poison tiltShift blur/radius
        scene.cameras.main.zoom = Number.NaN;
        system.update(400, 16);
        expect(Number.isFinite(tiltShift.blurX)).toBe(true);
        expect(tiltShift.blurX).toBe(blurBefore);
        scene.cameras.main.zoom = 1.0;

        // Building scan skips NaN buildings cleanly while emitting from the valid building
        system.update(600, 200);
        expect(system.getActiveHearthSmokeCount()).toBe(1);
        expect(system.getActiveDamageSmokeCount()).toBe(0);

        // getWindSway returns 0 on non-finite inputs
        expect(system.getWindSway(Number.NaN, 100, 1000)).toBe(0);
        expect(system.getWindSway(100, Number.POSITIVE_INFINITY, 1000)).toBe(0);
        expect(system.getWindSway(100, 100, Number.NaN)).toBe(0);

        system.destroy();
    });

    it('guards prototype building types, dead/0-hp buildings, invalid seasons/presets, null PostFX targets, and huge cloud deltas', () => {
        const protoBuilding = createMockBuilding({
            type: 'toString' as unknown as BuildingType,
            isoX: 200,
            isoY: 200,
            hp: 100,
            maxHp: 100,
        });
        const deadFlagBuilding = {
            active: true,
            getData: (key: string) => ({
                _dead: true,
                def: { type: BuildingType.HOUSE, maxHp: 100 },
                hp: 100,
                maxHp: 100,
                constructionComplete: true,
                visual: { x: 250, y: 250, depth: 300, visible: true },
            }[key]),
        };
        const zeroMaxHpDeadBuilding = createMockBuilding({
            type: BuildingType.HOUSE,
            isoX: 280,
            isoY: 260,
            hp: 0,
            maxHp: 0,
        });

        const { scene } = createHardeningScene({
            buildings: [protoBuilding, deadFlagBuilding, zeroMaxHpDeadBuilding],
        });
        const system = new AtmosphericSystem(scene);

        // Prototype-keyed building type & dead buildings must emit zero hearth or damage smoke
        system.update(400, 400);
        expect(system.getActiveHearthSmokeCount()).toBe(0);
        expect(system.getActiveDamageSmokeCount()).toBe(0);

        // Invalid season and invalid quality preset are ignored without corrupting state
        system.applySeasonalTint(Season.WINTER);
        const winterWind = system.getSeasonalWindMultiplier();
        system.applySeasonalTint('INVALID_SEASON' as unknown as Season);
        expect(system.getSeasonalWindMultiplier()).toBe(winterWind);
        expect((system as any).currentSeason).toBe(Season.WINTER);

        system.setQualityPreset('low');
        system.setQualityPreset('ultra' as unknown as 'high');
        expect((system as any).qualityPreset).toBe('low');

        // setPostFXEnabled(false) stays safe even if worldLayer and cameras.main.postFX are missing
        const savedWorldLayer = scene.worldLayer;
        const savedPostFX = scene.cameras.main.postFX;
        scene.worldLayer = undefined;
        scene.cameras.main.postFX = undefined;
        expect(() => system.setPostFXEnabled(false)).not.toThrow();
        scene.worldLayer = savedWorldLayer;
        scene.cameras.main.postFX = savedPostFX;

        // Huge background-tab delta is clamped for cloud movement
        system.setPostFXEnabled(true);
        const fakeCloud = { x: 100, y: 100, scaleX: 1, setVisible: vi.fn(), destroy: vi.fn() };
        (system as any).clouds = [fakeCloud];
        system.update(1000, 60_000);
        expect(fakeCloud.x).toBeLessThan(160);

        system.destroy();
    });
});
