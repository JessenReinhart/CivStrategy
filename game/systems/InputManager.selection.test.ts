import { describe, expect, it, vi } from 'vitest';
import { EVENTS } from '../../constants';
import { UnitType } from '../../types';

vi.mock('phaser', () => ({
    default: {
        Math: {
            Vector2: class Vector2 {
                constructor(public x = 0, public y = 0) {}
                set(x: number, y: number) { this.x = x; this.y = y; return this; }
            },
            Distance: {
                Between: (x1: number, y1: number, x2: number, y2: number) => Math.hypot(x2 - x1, y2 - y1),
            },
        },
        Geom: {
            Rectangle: class Rectangle {
                constructor(public x = 0, public y = 0, public width = 0, public height = 0) {}
                setTo(x: number, y: number, width: number, height: number) {
                    this.x = x; this.y = y; this.width = width; this.height = height; return this;
                }
                contains() { return true; }
            },
        },
        Scenes: { Events: { SHUTDOWN: 'shutdown' } },
    },
}));

vi.mock('../MainScene', () => ({ MainScene: class MainScene {} }));

import { InputManager } from './InputManager';
import { installVillagerWorkforceInput } from './VillagerWorkforceInput';
import { SELECT_ARMY_EVENT, publishArmyCount, subscribeArmyCount } from './armySelection';
import { ControlGroupRegistry, RECALL_CONTROL_GROUP_EVENT, currentControlGroupSummaries, publishControlGroupSummaries, subscribeControlGroupSummaries } from './controlGroups';

describe('InputManager player command selection', () => {
    it('lets a single-clicked player unit immediately receive a move command', () => {
        const emit = vi.fn();
        const commandMove = vi.fn();
        const commandAttack = vi.fn();
        const playUIClick = vi.fn();
        const playCommandAck = vi.fn();
        const setSelected = vi.fn();

        const unit = {
            unitType: UnitType.PIKESMAN,
            setSelected,
            getData: vi.fn((key: string) => key === 'owner' ? 0 : undefined),
        };
        const unitVisual = { getData: vi.fn((key: string) => key === 'unit' ? unit : undefined) };
        const hitTestPointer = vi.fn().mockReturnValueOnce([unitVisual]).mockReturnValueOnce([]);
        const scene = {
            input: { hitTestPointer },
            game: { events: { emit } },
            proceduralSound: { playUIClick, playCommandAck },
            unitSystem: { commandMove, commandAttack },
            units: { getChildren: vi.fn(() => []) },
            cameras: { main: { zoom: 1, getWorldPoint: vi.fn((x: number, y: number) => ({ x, y })) } },
        };
        const manager = Object.create(InputManager.prototype) as InputManager;
        Object.defineProperty(manager, 'scene', { value: scene });
        manager.selectedUnits = [];
        manager.selectedBuilding = null;

        const select = (manager as unknown as { handleSingleSelection(pointer: unknown): void }).handleSingleSelection.bind(manager);
        const rightClick = (manager as unknown as { handleRightClick(pointer: unknown): void }).handleRightClick.bind(manager);
        const pointer = { worldX: 640, worldY: 360, event: { shiftKey: false } };

        select(pointer);
        expect(manager.selectedUnits).toEqual([unit]);
        expect(setSelected).toHaveBeenCalledWith(true);
        expect(playUIClick).toHaveBeenCalledOnce();
        expect(emit).toHaveBeenLastCalledWith(EVENTS.SELECTION_CHANGED, {
            count: 1,
            counts: { [UnitType.PIKESMAN]: 1 },
        });

        rightClick(pointer);
        expect(commandMove).toHaveBeenCalledOnce();
        expect(commandMove.mock.calls[0][0]).toEqual([unit]);
        expect(commandAttack).not.toHaveBeenCalled();
        expect(playCommandAck).toHaveBeenCalledOnce();
    });

    it('only lets a player-owned Barracks receive a waypoint command', () => {
        const playerSetWaypoint = vi.fn();
        const hostileSetWaypoint = vi.fn();
        const playerBarracks = {
            getData: vi.fn((key: string) => {
                if (key === 'owner') return 0;
                if (key === 'def') return { type: 'Barracks' };
                return undefined;
            }),
            setWaypoint: playerSetWaypoint,
        };
        const hostileBarracks = {
            getData: vi.fn((key: string) => {
                if (key === 'owner') return 1;
                if (key === 'def') return { type: 'Barracks' };
                return undefined;
            }),
            setWaypoint: hostileSetWaypoint,
        };
        const scene = {
            cameras: { main: { getWorldPoint: vi.fn((x: number, y: number) => ({ x, y })) } },
        };
        const manager = Object.create(InputManager.prototype) as InputManager;
        Object.defineProperty(manager, 'scene', { value: scene });
        manager.selectedUnits = [];

        const rightClick = (manager as unknown as { handleRightClick(pointer: unknown): void }).handleRightClick.bind(manager);
        const pointer = { worldX: 640, worldY: 360, event: { shiftKey: false } };

        manager.selectedBuilding = playerBarracks as never;
        rightClick(pointer);
        expect(playerSetWaypoint).toHaveBeenCalledOnce();

        manager.selectedBuilding = hostileBarracks as never;
        rightClick(pointer);
        expect(hostileSetWaypoint).not.toHaveBeenCalled();
    });

    it('prioritizes an enemy under an overlapping friendly unit for a right-click attack', () => {
        const commandMove = vi.fn();
        const commandAttack = vi.fn();
        const playCommandAck = vi.fn();
        const selectedUnit = { unitType: UnitType.PIKESMAN, getData: vi.fn((key: string) => key === 'owner' ? 0 : undefined) };
        const friendlyUnit = { unitType: UnitType.PIKESMAN, getData: vi.fn((key: string) => key === 'owner' ? 0 : undefined) };
        const enemyUnit = { unitType: UnitType.PIKESMAN, getData: vi.fn((key: string) => key === 'owner' ? 1 : undefined) };
        const friendlyVisual = { getData: vi.fn((key: string) => key === 'unit' ? friendlyUnit : undefined) };
        const enemyVisual = { getData: vi.fn((key: string) => key === 'unit' ? enemyUnit : undefined) };
        const scene = {
            input: { hitTestPointer: vi.fn(() => [friendlyVisual, enemyVisual]) },
            proceduralSound: { playCommandAck },
            unitSystem: { commandMove, commandAttack },
            units: { getChildren: vi.fn(() => []) },
            cameras: { main: { zoom: 1, getWorldPoint: vi.fn((x: number, y: number) => ({ x, y })) } },
        };
        const manager = Object.create(InputManager.prototype) as InputManager;
        Object.defineProperty(manager, 'scene', { value: scene });
        manager.selectedUnits = [selectedUnit] as never[];
        manager.selectedBuilding = null;

        const rightClick = (manager as unknown as { handleRightClick(pointer: unknown): void }).handleRightClick.bind(manager);
        rightClick({ worldX: 640, worldY: 360, event: { shiftKey: false } });

        expect(commandAttack).toHaveBeenCalledWith([selectedUnit], enemyUnit);
        expect(commandMove).not.toHaveBeenCalled();
        expect(playCommandAck).toHaveBeenCalledOnce();
    });

    it('projects authoritative simulation coordinates when the enemy visual and Phaser world coordinates are stale', () => {
        const commandMove = vi.fn();
        const commandAttack = vi.fn();
        const playCommandAck = vi.fn();
        const selectedUnit = { unitType: UnitType.PIKESMAN, getData: vi.fn((key: string) => key === 'owner' ? 0 : undefined) };
        const enemyUnit = {
            unitType: UnitType.PIKESMAN,
            active: true,
            x: 500,
            y: 140,
            visual: { x: 999, y: 999, active: true, visible: true },
            getData: vi.fn((key: string) => key === 'owner' ? 1 : undefined),
        };
        const getWorldPoint = vi.fn(() => ({ x: 360, y: 310 }));
        const scene = {
            input: { hitTestPointer: vi.fn(() => []) },
            proceduralSound: { playCommandAck },
            unitSystem: { commandMove, commandAttack },
            units: { getChildren: vi.fn(() => [enemyUnit]) },
            cameras: { main: { zoom: 1.5, getWorldPoint } },
            terrainSystem: { getHeightAt: vi.fn(() => 0) },
        };
        const manager = Object.create(InputManager.prototype) as InputManager;
        Object.defineProperty(manager, 'scene', { value: scene });
        manager.selectedUnits = [selectedUnit] as never[];
        manager.selectedBuilding = null;

        const rightClick = (manager as unknown as { handleRightClick(pointer: unknown): void }).handleRightClick.bind(manager);
        rightClick({ x: 864, y: 608, worldX: 272, worldY: 566, event: { shiftKey: false } });

        expect(getWorldPoint).toHaveBeenCalledWith(864, 608);
        expect(scene.terrainSystem.getHeightAt).toHaveBeenCalledWith(500, 140);
        expect(commandAttack).toHaveBeenCalledWith([selectedUnit], enemyUnit);
        expect(commandMove).not.toHaveBeenCalled();
        expect(playCommandAck).toHaveBeenCalledWith(360, 310);
    });

    it('routes the selected-unit RMB lifecycle to an enemy whose rendered container is stale', () => {
        const commandMove = vi.fn();
        const commandAttack = vi.fn();
        const playCommandAck = vi.fn();
        const selectedUnit = { unitType: UnitType.PIKESMAN, getData: vi.fn((key: string) => key === 'owner' ? 0 : undefined) };
        const enemyUnit = {
            unitType: UnitType.PIKESMAN,
            active: true,
            x: 500,
            y: 140,
            visual: { x: 999, y: 999, active: true, visible: true },
            getData: vi.fn((key: string) => key === 'owner' ? 1 : undefined),
        };
        const getWorldPoint = vi.fn(() => ({ x: 360, y: 310 }));
        const scene = {
            minimapSystem: { isPointerOnMinimap: vi.fn(() => false) },
            buildingManager: { isDemolishMode: false, previewBuildingType: null },
            input: { hitTestPointer: vi.fn(() => []) },
            proceduralSound: { playCommandAck },
            unitSystem: { commandMove, commandAttack, commandFollowPath: vi.fn() },
            units: { getChildren: vi.fn(() => [enemyUnit]) },
            cameras: { main: { zoom: 1.5, getWorldPoint } },
            terrainSystem: { getHeightAt: vi.fn(() => 0) },
        };
        const manager = Object.create(InputManager.prototype) as InputManager;
        Object.defineProperty(manager, 'scene', { value: scene });
        manager.selectedUnits = [selectedUnit] as never[];
        manager.selectedBuilding = null;
        Object.assign(manager as unknown as Record<string, unknown>, {
            isRightDragging: false,
            rightDragMoved: false,
            rightDragScreenStart: { x: 0, y: 0, set(x: number, y: number) { this.x = x; this.y = y; return this; } },
            rightDragPoints: [],
            rightDragGraphics: { clear: vi.fn() },
        });

        const pointer = {
            x: 864,
            y: 608,
            worldX: 272,
            worldY: 566,
            rightButtonDown: () => true,
            event: { shiftKey: false },
        };
        const pointerDown = (manager as unknown as { handlePointerDown(value: unknown): void }).handlePointerDown.bind(manager);
        const pointerUp = (manager as unknown as { handlePointerUp(value: unknown): void }).handlePointerUp.bind(manager);

        pointerDown(pointer);
        pointerUp(pointer);

        expect(getWorldPoint).toHaveBeenCalledWith(864, 608);
        expect(commandAttack).toHaveBeenCalledWith([selectedUnit], enemyUnit);
        expect(commandMove).not.toHaveBeenCalled();
        expect(playCommandAck).toHaveBeenCalledWith(360, 310);
    });

    it('does not turn a stationary right-click into a path drag when the camera moves underneath it', () => {
        const commandMove = vi.fn();
        const commandAttack = vi.fn();
        const commandFollowPath = vi.fn();
        const selectedUnit = { unitType: UnitType.PIKESMAN, getData: vi.fn((key: string) => key === 'owner' ? 0 : undefined) };
        const enemyUnit = {
            unitType: UnitType.PIKESMAN,
            active: true,
            x: 500,
            y: 140,
            getData: vi.fn((key: string) => key === 'owner' ? 1 : undefined),
        };
        const getWorldPoint = vi.fn()
            .mockReturnValueOnce({ x: 320, y: 280 })
            .mockReturnValueOnce({ x: 360, y: 310 })
            .mockReturnValue({ x: 360, y: 310 });
        const scene = {
            minimapSystem: { isPointerOnMinimap: vi.fn(() => false) },
            buildingManager: { isDemolishMode: false, previewBuildingType: null },
            input: { hitTestPointer: vi.fn(() => []) },
            proceduralSound: { playCommandAck: vi.fn() },
            unitSystem: { commandMove, commandAttack, commandFollowPath },
            units: { getChildren: vi.fn(() => [enemyUnit]) },
            cameras: { main: { zoom: 1.5, getWorldPoint } },
            terrainSystem: { getHeightAt: vi.fn(() => 0) },
        };
        const manager = Object.create(InputManager.prototype) as InputManager;
        Object.defineProperty(manager, 'scene', { value: scene });
        manager.selectedUnits = [selectedUnit] as never[];
        manager.selectedBuilding = null;
        Object.assign(manager as unknown as Record<string, unknown>, {
            isDragging: false,
            isRightDragging: false,
            rightDragMoved: false,
            rightDragScreenStart: { x: 0, y: 0, set(x: number, y: number) { this.x = x; this.y = y; return this; } },
            rightDragPoints: [],
            rightDragGraphics: { clear: vi.fn(), lineStyle: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), strokePath: vi.fn() },
        });

        const pointer = {
            x: 864,
            y: 608,
            worldX: 272,
            worldY: 566,
            rightButtonDown: () => true,
            event: { shiftKey: false },
        };
        const pointerDown = (manager as unknown as { handlePointerDown(value: unknown): void }).handlePointerDown.bind(manager);
        const pointerMove = (manager as unknown as { handlePointerMove(value: unknown): void }).handlePointerMove.bind(manager);
        const pointerUp = (manager as unknown as { handlePointerUp(value: unknown): void }).handlePointerUp.bind(manager);

        pointerDown(pointer);
        pointerMove(pointer);
        pointerUp(pointer);

        expect(commandFollowPath).not.toHaveBeenCalled();
        expect(commandAttack).toHaveBeenCalledWith([selectedUnit], enemyUnit);
        expect(commandMove).not.toHaveBeenCalled();
    });

    it('lets the idle-villager hotkey select a workforce worker that can immediately receive a job command', () => {
        const keyboardHandlers = new Map<string, () => void>();
        const pointerHandlers = new Map<string, Array<(pointer: unknown) => void>>();
        const eventEmit = vi.fn();
        const clearSelection = vi.fn();
        const deselectBuilding = vi.fn();
        const assignJob = vi.fn();
        const updateStats = vi.fn();
        const playUIClick = vi.fn();
        const playCommandAck = vi.fn();
        const selectionData = new Map<string, unknown>();
        const ring = { destroy: vi.fn(), setStrokeStyle: vi.fn() };
        ring.setStrokeStyle.mockReturnValue(ring);
        const visual = {
            active: true,
            visible: true,
            x: 120,
            y: 160,
            getData: vi.fn((key: string) => selectionData.get(key)),
            setData: vi.fn((key: string, value: unknown) => selectionData.set(key, value)),
            addAt: vi.fn(),
        };
        const centerOn = vi.fn();
        const villager = {
            id: 7,
            x: 120,
            y: 160,
            carryAmount: 0,
            carryType: null,
            visual,
        };
        const workerBuilding = {
            active: true,
            x: 180,
            y: 180,
            visual: { active: true, visible: true, x: 180, y: 180 },
            getData: vi.fn((key: string) => {
                if (key === 'owner') return 0;
                if (key === 'def') return { workerNeeds: 1 };
                if (key === 'assignedWorker') return undefined;
                return undefined;
            }),
        };
        const buildingVisual = {
            getData: vi.fn((key: string) => key === 'building' ? workerBuilding : undefined),
        };
        const keyboard = {
            on: vi.fn((event: string, handler: () => void) => keyboardHandlers.set(event, handler)),
            off: vi.fn(),
        };
        const scene = {
            cameras: { main: { getWorldPoint: vi.fn((x: number, y: number) => ({ x, y })), centerOn } },
            add: { ellipse: vi.fn(() => ring) },
            inputManager: { clearSelection, deselectBuilding, hasControlGroup: vi.fn(() => false) },
            input: {
                keyboard,
                hitTestPointer: vi.fn(() => [buildingVisual]),
                on: vi.fn((event: string, handler: (pointer: unknown) => void) => {
                    const handlers = pointerHandlers.get(event) ?? [];
                    handlers.push(handler);
                    pointerHandlers.set(event, handlers);
                }),
                off: vi.fn(),
            },
            villagerSystem: {
                getIdleVillagers: vi.fn(() => [villager]),
                getAllVillagers: vi.fn(() => [villager]),
                getVillagersByOwner: vi.fn(() => [villager]),
                assignJob,
                sendToRallyPoint: vi.fn(),
            },
            buildings: { getChildren: vi.fn(() => [workerBuilding]) },
            buildingManager: { isDemolishMode: false, previewBuildingType: null },
            proceduralSound: { playUIClick, playCommandAck },
            economySystem: { updateStats },
            feedbackSystem: { showFloatingText: vi.fn() },
            game: { events: { emit: eventEmit, on: vi.fn(), off: vi.fn() } },
            events: { once: vi.fn() },
        };
        const originalWindow = globalThis.window;
        vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });

        try {
            installVillagerWorkforceInput(scene as never);
            keyboardHandlers.get('keydown-TWO')?.();

            expect(centerOn).toHaveBeenCalledWith(120, 160);
            expect(clearSelection).toHaveBeenCalledOnce();
            expect(deselectBuilding).toHaveBeenCalledOnce();
            expect(selectionData.get('workforceSelectionRing')).toBe(ring);
            expect(playUIClick).toHaveBeenCalledOnce();
            expect(eventEmit).toHaveBeenLastCalledWith(EVENTS.SELECTION_CHANGED, {
                count: 1,
                counts: { [UnitType.VILLAGER]: 1 },
            });

            const rightClickPointer = {
                button: 2,
                x: 180,
                y: 180,
                rightButtonDown: () => true,
            };
            for (const handler of pointerHandlers.get('pointerdown') ?? []) handler(rightClickPointer);

            expect(assignJob).toHaveBeenCalledWith(villager, workerBuilding);
            expect(updateStats).toHaveBeenCalledOnce();
            expect(playCommandAck).toHaveBeenCalledOnce();
        } finally {
            vi.stubGlobal('window', originalWindow);
        }
    });
    it('attack-move: F then left-click issues an aggressive move order and resets the cursor', () => {
        const commandAttackMove = vi.fn();
        const commandMove = vi.fn();
        const setDefaultCursor = vi.fn();
        const playCommandAck = vi.fn();
        const selectedUnit = { unitType: UnitType.PIKESMAN, getData: vi.fn(() => 0) };
        const scene = {
            buildingManager: { isDemolishMode: false, previewBuildingType: null },
            input: { setDefaultCursor },
            proceduralSound: { playCommandAck },
            unitSystem: { commandAttackMove, commandMove, commandAttack: vi.fn() },
            units: { getChildren: vi.fn(() => []) },
            cameras: { main: { zoom: 1, getWorldPoint: vi.fn((x: number, y: number) => ({ x, y })) } },
        };
        const manager = Object.create(InputManager.prototype) as InputManager;
        Object.defineProperty(manager, 'scene', { value: scene });
        manager.selectedUnits = [selectedUnit] as never[];
        manager.selectedBuilding = null;

        const armAttackMove = (manager as unknown as { setAttackMoveArmed(armed: boolean): void }).setAttackMoveArmed.bind(manager);
        const pointerDown = (manager as unknown as { handlePointerDown(pointer: unknown): void }).handlePointerDown.bind(manager);

        armAttackMove(true);
        expect(setDefaultCursor).toHaveBeenCalledWith('crosshair');

        pointerDown({ worldX: 200, worldY: 120, rightButtonDown: () => false, event: { shiftKey: false } });

        expect(commandAttackMove).toHaveBeenCalledOnce();
        expect(commandAttackMove.mock.calls[0][0]).toEqual([selectedUnit]);
        expect(commandMove).not.toHaveBeenCalled();
        expect(playCommandAck).toHaveBeenCalledOnce();
        expect(setDefaultCursor).toHaveBeenLastCalledWith('default');
        const internal = manager as unknown as { attackMoveArmed: boolean };
        expect(internal.attackMoveArmed).toBe(false);
    });

    it('control groups: Ctrl+1 saves group and 1 recalls group; F1 selects combat units', () => {
        (globalThis as unknown as { window?: unknown }).window = {
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        };
        const keyboardHandlers = new Map<string, (event?: unknown) => void>();
        const keyboard = {
            on: vi.fn((event: string, handler: (event?: unknown) => void) => keyboardHandlers.set(event, handler)),
            off: vi.fn(),
        };
        const unit1 = {
            active: true,
            unitType: UnitType.PIKESMAN,
            setSelected: vi.fn(),
            getData: vi.fn((key: string) => key === 'owner' ? 0 : undefined),
        };
        const unit2 = {
            active: true,
            unitType: UnitType.ARCHER,
            setSelected: vi.fn(),
            getData: vi.fn((key: string) => key === 'owner' ? 0 : undefined),
        };
        const emit = vi.fn();
        const scene = {
            input: {
                keyboard,
                on: vi.fn(),
            },
            game: { events: { emit, on: vi.fn() } },
            cameras: {
                main: {
                    scrollX: 0,
                    scrollY: 0,
                    width: 800,
                    height: 600,
                    zoom: 1,
                    centerOn: vi.fn(),
                },
            },
            units: {
                getChildren: vi.fn(() => [
                    { ...unit1, visual: { x: 100, y: 100 } },
                    { ...unit2, visual: { x: 200, y: 200 } },
                ]),
            },
            villagerSystem: {
                getIdleVillagers: vi.fn(() => []),
            },
            buildingManager: {
                isDemolishMode: false,
                previewBuildingType: null,
            },
            add: {
                graphics: vi.fn(() => ({
                    setDepth: vi.fn().mockReturnThis(),
                })),
            },
            proceduralSound: { playUIClick: vi.fn() },
            events: {
                once: vi.fn(),
            },
        };

        const manager = new InputManager(scene as never);
        manager.selectedUnits = [unit1 as never, unit2 as never];

        // Ctrl+1: save control group 1
        keyboardHandlers.get('keydown-ONE')?.({ ctrlKey: true });

        // Clear current selection
        manager.clearSelection();
        expect(manager.selectedUnits.length).toBe(0);

        // 1: recall control group 1
        keyboardHandlers.get('keydown-ONE')?.({ ctrlKey: false });
        expect(manager.selectedUnits).toEqual([unit1, unit2]);
        expect(unit1.setSelected).toHaveBeenCalledWith(true);
        expect(unit2.setSelected).toHaveBeenCalledWith(true);

        // F1: select viewport combat units
        keyboardHandlers.get('keydown-F1')?.();
        expect(manager.selectedUnits.length).toBe(2);

        // WASD stays reserved for camera panning — A and S must not bind unit commands
        expect(keyboardHandlers.has('keydown-W')).toBe(false);
        expect(keyboardHandlers.has('keydown-A')).toBe(false);
        expect(keyboardHandlers.has('keydown-S')).toBe(false);
        expect(keyboardHandlers.has('keydown-D')).toBe(false);
        expect(keyboardHandlers.has('keydown-F')).toBe(true);

        // X: commandStop
        const commandStop = vi.fn();
        const commandHoldPosition = vi.fn();
        (scene as Record<string, unknown>).unitSystem = { commandStop, commandHoldPosition };
        keyboardHandlers.get('keydown-X')?.();
        expect(commandStop).toHaveBeenCalledWith(manager.selectedUnits);

        // H: commandHoldPosition
        keyboardHandlers.get('keydown-H')?.();
        expect(commandHoldPosition).toHaveBeenCalledWith(manager.selectedUnits);
    });

    it('control groups: Shift adds, double-tap jumps the camera, HUD recall works, and casualties leave the group', () => {
        const hudWindow = new EventTarget();
        (globalThis as unknown as { window?: unknown }).window = hudWindow;
        const keyboardHandlers = new Map<string, (event?: unknown) => void>();
        const shutdownHandlers: Array<() => void> = [];
        const makeUnit = (unitType: UnitType, x: number, y: number) => ({
            active: true,
            unitType,
            visual: { x, y },
            setSelected: vi.fn(),
            getData: vi.fn((key: string) => key === 'owner' ? 0 : undefined),
        });
        const pikes = makeUnit(UnitType.PIKESMAN, 100, 100);
        const archer = makeUnit(UnitType.ARCHER, 300, 100);
        const cavalry = makeUnit(UnitType.CAVALRY, 200, 400);
        const centerOn = vi.fn();
        const idleKey = { isDown: false };
        const getIdleVillagers = vi.fn(() => []);
        const scene = {
            input: { keyboard: { on: vi.fn((e: string, h: (event?: unknown) => void) => keyboardHandlers.set(e, h)) }, on: vi.fn(), setDefaultCursor: vi.fn() },
            game: { events: { emit: vi.fn(), on: vi.fn() } },
            cameras: { main: { scrollX: 0, scrollY: 0, width: 800, height: 600, zoom: 1, centerOn } },
            cursors: { left: idleKey, right: idleKey, up: idleKey, down: idleKey },
            wasd: { A: idleKey, D: idleKey, W: idleKey, S: idleKey },
            units: { getChildren: vi.fn(() => []) },
            villagerSystem: { getIdleVillagers },
            buildingManager: { isDemolishMode: false, previewBuildingType: null },
            proceduralSound: { playUIClick: vi.fn() },
            add: { graphics: vi.fn(() => ({ setDepth: vi.fn().mockReturnThis() })) },
            events: { once: vi.fn((event: string, handler: () => void) => { if (event === 'shutdown') shutdownHandlers.push(handler); }) },
        };
        const published: Array<Array<{ slot: number; count: number; leadType: string | null }>> = [];
        const unsubscribe = subscribeControlGroupSummaries((summaries) => published.push(summaries));
        const latest = () => published[published.length - 1];
        const now = vi.spyOn(performance, 'now');
        try {
            const manager = new InputManager(scene as never);
            const press = (key: string, event: Record<string, unknown> = {}) => keyboardHandlers.get(`keydown-${key}`)?.(event);

            manager.selectedUnits = [pikes as never, archer as never];
            press('THREE', { ctrlKey: true });
            manager.selectedUnits = [cavalry as never];
            press('THREE', { shiftKey: true });
            expect(latest()).toEqual([{ slot: 3, count: 3, leadType: UnitType.PIKESMAN }]);

            // Single tap selects without moving the camera; a quick second tap jumps to the centroid.
            now.mockReturnValue(1_000);
            press('THREE');
            expect(manager.selectedUnits).toEqual([pikes, archer, cavalry]);
            expect(centerOn).not.toHaveBeenCalled();
            now.mockReturnValue(1_250);
            press('THREE');
            expect(centerOn).toHaveBeenCalledOnce();
            expect(centerOn).toHaveBeenCalledWith(200, 200);
            // A slow repeat is just another recall.
            now.mockReturnValue(5_000);
            press('THREE');
            expect(centerOn).toHaveBeenCalledOnce();

            // The HUD chip recalls through a window event exactly like the hotkey.
            manager.clearSelection();
            hudWindow.dispatchEvent(new CustomEvent(RECALL_CONTROL_GROUP_EVENT, { detail: { slot: 3 } }));
            expect(manager.selectedUnits).toEqual([pikes, archer, cavalry]);

            // A casualty leaves the group on the next frame and the HUD count follows.
            cavalry.active = false;
            manager.update(16);
            expect(latest()).toEqual([{ slot: 3, count: 2, leadType: UnitType.PIKESMAN }]);
            manager.clearSelection();
            press('THREE');
            expect(manager.selectedUnits).toEqual([pikes, archer]);

            // Slot 2 keeps its idle-villager role until a group is bound there.
            press('TWO');
            expect(getIdleVillagers).toHaveBeenCalledOnce();
            press('TWO', { ctrlKey: true });
            manager.clearSelection();
            press('TWO');
            expect(getIdleVillagers).toHaveBeenCalledOnce();
            expect(manager.selectedUnits).toEqual([pikes, archer]);

            // Scene shutdown clears the HUD and detaches the window listener.
            shutdownHandlers.forEach((handler) => handler());
            expect(latest()).toEqual([]);
            manager.clearSelection();
            hudWindow.dispatchEvent(new CustomEvent(RECALL_CONTROL_GROUP_EVENT, { detail: { slot: 3 } }));
            expect(manager.selectedUnits).toEqual([]);
        } finally {
            now.mockRestore();
            unsubscribe();
        }
    });

    it('F2 / HUD Army button selects the whole map-wide army (no villagers), then jumps the camera on repeat', () => {
        const hudWindow = new EventTarget();
        (globalThis as unknown as { window?: unknown }).window = hudWindow;
        const keyboardHandlers = new Map<string, (event?: unknown) => void>();
        const makeUnit = (unitType: UnitType, x: number, y: number, owner = 0) => ({
            active: true,
            unitType,
            visual: { x, y },
            setSelected: vi.fn(),
            getData: vi.fn((key: string) => key === 'owner' ? owner : undefined),
        });
        const pikes = makeUnit(UnitType.PIKESMAN, 100, 100);
        const ram = makeUnit(UnitType.RAM, 900, 700); // far outside any viewport
        const villager = makeUnit(UnitType.VILLAGER, 120, 120);
        const enemy = makeUnit(UnitType.PIKESMAN, 500, 500, 1);
        const centerOn = vi.fn();
        const idleKey = { isDown: false };
        const units = [pikes, ram, villager, enemy];
        const scene = {
            input: { keyboard: { on: vi.fn((e: string, h: (event?: unknown) => void) => keyboardHandlers.set(e, h)) }, on: vi.fn(), setDefaultCursor: vi.fn() },
            game: { events: { emit: vi.fn(), on: vi.fn() } },
            cameras: { main: { scrollX: 0, scrollY: 0, width: 800, height: 600, zoom: 1, centerOn } },
            cursors: { left: idleKey, right: idleKey, up: idleKey, down: idleKey },
            wasd: { A: idleKey, D: idleKey, W: idleKey, S: idleKey },
            units: { getChildren: vi.fn(() => units) },
            villagerSystem: { getIdleVillagers: vi.fn(() => []) },
            buildingManager: { isDemolishMode: false, previewBuildingType: null },
            proceduralSound: { playUIClick: vi.fn() },
            add: { graphics: vi.fn(() => ({ setDepth: vi.fn().mockReturnThis() })) },
            events: { once: vi.fn() },
        };
        const counts: number[] = [];
        const unsubscribe = subscribeArmyCount((count) => counts.push(count));
        try {
            const manager = new InputManager(scene as never);
            manager.selectedUnits = [villager as never];

            manager.update(300);
            expect(counts).toEqual([2]);

            keyboardHandlers.get('keydown-F2')?.({});
            expect(manager.selectedUnits).toEqual([pikes, ram]);
            expect(centerOn).not.toHaveBeenCalled();

            hudWindow.dispatchEvent(new CustomEvent(SELECT_ARMY_EVENT));
            expect(centerOn).toHaveBeenCalledWith(500, 400);
            expect(manager.selectedUnits).toEqual([pikes, ram]);

            // F1 stays viewport-scoped and now includes siege.
            keyboardHandlers.get('keydown-F1')?.({});
            expect(manager.selectedUnits.length).toBeGreaterThan(0);
        } finally {
            unsubscribe();
            publishArmyCount(0);
        }
    });

    it('garrisonUnits skips inactive units, updates population for live units, and refreshes economy HUD', () => {
        const garrisonStore: Record<string, number> = {};
        const castle = {
            x: 300,
            y: 200,
            getData: vi.fn((key: string) => (key === 'garrison' ? garrisonStore : undefined)),
            setData: vi.fn(),
        };
        const liveVisual = { destroy: vi.fn() };
        const liveUnit = { active: true, unitType: UnitType.ARCHER, visual: liveVisual };
        const deadUnit = { active: false, unitType: UnitType.PIKESMAN, visual: { destroy: vi.fn() } };
        const destroySquad = vi.fn();
        const removeUnit = vi.fn();
        const updateStats = vi.fn();
        const showFloatingText = vi.fn();
        const scene = {
            population: 5,
            squadSystem: { destroySquad },
            units: { remove: removeUnit },
            economySystem: { updateStats },
            feedbackSystem: { showFloatingText },
            game: { events: { emit: vi.fn() } },
        };

        const manager = Object.create(InputManager.prototype) as InputManager;
        Object.defineProperty(manager, 'scene', { value: scene });
        manager.selectedUnits = [liveUnit, deadUnit] as never[];

        (manager as unknown as { garrisonUnits(c: unknown): void }).garrisonUnits(castle);

        expect(garrisonStore).toEqual({ [UnitType.ARCHER]: 1 });
        expect(destroySquad).toHaveBeenCalledTimes(1);
        expect(destroySquad).toHaveBeenCalledWith(liveUnit);
        expect(liveVisual.destroy).toHaveBeenCalledTimes(1);
        expect(deadUnit.visual.destroy).not.toHaveBeenCalled();
        expect(removeUnit).toHaveBeenCalledTimes(1);
        expect(scene.population).toBe(4);
        expect(manager.selectedUnits).toEqual([]);
        expect(updateStats).toHaveBeenCalledTimes(1);
        expect(showFloatingText).toHaveBeenCalledWith(300, 160, 'Units garrisoned', '#ffd700');
    });

    it('destroys garrisoned units, removes them from spatial hash, and prunes control groups', () => {
        let garrisonStore: Record<string, number> = {};
        const castle = {
            x: 300,
            y: 200,
            active: true,
            getData: (key: string) => (key === 'garrison' ? garrisonStore : key === 'hp' ? 800 : undefined),
            setData: (key: string, value: unknown) => {
                if (key === 'garrison') garrisonStore = value as Record<string, number>;
            },
        };
        const unitA = { active: true, unitType: UnitType.ARCHER, visual: { destroy: vi.fn() } };
        const unitB = { active: true, unitType: UnitType.PIKESMAN, visual: { destroy: vi.fn() } };
        const removeFromHash = vi.fn();
        const removeUnit = vi.fn();
        const scene = {
            population: 6,
            squadSystem: { destroySquad: vi.fn() },
            unitSpatialHash: { remove: removeFromHash },
            units: { remove: removeUnit },
            economySystem: { updateStats: vi.fn() },
            feedbackSystem: { showFloatingText: vi.fn() },
            game: { events: { emit: vi.fn() } },
        };

        const registry = new ControlGroupRegistry();
        registry.assign(1, [unitA as never, unitB as never]);
        registry.assign(2, [unitA as never]);
        publishControlGroupSummaries(registry.summaries());

        try {
            const manager = Object.create(InputManager.prototype) as InputManager;
            Object.defineProperty(manager, 'scene', { value: scene });
            Object.defineProperty(manager, 'controlGroups', { value: registry });
            manager.selectedUnits = [unitA] as never[];

            (manager as unknown as { garrisonUnits(c: unknown): void }).garrisonUnits(castle);

            expect(unitA.active).toBe(false);
            expect(removeFromHash).toHaveBeenCalledTimes(1);
            expect(removeFromHash).toHaveBeenCalledWith(unitA);
            expect(removeUnit).toHaveBeenCalledWith(unitA, true, true);
            expect(registry.has(2)).toBe(false);
            expect(registry.recall(1, 100)?.units).toEqual([unitB]);
            expect(currentControlGroupSummaries()).toEqual([
                { slot: 1, count: 1, leadType: UnitType.PIKESMAN },
            ]);
        } finally {
            publishControlGroupSummaries([]);
        }
    });

    it('rejects garrisoning into an inactive or destroyed Castle without consuming units', () => {
        const deadCastle = {
            x: 300,
            y: 200,
            active: true,
            getData: (key: string) => (key === 'hp' ? 0 : {}),
            setData: vi.fn(),
        };
        const inactiveCastle = {
            x: 300,
            y: 200,
            active: false,
            getData: (key: string) => (key === 'hp' ? 800 : {}),
            setData: vi.fn(),
        };
        const unit = { active: true, unitType: UnitType.ARCHER, visual: { destroy: vi.fn() } };
        const removeUnit = vi.fn();
        const scene = {
            population: 5,
            squadSystem: { destroySquad: vi.fn() },
            unitSpatialHash: { remove: vi.fn() },
            units: { remove: removeUnit },
            economySystem: { updateStats: vi.fn() },
            feedbackSystem: { showFloatingText: vi.fn() },
            game: { events: { emit: vi.fn() } },
        };

        const manager = Object.create(InputManager.prototype) as InputManager;
        Object.defineProperty(manager, 'scene', { value: scene });
        manager.selectedUnits = [unit] as never[];

        const garrison = (manager as unknown as { garrisonUnits(c: unknown): void }).garrisonUnits.bind(manager);
        garrison(deadCastle);
        garrison(inactiveCastle);

        expect(unit.active).toBe(true);
        expect(removeUnit).not.toHaveBeenCalled();
        expect(scene.population).toBe(5);
        expect(manager.selectedUnits).toEqual([unit]);
        expect(deadCastle.setData).not.toHaveBeenCalled();
        expect(inactiveCastle.setData).not.toHaveBeenCalled();
    });

    it('allows single-click and box-selection of Battering Rams (UnitType.RAM) while excluding animals', () => {
        const emit = vi.fn();
        const ram = {
            unitType: UnitType.RAM,
            visual: { x: 120, y: 140 },
            setSelected: vi.fn(),
            getData: vi.fn((key: string) => (key === 'owner' ? 0 : undefined)),
        };
        const animal = {
            unitType: UnitType.ANIMAL,
            visual: { x: 130, y: 150 },
            setSelected: vi.fn(),
            getData: vi.fn((key: string) => (key === 'owner' ? 0 : undefined)),
        };
        const ramVisual = { getData: vi.fn((key: string) => (key === 'unit' ? ram : undefined)) };
        const hitTestPointer = vi.fn().mockReturnValueOnce([ramVisual]);
        const scene = {
            input: { hitTestPointer },
            game: { events: { emit } },
            proceduralSound: { playUIClick: vi.fn() },
            units: { getChildren: vi.fn(() => [ram, animal]) },
        };
        const manager = Object.create(InputManager.prototype) as InputManager;
        (manager as unknown as { context: unknown }).context = {
            scene,
            entities: { getUnits: () => scene.units },
            systems: { getProceduralSound: () => scene.proceduralSound },
        };
        manager.selectedUnits = [];
        manager.selectedBuilding = null;
        (manager as unknown as { attackMoveArmed: boolean }).attackMoveArmed = false;

        (manager as unknown as { handleSingleSelection(p: unknown): void }).handleSingleSelection({ x: 120, y: 140 });
        expect(manager.selectedUnits).toEqual([ram]);
        expect(ram.setSelected).toHaveBeenCalledWith(true);

        (manager as unknown as { selectUnitsInIsoRect(r: unknown): void }).selectUnitsInIsoRect({
            contains: () => true,
        });
        expect(manager.selectedUnits).toEqual([ram]);
        expect(animal.setSelected).not.toHaveBeenCalled();
    });

    it('deselects the previous building when clicking directly onto a different building', () => {
        const emit = vi.fn();
        const makeBuilding = (type: string) => {
            const ring = { visible: false };
            const b = {
                setSelected: vi.fn(),
                visual: { getData: (key: string) => (key === 'ring' ? ring : undefined) },
                getData: (key: string) => (key === 'def' ? { type } : undefined),
            };
            const hit = { getData: (key: string) => (key === 'building' ? b : undefined) };
            return { b, ring, hit };
        };
        const first = makeBuilding('Barracks');
        const second = makeBuilding('Town Center');

        const hitTestPointer = vi.fn()
            .mockReturnValueOnce([first.hit])
            .mockReturnValueOnce([second.hit]);
        const scene = {
            input: { hitTestPointer },
            game: { events: { emit } },
        };
        const manager = Object.create(InputManager.prototype) as InputManager;
        (manager as unknown as { context: unknown }).context = {
            scene,
            entities: { getUnits: () => ({ getChildren: () => [] }) },
            systems: { getProceduralSound: () => ({ playUIClick: vi.fn() }) },
        };
        manager.selectedUnits = [];
        manager.selectedBuilding = null;
        (manager as unknown as { attackMoveArmed: boolean }).attackMoveArmed = false;

        const handleSingle = (manager as unknown as { handleSingleSelection(p: unknown): void }).handleSingleSelection.bind(manager);
        handleSingle({ x: 100, y: 100 });
        expect(manager.selectedBuilding).toBe(first.b);
        expect(first.ring.visible).toBe(true);

        handleSingle({ x: 200, y: 200 });
        expect(first.b.setSelected).toHaveBeenCalledWith(false);
        expect(first.ring.visible).toBe(false);
        expect(manager.selectedBuilding).toBe(second.b);
        expect(second.ring.visible).toBe(true);
    });

    it('ignores Ctrl+2 and Shift+2 in VillagerWorkforceInput so control-group binding does not jump to an idle villager', () => {
        const hudWindow = new EventTarget();
        (globalThis as unknown as { window?: unknown }).window = hudWindow;
        const keyboardHandlers = new Map<string, (event?: unknown) => void>();
        const centerOn = vi.fn();
        const idleVillager = {
            id: 'v-1',
            owner: 0,
            x: 240,
            y: 360,
            visual: { active: true, visible: true, x: 240, y: 360, getData: vi.fn(), setData: vi.fn(), addAt: vi.fn() },
        };
        const scene = {
            input: {
                on: vi.fn(),
                off: vi.fn(),
                keyboard: {
                    on: vi.fn((e: string, h: (event?: unknown) => void) => keyboardHandlers.set(e, h)),
                    off: vi.fn(),
                },
            },
            game: { events: { emit: vi.fn(), on: vi.fn(), off: vi.fn() } },
            events: { on: vi.fn(), off: vi.fn(), once: vi.fn() },
            cameras: { main: { centerOn, pan: vi.fn() } },
            villagerSystem: { getIdleVillagers: vi.fn(() => [idleVillager]), getVillagersByOwner: vi.fn(() => [idleVillager]) },
            inputManager: { clearSelection: vi.fn(), deselectBuilding: vi.fn(), hasControlGroup: vi.fn(() => false), focusCameraOn: vi.fn() },
            proceduralSound: { playUIClick: vi.fn() },
            add: { ellipse: vi.fn(() => ({ setStrokeStyle: vi.fn().mockReturnThis(), destroy: vi.fn() })) },
        };

        installVillagerWorkforceInput(scene as never);
        const handler = keyboardHandlers.get('keydown-TWO');
        expect(handler).toBeTypeOf('function');

        handler?.({ ctrlKey: true });
        handler?.({ metaKey: true });
        handler?.({ shiftKey: true });
        expect(centerOn).not.toHaveBeenCalled();

        handler?.({});
        // Idle-villager focus now glides through InputManager.focusCameraOn
        // instead of snapping with centerOn.
        expect((scene.inputManager as { focusCameraOn: ReturnType<typeof vi.fn> }).focusCameraOn).toHaveBeenCalledOnce();
        expect((scene.inputManager as { focusCameraOn: ReturnType<typeof vi.fn> }).focusCameraOn).toHaveBeenCalledWith(240, 360);
        expect(centerOn).not.toHaveBeenCalled();
    });
});
