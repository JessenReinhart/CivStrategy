
import Phaser from 'phaser';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { EVENTS, UNIT_ABILITIES } from '../../constants';
import { UnitType, BuildingType, GameUnit, FormationType } from '../../types';
import { FormationSystem, type DragFormationPlan } from './FormationSystem';
import {
    ARMY_COUNT_PUBLISH_INTERVAL_MS,
    SELECT_ARMY_EVENT,
    isMilitaryUnitType,
    isWholeArmySelected,
    publishArmyCount,
} from './armySelection';
import { addAbilityWindowListener } from '../../utils/abilityWindowListener';
import { toCartesianElev, toIsoElev, type TerrainHeightSampler } from '../utils/iso';
import { isTextEntryTarget } from '../utils/textEntry';
import {
    ControlGroupRegistry,
    RECALL_CONTROL_GROUP_EVENT,
    controlGroupFocusPoint,
    publishControlGroupSummaries,
} from './controlGroups';
import {
    collectUnitsOfTypeInView,
    unitTypeKey,
    type ScreenSelectionUnit,
} from './screenUnitSelection';
import {
    CAMERA_FOCUS_PAN_DURATION_MS,
    CAMERA_PAN_DAMPING_PER_SEC,
    CAMERA_PAN_RELEASE_DAMPING_PER_SEC,
    CAMERA_PAN_SPEED,
    CAMERA_PAN_VELOCITY_EPSILON,
    CAMERA_ZOOM_MIN,
    CAMERA_ZOOM_SNAP_EPSILON,
    damp as dampCameraValue,
    dampZoom,
    nextZoomTarget,
    scrollForZoomStep,
} from './CameraSmoothing';

const SCENE_SHUTDOWN_EVENT = Phaser.Scenes?.Events?.SHUTDOWN ?? 'shutdown';

/** True when a keyboard event or current focus belongs to a text-entry field. */
function isTypingInTextEntry(event?: { target?: EventTarget | null }): boolean {
    if (isTextEntryTarget(event?.target)) return true;
    if (typeof document !== 'undefined' && isTextEntryTarget(document.activeElement)) {
        return true;
    }
    return false;
}

/** True when browser/OS modifier chords (Ctrl/Cmd/Alt) are held on an unmodified hotkey. */
function hasModifierKey(event?: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }): boolean {
    return Boolean(event?.ctrlKey || event?.metaKey || event?.altKey);
}

function createWindowEvent(name: string): Event {
    return typeof CustomEvent !== 'undefined' ? new CustomEvent(name) : new Event(name);
}

type ArmyMember = Phaser.GameObjects.GameObject & {
    unitType: UnitType;
    visual?: { x: number; y: number };
    setSelected(selected: boolean): void;
};

export class InputManager {
    private _context?: GameContext<MainScene>;
    private get context(): GameContext<MainScene> {
        if (!this._context) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const legacyScene = (this as any).scene;
            this._context = normalizeGameContext(legacyScene ?? {});
        }
        return this._context;
    }
    private set context(ctx: GameContext<MainScene>) {
        this._context = ctx;
    }
    public selectedUnits: Phaser.GameObjects.GameObject[] = [];
    private armyCountElapsed = 0;
    public selectedBuilding: Phaser.GameObjects.GameObject | null = null;

    private lastGameSpeed = 0.5;
    // Smoothed camera state. The zoom target stays null until the first wheel
    // event so the live camera zoom seeds it lazily; undefined fields on
    // Object.create-based test doubles behave the same way.
    private cameraTargetZoom: number | null = null;
    private cameraVelocityX = 0;
    private cameraVelocityY = 0;
    private cameraAnchorX = 0;
    private cameraAnchorY = 0;
    private cameraHasAnchor = false;
    private isRightDragging = false;
    private rightDragMoved = false;
    private rightDragMode: 'formation' | 'path' = 'formation';
    private rightDragScreenStart = new Phaser.Math.Vector2();
    private rightDragPlan: DragFormationPlan | null = null;
    private lastRightClickTime = Number.NEGATIVE_INFINITY;
    private lastRightClickPos = new Phaser.Math.Vector2();
    private isDragging = false;
    private isWallDragging = false;
    private dragMoved = false;
    private dragStart = new Phaser.Math.Vector2();
    private dragScreenStart = new Phaser.Math.Vector2();
    private dragRect = new Phaser.Geom.Rectangle();
    private selectionGraphics: Phaser.GameObjects.Graphics;
    private rightDragGraphics: Phaser.GameObjects.Graphics;
    private rightDragPoints: Phaser.Math.Vector2[] = [];

    private lastClickTime = Number.NEGATIVE_INFINITY;
    private lastClickPos = new Phaser.Math.Vector2();
    /** AoE-style command mode: press F, then left-click a destination. */
    private attackMoveArmed = false;
    private controlGroups = new ControlGroupRegistry<GameUnit>();
    private destroyed = false;
    private readonly handleShutdown = (): void => {
        this.destroy();
    };
    private selectionScratchSet = new Set<Phaser.GameObjects.GameObject>();
    private cachedTerrainRef: unknown = undefined;
    private cachedTerrainHeightSampler: TerrainHeightSampler | undefined = undefined;
    private wheelHandler: ((pointer: Phaser.Input.Pointer, gameObjects: Phaser.GameObjects.GameObject[], deltaX: number, deltaY: number, deltaZ: number) => void) | null = null;
    private filterSelectionHandler: ((type: UnitType) => void) | null = null;
    private clearSelectionHandler: (() => void) | null = null;
    private selectWholeArmyHandler: EventListener | null = null;
    private recallControlGroupHandler: EventListener | null = null;
    private removeAbilityListener: (() => void) | null = null;
    private keyboardBindings: Array<{ event: string; handler: (event?: KeyboardEvent) => void }> = [];

    private setAttackMoveArmed(armed: boolean): void {
        const wasArmed = this.attackMoveArmed;
        this.attackMoveArmed = armed;
        this.context.scene.input.setDefaultCursor(armed ? 'crosshair' : 'default');
        if (armed && !wasArmed) {
            // Armed mode has no other HUD surface, so the cursor swap alone reads
            // as "nothing happened". Announce once per arming; cancelling is silent.
            this.context.systems.getFeedbackSystem?.()?.addNotification(
                'Attack-move — left-click a destination, or press Esc to cancel',
                'info',
                2500,
            );
        }
    }

    private issueAttackMove(pointer: Phaser.Input.Pointer): void {
        if (this.selectedUnits.length === 0) return;
        const pointerWorld = this.getMainPointerWorld(pointer);
        const cart = toCartesianElev(pointerWorld.x, pointerWorld.y, this.getTerrainHeightSampler());
        this.context.systems.getProceduralSound().playCommandAck(pointerWorld.x, pointerWorld.y);
        this.context.systems.getUnitSystem().commandAttackMove(
            this.selectedUnits,
            new Phaser.Math.Vector2(cart.x, cart.y),
            pointer.event.shiftKey,
        );
        // Acknowledge where the order lands: without this the command is silent
        // at the pointer until the units arrive and start fighting.
        this.context.systems.getFeedbackSystem?.()?.showFloatingText(cart.x, cart.y, '⚔ Attack-move', '#fbbf24');
    }

    private cancelAttackMove(): void {
        if (this.attackMoveArmed) this.setAttackMoveArmed(false);
    }

    constructor(ctx: GameContext<MainScene> | MainScene) {
        this.context = normalizeGameContext(ctx);
        this.selectionGraphics = this.context.scene.add.graphics().setDepth(Number.MAX_VALUE);
        this.rightDragGraphics = this.context.scene.add.graphics().setDepth(Number.MAX_VALUE - 1);
        this.setupInputs();
    }

    private bindKeyboard(
        kb: Phaser.Input.Keyboard.KeyboardPlugin,
        event: string,
        handler: (evt?: KeyboardEvent) => void,
    ): void {
        kb.on(event, handler);
        this.keyboardBindings.push({ event, handler });
    }

    public destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;

        this.context.events?.off?.(SCENE_SHUTDOWN_EVENT, this.handleShutdown, this);

        const input = this.context.scene?.input;
        if (input?.off) {
            input.off('pointerdown', this.handlePointerDown, this);
            input.off('pointermove', this.handlePointerMove, this);
            input.off('pointerup', this.handlePointerUp, this);
            if (this.wheelHandler) {
                input.off('wheel', this.wheelHandler);
            }
        }
        this.wheelHandler = null;

        const kb = input?.keyboard;
        if (kb?.off && this.keyboardBindings) {
            for (let i = 0; i < this.keyboardBindings.length; i++) {
                const binding = this.keyboardBindings[i];
                kb.off(binding.event, binding.handler);
            }
        }
        if (this.keyboardBindings) this.keyboardBindings.length = 0;

        const gameEvents = this.context.scene?.game?.events;
        if (gameEvents?.off) {
            if (this.filterSelectionHandler) {
                gameEvents.off('filter-selection', this.filterSelectionHandler);
            }
            if (this.clearSelectionHandler) {
                gameEvents.off('clear-selection', this.clearSelectionHandler);
            }
        }
        this.filterSelectionHandler = null;
        this.clearSelectionHandler = null;

        if (typeof window !== 'undefined') {
            if (this.selectWholeArmyHandler) {
                window.removeEventListener(SELECT_ARMY_EVENT, this.selectWholeArmyHandler);
            }
            if (this.recallControlGroupHandler) {
                window.removeEventListener(RECALL_CONTROL_GROUP_EVENT, this.recallControlGroupHandler);
            }
        }
        this.selectWholeArmyHandler = null;
        this.recallControlGroupHandler = null;

        this.removeAbilityListener?.();
        this.removeAbilityListener = null;

        if (this.attackMoveArmed) {
            this.attackMoveArmed = false;
            input?.setDefaultCursor?.('default');
        }

        this.selectionGraphics?.destroy?.();
        this.rightDragGraphics?.destroy?.();

        this.selectedUnits = [];
        this.selectedBuilding = null;
        this.rightDragPoints = [];
        this.rightDragPlan = null;
        this.isDragging = false;
        this.isRightDragging = false;
        this.isWallDragging = false;
        this.dragMoved = false;
        this.rightDragMoved = false;
        this.selectionScratchSet?.clear?.();
        this.controlGroups?.clear?.();
        this.cachedTerrainRef = undefined;
        this.cachedTerrainHeightSampler = undefined;

        publishArmyCount(0);
        publishControlGroupSummaries([]);
    }

    private setupInputs() {
        this.context.events?.once?.(SCENE_SHUTDOWN_EVENT, this.handleShutdown, this);

        this.context.scene.input.on('pointerdown', this.handlePointerDown, this);
        this.context.scene.input.on('pointermove', this.handlePointerMove, this);
        this.context.scene.input.on('pointerup', this.handlePointerUp, this);
        this.wheelHandler = (
            pointer: Phaser.Input.Pointer,
            _gameObjects: Phaser.GameObjects.GameObject[],
            _deltaX: number,
            deltaY: number,
            _deltaZ: number,
        ) => {
            this.handleZoom(deltaY, pointer?.x, pointer?.y);
        };
        this.context.scene.input.on('wheel', this.wheelHandler);

        this.filterSelectionHandler = (type: UnitType) => {
            this.filterSelectionByType(type);
        };
        this.context.scene.game.events.on('filter-selection', this.filterSelectionHandler);

        this.clearSelectionHandler = () => {
            this.clearSelection();
            this.deselectBuilding();
        };
        this.context.scene.game.events.on('clear-selection', this.clearSelectionHandler);

        // ── Keyboard Shortcuts ────────────────────────────────────────────
        const kb = this.context.scene.input.keyboard;
        if (!kb) return;

        // F — arm attack-move. The next LMB places an aggressive move order. (WASD stays reserved for camera pan.)
        this.bindKeyboard(kb, 'keydown-F', (event?: KeyboardEvent) => {
            if (isTypingInTextEntry(event) || hasModifierKey(event)) return;
            if (this.selectedUnits.length > 0 && !this.context.systems.getBuildingManager().previewBuildingType) {
                this.setAttackMoveArmed(true);
            }
        });

        // X — Stop selected units: clears orders, sets state IDLE (WASD stays reserved for camera pan.)
        this.bindKeyboard(kb, 'keydown-X', (event?: KeyboardEvent) => {
            if (isTypingInTextEntry(event) || hasModifierKey(event)) return;
            if (this.selectedUnits.length > 0) {
                this.cancelAttackMove();
                this.context.systems.getUnitSystem().commandStop(this.selectedUnits);
            }
        });

        // H — Hold position for selected units: hold ground, attack in range without chasing
        this.bindKeyboard(kb, 'keydown-H', (event?: KeyboardEvent) => {
            if (isTypingInTextEntry(event) || hasModifierKey(event)) return;
            if (this.selectedUnits.length > 0) {
                this.cancelAttackMove();
                this.context.systems.getUnitSystem().commandHoldPosition(this.selectedUnits);
            }
        });

        // R — Total War Run / Walk toggle
        this.bindKeyboard(kb, 'keydown-R', (event?: KeyboardEvent) => {
            if (isTypingInTextEntry(event) || hasModifierKey(event)) return;
            const unitSystem = this.context.systems.getUnitSystem();
            if (typeof unitSystem.toggleRunMode === 'function') {
                const running = unitSystem.toggleRunMode(this.selectedUnits);
                this.context.scene.game.events.emit(EVENTS.NOTIFICATION, {
                    message: running ? 'Pace: Run / Charge' : 'Pace: March',
                    type: 'info',
                });
            }
        });

        // G — Total War Guard Mode toggle (hold cohesion, brace, no reckless pursuit)
        this.bindKeyboard(kb, 'keydown-G', (event?: KeyboardEvent) => {
            if (isTypingInTextEntry(event) || hasModifierKey(event)) return;
            if (this.selectedUnits.length === 0) return;
            const unitSystem = this.context.systems.getUnitSystem();
            if (typeof unitSystem.toggleGuardMode === 'function') {
                const guarded = unitSystem.toggleGuardMode(this.selectedUnits);
                this.context.scene.game.events.emit(EVENTS.NOTIFICATION, {
                    message: guarded ? 'Guard Mode: ON (hold line & brace)' : 'Guard Mode: OFF',
                    type: 'info',
                });
            }
        });

        // K — Total War Skirmish Mode toggle for ranged units (auto-kite closing melee)
        this.bindKeyboard(kb, 'keydown-K', (event?: KeyboardEvent) => {
            if (isTypingInTextEntry(event) || hasModifierKey(event)) return;
            if (this.selectedUnits.length === 0) return;
            const unitSystem = this.context.systems.getUnitSystem();
            if (typeof unitSystem.toggleSkirmishMode === 'function') {
                const skirmishing = unitSystem.toggleSkirmishMode(this.selectedUnits);
                this.context.scene.game.events.emit(EVENTS.NOTIFICATION, {
                    message: skirmishing ? 'Skirmish Mode: ON (auto-kite melee)' : 'Skirmish Mode: OFF',
                    type: 'info',
                });
            }
        });

        // L — Total War Locked Formation toggle (preserve relative battle line on move)
        this.bindKeyboard(kb, 'keydown-L', (event?: KeyboardEvent) => {
            if (isTypingInTextEntry(event) || hasModifierKey(event)) return;
            const unitSystem = this.context.systems.getUnitSystem();
            if (typeof unitSystem.toggleFormationLock === 'function') {
                const locked = unitSystem.toggleFormationLock();
                this.context.scene.game.events.emit(EVENTS.NOTIFICATION, {
                    message: locked ? 'Formation Lock: ON' : 'Formation Lock: OFF',
                    type: 'info',
                });
            }
        });

        // ESC — Deselect all / cancel build mode
        this.bindKeyboard(kb, 'keydown-ESC', (event?: KeyboardEvent) => {
            if (isTypingInTextEntry(event) || hasModifierKey(event)) return;
            if (this.context.systems.getBuildingManager().isDemolishMode) {
                this.context.scene.game.events.emit(EVENTS.TOGGLE_DEMOLISH, false);
            } else if (this.context.systems.getBuildingManager().previewBuildingType) {
                this.isWallDragging = false;
                this.context.systems.getBuildingManager().cancelBuildMode();
            }
            this.clearSelection();
            this.deselectBuilding();
            this.cancelAttackMove();
        });

        // Space — Pause / unpause (explicit state, not `gameSpeed = 0`)
        this.bindKeyboard(kb, 'keydown-SPACE', (event?: KeyboardEvent) => {
            if (isTypingInTextEntry(event) || hasModifierKey(event)) return;
            this.context.scene.togglePause();
        });

        // Backspace — jump the camera to the most recent "under attack" alert
        this.bindKeyboard(kb, 'keydown-BACKSPACE', (event?: KeyboardEvent) => {
            if (isTypingInTextEntry(event) || hasModifierKey(event)) return;
            this.context.systems.getFeedbackSystem?.()?.jumpToLatestAttackAlert();
        });

        // F1 — Select all player military units in viewport
        this.bindKeyboard(kb, 'keydown-F1', (event?: KeyboardEvent) => {
            if (isTypingInTextEntry(event) || hasModifierKey(event)) return;
            event?.preventDefault?.();
            const cam = this.context.scene.cameras.main;
            const rect = new Phaser.Geom.Rectangle(cam.scrollX, cam.scrollY, cam.width / cam.zoom, cam.height / cam.zoom);
            this.clearSelection();
            this.deselectBuilding();
            const army = this.getPlayerArmy();
            for (let i = 0; i < army.length; i++) {
                const u = army[i];
                const visual = u.visual;
                if (visual && rect.contains(visual.x, visual.y)) {
                    u.setSelected(true);
                    this.selectedUnits.push(u);
                }
            }
            this.emitSelectionChanged();
        });

        // F2 / HUD Army button — select the whole army; pressing again jumps the camera to it.
        const selectWholeArmy = () => {
            const army = this.getPlayerArmy();
            if (army.length === 0) {
                this.context.scene.game.events.emit(EVENTS.NOTIFICATION, { message: 'No army to select', type: 'warning' });
                return;
            }
            const alreadySelected = isWholeArmySelected(this.selectedUnits, army) && this.selectedUnits.length === army.length;
            if (!alreadySelected) {
                this.clearSelection();
                this.deselectBuilding();
                for (let i = 0; i < army.length; i++) {
                    const u = army[i];
                    u.setSelected(true);
                    this.selectedUnits.push(u);
                }
                this.emitSelectionChanged();
                this.context.systems.getProceduralSound().playUIClick();
                return;
            }
            const focus = controlGroupFocusPoint(army);
            if (focus) this.focusCameraOn(focus.x, focus.y);
        };
        this.bindKeyboard(kb, 'keydown-F2', (event?: KeyboardEvent) => {
            if (isTypingInTextEntry(event) || hasModifierKey(event)) return;
            event?.preventDefault?.();
            selectWholeArmy();
        });
        this.selectWholeArmyHandler = selectWholeArmy as EventListener;
        if (typeof window !== 'undefined') {
            window.addEventListener(SELECT_ARMY_EVENT, this.selectWholeArmyHandler);
        }

        // 2 — Select all idle villagers
        const selectIdleVillagers = () => {
            // Selection and camera focus belong to VillagerWorkforceInput; this only reports the count.
            const idle = this.context.systems.getVillagerSystem().getIdleVillagers(0);
            this.context.scene.game.events.emit(EVENTS.NOTIFICATION, {
                message: `${idle.length} idle villager${idle.length !== 1 ? 's' : ''}`,
                type: idle.length > 0 ? 'info' : 'warning',
            });
        };

        // RTS Control Groups: Ctrl+N assign, Shift+N add, N recall, N twice quickly = jump camera.
        const digitKeyNames = ['ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX', 'SEVEN', 'EIGHT', 'NINE'];
        digitKeyNames.forEach((name, index) => {
            const slot = index + 1;
            this.bindKeyboard(kb, `keydown-${name}`, (event?: KeyboardEvent) => {
                if (isTypingInTextEntry(event) || event?.altKey) return;
                if (event?.ctrlKey || event?.metaKey) {
                    event.preventDefault?.();
                    this.saveControlGroup(slot);
                    return;
                }
                if (event?.shiftKey) {
                    this.addToControlGroup(slot);
                    return;
                }
                // Slot 2 doubles as "find idle villagers" until the player binds a group to it.
                if (slot === 2 && !this.controlGroups.has(2)) {
                    selectIdleVillagers();
                    return;
                }
                this.selectControlGroup(slot);
            });
        });

        const onRecallFromHud = ((e: CustomEvent<{ slot?: number }>) => {
            const slot = Number(e.detail?.slot);
            if (Number.isInteger(slot)) this.selectControlGroup(slot);
        }) as EventListener;
        this.recallControlGroupHandler = onRecallFromHud;
        if (typeof window !== 'undefined') {
            window.addEventListener(RECALL_CONTROL_GROUP_EVENT, onRecallFromHud);
        }

        // B — Toggle build menu
        this.bindKeyboard(kb, 'keydown-B', (event?: KeyboardEvent) => {
            if (isTypingInTextEntry(event) || hasModifierKey(event)) return;
            if (typeof window !== 'undefined') {
                window.dispatchEvent(createWindowEvent('toggle-build-menu'));
            }
        });

        // Delete — Demolish selected building
        this.bindKeyboard(kb, 'keydown-DELETE', (event?: KeyboardEvent) => {
            if (isTypingInTextEntry(event) || hasModifierKey(event)) return;
            if (this.selectedBuilding) {
                this.context.scene.game.events.emit(EVENTS.DEMOLISH_SELECTED);
            }
        });

        // Q — Activate ability for selected units
        this.bindKeyboard(kb, 'keydown-Q', (event?: KeyboardEvent) => {
            if (isTypingInTextEntry(event) || hasModifierKey(event)) return;
            for (let i = 0; i < this.selectedUnits.length; i++) {
                const unit = this.selectedUnits[i] as unknown as GameUnit;
                if (unit.unitType && UNIT_ABILITIES[unit.unitType as UnitType]) {
                    this.context.systems.getUnitSystem().activateAbility(unit);
                }
            }
        });

        // Listen for ability activation from UI button and release the global listener with the scene.
        if (typeof window !== 'undefined') {
            this.removeAbilityListener = addAbilityWindowListener(window, ((e: CustomEvent) => {
                const unitType = e.detail as UnitType;
                for (let i = 0; i < this.selectedUnits.length; i++) {
                    const unit = this.selectedUnits[i] as unknown as GameUnit;
                    if (unit.unitType === unitType) {
                        this.context.systems.getUnitSystem().activateAbility(unit);
                    }
                }
            }) as EventListener);
        }
    }

    /** Player-owned combat units across the whole map (never villagers or animals). */
    private getPlayerArmy(): ArmyMember[] {
        return (this.context.entities.getUnits().getChildren() as unknown as ArmyMember[]).filter((u) =>
            u.active !== false && u.getData('owner') === 0 && isMilitaryUnitType(u.unitType),
        );
    }

    private countPlayerArmy(): number {
        const units = this.context.entities.getUnits().getChildren() as unknown as ArmyMember[];
        let count = 0;
        for (let i = 0; i < units.length; i++) {
            const u = units[i];
            if (u.active !== false && u.getData('owner') === 0 && isMilitaryUnitType(u.unitType)) {
                count++;
            }
        }
        return count;
    }

    public update(delta: number) {
        if (this.destroyed) return;
        this.armyCountElapsed += delta;
        if (this.armyCountElapsed >= ARMY_COUNT_PUBLISH_INTERVAL_MS) {
            this.armyCountElapsed = 0;
            publishArmyCount(this.countPlayerArmy());
        }
        this.pruneInactiveSelectedUnits();
        if (this.selectedBuilding && this.selectedBuilding.active === false) {
            this.deselectBuilding();
        }
        // Optional chaining: lightweight test doubles build the manager via Object.create.
        if (this.controlGroups?.pruneInactive()) this.publishControlGroups();
        this.handleCameraMovement(delta);
    }

    private pruneInactiveSelectedUnits() {
        const units = this.selectedUnits;
        const len = units.length;
        if (len === 0) return;

        let write = 0;
        for (let i = 0; i < len; i++) {
            const unit = units[i];
            if (unit.active) {
                if (write !== i) units[write] = unit;
                write++;
            }
        }
        if (write === len) return;

        units.length = write;
        this.emitSelectionChanged();
    }

    private handleZoom(deltaY: number, pointerX?: number, pointerY?: number) {
        if (!Number.isFinite(deltaY) || deltaY === 0) return;
        const cam = this.context.scene.cameras.main;
        const currentTarget = this.cameraTargetZoom ?? cam.zoom;
        this.cameraTargetZoom = nextZoomTarget(currentTarget, deltaY);

        // Remember where the cursor is so the damped zoom stays anchored to
        // the world point under it (applied in handleCameraMovement).
        if (Number.isFinite(pointerX) && Number.isFinite(pointerY)) {
            this.cameraAnchorX = pointerX ?? 0;
            this.cameraAnchorY = pointerY ?? 0;
            this.cameraHasAnchor = true;
        }
    }

    /**
     * Glide the camera to a world point instead of snapping. Used by focus
     * shortcuts (control-group double-tap, F2 army focus, idle villager) that
     * previously called `camera.centerOn` directly. Cancels any in-flight
     * wheel zoom so the two animations do not fight. Falls back to an instant
     * centerOn when the camera has no pan effect (lightweight test doubles).
     */
    public focusCameraOn(worldX: number, worldY: number): void {
        const cam = this.context.scene.cameras.main;
        this.cameraTargetZoom = null;
        this.cameraVelocityX = 0;
        this.cameraVelocityY = 0;
        this.cameraHasAnchor = false;
        if (typeof cam.pan === 'function') {
            cam.pan(worldX, worldY, CAMERA_FOCUS_PAN_DURATION_MS, 'Sine.easeInOut');
        } else {
            cam.centerOn(worldX, worldY);
        }
    }

    /** Stop scripted camera motion so direct manipulation (minimap drag) wins. */
    public cancelCameraMotion(): void {
        const cam = this.context.scene.cameras.main;
        this.cameraTargetZoom = null;
        this.cameraVelocityX = 0;
        this.cameraVelocityY = 0;
        this.cameraHasAnchor = false;
        cam.panEffect?.reset?.();
    }

    private handleCameraMovement(delta: number) {
        const cam = this.context.scene.cameras.main;
        const cursors = this.context.scene.cursors;
        const wasd = this.context.scene.wasd;
        const typingInText = isTypingInTextEntry();
        const left = !typingInText && Boolean(cursors?.left?.isDown || wasd?.A?.isDown);
        const right = !typingInText && Boolean(cursors?.right?.isDown || wasd?.D?.isDown);
        const up = !typingInText && Boolean(cursors?.up?.isDown || wasd?.W?.isDown);
        const down = !typingInText && Boolean(cursors?.down?.isDown || wasd?.S?.isDown);
        const hasPanInput = left || right || up || down;

        // A scripted focus pan owns the scroll until it finishes; a fresh
        // keypress interrupts it so manual input always wins.
        let panEffectRunning = cam.panEffect?.isRunning === true;
        if (panEffectRunning && hasPanInput) {
            cam.panEffect?.reset?.();
            panEffectRunning = false;
        }

        let velocityX = this.cameraVelocityX ?? 0;
        let velocityY = this.cameraVelocityY ?? 0;
        const hasZoomTarget = this.cameraTargetZoom !== null && this.cameraTargetZoom !== undefined
            && Number.isFinite(this.cameraTargetZoom) && delta > 0;

        if (!panEffectRunning && !hasPanInput && !hasZoomTarget && velocityX === 0 && velocityY === 0) {
            return;
        }

        const zoom = cam.zoom;
        const scrollX = cam.scrollX;
        const scrollY = cam.scrollY;

        // --- Zoom: damp toward the wheel target, anchored at the cursor ---
        let nextZoom = zoom;
        let nextScrollX = scrollX;
        let nextScrollY = scrollY;
        if (hasZoomTarget) {
            const targetZoom = this.cameraTargetZoom!;
            nextZoom = dampZoom(zoom, targetZoom, delta);
            if (Math.abs(targetZoom - nextZoom) <= CAMERA_ZOOM_SNAP_EPSILON) {
                nextZoom = targetZoom;
                this.cameraTargetZoom = null;
                this.cameraHasAnchor = false;
            }
            if (this.cameraHasAnchor && Number.isFinite(cam.width) && Number.isFinite(cam.height)) {
                const anchored = scrollForZoomStep(
                    scrollX, scrollY,
                    this.cameraAnchorX, this.cameraAnchorY,
                    cam.width, cam.height,
                    zoom, nextZoom,
                );
                nextScrollX = anchored.x;
                nextScrollY = anchored.y;
            }
        }

        // --- Pan: velocity ramps up while keys hold and glides to rest on release ---
        if (panEffectRunning) {
            velocityX = 0;
            velocityY = 0;
        } else if (hasPanInput) {
            const speed = CAMERA_PAN_SPEED / Math.max(nextZoom, CAMERA_ZOOM_MIN);
            let dirX = (right ? 1 : 0) - (left ? 1 : 0);
            let dirY = (down ? 1 : 0) - (up ? 1 : 0);
            if (dirX !== 0 && dirY !== 0) {
                dirX *= Math.SQRT1_2;
                dirY *= Math.SQRT1_2;
            }
            velocityX = dampCameraValue(velocityX, dirX * speed, CAMERA_PAN_DAMPING_PER_SEC, delta);
            velocityY = dampCameraValue(velocityY, dirY * speed, CAMERA_PAN_DAMPING_PER_SEC, delta);
        } else {
            velocityX = dampCameraValue(velocityX, 0, CAMERA_PAN_RELEASE_DAMPING_PER_SEC, delta);
            velocityY = dampCameraValue(velocityY, 0, CAMERA_PAN_RELEASE_DAMPING_PER_SEC, delta);
            if (Math.abs(velocityX) < CAMERA_PAN_VELOCITY_EPSILON) velocityX = 0;
            if (Math.abs(velocityY) < CAMERA_PAN_VELOCITY_EPSILON) velocityY = 0;
        }

        if (!panEffectRunning) {
            nextScrollX += velocityX * delta;
            nextScrollY += velocityY * delta;
        }

        this.cameraVelocityX = velocityX;
        this.cameraVelocityY = velocityY;

        if (nextZoom !== zoom && typeof cam.setZoom === 'function') cam.setZoom(nextZoom);
        if (nextScrollX !== scrollX) cam.scrollX = nextScrollX;
        if (nextScrollY !== scrollY) cam.scrollY = nextScrollY;
    }

    private getMainPointerWorld(pointer: Phaser.Input.Pointer): Phaser.Math.Vector2 {
        if (Number.isFinite(pointer.x) && Number.isFinite(pointer.y)) {
            return this.context.scene.cameras.main.getWorldPoint(pointer.x, pointer.y);
        }
        return new Phaser.Math.Vector2(pointer.worldX, pointer.worldY);
    }

    private getTerrainHeightSampler(): TerrainHeightSampler | undefined {
        const terrain = this.context.systems?.getTerrainSystem?.();
        if (!terrain) {
            this.cachedTerrainRef = undefined;
            this.cachedTerrainHeightSampler = undefined;
            return undefined;
        }
        if (terrain === this.cachedTerrainRef) {
            return this.cachedTerrainHeightSampler;
        }
        this.cachedTerrainRef = terrain;
        if (typeof terrain.getHeightInterpolated === 'function') {
            this.cachedTerrainHeightSampler = (x: number, y: number) => terrain.getHeightInterpolated(x, y);
        } else if (typeof terrain.getHeightAt === 'function') {
            this.cachedTerrainHeightSampler = (x: number, y: number) => terrain.getHeightAt(x, y);
        } else {
            this.cachedTerrainHeightSampler = undefined;
        }
        return this.cachedTerrainHeightSampler;
    }

    private handlePointerDown(pointer: Phaser.Input.Pointer) {
        // Minimap click-to-move: consume clicks on the minimap
        if (this.context.systems.getMinimapSystem()?.isPointerOnMinimap(pointer)) return;

        if (pointer.rightButtonDown()) {
            if (this.context.systems.getBuildingManager().isDemolishMode) {
                this.context.scene.game.events.emit(EVENTS.TOGGLE_DEMOLISH, false);
                return;
            }
            if (this.context.systems.getBuildingManager().previewBuildingType) {
                this.isWallDragging = false;
                this.context.systems.getBuildingManager().cancelBuildMode();
                return;
            }

            if (this.selectedUnits.length > 0) {
                this.isRightDragging = true;
                this.rightDragMoved = false;
                this.rightDragMode = pointer.event?.altKey === true ? 'path' : 'formation';
                this.rightDragPlan = null;
                this.rightDragScreenStart.set(pointer.x, pointer.y);
                this.rightDragPoints = [];
                const pointerWorld = this.getMainPointerWorld(pointer);
                const cart = toCartesianElev(pointerWorld.x, pointerWorld.y, this.getTerrainHeightSampler());
                this.rightDragPoints.push(new Phaser.Math.Vector2(cart.x, cart.y));
            } else {
                this.handleRightClick(pointer);
            }
            return;
        }

        if (this.context.systems.getBuildingManager().isDemolishMode) {
            this.context.systems.getBuildingManager().handleDemolishClick(pointer);
            return;
        }

        if (this.attackMoveArmed) {
            this.issueAttackMove(pointer);
            this.cancelAttackMove();
            return;
        }

        const buildingManager = this.context.systems.getBuildingManager();
        if (buildingManager.previewBuildingType) {
            const pointerWorld = this.getMainPointerWorld(pointer);
            if (
                buildingManager.previewBuildingType === BuildingType.WALL
                && typeof buildingManager.beginWallDrag === 'function'
            ) {
                this.isWallDragging = buildingManager.beginWallDrag(pointerWorld.x, pointerWorld.y);
            } else {
                buildingManager.tryBuild(pointerWorld.x, pointerWorld.y);
            }
        } else {
            // DOUBLE CLICK DETECTION
            const now = this.context.scene.time.now;
            const clickDx = pointer.x - this.lastClickPos.x;
            const clickDy = pointer.y - this.lastClickPos.y;

            if (now - this.lastClickTime < 300 && clickDx * clickDx + clickDy * clickDy < 100) {
                this.handleDoubleClick(pointer);
                this.isDragging = false;
                return;
            }

            this.lastClickTime = now;
            this.lastClickPos.set(pointer.x, pointer.y);

            this.isDragging = true;
            this.dragMoved = false;
            const pointerWorld = this.getMainPointerWorld(pointer);
            this.dragStart.set(pointerWorld.x, pointerWorld.y);
            this.dragScreenStart.set(pointer.x, pointer.y);
        }
    }

    private handleDoubleClick(pointer: Phaser.Input.Pointer) {
        const targets = this.context.scene.input.hitTestPointer(pointer);
        const unitVisual = targets.find((obj: Phaser.GameObjects.GameObject) => obj.getData && obj.getData('unit'));

        if (unitVisual) {
            const unit = unitVisual.getData('unit') as unknown as ScreenSelectionUnit;
            const type = unitTypeKey(unit);
            if (unit.getData('owner') === 0 && type && this.isSelectable(type as UnitType)) {
                this.selectAllOfType(type as UnitType);
                return;
            }
        }
    }

    private selectAllOfType(type: UnitType) {
        this.clearSelection();
        this.deselectBuilding();

        // Double-click selects the same unit type the player can see. Selecting
        // the whole map also grabbed garrisons parked far from the camera, and
        // the next move order dragged them across the map unnoticed.
        const camera = this.context.scene.cameras?.main;
        const worldView = camera?.worldView;
        const view = worldView
            ? { left: worldView.left, right: worldView.right, top: worldView.top, bottom: worldView.bottom }
            : null;
        const sampler = this.getTerrainHeightSampler();
        const project = (x: number, y: number) => toIsoElev(x, y, sampler?.(x, y) ?? 0);

        const matches = collectUnitsOfTypeInView(
            this.context.entities.getUnits().getChildren() as unknown as ScreenSelectionUnit[],
            type,
            0,
            view,
            project,
        );
        for (const unit of matches) {
            unit.setSelected(true);
            this.selectedUnits.push(unit as unknown as Phaser.GameObjects.GameObject);
        }
        this.emitSelectionChanged();
    }

    private filterSelectionByType(type: UnitType) {
        const toKeep: Phaser.GameObjects.GameObject[] = [];
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        this.selectedUnits.forEach((u: any) => { // Fix: Cast to Unit type
            if (u.unitType === type) {
                toKeep.push(u);
            } else {
                u.setSelected(false);
            }
        });

        this.selectedUnits = toKeep;
        this.emitSelectionChanged();
    }

    private handlePointerMove(pointer: Phaser.Input.Pointer) {
        if (this.context.systems.getBuildingManager().isDemolishMode) {
            this.context.systems.getBuildingManager().handleDemolishHover(pointer);
            return;
        }

        if (this.isDragging) {
            const screenDist = Phaser.Math.Distance.Between(
                this.dragScreenStart.x, this.dragScreenStart.y,
                pointer.x, pointer.y,
            );
            if (screenDist >= 5) this.dragMoved = true;

            const pointerWorld = this.getMainPointerWorld(pointer);
            this.dragRect.setTo(
                Math.min(this.dragStart.x, pointerWorld.x),
                Math.min(this.dragStart.y, pointerWorld.y),
                Math.abs(pointerWorld.x - this.dragStart.x),
                Math.abs(pointerWorld.y - this.dragStart.y)
            );

            this.selectionGraphics.clear();
            this.selectionGraphics.lineStyle(2, 0xffffff);
            this.selectionGraphics.strokeRectShape(this.dragRect);
            this.selectionGraphics.fillStyle(0xffffff, 0.1);
            this.selectionGraphics.fillRectShape(this.dragRect);
        } else if (this.isRightDragging) {
            const screenDist = Phaser.Math.Distance.Between(
                this.rightDragScreenStart.x, this.rightDragScreenStart.y,
                pointer.x, pointer.y,
            );
            if (screenDist > 10) {
                this.rightDragMoved = true;
                const pointerWorld = this.getMainPointerWorld(pointer);
                const cart = toCartesianElev(pointerWorld.x, pointerWorld.y, this.getTerrainHeightSampler());

                if (this.rightDragMode === 'path') {
                    const lastPoint = this.rightDragPoints[this.rightDragPoints.length - 1];
                    const dist = Phaser.Math.Distance.Between(lastPoint.x, lastPoint.y, cart.x, cart.y);
                    if (dist > 0.5) {
                        this.rightDragPoints.push(new Phaser.Math.Vector2(cart.x, cart.y));
                        this.drawRightDragPath();
                    }
                } else {
                    const startPt = this.rightDragPoints[0];
                    if (startPt) {
                        const unitSystem = this.context.systems.getUnitSystem?.();
                        const formationType = unitSystem?.currentFormation ?? FormationType.LINE;
                        this.rightDragPlan = FormationSystem.computeDragFormation(
                            startPt,
                            cart,
                            Math.max(1, this.selectedUnits.length),
                            22,
                            formationType,
                        );
                        this.drawTotalWarFormationPreview(this.rightDragPlan);
                    }
                }
            }
        }

        const buildingManager = this.context.systems.getBuildingManager();
        if (buildingManager.previewBuildingType) {
            const pointerWorld = this.getMainPointerWorld(pointer);
            if (this.isWallDragging && typeof buildingManager.updateWallDrag === 'function') {
                buildingManager.updateWallDrag(pointerWorld.x, pointerWorld.y);
            } else {
                buildingManager.updatePreview(pointerWorld.x, pointerWorld.y);
            }
        }
    }

    private drawRightDragPath() {
        this.rightDragGraphics.clear();
        if (this.rightDragPoints.length < 2) return;

        const getHeight = this.getTerrainHeightSampler();
        this.rightDragGraphics.lineStyle(3, 0x00ff00, 0.8);
        this.rightDragGraphics.beginPath();
        const startPt = this.rightDragPoints[0];
        const startIso = toIsoElev(startPt.x, startPt.y, getHeight ? getHeight(startPt.x, startPt.y) : 0);
        this.rightDragGraphics.moveTo(startIso.x, startIso.y);

        for (let i = 1; i < this.rightDragPoints.length; i++) {
            const pt = this.rightDragPoints[i];
            const iso = toIsoElev(pt.x, pt.y, getHeight ? getHeight(pt.x, pt.y) : 0);
            this.rightDragGraphics.lineTo(iso.x, iso.y);
        }
        this.rightDragGraphics.strokePath();
    }

    /**
     * Render a Total War-style tactical formation ghost preview in isometric space:
     * frontage line, facing direction chevron, and per-unit slot markers projected to terrain.
     */
    private drawTotalWarFormationPreview(plan: DragFormationPlan) {
        this.rightDragGraphics.clear();
        if (!plan || plan.slots.length === 0) return;

        const getHeight = this.getTerrainHeightSampler();
        const project = (x: number, y: number) => toIsoElev(x, y, getHeight ? getHeight(x, y) : 0);

        // 1. Frontage line
        const startIso = project(plan.frontLineStart.x, plan.frontLineStart.y);
        const endIso = project(plan.frontLineEnd.x, plan.frontLineEnd.y);
        this.rightDragGraphics.lineStyle(3, 0x34d399, 0.92);
        this.rightDragGraphics.beginPath();
        this.rightDragGraphics.moveTo(startIso.x, startIso.y);
        this.rightDragGraphics.lineTo(endIso.x, endIso.y);
        this.rightDragGraphics.strokePath();

        // 2. Facing direction arrow from center forward
        const centerIso = project(plan.center.x, plan.center.y);
        const tipIso = project(plan.facingArrowTip.x, plan.facingArrowTip.y);
        this.rightDragGraphics.lineStyle(2.5, 0xfbbf24, 0.95);
        this.rightDragGraphics.beginPath();
        this.rightDragGraphics.moveTo(centerIso.x, centerIso.y);
        this.rightDragGraphics.lineTo(tipIso.x, tipIso.y);
        this.rightDragGraphics.strokePath();

        // Arrowhead wings
        const ax = tipIso.x - centerIso.x;
        const ay = tipIso.y - centerIso.y;
        const aLen = Math.hypot(ax, ay);
        if (aLen > 4) {
            const ux = ax / aLen;
            const uy = ay / aLen;
            const wing = 8;
            const lx = tipIso.x - ux * wing - uy * (wing * 0.65);
            const ly = tipIso.y - uy * wing + ux * (wing * 0.65);
            const rx = tipIso.x - ux * wing + uy * (wing * 0.65);
            const ry = tipIso.y - uy * wing - ux * (wing * 0.65);
            this.rightDragGraphics.beginPath();
            this.rightDragGraphics.moveTo(lx, ly);
            this.rightDragGraphics.lineTo(tipIso.x, tipIso.y);
            this.rightDragGraphics.lineTo(rx, ry);
            this.rightDragGraphics.strokePath();
        }

        // 3. Individual rank-and-file slot markers
        if (typeof this.rightDragGraphics.fillStyle === 'function' && typeof this.rightDragGraphics.fillCircle === 'function') {
            this.rightDragGraphics.fillStyle(0x34d399, 0.8);
            const maxDots = Math.min(plan.slots.length, 160);
            for (let i = 0; i < maxDots; i++) {
                const s = plan.slots[i];
                const iso = project(s.x, s.y);
                this.rightDragGraphics.fillCircle(iso.x, iso.y, 3.2);
            }
        }
    }

    private handlePointerUp(pointer: Phaser.Input.Pointer) {
        if (this.isWallDragging) {
            this.isWallDragging = false;
            const buildingManager = this.context.systems.getBuildingManager();
            const pointerWorld = this.getMainPointerWorld(pointer);
            if (typeof buildingManager.commitWallDrag === 'function') {
                buildingManager.commitWallDrag(pointerWorld.x, pointerWorld.y);
            }
            if (buildingManager.previewBuildingType) {
                buildingManager.updatePreview(pointerWorld.x, pointerWorld.y);
            }
            return;
        }
        if (this.isDragging) {
            this.isDragging = false;
            this.selectionGraphics.clear();
            if (!this.dragMoved) {
                this.handleSingleSelection(pointer);
            } else {
                this.selectUnitsInIsoRect(this.dragRect, pointer.event?.shiftKey === true);
            }
            this.dragMoved = false;
        } else if (this.isRightDragging) {
            this.isRightDragging = false;
            this.rightDragGraphics.clear();

            if (this.rightDragMoved && this.rightDragMode === 'path' && this.rightDragPoints.length > 1) {
                this.context.systems.getUnitSystem().commandFollowPath(this.selectedUnits, this.rightDragPoints, pointer.event?.shiftKey === true);
            } else if (this.rightDragMoved && this.rightDragPlan && this.rightDragPlan.slots.length > 0) {
                const unitSystem = this.context.systems.getUnitSystem();
                this.context.systems.getProceduralSound?.()?.playCommandAck?.(pointer.worldX, pointer.worldY);
                if (typeof unitSystem.commandFormationMove === 'function') {
                    unitSystem.commandFormationMove(this.selectedUnits, this.rightDragPlan, {
                        queue: pointer.event?.shiftKey === true,
                    });
                } else {
                    unitSystem.commandMove(this.selectedUnits, this.rightDragPlan.center, pointer.event?.shiftKey === true);
                }
            } else {
                // Click-vs-drag is a screen-space gesture. Camera motion must not turn a stationary RMB into a drag command.
                this.handleRightClick(pointer);
            }
            this.rightDragMoved = false;
            this.rightDragPoints = [];
            this.rightDragPlan = null;
        }
    }

    private handleRightClick(pointer: Phaser.Input.Pointer) {
        const pointerWorld = this.getMainPointerWorld(pointer);

        if (this.selectedUnits.length === 0) {
            // Only a player-owned Barracks may receive a player waypoint command.
            if (
                this.selectedBuilding
                && this.selectedBuilding.getData('owner') === 0
                && this.selectedBuilding.getData('def').type === BuildingType.BARRACKS
            ) {
                const cart = toCartesianElev(pointerWorld.x, pointerWorld.y, this.getTerrainHeightSampler());
                (this.selectedBuilding as any).setWaypoint(cart.x, cart.y); // eslint-disable-line @typescript-eslint/no-explicit-any
            }
            return;
        }

        const targets = this.context.scene.input.hitTestPointer(pointer);

        // Animals remain an explicit attack target regardless of any overlapping unit/building visuals.
        const animalVisual = targets.find((obj: Phaser.GameObjects.GameObject) => obj.getData && obj.getData('type') === 'animal');
        if (animalVisual) {
            this.context.systems.getProceduralSound().playCommandAck(pointerWorld.x, pointerWorld.y);
            this.context.systems.getUnitSystem().commandAttack(this.selectedUnits, animalVisual);
            return;
        }

        // A friendly unit can visually overlap an enemy in a crowded fight. Resolve any enemy
        // under the pointer before considering friendly entities, otherwise right-click becomes a move.
        const enemyUnitVisual = targets.find((obj: Phaser.GameObjects.GameObject) => {
            const unit = obj.getData && obj.getData('unit');
            return Boolean(unit && unit.getData('owner') !== 0);
        });
        const enemyBuildingVisual = targets.find((obj: Phaser.GameObjects.GameObject) => {
            const building = obj.getData && obj.getData('building');
            return Boolean(building && building.getData('owner') !== 0);
        });
        let enemyEntity = enemyUnitVisual?.getData('unit') ?? enemyBuildingVisual?.getData('building');

        if (!enemyEntity) {
            const allUnits = this.context.entities.getUnits().getChildren();
            const camera = this.context.scene.cameras.main;
            const terrainSystem = this.context.systems.getTerrainSystem();
            let nearestEnemy: GameUnit | null = null;
            const maxRadius = 20 / Math.max(0.1, camera.zoom);
            let nearestDistSq = maxRadius * maxRadius;

            for (let i = 0; i < allUnits.length; i++) {
                const unit = allUnits[i] as unknown as GameUnit;
                if (!unit.active || unit.getData('owner') === 0) continue;
                // Simulation x/y is authoritative. The container is only a rendered projection and
                // can be stale for a culled/bucketed squad, so derive the clickable position here.
                const height = terrainSystem.getHeightAt(unit.x, unit.y);
                const projected = toIsoElev(unit.x, unit.y, height);
                const dx = pointerWorld.x - projected.x;
                const dy = pointerWorld.y - (projected.y - 10);
                const distSq = dx * dx + dy * dy;
                if (distSq <= nearestDistSq) {
                    nearestEnemy = unit;
                    nearestDistSq = distSq;
                }
            }
            enemyEntity = nearestEnemy;
        }

        const nowRightMs = performance.now();
        const rDx = pointer.x - (this.lastRightClickPos?.x ?? 0);
        const rDy = pointer.y - (this.lastRightClickPos?.y ?? 0);
        const isDoubleRightClick = (nowRightMs - (this.lastRightClickTime ?? Number.NEGATIVE_INFINITY)) < 350
            && (rDx * rDx + rDy * rDy) < 400;
        this.lastRightClickTime = nowRightMs;
        if (this.lastRightClickPos) {
            this.lastRightClickPos.set(pointer.x, pointer.y);
        }

        if (enemyEntity) {
            this.context.systems.getProceduralSound().playCommandAck(pointerWorld.x, pointerWorld.y);
            this.context.systems.getUnitSystem().commandAttack(this.selectedUnits, enemyEntity, { charge: true });
            return;
        }

        // Friendly Castle garrison: right-click with units on own Castle.
        const friendlyBuildingVisual = targets.find((obj: Phaser.GameObjects.GameObject) => {
            const building = obj.getData && obj.getData('building');
            return Boolean(building && building.getData('owner') === 0);
        });
        if (friendlyBuildingVisual) {
            const building = friendlyBuildingVisual.getData('building');
            const def = (building as any).getData('def'); // eslint-disable-line @typescript-eslint/no-explicit-any
            if (def && def.type === BuildingType.CASTLE) {
                this.garrisonUnits(building);
                return;
            }
        }

        // Standard Move (double right-click triggers Total War Run / Charge pace)
        const cart = toCartesianElev(pointerWorld.x, pointerWorld.y, this.getTerrainHeightSampler());
        this.context.systems.getProceduralSound().playCommandAck(pointerWorld.x, pointerWorld.y);
        const unitSystem = this.context.systems.getUnitSystem();
        if (isDoubleRightClick) {
            unitSystem.commandMove(this.selectedUnits, new Phaser.Math.Vector2(cart.x, cart.y), pointer.event.shiftKey, false, { run: true });
        } else {
            unitSystem.commandMove(this.selectedUnits, new Phaser.Math.Vector2(cart.x, cart.y), pointer.event.shiftKey);
        }
    }

    private garrisonUnits(castle: Phaser.GameObjects.GameObject) {
        if (castle.active === false) return;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const castleHp = (castle as any).getData?.('hp') as number | undefined;
        if (typeof castleHp === 'number' && castleHp <= 0) return;

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const garrison: Record<string, number> = (castle as any).getData('garrison') || {};
        let garrisonedCount = 0;

        for (const unit of this.selectedUnits) {
            if (unit.active === false) continue;
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const unitType = (unit as any).unitType as string;
            garrison[unitType] = (garrison[unitType] || 0) + 1;
            garrisonedCount++;

            // Clean up squad visuals if any
            this.context.systems.getSquadSystem().destroySquad(unit);
            // Destroy visual
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const visual = (unit as any).visual;
            if (visual) visual.destroy();
            // Explicitly remove from spatial hash and destroy the unit entity so
            // garrisoned units cannot linger in combat queries or control groups.
            this.context.entities.getUnitSpatialHash?.()?.remove?.(unit);
            unit.active = false;
            this.context.entities.getUnits().remove(unit, true, true);
        }

        if (garrisonedCount > 0) {
            const currentPop = this.context.state.getSnapshot().population;
            this.context.state.setPopulation(Math.max(0, currentPop - garrisonedCount));
        }

        this.selectedUnits = [];
        this.emitSelectionChanged();
        if (this.controlGroups?.pruneInactive()) {
            this.publishControlGroups();
        }
        if (garrisonedCount === 0) return;

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (castle as any).setData('garrison', garrison);
        this.context.systems.getEconomySystem?.()?.updateStats?.();

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        this.context.systems.getFeedbackSystem()?.showFloatingText((castle as any).x, (castle as any).y - 40, 'Units garrisoned', '#ffd700');
    }

    private handleSingleSelection(pointer: Phaser.Input.Pointer) {
        const targets = this.context.scene.input.hitTestPointer(pointer);
        const unitVisual = targets.find((obj: Phaser.GameObjects.GameObject) => obj.getData && obj.getData('unit'));
        const buildingVisual = targets.find((obj: Phaser.GameObjects.GameObject) => obj.getData && obj.getData('building'));

        // Shift preserves the current group: players assemble mixed armies by
        // adding clicks, not by re-boxing every unit type.
        const additive = pointer.event?.shiftKey === true;
        if (additive && unitVisual) {
            const unit = unitVisual.getData('unit');
            const type = (unit as any).unitType; // eslint-disable-line @typescript-eslint/no-explicit-any
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            if (unit && (unit as any).getData('owner') === 0 && this.isSelectable(type)) {
                this.toggleUnitSelection(unit);
            }
            return;
        }
        // A Shift-click that hits no selectable unit keeps the group intact.
        if (additive && !buildingVisual) return;

        this.clearSelection();

        if (unitVisual || !buildingVisual) {
            this.deselectBuilding();
        }

        if (unitVisual) {
            const unit = unitVisual.getData('unit');
            const type = (unit as any).unitType; // eslint-disable-line @typescript-eslint/no-explicit-any
            // Only select Player units
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            if (unit && (unit as any).getData('owner') === 0 && this.isSelectable(type)) { // Fix: Owner 0 is Player
                unit.setSelected(true);
                this.selectedUnits.push(unit);
                this.context.systems.getProceduralSound().playUIClick();
            }
        } else if (buildingVisual) {
            const b = buildingVisual.getData('building');
            if (this.selectedBuilding && this.selectedBuilding !== b) {
                this.deselectBuilding();
            }
            this.selectedUnits.forEach((u) => {
                if ((u as any).setSelected) (u as any).setSelected(false); // eslint-disable-line @typescript-eslint/no-explicit-any
            });
            this.selectedBuilding = b;
            if ((b as any).setSelected) (b as any).setSelected(true); // eslint-disable-line @typescript-eslint/no-explicit-any
            const visual = (b as any).visual; // eslint-disable-line @typescript-eslint/no-explicit-any
            const ring = visual.getData('ring');
            if (ring) ring.visible = true;

            const def = b.getData('def'); // Fix: Type should be BuildingDef if available, or a more generic type
            this.context.scene.game.events.emit(EVENTS.BUILDING_SELECTED, def.type);
        }

        this.emitSelectionChanged();
    }

    /** Shift-click add/remove: an already selected unit leaves the group. */
    private toggleUnitSelection(unit: Phaser.GameObjects.GameObject): void {
        const index = this.selectedUnits.indexOf(unit);
        if (index >= 0) {
            (unit as any).setSelected(false); // eslint-disable-line @typescript-eslint/no-explicit-any
            this.selectedUnits.splice(index, 1);
        } else {
            this.deselectBuilding();
            (unit as any).setSelected(true); // eslint-disable-line @typescript-eslint/no-explicit-any
            this.selectedUnits.push(unit);
        }
        this.context.systems.getProceduralSound().playUIClick();
        this.emitSelectionChanged();
    }

    private selectUnitsInIsoRect(rect: Phaser.Geom.Rectangle, additive = false) {
        if (additive) {
            this.deselectBuilding();
        } else {
            this.clearSelection();
            this.deselectBuilding();
        }
        const trackExisting = additive && this.selectedUnits.length > 0;
        const alreadySelected = trackExisting
            ? (this.selectionScratchSet ?? (this.selectionScratchSet = new Set()))
            : null;
        if (alreadySelected) {
            alreadySelected.clear();
            for (let i = 0; i < this.selectedUnits.length; i++) {
                alreadySelected.add(this.selectedUnits[i]);
            }
        }

        const children = this.context.entities.getUnits().getChildren();
        for (let i = 0; i < children.length; i++) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const u = children[i] as any;
            if (u.active === false) continue;
            // Only select Player units in combat roles
            if (u.getData('owner') !== 0) continue; // Fix: Owner 0 is Player
            if (!this.isSelectable(u.unitType)) continue;

            const visual = u.visual;
            if (visual && rect.contains(visual.x, visual.y)) {
                if (!alreadySelected || !alreadySelected.has(u)) {
                    u.setSelected(true);
                    this.selectedUnits.push(u);
                }
            }
        }
        alreadySelected?.clear();
        this.emitSelectionChanged();
    }
    private isSelectable(type: UnitType) {
        return isMilitaryUnitType(type) || type === UnitType.VILLAGER;
    }

    public clearSelection() {
        this.cancelAttackMove();

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        this.selectedUnits.forEach((u: any) => u.setSelected(false)); // Fix: Cast to Unit type
        this.selectedUnits = [];
        this.emitSelectionChanged();
    }

    public emitSelectionChanged() {
        // Aggregate Counts
        const counts: Record<string, number> = {};
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        this.selectedUnits.forEach((u: any) => { // Fix: Cast to Unit type
            const type = u.unitType;
            counts[type] = (counts[type] || 0) + 1;
        });

        this.context.scene.game.events.emit(EVENTS.SELECTION_CHANGED, {
            count: this.selectedUnits.length,
            counts: counts
        });
    }

    public deselectBuilding() {
        if (this.selectedBuilding) {
            if ((this.selectedBuilding as any).setSelected) (this.selectedBuilding as any).setSelected(false); // eslint-disable-line @typescript-eslint/no-explicit-any
            const v = (this.selectedBuilding as any).visual; // eslint-disable-line @typescript-eslint/no-explicit-any
            if (v) {
                const ring = v.getData('ring');
                if (ring) ring.visible = false;
            }
            this.selectedBuilding = null;
            this.context.scene.game.events.emit(EVENTS.BUILDING_SELECTED, null);
        }
        this.cancelAttackMove();

    }

    private saveControlGroup(slot: number): void {
        this.controlGroups.assign(slot, this.selectedUnits as unknown as GameUnit[]);
        this.publishControlGroups();
    }

    private addToControlGroup(slot: number): void {
        if (this.selectedUnits.length === 0) return;
        this.controlGroups.add(slot, this.selectedUnits as unknown as GameUnit[]);
        this.publishControlGroups();
    }

    public hasControlGroup(slot: number): boolean {
        return this.controlGroups.has(slot);
    }

    public getControlGroupEntries(): Array<{ slot: number; members: GameUnit[] }> {
        return this.controlGroups.entries();
    }

    public restoreControlGroups(entries: ReadonlyArray<{ slot: number; members: readonly GameUnit[] }>): void {
        this.controlGroups.clear();
        for (const { slot, members } of entries) {
            this.controlGroups.assign(slot, members);
        }
        this.publishControlGroups();
    }

    private publishControlGroups(): void {
        publishControlGroupSummaries(this.controlGroups.summaries());
    }

    private selectControlGroup(slot: number): void {
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const recall = this.controlGroups.recall(slot, now);
        if (!recall) {
            this.publishControlGroups();
            return;
        }

        this.clearSelection();
        this.deselectBuilding();

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        recall.units.forEach((u: any) => {
            u.setSelected(true);
            this.selectedUnits.push(u);
        });

        this.emitSelectionChanged();
        this.context.systems.getProceduralSound().playUIClick();

        if (recall.focusCamera) {
            const focus = controlGroupFocusPoint(recall.units);
            if (focus) this.focusCameraOn(focus.x, focus.y);
        }
    }
}
