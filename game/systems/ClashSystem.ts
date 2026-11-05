/**
 * ClashSystem - Triggers epic "meatgrinder" visual effects when armies clash
 */

import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { EVENTS } from '../../constants';
import { triggerMeatGrinder } from '../utils/MeatGrinderEffect';

export interface ClashAlert {
    x: number;
    y: number;
    timestamp: number;
}

export class ClashSystem {
    private readonly context: GameContext<MainScene>;
    private static readonly MAX_ALERTS = 16;
    private static activeAlerts: ClashAlert[] = [];

    private readonly clashStartHandler = (data: { x: number; y: number }): void => {
        this.handleClash(data.x, data.y);
    };

    constructor(ctx: GameContext<MainScene> | MainScene) {
        this.context = normalizeGameContext(ctx);
        this.registerListeners();
    }

    private registerListeners(): void {
        this.context.events.on(EVENTS.CLASH_START, this.clashStartHandler);
    }

    private handleClash(x: number, y: number): void {
        ClashSystem.recordClashAlert(x, y, Date.now());
        triggerMeatGrinder(this.context.scene, x, y);
    }

    public static recordClashAlert(x: number, y: number, timestamp: number): void {
        this.activeAlerts.push({ x, y, timestamp });
        if (this.activeAlerts.length > this.MAX_ALERTS) {
            this.activeAlerts.shift();
        }
    }

    public static getActiveClashAlerts(currentTimeMs: number, maxAgeMs: number = 3000): ClashAlert[] {
        return this.activeAlerts.filter(alert => (currentTimeMs - alert.timestamp) <= maxAgeMs);
    }

    public static clearClashAlerts(): void {
        this.activeAlerts = [];
    }

    update(): void {
        // No per-frame logic needed
    }

    /**
     * Remove only this system's CLASH_START listener so other event consumers survive teardown.
     */
    public destroy(): void {
        this.context.events.off(EVENTS.CLASH_START, this.clashStartHandler);
    }
}
