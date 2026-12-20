import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
    default: {
        Math: {
            Vector2: class Vector2 {
                constructor(public x = 0, public y = 0) {}
                set(x: number, y: number) { this.x = x; this.y = y; return this; }
                distance(other: { x: number; y: number }) {
                    return Math.hypot(this.x - other.x, this.y - other.y);
                }
            },
            Distance: {
                Between: (x1: number, y1: number, x2: number, y2: number) => Math.hypot(x2 - x1, y2 - y1),
            },
        },
        Geom: {
            Rectangle: class Rectangle {
                constructor(public x = 0, public y = 0, public width = 0, public height = 0) {}
                setTo() { return this; }
                contains() { return true; }
            },
        },
        Scenes: { Events: { SHUTDOWN: 'shutdown' } },
    },
}));

vi.mock('../MainScene', () => ({ MainScene: class MainScene {} }));

import { BuildingType } from '../../types';
import { toIsoElev } from '../utils/iso';
import { resolveCursorAlignedPlacement } from './buildingPlacementSnap';
import { InputManager } from './InputManager';

function makeGraphicsSpy() {
    return {
        clear: vi.fn(),
        lineStyle: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        strokePath: vi.fn(),
    };
}

describe('Cursor alignment across building placement, soldier pathways, and Barracks waypoints', () => {
    it('routes building preview and tryBuild through cameras.main.getWorldPoint instead of stale pointer.worldX/Y', () => {
        const updatePreview = vi.fn();
        const tryBuild = vi.fn();
        const getWorldPoint = vi.fn((x: number, y: number) => ({ x: x * 2 + 100, y: y * 2 - 50 }));

        const manager = Object.create(InputManager.prototype) as InputManager;
        Object.defineProperty(manager, '_context', {
            value: {
                scene: {
                    cameras: { main: { zoom: 1.5, getWorldPoint } },
                    input: { hitTestPointer: () => [] },
                },
                systems: {
                    getMinimapSystem: () => ({ isPointerOnMinimap: () => false }),
                    getBuildingManager: () => ({
                        isDemolishMode: false,
                        previewBuildingType: BuildingType.HOUSE,
                        updatePreview,
                        tryBuild,
                    }),
                },
            },
            writable: true,
        });

        const pointer = {
            x: 300,
            y: 200,
            // Deliberately stale/mismatched world coords (e.g. from uiCamera or pre-zoom)
            worldX: 300,
            worldY: 200,
            rightButtonDown: () => false,
            event: { shiftKey: false },
        };

        (manager as unknown as { handlePointerMove(p: unknown): void }).handlePointerMove(pointer);
        (manager as unknown as { handlePointerDown(p: unknown): void }).handlePointerDown(pointer);

        expect(getWorldPoint).toHaveBeenCalledWith(300, 200);
        expect(updatePreview).toHaveBeenCalledWith(700, 350);
        expect(tryBuild).toHaveBeenCalledWith(700, 350);
    });

    it('aligns building placement center to elevated terrain under the cursor', () => {
        const elevation = 0.7; // 64px vertical lift
        const getHeight = () => elevation;
        const ground = { x: 640, y: 480 };
        const cursorIso = toIsoElev(ground.x, ground.y, elevation);

        const placement = resolveCursorAlignedPlacement(cursorIso.x, cursorIso.y, 32, 32, 16, getHeight);
        const projectedCenter = toIsoElev(placement.centerX, placement.centerY, elevation);

        expect(Math.abs(placement.centerX - ground.x)).toBeLessThanOrEqual(8);
        expect(Math.abs(placement.centerY - ground.y)).toBeLessThanOrEqual(8);
        expect(Math.abs(projectedCenter.x - cursorIso.x)).toBeLessThanOrEqual(16);
        expect(Math.abs(projectedCenter.y - cursorIso.y)).toBeLessThanOrEqual(8);
    });

    it('aligns soldier move, right-drag pathway preview, and Barracks waypoint to elevated terrain under the cursor', () => {
        const elevation = 0.68; // 60px vertical lift
        const getHeightInterpolated = vi.fn(() => elevation);
        const commandMove = vi.fn();
        const commandFollowPath = vi.fn();
        const commandFormationMove = vi.fn();
        const playCommandAck = vi.fn();
        const setWaypoint = vi.fn();
        const rightDragGraphics = makeGraphicsSpy();

        const groundA = { x: 500, y: 400 };
        const groundB = { x: 620, y: 460 };
        const isoA = toIsoElev(groundA.x, groundA.y, elevation);
        const isoB = toIsoElev(groundB.x, groundB.y, elevation);

        const manager = Object.create(InputManager.prototype) as InputManager;
        Object.defineProperty(manager, '_context', {
            value: {
                scene: {
                    cameras: { main: { zoom: 1, getWorldPoint: (x: number, y: number) => ({ x, y }) } },
                    input: { hitTestPointer: () => [] },
                },
                entities: {
                    getUnits: () => ({ getChildren: () => [] }),
                },
                systems: {
                    getMinimapSystem: () => ({ isPointerOnMinimap: () => false }),
                    getBuildingManager: () => ({ isDemolishMode: false, previewBuildingType: null }),
                    getTerrainSystem: () => ({ getHeightInterpolated, getHeightAt: getHeightInterpolated }),
                    getUnitSystem: () => ({ commandMove, commandFollowPath, commandFormationMove }),
                    getProceduralSound: () => ({ playCommandAck }),
                },
            },
            writable: true,
        });
        Object.assign(manager as unknown as Record<string, unknown>, {
            rightDragGraphics,
            rightDragScreenStart: { x: 0, y: 0, set(x: number, y: number) { this.x = x; this.y = y; } },
            rightDragPoints: [],
            isRightDragging: false,
            rightDragMoved: false,
            isDragging: false,
        });

        // 1. Barracks waypoint on elevated terrain
        manager.selectedUnits = [];
        manager.selectedBuilding = {
            getData: (key: string) => (key === 'owner' ? 0 : key === 'def' ? { type: BuildingType.BARRACKS } : undefined),
            setWaypoint,
        } as never;

        (manager as unknown as { handleRightClick(p: unknown): void }).handleRightClick({
            x: isoA.x,
            y: isoA.y,
            worldX: isoA.x,
            worldY: isoA.y,
            event: { shiftKey: false },
        });
        expect(setWaypoint).toHaveBeenCalledOnce();
        expect(setWaypoint.mock.calls[0][0]).toBeCloseTo(groundA.x, 1);
        expect(setWaypoint.mock.calls[0][1]).toBeCloseTo(groundA.y, 1);

        // 2. Soldier single right-click move on elevated terrain
        manager.selectedBuilding = null;
        manager.selectedUnits = [{ unitType: 'Pikesman' } as never];
        (manager as unknown as { handleRightClick(p: unknown): void }).handleRightClick({
            x: isoB.x,
            y: isoB.y,
            worldX: isoB.x,
            worldY: isoB.y,
            event: { shiftKey: false },
        });
        expect(commandMove).toHaveBeenCalledOnce();
        expect(commandMove.mock.calls[0][1].x).toBeCloseTo(groundB.x, 1);
        expect(commandMove.mock.calls[0][1].y).toBeCloseTo(groundB.y, 1);

        // 3. Soldier Alt+right-drag pathway on elevated terrain (both stored waypoints AND drawn preview line)
        (manager as unknown as { handlePointerDown(p: unknown): void }).handlePointerDown({
            x: isoA.x,
            y: isoA.y,
            worldX: isoA.x,
            worldY: isoA.y,
            rightButtonDown: () => true,
            event: { shiftKey: false, altKey: true },
        });
        (manager as unknown as { handlePointerMove(p: unknown): void }).handlePointerMove({
            x: isoB.x,
            y: isoB.y,
            worldX: isoB.x,
            worldY: isoB.y,
            event: { shiftKey: false, altKey: true },
        });
        (manager as unknown as { handlePointerUp(p: unknown): void }).handlePointerUp({
            x: isoB.x,
            y: isoB.y,
            worldX: isoB.x,
            worldY: isoB.y,
            event: { shiftKey: false, altKey: true },
        });

        expect(rightDragGraphics.moveTo).toHaveBeenCalled();
        expect(rightDragGraphics.moveTo.mock.calls[0][0]).toBeCloseTo(isoA.x, 1);
        expect(rightDragGraphics.moveTo.mock.calls[0][1]).toBeCloseTo(isoA.y, 1);
        expect(rightDragGraphics.lineTo).toHaveBeenCalled();
        expect(rightDragGraphics.lineTo.mock.calls[0][0]).toBeCloseTo(isoB.x, 1);
        expect(rightDragGraphics.lineTo.mock.calls[0][1]).toBeCloseTo(isoB.y, 1);

        expect(commandFollowPath).toHaveBeenCalledOnce();
        const pathPts = commandFollowPath.mock.calls[0][1] as Array<{ x: number; y: number }>;
        expect(pathPts[0].x).toBeCloseTo(groundA.x, 1);
        expect(pathPts[0].y).toBeCloseTo(groundA.y, 1);
        expect(pathPts[1].x).toBeCloseTo(groundB.x, 1);
        expect(pathPts[1].y).toBeCloseTo(groundB.y, 1);

        // 4. Default right-drag triggers Total War tactical formation deployment on elevated terrain
        (manager as unknown as { handlePointerDown(p: unknown): void }).handlePointerDown({
            x: isoA.x,
            y: isoA.y,
            worldX: isoA.x,
            worldY: isoA.y,
            rightButtonDown: () => true,
            event: { shiftKey: false, altKey: false },
        });
        (manager as unknown as { handlePointerMove(p: unknown): void }).handlePointerMove({
            x: isoB.x,
            y: isoB.y,
            worldX: isoB.x,
            worldY: isoB.y,
            event: { shiftKey: false, altKey: false },
        });
        (manager as unknown as { handlePointerUp(p: unknown): void }).handlePointerUp({
            x: isoB.x,
            y: isoB.y,
            worldX: isoB.x,
            worldY: isoB.y,
            event: { shiftKey: false, altKey: false },
        });
        expect(commandFormationMove).toHaveBeenCalledOnce();
        const plan = commandFormationMove.mock.calls[0][1];
        expect(plan.center.x).toBeCloseTo((groundA.x + groundB.x) / 2, 1);
        expect(plan.center.y).toBeCloseTo((groundA.y + groundB.y) / 2, 1);
    });
});
