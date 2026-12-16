/**
 * ClashSystem - Triggers epic "meatgrinder" visual effects when armies clash
 */

import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { EVENTS } from '../../constants';
import { resetMeatGrinderState, triggerMeatGrinder } from '../utils/MeatGrinderEffect';

export interface ClashAlert {
    x: number;
    y: number;
    timestamp: number;
}

export class ClashSystem {
    private readonly context: GameContext<MainScene>;
    private static readonly MAX_ALERTS = 16;
    private static activeAlerts: ClashAlert[] = [];
    private destroyed = false;

    private readonly clashStartHandler = (data: { x: number; y: number }): void => {
        this.handleClash(data.x, data.y);
    };

    private readonly handleSceneShutdown = (): void => {
        this.destroy();
    };

    constructor(ctx: GameContext<MainScene> | MainScene) {
        this.context = normalizeGameContext(ctx);
        this.registerListeners();
    }

    private registerListeners(): void {
        this.context.events.on(EVENTS.CLASH_START, this.clashStartHandler);
        this.context.scene?.events?.once?.('shutdown', this.handleSceneShutdown);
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
        if (this.activeAlerts.length === 0) return [];
        return this.activeAlerts.filter(alert => (currentTimeMs - alert.timestamp) <= maxAgeMs);
    }

    public static clearClashAlerts(): void {
        this.activeAlerts.length = 0;
    }

    update(): void {
        // No per-frame logic needed
    }

    /**
     * Idempotent teardown: remove only this system's CLASH_START and SHUTDOWN
     * listeners, reset per-scene clash VFX state, and clear stale match alerts.
     */
    public destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.context.events.off(EVENTS.CLASH_START, this.clashStartHandler);
        this.context.scene?.events?.off?.('shutdown', this.handleSceneShutdown);
        if (this.context.scene) {
            resetMeatGrinderState(this.context.scene);
        }
        ClashSystem.clearClashAlerts();
    }
}
