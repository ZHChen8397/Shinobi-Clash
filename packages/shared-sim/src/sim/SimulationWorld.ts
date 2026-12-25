import type { Direction4, GameConfigBundle, TeamId, TileCoord, WeaponId } from '../types/config.js';
import {
  IDLE_FIGHTER_INPUT,
  type ApplyHitParams,
  type ApplyHitResult,
  type FighterInput,
  type FighterState,
  type MoveKind,
  type SimulationWorldOptions,
  type SpawnFighterParams,
  type WorldEvent,
  type WorldSnapshot,
} from '../types/sim.js';
import {
  collectWalkableTiles,
  computeSweptCircleImpactTime,
  oppositeDirection,
  selectDeterministicRespawnTile,
} from './dashCollision.js';
import { directionToStep, isTileWalkable, traceCardinalGridPath } from './gridCollision.js';
import { computeWorldStateHash } from './hash.js';
import { DEFAULT_WORLD_RNG_SEED, normalizePrngSeed } from './prng.js';
import {
  clampResource,
  computeMoveSpBudget,
  isLowSpWarning,
  normalizeZero,
} from './resources.js';
import {
  canAffordWeaponAttack,
  computeWeaponAttackSpCost,
  getWeaponTotalTicks,
  resolveWeaponAttackFrame,
} from './weaponAttack.js';

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function clampInt(value: number, min: number, max: number): number {
  const rounded = Math.trunc(value);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

function cloneFighter(fighter: FighterState): FighterState {
  return { ...fighter };
}

function cloneEvent(event: WorldEvent): WorldEvent {
  switch (event.type) {
    case 'dash_hit':
      return { ...event };
    case 'dash_clash':
      return {
        ...event,
        bounceTargetA: { ...event.bounceTargetA },
        bounceTargetB: { ...event.bounceTargetB },
      };
    case 'fighter_kill':
      return {
        ...event,
        teamKills: { ...event.teamKills },
      };
    case 'fighter_respawn':
      return {
        ...event,
        tile: { ...event.tile },
      };
    case 'weapon_attack_start':
      return { ...event };
    case 'weapon_attack_denied':
      return { ...event };
  }
}

interface TickMotionRecord {
  kind: MoveKind;
  dir: Direction4 | null;
  startTick: number;
}

interface SweptCollisionCandidate {
  idA: string;
  idB: string;
  toi: number;
}

/**
 * Deterministic 30Hz simulation world with zero rendering or DOM dependencies.
 * All time progression occurs strictly via discrete integer ticks (`step`).
 * Movement is strictly 4-directional (N / S / E / W) grid drag-and-release
 * executing a snappy fixed-duration dash (`dashDurationTicks`, ~133ms) with quadratic ease-out.
 */
export class SimulationWorld {
  readonly config: GameConfigBundle;
  readonly tickRate: number;
  readonly fixedDtSec: number;

  private tick = 0;
  private rngState: number;
  private readonly initialRngSeed: number;
  private readonly walkableTiles: readonly TileCoord[];
  private readonly fighters = new Map<string, FighterState>();
  private readonly teamKills: Record<TeamId, number> = { red: 0, blue: 0 };
  private tickEvents: WorldEvent[] = [];

  constructor(config: GameConfigBundle, options?: SimulationWorldOptions) {
    this.config = config;
    this.tickRate = config.balance.tickRate;
    this.fixedDtSec = 1 / this.tickRate;
    this.initialRngSeed = normalizePrngSeed(options?.rngSeed ?? DEFAULT_WORLD_RNG_SEED);
    this.rngState = this.initialRngSeed;
    this.walkableTiles = collectWalkableTiles(config.map);
  }

  getTick(): number {
    return this.tick;
  }

  getRngState(): number {
    return this.rngState;
  }

  getTeamKills(): Record<TeamId, number> {
    return { red: this.teamKills.red, blue: this.teamKills.blue };
  }

  getLastEvents(): WorldEvent[] {
    return this.tickEvents.map(cloneEvent);
  }

  resetMatchScores(resetRng = false): void {
    this.teamKills.red = 0;
    this.teamKills.blue = 0;
    for (const fighter of this.fighters.values()) {
      fighter.kills = 0;
      fighter.deaths = 0;
    }
    if (resetRng) {
      this.rngState = this.initialRngSeed;
    }
  }

  private clearFighterMotion(fighter: FighterState): void {
    fighter.isMoving = false;
    fighter.moveKind = 'none';
    fighter.moveStartTick = -1;
    fighter.moveDir = null;
    fighter.moveStartX = null;
    fighter.moveStartY = null;
    fighter.moveTargetX = null;
    fighter.moveTargetY = null;
    fighter.moveElapsedTicks = 0;
    fighter.moveDurationTicks = 0;
    fighter.moveSpCostTotal = 0;
    fighter.moveSpSpent = 0;
  }

  private clearFighterCharge(fighter: FighterState): void {
    fighter.isHoldingDeadzone = false;
    fighter.chargePhase = 'none';
    fighter.chargeHoldTicks = 0;
  }

  private clearFighterAttack(fighter: FighterState): void {
    fighter.attackWeaponId = null;
    fighter.attackPhase = 'none';
    fighter.attackDir = null;
    fighter.attackTick = 0;
    fighter.attackTotalTicks = 0;
    fighter.attackSpPaid = 0;
    fighter.attackRefunded = false;
    fighter.attackStepCancelOpen = false;
  }

  spawnFighter(params: SpawnFighterParams): FighterState {
    if (this.fighters.has(params.id)) {
      throw new Error(`Fighter "${params.id}" already exists in SimulationWorld`);
    }

    const defaultSpawn =
      params.team === 'red'
        ? (this.config.map.spawns.red[1] ?? this.config.map.spawns.red[0])
        : (this.config.map.spawns.blue[1] ?? this.config.map.spawns.blue[0]);

    const radius = this.config.balance.fighter.collisionRadiusTiles;
    const rawX =
      params.x !== undefined
        ? params.x
        : params.tile !== undefined
          ? params.tile.x + 0.5
          : (defaultSpawn?.x ?? 1) + 0.5;
    const rawY =
      params.y !== undefined
        ? params.y
        : params.tile !== undefined
          ? params.tile.y + 0.5
          : (defaultSpawn?.y ?? 1) + 0.5;

    const x = normalizeZero(clamp(rawX, 1 + radius, this.config.map.width - 1 - radius));
    const y = normalizeZero(clamp(rawY, 1 + radius, this.config.map.height - 1 - radius));
    const spawnTileX = Math.floor(x);
    const spawnTileY = Math.floor(y);
    if (!isTileWalkable(this.config.map, spawnTileX, spawnTileY)) {
      throw new Error(`Spawn tile (${spawnTileX}, ${spawnTileY}) is blocked by cover or wall`);
    }

    const { maxHp, maxSp, maxSoul, lowSpWarningRatio } = this.config.balance.fighter;
    const weaponId: WeaponId = params.weaponId ?? 'kunai';
    if (!this.config.weapons[weaponId]) {
      throw new Error(`Unknown weaponId "${weaponId}"`);
    }
    const hp = clampResource(params.hp ?? maxHp, maxHp);
    const sp = clampResource(params.sp ?? maxSp, maxSp);
    const soul = clampResource(params.soul ?? 0, maxSoul);
    const infiniteSpTicks = Math.max(0, Math.trunc(params.infiniteSpTicks ?? 0));
    const invulnerableTicks = Math.max(0, Math.trunc(params.invulnerableTicks ?? 0));

    const fighter: FighterState = {
      id: params.id,
      team: params.team,
      x,
      y,
      prevX: x,
      prevY: y,
      vx: 0,
      vy: 0,
      radius,
      facing: params.facing ?? (params.team === 'red' ? 'E' : 'W'),
      hp,
      sp,
      soul,
      coins: this.config.balance.economy.startingCoins,
      lowSpWarning: isLowSpWarning(sp, maxSp, lowSpWarningRatio),
      infiniteSpTicks,
      weaponId,
      attackWeaponId: null,
      attackPhase: 'none',
      attackDir: null,
      attackTick: 0,
      attackTotalTicks: 0,
      attackSpPaid: 0,
      attackRefunded: false,
      attackStepCancelOpen: false,
      attackCooldownTicks: 0,
      attackCooldownTotalTicks: 0,
      isMoving: false,
      moveKind: 'none',
      moveStartTick: -1,
      moveDir: null,
      moveStartX: null,
      moveStartY: null,
      moveTargetX: null,
      moveTargetY: null,
      moveElapsedTicks: 0,
      moveDurationTicks: 0,
      moveSpCostTotal: 0,
      moveSpSpent: 0,
      isHoldingDeadzone: false,
      chargePhase: 'none',
      chargeHoldTicks: 0,
      staggerTicks: 0,
      invulnerableTicks,
      respawnTicks: 0,
      respawnReason: 'none',
      kills: 0,
      deaths: 0,
    };

    this.fighters.set(fighter.id, fighter);
    return cloneFighter(fighter);
  }

  resetFighterPosition(
    id: string,
    tileX: number,
    tileY: number,
    facing?: Direction4,
    resetResources = false,
  ): void {
    const fighter = this.fighters.get(id);
    if (!fighter) return;
    const minX = 1;
    const maxX = Math.max(1, this.config.map.width - 2);
    const minY = 1;
    const maxY = Math.max(1, this.config.map.height - 2);
    const x = normalizeZero(clampInt(tileX, minX, maxX) + 0.5);
    const y = normalizeZero(clampInt(tileY, minY, maxY) + 0.5);
    fighter.x = x;
    fighter.y = y;
    fighter.prevX = x;
    fighter.prevY = y;
    fighter.vx = 0;
    fighter.vy = 0;
    this.clearFighterMotion(fighter);
    this.clearFighterCharge(fighter);
    this.clearFighterAttack(fighter);
    fighter.attackCooldownTicks = 0;
    fighter.attackCooldownTotalTicks = 0;
    fighter.staggerTicks = 0;
    fighter.invulnerableTicks = 0;
    fighter.respawnTicks = 0;
    fighter.respawnReason = 'none';
    if (facing !== undefined) {
      fighter.facing = facing;
    }
    if (resetResources) {
      const { maxHp, maxSp, lowSpWarningRatio } = this.config.balance.fighter;
      fighter.hp = maxHp;
      fighter.sp = maxSp;
      fighter.soul = 0;
      fighter.infiniteSpTicks = 0;
      fighter.lowSpWarning = isLowSpWarning(fighter.sp, maxSp, lowSpWarningRatio);
    }
  }

  grantInfiniteSp(id: string, durationTicks: number): void {
    const fighter = this.fighters.get(id);
    if (!fighter) return;
    const ticks = Math.max(0, Math.trunc(durationTicks));
    fighter.infiniteSpTicks = Math.max(fighter.infiniteSpTicks, ticks);
  }

  grantInvulnerability(id: string, durationTicks: number): void {
    const fighter = this.fighters.get(id);
    if (!fighter) return;
    const ticks = Math.max(0, Math.trunc(durationTicks));
    fighter.invulnerableTicks = Math.max(fighter.invulnerableTicks, ticks);
  }

  restoreFighterSp(id: string): void {
    const fighter = this.fighters.get(id);
    if (!fighter) return;
    const { maxSp, lowSpWarningRatio } = this.config.balance.fighter;
    fighter.sp = maxSp;
    fighter.lowSpWarning = isLowSpWarning(fighter.sp, maxSp, lowSpWarningRatio);
  }

  setFighterWeapon(id: string, weaponId: WeaponId, force = false): boolean {
    const fighter = this.fighters.get(id);
    if (!fighter || !this.config.weapons[weaponId]) return false;
    if (
      !force &&
      (fighter.isMoving ||
        fighter.attackPhase !== 'none' ||
        fighter.staggerTicks > 0 ||
        fighter.respawnTicks > 0)
    ) {
      return false;
    }
    if (force) {
      this.clearFighterAttack(fighter);
      fighter.attackCooldownTicks = 0;
      fighter.attackCooldownTotalTicks = 0;
    }
    fighter.weaponId = weaponId;
    return true;
  }

  /**
   * Authoritatively applies an incoming hit to a fighter.
   * - Respects `invulnerableTicks` (unless `ignoreInvulnerability: true`) and vanished/dead state.
   * - If actively charging (`chargePhase === 'charging'`) and `canBreakCharge !== false`, triggers 破氣硬直.
   * - If HP reaches 0: settles kill credit, team score, and enters `match.respawnTicks` death respawn.
   * - If `vanishOnNonLethalHit: true` and HP > 0: triggers 魂飛魄散 vanish (`dashCollision.vanishRespawnTicks`).
   */
  applyHit(params: ApplyHitParams): ApplyHitResult {
    const fighter = this.fighters.get(params.targetId);
    if (!fighter || fighter.respawnTicks > 0) {
      return {
        applied: false,
        targetId: params.targetId,
        damageDealt: 0,
        soulGainedByAttacker: 0,
        chargeBroken: false,
        extraSpPenalty: 0,
        staggerTicksApplied: 0,
        killed: false,
        vanished: false,
        respawnTicksApplied: 0,
        remainingHp: fighter?.hp ?? 0,
        remainingSp: fighter?.sp ?? 0,
      };
    }

    if (!params.ignoreInvulnerability && fighter.invulnerableTicks > 0) {
      return {
        applied: false,
        targetId: fighter.id,
        damageDealt: 0,
        soulGainedByAttacker: 0,
        chargeBroken: false,
        extraSpPenalty: 0,
        staggerTicksApplied: 0,
        killed: false,
        vanished: false,
        respawnTicksApplied: 0,
        remainingHp: fighter.hp,
        remainingSp: fighter.sp,
      };
    }

    const { maxHp, maxSp, maxSoul, lowSpWarningRatio, soulGainPerDamage } =
      this.config.balance.fighter;
    const { breakStaggerTicks, breakExtraSpPenalty } = this.config.balance.charge;
    const rawDamage = Number.isFinite(params.damage) && params.damage > 0 ? params.damage : 0;

    const prevHp = fighter.hp;
    fighter.hp = clampResource(fighter.hp - rawDamage, maxHp);
    const damageDealt = normalizeZero(prevHp - fighter.hp);

    // Soul is collected strictly by dealing actual damage to an enemy (weapon / dash collision / attack skill)
    let soulGainedByAttacker = 0;
    const grantSoul = params.grantSoulToAttacker ?? true;
    const attacker = params.sourceId !== undefined ? this.fighters.get(params.sourceId) : undefined;
    const isEnemyAttacker =
      attacker !== undefined && attacker.id !== fighter.id && attacker.team !== fighter.team;

    if (grantSoul && damageDealt > 0 && isEnemyAttacker && attacker) {
      const prevSoul = attacker.soul;
      attacker.soul = clampResource(attacker.soul + damageDealt * soulGainPerDamage, maxSoul);
      soulGainedByAttacker = normalizeZero(attacker.soul - prevSoul);
    }

    const canBreakCharge = params.canBreakCharge ?? true;
    let chargeBroken = false;
    let extraSpPenalty = 0;
    let staggerTicksApplied = 0;

    if (canBreakCharge && fighter.chargePhase === 'charging') {
      chargeBroken = true;
      staggerTicksApplied = breakStaggerTicks;
      this.clearFighterCharge(fighter);
      this.clearFighterAttack(fighter);
      fighter.staggerTicks = Math.max(fighter.staggerTicks, breakStaggerTicks);

      const prevSp = fighter.sp;
      fighter.sp = clampResource(fighter.sp - breakExtraSpPenalty, maxSp);
      extraSpPenalty = normalizeZero(prevSp - fighter.sp);
    } else if (canBreakCharge && fighter.chargePhase === 'startup') {
      fighter.chargePhase = 'none';
      fighter.chargeHoldTicks = 0;
    }

    let killed = false;
    let vanished = false;
    let respawnTicksApplied = 0;

    if (prevHp > 0 && fighter.hp === 0) {
      killed = true;
      vanished = true;
      respawnTicksApplied = this.config.balance.match.respawnTicks;
      this.clearFighterMotion(fighter);
      this.clearFighterCharge(fighter);
      this.clearFighterAttack(fighter);
      fighter.vx = 0;
      fighter.vy = 0;
      fighter.respawnTicks = respawnTicksApplied;
      fighter.respawnReason = 'kill';
      fighter.deaths += 1;

      if (isEnemyAttacker && attacker) {
        attacker.kills += 1;
        this.teamKills[attacker.team] += 1;
      }

      this.tickEvents.push({
        type: 'fighter_kill',
        tick: this.tick,
        killerId: isEnemyAttacker && attacker ? attacker.id : null,
        killerTeam: isEnemyAttacker && attacker ? attacker.team : null,
        victimId: fighter.id,
        victimTeam: fighter.team,
        teamKills: { red: this.teamKills.red, blue: this.teamKills.blue },
      });
    } else if (params.vanishOnNonLethalHit && damageDealt > 0) {
      vanished = true;
      respawnTicksApplied = this.config.balance.dashCollision.vanishRespawnTicks;
      this.clearFighterMotion(fighter);
      this.clearFighterCharge(fighter);
      this.clearFighterAttack(fighter);
      fighter.vx = 0;
      fighter.vy = 0;
      fighter.respawnTicks = respawnTicksApplied;
      fighter.respawnReason = 'scatter';
    }

    fighter.lowSpWarning = isLowSpWarning(fighter.sp, maxSp, lowSpWarningRatio);

    return {
      applied: true,
      targetId: fighter.id,
      damageDealt,
      soulGainedByAttacker,
      chargeBroken,
      extraSpPenalty,
      staggerTicksApplied,
      killed,
      vanished,
      respawnTicksApplied,
      remainingHp: fighter.hp,
      remainingSp: fighter.sp,
    };
  }

  private performDeterministicRespawn(fighter: FighterState, currentTick: number): void {
    const occupiedTiles: TileCoord[] = [];
    const enemyPositions: Array<{ x: number; y: number }> = [];

    for (const other of this.fighters.values()) {
      if (other.id === fighter.id || other.respawnTicks > 0) continue;
      occupiedTiles.push({ x: Math.floor(other.x), y: Math.floor(other.y) });
      if (other.isMoving && other.moveTargetX !== null && other.moveTargetY !== null) {
        occupiedTiles.push({
          x: Math.floor(other.moveTargetX),
          y: Math.floor(other.moveTargetY),
        });
      }
      if (other.team !== fighter.team) {
        enemyPositions.push({ x: other.x, y: other.y });
      }
    }

    const { tile, nextRngState } = selectDeterministicRespawnTile({
      walkableTiles: this.walkableTiles,
      occupiedTiles,
      enemyPositions,
      minEnemyDistTiles: this.config.balance.dashCollision.respawnMinEnemyDistTiles,
      rngState: this.rngState,
    });
    this.rngState = nextRngState;

    const reason: 'scatter' | 'kill' = fighter.respawnReason === 'kill' ? 'kill' : 'scatter';
    const x = normalizeZero(tile.x + 0.5);
    const y = normalizeZero(tile.y + 0.5);
    fighter.x = x;
    fighter.y = y;
    fighter.prevX = x;
    fighter.prevY = y;
    fighter.vx = 0;
    fighter.vy = 0;
    fighter.facing = tile.x < this.config.map.width / 2 ? 'E' : 'W';
    this.clearFighterMotion(fighter);
    this.clearFighterCharge(fighter);
    this.clearFighterAttack(fighter);
    fighter.attackCooldownTicks = 0;
    fighter.attackCooldownTotalTicks = 0;
    fighter.staggerTicks = 0;
    fighter.respawnTicks = 0;
    fighter.respawnReason = 'none';
    fighter.invulnerableTicks = this.config.balance.dashCollision.respawnInvulnerableTicks;

    const { maxHp, maxSp, lowSpWarningRatio } = this.config.balance.fighter;
    if (reason === 'kill') {
      fighter.hp = maxHp;
      fighter.sp = maxSp;
      fighter.soul = 0;
      fighter.infiniteSpTicks = 0;
      fighter.coins = Math.max(fighter.coins, this.config.balance.economy.respawnMinCoins);
    }
    fighter.lowSpWarning = isLowSpWarning(fighter.sp, maxSp, lowSpWarningRatio);

    this.tickEvents.push({
      type: 'fighter_respawn',
      tick: currentTick,
      fighterId: fighter.id,
      reason,
      tile: { ...tile },
    });
  }

  private computeSymmetricHeadOnAnchors(
    midCoord: number,
    fixedCoord: number,
    axis: 'x' | 'y',
    negFighterPrevCoord: number,
    posFighterPrevCoord: number,
  ): { negAnchor: TileCoord; posAnchor: TileCoord } {
    const frac = midCoord - Math.floor(midCoord);
    let negAxisTile: number;
    let posAxisTile: number;

    if (frac >= 0.25 && frac <= 0.75) {
      // Clash occurred inside a tile center: both bounce symmetrically outward from this shared clash tile
      const centerTile = Math.floor(midCoord);
      negAxisTile = centerTile;
      posAxisTile = centerTile;
    } else {
      // Clash occurred near a tile seam: negative-side fighter anchors on seam - 1, positive-side on seam
      const seam = Math.round(midCoord);
      negAxisTile = seam - 1;
      posAxisTile = seam;
    }

    const fixedTile = Math.floor(fixedCoord);
    let negAnchor: TileCoord =
      axis === 'x' ? { x: negAxisTile, y: fixedTile } : { x: fixedTile, y: negAxisTile };
    let posAnchor: TileCoord =
      axis === 'x' ? { x: posAxisTile, y: fixedTile } : { x: fixedTile, y: posAxisTile };

    if (!isTileWalkable(this.config.map, negAnchor.x, negAnchor.y)) {
      negAnchor =
        axis === 'x'
          ? { x: Math.floor(negFighterPrevCoord), y: fixedTile }
          : { x: fixedTile, y: Math.floor(negFighterPrevCoord) };
    }
    if (!isTileWalkable(this.config.map, posAnchor.x, posAnchor.y)) {
      posAnchor =
        axis === 'x'
          ? { x: Math.floor(posFighterPrevCoord), y: fixedTile }
          : { x: fixedTile, y: Math.floor(posFighterPrevCoord) };
    }

    return { negAnchor, posAnchor };
  }

  private startClashBounce(
    fighter: FighterState,
    dashDir: Direction4,
    contactX: number,
    contactY: number,
    currentTick: number,
    anchorTileOverride?: TileCoord,
  ): TileCoord {
    const { clashBounceTiles, clashBounceDurationTicks } = this.config.balance.dashCollision;
    const minCoordX = 1 + fighter.radius;
    const maxCoordX = this.config.map.width - 1 - fighter.radius;
    const minCoordY = 1 + fighter.radius;
    const maxCoordY = this.config.map.height - 1 - fighter.radius;

    const clampedX = normalizeZero(clamp(contactX, minCoordX, maxCoordX));
    const clampedY = normalizeZero(clamp(contactY, minCoordY, maxCoordY));

    let anchorTile: TileCoord =
      anchorTileOverride !== undefined
        ? { x: anchorTileOverride.x, y: anchorTileOverride.y }
        : {
            x: Math.round(clampedX - 0.5),
            y: Math.round(clampedY - 0.5),
          };
    if (!isTileWalkable(this.config.map, anchorTile.x, anchorTile.y)) {
      anchorTile = {
        x: Math.floor(fighter.prevX),
        y: Math.floor(fighter.prevY),
      };
    }

    const bounceDir = oppositeDirection(dashDir);
    const ray = traceCardinalGridPath(
      this.config.map,
      anchorTile,
      bounceDir,
      clashBounceTiles,
    );
    const bounceTarget = ray.targetTile ?? anchorTile;

    fighter.x = clampedX;
    fighter.y = clampedY;
    fighter.vx = 0;
    fighter.vy = 0;
    fighter.facing = dashDir;
    this.clearFighterCharge(fighter);
    this.clearFighterAttack(fighter);

    fighter.isMoving = true;
    fighter.moveKind = 'bounce';
    fighter.moveStartTick = currentTick;
    fighter.moveDir = bounceDir;
    fighter.moveStartX = clampedX;
    fighter.moveStartY = clampedY;
    fighter.moveTargetX = bounceTarget.x + 0.5;
    fighter.moveTargetY = bounceTarget.y + 0.5;
    fighter.moveElapsedTicks = 0;
    fighter.moveDurationTicks = clashBounceDurationTicks;
    fighter.moveSpCostTotal = 0;
    fighter.moveSpSpent = 0;

    return { ...bounceTarget };
  }

  private resolveDashHit(
    attacker: FighterState,
    target: FighterState,
    impactX: number,
    impactY: number,
    currentTick: number,
  ): void {
    const result = this.applyHit({
      targetId: target.id,
      damage: this.config.balance.dashCollision.damage,
      sourceId: attacker.id,
      canBreakCharge: true,
      grantSoulToAttacker: true,
      vanishOnNonLethalHit: true,
    });
    if (!result.applied) return;

    this.tickEvents.push({
      type: 'dash_hit',
      tick: currentTick,
      attackerId: attacker.id,
      targetId: target.id,
      damageDealt: result.damageDealt,
      soulGained: result.soulGainedByAttacker,
      chargeBroken: result.chargeBroken,
      extraSpPenalty: result.extraSpPenalty,
      remainingHp: result.remainingHp,
      killed: result.killed,
      respawnTicks: result.respawnTicksApplied,
      x: normalizeZero(impactX),
      y: normalizeZero(impactY),
    });
  }

  getFighter(id: string): FighterState | undefined {
    const fighter = this.fighters.get(id);
    return fighter ? cloneFighter(fighter) : undefined;
  }

  getFighters(): FighterState[] {
    return Array.from(this.fighters.values())
      .sort((a, b) => a.id.localeCompare(b.id))
      .map(cloneFighter);
  }

  step(inputsByFighter: Readonly<Record<string, FighterInput>> = {}): WorldSnapshot {
    this.tickEvents = [];
    const currentTick = this.tick;
    const fighterCfg = this.config.balance.fighter;
    const chargeCfg = this.config.balance.charge;
    const clashWindowTicks = this.config.balance.dashCollision.clashWindowTicks;
    const { maxSp, lowSpWarningRatio } = fighterCfg;
    const minTileX = 1;
    const maxTileX = Math.max(1, this.config.map.width - 2);
    const minTileY = 1;
    const maxTileY = Math.max(1, this.config.map.height - 2);
    const sortedIds = Array.from(this.fighters.keys()).sort((a, b) => a.localeCompare(b));

    const motionById = new Map<string, TickMotionRecord>();
    const respawnedThisTick = new Set<string>();

    // Phase A: Per-fighter respawn countdown, stagger lock, movement & charging
    for (const id of sortedIds) {
      const fighter = this.fighters.get(id);
      if (!fighter) continue;

      fighter.prevX = fighter.x;
      fighter.prevY = fighter.y;

      // Vanished (魂飛魄散) or dead fighter awaiting deterministic PRNG random respawn
      if (fighter.respawnTicks > 0) {
        fighter.vx = 0;
        fighter.vy = 0;
        this.clearFighterMotion(fighter);
        this.clearFighterCharge(fighter);
        this.clearFighterAttack(fighter);
        if (fighter.staggerTicks > 0) {
          fighter.staggerTicks -= 1;
        }
        if (fighter.infiniteSpTicks > 0) {
          fighter.infiniteSpTicks -= 1;
        }
        fighter.respawnTicks -= 1;
        if (fighter.respawnTicks === 0) {
          this.performDeterministicRespawn(fighter, currentTick);
          respawnedThisTick.add(fighter.id);
        }
        motionById.set(fighter.id, { kind: 'none', dir: null, startTick: -1 });
        continue;
      }

      const input = inputsByFighter[id] ?? IDLE_FIGHTER_INPUT;

      // Operation lock during 破氣硬直: blocks movement, attack, charging, and facing changes for exact breakStaggerTicks
      if (fighter.staggerTicks > 0) {
        fighter.vx = 0;
        fighter.vy = 0;
        this.clearFighterMotion(fighter);
        this.clearFighterCharge(fighter);
        this.clearFighterAttack(fighter);
        fighter.staggerTicks -= 1;
        motionById.set(fighter.id, { kind: 'none', dir: null, startTick: -1 });
        continue;
      }

      // Active weapon attack FSM progression (startup -> active -> recovery -> complete + post-recovery cooldown)
      if (fighter.attackPhase !== 'none' && fighter.attackWeaponId !== null) {
        const activeWeapon = this.config.weapons[fighter.attackWeaponId];
        fighter.attackTick += 1;
        const nextFrame = resolveWeaponAttackFrame(activeWeapon, fighter.attackTick);
        if (nextFrame.phase === 'none') {
          this.clearFighterAttack(fighter);
          fighter.attackCooldownTicks = activeWeapon.cooldownTicks;
          fighter.attackCooldownTotalTicks = activeWeapon.cooldownTicks;
        } else {
          fighter.attackPhase = nextFrame.phase;
          fighter.attackStepCancelOpen = nextFrame.stepCancelOpen;
          fighter.vx = 0;
          fighter.vy = 0;
          this.clearFighterMotion(fighter);
          this.clearFighterCharge(fighter);
          motionById.set(fighter.id, { kind: 'none', dir: null, startTick: -1 });
          continue;
        }
      }

      // Apply weapon switch only when stationary and not mid-attack (preserves remaining weapon cooldown)
      if (
        !fighter.isMoving &&
        fighter.attackPhase === 'none' &&
        input.weaponSwitch !== undefined &&
        input.weaponSwitch !== null &&
        input.weaponSwitch !== fighter.weaponId &&
        this.config.weapons[input.weaponSwitch] !== undefined
      ) {
        fighter.weaponId = input.weaponSwitch;
      }

      // Zero-latency weapon attack initiation (right-click / optional keyboard binding)
      if (
        !fighter.isMoving &&
        fighter.attackPhase === 'none' &&
        fighter.attackCooldownTicks === 0 &&
        input.attackCommand === true
      ) {
        if (input.facingOverride !== null) {
          fighter.facing = input.facingOverride;
        }
        const weapon = this.config.weapons[fighter.weaponId];
        if (canAffordWeaponAttack(fighter.sp, fighter.infiniteSpTicks, weapon)) {
          const spCost = computeWeaponAttackSpCost(fighter.infiniteSpTicks, weapon);
          fighter.sp = clampResource(fighter.sp - spCost, maxSp);
          this.clearFighterMotion(fighter);
          this.clearFighterCharge(fighter);

          const totalTicks = getWeaponTotalTicks(weapon);
          const firstFrame = resolveWeaponAttackFrame(weapon, 1);
          fighter.attackWeaponId = weapon.id;
          fighter.attackPhase = firstFrame.phase;
          fighter.attackDir = fighter.facing;
          fighter.attackTick = 1;
          fighter.attackTotalTicks = totalTicks;
          fighter.attackSpPaid = spCost;
          fighter.attackRefunded = false;
          fighter.attackStepCancelOpen = firstFrame.stepCancelOpen;
          fighter.vx = 0;
          fighter.vy = 0;

          this.tickEvents.push({
            type: 'weapon_attack_start',
            tick: currentTick,
            fighterId: fighter.id,
            weaponId: weapon.id,
            dir: fighter.facing,
            spCost,
            startupTicks: weapon.startupTicks,
            activeTicks: weapon.activeTicks,
            recoveryTicks: weapon.recoveryTicks,
          });
          motionById.set(fighter.id, { kind: 'none', dir: null, startTick: -1 });
          continue;
        } else {
          this.tickEvents.push({
            type: 'weapon_attack_denied',
            tick: currentTick,
            fighterId: fighter.id,
            weaponId: weapon.id,
            reason: 'insufficient_sp',
            requiredSp: weapon.spCost,
            currentSp: fighter.sp,
          });
        }
      }

      // Accept a new 4-way grid move command ONLY when stationary (transit is strictly locked).
      if (!fighter.isMoving && input.moveCommand !== null) {
        const curTileX = clampInt(Math.floor(fighter.x), minTileX, maxTileX);
        const curTileY = clampInt(Math.floor(fighter.y), minTileY, maxTileY);
        const rawCmdX = Number.isFinite(input.moveCommand.x)
          ? Math.round(input.moveCommand.x)
          : curTileX;
        const rawCmdY = Number.isFinite(input.moveCommand.y)
          ? Math.round(input.moveCommand.y)
          : curTileY;

        const diffX = rawCmdX - curTileX;
        const diffY = rawCmdY - curTileY;

        if (diffX !== 0 || diffY !== 0) {
          let moveDir: Direction4;
          let requestedSteps: number;

          // Enforce pure 4-way cardinal lock (diagonals are impossible even with malformed inputs)
          if (Math.abs(diffX) >= Math.abs(diffY)) {
            moveDir = diffX > 0 ? 'E' : 'W';
            requestedSteps = Math.abs(diffX);
          } else {
            moveDir = diffY > 0 ? 'S' : 'N';
            requestedSteps = Math.abs(diffY);
          }

          fighter.facing = moveDir;

          // Authoritative SP distance cap & zeroSpMoveFactor check
          const budget = computeMoveSpBudget(fighter.sp, fighter.infiniteSpTicks, fighterCfg);
          const allowedSteps = Number.isFinite(budget.maxTiles)
            ? Math.min(requestedSteps, budget.maxTiles)
            : requestedSteps;

          if (allowedSteps > 0) {
            // Authoritative 4-way grid cover raycast (stops cleanly in front of '#' cover or border)
            const ray = traceCardinalGridPath(
              this.config.map,
              { x: curTileX, y: curTileY },
              moveDir,
              allowedSteps,
            );

            if (ray.targetTile !== null) {
              const actualSteps = ray.pathTiles.length;
              const totalSpCost = budget.isZeroSpLimp
                ? fighter.sp
                : Math.min(fighter.sp, actualSteps * budget.spCostPerTile);

              fighter.isMoving = true;
              fighter.moveKind = 'dash';
              fighter.moveStartTick = currentTick;
              fighter.moveDir = moveDir;
              fighter.moveStartX = fighter.x;
              fighter.moveStartY = fighter.y;
              fighter.moveTargetX = ray.targetTile.x + 0.5;
              fighter.moveTargetY = ray.targetTile.y + 0.5;
              fighter.moveElapsedTicks = 0;
              fighter.moveDurationTicks = budget.dashDurationTicks;
              fighter.moveSpCostTotal = totalSpCost;
              fighter.moveSpSpent = 0;
              this.clearFighterCharge(fighter);
            }
          }
        }
      }

      if (
        fighter.isMoving &&
        fighter.moveStartX !== null &&
        fighter.moveStartY !== null &&
        fighter.moveTargetX !== null &&
        fighter.moveTargetY !== null &&
        fighter.moveDurationTicks > 0
      ) {
        const activeKind: MoveKind = fighter.moveKind === 'bounce' ? 'bounce' : 'dash';
        motionById.set(fighter.id, {
          kind: activeKind,
          dir: fighter.moveDir,
          startTick: fighter.moveStartTick,
        });

        fighter.moveElapsedTicks += 1;

        if (fighter.moveElapsedTicks >= fighter.moveDurationTicks) {
          fighter.x = normalizeZero(fighter.moveTargetX);
          fighter.y = normalizeZero(fighter.moveTargetY);
          const remainingSpCost = fighter.moveSpCostTotal - fighter.moveSpSpent;
          fighter.sp = clampResource(fighter.sp - remainingSpCost, maxSp);
          this.clearFighterMotion(fighter);
        } else {
          // Quadratic ease-out: bursts rapidly out of origin and snaps crisply into target tile
          const u = fighter.moveElapsedTicks / fighter.moveDurationTicks;
          const eased = 1 - (1 - u) * (1 - u);
          fighter.x = normalizeZero(
            fighter.moveStartX + (fighter.moveTargetX - fighter.moveStartX) * eased,
          );
          fighter.y = normalizeZero(
            fighter.moveStartY + (fighter.moveTargetY - fighter.moveStartY) * eased,
          );
          const targetSpSpent = fighter.moveSpCostTotal * eased;
          const deltaSp = targetSpSpent - fighter.moveSpSpent;
          fighter.sp = clampResource(fighter.sp - deltaSp, maxSp);
          fighter.moveSpSpent = targetSpSpent;
        }

        fighter.vx = normalizeZero((fighter.x - fighter.prevX) * this.tickRate);
        fighter.vy = normalizeZero((fighter.y - fighter.prevY) * this.tickRate);
        this.clearFighterCharge(fighter);
      } else {
        motionById.set(fighter.id, { kind: 'none', dir: null, startTick: -1 });
        fighter.vx = 0;
        fighter.vy = 0;
        this.clearFighterMotion(fighter);
        fighter.isHoldingDeadzone = input.holdInDeadzone;
        if (input.facingOverride !== null) {
          fighter.facing = input.facingOverride;
        }

        if (input.holdInDeadzone) {
          fighter.chargeHoldTicks += 1;
          if (fighter.chargeHoldTicks > chargeCfg.startupTicks) {
            fighter.chargePhase = 'charging';
            fighter.sp = clampResource(
              fighter.sp + chargeCfg.spRegenPerSec / this.tickRate,
              maxSp,
            );
          } else {
            fighter.chargePhase = 'startup';
          }
        } else {
          fighter.chargePhase = 'none';
          fighter.chargeHoldTicks = 0;
        }
      }
    }

    // Phase B: Continuous swept 4-way dash collision & ≤ 1 Tick head-on clash bounce resolution
    const candidates: SweptCollisionCandidate[] = [];
    for (let i = 0; i < sortedIds.length; i += 1) {
      const idA = sortedIds[i]!;
      const fighterA = this.fighters.get(idA);
      if (!fighterA || fighterA.respawnTicks > 0) continue;
      const motionA = motionById.get(idA);

      for (let j = i + 1; j < sortedIds.length; j += 1) {
        const idB = sortedIds[j]!;
        const fighterB = this.fighters.get(idB);
        if (!fighterB || fighterB.respawnTicks > 0) continue;
        if (fighterA.team === fighterB.team) continue;

        const motionB = motionById.get(idB);
        const aDashing = motionA?.kind === 'dash';
        const bDashing = motionB?.kind === 'dash';
        if (!aDashing && !bDashing) continue;

        const toi = computeSweptCircleImpactTime(
          fighterA.prevX,
          fighterA.prevY,
          fighterA.x,
          fighterA.y,
          fighterB.prevX,
          fighterB.prevY,
          fighterB.x,
          fighterB.y,
          fighterA.radius + fighterB.radius,
        );
        if (toi !== null) {
          candidates.push({ idA, idB, toi });
        }
      }
    }

    candidates.sort((c1, c2) => {
      if (Math.abs(c1.toi - c2.toi) > 1e-9) return c1.toi - c2.toi;
      const cmpA = c1.idA.localeCompare(c2.idA);
      return cmpA !== 0 ? cmpA : c1.idB.localeCompare(c2.idB);
    });

    const bouncedIds = new Set<string>();
    for (const candidate of candidates) {
      const fighterA = this.fighters.get(candidate.idA);
      const fighterB = this.fighters.get(candidate.idB);
      if (!fighterA || !fighterB) continue;
      if (fighterA.respawnTicks > 0 || fighterB.respawnTicks > 0) continue;

      const motionA = motionById.get(candidate.idA);
      const motionB = motionById.get(candidate.idB);
      const aDashing = motionA?.kind === 'dash' && !bouncedIds.has(fighterA.id);
      const bDashing = motionB?.kind === 'dash' && !bouncedIds.has(fighterB.id);
      if (!aDashing && !bDashing) continue;

      const contactAx = normalizeZero(
        fighterA.prevX + (fighterA.x - fighterA.prevX) * candidate.toi,
      );
      const contactAy = normalizeZero(
        fighterA.prevY + (fighterA.y - fighterA.prevY) * candidate.toi,
      );
      const contactBx = normalizeZero(
        fighterB.prevX + (fighterB.x - fighterB.prevX) * candidate.toi,
      );
      const contactBy = normalizeZero(
        fighterB.prevY + (fighterB.y - fighterB.prevY) * candidate.toi,
      );

      if (aDashing && bDashing && motionA?.dir && motionB?.dir) {
        // Invulnerability asymmetry: an invulnerable dashing ninja cannot be hurt/clashed by a vulnerable one
        if (fighterA.invulnerableTicks > 0 && fighterB.invulnerableTicks === 0) {
          this.resolveDashHit(fighterA, fighterB, contactBx, contactBy, currentTick);
          continue;
        }
        if (fighterB.invulnerableTicks > 0 && fighterA.invulnerableTicks === 0) {
          this.resolveDashHit(fighterB, fighterA, contactAx, contactAy, currentTick);
          continue;
        }
        if (fighterA.invulnerableTicks > 0 && fighterB.invulnerableTicks > 0) {
          continue;
        }

        // Same-direction rear-end chase: the chaser behind strikes the front fighter
        if (motionA.dir === motionB.dir) {
          const step = directionToStep(motionA.dir);
          const proj =
            (fighterB.prevX - fighterA.prevX) * step.dx +
            (fighterB.prevY - fighterA.prevY) * step.dy;
          if (proj > 1e-9) {
            this.resolveDashHit(fighterA, fighterB, contactBx, contactBy, currentTick);
            continue;
          }
          if (proj < -1e-9) {
            this.resolveDashHit(fighterB, fighterA, contactAx, contactAy, currentTick);
            continue;
          }
        }

        const tickDiff = Math.abs(motionA.startTick - motionB.startTick);
        if (tickDiff <= clashWindowTicks) {
          // Fair 30Hz simultaneous (≤ 1 Tick) clash: neither takes damage, both bounce back 1 tile symmetrically
          const midX = normalizeZero((contactAx + contactBx) * 0.5);
          const midY = normalizeZero((contactAy + contactBy) * 0.5);

          let anchorA: TileCoord | undefined;
          let anchorB: TileCoord | undefined;

          if (oppositeDirection(motionA.dir) === motionB.dir) {
            if (motionA.dir === 'E' || motionA.dir === 'W') {
              const aIsNeg = motionA.dir === 'E'; // Moving E -> bounces West (negative X)
              const anchors = this.computeSymmetricHeadOnAnchors(
                midX,
                midY,
                'x',
                aIsNeg ? fighterA.prevX : fighterB.prevX,
                aIsNeg ? fighterB.prevX : fighterA.prevX,
              );
              anchorA = aIsNeg ? anchors.negAnchor : anchors.posAnchor;
              anchorB = aIsNeg ? anchors.posAnchor : anchors.negAnchor;
            } else {
              const aIsNeg = motionA.dir === 'S'; // Moving S -> bounces North (negative Y)
              const anchors = this.computeSymmetricHeadOnAnchors(
                midY,
                midX,
                'y',
                aIsNeg ? fighterA.prevY : fighterB.prevY,
                aIsNeg ? fighterB.prevY : fighterA.prevY,
              );
              anchorA = aIsNeg ? anchors.negAnchor : anchors.posAnchor;
              anchorB = aIsNeg ? anchors.posAnchor : anchors.negAnchor;
            }
          }

          const bounceTargetA = this.startClashBounce(
            fighterA,
            motionA.dir,
            contactAx,
            contactAy,
            currentTick,
            anchorA,
          );
          const bounceTargetB = this.startClashBounce(
            fighterB,
            motionB.dir,
            contactBx,
            contactBy,
            currentTick,
            anchorB,
          );
          bouncedIds.add(fighterA.id);
          bouncedIds.add(fighterB.id);

          this.tickEvents.push({
            type: 'dash_clash',
            tick: currentTick,
            fighterAId: fighterA.id,
            fighterBId: fighterB.id,
            contactX: midX,
            contactY: midY,
            bounceTargetA,
            bounceTargetB,
          });
        } else if (motionA.startTick < motionB.startTick) {
          this.resolveDashHit(fighterA, fighterB, contactBx, contactBy, currentTick);
        } else {
          this.resolveDashHit(fighterB, fighterA, contactAx, contactAy, currentTick);
        }
      } else if (aDashing) {
        this.resolveDashHit(fighterA, fighterB, contactBx, contactBy, currentTick);
      } else if (bDashing) {
        this.resolveDashHit(fighterB, fighterA, contactAx, contactAy, currentTick);
      }
    }

    // Phase C: Tick down active status timers & refresh warning flags
    for (const id of sortedIds) {
      const fighter = this.fighters.get(id);
      if (!fighter) continue;

      if (fighter.respawnTicks === 0 && !respawnedThisTick.has(fighter.id)) {
        if (fighter.invulnerableTicks > 0) {
          fighter.invulnerableTicks -= 1;
        }
        if (fighter.infiniteSpTicks > 0) {
          fighter.infiniteSpTicks -= 1;
        }
        if (fighter.attackPhase === 'none' && fighter.attackCooldownTicks > 0) {
          fighter.attackCooldownTicks -= 1;
          if (fighter.attackCooldownTicks === 0) {
            fighter.attackCooldownTotalTicks = 0;
          }
        }
      }
      fighter.lowSpWarning = isLowSpWarning(fighter.sp, maxSp, lowSpWarningRatio);
    }

    this.tick += 1;
    return this.getSnapshot();
  }

  getSnapshot(): WorldSnapshot {
    return {
      tick: this.tick,
      tickRate: this.tickRate,
      mapId: this.config.map.id,
      rngState: this.rngState,
      teamKills: { red: this.teamKills.red, blue: this.teamKills.blue },
      fighters: this.getFighters(),
      events: this.tickEvents.map(cloneEvent),
    };
  }

  getStateHash(): string {
    return computeWorldStateHash(this.getSnapshot());
  }
}
