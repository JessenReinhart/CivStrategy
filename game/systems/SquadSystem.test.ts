/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SquadSystem, SoldierState, computeSquadTargetCount } from './SquadSystem';
import { UnitType, UnitState, GameUnit, SoldierSteeringMode, FormationType } from '../../types';
import { toIsoElev } from '../utils/iso';
import { UNIT_STATS } from '../../constants';

// Mock Phaser math and utilities
vi.mock('phaser', () => {
    class MockVector2 {
        x: number;
        y: number;
        constructor(x = 0, y = 0) {
            this.x = x;
            this.y = y;
        }
    }

    return {
        default: {
            Scenes: {
                Events: {
                    SHUTDOWN: 'shutdown',
                },
            },
            Math: {
                Vector2: MockVector2,
                Linear: (a: number, b: number, t: number) => a + (b - a) * t,
                Angle: {
                    Between: (x1: number, y1: number, x2: number, y2: number) => Math.atan2(y2 - y1, x2 - x1),
                    RotateTo: (current: number, target: number, step: number) => {
                        let diff = (target - current) % (Math.PI * 2);
                        if (diff < -Math.PI) diff += Math.PI * 2;
                        if (diff > Math.PI) diff -= Math.PI * 2;
                        if (Math.abs(diff) <= step) return target;
                        return current + Math.sign(diff) * step;
                    },
                },
            },
        },
    };
});

function createMockSprite() {
    const sprite = {
        x: 0,
        y: 0,
        flipX: false,
        visible: true,
        active: true,
        texture: { key: 'unit_pikesman' },
        setPosition: vi.fn((x: number, y: number) => {
            sprite.x = x;
            sprite.y = y;
            return sprite;
        }),
        setFlipX: vi.fn((flipped: boolean) => {
            sprite.flipX = flipped;
            return sprite;
        }),
        setVisible: vi.fn((v: boolean) => {
            sprite.visible = v;
            return sprite;
        }),
        setActive: vi.fn((a: boolean) => {
            sprite.active = a;
            return sprite;
        }),
        isTinted: false,
        clearTint: vi.fn(() => sprite),
        setOrigin: vi.fn(() => sprite),
        setScale: vi.fn(() => sprite),
        destroy: vi.fn(),
    };
    return sprite;
}

function createMockGraphics() {
    return {
        clear: vi.fn(),
        lineStyle: vi.fn(),
        fillStyle: vi.fn(),
        strokeEllipse: vi.fn(),
        fillCircle: vi.fn(),
        fillRect: vi.fn(),
        fillEllipse: vi.fn(),
    };
}

function createMockContainer() {
    const children: any[] = [];
    const container = {
        x: 0,
        y: 0,
        depth: 0,
        visible: true,
        length: 0,
        setPosition: vi.fn((x: number, y: number) => {
            container.x = x;
            container.y = y;
            return container;
        }),
        setDepth: vi.fn((d: number) => {
            container.depth = d;
            return container;
        }),
        setVisible: vi.fn((v: boolean) => {
            container.visible = v;
            return container;
        }),
        add: vi.fn((child: any) => {
            children.push(child);
            container.length = children.length;
            return container;
        }),
        remove: vi.fn((child: any) => {
            const idx = children.indexOf(child);
            if (idx >= 0) children.splice(idx, 1);
            container.length = children.length;
            return container;
        }),
        getAt: vi.fn((idx: number) => children[idx]),
        destroy: vi.fn(),
    };
    return container;
}

function createMockBlitter() {
    const bobs: any[] = [];
    return {
        clear: vi.fn(() => {
            bobs.length = 0;
        }),
        create: vi.fn((x: number, y: number) => {
            const bob = { x, y, tint: 0xffffff };
            bobs.push(bob);
            return bob;
        }),
        setDepth: vi.fn(),
        destroy: vi.fn(),
    };
}

function createMockUnit(opts: {
    x?: number;
    y?: number;
    vx?: number;
    vy?: number;
    type?: UnitType;
    hp?: number;
    maxHp?: number;
    owner?: number;
    state?: UnitState;
    formationAngle?: number;
    squadSize?: number;
} = {}): GameUnit {
    const data: Record<string, any> = {
        hp: opts.hp ?? 100,
        maxHp: opts.maxHp ?? 100,
        owner: opts.owner ?? 0,
        unitType: opts.type ?? UnitType.PIKESMAN,
        formationAngle: opts.formationAngle ?? 0,
    };

    const count = opts.squadSize ?? 4;
    const soldiers: SoldierState[] = [];
    const sprites: any[] = [];
    for (let i = 0; i < count; i++) {
        soldiers.push({
            x: opts.x ?? 100,
            y: opts.y ?? 100,
            z: 0,
            offset: { x: (i - count / 2) * 10, y: 0 },
        });
        sprites.push(createMockSprite());
    }

    const container = createMockContainer();
    container.add(createMockGraphics()); // Selection graphic at end of container
    data.soldierStates = soldiers;
    data.soldierSprites = sprites;
    data.squadContainer = container;

    const unit = {
        x: opts.x ?? 100,
        y: opts.y ?? 100,
        unitType: opts.type ?? UnitType.PIKESMAN,
        state: opts.state ?? UnitState.IDLE,
        isSelected: false,
        target: null,
        body: opts.vx !== undefined || opts.vy !== undefined ? {
            velocity: {
                x: opts.vx ?? 0,
                y: opts.vy ?? 0,
                length: () => Math.hypot(opts.vx ?? 0, opts.vy ?? 0),
                angle: () => Math.atan2(opts.vy ?? 0, opts.vx ?? 0),
            },
        } : null,
        getData: (key: string) => data[key],
        setData: (key: string, val: any) => {
            data[key] = val;
            return unit;
        },
    } as unknown as GameUnit;

    return unit;
}

describe('SquadSystem', () => {
    let mockScene: any;
    let terrainHeights: { interpolated: number; at: number };

    beforeEach(() => {
        terrainHeights = { interpolated: 1.5, at: 1.0 };
        mockScene = {
            add: {
                blitter: () => createMockBlitter(),
                container: () => createMockContainer(),
                sprite: () => createMockSprite(),
            },
            worldLayer: { add: vi.fn() },
            worldVisuals: { add: vi.fn() },
            uiCamera: { ignore: vi.fn() },
            cameras: {
                main: {
                    getWorldPoint: () => ({ x: 0, y: 0 }),
                    zoom: 1.0,
                    width: 800,
                    height: 600,
                },
            },
            time: { now: 1000 },
            terrainSystem: {
                getHeightInterpolated: vi.fn((_x: number, _y: number) => terrainHeights.interpolated),
                getHeightAt: vi.fn((_x: number, _y: number) => terrainHeights.at),
            },
            getFactionColor: () => 0x3b82f6,
            units: {
                getChildren: vi.fn(() => []),
            },
            stressTestConfig: null,
        };
    });

    describe('Task 1: Frame-rate independent soldier lerping & rotation scaling', () => {
        it('uses delta-time based exponential decay for soldier positions', () => {
            const squadSystem = new SquadSystem(mockScene);
            const unit = createMockUnit({ x: 200, y: 200, vx: 50, vy: 0 });
            mockScene.units.getChildren = () => [unit];

            const soldiers = unit.getData('soldierStates') as SoldierState[];
            // Place soldier far from target
            soldiers[0].x = 0;
            soldiers[0].y = 0;

            // Update with 60 Hz frame (16.6ms)
            squadSystem.update(16.6);
            const xAfter60Hz = soldiers[0].x;
            expect(xAfter60Hz).toBeGreaterThan(0);

            // Reset soldier position
            soldiers[0].x = 0;
            soldiers[0].y = 0;

            // Update with 30 Hz frame (33.3ms) - larger time step means more distance covered per frame
            squadSystem.update(33.3);
            const xAfter30Hz = soldiers[0].x;
            expect(xAfter30Hz).toBeGreaterThan(xAfter60Hz);
        });

        it('scales squad rotation rate with dt instead of static 0.1 radians', () => {
            const squadSystem = new SquadSystem(mockScene);
            // Unit moving with velocity angle = PI/2, current formation angle = 0
            const unit = createMockUnit({ x: 100, y: 100, vx: 0, vy: 50, formationAngle: 0 });
            mockScene.units.getChildren = () => [unit];

            // 60 Hz (16.6ms): rotation step is approx 6.0 * (16.6/1000) ~= 0.1 rad
            squadSystem.update(16.6);
            const angle60Hz = unit.getData('formationAngle') as number;
            expect(angle60Hz).toBeCloseTo(0.1, 1);

            // Reset formation angle
            unit.setData('formationAngle', 0);
            // 30 Hz (33.3ms): rotation step is approx 6.0 * (33.3/1000) ~= 0.2 rad
            squadSystem.update(33.3);
            const angle30Hz = unit.getData('formationAngle') as number;
            expect(angle30Hz).toBeCloseTo(0.2, 1);
            expect(angle30Hz).toBeGreaterThan(angle60Hz * 1.5);
        });
    });

    describe('Task 2: Isometric screen-space facing flip', () => {
        it('flips sprite when isometric screen velocity is negative (screenVx < 0) despite Cartesian vx > 0', () => {
            const squadSystem = new SquadSystem(mockScene);
            // Cartesian vx = 20 > 0, vy = 60 > 0.
            // In isometric projection: screenVx = vx - vy = 20 - 60 = -40 < 0 (moving screen-left).
            const unit = createMockUnit({ x: 100, y: 100, vx: 20, vy: 60 });
            mockScene.units.getChildren = () => [unit];

            squadSystem.update(16.6);

            const sprites = unit.getData('soldierSprites') as any[];
            // Must be flipped because it is moving to screen-space left
            expect(sprites[0].setFlipX).toHaveBeenCalledWith(true);
        });

        it('does not flip sprite when isometric screen velocity is positive (screenVx > 0) despite Cartesian vx < 0', () => {
            const squadSystem = new SquadSystem(mockScene);
            // Cartesian vx = -20 < 0, vy = -60 < 0.
            // In isometric projection: screenVx = vx - vy = -20 - (-60) = +40 > 0 (moving screen-right).
            const unit = createMockUnit({ x: 100, y: 100, vx: -20, vy: -60 });
            mockScene.units.getChildren = () => [unit];

            squadSystem.update(16.6);

            const sprites = unit.getData('soldierSprites') as any[];
            // Must NOT be flipped because it is moving to screen-space right
            expect(sprites[0].setFlipX).toHaveBeenCalledWith(false);
        });

        it('uses isometric screen direction for stationary units from formationAngle', () => {
            const squadSystem = new SquadSystem(mockScene);
            // Stationary unit facing angle = 1.2 rad (~68 deg).
            // cos(1.2) = 0.362, sin(1.2) = 0.932.
            // screenDirX = cos - sin = 0.362 - 0.932 = -0.57 < 0 -> screen-left.
            const unit = createMockUnit({ x: 100, y: 100, formationAngle: 1.2 });
            mockScene.units.getChildren = () => [unit];

            squadSystem.update(16.6);

            const sprites = unit.getData('soldierSprites') as any[];
            expect(sprites[0].setFlipX).toHaveBeenCalledWith(true);
        });
    });

    describe('Task 3: Continuous terrain elevation', () => {
        it('calls getHeightInterpolated in syncPositions and eliminates elevation popping', () => {
            const squadSystem = new SquadSystem(mockScene);
            const unit = createMockUnit({ x: 150, y: 250 });
            mockScene.units.getChildren = () => [unit];

            squadSystem.syncPositions();

            expect(mockScene.terrainSystem.getHeightInterpolated).toHaveBeenCalledWith(150, 250);
            expect(mockScene.terrainSystem.getHeightAt).not.toHaveBeenCalled();
        });

        it('calls getHeightInterpolated during squad rendering', () => {
            const squadSystem = new SquadSystem(mockScene);
            const unit = createMockUnit({ x: 150, y: 250 });
            mockScene.units.getChildren = () => [unit];

            squadSystem.update(16.6);

            expect(mockScene.terrainSystem.getHeightInterpolated).toHaveBeenCalled();
            expect(mockScene.terrainSystem.getHeightAt).not.toHaveBeenCalled();
        });
    });

    describe('Task 4: LOD hysteresis', () => {
        it('prevents sprite popping near LOD_FULL (800px) threshold using +/- 50px margin', () => {
            const squadSystem = new SquadSystem(mockScene);
            // Camera at (0, 0), zoom 1.0
            // Unit at (790, 0) -> dist = 790px (< 800) -> initial LOD is LOD_FULL (0)
            const unit = createMockUnit({ x: 790, y: 0 });
            mockScene.units.getChildren = () => [unit];

            squadSystem.update(16.6);
            expect(unit.getData('squadLod')).toBe(0); // LOD_FULL

            // Distance increases to 820px (> 800, but < 800 + 50 = 850)
            // Due to hysteresis margin, it must stay in LOD_FULL
            unit.x = 820;
            squadSystem.update(16.6);
            expect(unit.getData('squadLod')).toBe(0); // Still LOD_FULL! No popping!

            // Distance exceeds 850px -> transitions to LOD_MEDIUM (1)
            unit.x = 860;
            squadSystem.update(16.6);
            expect(unit.getData('squadLod')).toBe(1); // LOD_MEDIUM

            // Distance decreases to 780px (< 800, but > 800 - 50 = 750)
            // Due to hysteresis margin, it must stay in LOD_MEDIUM
            unit.x = 780;
            squadSystem.update(16.6);
            expect(unit.getData('squadLod')).toBe(1); // Still LOD_MEDIUM! No popping!

            // Distance drops below 750px -> transitions back to LOD_FULL
            unit.x = 740;
            squadSystem.update(16.6);
            expect(unit.getData('squadLod')).toBe(0); // LOD_FULL
        });

        it('applies hysteresis at LOD_MEDIUM (1500px) and LOD_LOW (3000px) boundaries', () => {
            const squadSystem = new SquadSystem(mockScene);
            const unit = createMockUnit({ x: 1450, y: 0 });
            mockScene.units.getChildren = () => [unit];

            // Initial: 1450px -> LOD_MEDIUM (1)
            squadSystem.update(16.6);
            expect(unit.getData('squadLod')).toBe(1);

            // Moves to 1520px (< 1500 + 50 = 1550) -> stays LOD_MEDIUM
            unit.x = 1520;
            squadSystem.update(16.6);
            expect(unit.getData('squadLod')).toBe(1);

            // Moves to 1560px (> 1550) -> transitions to LOD_LOW (2)
            unit.x = 1560;
            squadSystem.update(16.6);
            expect(unit.getData('squadLod')).toBe(2);

            // Moves to 1480px (> 1450) -> stays LOD_LOW
            unit.x = 1480;
            squadSystem.update(16.6);
            expect(unit.getData('squadLod')).toBe(2);

            // Moves to 1440px (< 1450) -> transitions back to LOD_MEDIUM
            unit.x = 1440;
            squadSystem.update(16.6);
            expect(unit.getData('squadLod')).toBe(1);
        });
    });

    describe('Task 5: 60 Hz hot-path optimization & parity', () => {
        it('sets blitter depths once in constructor instead of every update frame', () => {
            const blitters: any[] = [];
            mockScene.add.blitter = () => {
                const b = createMockBlitter();
                blitters.push(b);
                return b;
            };

            const squadSystem = new SquadSystem(mockScene);
            expect(blitters).toHaveLength(2);
            expect(blitters[0].setDepth).toHaveBeenCalledTimes(1);
            expect(blitters[0].setDepth).toHaveBeenCalledWith(-10000);
            expect(blitters[1].setDepth).toHaveBeenCalledTimes(1);
            expect(blitters[1].setDepth).toHaveBeenCalledWith(-9999);

            const unit = createMockUnit({ x: 100, y: 100 });
            mockScene.units.getChildren = () => [unit];

            squadSystem.update(16.6);
            squadSystem.update(16.6);
            squadSystem.update(16.6);

            // Still called only once (from constructor)
            expect(blitters[0].setDepth).toHaveBeenCalledTimes(1);
            expect(blitters[1].setDepth).toHaveBeenCalledTimes(1);
        });

        it('batches owner marker fillStyle once per squad instead of once per soldier', () => {
            const squadSystem = new SquadSystem(mockScene);
            const unit = createMockUnit({ x: 100, y: 100, squadSize: 8 });
            mockScene.units.getChildren = () => [unit];

            squadSystem.update(16.6);

            const container = unit.getData('squadContainer') as any;
            const gfx = container.getAt(container.length - 1);
            expect(gfx.fillStyle).toHaveBeenCalledTimes(1);
            expect(gfx.fillStyle).toHaveBeenCalledWith(0x3b82f6, 0.9);
            expect(gfx.fillEllipse).toHaveBeenCalledTimes(8);
        });

        it('hoists formationAngle lookup outside the per-soldier loop in updateSoldierModes', () => {
            const squadSystem = new SquadSystem(mockScene);
            const unit = createMockUnit({ x: 100, y: 100, squadSize: 6, formationAngle: 0 });
            (unit as any).target = { x: 200, y: 100 };

            const getDataSpy = vi.spyOn(unit, 'getData');
            squadSystem.updateSoldierModes(unit);

            const angleLookups = getDataSpy.mock.calls.filter(([k]) => k === 'formationAngle');
            expect(angleLookups).toHaveLength(1);

            const soldiers = unit.getData('soldierStates') as SoldierState[];
            // Front-rank soldiers (offset.x > 0, toward target at +x) enter COMBAT
            expect(soldiers.some((s) => s.mode === SoldierSteeringMode.COMBAT)).toBe(true);
            // Rear-rank soldiers (offset.x <= 0) stay in FORMATION with positive crowdPush
            expect(soldiers.some((s) => s.mode === SoldierSteeringMode.FORMATION && (s.crowdPush ?? 0) > 0)).toBe(true);
        });

        it('syncPositions matches toIsoElev coordinates and depth with zero allocation', () => {
            const squadSystem = new SquadSystem(mockScene);
            terrainHeights.interpolated = 0.85;
            const unit = createMockUnit({ x: 240, y: 115 });
            mockScene.units.getChildren = () => [unit];

            squadSystem.syncPositions();

            const expected = toIsoElev(240, 115, 0.85);
            const container = unit.getData('squadContainer') as any;
            expect(container.setPosition).toHaveBeenCalledWith(expected.x, expected.y);
            expect(container.setDepth).toHaveBeenCalledWith(expected.y);
        });

        it('reuses camCenterScratch across frames and shares syncPositions height cache with update()', () => {
            const passedTargets: any[] = [];
            mockScene.cameras.main.getWorldPoint = vi.fn((_x: number, _y: number, out?: any) => {
                passedTargets.push(out);
                if (out) {
                    out.x = 0;
                    out.y = 0;
                    return out;
                }
                return { x: 0, y: 0 };
            });

            const squadSystem = new SquadSystem(mockScene);
            const unit = createMockUnit({ x: 240, y: 115, squadSize: 2 });
            mockScene.units.getChildren = () => [unit];

            squadSystem.syncPositions();
            const container = unit.getData('squadContainer') as any;
            expect(container.setPosition).toHaveBeenCalledTimes(1);
            expect(container.setDepth).toHaveBeenCalledTimes(1);
            expect(mockScene.terrainSystem.getHeightInterpolated).toHaveBeenCalledTimes(1);

            // Second stationary syncPositions skips terrain lookup, setPosition, and setDepth
            squadSystem.syncPositions();
            expect(container.setPosition).toHaveBeenCalledTimes(1);
            expect(container.setDepth).toHaveBeenCalledTimes(1);
            expect(mockScene.terrainSystem.getHeightInterpolated).toHaveBeenCalledTimes(1);

            // update() reuses syncPositions commander iso cache & passes the same scratch Vector2
            squadSystem.update(16.6);
            squadSystem.update(16.6);
            expect(passedTargets).toHaveLength(2);
            expect(passedTargets[0]).toBeDefined();
            expect(passedTargets[0]).toBe(passedTargets[1]);

            // Moving the unit invalidates the sync cache and updates container immediately
            unit.x = 260;
            squadSystem.syncPositions();
            expect(container.setPosition).toHaveBeenCalledTimes(2);
            expect(container.setDepth).toHaveBeenCalledTimes(2);
        });

        it('skips redundant Graphics, sprite, roleIcon, and squadLod churn for stationary squads and redraws on selection change', () => {
            const squadSystem = new SquadSystem(mockScene);
            const fullSquadSize = UNIT_STATS[UnitType.PIKESMAN].squadSize;
            const unit = createMockUnit({ x: 100, y: 100, squadSize: fullSquadSize });
            const roleIcon = {
                scaleX: 1,
                scaleY: 1,
                y: 0,
                visible: true,
                setScale: vi.fn(function (this: any, s: number) { this.scaleX = s; this.scaleY = s; return this; }),
                setY: vi.fn(function (this: any, y: number) { this.y = y; return this; }),
                setVisible: vi.fn(function (this: any, v: boolean) { this.visible = v; return this; }),
            };
            unit.setData('squadRoleIcon', roleIcon);

            // Pre-converge soldiers to their exact formation targets so squad is stationary
            const soldiers = unit.getData('soldierStates') as SoldierState[];
            for (const s of soldiers) {
                s.x = unit.x + s.offset.x;
                s.y = unit.y + s.offset.y;
                s.z = 0;
            }
            mockScene.units.getChildren = () => [unit];

            const setDataSpy = vi.spyOn(unit, 'setData');
            const container = unit.getData('squadContainer') as any;
            const gfx = container.getAt(container.length - 1);
            const sprites = unit.getData('soldierSprites') as any[];

            // Frame 1: initial draw populates gfx, sprites, roleIcon, and squadLod
            squadSystem.update(16.6);
            expect(gfx.clear).toHaveBeenCalledTimes(1);
            expect(gfx.fillEllipse).toHaveBeenCalledTimes(fullSquadSize);
            expect(roleIcon.setScale).toHaveBeenCalledTimes(1);
            expect(roleIcon.setY).toHaveBeenCalledTimes(1);
            const heightCallsAfterFrame1 = mockScene.terrainSystem.getHeightInterpolated.mock.calls.length;

            // Frames 2 & 3: completely stationary -> zero Graphics, terrain, sprite, roleIcon, or squadLod churn
            squadSystem.update(16.6);
            squadSystem.update(16.6);
            expect(gfx.clear).toHaveBeenCalledTimes(1);
            expect(gfx.fillEllipse).toHaveBeenCalledTimes(fullSquadSize);
            expect(sprites[0].setPosition).toHaveBeenCalledTimes(1);
            expect(sprites[0].setFlipX).toHaveBeenCalledTimes(1);
            expect(roleIcon.setScale).toHaveBeenCalledTimes(1);
            expect(roleIcon.setY).toHaveBeenCalledTimes(1);
            expect(mockScene.terrainSystem.getHeightInterpolated).toHaveBeenCalledTimes(heightCallsAfterFrame1);
            const lodWrites = setDataSpy.mock.calls.filter(([k]) => k === 'squadLod');
            expect(lodWrites).toHaveLength(1);

            // Toggling selection immediately redraws Graphics with the selection ellipse
            unit.isSelected = true;
            squadSystem.update(16.6);
            expect(gfx.clear).toHaveBeenCalledTimes(2);
            expect(gfx.strokeEllipse).toHaveBeenCalledTimes(1);
        });

        it('destroys blitters and pooled sprites on SHUTDOWN, is idempotent, and guards post-destroy calls', () => {
            const blitters: any[] = [];
            const createdSprites: any[] = [];
            const listeners = new Map<string, Set<(...args: any[]) => void>>();

            mockScene.add.blitter = () => {
                const b = createMockBlitter();
                blitters.push(b);
                return b;
            };
            mockScene.add.sprite = () => {
                const s = createMockSprite();
                createdSprites.push(s);
                return s;
            };
            mockScene.add.image = () => ({
                setScale: vi.fn().mockReturnThis(),
                setVisible: vi.fn().mockReturnThis(),
            });
            mockScene.add.graphics = () => createMockGraphics();
            mockScene.events = {
                once: vi.fn((event: string, fn: (...args: any[]) => void, ctx?: any) => {
                    const bound = ctx ? fn.bind(ctx) : fn;
                    if (!listeners.has(event)) listeners.set(event, new Set());
                    listeners.get(event)!.add(bound);
                }),
                off: vi.fn(),
            };

            const squadSystem = new SquadSystem(mockScene);
            const unit = createMockUnit({ x: 100, y: 100, type: UnitType.PIKESMAN });
            squadSystem.createSquad(unit as any, UnitType.PIKESMAN, 0);
            mockScene.units.getChildren = () => [unit];

            // Trigger SHUTDOWN event
            const shutdownHandlers = listeners.get('shutdown');
            expect(shutdownHandlers && shutdownHandlers.size).toBe(1);
            for (const fn of shutdownHandlers!) fn();

            expect(blitters[0].destroy).toHaveBeenCalledTimes(1);
            expect(blitters[1].destroy).toHaveBeenCalledTimes(1);
            expect(createdSprites.length).toBeGreaterThan(0);
            const destroyedPooled = createdSprites.filter((s) => s.destroy.mock.calls.length === 1);
            expect(destroyedPooled.length).toBeGreaterThan(0);

            // Idempotent second destroy() does not double-destroy blitters
            squadSystem.destroy();
            expect(blitters[0].destroy).toHaveBeenCalledTimes(1);
            expect(blitters[1].destroy).toHaveBeenCalledTimes(1);

            // Post-destroy syncPositions() and update() are safe no-ops
            mockScene.terrainSystem.getHeightInterpolated.mockClear();
            squadSystem.syncPositions();
            squadSystem.update(16.6);
            expect(mockScene.terrainSystem.getHeightInterpolated).not.toHaveBeenCalled();
        });

        it('hides soldier sprites, vehicle stacks, and Graphics once on direct LOD_FULL -> LOD_DOT transition and redraws on return', () => {
            const squadSystem = new SquadSystem(mockScene);
            const unit = createMockUnit({ x: 100, y: 0, squadSize: 4 });
            unit.isSelected = true;
            const vehicleStacks = [
                { setVisible: vi.fn(), setPosition: vi.fn(), smoothTurnToIsoAngle: vi.fn(), destroy: vi.fn(), isDestroyed: () => false },
                { setVisible: vi.fn(), setPosition: vi.fn(), smoothTurnToIsoAngle: vi.fn(), destroy: vi.fn(), isDestroyed: () => false },
            ];
            unit.setData('vehicleStacks', vehicleStacks);
            mockScene.units.getChildren = () => [unit];

            const container = unit.getData('squadContainer') as any;
            const gfx = container.getAt(container.length - 1);
            const sprites = unit.getData('soldierSprites') as any[];

            // Frame 1: close-up at LOD_FULL draws selection ring and shows vehicle stacks
            squadSystem.update(16.6);
            expect(unit.getData('squadLod')).toBe(0);
            expect(gfx.clear).toHaveBeenCalledTimes(1);
            expect(gfx.strokeEllipse).toHaveBeenCalledTimes(1);

            // Frame 2: sudden camera jump -> direct LOD_FULL -> LOD_DOT (dist = 3500 > 3050)
            unit.x = 3500;
            squadSystem.update(16.6);
            expect(unit.getData('squadLod')).toBe(3);
            expect(sprites.every((s) => s.visible === false)).toBe(true);
            expect(vehicleStacks[0].setVisible).toHaveBeenLastCalledWith(false);
            expect(vehicleStacks[1].setVisible).toHaveBeenLastCalledWith(false);
            expect(gfx.clear).toHaveBeenCalledTimes(2);

            // Frame 3: staying in LOD_DOT does not redundantly clear Graphics or re-hide sprites
            const spriteHideCallsBefore = sprites[0].setVisible.mock.calls.length;
            const stackHideCallsBefore = vehicleStacks[0].setVisible.mock.calls.length;
            squadSystem.update(16.6);
            expect(gfx.clear).toHaveBeenCalledTimes(2);
            expect(sprites[0].setVisible).toHaveBeenCalledTimes(spriteHideCallsBefore);
            expect(vehicleStacks[0].setVisible).toHaveBeenCalledTimes(stackHideCallsBefore);

            // Frame 4: jumping back to LOD_FULL immediately redraws Graphics
            unit.x = 100;
            squadSystem.update(16.6);
            expect(unit.getData('squadLod')).toBe(0);
            expect(gfx.clear).toHaveBeenCalledTimes(3);
            expect(gfx.strokeEllipse).toHaveBeenCalledTimes(2);
        });

        it('does not redundantly clear Graphics or re-scan sprites while remaining in LOD_LOW', () => {
            const squadSystem = new SquadSystem(mockScene);
            const unit = createMockUnit({ x: 100, y: 0, squadSize: 4 });
            mockScene.units.getChildren = () => [unit];

            const container = unit.getData('squadContainer') as any;
            const gfx = container.getAt(container.length - 1);
            const sprites = unit.getData('soldierSprites') as any[];

            // Frame 1: LOD_FULL
            squadSystem.update(16.6);
            expect(unit.getData('squadLod')).toBe(0);
            expect(gfx.clear).toHaveBeenCalledTimes(1);

            // Frame 2: transition into LOD_LOW (dist = 2000)
            unit.x = 2000;
            squadSystem.update(16.6);
            expect(unit.getData('squadLod')).toBe(2);
            expect(sprites.every((s) => s.visible === false)).toBe(true);
            expect(gfx.clear).toHaveBeenCalledTimes(2);

            // Frames 3 & 4: stay in LOD_LOW -> zero extra Graphics clears or sprite setVisible calls
            const hideCalls = sprites[0].setVisible.mock.calls.length;
            squadSystem.update(16.6);
            squadSystem.update(16.6);
            expect(gfx.clear).toHaveBeenCalledTimes(2);
            expect(sprites[0].setVisible).toHaveBeenCalledTimes(hideCalls);
        });

        it('destroys released sprites instead of re-pooling when destroySquad runs after destroy()', () => {
            const squadSystem = new SquadSystem(mockScene);
            const unit = createMockUnit({ x: 100, y: 100, squadSize: 3 });
            const sprites = unit.getData('soldierSprites') as any[];

            squadSystem.destroy();
            squadSystem.destroySquad(unit as any);

            for (const sprite of sprites) {
                expect(sprite.destroy).toHaveBeenCalledTimes(1);
            }
            expect(unit.getData('soldierSprites')).toBeNull();
            expect(unit.getData('squadContainer')).toBeNull();
            expect(unit.getData('squadRoleIcon')).toBeNull();
            expect(unit.getData('soldierStates')).toBeNull();
            expect(unit.getData('squadLod')).toBeUndefined();
        });

        it('bounds sprite and vehicleStack visibility to live soldierStates.length when exiting stress mode', () => {
            const squadSystem = new SquadSystem(mockScene);
            const unit = createMockUnit({ x: 100, y: 0, hp: 50, maxHp: 100, squadSize: 4 });
            // Simulate damaged squad: 2 live soldier states out of 4 sprite slots
            const soldiers = unit.getData('soldierStates') as SoldierState[];
            soldiers.length = 2;
            const sprites = unit.getData('soldierSprites') as any[];
            const vehicleStacks = [
                { setVisible: vi.fn(), setPosition: vi.fn(), smoothTurnToIsoAngle: vi.fn(), destroy: vi.fn(), isDestroyed: () => false },
                { setVisible: vi.fn(), setPosition: vi.fn(), smoothTurnToIsoAngle: vi.fn(), destroy: vi.fn(), isDestroyed: () => false },
                { setVisible: vi.fn(), setPosition: vi.fn(), smoothTurnToIsoAngle: vi.fn(), destroy: vi.fn(), isDestroyed: () => false },
            ];
            unit.setData('vehicleStacks', vehicleStacks);
            mockScene.units.getChildren = () => [unit];

            // Enter stress mode -> hides all sprites & stacks
            mockScene.stressTestConfig = { unitCount: 1000 };
            squadSystem.update(16.6);
            expect(sprites.every((s) => s.visible === false)).toBe(true);
            expect(
                vehicleStacks.every((st) => {
                    const calls = st.setVisible.mock.calls;
                    return calls.length > 0 && calls[calls.length - 1][0] === false;
                }),
            ).toBe(true);

            // Exit stress mode -> restores only the 2 live slots, leaving dead slots hidden
            mockScene.stressTestConfig = null;
            const fullSize = UNIT_STATS[UnitType.PIKESMAN].squadSize;
            unit.setData('hp', 2);
            unit.setData('maxHp', fullSize);

            squadSystem.update(16.6);

            expect(sprites[0].visible).toBe(true);
            expect(sprites[1].visible).toBe(true);
            expect(sprites[2].visible).toBe(false);
            expect(sprites[3].visible).toBe(false);
            expect(vehicleStacks[0].setVisible).toHaveBeenLastCalledWith(true);
            expect(vehicleStacks[1].setVisible).toHaveBeenLastCalledWith(true);
            expect(vehicleStacks[2].setVisible).toHaveBeenLastCalledWith(false);
        });
    });

    describe('Task 6: Non-finite input and squad count guards', () => {
        it('bounds computeSquadTargetCount on zero/negative/NaN maxHp and healing overshoot', () => {
            expect(computeSquadTargetCount(50, 0, 8)).toBe(8);
            expect(computeSquadTargetCount(50, -10, 8)).toBe(8);
            expect(computeSquadTargetCount(Number.NaN, 100, 8)).toBe(8);
            expect(computeSquadTargetCount(100, Number.NaN, 8)).toBe(8);
            expect(computeSquadTargetCount(0, 100, 8)).toBe(1);
            expect(computeSquadTargetCount(-25, 100, 8)).toBe(1);
            expect(computeSquadTargetCount(250, 100, 8)).toBe(8);
            expect(computeSquadTargetCount(50, 100, 8)).toBe(4);
        });

        it('handles negative/non-finite dt, non-finite camera zoom, and zero maxHp without NaN or infinite loops', () => {
            const squadSystem = new SquadSystem(mockScene);
            const unit = createMockUnit({ x: 100, y: 100, vx: 40, vy: 0, hp: 50, maxHp: 0, squadSize: 4 });
            mockScene.units.getChildren = () => [unit];
            mockScene.cameras.main.zoom = Number.NaN;
            mockScene.time.now = Number.NaN;

            squadSystem.update(-50);
            squadSystem.update(Number.POSITIVE_INFINITY);

            const soldiers = unit.getData('soldierStates') as SoldierState[];
            expect(soldiers.length).toBeLessThanOrEqual(UNIT_STATS[UnitType.PIKESMAN].squadSize);
            for (const s of soldiers) {
                expect(Number.isFinite(s.x)).toBe(true);
                expect(Number.isFinite(s.y)).toBe(true);
                expect(Number.isFinite(s.z)).toBe(true);
            }
        });

        it('resets soldier modes to FORMATION when target coordinates are non-finite', () => {
            const squadSystem = new SquadSystem(mockScene);
            const unit = createMockUnit({ x: 100, y: 100, squadSize: 4 });
            (unit as any).target = { x: Number.NaN, y: 100 };

            squadSystem.updateSoldierModes(unit);

            const soldiers = unit.getData('soldierStates') as SoldierState[];
            for (const s of soldiers) {
                expect(s.mode).toBe(SoldierSteeringMode.FORMATION);
                expect(s.crowdPush).toBe(0);
            }
        });

        it('guards prototype unitType, dead/NaN units, missing soldierStates, poisoned modifiedOffset/soldier coords, stale crowdPush, and post-destroy teardown', () => {
            const squadSystem = new SquadSystem(mockScene);

            // Prototype unitType is safely ignored by createSquad & applyFormation
            const protoUnit = createMockUnit({ x: 100, y: 100, squadSize: 4 });
            protoUnit.unitType = 'toString' as unknown as UnitType;
            protoUnit.setData('unitType', 'constructor');
            expect(() => squadSystem.createSquad(protoUnit as any, 'toString' as unknown as UnitType, 0)).not.toThrow();
            expect(() => squadSystem.applyFormation(protoUnit, FormationType.LINE)).not.toThrow();

            // Dead, inactive, NaN-coord, and missing-soldierStates units are skipped without throwing
            const deadUnit = createMockUnit({ x: 120, y: 120, squadSize: 4 });
            deadUnit.setData('_dead', true);
            const nanUnit = createMockUnit({ x: Number.NaN, y: 100, squadSize: 4 });
            const noSoldiersUnit = createMockUnit({ x: 140, y: 140, squadSize: 4 });
            noSoldiersUnit.setData('soldierStates', undefined);

            // Live unit with poisoned modifiedOffset and NaN soldier coordinates self-heals
            const healUnit = createMockUnit({ x: 200, y: 200, squadSize: 4 });
            (healUnit as any).modifiedOffset = { x: Number.NaN, y: Number.POSITIVE_INFINITY };
            const healSoldiers = healUnit.getData('soldierStates') as SoldierState[];
            healSoldiers[0].x = Number.NaN;
            healSoldiers[0].y = Number.NaN;
            healSoldiers[0].z = Number.NaN;
            healSoldiers[0].crowdPush = 12;

            mockScene.units.getChildren = () => [protoUnit, deadUnit, nanUnit, noSoldiersUnit, healUnit];
            expect(() => squadSystem.syncPositions()).not.toThrow();
            expect(() => squadSystem.update(16.6)).not.toThrow();

            // Dead/NaN unit containers were not moved to NaN
            expect(Number.isFinite((nanUnit.getData('squadContainer') as any).x)).toBe(true);

            // Poisoned soldier self-healed to finite coordinates and cleared stale crowdPush with no target
            expect(Number.isFinite(healSoldiers[0].x)).toBe(true);
            expect(Number.isFinite(healSoldiers[0].y)).toBe(true);
            expect(Number.isFinite(healSoldiers[0].z)).toBe(true);
            expect(healSoldiers[0].crowdPush).toBe(0);

            // Missing cameras.main returns cleanly
            const savedCam = mockScene.cameras.main;
            mockScene.cameras.main = null as any;
            expect(() => squadSystem.update(16.6)).not.toThrow();
            mockScene.cameras.main = savedCam;

            // destroySquad tolerates sprites with cleared textures, and createSquad is a no-op after destroy()
            const sprites = healUnit.getData('soldierSprites') as any[];
            sprites[0].texture = null;
            expect(() => squadSystem.destroySquad(healUnit as any)).not.toThrow();

            squadSystem.destroy();
            const containerSpy = vi.spyOn(mockScene.add, 'container');
            squadSystem.createSquad(createMockUnit({ x: 50, y: 50, squadSize: 4 }) as any, UnitType.PIKESMAN, 0);
            expect(containerSpy).not.toHaveBeenCalled();
        });
    });
});
