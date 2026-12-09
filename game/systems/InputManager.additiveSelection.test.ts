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
                contains() { return true; }
            },
        },
        Scenes: { Events: { SHUTDOWN: 'shutdown' } },
    },
}));

vi.mock('../MainScene', () => ({ MainScene: class MainScene {} }));

import { InputManager } from './InputManager';

describe('InputManager additive selection', () => {
    it('adds units with Shift-click, removes an already selected unit, and keeps the group on an empty Shift-click', () => {
        const emit = vi.fn();
        const playUIClick = vi.fn();
        const makeUnit = (type: UnitType) => ({
            unitType: type,
            setSelected: vi.fn(),
            getData: vi.fn((key: string) => key === 'owner' ? 0 : undefined),
        });
        const pike = makeUnit(UnitType.PIKESMAN);
        const archer = makeUnit(UnitType.ARCHER);
        const visual = (unit: unknown) => ({ getData: (key: string) => key === 'unit' ? unit : undefined });
        const hitTestPointer = vi.fn()
            .mockReturnValueOnce([visual(pike)])
            .mockReturnValueOnce([visual(archer)])
            .mockReturnValueOnce([visual(pike)])
            .mockReturnValueOnce([]);
        const scene = {
            input: { hitTestPointer },
            game: { events: { emit } },
            proceduralSound: { playUIClick },
            cameras: { main: { zoom: 1, getWorldPoint: vi.fn((x: number, y: number) => ({ x, y })) } },
        };
        const manager = Object.create(InputManager.prototype) as InputManager;
        Object.defineProperty(manager, 'scene', { value: scene });
        manager.selectedUnits = [];
        manager.selectedBuilding = null;

        const select = (manager as unknown as { handleSingleSelection(pointer: unknown): void }).handleSingleSelection.bind(manager);

        select({ worldX: 100, worldY: 100, event: { shiftKey: false } });
        expect(manager.selectedUnits).toEqual([pike]);

        select({ worldX: 140, worldY: 140, event: { shiftKey: true } });
        expect(manager.selectedUnits).toEqual([pike, archer]);
        expect(archer.setSelected).toHaveBeenCalledWith(true);
        expect(emit).toHaveBeenLastCalledWith(EVENTS.SELECTION_CHANGED, {
            count: 2,
            counts: { [UnitType.PIKESMAN]: 1, [UnitType.ARCHER]: 1 },
        });

        select({ worldX: 100, worldY: 100, event: { shiftKey: true } });
        expect(manager.selectedUnits).toEqual([archer]);
        expect(pike.setSelected).toHaveBeenLastCalledWith(false);

        select({ worldX: 300, worldY: 300, event: { shiftKey: true } });
        expect(manager.selectedUnits).toEqual([archer]);
    });

    it('keeps the previous group when Shift-box-selecting more units', () => {
        const emit = vi.fn();
        const makeUnit = (type: UnitType) => ({
            unitType: type,
            visual: { x: 10, y: 10 },
            setSelected: vi.fn(),
            getData: vi.fn((key: string) => key === 'owner' ? 0 : undefined),
        });
        const pike = makeUnit(UnitType.PIKESMAN);
        const archer = makeUnit(UnitType.ARCHER);
        const scene = {
            game: { events: { emit } },
            units: { getChildren: vi.fn(() => [pike, archer]) },
        };
        const manager = Object.create(InputManager.prototype) as InputManager;
        Object.defineProperty(manager, 'scene', { value: scene });
        manager.selectedUnits = [pike] as never[];
        manager.selectedBuilding = null;

        const selectRect = (manager as unknown as { selectUnitsInIsoRect(rect: unknown, additive?: boolean): void }).selectUnitsInIsoRect.bind(manager);
        const rect = { contains: () => true };

        selectRect(rect, true);
        expect(manager.selectedUnits).toEqual([pike, archer]);
        expect(pike.setSelected).not.toHaveBeenCalled();
        expect(archer.setSelected).toHaveBeenCalledWith(true);
        expect(emit).toHaveBeenLastCalledWith(EVENTS.SELECTION_CHANGED, {
            count: 2,
            counts: { [UnitType.PIKESMAN]: 1, [UnitType.ARCHER]: 1 },
        });

        selectRect(rect, false);
        expect(emit).toHaveBeenLastCalledWith(EVENTS.SELECTION_CHANGED, {
            count: 2,
            counts: { [UnitType.PIKESMAN]: 1, [UnitType.ARCHER]: 1 },
        });
    });
});
