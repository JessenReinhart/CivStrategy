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

    constructor(ctx: GameContext<MainScene> | MainScene) {
        this.context = normalizeGameContext(ctx) as GameContext<MainScene>;
        if (!this.context.state?.getSnapshot || !this.context.entities?.getBuildings) {
            this.context = adaptTestContext(this.context);
        }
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
            const tcs = this.context.entities.getBuildings().getChildren().filter((b) =>
                b.getData('def').type === BuildingType.TOWN_CENTER && b.getData('owner') === 0
            ) as Phaser.GameObjects.Image[];
            if (tcs.length > 0) {
                this.context.systems.getFeedbackSystem().showFloatingResource(tcs[0].x, tcs[0].y, finalAmount, label);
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

            const houses = this.context.entities.getBuildings().getChildren().filter((b) =>
                b.getData('def').type === BuildingType.HOUSE && b.getData('owner') === 0
            ) as Phaser.GameObjects.Rectangle[];

            let spawnSource = null;
            if (houses.length > 0) {
                spawnSource = houses[Phaser.Math.Between(0, houses.length - 1)];
            } else {
                const townCenters = this.context.entities.getBuildings().getChildren().filter((b) =>
                    b.getData('def').type === BuildingType.TOWN_CENTER && b.getData('owner') === 0
                ) as Phaser.GameObjects.Rectangle[];
                if (townCenters.length > 0) spawnSource = townCenters[0];
            }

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
        // Player economy owns player worker assignment. EnemyAISystem uses its
        // own abstract economy and must not compete for this worker pipeline.
        const vacantBuildings = this.context.entities.getBuildings().getChildren().filter((b) => {
            const def = b.getData('def') as BuildingDef;
            const assignedWorker = b.getData('assignedWorker');
            return b.getData('owner') === 0 && def.workerNeeds && !assignedWorker;
        });

        for (const building of vacantBuildings) {
            const b = building as Phaser.GameObjects.Image;
            const buildingOwner = b.getData('owner');

            // Query idle villagers matching THIS building's owner
            const idleVillagers = this.context.systems.getVillagerSystem().getIdleVillagers(buildingOwner);
            if (idleVillagers.length === 0) continue;

            let closestWorker: VillagerData | null = null;
            let minDist = Number.MAX_VALUE;

            for (let i = 0; i < idleVillagers.length; i++) {
                const villager = idleVillagers[i];
                const dist = Phaser.Math.Distance.Between(b.x, b.y, villager.x, villager.y);
                if (dist < minDist) {
                    minDist = dist;
                    closestWorker = villager;
                }
            }

            if (closestWorker) {
                b.setData('assignedWorker', closestWorker);
                this.context.systems.getVillagerSystem().assignJob(closestWorker, b);
            }
        }

        // Gold is opportunistic work, not a mandatory job. Keep a small pool
        // of idle player workers available so newly-built farms/lumber camps
        // can actually acquire labor instead of every starting peasant being
        // permanently claimed by the guaranteed nearby gold mines.
        const idleForGold = this.context.systems.getVillagerSystem().getIdleVillagers(0);
        if (idleForGold.length > MIN_IDLE_WORKER_RESERVE) {
            // Find player TCs as potential dropsites
            const tcs = this.context.entities.getBuildings().getChildren().filter((b) => {
                const def = b.getData('def') as BuildingDef;
                return def.type === BuildingType.TOWN_CENTER && b.getData('owner') === 0;
            }) as Phaser.GameObjects.Image[];

            for (const tc of tcs) {
                // Find gold mines near this TC
                const nearbyMines = this.context.entities.getTreeSpatialHash().query(tc.x, tc.y, GOLD_MINE_SEARCH_RADIUS) as Phaser.GameObjects.Image[];
                const activeMines = nearbyMines.filter((m) =>
                    m.getData('isGoldMine') && !m.getData('isDepleted') && m.active && !m.getData('assignedWorker')
                );

                for (const mine of activeMines) {
                    if (idleForGold.length <= MIN_IDLE_WORKER_RESERVE) break;

                    // Find closest idle villager to this mine
                    let bestVillager: VillagerData | null = null;
                    let bestDist = Infinity;
                    let bestIdx = -1;
                    for (let i = 0; i < idleForGold.length; i++) {
                        const v = idleForGold[i];
                        if (v.owner !== 0) continue;
                        const d = Phaser.Math.Distance.Between(mine.x, mine.y, v.x, v.y);
                        if (d < bestDist) {
                            bestDist = d;
                            bestVillager = v;
                            bestIdx = i;
                        }
                    }

                    if (bestVillager && bestDist < GOLD_MINE_SEARCH_RADIUS * 1.5) {
                        idleForGold.splice(bestIdx, 1);
                        this.context.systems.getVillagerSystem().assignJob(bestVillager, mine);
                    }
                }
            }
        }

        // Re-filter player villagers to those who are still truly idle and job-less
        const remainingIdle = this.context.systems.getVillagerSystem().getAllVillagers().filter((villager) =>
            villager.owner === 0 && villager.state === UnitState.IDLE && !villager.jobBuilding
        );

        if (remainingIdle.length > 0) {
            const allBonfires = this.context.entities.getBuildings().getChildren().filter((b) => b.getData('def').type === BuildingType.BONFIRE) as Phaser.GameObjects.Rectangle[];

            if (allBonfires.length > 0) {
                remainingIdle.forEach((villager) => {
                    const owner = villager.owner;
                    // Filter bonfires by OWNER
                    const myBonfires = allBonfires.filter((b) => b.getData('owner') === owner);

                    if (myBonfires.length > 0) {
                        let closestBonfire = myBonfires[0];
                        let minDistance = Number.MAX_VALUE;
                        for (const bonfire of myBonfires) {
                            const d = Phaser.Math.Distance.Between(villager.x, villager.y, bonfire.x, bonfire.y);
                            if (d < minDistance) {
                                minDistance = d;
                                closestBonfire = bonfire;
                            }
                        }
                        const rallyPoint = closestBonfire;
                        // Only move if far away AND no existing rally destination (prevents per-tick random reassignment)
                        if (minDistance > 100 && !villager.rallyPoint) {
                            const angle = Math.random() * Math.PI * 2;
                            const r = Math.random() * 60 + 40;
                            const destX = rallyPoint.x + Math.cos(angle) * r;
                            const destY = rallyPoint.y + Math.sin(angle) * r;
                            this.context.systems.getVillagerSystem().sendToRallyPoint(villager, destX, destY);
                            villager.rallyPoint = { x: destX, y: destY };
                        }
                    }
                });
            }
        }
    }

    public tickEconomy() {
        // Track rolling player military casualties across ticks (ignoring save/reload clock jumps).
        const currentMilitary = this.countPlayerMilitaryUnits();
        const tickTime = this.context.state.getSnapshot().gameTime ?? 0;
        const clockJumped = this.lastEconomyTickGameTime !== null
            && (tickTime < this.lastEconomyTickGameTime || tickTime - this.lastEconomyTickGameTime > 15000);
        if (!clockJumped && this.lastPlayerMilitaryCount !== null && currentMilitary < this.lastPlayerMilitaryCount) {
            this.recordMilitaryCasualty(this.lastPlayerMilitaryCount - currentMilitary);
        }
        this.lastPlayerMilitaryCount = currentMilitary;
        this.lastEconomyTickGameTime = tickTime;

        const workforce = this.refreshWorkforceStats();
        const isLowHappiness = this.context.state.getSnapshot().happiness < 50;
        const efficiency = isLowHappiness ? 0.5 : 1.0;
        const taxGoldPerPop = this.context.state.getSnapshot().taxRate;

        let foodGen = 0;
        let woodGen = 0;

        // Base Commerce for Player
        let goldGen = Math.floor((this.context.state.getSnapshot().population * (0.5 + taxGoldPerPop)) * efficiency);

        // Faction passive gold bonus (e.g., Carthage +1 gold/tick)
        const factionBonus = FACTION_BONUSES[this.context.state.getSnapshot().faction];
        if (factionBonus?.goldPerTick) {
            goldGen += factionBonus.goldPerTick;
        }

        this.context.entities.getBuildings().getChildren().forEach((bObj) => {
            const b = bObj as Phaser.GameObjects.Image;
            // STRICT OWNERSHIP CHECK: Only process PLAYER buildings for player economy
            if (b.getData('owner') !== 0) return;

            const def = b.getData('def') as BuildingDef;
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
                    let animalsNearby = 0;
                    const nearbyAnimals: AnimalData[] = [];

                    for (const animal of animals) {
                        const dist = Phaser.Math.Distance.Between(b.x, b.y, animal.x, animal.y);
                        if (dist < def.effectRadius!) {
                            animalsNearby++;
                            nearbyAnimals.push(animal);
                        }
                    }

                    if (animalsNearby > 0) {
                        // Use species-specific food value from nearest animal
                        const nearest = nearbyAnimals[0];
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
                }

                // Lumber camp: show "no resource" icon when no trees nearby (visual feedback, no passive generation)
                if (def.type === BuildingType.LUMBER_CAMP && def.effectRadius) {
                    const candidates = this.context.entities.getTreeSpatialHash().query(b.x, b.y, def.effectRadius);
                    let treesNearby = 0;
                    for (const t of candidates) {
                        const tree = t as Phaser.GameObjects.Image;
                        if (Phaser.Math.Distance.Between(b.x, b.y, tree.x, tree.y) < def.effectRadius) {
                            if (!tree.getData('isChopped')) {
                                treesNearby++;
                            }
                        }
                    }
                    if (noResIcon) noResIcon.visible = (treesNearby === 0);
                }
            }
        });
        // Trade income: player earns gold when both sides have a Market and peace/treaty is active
        const playerHasMarket = this.context.entities.getBuildings().getChildren().some(
            (b) => b.getData('owner') === 0 && (b.getData('def') as BuildingDef)?.type === BuildingType.MARKET
        );
        const aiHasMarket = this.context.entities.getBuildings().getChildren().some(
            (b) => b.getData('owner') === 1 && (b.getData('def') as BuildingDef)?.type === BuildingType.MARKET
        );
        const isPeaceful = this.context.state.getSnapshot().peacefulMode || this.context.state.getSnapshot().gameTime < this.context.state.getSnapshot().treatyLength;
        const playerHasCathedral = this.context.entities.getBuildings().getChildren().some(
            (b) => b.getData('owner') === 0 && (b.getData('def') as BuildingDef)?.type === BuildingType.CATHEDRAL
        );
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
        if (combinedTrainBonus > 0) {
            const bonusTrainMs = Math.round(1000 * combinedTrainBonus);
            this.context.entities.getBuildings().getChildren().forEach((bObj) => {
                const b = bObj as Phaser.GameObjects.Image;
                if (b.getData('owner') !== 0) return;
                const def = b.getData('def') as BuildingDef | undefined;
                if (def?.type !== BuildingType.BARRACKS) return;
                const queue = b.getData('trainQueue') as TrainJob[] | undefined;
                if (!Array.isArray(queue) || queue.length === 0) return;
                if (queue[0].remainingMs > 1) {
                    queue[0].remainingMs = Math.max(1, queue[0].remainingMs - bonusTrainMs);
                }
            });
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
        if (goldGen > 0) {
            const tcs = this.context.entities.getBuildings().getChildren().filter((b) =>
                b.getData('def').type === BuildingType.TOWN_CENTER && b.getData('owner') === 0
            ) as Phaser.GameObjects.Rectangle[];
            if (tcs.length > 0) {
                this.context.systems.getFeedbackSystem().showFloatingResource(tcs[0].x, tcs[0].y, goldGen, 'Gold');
            }
        }

        // Apply research gather multipliers to passive production
        if (this.context.systems.getResearchManager()) {
            const snap = this.context.systems.getResearchManager().getSnapshot(0);
            woodGen = Math.floor(woodGen * snap.gatherMult.wood);
            foodGen = Math.floor(foodGen * snap.gatherMult.food);
        }

        // ─── Building Upkeep ───
        let upkeepFood = 0;
        let upkeepGold = 0;
        this.context.entities.getBuildings().getChildren().forEach((bObj) => {
            const b = bObj as Phaser.GameObjects.Image;
            if (b.getData('owner') !== 0) return;
            const def = b.getData('def') as BuildingDef;
            const upkeep = VILLAGER_BUILDING_UPKEEP[def.type];
            if (upkeep) {
                if (upkeep.food) upkeepFood += upkeep.food;
                if (upkeep.gold) upkeepGold += upkeep.gold;
            }
        });

        const foodConsumed = this.context.state.getSnapshot().population * 1;
        // S6: Compute starvation from pre-clamp deficit, not food === 0
        const rawFoodAfterConsumption = this.context.state.getSnapshot().resources.food + foodGen - foodConsumed - upkeepFood;
        const woodDelta = woodGen;
        const foodDelta = Math.max(-this.context.state.getSnapshot().resources.food, rawFoodAfterConsumption - this.context.state.getSnapshot().resources.food);
        const goldDelta = Math.max(-this.context.state.getSnapshot().resources.gold, goldGen - upkeepGold);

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
        if (this.context.state.getSnapshot().population > this.context.state.getSnapshot().maxPopulation) { happinessChange -= 2; }
        if (this.context.state.getSnapshot().population > this.context.state.getSnapshot().maxPopulation * 0.8) { happinessChange -= 1; }
        const taxImpact = [0, 0, -1, -3, -6, -10];
        happinessChange += (taxImpact[this.context.state.getSnapshot().taxRate] || 0);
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
        if (happinessChange === 0 && !isStarving && this.context.state.getSnapshot().taxRate === 0) {
            happinessChange = 1;
        }

        // Civil Service: -30% happiness decay (applies to negative changes only)
        const decayMult = this.context.systems.getResearchManager()?.getSnapshot(0).happinessDecayMult ?? 1;
        if (happinessChange < 0) happinessChange = Math.round(happinessChange * decayMult);

        this.context.state.setHappiness(this.context.state.getSnapshot().happiness + happinessChange);
        this.context.state.setHappiness(Phaser.Math.Clamp(this.context.state.getSnapshot().happiness, 0, 100));
        this.lastHappinessChange = happinessChange;
        // ─── Feedback Wiring ───
        // Throttle feedback on simulated gameTime (not wall-clock Date.now())
        // so pause/speed scale deterministic, catch-up, and saves replay.
        const now = this.context.state.getSnapshot().gameTime;
        if (this.context.state.getSnapshot().happiness < 30 && (this.lastHappinessWarning === 0 || now - this.lastHappinessWarning > 30000)) {
            this.context.systems.getFeedbackSystem().notifyHappinessCritical();
            this.lastHappinessWarning = now === 0 ? 0.001 : now;
        } else if (isStarving && (this.lastHappinessWarning === 0 || now - this.lastHappinessWarning > 10000)) {
            this.context.systems.getFeedbackSystem().notifyHappinessCritical();
            this.lastHappinessWarning = now === 0 ? 0.001 : now;
        }

        // Enemy approaching detection (throttled to every 5s)
        if (this.context.state.getSnapshot().gameTime - this.lastEnemyCheck > 5000) {
            this.lastEnemyCheck = this.context.state.getSnapshot().gameTime;
            this.detectEnemyApproaching();
        }

        // Gradually recover from recent military casualty shock (~12s per casualty).
        if (this.recentMilitaryCasualties > 0) {
            this.recentMilitaryCasualties = Math.max(0, Math.round((this.recentMilitaryCasualties - 0.08) * 100) / 100);
        }

        this.updateStats();
    }

    /**
     * Check for enemy units within 500px of any player Town Center.
     */
    private detectEnemyApproaching() {
        const playerTCs = this.context.entities.getBuildings().getChildren().filter((b) =>
            b.getData('def').type === BuildingType.TOWN_CENTER && b.getData('owner') === 0
        ) as Phaser.GameObjects.Image[];
        if (playerTCs.length === 0) return;

        for (const unit of this.context.entities.getUnits().getChildren()) {
            const u = unit as Phaser.GameObjects.Image;
            const owner = u.getData('owner') as number;
            if (owner === 0 || owner < 0) continue;
            const hp = u.getData('hp') as number;
            if (hp <= 0) continue;

            for (const tc of playerTCs) {
                if (Phaser.Math.Distance.Between(u.x, u.y, tc.x, tc.y) < 500) {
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
                history: [],
            };
            // A building only ever yields one resource; a foreign attribution
            // means the slot was reused, so restart the window instead of
            // averaging two different resources together.
            if (entry.resource !== attributed.resource) {
                entry.resource = attributed.resource;
                entry.history = [];
            }
            entry.history.push(attributed.amount);
            if (entry.history.length > PRODUCTION_HISTORY_TICKS) entry.history.shift();
            entry.perTick = entry.history.reduce((sum, value) => sum + value, 0) / entry.history.length;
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
    public refreshWorkforceStats(): WorkforceStats {
        const buildings = this.getPlayerBuildingsForWorkforce();
        const jobDemands = this.workforceModel.deriveBuildingJobDemands(buildings);
        const militaryPersonnel = this.countPlayerMilitaryUnits();
        const foodDemand = (this.context.state.getSnapshot().population ?? 0) * 1;
        const panicStats = this.context.systems.getAmbientSystem?.()?.getPanicStats?.(0);

        return this.workforceModel.calculate({
            population: this.context.state.getSnapshot().population ?? 0,
            maxPopulation: this.context.state.getSnapshot().maxPopulation ?? 0,
            militaryPersonnel,
            happiness: this.context.state.getSnapshot().happiness ?? 50,
            foodStock: this.context.state.getSnapshot().resources?.food ?? 0,
            foodDemand,
            jobDemands,
            currentAge: this.context.state.getSnapshot().currentAge,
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

    public getStorageStats(): StorageStats {
        const buildings = this.getPlayerBuildingsForWorkforce();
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

    private getPlayerBuildingsForWorkforce(): { type: BuildingType; owner?: number; active?: boolean }[] {
        if (!this.context.entities.getBuildings()?.getChildren) return [];
        const list: { type: BuildingType; owner?: number; active?: boolean }[] = [];
        const children = this.context.entities.getBuildings().getChildren();
        for (let i = 0; i < children.length; i++) {
            const b = children[i] as Phaser.GameObjects.GameObject;
            if (!b.active) continue;
            const owner = b.getData('owner');
            if (owner !== 0) continue;
            const def = b.getData('def') as BuildingDef | undefined;
            if (def?.type) {
                list.push({ type: def.type, owner: 0, active: true });
            }
        }
        return list;
    }

    public updateStats() {
        const remainingTreaty = Math.max(0, this.context.state.getSnapshot().treatyLength - this.context.state.getSnapshot().gameTime);
        const selB = this.context.systems.getInputManager()?.selectedBuilding as Phaser.GameObjects.Image | null;

        const stats: GameStats = {
            population: this.context.state.getSnapshot().population,
            maxPopulation: this.context.state.getSnapshot().maxPopulation,
            happiness: this.context.state.getSnapshot().happiness,
            happinessChange: this.lastHappinessChange,
            resources: { ...this.context.state.getSnapshot().resources },
            rates: this.lastRates,
            taxRate: this.context.state.getSnapshot().taxRate,
            gameSpeed: this.context.state.getSnapshot().gameSpeed,
            mapMode: this.context.state.getSnapshot().mapMode,
            peacefulMode: this.context.state.getSnapshot().peacefulMode,
            treatyTimeRemaining: remainingTreaty,
            bloomIntensity: this.context.state.getSnapshot().bloomIntensity || 1.0,
            tiltShiftEnabled: this.context.systems.getAtmosphericSystem()?.isTiltShiftEnabled() ?? false,
            tiltShiftBlur: this.context.systems.getAtmosphericSystem()?.getTiltShiftBlur() ?? 1.0,
            currentFormation: this.context.systems.getUnitSystem().currentFormation,
            currentStance: this.context.systems.getUnitSystem().currentStance,
            currentAge: this.context.state.getSnapshot().currentAge,
            ageProgress: this.context.state.getSnapshot().ageProgress,
            nextAge: this.context.state.getSnapshot().nextAge,
            currentSeason: this.context.state.getSnapshot().currentSeason,
            notifications: this.context.systems.getFeedbackSystem().getNotifications(),
            activeResearch: (() => {
                const active = this.context.systems.getResearchManager()?.getActive(0);
                if (!active) return null;
                return { techId: active.techId, progress: 1 - active.remainingMs / active.totalMs, duration: active.totalMs };
            })(),
            completedTechs: [...(this.context.systems.getResearchManager()?.getSnapshot(0).completed ?? [])],
            selectedBuildingOwner: selB ? (selB.getData('owner') as number) : null,
            gameResult: this.context.state.getSnapshot().gameResult,
            dominanceProgress: this.context.state.getSnapshot().dominanceProgress,
            playerTerritoryPercent: this.context.state.getSnapshot().playerTerritoryPercent,
            victoryType: this.context.state.getSnapshot().victoryType,
            mapSeed: this.context.state.getSnapshot().mapSeed,
            workforce: this.getWorkforceStats(),
            storage: this.getStorageStats(),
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
                    for (const t of candidates) {
                        const tree = t as Phaser.GameObjects.Image;
                        if (!tree.getData('isChopped') && Phaser.Math.Distance.Between(selB.x, selB.y, tree.x, tree.y) < def.effectRadius) {
                            nearbyResources++;
                        }
                    }
                    resourceLabel = 'trees nearby';
                } else if (def.type === BuildingType.HUNTERS_LODGE) {
                    const animals = this.context.systems.getAnimalSystem().getAnimals();
                    for (const a of animals) {
                        if (Phaser.Math.Distance.Between(selB.x, selB.y, a.x, a.y) < def.effectRadius) {
                            nearbyResources++;
                        }
                    }
                    resourceLabel = 'animals nearby';
                } else if (def.type === BuildingType.FARM) {
                    resourceLabel = 'fertile land';
                    nearbyResources = 1; // Farms always produce if worker assigned
                }
                garrisonCount = def.type === BuildingType.CASTLE
                    ? Object.values(selB.getData('garrison') || {} as Record<string, number>).reduce((s: number, n) => s + (n as number), 0)
                    : undefined;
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
            const roadTier = sampleAdjacentRoadTier(
                selB.x,
                selB.y,
                terrainSystem?.getRoadTierAt ? (rx, ry) => terrainSystem.getRoadTierAt(rx, ry) : undefined,
            );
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
        const markets: Array<Phaser.GameObjects.Image & { x: number; y: number }> = [];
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
        const getRoadTierAt = terrainSystem?.getRoadTierAt
            ? (rx: number, ry: number) => terrainSystem.getRoadTierAt(rx, ry)
            : terrainSystem?.emergentRoads?.getRoadTierAt
                ? (rx: number, ry: number) => terrainSystem.emergentRoads.getRoadTierAt(rx, ry)
                : undefined;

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
}
