import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
    default: {
        Scenes: {
            Events: {
                SHUTDOWN: 'shutdown',
            },
        },
        Math: {
            Distance: {
                Between: (x1: number, y1: number, x2: number, y2: number) => Math.hypot(x2 - x1, y2 - y1),
            },
            Vector2: class Vector2 {
                constructor(public x = 0, public y = 0) {}
                set(x: number, y: number) {
                    this.x = x;
                    this.y = y;
                    return this;
                }
                distance(other: { x: number; y: number }) {
                    return Math.hypot(other.x - this.x, other.y - this.y);
                }
            },
        },
        Geom: {
            Rectangle: class Rectangle {
                constructor(public x = 0, public y = 0, public width = 0, public height = 0) {}
                setTo(x: number, y: number, w: number, h: number) {
                    this.x = x;
                    this.y = y;
                    this.width = w;
                    this.height = h;
                    return this;
                }
                contains(px: number, py: number) {
                    return px >= this.x && px <= this.x + this.width && py >= this.y && py <= this.y + this.height;
                }
            },
        },
    },
}));

vi.mock('../MainScene', () => ({ MainScene: class MainScene {} }));

import { EVENTS } from '../../constants';
import { BuildingType, UnitType } from '../../types';
import { InputManager } from './InputManager';
import type { GameContext } from '../runtime/GameContext';
import type { MainScene } from '../MainScene';

type Handler = (...args: unknown[]) => void;

function createEmitter() {
    const map = new Map<string, Set<{ fn: Handler; ctx: unknown; once: boolean }>>();
    return {
        on: vi.fn((event: string, fn: Handler, ctx?: unknown) => {
            let set = map.get(event);
            if (!set) {
                set = new Set();
                map.set(event, set);
            }
            set.add({ fn, ctx, once: false });
        }),
        once: vi.fn((event: string, fn: Handler, ctx?: unknown) => {
            let set = map.get(event);
            if (!set) {
                set = new Set();
                map.set(event, set);
            }
            set.add({ fn, ctx, once: true });
        }),
        off: vi.fn((event: string, fn: Handler) => {
            const set = map.get(event);
            if (!set) return;
            for (const entry of [...set]) {
                if (entry.fn === fn) {
                    set.delete(entry);
                }
            }
        }),
        emit: vi.fn((event: string, ...args: unknown[]) => {
            const set = map.get(event);
            if (!set) return;
            for (const entry of [...set]) {
                if (entry.once) set.delete(entry);
                entry.fn.apply(entry.ctx, args);
            }
        }),
        listenerCount: (event: string) => map.get(event)?.size ?? 0,
    };
}

function makeUnit(owner: number, unitType: UnitType, x: number, y: number, active = true) {
    return {
        active,
        x,
        y,
        unitType,
        visual: { x, y, destroy: vi.fn() },
        setSelected: vi.fn(),
        getData: (key: string) => (key === 'owner' ? owner : undefined),
    };
}

function createHarness(options: { units?: ReturnType<typeof makeUnit>[]; population?: number } = {}) {
    const sceneInput = createEmitter();
    const keyboard = createEmitter();
    const sceneEvents = createEmitter();
    const gameEvents = createEmitter();

    const selectionGraphics = {
        setDepth: vi.fn().mockReturnThis(),
        clear: vi.fn(),
        lineStyle: vi.fn(),
        strokeRectShape: vi.fn(),
        fillStyle: vi.fn(),
        fillRectShape: vi.fn(),
        destroy: vi.fn(),
    };
    const rightDragGraphics = {
        setDepth: vi.fn().mockReturnThis(),
        clear: vi.fn(),
        lineStyle: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        strokePath: vi.fn(),
        destroy: vi.fn(),
    };
    let gfxCount = 0;

    const unitSystem = {
        commandStop: vi.fn(),
        commandHoldPosition: vi.fn(),
        commandAttackMove: vi.fn(),
        commandAttack: vi.fn(),
        commandMove: vi.fn(),
        commandFollowPath: vi.fn(),
        activateAbility: vi.fn(),
    };
    const buildingManager = {
        isDemolishMode: false,
        previewBuildingType: null as BuildingType | null,
        cancelBuildMode: vi.fn(),
        handleDemolishHover: vi.fn(),
        handleDemolishClick: vi.fn(),
        tryBuild: vi.fn(),
        updatePreview: vi.fn(),
    };
    const feedbackSystem = {
        addNotification: vi.fn(),
        jumpToLatestAttackAlert: vi.fn(),
        showFloatingText: vi.fn(),
    };
    const squadSystem = { destroySquad: vi.fn() };
    const economySystem = { updateStats: vi.fn() };
    const terrainSystem = {
        getHeightInterpolated: vi.fn(() => 0),
        getHeightAt: vi.fn(() => 0),
    };
    const unitsList = options.units ?? [];
    const removeUnit = vi.fn();
    const spatialHashRemove = vi.fn();

    let population = options.population ?? 10;
    const getSnapshot = vi.fn(() => ({ population }));
    const setPopulation = vi.fn((next: number) => {
        population = next;
    });
    const togglePause = vi.fn();
    const setDefaultCursor = vi.fn();

    const wasd = {
        W: { isDown: false },
        A: { isDown: false },
        S: { isDown: false },
        D: { isDown: false },
    };
    const cursors = {
        up: { isDown: false },
        down: { isDown: false },
        left: { isDown: false },
        right: { isDown: false },
    };
    const camera = {
        scrollX: 0,
        scrollY: 0,
        width: 1280,
        height: 720,
        zoom: 1,
        setZoom: vi.fn(),
        centerOn: vi.fn(),
        getWorldPoint: vi.fn((x: number, y: number) => ({ x, y })),
        panEffect: { isRunning: false, reset: vi.fn() },
    };

    const ctx = {
        state: { getSnapshot, setPopulation },
        events: sceneEvents,
        entities: {
            getUnits: () => ({ getChildren: () => unitsList, remove: removeUnit }),
            getUnitSpatialHash: () => ({ remove: spatialHashRemove }),
        },
        systems: {
            getUnitSystem: () => unitSystem,
            getBuildingManager: () => buildingManager,
            getFeedbackSystem: () => feedbackSystem,
            getSquadSystem: () => squadSystem,
            getEconomySystem: () => economySystem,
            getTerrainSystem: () => terrainSystem,
            getProceduralSound: () => ({ playUIClick: vi.fn(), playCommandAck: vi.fn() }),
            getVillagerSystem: () => ({ getIdleVillagers: () => [] }),
            getMinimapSystem: () => ({ isPointerOnMinimap: () => false }),
        },
        scene: {
            togglePause,
            wasd,
            cursors,
            time: { now: 1000 },
            cameras: { main: camera },
            game: { events: gameEvents },
            input: {
                ...sceneInput,
                keyboard,
                setDefaultCursor,
                hitTestPointer: vi.fn(() => []),
            },
            add: {
                graphics: vi.fn(() => (gfxCount++ === 0 ? selectionGraphics : rightDragGraphics)),
            },
        },
    } as unknown as GameContext<MainScene>;

    const manager = new InputManager(ctx);
    return {
        manager,
        sceneInput,
        keyboard,
        sceneEvents,
        gameEvents,
        selectionGraphics,
        rightDragGraphics,
        unitSystem,
        buildingManager,
        feedbackSystem,
        terrainSystem,
        getSnapshot,
        setPopulation,
        togglePause,
        setDefaultCursor,
        wasd,
        camera,
    };
}

describe('InputManager hotkey guards, hot-path trims, and SHUTDOWN teardown', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('blocks gameplay hotkeys and WASD camera panning while typing in text inputs or holding modifier chords', () => {
        class FakeHTMLElement {
            isContentEditable = false;
        }
        class FakeHTMLInputElement extends FakeHTMLElement {
            constructor(public type = 'text') {
                super();
            }
        }
        class FakeHTMLTextAreaElement extends FakeHTMLElement {}

        const windowListeners = new Map<string, Set<EventListener>>();
        const dispatchedEvents: Event[] = [];
        const fakeWindow = {
            addEventListener: vi.fn((type: string, fn: EventListener) => {
                if (!windowListeners.has(type)) windowListeners.set(type, new Set());
                windowListeners.get(type)!.add(fn);
            }),
            removeEventListener: vi.fn((type: string, fn: EventListener) => {
                windowListeners.get(type)?.delete(fn);
            }),
            dispatchEvent: vi.fn((event: Event) => {
                dispatchedEvents.push(event);
                return true;
            }),
        };
        const fakeDocument: { activeElement: unknown } = { activeElement: null };

        vi.stubGlobal('HTMLElement', FakeHTMLElement);
        vi.stubGlobal('HTMLInputElement', FakeHTMLInputElement);
        vi.stubGlobal('HTMLTextAreaElement', FakeHTMLTextAreaElement);
        vi.stubGlobal('window', fakeWindow);
        vi.stubGlobal('document', fakeDocument);

        const unit = makeUnit(0, UnitType.PIKESMAN, 100, 100);
        const building = { active: true, setSelected: vi.fn(), visual: { getData: () => null } };
        const h = createHarness({ units: [unit] });
        h.manager.selectedUnits = [unit as never];
        h.manager.selectedBuilding = building as never;

        const textInput = new FakeHTMLInputElement('text');
        const editableDiv = new FakeHTMLElement();
        editableDiv.isContentEditable = true;
        const rangeInput = new FakeHTMLInputElement('range');

        // Typing inside a text input or contentEditable must not fire hotkeys
        for (const target of [textInput, new FakeHTMLTextAreaElement(), editableDiv]) {
            h.keyboard.emit('keydown-F', { target });
            h.keyboard.emit('keydown-X', { target });
            h.keyboard.emit('keydown-H', { target });
            h.keyboard.emit('keydown-SPACE', { target });
            h.keyboard.emit('keydown-BACKSPACE', { target });
            h.keyboard.emit('keydown-F1', { target });
            h.keyboard.emit('keydown-B', { target });
            h.keyboard.emit('keydown-DELETE', { target });
            h.keyboard.emit('keydown-Q', { target });
            h.keyboard.emit('keydown-ESC', { target });
        }

        // Browser/OS modified chords (Ctrl/Cmd/Alt) must not fire unmodified hotkeys
        h.keyboard.emit('keydown-F', { ctrlKey: true });
        h.keyboard.emit('keydown-X', { ctrlKey: true });
        h.keyboard.emit('keydown-H', { metaKey: true });
        h.keyboard.emit('keydown-B', { altKey: true });
        h.keyboard.emit('keydown-DELETE', { ctrlKey: true });
        h.keyboard.emit('keydown-SPACE', { ctrlKey: true });
        h.keyboard.emit('keydown-Q', { metaKey: true });

        expect(h.setDefaultCursor).not.toHaveBeenCalled();
        expect(h.unitSystem.commandStop).not.toHaveBeenCalled();
        expect(h.unitSystem.commandHoldPosition).not.toHaveBeenCalled();
        expect(h.togglePause).not.toHaveBeenCalled();
        expect(h.feedbackSystem.jumpToLatestAttackAlert).not.toHaveBeenCalled();
        expect(h.unitSystem.activateAbility).not.toHaveBeenCalled();
        expect(h.gameEvents.emit).not.toHaveBeenCalledWith(EVENTS.DEMOLISH_SELECTED);
        expect(dispatchedEvents.filter((e) => e.type === 'toggle-build-menu')).toHaveLength(0);
        expect(h.manager.selectedUnits).toHaveLength(1);
        expect(h.manager.selectedBuilding).toBe(building);

        // WASD camera pan is ignored while document.activeElement is a text input
        fakeDocument.activeElement = textInput;
        h.wasd.D.isDown = true;
        h.manager.update(16);
        expect(h.camera.scrollX).toBe(0);

        // Range sliders are not text entry: camera pan and hotkeys still work
        fakeDocument.activeElement = rangeInput;
        h.manager.update(16);
        expect(h.camera.scrollX).toBeGreaterThan(0);

        // Unmodified B dispatches toggle-build-menu cleanly even when CustomEvent is unavailable
        vi.stubGlobal('CustomEvent', undefined);
        h.keyboard.emit('keydown-B', { target: rangeInput });
        expect(dispatchedEvents.some((e) => e.type === 'toggle-build-menu')).toBe(true);
    });

    it('wires idempotent SHUTDOWN teardown, removes global game.events listeners, resets cursor, and guards update()', () => {
        const unit = makeUnit(0, UnitType.PIKESMAN, 100, 100);
        const h = createHarness({ units: [unit] });
        h.manager.selectedUnits = [unit as never];

        // Arm attack-move so cursor is crosshair before shutdown
        h.keyboard.emit('keydown-F', {});
        expect(h.setDefaultCursor).toHaveBeenCalledWith('crosshair');

        expect(h.gameEvents.listenerCount('filter-selection')).toBe(1);
        expect(h.gameEvents.listenerCount('clear-selection')).toBe(1);

        // Trigger SHUTDOWN and verify idempotent second destroy()
        h.sceneEvents.emit('shutdown');
        h.manager.destroy();

        expect(h.gameEvents.listenerCount('filter-selection')).toBe(0);
        expect(h.gameEvents.listenerCount('clear-selection')).toBe(0);
        expect(h.sceneInput.listenerCount('pointerdown')).toBe(0);
        expect(h.sceneInput.listenerCount('pointermove')).toBe(0);
        expect(h.sceneInput.listenerCount('pointerup')).toBe(0);
        expect(h.sceneInput.listenerCount('wheel')).toBe(0);
        expect(h.keyboard.listenerCount('keydown-SPACE')).toBe(0);
        expect(h.keyboard.listenerCount('keydown-DELETE')).toBe(0);
        expect(h.setDefaultCursor).toHaveBeenLastCalledWith('default');
        expect(h.selectionGraphics.destroy).toHaveBeenCalledTimes(1);
        expect(h.rightDragGraphics.destroy).toHaveBeenCalledTimes(1);
        expect(h.manager.selectedUnits).toHaveLength(0);

        // Post-destroy update() must be a no-op
        h.wasd.D.isDown = true;
        h.manager.update(500);
        expect(h.camera.scrollX).toBe(0);
    });

    it('hoists population update in garrisonUnits, caches terrain sampler, skips inactive box-select units, and prunes destroyed selectedBuilding', () => {
        const activeUnit1 = makeUnit(0, UnitType.PIKESMAN, 50, 50, true);
        const activeUnit2 = makeUnit(0, UnitType.ARCHER, 60, 60, true);
        const deadUnit = makeUnit(0, UnitType.PIKESMAN, 55, 55, false);
        const h = createHarness({ units: [activeUnit1, activeUnit2, deadUnit], population: 5 });

        const internals = h.manager as unknown as {
            getTerrainHeightSampler: () => ((x: number, y: number) => number) | undefined;
            selectUnitsInIsoRect: (rect: { contains: (x: number, y: number) => boolean }, additive?: boolean) => void;
            garrisonUnits: (castle: unknown) => void;
            selectionScratchSet: Set<unknown>;
        };

        // Cached terrain height sampler returns the exact same closure for the same terrainSystem
        const sampler1 = internals.getTerrainHeightSampler();
        const sampler2 = internals.getTerrainHeightSampler();
        expect(sampler1).toBeDefined();
        expect(sampler1).toBe(sampler2);

        // Box selection skips inactive units and clears scratch set
        const box = { contains: (x: number, y: number) => x >= 0 && x <= 100 && y >= 0 && y <= 100 };
        internals.selectUnitsInIsoRect(box, false);
        expect(h.manager.selectedUnits).toEqual([activeUnit1, activeUnit2]);
        internals.selectUnitsInIsoRect(box, true);
        expect(h.manager.selectedUnits).toEqual([activeUnit1, activeUnit2]);
        expect(internals.selectionScratchSet.size).toBe(0);

        // garrisonUnits decrements population once for the whole batch
        const castleData: Record<string, unknown> = { hp: 500, garrison: {} };
        const castle = {
            active: true,
            x: 200,
            y: 200,
            getData: (k: string) => castleData[k],
            setData: (k: string, v: unknown) => {
                castleData[k] = v;
            },
        };
        internals.garrisonUnits(castle);
        expect(h.getSnapshot).toHaveBeenCalledTimes(1);
        expect(h.setPopulation).toHaveBeenCalledTimes(1);
        expect(h.setPopulation).toHaveBeenCalledWith(3);

        // Destroyed selectedBuilding is pruned on next update()
        const ruinedBuilding = { active: false, setSelected: vi.fn(), visual: { getData: () => null } };
        h.manager.selectedBuilding = ruinedBuilding as never;
        h.manager.update(16);
        expect(h.manager.selectedBuilding).toBeNull();
        expect(ruinedBuilding.setSelected).toHaveBeenCalledWith(false);
    });
});
