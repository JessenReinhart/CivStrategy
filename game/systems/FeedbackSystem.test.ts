/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('phaser', () => ({
    default: {
        Math: {
            Between: (min: number, max: number) => Math.floor((min + max) / 2),
        },
    },
}));

vi.mock('../MainScene', () => ({
    MainScene: class {},
}));

import { FeedbackSystem } from './FeedbackSystem';
import { toIso, toIsoElev } from '../utils/iso';

describe('FeedbackSystem - Elevation-aware visual feedback', () => {
    let mockScene: any;
    let feedbackSystem: FeedbackSystem;
    let addedTexts: any[];
    let addedArcs: any[];
    let addedTweens: any[];

    beforeEach(() => {
        addedTexts = [];
        addedArcs = [];
        addedTweens = [];

        mockScene = {
            events: {
                on: vi.fn(),
                off: vi.fn(),
            },
            add: {
                text: vi.fn().mockImplementation(() => {
                    const obj: any = {
                        x: 0,
                        y: 0,
                        text: '',
                        color: '',
                        active: true,
                        visible: true,
                        alpha: 1,
                        scale: 1,
                        originX: 0,
                        originY: 0,
                        depth: 0,
                        setText(t: string) { obj.text = t; return obj; },
                        setColor(c: string) { obj.color = c; return obj; },
                        setPosition(x: number, y: number) { obj.x = x; obj.y = y; return obj; },
                        setOrigin(ox: number, oy: number = ox) { obj.originX = ox; obj.originY = oy; return obj; },
                        setDepth(d: number) { obj.depth = d; return obj; },
                        setActive(a: boolean) { obj.active = a; return obj; },
                        setVisible(v: boolean) { obj.visible = v; return obj; },
                        setAlpha(a: number) { obj.alpha = a; return obj; },
                        setScale(s: number) { obj.scale = s; return obj; },
                        destroy: vi.fn(),
                    };
                    addedTexts.push(obj);
                    return obj;
                }),
                circle: vi.fn().mockImplementation(() => {
                    const obj: any = {
                        x: 0,
                        y: 0,
                        radius: 0,
                        color: 0,
                        alpha: 1,
                        active: true,
                        visible: true,
                        scaleX: 1,
                        scaleY: 1,
                        depth: 0,
                        setFillStyle(c: number, a: number = 1) { obj.color = c; obj.alpha = a; return obj; },
                        setRadius(r: number) { obj.radius = r; return obj; },
                        setPosition(x: number, y: number) { obj.x = x; obj.y = y; return obj; },
                        setScale(sx: number, sy: number = sx) { obj.scaleX = sx; obj.scaleY = sy; return obj; },
                        setDepth(d: number) { obj.depth = d; return obj; },
                        setActive(a: boolean) { obj.active = a; return obj; },
                        setVisible(v: boolean) { obj.visible = v; return obj; },
                        setAlpha(a: number) { obj.alpha = a; return obj; },
                        destroy: vi.fn(),
                    };
                    addedArcs.push(obj);
                    return obj;
                }),
            },
            tweens: {
                add: vi.fn().mockImplementation((config: any) => {
                    addedTweens.push(config);
                    return config;
                }),
            },
            terrainSystem: {
                getHeightInterpolated: vi.fn().mockReturnValue(0),
            },
            systems: {
                getTerrainSystem: () => mockScene.terrainSystem,
            },
        };

        feedbackSystem = new FeedbackSystem(mockScene);
    });

    it('positions damage numbers elevated according to terrain height', () => {
        const x = 200;
        const y = 300;
        const terrainH = 0.8;
        mockScene.terrainSystem.getHeightInterpolated.mockReturnValue(terrainH);

        feedbackSystem.showDamageNumber(x, y, 45, 'Hack');

        expect(mockScene.terrainSystem.getHeightInterpolated).toHaveBeenCalledWith(x, y);
        expect(addedTexts.length).toBe(1);

        const expectedIso = toIsoElev(x, y, terrainH);
        const flatIso = toIso(x, y);

        // Height lift should elevate the y position (y is smaller) compared to flat iso
        expect(expectedIso.y).toBeLessThan(flatIso.y);

        // Text Y is set to iso.y - 30
        const text = addedTexts[0];
        expect(text.y).toBeCloseTo(expectedIso.y - 30, 1);
        expect(text.text).toBe('-45');
    });

    it('positions floating text with terrain elevation', () => {
        const x = 150;
        const y = 250;
        const terrainH = 0.6;
        mockScene.terrainSystem.getHeightInterpolated.mockReturnValue(terrainH);

        feedbackSystem.showFloatingText(x, y, 'Level Up!', '#ffff00');

        const expectedIso = toIsoElev(x, y, terrainH);
        const text = addedTexts[0];
        expect(text.y).toBeCloseTo(expectedIso.y - 50, 1);
        expect(text.text).toBe('Level Up!');
    });

    it('positions hit sparks with terrain elevation', () => {
        const x = 120;
        const y = 180;
        const terrainH = 0.75;
        mockScene.terrainSystem.getHeightInterpolated.mockReturnValue(terrainH);

        feedbackSystem.showHitSpark(x, y, 'Pierce');

        expect(addedArcs.length).toBe(3);
        const expectedIso = toIsoElev(x, y, terrainH);
        for (const spark of addedArcs) {
            // Spark positions are around iso.x and iso.y with a jitter of [-8, 8]
            expect(Math.abs(spark.x - expectedIso.x)).toBeLessThanOrEqual(10);
            expect(Math.abs(spark.y - expectedIso.y)).toBeLessThanOrEqual(10);
        }
    });

    it('positions hit flash with terrain elevation', () => {
        const x = 100;
        const y = 100;
        const terrainH = 0.5;
        mockScene.terrainSystem.getHeightInterpolated.mockReturnValue(terrainH);

        feedbackSystem.showHitFlash(x, y);

        const expectedIso = toIsoElev(x, y, terrainH);
        const flash = addedArcs[0];
        expect(flash.x).toBeCloseTo(expectedIso.x, 1);
        expect(flash.y).toBeCloseTo(expectedIso.y - 20, 1);
    });

    it('positions death effects (ring and flash) with terrain elevation', () => {
        const x = 80;
        const y = 160;
        const terrainH = 0.9;
        mockScene.terrainSystem.getHeightInterpolated.mockReturnValue(terrainH);

        feedbackSystem.showDeathEffect(x, y, 0xff0000);

        const expectedIso = toIsoElev(x, y, terrainH);
        // Both deathRing and deathFlash are acquired
        expect(addedArcs.length).toBe(2);
        const ring = addedArcs[0];
        const flash = addedArcs[1];
        expect(ring.x).toBeCloseTo(expectedIso.x, 1);
        expect(ring.y).toBeCloseTo(expectedIso.y, 1);
        expect(flash.x).toBeCloseTo(expectedIso.x, 1);
        expect(flash.y).toBeCloseTo(expectedIso.y, 1);
    });

    it('gracefully handles missing terrainSystem by using h = 0', () => {
        mockScene.terrainSystem = undefined;
        const x = 100;
        const y = 100;

        expect(() => {
            feedbackSystem.showDamageNumber(x, y, 20);
        }).not.toThrow();

        const expectedIso = toIsoElev(x, y, 0);
        const text = addedTexts[0];
        expect(text.y).toBeCloseTo(expectedIso.y - 30, 1);
    });
});

describe('FeedbackSystem - located attack alerts', () => {
    // Camera looks at an iso window around the origin; cartesian (0, 0) is on
    // screen, (2000, 2000) is far off screen.
    function makeAlertHarness() {
        const playAttackAlert = vi.fn();
        const updateStats = vi.fn();
        const centerOn = vi.fn();
        const scene: any = {
            events: { on: vi.fn(), off: vi.fn() },
            time: { now: 0 },
            cameras: {
                main: {
                    worldView: { x: -720, y: -450, width: 1440, height: 900, right: 720, bottom: 450 },
                    centerOn,
                },
            },
            proceduralSound: { playAttackAlert },
            economySystem: { updateStats },
        };
        const feedback = new FeedbackSystem(scene);
        const alertNotifications = () => feedback.getNotifications().filter((n) => n.text.includes('under attack'));
        return { scene, feedback, playAttackAlert, updateStats, centerOn, alertNotifications };
    }

    it('raises one danger notification, horn and jump target for an off-screen raid', () => {
        const { feedback, playAttackAlert, updateStats, centerOn, alertNotifications } = makeAlertHarness();

        const alert = feedback.reportPlayerUnderAttack('building', 2000, 2000, 'Farm');

        expect(alert).not.toBeNull();
        expect(alertNotifications()).toHaveLength(1);
        expect(alertNotifications()[0].severity).toBe('danger');
        expect(alertNotifications()[0].text).toContain('Farm is under attack');
        expect(playAttackAlert).toHaveBeenCalledTimes(1);
        // Published to the HUD immediately rather than on the next economy tick.
        expect(updateStats).toHaveBeenCalledTimes(1);

        expect(feedback.jumpToLatestAttackAlert()).toBe(true);
        const iso = toIso(2000, 2000);
        expect(centerOn).toHaveBeenCalledWith(iso.x, iso.y);
    });

    it('stays quiet for fights the player is already watching', () => {
        const { feedback, playAttackAlert, alertNotifications } = makeAlertHarness();

        expect(feedback.reportPlayerUnderAttack('army', 0, 0, 'Pikesman')).toBeNull();
        expect(alertNotifications()).toHaveLength(0);
        expect(playAttackAlert).not.toHaveBeenCalled();
        expect(feedback.jumpToLatestAttackAlert()).toBe(false);
    });

    it('alerts once per engagement, then again if the raid is still going after the cooldown', () => {
        const { scene, feedback, alertNotifications } = makeAlertHarness();

        // A sustained skirmish: many hits per second in one place.
        for (let t = 0; t < 10_000; t += 250) {
            scene.time.now = t;
            feedback.reportPlayerUnderAttack('villager', 2000 + (t % 60), 2000, 'Villager');
        }
        expect(alertNotifications()).toHaveLength(1);

        scene.time.now = 15_500;
        expect(feedback.reportPlayerUnderAttack('villager', 2010, 2000, 'Villager')).not.toBeNull();
        expect(feedback.getActiveAttackPings(15_500)).toHaveLength(1);
    });

    it('does not re-alert a fight the player watched and then panned away from', () => {
        const { scene, feedback, alertNotifications } = makeAlertHarness();
        // Player is looking at the battle.
        scene.cameras.main.worldView = { x: -720, y: 550, width: 1440, height: 900, right: 720, bottom: 1450 };
        expect(feedback.reportPlayerUnderAttack('army', 1000, 1000, 'Pikesman')).toBeNull();

        // Player pans home; the same fight keeps hitting their troops.
        scene.cameras.main.worldView = { x: -720, y: -450, width: 1440, height: 900, right: 720, bottom: 450 };
        scene.time.now = 2_000;
        expect(feedback.reportPlayerUnderAttack('army', 1020, 990, 'Pikesman')).toBeNull();
        expect(alertNotifications()).toHaveLength(0);
    });

    it('spaces out alerts from different fronts and keeps each front pinging on the minimap', () => {
        const { scene, feedback, alertNotifications } = makeAlertHarness();

        expect(feedback.reportPlayerUnderAttack('building', 2000, 2000, 'Farm')).not.toBeNull();
        scene.time.now = 1_000;
        // A second front this soon is held back so notifications do not stack...
        expect(feedback.reportPlayerUnderAttack('building', -2000, 3000, 'Mill')).toBeNull();
        scene.time.now = 4_500;
        // ...but surfaces once the global gap passes.
        const second = feedback.reportPlayerUnderAttack('building', -2000, 3000, 'Mill');
        expect(second?.label).toBe('Mill');
        expect(alertNotifications()).toHaveLength(2);

        const pings = feedback.getActiveAttackPings(4_500);
        expect(pings.map((p) => p.label)).toEqual(['Farm', 'Mill']);
        expect(pings[0].age).toBeGreaterThan(pings[1].age);
        // Pings expire; the jump target is the newest alert.
        expect(feedback.getActiveAttackPings(20_000)).toHaveLength(0);
        expect(feedback.getLatestAttackAlert()?.label).toBe('Mill');
    });

    it('includes the emergent district name in off-screen attack alerts when available', () => {
        const { scene, feedback, alertNotifications } = makeAlertHarness();
        scene.emergentDistrictSystem = {
            getDistrictNameAt: () => 'North Farmlands',
        };
        const districtFeedback = new FeedbackSystem(scene);
        const alert = districtFeedback.reportPlayerUnderAttack('building', 2000, 2000, 'Farm');
        expect(alert).not.toBeNull();
        const notifications = districtFeedback.getNotifications().filter((n) => n.text.includes('under attack'));
        expect(notifications).toHaveLength(1);
        expect(notifications[0].text).toContain('Farm is under attack in North Farmlands!');
        expect(feedback).toBeDefined();
        expect(alertNotifications).toBeDefined();
    });

    it('includes emergent district names in building lifecycle and unit loss notifications when coordinates are inside a district', () => {
        const { scene } = makeAlertHarness();
        scene.emergentDistrictSystem = {
            getDistrictNameAt: (x: number, y: number) => (x >= 1000 && y >= 1000 ? 'Market District' : null),
        };
        const districtFeedback = new FeedbackSystem(scene);

        districtFeedback.notifyBuildingComplete('House', 1200, 1100);
        districtFeedback.notifyBuildingRepaired('Market', 1200, 1100);
        districtFeedback.notifyBuildingDamaged('Barracks', 0.4, 1200, 1100);
        districtFeedback.notifyBuildingDestroyed('Market', 1200, 1100);
        districtFeedback.notifyUnitKilled('Swordsman', true, 1200, 1100);

        // Outside any district (or omitted coordinates) preserves exact baseline wording
        districtFeedback.notifyBuildingComplete('Farm', 100, 100);
        districtFeedback.notifyBuildingDestroyed('Town Center');

        const texts = districtFeedback.getNotifications().map((n) => n.text);
        expect(texts).toEqual([
            'House built in Market District',
            'Market repaired in Market District',
            '⚠️ Barracks in Market District badly damaged (40% HP)',
            '⚠️ Market destroyed in Market District!',
            '💀 Swordsman lost in Market District!',
            'Farm built',
            '⚠️ Town Center destroyed!',
        ]);
    });

    it('still alerts an off-screen building raid right after an on-screen army skirmish nearby', () => {
        const { scene, feedback, alertNotifications } = makeAlertHarness();
        // Player watches an army skirmish at (1000, 1000).
        scene.cameras.main.worldView = { x: -720, y: 550, width: 1440, height: 900, right: 720, bottom: 1450 };
        expect(feedback.reportPlayerUnderAttack('army', 1000, 1000, 'Pikesman')).toBeNull();

        // Player pans away; raiders immediately hit a House within 420px of that skirmish.
        scene.cameras.main.worldView = { x: -720, y: -450, width: 1440, height: 900, right: 720, bottom: 450 };
        scene.time.now = 1_000;
        const alert = feedback.reportPlayerUnderAttack('building', 1080, 1020, 'House');
        expect(alert).not.toBeNull();
        expect(alert?.label).toBe('House');
        expect(alertNotifications()).toHaveLength(1);
        expect(alertNotifications()[0].text).toContain('House is under attack');
    });

    it('attributes alerts and building events to satellite settlements and pairs satellite districts with settlement names', () => {
        const { scene } = makeAlertHarness();
        scene.emergentDistrictSystem = {
            getDistrictNameAt: (x: number) => (x > 2200 ? 'Granary Quarter' : null),
            getRealmOverview: () => ({
                settlements: [
                    {
                        id: 'settlement_west_mine',
                        owner: 0,
                        role: 'mining_settlement',
                        name: 'West Mining Outpost',
                        centroid: { x: 420, y: 1900 },
                        anchor: { x: 420, y: 1900 },
                        radius: 160,
                        buildingCount: 1,
                        militaryGarrison: 0,
                        status: 'connected',
                    },
                    {
                        id: 'settlement_east_farm',
                        owner: 0,
                        role: 'farming_settlement',
                        name: 'Riverwood',
                        centroid: { x: 2400, y: 900 },
                        anchor: { x: 2400, y: 900 },
                        radius: 220,
                        buildingCount: 4,
                        militaryGarrison: 1,
                        status: 'connected',
                    },
                ],
            }),
        };

        const realmFeedback = new FeedbackSystem(scene);
        // Bare satellite mining outpost without a formal district
        realmFeedback.notifyBuildingComplete('Watchtower', 450, 1920);
        // Satellite district paired with its settlement name
        const alert = realmFeedback.reportPlayerUnderAttack('building', 2420, 910, 'Farm');
        expect(alert).not.toBeNull();

        const texts = realmFeedback.getNotifications().map((n) => n.text);
        expect(texts[0]).toBe('Watchtower built in West Mining Outpost');
        expect(texts[1]).toContain('Farm is under attack in Granary Quarter (Riverwood)!');
    });

    it('raises located convoy raid alerts with minimap ping and Backspace jump support', () => {
        const { scene } = makeAlertHarness();
        scene.emergentDistrictSystem = {
            getDistrictNameAt: () => null,
            getRealmOverview: () => ({
                settlements: [
                    {
                        id: 'settlement_north_village',
                        owner: 0,
                        role: 'satellite_village',
                        name: 'North Village',
                        centroid: { x: 2000, y: 2000 },
                        anchor: { x: 2000, y: 2000 },
                        radius: 200,
                        buildingCount: 3,
                        militaryGarrison: 0,
                        status: 'connected',
                    },
                ],
            }),
        };

        const convoyFeedback = new FeedbackSystem(scene);
        const alert = convoyFeedback.notifyConvoyRaided(2050, 2020, 'Grain');
        expect(alert).not.toBeNull();
        expect(alert?.kind).toBe('convoy');
        expect(convoyFeedback.getActiveAttackPings(scene.time.now + 500)).toHaveLength(1);
        expect(convoyFeedback.jumpToLatestAttackAlert()).toBe(true);
        expect(convoyFeedback.getNotifications()[0].text).toContain('Supply convoy (Grain) is under attack in North Village!');
    });

    it('formats seasonal transition bulletins with Living City atmosphere', () => {
        const { feedback } = makeAlertHarness();
        feedback.notifySeasonChanged('Winter');
        feedback.notifySeasonChanged('Spring');
        const texts = feedback.getNotifications().map((n) => n.text);
        expect(texts[0]).toBe('Winter has arrived — farms lie fallow and hearths burn brighter.');
        expect(texts[1]).toBe('Spring has arrived — fields green and herds return.');
    });

    it('attaches world coordinates to located notifications and focuses camera on elevated isometric coordinates', () => {
        const { scene, centerOn } = makeAlertHarness();
        scene.terrainSystem = {
            getHeightInterpolated: vi.fn().mockReturnValue(0.6),
        };
        scene.systems = {
            getTerrainSystem: () => scene.terrainSystem,
        };
        const feedback = new FeedbackSystem(scene);

        feedback.notifyBuildingComplete('Market', 640, 820);
        feedback.notifyBuildingRepaired('Farm', 700, 900);
        feedback.notifyBuildingDamaged('Barracks', 0.3, 1200, 1400);
        feedback.notifyBuildingDestroyed('House', 1300, 1500);
        feedback.notifyUnitKilled('Legionary', true, 1600, 1700);
        feedback.notifyConvoyRaided(2050, 2020, 'Grain');
        const unlocatedId = feedback.addNotification('Winter has arrived', 'info', 4000);

        const all = feedback.getNotifications();
        expect(all[0]).toMatchObject({ x: 640, y: 820 });
        expect(all[1]).toMatchObject({ x: 700, y: 900 });
        expect(all[2]).toMatchObject({ x: 1200, y: 1400 });
        expect(all[3]).toMatchObject({ x: 1300, y: 1500 });
        expect(all[4]).toMatchObject({ x: 1600, y: 1700 });
        expect(all[5]).toMatchObject({ x: 2050, y: 2020 });
        expect(all[6].x).toBeUndefined();
        expect(all[6].y).toBeUndefined();

        expect(feedback.focusNotification(all[5].id)).toBe(true);
        const expectedIso = toIsoElev(2050, 2020, 0.6);
        expect(centerOn).toHaveBeenCalledWith(expectedIso.x, expectedIso.y);

        expect(feedback.focusNotification(unlocatedId)).toBe(false);
        expect(feedback.focusNotification(99999)).toBe(false);
    });
});

describe('FeedbackSystem - VFX culling, zero-alloc pruning, and multi-front alert cycling', () => {
    function makeSceneWithCamera() {
        const addedTexts: any[] = [];
        const addedArcs: any[] = [];
        const addedTweens: any[] = [];
        const centerOn = vi.fn();

        const scene: any = {
            events: { on: vi.fn(), off: vi.fn() },
            time: { now: 0 },
            cameras: {
                main: {
                    worldView: { x: -720, y: -450, width: 1440, height: 900, right: 720, bottom: 450 },
                    centerOn,
                },
            },
            add: {
                text: vi.fn().mockImplementation(() => {
                    const obj: any = {
                        setText: vi.fn().mockReturnThis(),
                        setColor: vi.fn().mockReturnThis(),
                        setPosition: vi.fn().mockReturnThis(),
                        setOrigin: vi.fn().mockReturnThis(),
                        setDepth: vi.fn().mockReturnThis(),
                        setActive: vi.fn().mockReturnThis(),
                        setVisible: vi.fn().mockReturnThis(),
                        setAlpha: vi.fn().mockReturnThis(),
                        setScale: vi.fn().mockReturnThis(),
                        destroy: vi.fn(),
                    };
                    addedTexts.push(obj);
                    return obj;
                }),
                circle: vi.fn().mockImplementation(() => {
                    const obj: any = {
                        setFillStyle: vi.fn().mockReturnThis(),
                        setRadius: vi.fn().mockReturnThis(),
                        setPosition: vi.fn().mockReturnThis(),
                        setScale: vi.fn().mockReturnThis(),
                        setDepth: vi.fn().mockReturnThis(),
                        setActive: vi.fn().mockReturnThis(),
                        setVisible: vi.fn().mockReturnThis(),
                        setAlpha: vi.fn().mockReturnThis(),
                        destroy: vi.fn(),
                    };
                    addedArcs.push(obj);
                    return obj;
                }),
            },
            tweens: {
                add: vi.fn().mockImplementation((cfg: any) => {
                    addedTweens.push(cfg);
                    return cfg;
                }),
            },
            terrainSystem: {
                getHeightInterpolated: vi.fn().mockReturnValue(0.75),
            },
            systems: {
                getTerrainSystem: () => scene.terrainSystem,
            },
            proceduralSound: { playAttackAlert: vi.fn() },
            economySystem: { updateStats: vi.fn() },
        };

        return { scene, feedback: new FeedbackSystem(scene), addedTexts, addedArcs, addedTweens, centerOn };
    }

    it('culls off-screen combat and floating VFX without acquiring pooled objects or spawning tweens', () => {
        const { scene, feedback, addedTexts, addedArcs, addedTweens } = makeSceneWithCamera();

        // Far off-screen coordinates (iso ~(0, 2000) well outside y in [-450, 450])
        feedback.showDamageNumber(2000, 2000, 35, 'Hack');
        feedback.showHitSpark(2000, 2000, 'Pierce');
        feedback.showHitFlash(2000, 2000);
        feedback.showFloatingText(2000, 2000, 'Blocked');
        feedback.showFloatingResource(2000, 2000, 10, 'Wood');
        feedback.showDeathEffect(2000, 2000);

        expect(addedTexts).toHaveLength(0);
        expect(addedArcs).toHaveLength(0);
        expect(addedTweens).toHaveLength(0);
        expect(scene.terrainSystem.getHeightInterpolated).not.toHaveBeenCalled();

        // On-screen coordinates (0, 0) render normally and acquire pooled objects
        feedback.showDamageNumber(0, 0, 25, 'Crush');
        feedback.showHitSpark(0, 0, 'Hack');
        feedback.showHitFlash(0, 0);
        feedback.showFloatingResource(0, 0, 15, 'Gold');
        feedback.showDeathEffect(0, 0);

        expect(addedTexts).toHaveLength(2);
        expect(addedArcs).toHaveLength(6); // 3 sparks + 1 hit flash + 1 death ring + 1 death flash
        expect(addedTweens).toHaveLength(8);
        expect(scene.terrainSystem.getHeightInterpolated).toHaveBeenCalled();
    });

    it('prunes notifications in place without reallocating the backing array on 60Hz updates', () => {
        const { feedback } = makeSceneWithCamera();
        const originalRef = feedback.getNotifications();

        // Empty fast path preserves the same array instance
        feedback.update(16, 16);
        expect(feedback.getNotifications()).toBe(originalRef);

        const nowSpy = vi.spyOn(Date, 'now');
        try {
            nowSpy.mockReturnValue(10_000);
            const firstId = feedback.addNotification('Short', 'info', 1000);
            const secondId = feedback.addNotification('Long', 'warning', 5000);

            // Nothing expired -> same array reference, both preserved
            nowSpy.mockReturnValue(10_500);
            feedback.update(500, 16);
            expect(feedback.getNotifications()).toBe(originalRef);
            expect(feedback.getNotifications().map((n) => n.id)).toEqual([firstId, secondId]);

            // First expired -> compacted in place without replacing array reference
            nowSpy.mockReturnValue(11_500);
            feedback.update(1500, 16);
            expect(feedback.getNotifications()).toBe(originalRef);
            expect(feedback.getNotifications().map((n) => n.id)).toEqual([secondId]);

            // Dismissing also mutates in place
            feedback.dismissNotification(secondId);
            expect(feedback.getNotifications()).toBe(originalRef);
            expect(feedback.getNotifications()).toHaveLength(0);
        } finally {
            nowSpy.mockRestore();
        }
    });

    it('cycles across active multi-front alerts on rapid Backspace presses', () => {
        const { scene, feedback, centerOn } = makeSceneWithCamera();

        // Front 1 raided at t = 0
        scene.time.now = 0;
        expect(feedback.reportPlayerUnderAttack('building', 2000, 2000, 'Farm')).not.toBeNull();
        // Front 2 raided after global gap (t = 4_500)
        scene.time.now = 4_500;
        expect(feedback.reportPlayerUnderAttack('building', -2000, 3000, 'Mill')).not.toBeNull();

        const farmIso = toIsoElev(2000, 2000, 0.75);
        const millIso = toIsoElev(-2000, 3000, 0.75);

        // First press at t = 5_000 -> newest alert (Mill)
        scene.time.now = 5_000;
        expect(feedback.jumpToLatestAttackAlert()).toBe(true);
        expect(centerOn).toHaveBeenLastCalledWith(millIso.x, millIso.y);

        // Rapid second press within 2.5s window -> cycles to Farm
        scene.time.now = 5_600;
        expect(feedback.jumpToLatestAttackAlert()).toBe(true);
        expect(centerOn).toHaveBeenLastCalledWith(farmIso.x, farmIso.y);

        // Rapid third press wraps back to Mill
        scene.time.now = 6_200;
        expect(feedback.jumpToLatestAttackAlert()).toBe(true);
        expect(centerOn).toHaveBeenLastCalledWith(millIso.x, millIso.y);

        // After active pings expire (t = 20_000), Backspace still falls back to latest known alert (Mill)
        scene.time.now = 20_000;
        expect(feedback.jumpToLatestAttackAlert()).toBe(true);
        expect(centerOn).toHaveBeenLastCalledWith(millIso.x, millIso.y);
    });

    it('skips terrain height interpolation once VFX pools reach capacity during large battles', () => {
        const { scene, feedback, addedTexts } = makeSceneWithCamera();

        // Saturate MAX_ACTIVE_TEXT (80)
        for (let i = 0; i < 80; i++) {
            feedback.showDamageNumber(0, 0, 10, 'Hack');
        }
        expect(addedTexts).toHaveLength(80);
        expect(scene.terrainSystem.getHeightInterpolated).toHaveBeenCalledTimes(80);

        // Additional hits while saturated must short-circuit before terrain height lookup
        scene.terrainSystem.getHeightInterpolated.mockClear();
        feedback.showDamageNumber(0, 0, 15, 'Pierce');
        feedback.showDamageNumber(0, 0, 20, 'Crush');
        expect(scene.terrainSystem.getHeightInterpolated).not.toHaveBeenCalled();
        expect(addedTexts).toHaveLength(80);
    });

    it('ignores in-flight tween onComplete releases and new VFX calls after destroy()', () => {
        const { feedback, addedTexts, addedTweens } = makeSceneWithCamera();

        feedback.showDamageNumber(0, 0, 40, 'Hack');
        expect(addedTexts).toHaveLength(1);
        expect(addedTweens).toHaveLength(1);
        const textObj = addedTexts[0];
        textObj.setActive.mockClear();

        feedback.destroy();

        // In-flight tween finishing after destroy must not mutate destroyed display objects
        expect(() => addedTweens[0].onComplete()).not.toThrow();
        expect(textObj.setActive).not.toHaveBeenCalled();

        // New VFX calls after destroy are clean no-ops
        feedback.showDamageNumber(0, 0, 50, 'Hack');
        expect(addedTexts).toHaveLength(1);
    });

    it('auto-destroys on scene SHUTDOWN, clears notifications/alerts, and guards post-destroy calls (#806)', () => {
        const onceListeners = new Map<string, () => void>();
        const { scene, feedback, addedTexts } = makeSceneWithCamera();
        scene.events.once = vi.fn((event: string, fn: () => void) => {
            onceListeners.set(event, fn);
        });
        const wired = new FeedbackSystem(scene);

        // Populate notification, attack alert, and pooled VFX
        wired.addNotification('Raid incoming', 'warning', 5000);
        scene.time.now = 1_000;
        expect(wired.reportPlayerUnderAttack('building', 2000, 2000, 'Farm')).not.toBeNull();
        wired.showDamageNumber(0, 0, 25, 'Hack');
        expect(wired.getNotifications().length).toBeGreaterThan(0);
        expect(wired.getActiveAttackPings(1_500)).toHaveLength(1);
        expect(addedTexts.length).toBeGreaterThan(0);

        const shutdownFn = onceListeners.get('shutdown');
        expect(shutdownFn).toBeDefined();
        shutdownFn!();

        expect(scene.events.off).toHaveBeenCalled();
        expect(wired.getNotifications()).toHaveLength(0);
        expect(wired.getActiveAttackPings(1_500)).toHaveLength(0);
        expect(wired.getLatestAttackAlert()).toBeNull();
        expect(wired.addNotification('After shutdown')).toBe(-1);
        expect(wired.reportPlayerUnderAttack('building', 2500, 2500, 'Mill')).toBeNull();

        feedback.destroy();
    });

    it('reuses active ping array and slot objects across steady-state minimap polls (#806)', () => {
        const { scene, feedback } = makeSceneWithCamera();
        scene.time.now = 1_000;
        expect(feedback.reportPlayerUnderAttack('building', 2000, 2000, 'Farm')).not.toBeNull();

        const firstPoll = feedback.getActiveAttackPings(2_000);
        expect(firstPoll).toHaveLength(1);
        const firstSlot = firstPoll[0];
        expect(firstSlot.age).toBeCloseTo(1_000 / 8_000);

        const secondPoll = feedback.getActiveAttackPings(5_000);
        expect(secondPoll).toBe(firstPoll);
        expect(secondPoll[0]).toBe(firstSlot);
        expect(secondPoll[0].age).toBeCloseTo(4_000 / 8_000);

        // Once expired, returns shared empty sentinel without allocating
        const expired = feedback.getActiveAttackPings(20_000);
        expect(expired).toHaveLength(0);
        expect(feedback.getActiveAttackPings(21_000)).toBe(expired);

        feedback.destroy();
    });

    it('guards non-finite coordinates, amounts, durations, and timestamps, and destroys mid-flight VFX after teardown', () => {
        const { scene, feedback, addedTexts, addedArcs, addedTweens } = makeSceneWithCamera();
        // Remove worldView to verify headless non-finite coordinate guard
        scene.cameras.main.worldView = undefined;

        feedback.showDamageNumber(Number.NaN, 0, 25, 'Hack');
        feedback.showDamageNumber(0, 0, Number.NaN, 'Hack');
        feedback.showHitSpark(Number.POSITIVE_INFINITY, 0, 'Pierce');
        feedback.showHitFlash(0, Number.NaN);
        feedback.showFloatingText(Number.NaN, 0, 'Bad');
        feedback.showFloatingResource(0, 0, Number.NaN, 'Wood');
        feedback.showDeathEffect(Number.NaN, 0);
        expect(addedTexts).toHaveLength(0);
        expect(addedArcs).toHaveLength(0);

        // Non-finite / non-positive duration falls back to 4000ms; hpPercent clamps cleanly
        feedback.addNotification('NaN duration', 'info', Number.NaN);
        feedback.addNotification('Zero duration', 'info', 0);
        feedback.notifyBuildingDamaged('House', Number.NaN);
        feedback.notifyBuildingDamaged('Barracks', 1.75);
        const notes = feedback.getNotifications();
        expect(notes[0].duration).toBe(4000);
        expect(notes[1].duration).toBe(4000);
        expect(notes[2].text).toContain('(0% HP)');
        expect(notes[3].text).toContain('(100% HP)');

        // Non-finite attack alert coordinates and ping timestamps are ignored safely
        expect(feedback.reportPlayerUnderAttack('building', Number.NaN, 100, 'Farm')).toBeNull();
        scene.time.now = 1_000;
        expect(feedback.reportPlayerUnderAttack('building', 2000, 2000, 'Farm')).not.toBeNull();
        expect(feedback.getActiveAttackPings(Number.NaN)).toHaveLength(0);

        // Mid-flight VFX tween completing after destroy() destroys the display object instead of leaking it
        feedback.showDamageNumber(10, 10, 30, 'Hack');
        expect(addedTexts).toHaveLength(1);
        const inflightText = addedTexts[0];
        const inflightTween = addedTweens[addedTweens.length - 1];
        feedback.destroy();
        expect(inflightText.destroy).not.toHaveBeenCalled();
        inflightTween.onComplete();
        expect(inflightText.destroy).toHaveBeenCalledTimes(1);

        // Post-destroy focus/jump calls return false
        expect(feedback.focusLocation(100, 100)).toBe(false);
        expect(feedback.jumpToLatestAttackAlert()).toBe(false);
    });
});
