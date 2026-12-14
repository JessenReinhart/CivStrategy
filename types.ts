
import Phaser from 'phaser';

export enum FactionType {
  ROMANS = 'Romans',
  GAULS = 'Gauls',
  CARTHAGE = 'Carthage'
}

export interface FactionBonus {
  buildingHpMult?: number;    // Building HP multiplier
  wallHpMult?: number;        // Wall HP multiplier
  meleeAttackMult?: number;   // Melee Attack multiplier
  rangedArmorMult?: number;   // Ranged Armor multiplier (0.9 = -10%)
  goldPerTick?: number;       // Passive gold income bonus
  gatherRateMult?: number;    // Gather rate multiplier
}

export enum MapMode {
  FIXED = 'Fixed Map',
  INFINITE = 'Infinite Realm'
}
export enum AmbientRole {
  CIVILIAN = 'civilian',
  WORKER = 'worker',
  MERCHANT = 'merchant',
  FARMER = 'farmer',
}

/**
 * Statistical occupation buckets for the workforce model. These describe the
 * aggregate distribution of working-age population, not individual citizens.
 */
export enum Occupation {
  FARMER = 'farmer',
  LABORER = 'laborer',
  ARTISAN = 'artisan',
  MERCHANT = 'merchant',
  SPECIALIST = 'specialist',
}

export enum MapSize {
  SMALL = 'Small',
  MEDIUM = 'Medium',
  LARGE = 'Large',
  HUGE = 'Huge'
}

export enum MapPreset {
  STANDARD = 'standard',      // Current balanced terrain
  ISLAND = 'island',          // Water-heavy, naval focus
  RIVER_VALLEY = 'river_valley', // Rivers create chokepoints
  DESERT = 'desert',          // Sand-heavy, scarce resources
  HIGHLANDS = 'highlands',    // Mountain-heavy, stone abundance
}

export enum FormationType {
  BOX = 'Box',
  LINE = 'Line',
  CIRCLE = 'Circle',
  SKIRMISH = 'Skirmish',
  WEDGE = 'Wedge'
}

export enum UnitStance {
  AGGRESSIVE = 'Aggressive', // Chase indefinitely
  DEFENSIVE = 'Defensive',   // Chase briefly, return to anchor
  HOLD = 'Hold'              // Stand ground, attack in range only
}

// Per-type damage model (0 A.D.-style Hack / Pierce / Crush)
export enum DamageType {
  HACK = 'Hack',     // Slashing melee (swords, axes, spears thrusting)
  PIERCE = 'Pierce', // Projectiles (arrows, javelins, sling bullets)
  CRUSH = 'Crush'    // Blunt / siege (clubs, stones, wheels, rams)
}

// How much damage of each type an attack deals
export type DamageProfile = Partial<Record<DamageType, number>>;

// How much armor an entity has against each damage type
export type ArmorProfile = Partial<Record<DamageType, number>>;

export enum Age {
  VILLAGE = 'Village',
  TOWN = 'Town',
  CITY_STATE = 'City-State'
}


export interface Resources {
  wood: number;
  food: number;
  gold: number;
}

export interface ResourceRates {
  wood: number;
  food: number;
  gold: number;
  foodConsumption: number;
}

export interface AgeConfig {
  name: string;
  cost: BuildingCost;
  requiredBuildings: { type: BuildingType; count: number }[];
  unlocksUnits: UnitType[];
  unlocksBuildings: BuildingType[];
  advancementTime: number; // ms of game time to research
}

export enum GameResult {
  PLAYING = 'playing',
  WON = 'won',
  LOST = 'lost'
}

export enum VictoryType {
  CONQUEST = 'conquest',
  DOMINANCE = 'dominance',
}

export interface BuildingProduction {
  resource: 'wood' | 'food' | 'gold';
  perTick: number;
}

export interface StorageContribution {
  wood: number;
  food: number;
  gold: number;
  isDropsite: boolean;
}

export interface StorageStats {
  capacity: Resources;
  used: Resources;
  utilization: Resources;
  hubCount: number;
  storageBonusMult: number;
}

export type ProductionChainId = 'provisions' | 'crafted_goods' | 'armaments';

export type ProductionChainStatus = 'active' | 'disrupted' | 'inactive';

export interface ProductionChainState {
  readonly id: ProductionChainId;
  readonly label: string;
  readonly status: ProductionChainStatus;
  readonly activeLinks: number;
  readonly disruptedLinks: number;
}

export interface ProductionChainSummary {
  readonly chains: readonly ProductionChainState[];
  readonly foodBonusPerTick: number;
  readonly goldBonusPerTick: number;
  readonly happinessBonus: number;
  readonly trainingSpeedMultiplier: number;
}

export interface LogisticsSummary {
  activeRoutes: number;
  activeCarts: number;
  disruptedRoutes: number;
  totalDeliveries: number;
  totalRaids: number;
  productionChains?: ProductionChainSummary;
}

export interface SelectedBuildingInfo {
  type: BuildingType;
  /** Whether this building type uses an assigned worker (false for Houses, Town Centers, Markets, Barracks, etc.). */
  requiresWorker?: boolean;
  hasWorker: boolean;
  nearbyResources: number;
  resourceLabel: string;
  garrisonCount?: number;
  production?: BuildingProduction;
  storage?: StorageContribution;
  /** Emergent district attribution when the selected building sits inside a named district. */
  district?: {
    name: string;
    archetype: string;
    status: 'thriving' | 'stable' | 'damaged' | 'under_attack';
    effectLabel?: string;
  };
  /** Satellite settlement attribution for non-capital outposts, villages, forts, and ports. */
  settlement?: {
    name: string;
    role: string;
    status: 'connected' | 'raided' | 'under_attack' | 'isolated';
  };
  /** Highest emergent road tier on or immediately adjacent to the building (1 = trail, 2 = dirt, 3 = paved). */
  roadTier?: 0 | 1 | 2 | 3;
  /** Active supply convoy routes touching this building. */
  supplyRoutes?: {
    connected: number;
    raided: number;
    regional: number;
  };
  /** Farm soil fertility yield percentage (e.g. 125 for fertile grassland, 80 for arid sand). */
  terrainYieldPercent?: number;
  /** Barracks Armaments chain training speed bonus percentage (e.g. 15 for +15%). */
  armamentsBonusPercent?: number;
  /** Live dynamic Market Exchange rates and Living City modifiers when a player Market is selected. */
  marketExchange?: {
    amount: number;
    woodBuyPrice: number;
    woodSellPrice: number;
    foodBuyPrice: number;
    foodSellPrice: number;
    percentDelta: number;
    isFavorable: boolean;
    isDisrupted: boolean;
    factorLabels: string[];
  };
  /** Live Living City urban reconstruction speed modifier when a damaged player building is selected. */
  reconstruction?: {
    percentDelta: number;
    isAccelerated: boolean;
    isSlowed: boolean;
    factorLabels: string[];
  };
  hp: number;
  maxHp: number;
  isRepairing: boolean;
  /** Barracks production: queued counts per unit type, head progress 0–1, and whether the head waits for housing. */
  training?: {
    queued: Partial<Record<UnitType, number>>;
    total: number;
    limit: number;
    headType: UnitType | null;
    headProgress: number;
    blocked: boolean;
  };
}

export interface GameStats {
  population: number;
  maxPopulation: number;
  happiness: number;
  happinessChange: number;
  resources: Resources;
  rates: ResourceRates;
  taxRate: number;
  gameSpeed: number;
  mapMode: MapMode;
  peacefulMode: boolean;
  treatyTimeRemaining: number; // (ms)
  bloomIntensity: number;
  tiltShiftEnabled: boolean;
  tiltShiftBlur: number;
  currentFormation: FormationType;
  currentStance: UnitStance;
  currentAge: Age;
  ageProgress: number; // 0–1 during advancement research
  nextAge: Age | null; // target age if advancing, null otherwise
  currentSeason: Season;
  notifications: readonly { id: number; text: string; severity: 'info' | 'warning' | 'danger' | 'success'; timestamp: number; duration: number; personality?: string; senderName?: string; x?: number; y?: number }[];
  activeResearch: { techId: TechId; progress: number; duration: number } | null;
  completedTechs: TechId[];
  selectedBuildingOwner?: number | null;
  selectedBuildingInfo?: SelectedBuildingInfo | null;
  gameResult?: GameResult;
  victoryType?: VictoryType;
  dominanceProgress?: number;
  playerTerritoryPercent?: number;
  aiTaunt?: { senderName: string; message: string; personality: string } | null;
  mapSeed?: number;
  workforce?: WorkforceStats;
  storage?: StorageStats;
  logistics?: LogisticsSummary;
  /** Population slots reserved by units still in Barracks queues. */
  queuedPopulation?: number;
}

/**
 * Aggregate statistical breakdown of population into households, workforce,
 * and occupations. Exposes understandable trade-offs without micromanagement.
 */
export interface WorkforceStats {
  /** Statistical households derived from population and housing. */
  households: number;
  /** Total working-age segment of the population. */
  workingAgePopulation: number;
  /** Dependents (children, elderly) unable to work or fight. */
  dependents: number;
  /** Total military manpower currently mobilized into soldiers. */
  militaryPersonnel: number;
  /** Working-age people available for civilian work (workingAge - military). */
  availableWorkforce: number;
  /** Total workforce assigned to civilian production or tasks. */
  employedWorkforce: number;
  /** Available workforce not currently utilized. */
  unemployedWorkforce: number;
  /** Unfilled worker demand when available workforce is insufficient. */
  laborShortfall: number;
  /** Migration / growth attraction pressure based on happiness, housing, food. */
  migrationPressure: number;
  /** Distribution of active workers across statistical occupations. */
  occupationDistribution: Record<Occupation, number>;
  /** Rolling recent player military casualties weighing on urban society. */
  recentMilitaryCasualties?: number;
  /** Normalized war exhaustion pressure (0.0 - 1.0) from casualties and over-mobilization. */
  warExhaustion?: number;
  /** Multiplier (0.65 - 1.0) applied to urban commerce from labor strain, war exhaustion, and civilian raid panic. */
  commerceEfficiency?: number;
  /** Active ambient player civilians currently fleeing approaching enemies. */
  panickingCivilians?: number;
  /** Active ambient player civilians currently sheltering indoors from combat. */
  shelteredCivilians?: number;
  /** Normalized share (0.0 - 1.0) of active ambient civilians fleeing or sheltering during a raid. */
  civilianPanicRatio?: number;
}

export interface BuildingCost {
  wood: number;
  food: number;
  gold: number;
}

export enum BuildingType {
  TOWN_CENTER = 'Town Center',
  HOUSE = 'House',
  BARRACKS = 'Barracks',
  FARM = 'Farm',
  LUMBER_CAMP = 'Lumber Camp',
  HUNTERS_LODGE = 'Hunter\'s Lodge',
  BONFIRE = 'Bonfire',
  SMALL_PARK = 'Small Park',
  TAVERN = 'Tavern',
  BATHHOUSE = 'Bathhouse',
  AMPHITHEATER = 'Amphitheater',
  MARKET = 'Market',
  WALL = 'Wall',
  CATHEDRAL = 'Cathedral',
  CASTLE = 'Castle'
}

export type MarketTradeResource = 'wood' | 'food';
export type MarketTradeAction = 'buy' | 'sell';

export interface MarketTradeRequest {
  action: MarketTradeAction;
  resource: MarketTradeResource;
  amount?: number;
}

export interface BuildingDef {
  type: BuildingType;
  name: string;
  cost: BuildingCost;
  width: number;
  height: number;
  color: number;
  description: string;
  maxHp: number; // NEW
  territoryRadius?: number;
  effectRadius?: number;
  populationBonus?: number;
  happinessBonus?: number;
  workerNeeds?: number;
}

export enum UnitType {
  VILLAGER = 'Villager',
  PIKESMAN = 'Pikesman', // Standard Infantry (Medium Squad)
  CAVALRY = 'Cavalry', // Fast, Heavy (Small Squad)
  LEGION = 'Legion', // Massive Infantry (Large Squad)
  ARCHER = 'Archer', // Ranged Unit
  ANIMAL = 'Animal',
  SLINGER = 'Slinger', // Cheap early ranged (Village Age)
  AXEMAN = 'Axeman', // Anti-building melee (Town Age)
  HOPLITE = 'Hoplite', // Elite shielded spearman (City-State Age)
  CHARIOT = 'Chariot', // Elite ranged cavalry (City-State Age)
  RAM = 'Battering Ram' // Siege unit: high CRUSH vs buildings, slow and fragile
}

export enum UnitState {
  IDLE = 'idle',
  MOVING_TO_WORK = 'moving_to_work',
  WORKING = 'working',
  GATHERING = 'gathering',
  CARRYING = 'carrying',
  MOVING_TO_RALLY = 'moving_to_rally',
  WANDERING = 'wandering',
  CHASING = 'chasing',
  ATTACKING = 'attacking',
  ATTACK_MOVE = 'attack_move',


}

/** Per-soldier steering mode within a squad. */
export enum SoldierSteeringMode {
  /** Soldier follows formation slot strictly. */
  FORMATION = 'formation',
  /** Soldier engages in melee: 1v1 lock, flank wrap, charge impulse. */
  COMBAT = 'combat'
}

export interface UnitStats {
  maxHp: number;
  attack: number;
  range: number;
  attackSpeed: number; // ms
  speed: number;
  // Squad System
  squadSize: number; // Max visual soldiers
  squadSpacing: number; // Distance between soldiers
  squadColor: number;
}


/** A combat target that may be either a unit (Arc) or a building (Rectangle/Image). */
export interface DamageableTarget {
  x: number;
  y: number;
  scene?: Phaser.Scene;
  getData(key: string): unknown;
  takeDamage?: (amount: number, attackShare?: number) => void;
}

export interface GameUnit {
  x: number;
  y: number;
  scene: Phaser.Scene;
  getData(key: string): unknown;
  setData(key: string, value: unknown): GameUnit;
  unitType: UnitType;
  state: UnitState;
  target: DamageableTarget | null;
  path: Phaser.Math.Vector2[] | null;
  pathStep: number;
  pathCreatedAt: number;
  body?: unknown;
  active?: boolean;
  setPosition?: (x: number, y: number) => unknown;
  lastAttackTime?: number;
  // Projectiles can share one attack's flat armor and minimum damage.
  takeDamage?: (amount: number, attackShare?: number) => void;
  isSelected?: boolean;
  setSelected?: (selected: boolean) => void;
  visual?: Phaser.GameObjects.Container;
  flowTarget?: { x: number; y: number };
  /** Per-unit fluid deformation offset applied by LiquidCombatSystem. */
  modifiedOffset?: { x: number; y: number };
}

export interface VillagerData {
  id: string;
  x: number;
  y: number;
  owner: number;
  state: UnitState;
  jobBuilding?: Phaser.GameObjects.GameObject;
  path?: Phaser.Math.Vector2[];
  pathStep?: number;
  visual?: Phaser.GameObjects.Container;
  // Spatial economy carry state
  carryAmount: number;
  carryType: 'wood' | 'food' | 'gold' | null;
  gatherTimer: number;
  targetResource?: Phaser.GameObjects.GameObject;
  rallyPoint?: { x: number; y: number };
}

export enum AnimalSpecies {
  DEER = 'deer',
  WOLF = 'wolf',
  BOAR = 'boar',
  RABBIT = 'rabbit',
}

export enum Season {
  SPRING = 'spring',
  SUMMER = 'summer',
  AUTUMN = 'autumn',
  WINTER = 'winter',
}

export interface AnimalData {
  id: string;
  x: number;
  y: number;
  state: UnitState;
  species: AnimalSpecies;
  hp: number;
  maxHp: number;
  speed: number;
  owner: number;        // -1 neutral
  fearRange: number;    // flee distance
  attackRange: number;  // attack distance (0 = passive)
  attackDamage: number; // damage per hit (0 = passive)
  foodValue: number;    // food dropped on death
  herdId: number;       // group id for herding (-1 = no herd)
  breedCooldown: number; // ms remaining until can breed
  visual?: Phaser.GameObjects.Container;
  wanderDest?: Phaser.Math.Vector2;
}

export interface TerrainModifiers {
  movementSpeed: number;  // 0.7 (uphill) to 1.3 (downhill)
  attackBonus: number;    // +10% on high ground
  defenseBonus: number;   // +5% on high ground
}

export interface SlopeInfo {
  slope: number;          // 0.0 (flat) to 1.0+ (steep)
  isBuildable: boolean;   // false if slope > MAX_BUILDABLE_SLOPE
}

// ─── Unit Abilities ──────────────────────────────────────────────────────
export enum UnitAbility {
  SHIELD_WALL = 'shield_wall',      // Pikeman: +50% armor for 5s, can't move
  RAIN_FIRE = 'rain_fire',           // Archer: volley attack hitting area
  CHARGE = 'charge',                 // Cavalry: 2x damage on first hit after sprinting
}

// ─── Research System ─────────────────────────────────────────────────────
export enum TechId {
  WOODCUTTING_I = 'woodcutting_i',
  FORAGING_I = 'foraging_i',
  IRON_WORKING = 'iron_working',
  CARRIAGE = 'carriage',
  FORTIFICATION = 'fortification',
  LOGISTICS = 'logistics',
  SIEGE_ENGINEERING = 'siege_engineering',
  CIVIL_SERVICE = 'civil_service',
}

export interface TechDef {
  id: TechId;
  name: string;
  description: string;
  requiredAge: Age;
  hostBuildingTypes: BuildingType[];
  prereqs: TechId[];
  cost: BuildingCost;
  researchTimeMs: number;
  modifications: { path: string; multiply?: number; add?: number }[];
}

export interface ActiveResearch {
  techId: TechId;
  remainingMs: number;
  totalMs: number;
  hostBuildingKey: string | null;
  escrow: BuildingCost;
}

export interface PlayerTechSnapshot {
  completed: Set<TechId>;
  active: ActiveResearch | null;
  gatherMult: { wood: number; food: number; gold: number };
  damageMult: number;
  armorAdd: number;
  movementSpeedMult: number;
  buildingHpMult: number;
  siegeBuildingDmgMult?: number;   // multiplier vs buildings (siege engineering)
  popGrowthMult?: number;           // population growth rate multiplier (civil service)
  happinessDecayMult?: number;     // happiness decay multiplier (0.7 = 30% less)
}

// ─── Save/Load System ──────────────────────────────────────────────────
export interface SaveGame {
  version: number;
  timestamp: number;
  // Scene init params (needed to restart with same map)
  faction: FactionType;
  enemyFaction: FactionType;
  mapMode: MapMode;
  mapSize: MapSize;
  fowEnabled: boolean;
  peacefulMode: boolean;
  treatyLength: number; // seconds (canonical end-to-end; gameTime counts ms internally)
  aiDisabled: boolean;
  mapSeed: number;
  mapPreset: MapPreset;
  // Runtime game state
  gameTime: number;
  currentAge: Age;
  ageProgress: number;
  isAdvancing: boolean;
  nextAge: Age | null;
  currentSeason: Season;
  seasonTimer: number;
  resources: Resources;
  population: number;
  happiness: number;
  gameSpeed: number;
  taxRate?: number;
  bloomIntensity?: number;
  currentFormation?: FormationType;
  currentStance?: UnitStance;
  districtCustomNames?: Record<string, string>;
  settlementCustomNames?: Record<string, string>;
  emergentRoads?: SerializedEmergentRoads;
  logisticsState?: SerializedLogisticsState;
  recentMilitaryCasualties?: number;
  /** True when the player's Town Bell civic alarm was active at save time. */
  townBellActive?: boolean;
  // Entities
  units: SerializedUnit[];
  buildings: SerializedBuilding[];
  // Research
  research: {
    completedPlayer: TechId[];
    activePlayer: { techId: TechId; remainingMs: number } | null;
    completedAI: TechId[];
    activeAI?: { techId: TechId; remainingMs: number } | null;
  };
  // AI
  aiState: SerializedAIState;
  // Victory
  dominanceProgress: number;
  playerTerritoryPercent: number;
  gameResult: GameResult;
  victoryType: VictoryType;
}

export interface SerializedEmergentRoads {
  cellSize: number;
  cols: number;
  rows: number;
  /** Sparse [cellIndex, heat] tuples for active emergent road cells. */
  cells: [number, number][];
}

export interface SerializedLogisticsState {
  totalDeliveries: number;
  totalRaids: number;
  /** Active raid disruptions stored as remaining game-time ms so wall-clock time never expires them. */
  disruptedRoutes: Array<{ routeId: string; remainingMs: number }>;
}

export interface SerializedUnit {
  type: UnitType;
  owner: number;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  state: UnitState;
  stance: UnitStance;
  formation?: FormationType;
}

export interface SerializedBuilding {
  type: BuildingType;
  owner: number;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  workers: number;
  garrison?: Record<string, number>;
}

// ─── AI System ──────────────────────────────────────────────────────────
export interface BlueprintItem {
  type: BuildingType;
  x: number;
  y: number;
}

export interface SerializedAIState {
  personality: string;
  currentAge: Age;
  ageProgress: number;
  resources: Resources;
  baseX: number;
  baseY: number;
  buildIndex: number;
  selectedBlueprint: BlueprintItem[];
  nextAttackTime: number;
  lastEconomyTick: number;
  lastBuildTick: number;
  lastRecruitTick: number;
  lastDefenseTick: number;
  lastThreatCheck: number;
  lastAttackTick: number;
  lastTauntTime: number;
  hasSpawnedStartingForest: boolean;
  personalityBonusBuildings: number;
  aiCurrentAge: Age;
  aiAgeProgress: number;
  aiIsAdvancing: boolean;
}
