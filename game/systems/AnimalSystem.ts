import Phaser from 'phaser';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import { AnimalData, AnimalSpecies, Season, UnitState, GameUnit } from '../../types';
import { toIsoElevInto, type Point2D } from '../utils/iso';
import { MAP_WIDTH, MAP_HEIGHT, ANIMAL_SPECIES_STATS, SEASON_CONFIG } from '../../constants';
import {
  computeUrbanAvoidanceVector,
  isInsideUrbanDistrict,
  resolveWildlifeEcology,
  type DistrictZoneFootprint,
  type WildlifeEcologyModifiers,
} from '../runtime/WildlifeEcologyModel';

// ─── Constants ───────────────────────────────────────────────────────────
const MAX_PER_FRAME = 40;
const WANDER_CHANCE = 0.005;
const WANDER_RADIUS = 120;
const WANDER_ARRIVE_DIST_SQ = 64;        // 8²
const ATTACK_COOLDOWN_MS = 1000;
const DEATH_FADE_MS = 500;
const FLEE_SPEED_MULT = 1.3;
const HERD_FLEE_RADIUS_SQ = 90000;       // 300²
const HERD_JOIN_RADIUS_SQ = 40000;       // 200²
const BREED_NEARBY_RADIUS_SQ = 40000;    // 200²
const BREED_OFFSET = 50;
const HUNT_RADIUS = 200;
const RESPAWN_CHECK_MS = 30_000;          // check every 30 seconds
const RESPAWN_THRESHOLD = 3;              // respawn when species drops below this
const RESPAWN_URBAN_AVOID_ATTEMPTS = 8;   // bounded retries to keep respawns in wildlands
const VISUAL_CULL_MARGIN = 120;
const DEAD = 'dead' as UnitState;
const SHUTDOWN_EVENT = Phaser.Scenes?.Events?.SHUTDOWN ?? 'shutdown';
const MAX_WANDER_DEST_POOL = 128;

const ALL_SPECIES: readonly AnimalSpecies[] = Object.values(AnimalSpecies);

const IS_WOLF_PREY: Readonly<Record<AnimalSpecies, boolean>> = Object.freeze({
  [AnimalSpecies.DEER]: true,
  [AnimalSpecies.RABBIT]: true,
  [AnimalSpecies.WOLF]: false,
  [AnimalSpecies.BOAR]: false,
});

const MAX_POPULATION: Readonly<Record<AnimalSpecies, number>> = Object.freeze({
  [AnimalSpecies.DEER]: 30,
  [AnimalSpecies.WOLF]: 8,
  [AnimalSpecies.BOAR]: 10,
  [AnimalSpecies.RABBIT]: 40,
});

function resolveValidSpecies(species: unknown): AnimalSpecies | null {
  if (typeof species !== 'string') return null;
  return Object.prototype.hasOwnProperty.call(ANIMAL_SPECIES_STATS, species)
    ? (species as AnimalSpecies)
    : null;
}

const SPECIES_WEIGHTS: { species: AnimalSpecies; weight: number }[] = [
  { species: AnimalSpecies.DEER, weight: 40 },
  { species: AnimalSpecies.RABBIT, weight: 30 },
  { species: AnimalSpecies.BOAR, weight: 20 },
  { species: AnimalSpecies.WOLF, weight: 10 },
];

// ─── AnimalSystem ────────────────────────────────────────────────────────

type UnitFilter = 'player' | 'nonNeutral';

interface VisualSyncState {
  x: number;
  y: number;
  isoX: number;
  isoY: number;
  alpha: number;
  visible: boolean;
  positionDirty: boolean;
}

interface ViewportBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

export class AnimalSystem {
  private readonly context: GameContext<MainScene>;
  private animals: AnimalData[] = [];
  private nextId = 0;
  private herdCounter = 0;
  private updateOffset = 0;
  private respawnTimer = 0;
  private destroyed = false;
  private rng: Phaser.Math.RandomDataGenerator;
  /**
   * Per-animal attack cooldown, kept out of `wanderDest` so a wander target's
   * world y can never be read as a cooldown timer (which delayed the first bite
   * by up to a full map height).
   */
  private readonly attackCooldowns = new WeakMap<AnimalData, number>();
  private readonly visualSyncState = new WeakMap<AnimalData, VisualSyncState>();
  private readonly isoScratch: Point2D = { x: 0, y: 0 };
  private readonly wanderDestPool: Phaser.Math.Vector2[] = [];
  private readonly pendingDeathTimers = new Set<Phaser.Time.TimerEvent>();
  private readonly fleeQueueScratch: AnimalData[] = [];
  private readonly speciesCountScratch: Record<AnimalSpecies, number> = {
    [AnimalSpecies.DEER]: 0,
    [AnimalSpecies.WOLF]: 0,
    [AnimalSpecies.BOAR]: 0,
    [AnimalSpecies.RABBIT]: 0,
  };

  // ── Cached per-species ecology modifiers (recomputed only when season/hour changes) ──
  private cachedEcologySeason: Season | null = null;
  private cachedEcologyHour: number | undefined = undefined;
  private readonly ecologyCache: Partial<Record<AnimalSpecies, WildlifeEcologyModifiers>> = {};

  constructor(ctx: GameContext<MainScene> | MainScene) {
    this.context = normalizeGameContext(ctx);
    // Deterministic species rolls: derive a dedicated stream from the map seed.
    const seed = this.context.state.getSnapshot().mapSeed ?? 0;
    this.rng = new Phaser.Math.RandomDataGenerator([((seed + 999) >>> 0).toString()]);
    this.context.events?.once?.(SHUTDOWN_EVENT, this.destroy, this);
  }

  // ─── Public API ──────────────────────────────────────────────────────

  public spawnAnimal(x: number, y: number, species?: AnimalSpecies): AnimalData {
    const safeX = Number.isFinite(x) ? x : 0;
    const safeY = Number.isFinite(y) ? y : 0;
    let resolvedSpecies = resolveValidSpecies(species);
    if (!resolvedSpecies) {
      const roll = this.rng.frac() * 100;
      let cumulative = 0;
      resolvedSpecies = AnimalSpecies.DEER;
      for (const entry of SPECIES_WEIGHTS) {
        cumulative += entry.weight;
        if (roll < cumulative) { resolvedSpecies = entry.species; break; }
      }
    }

    const stats = ANIMAL_SPECIES_STATS[resolvedSpecies];
    const id = `animal_${this.nextId++}`;
    const herdId = this.assignHerdId(safeX, safeY, resolvedSpecies);

    const animal: AnimalData = {
      id, x: safeX, y: safeY,
      state: UnitState.IDLE,
      species: resolvedSpecies,
      hp: stats.maxHp,
      maxHp: stats.maxHp,
      speed: stats.speed,
      owner: -1,
      fearRange: stats.fearRange,
      attackRange: stats.attackRange,
      attackDamage: stats.attackDamage,
      foodValue: stats.foodValue,
      herdId,
      breedCooldown: stats.breedCooldownMs,
    };

    animal.visual = this.createVisual(animal);
    this.animals.push(animal);
    return animal;
  }

  public update(_time: number, delta: number): void {
    // Stress test: animals are pure decoration over thousands of units — strip AI/breeding entirely.
    if (this.destroyed || this.context.scene.stressTestConfig || !Number.isFinite(delta) || delta <= 0) return;
    const len = this.animals.length;
    const season = this.context.state.getSnapshot().currentSeason;
    const rawBreedRate = typeof season === 'string' && Object.prototype.hasOwnProperty.call(SEASON_CONFIG, season)
      ? SEASON_CONFIG[season].breedRate
      : 1;
    const breedRate = Number.isFinite(rawBreedRate) ? rawBreedRate : 1;

    if (len > 0) {
      const hour = this.context.systems?.getDayNightSystem?.()?.getState?.().hour;
      const view = this.context.scene.cameras?.main?.worldView as ViewportBounds | undefined;
      const terrainSystem = this.context.systems.getTerrainSystem();
      const unitSpatialHash = this.context.entities.getUnitSpatialHash();
      const count = Math.min(len, MAX_PER_FRAME);
      for (let i = 0; i < count; i++) {
        const idx = (this.updateOffset + i) % len;
        const animal = this.animals[idx];
        // A death inside this batch can shrink the list below the captured length.
        if (!animal || animal.state === DEAD) continue;

        const ecology = this.getCachedEcology(animal.species, season, hour);
        if (animal.state === UnitState.WANDERING) {
          this.updateWandering(animal, delta, ecology, unitSpatialHash);
        } else {
          this.tickBreeding(animal, delta, breedRate);
          const species = animal.species;
          if (species === AnimalSpecies.WOLF) {
            this.updateWolf(animal, delta, ecology, unitSpatialHash);
          } else if (species === AnimalSpecies.BOAR) {
            this.updateBoar(animal, delta, ecology, unitSpatialHash);
          } else {
            this.updatePrey(animal, delta, ecology, unitSpatialHash);
          }
        }

        this.syncVisual(animal, view, terrainSystem);
      }
      const postLen = this.animals.length;
      this.updateOffset = postLen > 0 ? (this.updateOffset + count) % postLen : 0;
    }

    // ─── Respawn check (runs even when all animals are dead) ─────────
    this.respawnTimer += delta;
    if (this.respawnTimer >= RESPAWN_CHECK_MS) {
      this.respawnTimer = 0;
      this.tickRespawn(breedRate);
    }
  }

  public getAnimals(): AnimalData[] {
    return this.animals;
  }

  public getAnimalsBySpecies(species: AnimalSpecies): AnimalData[] {
    return this.animals.filter(a => a.species === species && a.hp > 0);
  }

  public destroyAnimal(animal: AnimalData): void {
    this.clearWanderDest(animal);
    const idx = this.animals.indexOf(animal);
    if (idx !== -1) this.animals.splice(idx, 1);
    if (animal.visual) {
      animal.visual.destroy();
      animal.visual = undefined;
    }
  }

  public takeDamage(animal: AnimalData, amount: number): void {
    if (
      this.destroyed
      || !animal
      || animal.state === DEAD
      || !Number.isFinite(animal.hp)
      || animal.hp <= 0
      || !Number.isFinite(amount)
      || amount <= 0
    ) {
      return;
    }
    animal.hp -= amount;
    if (animal.hp <= 0) this.killAnimal(animal);
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.context.events?.off?.(SHUTDOWN_EVENT, this.destroy, this);
    for (const timer of this.pendingDeathTimers) {
      timer.remove?.(false);
    }
    this.pendingDeathTimers.clear();
    for (let i = 0; i < this.animals.length; i++) {
      this.animals[i].wanderDest = undefined;
      this.animals[i].visual?.destroy?.();
      this.animals[i].visual = undefined;
    }
    this.animals = [];
    this.wanderDestPool.length = 0;
    this.fleeQueueScratch.length = 0;
    this.updateOffset = 0;
    this.respawnTimer = 0;
  }

  // ─── Internal helpers ────────────────────────────────────────────────

  private getCachedEcology(species: AnimalSpecies, season: Season, hour: number | undefined): WildlifeEcologyModifiers {
    if (season !== this.cachedEcologySeason || hour !== this.cachedEcologyHour) {
      this.cachedEcologySeason = season;
      this.cachedEcologyHour = hour;
      for (let i = 0; i < ALL_SPECIES.length; i++) {
        delete this.ecologyCache[ALL_SPECIES[i]];
      }
    }
    let modifiers = this.ecologyCache[species];
    if (!modifiers) {
      modifiers = resolveWildlifeEcology(species, season, hour);
      this.ecologyCache[species] = modifiers;
    }
    return modifiers;
  }

  private countAliveBySpecies(species: AnimalSpecies): number {
    let count = 0;
    for (let i = 0; i < this.animals.length; i++) {
      const a = this.animals[i];
      if (a.species === species && a.hp > 0) count++;
    }
    return count;
  }

  private setWanderDest(animal: AnimalData, tx: number, ty: number): void {
    const existing = animal.wanderDest;
    if (existing) {
      if (typeof existing.set === 'function') {
        existing.set(tx, ty);
      } else {
        existing.x = tx;
        existing.y = ty;
      }
      return;
    }
    const pooled = this.wanderDestPool.pop();
    if (pooled) {
      if (typeof pooled.set === 'function') {
        pooled.set(tx, ty);
      } else {
        pooled.x = tx;
        pooled.y = ty;
      }
      animal.wanderDest = pooled;
    } else {
      animal.wanderDest = new Phaser.Math.Vector2(tx, ty);
    }
  }

  private clearWanderDest(animal: AnimalData): void {
    const dest = animal.wanderDest;
    if (!dest) return;
    if (dest instanceof Phaser.Math.Vector2 && this.wanderDestPool.length < MAX_WANDER_DEST_POOL) {
      this.wanderDestPool.push(dest);
    }
    animal.wanderDest = undefined;
  }

  // ─── Prey (Deer / Rabbit) ────────────────────────────────────────────

  private updatePrey(
    animal: AnimalData,
    delta: number,
    ecology: WildlifeEcologyModifiers,
    unitSpatialHash = this.context.entities.getUnitSpatialHash(),
  ): void {
    const threat = this.findNearestUnit(animal, animal.fearRange * ecology.fearRangeMult, 'player', unitSpatialHash);
    if (threat) {
      this.startFleeing(animal, (threat as Phaser.GameObjects.Image).x, (threat as Phaser.GameObjects.Image).y);
      return;
    }

    if (animal.state === UnitState.CHASING) {
      if (animal.wanderDest) {
        this.moveToward(animal, animal.wanderDest, delta, FLEE_SPEED_MULT * ecology.speedMult);
        const dx = animal.x - animal.wanderDest.x;
        const dy = animal.y - animal.wanderDest.y;
        if (dx * dx + dy * dy < WANDER_ARRIVE_DIST_SQ) {
          animal.state = UnitState.IDLE;
          this.clearWanderDest(animal);
        }
      } else {
        animal.state = UnitState.IDLE;
      }
      return;
    }

    if (animal.state === UnitState.IDLE && Math.random() < WANDER_CHANCE * ecology.wanderChanceMult) {
      this.startWandering(animal);
    }
  }

  private startFleeing(animal: AnimalData, threatX: number, threatY: number): void {
    if (!Number.isFinite(threatX) || !Number.isFinite(threatY)) return;
    const queue = this.fleeQueueScratch;
    queue.length = 0;
    queue.push(animal);
    let head = 0;

    try {
      while (head < queue.length) {
        const current = queue[head++];
        if (!Number.isFinite(current.x) || !Number.isFinite(current.y)) continue;
        const dx = current.x - threatX;
        const dy = current.y - threatY;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;

        this.setWanderDest(
          current,
          Phaser.Math.Clamp(current.x + (dx / dist) * WANDER_RADIUS * 1.5, 0, MAP_WIDTH),
          Phaser.Math.Clamp(current.y + (dy / dist) * WANDER_RADIUS * 1.5, 0, MAP_HEIGHT),
        );
        current.state = UnitState.CHASING;

        // Alert nearby herd members iteratively to avoid recursive call-stack growth
        if (current.herdId >= 0) {
          for (let i = 0; i < this.animals.length; i++) {
            const other = this.animals[i];
            if (other === current || other.herdId !== current.herdId) continue;
            if (other.hp <= 0 || other.state === DEAD || other.state === UnitState.CHASING) continue;
            const ddx = other.x - current.x;
            const ddy = other.y - current.y;
            if (ddx * ddx + ddy * ddy < HERD_FLEE_RADIUS_SQ) {
              other.state = UnitState.CHASING;
              queue.push(other);
            }
          }
        }
      }
    } finally {
      queue.length = 0;
    }
  }

  // ─── Wolf ────────────────────────────────────────────────────────────

  private updateWolf(
    animal: AnimalData,
    delta: number,
    ecology: WildlifeEcologyModifiers,
    unitSpatialHash = this.context.entities.getUnitSpatialHash(),
  ): void {
    // Attack player units in range
    const playerTarget = this.findNearestUnit(animal, animal.attackRange, 'player', unitSpatialHash);
    if (playerTarget) { this.attackUnitTarget(animal, playerTarget, delta); return; }

    // Hunt prey (widened at dusk/night and during Winter scarcity)
    const prey = this.findNearestPrey(animal, HUNT_RADIUS * ecology.huntRangeMult);
    if (prey) {
      const dx = prey.x - animal.x;
      const dy = prey.y - animal.y;
      const distSq = dx * dx + dy * dy;
      if (distSq <= animal.attackRange * animal.attackRange) {
        this.attackAnimalTarget(animal, prey, delta);
      } else {
        animal.state = UnitState.CHASING;
        this.moveToward(animal, prey, delta, ecology.speedMult);
      }
      return;
    }

    // Nothing to do: leave combat and wander. ATTACKING must be cleared too, or a
    // wolf whose prey died stays frozen in ATTACKING forever and never moves again.
    if (animal.state === UnitState.CHASING || animal.state === UnitState.ATTACKING) {
      animal.state = UnitState.IDLE;
      this.clearWanderDest(animal);
    }
    if (animal.state === UnitState.IDLE && Math.random() < WANDER_CHANCE * ecology.wanderChanceMult) {
      this.startWandering(animal);
    }
  }

  // ─── Boar ────────────────────────────────────────────────────────────

  private updateBoar(
    animal: AnimalData,
    delta: number,
    ecology: WildlifeEcologyModifiers,
    unitSpatialHash = this.context.entities.getUnitSpatialHash(),
  ): void {
    // Territorial: attack ANY non-neutral unit in range
    const target = this.findNearestUnit(animal, animal.attackRange * ecology.huntRangeMult, 'nonNeutral', unitSpatialHash);
    if (target) { this.attackUnitTarget(animal, target, delta); return; }

    if (animal.state === UnitState.ATTACKING) {
      animal.state = UnitState.IDLE;
      this.clearWanderDest(animal);
    }
    if (animal.state === UnitState.IDLE && Math.random() < WANDER_CHANCE * ecology.wanderChanceMult) {
      this.startWandering(animal);
    }
  }

  // ─── Attack Logic ────────────────────────────────────────────────────

  /**
   * Advances an animal's attack cooldown by `delta`. Returns true when a bite is
   * due. The cooldown lives in its own map, so a wander destination never leaks
   * into combat timing.
   */
  private tickAttackCooldown(animal: AnimalData, delta: number): boolean {
    if (!Number.isFinite(delta) || delta <= 0) return false;
    const remaining = (this.attackCooldowns.get(animal) ?? 0) - delta;
    if (remaining > 0) {
      this.attackCooldowns.set(animal, remaining);
      return false;
    }
    this.attackCooldowns.set(animal, ATTACK_COOLDOWN_MS);
    return true;
  }

  /** Attack a GameUnit (player or non-neutral). */
  private attackUnitTarget(animal: AnimalData, target: Phaser.GameObjects.GameObject, delta: number): void {
    animal.state = UnitState.ATTACKING;
    const targetImg = target as Phaser.GameObjects.Image;
    const distSq = Phaser.Math.Distance.BetweenPointsSquared(animal, targetImg);

    if (distSq > animal.attackRange * animal.attackRange) {
      this.moveToward(animal, targetImg, delta, 1.0);
      return;
    }

    if (this.tickAttackCooldown(animal, delta)) {
      // Route through combat pipeline (armor, health bar, death cleanup)
      const takeDamage = (target as unknown as GameUnit).takeDamage;
      if (typeof takeDamage === 'function') {
        takeDamage(animal.attackDamage);
      }
      // Show feedback on melee hit
      const feedback = this.context.systems.getFeedbackSystem();
      feedback.showDamageNumber(targetImg.x, targetImg.y, animal.attackDamage, 'Hack');
      feedback.showHitSpark(targetImg.x, targetImg.y, 'Hack');
    }
  }

  /** Attack another animal (wolf attacking prey). */
  private attackAnimalTarget(attacker: AnimalData, target: AnimalData, delta: number): void {
    attacker.state = UnitState.ATTACKING;

    if (this.tickAttackCooldown(attacker, delta)) {
      this.takeDamage(target, attacker.attackDamage);
      // Show feedback on melee hit
      const feedback = this.context.systems.getFeedbackSystem();
      feedback.showDamageNumber(target.x, target.y, attacker.attackDamage, 'Hack');
      feedback.showHitSpark(target.x, target.y, 'Hack');
    }
  }

  // ─── Wandering ───────────────────────────────────────────────────────

  private getUrbanDistricts(): readonly DistrictZoneFootprint[] | undefined {
    return this.context.systems?.getEmergentDistrictSystem?.()?.getDistricts?.();
  }

  private startWandering(animal: AnimalData): void {
    const dist = WANDER_RADIUS * (0.5 + Math.random() * 0.5);
    let dx: number;
    let dy: number;

    // Wild prey herds gently steer outward when urban districts expand around them
    const avoidance = animal.fearRange > 0
      ? computeUrbanAvoidanceVector(animal.x, animal.y, this.getUrbanDistricts())
      : null;

    if (avoidance) {
      const jitter = (Math.random() - 0.5) * 0.7;
      const baseAngle = Math.atan2(avoidance.dy, avoidance.dx) + jitter;
      dx = Math.cos(baseAngle) * dist;
      dy = Math.sin(baseAngle) * dist;
    } else {
      const angle = Math.random() * Math.PI * 2;
      dx = Math.cos(angle) * dist;
      dy = Math.sin(angle) * dist;
    }

    this.setWanderDest(
      animal,
      Phaser.Math.Clamp(animal.x + dx, 0, MAP_WIDTH),
      Phaser.Math.Clamp(animal.y + dy, 0, MAP_HEIGHT),
    );
    animal.state = UnitState.WANDERING;
  }

  private updateWandering(
    animal: AnimalData,
    delta: number,
    ecology: WildlifeEcologyModifiers,
    unitSpatialHash = this.context.entities.getUnitSpatialHash(),
  ): void {
    if (!animal.wanderDest) { animal.state = UnitState.IDLE; return; }

    // Prey check for threats mid-walk
    if (animal.fearRange > 0) {
      const threat = this.findNearestUnit(animal, animal.fearRange * ecology.fearRangeMult, 'player', unitSpatialHash);
      if (threat) { this.startFleeing(animal, (threat as Phaser.GameObjects.Image).x, (threat as Phaser.GameObjects.Image).y); return; }
    }

    this.moveToward(animal, animal.wanderDest, delta, ecology.speedMult);
    const dx = animal.x - animal.wanderDest.x;
    const dy = animal.y - animal.wanderDest.y;
    if (dx * dx + dy * dy < WANDER_ARRIVE_DIST_SQ) {
      animal.state = UnitState.IDLE;
      this.clearWanderDest(animal);
    }
  }

  // ─── Movement ────────────────────────────────────────────────────────

  private moveToward(animal: AnimalData, dest: { x: number; y: number }, delta: number, speedMult: number): void {
    if (
      !Number.isFinite(animal.x)
      || !Number.isFinite(animal.y)
      || !Number.isFinite(animal.speed)
      || animal.speed <= 0
      || !Number.isFinite(dest.x)
      || !Number.isFinite(dest.y)
      || !Number.isFinite(delta)
      || delta <= 0
      || !Number.isFinite(speedMult)
      || speedMult <= 0
    ) {
      return;
    }
    const dx = dest.x - animal.x;
    const dy = dest.y - animal.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist < 1) return;

    const move = Math.min((animal.speed * speedMult * delta) / 1000, dist);
    animal.x = Phaser.Math.Clamp(animal.x + (dx / dist) * move, 0, MAP_WIDTH);
    animal.y = Phaser.Math.Clamp(animal.y + (dy / dist) * move, 0, MAP_HEIGHT);
  }

  // ─── Spatial Queries ─────────────────────────────────────────────────

  /**
   * Find nearest unit in spatial hash matching the filter.
   * 'player'   → owner === 0 (for prey fleeing / wolf hunting)
   * 'nonNeutral' → owner !== -1 (for boar territorial aggression)
   */
  private findNearestUnit(
    animal: AnimalData,
    range: number,
    filter: UnitFilter,
    hash = this.context.entities.getUnitSpatialHash(),
  ): Phaser.GameObjects.GameObject | null {
    if (!hash || !Number.isFinite(range) || range <= 0) return null;
    const nearby = hash.query(animal.x, animal.y, range);
    let bestDistSq = range * range;
    let best: Phaser.GameObjects.GameObject | null = null;

    for (const unit of nearby) {
      if (unit.active === false) continue;
      if (!Number.isFinite(unit.x) || !Number.isFinite(unit.y)) continue;
      const owner = unit.getData?.('owner') as number | undefined;
      if (filter === 'player' && owner !== 0) continue;
      if (filter === 'nonNeutral' && (owner === undefined || owner === -1)) continue;
      const hp = unit.getData?.('hp') as number | undefined;
      if (hp !== undefined && hp <= 0) continue;

      const dx = unit.x - animal.x;
      const dy = unit.y - animal.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestDistSq) { bestDistSq = d2; best = unit; }
    }
    return best;
  }

  private findNearestPrey(animal: AnimalData, range: number): AnimalData | null {
    if (!Number.isFinite(range) || range <= 0 || !Number.isFinite(animal.x) || !Number.isFinite(animal.y)) {
      return null;
    }
    let bestDistSq = range * range;
    let best: AnimalData | null = null;

    for (const other of this.animals) {
      if (
        other === animal
        || !Object.prototype.hasOwnProperty.call(IS_WOLF_PREY, other.species)
        || !IS_WOLF_PREY[other.species]
        || other.hp <= 0
        || !Number.isFinite(other.x)
        || !Number.isFinite(other.y)
      ) {
        continue;
      }
      const dx = other.x - animal.x;
      const dy = other.y - animal.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestDistSq) { bestDistSq = d2; best = other; }
    }
    return best;
  }

  private findNearbySameSpecies(animal: AnimalData): AnimalData | null {
    for (const other of this.animals) {
      if (other === animal || other.species !== animal.species || other.hp <= 0) continue;
      const dx = other.x - animal.x;
      const dy = other.y - animal.y;
      if (dx * dx + dy * dy < BREED_NEARBY_RADIUS_SQ) return other;
    }
    return null;
  }

  // ─── Breeding ────────────────────────────────────────────────────────

  private tickBreeding(animal: AnimalData, delta: number, breedRate: number): void {
    if (!Number.isFinite(animal.hp) || animal.hp <= 0) return;
    if (!Number.isFinite(breedRate) || breedRate <= 0) return; // Winter: no breeding
    if (!Number.isFinite(animal.breedCooldown)) {
      const validSpecies = resolveValidSpecies(animal.species);
      animal.breedCooldown = validSpecies ? ANIMAL_SPECIES_STATS[validSpecies].breedCooldownMs : 60_000;
      return;
    }

    animal.breedCooldown -= delta * breedRate;
    if (animal.breedCooldown > 0) return;

    const speciesCount = this.countAliveBySpecies(animal.species);
    if (speciesCount >= MAX_POPULATION[animal.species]) {
      animal.breedCooldown = ANIMAL_SPECIES_STATS[animal.species].breedCooldownMs * 0.5;
      return;
    }

    const partner = this.findNearbySameSpecies(animal);
    if (partner) {
      const ox = (Math.random() - 0.5) * BREED_OFFSET * 2;
      const oy = (Math.random() - 0.5) * BREED_OFFSET * 2;
      this.spawnAnimal(
        Phaser.Math.Clamp(animal.x + ox, 0, MAP_WIDTH),
        Phaser.Math.Clamp(animal.y + oy, 0, MAP_HEIGHT),
        animal.species,
      );
      const cd = ANIMAL_SPECIES_STATS[animal.species].breedCooldownMs;
      animal.breedCooldown = cd;
      partner.breedCooldown = cd * 0.75;
    }
  }

  // ─── Respawn ──────────────────────────────────────────────────────

  /** Periodic safety net: if a species is below RESPAWN_THRESHOLD, spawn one in the wildlands outside urban districts. */
  private tickRespawn(breedRate: number): void {
    if (!Number.isFinite(breedRate) || breedRate <= 0) return; // Winter: no respawn

    const districts = this.getUrbanDistricts();
    const counts = this.speciesCountScratch;
    counts[AnimalSpecies.DEER] = 0;
    counts[AnimalSpecies.WOLF] = 0;
    counts[AnimalSpecies.BOAR] = 0;
    counts[AnimalSpecies.RABBIT] = 0;
    for (let i = 0; i < this.animals.length; i++) {
      const a = this.animals[i];
      if (a && a.hp > 0 && Object.prototype.hasOwnProperty.call(counts, a.species)) {
        counts[a.species]++;
      }
    }

    for (let i = 0; i < ALL_SPECIES.length; i++) {
      const species = ALL_SPECIES[i];
      const count = counts[species];
      if (count >= RESPAWN_THRESHOLD) continue;
      if (count >= MAX_POPULATION[species]) continue;

      // Pick a deterministic wildland position outside urban district footprints
      let x = this.rng.frac() * MAP_WIDTH;
      let y = this.rng.frac() * MAP_HEIGHT;
      for (let attempt = 0; attempt < RESPAWN_URBAN_AVOID_ATTEMPTS; attempt++) {
        if (!isInsideUrbanDistrict(x, y, districts)) break;
        x = this.rng.frac() * MAP_WIDTH;
        y = this.rng.frac() * MAP_HEIGHT;
      }
      this.spawnAnimal(x, y, species);
    }
  }

  // ─── Herding ─────────────────────────────────────────────────────────

  private assignHerdId(x: number, y: number, species: AnimalSpecies): number {
    if (species !== AnimalSpecies.DEER && species !== AnimalSpecies.RABBIT) return -1;

    for (const other of this.animals) {
      if (other.species !== species || other.herdId < 0 || other.hp <= 0) continue;
      const dx = other.x - x;
      const dy = other.y - y;
      if (dx * dx + dy * dy < HERD_JOIN_RADIUS_SQ) return other.herdId;
    }
    return this.herdCounter++;
  }

  // ─── Death ───────────────────────────────────────────────────────────

  private killAnimal(animal: AnimalData): void {
    if (this.destroyed || animal.state === DEAD) return;
    animal.state = DEAD;
    animal.hp = 0;
    this.clearWanderDest(animal);

    this.context.systems.getProceduralSound()?.playDeath(animal.x, animal.y, animal.species);

    if (animal.foodValue > 0) {
      this.context.state.addResources({ food: animal.foodValue });
      this.context.systems.getFeedbackSystem()?.showFloatingText(
        animal.x, animal.y, `+${animal.foodValue} Food`, '#facc15',
      );
    }

    let completed = false;
    let timerRef: Phaser.Time.TimerEvent | undefined;
    timerRef = this.context.scene.time.delayedCall(DEATH_FADE_MS, () => {
      completed = true;
      if (timerRef) {
        this.pendingDeathTimers.delete(timerRef);
        timerRef = undefined;
      }
      if (this.destroyed) return;
      animal.visual?.setAlpha(0);
      this.destroyAnimal(animal);
      // Notify if this species is at respawn threshold
      if (this.countAliveBySpecies(animal.species) < RESPAWN_THRESHOLD) {
        this.context.systems.getFeedbackSystem()?.notifyAnimalDepleted(animal.species);
      }
    });
    if (timerRef && !completed && !this.destroyed) {
      this.pendingDeathTimers.add(timerRef);
    }
  }

  // ─── Visuals ─────────────────────────────────────────────────────────

  private createVisual(animal: AnimalData): Phaser.GameObjects.Container {
    const stats = ANIMAL_SPECIES_STATS[animal.species];
    const visual = this.context.scene.add.container(0, 0);

    this.context.entities.getWorldVisuals().add(visual);
    if (this.context.scene.worldLayer) this.context.scene.worldLayer.add(visual);
    if (this.context.scene.uiCamera) this.context.scene.uiCamera.ignore(visual);

    const gfx = this.context.scene.add.graphics();
    gfx.fillStyle(stats.color, 1).fillEllipse(0, 0, stats.scaleX, stats.scaleY);

    // Species-specific accent marks
    if (animal.species === AnimalSpecies.WOLF) {
      gfx.fillStyle(0x455A64, 1).fillEllipse(stats.scaleX * 0.3, -stats.scaleY * 0.2, 4, 3);
    } else if (animal.species === AnimalSpecies.BOAR) {
      gfx.fillStyle(0xD7CCC8, 1).fillEllipse(stats.scaleX * 0.35, 0, 3, 2);
    } else if (animal.species === AnimalSpecies.RABBIT) {
      gfx.fillStyle(0xFFFFFF, 0.6).fillEllipse(0, -1, stats.scaleX * 0.5, stats.scaleY * 0.4);
    }

    visual.add(gfx);
    visual.setScale(0.8);
    if (!this.context.scene.worldLayer) this.context.scene.add.existing(visual);

    const rawH = this.context.systems.getTerrainSystem()?.getHeightAt?.(animal.x, animal.y);
    const h = typeof rawH === 'number' && Number.isFinite(rawH) ? rawH : 0;
    const iso = toIsoElevInto(this.isoScratch, animal.x, animal.y, h);
    visual.setPosition(iso.x, iso.y).setDepth(iso.y);

    const hitRadius = Math.max(stats.scaleX, stats.scaleY) * 0.5;
    visual.setInteractive(new Phaser.Geom.Circle(0, 0, hitRadius), Phaser.Geom.Circle.Contains);

    visual.setData('type', 'animal');
    visual.setData('data', animal);
    visual.setData('unitType', 'Animal');

    this.visualSyncState.set(animal, {
      x: animal.x,
      y: animal.y,
      isoX: iso.x,
      isoY: iso.y,
      alpha: 1,
      visible: true,
      positionDirty: false,
    });

    return visual;
  }

  private syncVisual(
    animal: AnimalData,
    view?: ViewportBounds,
    terrainSystem = this.context.systems.getTerrainSystem(),
  ): void {
    if (!animal.visual) return;
    if (!Number.isFinite(animal.x) || !Number.isFinite(animal.y)) {
      const state = this.visualSyncState.get(animal);
      if (!state || state.visible) {
        animal.visual.setVisible?.(false);
        if (state) state.visible = false;
      }
      return;
    }

    const hasValidView = Boolean(
      view
      && Number.isFinite(view.x)
      && Number.isFinite(view.y)
      && Number.isFinite(view.right)
      && Number.isFinite(view.bottom)
      && view.width > 0
      && view.height > 0,
    );

    // Elevation-invariant horizontal cull skips terrain height lookups for off-screen moving wildlife.
    let state = this.visualSyncState.get(animal);
    if (hasValidView && view) {
      const rawIsoX = animal.x - animal.y;
      if (rawIsoX < view.x - VISUAL_CULL_MARGIN || rawIsoX > view.right + VISUAL_CULL_MARGIN) {
        if (!state) {
          animal.visual.setVisible?.(false);
          this.visualSyncState.set(animal, {
            x: Number.NaN,
            y: Number.NaN,
            isoX: rawIsoX,
            isoY: 0,
            alpha: 1,
            visible: false,
            positionDirty: true,
          });
        } else if (state.visible) {
          animal.visual.setVisible?.(false);
          state.visible = false;
        }
        return;
      }
    }

    if (!state) {
      const rawH = terrainSystem?.getHeightAt?.(animal.x, animal.y);
      const h = typeof rawH === 'number' && Number.isFinite(rawH) ? rawH : 0;
      const iso = toIsoElevInto(this.isoScratch, animal.x, animal.y, h);
      state = {
        x: animal.x,
        y: animal.y,
        isoX: iso.x,
        isoY: iso.y,
        alpha: 1,
        visible: true,
        positionDirty: true,
      };
      this.visualSyncState.set(animal, state);
    } else if (animal.x !== state.x || animal.y !== state.y) {
      const rawH = terrainSystem?.getHeightAt?.(animal.x, animal.y);
      const h = typeof rawH === 'number' && Number.isFinite(rawH) ? rawH : 0;
      const iso = toIsoElevInto(this.isoScratch, animal.x, animal.y, h);
      state.x = animal.x;
      state.y = animal.y;
      state.isoX = iso.x;
      state.isoY = iso.y;
      state.positionDirty = true;
    }

    const visible = !hasValidView || !view
      || (state.isoX >= view.x - VISUAL_CULL_MARGIN
        && state.isoX <= view.right + VISUAL_CULL_MARGIN
        && state.isoY >= view.y - VISUAL_CULL_MARGIN
        && state.isoY <= view.bottom + VISUAL_CULL_MARGIN);

    if (visible !== state.visible) {
      animal.visual.setVisible?.(visible);
      state.visible = visible;
    }
    if (!visible) return;

    if (state.positionDirty) {
      animal.visual.setPosition(state.isoX, state.isoY).setDepth(state.isoY);
      state.positionDirty = false;
    }

    const targetAlpha = animal.state === UnitState.CHASING && animal.fearRange > 0 ? 0.85 : 1;
    if (targetAlpha !== state.alpha) {
      animal.visual.setAlpha(targetAlpha);
      state.alpha = targetAlpha;
    }
  }
}
