import Phaser from 'phaser';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { planLivingCityRaid, type RaidPlan } from '../runtime/LivingCityRaidPlanner';
import { BuildingType, UnitType, Resources, UnitState, MapMode, BuildingDef, UnitStance, GameUnit, Age, Season, SerializedAIState, BlueprintItem } from '../../types';
import { BUILDINGS, AGE_CONFIGS, EVENTS, getNextAge, SEASON_CONFIG, TECH_DEFS, VILLAGER_BUILDING_UPKEEP, TRADE_INCOME, CATHEDRAL_TRADE_BONUS_MULTIPLIER, FACTION_BONUSES, AI_TAUNTS, TAUNT_COOLDOWN_MS, AI_PERSONALITY_NAMES } from '../../constants';

// Units that count as "military" for AI coordination. Villagers/Animals are not.
const MILITARY_UNIT_TYPES: ReadonlySet<UnitType> = new Set<UnitType>([
  UnitType.PIKESMAN,
  UnitType.CAVALRY,
  UnitType.LEGION,
  UnitType.ARCHER,
  UnitType.SLINGER,
  UnitType.AXEMAN,
  UnitType.HOPLITE,
  UnitType.CHARIOT,
  UnitType.RAM,
]);

function isMilitaryUnit(unitType: UnitType | undefined): boolean {
  return unitType !== undefined && MILITARY_UNIT_TYPES.has(unitType);
}

// Per-unit training costs for AI resource checks (mirrors MainScene/TrainButton costs)
const AI_UNIT_COSTS: Readonly<Record<string, { food: number; gold: number }>> = {
  [UnitType.PIKESMAN]: { food: 100, gold: 50 },
  [UnitType.ARCHER]:   { food: 80, gold: 40 },
  [UnitType.CAVALRY]:  { food: 150, gold: 100 },
  [UnitType.SLINGER]:  { food: 40, gold: 20 },
  [UnitType.AXEMAN]:   { food: 120, gold: 60 },
  [UnitType.HOPLITE]:  { food: 200, gold: 150 },
  [UnitType.CHARIOT]:  { food: 250, gold: 200 },
  [UnitType.RAM]:      { food: 100, gold: 80 },
};

/** Personality archetype definitions for AI opponents. */
type AIPersonality = 'aggressor' | 'defender' | 'economist' | 'balanced';
const PERSONALITY_NAMES: Record<AIPersonality, string> = {
    aggressor: 'The Wolf',
    defender: 'The Turtle',
    economist: 'The Fox',
    balanced: 'The Boar',
};

/**
 * S8: documented flat-income handicap for the AI economy.
 *
 * Phase 3 decision: the AI does not run the player's full carry/economy loop,
 * so parity is enforced with a single flat multiplier applied to wood/food/gold
 * income each economy tick. 1.0 is neutral; lower handicaps, higher boosts.
 */
export const AI_DIFFICULTY = 1.0;

/**
 * EnemyAISystem - Optimized for Annihilation-scale games.
 * 
 * Key optimizations:
 * - Uses SpatialHash for threat detection (O(k) instead of O(n))
 * - Batched unit scanning: scans spread across ticks
 * - Priority-based combat assignment instead of "all vs all"
 * - Economy ticks on a fixed interval
 * - Squad-based orders: groups units by proximity for batch commands
 */


const BLUEPRINT_SPRAWL: BlueprintItem[] = [
    { type: BuildingType.TOWN_CENTER, x: 0, y: 0 },
    { type: BuildingType.HOUSE, x: -80, y: 0 },
    { type: BuildingType.HOUSE, x: 80, y: 0 },
    { type: BuildingType.HOUSE, x: 0, y: -80 },
    { type: BuildingType.HOUSE, x: 0, y: 80 },
    { type: BuildingType.LUMBER_CAMP, x: -150, y: -150 },
    { type: BuildingType.LUMBER_CAMP, x: 150, y: 150 },
    { type: BuildingType.FARM, x: 150, y: -150 },
    { type: BuildingType.FARM, x: -150, y: 150 },
    { type: BuildingType.BARRACKS, x: 100, y: 100 },
    { type: BuildingType.BARRACKS, x: -100, y: -100 },
    { type: BuildingType.MARKET, x: 0, y: -150 },
    { type: BuildingType.SMALL_PARK, x: -200, y: 0 },
    { type: BuildingType.CATHEDRAL, x: 0, y: -200 },
    { type: BuildingType.CASTLE, x: -200, y: -200 },
    { type: BuildingType.SMALL_PARK, x: 0, y: 200 },
    { type: BuildingType.WALL, x: -40, y: 120 },
    { type: BuildingType.WALL, x: 40, y: 120 },
];

// Compact base: everything within ~100px of TC, walls surround the perimeter
const BLUEPRINT_FORTRESS: BlueprintItem[] = [
    { type: BuildingType.TOWN_CENTER, x: 0, y: 0 },
    { type: BuildingType.HOUSE, x: -55, y: -20 },
    { type: BuildingType.HOUSE, x: 55, y: -20 },
    { type: BuildingType.HOUSE, x: 0, y: -65 },
    { type: BuildingType.FARM, x: 0, y: 55 },
    { type: BuildingType.LUMBER_CAMP, x: -80, y: -70 },
    { type: BuildingType.BARRACKS, x: -70, y: 60 },
    { type: BuildingType.SMALL_PARK, x: 75, y: -70 },
    { type: BuildingType.CATHEDRAL, x: 75, y: -70 },
    { type: BuildingType.CASTLE, x: -75, y: -70 },
    { type: BuildingType.WALL, x: -45, y: 110 },
    { type: BuildingType.WALL, x: 0, y: 110 },
    { type: BuildingType.WALL, x: 45, y: 110 },
    { type: BuildingType.WALL, x: -105, y: 0 },
];

// Economy-focused: extra farms and lumber camps, fewer walls, barracks further out
const BLUEPRINT_ECONOMY: BlueprintItem[] = [
    { type: BuildingType.TOWN_CENTER, x: 0, y: 0 },
    { type: BuildingType.HOUSE, x: -80, y: 0 },
    { type: BuildingType.HOUSE, x: 80, y: 0 },
    { type: BuildingType.HOUSE, x: 0, y: -80 },
    { type: BuildingType.FARM, x: 150, y: -150 },
    { type: BuildingType.FARM, x: -150, y: 150 },
    { type: BuildingType.FARM, x: 150, y: 150 },
    { type: BuildingType.LUMBER_CAMP, x: -150, y: -150 },
    { type: BuildingType.LUMBER_CAMP, x: 150, y: 0 },
    { type: BuildingType.BARRACKS, x: -100, y: 200 },
    { type: BuildingType.SMALL_PARK, x: 0, y: -150 },
    { type: BuildingType.MARKET, x: -150, y: 0 },
    { type: BuildingType.CATHEDRAL, x: 0, y: -250 },
    { type: BuildingType.CASTLE, x: 0, y: 250 },
    { type: BuildingType.WALL, x: 0, y: 120 },
];

const AI_BASE_LAYOUTS: BlueprintItem[][] = [
    BLUEPRINT_SPRAWL,
    BLUEPRINT_FORTRESS,
    BLUEPRINT_ECONOMY,
];

// How often (ms) each AI subsystem ticks
const TICK_ECONOMY = 4000;
const TICK_BUILD = 6000;
const TICK_RECRUIT = 4000;
const TICK_DEFENSE = 3000;
const TICK_ATTACK = 6000;
const TICK_RAID = 10000;
const RAID_INITIAL_GRACE_MS = 90000;
const RAID_BUILDING_SEARCH_RADIUS = 320;
const DEFAULT_AI_UNITS: readonly UnitType[] = [UnitType.PIKESMAN];
const AI_UNLOCKED_UNITS_BY_AGE = new Map<Age, readonly UnitType[]>(
    (Object.entries(AGE_CONFIGS) as Array<[Age, (typeof AGE_CONFIGS)[Age]]>).map(([age, cfg]) => [
        age,
        cfg.unlocksUnits.filter(u => u !== UnitType.VILLAGER && u !== UnitType.ANIMAL),
    ]),
);
const RESEARCH_AGE_ORDER: readonly Age[] = [Age.CITY_STATE, Age.TOWN, Age.VILLAGE];
const ALL_TECH_DEFS = Object.values(TECH_DEFS);

export class EnemyAISystem {
    private readonly context: GameContext<MainScene>;

    // AI State
    public resources: Resources = { wood: 500, food: 500, gold: 500 };
    public baseX: number = 200;
    public baseY: number = 200;
    private selectedBlueprint: BlueprintItem[] = AI_BASE_LAYOUTS[Phaser.Math.Between(0, AI_BASE_LAYOUTS.length - 1)];
    public buildings: (Phaser.GameObjects.GameObject | null)[] = new Array(this.selectedBlueprint.length).fill(null);

    // Personality
    private personality: AIPersonality = 'balanced';
    private aggressionThreshold = 8;
    private unitPreference = UnitType.PIKESMAN;
    private attackTarget: Phaser.GameObjects.GameObject | null = null;
    private personalityBonusBuildings: number = 0;

    // Per-subsystem last tick times
    private lastEconomyTick: number = 0;
    private lastBuildTick: number = 0;
    private lastRecruitTick: number = 0;
    private lastDefenseTick: number = 0;
    private lastThreatCheck: number = 0;
    private lastAttackTick: number = 0;
    private nextAttackTime: number = 0;
    private lastRaidTick: number = 0;
    private nextRaidTime: number = 0;
    private raidActiveUntil: number = 0;
    private ATTACK_INTERVAL_BASE = 180000; // 3 minutes between waves (adjusted by personality, cozier)
    private lastTauntTime: number = 0;

    public buildIndex: number = 0;
    private hasSpawnedStartingForest: boolean = false;

    // Age advancement
    private aiCurrentAge: Age = Age.VILLAGE;
    private aiAgeProgress: number = 0;
    private aiIsAdvancing: boolean = false;

    // Cached military unit lists (refreshed in place each tick)
    private myMilitaryCache: GameUnit[] = [];
    private enemyUnitCache: GameUnit[] = [];
    // Reusable per-tick scratch buffers (avoid repeated .filter() / .map() allocations)
    private readonly economyBuildingCounts = new Map<BuildingType, number>();
    private readonly idleTroopsScratch: GameUnit[] = [];
    private readonly raidCandidatePool: Array<{
        index: number;
        unitType: UnitType;
        x: number;
        y: number;
        isIdle: boolean;
    }> = [];
    private readonly raidCandidatesScratch: Array<{
        index: number;
        unitType: UnitType;
        x: number;
        y: number;
        isIdle: boolean;
    }> = [];
    private readonly raidSquadScratch: GameUnit[] = [];
    private readonly shutdownEventName: string;
    private readonly onShutdownBound: () => void;
    private destroyed: boolean = false;

    constructor(ctx: GameContext<MainScene> | MainScene) {
        this.context = normalizeGameContext(ctx);

        const initSnap = this.context.state.getSnapshot();
        if (initSnap.mapMode === MapMode.INFINITE) {
            this.baseX = 4000;
            this.baseY = 4000;
        } else {
            this.baseX = initSnap.mapWidth * 0.15;
            this.baseY = initSnap.mapHeight * 0.15;
        }

        // Pick a random personality archetype
        const archetypes: AIPersonality[] = ['aggressor', 'defender', 'economist', 'balanced'];
        this.personality = archetypes[Phaser.Math.Between(0, 3)];
        this.applyPersonality();

        this.shutdownEventName = Phaser.Scenes?.Events?.SHUTDOWN ?? 'shutdown';
        this.onShutdownBound = () => this.destroy();
        this.context.events?.once?.(this.shutdownEventName, this.onShutdownBound);
    }

    /** Release retained entity references and unsubscribe scene shutdown listener. */
    public destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.context.events?.off?.(this.shutdownEventName, this.onShutdownBound);
        this.buildings.length = 0;
        this.myMilitaryCache.length = 0;
        this.enemyUnitCache.length = 0;
        this.idleTroopsScratch.length = 0;
        this.raidCandidatePool.length = 0;
        this.raidCandidatesScratch.length = 0;
        this.raidSquadScratch.length = 0;
        this.economyBuildingCounts.clear();
        this.attackTarget = null;
    }

    /** Apply personality archetype to AI parameters. */
    private applyPersonality(): void {
        switch (this.personality) {
            case 'aggressor':
                this.aggressionThreshold = 4;
                this.unitPreference = UnitType.CAVALRY;
                this.ATTACK_INTERVAL_BASE = 120000;
                break;
            case 'defender':
                this.aggressionThreshold = 12;
                this.unitPreference = UnitType.PIKESMAN;
                this.ATTACK_INTERVAL_BASE = 240000;
                break;
            case 'economist':
                this.aggressionThreshold = 10;
                this.unitPreference = UnitType.ARCHER;
                this.ATTACK_INTERVAL_BASE = 180000;
                break;
            case 'balanced':
            default:
                // Keep defaults
                break;
        }
    }

    /** Get the AI personality key. */
    public getPersonality(): string {
        return this.personality;
    }

    /** Get the display name for this AI personality. */
    public getPersonalityDisplayName(): string {
        return AI_PERSONALITY_NAMES[this.personality] ?? this.personality;
    }

    /** Send a personality-flavored taunt to the player, respecting cooldown. */
    private sendTaunt(_event: string): void {
        const now = Date.now();
        if (now - this.lastTauntTime < TAUNT_COOLDOWN_MS) return;

        const taunts = AI_TAUNTS[this.personality];
        if (!taunts || taunts.length === 0) return;

        const message = taunts[Phaser.Math.Between(0, taunts.length - 1)];
        this.lastTauntTime = now;

        // Dispatch taunt notification through FeedbackSystem
        this.context.systems.getFeedbackSystem().notifyAITaunt(
            this.personality,
            AI_PERSONALITY_NAMES[this.personality] ?? 'Enemy AI',
            message,
        );

        // Also emit event for UI to catch
        this.context.events.emit(EVENTS.AI_AGE_ADVANCED + '-taunt', {
            personality: this.personality,
            senderName: AI_PERSONALITY_NAMES[this.personality],
            message,
        });
    }

    /** Public method for EntityFactory to trigger a building_destroyed taunt. */
    public sendTauntOnBuildingDestroyed(): void {
        this.sendTaunt('building_destroyed');
    }

    /** Public method for EntityFactory to trigger an army_lost taunt. */
    public sendTauntOnArmyLost(): void {
        this.sendTaunt('army_lost');
    }

    public update(time: number, _delta: number): void {
        if (this.destroyed) return;
        const snap = this.context.state.getSnapshot();
        if (snap.aiDisabled) return;

        // Tick subsystems independently to spread load
        if (time - this.lastEconomyTick > TICK_ECONOMY) {
            this.tickEconomy();
            this.lastEconomyTick = time;
        }

        if (time - this.lastBuildTick > TICK_BUILD) {
            this.tickBuild();
            this.lastBuildTick = time;
        }

        if (time - this.lastRecruitTick > TICK_RECRUIT) {
            this.tickRecruit();
            this.lastRecruitTick = time;
        }

        if (time - this.lastDefenseTick > TICK_DEFENSE) {
            this.refreshMilitaryCache();
            this.tickBaseDefense(time);
            this.lastDefenseTick = time;
        }

        // Seasonal attack timing: AUTUMN more aggressive, WINTER defensive
        const season = snap.currentSeason;
        const attackInterval = season === Season.AUTUMN ? TICK_ATTACK * 0.65
            : season === Season.WINTER ? TICK_ATTACK * 1.7
            : TICK_ATTACK;
        if (time - this.lastAttackTick > attackInterval) {
            if (this.myMilitaryCache.length === 0) this.refreshMilitaryCache();
            this.tickAttack();
            this.lastAttackTick = time;
        }
        // Forced periodic attack timer — supplements reactive attacks
        if (this.nextAttackTime === 0) {
            // Initialize with 2-minute grace period on first tick
            this.nextAttackTime = time + 120000;
        }
        if (time >= this.nextAttackTime) {
            this.tickForcedAttack(time);
        }

        // Tactical Living City raids: fast skirmishers target convoys, satellite outposts, and exposed districts
        if (this.nextRaidTime === 0) {
            this.nextRaidTime = time + RAID_INITIAL_GRACE_MS;
        }
        if (time >= this.nextRaidTime && time - this.lastRaidTick > TICK_RAID) {
            if (this.myMilitaryCache.length === 0) this.refreshMilitaryCache();
            this.tickLivingCityRaid(time);
            this.lastRaidTick = time;
        }

        // Check for enemy units near player's TC (every 5s)
        if (time - this.lastThreatCheck > 5000) {
            this.checkPlayerThreats();
            this.lastThreatCheck = time;
        }
    }

    /**
     * Refresh cached unit lists using SpatialHash for efficiency.
     */
    private refreshMilitaryCache(): void {
        const allUnits = this.context.entities.getUnits().getChildren() as unknown as GameUnit[];
        this.myMilitaryCache.length = 0;
        this.enemyUnitCache.length = 0;

        for (const u of allUnits) {
            if (!u || u.active === false) continue;
            const owner = u.getData('owner') as number;
            const unitType = (u.getData('unitType') || (u as GameUnit).unitType) as UnitType | undefined;

            if (!isMilitaryUnit(unitType)) continue;
            if ((u.getData('hp') as number) <= 0) continue;

            if (owner === 1) {
                this.myMilitaryCache.push(u);
            } else if (owner === 0) {
                this.enemyUnitCache.push(u);
            }
        }
    }

    // ─── Economy ───────────────────────────────────────────────────────────
    private tickEconomy(): void {
        // Hoist snapshot once per economy tick
        const snap = this.context.state.getSnapshot();
        // Seasonal modifiers — AI follows same rules as the player
        const season = snap.currentSeason;
        const seasonCfg = SEASON_CONFIG[season];

        // Single pass over AI buildings for counts, trade flags, upkeep, and age requirements
        const counts = this.economyBuildingCounts;
        counts.clear();
        let upkeepFood = 0;
        let upkeepGold = 0;
        for (const b of this.buildings) {
            if (!b || b.active === false || !b.scene || (b.getData('hp') as number) <= 0) continue;
            const def = b.getData('def') as BuildingDef | undefined;
            if (!def) continue;
            const type = def.type;
            counts.set(type, (counts.get(type) ?? 0) + 1);
            const upkeep = VILLAGER_BUILDING_UPKEEP[type];
            if (upkeep) {
                if (upkeep.food) upkeepFood += upkeep.food;
                if (upkeep.gold) upkeepGold += upkeep.gold;
            }
        }

        // Proportional income: base + per-building bonus
        const lumberCamps = counts.get(BuildingType.LUMBER_CAMP) ?? 0;
        const farms = counts.get(BuildingType.FARM) ?? 0;
        const lodges = counts.get(BuildingType.HUNTERS_LODGE) ?? 0;

        const woodGen = Math.floor((8 + lumberCamps * 6) * seasonCfg.treeRegrowth);
        const foodGen = Math.floor((5 + farms * 8 + lodges * 4) * seasonCfg.farmFertility);
        const goldGen = Math.floor((3 + this.buildings.length * 1) * (season === Season.WINTER ? 0.75 : 1.0));

        // Age-based income scaling: AI economy grows with age progression
        const ageTierIndex = this.aiCurrentAge === Age.CITY_STATE ? 2 : this.aiCurrentAge === Age.TOWN ? 1 : 0;
        const ageMultiplier = 1 + ageTierIndex * 0.5; // VILLAGE: 1.0x, TOWN: 1.5x, CITY_STATE: 2.0x
        const ageBonus = ageTierIndex; // +1 wood/tick, +1 food/tick per age tier above Village

        // Snapshot income baseline for the flat-income handicap applied after all sources.
        const incomeWood = this.resources.wood;
        const incomeFood = this.resources.food;
        const incomeGold = this.resources.gold;

        this.resources.wood += Math.floor(woodGen * ageMultiplier) + ageBonus;
        this.resources.food += Math.floor(foodGen * ageMultiplier) + ageBonus;
        this.resources.gold += Math.floor(goldGen * ageMultiplier);
        // AI faction bonuses (using enemy faction)
        const aiFactionBonus = FACTION_BONUSES[snap.enemyFaction];
        if (aiFactionBonus) {
            if (aiFactionBonus.goldPerTick) {
                this.resources.gold += aiFactionBonus.goldPerTick;
            }
            // Apply gather rate multiplier to all resource generation
            if (aiFactionBonus.gatherRateMult) {
                const grm = aiFactionBonus.gatherRateMult;
                this.resources.wood += Math.floor((woodGen * ageMultiplier + ageBonus) * (grm - 1));
                this.resources.food += Math.floor((foodGen * ageMultiplier + ageBonus) * (grm - 1));
                this.resources.gold += Math.floor(goldGen * ageMultiplier * (grm - 1));
            }
        }
        // Trade income: short-circuit world building scan unless AI has a Market and peace/treaty is active
        const aiHasMarket = (counts.get(BuildingType.MARKET) ?? 0) > 0;
        const isPeaceful = snap.peacefulMode || snap.gameTime < snap.treatyLength;
        if (aiHasMarket && isPeaceful) {
            const worldBuildings = this.context.entities.getBuildings().getChildren();
            let playerHasMarket = false;
            for (const b of worldBuildings) {
                if (!b || b.active === false) continue;
                if (b.getData('owner') === 0 && (b.getData('def') as BuildingDef | undefined)?.type === BuildingType.MARKET) {
                    playerHasMarket = true;
                    break;
                }
            }
            if (playerHasMarket) {
                const aiHasCathedral = (counts.get(BuildingType.CATHEDRAL) ?? 0) > 0;
                this.resources.gold += TRADE_INCOME * (aiHasCathedral ? CATHEDRAL_TRADE_BONUS_MULTIPLIER : 1);
            }
        }

        // S8: apply the flat-income handicap after all income sources and
        // before food/upkeep deduction.
        if (AI_DIFFICULTY !== 1) {
            this.resources.wood = incomeWood + Math.round((this.resources.wood - incomeWood) * AI_DIFFICULTY);
            this.resources.food = incomeFood + Math.round((this.resources.food - incomeFood) * AI_DIFFICULTY);
            this.resources.gold = incomeGold + Math.round((this.resources.gold - incomeGold) * AI_DIFFICULTY);
        }

        // Real owned military population food cost (matching player's 1 food per pop rate)
        const allUnits = this.context.entities.getUnits().getChildren() as unknown as GameUnit[];
        let aiPopulation = 0;
        for (const u of allUnits) {
            if (!u || u.active === false) continue;
            if (u.getData('owner') === 1 && ((u.getData('hp') as number | undefined) ?? 0) > 0) {
                aiPopulation++;
            }
        }
        const foodCost = aiPopulation * 1;

        this.resources.food -= upkeepFood + foodCost;
        this.resources.gold -= upkeepGold;
        if (this.resources.food < 0) this.resources.food = 0;
        if (this.resources.gold < 0) this.resources.gold = 0;

        // AI Age Advancement
        if (this.aiCurrentAge !== Age.CITY_STATE && !this.aiIsAdvancing) {
            const next = getNextAge(this.aiCurrentAge);
            if (next) {
                const config = AGE_CONFIGS[next];
                if (this.resources.food >= config.cost.food && this.resources.gold >= config.cost.gold) {
                    // Check building requirements using single-pass counts
                    let meetsReqs = true;
                    for (const req of config.requiredBuildings) {
                        const owned = counts.get(req.type) ?? 0;
                        if (owned < req.count) { meetsReqs = false; break; }
                    }
                    if (meetsReqs) {
                        this.resources.food -= config.cost.food;
                        this.resources.gold -= config.cost.gold;
                        this.aiIsAdvancing = true;
                        this.aiAgeProgress = 0;
                    }
                }
            }
        }
        // Tick AI age progress
        if (this.aiIsAdvancing) {
            const next = getNextAge(this.aiCurrentAge);
            if (next) {
                const config = AGE_CONFIGS[next];
                this.aiAgeProgress += 2000 / config.advancementTime; // 2s tick interval
                if (this.aiAgeProgress >= 1) {
                    this.aiCurrentAge = next;
                    this.aiIsAdvancing = false;
                    this.aiAgeProgress = 0;
                    // Start research for new age
                    this.tryResearchTech();
                    this.context.events.emit(EVENTS.AI_AGE_ADVANCED, this.aiCurrentAge);
                    this.sendTaunt('age_advance');
                }
            }
        }
        // Keep researching: start next tech when current finishes
        this.tryResearchTech();
    }

    // ─── Building ──────────────────────────────────────────────────────────
    private tickBuild(): void {
        // Only attempt one build per tick to spread cost
        for (let i = 0; i <= Math.min(this.buildIndex, this.selectedBlueprint.length - 1); i++) {
            const existing = this.buildings[i];
            if (existing && !existing.scene) {
                this.buildings[i] = null;
            }

            if (!this.buildings[i]) {
                const built = this.tryConstruct(i);
                if (built) return; // One per tick
            }
        }

        if (this.buildings[this.buildIndex] && this.buildIndex < this.selectedBlueprint.length - 1) {
            this.buildIndex++;
        }

        // Personality-driven bonus buildings (once main blueprint is complete)
        if (this.buildIndex >= this.selectedBlueprint.length - 1) {
            this.tryPersonalityBuild();
        }
    }

    private tryConstruct(index: number): boolean {
        const item = this.selectedBlueprint[index];
        const def = BUILDINGS[item.type];

        if (this.canAfford(def.cost)) {
            let bx = this.baseX + item.x;
            let by = this.baseY + item.y;

            // Terrain-aware placement: skip water and stone
            if (this.context.systems.getTerrainSystem()) {
                const biome = this.context.systems.getTerrainSystem().getBiomeAt(bx, by);
                if (biome === 'water' || biome === 'stone') {
                    // Mark slot as unbuildable and advance buildIndex (S1)
                    this.buildings[index] = null;
                    if (this.buildIndex === index && this.buildIndex < this.selectedBlueprint.length - 1) {
                        this.buildIndex++;
                    }
                    return true;
                }

                // Farm: avoid scrub/stone heights — prefer lowland (grass biome)
                if (item.type === BuildingType.FARM) {
                    const FARM_MAX_HEIGHT = 0.65; // below scrub threshold
                    for (let r = 0; r < 3; r++) {
                        const h = this.context.systems.getTerrainSystem().getHeightInterpolated(bx, by);
                        if (h <= FARM_MAX_HEIGHT) break;
                        bx = this.baseX + item.x + Phaser.Math.Between(-60, 60);
                        by = this.baseY + item.y + Phaser.Math.Between(-60, 60);
                    }
                }

                // Barracks: prefer high ground (combat defense bonus)
                if (item.type === BuildingType.BARRACKS) {
                    const BARRACKS_MIN_HEIGHT = 0.5; // above sand, into grass+
                    for (let r = 0; r < 3; r++) {
                        const h = this.context.systems.getTerrainSystem().getHeightInterpolated(bx, by);
                        if (h > BARRACKS_MIN_HEIGHT) break;
                        bx = this.baseX + item.x + Phaser.Math.Between(-60, 60);
                        by = this.baseY + item.y + Phaser.Math.Between(-60, 60);
                    }
                }
            }

            // S10: Shared placement validation (water, slope, buildings, units, trees)
            if (this.context.systems.getBuildingManager()) {
                const check = this.context.systems.getBuildingManager().canPlace(item.type, bx, by, 1, { checkResources: false, requireTerritory: false });
                if (!check.valid) {
                    let placed = false;
                    for (let attempt = 0; attempt < 5; attempt++) {
                        const altX = this.baseX + item.x + Phaser.Math.Between(-80, 80);
                        const altY = this.baseY + item.y + Phaser.Math.Between(-80, 80);
                        if (this.context.systems.getBuildingManager().canPlace(item.type, altX, altY, 1, { checkResources: false, requireTerritory: false }).valid) {
                            bx = altX;
                            by = altY;
                            placed = true;
                            break;
                        }
                    }
                    if (!placed) {
                        return false;
                    }
                }
            }

            this.resources.wood -= def.cost.wood;
            this.resources.food -= def.cost.food;
            this.resources.gold -= def.cost.gold;

            const b = this.context.systems.getEntityFactory().spawnBuilding(item.type, bx, by, 1);
            this.buildings[index] = b;

            // Spawn guaranteed trees near AI's starting Town Center once
            if (!this.hasSpawnedStartingForest && item.type === BuildingType.TOWN_CENTER) {
                this.context.systems.getMapGenerationSystem().spawnStartingForest(this.baseX, this.baseY);
                this.hasSpawnedStartingForest = true;
            }

            return true;
        }
        return false;
    }

    /** Personality-driven bonus buildings after main blueprint is complete. */
    private tryPersonalityBuild(): void {
        if (!this.canAfford({ wood: 100, food: 50, gold: 0 })) return;

        // Count existing personality bonus buildings
        const bonusBuildings = this.personalityBonusBuildings ?? 0;
        if (bonusBuildings >= 0) return; // Cap at 0 bonus buildings (disabled for cozier pacing)

        let bonusType: BuildingType | null = null;
        let dx = 0, dy = 0;

        switch (this.personality) {
            case 'defender': {
                // Extra walls around perimeter
                bonusType = BuildingType.WALL;
                const offsets = [[-80, 130], [80, 130], [0, 140]];
                const pick = offsets[bonusBuildings % offsets.length];
                dx = pick[0];
                dy = pick[1];
                break;
            }
            case 'economist': {
                // Extra farms
                bonusType = BuildingType.FARM;
                const offsets = [[-200, 150], [200, -200], [200, 200]];
                const pick = offsets[bonusBuildings % offsets.length];
                dx = pick[0];
                dy = pick[1];
                break;
            }
            case 'aggressor': {
                // Extra barracks
                bonusType = BuildingType.BARRACKS;
                const offsets = [[-100, 200], [100, -100], [200, 100]];
                const pick = offsets[bonusBuildings % offsets.length];
                dx = pick[0];
                dy = pick[1];
                break;
            }
            default: return; // balanced: no bonus buildings
        }

        if (!bonusType) return;
        const def = BUILDINGS[bonusType];
        if (!this.canAfford(def.cost)) return;

        const bx = this.baseX + dx;
        const by = this.baseY + dy;

        // S10: Shared placement validation
        if (this.context.systems.getBuildingManager()) {
            const check = this.context.systems.getBuildingManager().canPlace(bonusType, bx, by, 1, { checkResources: false, requireTerritory: false });
            if (!check.valid) return;
        } else if (this.context.systems.getTerrainSystem()) {
            const biome = this.context.systems.getTerrainSystem().getBiomeAt(bx, by);
            if (biome === 'water' || biome === 'stone') return;
        }

        this.resources.wood -= def.cost.wood;
        this.resources.food -= def.cost.food;
        this.resources.gold -= def.cost.gold;

        const b = this.context.systems.getEntityFactory().spawnBuilding(bonusType, bx, by, 1);
        if (b) {
            this.buildings.push(b);
            this.personalityBonusBuildings = (this.personalityBonusBuildings ?? 0) + 1;
        }
    }

    // ─── Recruitment ───────────────────────────────────────────────────────
    private getAIUnlockedUnits(): readonly UnitType[] {
        return AI_UNLOCKED_UNITS_BY_AGE.get(this.aiCurrentAge) ?? DEFAULT_AI_UNITS;
    }

    private tickRecruit(): void {
        let barracksCount = 0;
        for (const b of this.buildings) {
            if (b && b.scene && (b.getData('def') as BuildingDef | undefined)?.type === BuildingType.BARRACKS) {
                barracksCount++;
            }
        }
        if (barracksCount === 0) return;

        const availableUnits = this.getAIUnlockedUnits();
        if (availableUnits.length === 0) return;

        // Bias: spawn a RAM if the AI has a strong army and is ready to push
        let shouldForceRam = false;
        if (availableUnits.includes(UnitType.RAM)) {
            let militaryCount = 0;
            for (const u of this.myMilitaryCache) {
                if (u.getData('unitType') !== UnitType.RAM) {
                    militaryCount++;
                    if (militaryCount >= 6) {
                        shouldForceRam = true;
                        break;
                    }
                }
            }
        }

        // Scale recruitment rate with resources (burst recruit when rich)
        const recruitCount = 1; // steady, fair recruitment (no burst)

        for (let i = 0; i < recruitCount; i++) {
            const spawnX = this.baseX + Phaser.Math.Between(-50, 50);
            const spawnY = this.baseY + Phaser.Math.Between(-50, 50);

            // First recruit slot: bias toward RAM when conditions are met
            let chosenUnit: UnitType;
            if (i === 0 && shouldForceRam) {
                chosenUnit = UnitType.RAM;
            } else {
                chosenUnit = this.unitPreference && availableUnits.includes(this.unitPreference) && Math.random() < 0.4
                    ? this.unitPreference
                    : availableUnits[Math.floor(Math.random() * availableUnits.length)];
            }

            // Check actual unit cost before spawning
            const cost = AI_UNIT_COSTS[chosenUnit];
            if (!cost || this.resources.food < cost.food || this.resources.gold < cost.gold) continue;

            this.resources.food -= cost.food;
            this.resources.gold -= cost.gold;

            const unit = this.context.systems.getEntityFactory().spawnUnit(chosenUnit, spawnX, spawnY, 1) as GameUnit | null | undefined;
            unit?.setData?.('stance', UnitStance.AGGRESSIVE);
        }
    }

    // ─── Base Defense ──────────────────────────────────────────────────────
    private tickBaseDefense(time: number = 0): void {
        if (this.isBaseUnderThreat(500)) {
            // Force all military to AGGRESSIVE
            for (const u of this.myMilitaryCache) {
                u.setData('stance', UnitStance.AGGRESSIVE);
            }
        } else {
            // No threats: revert to HOLD if no offensive target
            if (!this.attackTarget && time >= this.raidActiveUntil) {
                for (const u of this.myMilitaryCache) {
                    u.setData('stance', UnitStance.HOLD);
                }
            }
        }
    }

    /** Check if AI military units are near the player's Town Center and notify. */
    private checkPlayerThreats(): void {
        // Find player TC
        const worldBuildings = this.context.entities.getBuildings().getChildren() as Phaser.GameObjects.Image[];
        let tc: Phaser.GameObjects.Image | null = null;
        for (const b of worldBuildings) {
            if (!b || b.active === false) continue;
            if (b.getData('owner') === 0 && (b.getData('def') as BuildingDef | undefined)?.type === BuildingType.TOWN_CENTER) {
                tc = b;
                break;
            }
        }
        if (!tc || (tc.getData('hp') as number) <= 0) return;
        const tcX = tc.x;
        const tcY = tc.y;
        const threatRadiusSq = 600 * 600;

        // Check AI military near player TC
        for (const u of this.myMilitaryCache) {
            const dx = u.x - tcX;
            const dy = u.y - tcY;
            if (dx * dx + dy * dy < threatRadiusSq) {
                this.context.systems.getFeedbackSystem().notifyEnemyApproaching();
                return; // One notification per check
            }
        }
    }

    // ─── Attack Logic ──────────────────────────────────────────────────────
    private tickAttack(): void {
        // Diplomacy checks
        const snap = this.context.state.getSnapshot();
        if (snap.peacefulMode === true || snap.gameTime < snap.treatyLength) return;

        const mySoldiers = this.myMilitaryCache;
        const readyToAttack = mySoldiers.length >= this.aggressionThreshold;

        if (readyToAttack) {
            // Find or validate attack target
            if (!this.attackTarget || !this.attackTarget.scene || this.attackTarget.getData('hp') <= 0) {
                this.attackTarget = this.findBestAttackTarget();
            }

            if (this.attackTarget && this.attackTarget.scene) {
                // Find idle troops (those not already fighting/moving)
                const idleTroops = this.idleTroopsScratch;
                idleTroops.length = 0;
                for (let i = 0; i < mySoldiers.length; i++) {
                    const u = mySoldiers[i];
                    if (u.state === UnitState.IDLE || u.state === UnitState.WANDERING) {
                        idleTroops.push(u);
                    }
                }

                if (idleTroops.length > 0) {
                    // Send personality taunt notification
                    this.sendTaunt('attack_start');

                    // Batch order: set stance and attack
                    for (const u of idleTroops) {
                        u.setData('stance', UnitStance.AGGRESSIVE);
                    }
                    this.context.systems.getUnitSystem().commandAttack(idleTroops as unknown as Phaser.GameObjects.GameObject[], this.attackTarget);
                }
            }
        } else {
            // Not enough troops: reset attack target
            if (mySoldiers.length < 2) {
                this.attackTarget = null;
            }
        }
    }

    // ─── Forced Periodic Attack ─────────────────────────────────────────────
    /**
     * Timer-driven attack wave. Supplements reactive tickAttack by guaranteeing
     * the AI sends waves periodically, scaled by age progression.
     * Age multiplier: Village 1.5x (slower), Town 1.0x (base), City-State 0.7x (more aggressive).
     */
    private tickForcedAttack(time: number): void {
        // Diplomacy checks
        const snap = this.context.state.getSnapshot();
        if (snap.peacefulMode === true || snap.gameTime < snap.treatyLength) {
            this.nextAttackTime = time + 30000;
            return;
        }

        // Ensure military cache is populated
        if (this.myMilitaryCache.length === 0) this.refreshMilitaryCache();

        // Need at least 3 non-RAM soldiers to launch a wave (RAM tags along as siege)
        let nonRamCount = 0;
        for (const u of this.myMilitaryCache) {
            if (u.getData('unitType') !== UnitType.RAM) {
                nonRamCount++;
                if (nonRamCount >= 3) break;
            }
        }
        if (nonRamCount < 3) {
            this.nextAttackTime = time + 15000; // Retry soon
            return;
        }

        // Find target (reuse existing priority logic)
        const target = this.findBestAttackTarget();
        if (!target || !target.scene) {
            this.nextAttackTime = time + 15000; // Retry soon
            return;
        }

        // Gather idle military
        const idleTroops = this.idleTroopsScratch;
        idleTroops.length = 0;
        for (let i = 0; i < this.myMilitaryCache.length; i++) {
            const u = this.myMilitaryCache[i];
            if (((u.getData('hp') as number | undefined) ?? 0) > 0 && (u.state === UnitState.IDLE || u.state === UnitState.WANDERING)) {
                idleTroops.push(u);
            }
        }

        if (idleTroops.length >= 2) {
            // Send personality taunt notification
            this.sendTaunt('attack_wave');

            // Set aggressive stance and send to target
            for (const u of idleTroops) {
                u.setData('stance', UnitStance.AGGRESSIVE);
            }
            this.context.systems.getUnitSystem().commandAttack(idleTroops as unknown as Phaser.GameObjects.GameObject[], target);
            this.attackTarget = target;
        }

        // Schedule next attack based on age
        const ageMultiplier = this.aiCurrentAge === Age.CITY_STATE ? 0.7
            : this.aiCurrentAge === Age.TOWN ? 1.0
            : 1.5;
        this.nextAttackTime = time + this.ATTACK_INTERVAL_BASE * ageMultiplier;
    }

    /**
     * Find the best attack target using priority-based selection.
     * Priority: Town Center > Military Buildings > Units > Other Buildings
     */
    private findBestAttackTarget(): Phaser.GameObjects.GameObject | null {
        // Single pass over world buildings: Priority 1 (TC), Priority 2 (nearest Barracks), Priority 4 (any player building)
        const worldBuildings = this.context.entities.getBuildings().getChildren() as Phaser.GameObjects.Image[];
        let nearestBarracks: Phaser.GameObjects.Image | null = null;
        let nearestBarracksDistSq = Infinity;
        let firstOtherBuilding: Phaser.GameObjects.Image | null = null;

        for (const b of worldBuildings) {
            if (!b || b.active === false || b.getData('owner') !== 0 || ((b.getData('hp') as number | undefined) ?? 0) <= 0) continue;
            const type = (b.getData('def') as BuildingDef | undefined)?.type;
            if (type === BuildingType.TOWN_CENTER) {
                return b;
            }
            if (type === BuildingType.BARRACKS) {
                const dx = b.x - this.baseX;
                const dy = b.y - this.baseY;
                const distSq = dx * dx + dy * dy;
                if (distSq < nearestBarracksDistSq) {
                    nearestBarracksDistSq = distSq;
                    nearestBarracks = b;
                }
            } else if (!firstOtherBuilding) {
                firstOtherBuilding = b;
            }
        }

        // Priority 2: Nearest military building
        if (nearestBarracks) return nearestBarracks;

        // Priority 3: Nearest enemy unit cluster
        if (this.enemyUnitCache.length > 0) {
            let closest: GameUnit = this.enemyUnitCache[0];
            const cdx = closest.x - this.baseX;
            const cdy = closest.y - this.baseY;
            let closestDistSq = cdx * cdx + cdy * cdy;
            for (let i = 1; i < this.enemyUnitCache.length; i++) {
                const u = this.enemyUnitCache[i];
                const dx = u.x - this.baseX;
                const dy = u.y - this.baseY;
                const distSq = dx * dx + dy * dy;
                if (distSq < closestDistSq) {
                    closest = u;
                    closestDistSq = distSq;
                }
            }
            return closest as unknown as Phaser.GameObjects.GameObject;
        }

        // Priority 4: Any enemy building
        return firstOtherBuilding;
    }

    // ─── Living City Tactical Raiding ──────────────────────────────────────
    /**
     * Dispatches compact, fast raiding squads against player logistics convoys,
     * vulnerable satellite settlements, or exposed economic districts without
     * stripping the AI's home garrison or diverting siege rams.
     */
    public tickLivingCityRaid(time: number): RaidPlan | null {
        if (this.destroyed) return null;
        const snapshot = this.context.state.getSnapshot();
        if (snapshot.peacefulMode === true || snapshot.gameTime < snapshot.treatyLength) {
            return null;
        }

        const baseUnderThreat = this.isBaseUnderThreat(500);
        const buildings = this.context.entities.getBuildings().getChildren() as Phaser.GameObjects.Image[];
        let playerTC: Phaser.GameObjects.Image | null = null;
        for (let i = 0; i < buildings.length; i++) {
            const b = buildings[i];
            if (
                b &&
                b.active !== false &&
                b.getData('owner') === 0 &&
                (b.getData('def') as BuildingDef | undefined)?.type === BuildingType.TOWN_CENTER &&
                ((b.getData('hp') as number | undefined) ?? 0) > 0
            ) {
                playerTC = b;
                break;
            }
        }

        const logistics = this.context.systems.getLogisticsCartSystem?.();
        const districtSystem = this.context.systems.getEmergentDistrictSystem?.();

        const idleCandidates = this.raidCandidatesScratch;
        idleCandidates.length = 0;
        const pool = this.raidCandidatePool;
        for (let index = 0; index < this.myMilitaryCache.length; index++) {
            const u = this.myMilitaryCache[index];
            const unitType = (u.getData('unitType') || u.unitType) as UnitType;
            const isIdle = ((u.getData('hp') as number | undefined) ?? 0) > 0 &&
                (u.state === UnitState.IDLE || u.state === UnitState.WANDERING);
            let entry = pool[index];
            if (!entry) {
                entry = { index, unitType, x: u.x, y: u.y, isIdle };
                pool.push(entry);
            } else {
                entry.index = index;
                entry.unitType = unitType;
                entry.x = u.x;
                entry.y = u.y;
                entry.isIdle = isIdle;
            }
            idleCandidates.push(entry);
        }

        const plan = planLivingCityRaid({
            personality: this.personality,
            season: snapshot.currentSeason,
            peacefulMode: false,
            gameTime: snapshot.gameTime,
            treatyLength: snapshot.treatyLength,
            baseUnderThreat,
            aiBase: { x: this.baseX, y: this.baseY },
            playerCapital: playerTC ? { x: playerTC.x, y: playerTC.y } : null,
            totalMilitaryCount: this.myMilitaryCache.length,
            idleMilitaryCandidates: idleCandidates,
            activeConvoys: logistics?.getActiveCartSnapshots?.() ?? [],
            settlements: districtSystem?.getRealmOverview?.().settlements ?? [],
            districts: districtSystem?.getDistricts?.() ?? [],
        });

        if (!plan) return null;

        const squad = this.raidSquadScratch;
        squad.length = 0;
        for (let i = 0; i < plan.squadIndices.length; i++) {
            const u = this.myMilitaryCache[plan.squadIndices[i]];
            if (u && u.active !== false && ((u.getData('hp') as number | undefined) ?? 0) > 0) {
                squad.push(u);
            }
        }
        if (squad.length === 0) return null;

        for (const u of squad) {
            u.setData('stance', UnitStance.AGGRESSIVE);
        }

        const unitSystem = this.context.systems.getUnitSystem();
        if (plan.kind === 'convoy') {
            unitSystem.commandAttackMove(
                squad as unknown as Phaser.GameObjects.GameObject[],
                new Phaser.Math.Vector2(plan.x, plan.y),
            );
        } else {
            const targetBuilding = this.findNearestPlayerBuildingNear(plan.x, plan.y, RAID_BUILDING_SEARCH_RADIUS, buildings);
            if (targetBuilding) {
                unitSystem.commandAttack(squad as unknown as Phaser.GameObjects.GameObject[], targetBuilding);
            } else {
                unitSystem.commandAttackMove(
                    squad as unknown as Phaser.GameObjects.GameObject[],
                    new Phaser.Math.Vector2(plan.x, plan.y),
                );
            }
        }

        const feedback = this.context.systems.getFeedbackSystem?.();
        const alertMsg = plan.kind === 'convoy'
            ? 'Enemy raiders spotted moving to intercept a supply convoy!'
            : `Enemy raiders advancing on ${plan.targetLabel}!`;
        feedback?.addNotification?.(alertMsg, 'warning', 4500);

        this.nextRaidTime = time + plan.cooldownMs;
        this.raidActiveUntil = time + 30_000;
        return plan;
    }

    private isBaseUnderThreat(radius: number): boolean {
        const radiusSq = radius * radius;
        for (const u of this.enemyUnitCache) {
            const dx = u.x - this.baseX;
            const dy = u.y - this.baseY;
            if (dx * dx + dy * dy < radiusSq) return true;
        }
        return false;
    }

    private findNearestPlayerBuildingNear(
        x: number,
        y: number,
        maxRadius: number,
        worldBuildings?: Phaser.GameObjects.Image[],
    ): Phaser.GameObjects.GameObject | null {
        const buildings = worldBuildings ?? (this.context.entities.getBuildings().getChildren() as Phaser.GameObjects.Image[]);
        let best: Phaser.GameObjects.Image | null = null;
        let bestDistSq = maxRadius * maxRadius;
        for (const b of buildings) {
            if (!b || b.active === false) continue;
            if (b.getData('owner') !== 0) continue;
            if (((b.getData('hp') as number | undefined) ?? 0) <= 0) continue;
            const dx = b.x - x;
            const dy = b.y - y;
            const distSq = dx * dx + dy * dy;
            if (distSq < bestDistSq) {
                bestDistSq = distSq;
                best = b;
            }
        }
        return best;
    }

    // ─── Utility ───────────────────────────────────────────────────────────
    private canAfford(cost: { wood: number; food: number; gold: number }): boolean {
        return this.resources.wood >= cost.wood &&
            this.resources.food >= cost.food &&
            this.resources.gold >= cost.gold;
    }
    // ─── Research ─────────────────────────────────────────────────────
    /** Start the next available research for AI (owner=1). Called on age
     *  advancement and periodically in the economy tick so the AI chains
     *  techs without waiting for a new age. */
    private tryResearchTech(): void {
        const rm = this.context.systems.getResearchManager();
        if (!rm || rm.getActive(1)) return; // Already researching

        // Priority: highest-age techs first among unlocked ages (City-State → Town → Village)
        const currentAgeIdx = RESEARCH_AGE_ORDER.indexOf(this.aiCurrentAge);
        if (currentAgeIdx < 0) return;
        for (let ageIdx = currentAgeIdx; ageIdx < RESEARCH_AGE_ORDER.length; ageIdx++) {
            const age = RESEARCH_AGE_ORDER[ageIdx];

            for (const def of ALL_TECH_DEFS) {
                if (def.requiredAge !== age || rm.isCompleted(1, def.id)) continue;
                // Check AI can afford it
                if (this.resources.wood >= def.cost.wood &&
                    this.resources.food >= def.cost.food &&
                    this.resources.gold >= def.cost.gold) {
                    const result = rm.tryStart(
                        1, def.id, this.aiCurrentAge, def.hostBuildingTypes[0], null, this.resources
                    );
                    if (result.ok) return;
                }
            }
        }
    }

    public getDebugInfo(): string {
        return `${PERSONALITY_NAMES[this.personality]} (${this.personality}) | Age: ${this.aiCurrentAge} | Units: ${this.myMilitaryCache.length} | Resources: W${this.resources.wood} F${this.resources.food} G${this.resources.gold}`;
    }

    // ─── Save/Load ───────────────────────────────────────────────────
    public serializeState(): SerializedAIState {
        return {
            personality: this.personality,
            currentAge: this.aiCurrentAge,
            ageProgress: this.aiAgeProgress,
            resources: { ...this.resources },
            baseX: this.baseX,
            baseY: this.baseY,
            buildIndex: this.buildIndex,
            selectedBlueprint: this.selectedBlueprint.map(item => ({ ...item })),
            nextAttackTime: this.nextAttackTime,
            lastEconomyTick: this.lastEconomyTick,
            lastBuildTick: this.lastBuildTick,
            lastRecruitTick: this.lastRecruitTick,
            lastDefenseTick: this.lastDefenseTick,
            lastThreatCheck: this.lastThreatCheck,
            lastAttackTick: this.lastAttackTick,
            lastTauntTime: this.lastTauntTime,
            hasSpawnedStartingForest: this.hasSpawnedStartingForest,
            personalityBonusBuildings: this.personalityBonusBuildings,
            aiCurrentAge: this.aiCurrentAge,
            aiAgeProgress: this.aiAgeProgress,
            aiIsAdvancing: this.aiIsAdvancing,
        };
    }

    public restoreState(state: SerializedAIState): void {
        this.personality = state.personality as AIPersonality;
        this.aiCurrentAge = state.aiCurrentAge ?? state.currentAge;
        this.aiAgeProgress = state.aiAgeProgress ?? state.ageProgress;
        this.resources = { ...state.resources };
        this.baseX = state.baseX;
        this.baseY = state.baseY;
        this.buildIndex = state.buildIndex;
        this.selectedBlueprint = state.selectedBlueprint?.map(item => ({ ...item })) ?? this.selectedBlueprint;
        this.nextAttackTime = state.nextAttackTime ?? 0;
        this.lastEconomyTick = state.lastEconomyTick ?? 0;
        this.lastBuildTick = state.lastBuildTick ?? 0;
        this.lastRecruitTick = state.lastRecruitTick ?? 0;
        this.lastDefenseTick = state.lastDefenseTick ?? 0;
        this.lastThreatCheck = state.lastThreatCheck ?? 0;
        this.lastAttackTick = state.lastAttackTick ?? 0;
        this.lastTauntTime = state.lastTauntTime ?? 0;
        this.hasSpawnedStartingForest = state.hasSpawnedStartingForest ?? false;
        this.personalityBonusBuildings = state.personalityBonusBuildings ?? 0;
        this.aiIsAdvancing = state.aiIsAdvancing ?? false;
        this.applyPersonality();

        // Reconnect serialized build slots to the newly respawned Phaser objects.
        this.buildings = new Array(this.selectedBlueprint.length).fill(null);
        const candidates = this.context.entities.getBuildings().getChildren().filter(
            building => building.getData('owner') === 1 && building.getData('hp') > 0
        );
        const used = new Set<Phaser.GameObjects.GameObject>();
        for (let index = 0; index < this.selectedBlueprint.length; index++) {
            const item = this.selectedBlueprint[index];
            const expectedX = this.baseX + item.x;
            const expectedY = this.baseY + item.y;
            let best: Phaser.GameObjects.GameObject | null = null;
            let bestDistSq = 120 * 120;
            for (const building of candidates) {
                if (used.has(building)) continue;
                const bImage = building as Phaser.GameObjects.Image;
                const type = (bImage.getData('def') as BuildingDef | undefined)?.type;
                if (type !== item.type) continue;
                const dx = bImage.x - expectedX;
                const dy = bImage.y - expectedY;
                const distSq = dx * dx + dy * dy;
                if (distSq <= bestDistSq) {
                    best = bImage;
                    bestDistSq = distSq;
                }
            }
            if (best) {
                this.buildings[index] = best;
                used.add(best);
            }
        }

        // Continue from the first missing blueprint slot after all restored slots.
        let highestBuilt = -1;
        for (let index = 0; index < this.buildings.length; index++) {
            if (this.buildings[index]) highestBuilt = index;
        }
        this.buildIndex = Math.max(0, Math.min(this.selectedBlueprint.length - 1, Math.max(this.buildIndex, highestBuilt + 1)));
    }
}
