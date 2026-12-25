import type { Direction4, GameConfigBundle } from '../types/config.js';
import {
  IDLE_FIGHTER_INPUT,
  type ApplyHitParams,
  type ApplyHitResult,
  type FighterInput,
  type FighterState,
  type SpawnFighterParams,
  type WorldSnapshot,
} from '../types/sim.js';
import { isTileWalkable, traceCardinalGridPath } from './gridCollision.js';
import { computeWorldStateHash } from './hash.js';
import {
  clampResource,
  computeMoveSpBudget,
  isLowSpWarning,
  normalizeZero,
} from './resources.js';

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

/**
 * Deterministic 30Hz simulation world with zero rendering or DOM dependencies.
 * All time progression occurs strictly via discrete integer ticks (`step`).
 * Movement is strictly 4-directional (N / S / E / W) grid drag-and-release
 * executing a snappy fixed-duration dash (`dashDurationTicks`, ~167ms) with quadratic ease-out.
 */
export class SimulationWorld {
  readonly config: GameConfigBundle;
  readonly tickRate: number;
  readonly fixedDtSec: number;

  private tick = 0;
  private readonly fighters = new Map<string, FighterState>();

  constructor(config: GameConfigBundle) {
    this.config = config;
    this.tickRate = config.balance.tickRate;
    this.fixedDtSec = 1 / this.tickRate;
  }

  getTick(): number {
    return this.tick;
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
    const hp = clampResource(params.hp ?? maxHp, maxHp);
    const sp = clampResource(params.sp ?? maxSp, maxSp);
    const soul = clampResource(params.soul ?? 0, maxSoul);
    const infiniteSpTicks = Math.max(0, Math.trunc(params.infiniteSpTicks ?? 0));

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
      isMoving: false,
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
    fighter.isMoving = false;
    fighter.moveDir = null;
    fighter.moveStartX = null;
    fighter.moveStartY = null;
    fighter.moveTargetX = null;
    fighter.moveTargetY = null;
    fighter.moveElapsedTicks = 0;
    fighter.moveDurationTicks = 0;
    fighter.moveSpCostTotal = 0;
    fighter.moveSpSpent = 0;
    fighter.isHoldingDeadzone = false;
    fighter.chargePhase = 'none';
    fighter.chargeHoldTicks = 0;
    fighter.staggerTicks = 0;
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

  /**
   * Authoritatively applies an incoming hit to a fighter.
   * If the fighter is actively charging (`chargePhase === 'charging'`) and `canBreakCharge !== false`,
   * triggers 破氣硬直: cancels charge, locks all actions for `breakStaggerTicks`, and deducts `breakExtraSpPenalty` SP.
   * Getting hit during `startup` interrupts focus without applying the full 破氣硬直 penalty.
   */
  applyHit(params: ApplyHitParams): ApplyHitResult {
    const fighter = this.fighters.get(params.targetId);
    if (!fighter) {
      return {
        applied: false,
        targetId: params.targetId,
        damageDealt: 0,
        soulGainedByAttacker: 0,
        chargeBroken: false,
        extraSpPenalty: 0,
        staggerTicksApplied: 0,
        remainingHp: 0,
        remainingSp: 0,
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
    if (grantSoul && damageDealt > 0 && params.sourceId !== undefined) {
      const attacker = this.fighters.get(params.sourceId);
      if (attacker && attacker.id !== fighter.id && attacker.team !== fighter.team) {
        const prevSoul = attacker.soul;
        attacker.soul = clampResource(
          attacker.soul + damageDealt * soulGainPerDamage,
          maxSoul,
        );
        soulGainedByAttacker = normalizeZero(attacker.soul - prevSoul);
      }
    }

    const canBreakCharge = params.canBreakCharge ?? true;
    let chargeBroken = false;
    let extraSpPenalty = 0;
    let staggerTicksApplied = 0;

    if (canBreakCharge && fighter.chargePhase === 'charging') {
      chargeBroken = true;
      staggerTicksApplied = breakStaggerTicks;
      fighter.chargePhase = 'none';
      fighter.chargeHoldTicks = 0;
      fighter.isHoldingDeadzone = false;
      fighter.staggerTicks = Math.max(fighter.staggerTicks, breakStaggerTicks);

      const prevSp = fighter.sp;
      fighter.sp = clampResource(fighter.sp - breakExtraSpPenalty, maxSp);
      extraSpPenalty = normalizeZero(prevSp - fighter.sp);
    } else if (canBreakCharge && fighter.chargePhase === 'startup') {
      fighter.chargePhase = 'none';
      fighter.chargeHoldTicks = 0;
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
      remainingHp: fighter.hp,
      remainingSp: fighter.sp,
    };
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
    const fighterCfg = this.config.balance.fighter;
    const chargeCfg = this.config.balance.charge;
    const { maxSp, lowSpWarningRatio } = fighterCfg;
    const minTileX = 1;
    const maxTileX = Math.max(1, this.config.map.width - 2);
    const minTileY = 1;
    const maxTileY = Math.max(1, this.config.map.height - 2);
    const sortedIds = Array.from(this.fighters.keys()).sort((a, b) => a.localeCompare(b));

    for (const id of sortedIds) {
      const fighter = this.fighters.get(id);
      if (!fighter) continue;

      const input = inputsByFighter[id] ?? IDLE_FIGHTER_INPUT;
      fighter.prevX = fighter.x;
      fighter.prevY = fighter.y;

      // Operation lock during 破氣硬直: blocks movement, charging, and facing changes for exact breakStaggerTicks
      if (fighter.staggerTicks > 0) {
        fighter.vx = 0;
        fighter.vy = 0;
        fighter.isMoving = false;
        fighter.moveDir = null;
        fighter.moveStartX = null;
        fighter.moveStartY = null;
        fighter.moveTargetX = null;
        fighter.moveTargetY = null;
        fighter.moveElapsedTicks = 0;
        fighter.moveDurationTicks = 0;
        fighter.moveSpCostTotal = 0;
        fighter.moveSpSpent = 0;
        fighter.isHoldingDeadzone = false;
        fighter.chargePhase = 'none';
        fighter.chargeHoldTicks = 0;
        fighter.staggerTicks -= 1;

        if (fighter.infiniteSpTicks > 0) {
          fighter.infiniteSpTicks -= 1;
        }
        fighter.lowSpWarning = isLowSpWarning(fighter.sp, maxSp, lowSpWarningRatio);
        continue;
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
              fighter.moveDir = moveDir;
              fighter.moveStartX = fighter.x;
              fighter.moveStartY = fighter.y;
              fighter.moveTargetX = ray.targetTile.x + 0.5;
              fighter.moveTargetY = ray.targetTile.y + 0.5;
              fighter.moveElapsedTicks = 0;
              fighter.moveDurationTicks = budget.dashDurationTicks;
              fighter.moveSpCostTotal = totalSpCost;
              fighter.moveSpSpent = 0;
              fighter.isHoldingDeadzone = false;
              fighter.chargePhase = 'none';
              fighter.chargeHoldTicks = 0;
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
        fighter.moveElapsedTicks += 1;

        if (fighter.moveElapsedTicks >= fighter.moveDurationTicks) {
          fighter.x = normalizeZero(fighter.moveTargetX);
          fighter.y = normalizeZero(fighter.moveTargetY);
          const remainingSpCost = fighter.moveSpCostTotal - fighter.moveSpSpent;
          fighter.sp = clampResource(fighter.sp - remainingSpCost, maxSp);
          fighter.isMoving = false;
          fighter.moveDir = null;
          fighter.moveStartX = null;
          fighter.moveStartY = null;
          fighter.moveTargetX = null;
          fighter.moveTargetY = null;
          fighter.moveElapsedTicks = 0;
          fighter.moveDurationTicks = 0;
          fighter.moveSpCostTotal = 0;
          fighter.moveSpSpent = 0;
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
        fighter.isHoldingDeadzone = false;
        fighter.chargePhase = 'none';
        fighter.chargeHoldTicks = 0;
      } else {
        fighter.vx = 0;
        fighter.vy = 0;
        fighter.isMoving = false;
        fighter.moveDir = null;
        fighter.moveStartX = null;
        fighter.moveStartY = null;
        fighter.moveTargetX = null;
        fighter.moveTargetY = null;
        fighter.moveElapsedTicks = 0;
        fighter.moveDurationTicks = 0;
        fighter.moveSpCostTotal = 0;
        fighter.moveSpSpent = 0;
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

      if (fighter.infiniteSpTicks > 0) {
        fighter.infiniteSpTicks -= 1;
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
      fighters: this.getFighters(),
    };
  }

  getStateHash(): string {
    return computeWorldStateHash(this.getSnapshot());
  }
}
