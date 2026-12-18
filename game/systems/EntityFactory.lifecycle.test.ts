import { describe, expect, it, vi } from 'vitest';

const { MockImage, mockSpriteStacks } = vi.hoisted(() => {
    class HoistedMockImage {
        x: number;
        y: number;
        texture: { key: string };
        originX = 0.5;
        originY = 0.5;
        scaleX = 1;
        scaleY = 1;
        width = 64;
        height = 64;
        setOrigin = vi.fn((ox: number, oy?: number) => {
            this.originX = ox;
            this.originY = oy ?? ox;
            return this;
        });
        setScale = vi.fn((sx: number, sy?: number) => {
            this.scaleX = sx;
            this.scaleY = sy ?? sx;
            return this;
        });
        setBlendMode = vi.fn(() => this);
        setAlpha = vi.fn(() => this);
        setFlipX = vi.fn(() => this);
        setTint = vi.fn(() => this);
        destroy = vi.fn();
        constructor(x: number, y: number, key: string) {
            this.x = x;
            this.y = y;
            this.texture = { key };
        }
    }
    const stacks: Array<{
        destroy: ReturnType<typeof vi.fn>;
        isDestroyed: ReturnType<typeof vi.fn>;
        setSpec: ReturnType<typeof vi.fn>;
        setHeading: ReturnType<typeof vi.fn>;
        setTintOverride: ReturnType<typeof vi.fn>;
    }> = [];
    return { MockImage: HoistedMockImage, mockSpriteStacks: stacks };
});

vi.mock('phaser', () => ({
    default: {
        BlendModes: { ADD: 1 },
        Scenes: { Events: { SHUTDOWN: 'shutdown' } },
        GameObjects: {
            Image: MockImage,
            Events: { DESTROY: 'destroy' },
        },
        Geom: {
            Rectangle: class MockRect {
                static Contains = () => true;
                constructor(public x: number, public y: number, public width: number, public height: number) {}
            },
            Circle: class MockCircle {
                static Contains = () => true;
                constructor(public x: number, public y: number, public radius: number) {}
            },
        },
        Display: {
            Color: {
                IntegerToColor: () => ({ darken: () => ({ color: 0x333333 }) }),
            },
        },
        Math: {
            FloatBetween: () => 1,
        },
    },
}));

vi.mock('../MainScene', () => ({
    MainScene: class {},
}));

vi.mock('./SpriteStackRenderer', () => ({
    createSpriteStack: vi.fn(() => {
        let dead = false;
        const stack = {
            destroy: vi.fn(() => { dead = true; }),
            isDestroyed: vi.fn(() => dead),
            setSpec: vi.fn(),
            setHeading: vi.fn(),
            setTintOverride: vi.fn(),
        };
        mockSpriteStacks.push(stack);
        return stack;
    }),
}));

import { EntityFactory } from './EntityFactory';
import { BuildingType, UnitType } from '../../types';
import { EVENTS } from '../../constants';

function makeContainer() {
    const data = new Map<string, unknown>();
    const list: unknown[] = [];
    const destroyHandlers: Array<() => void> = [];
    const container = {
        list,
        add: vi.fn((item: unknown) => {
            if (Array.isArray(item)) list.push(...item);
            else list.push(item);
            return container;
        }),
        addAt: vi.fn((item: unknown, idx: number) => {
            list.splice(idx, 0, item);
            return container;
        }),
        each: vi.fn((cb: (child: unknown) => void) => {
            for (let i = 0; i < list.length; i++) cb(list[i]);
        }),
        getData: vi.fn((k: string) => data.get(k)),
        setData: vi.fn((k: string, v: unknown) => { data.set(k, v); return container; }),
        setPosition: vi.fn(() => container),
        setDepth: vi.fn(() => container),
        setVisible: vi.fn(() => container),
        setName: vi.fn(() => container),
        getByName: vi.fn(() => null),
        setInteractive: vi.fn(() => container),
        once: vi.fn((event: string, fn: () => void) => {
            if (event === 'destroy') destroyHandlers.push(fn);
            return container;
        }),
        destroy: vi.fn(() => {
            while (destroyHandlers.length > 0) {
                const fn = destroyHandlers.shift()!;
                fn();
            }
        }),
    };
    return container;
}

function makeEntity(x: number, y: number) {
    const data = new Map<string, unknown>();
    const entity = {
        x,
        y,
        active: true,
        body: { setCircle: vi.fn(), setDrag: vi.fn() },
        getData: vi.fn((k: string) => data.get(k)),
        setData: vi.fn((k: string | Record<string, unknown>, v?: unknown) => {
            if (typeof k === 'object') {
                for (const [key, val] of Object.entries(k)) data.set(key, val);
            } else {
                data.set(k, v);
            }
            return entity;
        }),
        setOrigin: vi.fn(() => entity),
        setName: vi.fn(() => entity),
        destroy: vi.fn(() => { entity.active = false; }),
    };
    return entity;
}

function makeMockGraphics() {
    const gfx = {
        clear: vi.fn(() => gfx),
        fillStyle: vi.fn(() => gfx),
        lineStyle: vi.fn(() => gfx),
        beginPath: vi.fn(() => gfx),
        moveTo: vi.fn(() => gfx),
        lineTo: vi.fn(() => gfx),
        closePath: vi.fn(() => gfx),
        fillPath: vi.fn(() => gfx),
        strokePath: vi.fn(() => gfx),
        fillEllipse: vi.fn(() => gfx),
        fillCircle: vi.fn(() => gfx),
        setDepth: vi.fn(() => gfx),
        setVisible: vi.fn(() => gfx),
        destroy: vi.fn(),
    };
    return gfx;
}

function createHarness(options?: { buildingsSpatialHash?: { query: ReturnType<typeof vi.fn>; queryInto?: ReturnType<typeof vi.fn> } }) {
    const buildingsList: unknown[] = [];
    const unitsList: unknown[] = [];
    const uiTexts: Array<{ text: string; destroy: ReturnType<typeof vi.fn> }> = [];
    const createdTweens: Array<{ stop: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> }> = [];
    const eventListeners = new Map<string, Set<(...args: unknown[]) => void>>();

    const events = {
        on: vi.fn((ev: string, fn: (...args: unknown[]) => void) => {
            if (!eventListeners.has(ev)) eventListeners.set(ev, new Set());
            eventListeners.get(ev)!.add(fn);
        }),
        once: vi.fn((ev: string, fn: (...args: unknown[]) => void) => {
            if (!eventListeners.has(ev)) eventListeners.set(ev, new Set());
            eventListeners.get(ev)!.add(fn);
        }),
        off: vi.fn((ev: string, fn: (...args: unknown[]) => void) => {
            eventListeners.get(ev)?.delete(fn);
        }),
        emit: (ev: string, ...args: unknown[]) => {
            for (const fn of [...(eventListeners.get(ev) ?? [])]) fn(...args);
        },
    };

    const unitSpatialHash = {
        insert: vi.fn(),
        remove: vi.fn(),
    };

    const scene = {
        events,
        mapWidth: 4096,
        mapHeight: 4096,
        buildingsSpatialHash: options?.buildingsSpatialHash,
        worldLayer: { add: vi.fn() },
        uiCamera: { ignore: vi.fn() },
        getFactionColor: vi.fn(() => 0x3b82f6),
        physics: { add: { existing: vi.fn() } },
        textures: { exists: vi.fn(() => true) },
        tweens: {
            add: vi.fn(() => {
                const tw = { stop: vi.fn(), destroy: vi.fn() };
                createdTweens.push(tw);
                return tw;
            }),
            killTweensOf: vi.fn(),
        },
        add: {
            rectangle: vi.fn((x: number, y: number) => makeEntity(x, y)),
            circle: vi.fn((x: number, y: number) => makeEntity(x, y)),
            container: vi.fn(() => makeContainer()),
            graphics: vi.fn(() => makeMockGraphics()),
            ellipse: vi.fn(() => ({ setName: vi.fn().mockReturnThis(), destroy: vi.fn() })),
            image: vi.fn((x: number, y: number, key: string) => new MockImage(x, y, key)),
            text: vi.fn((_x: number, _y: number, label: string) => {
                const t = {
                    text: label,
                    setOrigin: vi.fn().mockReturnThis(),
                    setVisible: vi.fn().mockReturnThis(),
                    destroy: vi.fn(),
                };
                uiTexts.push(t);
                return t;
            }),
        },
    };

    const ctx = {
        events,
        scene,
        state: {
            getSnapshot: vi.fn(() => ({
                faction: 'ROMANS',
                enemyFaction: 'VIKINGS',
                population: 5,
                maxPopulation: 20,
                happiness: 80,
            })),
            setPopulation: vi.fn(),
            setMaxPopulation: vi.fn(),
            setHappiness: vi.fn(),
        },
        entities: {
            getBuildings: () => ({
                add: vi.fn((b: unknown) => buildingsList.push(b)),
                getChildren: () => buildingsList,
            }),
            getUnits: () => ({
                add: vi.fn((u: unknown) => unitsList.push(u)),
                getChildren: () => unitsList,
            }),
            getUnitSpatialHash: () => unitSpatialHash,
            getWorldVisuals: () => ({ add: vi.fn() }),
            getUiGroup: () => ({ add: vi.fn() }),
        },
        systems: {
            getPathfinder: () => ({ markGrid: vi.fn(), isBlocked: () => false }),
            getTerrainSystem: () => ({
                getHeightAt: () => 0,
                getHeightInterpolated: () => 0,
                getBiomeLabel: () => 'Grassland',
            }),
            getResearchManager: () => ({
                getSnapshot: () => ({ buildingHpMult: 1, armorAdd: 0 }),
            }),
            getFeedbackSystem: () => ({
                showDamageNumber: vi.fn(),
                showHitSpark: vi.fn(),
                notifyBuildingDamaged: vi.fn(),
                notifyBuildingDestroyed: vi.fn(),
                notifyUnitKilled: vi.fn(),
                showDeathEffect: vi.fn(),
                showFloatingText: vi.fn(),
                reportPlayerUnderAttack: vi.fn(),
            }),
            getProceduralSound: () => ({
                playDeath: vi.fn(),
                playDemolition: vi.fn(),
            }),
            getSquadSystem: () => ({
                createSquad: vi.fn(),
                destroySquad: vi.fn(),
            }),
            getBuildingManager: () => ({
                emitExplosionParticles: vi.fn(),
                releaseAssignedWorker: vi.fn(),
                refundQueuedTraining: vi.fn(),
                releaseGarrisonedUnits: vi.fn(),
                markTerritoryDirty: vi.fn(),
            }),
            getEconomySystem: () => ({ updateStats: vi.fn() }),
            getInputManager: () => ({ selectedBuilding: null, deselectBuilding: vi.fn() }),
        },
    };

    const factory = new EntityFactory(ctx as never);
    return { factory, ctx, buildingsList, unitsList, uiTexts, createdTweens, eventListeners, unitSpatialHash };
}

describe('EntityFactory lifecycle, leak fixes, and localized wall queries (#844)', () => {
    it('destroys vacantIcon, noResIcon, glowTween, and glowOverlays when a building visual is destroyed and snapshots images in startGlowEffect()', () => {
        const { factory, uiTexts, createdTweens } = createHarness();
        const camp = factory.spawnBuilding(BuildingType.LUMBER_CAMP, 200, 200, 0) as unknown as {
            visual: ReturnType<typeof makeContainer>;
            setSelected: (sel: boolean) => void;
        };

        // Lumber camp spawns both vacantIcon and noResIcon in uiGroup
        expect(uiTexts).toHaveLength(2);

        // Select building -> startGlowEffect must snapshot existing images and create exactly 1 overlay (not re-visit the appended overlay)
        camp.setSelected(true);
        const overlays = camp.visual.getData('glowOverlays') as InstanceType<typeof MockImage>[];
        expect(overlays).toHaveLength(1);
        expect(createdTweens).toHaveLength(1);

        // Destroy visual (as BuildingManager.demolishBuilding does) -> cleans up icons + glowTween + overlays
        camp.visual.destroy();
        expect(uiTexts[0].destroy).toHaveBeenCalledTimes(1);
        expect(uiTexts[1].destroy).toHaveBeenCalledTimes(1);
        expect(createdTweens[0].stop).toHaveBeenCalledTimes(1);
        expect(createdTweens[0].destroy).toHaveBeenCalledTimes(1);
        expect(overlays[0].destroy).toHaveBeenCalledTimes(1);
    });

    it('destroys single-unit siege vehicleStack and removes dead unit from unitSpatialHash on combat death', () => {
        mockSpriteStacks.length = 0;
        const { factory, unitSpatialHash } = createHarness();
        const ram = factory.spawnUnit(UnitType.RAM, 300, 300, 0) as unknown as {
            takeDamage: (amount: number) => void;
            visual: ReturnType<typeof makeContainer>;
        };

        expect(unitSpatialHash.insert).toHaveBeenCalledWith(ram);
        expect(mockSpriteStacks).toHaveLength(1);

        // Kill the ram in combat
        ram.takeDamage(99999);
        expect(unitSpatialHash.remove).toHaveBeenCalledWith(ram);
        expect(mockSpriteStacks[0].destroy).toHaveBeenCalledTimes(1);
    });

    it('uses localized buildingsSpatialHash.queryInto() for wall placement & refreshWallsNear() and clears scratch', () => {
        mockSpriteStacks.length = 0;
        const wallQuery = vi.fn();
        const wallQueryInto = vi.fn((_x: number, _y: number, _r: number, out: unknown[]) => {
            for (const b of harness.buildingsList) out.push(b);
            return out;
        });

        const harness = createHarness({
            buildingsSpatialHash: { query: wallQuery, queryInto: wallQueryInto },
        });

        const wallA = harness.factory.spawnBuilding(BuildingType.WALL, 100, 100, 0) as unknown as {
            getData: (k: string) => unknown;
            visual: ReturnType<typeof makeContainer>;
        };
        const wallB = harness.factory.spawnBuilding(BuildingType.WALL, 116, 100, 0) as unknown as {
            getData: (k: string) => unknown;
            visual: ReturnType<typeof makeContainer>;
        };

        // Only 1 localized spatial query per spawned wall (not 2 full scans), using queryInto rather than query
        expect(wallQuery).not.toHaveBeenCalled();
        expect(wallQueryInto).toHaveBeenCalledTimes(2);
        expect(wallA.getData('wallShape')).toBe('end');
        expect(wallB.getData('wallShape')).toBe('end');
        expect((harness.factory as unknown as { wallQueryScratch: unknown[] }).wallQueryScratch).toHaveLength(0);

        // Destroying wallB visual destroys its wallStack cleanly
        wallB.visual.destroy();
        expect(mockSpriteStacks[1].destroy).toHaveBeenCalledTimes(1);
    });

    it('unsubscribes age-advance and shutdown listeners idempotently on SHUTDOWN / destroy()', () => {
        const { factory, ctx, eventListeners } = createHarness();
        expect(eventListeners.get(EVENTS.AGE_ADVANCED)?.size).toBe(1);
        expect(eventListeners.get(EVENTS.AI_AGE_ADVANCED)?.size).toBe(1);

        ctx.events.emit('shutdown');
        factory.destroy();

        expect(eventListeners.get(EVENTS.AGE_ADVANCED)?.size).toBe(0);
        expect(eventListeners.get(EVENTS.AI_AGE_ADVANCED)?.size).toBe(0);
        expect(eventListeners.get('shutdown')?.size).toBe(0);
    });
});
