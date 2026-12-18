function adaptTestContext(ctx: GameContext<MainScene>): GameContext<MainScene> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rawScene = ctx.scene as any;
    const state = typeof ctx.state?.getSnapshot === 'function' ? ctx.state : ({
        getSnapshot: () => ({
            resources: rawScene?.resources ?? { wood: 0, food: 0, gold: 0 },
            population: rawScene?.population ?? 0,
            maxPopulation: rawScene?.maxPopulation ?? 0,
            happiness: rawScene?.happiness ?? 50,
            taxRate: rawScene?.taxRate ?? 0,
            peacefulMode: rawScene?.peacefulMode ?? false,
            treatyLength: rawScene?.treatyLength ?? 0,
            dominanceProgress: rawScene?.dominanceProgress ?? 0,
            playerTerritoryPercent: rawScene?.playerTerritoryPercent ?? 0,
            faction: rawScene?.faction,
            enemyFaction: rawScene?.enemyFaction,
            mapMode: rawScene?.mapMode,
            bloomIntensity: rawScene?.bloomIntensity,
            currentAge: rawScene?.currentAge,
            ageProgress: rawScene?.ageProgress,
            nextAge: rawScene?.nextAge,
            gameResult: rawScene?.gameResult,
            victoryType: rawScene?.victoryType,
            mapSeed: rawScene?.mapSeed,
            gameSpeed: rawScene?.gameSpeed,
            gameTime: rawScene?.gameTime ?? 0,
            currentSeason: rawScene?.currentSeason,
        }),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        addResources: (partial: any) => {
            if (rawScene?.gameState?.addResources) {
                rawScene.gameState.addResources(partial);
            } else if (rawScene?.resources) {
                if (partial.wood) rawScene.resources.wood = (rawScene.resources.wood ?? 0) + partial.wood;
                if (partial.food) rawScene.resources.food = (rawScene.resources.food ?? 0) + partial.food;
                if (partial.gold) rawScene.resources.gold = (rawScene.resources.gold ?? 0) + partial.gold;
            }
        },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        spendResources: (partial: any) => {
            if (rawScene?.gameState?.spendResources) {
                return rawScene.gameState.spendResources(partial);
            } else if (rawScene?.resources) {
                if (partial.wood) rawScene.resources.wood -= partial.wood;
                if (partial.food) rawScene.resources.food -= partial.food;
                if (partial.gold) rawScene.resources.gold -= partial.gold;
            }
            return true;
        },
        setHappiness: (val: number) => {
            if (rawScene?.gameState?.setHappiness) {
                rawScene.gameState.setHappiness(val);
            } else if (rawScene) {
                rawScene.happiness = val;
            }
        },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        setResources: (val: any) => {
            if (rawScene?.gameState?.setResources) {
                rawScene.gameState.setResources(val);
            } else if (rawScene) {
                rawScene.resources = val;
            }
        },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);

    const entities = typeof ctx.entities?.getBuildings === 'function' ? ctx.entities : ({
        getBuildings: () => rawScene?.buildings,
        getUnits: () => rawScene?.units,
        getTreeSpatialHash: () => rawScene?.treeSpatialHash,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);

    const systems = typeof ctx.systems?.getVillagerSystem === 'function' ? ctx.systems : ({
        getResearchManager: () => rawScene?.researchManager,
        getEnemyAI: () => rawScene?.enemyAI,
        getFeedbackSystem: () => rawScene?.feedbackSystem,
        getVillagerSystem: () => rawScene?.villagerSystem,
        getAnimalSystem: () => rawScene?.animalSystem,
        getAtmosphericSystem: () => rawScene?.atmosphericSystem,
        getUnitSystem: () => rawScene?.unitSystem,
        getInputManager: () => rawScene?.inputManager,
        getLogisticsCartSystem: () => rawScene?.systems?.logisticsCartSystem ?? rawScene?.logisticsCartSystem,
        getEmergentDistrictSystem: () => rawScene?.systems?.emergentDistrictSystem ?? rawScene?.emergentDistrictSystem,
        getTerrainSystem: () => rawScene?.systems?.terrainSystem ?? rawScene?.terrainSystem,
        getAmbientSystem: () => rawScene?.systems?.ambientSystem ?? rawScene?.ambientSystem,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);

    const events = typeof ctx.events?.emit === 'function' ? ctx.events : (rawScene?.events ?? { emit: () => {} });

    return {
        state,
        entities,
        systems,
        events,
        scene: ctx.scene,
    };
}

import { countQueuedByType, isTrainBlocked, TRAIN_QUEUE_LIMIT, UNIT_TRAIN_TIME_MS, type TrainJob } from './TrainingQueue';
import Phaser from 'phaser';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { BuildingType, BuildingDef, UnitState, GameStats, ResourceRates, VillagerData, AnimalData, BuildingProduction, WorkforceStats, StorageStats, SelectedBuildingInfo, type MarketTradeRequest, type ProductionChainStatus, type ProductionChainSummary } from '../../types';
import { EVENTS, VILLAGER_BUILDING_UPKEEP, POPULATION_FOOD_COST, GOLD_MINE_SEARCH_RADIUS, TRADE_INCOME, CATHEDRAL_TRADE_BONUS_MULTIPLIER, FACTION_BONUSES, MARKET_TRADE_AMOUNT } from '../../constants';
import { HouseholdWorkforceModel } from '../runtime/HouseholdWorkforceModel';
import { calculateSettlementStorage, getBuildingStorageContribution } from '../runtime/SettlementStorageModel';
import {
    findSettlementAt,
    resolveSelectedBuildingContext,
    sampleAdjacentRoadTier,
} from '../runtime/SelectedBuildingContextModel';
import {
    evaluateMarketExchangeQuote,
    formatMarketExchangeCue,
    type MarketExchangeQuote,
    type MarketExchangeResource,
} from '../runtime/MarketExchangeModel';
import {
    evaluateReconstructionPace,
    hasActiveCraftedGoodsChain,
} from '../runtime/CivicReconstructionModel';

const MIN_IDLE_WORKER_RESERVE = 2;
const FARM_BASE_FOOD_PER_TICK = 5;
const PRODUCTION_HISTORY_TICKS = 10;
const CHAIN_ALERT_COOLDOWN_MS = 20_000;
const SCENE_SHUTDOWN_EVENT = Phaser.Scenes?.Events?.SHUTDOWN ?? 'shutdown';

type WorkforceBuildingEntry = { type: BuildingType; owner?: number; active?: boolean };
type RoadTierTerrainLike = {
    getRoadTierAt?: (wx: number, wy: number) => number;
    emergentRoads?: { getRoadTierAt?: (wx: number, wy: number) => number };
};

export class EconomySystem {
    private readonly context: GameContext<MainScene>;
    private lastRates: ResourceRates = { wood: 0, food: 0, gold: 0, foodConsumption: 0 };
    private depositedSinceLastTick = { wood: 0, food: 0, gold: 0 };
    private lastHappinessChange: number = 0;
    private lastHappinessWarning: number = 0;
    private lastEnemyCheck: number = 0;
    private lastCivilianPanicNotice: number = -Infinity;
    private previousChainStatus = new Map<string, ProductionChainStatus>();
    private chainAlertCooldownUntil = new Map<string, number>();
    // Per-building production attribution. `history` holds exactly one entry per
    // economy tick (the last PRODUCTION_HISTORY_TICKS ticks), so `perTick` is a
    // true per-tick rate that the selected-building panel can expose and a
    // journey can assert against simulated deposits over the same window.
    private buildingProduction = new Map<Phaser.GameObjects.GameObject, {
        resource: 'wood' | 'food' | 'gold';
        perTick: number;
        sum: number;
        history: number[];
    }>();
    private pendingProduction = new Map<Phaser.GameObjects.GameObject, {
        resource: 'wood' | 'food' | 'gold';
        amount: number;
    }>();
    private workforceModel = new HouseholdWorkforceModel();
    private recentMilitaryCasualties = 0;
    private lastPlayerMilitaryCount: number | null = null;
    private lastEconomyTickGameTime: number | null = null;
    private migrationAccumulator = 0;
    private growthThrottleToggle = false;
    private destroyed = false;

    // Reusable scratch buffers & pools to eliminate 1 Hz / per-deposit GC churn
    private readonly houseScratch: Phaser.GameObjects.Rectangle[] = [];
    private readonly vacantBuildingsScratch: Phaser.GameObjects.Image[] = [];
    private readonly playerTCsScratch: Phaser.GameObjects.Image[] = [];
    private readonly playerBarracksScratch: Phaser.GameObjects.Image[] = [];
    private readonly playerBonfiresScratch: Phaser.GameObjects.Rectangle[] = [];
    private readonly idleVillagerScratch: VillagerData[] = [];
    private readonly nearbyAnimalsScratch: AnimalData[] = [];
    private readonly workforceBuildingPool: WorkforceBuildingEntry[] = [];
    private readonly workforceBuildingsScratch: WorkforceBuildingEntry[] = [];
    private readonly marketScratch: Array<Phaser.GameObjects.Image & { x: number; y: number }> = [];
    private activeTerrainForRoadSample?: RoadTierTerrainLike;
    private readonly boundGetRoadTierAt = (rx: number, ry: number): number => {
        const terrain = this.activeTerrainForRoadSample;
        if (!terrain) return 0;
        if (typeof terrain.getRoadTierAt === 'function') {
            return terrain.getRoadTierAt(rx, ry);
        }
        return terrain.emergentRoads?.getRoadTierAt?.(rx, ry) ?? 0;
    };

    constructor(ctx: GameContext<MainScene> | MainScene) {
        this.context = normalizeGameContext(ctx) as GameContext<MainScene>;
        if (!this.context.state?.getSnapshot || !this.context.entities?.getBuildings) {
            this.context = adaptTestContext(this.context);
        }
        this.context.events?.once?.(SCENE_SHUTDOWN_EVENT, this.destroy, this);
    }

    private findFirstPlayerTownCenter(): Phaser.GameObjects.Image | null {
        const children = this.context.entities.getBuildings()?.getChildren?.();
        if (!children) return null;
        for (let i = 0; i < children.length; i++) {
            const b = children[i] as Phaser.GameObjects.Image;
            if (!b || b.active === false) continue;
            if (b.getData('owner') === 0 && b.getData('def')?.type === BuildingType.TOWN_CENTER) {
                return b;
            }
        }
        return null;
    }

    /**
     * Called by VillagerSystem when a villager reaches a dropsite.
     * Deposits carried resources into the owning faction's pool with research
     * and faction multipliers applied.
     */
    public depositResource(
        owner: number,
        type: 'wood' | 'food' | 'gold',
        amount: number,
        sourceBuilding?: Phaser.GameObjects.GameObject,
    ) {
        let finalAmount = amount;

        // Apply research gather multipliers
        if (this.context.systems.getResearchManager()) {
            const snap = this.context.systems.getResearchManager().getSnapshot(owner);
            if (type === 'wood') finalAmount = Math.floor(finalAmount * snap.gatherMult.wood);
            else if (type === 'food') finalAmount = Math.floor(finalAmount * snap.gatherMult.food);
            else if (type === 'gold') finalAmount = Math.floor(finalAmount * snap.gatherMult.gold);
        }
        // Apply faction gather rate bonus (multiplicative with research)
        const gatherFaction = owner === 0 ? this.context.state.getSnapshot().faction : this.context.state.getSnapshot().enemyFaction;
        const gatherMult = FACTION_BONUSES[gatherFaction]?.gatherRateMult ?? 1;
        if (gatherMult !== 1) finalAmount = Math.floor(finalAmount * gatherMult);

        if (owner === 0) {
            this.context.state.addResources({ [type]: finalAmount });
            this.depositedSinceLastTick[type] += finalAmount;
        } else if (owner === 1 && this.context.systems.getEnemyAI()) {
            // EnemyAISystem owns a separate resource pool. Never leak an AI
            // villager deposit into the player's resources.
            this.context.systems.getEnemyAI().resources[type] += finalAmount;
        }

        // Show floating text at player's TC, not at the dropsite which may be
        // a distant resource node. The dropsite building itself is attributed
        // to the per-building production rate.
        if (owner === 0) {
            const label = type.charAt(0).toUpperCase() + type.slice(1);
            const firstTc = this.findFirstPlayerTownCenter();
            if (firstTc) {
                this.context.systems.getFeedbackSystem().showFloatingResource(firstTc.x, firstTc.y, finalAmount, label);
            }

            if (sourceBuilding) {
                this.queueBuildingProduction(sourceBuilding, type, finalAmount);
            }

            // Resource deposits happen between the one-second economy ticks.
            // Publish the new authoritative balance immediately so HUD counters
            // and build affordability cannot lag behind what the player owns.
            this.updateStats();
        }
    }

    public recordMilitaryCasualty(count = 1): void {
        if (!Number.isFinite(count) || count <= 0) return;
        this.recentMilitaryCasualties = Math.round((this.recentMilitaryCasualties + count) * 100) / 100;
    }

    public getRecentMilitaryCasualties(): number {
        return this.recentMilitaryCasualties;
    }

    public setRecentMilitaryCasualties(count: number): void {
        if (!Number.isFinite(count) || count <= 0) {
            this.recentMilitaryCasualties = 0;
            return;
        }
        this.recentMilitaryCasualties = Math.round(count * 100) / 100;
    }

    private spawnArrivingVillager(spawnSource: Phaser.GameObjects.Rectangle, message: string): void {
        const offsetX = Phaser.Math.Between(-30, 30);
        const offsetY = Phaser.Math.Between(-30, 30);
        const spawnX = spawnSource.x + (offsetX >= 0 ? 50 : -50) + offsetX;
        const spawnY = spawnSource.y + (offsetY >= 0 ? 50 : -50) + offsetY;

        this.context.systems.getVillagerSystem().spawnVillager(spawnX, spawnY, 0);
        this.context.events.emit('message', message);
    }

    public tickPopulation() {
        // Only manage Player population (Owner 0)
        // Civil Service: +50% pop growth = lower effective food cost
        const growthMult = this.context.systems.getResearchManager()?.getSnapshot(0).popGrowthMult ?? 1;
        const effectiveFoodCost = Math.round(POPULATION_FOOD_COST / growthMult);
        // Queued Barracks units reserve housing so villager growth cannot starve them of a slot.
        const reservedPop = (this.context.scene as unknown as { getQueuedTrainingPopulation?: () => number }).getQueuedTrainingPopulation?.() ?? 0;
        const snap = this.context.state.getSnapshot();
        if (snap.population + reservedPop < snap.maxPopulation && snap.happiness >= 50) {
            // Food cost gate: must have enough food to grow
            if (snap.resources.food < effectiveFoodCost) return;

            const workforce = this.refreshWorkforceStats();
            // Severe war exhaustion or urban strain throttles settlement growth to every other tick.
            if (workforce.migrationPressure <= -0.45) {
                this.growthThrottleToggle = !this.growthThrottleToggle;
                if (this.growthThrottleToggle) return;
            } else {
                this.growthThrottleToggle = false;
            }

            const allBuildings = this.context.entities.getBuildings().getChildren();
            const houses = this.houseScratch;
            houses.length = 0;
            let firstTc: Phaser.GameObjects.Rectangle | null = null;
            for (let i = 0; i < allBuildings.length; i++) {
                const b = allBuildings[i] as Phaser.GameObjects.Rectangle;
                if (!b || b.active === false) continue;
                if (b.getData('owner') !== 0) continue;
                const bType = b.getData('def')?.type as BuildingType | undefined;
                if (bType === BuildingType.HOUSE) {
                    houses.push(b);
                } else if (bType === BuildingType.TOWN_CENTER && !firstTc) {
                    firstTc = b;
                }
            }

            let spawnSource: Phaser.GameObjects.Rectangle | null = null;
            if (houses.length > 0) {
                spawnSource = houses[Phaser.Math.Between(0, houses.length - 1)];
            } else if (firstTc) {
                spawnSource = firstTc;
            }
            houses.length = 0;

            if (spawnSource) {
                // Subtract food cost for population growth
                this.context.state.spendResources({ food: effectiveFoodCost });
                this.spawnArrivingVillager(spawnSource, "A new peasant has arrived.");

                // Sustained prosperity (ample housing, food reserves, high morale) draws bonus immigrants.
                if (workforce.migrationPressure >= 0.35) {
                    this.migrationAccumulator += workforce.migrationPressure;
                    if (this.migrationAccumulator >= 1.0) {
                        const afterSnap = this.context.state.getSnapshot();
                        const effectivePop = Math.max(afterSnap.population, snap.population + 1);
                        if (effectivePop + reservedPop < afterSnap.maxPopulation && afterSnap.resources.food >= effectiveFoodCost) {
                            this.context.state.spendResources({ food: effectiveFoodCost });
                            this.spawnArrivingVillager(spawnSource, "Prosperity draws a new settler to your town.");
                            this.migrationAccumulator = Math.max(0, Math.round((this.migrationAccumulator - 1.0) * 100) / 100);
                        }
                    }
                } else {
                    this.migrationAccumulator = Math.max(0, Math.round((this.migrationAccumulator - 0.15) * 100) / 100);
                }
            }
        }
    }

    public assignJobs() {
        if (this.destroyed) return;
        // Player economy owns player worker assignment. EnemyAISystem uses its
        // own abstract economy and must not compete for this worker pipeline.
        const allBuildings = this.context.entities.getBuildings().getChildren();
        const vacantBuildings = this.vacantBuildingsScratch;
        const playerTCs = this.playerTCsScratch;
        const playerBonfires = this.playerBonfiresScratch;
        vacantBuildings.length = 0;
        playerTCs.length = 0;
        playerBonfires.length = 0;

        for (let i = 0; i < allBuildings.length; i++) {
            const b = allBuildings[i];
            if (!b || b.active === false) continue;
            if (b.getData('owner') !== 0) continue;
            const def = b.getData('def') as BuildingDef | undefined;
            if (!def) continue;
            if (def.workerNeeds && !b.getData('assignedWorker')) {
                vacantBuildings.push(b as Phaser.GameObjects.Image);
            }
            if (def.type === BuildingType.TOWN_CENTER) {
                playerTCs.push(b as Phaser.GameObjects.Image);
            } else if (def.type === BuildingType.BONFIRE) {
                playerBonfires.push(b as Phaser.GameObjects.Rectangle);
            }
        }

        const villagerSystem = this.context.systems.getVillagerSystem();
        const idleScratch = this.idleVillagerScratch;
        idleScratch.length = 0;

        if (vacantBuildings.length > 0 || playerTCs.length > 0) {
            const idleSource = villagerSystem.getIdleVillagers(0);
            for (let i = 0; i < idleSource.length; i++) {
                idleScratch.push(idleSource[i]);
            }
        }

        for (let i = 0; i < vacantBuildings.length; i++) {
            if (idleScratch.length === 0) break;
            const b = vacantBuildings[i];

            let closestWorker: VillagerData | null = null;
            let closestIdx = -1;
            let minDistSq = Infinity;

            for (let j = 0; j < idleScratch.length; j++) {
                const villager = idleScratch[j];
                const dx = villager.x - b.x;
                const dy = villager.y - b.y;
                const distSq = dx * dx + dy * dy;
                if (distSq < minDistSq) {
                    minDistSq = distSq;
                    closestWorker = villager;
                    closestIdx = j;
                }
            }

            if (closestWorker && closestIdx >= 0) {
                // O(1) swap-remove avoids repeated getIdleVillagers() scans and splice shifts
                const lastIdx = idleScratch.length - 1;
                if (closestIdx !== lastIdx) {
                    idleScratch[closestIdx] = idleScratch[lastIdx];
                }
                idleScratch.pop();
                b.setData('assignedWorker', closestWorker);
                villagerSystem.assignJob(closestWorker, b);
            }
        }

        // Gold is opportunistic work, not a mandatory job. Keep a small pool
        // of idle player workers available so newly-built farms/lumber camps
        // can actually acquire labor instead of every starting peasant being
        // permanently claimed by the guaranteed nearby gold mines.
        if (idleScratch.length > MIN_IDLE_WORKER_RESERVE && playerTCs.length > 0) {
            const maxMineDistSq = (GOLD_MINE_SEARCH_RADIUS * 1.5) * (GOLD_MINE_SEARCH_RADIUS * 1.5);
            const treeHash = this.context.entities.getTreeSpatialHash();

            for (let t = 0; t < playerTCs.length; t++) {
                const tc = playerTCs[t];
                const nearbyMines = treeHash.query(tc.x, tc.y, GOLD_MINE_SEARCH_RADIUS) as Phaser.GameObjects.Image[];

                for (let m = 0; m < nearbyMines.length; m++) {
                    if (idleScratch.length <= MIN_IDLE_WORKER_RESERVE) break;
                    const mine = nearbyMines[m];
                    if (!mine.getData('isGoldMine') || mine.getData('isDepleted') || !mine.active || mine.getData('assignedWorker')) {
                        continue;
                    }

                    let bestVillager: VillagerData | null = null;
                    let bestDistSq = Infinity;
                    let bestIdx = -1;
                    for (let i = 0; i < idleScratch.length; i++) {
                        const v = idleScratch[i];
                        if (v.owner !== 0) continue;
                        const dx = v.x - mine.x;
                        const dy = v.y - mine.y;
                        const dSq = dx * dx + dy * dy;
                        if (dSq < bestDistSq) {
                            bestDistSq = dSq;
                            bestVillager = v;
                            bestIdx = i;
                        }
                    }

                    if (bestVillager && bestIdx >= 0 && bestDistSq < maxMineDistSq) {
                        const lastIdx = idleScratch.length - 1;
                        if (bestIdx !== lastIdx) {
                            idleScratch[bestIdx] = idleScratch[lastIdx];
                        }
                        idleScratch.pop();
                        villagerSystem.assignJob(bestVillager, mine);
                    }
                }
            }
        }

        // Rally remaining idle player villagers near their closest bonfire
        if (playerBonfires.length > 0) {
            const allVillagers = villagerSystem.getAllVillagers();
            for (let i = 0; i < allVillagers.length; i++) {
                const villager = allVillagers[i];
                if (villager.owner !== 0 || villager.state !== UnitState.IDLE || villager.jobBuilding || villager.rallyPoint) {
                    continue;
                }
                let closestBonfire = playerBonfires[0];
                let minDistSq = Infinity;
                for (let b = 0; b < playerBonfires.length; b++) {
                    const bonfire = playerBonfires[b];
                    const dx = bonfire.x - villager.x;
                    const dy = bonfire.y - villager.y;
                    const dSq = dx * dx + dy * dy;
                    if (dSq < minDistSq) {
                        minDistSq = dSq;
                        closestBonfire = bonfire;
                    }
                }
                if (minDistSq > 10000) {
                    const angle = Math.random() * Math.PI * 2;
                    const r = Math.random() * 60 + 40;
                    const destX = closestBonfire.x + Math.cos(angle) * r;
                    const destY = closestBonfire.y + Math.sin(angle) * r;
                    villagerSystem.sendToRallyPoint(villager, destX, destY);
                    villager.rallyPoint = { x: destX, y: destY };
                }
            }
        }
    }

    public tickEconomy() {
        if (this.destroyed) return;
        // Track rolling player military casualties across ticks (ignoring save/reload clock jumps).
        const currentMilitary = this.countPlayerMilitaryUnits();
        const snap = this.context.state.getSnapshot();
        const tickTime = snap.gameTime ?? 0;
        const clockJumped = this.lastEconomyTickGameTime !== null
            && (tickTime < this.lastEconomyTickGameTime || tickTime - this.lastEconomyTickGameTime > 15000);
        if (!clockJumped && this.lastPlayerMilitaryCount !== null && currentMilitary < this.lastPlayerMilitaryCount) {
            this.recordMilitaryCasualty(this.lastPlayerMilitaryCount - currentMilitary);
        }
        this.lastPlayerMilitaryCount = currentMilitary;
        this.lastEconomyTickGameTime = tickTime;

        const isLowHappiness = snap.happiness < 50;
        const efficiency = isLowHappiness ? 0.5 : 1.0;
        const taxGoldPerPop = snap.taxRate;

        let foodGen = 0;
        let woodGen = 0;

        // Base Commerce for Player
        let goldGen = Math.floor((snap.population * (0.5 + taxGoldPerPop)) * efficiency);

        // Faction passive gold bonus (e.g., Carthage +1 gold/tick)
        const factionBonus = FACTION_BONUSES[snap.faction];
        if (factionBonus?.goldPerTick) {
            goldGen += factionBonus.goldPerTick;
        }

        // Single pass over all buildings: production, upkeep, trade/cathedral flags,
        // TC anchors, Barracks queues, and workforce/storage building list.
        const allBuildings = this.context.entities.getBuildings().getChildren();
        const playerBuildingsForWorkforce = this.workforceBuildingsScratch;
        const pool = this.workforceBuildingPool;
        const playerTCs = this.playerTCsScratch;
        const playerBarracks = this.playerBarracksScratch;
        playerBuildingsForWorkforce.length = 0;
        playerTCs.length = 0;
        playerBarracks.length = 0;
        let workforceCount = 0;
        let playerHasMarket = false;
        let aiHasMarket = false;
        let playerHasCathedral = false;
        let upkeepFood = 0;
        let upkeepGold = 0;

        for (let i = 0; i < allBuildings.length; i++) {
            const b = allBuildings[i] as Phaser.GameObjects.Image;
            if (!b || b.active === false) continue;
            const owner = b.getData('owner');
            const def = b.getData('def') as BuildingDef | undefined;

            if (owner === 1) {
                if (def?.type === BuildingType.MARKET) aiHasMarket = true;
                continue;
            }
            // STRICT OWNERSHIP CHECK: Only process PLAYER buildings for player economy
            if (owner !== 0 || !def) continue;

            if (b.active && def.type) {
                let entry = pool[workforceCount];
                if (!entry) {
                    entry = { type: def.type, owner: 0, active: true };
                    pool[workforceCount] = entry;
                } else {
                    entry.type = def.type;
                    entry.owner = 0;
                    entry.active = true;
                }
                playerBuildingsForWorkforce[workforceCount] = entry;
                workforceCount++;
            }
            if (def.type === BuildingType.MARKET) playerHasMarket = true;
            else if (def.type === BuildingType.CATHEDRAL) playerHasCathedral = true;
            else if (def.type === BuildingType.TOWN_CENTER) playerTCs.push(b);
            else if (def.type === BuildingType.BARRACKS) playerBarracks.push(b);

            const upkeep = VILLAGER_BUILDING_UPKEEP[def.type];
            if (upkeep) {
                if (upkeep.food) upkeepFood += upkeep.food;
                if (upkeep.gold) upkeepGold += upkeep.gold;
            }

            const visual = (b as unknown as { visual?: Phaser.GameObjects.Container }).visual;
            const vacantIcon = visual?.getData('vacantIcon') as Phaser.GameObjects.Text;
            const noResIcon = visual?.getData('noResIcon') as Phaser.GameObjects.Text;

            let isWorking = true;

            if (def.workerNeeds) {
                const worker = b.getData('assignedWorker') as VillagerData | null;
                const hasAssignedWorker = !!(worker && worker.jobBuilding === b);
                if (vacantIcon) vacantIcon.visible = !hasAssignedWorker;

                // Assignment and production are different concepts: a worker
                // walking to the site occupies the job, but does not produce yet.
                if (!hasAssignedWorker || !worker ||
                    (worker.state !== UnitState.WORKING && worker.state !== UnitState.GATHERING && worker.state !== UnitState.CARRYING)) {
                    isWorking = false;
                }
            }

            // Town Center: commerce hub generates passive gold
            if (def.type === BuildingType.TOWN_CENTER) {
                const townGold = Math.floor(2 * efficiency);
                goldGen += townGold;
                this.queueBuildingProduction(b, 'gold', townGold);
                isWorking = true;
            }

            if (isWorking) {
                // Farm terrain affinity: passive bonus per working farm scaled by terrain yield.
                // Keep the baseline above the modest opening-village consumption so a staffed
                // farm has an immediately visible positive effect before its carry deposit lands.
                if (def.type === BuildingType.FARM) {
                    const terrainYield = b.getData('terrainYield') as number ?? 1.0;
                    // Food production is deliberately NOT scaled by happiness
                    // `efficiency`. Penalizing food during a happiness crisis
                    // creates a self-reinforcing food spiral (unhappy → less
                    // food → starvation → more unhappiness). Food needs the
                    // physical yield only; happiness throttles gold/tax/trade.
                    const farmFood = Math.floor(terrainYield * FARM_BASE_FOOD_PER_TICK * 1);
                    foodGen += farmFood;
                    this.queueBuildingProduction(b, 'food', farmFood);
                }

                // Hunter's Lodge: passive food from nearby animals (hunting mechanic preserved)
                if (def.type === BuildingType.HUNTERS_LODGE && def.effectRadius) {
                    const animals = this.context.systems.getAnimalSystem().getAnimals();
                    const radiusSq = def.effectRadius * def.effectRadius;
                    const nearbyAnimals = this.nearbyAnimalsScratch;
                    nearbyAnimals.length = 0;
                    let nearest: AnimalData | null = null;
                    let nearestDistSq = Infinity;

                    for (let a = 0; a < animals.length; a++) {
                        const animal = animals[a];
                        if (animal.hp !== undefined && animal.hp <= 0) continue;
                        const dx = animal.x - b.x;
                        const dy = animal.y - b.y;
                        const dSq = dx * dx + dy * dy;
                        if (dSq < radiusSq) {
                            nearbyAnimals.push(animal);
                            if (dSq < nearestDistSq) {
                                nearestDistSq = dSq;
                                nearest = animal;
                            }
                        }
                    }

                    if (nearest) {
                        // Use species-specific food value from nearest live animal
                        // S6: Food production must NOT be scaled by happiness crisis efficiency
                        // to prevent a self-reinforcing food spiral.
                        const gain = nearest.foodValue || 20;
                        foodGen += gain;
                        this.queueBuildingProduction(b, 'food', gain);
                        if (Math.random() < 0.20) {
                            const victim = nearbyAnimals[Phaser.Math.Between(0, nearbyAnimals.length - 1)];
                            this.context.systems.getAnimalSystem().destroyAnimal(victim);
                            this.context.systems.getFeedbackSystem().showFloatingText(b.x, b.y - 30, "Depleted!", "#ef4444");
                        }
                    }
                    nearbyAnimals.length = 0;
                }

                // Lumber camp: show "no resource" icon when no trees nearby (visual feedback, no passive generation)
                if (def.type === BuildingType.LUMBER_CAMP && def.effectRadius) {
                    const candidates = this.context.entities.getTreeSpatialHash().query(b.x, b.y, def.effectRadius);
                    const radiusSq = def.effectRadius * def.effectRadius;
                    let treesNearby = 0;
                    for (let t = 0; t < candidates.length; t++) {
                        const tree = candidates[t] as Phaser.GameObjects.Image;
                        const dx = tree.x - b.x;
                        const dy = tree.y - b.y;
                        if (dx * dx + dy * dy < radiusSq && !tree.getData('isChopped')) {
                            treesNearby++;
                            break;
                        }
                    }
                    if (noResIcon) noResIcon.visible = (treesNearby === 0);
                }
            }
        }

        const workforce = this.refreshWorkforceStats(currentMilitary, playerBuildingsForWorkforce);

        // Trade income: player earns gold when both sides have a Market and peace/treaty is active
        const isPeaceful = snap.peacefulMode || snap.gameTime < snap.treatyLength;
        const tradeMult = playerHasCathedral ? CATHEDRAL_TRADE_BONUS_MULTIPLIER : 1;
        const tradeGold = (playerHasMarket && aiHasMarket && isPeaceful) ? TRADE_INCOME * tradeMult : 0;
        goldGen += tradeGold;

        // Short production chains (Provisions & Crafted Goods) and thriving emergent
        // districts reward connected, secured urban quarters with bounded bonuses.
        const chainSummary = this.context.systems.getLogisticsCartSystem?.()?.getProductionChains?.(0);
        if (chainSummary) {
            foodGen += chainSummary.foodBonusPerTick;
            goldGen += chainSummary.goldBonusPerTick;
            this.processProductionChainAlerts(chainSummary, tickTime);
        }
        const districtSystem = this.context.systems.getEmergentDistrictSystem?.();
        const districtBonuses = districtSystem?.getDistrictBonuses?.();
        if (districtBonuses) {
            woodGen += districtBonuses.woodBonusPerTick;
            foodGen += districtBonuses.foodBonusPerTick;
            goldGen += districtBonuses.goldBonusPerTick;
        }
        const realmBonuses = districtSystem?.getRealmBonuses?.();
        if (realmBonuses) {
            woodGen += realmBonuses.woodBonusPerTick;
            foodGen += realmBonuses.foodBonusPerTick;
            goldGen += realmBonuses.goldBonusPerTick;
        }
        // Armaments logistics, thriving Military Quarters, and supplied Border Forts accelerate Barracks training.
        const combinedTrainBonus =
            Math.max(0, (chainSummary?.trainingSpeedMultiplier ?? 1) - 1)
            + Math.max(0, (districtBonuses?.trainingSpeedMultiplier ?? 1) - 1)
            + Math.max(0, (realmBonuses?.trainingSpeedMultiplier ?? 1) - 1);
        if (combinedTrainBonus > 0 && playerBarracks.length > 0) {
            const bonusTrainMs = Math.round(1000 * combinedTrainBonus);
            for (let i = 0; i < playerBarracks.length; i++) {
                const queue = playerBarracks[i].getData('trainQueue') as TrainJob[] | undefined;
                if (!Array.isArray(queue) || queue.length === 0) continue;
                if (queue[0].remainingMs > 1) {
                    queue[0].remainingMs = Math.max(1, queue[0].remainingMs - bonusTrainMs);
                }
            }
        }

        // War exhaustion, over-mobilization, and active civilian raid panic dampen urban
        // commerce/tax output without penalizing food production.
        const commerceEfficiency = workforce.commerceEfficiency ?? 1.0;
        if (commerceEfficiency < 1.0 && goldGen > 0) {
            goldGen = Math.floor(goldGen * commerceEfficiency);
        }

        const affectedCivilians = (workforce.panickingCivilians ?? 0) + (workforce.shelteredCivilians ?? 0);
        if ((workforce.civilianPanicRatio ?? 0) >= 0.25 && affectedCivilians >= 3) {
            const noticeCooldownMs = 30_000;
            if (tickTime - this.lastCivilianPanicNotice >= noticeCooldownMs) {
                this.lastCivilianPanicNotice = tickTime;
                this.context.systems.getFeedbackSystem?.()?.addNotification?.(
                    'Civilians fleeing indoors — urban commerce disrupted',
                    'warning',
                    5000,
                );
            }
        }

        // Show floating gold at TC
        if (goldGen > 0 && playerTCs.length > 0) {
            this.context.systems.getFeedbackSystem().showFloatingResource(playerTCs[0].x, playerTCs[0].y, goldGen, 'Gold');
        }

        // Apply research gather multipliers to passive production
        const researchMgr = this.context.systems.getResearchManager?.();
        const researchSnap = researchMgr ? researchMgr.getSnapshot(0) : null;
        if (researchSnap) {
            woodGen = Math.floor(woodGen * researchSnap.gatherMult.wood);
            foodGen = Math.floor(foodGen * researchSnap.gatherMult.food);
        }

        const foodConsumed = snap.population * 1;
        // S6: Compute starvation from pre-clamp deficit, not food === 0
        const rawFoodAfterConsumption = snap.resources.food + foodGen - foodConsumed - upkeepFood;
        const woodDelta = woodGen;
        const foodDelta = Math.max(-snap.resources.food, rawFoodAfterConsumption - snap.resources.food);
        const goldDelta = Math.max(-snap.resources.gold, goldGen - upkeepGold);

        this.context.state.addResources({
            wood: woodDelta,
            food: foodDelta,
            gold: goldDelta,
        });

        // Carried resources are deposited outside the 1s economy tick. Keep
        // production and consumption separate so UI can derive the same net
        // delta that the simulation applies instead of subtracting twice.
        const deposited = this.depositedSinceLastTick;
        this.lastRates = {
            wood: woodGen + deposited.wood,
            food: foodGen + deposited.food,
            gold: goldGen + deposited.gold - upkeepGold,
            foodConsumption: foodConsumed + upkeepFood,
        };
        this.depositedSinceLastTick = { wood: 0, food: 0, gold: 0 };

        // Collapse this tick's deposits and passive generation into one
        // history entry per building so perTick is a true per-tick rate.
        this.flushProductionWindow();

        // ─── Happiness ───
        let happinessChange = 0;
        const isStarving = rawFoodAfterConsumption < 0 && (foodConsumed + upkeepFood) > 0;
        if (isStarving) { happinessChange -= 5; } else { happinessChange += 0; }
        if (snap.population > snap.maxPopulation) { happinessChange -= 2; }
        if (snap.population > snap.maxPopulation * 0.8) { happinessChange -= 1; }
        const taxImpact = [0, 0, -1, -3, -6, -10];
        happinessChange += (taxImpact[snap.taxRate] || 0);
        if ((workforce.warExhaustion ?? 0) >= 0.35) {
            happinessChange -= 1;
        }
        if (!isStarving && chainSummary && chainSummary.happinessBonus > 0) {
            happinessChange += chainSummary.happinessBonus;
        }
        if (!isStarving && districtBonuses && districtBonuses.happinessBonus > 0) {
            happinessChange += districtBonuses.happinessBonus;
        }
        if (!isStarving && realmBonuses && realmBonuses.happinessBonus > 0) {
            happinessChange += realmBonuses.happinessBonus;
        }

        // A fed, uncrowded village can recover from a crisis by forgoing taxes.
        // Keep the existing penalties intact while any pressure remains.
        if (happinessChange === 0 && !isStarving && snap.taxRate === 0) {
            happinessChange = 1;
        }

        // Civil Service: -30% happiness decay (applies to negative changes only)
        const decayMult = researchSnap?.happinessDecayMult ?? 1;
        if (happinessChange < 0) happinessChange = Math.round(happinessChange * decayMult);

        const clampedHappiness = Phaser.Math.Clamp(snap.happiness + happinessChange, 0, 100);
        this.context.state.setHappiness(clampedHappiness);
        this.lastHappinessChange = happinessChange;
        // ─── Feedback Wiring ───
        // Throttle feedback on simulated gameTime (not wall-clock Date.now())
        // so pause/speed scale deterministic, catch-up, and saves replay.
        const now = snap.gameTime;
        if (clampedHappiness < 30 && (this.lastHappinessWarning === 0 || now - this.lastHappinessWarning > 30000)) {
            this.context.systems.getFeedbackSystem().notifyHappinessCritical();
            this.lastHappinessWarning = now === 0 ? 0.001 : now;
        } else if (isStarving && (this.lastHappinessWarning === 0 || now - this.lastHappinessWarning > 10000)) {
            this.context.systems.getFeedbackSystem().notifyHappinessCritical();
            this.lastHappinessWarning = now === 0 ? 0.001 : now;
        }

        // Enemy approaching detection (throttled to every 5s)
        if (now - this.lastEnemyCheck > 5000) {
            this.lastEnemyCheck = now;
            this.detectEnemyApproaching(playerTCs);
        }

        // Gradually recover from recent military casualty shock (~12s per casualty).
        if (this.recentMilitaryCasualties > 0) {
            this.recentMilitaryCasualties = Math.max(0, Math.round((this.recentMilitaryCasualties - 0.08) * 100) / 100);
        }

        this.updateStats({ playerBuildings: playerBuildingsForWorkforce, militaryPersonnel: currentMilitary, workforce });
    }

    /**
     * Check for enemy units within 500px of any player Town Center.
     */
    private detectEnemyApproaching(precomputedPlayerTCs?: Phaser.GameObjects.Image[]) {
        const playerTCs = precomputedPlayerTCs ?? (this.context.entities.getBuildings().getChildren().filter((b) =>
            b.getData('def').type === BuildingType.TOWN_CENTER && b.getData('owner') === 0
        ) as Phaser.GameObjects.Image[]);
        if (playerTCs.length === 0) return;

        const units = this.context.entities.getUnits().getChildren();
        for (let i = 0; i < units.length; i++) {
            const u = units[i] as Phaser.GameObjects.Image;
            const owner = u.getData('owner') as number;
            if (owner === 0 || owner < 0) continue;
            const hp = u.getData('hp') as number;
            if (hp <= 0) continue;

            for (let t = 0; t < playerTCs.length; t++) {
                const tc = playerTCs[t];
                const dx = u.x - tc.x;
                const dy = u.y - tc.y;
                if (dx * dx + dy * dy < 250000) {
                    this.context.systems.getFeedbackSystem().notifyEnemyApproaching();
                    return; // one notification per check cycle
                }
            }
        }
    }

    /**
     * Record a building's contribution for the economy tick currently in flight.
     * Called both from passive generation inside tickEconomy and from carried
     * deposits that land between ticks; the window itself only advances in
     * flushProductionWindow, so a busy camp with twenty deposits per second does
     * not smear its rate across twenty history slots.
     */
    private queueBuildingProduction(building: Phaser.GameObjects.GameObject, resource: 'wood' | 'food' | 'gold', amount: number) {
        if (amount <= 0) return;
        const pending = this.pendingProduction.get(building);
        if (pending) pending.amount += amount;
        else this.pendingProduction.set(building, { resource, amount });
    }

    /** Advance every attributed building by exactly one tick, including silent ones. */
    private flushProductionWindow() {
        for (const [building, attributed] of this.pendingProduction) {
            if (!building.active) { this.pendingProduction.delete(building); continue; }
            const entry = this.buildingProduction.get(building) ?? {
                resource: attributed.resource,
                perTick: 0,
                sum: 0,
                history: [],
            };
            // A building only ever yields one resource; a foreign attribution
            // means the slot was reused, so restart the window instead of
            // averaging two different resources together.
            if (entry.resource !== attributed.resource) {
                entry.resource = attributed.resource;
                entry.sum = 0;
                entry.history.length = 0;
            }
            entry.history.push(attributed.amount);
            entry.sum += attributed.amount;
            if (entry.history.length > PRODUCTION_HISTORY_TICKS) {
                entry.sum -= entry.history.shift()!;
            }
            entry.perTick = entry.sum / entry.history.length;
            this.buildingProduction.set(building, entry);
        }
        this.pendingProduction.clear();
    }


    public getBuildingProduction(building: Phaser.GameObjects.GameObject | null | undefined): BuildingProduction | undefined {
        if (!building) return undefined;
        const value = this.buildingProduction.get(building);
        return value && value.perTick > 0 ? { resource: value.resource, perTick: value.perTick } : undefined;
    }

    /**
     * Recompute the workforce and household demographic breakdown using current
     * settlement population, military forces, buildings, and food supply.
     */
    public refreshWorkforceStats(
        precomputedMilitary?: number,
        precomputedBuildings?: { type: BuildingType; owner?: number; active?: boolean }[],
    ): WorkforceStats {
        const snap = this.context.state.getSnapshot();
        const buildings = precomputedBuildings ?? this.getPlayerBuildingsForWorkforce();
        const jobDemands = this.workforceModel.deriveBuildingJobDemands(buildings);
        const militaryPersonnel = precomputedMilitary ?? this.countPlayerMilitaryUnits();
        const population = snap.population ?? 0;
        const foodDemand = population * 1;
        const panicStats = this.context.systems.getAmbientSystem?.()?.getPanicStats?.(0);

        return this.workforceModel.calculate({
            population,
            maxPopulation: snap.maxPopulation ?? 0,
            militaryPersonnel,
            happiness: snap.happiness ?? 50,
            foodStock: snap.resources?.food ?? 0,
            foodDemand,
            jobDemands,
            currentAge: snap.currentAge,
            recentMilitaryCasualties: this.recentMilitaryCasualties,
            activeAmbientCivilians: panicStats?.activeCount,
            panickingCivilians: panicStats?.panickingCount,
            shelteredCivilians: panicStats?.shelteredCount,
        });
    }

    /**
     * Get the latest calculated workforce statistics, computing fresh if uninitialized.
     */
    public getWorkforceStats(): WorkforceStats {
        return this.refreshWorkforceStats();
    }

    public getStorageStats(
        precomputedBuildings?: { type: BuildingType; owner?: number; active?: boolean }[],
    ): StorageStats {
        const buildings = precomputedBuildings ?? this.getPlayerBuildingsForWorkforce();
        const resources = this.context.state.getSnapshot().resources ?? { wood: 0, food: 0, gold: 0 };
        return calculateSettlementStorage(buildings, resources);
    }

    /**
     * Get the underlying HouseholdWorkforceModel instance.
     */
    public getWorkforceModel(): HouseholdWorkforceModel {
        return this.workforceModel;
    }

    private countPlayerMilitaryUnits(): number {
        if (!this.context.entities.getUnits()?.getChildren) return 0;
        let count = 0;
        const children = this.context.entities.getUnits().getChildren();
        for (let i = 0; i < children.length; i++) {
            const u = children[i] as Phaser.GameObjects.GameObject;
            if (!u.active) continue;
            const owner = u.getData('owner');
            if (owner !== 0) continue;
            const type = (u.getData('unitType') ?? (u as unknown as { unitType?: string }).unitType) as string | undefined;
            if (type && type !== 'Villager' && type !== 'Animal') {
                count++;
            }
        }
        return count;
    }

    private getPlayerBuildingsForWorkforce(): WorkforceBuildingEntry[] {
        const list = this.workforceBuildingsScratch;
        list.length = 0;
        const children = this.context.entities.getBuildings()?.getChildren?.();
        if (!children) return list;
        const pool = this.workforceBuildingPool;
        let count = 0;
        for (let i = 0; i < children.length; i++) {
            const b = children[i] as Phaser.GameObjects.GameObject;
            if (!b || !b.active) continue;
            const owner = b.getData('owner');
            if (owner !== 0) continue;
            const def = b.getData('def') as BuildingDef | undefined;
            if (def?.type) {
                let entry = pool[count];
                if (!entry) {
                    entry = { type: def.type, owner: 0, active: true };
                    pool[count] = entry;
                } else {
                    entry.type = def.type;
                    entry.owner = 0;
                    entry.active = true;
                }
                list[count] = entry;
                count++;
            }
        }
        return list;
    }

    public updateStats(precomputed?: {
        playerBuildings?: WorkforceBuildingEntry[];
        militaryPersonnel?: number;
        workforce?: WorkforceStats;
    }) {
        if (this.destroyed) return;
        const snap = this.context.state.getSnapshot();
        const remainingTreaty = Math.max(0, snap.treatyLength - snap.gameTime);
        const selB = this.context.systems.getInputManager()?.selectedBuilding as Phaser.GameObjects.Image | null;
        const playerBuildings = precomputed?.playerBuildings ?? this.getPlayerBuildingsForWorkforce();
        const atmospheric = this.context.systems.getAtmosphericSystem?.();
        const unitSystem = this.context.systems.getUnitSystem();
        const researchMgr = this.context.systems.getResearchManager?.();

        const stats: GameStats = {
            population: snap.population,
            maxPopulation: snap.maxPopulation,
            happiness: snap.happiness,
            happinessChange: this.lastHappinessChange,
            resources: { ...snap.resources },
            rates: this.lastRates,
            taxRate: snap.taxRate,
            gameSpeed: snap.gameSpeed,
            mapMode: snap.mapMode,
            peacefulMode: snap.peacefulMode,
            treatyTimeRemaining: remainingTreaty,
            bloomIntensity: snap.bloomIntensity || 1.0,
            tiltShiftEnabled: atmospheric?.isTiltShiftEnabled() ?? false,
            tiltShiftBlur: atmospheric?.getTiltShiftBlur() ?? 1.0,
            currentFormation: unitSystem.currentFormation,
            currentStance: unitSystem.currentStance,
            currentAge: snap.currentAge,
            ageProgress: snap.ageProgress,
            nextAge: snap.nextAge,
            currentSeason: snap.currentSeason,
            notifications: this.context.systems.getFeedbackSystem().getNotifications(),
            activeResearch: (() => {
                const active = researchMgr?.getActive(0);
                if (!active) return null;
                return { techId: active.techId, progress: 1 - active.remainingMs / active.totalMs, duration: active.totalMs };
            })(),
            completedTechs: [...(researchMgr?.getSnapshot(0).completed ?? [])],
            selectedBuildingOwner: selB ? (selB.getData('owner') as number) : null,
            gameResult: snap.gameResult,
            dominanceProgress: snap.dominanceProgress,
            playerTerritoryPercent: snap.playerTerritoryPercent,
            victoryType: snap.victoryType,
            mapSeed: snap.mapSeed,
            workforce: precomputed?.workforce ?? this.refreshWorkforceStats(precomputed?.militaryPersonnel, playerBuildings),
            storage: this.getStorageStats(playerBuildings),
            logistics: this.context.systems.getLogisticsCartSystem?.()?.getStats(),
            queuedPopulation: (this.context.scene as unknown as { getQueuedTrainingPopulation?: () => number }).getQueuedTrainingPopulation?.() ?? 0,
        };

        // Selected building info for UI display
        if (selB && selB.getData('owner') === 0) {
            const def = selB.getData('def') as BuildingDef;
            const hp = (selB.getData('hp') as number | undefined) ?? def.maxHp;
            const maxHp = (selB.getData('maxHp') as number | undefined) ?? def.maxHp;
            const isRepairing = !!selB.getData('repairing');
            let hasWorker = false;
            let nearbyResources = 0;
            let resourceLabel = '';
            let garrisonCount: number | undefined;
            let production: BuildingProduction | undefined;

            if (def.effectRadius) {
                const worker = selB.getData('assignedWorker') as VillagerData | null;
                hasWorker = !!(worker && worker.jobBuilding === selB);
                if (def.type === BuildingType.LUMBER_CAMP) {
                    const candidates = this.context.entities.getTreeSpatialHash().query(selB.x, selB.y, def.effectRadius);
                    const radiusSq = def.effectRadius * def.effectRadius;
                    for (let t = 0; t < candidates.length; t++) {
                        const tree = candidates[t] as Phaser.GameObjects.Image;
                        const dx = tree.x - selB.x;
                        const dy = tree.y - selB.y;
                        if (!tree.getData('isChopped') && dx * dx + dy * dy < radiusSq) {
                            nearbyResources++;
                        }
                    }
                    resourceLabel = 'trees nearby';
                } else if (def.type === BuildingType.HUNTERS_LODGE) {
                    const animals = this.context.systems.getAnimalSystem().getAnimals();
                    const radiusSq = def.effectRadius * def.effectRadius;
                    for (let i = 0; i < animals.length; i++) {
                        const a = animals[i];
                        const dx = a.x - selB.x;
                        const dy = a.y - selB.y;
                        if (dx * dx + dy * dy < radiusSq) {
                            nearbyResources++;
                        }
                    }
                    resourceLabel = 'animals nearby';
                } else if (def.type === BuildingType.FARM) {
                    resourceLabel = 'fertile land';
                    nearbyResources = 1; // Farms always produce if worker assigned
                }
                if (def.type === BuildingType.CASTLE) {
                    const garrison = selB.getData('garrison') as Record<string, number> | undefined;
                    let totalGarrison = 0;
                    if (garrison) {
                        for (const key in garrison) {
                            totalGarrison += garrison[key] || 0;
                        }
                    }
                    garrisonCount = totalGarrison;
                }
                production = this.getBuildingProduction(selB);
            }

            let training: SelectedBuildingInfo['training'];
            if (def.type === BuildingType.BARRACKS) {
                const queue = (selB.getData('trainQueue') as TrainJob[] | undefined) ?? [];
                const head = queue[0];
                training = {
                    queued: countQueuedByType(queue),
                    total: queue.length,
                    limit: TRAIN_QUEUE_LIMIT,
                    headType: head?.type ?? null,
                    headProgress: head ? 1 - head.remainingMs / UNIT_TRAIN_TIME_MS[head.type] : 0,
                    blocked: isTrainBlocked(queue),
                };
            }

            const storage = getBuildingStorageContribution(def.type) ?? undefined;
            const districtSystem = this.context.systems.getEmergentDistrictSystem?.();
            const terrainSystem = this.context.systems.getTerrainSystem?.();
            const logisticsSystem = this.context.systems.getLogisticsCartSystem?.();
            const district = districtSystem?.getDistrictAt?.(selB.x, selB.y) ?? null;
            const settlement = findSettlementAt(districtSystem?.getRealmOverview?.()?.settlements, selB.x, selB.y);
            const hasRoadSampler = typeof terrainSystem?.getRoadTierAt === 'function';
            this.activeTerrainForRoadSample = hasRoadSampler ? terrainSystem : undefined;
            const roadTier = sampleAdjacentRoadTier(
                selB.x,
                selB.y,
                hasRoadSampler ? this.boundGetRoadTierAt : undefined,
            );
            this.activeTerrainForRoadSample = undefined;
            const supplyRoutes = logisticsSystem?.getRouteSummaryNear?.(selB.x, selB.y, 0) ?? null;
            const terrainYield = def.type === BuildingType.FARM
                ? (selB.getData('terrainYield') as number | undefined)
                : undefined;
            const trainingSpeedMultiplier = stats.logistics?.productionChains?.trainingSpeedMultiplier;
            const isPlayerSelected = selB.getData('owner') === 0;
            let marketExchangeQuotes: { wood: MarketExchangeQuote; food: MarketExchangeQuote } | null = null;
            if (isPlayerSelected && def.type === BuildingType.MARKET) {
                const woodQuote = this.getMarketExchangeQuote('wood', MARKET_TRADE_AMOUNT);
                const foodQuote = this.getMarketExchangeQuote('food', MARKET_TRADE_AMOUNT);
                if (woodQuote && foodQuote) {
                    marketExchangeQuotes = { wood: woodQuote, food: foodQuote };
                }
            }
            const isDamaged = isPlayerSelected && hp < maxHp;
            const reconstructionPace = isDamaged
                ? evaluateReconstructionPace({
                    districtArchetype: district?.archetype,
                    districtStatus: district?.status,
                    districtName: district?.name,
                    roadTier,
                    craftedGoodsActive: hasActiveCraftedGoodsChain(stats.logistics?.productionChains),
                })
                : null;
            const livingCityContext = resolveSelectedBuildingContext({
                buildingType: def.type,
                workerNeeds: Boolean(def.workerNeeds),
                district,
                settlement,
                roadTier,
                supplyRoutes,
                terrainYield,
                trainingSpeedMultiplier,
                marketExchangeQuotes,
                isDamaged,
                reconstructionPace,
            });
            stats.selectedBuildingInfo = {
                type: def.type,
                hasWorker,
                nearbyResources,
                resourceLabel,
                garrisonCount,
                production,
                storage,
                hp,
                maxHp,
                isRepairing,
                training,
                ...livingCityContext,
            };
        }

        // Reap production records for destroyed buildings to prevent map leaks.
        for (const building of this.buildingProduction.keys()) {
            if (!building.active) this.buildingProduction.delete(building);
        }
        for (const building of this.pendingProduction.keys()) {
            if (!building.active) this.pendingProduction.delete(building);
        }

        this.context.scene.game.events.emit(EVENTS.UPDATE_STATS, stats);
    }

    private resolveBestMarketExchange(
        resource: MarketExchangeResource,
        amount: number,
    ): { market: Phaser.GameObjects.Image & { x: number; y: number }; quote: MarketExchangeQuote } | null {
        const buildings = this.context.entities.getBuildings?.()?.getChildren?.() ?? [];
        const markets = this.marketScratch;
        markets.length = 0;
        for (let i = 0; i < buildings.length; i++) {
            const img = buildings[i] as Phaser.GameObjects.Image & { active?: boolean; x: number; y: number };
            const def = img.getData?.('def') as BuildingDef | undefined;
            const hp = (img.getData?.('hp') as number | undefined) ?? 1;
            if (img.active !== false && hp > 0 && img.getData?.('owner') === 0 && def?.type === BuildingType.MARKET) {
                markets.push(img);
            }
        }
        if (markets.length === 0) return null;

        const districtSystem = this.context.systems.getEmergentDistrictSystem?.();
        const realm = districtSystem?.getRealmOverview?.();
        const terrainSystem = this.context.systems.getTerrainSystem?.();
        const hasRoadSampler =
            typeof terrainSystem?.getRoadTierAt === 'function'
            || typeof terrainSystem?.emergentRoads?.getRoadTierAt === 'function';
        this.activeTerrainForRoadSample = hasRoadSampler ? terrainSystem : undefined;
        const getRoadTierAt = hasRoadSampler ? this.boundGetRoadTierAt : undefined;

        let best: { market: Phaser.GameObjects.Image & { x: number; y: number }; quote: MarketExchangeQuote } | null = null;
        for (let i = 0; i < markets.length; i++) {
            const market = markets[i];
            const hasCoords = typeof market.x === 'number' && Number.isFinite(market.x) && typeof market.y === 'number' && Number.isFinite(market.y);
            const district = hasCoords ? (districtSystem?.getDistrictAt?.(market.x, market.y) ?? null) : null;
            const roadTier = hasCoords ? sampleAdjacentRoadTier(market.x, market.y, getRoadTierAt) : 0;
            const quote = evaluateMarketExchangeQuote(resource, amount, {
                districtArchetype: district?.archetype,
                districtStatus: district?.status,
                districtName: district?.name,
                roadTier,
                connectedSatellites: realm?.connectedSatellites,
                raidedRoutes: realm?.raidedRoutes,
            });
            if (!best || quote.rateAdvantage > best.quote.rateAdvantage) {
                best = { market, quote };
            }
        }
        this.activeTerrainForRoadSample = undefined;
        markets.length = 0;
        return best;
    }

    /**
     * Returns the current Living City Market Exchange quote across the player's
     * active Markets, or `null` when the player owns no active Market.
     */
    public getMarketExchangeQuote(
        resource: MarketExchangeResource,
        amount: number = MARKET_TRADE_AMOUNT,
    ): MarketExchangeQuote | null {
        const safeAmount = Math.max(1, Math.round(amount));
        return this.resolveBestMarketExchange(resource, safeAmount)?.quote ?? null;
    }

    /**
     * Executes a player Market resource exchange (buy Wood/Food with Gold, or sell Wood/Food for Gold).
     * Requires at least one active player-owned Market building.
     */
    public executeMarketTrade(req: MarketTradeRequest): boolean {
        if (!req || (req.action !== 'buy' && req.action !== 'sell')) return false;
        if (req.resource !== 'wood' && req.resource !== 'food') return false;

        const amount = Math.max(1, Math.round(req.amount ?? MARKET_TRADE_AMOUNT));
        const resolved = this.resolveBestMarketExchange(req.resource, amount);
        if (!resolved) return false;

        const { market, quote } = resolved;
        const resources = this.context.state.getSnapshot().resources;
        const feedback = this.context.systems.getFeedbackSystem?.();
        const cue = formatMarketExchangeCue(quote);

        if (req.action === 'buy') {
            const goldCost = quote.buyPrice;
            if (resources.gold < goldCost) {
                feedback?.showFloatingText?.(market.x, market.y - 30, 'Need more Gold', '#ef4444');
                return false;
            }
            this.context.state.spendResources({ gold: goldCost });
            this.context.state.addResources({ [req.resource]: amount });
            const label = req.resource === 'wood' ? 'Wood' : 'Food';
            feedback?.showFloatingResource?.(market.x, market.y, amount, label);
            if (cue) {
                feedback?.showFloatingText?.(market.x, market.y - 34, cue.text, cue.color);
            }
            this.updateStats();
            return true;
        }

        const goldGain = quote.sellPrice;
        if (resources[req.resource] < amount) {
            const label = req.resource === 'wood' ? 'Wood' : 'Food';
            feedback?.showFloatingText?.(market.x, market.y - 30, `Need more ${label}`, '#ef4444');
            return false;
        }
        this.context.state.spendResources({ [req.resource]: amount });
        this.context.state.addResources({ gold: goldGain });
        feedback?.showFloatingResource?.(market.x, market.y, goldGain, 'Gold');
        if (cue) {
            feedback?.showFloatingText?.(market.x, market.y - 34, cue.text, cue.color);
        }
        this.updateStats();
        return true;
    }

    private processProductionChainAlerts(chainSummary: ProductionChainSummary, tickTime: number): void {
        const feedback = this.context.systems.getFeedbackSystem?.();
        for (let i = 0; i < chainSummary.chains.length; i++) {
            const chain = chainSummary.chains[i];
            const prev = this.previousChainStatus.get(chain.id);
            this.previousChainStatus.set(chain.id, chain.status);

            if (prev === 'active' && chain.status === 'disrupted') {
                const key = `${chain.id}:disrupted`;
                const cooldownUntil = this.chainAlertCooldownUntil.get(key) ?? -Infinity;
                if (tickTime >= cooldownUntil) {
                    this.chainAlertCooldownUntil.set(key, tickTime + CHAIN_ALERT_COOLDOWN_MS);
                    const message =
                        chain.id === 'provisions'
                            ? 'Provisions supply chain disrupted — food convoy raided!'
                            : chain.id === 'crafted_goods'
                                ? 'Crafted Goods supply chain disrupted — commerce slowed!'
                                : 'Armaments supply chain disrupted — Barracks supply slowed!';
                    feedback?.addNotification?.(message, 'warning', 4500);
                }
            } else if (prev === 'disrupted' && chain.status === 'active') {
                const key = `${chain.id}:restored`;
                const cooldownUntil = this.chainAlertCooldownUntil.get(key) ?? -Infinity;
                if (tickTime >= cooldownUntil) {
                    this.chainAlertCooldownUntil.set(key, tickTime + CHAIN_ALERT_COOLDOWN_MS);
                    feedback?.addNotification?.(`${chain.label} supply chain restored`, 'info', 3500);
                }
            }
        }
    }

    public destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.context.events?.off?.(SCENE_SHUTDOWN_EVENT, this.destroy, this);
        this.buildingProduction.clear();
        this.pendingProduction.clear();
        this.previousChainStatus.clear();
        this.chainAlertCooldownUntil.clear();
        this.houseScratch.length = 0;
        this.vacantBuildingsScratch.length = 0;
        this.playerTCsScratch.length = 0;
        this.playerBarracksScratch.length = 0;
        this.playerBonfiresScratch.length = 0;
        this.idleVillagerScratch.length = 0;
        this.nearbyAnimalsScratch.length = 0;
        this.workforceBuildingsScratch.length = 0;
        this.workforceBuildingPool.length = 0;
        this.marketScratch.length = 0;
        this.activeTerrainForRoadSample = undefined;
    }
}
