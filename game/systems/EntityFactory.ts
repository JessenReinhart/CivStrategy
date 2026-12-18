
import Phaser from 'phaser';
import { syncHealthBar, BUILDING_DAMAGE_WARNING_RATIO } from '../healthBar';
import { resolveWalkableSpawnPoint } from './TrainingQueue';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { Age, BuildingType, UnitType, UnitState, BuildingDef, FormationType, UnitStance, DamageType } from '../../types';
import { BUILDINGS, EVENTS, UNIT_STATS, FORMATION_BONUSES, UNIT_DAMAGE, UNIT_ARMOR, BUILDING_ARMOR, TERRAIN_CONFIG, FARM_TERRAIN_YIELD, UNIT_NAMES, FACTION_BONUSES, MIN_DAMAGE } from '../../constants';
import { toIso, toIsoElev } from '../utils/iso';
import { getVehicleStackSpecForUnit } from '../runtime/SpriteStackModel';
import {
    computeWallNeighborMask,
    getWallStackSpec,
    isCardinalWallNeighbor,
    resolveWallTopology,
    type WallPlacementNode,
} from '../runtime/WallConnectivityModel';
import { createSpriteStack, type SpriteStackInstance } from './SpriteStackRenderer';
import { BUILDING_SPRITE_VISUALS } from './BuildingSpriteVisuals';
import {
    ROAD_FACING_BUILDING_TYPES,
    resolveBuildingRoadOrientation,
} from './buildingPlacementSnap';

const SCENE_SHUTDOWN_EVENT = Phaser.Scenes?.Events?.SHUTDOWN ?? 'shutdown';
const GAMEOBJECT_DESTROY_EVENT = Phaser.GameObjects?.Events?.DESTROY ?? 'destroy';
const DAMAGE_TYPES: readonly DamageType[] = Object.values(DamageType);

interface SpatialHashQueryLike<T> {
    query: (x: number, y: number, radius: number) => T[];
    queryInto?: (x: number, y: number, radius: number, out: T[]) => T[];
}

export class EntityFactory {
    private readonly context: GameContext<MainScene>;
    private destroyed = false;
    private wallQueryScratch: Phaser.GameObjects.GameObject[] = [];
    private readonly onPlayerAgeAdvanced = (age: Age) => {
        this.refreshHouseVariantsForOwner(0, age);
    };
    private readonly onAiAgeAdvanced = (age: Age) => {
        this.refreshHouseVariantsForOwner(1, age);
    };
    private readonly handleShutdown = (): void => {
        this.destroy();
    };

    constructor(ctx: GameContext<MainScene> | MainScene) {
        this.context = normalizeGameContext(ctx);
        this.context.events?.on?.(EVENTS.AGE_ADVANCED, this.onPlayerAgeAdvanced);
        this.context.events?.on?.(EVENTS.AI_AGE_ADVANCED, this.onAiAgeAdvanced);
        const shutdownEmitter = this.context.events ?? this.context.scene?.events;
        shutdownEmitter?.once?.(SCENE_SHUTDOWN_EVENT, this.handleShutdown, this);
    }

    public destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.context.events?.off?.(EVENTS.AGE_ADVANCED, this.onPlayerAgeAdvanced);
        this.context.events?.off?.(EVENTS.AI_AGE_ADVANCED, this.onAiAgeAdvanced);
        this.context.events?.off?.(SCENE_SHUTDOWN_EVENT, this.handleShutdown, this);
        this.context.scene?.events?.off?.(SCENE_SHUTDOWN_EVENT, this.handleShutdown, this);
        this.wallQueryScratch.length = 0;
    }

    private cleanupBuildingVisual(visual: Phaser.GameObjects.Container | undefined): void {
        if (!visual) return;
        this.stopGlowEffect(visual);
        const vacantIcon = visual.getData?.('vacantIcon') as Phaser.GameObjects.GameObject | undefined;
        if (vacantIcon) {
            vacantIcon.destroy?.();
            visual.setData?.('vacantIcon', undefined);
        }
        const noResIcon = visual.getData?.('noResIcon') as Phaser.GameObjects.GameObject | undefined;
        if (noResIcon) {
            noResIcon.destroy?.();
            visual.setData?.('noResIcon', undefined);
        }
        const wallStack = visual.getData?.('wallStack') as SpriteStackInstance | undefined;
        if (wallStack) {
            if (!wallStack.isDestroyed()) wallStack.destroy();
            visual.setData?.('wallStack', undefined);
        }
        const bonfireTween = visual.getData?.('bonfireTween') as Phaser.Tweens.Tween | undefined;
        if (bonfireTween) {
            bonfireTween.stop();
            bonfireTween.destroy?.();
            visual.setData?.('bonfireTween', undefined);
        }
    }

    private cleanupUnitVisual(visual: Phaser.GameObjects.Container | undefined): void {
        if (!visual) return;
        const vehicleStack = visual.getData?.('vehicleStack') as SpriteStackInstance | undefined;
        if (vehicleStack) {
            if (!vehicleStack.isDestroyed()) vehicleStack.destroy();
            visual.setData?.('vehicleStack', undefined);
        }
    }

    /**
     * Preserved for save-load and age-advance compatibility.
     * All buildings render their canonical painted sprite art from BUILDING_SPRITE_VISUALS
     * rather than runtime procedural pixel-art overrides.
     */
    public refreshHouseVariantsForOwner(_owner: number, _age: Age): void {
        // Intentionally a no-op: canonical painted sprites remain authoritative across ages.
    }

    private applyRoadFacingOrientation(
        building: Phaser.GameObjects.GameObject & { x: number; y: number; visual?: Phaser.GameObjects.Container },
        def: BuildingDef,
        sprite: Phaser.GameObjects.Image | null,
    ): void {
        if (!ROAD_FACING_BUILDING_TYPES.has(def.type)) return;
        const terrain = this.context.systems?.getTerrainSystem?.() ?? this.context.scene.terrainSystem;
        const probeRoadTier = terrain && typeof terrain.getRoadTierAt === 'function'
            ? (wx: number, wy: number) => terrain.getRoadTierAt(wx, wy)
            : () => 0;
        const orientation = resolveBuildingRoadOrientation(
            building.x,
            building.y,
            def.width,
            def.height,
            probeRoadTier,
        );
        building.setData?.('entranceSide', orientation.entranceSide);
        building.setData?.('entrancePoint', orientation.entrancePoint);
        building.setData?.('roadFacingFlipX', orientation.flipX);
        sprite?.setFlipX?.(orientation.flipX);
    }

    /**
     * Re-evaluates street-facing entrances and isometric sprite orientation for
     * active urban buildings (used after save reload or emergent road seeding).
     */
    public refreshRoadFacingBuildings(): void {
        const children = this.context.entities.getBuildings?.()?.getChildren?.() ?? [];
        for (let i = 0; i < children.length; i++) {
            const b = children[i] as Phaser.GameObjects.Rectangle & { visual?: Phaser.GameObjects.Container };
            if (!b || !b.active) continue;
            const hp = b.getData?.('hp') as number | undefined;
            if (typeof hp === 'number' && hp <= 0) continue;
            const bDef = b.getData?.('def') as BuildingDef | undefined;
            if (!bDef) continue;
            const sprite = (b.visual?.getData?.('buildingSprite') as Phaser.GameObjects.Image | undefined) ?? null;
            this.applyRoadFacingOrientation(b, bDef, sprite);
        }
    }

    private shouldUseWallSpriteStacks(): boolean {
        const qualityLevel = (
            this.context.scene as unknown as { graphicsQuality?: { getStatus?: () => { level?: string } } }
        )?.graphicsQuality?.getStatus?.()?.level;
        return qualityLevel !== 'low';
    }

    private collectActiveWallEntries(
        centerX?: number,
        centerY?: number,
        radius?: number,
        ownerFilter?: number,
    ): {
        entries: Array<{
            building: Phaser.GameObjects.Rectangle & { visual?: Phaser.GameObjects.Container };
            node: WallPlacementNode;
        }>;
        nodes: WallPlacementNode[];
    } {
        const hasBounds = centerX !== undefined && centerY !== undefined && radius !== undefined;
        const buildingsHash = hasBounds
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            ? ((this.context.scene as any)?.buildingsSpatialHash as SpatialHashQueryLike<Phaser.GameObjects.GameObject> | undefined)
            : undefined;
        let usedScratch = false;
        let candidates: Phaser.GameObjects.GameObject[];
        if (hasBounds && buildingsHash && typeof buildingsHash.queryInto === 'function') {
            this.wallQueryScratch.length = 0;
            buildingsHash.queryInto(centerX, centerY, radius, this.wallQueryScratch);
            candidates = this.wallQueryScratch;
            usedScratch = true;
        } else if (hasBounds && buildingsHash && typeof buildingsHash.query === 'function') {
            candidates = buildingsHash.query(centerX, centerY, radius);
        } else {
            candidates = this.context.entities.getBuildings?.()?.getChildren?.() ?? [];
        }

        const entries: Array<{
            building: Phaser.GameObjects.Rectangle & { visual?: Phaser.GameObjects.Container };
            node: WallPlacementNode;
        }> = [];
        const nodes: WallPlacementNode[] = [];
        try {
            for (let i = 0; i < candidates.length; i++) {
                const b = candidates[i] as Phaser.GameObjects.Rectangle & { visual?: Phaser.GameObjects.Container };
                if (!b || !b.active) continue;
                if (typeof b.x !== 'number' || typeof b.y !== 'number') continue;
                if (hasBounds && (Math.abs(b.x - centerX) > radius || Math.abs(b.y - centerY) > radius)) continue;
                const hp = b.getData?.('hp') as number | undefined;
                if (typeof hp === 'number' && hp <= 0) continue;
                const bDef = b.getData?.('def') as BuildingDef | undefined;
                if (!bDef || bDef.type !== BuildingType.WALL) continue;
                const bOwner = b.getData?.('owner') as number | undefined;
                if (typeof bOwner !== 'number') continue;
                if (ownerFilter !== undefined && bOwner !== ownerFilter) continue;
                const node: WallPlacementNode = { x: b.x, y: b.y, width: bDef.width, height: bDef.height, owner: bOwner };
                entries.push({ building: b, node });
                nodes.push(node);
            }
        } finally {
            if (usedScratch) this.wallQueryScratch.length = 0;
        }
        return { entries, nodes };
    }

    private syncWallVisualTopology(
        b: Phaser.GameObjects.Rectangle & { visual?: Phaser.GameObjects.Container },
        node: WallPlacementNode,
        allWallNodes: readonly WallPlacementNode[],
    ): void {
        const mask = computeWallNeighborMask(node, allWallNodes);
        const topology = resolveWallTopology(mask);
        b.setData?.('wallMask', topology.mask);
        b.setData?.('wallShape', topology.shape);

        const wallStack = b.visual?.getData?.('wallStack') as SpriteStackInstance | undefined;
        if (!wallStack || wallStack.isDestroyed()) return;
        const accentColor = this.context.scene.getFactionColor?.(node.owner);
        wallStack.setSpec(getWallStackSpec(topology.shape), accentColor);
        wallStack.setHeading(topology.isoAngle);
    }

    /**
     * Recompute connected 3D wall topology for immediate cardinal same-owner
     * neighbors around (x, y) after a wall is spawned, breached, or demolished.
     */
    public refreshWallsNear(
        x: number,
        y: number,
        owner: number,
        exclude?: Phaser.GameObjects.GameObject,
    ): void {
        const wallDef = BUILDINGS[BuildingType.WALL];
        const searchRadius = Math.max(wallDef.width, wallDef.height) * 3;
        const { entries, nodes } = this.collectActiveWallEntries(x, y, searchRadius, owner);
        if (entries.length === 0) return;
        const pivot: WallPlacementNode = {
            x,
            y,
            width: wallDef.width,
            height: wallDef.height,
            owner,
        };
        for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            if (exclude && entry.building === exclude) continue;
            if (!isCardinalWallNeighbor(pivot, entry.node)) continue;
            this.syncWallVisualTopology(entry.building, entry.node, nodes);
        }
    }

    /**
     * Recompute connected 3D wall topology across all active walls (used after
     * save/reload so restored city fortifications reconnect seamlessly).
     */
    public refreshConnectedWalls(): void {
        const { entries, nodes } = this.collectActiveWallEntries();
        if (entries.length === 0) return;
        for (let i = 0; i < entries.length; i++) {
            this.syncWallVisualTopology(entries[i].building, entries[i].node, nodes);
        }
    }

    public spawnBuilding(type: BuildingType, x: number, y: number, owner: number = 0): Phaser.GameObjects.GameObject {
        const def = BUILDINGS[type];
        const b = this.context.scene.add.rectangle(x, y, def.width, def.height, 0x000000, 0);
        this.context.scene.physics.add.existing(b, true);
        b.setData('def', def);
        b.setData('owner', owner);
        const hpMult = this.context.systems.getResearchManager()?.getSnapshot(owner).buildingHpMult ?? 1;
        let adjustedMaxHp = Math.round(def.maxHp * hpMult);
        // Apply faction building HP bonus (multiplicative with research)
        const initialSnap = this.context.state.getSnapshot();
        const factionBonus = FACTION_BONUSES[owner === 0 ? initialSnap.faction : initialSnap.enemyFaction];
        if (factionBonus) {
            const isWall = type === BuildingType.WALL;
            const factionHpMult = isWall ? (factionBonus.wallHpMult ?? factionBonus.buildingHpMult ?? 1) : (factionBonus.buildingHpMult ?? 1);
            adjustedMaxHp = Math.round(adjustedMaxHp * factionHpMult);
        }
        b.setData('hp', adjustedMaxHp);
        b.setData('maxHp', adjustedMaxHp);
        b.setData('armor', BUILDING_ARMOR[type] || {});
        this.context.entities.getBuildings().add(b);

        // Farm terrain affinity: store yield multiplier on all farms (player + AI)
        if (type === BuildingType.FARM) {
            const biome = this.context.systems.getTerrainSystem().getBiomeLabel(x, y);
            b.setData('terrainYield', FARM_TERRAIN_YIELD[biome] ?? 1.0);
        }

        // Castle garrison: initialize empty garrison store
        if (type === BuildingType.CASTLE) {
            b.setData('garrison', {});
        }

        this.context.systems.getPathfinder().markGrid(x, y, def.width, def.height, true);



        const visual = this.context.scene.add.container(0, 0);
        visual.once?.(GAMEOBJECT_DESTROY_EVENT, () => {
            this.cleanupBuildingVisual(visual);
        });
        this.context.entities.getWorldVisuals().add(visual); // Add to ignored group
        if (this.context.scene.worldLayer) this.context.scene.worldLayer.add(visual); // Add to rendering layer
        if (this.context.scene.uiCamera) this.context.scene.uiCamera.ignore(visual);


        const gfx = this.context.scene.add.graphics();
        const baseColor = owner === 1 ? 0x3f3f46 : def.color; // Keep dark base for enemy buildings for contrast, or maybe subtle tint? Let's keep it but make banner colorful.
        // ACTUALLY plan says "Update the enemy banner creation to use this.context.scene.getFactionColor(owner)".
        // And "Update spawnUnit to use this.context.scene.getFactionColor(owner)".
        // Let's stick to the plan.

        let spriteUsed = false;

        const setupSprite = (key: string, scaleMultiplier: number = 2.2, originY: number = 0.75): Phaser.GameObjects.Image | null => {
            if (!this.context.scene.textures.exists(key)) return null;
            const sprite = this.context.scene.add.image(0, 0, key);
            sprite.setOrigin(0.5, originY);
            const targetWidth = def.width * scaleMultiplier;
            const scale = targetWidth / Math.max(1, sprite.width);
            sprite.setScale(scale);
            visual.add(sprite);
            visual.setData('buildingSprite', sprite);
            return sprite;
        };

        const spriteConfig = BUILDING_SPRITE_VISUALS[type];
        const initialSpriteKey = spriteConfig.key;

        let wallStackUsed = false;
        let buildingSprite: Phaser.GameObjects.Image | null = null;
        let spawnedWallNeighborContext: {
            pivot: WallPlacementNode;
            entries: Array<{
                building: Phaser.GameObjects.Rectangle & { visual?: Phaser.GameObjects.Container };
                node: WallPlacementNode;
            }>;
            nodes: WallPlacementNode[];
        } | null = null;
        if (type === BuildingType.WALL) {
            const searchRadius = Math.max(def.width, def.height) * 3;
            const collected = this.collectActiveWallEntries(x, y, searchRadius, owner);
            const selfNode: WallPlacementNode = { x, y, width: def.width, height: def.height, owner };
            if (!collected.entries.some((e) => e.building === b)) {
                collected.nodes.push(selfNode);
            }
            spawnedWallNeighborContext = {
                pivot: selfNode,
                entries: collected.entries,
                nodes: collected.nodes,
            };
            const topology = resolveWallTopology(computeWallNeighborMask(selfNode, collected.nodes));
            b.setData('wallMask', topology.mask);
            b.setData('wallShape', topology.shape);

            if (this.shouldUseWallSpriteStacks()) {
                const accentColor = this.context.scene.getFactionColor?.(owner);
                const wallStack = createSpriteStack(this.context.scene, getWallStackSpec(topology.shape), {
                    parentContainer: visual,
                    factionAccentColor: accentColor,
                    initialIsoAngle: topology.isoAngle,
                });
                if (wallStack) {
                    visual.setData('wallStack', wallStack);
                    spriteUsed = true;
                    wallStackUsed = true;
                }
            }
        }

        if (!wallStackUsed) {
            buildingSprite = setupSprite(initialSpriteKey, spriteConfig.scaleMultiplier, spriteConfig.originY);
            if (buildingSprite) {
                spriteUsed = true;
            }
        }
        this.applyRoadFacingOrientation(b, def, buildingSprite);

        if (!spriteUsed) {
            if (type === BuildingType.BONFIRE) {
                this.drawBonfire(gfx);
                const bonfireTween = this.context.scene.tweens?.add?.({ targets: gfx, scaleX: 1.05, scaleY: 1.05, alpha: 0.9, yoyo: true, repeat: -1, duration: 150 });
                if (bonfireTween) visual.setData?.('bonfireTween', bonfireTween);
            } else if (type === BuildingType.SMALL_PARK) {
                this.drawPark(gfx);
            } else {
                this.drawIsoBuilding(gfx, def, baseColor);
            }
        }

        if (owner === 1) {
            const banner = this.context.scene.add.rectangle(0, -40, 16, 8, this.context.scene.getFactionColor(owner));
            visual.add(banner);
        }

        if (!spriteUsed) {
            const text = this.context.scene.add.text(0, -def.height * 0.5 - 10, def.name[0], { fontSize: '14px', color: '#ffffff' }).setOrigin(0.5);
            visual.add([gfx, text]);
        } else {
            visual.add(gfx);
        }

        // Keep the painted flame grounded while a restrained stream of embers
        // sells the fire at game zoom. As a child of the visual container the
        // emitter is automatically destroyed with the building.
        if (type === BuildingType.BONFIRE && spriteUsed && this.context.scene.textures.exists('flare')) {
            this.addBonfireGlow(visual);
            const embers = this.context.scene.add.particles(0, -18, 'flare', {
                speedX: { min: -10, max: 10 },
                speedY: { min: -58, max: -26 },
                scale: { start: 0.15, end: 0.03 },
                alpha: { start: 0.85, end: 0 },
                tint: [0xfff3a3, 0xffb000, 0xff5a00],
                lifespan: { min: 600, max: 1050 },
                frequency: 190,
                quantity: 1,
                gravityY: -4,
                blendMode: 'ADD',
            });
            embers.setData('bonfireEmbers', true);
            visual.add(embers);
        }

        const hpBar = this.createHealthBar(visual, def.width, -def.height * 0.8 - 35);
        visual.setData('hpBar', hpBar);

        // Cycle 5 — directional ground shadow: a soft dark ellipse offset
        // down-sun (matches terrain LIGHT_DIR), static sprite, zero per-frame cost.
        // Sprite-stacked walls render their own integrated contact shadow.
        if (!wallStackUsed) {
            const shadow = this.context.scene.add.ellipse(def.width * 0.18, def.height * 0.08, def.width * 0.95, def.height * 0.30, 0x000000, 0.28);
            shadow.setName('groundShadow');
            visual.addAt(shadow, 0);
        }

        // Cycle 5 — construction progress bar (hidden until under construction).
        // Anchored 10px above the HP bar so it never overlaps the sprite.
        const prog = this.context.scene.add.container(0, -def.height * 0.8 - 47);
        const progBg = this.context.scene.add.rectangle(0, 0, def.width, 5, 0x000000, 0.6);
        const progFill = this.context.scene.add.rectangle(-def.width / 2, 0, def.width, 5, 0xfbbf24).setOrigin(0, 0.5).setName('progFill');
        prog.add([progBg, progFill]);
        prog.setVisible(false);
        prog.setName('constructionProgress');
        visual.add(prog);
        visual.setData('constructionProgress', prog);

        const iso = toIsoElev(x, y, this.context.systems.getTerrainSystem().getHeightAt(x, y));
        visual.setPosition(iso.x, iso.y).setDepth(iso.y);

        // --- VACANT / NO RES ICONS (UI Camera Only) ---
        // These are added to uiGroup so they are NOT bloomed
        if (def.workerNeeds || def.effectRadius) {
            const vy = -def.height * 0.5 - 30;

            // Vacant Icon (Yellow Warning)
            const vacantIcon = this.context.scene.add.text(iso.x, iso.y + vy, "⚠️", { fontSize: '24px' });
            vacantIcon.setOrigin(0.5);
            vacantIcon.setVisible(false);
            this.context.entities.getUiGroup().add(vacantIcon);
            visual.setData('vacantIcon', vacantIcon);

            // No Resources Icon (Red Ban)
            const noResIcon = this.context.scene.add.text(iso.x, iso.y + vy, "🚫", { fontSize: '24px' });
            noResIcon.setOrigin(0.5);
            noResIcon.setVisible(false);
            this.context.entities.getUiGroup().add(noResIcon);
            visual.setData('noResIcon', noResIcon);
        }

        // Efficiency ring: shows gathering radius when building is selected
        if (def.effectRadius) {
            const ringGfx = this.context.scene.add.graphics();
            const r = def.effectRadius;
            // Dashed ellipse: draw arc segments (iso y compressed 0.5x)
            const segments = 64;
            const dashAngle = (Math.PI * 2) / segments;
            for (let i = 0; i < segments; i += 2) {
                const a1 = i * dashAngle;
                const a2 = (i + 1) * dashAngle;
                const x1 = Math.cos(a1) * r;
                const y1 = Math.sin(a1) * r * 0.5;
                const x2 = Math.cos(a2) * r;
                const y2 = Math.sin(a2) * r * 0.5;
                ringGfx.lineStyle(1.5, 0xffd700, 0.45);
                ringGfx.beginPath();
                ringGfx.moveTo(x1, y1);
                ringGfx.lineTo(x2, y2);
                ringGfx.strokePath();
            }
            ringGfx.setVisible(false);
            visual.add(ringGfx);
            visual.setData('ring', ringGfx);
        }

        if (!this.context.scene.worldLayer) this.context.scene.add.existing(visual);
        (b as any).visual = visual; // eslint-disable-line @typescript-eslint/no-explicit-any
        if (spawnedWallNeighborContext) {
            const { pivot, entries, nodes } = spawnedWallNeighborContext;
            for (let i = 0; i < entries.length; i++) {
                const entry = entries[i];
                if (entry.building === b) continue;
                if (!isCardinalWallNeighbor(pivot, entry.node)) continue;
                this.syncWallVisualTopology(entry.building, entry.node, nodes);
            }
        }

        // Position set earlier


        visual.setInteractive(new Phaser.Geom.Rectangle(-def.width / 2, -def.height, def.width, def.height), Phaser.Geom.Rectangle.Contains);
        visual.setData('building', b);

        // Building selection method with pulsing glow effect
        (b as any).setSelected = (selected: boolean) => { // eslint-disable-line @typescript-eslint/no-explicit-any
            (b as any).isSelected = selected; // eslint-disable-line @typescript-eslint/no-explicit-any
            const hpBar = visual.getData('hpBar') as Phaser.GameObjects.Container;
            if (hpBar) hpBar.setVisible(selected || b.getData('hp') < b.getData('maxHp'));

            if (selected) {
                this.startGlowEffect(visual);
            } else {
                this.stopGlowEffect(visual);
            }
        };

        if (owner === 0 && (def.populationBonus || def.happinessBonus)) {
            const snap = this.context.state.getSnapshot();
            if (def.populationBonus) this.context.state.setMaxPopulation(snap.maxPopulation + def.populationBonus);
            if (def.happinessBonus) this.context.state.setHappiness(snap.happiness + def.happinessBonus);
        }

        (b as any).takeDamage = (amount: number, attackShare = 1) => this.handleDamage(b, amount, false, attackShare); // eslint-disable-line @typescript-eslint/no-explicit-any

        // Waypoint Logic for Barracks
        if (type === BuildingType.BARRACKS) {
            const waypointGfx = this.context.scene.add.graphics().setDepth(iso.y - 1);
            visual.add(waypointGfx);
            // `silent` redraws the marker for a restored rally point without the "Waypoint Set" toast.
            (b as any).setWaypoint = (cx: number, cy: number, silent = false) => { // eslint-disable-line @typescript-eslint/no-explicit-any
                const terrain = this.context.systems.getTerrainSystem?.();
                const destH = terrain?.getHeightInterpolated?.(cx, cy) ?? terrain?.getHeightAt?.(cx, cy) ?? 0;
                const startH = terrain?.getHeightAt?.(b.x, b.y) ?? 0;
                const isoDest = toIsoElev(cx, cy, destH);
                const isoStart = toIsoElev(b.x, b.y, startH);
                b.setData('waypoint', { x: cx, y: cy });

                // Points relative to visual container (positioned at isoStart)
                const relDest = { x: isoDest.x - isoStart.x, y: isoDest.y - isoStart.y };
                drawRallyMarker(waypointGfx, relDest.x, relDest.y);

                if (!silent) {
                    this.context.systems.getFeedbackSystem().showFloatingText(cx, cy, "Rally point set", "#ffffff");
                }
            };

            // Hide waypoint if not selected? Or always show? 
            // In many RTS it shows only when selected.
            waypointGfx.setVisible(false);
            const originalSetSelected = (b as any).setSelected; // eslint-disable-line @typescript-eslint/no-explicit-any
            (b as any).setSelected = (sel: boolean) => { // eslint-disable-line @typescript-eslint/no-explicit-any
                originalSetSelected(sel);
                waypointGfx.setVisible(sel);
            };
        }

        return b;
    }

    /** Add a local, additive firelight halo without raising global bloom. */
    private addBonfireGlow(visual: Phaser.GameObjects.Container): void {
        const glowKey = 'bonfire-glow';
        if (!this.context.scene.textures.exists(glowKey)) {
            const size = 128;
            const canvas = this.context.scene.textures.createCanvas(glowKey, size, size);
            if (!canvas) return;

            const gradient = canvas.context.createRadialGradient(size / 2, size / 2, 4, size / 2, size / 2, size / 2);
            gradient.addColorStop(0, 'rgba(255, 248, 190, 0.95)');
            gradient.addColorStop(0.18, 'rgba(255, 187, 45, 0.7)');
            gradient.addColorStop(0.52, 'rgba(255, 89, 10, 0.24)');
            gradient.addColorStop(1, 'rgba(255, 70, 0, 0)');
            canvas.context.fillStyle = gradient;
            canvas.context.fillRect(0, 0, size, size);
            canvas.refresh();
        }

        const glow = this.context.scene.add.image(0, -24, glowKey)
            .setBlendMode(Phaser.BlendModes.ADD)
            .setAlpha(0.42)
            .setScale(0.78);
        visual.addAt(glow, 0);

        const flicker = this.context.scene.tweens.add({
            targets: glow,
            alpha: { from: 0.32, to: 0.62 },
            scaleX: { from: 0.70, to: 0.90 },
            scaleY: { from: 0.70, to: 0.90 },
            duration: 460,
            yoyo: true,
            repeat: -1,
            ease: 'Sine.easeInOut',
        });
        glow.once(Phaser.GameObjects.Events.DESTROY, () => flicker.stop());
    }

    public spawnUnit(type: UnitType, x: number, y: number, owner: number = 0): Phaser.GameObjects.Arc | undefined {
        // Villagers are now handled by VillagerSystem, not EntityFactory
        if (type === UnitType.VILLAGER) {
            console.warn('Villagers should be spawned through VillagerSystem, not EntityFactory.spawnUnit');
            return;
        }

        if (type === UnitType.ANIMAL) {
            // Delegate to AnimalSystem which handles species, behavior, visuals
            return this.context.systems.getAnimalSystem().spawnAnimal(x, y) as unknown as Phaser.GameObjects.Arc;
        }

        const pathfinder = this.context.systems.getPathfinder?.();
        if (pathfinder?.isBlocked) {
            const mapW = this.context.scene.mapWidth ?? Number.POSITIVE_INFINITY;
            const mapH = this.context.scene.mapHeight ?? Number.POSITIVE_INFINITY;
            const resolved = resolveWalkableSpawnPoint(
                x,
                y,
                (cx, cy) => cx < 16 || cy < 16 || cx > mapW - 16 || cy > mapH - 16 || pathfinder.isBlocked(cx, cy),
            );
            x = resolved.x;
            y = resolved.y;
        }

        const stats = UNIT_STATS[type];
        const radius = 8;
        const unit = this.context.scene.add.circle(x, y, radius, 0x000000, 0);
        this.context.scene.physics.add.existing(unit);
        const body = unit.body as Phaser.Physics.Arcade.Body;
        body.setCircle(radius);
        // Combat units only reach here; drag differs for civilians (excluded above).
        // 250 balances liquid combat steering (forces ~50-300px/s²) with attack-range stability.
        // 800 killed liquid forces entirely; 80 caused overshoot past attack range.
        body.setDrag(250);
        const damageProfile = UNIT_DAMAGE[type] || {};
        let attackTotal = 0;
        for (let i = 0; i < DAMAGE_TYPES.length; i++) {
            attackTotal += damageProfile[DAMAGE_TYPES[i]] || 0;
        }
        unit.setData({
            owner,
            unitType: type,
            hp: stats.maxHp,
            maxHp: stats.maxHp,
            attack: attackTotal || stats.attack,
            damage: damageProfile,
            armor: UNIT_ARMOR[type] || {},
            range: stats.range,
            attackSpeed: stats.attackSpeed,
            stance: UnitStance.HOLD, // Default stance (USER REQUESTED CHANGE)
            anchor: { x: x, y: y }         // Default anchor
        });

        // E13: Combat-stat layers. This factory writes only the BASE stats to
        // unit data here. Applied layers, in order, are:
        //   1. Base stats (UNIT_STATS/UNIT_DAMAGE/UNIT_ARMOR) — set below.
        //   2. Research multiplier  — damageMult/armorAdd applied in UnitSystem
        //      (attack) and EntityFactory.handleDamage (flat armor), NOT here.
        //   3. Faction bonus        — meleeAttackMult stored as data (below);
        //      rangedArmorMult applied on incoming volleys in UnitSystem.
        //   4. Formation modifier   — attack in UnitSystem, defense in handleDamage.
        // No layer is applied twice; formation/faction are each resolved once.

        // Set combat bonuses for specific unit types
        if (type === UnitType.AXEMAN) {
            unit.setData('bonusVsBuilding', 2.0); // 2x damage vs buildings
        }
        if (type === UnitType.HOPLITE) {
            unit.setData('defensiveBonus', 0.15); // 15% damage reduction
        }

        // Store faction melee attack multiplier for combat resolution
        const unitSnap = this.context.state.getSnapshot();
        const unitFaction = owner === 0 ? unitSnap.faction : unitSnap.enemyFaction;
        const unitFactionBonus = FACTION_BONUSES[unitFaction];
        if (unitFactionBonus?.meleeAttackMult) {
            unit.setData('factionMeleeMult', unitFactionBonus.meleeAttackMult);
        }

        (unit as any).lastAttackTime = 0; // eslint-disable-line @typescript-eslint/no-explicit-any
        this.context.entities.getUnits().add(unit);
        // Units are spawned via group.add() which does NOT emit the 'create' event,
        // so the MainScene spatial-hash insert hook never fires. Insert directly so
        // idle/stationary units are targetable by combat scanning.
        this.context.entities.getUnitSpatialHash().insert(unit);

        // Increment population for player-owned units
        if (owner === 0) {
            this.context.state.setPopulation(unitSnap.population + 1);
        }

        const visual = this.context.scene.add.container(0, 0);
        visual.once?.(GAMEOBJECT_DESTROY_EVENT, () => {
            this.cleanupUnitVisual(visual);
        });
        this.context.entities.getWorldVisuals().add(visual); // Add to ignored group
        if (this.context.scene.worldLayer) this.context.scene.worldLayer.add(visual); // Add to rendering layer
        if (this.context.scene.uiCamera) this.context.scene.uiCamera.ignore(visual);



        if (stats.squadSize === 1) {
            const vehicleSpec = getVehicleStackSpecForUnit(type);
            if (vehicleSpec) {
                const factionColor = typeof this.context.scene.getFactionColor === 'function'
                    ? this.context.scene.getFactionColor(owner)
                    : undefined;
                const vehicleStack = createSpriteStack(this.context.scene, vehicleSpec, {
                    parentContainer: visual,
                    factionAccentColor: factionColor,
                });
                if (vehicleStack) {
                    visual.setData('vehicleStack', vehicleStack);
                }
            }
            const hpOffsetY = type === UnitType.RAM ? -28 : -20;
            visual.setData('hpBar', this.createHealthBar(visual, 24, hpOffsetY));
        }
        const terrain = this.context.systems.getTerrainSystem?.();
        const spawnElev = terrain?.getHeightInterpolated?.(x, y) ?? 0;
        const spawnIso = toIsoElev(x, y, Number.isFinite(spawnElev) ? spawnElev : 0);
        visual.setPosition(spawnIso.x, spawnIso.y);
        visual.setDepth(spawnIso.y);

        if (!this.context.scene.worldLayer) this.context.scene.add.existing(visual);
        (unit as any).visual = visual; // eslint-disable-line @typescript-eslint/no-explicit-any
        (unit as any).unitType = type; // eslint-disable-line @typescript-eslint/no-explicit-any

        // CRITICAL FIX: Make unit visual click-able for selection/targeting
        visual.setInteractive(new Phaser.Geom.Circle(0, -10, 15), Phaser.Geom.Circle.Contains);
        visual.setData('unit', unit);

        (unit as any).state = UnitState.IDLE; // eslint-disable-line @typescript-eslint/no-explicit-any
        (unit as any).setSelected = (selected: boolean) => { // eslint-disable-line @typescript-eslint/no-explicit-any
            (unit as any).isSelected = selected; // eslint-disable-line @typescript-eslint/no-explicit-any
            const hpBar = visual.getData('hpBar');
            if (hpBar) hpBar.setVisible(selected || unit.getData('hp') < unit.getData('maxHp'));

            const existingRing = visual.getData('selectionRing') as Phaser.GameObjects.Ellipse | undefined;
            if (selected) {
                if (!existingRing) {
                    const ringColor = owner === 0 ? 0x4ade80 : 0xef4444;
                    const ring = this.context.scene.add.ellipse(0, 10, 28, 14, ringColor, 0.5);
                    visual.addAt(ring, 0); // Render below unit sprite
                    visual.setData('selectionRing', ring);
                }
            } else {
                if (existingRing) {
                    existingRing.destroy();
                    visual.setData('selectionRing', undefined);
                }
            }
        };

        if (stats.squadSize > 1) this.context.systems.getSquadSystem().createSquad(unit, type, owner);
        (unit as any).takeDamage = (amount: number, attackShare = 1) => this.handleDamage(unit, amount, true, attackShare); // eslint-disable-line @typescript-eslint/no-explicit-any
        return unit;
    }

    private createHealthBar(visual: Phaser.GameObjects.Container, width: number, y: number): Phaser.GameObjects.Container {
        const bar = this.context.scene.add.container(0, y);
        const fg = this.context.scene.add.rectangle(-width / 2, 0, width, 2, 0x22c55e).setOrigin(0, 0.5).setName('barFill');
        bar.add([this.context.scene.add.rectangle(0, 0, width, 4, 0x000000), fg]);
        bar.setVisible(false);
        visual.add(bar);
        return bar;
    }

    /** Every hostile hit on a player asset funnels through here, so this is the one alert source. */
    private reportPlayerUnderAttack(entity: Phaser.GameObjects.GameObject, isUnit: boolean): void {
        const feedback = this.context.systems.getFeedbackSystem?.();
        if (!feedback?.reportPlayerUnderAttack) return;
        const { x, y } = entity as unknown as { x: number; y: number };
        if (!isUnit) {
            const def = entity.getData('def') as { name?: string } | undefined;
            feedback.reportPlayerUnderAttack('building', x, y, def?.name ?? 'Building');
            return;
        }
        const unitType = entity.getData('unitType') as string;
        const kind = unitType === UnitType.VILLAGER ? 'villager' : 'army';
        feedback.reportPlayerUnderAttack(kind, x, y, UNIT_NAMES[unitType] ?? 'Unit');
    }

    public syncBuildingDamageVisual(building: Phaser.GameObjects.GameObject): void {
        const visual = (building as any).visual as Phaser.GameObjects.Container | undefined; // eslint-disable-line @typescript-eslint/no-explicit-any
        if (!visual) return;
        const hp = Number(building.getData('hp') ?? 0);
        const maxHp = Number(building.getData('maxHp') ?? 0);
        if (!Number.isFinite(hp) || !Number.isFinite(maxHp) || hp <= 0 || maxHp <= 0) return;

        const ratio = hp / maxHp;
        const state = ratio <= 0.25 ? 'heavy' : ratio <= 0.5 ? 'light' : 'none';
        const prev = building.getData('_damageState') as string | undefined;
        if (state === prev) return;

        building.setData('_damageState', state);
        const existing = visual.getData?.('damageSmoke') as Phaser.GameObjects.Particles.ParticleEmitter | undefined;
        if (existing) {
            existing.stop();
            existing.destroy();
            visual.setData('damageSmoke', undefined);
        }
        if (state !== 'none' && this.context.scene.textures?.exists?.('smoke')) {
            const smoke = this.context.scene.add.particles(0, -30, 'smoke', {
                speedY: { min: -30, max: -12 },
                speedX: { min: -6, max: 6 },
                scale: { start: 0.5, end: 1.2 },
                lifespan: { min: 1400, max: 2200 },
                frequency: state === 'heavy' ? 90 : 320,
                alpha: { start: 0.55, end: 0 },
                tint: state === 'heavy' ? 0x444444 : 0x777777,
                blendMode: 'NORMAL',
            });
            visual.add(smoke);
            visual.setData('damageSmoke', smoke);
        }
        const imageCtor = Phaser.GameObjects?.Image;
        const sprite = Array.isArray(visual.list)
            ? (visual.list.find((c) => (imageCtor ? c instanceof imageCtor : typeof (c as any)?.setTint === 'function')) as Phaser.GameObjects.Image | undefined) // eslint-disable-line @typescript-eslint/no-explicit-any
            : undefined;
        if (sprite && typeof sprite.setTint === 'function') {
            sprite.setTint(state === 'heavy' ? 0x9a7a5a : state === 'light' ? 0xc0a080 : 0xffffff);
        }
        const wallStack = visual.getData?.('wallStack') as SpriteStackInstance | undefined;
        if (wallStack && !wallStack.isDestroyed()) {
            wallStack.setTintOverride(state === 'heavy' ? 0x9a7a5a : state === 'light' ? 0xc0a080 : null);
        }
    }

    private handleDamage(entity: Phaser.GameObjects.GameObject, amount: number, isUnit: boolean, attackShare = 1) {
        if (entity.active === false || entity.getData('_dead')) return;
        let hp = entity.getData('hp');
        const maxHp = entity.getData('maxHp');

        // E13: Defensive layers (applied exactly once, in documented order):
        //   1. Per-type armor        — computed in UnitSystem.computeDamage before this call.
        //   2. Formation defense     — multiplicative reduction, floored at MIN_DAMAGE·share.
        //   3. Urban district cover  — multiplicative reduction for friendly units inside intact districts.
        //   4. Research armor        — flat additive reduction, floored at MIN_DAMAGE·share.

        // Formation defense is applied exactly once, here in the damage-reduction
        // stage. UnitSystem deliberately does NOT fold FORMATION_BONUSES[formation]
        // .defense into attacker profile scaling, which would double-count it.
        const entityOwner = entity.getData('owner') as number;
        if (isUnit) {
            const formation = entity.getData('formation') as FormationType || FormationType.BOX;
            const defBonus = FORMATION_BONUSES[formation]?.defense || 0;
            // Reduce damage by the formation defense fraction, floored at the
            // shared minimum damage so armor can never zero an attack out.
            amount = Math.max(MIN_DAMAGE * attackShare, amount * (1 - defBonus));

            // EPIC #116 Core Rule 6: intact urban districts reinforce friendly defenders
            // against all incoming damage (melee, ranged volleys, and enemy towers).
            if (entityOwner === 0) {
                const pos = entity as unknown as { x?: number; y?: number };
                if (typeof pos.x === 'number' && typeof pos.y === 'number') {
                    const districtDefense =
                        this.context.systems.getEmergentDistrictSystem?.()?.getCombatModifiersAt?.(pos.x, pos.y, entityOwner)?.defenseBonus ?? 0;
                    if (districtDefense > 0) {
                        amount = Math.max(MIN_DAMAGE * attackShare, amount * (1 - districtDefense));
                    }
                }
            }

            // REACTIVE DEFENSE: If holding ground and attacked, switch to Defensive to fight back
            // unless it's an Animal (which flees/wanders) or Villager (which flees)
            if (entity.getData('stance') === UnitStance.HOLD) {
                entity.setData('stance', UnitStance.DEFENSIVE);
                // Also update the visual stance if needed, but data is source of truth
                // We might want to notify user? No, just behavior change.
            }
        }

        // Apply research armor bonus (flat reduction per research snapshot)
        const armorAdd = this.context.systems.getResearchManager()?.getSnapshot(entityOwner).armorAdd ?? 0;
        if (armorAdd > 0) {
            // Flat research armor reduction, floored at the shared minimum
            // damage (never per-arrow multiplied).
            amount = Math.max(MIN_DAMAGE * attackShare, amount - armorAdd * attackShare);
        }

        hp -= amount;
        entity.setData('hp', hp);
        const visual = (entity as any).visual as Phaser.GameObjects.Container; // eslint-disable-line @typescript-eslint/no-explicit-any
        if (visual) syncHealthBar(entity as unknown as Parameters<typeof syncHealthBar>[0]);
        // Show floating damage number for buildings (units handled by UnitSystem)
        if (!isUnit) {
            this.context.systems.getFeedbackSystem().showDamageNumber((entity as any).x, (entity as any).y, Math.round(amount)); // eslint-disable-line @typescript-eslint/no-explicit-any
            this.context.systems.getFeedbackSystem().showHitSpark((entity as any).x, (entity as any).y); // eslint-disable-line @typescript-eslint/no-explicit-any
        }
        if (entityOwner === 0 && amount > 0) {
            this.reportPlayerUnderAttack(entity, isUnit);
        }
        // Building health warning at ≤50% HP (fires once per building)
        if (!isUnit && hp > 0 && hp / maxHp <= BUILDING_DAMAGE_WARNING_RATIO && !entity.getData('_healthWarned')) {
            entity.setData('_healthWarned', true);
            const def = entity.getData('def');
            this.context.systems.getFeedbackSystem()?.notifyBuildingDamaged(def?.name ?? 'Building', hp / maxHp, (entity as any).x, (entity as any).y); // eslint-disable-line @typescript-eslint/no-explicit-any
        }
        // Cycle 5 — damage states: smoke plume + darkened tint at ≤50% HP,
        // heavy smoke at ≤25%. One emitter per state, reused, cleaned on death.
        if (!isUnit && hp > 0) {
            this.syncBuildingDamageVisual(entity);
        }
        if (hp <= 0) {
            entity.setData('_dead', true);
            // Cycle 5 critic: kill walk/attack bob tweens so death mid-walk
            // cannot leak a frozen-offset sprite tween.
            if (visual && this.context.scene.tweens && Array.isArray(visual.list)) {
                const imageCtor = Phaser.GameObjects?.Image;
                for (let i = 0; i < visual.list.length; i++) {
                    const child = visual.list[i] as Phaser.GameObjects.GameObject;
                    if (imageCtor && child instanceof imageCtor) {
                        this.context.scene.tweens.killTweensOf(child);
                    }
                }
            }
            if (isUnit) {
                const unitType = entity.getData('unitType') as string;
                const unitName = UNIT_NAMES[unitType] ?? 'Unit';
                const e = entity as Phaser.GameObjects.Image;
                this.context.systems.getFeedbackSystem().notifyUnitKilled(unitName, entity.getData('owner') === 0, e.x, e.y);
                this.context.systems.getProceduralSound().playDeath(e.x, e.y, unitType);
                this.context.systems.getFeedbackSystem()?.showDeathEffect(e.x, e.y);
                this.context.systems.getSquadSystem().destroySquad(entity);
                this.context.entities.getUnitSpatialHash?.()?.remove?.(entity);
                this.cleanupUnitVisual(visual);
                if (entity.getData('owner') === 0) this.context.state.setPopulation(Math.max(0, this.context.state.getSnapshot().population - 1));
                // AI taunts when losing military units
                if (entity.getData('owner') === 1 && unitType !== UnitType.VILLAGER && unitType !== UnitType.ANIMAL) {
                    this.context.systems.getEnemyAI()?.sendTauntOnArmyLost();
                }
            }
            else {
                const def = entity.getData('def');
                if (entity.getData('owner') === 0) {
                    this.context.systems.getFeedbackSystem().notifyBuildingDestroyed(def.name, (entity as any).x, (entity as any).y); // eslint-disable-line @typescript-eslint/no-explicit-any
                    // Wall breach: specific notification so player knows their defenses fell
                    if (def.type === BuildingType.WALL) {
                        this.context.systems.getFeedbackSystem().showFloatingText(
                            (entity as any).x, (entity as any).y - 20, // eslint-disable-line @typescript-eslint/no-explicit-any
                            'Wall Breached!', '#ef4444'
                        );
                    }
                    // AI taunts after destroying a player building
                    this.context.systems.getEnemyAI()?.sendTauntOnBuildingDestroyed();
                }
                this.context.systems.getProceduralSound().playDemolition((entity as any).x, (entity as any).y); // eslint-disable-line @typescript-eslint/no-explicit-any
                this.context.systems.getPathfinder().markGrid((entity as any).x, (entity as any).y, def.width, def.height, false); // eslint-disable-line @typescript-eslint/no-explicit-any
                const hadBuildingBenefits = entity.getData('constructionComplete') !== false;
                if (entity.getData('owner') === 0 && hadBuildingBenefits && (def.populationBonus || def.happinessBonus)) {
                    const snap = this.context.state.getSnapshot();
                    if (def.populationBonus) this.context.state.setMaxPopulation(snap.maxPopulation - def.populationBonus);
                    if (def.happinessBonus) {
                        this.context.state.setHappiness(Math.max(0, snap.happiness - def.happinessBonus));
                    }
                }

                // Trigger explosion effect
                const iso = toIso((entity as any).x, (entity as any).y); // eslint-disable-line @typescript-eslint/no-explicit-any
                this.context.systems.getBuildingManager().emitExplosionParticles(iso.x, iso.y, def.width);

                // Deselect before destroying so HUD inspector & selection beam
                // never point at a dead building (mirrors demolition).
                const inputManager = this.context.systems.getInputManager?.();
                if (inputManager?.selectedBuilding === entity) {
                    inputManager.deselectBuilding();
                }

                // Release any assigned worker and refund escrowed training jobs
                // so combat destruction does not strand workers or eat resources.
                const buildingManager = this.context.systems.getBuildingManager();
                buildingManager.releaseAssignedWorker(entity);
                buildingManager.refundQueuedTraining?.(entity);
                buildingManager.releaseGarrisonedUnits?.(entity);
                buildingManager.markTerritoryDirty?.();
            }
            const destroyedWallPos = !isUnit && entity.getData('def')?.type === BuildingType.WALL
                ? { x: (entity as any).x as number, y: (entity as any).y as number, owner: entity.getData('owner') as number } // eslint-disable-line @typescript-eslint/no-explicit-any
                : null;
            if (!isUnit) this.cleanupBuildingVisual(visual);
            if (visual) visual.destroy();
            entity.destroy();
            if (destroyedWallPos) {
                this.refreshWallsNear(destroyedWallPos.x, destroyedWallPos.y, destroyedWallPos.owner);
            }
            if (!isUnit) {
                this.context.systems.getEconomySystem?.()?.updateStats?.();
            }
        }
    }

    public spawnTree(x: number, y: number) {
        // Optimization: Use single Image instead of Container + 2 Images
        // Don't spawn trees in water
        if (this.context.systems.getTerrainSystem().getHeightAt(x, y) < TERRAIN_CONFIG.WATER_LEVEL) return;
        // VIRTUALIZATON: Do NOT create visual here. Store data for pool.
        const treeBase = this.context.scene.add.circle(x, y, 6, 0x000000, 0);
        treeBase.setVisible(false); // Invisible, logic only
        this.context.scene.physics.add.existing(treeBase, true);
        this.context.entities.getTrees().add(treeBase);
        this.context.entities.getTreeSpatialHash().insert(treeBase);

        // Store visual properties for later hydration
        treeBase.setData('visualScale', Phaser.Math.FloatBetween(0.8, 1.1) * 0.075);
        treeBase.setData('visualTexture', 'tree');
        treeBase.setData('visualOriginY', 0.95);
        treeBase.setData('isChopped', false);
    }

    public spawnGoldMine(x: number, y: number) {
        if (this.context.systems.getTerrainSystem().getHeightAt(x, y) < TERRAIN_CONFIG.WATER_LEVEL) return;
        const mine = this.context.scene.add.circle(x, y, 8, 0x000000, 0);
        mine.setVisible(false);
        this.context.scene.physics.add.existing(mine, true);
        // Reuse trees group + spatial hash — flagged as gold mine
        this.context.entities.getTrees().add(mine);
        this.context.entities.getTreeSpatialHash().insert(mine);

        mine.setData('visualScale', 0.1);
        mine.setData('visualTexture', 'flare');
        mine.setData('visualOriginY', 0.95);
        mine.setData('visualTint', 0xFFD700);
        mine.setData('isChopped', false);
        mine.setData('isGoldMine', true);
        mine.setData('goldRemaining', 200);
        mine.setData('isDepleted', false);
    }

    public updateTreeVisual(tree: Phaser.GameObjects.Image & { visual?: Phaser.GameObjects.Image }, isChopped: boolean) {
        tree.setData('isChopped', isChopped);

        // Update data
        if (isChopped) {
            tree.setData('visualTexture', 'stump');
            tree.setData('visualScale', 0.075);
            tree.setData('visualOriginY', 0.5);
        } else {
            tree.setData('visualTexture', 'tree');
            // Keep original random scale? simplified for now
            tree.setData('visualOriginY', 0.95);
        }

        // If currently visible (has visual), update it immediately
        const visual = tree.visual as Phaser.GameObjects.Image;
        if (visual) {
            visual.setTexture(tree.getData('visualTexture'));
            visual.setScale(tree.getData('visualScale'));
            visual.setOrigin(0.5, tree.getData('visualOriginY'));
        }
    }

    public drawIsoBuilding(gfx: Phaser.GameObjects.Graphics, def: BuildingDef, color: number, alpha = 1) {
        const hw = def.width * 0.5;
        const hh = def.height * 0.5;
        const height = Math.min(def.width, def.height) * 0.45;
        // Inline toIso(x, y) = { x: x - y, y: (x + y) * 0.5 } for the 4 footprint corners (zero allocs)
        const c0x = -hw + hh;
        const c0y = (-hw - hh) * 0.5;
        const c1x = hw + hh;
        const c1y = (hw - hh) * 0.5;
        const c2x = hw - hh;
        const c2y = (hw + hh) * 0.5;
        const c3x = -hw - hh;
        const c3y = (-hw + hh) * 0.5;
        gfx.fillStyle(color, alpha).beginPath();
        gfx.moveTo(c0x, c0y - height).lineTo(c1x, c1y - height)
            .lineTo(c2x, c2y - height).lineTo(c3x, c3y - height).closePath().fillPath();
        gfx.fillStyle(Phaser.Display.Color.IntegerToColor(color).darken(20).color, alpha).beginPath()
            .moveTo(c2x, c2y - height).lineTo(c1x, c1y - height)
            .lineTo(c1x, c1y).lineTo(c2x, c2y).closePath().fillPath();
    }

    private drawBonfire(gfx: Phaser.GameObjects.Graphics) {
        gfx.fillStyle(0x78716c).fillEllipse(0, 0, 24, 12);
        gfx.fillStyle(0xf97316, 0.8).beginPath().moveTo(-6, -6).lineTo(0, -20).lineTo(6, -6).closePath().fillPath();
    }

    private drawPark(gfx: Phaser.GameObjects.Graphics) {
        gfx.fillStyle(0x86efac).beginPath();
        const pts = [toIso(-14, -14), toIso(14, -14), toIso(14, 14), toIso(-14, 14)];
        gfx.moveTo(pts[0].x, pts[0].y).lineTo(pts[1].x, pts[1].y).lineTo(pts[2].x, pts[2].y).lineTo(pts[3].x, pts[3].y).closePath().fillPath();
        gfx.fillStyle(0x15803d).fillCircle(0, -4, 6);
    }

    private startGlowEffect(visual: Phaser.GameObjects.Container) {
        // Remove any existing glow
        this.stopGlowEffect(visual);

        // Snapshot existing image children BEFORE mutating visual so appended overlays are never re-visited
        const imageCtor = Phaser.GameObjects?.Image;
        const sourceImages: Phaser.GameObjects.Image[] = [];
        if (Array.isArray(visual.list)) {
            for (let i = 0; i < visual.list.length; i++) {
                const child = visual.list[i] as Phaser.GameObjects.GameObject;
                if (imageCtor && child instanceof imageCtor) {
                    sourceImages.push(child);
                }
            }
        } else if (typeof visual.each === 'function') {
            visual.each((child: Phaser.GameObjects.GameObject) => {
                if (imageCtor && child instanceof imageCtor) {
                    sourceImages.push(child);
                }
            });
        }

        const glowOverlays: Phaser.GameObjects.Image[] = [];
        for (let i = 0; i < sourceImages.length; i++) {
            const child = sourceImages[i];
            const overlay = this.context.scene.add.image(child.x, child.y, child.texture.key);
            overlay.setOrigin(child.originX, child.originY);
            overlay.setScale(child.scaleX, child.scaleY);
            overlay.setBlendMode(Phaser.BlendModes.ADD);
            overlay.setAlpha(0);
            visual.add(overlay);
            glowOverlays.push(overlay);
        }

        if (glowOverlays.length === 0) return;

        visual.setData('glowOverlays', glowOverlays);

        // Create pulsing tween on the overlay alphas
        const tween = this.context.scene.tweens.add({
            targets: glowOverlays,
            alpha: { from: 0, to: 0.35 },
            duration: 600,
            yoyo: true,
            repeat: -1,
            ease: 'Sine.easeInOut'
        });
        visual.setData('glowTween', tween);
    }

    private stopGlowEffect(visual: Phaser.GameObjects.Container) {
        const tween = visual.getData?.('glowTween') as Phaser.Tweens.Tween | null | undefined;
        if (tween) {
            tween.stop();
            tween.destroy?.();
            visual.setData?.('glowTween', null);
        }

        // Destroy overlay sprites
        const glowOverlays = visual.getData?.('glowOverlays') as Phaser.GameObjects.Image[] | null | undefined;
        if (glowOverlays) {
            for (let i = 0; i < glowOverlays.length; i++) {
                glowOverlays[i].destroy?.();
            }
            visual.setData?.('glowOverlays', null);
        }
    }
}

/**
 * Rally marker: a dashed route from the Barracks ending in a pennant on a pole,
 * so the destination reads as a flag rather than an anonymous dot. Coordinates
 * are relative to the Barracks visual container.
 */
export function drawRallyMarker(gfx: Phaser.GameObjects.Graphics, destX: number, destY: number): void {
    gfx.clear();
    const length = Math.hypot(destX, destY);
    if (length > 1) {
        const dashLength = 8;
        const gapLength = 6;
        const ux = destX / length;
        const uy = destY / length;
        gfx.lineStyle(2, 0xffffff, 0.55);
        for (let d = 0; d < length; d += dashLength + gapLength) {
            const end = Math.min(d + dashLength, length);
            gfx.lineBetween(ux * d, uy * d, ux * end, uy * end);
        }
    }
    gfx.fillStyle(0x000000, 0.35).fillEllipse(destX, destY, 14, 6);
    gfx.lineStyle(2, 0xf5f5f4, 1).lineBetween(destX, destY, destX, destY - 22);
    gfx.fillStyle(0xef4444, 1).fillTriangle(destX, destY - 22, destX + 14, destY - 17, destX, destY - 12);
}
