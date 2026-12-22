import Phaser from 'phaser';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { toIsoElevInto, type Point2D } from '../utils/iso';
import { EVENTS } from '../../constants';
import { AttackAlertLog, attackAlertMessage, type AttackAlert, type AttackAlertKind } from './attackAlerts';
import { formatSeasonTransitionMessage, resolveUrbanEventLocation } from '../runtime/RealmFeedbackLocationModel';
import { normalizeNotificationLocation, type NotificationLocation } from '../runtime/NotificationFeedModel';

export interface Notification {
    id: number;
    text: string;
    severity: 'info' | 'warning' | 'danger' | 'success';
    timestamp: number;
    duration: number;
    personality?: string;
    senderName?: string;
    x?: number;
    y?: number;
}

export class FeedbackSystem {
    private readonly context: GameContext<MainScene>;
    private notifications: Notification[] = [];
    private nextId = 1;
    private static readonly MAX_NOTIFICATIONS = 50;
    private readonly notificationHandler: (data?: {
        text?: string;
        message?: string;
        severity?: Notification['severity'];
        type?: Notification['severity'] | string;
        duration?: number;
        x?: number;
        y?: number;
    } | null) => void;
    private readonly shutdownHandler: () => void;
    private gameEvents: Phaser.Events.EventEmitter | null = null;
    private destroyed = false;
    private readonly attackAlerts = new AttackAlertLog();
    private static readonly NO_ATTACK_PINGS: Array<AttackAlert & { age: number }> = [];
    private static readonly SHUTDOWN_EVENT = Phaser.Scenes?.Events?.SHUTDOWN ?? 'shutdown';
    private readonly isoScratch: Point2D = { x: 0, y: 0 };
    private readonly activeAlertScratch: AttackAlert[] = [];
    private readonly activePingScratch: Array<AttackAlert & { age: number }> = [];
    private readonly activePingPool: Array<AttackAlert & { age: number }> = [];
    private static readonly VFX_CULL_MARGIN = 160;
    private static readonly ALERT_CYCLE_WINDOW_MS = 2_500;
    private lastAlertJumpAt = Number.NEGATIVE_INFINITY;
    private lastAlertJumpId: number | null = null;
    /** Wall-clock stamp of the previous update while the match was paused. */
    private lastPausedUpdateAt: number | null = null;

    private static readonly DAMAGE_COLOR_MAP: Readonly<Record<string, string>> = {
        Hack: '#ef4444',
        Pierce: '#f97316',
        Crush: '#fbbf24',
    };
    private static readonly SPARK_COLOR_MAP: Readonly<Record<string, number>> = {
        Hack: 0xff4444,
        Pierce: 0xff8800,
        Crush: 0xffcc00,
    };
    private static readonly RESOURCE_COLOR_MAP: Readonly<Record<string, string>> = {
        Wood: '#4ade80',
        Food: '#facc15',
        Gold: '#fbbf24',
    };

    // ── Object pools for ephemeral damage/spark/text/impact effects ─────
    private textPool: Phaser.GameObjects.Text[] = [];
    private sparkPool: Phaser.GameObjects.Arc[] = [];
    private floatingTextPool: Phaser.GameObjects.Text[] = [];
    private deathRingPool: Phaser.GameObjects.Arc[] = [];
    private deathFlashPool: Phaser.GameObjects.Arc[] = [];

    private activeText = 0;
    private activeSpark = 0;
    private activeFloatingText = 0;
    private activeDeathRing = 0;
    private activeDeathFlash = 0;

    private static readonly MAX_ACTIVE_TEXT = 80;
    private static readonly MAX_ACTIVE_SPARK = 120;
    private static readonly MAX_ACTIVE_FLOATING_TEXT = 60;
    private static readonly MAX_ACTIVE_DEATH_RING = 40;
    private static readonly MAX_ACTIVE_DEATH_FLASH = 40;

    private static readonly MAX_POOL_TEXT = 80;
    private static readonly MAX_POOL_SPARK = 120;
    private static readonly MAX_POOL_FLOATING_TEXT = 60;
    private static readonly MAX_POOL_DEATH_RING = 40;
    private static readonly MAX_POOL_DEATH_FLASH = 40;

    private static resolveNotificationSeverity(raw?: string): Notification['severity'] {
        if (raw === 'warning' || raw === 'danger' || raw === 'success' || raw === 'info') {
            return raw;
        }
        return 'info';
    }

    constructor(ctx: GameContext<MainScene> | MainScene) {
        this.context = normalizeGameContext(ctx);
        this.notificationHandler = (data) => {
            if (!data) return;
            const text = typeof data.text === 'string' && data.text.trim().length > 0
                ? data.text
                : (typeof data.message === 'string' && data.message.trim().length > 0 ? data.message : '');
            if (!text) return;
            const severity = FeedbackSystem.resolveNotificationSeverity(data.severity ?? data.type);
            this.addNotification(text, severity, data.duration, undefined, undefined, normalizeNotificationLocation(data.x, data.y));
        };
        this.shutdownHandler = () => {
            this.destroy();
        };
        this.context.events.on(EVENTS.NOTIFICATION, this.notificationHandler);
        const gameEvents = (this.context.scene as unknown as { game?: { events?: Phaser.Events.EventEmitter } })?.game?.events;
        if (gameEvents && gameEvents !== this.context.events && typeof gameEvents.on === 'function') {
            this.gameEvents = gameEvents;
            this.gameEvents.on(EVENTS.NOTIFICATION, this.notificationHandler);
        }
        this.context.events.once?.(FeedbackSystem.SHUTDOWN_EVENT, this.shutdownHandler);
    }

    /** Release scene listeners and pooled display objects when the system is discarded. */
    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.context.events.off(EVENTS.NOTIFICATION, this.notificationHandler);
        if (this.gameEvents) {
            this.gameEvents.off?.(EVENTS.NOTIFICATION, this.notificationHandler);
            this.gameEvents = null;
        }
        this.context.events.off?.(FeedbackSystem.SHUTDOWN_EVENT, this.shutdownHandler);

        const pools = [
            this.textPool,
            this.sparkPool,
            this.floatingTextPool,
            this.deathRingPool,
            this.deathFlashPool,
        ];
        for (const pool of pools) {
            for (const object of pool) object.destroy();
            pool.length = 0;
        }
        this.activeText = 0;
        this.activeSpark = 0;
        this.activeFloatingText = 0;
        this.activeDeathRing = 0;
        this.activeDeathFlash = 0;
        this.notifications.length = 0;
        this.attackAlerts.clear();
        this.activeAlertScratch.length = 0;
        this.activePingScratch.length = 0;
        this.activePingPool.length = 0;
        this.lastAlertJumpId = null;
        this.lastAlertJumpAt = Number.NEGATIVE_INFINITY;
        this.lastPausedUpdateAt = null;
    }

    addNotification(
        text: string,
        severity: Notification['severity'] = 'info',
        duration = 4000,
        personality?: string,
        senderName?: string,
        location?: NotificationLocation,
    ): number {
        if (this.destroyed) return -1;
        const id = this.nextId++;
        const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 4000;
        const normalizedLocation = normalizeNotificationLocation(location?.x, location?.y);
        this.notifications.push({
            id,
            text,
            severity,
            timestamp: Date.now(),
            duration: safeDuration,
            personality,
            senderName,
            ...(normalizedLocation ? { x: normalizedLocation.x, y: normalizedLocation.y } : {}),
        });
        if (this.notifications.length > FeedbackSystem.MAX_NOTIFICATIONS) {
            this.notifications.shift();
        }
        return id;
    }

    getNotifications(): readonly Notification[] {
        return this.notifications;
    }

    dismissNotification(id: number): void {
        const idx = this.notifications.findIndex(n => n.id === id);
        if (idx !== -1) this.notifications.splice(idx, 1);
    }

    update(_time: number, _delta: number): void {
        const list = this.notifications;
        const paused = (this.context.scene as unknown as { isPaused?: boolean })?.isPaused === true;
        const now = Date.now();
        if (paused) {
            // The world is frozen, so alert cards must not expire while the player
            // reads them. Advance timestamps with wall time so both remaining
            // lifetime and the HUD "Xs ago" label stay frozen until resume.
            if (this.lastPausedUpdateAt !== null) {
                const drift = now - this.lastPausedUpdateAt;
                if (drift > 0) {
                    for (let i = 0; i < list.length; i++) list[i].timestamp += drift;
                }
            }
            this.lastPausedUpdateAt = now;
            return;
        }
        this.lastPausedUpdateAt = null;
        const len = list.length;
        if (len === 0) return;
        let write = 0;
        for (let read = 0; read < len; read++) {
            const item = list[read];
            if (now - item.timestamp < item.duration) {
                if (write !== read) list[write] = item;
                write++;
            }
        }
        if (write !== len) {
            list.length = write;
        }
    }

    // ── Notification helpers ─────────────────────────────────────────────

    notifyResearchComplete(techName: string): void { this.addNotification(`Research complete: ${techName}`, 'success'); }
    notifyEnemyApproaching(): void { this.addNotification('Enemy forces are approaching!', 'danger'); }
    notifyAnimalDepleted(species: string): void { this.addNotification(`${species} population depleted`, 'warning'); }
    notifySeasonChanged(season: string): void { this.addNotification(formatSeasonTransitionMessage(season), 'info'); }
    notifyHappinessCritical(): void { this.addNotification('Happiness critically low — revolt risk!', 'danger'); }

    private resolveUrbanLocation(x?: number, y?: number): string | null {
        if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
            return null;
        }
        const districtSystem = this.context.systems.getEmergentDistrictSystem?.();
        const districtName = districtSystem?.getDistrictNameAt?.(x, y) ?? null;
        const settlements = districtSystem?.getRealmOverview?.()?.settlements;
        return resolveUrbanEventLocation({ x, y, districtName, settlements, playerOwner: 0 });
    }

    private resolveDistrictSuffix(x?: number, y?: number): string {
        const location = this.resolveUrbanLocation(x, y);
        return location ? ` in ${location}` : '';
    }

    notifyBuildingDestroyed(buildingName: string, x?: number, y?: number): void {
        const isCritical = buildingName === 'Town Center';
        const loc = this.resolveDistrictSuffix(x, y);
        this.addNotification(
            isCritical ? `⚠️ Town Center destroyed${loc}!` : `⚠️ ${buildingName} destroyed${loc}!`,
            'danger',
            isCritical ? 10000 : 6000,
            undefined,
            undefined,
            normalizeNotificationLocation(x, y),
        );
    }
    notifyBuildingComplete(buildingName: string, x?: number, y?: number): void {
        const loc = this.resolveDistrictSuffix(x, y);
        this.addNotification(`${buildingName} built${loc}`, 'success', 3000, undefined, undefined, normalizeNotificationLocation(x, y));
    }
    notifyBuildingRepaired(buildingName: string, x?: number, y?: number): void {
        const loc = this.resolveDistrictSuffix(x, y);
        this.addNotification(`${buildingName} repaired${loc}`, 'success', 3000, undefined, undefined, normalizeNotificationLocation(x, y));
    }
    notifyUnitKilled(unitName: string, isPlayer: boolean, x?: number, y?: number): void {
        if (isPlayer) {
            const loc = this.resolveDistrictSuffix(x, y);
            this.addNotification(`💀 ${unitName} lost${loc}!`, 'danger', 4000, undefined, undefined, normalizeNotificationLocation(x, y));
        }
    }
    notifyBuildingDamaged(buildingName: string, hpPercent: number, x?: number, y?: number): void {
        const safePct = Number.isFinite(hpPercent) ? Math.max(0, Math.min(1, hpPercent)) : 0;
        const loc = this.resolveDistrictSuffix(x, y);
        this.addNotification(
            `⚠️ ${buildingName}${loc} badly damaged (${Math.round(safePct * 100)}% HP)`,
            'warning',
            5000,
            undefined,
            undefined,
            normalizeNotificationLocation(x, y),
        );
    }

    // ── Located attack alerts ─────────────────────────────────────────────

    /**
     * Report damage to a player-owned asset at cartesian (x, y). Raises at most
     * one located alert per engagement (see attackAlerts.ts) and never for hits
     * the player is already looking at.
     */
    reportPlayerUnderAttack(kind: AttackAlertKind, x: number, y: number, label: string): AttackAlert | null {
        if (this.destroyed || !Number.isFinite(x) || !Number.isFinite(y)) return null;
        const scene = this.context.scene;
        const now = scene.time?.now ?? Date.now();
        const alert = this.attackAlerts.report({ kind, x, y, label, visibleToPlayer: this.isOnScreen(x, y) }, now);
        if (!alert) return null;
        // Reset cycle cursor so the next Backspace press jumps immediately to the newly raised threat.
        this.lastAlertJumpId = null;
        const locationName = this.resolveUrbanLocation(x, y);
        this.addNotification(attackAlertMessage(alert, locationName), 'danger', 6000, undefined, undefined, normalizeNotificationLocation(x, y));
        try {
            this.context.systems.getProceduralSound?.()?.playAttackAlert?.();
        } catch { /* audio is optional feedback */ }
        // The HUD otherwise reads notifications on the 1 s economy tick; an
        // attack alert is urgent enough to publish now (alerts are throttled).
        this.context.systems.getEconomySystem?.()?.updateStats?.();
        return alert;
    }

    /**
     * Raise a located supply-convoy raid alert with minimap ping and Backspace jump support.
     */
    notifyConvoyRaided(x: number, y: number, cargoLabel = 'Goods'): AttackAlert | null {
        return this.reportPlayerUnderAttack('convoy', x, y, cargoLabel);
    }

    getLatestAttackAlert(): AttackAlert | null {
        return this.attackAlerts.latest();
    }

    /** Alerts young enough to pulse on the minimap, with their 0..1 age. */
    getActiveAttackPings(now: number): Array<AttackAlert & { age: number }> {
        const duration = this.attackAlerts.pingDurationMs;
        if (this.destroyed || !Number.isFinite(now) || duration <= 0) {
            this.activePingScratch.length = 0;
            return FeedbackSystem.NO_ATTACK_PINGS;
        }
        const active = this.attackAlerts.activePingsInto(now, this.activeAlertScratch);
        const len = active.length;
        if (len === 0) {
            this.activePingScratch.length = 0;
            return FeedbackSystem.NO_ATTACK_PINGS;
        }
        const pings = this.activePingScratch;
        const pool = this.activePingPool;
        pings.length = len;
        for (let i = 0; i < len; i++) {
            const alert = active[i];
            const age = Math.max(0, Math.min(1, (now - alert.raisedAt) / duration));
            let slot = pool[i];
            if (!slot) {
                slot = {
                    id: alert.id,
                    kind: alert.kind,
                    x: alert.x,
                    y: alert.y,
                    label: alert.label,
                    raisedAt: alert.raisedAt,
                    age,
                };
                pool[i] = slot;
            } else {
                slot.id = alert.id;
                slot.kind = alert.kind;
                slot.x = alert.x;
                slot.y = alert.y;
                slot.label = alert.label;
                slot.raisedAt = alert.raisedAt;
                slot.age = age;
            }
            pings[i] = slot;
        }
        return pings;
    }

    /** Center the main camera on cartesian (x, y), accounting for terrain elevation. */
    focusLocation(x: number, y: number): boolean {
        if (this.destroyed) return false;
        const loc = normalizeNotificationLocation(x, y);
        const cam = this.context.scene.cameras?.main;
        if (!loc || !cam) return false;
        const h = this.context.systems.getTerrainSystem?.()?.getHeightInterpolated?.(loc.x, loc.y) ?? 0;
        const iso = toIsoElevInto(this.isoScratch, loc.x, loc.y, h);
        cam.centerOn(iso.x, iso.y);
        return true;
    }

    /** Center the main camera on a located notification by ID. Returns false if missing or unlocated. */
    focusNotification(id: number): boolean {
        if (this.destroyed) return false;
        const notification = this.notifications.find((item) => item.id === id);
        if (!notification || notification.x === undefined || notification.y === undefined) {
            return false;
        }
        return this.focusLocation(notification.x, notification.y);
    }

    /**
     * Center the main camera on the most recent attack alert (accounting for terrain elevation).
     * When multiple fronts have active raid alerts, pressing Backspace repeatedly within a short
     * window cycles newest-first through active alerts and wraps around.
     */
    jumpToLatestAttackAlert(): boolean {
        if (this.destroyed) return false;
        const cam = this.context.scene.cameras?.main;
        if (!cam) return false;
        const now = this.context.scene.time?.now ?? Date.now();
        const active = this.attackAlerts.activePingsInto(now, this.activeAlertScratch);

        let target: AttackAlert | null;
        if (active.length === 0) {
            target = this.attackAlerts.latest();
            if (!target) return false;
        } else {
            let targetIdx = active.length - 1;
            if (
                active.length > 1
                && now - this.lastAlertJumpAt <= FeedbackSystem.ALERT_CYCLE_WINDOW_MS
                && this.lastAlertJumpId !== null
            ) {
                const prevIdx = active.findIndex((a) => a.id === this.lastAlertJumpId);
                if (prevIdx !== -1) {
                    targetIdx = (prevIdx - 1 + active.length) % active.length;
                }
            }
            target = active[targetIdx];
        }

        this.lastAlertJumpId = target.id;
        this.lastAlertJumpAt = now;
        return this.focusLocation(target.x, target.y);
    }

    private isOnScreen(x: number, y: number): boolean {
        if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
        const view = this.context.scene.cameras?.main?.worldView;
        if (!view || view.width <= 0 || view.height <= 0) return false;
        const isoX = x - y;
        const isoY = (x + y) * 0.5;
        // Hits right at the screen edge are easy to miss behind HUD chrome, so
        // only the inner part of the view counts as "seen".
        const marginX = view.width * 0.08;
        const marginY = view.height * 0.1;
        return isoX >= view.x + marginX && isoX <= view.right - marginX
            && isoY >= view.y + marginY && isoY <= view.bottom - marginY;
    }

    /**
     * Conservative frustum check for ephemeral combat/resource VFX. Returns true when
     * no camera worldView is mounted (e.g., headless tests) so callers remain deterministic.
     */
    private isWorldPointNearView(x: number, y: number): boolean {
        if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
        const view = this.context.scene.cameras?.main?.worldView;
        if (!view || view.width <= 0 || view.height <= 0) return true;
        const isoX = x - y;
        const isoY = (x + y) * 0.5;
        const m = FeedbackSystem.VFX_CULL_MARGIN;
        return isoX >= view.x - m && isoX <= view.right + m
            && isoY >= view.y - m && isoY <= view.bottom + m;
    }

    /** Notify the player of an AI taunt with personality context. */
    notifyAITaunt(personality: string, senderName: string, message: string): void {
        this.addNotification(`💬 ${message}`, 'warning', 6000, personality, senderName);
    }

    // ── Pool helpers ──────────────────────────────────────────────────────

    private acquireText(): Phaser.GameObjects.Text | null {
        if (this.destroyed || this.activeText >= FeedbackSystem.MAX_ACTIVE_TEXT) return null;
        const text = this.textPool.pop() ?? this.context.scene.add.text(0, 0, '', { fontFamily: 'Arial', fontSize: '16px', fontStyle: 'bold', stroke: '#000000', strokeThickness: 4 });
        this.activeText++;
        text.setActive(true).setVisible(true).setAlpha(1).setScale(1);
        return text;
    }
    private releaseText(text: Phaser.GameObjects.Text): void {
        if (this.destroyed) { text.destroy?.(); return; }
        text.setActive(false).setVisible(false).setAlpha(0);
        this.activeText = Math.max(0, this.activeText - 1);
        if (this.textPool.length < FeedbackSystem.MAX_POOL_TEXT) this.textPool.push(text);
    }
    private acquireSpark(): Phaser.GameObjects.Arc | null {
        if (this.destroyed || this.activeSpark >= FeedbackSystem.MAX_ACTIVE_SPARK) return null;
        const spark = this.sparkPool.pop() ?? this.context.scene.add.circle(0, 0, 3, 0xffffff, 1);
        this.activeSpark++;
        spark.setActive(true).setVisible(true).setAlpha(1).setScale(1);
        return spark;
    }
    private releaseSpark(spark: Phaser.GameObjects.Arc): void {
        if (this.destroyed) { spark.destroy?.(); return; }
        spark.setActive(false).setVisible(false).setAlpha(0);
        this.activeSpark = Math.max(0, this.activeSpark - 1);
        if (this.sparkPool.length < FeedbackSystem.MAX_POOL_SPARK) this.sparkPool.push(spark);
    }
    private acquireFloatingText(): Phaser.GameObjects.Text | null {
        if (this.destroyed || this.activeFloatingText >= FeedbackSystem.MAX_ACTIVE_FLOATING_TEXT) return null;
        const text = this.floatingTextPool.pop() ?? this.context.scene.add.text(0, 0, '', { fontFamily: 'Arial', fontSize: '14px', stroke: '#000000', strokeThickness: 3 });
        this.activeFloatingText++;
        text.setActive(true).setVisible(true).setAlpha(1).setScale(1);
        return text;
    }
    private releaseFloatingText(text: Phaser.GameObjects.Text): void {
        if (this.destroyed) { text.destroy?.(); return; }
        text.setActive(false).setVisible(false).setAlpha(0);
        this.activeFloatingText = Math.max(0, this.activeFloatingText - 1);
        if (this.floatingTextPool.length < FeedbackSystem.MAX_POOL_FLOATING_TEXT) this.floatingTextPool.push(text);
    }
    private acquireDeathRing(): Phaser.GameObjects.Arc | null {
        if (this.destroyed || this.activeDeathRing >= FeedbackSystem.MAX_ACTIVE_DEATH_RING) return null;
        const ring = this.deathRingPool.pop() ?? this.context.scene.add.circle(0, 0, 8, 0xffffff, 0.6);
        this.activeDeathRing++;
        ring.setActive(true).setVisible(true).setAlpha(0.6).setScale(1);
        return ring;
    }
    private releaseDeathRing(ring: Phaser.GameObjects.Arc): void {
        if (this.destroyed) { ring.destroy?.(); return; }
        ring.setActive(false).setVisible(false).setAlpha(0);
        this.activeDeathRing = Math.max(0, this.activeDeathRing - 1);
        if (this.deathRingPool.length < FeedbackSystem.MAX_POOL_DEATH_RING) this.deathRingPool.push(ring);
    }
    private acquireDeathFlash(): Phaser.GameObjects.Arc | null {
        if (this.destroyed || this.activeDeathFlash >= FeedbackSystem.MAX_ACTIVE_DEATH_FLASH) return null;
        const flash = this.deathFlashPool.pop() ?? this.context.scene.add.circle(0, 0, 12, 0xffffff, 0.8);
        this.activeDeathFlash++;
        flash.setActive(true).setVisible(true).setAlpha(0.8).setScale(1);
        return flash;
    }
    private releaseDeathFlash(flash: Phaser.GameObjects.Arc): void {
        if (this.destroyed) { flash.destroy?.(); return; }
        flash.setActive(false).setVisible(false).setAlpha(0);
        this.activeDeathFlash = Math.max(0, this.activeDeathFlash - 1);
        if (this.deathFlashPool.length < FeedbackSystem.MAX_POOL_DEATH_FLASH) this.deathFlashPool.push(flash);
    }

    // ── Damage feedback ──────────────────────────────────────────────────

    showDamageNumber(x: number, y: number, damage: number, damageType?: string): void {
        if (this.destroyed || !Number.isFinite(damage) || this.activeText >= FeedbackSystem.MAX_ACTIVE_TEXT || !this.isWorldPointNearView(x, y)) return;
        const text = this.acquireText();
        if (!text) return;
        const h = this.context.systems.getTerrainSystem()?.getHeightInterpolated(x, y) ?? 0;
        const iso = toIsoElevInto(this.isoScratch, x, y, h);
        text.setText(`-${damage}`).setColor(damageType ? (FeedbackSystem.DAMAGE_COLOR_MAP[damageType] || '#ef4444') : '#ef4444');
        text.setPosition(iso.x + Phaser.Math.Between(-15, 15), iso.y - 30).setOrigin(0.5).setDepth(Number.MAX_VALUE);
        this.context.scene.tweens.add({ targets: text, y: iso.y - 80, alpha: 0, duration: 1200, onComplete: () => this.releaseText(text) });
    }

    showHitSpark(x: number, y: number, damageType?: string): void {
        if (this.destroyed || this.activeSpark >= FeedbackSystem.MAX_ACTIVE_SPARK || !this.isWorldPointNearView(x, y)) return;
        const h = this.context.systems.getTerrainSystem()?.getHeightInterpolated(x, y) ?? 0;
        const iso = toIsoElevInto(this.isoScratch, x, y, h);
        const color = damageType ? (FeedbackSystem.SPARK_COLOR_MAP[damageType] ?? 0xff4444) : 0xffffff;
        for (let i = 0; i < 3; i++) {
            const spark = this.acquireSpark();
            if (!spark) break;
            spark.setFillStyle(color, 1).setRadius(Phaser.Math.Between(2, 4));
            spark.setPosition(iso.x + Phaser.Math.Between(-8, 8), iso.y + Phaser.Math.Between(-8, 8)).setDepth(Number.MAX_VALUE - 1);
            this.context.scene.tweens.add({ targets: spark, x: iso.x + Phaser.Math.Between(-20, 20), y: iso.y + Phaser.Math.Between(-30, -10), alpha: 0, scale: 0.1, duration: Phaser.Math.Between(200, 400), onComplete: () => this.releaseSpark(spark) });
        }
    }
    /**
     * Total War-style contact read: ~120ms white ring that expands and fades, making
     * every damaging hit tactically legible at game zoom. Pool-backed; no-op at capacity.
     */
    showHitFlash(x: number, y: number): void {
        if (this.destroyed || this.activeDeathFlash >= FeedbackSystem.MAX_ACTIVE_DEATH_FLASH || !this.isWorldPointNearView(x, y)) return;
        const ring = this.acquireDeathFlash();
        if (!ring) return;
        const h = this.context.systems.getTerrainSystem()?.getHeightInterpolated(x, y) ?? 0;
        const iso = toIsoElevInto(this.isoScratch, x, y, h);
        ring.setFillStyle(0xffffff, 0.85).setPosition(iso.x, iso.y - 20).setScale(0.45).setAlpha(0.85).setDepth(Number.MAX_VALUE - 1);
        this.context.scene.tweens.add({ targets: ring, scaleX: 1.6, scaleY: 1.1, alpha: 0, duration: 120, onComplete: () => this.releaseDeathFlash(ring) });
    }


    // ── Floating text ────────────────────────────────────────────────────

    showFloatingText(x: number, y: number, message: string, color: string = '#ffffff'): void {
        if (this.destroyed || this.activeFloatingText >= FeedbackSystem.MAX_ACTIVE_FLOATING_TEXT || !this.isWorldPointNearView(x, y)) return;
        const text = this.acquireFloatingText();
        if (!text) return;
        const h = this.context.systems.getTerrainSystem()?.getHeightInterpolated(x, y) ?? 0;
        const iso = toIsoElevInto(this.isoScratch, x, y, h);
        text.setText(message).setColor(color);
        text.setPosition(iso.x, iso.y - 50).setOrigin(0.5).setDepth(Number.MAX_VALUE);
        this.context.scene.tweens.add({ targets: text, y: iso.y - 100, alpha: 0, duration: 1500, onComplete: () => this.releaseFloatingText(text) });
    }
    showFloatingResource(x: number, y: number, amount: number, type: string): void {
        if (!Number.isFinite(amount)) return;
        this.showFloatingText(x, y, `+${amount} ${type}`, FeedbackSystem.RESOURCE_COLOR_MAP[type] || '#ffffff');
    }

    showDeathEffect(x: number, y: number, color: number = 0xff4444): void {
        if (
            this.destroyed
            || (this.activeDeathRing >= FeedbackSystem.MAX_ACTIVE_DEATH_RING && this.activeDeathFlash >= FeedbackSystem.MAX_ACTIVE_DEATH_FLASH)
            || !this.isWorldPointNearView(x, y)
        ) {
            return;
        }
        const h = this.context.systems.getTerrainSystem()?.getHeightInterpolated(x, y) ?? 0;
        const iso = toIsoElevInto(this.isoScratch, x, y, h);
        const ring = this.acquireDeathRing();
        if (ring) {
            ring.setFillStyle(color, 0.6).setPosition(iso.x, iso.y).setScale(1, 1).setDepth(Number.MAX_VALUE - 1);
            this.context.scene.tweens.add({ targets: ring, scaleX: 2.5, scaleY: 1.5, alpha: 0, duration: 500, onComplete: () => this.releaseDeathRing(ring) });
        }
        const flash = this.acquireDeathFlash();
        if (flash) {
            flash.setPosition(iso.x, iso.y).setScale(1).setDepth(Number.MAX_VALUE);
            this.context.scene.tweens.add({ targets: flash, alpha: 0, scale: 0.3, duration: 200, onComplete: () => this.releaseDeathFlash(flash) });
        }
    }
}
