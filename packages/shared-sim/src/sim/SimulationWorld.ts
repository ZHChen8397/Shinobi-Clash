import type {
  Direction4,
  GameConfigBundle,
  ItemId,
  SkillId,
  TeamId,
  TileCoord,
  WeaponId,
} from '../types/config.js';
import {
  IDLE_FIGHTER_INPUT,
  type ApplyHitParams,
  type ApplyHitResult,
  type CoinPickupState,
  type FighterInput,
  type FighterState,
  type MatchMode,
  type MatchRulesOverride,
  type MatchState,
  type MoveKind,
  type ProjectileState,
  type QueuedSecondAction,
  type SimulationWorldOptions,
  type SkillSlotState,
  type SpawnFighterParams,
  type StepCancelComboKind,
  type WorldEvent,
  type WorldSnapshot,
} from '../types/sim.js';
import {
  canFighterCollectCoinPickup,
  computeRespawnCoins,
  createInitialMapCoinPickups,
  oppositeTeam,
  resolveKillDropTile,
} from './coinEconomy.js';
import {
  canAffordSkillCoins,
  computeProjectileWallImpact,
  computeSkillCoinCost,
} from './coinShuriken.js';
import {
  collectWalkableTiles,
  computeSweptCircleImpactTime,
  oppositeDirection,
  selectDeterministicRespawnTile,
} from './dashCollision.js';
import { directionToStep, isTileWalkable, traceCardinalGridPath } from './gridCollision.js';
import { computeWorldStateHash } from './hash.js';
import { createInitialMatchState, evaluateMatchTick } from './matchRules.js';
import { DEFAULT_WORLD_RNG_SEED, normalizePrngSeed } from './prng.js';
import {
  clampResource,
  computeMoveSpBudget,
  isLowSpWarning,
  normalizeZero,
} from './resources.js';
import {
  DEFAULT_SKILL_SLOTS,
  applySteelDamageReduction,
  canAffordSkillCast,
  computeSkillSpCost,
  isFighterInvulnerable,
} from './steelSkill.js';
import {
  applyItemEffect,
  canAffordItemUse,
  computeItemEffectiveCooldownTicks,
  createInitialItemSlots,
  tryAddItemToInventory,
  type AddItemToInventoryResult,
} from './items.js';
import {
  classifyStepCancelCombo,
  createQueuedWeaponAction,
  validateQueueSecondItem,
  validateQueueSecondSkill,
  validateQueueSecondWeapon,
  type StepCancelFirstActionKind,
} from './stepCancel.js';
import {
  canAffordWeaponAttack,
  computeSweptCircleTilesUnionImpact,
  computeWeaponAttackSpCost,
  computeWeaponDamage,
  getWeaponTotalTicks,
  resolveWeaponAttackFrame,
  resolveWeaponHitTiles,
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

function cloneQueuedAction(action: QueuedSecondAction | null): QueuedSecondAction | null {
  if (action === null) return null;
  return { ...action };
}

function cloneFighter(fighter: FighterState): FighterState {
  return {
    ...fighter,
    attackHitTargetIds: [...fighter.attackHitTargetIds],
    skillSlots: fighter.skillSlots.map((slot) => ({ ...slot })),
    itemSlots: fighter.itemSlots.map((slot) => ({ ...slot })),
    stepCancelTarget: fighter.stepCancelTarget ? { ...fighter.stepCancelTarget } : null,
    stepCancelOriginTile: fighter.stepCancelOriginTile ? { ...fighter.stepCancelOriginTile } : null,
    queuedSecondAction: cloneQueuedAction(fighter.queuedSecondAction),
  };
}

function cloneProjectile(proj: ProjectileState): ProjectileState {
  return { ...proj };
}

function cloneCoinPickup(pickup: CoinPickupState): CoinPickupState {
  return {
    ...pickup,
    tile: { ...pickup.tile },
  };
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
    case 'weapon_hit':
      return {
        ...event,
        hitTile: { ...event.hitTile },
        interceptStopTile: event.interceptStopTile ? { ...event.interceptStopTile } : null,
      };
    case 'weapon_wall_hit':
      return {
        ...event,
        blockedTiles: event.blockedTiles.map((t) => ({ ...t })),
      };
    case 'skill_cast_start':
      return { ...event };
    case 'skill_cast_complete':
      return { ...event };
    case 'skill_cast_denied':
      return { ...event };
    case 'item_use_start':
      return { ...event };
    case 'item_use_complete':
      return { ...event };
    case 'item_use_denied':
      return { ...event };
    case 'projectile_spawn':
      return { ...event };
    case 'projectile_hit':
      return { ...event };
    case 'projectile_destroy':
      return {
        ...event,
        hitTile: event.hitTile ? { ...event.hitTile } : null,
      };
    case 'projectile_deflect':
      return {
        ...event,
        hitTile: { ...event.hitTile },
      };
    case 'shuriken_jam':
      return { ...event };
    case 'shuriken_misfire':
      return { ...event };
    case 'step_cancel_queued':
      return {
        ...event,
        action: { ...event.action },
      };
    case 'step_cancel_start':
      return {
        ...event,
        targetTile: { ...event.targetTile },
      };
    case 'step_cancel_second_action':
      return {
        ...event,
        action: { ...event.action },
      };
    case 'step_cancel_repel':
      return {
        ...event,
        returnTile: { ...event.returnTile },
      };
    case 'step_cancel_snapback':
      return {
        ...event,
        fromTile: { ...event.fromTile },
        originTile: { ...event.originTile },
      };
    case 'coin_pickup_collected':
      return {
        ...event,
        tile: { ...event.tile },
      };
    case 'coin_pickup_respawn':
      return {
        ...event,
        tile: { ...event.tile },
      };
    case 'coin_drop_spawn':
      return {
        ...event,
        tile: { ...event.tile },
      };
    case 'coin_drop_despawn':
      return {
        ...event,
        tile: { ...event.tile },
      };
    case 'match_overtime_start':
      return {
        ...event,
        teamKills: { ...event.teamKills },
      };
    case 'match_end':
      return {
        ...event,
        teamKills: { ...event.teamKills },
      };
  }
}

function isSameCardinalAxis(
  attacker: FighterState,
  target: FighterState,
  attackDir: Direction4,
): boolean {
  if (attackDir === 'E' || attackDir === 'W') {
    return Math.floor(attacker.y) === Math.floor(target.prevY);
  }
  return Math.floor(attacker.x) === Math.floor(target.prevX);
}

interface WeaponHitCandidate {
  attackerId: string;
  targetId: string;
  weaponId: WeaponId;
  attackDir: Direction4;
  toi: number;
  hitTile: TileCoord;
  impactX: number;
  impactY: number;
  damage: number;
  isBackstab: boolean;
  isHeadOnIntercept: boolean;
  isFlankGraze: boolean;
  contactTile: TileCoord | null;
  stopTile: TileCoord | null;
  alreadyHitInterceptOnly: boolean;
}

interface TickMotionRecord {
  kind: MoveKind;
  dir: Direction4 | null;
  startTick: number;
  startX: number;
  startY: number;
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
  private projectiles: ProjectileState[] = [];
  private nextProjectileSeq = 1;
  private coinPickups: CoinPickupState[] = [];
  private nextCoinDropSeq = 1;
  private isStepping = false;
  private readonly tickSpawnedDropIds = new Set<string>();
  private coinCostEnabled: boolean;
  private readonly teamKills: Record<TeamId, number> = { red: 0, blue: 0 };
  private readonly matchMode: MatchMode;
  private readonly matchRulesOverride?: MatchRulesOverride;
  private matchState: MatchState;
  private tickEvents: WorldEvent[] = [];

  constructor(config: GameConfigBundle, options?: SimulationWorldOptions) {
    this.config = config;
    this.tickRate = config.balance.tickRate;
    this.fixedDtSec = 1 / this.tickRate;
    this.initialRngSeed = normalizePrngSeed(options?.rngSeed ?? DEFAULT_WORLD_RNG_SEED);
    this.rngState = this.initialRngSeed;
    this.coinCostEnabled = config.balance.economy.coinCostEnabled;
    this.matchMode = options?.matchMode ?? 'sandbox';
    this.matchRulesOverride = options?.matchRulesOverride;
    this.matchState = createInitialMatchState(
      config.balance,
      this.matchMode,
      this.matchRulesOverride,
    );
    this.walkableTiles = collectWalkableTiles(config.map);
    this.coinPickups = createInitialMapCoinPickups(config.map, config.balance.economy);
  }

  getTick(): number {
    return this.tick;
  }

  getInitialRngSeed(): number {
    return this.initialRngSeed;
  }

  getRngState(): number {
    return this.rngState;
  }

  isCoinCostEnabled(): boolean {
    return this.coinCostEnabled;
  }

  setCoinCostEnabled(enabled: boolean): void {
    this.coinCostEnabled = Boolean(enabled);
  }

  setFighterCoins(id: string, coins: number): void {
    const fighter = this.fighters.get(id);
    if (!fighter) return;
    fighter.coins = Math.max(0, Math.trunc(Number.isFinite(coins) ? coins : 0));
  }

  addFighterCoins(id: string, delta: number): void {
    const fighter = this.fighters.get(id);
    if (!fighter || !Number.isFinite(delta)) return;
    fighter.coins = Math.max(0, Math.trunc(fighter.coins + delta));
  }

  getProjectiles(): ProjectileState[] {
    return this.projectiles.map(cloneProjectile);
  }

  clearProjectiles(): void {
    this.projectiles = [];
  }

  getCoinPickups(): CoinPickupState[] {
    return this.coinPickups.map(cloneCoinPickup);
  }

  resetCoinPickups(resetSeq = false): void {
    this.coinPickups = createInitialMapCoinPickups(this.config.map, this.config.balance.economy);
    if (resetSeq) {
      this.nextCoinDropSeq = 1;
    }
  }

  getTeamKills(): Record<TeamId, number> {
    return { red: this.teamKills.red, blue: this.teamKills.blue };
  }

  getMatchState(): MatchState {
    return { ...this.matchState };
  }

  getLastEvents(): WorldEvent[] {
    return this.tickEvents.map(cloneEvent);
  }

  resetMatchScores(resetRng = false): void {
    this.teamKills.red = 0;
    this.teamKills.blue = 0;
    this.matchState = createInitialMatchState(
      this.config.balance,
      this.matchMode,
      this.matchRulesOverride,
    );
    this.projectiles = [];
    this.resetCoinPickups(resetRng);
    for (const fighter of this.fighters.values()) {
      fighter.kills = 0;
      fighter.deaths = 0;
      fighter.damageDealt = 0;
      fighter.damageTaken = 0;
      fighter.deflects = 0;
      fighter.itemsUsed = 0;
      fighter.coinsCollected = 0;
    }
    if (resetRng) {
      this.rngState = this.initialRngSeed;
      this.nextProjectileSeq = 1;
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
    fighter.attackHitTargetIds = [];
  }

  private clearFighterSkillCast(fighter: FighterState): void {
    fighter.skillCastPhase = 'none';
    fighter.skillCastSlotIndex = null;
    fighter.skillCastId = null;
    fighter.skillCastTick = 0;
    fighter.skillCastTotalTicks = 0;
    fighter.skillCastSpPaid = 0;
    fighter.shurikenThrowBufferedDir = null;
  }

  private clearFighterItemCast(fighter: FighterState): void {
    fighter.itemCastPhase = 'none';
    fighter.itemCastSlotIndex = null;
    fighter.itemCastId = null;
    fighter.itemCastTick = 0;
    fighter.itemCastTotalTicks = 0;
    fighter.itemCastEffectApplied = false;
    fighter.itemCastAppliedHeal = 0;
    fighter.itemCastAppliedInfSp = 0;
  }

  private clearFighterSteelBuff(fighter: FighterState): void {
    fighter.steelBuffTicks = 0;
    fighter.steelBuffTotalTicks = 0;
  }

  private clearStepCancelTransitState(fighter: FighterState): void {
    fighter.stepCancelPhase = 'none';
    fighter.stepCancelKind = 'none';
    fighter.stepCancelTimerTicks = 0;
    fighter.stepCancelWindowTicks = 0;
    fighter.stepCancelTarget = null;
  }

  private clearStepCancelReturnState(fighter: FighterState): void {
    fighter.stepCancelOriginTile = null;
    fighter.stepCancelReturnToOrigin = false;
  }

  private clearStepCancelPostInvuln(fighter: FighterState): void {
    fighter.stepCancelPostInvulnTicks = 0;
    fighter.stepCancelPostInvulnTotalTicks = 0;
    fighter.stepCancelPostActionKind = 'none';
    fighter.stepCancelPostItemId = null;
    fighter.stepCancelPostSlotIndex = null;
    fighter.stepCancelPostMovesLeft = 0;
    fighter.stepCancelPostMovesMax = 0;
  }

  /**
   * Finalizes a Stage 5 free-move invulnerability window (either Steel 8T or Item 6T),
   * applying post-window recovery gap / shared item cooldown and emitting completion event.
   */
  private finishStepCancelPostInvuln(fighter: FighterState, currentTick: number): void {
    const actionKind = fighter.stepCancelPostActionKind;
    const doneSlotIdx = fighter.stepCancelPostSlotIndex ?? 0;

    if (actionKind === 'item' && fighter.stepCancelPostItemId !== null) {
      const itemId = fighter.stepCancelPostItemId;
      const itemCfg = this.config.items.catalog[itemId];
      const effectiveCd = computeItemEffectiveCooldownTicks(this.config.items, itemCfg);
      const hpHealed = fighter.itemCastAppliedHeal;
      const infiniteSpTicksGranted = fighter.itemCastAppliedInfSp;
      fighter.itemSharedCooldownTicks = effectiveCd;
      fighter.itemSharedCooldownTotalTicks = effectiveCd;
      fighter.itemCastEffectApplied = false;
      fighter.itemCastAppliedHeal = 0;
      fighter.itemCastAppliedInfSp = 0;
      this.clearStepCancelPostInvuln(fighter);
      this.tickEvents.push({
        type: 'item_use_complete',
        tick: currentTick,
        fighterId: fighter.id,
        slotIndex: doneSlotIdx,
        itemId,
        hpHealed,
        infiniteSpTicksGranted,
        sharedCooldownTicks: effectiveCd,
      });
      return;
    }

    const steelCfg = this.config.skills.steel;
    const effectiveLockout = Math.max(steelCfg.cooldownTicks, steelCfg.recoveryGapTicks);
    const slot = fighter.skillSlots[doneSlotIdx];
    if (slot) {
      slot.cooldownTicks = effectiveLockout;
      slot.cooldownTotalTicks = effectiveLockout;
    }
    fighter.steelBuffTicks = steelCfg.durationTicks;
    fighter.steelBuffTotalTicks = steelCfg.durationTicks;
    this.clearStepCancelPostInvuln(fighter);
    this.tickEvents.push({
      type: 'skill_cast_complete',
      tick: currentTick,
      fighterId: fighter.id,
      slotIndex: doneSlotIdx,
      skillId: 'steel',
      durationTicks: steelCfg.durationTicks,
      cooldownTicks: effectiveLockout,
    });
  }

  private clearAllStepCancelState(fighter: FighterState): void {
    this.clearStepCancelTransitState(fighter);
    this.clearStepCancelReturnState(fighter);
    this.clearStepCancelPostInvuln(fighter);
    fighter.queuedSecondAction = null;
  }

  private tryQueueSecondAction(
    fighter: FighterState,
    input: FighterInput,
    firstKind: StepCancelFirstActionKind,
    currentTick: number,
    fromStage5ItemRelay = false,
  ): boolean {
    if (fighter.queuedSecondAction !== null || fighter.stepCancelReturnToOrigin) {
      return false;
    }

    const { maxSp, lowSpWarningRatio } = this.config.balance.fighter;

    if (input.itemSlotCommand !== undefined && input.itemSlotCommand !== null) {
      const res = validateQueueSecondItem(
        fighter,
        input.itemSlotCommand,
        this.config.items,
        fromStage5ItemRelay,
      );
      if (res.ok && res.itemId !== undefined) {
        const slot = fighter.itemSlots[input.itemSlotCommand];
        const itemCfg = this.config.items.catalog[res.itemId];
        if (slot && itemCfg && slot.count > 0) {
          // Prepay item count (and any SP cost) immediately so inventory & drag budget stay authoritative
          // and legacy respawn triggers execute cleanly without double-deduction.
          slot.count -= 1;
          const spCost = itemCfg.spCost;
          if (spCost > 0) {
            fighter.sp = clampResource(fighter.sp - spCost, maxSp);
            fighter.lowSpWarning = isLowSpWarning(fighter.sp, maxSp, lowSpWarningRatio);
          }

          const action: QueuedSecondAction = {
            kind: 'item',
            slotIndex: input.itemSlotCommand,
            itemId: res.itemId,
            spPaid: spCost,
          };
          const comboKind = classifyStepCancelCombo(firstKind, action);
          fighter.queuedSecondAction = action;
          fighter.stepCancelKind = comboKind;
          this.tickEvents.push({
            type: 'step_cancel_queued',
            tick: currentTick,
            fighterId: fighter.id,
            comboKind,
            action: { ...action },
          });
          return true;
        }
      }
      const deniedReason =
        res.reason === 'invalid_slot'
          ? 'empty_slot'
          : res.reason === 'out_of_stock'
            ? 'out_of_stock'
            : res.reason === 'on_cooldown'
              ? 'on_cooldown'
              : res.reason === 'item_relay_blocked'
                ? 'item_relay_blocked'
                : 'insufficient_sp';
      this.tickEvents.push({
        type: 'item_use_denied',
        tick: currentTick,
        fighterId: fighter.id,
        slotIndex: input.itemSlotCommand,
        itemId: res.itemId ?? null,
        reason: deniedReason,
        remainingCooldownTicks: res.remainingCooldownTicks ?? 0,
      });
      return false;
    }

    if (input.skillSlotCommand !== undefined && input.skillSlotCommand !== null) {
      const res = validateQueueSecondSkill(
        fighter,
        input.skillSlotCommand,
        this.config.skills,
        this.coinCostEnabled,
      );
      if (res.ok && res.skillId !== undefined) {
        const skillCfg = this.config.skills[res.skillId];
        // Prepay Action 2 SP & coins immediately so remaining SP accurately caps the upcoming 忍走 drag range
        // and guarantees legacy respawn trigger never fizzles from low SP/coins.
        // Note: strictly isolated from Coin Shuriken's same-key anti-macro counter (`shurikenJamStrikes`).
        const spCost = computeSkillSpCost(fighter.infiniteSpTicks, skillCfg);
        const coinCost = computeSkillCoinCost(this.coinCostEnabled, skillCfg);
        fighter.sp = clampResource(fighter.sp - spCost, maxSp);
        fighter.coins = Math.max(0, fighter.coins - coinCost);
        fighter.lowSpWarning = isLowSpWarning(fighter.sp, maxSp, lowSpWarningRatio);

        const action: QueuedSecondAction = {
          kind: 'skill',
          slotIndex: input.skillSlotCommand,
          skillId: res.skillId,
          spPaid: spCost,
          coinPaid: coinCost,
        };
        const comboKind = classifyStepCancelCombo(firstKind, action);
        fighter.queuedSecondAction = action;
        fighter.stepCancelKind = comboKind;
        this.tickEvents.push({
          type: 'step_cancel_queued',
          tick: currentTick,
          fighterId: fighter.id,
          comboKind,
          action: { ...action },
        });
        return true;
      }
      if (res.reason === 'insufficient_coins' && res.skillId !== undefined) {
        const skillCfg = this.config.skills[res.skillId];
        this.tickEvents.push({
          type: 'skill_cast_denied',
          tick: currentTick,
          fighterId: fighter.id,
          slotIndex: input.skillSlotCommand,
          skillId: res.skillId,
          reason: 'insufficient_coins',
          requiredSp: computeSkillSpCost(fighter.infiniteSpTicks, skillCfg),
          currentSp: fighter.sp,
          requiredCoins: res.requiredCoins ?? computeSkillCoinCost(this.coinCostEnabled, skillCfg),
          currentCoins: fighter.coins,
          remainingCooldownTicks: 0,
        });
      } else if (res.reason === 'insufficient_sp' && res.skillId !== undefined) {
        this.tickEvents.push({
          type: 'skill_cast_denied',
          tick: currentTick,
          fighterId: fighter.id,
          slotIndex: input.skillSlotCommand,
          skillId: res.skillId,
          reason: 'insufficient_sp',
          requiredSp: res.requiredSp ?? 0,
          currentSp: fighter.sp,
          remainingCooldownTicks: 0,
        });
      } else if (res.reason === 'on_cooldown' && res.skillId !== undefined) {
        const skillCfg = this.config.skills[res.skillId];
        this.tickEvents.push({
          type: 'skill_cast_denied',
          tick: currentTick,
          fighterId: fighter.id,
          slotIndex: input.skillSlotCommand,
          skillId: res.skillId,
          reason: 'on_cooldown',
          requiredSp: computeSkillSpCost(fighter.infiniteSpTicks, skillCfg),
          currentSp: fighter.sp,
          remainingCooldownTicks: res.remainingCooldownTicks ?? 0,
        });
      }
      return false;
    }

    if (input.attackCommand === true) {
      const res = validateQueueSecondWeapon(fighter, this.config.weapons);
      if (res.ok) {
        const weapon = this.config.weapons[fighter.weaponId];
        // Prepay weapon SP upfront so drag range reflects post-combo remaining SP
        const spCost = computeWeaponAttackSpCost(fighter.infiniteSpTicks, weapon);
        fighter.sp = clampResource(fighter.sp - spCost, maxSp);
        fighter.lowSpWarning = isLowSpWarning(fighter.sp, maxSp, lowSpWarningRatio);

        const action = createQueuedWeaponAction(input.facingOverride, spCost);
        const comboKind = classifyStepCancelCombo(firstKind, action);
        fighter.queuedSecondAction = action;
        fighter.stepCancelKind = comboKind;
        this.tickEvents.push({
          type: 'step_cancel_queued',
          tick: currentTick,
          fighterId: fighter.id,
          comboKind,
          action: { ...action },
        });
        return true;
      }
      if (res.reason === 'insufficient_sp') {
        const weapon = this.config.weapons[fighter.weaponId];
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

    return false;
  }

  private tryStartStepCancelTransit(
    fighter: FighterState,
    moveCommand: TileCoord,
    comboKind: StepCancelComboKind,
    currentTick: number,
  ): boolean {
    const fighterCfg = this.config.balance.fighter;
    const minTileX = 1;
    const maxTileX = Math.max(1, this.config.map.width - 2);
    const minTileY = 1;
    const maxTileY = Math.max(1, this.config.map.height - 2);
    const curTileX = clampInt(Math.floor(fighter.x), minTileX, maxTileX);
    const curTileY = clampInt(Math.floor(fighter.y), minTileY, maxTileY);
    const rawCmdX = Number.isFinite(moveCommand.x) ? Math.round(moveCommand.x) : curTileX;
    const rawCmdY = Number.isFinite(moveCommand.y) ? Math.round(moveCommand.y) : curTileY;
    const diffX = rawCmdX - curTileX;
    const diffY = rawCmdY - curTileY;
    if (diffX === 0 && diffY === 0) return false;

    let moveDir: Direction4;
    let requestedSteps: number;
    if (Math.abs(diffX) >= Math.abs(diffY)) {
      moveDir = diffX > 0 ? 'E' : 'W';
      requestedSteps = Math.abs(diffX);
    } else {
      moveDir = diffY > 0 ? 'S' : 'N';
      requestedSteps = Math.abs(diffY);
    }

    fighter.facing = moveDir;
    const budget = computeMoveSpBudget(fighter.sp, fighter.infiniteSpTicks, fighterCfg);
    const allowedSteps = Number.isFinite(budget.maxTiles)
      ? Math.min(requestedSteps, budget.maxTiles)
      : requestedSteps;
    if (allowedSteps <= 0) return false;

    const ray = traceCardinalGridPath(
      this.config.map,
      { x: curTileX, y: curTileY },
      moveDir,
      allowedSteps,
    );
    if (ray.targetTile === null) return false;

    const actualSteps = ray.pathTiles.length;
    const totalSpCost = budget.isZeroSpLimp
      ? fighter.sp
      : Math.min(fighter.sp, actualSteps * budget.spCostPerTile);
    const slideDurationTicks = budget.isZeroSpLimp
      ? Math.max(
          this.config.balance.stepCancel.slideDurationTicks,
          Math.ceil(this.config.balance.stepCancel.slideDurationTicks / fighterCfg.zeroSpMoveFactor),
        )
      : this.config.balance.stepCancel.slideDurationTicks;

    fighter.isMoving = true;
    fighter.moveKind = 'step_cancel';
    fighter.moveStartTick = currentTick;
    fighter.moveDir = moveDir;
    fighter.moveStartX = fighter.x;
    fighter.moveStartY = fighter.y;
    fighter.moveTargetX = ray.targetTile.x + 0.5;
    fighter.moveTargetY = ray.targetTile.y + 0.5;
    fighter.moveElapsedTicks = 0;
    fighter.moveDurationTicks = slideDurationTicks;
    fighter.moveSpCostTotal = totalSpCost;
    fighter.moveSpSpent = 0;

    const isShurikenInvolved =
      fighter.stepCancelReturnToOrigin ||
      (fighter.queuedSecondAction?.kind === 'skill' &&
        fighter.queuedSecondAction.skillId === 'coinShuriken');

    fighter.stepCancelPhase = 'transit';
    fighter.stepCancelKind = comboKind;
    fighter.stepCancelTimerTicks = 0;
    fighter.stepCancelWindowTicks = 0;
    fighter.stepCancelTarget = null;
    fighter.stepCancelOriginTile = { x: curTileX, y: curTileY };
    fighter.stepCancelReturnToOrigin = isShurikenInvolved;
    this.clearFighterCharge(fighter);

    this.tickEvents.push({
      type: 'step_cancel_start',
      tick: currentTick,
      fighterId: fighter.id,
      comboKind,
      dir: moveDir,
      targetTile: { ...ray.targetTile },
      durationTicks: slideDurationTicks,
      hasSecondAction: fighter.queuedSecondAction !== null,
    });
    return true;
  }

  /**
   * 100% deterministic snapback to origin tile after any dual-action Coin Shuriken 忍走
   * (鋼鐵+錢鏢+走, 揮刀+錢鏢+走, 道具+錢鏢+走).
   * Uses a crisp 0-SP bounce glide back to `originTile` while preserving current facing and
   * any active post-action recovery gap.
   */
  private startStepCancelSnapback(
    fighter: FighterState,
    originTile: TileCoord,
    comboKind: StepCancelComboKind,
    currentTick: number,
  ): boolean {
    const minTileX = 1;
    const maxTileX = Math.max(1, this.config.map.width - 2);
    const minTileY = 1;
    const maxTileY = Math.max(1, this.config.map.height - 2);
    const fromTile: TileCoord = {
      x: clampInt(Math.floor(fighter.x), minTileX, maxTileX),
      y: clampInt(Math.floor(fighter.y), minTileY, maxTileY),
    };
    const safeOrigin: TileCoord = isTileWalkable(this.config.map, originTile.x, originTile.y)
      ? { x: originTile.x, y: originTile.y }
      : fromTile;

    this.clearStepCancelReturnState(fighter);

    if (fromTile.x === safeOrigin.x && fromTile.y === safeOrigin.y) {
      return false;
    }

    const diffX = safeOrigin.x - fromTile.x;
    const diffY = safeOrigin.y - fromTile.y;
    const bounceDir: Direction4 =
      Math.abs(diffX) >= Math.abs(diffY)
        ? diffX > 0
          ? 'E'
          : 'W'
        : diffY > 0
          ? 'S'
          : 'N';
    const returnDurationTicks = this.config.balance.stepCancel.shurikenReturnDurationTicks;

    fighter.vx = 0;
    fighter.vy = 0;
    this.clearFighterCharge(fighter);
    fighter.isMoving = true;
    fighter.moveKind = 'bounce';
    fighter.moveStartTick = currentTick;
    fighter.moveDir = bounceDir;
    fighter.moveStartX = fighter.x;
    fighter.moveStartY = fighter.y;
    fighter.moveTargetX = safeOrigin.x + 0.5;
    fighter.moveTargetY = safeOrigin.y + 0.5;
    fighter.moveElapsedTicks = 0;
    fighter.moveDurationTicks = returnDurationTicks;
    fighter.moveSpCostTotal = 0;
    fighter.moveSpSpent = 0;

    this.tickEvents.push({
      type: 'step_cancel_snapback',
      tick: currentTick,
      fighterId: fighter.id,
      comboKind,
      fromTile,
      originTile: safeOrigin,
      durationTicks: returnDurationTicks,
    });
    return true;
  }

  private executeQueuedSecondAction(
    fighter: FighterState,
    currentTick: number,
    fromRespawn: boolean,
    facingOverride: Direction4 | null,
    fromStepCancelLanding = false,
  ): boolean {
    const action = fighter.queuedSecondAction;
    if (action === null) return false;
    fighter.queuedSecondAction = null;

    if (action.kind === 'skill') {
      const slot = fighter.skillSlots[action.slotIndex];
      if (!slot) {
        this.clearStepCancelReturnState(fighter);
        return false;
      }

      if (slot.skillId === 'coinShuriken') {
        const shurikenCfg = this.config.skills.coinShuriken;
        if (shurikenCfg.cooldownTicks > 0 && slot.cooldownTicks > 0) {
          this.clearStepCancelReturnState(fighter);
          this.tickEvents.push({
            type: 'skill_cast_denied',
            tick: currentTick,
            fighterId: fighter.id,
            slotIndex: slot.slotIndex,
            skillId: slot.skillId,
            reason: 'on_cooldown',
            requiredSp: computeSkillSpCost(fighter.infiniteSpTicks, shurikenCfg),
            currentSp: fighter.sp,
            requiredCoins: action.coinPaid,
            currentCoins: fighter.coins,
            remainingCooldownTicks: slot.cooldownTicks,
          });
          this.tickEvents.push({
            type: 'step_cancel_second_action',
            tick: currentTick,
            fighterId: fighter.id,
            action: { ...action },
            fromRespawn,
            executed: false,
            reason: 'on_cooldown',
          });
          return false;
        }

        if (facingOverride !== null) {
          fighter.facing = facingOverride;
        }
        // Coins & SP were already prepaid when Action 2 was queued (isolated from same-key jam counter).
        this.clearFighterMotion(fighter);
        this.clearFighterCharge(fighter);
        fighter.shurikenJamStrikes = 0;
        if (!fromStepCancelLanding || fromRespawn) {
          this.clearStepCancelReturnState(fighter);
        }

        fighter.skillCastPhase = 'startup';
        fighter.skillCastSlotIndex = slot.slotIndex;
        fighter.skillCastId = 'coinShuriken';
        fighter.skillCastTick = 1;
        fighter.skillCastTotalTicks = shurikenCfg.startupTicks;
        fighter.skillCastSpPaid = action.spPaid;
        fighter.vx = 0;
        fighter.vy = 0;

        this.tickEvents.push({
          type: 'skill_cast_start',
          tick: currentTick,
          fighterId: fighter.id,
          slotIndex: slot.slotIndex,
          skillId: 'coinShuriken',
          spCost: action.spPaid,
          coinCost: action.coinPaid,
          startupTicks: shurikenCfg.startupTicks,
        });
        this.tickEvents.push({
          type: 'step_cancel_second_action',
          tick: currentTick,
          fighterId: fighter.id,
          action: { ...action },
          fromRespawn,
          executed: true,
          reason: 'ok',
        });
        return true;
      }

      if (slot.skillId !== 'steel') {
        this.clearStepCancelReturnState(fighter);
        return false;
      }
      const steelCfg = this.config.skills.steel;
      if (steelCfg.cooldownTicks > 0 && slot.cooldownTicks > 0) {
        this.clearStepCancelReturnState(fighter);
        this.tickEvents.push({
          type: 'skill_cast_denied',
          tick: currentTick,
          fighterId: fighter.id,
          slotIndex: slot.slotIndex,
          skillId: slot.skillId,
          reason: 'on_cooldown',
          requiredSp: computeSkillSpCost(fighter.infiniteSpTicks, steelCfg),
          currentSp: fighter.sp,
          remainingCooldownTicks: slot.cooldownTicks,
        });
        this.tickEvents.push({
          type: 'step_cancel_second_action',
          tick: currentTick,
          fighterId: fighter.id,
          action: { ...action },
          fromRespawn,
          executed: false,
          reason: 'on_cooldown',
        });
        return false;
      }

      if (facingOverride !== null) {
        fighter.facing = facingOverride;
      }
      // SP was already prepaid when Action 2 was queued (so drag range & legacy respawn stay exact).
      this.clearFighterMotion(fighter);
      this.clearFighterCharge(fighter);

      if (fromStepCancelLanding && !fromRespawn && !fighter.stepCancelReturnToOrigin) {
        // Stage 5 after a completed non-shuriken 忍走 transit: enters 8T free-move Steel invulnerability (max 2 moves),
        // enabling authentic 《忍豆風雲2》 L-shaped / Z-shaped invincible dash follow-ups!
        fighter.steelBuffTicks = steelCfg.durationTicks;
        fighter.steelBuffTotalTicks = steelCfg.durationTicks;
        fighter.stepCancelPostInvulnTicks = steelCfg.startupTicks;
        fighter.stepCancelPostInvulnTotalTicks = steelCfg.startupTicks;
        fighter.stepCancelPostActionKind = 'skill';
        fighter.stepCancelPostItemId = null;
        fighter.stepCancelPostSlotIndex = slot.slotIndex;
        fighter.stepCancelPostMovesLeft = 2;
        fighter.stepCancelPostMovesMax = 2;
        fighter.skillCastSpPaid = action.spPaid;
        fighter.vx = 0;
        fighter.vy = 0;
      } else {
        if (!fromStepCancelLanding || fromRespawn) {
          this.clearStepCancelReturnState(fighter);
        }
        fighter.skillCastPhase = 'startup';
        fighter.skillCastSlotIndex = slot.slotIndex;
        fighter.skillCastId = 'steel';
        fighter.skillCastTick = 1;
        fighter.skillCastTotalTicks = steelCfg.startupTicks;
        fighter.skillCastSpPaid = action.spPaid;
        fighter.vx = 0;
        fighter.vy = 0;
      }

      this.tickEvents.push({
        type: 'skill_cast_start',
        tick: currentTick,
        fighterId: fighter.id,
        slotIndex: slot.slotIndex,
        skillId: 'steel',
        spCost: action.spPaid,
        coinCost: 0,
        startupTicks: steelCfg.startupTicks,
      });
      this.tickEvents.push({
        type: 'step_cancel_second_action',
        tick: currentTick,
        fighterId: fighter.id,
        action: { ...action },
        fromRespawn,
        executed: true,
        reason: 'ok',
      });
      return true;
    }

    if (action.kind === 'item') {
      const itemCfg = this.config.items.catalog[action.itemId];
      const slot = fighter.itemSlots[action.slotIndex];
      if (!itemCfg || !slot) {
        this.clearStepCancelReturnState(fighter);
        return false;
      }

      if (facingOverride !== null) {
        fighter.facing = facingOverride;
      }
      // Item count was already prepaid when Action 2 was queued (works seamlessly across shared CD & legacy respawn).
      this.clearFighterMotion(fighter);
      this.clearFighterCharge(fighter);

      const allowLDash =
        fromStepCancelLanding &&
        !fromRespawn &&
        !fighter.stepCancelReturnToOrigin &&
        this.config.items.allowPostStepCancelLDash &&
        this.config.items.postStepCancelMaxMoves > 0;

      if (allowLDash) {
        // Apply item effect immediately on Stage 5 entry (so 鋼鐵+神水+走 enables upgraded Sacred Water
        // for the Stage 5 L-dash right away, and healing applies immediately upon landing).
        const effect = applyItemEffect(fighter, itemCfg, this.config.balance.fighter);
        fighter.itemsUsed += 1;
        fighter.stepCancelPostInvulnTicks = itemCfg.startupTicks;
        fighter.stepCancelPostInvulnTotalTicks = itemCfg.startupTicks;
        fighter.stepCancelPostActionKind = 'item';
        fighter.stepCancelPostItemId = itemCfg.id;
        fighter.stepCancelPostSlotIndex = action.slotIndex;
        fighter.stepCancelPostMovesLeft = this.config.items.postStepCancelMaxMoves;
        fighter.stepCancelPostMovesMax = this.config.items.postStepCancelMaxMoves;
        fighter.itemCastEffectApplied = true;
        fighter.itemCastAppliedHeal = effect.hpHealed;
        fighter.itemCastAppliedInfSp = effect.infiniteSpTicksGranted;
        fighter.vx = 0;
        fighter.vy = 0;
      } else {
        if (!fromStepCancelLanding || fromRespawn) {
          this.clearStepCancelReturnState(fighter);
        }
        fighter.itemCastPhase = 'startup';
        fighter.itemCastSlotIndex = action.slotIndex;
        fighter.itemCastId = itemCfg.id;
        fighter.itemCastTick = 1;
        fighter.itemCastTotalTicks = itemCfg.startupTicks;
        fighter.itemCastEffectApplied = false;
        fighter.itemCastAppliedHeal = 0;
        fighter.itemCastAppliedInfSp = 0;
        fighter.vx = 0;
        fighter.vy = 0;
      }

      this.tickEvents.push({
        type: 'item_use_start',
        tick: currentTick,
        fighterId: fighter.id,
        slotIndex: action.slotIndex,
        itemId: itemCfg.id,
        remainingCount: slot.count,
        startupTicks: itemCfg.startupTicks,
      });
      this.tickEvents.push({
        type: 'step_cancel_second_action',
        tick: currentTick,
        fighterId: fighter.id,
        action: { ...action },
        fromRespawn,
        executed: true,
        reason: 'ok',
      });
      return true;
    }

    // Queued weapon slash (SP already prepaid when queued; spRefundOnHit still refunds `action.spPaid` on hit)
    const weapon = this.config.weapons[fighter.weaponId];
    if (fighter.attackCooldownTicks > 0) {
      this.clearStepCancelReturnState(fighter);
      this.tickEvents.push({
        type: 'step_cancel_second_action',
        tick: currentTick,
        fighterId: fighter.id,
        action: { ...action },
        fromRespawn,
        executed: false,
        reason: 'on_cooldown',
      });
      return false;
    }
    if (!fromStepCancelLanding || fromRespawn) {
      this.clearStepCancelReturnState(fighter);
    }

    const attackDir = facingOverride ?? action.facing ?? fighter.facing;
    fighter.facing = attackDir;
    this.clearFighterMotion(fighter);
    this.clearFighterCharge(fighter);

    const totalTicks = getWeaponTotalTicks(weapon);
    const firstFrame = resolveWeaponAttackFrame(weapon, 1);
    fighter.attackWeaponId = weapon.id;
    fighter.attackPhase = firstFrame.phase;
    fighter.attackDir = attackDir;
    fighter.attackTick = 1;
    fighter.attackTotalTicks = totalTicks;
    fighter.attackSpPaid = action.spPaid;
    fighter.attackRefunded = false;
    fighter.attackStepCancelOpen = firstFrame.stepCancelOpen;
    fighter.attackHitTargetIds = [];
    fighter.vx = 0;
    fighter.vy = 0;

    this.tickEvents.push({
      type: 'weapon_attack_start',
      tick: currentTick,
      fighterId: fighter.id,
      weaponId: weapon.id,
      dir: attackDir,
      spCost: action.spPaid,
      startupTicks: weapon.startupTicks,
      activeTicks: weapon.activeTicks,
      recoveryTicks: weapon.recoveryTicks,
    });
    this.tickEvents.push({
      type: 'step_cancel_second_action',
      tick: currentTick,
      fighterId: fighter.id,
      action: { ...action },
      fromRespawn,
      executed: true,
      reason: 'ok',
    });
    return true;
  }

  /**
   * Repels an enemy whose normal dash collided with a fighter in Stage 3 immune 忍走 transit:
   * the step-canceller continues uninterrupted with 0 damage, while the dasher cancels their dash
   * and bounces smoothly back to their dash origin tile (彈回原地).
   */
  private repelDasherToOrigin(
    dasher: FighterState,
    stepCanceller: FighterState,
    dashDir: Direction4 | null,
    originX: number,
    originY: number,
    contactX: number,
    contactY: number,
    currentTick: number,
  ): TileCoord {
    const minTileX = 1;
    const maxTileX = Math.max(1, this.config.map.width - 2);
    const minTileY = 1;
    const maxTileY = Math.max(1, this.config.map.height - 2);
    const minCoordX = 1 + dasher.radius;
    const maxCoordX = this.config.map.width - 1 - dasher.radius;
    const minCoordY = 1 + dasher.radius;
    const maxCoordY = this.config.map.height - 1 - dasher.radius;

    const clampedX = normalizeZero(clamp(contactX, minCoordX, maxCoordX));
    const clampedY = normalizeZero(clamp(contactY, minCoordY, maxCoordY));

    let returnTile: TileCoord = {
      x: clampInt(Math.floor(originX), minTileX, maxTileX),
      y: clampInt(Math.floor(originY), minTileY, maxTileY),
    };
    if (!isTileWalkable(this.config.map, returnTile.x, returnTile.y)) {
      returnTile = {
        x: clampInt(Math.floor(dasher.prevX), minTileX, maxTileX),
        y: clampInt(Math.floor(dasher.prevY), minTileY, maxTileY),
      };
    }

    const effectiveDashDir = dashDir ?? dasher.facing;
    dasher.x = clampedX;
    dasher.y = clampedY;
    dasher.vx = 0;
    dasher.vy = 0;
    dasher.facing = effectiveDashDir;
    this.clearFighterCharge(dasher);
    this.clearFighterAttack(dasher);

    dasher.isMoving = true;
    dasher.moveKind = 'bounce';
    dasher.moveStartTick = currentTick;
    dasher.moveDir = oppositeDirection(effectiveDashDir);
    dasher.moveStartX = clampedX;
    dasher.moveStartY = clampedY;
    dasher.moveTargetX = returnTile.x + 0.5;
    dasher.moveTargetY = returnTile.y + 0.5;
    dasher.moveElapsedTicks = 0;
    dasher.moveDurationTicks = this.config.balance.dashCollision.clashBounceDurationTicks;
    dasher.moveSpCostTotal = 0;
    dasher.moveSpSpent = 0;

    this.tickEvents.push({
      type: 'step_cancel_repel',
      tick: currentTick,
      stepCancellerId: stepCanceller.id,
      repelledId: dasher.id,
      contactX: clampedX,
      contactY: clampedY,
      returnTile: { ...returnTile },
    });

    return returnTile;
  }

  private spawnCoinShurikenProjectile(fighter: FighterState, currentTick: number): ProjectileState {
    const cfg = this.config.skills.coinShuriken;
    const step = directionToStep(fighter.facing);
    const id = `proj_${this.nextProjectileSeq}`;
    this.nextProjectileSeq += 1;

    const proj: ProjectileState = {
      id,
      kind: 'coin_shuriken',
      ownerId: fighter.id,
      team: fighter.team,
      dir: fighter.facing,
      x: fighter.x,
      y: fighter.y,
      prevX: fighter.x,
      prevY: fighter.y,
      vx: normalizeZero(step.dx * cfg.speedTilesPerSec),
      vy: normalizeZero(step.dy * cfg.speedTilesPerSec),
      radius: cfg.projectileRadiusTiles,
      damage: cfg.damage,
      traveledTiles: 0,
      maxRangeTiles: cfg.rangeTiles,
      spawnTick: currentTick,
      deflectedCount: 0,
    };

    this.projectiles.push(proj);
    this.tickEvents.push({
      type: 'projectile_spawn',
      tick: currentTick,
      projectileId: proj.id,
      kind: proj.kind,
      ownerId: proj.ownerId,
      team: proj.team,
      dir: proj.dir,
      x: proj.x,
      y: proj.y,
    });
    return proj;
  }

  /**
   * Releases a drawn/held Coin Shuriken in the player's chosen 4-way direction and enters the
   * clean 6T (200ms) post-throw vulnerable recovery gap.
   */
  private releaseHeldCoinShuriken(
    fighter: FighterState,
    slotIndex: number,
    throwDir: Direction4,
    currentTick: number,
  ): void {
    const shurikenCfg = this.config.skills.coinShuriken;
    const effectiveLockoutTicks = Math.max(
      shurikenCfg.cooldownTicks,
      shurikenCfg.recoveryGapTicks,
    );
    fighter.facing = throwDir;
    this.clearFighterSkillCast(fighter);
    this.spawnCoinShurikenProjectile(fighter, currentTick);
    // Preserve any premature strikes accumulated during the 5T draw startup into the 3T recovery gap;
    // strikes reset cleanly to 0 in Phase C once the 3T recovery gap finishes without misfiring!
    const slot = fighter.skillSlots[slotIndex];
    if (slot) {
      slot.cooldownTicks = effectiveLockoutTicks;
      slot.cooldownTotalTicks = effectiveLockoutTicks;
    }
    this.tickEvents.push({
      type: 'skill_cast_complete',
      tick: currentTick,
      fighterId: fighter.id,
      slotIndex,
      skillId: 'coinShuriken',
      durationTicks: 0,
      cooldownTicks: effectiveLockoutTicks,
    });
  }

  /**
   * Anti-macro rhythm guard for Coin Shuriken:
   * Prematurely mashing the SAME Coin Shuriken key during its 6T post-throw recovery / jam lockout
   * adds +3T (+100ms) jam delay per premature press; reaching 3 consecutive strikes in the same
   * lockout round triggers classic 失手自爆 (self-damage + stagger lock).
   * Strictly isolated from other skills, weapon attacks, and left-drag movement / 忍走.
   * Returns true if misfire fired and locked the fighter for this tick.
   */
  private handleCoinShurikenPrematurePress(
    fighter: FighterState,
    slot: SkillSlotState,
    currentTick: number,
  ): boolean {
    const cfg = this.config.skills.coinShuriken;
    fighter.shurikenJamStrikes += 1;

    if (fighter.shurikenJamStrikes >= cfg.misfireMaxStrikes) {
      fighter.shurikenJamStrikes = 0;
      slot.cooldownTicks = 0;
      slot.cooldownTotalTicks = 0;

      const hitRes = this.applyHit({
        targetId: fighter.id,
        damage: cfg.misfireSelfDamage,
        sourceId: fighter.id,
        canBreakCharge: false,
        interruptChargeOnHit: true,
        grantSoulToAttacker: false,
        vanishOnNonLethalHit: false,
        ignoreInvulnerability: true,
      });

      let staggerApplied = 0;
      if (!hitRes.killed && fighter.respawnTicks === 0) {
        this.clearFighterMotion(fighter);
        this.clearFighterCharge(fighter);
        this.clearFighterAttack(fighter);
        this.clearFighterSkillCast(fighter);
        this.clearAllStepCancelState(fighter);
        fighter.vx = 0;
        fighter.vy = 0;
        staggerApplied = cfg.misfireStaggerTicks;
        if (staggerApplied >= fighter.staggerTicks) {
          fighter.staggerTicks = staggerApplied;
          fighter.staggerReason = 'misfire';
        }
      }

      this.tickEvents.push({
        type: 'shuriken_misfire',
        tick: currentTick,
        fighterId: fighter.id,
        slotIndex: slot.slotIndex,
        selfDamageDealt: hitRes.damageDealt,
        steelMitigated: hitRes.steelMitigated,
        staggerTicks: staggerApplied,
        killed: hitRes.killed,
        remainingHp: fighter.hp,
        x: fighter.x,
        y: fighter.y,
      });
      return true;
    }

    if (cfg.jamPenaltyTicks > 0) {
      slot.cooldownTicks += cfg.jamPenaltyTicks;
      slot.cooldownTotalTicks = Math.max(slot.cooldownTotalTicks, slot.cooldownTicks);
    }

    this.tickEvents.push({
      type: 'shuriken_jam',
      tick: currentTick,
      fighterId: fighter.id,
      slotIndex: slot.slotIndex,
      strikeCount: fighter.shurikenJamStrikes,
      maxStrikes: cfg.misfireMaxStrikes,
      penaltyTicks: cfg.jamPenaltyTicks,
      remainingLockTicks: slot.cooldownTicks,
    });
    this.tickEvents.push({
      type: 'skill_cast_denied',
      tick: currentTick,
      fighterId: fighter.id,
      slotIndex: slot.slotIndex,
      skillId: 'coinShuriken',
      reason: 'shuriken_jam',
      requiredSp: computeSkillSpCost(fighter.infiniteSpTicks, cfg),
      currentSp: fighter.sp,
      requiredCoins: computeSkillCoinCost(this.coinCostEnabled, cfg),
      currentCoins: fighter.coins,
      remainingCooldownTicks: slot.cooldownTicks,
    });
    return false;
  }

  private resetFighterSkillCooldowns(fighter: FighterState): void {
    for (const slot of fighter.skillSlots) {
      slot.cooldownTicks = 0;
      slot.cooldownTotalTicks = 0;
    }
    fighter.shurikenJamStrikes = 0;
    fighter.itemSharedCooldownTicks = 0;
    fighter.itemSharedCooldownTotalTicks = 0;
  }

  /**
   * Refills all item slots of a fighter back to their initial match loadout counts and clears item CD
   * (for sandbox testing or full match reset).
   */
  refillFighterItems(id: string): void {
    const fighter = this.fighters.get(id);
    if (!fighter) return;
    for (const slot of fighter.itemSlots) {
      slot.count = slot.maxCount;
    }
    fighter.itemSharedCooldownTicks = 0;
    fighter.itemSharedCooldownTotalTicks = 0;
  }

  /**
   * Attempts to add consumable items to a fighter's bag while strictly enforcing the 12-item carry cap
   * and 5-slot limit (prepared for S2.1 destructible supply urns/chests; never converts overflow to coins).
   */
  addItemToFighter(id: string, itemId: ItemId, amount = 1): AddItemToInventoryResult {
    const fighter = this.fighters.get(id);
    if (!fighter) {
      return { added: 0, newTotalBagCount: 0, slotIndex: null, reason: 'invalid_amount' };
    }
    return tryAddItemToInventory(fighter.itemSlots, itemId, amount, this.config.items);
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
    const configuredSlots: readonly SkillId[] = params.skillSlots ?? DEFAULT_SKILL_SLOTS;
    const skillSlots: SkillSlotState[] = configuredSlots.map((skillId, slotIndex) => {
      if (!this.config.skills[skillId]) {
        throw new Error(`Unknown skillId "${skillId}" in slot ${slotIndex}`);
      }
      return {
        slotIndex,
        skillId,
        cooldownTicks: 0,
        cooldownTotalTicks: 0,
      };
    });
    const itemSlots = createInitialItemSlots(this.config.items, params.itemLoadout);
    const hp = clampResource(params.hp ?? maxHp, maxHp);
    const sp = clampResource(params.sp ?? maxSp, maxSp);
    const soul = clampResource(params.soul ?? 0, maxSoul);
    const coins =
      params.coins !== undefined
        ? Math.max(0, Math.trunc(params.coins))
        : this.config.balance.economy.startingCoins;
    const infiniteSpTicks = Math.max(0, Math.trunc(params.infiniteSpTicks ?? 0));
    const invulnerableTicks = Math.max(0, Math.trunc(params.invulnerableTicks ?? 0));
    const steelBuffTicks = Math.max(0, Math.trunc(params.steelBuffTicks ?? 0));
    const steelBuffTotalTicks =
      steelBuffTicks > 0 ? Math.max(steelBuffTicks, this.config.skills.steel.durationTicks) : 0;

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
      coins,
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
      attackHitTargetIds: [],
      attackCooldownTicks: 0,
      attackCooldownTotalTicks: 0,
      skillSlots,
      skillCastPhase: 'none',
      skillCastSlotIndex: null,
      skillCastId: null,
      skillCastTick: 0,
      skillCastTotalTicks: 0,
      skillCastSpPaid: 0,
      itemSlots,
      itemCastPhase: 'none',
      itemCastSlotIndex: null,
      itemCastId: null,
      itemCastTick: 0,
      itemCastTotalTicks: 0,
      itemCastEffectApplied: false,
      itemCastAppliedHeal: 0,
      itemCastAppliedInfSp: 0,
      itemSharedCooldownTicks: 0,
      itemSharedCooldownTotalTicks: 0,
      steelBuffTicks,
      steelBuffTotalTicks,
      shurikenJamStrikes: 0,
      shurikenThrowBufferedDir: null,
      stepCancelPhase: 'none',
      stepCancelKind: 'none',
      stepCancelTimerTicks: 0,
      stepCancelWindowTicks: 0,
      stepCancelTarget: null,
      stepCancelOriginTile: null,
      stepCancelReturnToOrigin: false,
      queuedSecondAction: null,
      stepCancelPostInvulnTicks: 0,
      stepCancelPostInvulnTotalTicks: 0,
      stepCancelPostActionKind: 'none',
      stepCancelPostItemId: null,
      stepCancelPostSlotIndex: null,
      stepCancelPostMovesLeft: 0,
      stepCancelPostMovesMax: 0,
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
      staggerReason: 'none',
      invulnerableTicks,
      respawnTicks: 0,
      respawnReason: 'none',
      kills: 0,
      deaths: 0,
      damageDealt: 0,
      damageTaken: 0,
      deflects: 0,
      itemsUsed: 0,
      coinsCollected: 0,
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
    this.clearFighterSkillCast(fighter);
    this.clearFighterItemCast(fighter);
    this.clearAllStepCancelState(fighter);
    fighter.attackCooldownTicks = 0;
    fighter.attackCooldownTotalTicks = 0;
    fighter.staggerTicks = 0;
    fighter.staggerReason = 'none';
    fighter.shurikenJamStrikes = 0;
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
      fighter.coins = this.config.balance.economy.startingCoins;
      fighter.infiniteSpTicks = 0;
      this.clearFighterSteelBuff(fighter);
      this.resetFighterSkillCooldowns(fighter);
      for (const slot of fighter.itemSlots) {
        slot.count = slot.maxCount;
      }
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
        fighter.skillCastPhase !== 'none' ||
        fighter.itemCastPhase !== 'none' ||
        fighter.stepCancelPhase !== 'none' ||
        fighter.staggerTicks > 0 ||
        fighter.respawnTicks > 0)
    ) {
      return false;
    }
    if (force) {
      this.clearFighterAttack(fighter);
      this.clearFighterSkillCast(fighter);
      this.clearFighterItemCast(fighter);
      this.clearAllStepCancelState(fighter);
      fighter.attackCooldownTicks = 0;
      fighter.attackCooldownTotalTicks = 0;
    }
    fighter.weaponId = weaponId;
    return true;
  }

  /**
   * Authoritatively applies an incoming hit to a fighter.
   * - Respects `invulnerableTicks` and invulnerable skill cast frames (e.g., Steel 8T startup).
   * - Applies active Steel 50% damage reduction (rounded, minimum 1) when `steelBuffTicks > 0`.
   * - If actively charging (`chargePhase === 'charging'`) and `canBreakCharge !== false`, triggers 破氣硬直.
   * - If HP reaches 0: settles kill credit, team score, clears Steel buff, and enters `match.respawnTicks` death respawn.
   * - If `vanishOnNonLethalHit: true` and HP > 0: triggers 魂飛魄散 vanish (`dashCollision.vanishRespawnTicks`), preserving Steel buff.
   */
  applyHit(params: ApplyHitParams): ApplyHitResult {
    const fighter = this.fighters.get(params.targetId);
    if (!fighter || fighter.respawnTicks > 0) {
      return {
        applied: false,
        targetId: params.targetId,
        damageDealt: 0,
        steelMitigated: false,
        mitigatedDamage: 0,
        soulGainedByAttacker: 0,
        chargeBroken: false,
        chargeInterrupted: false,
        extraSpPenalty: 0,
        staggerTicksApplied: 0,
        killed: false,
        vanished: false,
        respawnTicksApplied: 0,
        remainingHp: fighter?.hp ?? 0,
        remainingSp: fighter?.sp ?? 0,
      };
    }

    if (!params.ignoreInvulnerability && isFighterInvulnerable(fighter)) {
      return {
        applied: false,
        targetId: fighter.id,
        damageDealt: 0,
        steelMitigated: false,
        mitigatedDamage: 0,
        soulGainedByAttacker: 0,
        chargeBroken: false,
        chargeInterrupted: false,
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
    const steelRes = applySteelDamageReduction(
      rawDamage,
      fighter.steelBuffTicks,
      this.config.skills.steel,
    );

    const prevHp = fighter.hp;
    fighter.hp = clampResource(fighter.hp - steelRes.finalDamage, maxHp);
    const damageDealt = normalizeZero(prevHp - fighter.hp);
    const steelMitigated = steelRes.mitigated && damageDealt > 0;
    const mitigatedDamage = steelMitigated ? steelRes.mitigatedAmount : 0;

    if (damageDealt > 0) {
      fighter.damageTaken = normalizeZero(fighter.damageTaken + damageDealt);
    }

    // Soul is collected strictly by dealing actual damage to an enemy (weapon / dash collision / attack skill)
    let soulGainedByAttacker = 0;
    const grantSoul = params.grantSoulToAttacker ?? true;
    const attacker = params.sourceId !== undefined ? this.fighters.get(params.sourceId) : undefined;
    const isEnemyAttacker =
      attacker !== undefined && attacker.id !== fighter.id && attacker.team !== fighter.team;

    if (damageDealt > 0 && isEnemyAttacker && attacker) {
      attacker.damageDealt = normalizeZero(attacker.damageDealt + damageDealt);
    }

    if (grantSoul && damageDealt > 0 && isEnemyAttacker && attacker) {
      const prevSoul = attacker.soul;
      attacker.soul = clampResource(attacker.soul + damageDealt * soulGainPerDamage, maxSoul);
      soulGainedByAttacker = normalizeZero(attacker.soul - prevSoul);
    }

    const canBreakCharge = params.canBreakCharge ?? true;
    const interruptChargeOnHit = params.interruptChargeOnHit ?? true;
    let chargeBroken = false;
    let chargeInterrupted = false;
    let extraSpPenalty = 0;
    let staggerTicksApplied = 0;

    if (canBreakCharge && fighter.chargePhase === 'charging') {
      chargeBroken = true;
      chargeInterrupted = true;
      staggerTicksApplied = breakStaggerTicks;
      this.clearFighterCharge(fighter);
      this.clearFighterAttack(fighter);
      fighter.staggerTicks = Math.max(fighter.staggerTicks, breakStaggerTicks);
      fighter.staggerReason = 'charge_break';

      const prevSp = fighter.sp;
      fighter.sp = clampResource(fighter.sp - breakExtraSpPenalty, maxSp);
      extraSpPenalty = normalizeZero(prevSp - fighter.sp);
    } else if (
      interruptChargeOnHit &&
      (fighter.chargePhase === 'charging' || fighter.chargePhase === 'startup')
    ) {
      chargeInterrupted = fighter.chargePhase === 'charging';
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
      this.clearFighterSkillCast(fighter);
      this.clearFighterItemCast(fighter);
      this.clearFighterSteelBuff(fighter);
      // Classic 忍走 legacy trigger: clear transit/gap/snapback state on kill while preserving `queuedSecondAction` for respawn!
      this.clearStepCancelTransitState(fighter);
      this.clearStepCancelReturnState(fighter);
      this.clearStepCancelPostInvuln(fighter);
      fighter.vx = 0;
      fighter.vy = 0;
      fighter.shurikenJamStrikes = 0;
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

      const isSelfKill = params.sourceId === fighter.id;
      const killDropCoins = this.config.balance.economy.killDropCoins;
      if (!isSelfKill && killDropCoins > 0) {
        this.spawnKillDropCoinBag(
          fighter,
          isEnemyAttacker && attacker ? attacker.id : null,
        );
      }
    } else if (params.vanishOnNonLethalHit && damageDealt > 0) {
      vanished = true;
      respawnTicksApplied = this.config.balance.dashCollision.vanishRespawnTicks;
      this.clearFighterMotion(fighter);
      this.clearFighterCharge(fighter);
      this.clearFighterAttack(fighter);
      this.clearFighterSkillCast(fighter);
      this.clearFighterItemCast(fighter);
      // Classic 忍走 legacy trigger: clear transit/gap/snapback state on scatter vanish while preserving `queuedSecondAction`!
      this.clearStepCancelTransitState(fighter);
      this.clearStepCancelReturnState(fighter);
      this.clearStepCancelPostInvuln(fighter);
      fighter.vx = 0;
      fighter.vy = 0;
      fighter.shurikenJamStrikes = 0;
      fighter.respawnTicks = respawnTicksApplied;
      fighter.respawnReason = 'scatter';
    }

    fighter.lowSpWarning = isLowSpWarning(fighter.sp, maxSp, lowSpWarningRatio);

    return {
      applied: true,
      targetId: fighter.id,
      damageDealt,
      steelMitigated,
      mitigatedDamage,
      soulGainedByAttacker,
      chargeBroken,
      chargeInterrupted,
      extraSpPenalty,
      staggerTicksApplied,
      killed,
      vanished,
      respawnTicksApplied,
      remainingHp: fighter.hp,
      remainingSp: fighter.sp,
    };
  }

  private spawnKillDropCoinBag(victim: FighterState, killerId: string | null): CoinPickupState {
    const economy = this.config.balance.economy;
    const tile = resolveKillDropTile(
      this.config.map,
      victim.x,
      victim.y,
      victim.prevX,
      victim.prevY,
    );
    const id = `drop_${this.nextCoinDropSeq}`;
    this.nextCoinDropSeq += 1;
    const x = normalizeZero(tile.x + 0.5);
    const y = normalizeZero(tile.y + 0.5);
    const eligibleTeam = oppositeTeam(victim.team);
    const pickup: CoinPickupState = {
      id,
      kind: 'kill_drop',
      tile,
      x,
      y,
      radius: economy.pickupRadiusTiles,
      coins: economy.killDropCoins,
      active: true,
      respawnTicks: 0,
      respawnTotalTicks: 0,
      despawnTicks: economy.killDropDespawnTicks,
      despawnTotalTicks: economy.killDropDespawnTicks,
      spawnTick: this.tick,
      droppedById: victim.id,
      eligibleTeam,
    };
    this.coinPickups.push(pickup);
    if (this.isStepping) {
      this.tickSpawnedDropIds.add(id);
    }
    this.tickEvents.push({
      type: 'coin_drop_spawn',
      tick: this.tick,
      pickupId: id,
      victimId: victim.id,
      killerId,
      eligibleTeam,
      coins: pickup.coins,
      tile: { ...tile },
      x,
      y,
      despawnTicks: pickup.despawnTicks,
    });
    return pickup;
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
    this.clearFighterSkillCast(fighter);
    this.clearFighterItemCast(fighter);
    this.clearStepCancelTransitState(fighter);
    this.clearStepCancelReturnState(fighter);
    this.clearStepCancelPostInvuln(fighter);
    fighter.attackCooldownTicks = 0;
    fighter.attackCooldownTotalTicks = 0;
    fighter.staggerTicks = 0;
    fighter.staggerReason = 'none';
    fighter.shurikenJamStrikes = 0;
    fighter.respawnTicks = 0;
    fighter.respawnReason = 'none';
    fighter.invulnerableTicks = this.config.balance.dashCollision.respawnInvulnerableTicks;

    const { maxHp, maxSp, lowSpWarningRatio } = this.config.balance.fighter;
    const respawnCoins = computeRespawnCoins(fighter.coins, reason, this.config.balance.economy);
    if (reason === 'kill') {
      fighter.hp = maxHp;
      fighter.sp = maxSp;
      fighter.soul = 0;
      fighter.infiniteSpTicks = 0;
      this.clearFighterSteelBuff(fighter);
      this.resetFighterSkillCooldowns(fighter);
      fighter.coins = respawnCoins.coins;
    }
    fighter.lowSpWarning = isLowSpWarning(fighter.sp, maxSp, lowSpWarningRatio);

    this.tickEvents.push({
      type: 'fighter_respawn',
      tick: currentTick,
      fighterId: fighter.id,
      reason,
      tile: { ...tile },
      coinsAfterRespawn: fighter.coins,
      minCoinsApplied: respawnCoins.minCoinsApplied,
    });

    // Classic 忍走 legacy trigger: if a second action was queued when scattered or killed, auto-execute it on respawn!
    if (fighter.queuedSecondAction !== null) {
      this.executeQueuedSecondAction(fighter, currentTick, true, null);
    }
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

  /**
   * Prevents a dashing fighter from stopping directly on top of a stationary invulnerable enemy
   * (e.g., during Coin Shuriken 5T draw invuln, Steel 8T startup, Item 6T startup, or respawn invuln).
   * - If the dasher is passing *through* the invulnerable enemy to a tile beyond, pass-through is preserved.
   * - If the dasher's terminal tile equals the stationary invulnerable target's tile, smoothly bounce the
   *   dasher onto the nearest open adjacent tile (preferring 1 tile in front along the approach vector)
   *   so the two fighters never end up stacked on the exact same tile when invulnerability ends (such as
   *   entering Coin Shuriken 'holding').
   */
  private preventInvulnerableTileOverlap(
    dasher: FighterState,
    invulnTarget: FighterState,
    dashDir: Direction4 | null,
    currentTick: number,
  ): boolean {
    if (invulnTarget.respawnTicks > 0 || invulnTarget.isMoving || !isFighterInvulnerable(invulnTarget)) {
      return false;
    }

    const targetTileX = Math.floor(invulnTarget.x);
    const targetTileY = Math.floor(invulnTarget.y);
    const dashEndX =
      dasher.isMoving && dasher.moveTargetX !== null
        ? Math.floor(dasher.moveTargetX)
        : Math.floor(dasher.x);
    const dashEndY =
      dasher.isMoving && dasher.moveTargetY !== null
        ? Math.floor(dasher.moveTargetY)
        : Math.floor(dasher.y);

    if (dashEndX !== targetTileX || dashEndY !== targetTileY) {
      return false;
    }

    const approachDir = dashDir ?? dasher.moveDir ?? dasher.facing;
    const backDir = oppositeDirection(approachDir);
    const perpDirs: readonly [Direction4, Direction4] =
      approachDir === 'N' || approachDir === 'S' ? ['E', 'W'] : ['N', 'S'];
    const tryDirs: readonly Direction4[] = [backDir, approachDir, perpDirs[0], perpDirs[1]];

    let safeTile: TileCoord | null = null;
    let bounceDir: Direction4 = backDir;
    for (const candidateDir of tryDirs) {
      const step = directionToStep(candidateDir);
      const cx = targetTileX + step.dx;
      const cy = targetTileY + step.dy;
      if (isTileWalkable(this.config.map, cx, cy)) {
        safeTile = { x: cx, y: cy };
        bounceDir = candidateDir;
        break;
      }
    }
    if (safeTile === null) return false;

    const bounceTicks = Math.max(
      1,
      Math.min(2, this.config.balance.dashCollision.clashBounceDurationTicks),
    );
    dasher.isMoving = true;
    dasher.moveKind = 'bounce';
    dasher.moveStartTick = currentTick;
    dasher.moveDir = bounceDir;
    dasher.moveStartX = dasher.x;
    dasher.moveStartY = dasher.y;
    dasher.moveTargetX = normalizeZero(safeTile.x + 0.5);
    dasher.moveTargetY = normalizeZero(safeTile.y + 0.5);
    dasher.moveElapsedTicks = 0;
    dasher.moveDurationTicks = bounceTicks;
    dasher.moveSpCostTotal = 0;
    dasher.moveSpSpent = 0;
    return true;
  }

  private resolveDashHit(
    attacker: FighterState,
    target: FighterState,
    impactX: number,
    impactY: number,
    currentTick: number,
    dashDir: Direction4 | null = null,
  ): boolean {
    const interruptedAttackPhase = target.attackPhase;
    const interruptedWeaponId = target.attackWeaponId;
    const result = this.applyHit({
      targetId: target.id,
      damage: this.config.balance.dashCollision.damage,
      sourceId: attacker.id,
      canBreakCharge: true,
      grantSoulToAttacker: true,
      vanishOnNonLethalHit: true,
    });
    if (!result.applied) {
      return this.preventInvulnerableTileOverlap(attacker, target, dashDir, currentTick);
    }

    this.tickEvents.push({
      type: 'dash_hit',
      tick: currentTick,
      attackerId: attacker.id,
      targetId: target.id,
      damageDealt: result.damageDealt,
      steelMitigated: result.steelMitigated,
      soulGained: result.soulGainedByAttacker,
      chargeBroken: result.chargeBroken,
      extraSpPenalty: result.extraSpPenalty,
      interruptedAttackPhase,
      interruptedWeaponId,
      remainingHp: result.remainingHp,
      killed: result.killed,
      respawnTicks: result.respawnTicksApplied,
      x: normalizeZero(impactX),
      y: normalizeZero(impactY),
    });
    return false;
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
    if (this.matchState.phase === 'ended') {
      return this.getSnapshot();
    }
    this.tickSpawnedDropIds.clear();
    this.isStepping = true;
    try {
      return this.stepInternal(inputsByFighter);
    } finally {
      this.isStepping = false;
      this.tickSpawnedDropIds.clear();
    }
  }

  private stepInternal(inputsByFighter: Readonly<Record<string, FighterInput>>): WorldSnapshot {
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
    const stepCancelTransitFinishedThisTick = new Set<string>();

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
        this.clearFighterSkillCast(fighter);
        this.clearFighterItemCast(fighter);
        if (fighter.staggerTicks > 0) {
          fighter.staggerTicks -= 1;
          if (fighter.staggerTicks === 0) {
            fighter.staggerReason = 'none';
          }
        }
        if (fighter.infiniteSpTicks > 0) {
          fighter.infiniteSpTicks -= 1;
        }
        if (fighter.steelBuffTicks > 0) {
          fighter.steelBuffTicks -= 1;
          if (fighter.steelBuffTicks === 0) {
            fighter.steelBuffTotalTicks = 0;
          }
        }
        for (const slot of fighter.skillSlots) {
          if (slot.cooldownTicks > 0) {
            slot.cooldownTicks -= 1;
            if (slot.cooldownTicks === 0) {
              slot.cooldownTotalTicks = 0;
              if (slot.skillId === 'coinShuriken') {
                fighter.shurikenJamStrikes = 0;
              }
            }
          }
        }
        if (fighter.itemSharedCooldownTicks > 0) {
          fighter.itemSharedCooldownTicks -= 1;
          if (fighter.itemSharedCooldownTicks === 0) {
            fighter.itemSharedCooldownTotalTicks = 0;
          }
        }
        fighter.respawnTicks -= 1;
        if (fighter.respawnTicks === 0) {
          this.performDeterministicRespawn(fighter, currentTick);
          respawnedThisTick.add(fighter.id);
        }
        motionById.set(fighter.id, {
          kind: 'none',
          dir: null,
          startTick: -1,
          startX: fighter.x,
          startY: fighter.y,
        });
        continue;
      }

      const input = inputsByFighter[id] ?? IDLE_FIGHTER_INPUT;

      // Operation lock during 破氣硬直 or 正面攔截僵直: blocks movement, attack, skill cast, charging, and facing changes.
      // Allows an active knockback bounce slide (moveKind === 'bounce') to finish smoothly while locked.
      if (fighter.staggerTicks > 0) {
        this.clearFighterCharge(fighter);
        this.clearFighterAttack(fighter);
        this.clearFighterSkillCast(fighter);
        this.clearFighterItemCast(fighter);
        this.clearAllStepCancelState(fighter);
        if (
          fighter.isMoving &&
          fighter.moveKind === 'bounce' &&
          fighter.moveStartX !== null &&
          fighter.moveStartY !== null &&
          fighter.moveTargetX !== null &&
          fighter.moveTargetY !== null &&
          fighter.moveDurationTicks > 0
        ) {
          motionById.set(fighter.id, {
            kind: 'bounce',
            dir: fighter.moveDir,
            startTick: fighter.moveStartTick,
            startX: fighter.moveStartX,
            startY: fighter.moveStartY,
          });
          fighter.moveElapsedTicks += 1;
          if (fighter.moveElapsedTicks >= fighter.moveDurationTicks) {
            fighter.x = normalizeZero(fighter.moveTargetX);
            fighter.y = normalizeZero(fighter.moveTargetY);
            this.clearFighterMotion(fighter);
          } else {
            const u = fighter.moveElapsedTicks / fighter.moveDurationTicks;
            const eased = 1 - (1 - u) * (1 - u);
            fighter.x = normalizeZero(
              fighter.moveStartX + (fighter.moveTargetX - fighter.moveStartX) * eased,
            );
            fighter.y = normalizeZero(
              fighter.moveStartY + (fighter.moveTargetY - fighter.moveStartY) * eased,
            );
          }
          fighter.vx = normalizeZero((fighter.x - fighter.prevX) * this.tickRate);
          fighter.vy = normalizeZero((fighter.y - fighter.prevY) * this.tickRate);
        } else {
          fighter.vx = 0;
          fighter.vy = 0;
          this.clearFighterMotion(fighter);
          motionById.set(fighter.id, {
            kind: 'none',
            dir: null,
            startTick: -1,
            startX: fighter.x,
            startY: fighter.y,
          });
        }
        fighter.staggerTicks -= 1;
        if (fighter.staggerTicks === 0) {
          fighter.staggerReason = 'none';
        }
        continue;
      }

      // Stage 4: 忍走 landing vulnerable gap ([抵達落點瞬間：極短可命中窗口]) -> auto-fires Stage 5 action
      if (fighter.stepCancelPhase === 'landing_gap') {
        if (input.facingOverride !== null) {
          fighter.facing = input.facingOverride;
        }
        if (fighter.stepCancelTimerTicks > 0) {
          fighter.stepCancelTimerTicks -= 1;
          fighter.vx = 0;
          fighter.vy = 0;
          this.clearFighterMotion(fighter);
          this.clearFighterCharge(fighter);
          motionById.set(fighter.id, {
            kind: 'none',
            dir: null,
            startTick: -1,
            startX: fighter.x,
            startY: fighter.y,
          });
          continue;
        }
        this.clearStepCancelTransitState(fighter);

        if (fighter.queuedSecondAction !== null) {
          const executed = this.executeQueuedSecondAction(
            fighter,
            currentTick,
            false,
            input.facingOverride,
            true,
          );
          // For stationary skills or weapons (skillCastPhase/attackPhase active), consume this tick.
          // For Stage 5 free-move Steel invuln (stepCancelPostInvulnTicks > 0), fall through so L-dash can start immediately!
          if (executed && fighter.stepCancelPostInvulnTicks === 0) {
            motionById.set(fighter.id, {
              kind: 'none',
              dir: null,
              startTick: -1,
              startX: fighter.x,
              startY: fighter.y,
            });
            continue;
          }
        } else {
          this.clearStepCancelReturnState(fighter);
        }
        // Denied Action 2 or Stage 5 free-move Steel: fall through cleanly
      }

      // Stage 2: 忍走 dual-action vulnerable link gap ([雙動作銜接空檔：8T 可受擊且唯一允許起拖拉線之窗口]) -> Stage 3 immune transit
      if (fighter.stepCancelPhase === 'link_gap') {
        if (input.moveCommand !== null) {
          fighter.stepCancelTarget = { ...input.moveCommand };
        }
        if (fighter.stepCancelTimerTicks > 0) {
          fighter.stepCancelTimerTicks -= 1;
          if (fighter.stepCancelWindowTicks > 0) {
            fighter.stepCancelWindowTicks -= 1;
          }
          fighter.vx = 0;
          fighter.vy = 0;
          this.clearFighterMotion(fighter);
          this.clearFighterCharge(fighter);
          motionById.set(fighter.id, {
            kind: 'none',
            dir: null,
            startTick: -1,
            startX: fighter.x,
            startY: fighter.y,
          });
          continue;
        }

        if (fighter.stepCancelTarget !== null) {
          const launched = this.tryStartStepCancelTransit(
            fighter,
            fighter.stepCancelTarget,
            fighter.stepCancelKind,
            currentTick,
          );
          if (!launched) {
            fighter.stepCancelTarget = null;
          }
        }

        if (fighter.stepCancelPhase === 'link_gap') {
          if (fighter.stepCancelWindowTicks > 0) {
            fighter.stepCancelWindowTicks -= 1;
            fighter.vx = 0;
            fighter.vy = 0;
            this.clearFighterMotion(fighter);
            this.clearFighterCharge(fighter);
            motionById.set(fighter.id, {
              kind: 'none',
              dir: null,
              startTick: -1,
              startX: fighter.x,
              startY: fighter.y,
            });
            continue;
          }
          // Link window expired without a drag-release: execute the already-prepaid Action 2 in place (0 wasted SP/coins, no snapback!)
          this.clearStepCancelTransitState(fighter);
          this.clearStepCancelReturnState(fighter);
          if (fighter.queuedSecondAction !== null) {
            const executed = this.executeQueuedSecondAction(
              fighter,
              currentTick,
              false,
              input.facingOverride,
            );
            if (executed) {
              motionById.set(fighter.id, {
                kind: 'none',
                dir: null,
                startTick: -1,
                startX: fighter.x,
                startY: fighter.y,
              });
              continue;
            }
          }
        }
      }

      // Active skill cast FSM progression:
      // - Steel: 8T invulnerable startup -> buff + 2T recast gap / 忍走 link_gap
      // - Coin Shuriken (2-phase): 5T invulnerable draw startup -> vulnerable holding (up to 3.0s, free 4-way aim,
      //   no manual cancel, only interrupted by scatter/kill) -> player-timed throw (LMB dir or W) -> 6T recovery gap
      if (fighter.skillCastPhase !== 'none' && fighter.skillCastId !== null) {
        if (fighter.skillCastId === 'coinShuriken' && fighter.skillCastPhase === 'holding') {
          if (input.facingOverride !== null) {
            fighter.facing = input.facingOverride;
          }
          const slotIdx = fighter.skillCastSlotIndex ?? 1;
          const clickedDir =
            input.shurikenThrowDir !== undefined && input.shurikenThrowDir !== null
              ? input.shurikenThrowDir
              : null;
          const pressedSameKey =
            input.skillSlotCommand !== undefined &&
            input.skillSlotCommand !== null &&
            input.skillSlotCommand === slotIdx;
          const holdExpired =
            fighter.skillCastTotalTicks > 0 && fighter.skillCastTick >= fighter.skillCastTotalTicks;

          if (clickedDir !== null || pressedSameKey || holdExpired) {
            const throwDir = clickedDir ?? input.facingOverride ?? fighter.facing;
            const shouldReturn = fighter.stepCancelReturnToOrigin;
            const originTile = fighter.stepCancelOriginTile
              ? { ...fighter.stepCancelOriginTile }
              : null;
            this.releaseHeldCoinShuriken(fighter, slotIdx, throwDir, currentTick);
            if (shouldReturn && originTile !== null) {
              this.startStepCancelSnapback(fighter, originTile, 'shuriken_step', currentTick);
            } else {
              this.clearStepCancelReturnState(fighter);
            }
            fighter.vx = 0;
            fighter.vy = 0;
            if (fighter.moveKind !== 'bounce') {
              this.clearFighterMotion(fighter);
            }
            this.clearFighterCharge(fighter);
            motionById.set(fighter.id, {
              kind: 'none',
              dir: null,
              startTick: -1,
              startX: fighter.x,
              startY: fighter.y,
            });
            continue;
          }

          // Single-action 錢鏢走 is prohibited: while holding a Coin Shuriken, the fighter remains
          // strictly stationary (any moveCommand is ignored) until throwing via LMB / W or being scattered/killed.
          // Dual-action shuriken 忍走 (`鋼鐵/揮刀/道具 + 錢鏢 + 走`) still snaps back to origin on throw above.
          fighter.skillCastTick += 1;
          fighter.vx = 0;
          fighter.vy = 0;
          this.clearFighterMotion(fighter);
          this.clearFighterCharge(fighter);
          motionById.set(fighter.id, {
            kind: 'none',
            dir: null,
            startTick: -1,
            startX: fighter.x,
            startY: fighter.y,
          });
          continue;
        }

        if (fighter.skillCastId === 'coinShuriken' && fighter.skillCastPhase === 'startup') {
          if (input.facingOverride !== null) {
            fighter.facing = input.facingOverride;
          }
          if (input.shurikenThrowDir !== undefined && input.shurikenThrowDir !== null) {
            fighter.shurikenThrowBufferedDir = input.shurikenThrowDir;
          }

          // Option A anti-macro & high-speed rhythm guard:
          // Prematurely mashing the SAME Coin Shuriken key during the 5T draw animation (Ticks 1..4)
          // counts toward the 3-strike 失手自爆 misfire (and carries into the 3T post-throw recovery gap).
          // Note: Single-action `錢鏢走` and `錢鏢+鋼鐵/揮刀/道具+走` are disallowed; Coin Shuriken
          // only serves as Action 2 of dual-action `鋼鐵/揮刀/道具+錢鏢+走`.
          const slotIdx = fighter.skillCastSlotIndex ?? 1;
          if (
            fighter.skillCastTick < fighter.skillCastTotalTicks &&
            input.skillSlotCommand !== undefined &&
            input.skillSlotCommand !== null &&
            input.skillSlotCommand === slotIdx
          ) {
            const slot = fighter.skillSlots[slotIdx];
            if (slot) {
              const misfired = this.handleCoinShurikenPrematurePress(fighter, slot, currentTick);
              if (misfired) {
                motionById.set(fighter.id, {
                  kind: 'none',
                  dir: null,
                  startTick: -1,
                  startX: fighter.x,
                  startY: fighter.y,
                });
                continue;
              }
            }
          }

          fighter.skillCastTick += 1;
          if (fighter.skillCastTick > fighter.skillCastTotalTicks) {
            const bufferedDir = fighter.shurikenThrowBufferedDir;
            const pressedSameKeyOnReady =
              input.skillSlotCommand !== undefined &&
              input.skillSlotCommand !== null &&
              input.skillSlotCommand === slotIdx;

            if (bufferedDir !== null || pressedSameKeyOnReady) {
              const throwDir = bufferedDir ?? input.facingOverride ?? fighter.facing;
              const shouldReturn = fighter.stepCancelReturnToOrigin;
              const originTile = fighter.stepCancelOriginTile
                ? { ...fighter.stepCancelOriginTile }
                : null;
              this.releaseHeldCoinShuriken(fighter, slotIdx, throwDir, currentTick);
              if (shouldReturn && originTile !== null) {
                this.startStepCancelSnapback(fighter, originTile, 'shuriken_step', currentTick);
              } else {
                this.clearStepCancelReturnState(fighter);
              }
            } else {
              // Transition to vulnerable 'holding' state: player holds indefinitely (maxHoldTicks = 0)
              // until manually throwing via LMB direction / W (or interrupted by scatter / kill).
              // If this cast followed a 忍走 (`stepCancelReturnToOrigin === true`), stay at the landing tile
              // and defer snapback until the player actually throws the Coin Shuriken!
              fighter.skillCastPhase = 'holding';
              fighter.skillCastTick = 1;
              fighter.skillCastTotalTicks = this.config.skills.coinShuriken.maxHoldTicks;
              fighter.shurikenThrowBufferedDir = null;
            }
          }

          fighter.vx = 0;
          fighter.vy = 0;
          if (fighter.moveKind !== 'bounce') {
            this.clearFighterMotion(fighter);
          }
          this.clearFighterCharge(fighter);
          motionById.set(fighter.id, {
            kind: 'none',
            dir: null,
            startTick: -1,
            startX: fighter.x,
            startY: fighter.y,
          });
          continue;
        }

        if (fighter.skillCastId === 'steel' && fighter.skillCastPhase === 'startup') {
          const castSkillCfg = this.config.skills.steel;
          if (
            castSkillCfg.stepCancelable &&
            !fighter.stepCancelReturnToOrigin &&
            fighter.skillCastTick < fighter.skillCastTotalTicks
          ) {
            this.tryQueueSecondAction(fighter, input, 'skill', currentTick);
          }

          fighter.skillCastTick += 1;
          if (fighter.skillCastTick > fighter.skillCastTotalTicks) {
            const completedSlotIndex = fighter.skillCastSlotIndex;
            this.clearFighterSkillCast(fighter);

            const steelCfg = this.config.skills.steel;
            const effectiveLockoutTicks = Math.max(
              steelCfg.cooldownTicks,
              steelCfg.recoveryGapTicks,
            );
            fighter.steelBuffTicks = steelCfg.durationTicks;
            fighter.steelBuffTotalTicks = steelCfg.durationTicks;
            if (completedSlotIndex !== null) {
              const slot = fighter.skillSlots[completedSlotIndex];
              if (slot) {
                slot.cooldownTicks = effectiveLockoutTicks;
                slot.cooldownTotalTicks = effectiveLockoutTicks;
              }
            }
            this.tickEvents.push({
              type: 'skill_cast_complete',
              tick: currentTick,
              fighterId: fighter.id,
              slotIndex: completedSlotIndex ?? 0,
              skillId: 'steel',
              durationTicks: steelCfg.durationTicks,
              cooldownTicks: effectiveLockoutTicks,
            });

            // Allow simultaneous Action 2 + Move on the exact cast completion tick (first tick of Stage 2 link_gap)
            if (
              castSkillCfg.stepCancelable &&
              !fighter.stepCancelReturnToOrigin &&
              fighter.queuedSecondAction === null &&
              input.moveCommand !== null &&
              (input.skillSlotCommand !== null ||
                input.itemSlotCommand !== null ||
                input.attackCommand === true)
            ) {
              this.tryQueueSecondAction(fighter, input, 'skill', currentTick);
            }

            // If Action 2 is armed, transition into Stage 2 vulnerable link_gap (8T drag window, min 2T vulnerable)
            if (fighter.queuedSecondAction !== null) {
              if (input.moveCommand !== null) {
                fighter.stepCancelTarget = { ...input.moveCommand };
              }
              const linkGapTicks = this.config.balance.stepCancel.linkGapTicks;
              const windowTicks = this.config.balance.stepCancel.windowTicks;
              fighter.stepCancelPhase = 'link_gap';
              fighter.stepCancelKind = classifyStepCancelCombo('skill', fighter.queuedSecondAction);
              // Current completion tick serves as vulnerable tick 1 of both linkGapTicks and windowTicks
              fighter.stepCancelTimerTicks = Math.max(0, linkGapTicks - 1);
              fighter.stepCancelWindowTicks = Math.max(
                windowTicks - 1,
                fighter.stepCancelTimerTicks,
              );
              fighter.vx = 0;
              fighter.vy = 0;
              this.clearFighterMotion(fighter);
              this.clearFighterCharge(fighter);
              motionById.set(fighter.id, {
                kind: 'none',
                dir: null,
                startTick: -1,
                startX: fighter.x,
                startY: fighter.y,
              });
              continue;
            }
            // Fall through: no Action 2 armed -> fighter can immediately act normally on completion tick
          } else {
            fighter.vx = 0;
            fighter.vy = 0;
            this.clearFighterMotion(fighter);
            this.clearFighterCharge(fighter);
            motionById.set(fighter.id, {
              kind: 'none',
              dir: null,
              startTick: -1,
              startX: fighter.x,
              startY: fighter.y,
            });
            continue;
          }
        }
      }

      // Active consumable item use FSM progression (6T short invulnerable startup -> heal/sacredWater + 15T shared CD or Stage 2 link_gap)
      if (fighter.itemCastPhase === 'startup' && fighter.itemCastId !== null) {
        const castItemCfg = this.config.items.catalog[fighter.itemCastId];
        if (
          castItemCfg.stepCancelable &&
          !fighter.stepCancelReturnToOrigin &&
          fighter.itemCastTick < fighter.itemCastTotalTicks
        ) {
          this.tryQueueSecondAction(fighter, input, 'item', currentTick, false);
        }

        fighter.itemCastTick += 1;
        if (fighter.itemCastTick > fighter.itemCastTotalTicks) {
          const completedSlotIndex = fighter.itemCastSlotIndex ?? 0;
          const completedItemId = fighter.itemCastId;
          const alreadyApplied = fighter.itemCastEffectApplied;
          const cachedHeal = fighter.itemCastAppliedHeal;
          const cachedInfSp = fighter.itemCastAppliedInfSp;
          this.clearFighterItemCast(fighter);

          const effect = alreadyApplied
            ? { hpHealed: cachedHeal, infiniteSpTicksGranted: cachedInfSp }
            : applyItemEffect(fighter, castItemCfg, this.config.balance.fighter);
          if (!alreadyApplied) {
            fighter.itemsUsed += 1;
          }
          const effectiveCd = computeItemEffectiveCooldownTicks(this.config.items, castItemCfg);
          fighter.itemSharedCooldownTicks = effectiveCd;
          fighter.itemSharedCooldownTotalTicks = effectiveCd;

          this.tickEvents.push({
            type: 'item_use_complete',
            tick: currentTick,
            fighterId: fighter.id,
            slotIndex: completedSlotIndex,
            itemId: completedItemId,
            hpHealed: effect.hpHealed,
            infiniteSpTicksGranted: effect.infiniteSpTicksGranted,
            sharedCooldownTicks: effectiveCd,
          });

          // Allow simultaneous Action 2 + Move on the exact item completion tick (first tick of Stage 2 link_gap)
          if (
            castItemCfg.stepCancelable &&
            !fighter.stepCancelReturnToOrigin &&
            fighter.queuedSecondAction === null &&
            input.moveCommand !== null &&
            (input.skillSlotCommand !== null ||
              input.itemSlotCommand !== null ||
              input.attackCommand === true)
          ) {
            this.tryQueueSecondAction(fighter, input, 'item', currentTick, alreadyApplied);
          }

          if (fighter.queuedSecondAction !== null) {
            if (input.moveCommand !== null) {
              fighter.stepCancelTarget = { ...input.moveCommand };
            }
            const linkGapTicks = this.config.balance.stepCancel.linkGapTicks;
            const windowTicks = this.config.balance.stepCancel.windowTicks;
            fighter.stepCancelPhase = 'link_gap';
            fighter.stepCancelKind = classifyStepCancelCombo('item', fighter.queuedSecondAction);
            fighter.stepCancelTimerTicks = Math.max(0, linkGapTicks - 1);
            fighter.stepCancelWindowTicks = Math.max(
              windowTicks - 1,
              fighter.stepCancelTimerTicks,
            );
            fighter.vx = 0;
            fighter.vy = 0;
            this.clearFighterMotion(fighter);
            this.clearFighterCharge(fighter);
            motionById.set(fighter.id, {
              kind: 'none',
              dir: null,
              startTick: -1,
              startX: fighter.x,
              startY: fighter.y,
            });
            continue;
          }
          // Fall through: no Action 2 armed -> fighter can immediately act normally on completion tick
        } else {
          fighter.vx = 0;
          fighter.vy = 0;
          this.clearFighterMotion(fighter);
          this.clearFighterCharge(fighter);
          motionById.set(fighter.id, {
            kind: 'none',
            dir: null,
            startTick: -1,
            startX: fighter.x,
            startY: fighter.y,
          });
          continue;
        }
      }

      // Active weapon attack FSM progression (startup -> active -> recovery / early recovery cancel / 揮刀+鋼鐵或錢鏢+走)
      if (fighter.attackPhase !== 'none' && fighter.attackWeaponId !== null) {
        const activeWeapon = this.config.weapons[fighter.attackWeaponId];
        const wasStepCancelOpen = fighter.attackStepCancelOpen;

        if (
          activeWeapon.stepCancelable &&
          !fighter.stepCancelReturnToOrigin &&
          ((input.skillSlotCommand !== undefined && input.skillSlotCommand !== null) ||
            (input.itemSlotCommand !== undefined && input.itemSlotCommand !== null))
        ) {
          this.tryQueueSecondAction(fighter, input, 'weapon', currentTick);
        }

        // Single-action 揮刀+走 (Option A): cancels weapon recovery early into a NORMAL offensive dash (no immunity, no repel).
        // True immune 忍走 requires a dual-action chain (e.g., 揮刀+鋼鐵+走, 揮刀+錢鏢+走).
        if (
          wasStepCancelOpen &&
          activeWeapon.stepCancelable &&
          !fighter.stepCancelReturnToOrigin &&
          fighter.queuedSecondAction === null &&
          input.moveCommand !== null
        ) {
          this.clearFighterAttack(fighter);
          fighter.attackCooldownTicks = activeWeapon.cooldownTicks;
          fighter.attackCooldownTotalTicks = activeWeapon.cooldownTicks;
          // Fall through to standard 4-way dash launch below
        } else {
          fighter.attackTick += 1;
          const nextFrame = resolveWeaponAttackFrame(activeWeapon, fighter.attackTick);
          if (nextFrame.phase === 'none') {
            this.clearFighterAttack(fighter);
            fighter.attackCooldownTicks = activeWeapon.cooldownTicks;
            fighter.attackCooldownTotalTicks = activeWeapon.cooldownTicks;
            if (fighter.queuedSecondAction !== null) {
              if (input.moveCommand !== null) {
                fighter.stepCancelTarget = { ...input.moveCommand };
              }
              const linkGapTicks = this.config.balance.stepCancel.linkGapTicks;
              const windowTicks = this.config.balance.stepCancel.windowTicks;
              fighter.stepCancelPhase = 'link_gap';
              fighter.stepCancelKind = classifyStepCancelCombo('weapon', fighter.queuedSecondAction);
              fighter.stepCancelTimerTicks = Math.max(0, linkGapTicks - 1);
              fighter.stepCancelWindowTicks = Math.max(
                windowTicks - 1,
                fighter.stepCancelTimerTicks,
              );
              fighter.vx = 0;
              fighter.vy = 0;
              this.clearFighterMotion(fighter);
              this.clearFighterCharge(fighter);
              motionById.set(fighter.id, {
                kind: 'none',
                dir: null,
                startTick: -1,
                startX: fighter.x,
                startY: fighter.y,
              });
              continue;
            }
          } else if (nextFrame.stepCancelOpen && fighter.queuedSecondAction !== null) {
            // Dual-action 揮刀 + 鋼鐵 + 走: cancels weapon recovery immediately into Stage 2 vulnerable link_gap
            this.clearFighterAttack(fighter);
            fighter.attackCooldownTicks = activeWeapon.cooldownTicks;
            fighter.attackCooldownTotalTicks = activeWeapon.cooldownTicks;
            const linkGapTicks = this.config.balance.stepCancel.linkGapTicks;
            const windowTicks = this.config.balance.stepCancel.windowTicks;
            fighter.stepCancelPhase = 'link_gap';
            fighter.stepCancelKind = classifyStepCancelCombo('weapon', fighter.queuedSecondAction);
            fighter.stepCancelTimerTicks = Math.max(0, linkGapTicks - 1);
            fighter.stepCancelWindowTicks = Math.max(
              windowTicks - 1,
              fighter.stepCancelTimerTicks,
            );
            fighter.vx = 0;
            fighter.vy = 0;
            this.clearFighterMotion(fighter);
            this.clearFighterCharge(fighter);
            motionById.set(fighter.id, {
              kind: 'none',
              dir: null,
              startTick: -1,
              startX: fighter.x,
              startY: fighter.y,
            });
            continue;
          } else {
            fighter.attackPhase = nextFrame.phase;
            fighter.attackStepCancelOpen = nextFrame.stepCancelOpen;
            fighter.vx = 0;
            fighter.vy = 0;
            this.clearFighterMotion(fighter);
            this.clearFighterCharge(fighter);
            motionById.set(fighter.id, {
              kind: 'none',
              dir: null,
              startTick: -1,
              startX: fighter.x,
              startY: fighter.y,
            });
            continue;
          }
        }
      }

      // Stage 5 post-忍走 free-move invuln (Steel 8T or Item 6T): if stationary and player presses Action 3,
      // queue Action 3 for Wave-2 relay and lock remaining invuln ticks into stationary startup!
      // Anti-infinite guard:
      // - For Stage 5 Item: strictly forbids relaying into another Item (`item_relay_blocked`) AND requires
      //   zero Stage 5 L-dashes used yet (`stepCancelPostMovesLeft === stepCancelPostMovesMax`).
      if (
        fighter.stepCancelPostInvulnTicks > 0 &&
        !fighter.isMoving &&
        fighter.attackPhase === 'none' &&
        fighter.skillCastPhase === 'none' &&
        fighter.itemCastPhase === 'none' &&
        fighter.queuedSecondAction === null &&
        ((input.skillSlotCommand !== undefined && input.skillSlotCommand !== null) ||
          (input.itemSlotCommand !== undefined && input.itemSlotCommand !== null) ||
          input.attackCommand === true)
      ) {
        const isStage5Item =
          fighter.stepCancelPostActionKind === 'item' && fighter.stepCancelPostItemId !== null;
        const canAttemptRelay =
          !isStage5Item || fighter.stepCancelPostMovesLeft === fighter.stepCancelPostMovesMax;

        if (canAttemptRelay) {
          const queuedRelay = this.tryQueueSecondAction(
            fighter,
            input,
            isStage5Item ? 'item' : 'skill',
            currentTick,
            isStage5Item,
          );
          if (queuedRelay) {
            const totalTicks = Math.max(1, fighter.stepCancelPostInvulnTotalTicks);
            const remainingTicks = fighter.stepCancelPostInvulnTicks;
            const slotIdx = fighter.stepCancelPostSlotIndex ?? 0;
            const postItemId = fighter.stepCancelPostItemId;
            this.clearStepCancelPostInvuln(fighter);

            if (isStage5Item && postItemId !== null) {
              fighter.itemCastPhase = 'startup';
              fighter.itemCastSlotIndex = slotIdx;
              fighter.itemCastId = postItemId;
              fighter.itemCastTick = Math.max(1, totalTicks - remainingTicks + 1);
              fighter.itemCastTotalTicks = totalTicks;
              // Effect was already applied on Stage 5 entry (itemCastEffectApplied remains true)
            } else {
              fighter.skillCastPhase = 'startup';
              fighter.skillCastSlotIndex = slotIdx;
              fighter.skillCastId = 'steel';
              fighter.skillCastTick = Math.max(1, totalTicks - remainingTicks + 1);
              fighter.skillCastTotalTicks = totalTicks;
            }
            fighter.vx = 0;
            fighter.vy = 0;
            this.clearFighterMotion(fighter);
            this.clearFighterCharge(fighter);
            motionById.set(fighter.id, {
              kind: 'none',
              dir: null,
              startTick: -1,
              startX: fighter.x,
              startY: fighter.y,
            });
            continue;
          }
        }
      }

      // Apply weapon switch only when stationary and not mid-attack or mid-skill/item-cast (preserves weapon cooldown)
      if (
        !fighter.isMoving &&
        fighter.attackPhase === 'none' &&
        fighter.skillCastPhase === 'none' &&
        fighter.itemCastPhase === 'none' &&
        fighter.stepCancelPostInvulnTicks === 0 &&
        input.weaponSwitch !== undefined &&
        input.weaponSwitch !== null &&
        input.weaponSwitch !== fighter.weaponId &&
        this.config.weapons[input.weaponSwitch] !== undefined
      ) {
        fighter.weaponId = input.weaponSwitch;
      }

      // Instant consumable item use initiation (keys 1..5: dango / onigiri / sacredWater)
      if (
        !fighter.isMoving &&
        fighter.attackPhase === 'none' &&
        fighter.skillCastPhase === 'none' &&
        fighter.itemCastPhase === 'none' &&
        fighter.stepCancelPostInvulnTicks === 0 &&
        input.itemSlotCommand !== undefined &&
        input.itemSlotCommand !== null
      ) {
        const slot = fighter.itemSlots[input.itemSlotCommand];
        if (!slot) {
          this.tickEvents.push({
            type: 'item_use_denied',
            tick: currentTick,
            fighterId: fighter.id,
            slotIndex: input.itemSlotCommand,
            itemId: null,
            reason: 'empty_slot',
            remainingCooldownTicks: 0,
          });
        } else if (fighter.itemSharedCooldownTicks > 0) {
          this.tickEvents.push({
            type: 'item_use_denied',
            tick: currentTick,
            fighterId: fighter.id,
            slotIndex: slot.slotIndex,
            itemId: slot.itemId,
            reason: 'on_cooldown',
            remainingCooldownTicks: fighter.itemSharedCooldownTicks,
          });
        } else if (slot.count <= 0) {
          this.tickEvents.push({
            type: 'item_use_denied',
            tick: currentTick,
            fighterId: fighter.id,
            slotIndex: slot.slotIndex,
            itemId: slot.itemId,
            reason: 'out_of_stock',
            remainingCooldownTicks: 0,
          });
        } else {
          const itemCfg = this.config.items.catalog[slot.itemId];
          if (!canAffordItemUse(fighter.sp, itemCfg)) {
            this.tickEvents.push({
              type: 'item_use_denied',
              tick: currentTick,
              fighterId: fighter.id,
              slotIndex: slot.slotIndex,
              itemId: slot.itemId,
              reason: 'insufficient_sp',
              remainingCooldownTicks: 0,
            });
          } else {
            if (input.facingOverride !== null) {
              fighter.facing = input.facingOverride;
            }
            slot.count -= 1;
            if (itemCfg.spCost > 0) {
              fighter.sp = clampResource(fighter.sp - itemCfg.spCost, maxSp);
            }
            this.clearFighterMotion(fighter);
            this.clearFighterCharge(fighter);

            fighter.itemCastPhase = 'startup';
            fighter.itemCastSlotIndex = slot.slotIndex;
            fighter.itemCastId = slot.itemId;
            fighter.itemCastTick = 1;
            fighter.itemCastTotalTicks = itemCfg.startupTicks;
            fighter.itemCastEffectApplied = false;
            fighter.itemCastAppliedHeal = 0;
            fighter.itemCastAppliedInfSp = 0;
            fighter.vx = 0;
            fighter.vy = 0;

            this.tickEvents.push({
              type: 'item_use_start',
              tick: currentTick,
              fighterId: fighter.id,
              slotIndex: slot.slotIndex,
              itemId: slot.itemId,
              remainingCount: slot.count,
              startupTicks: itemCfg.startupTicks,
            });
            motionById.set(fighter.id, {
              kind: 'none',
              dir: null,
              startTick: -1,
              startX: fighter.x,
              startY: fighter.y,
            });
            continue;
          }
        }
      }

      // Instant ninjutsu skill cast initiation (Q = Steel, W = Coin Shuriken)
      if (
        !fighter.isMoving &&
        fighter.attackPhase === 'none' &&
        fighter.skillCastPhase === 'none' &&
        fighter.stepCancelPostInvulnTicks === 0 &&
        input.skillSlotCommand !== undefined &&
        input.skillSlotCommand !== null
      ) {
        const slot = fighter.skillSlots[input.skillSlotCommand];
        if (slot && slot.skillId === 'steel') {
          const steelCfg = this.config.skills.steel;
          if (slot.cooldownTicks > 0) {
            this.tickEvents.push({
              type: 'skill_cast_denied',
              tick: currentTick,
              fighterId: fighter.id,
              slotIndex: slot.slotIndex,
              skillId: slot.skillId,
              reason: steelCfg.cooldownTicks === 0 ? 'recast_gap' : 'on_cooldown',
              requiredSp: computeSkillSpCost(fighter.infiniteSpTicks, steelCfg),
              currentSp: fighter.sp,
              remainingCooldownTicks: slot.cooldownTicks,
            });
          } else if (canAffordSkillCast(fighter.sp, fighter.infiniteSpTicks, steelCfg)) {
            if (input.facingOverride !== null) {
              fighter.facing = input.facingOverride;
            }
            const spCost = computeSkillSpCost(fighter.infiniteSpTicks, steelCfg);
            fighter.sp = clampResource(fighter.sp - spCost, maxSp);
            this.clearFighterMotion(fighter);
            this.clearFighterCharge(fighter);

            fighter.skillCastPhase = 'startup';
            fighter.skillCastSlotIndex = slot.slotIndex;
            fighter.skillCastId = 'steel';
            fighter.skillCastTick = 1;
            fighter.skillCastTotalTicks = steelCfg.startupTicks;
            fighter.skillCastSpPaid = spCost;
            fighter.vx = 0;
            fighter.vy = 0;

            this.tickEvents.push({
              type: 'skill_cast_start',
              tick: currentTick,
              fighterId: fighter.id,
              slotIndex: slot.slotIndex,
              skillId: 'steel',
              spCost,
              coinCost: 0,
              startupTicks: steelCfg.startupTicks,
            });
            motionById.set(fighter.id, {
              kind: 'none',
              dir: null,
              startTick: -1,
              startX: fighter.x,
              startY: fighter.y,
            });
            continue;
          } else {
            this.tickEvents.push({
              type: 'skill_cast_denied',
              tick: currentTick,
              fighterId: fighter.id,
              slotIndex: slot.slotIndex,
              skillId: slot.skillId,
              reason: 'insufficient_sp',
              requiredSp: steelCfg.spCost,
              currentSp: fighter.sp,
              remainingCooldownTicks: 0,
            });
          }
        } else if (slot && slot.skillId === 'coinShuriken') {
          const shurikenCfg = this.config.skills.coinShuriken;
          if (slot.cooldownTicks > 0) {
            const misfired = this.handleCoinShurikenPrematurePress(fighter, slot, currentTick);
            if (misfired) {
              motionById.set(fighter.id, {
                kind: 'none',
                dir: null,
                startTick: -1,
                startX: fighter.x,
                startY: fighter.y,
              });
              continue;
            }
          } else if (!canAffordSkillCoins(fighter.coins, this.coinCostEnabled, shurikenCfg)) {
            this.tickEvents.push({
              type: 'skill_cast_denied',
              tick: currentTick,
              fighterId: fighter.id,
              slotIndex: slot.slotIndex,
              skillId: 'coinShuriken',
              reason: 'insufficient_coins',
              requiredSp: computeSkillSpCost(fighter.infiniteSpTicks, shurikenCfg),
              currentSp: fighter.sp,
              requiredCoins: computeSkillCoinCost(this.coinCostEnabled, shurikenCfg),
              currentCoins: fighter.coins,
              remainingCooldownTicks: 0,
            });
          } else if (!canAffordSkillCast(fighter.sp, fighter.infiniteSpTicks, shurikenCfg)) {
            this.tickEvents.push({
              type: 'skill_cast_denied',
              tick: currentTick,
              fighterId: fighter.id,
              slotIndex: slot.slotIndex,
              skillId: 'coinShuriken',
              reason: 'insufficient_sp',
              requiredSp: shurikenCfg.spCost,
              currentSp: fighter.sp,
              requiredCoins: computeSkillCoinCost(this.coinCostEnabled, shurikenCfg),
              currentCoins: fighter.coins,
              remainingCooldownTicks: 0,
            });
          } else {
            if (input.facingOverride !== null) {
              fighter.facing = input.facingOverride;
            }
            const spCost = computeSkillSpCost(fighter.infiniteSpTicks, shurikenCfg);
            const coinCost = computeSkillCoinCost(this.coinCostEnabled, shurikenCfg);
            fighter.sp = clampResource(fighter.sp - spCost, maxSp);
            fighter.coins = Math.max(0, fighter.coins - coinCost);
            fighter.shurikenJamStrikes = 0;
            this.clearFighterMotion(fighter);
            this.clearFighterCharge(fighter);

            fighter.skillCastPhase = 'startup';
            fighter.skillCastSlotIndex = slot.slotIndex;
            fighter.skillCastId = 'coinShuriken';
            fighter.skillCastTick = 1;
            fighter.skillCastTotalTicks = shurikenCfg.startupTicks;
            fighter.skillCastSpPaid = spCost;
            fighter.vx = 0;
            fighter.vy = 0;

            this.tickEvents.push({
              type: 'skill_cast_start',
              tick: currentTick,
              fighterId: fighter.id,
              slotIndex: slot.slotIndex,
              skillId: 'coinShuriken',
              spCost,
              coinCost,
              startupTicks: shurikenCfg.startupTicks,
            });
            motionById.set(fighter.id, {
              kind: 'none',
              dir: null,
              startTick: -1,
              startX: fighter.x,
              startY: fighter.y,
            });
            continue;
          }
        }
      }

      // Zero-latency weapon attack initiation (right-click / optional keyboard binding)
      if (
        !fighter.isMoving &&
        fighter.attackPhase === 'none' &&
        fighter.stepCancelPostInvulnTicks === 0 &&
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
          fighter.attackHitTargetIds = [];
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
          motionById.set(fighter.id, {
            kind: 'none',
            dir: null,
            startTick: -1,
            startX: fighter.x,
            startY: fighter.y,
          });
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
              if (fighter.stepCancelPostInvulnTicks > 0) {
                if (fighter.stepCancelPostMovesLeft > 0) {
                  fighter.stepCancelPostMovesLeft -= 1;
                } else {
                  // Enforce max-2 invincible moves cap during Stage 5 free-move invulnerability (Steel or Item)
                  this.finishStepCancelPostInvuln(fighter, currentTick);
                }
              }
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
        const activeKind: MoveKind =
          fighter.moveKind === 'bounce'
            ? 'bounce'
            : fighter.moveKind === 'step_cancel'
              ? 'step_cancel'
              : 'dash';
        motionById.set(fighter.id, {
          kind: activeKind,
          dir: fighter.moveDir,
          startTick: fighter.moveStartTick,
          startX: fighter.moveStartX,
          startY: fighter.moveStartY,
        });

        fighter.moveElapsedTicks += 1;

        if (fighter.moveElapsedTicks >= fighter.moveDurationTicks) {
          fighter.x = normalizeZero(fighter.moveTargetX);
          fighter.y = normalizeZero(fighter.moveTargetY);
          const remainingSpCost = fighter.moveSpCostTotal - fighter.moveSpSpent;
          fighter.sp = clampResource(fighter.sp - remainingSpCost, maxSp);
          if (activeKind === 'step_cancel') {
            // Defer transit -> landing_gap until Phase C so this final transit tick remains 100% immune in Phase B1/B2
            stepCancelTransitFinishedThisTick.add(fighter.id);
          }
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
        motionById.set(fighter.id, {
          kind: 'none',
          dir: null,
          startTick: -1,
          startX: fighter.x,
          startY: fighter.y,
        });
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

    // Phase B1: 9-grid union × continuous swept circle (R=0.38) weapon active hits,
    // cover occlusion wall-sparks, head-on dash intercept (6T stagger) vs flank graze, backstab (1.25x), & SP refund.
    const weaponCombatCfg = this.config.balance.weaponCombat;
    const weaponHitCandidates: WeaponHitCandidate[] = [];

    for (const attackerId of sortedIds) {
      const attacker = this.fighters.get(attackerId);
      if (
        !attacker ||
        attacker.respawnTicks > 0 ||
        attacker.staggerTicks > 0 ||
        attacker.attackPhase !== 'active' ||
        attacker.attackWeaponId === null ||
        attacker.attackDir === null
      ) {
        continue;
      }

      const weapon = this.config.weapons[attacker.attackWeaponId];
      const originTile: TileCoord = {
        x: Math.floor(attacker.x),
        y: Math.floor(attacker.y),
      };
      const hitRes = resolveWeaponHitTiles(originTile, attacker.attackDir, weapon, this.config.map);

      // Emit wall-spark event once on the first active tick whenever '#' cover / border occludes hit cells
      if (attacker.attackTick === weapon.startupTicks + 1 && hitRes.blockedTiles.length > 0) {
        this.tickEvents.push({
          type: 'weapon_wall_hit',
          tick: currentTick,
          fighterId: attacker.id,
          weaponId: weapon.id,
          dir: attacker.attackDir,
          blockedTiles: hitRes.blockedTiles.map((t) => ({ ...t })),
        });
      }

      if (hitRes.activeTiles.length === 0) continue;

      const { dx: fx, dy: fy } = directionToStep(attacker.attackDir);
      const frontTile: TileCoord = { x: originTile.x + fx, y: originTile.y + fy };
      const frontTileWalkable = isTileWalkable(this.config.map, frontTile.x, frontTile.y);
      const knockbackStopTile = frontTileWalkable
        ? (traceCardinalGridPath(
            this.config.map,
            originTile,
            attacker.attackDir,
            weaponCombatCfg.interceptKnockbackTiles,
          ).targetTile ?? frontTile)
        : null;

      for (const targetId of sortedIds) {
        if (targetId === attackerId) continue;
        const target = this.fighters.get(targetId);
        if (
          !target ||
          target.team === attacker.team ||
          target.respawnTicks > 0 ||
          isFighterInvulnerable(target)
        ) {
          continue;
        }
        const alreadyHitBySwing = attacker.attackHitTargetIds.includes(target.id);

        const sweep = computeSweptCircleTilesUnionImpact(
          target.prevX,
          target.prevY,
          target.x,
          target.y,
          target.radius,
          hitRes.activeTiles,
        );
        if (!sweep) continue;

        const motionT = motionById.get(target.id);
        const targetDashing = motionT?.kind === 'dash' && motionT.dir !== null;

        // Rear-ambush causality guard: if a dashing enemy strikes the attacker's body strictly before
        // reaching the front blade cells (e.g., ramming from behind), dash collision takes precedence.
        if (targetDashing) {
          const bodyToi = computeSweptCircleImpactTime(
            attacker.prevX,
            attacker.prevY,
            attacker.x,
            attacker.y,
            target.prevX,
            target.prevY,
            target.x,
            target.y,
            attacker.radius + target.radius,
          );
          if (bodyToi !== null && bodyToi < sweep.toi - 1e-9) {
            continue;
          }
        }

        const isHeadOnIntercept =
          targetDashing &&
          frontTileWalkable &&
          motionT.dir !== null &&
          oppositeDirection(attacker.attackDir) === motionT.dir &&
          isSameCardinalAxis(attacker, target, attacker.attackDir);

        // Already struck by this swing: skip duplicate hits, EXCEPT keep head-on active blade barrier
        // so an enemy hit on active tick 1 cannot phase straight through active tick 2/3.
        if (alreadyHitBySwing && !isHeadOnIntercept) continue;

        const isFlankGraze = targetDashing && !isHeadOnIntercept;

        const { damage, isBackstab } = alreadyHitBySwing
          ? { damage: 0, isBackstab: false }
          : computeWeaponDamage(
              weapon.damage,
              attacker.attackDir,
              target.facing,
              weaponCombatCfg.backstabMultiplier,
            );

        weaponHitCandidates.push({
          attackerId: attacker.id,
          targetId: target.id,
          weaponId: weapon.id,
          attackDir: attacker.attackDir,
          toi: sweep.toi,
          hitTile: sweep.hitTile,
          impactX: sweep.impactX,
          impactY: sweep.impactY,
          damage,
          isBackstab,
          isHeadOnIntercept,
          isFlankGraze,
          contactTile: isHeadOnIntercept ? frontTile : null,
          stopTile: isHeadOnIntercept ? knockbackStopTile : null,
          alreadyHitInterceptOnly: alreadyHitBySwing,
        });
      }
    }

    weaponHitCandidates.sort((c1, c2) => {
      if (Math.abs(c1.toi - c2.toi) > 1e-9) return c1.toi - c2.toi;
      const cmpAttacker = c1.attackerId.localeCompare(c2.attackerId);
      return cmpAttacker !== 0 ? cmpAttacker : c1.targetId.localeCompare(c2.targetId);
    });

    const interceptedDashToiByTarget = new Map<string, number>();

    for (const cand of weaponHitCandidates) {
      const attacker = this.fighters.get(cand.attackerId);
      const target = this.fighters.get(cand.targetId);
      if (!attacker || !target || target.respawnTicks > 0) continue;

      const existingInterceptToi = interceptedDashToiByTarget.get(target.id);
      if (existingInterceptToi !== undefined && cand.toi > existingInterceptToi + 1e-9) {
        continue;
      }

      if (!attacker.attackHitTargetIds.includes(target.id)) {
        attacker.attackHitTargetIds.push(target.id);
      }

      let damageDealt = 0;
      let steelMitigated = false;
      let soulGained = 0;
      let chargeBroken = false;
      let chargeInterrupted = false;
      let extraSpPenalty = 0;
      let remainingHp = target.hp;
      let killed = false;
      let spRefunded = 0;

      if (!cand.alreadyHitInterceptOnly) {
        // Weapon melee hits cleanly interrupt active charging (resetting startup) without triggering
        // full 14T / -15 SP 破氣硬直 (reserved for dash collision & attack skills) to prevent zero-SP lock loops.
        const hitResult = this.applyHit({
          targetId: target.id,
          damage: cand.damage,
          sourceId: attacker.id,
          canBreakCharge: false,
          interruptChargeOnHit: true,
          grantSoulToAttacker: true,
          vanishOnNonLethalHit: false,
        });
        if (!hitResult.applied) continue;

        damageDealt = hitResult.damageDealt;
        steelMitigated = hitResult.steelMitigated;
        soulGained = hitResult.soulGainedByAttacker;
        chargeBroken = hitResult.chargeBroken;
        chargeInterrupted = hitResult.chargeInterrupted;
        extraSpPenalty = hitResult.extraSpPenalty;
        remainingHp = hitResult.remainingHp;
        killed = hitResult.killed;

        // Full SP refund for this swing on hitting an enemy (once per swing even on Katana multi-hit)
        const weaponCfg = this.config.weapons[cand.weaponId];
        if (weaponCfg.spRefundOnHit && !attacker.attackRefunded) {
          if (attacker.attackSpPaid > 0 && attacker.respawnTicks === 0) {
            const prevSp = attacker.sp;
            attacker.sp = clampResource(attacker.sp + attacker.attackSpPaid, maxSp);
            spRefunded = normalizeZero(attacker.sp - prevSp);
          }
          attacker.attackRefunded = true;
        }
      }

      // Head-on dash intercept (Option A): blade wins, knocks enemy back to stopTile (default 2 tiles ahead,
      // clamped at '#' cover) with smooth bounce slide + brief intercept stagger so Kunai cannot free-combo.
      let interceptStaggerTicks = 0;
      let interceptStopTile: TileCoord | null = null;
      if (cand.isHeadOnIntercept && !killed && cand.stopTile !== null) {
        interceptStopTile = { x: cand.stopTile.x, y: cand.stopTile.y };
        interceptStaggerTicks = weaponCombatCfg.interceptStaggerTicks;
        const contactTile = cand.contactTile ?? cand.stopTile;
        const contactX = normalizeZero(contactTile.x + 0.5);
        const contactY = normalizeZero(contactTile.y + 0.5);
        const targetStopX = normalizeZero(cand.stopTile.x + 0.5);
        const targetStopY = normalizeZero(cand.stopTile.y + 0.5);
        const needsKnockbackSlide =
          weaponCombatCfg.interceptKnockbackDurationTicks > 0 &&
          (contactTile.x !== cand.stopTile.x || contactTile.y !== cand.stopTile.y);

        this.clearFighterCharge(target);
        this.clearFighterAttack(target);
        target.facing = oppositeDirection(cand.attackDir);

        if (needsKnockbackSlide) {
          target.x = contactX;
          target.y = contactY;
          target.vx = 0;
          target.vy = 0;
          target.isMoving = true;
          target.moveKind = 'bounce';
          target.moveStartTick = currentTick;
          target.moveDir = cand.attackDir;
          target.moveStartX = contactX;
          target.moveStartY = contactY;
          target.moveTargetX = targetStopX;
          target.moveTargetY = targetStopY;
          target.moveElapsedTicks = 0;
          target.moveDurationTicks = weaponCombatCfg.interceptKnockbackDurationTicks;
          target.moveSpCostTotal = 0;
          target.moveSpSpent = 0;
        } else {
          target.x = targetStopX;
          target.y = targetStopY;
          target.vx = 0;
          target.vy = 0;
          this.clearFighterMotion(target);
        }

        if (interceptStaggerTicks >= target.staggerTicks) {
          target.staggerTicks = interceptStaggerTicks;
          target.staggerReason = 'intercept';
        }
        interceptedDashToiByTarget.set(target.id, cand.toi);
        motionById.set(target.id, {
          kind: 'none',
          dir: null,
          startTick: -1,
          startX: target.x,
          startY: target.y,
        });
      }

      this.tickEvents.push({
        type: 'weapon_hit',
        tick: currentTick,
        attackerId: attacker.id,
        targetId: target.id,
        weaponId: cand.weaponId,
        dir: cand.attackDir,
        hitTile: { ...cand.hitTile },
        damageDealt,
        steelMitigated,
        soulGained,
        spRefunded,
        isBackstab: cand.isBackstab,
        interceptedDash: cand.isHeadOnIntercept,
        flankGraze: cand.isFlankGraze,
        interceptStopTile,
        interceptStaggerTicks,
        chargeBroken,
        chargeInterrupted,
        extraSpPenalty,
        remainingHp,
        killed,
        x: normalizeZero(cand.contactTile ? cand.contactTile.x + 0.5 : cand.impactX),
        y: normalizeZero(cand.contactTile ? cand.contactTile.y + 0.5 : cand.impactY),
      });
    }

    // Phase B2: Continuous swept 4-way dash collision & ≤ 1 Tick head-on clash bounce resolution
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
        const aInvuln = isFighterInvulnerable(fighterA);
        const bInvuln = isFighterInvulnerable(fighterB);
        if (aInvuln && !bInvuln) {
          this.resolveDashHit(fighterA, fighterB, contactBx, contactBy, currentTick);
          continue;
        }
        if (bInvuln && !aInvuln) {
          this.resolveDashHit(fighterB, fighterA, contactAx, contactAy, currentTick);
          continue;
        }
        if (aInvuln && bInvuln) {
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
        if (fighterB.stepCancelPhase === 'transit' || motionB?.kind === 'step_cancel') {
          this.repelDasherToOrigin(
            fighterA,
            fighterB,
            motionA?.dir ?? null,
            motionA?.startX ?? fighterA.prevX,
            motionA?.startY ?? fighterA.prevY,
            contactAx,
            contactAy,
            currentTick,
          );
          bouncedIds.add(fighterA.id);
        } else {
          const bounced = this.resolveDashHit(
            fighterA,
            fighterB,
            contactBx,
            contactBy,
            currentTick,
            motionA?.dir ?? null,
          );
          if (bounced) bouncedIds.add(fighterA.id);
        }
      } else if (bDashing) {
        if (fighterA.stepCancelPhase === 'transit' || motionA?.kind === 'step_cancel') {
          this.repelDasherToOrigin(
            fighterB,
            fighterA,
            motionB?.dir ?? null,
            motionB?.startX ?? fighterB.prevX,
            motionB?.startY ?? fighterB.prevY,
            contactBx,
            contactBy,
            currentTick,
          );
          bouncedIds.add(fighterB.id);
        } else {
          const bounced = this.resolveDashHit(
            fighterB,
            fighterA,
            contactAx,
            contactAy,
            currentTick,
            motionB?.dir ?? null,
          );
          if (bounced) bouncedIds.add(fighterB.id);
        }
      }
    }

    // Phase B3: 4-way full-line projectile advancement, swept '#' cover/border destruction,
    // invulnerable block destruction (zero delayed post-invuln hit), and swept enemy fighter hit
    if (this.projectiles.length > 0) {
      const survivingProjectiles: ProjectileState[] = [];
      for (const proj of this.projectiles) {
        proj.prevX = proj.x;
        proj.prevY = proj.y;

        const step = directionToStep(proj.dir);
        const speedTilesPerSec = Math.hypot(proj.vx, proj.vy);
        const fullStepDist = speedTilesPerSec * this.fixedDtSec;
        const hasFiniteRange = proj.maxRangeTiles > 0;
        const remRange = hasFiniteRange ? Math.max(0, proj.maxRangeTiles - proj.traveledTiles) : fullStepDist;
        const moveDist = hasFiniteRange ? Math.min(fullStepDist, remRange) : fullStepDist;
        const nextX = normalizeZero(proj.prevX + step.dx * moveDist);
        const nextY = normalizeZero(proj.prevY + step.dy * moveDist);

        const wallImpact = computeProjectileWallImpact(
          this.config.map,
          proj.prevX,
          proj.prevY,
          nextX,
          nextY,
          proj.dir,
          proj.radius,
        );
        const maxToi = wallImpact !== null ? wallImpact.toi : 1;

        let bestTarget: FighterState | null = null;
        let bestToi = Number.POSITIVE_INFINITY;

        for (const targetId of sortedIds) {
          const target = this.fighters.get(targetId);
          if (!target || target.team === proj.team || target.respawnTicks > 0) {
            continue;
          }

          const toi = computeSweptCircleImpactTime(
            proj.prevX,
            proj.prevY,
            nextX,
            nextY,
            target.prevX,
            target.prevY,
            target.x,
            target.y,
            proj.radius + target.radius,
          );
          if (toi !== null && toi <= maxToi + 1e-9 && toi < bestToi - 1e-9) {
            bestToi = toi;
            bestTarget = target;
          }
        }

        // Weapon active-frame projectile deflect (苦無 1-tile / 太刀 3-tile cleave):
        // Reflects enemy Coin Shuriken along the blade's attackDir, transfers ownership & team,
        // and refunds full weapon SP (if not already refunded this swing).
        // Rear-hit causality guard ensures a projectile striking the fighter's body strictly before
        // reaching their front blade cells still deals normal damage instead of deflecting.
        let bestDeflect: {
          deflector: FighterState;
          weaponId: WeaponId;
          attackDir: Direction4;
          toi: number;
          hitTile: TileCoord;
          impactX: number;
          impactY: number;
        } | null = null;

        for (const deflectorId of sortedIds) {
          const deflector = this.fighters.get(deflectorId);
          if (
            !deflector ||
            deflector.team === proj.team ||
            deflector.respawnTicks > 0 ||
            deflector.staggerTicks > 0 ||
            deflector.attackPhase !== 'active' ||
            deflector.attackWeaponId === null ||
            deflector.attackDir === null
          ) {
            continue;
          }
          const weaponCfg = this.config.weapons[deflector.attackWeaponId];
          if (!weaponCfg.canDeflectProjectile) continue;

          const originTile: TileCoord = {
            x: Math.floor(deflector.x),
            y: Math.floor(deflector.y),
          };
          const hitRes = resolveWeaponHitTiles(
            originTile,
            deflector.attackDir,
            weaponCfg,
            this.config.map,
          );
          if (hitRes.activeTiles.length === 0) continue;

          const deflectSweep = computeSweptCircleTilesUnionImpact(
            proj.prevX,
            proj.prevY,
            nextX,
            nextY,
            proj.radius,
            hitRes.activeTiles,
          );
          if (!deflectSweep || deflectSweep.toi > maxToi + 1e-9) continue;

          // Causality guard: if projectile hits the deflector's body strictly before the blade, no deflect
          const bodyToi = computeSweptCircleImpactTime(
            proj.prevX,
            proj.prevY,
            nextX,
            nextY,
            deflector.prevX,
            deflector.prevY,
            deflector.x,
            deflector.y,
            proj.radius + deflector.radius,
          );
          if (bodyToi !== null && bodyToi < deflectSweep.toi - 1e-9) {
            continue;
          }

          if (bestDeflect === null || deflectSweep.toi < bestDeflect.toi - 1e-9) {
            bestDeflect = {
              deflector,
              weaponId: weaponCfg.id,
              attackDir: deflector.attackDir,
              toi: deflectSweep.toi,
              hitTile: deflectSweep.hitTile,
              impactX: deflectSweep.impactX,
              impactY: deflectSweep.impactY,
            };
          }
        }

        if (
          bestDeflect !== null &&
          (bestTarget === null ||
            bestDeflect.toi <= bestToi + 1e-9 ||
            bestTarget.id === bestDeflect.deflector.id)
        ) {
          const { deflector, weaponId, attackDir, hitTile, impactX, impactY } = bestDeflect;
          const weaponCfg = this.config.weapons[weaponId];
          const previousOwnerId = proj.ownerId;
          const previousDir = proj.dir;
          const newDir = attackDir;
          const prevHorizontal = previousDir === 'E' || previousDir === 'W';
          const newHorizontal = newDir === 'E' || newDir === 'W';

          // Align orthogonal 90° Katana flank deflections cleanly onto the struck walkable tile's
          // cardinal centerline so the redirected shuriken flies down the exact grid lane without wall clipping.
          let deflectX = impactX;
          let deflectY = impactY;
          if (prevHorizontal !== newHorizontal) {
            if (newHorizontal) {
              deflectY = normalizeZero(hitTile.y + 0.5);
            } else {
              deflectX = normalizeZero(hitTile.x + 0.5);
            }
          }

          const newStep = directionToStep(newDir);
          const shurikenCfg = this.config.skills.coinShuriken;
          const maxDeflectedSpeed = shurikenCfg.speedTilesPerSec * 2.5;
          const newSpeed = Math.min(
            maxDeflectedSpeed,
            speedTilesPerSec * this.config.balance.weaponCombat.deflectSpeedMultiplier,
          );

          proj.ownerId = deflector.id;
          proj.team = deflector.team;
          proj.dir = newDir;
          proj.x = deflectX;
          proj.y = deflectY;
          proj.prevX = deflectX;
          proj.prevY = deflectY;
          proj.vx = normalizeZero(newStep.dx * newSpeed);
          proj.vy = normalizeZero(newStep.dy * newSpeed);
          proj.traveledTiles = 0;
          proj.deflectedCount += 1;
          deflector.deflects += 1;

          // Full weapon SP refund on successful projectile deflect (once per swing)
          let spRefunded = 0;
          if (weaponCfg.spRefundOnHit && !deflector.attackRefunded) {
            if (deflector.attackSpPaid > 0 && deflector.respawnTicks === 0) {
              const prevSp = deflector.sp;
              deflector.sp = clampResource(deflector.sp + deflector.attackSpPaid, maxSp);
              spRefunded = normalizeZero(deflector.sp - prevSp);
            }
            deflector.attackRefunded = true;
          }

          this.tickEvents.push({
            type: 'projectile_deflect',
            tick: currentTick,
            projectileId: proj.id,
            kind: proj.kind,
            previousOwnerId,
            newOwnerId: deflector.id,
            weaponId,
            previousDir,
            newDir,
            hitTile: { ...hitTile },
            spRefunded,
            deflectedCount: proj.deflectedCount,
            x: deflectX,
            y: deflectY,
          });
          survivingProjectiles.push(proj);
          continue;
        }

        if (bestTarget !== null) {
          const impactX = normalizeZero(proj.prevX + (nextX - proj.prevX) * bestToi);
          const impactY = normalizeZero(proj.prevY + (nextY - proj.prevY) * bestToi);

          // Invulnerable target (e.g., 5T draw-coin invuln, 8T Steel cast, Stage 3 忍走, respawn invuln)
          // cleanly blocks and IMMEDIATELY DESTROYS the incoming projectile (0 damage, never hits after invuln ends!)
          if (isFighterInvulnerable(bestTarget)) {
            this.tickEvents.push({
              type: 'projectile_destroy',
              tick: currentTick,
              projectileId: proj.id,
              kind: proj.kind,
              ownerId: proj.ownerId,
              reason: 'blocked_invuln',
              hitTile: null,
              blockedById: bestTarget.id,
              x: impactX,
              y: impactY,
            });
            continue;
          }

          // Coin Shuriken is an attack ninjutsu: breaks active charging (14T + -15 SP), deals 20 dmg
          // (Steel halves to 10), zero knockback, non-lethal hits do NOT trigger 魂飛魄散 scatter.
          const hitResult = this.applyHit({
            targetId: bestTarget.id,
            damage: proj.damage,
            sourceId: proj.ownerId,
            canBreakCharge: true,
            interruptChargeOnHit: true,
            grantSoulToAttacker: true,
            vanishOnNonLethalHit: false,
          });
          if (hitResult.applied) {
            this.tickEvents.push({
              type: 'projectile_hit',
              tick: currentTick,
              projectileId: proj.id,
              kind: proj.kind,
              ownerId: proj.ownerId,
              targetId: bestTarget.id,
              dir: proj.dir,
              damageDealt: hitResult.damageDealt,
              steelMitigated: hitResult.steelMitigated,
              soulGained: hitResult.soulGainedByAttacker,
              chargeBroken: hitResult.chargeBroken,
              chargeInterrupted: hitResult.chargeInterrupted,
              extraSpPenalty: hitResult.extraSpPenalty,
              remainingHp: hitResult.remainingHp,
              killed: hitResult.killed,
              x: impactX,
              y: impactY,
            });
            continue;
          }
        }

        if (wallImpact !== null) {
          this.tickEvents.push({
            type: 'projectile_destroy',
            tick: currentTick,
            projectileId: proj.id,
            kind: proj.kind,
            ownerId: proj.ownerId,
            reason: 'wall',
            hitTile: { ...wallImpact.hitTile },
            blockedById: null,
            x: wallImpact.impactX,
            y: wallImpact.impactY,
          });
          continue;
        }

        proj.x = nextX;
        proj.y = nextY;
        proj.traveledTiles = normalizeZero(proj.traveledTiles + moveDist);

        if (hasFiniteRange && proj.traveledTiles >= proj.maxRangeTiles - 1e-9) {
          this.tickEvents.push({
            type: 'projectile_destroy',
            tick: currentTick,
            projectileId: proj.id,
            kind: proj.kind,
            ownerId: proj.ownerId,
            reason: 'range',
            hitTile: null,
            blockedById: null,
            x: proj.x,
            y: proj.y,
          });
          continue;
        }

        if (
          proj.x < 0 ||
          proj.x > this.config.map.width ||
          proj.y < 0 ||
          proj.y > this.config.map.height
        ) {
          this.tickEvents.push({
            type: 'projectile_destroy',
            tick: currentTick,
            projectileId: proj.id,
            kind: proj.kind,
            ownerId: proj.ownerId,
            reason: 'wall',
            hitTile: null,
            blockedById: null,
            x: proj.x,
            y: proj.y,
          });
          continue;
        }

        survivingProjectiles.push(proj);
      }
      this.projectiles = survivingProjectiles;
    }

    // Phase B4: Continuous swept-circle coin pickup collection (fixed center/wing bags & kill-drop bags).
    // Kill-drop bags created on this exact tick (`tickSpawnedDropIds`) land visibly on the ground and
    // become collectable starting next tick so dash-kills don't instantaneously vacuum drops on frame 0.
    const collectedMapPickupIds = new Set<string>();
    if (this.coinPickups.length > 0) {
      const pickupCandidates: Array<{ fighterId: string; pickupId: string; toi: number }> = [];
      for (const pickup of this.coinPickups) {
        if (!pickup.active || this.tickSpawnedDropIds.has(pickup.id)) continue;
        for (const id of sortedIds) {
          const fighter = this.fighters.get(id);
          if (!fighter) continue;
          const activeMoveKind = motionById.get(id)?.kind ?? fighter.moveKind;
          if (!canFighterCollectCoinPickup(fighter, pickup, activeMoveKind)) continue;
          const toi = computeSweptCircleImpactTime(
            fighter.prevX,
            fighter.prevY,
            fighter.x,
            fighter.y,
            pickup.x,
            pickup.y,
            pickup.x,
            pickup.y,
            fighter.radius + pickup.radius,
          );
          if (toi !== null) {
            pickupCandidates.push({ fighterId: fighter.id, pickupId: pickup.id, toi });
          }
        }
      }

      if (pickupCandidates.length > 0) {
        pickupCandidates.sort((a, b) => {
          if (Math.abs(a.toi - b.toi) > 1e-9) return a.toi - b.toi;
          const cmpPickup = a.pickupId.localeCompare(b.pickupId);
          return cmpPickup !== 0 ? cmpPickup : a.fighterId.localeCompare(b.fighterId);
        });

        const pickupById = new Map<string, CoinPickupState>();
        for (const p of this.coinPickups) {
          pickupById.set(p.id, p);
        }

        const claimedPickupIds = new Set<string>();
        const removedDropIds = new Set<string>();

        for (const cand of pickupCandidates) {
          if (claimedPickupIds.has(cand.pickupId)) continue;
          const pickup = pickupById.get(cand.pickupId);
          const fighter = this.fighters.get(cand.fighterId);
          if (!pickup || !fighter) continue;
          const activeMoveKind = motionById.get(cand.fighterId)?.kind ?? fighter.moveKind;
          if (!canFighterCollectCoinPickup(fighter, pickup, activeMoveKind)) continue;

          claimedPickupIds.add(pickup.id);
          fighter.coins = Math.max(0, Math.trunc(fighter.coins + pickup.coins));
          fighter.coinsCollected += pickup.coins;
          pickup.active = false;

          let nextRespawnTicks = 0;
          if (pickup.kind === 'kill_drop') {
            removedDropIds.add(pickup.id);
          } else {
            pickup.respawnTicks = pickup.respawnTotalTicks;
            nextRespawnTicks = pickup.respawnTicks;
            collectedMapPickupIds.add(pickup.id);
          }

          this.tickEvents.push({
            type: 'coin_pickup_collected',
            tick: currentTick,
            pickupId: pickup.id,
            kind: pickup.kind,
            fighterId: fighter.id,
            team: fighter.team,
            coinsGained: pickup.coins,
            newCoins: fighter.coins,
            tile: { ...pickup.tile },
            x: pickup.x,
            y: pickup.y,
            respawnTicks: nextRespawnTicks,
          });
        }

        if (removedDropIds.size > 0) {
          this.coinPickups = this.coinPickups.filter((p) => !removedDropIds.has(p.id));
        }
      }
    }

    // Phase C: Tick down active status timers, coin respawn/despawn timers, transition finished step-cancel transits to Stage 4 landing_gap, & refresh warning flags
    for (const id of sortedIds) {
      const fighter = this.fighters.get(id);
      if (!fighter) continue;

      if (stepCancelTransitFinishedThisTick.has(fighter.id) && fighter.respawnTicks === 0) {
        fighter.stepCancelPhase = 'landing_gap';
        fighter.stepCancelTimerTicks = this.config.balance.stepCancel.landingVulnerableTicks;
      }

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
        if (fighter.steelBuffTicks > 0) {
          fighter.steelBuffTicks -= 1;
          if (fighter.steelBuffTicks === 0) {
            fighter.steelBuffTotalTicks = 0;
          }
        }
        for (const slot of fighter.skillSlots) {
          if (slot.cooldownTicks > 0) {
            slot.cooldownTicks -= 1;
            if (slot.cooldownTicks === 0) {
              slot.cooldownTotalTicks = 0;
              if (slot.skillId === 'coinShuriken') {
                fighter.shurikenJamStrikes = 0;
              }
            }
          }
        }
        if (
          fighter.itemCastPhase === 'none' &&
          fighter.stepCancelPostActionKind !== 'item' &&
          fighter.itemSharedCooldownTicks > 0
        ) {
          fighter.itemSharedCooldownTicks -= 1;
          if (fighter.itemSharedCooldownTicks === 0) {
            fighter.itemSharedCooldownTotalTicks = 0;
          }
        }
        if (fighter.stepCancelPostInvulnTicks > 0) {
          fighter.stepCancelPostInvulnTicks -= 1;
          if (fighter.stepCancelPostInvulnTicks === 0) {
            this.finishStepCancelPostInvuln(fighter, currentTick);
          }
        }
      }
      fighter.lowSpWarning = isLowSpWarning(fighter.sp, maxSp, lowSpWarningRatio);
    }

    // Phase C2: Fixed map coin pickup respawn countdown & kill-drop despawn expiry
    if (this.coinPickups.length > 0) {
      const expiredDropIds = new Set<string>();
      for (const pickup of this.coinPickups) {
        if (pickup.kind === 'kill_drop') {
          if (!this.tickSpawnedDropIds.has(pickup.id) && pickup.despawnTicks > 0) {
            pickup.despawnTicks -= 1;
            if (pickup.despawnTicks === 0) {
              expiredDropIds.add(pickup.id);
              this.tickEvents.push({
                type: 'coin_drop_despawn',
                tick: currentTick,
                pickupId: pickup.id,
                coins: pickup.coins,
                tile: { ...pickup.tile },
                x: pickup.x,
                y: pickup.y,
              });
            }
          }
        } else if (
          !pickup.active &&
          !collectedMapPickupIds.has(pickup.id) &&
          pickup.respawnTicks > 0
        ) {
          pickup.respawnTicks -= 1;
          if (pickup.respawnTicks === 0) {
            pickup.active = true;
            pickup.spawnTick = currentTick;
            this.tickEvents.push({
              type: 'coin_pickup_respawn',
              tick: currentTick,
              pickupId: pickup.id,
              kind: pickup.kind,
              coins: pickup.coins,
              tile: { ...pickup.tile },
              x: pickup.x,
              y: pickup.y,
            });
          }
        }
      }
      if (expiredDropIds.size > 0) {
        this.coinPickups = this.coinPickups.filter((p) => !expiredDropIds.has(p.id));
      }
    }

    // Phase D: Evaluate 3v3 Team Deathmatch rules (15 kills / 240s regulation / 60s sudden-death overtime)
    const matchEval = evaluateMatchTick(this.matchState, this.teamKills, currentTick);
    if (matchEval.overtimeStarted !== null) {
      this.tickEvents.push(matchEval.overtimeStarted);
    }
    if (matchEval.matchEnded !== null) {
      this.tickEvents.push(matchEval.matchEnded);
    }

    this.tick += 1;
    return this.getSnapshot();
  }

  getSnapshot(): WorldSnapshot {
    return {
      tick: this.tick,
      tickRate: this.tickRate,
      mapId: this.config.map.id,
      initialRngSeed: this.initialRngSeed,
      rngState: this.rngState,
      coinCostEnabled: this.coinCostEnabled,
      nextProjectileSeq: this.nextProjectileSeq,
      nextCoinDropSeq: this.nextCoinDropSeq,
      teamKills: { red: this.teamKills.red, blue: this.teamKills.blue },
      match: { ...this.matchState },
      fighters: this.getFighters(),
      projectiles: this.getProjectiles(),
      coinPickups: this.getCoinPickups(),
      events: this.tickEvents.map(cloneEvent),
    };
  }

  getStateHash(): string {
    return computeWorldStateHash(this.getSnapshot());
  }
}
