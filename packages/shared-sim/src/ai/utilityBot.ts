import type {
  BotDifficulty,
  BotDifficultyConfig,
  Direction4,
  GameConfigBundle,
  ItemId,
  TileCoord,
} from '../types/config.js';
import {
  IDLE_FIGHTER_INPUT,
  type FighterInput,
  type FighterState,
  type ProjectileState,
  type WorldSnapshot,
} from '../types/sim.js';
import { canFighterCollectCoinPickup } from '../sim/coinEconomy.js';
import { canAffordSkillCoins, computeSkillCoinCost } from '../sim/coinShuriken.js';
import { oppositeDirection } from '../sim/dashCollision.js';
import { directionToStep, traceCardinalGridPath } from '../sim/gridCollision.js';
import { nextPrngUint32, normalizePrngSeed } from '../sim/prng.js';
import { computeMoveSpBudget } from '../sim/resources.js';
import { canAffordSkillCast, isFighterInvulnerable } from '../sim/steelSkill.js';
import { canAffordWeaponAttack, resolveWeaponHitTiles } from '../sim/weaponAttack.js';
import {
  CARDINAL_DIRECTIONS,
  cardinalDirectionBetween,
  countTileWallAdjacency,
  findBestEvasionTile,
  findCardinalLineupTile,
  findCardinalPathBFS,
  findRetreatTile,
  hasClearCardinalLine,
  manhattanDistance,
  resolveClampedCardinalDashTile,
  tileFromWorldPos,
} from './pathfinding.js';
import {
  formatBotInputSummary,
  type BotAiStateId,
  type BotBrainState,
  type BotStepCancelPlan,
  type BotTelemetry,
  type BotUtilityCandidate,
  type BotWorldObservation,
} from './types.js';

interface ScoredAction {
  state: BotAiStateId;
  score: number;
  reason: string;
  targetFighterId: string | null;
  targetTile: TileCoord | null;
  plannedPath: TileCoord[];
  input: FighterInput;
  armStepCancel?: BotStepCancelPlan | null;
  armShurikenHoldTicks?: number | null;
}

/**
 * Deterministically derives a unique non-zero uint32 PRNG seed for a bot from baseSeed + fighterId.
 */
export function deriveBotPrngSeed(baseSeed: number, fighterId: string): number {
  let hash = (normalizePrngSeed(baseSeed) ^ 0x811c9dc5) >>> 0;
  for (let i = 0; i < fighterId.length; i += 1) {
    hash ^= fighterId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return normalizePrngSeed(hash);
}

function nextBotUnitFloat(brain: BotBrainState): number {
  const { nextState, value } = nextPrngUint32(brain.rngState);
  brain.rngState = nextState;
  return value / 0x100000000;
}

function pickBotArrayElement<T>(brain: BotBrainState, items: readonly T[]): T {
  const { nextState, value } = nextPrngUint32(brain.rngState);
  brain.rngState = nextState;
  const idx = Math.min(items.length - 1, Math.floor((value / 0x100000000) * items.length));
  return items[idx]!;
}

function makeBaseInput(overrides: Partial<FighterInput> = {}): FighterInput {
  return {
    moveCommand: null,
    holdInDeadzone: false,
    facingOverride: null,
    attackCommand: false,
    weaponSwitch: null,
    skillSlotCommand: null,
    itemSlotCommand: null,
    shurikenThrowDir: null,
    ...overrides,
  };
}

function findSkillSlotIndex(fighter: FighterState, skillId: 'steel' | 'coinShuriken'): number {
  const found = fighter.skillSlots.find((s) => s.skillId === skillId);
  return found ? found.slotIndex : -1;
}

function findItemSlotIndex(fighter: FighterState, itemId: ItemId): number {
  const found = fighter.itemSlots.find((s) => s.itemId === itemId && s.count > 0);
  return found ? found.slotIndex : -1;
}

function isEnemyActive(f: FighterState, selfTeam: FighterState['team']): boolean {
  return f.team !== selfTeam && f.respawnTicks === 0;
}

function getSortedActiveEnemies(
  self: FighterState,
  fighters: readonly FighterState[],
): FighterState[] {
  return fighters
    .filter((f) => isEnemyActive(f, self.team))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function computePrimaryTargetEnemy(
  selfTile: TileCoord,
  enemies: readonly FighterState[],
  config: GameConfigBundle,
): FighterState | null {
  let best: FighterState | null = null;
  let bestScore = -Infinity;

  for (const enemy of enemies) {
    const eTile = tileFromWorldPos(enemy.x, enemy.y);
    const dist = manhattanDistance(selfTile, eTile);
    const line = hasClearCardinalLine(config.map, selfTile, eTile);
    let score = 100 - dist * 5;
    if (line.aligned && line.clear) score += 16;
    if (enemy.hp <= 25) score += 18;
    if (enemy.chargePhase === 'charging' || enemy.staggerTicks > 0) score += 15;
    if (isFighterInvulnerable(enemy)) score -= 22;

    if (score > bestScore) {
      bestScore = score;
      best = enemy;
    }
  }
  return best;
}

function findDashPassThroughTile(
  config: GameConfigBundle,
  selfTile: TileCoord,
  dir: Direction4,
  distToEnemy: number,
  maxAffordableSteps: number,
): TileCoord | null {
  if (maxAffordableSteps < distToEnemy || distToEnemy <= 0) return null;
  // Prefer overshooting by 1 tile past the target when unobstructed & affordable so contact is guaranteed
  const desired = Math.min(maxAffordableSteps, distToEnemy + 1);
  const ray = traceCardinalGridPath(config.map, selfTile, dir, desired);
  if (ray.pathTiles.length < distToEnemy) return null;
  return ray.targetTile ? { ...ray.targetTile } : null;
}

function evaluateIncomingProjectileThreat(
  self: FighterState,
  selfTile: TileCoord,
  projectiles: readonly ProjectileState[],
  config: GameConfigBundle,
): { proj: ProjectileState; distTiles: number; etaTicks: number; faceToDeflect: Direction4 } | null {
  const speedPerTick = config.skills.coinShuriken.speedTilesPerSec / config.balance.tickRate;
  let urgent: { proj: ProjectileState; distTiles: number; etaTicks: number; faceToDeflect: Direction4 } | null = null;

  const sortedProjectiles = [...projectiles].sort((a, b) => a.id.localeCompare(b.id));
  for (const proj of sortedProjectiles) {
    if (proj.team === self.team) continue;
    const pTile = tileFromWorldPos(proj.x, proj.y);
    const line = hasClearCardinalLine(config.map, pTile, selfTile);
    if (!line.aligned || !line.clear || line.dir !== proj.dir) continue;

    const dx = self.x - proj.x;
    const dy = self.y - proj.y;
    const { dx: ux, dy: uy } = directionToStep(proj.dir);
    const signedDist = dx * ux + dy * uy;
    if (signedDist <= -0.15) continue;

    const etaTicks = Math.max(0, signedDist / Math.max(0.1, speedPerTick));
    if (etaTicks > 14) continue;

    if (urgent === null || etaTicks < urgent.etaTicks) {
      urgent = {
        proj,
        distTiles: Math.max(0, signedDist),
        etaTicks,
        faceToDeflect: oppositeDirection(proj.dir),
      };
    }
  }
  return urgent;
}

function evaluateIncomingDashThreat(
  self: FighterState,
  selfTile: TileCoord,
  enemies: readonly FighterState[],
  config: GameConfigBundle,
): {
  enemy: FighterState;
  distTiles: number;
  isStepCancelImmune: boolean;
  faceToIntercept: Direction4;
  threatAxisDir: Direction4;
} | null {
  let urgent: {
    enemy: FighterState;
    distTiles: number;
    isStepCancelImmune: boolean;
    faceToIntercept: Direction4;
    threatAxisDir: Direction4;
  } | null = null;

  for (const enemy of enemies) {
    if (!enemy.isMoving || enemy.moveDir === null) continue;
    if (enemy.moveKind !== 'dash' && enemy.moveKind !== 'step_cancel') continue;
    if (enemy.moveTargetX === null || enemy.moveTargetY === null) continue;

    const eTile = tileFromWorldPos(enemy.x, enemy.y);
    const line = hasClearCardinalLine(config.map, eTile, selfTile);
    if (!line.aligned || !line.clear || line.dir !== enemy.moveDir) continue;

    const { dx: ux, dy: uy } = directionToStep(enemy.moveDir);
    const distToSelf = (self.x - enemy.x) * ux + (self.y - enemy.y) * uy;
    const distToTarget = (enemy.moveTargetX - enemy.x) * ux + (enemy.moveTargetY - enemy.y) * uy;
    // Detect both direct body collisions and dashes terminating inside our 1-tile front melee blade zone
    if (distToSelf < -0.2 || distToTarget + self.radius + enemy.radius + 1.0 < distToSelf) continue;

    if (urgent === null || distToSelf < urgent.distTiles) {
      urgent = {
        enemy,
        distTiles: Math.max(0, distToSelf),
        isStepCancelImmune: enemy.moveKind === 'step_cancel',
        faceToIntercept: oppositeDirection(enemy.moveDir),
        threatAxisDir: enemy.moveDir,
      };
    }
  }

  return urgent;
}

function resolveReflexRoll(
  brain: BotBrainState,
  slot: 'projectile' | 'dash',
  threatKey: string,
  currentTick: number,
  accuracy: number,
): { spottedTick: number; willReact: boolean } {
  const prev = slot === 'projectile' ? brain.lastProjectileRoll : brain.lastDashRoll;
  if (prev && prev.threatKey === threatKey) {
    return { spottedTick: prev.spottedTick, willReact: prev.willReact };
  }
  const roll = nextBotUnitFloat(brain);
  const record = {
    threatKey,
    spottedTick: currentTick,
    willReact: roll < accuracy,
  };
  if (slot === 'projectile') {
    brain.lastProjectileRoll = record;
  } else {
    brain.lastDashRoll = record;
  }
  return { spottedTick: record.spottedTick, willReact: record.willReact };
}

function findWeaponSlashDirection(
  self: FighterState,
  selfTile: TileCoord,
  enemies: readonly FighterState[],
  config: GameConfigBundle,
): { dir: Direction4; target: FighterState; isBackstab: boolean; breakingCharge: boolean; score: number } | null {
  const weapon = config.weapons[self.weaponId];
  let best: { dir: Direction4; target: FighterState; isBackstab: boolean; breakingCharge: boolean; score: number } | null = null;

  for (const dir of CARDINAL_DIRECTIONS) {
    const { activeTiles } = resolveWeaponHitTiles(selfTile, dir, weapon, config.map);
    if (activeTiles.length === 0) continue;

    for (const enemy of enemies) {
      if (isFighterInvulnerable(enemy)) continue;
      if (enemy.stepCancelPhase === 'transit') continue;
      const eTile = tileFromWorldPos(enemy.x, enemy.y);
      const hits = activeTiles.some((t) => t.x === eTile.x && t.y === eTile.y);
      if (!hits) continue;

      const isBackstab = dir === enemy.facing;
      const breakingCharge = enemy.chargePhase === 'charging' || enemy.chargePhase === 'startup';
      const lethal = enemy.hp <= (isBackstab ? Math.round(weapon.damage * config.balance.weaponCombat.backstabMultiplier) : weapon.damage);
      const score =
        90 +
        (isBackstab ? 10 : 0) +
        (breakingCharge ? 6 : 0) +
        (lethal ? 12 : 0) +
        (enemy.staggerTicks > 0 ? 5 : 0);
      if (best === null || score > best.score) {
        best = { dir, target: enemy, isBackstab, breakingCharge, score };
      }
    }
  }

  return best;
}

function pickBestStepCancelSlideTile(
  self: FighterState,
  selfTile: TileCoord,
  planKind: BotStepCancelPlan['kind'],
  primaryEnemy: FighterState | null,
  enemies: readonly FighterState[],
  config: GameConfigBundle,
  profile: BotDifficultyConfig,
): { tile: TileCoord; path: TileCoord[] } | null {
  const spBudget = computeMoveSpBudget(self.sp, self.infiniteSpTicks, config.balance.fighter);
  if (!spBudget.canMove || spBudget.maxTiles <= 0) return null;

  const maxSteps = Math.min(spBudget.maxTiles, Math.max(2, profile.preferredDashMaxTiles));
  const enemyTiles = enemies.map((e) => tileFromWorldPos(e.x, e.y));

  // Defensive item step-cancel slides to safety/cover
  if (planKind === 'steel_item' || planKind === 'item_steel') {
    const retreat = findRetreatTile(config.map, selfTile, enemyTiles, spBudget.maxTiles, maxSteps);
    if (retreat) {
      const ray = traceCardinalGridPath(config.map, selfTile, retreat.dir, retreat.steps);
      return { tile: retreat.tile, path: ray.pathTiles };
    }
  }

  if (primaryEnemy) {
    const enemyTile = tileFromWorldPos(primaryEnemy.x, primaryEnemy.y);
    // Steel + Coin Shuriken step-cancel: slide to a clean firing line tile (then throw -> 100% snapback to origin)
    if (planKind === 'steel_shuriken') {
      const lineup = findCardinalLineupTile(config.map, selfTile, enemyTile, maxSteps, true);
      if (lineup) {
        const ray = traceCardinalGridPath(config.map, selfTile, lineup.dir, lineup.steps);
        return { tile: lineup.tile, path: ray.pathTiles };
      }
    }

    // Aggressive Steel+Steel or Weapon+Steel: slide directly to a tile that lines up for Stage 5 L-dash or closes distance
    const lineup = findCardinalLineupTile(config.map, selfTile, enemyTile, maxSteps, false);
    if (lineup) {
      const ray = traceCardinalGridPath(config.map, selfTile, lineup.dir, lineup.steps);
      return { tile: lineup.tile, path: ray.pathTiles };
    }

    const bfs = findCardinalPathBFS(config.map, selfTile, enemyTile);
    if (bfs.reachable && bfs.firstSegmentDir !== null && bfs.firstSegmentSteps > 0) {
      const clamped = resolveClampedCardinalDashTile(
        config.map,
        selfTile,
        bfs.firstSegmentDir,
        bfs.firstSegmentSteps,
        maxSteps,
      );
      if (clamped) {
        return { tile: clamped, path: bfs.pathTiles.slice(0, maxSteps) };
      }
    }
  }

  // Fallback: any clear 2-tile slide
  for (const dir of CARDINAL_DIRECTIONS) {
    const clamped = resolveClampedCardinalDashTile(config.map, selfTile, dir, 2, maxSteps);
    if (clamped) {
      const ray = traceCardinalGridPath(config.map, selfTile, dir, 2);
      return { tile: clamped, path: ray.pathTiles };
    }
  }
  return null;
}

function finalizeDecision(
  brain: BotBrainState,
  config: GameConfigBundle,
  params: {
    state: BotAiStateId;
    reason: string;
    targetFighterId: string | null;
    targetTile: TileCoord | null;
    plannedPath: TileCoord[];
    topUtilities: BotUtilityCandidate[];
    reactionThreat: string | null;
    input: FighterInput;
  },
): FighterInput {
  const profile = config.botAi.difficulties[brain.difficulty];
  brain.currentState = params.state;
  brain.lastTelemetry = {
    fighterId: brain.fighterId,
    difficulty: brain.difficulty,
    difficultyLabel: profile.label,
    state: params.state,
    reason: params.reason,
    targetFighterId: params.targetFighterId,
    targetTile: params.targetTile ? { ...params.targetTile } : null,
    plannedPath: params.plannedPath.map((t) => ({ x: t.x, y: t.y })),
    topUtilities: params.topUtilities.slice(0, 3).map((u) => ({
      state: u.state,
      score: Math.round(u.score * 10) / 10,
      reason: u.reason,
    })),
    stepCancelPlan: brain.activeStepCancelPlan?.kind ?? 'none',
    decisionCooldownTicks: brain.decisionCooldownTicks,
    reactionThreat: params.reactionThreat,
    lastInputSummary: formatBotInputSummary(params.input),
  };
  return params.input;
}

/**
 * Creates a fresh deterministic BotBrainState for a fighter.
 */
export function createBotBrain(
  fighterId: string,
  difficulty: BotDifficulty,
  baseSeed: number,
  config: GameConfigBundle,
): BotBrainState {
  const profile = config.botAi.difficulties[difficulty];
  return {
    fighterId,
    difficulty,
    rngState: deriveBotPrngSeed(baseSeed, fighterId),
    currentState: 'IDLE',
    decisionCooldownTicks: 0,
    shurikenReleaseTick: 0,
    lastProjectileRoll: null,
    lastDashRoll: null,
    activeStepCancelPlan: null,
    preferredAimDir: null,
    recentTiles: [],
    oscillationCount: 0,
    lastTelemetry: {
      fighterId,
      difficulty,
      difficultyLabel: profile.label,
      state: 'IDLE',
      reason: '初始化',
      targetFighterId: null,
      targetTile: null,
      plannedPath: [],
      topUtilities: [],
      stepCancelPlan: 'none',
      decisionCooldownTicks: 0,
      reactionThreat: null,
      lastInputSummary: 'IDLE',
    },
  };
}

/**
 * Evaluates one 30Hz deterministic tick of the Utility FSM Bot AI for `brain.fighterId`.
 * Strictly consumes public read-only world observation and emits a standard `FighterInput` (zero cheats).
 */
export function decideBotInput(
  brain: BotBrainState,
  obs: BotWorldObservation,
  config: GameConfigBundle,
): FighterInput {
  const self = obs.fighters.find((f) => f.id === brain.fighterId);
  if (!self) {
    return finalizeDecision(brain, config, {
      state: 'IDLE',
      reason: '角色不存在',
      targetFighterId: null,
      targetTile: null,
      plannedPath: [],
      topUtilities: [],
      reactionThreat: null,
      input: IDLE_FIGHTER_INPUT,
    });
  }

  const profile = config.botAi.difficulties[brain.difficulty];
  const selfTile = tileFromWorldPos(self.x, self.y);
  const enemies = getSortedActiveEnemies(self, obs.fighters);
  const enemyTiles = enemies.map((e) => tileFromWorldPos(e.x, e.y));
  const primaryEnemy = computePrimaryTargetEnemy(selfTile, enemies, config);

  if (brain.decisionCooldownTicks > 0) {
    brain.decisionCooldownTicks -= 1;
  }

  // Track recent stationary tile transitions to detect A<->B corner/pocket oscillation deterministically
  if (self.respawnTicks === 0 && !self.isMoving) {
    const recent = brain.recentTiles;
    const last = recent[recent.length - 1];
    if (!last || last.x !== selfTile.x || last.y !== selfTile.y) {
      const prev = recent.length >= 2 ? recent[recent.length - 2] : undefined;
      const isDirectReversal = prev !== undefined && prev.x === selfTile.x && prev.y === selfTile.y;
      if (isDirectReversal) {
        brain.oscillationCount += 1;
      } else {
        // Also detect small-pocket cycling (last 4 distinct transitions trapped inside a <= 2 Manhattan box)
        let maxSpan = 0;
        if (recent.length >= 3) {
          for (const t of recent.slice(-3)) {
            maxSpan = Math.max(maxSpan, manhattanDistance(selfTile, t));
          }
        }
        if (recent.length >= 3 && maxSpan <= 2) {
          brain.oscillationCount += 1;
        } else if (recent.length >= 2 && manhattanDistance(selfTile, recent[0]!) >= 4) {
          brain.oscillationCount = 0;
        } else {
          brain.oscillationCount = Math.max(0, brain.oscillationCount - 1);
        }
      }
      recent.push({ x: selfTile.x, y: selfTile.y });
      if (recent.length > 6) {
        recent.shift();
      }
    }
  }

  // Clear expired or interrupted step-cancel plans cleanly
  if (
    brain.activeStepCancelPlan !== null &&
    (obs.tick - brain.activeStepCancelPlan.armedTick > 36 ||
      self.respawnTicks > 0 ||
      self.staggerTicks > 0)
  ) {
    brain.activeStepCancelPlan = null;
  }

  // -------------------------------------------------------------------------
  // Layer 0: Uncontrollable states (respawning / staggered / locked dash)
  // -------------------------------------------------------------------------
  if (self.respawnTicks > 0) {
    brain.activeStepCancelPlan = null;
    brain.recentTiles = [];
    brain.oscillationCount = 0;
    return finalizeDecision(brain, config, {
      state: 'IDLE',
      reason: self.respawnReason === 'kill' ? `陣亡復活中(${self.respawnTicks}T)` : `魂飛魄散(${self.respawnTicks}T)`,
      targetFighterId: primaryEnemy?.id ?? null,
      targetTile: null,
      plannedPath: [],
      topUtilities: [],
      reactionThreat: null,
      input: IDLE_FIGHTER_INPUT,
    });
  }

  if (self.staggerTicks > 0) {
    brain.activeStepCancelPlan = null;
    return finalizeDecision(brain, config, {
      state: 'IDLE',
      reason: `硬直鎖定(${self.staggerTicks}T)`,
      targetFighterId: primaryEnemy?.id ?? null,
      targetTile: null,
      plannedPath: [],
      topUtilities: [],
      reactionThreat: null,
      input: IDLE_FIGHTER_INPUT,
    });
  }

  // -------------------------------------------------------------------------
  // Layer 1: Multi-tick active continuations (Held Shuriken / 忍走 Timeline / Stage 5 L-Dash)
  // -------------------------------------------------------------------------

  // 1a. Holding Coin Shuriken (single-action 錢鏢走 is prohibited; aim & release cleanly without misfire!)
  if (self.skillCastId === 'coinShuriken') {
    let aimDir: Direction4 = brain.preferredAimDir ?? self.facing;
    let alignedEnemy: FighterState | null = null;

    for (const enemy of enemies) {
      if (isFighterInvulnerable(enemy)) continue;
      const eTile = tileFromWorldPos(enemy.x, enemy.y);
      const line = hasClearCardinalLine(config.map, selfTile, eTile);
      if (line.aligned && line.clear && line.dir !== null) {
        alignedEnemy = enemy;
        aimDir = line.dir;
        break;
      }
    }
    if (alignedEnemy === null && primaryEnemy !== null) {
      const fallbackDir = cardinalDirectionBetween(selfTile, tileFromWorldPos(primaryEnemy.x, primaryEnemy.y));
      if (fallbackDir !== null) aimDir = fallbackDir;
    }
    brain.preferredAimDir = aimDir;

    // During 5T draw startup: NEVER re-press W (avoids anti-macro 失手自爆); just track facing.
    if (self.skillCastPhase === 'startup') {
      return finalizeDecision(brain, config, {
        state: 'ENGAGE_SHURIKEN',
        reason: `拿鏢無敵(${self.skillCastTick}/${self.skillCastTotalTicks}T)`,
        targetFighterId: alignedEnemy?.id ?? primaryEnemy?.id ?? null,
        targetTile: alignedEnemy ? tileFromWorldPos(alignedEnemy.x, alignedEnemy.y) : null,
        plannedPath: [],
        topUtilities: [{ state: 'ENGAGE_SHURIKEN', score: 92, reason: '拿鏢瞄準' }],
        reactionThreat: null,
        input: makeBaseInput({ facingOverride: aimDir }),
      });
    }

    // During holding: release when mixup timer expires, or immediately if an enemy is aligned and moving/close,
    // or if this was a dual-action shuriken step-cancel (throw triggers 100% deterministic snapback to origin).
    const holdLimitReached = obs.tick >= brain.shurikenReleaseTick;
    const mustThrowNow =
      holdLimitReached ||
      (alignedEnemy !== null && (alignedEnemy.isMoving || manhattanDistance(selfTile, tileFromWorldPos(alignedEnemy.x, alignedEnemy.y)) <= 3)) ||
      (self.stepCancelReturnToOrigin && self.skillCastTick >= 3);

    if (mustThrowNow) {
      brain.activeStepCancelPlan = null;
      brain.decisionCooldownTicks = profile.decisionIntervalTicks + profile.combatCooldownTicks;
      return finalizeDecision(brain, config, {
        state: self.stepCancelReturnToOrigin ? 'STEP_CANCEL' : 'ENGAGE_SHURIKEN',
        reason: self.stepCancelReturnToOrigin ? `錢鏢忍走擲出(${aimDir})回原位` : `擲出錢鏢(${aimDir})`,
        targetFighterId: alignedEnemy?.id ?? primaryEnemy?.id ?? null,
        targetTile: alignedEnemy ? tileFromWorldPos(alignedEnemy.x, alignedEnemy.y) : null,
        plannedPath: [],
        topUtilities: [{ state: 'ENGAGE_SHURIKEN', score: 95, reason: '釋放持鏢' }],
        reactionThreat: null,
        input: makeBaseInput({ facingOverride: aimDir, shurikenThrowDir: aimDir }),
      });
    }

    return finalizeDecision(brain, config, {
      state: 'ENGAGE_SHURIKEN',
      reason: `持鏢時間差(${self.skillCastTick}T)`,
      targetFighterId: alignedEnemy?.id ?? primaryEnemy?.id ?? null,
      targetTile: alignedEnemy ? tileFromWorldPos(alignedEnemy.x, alignedEnemy.y) : null,
      plannedPath: [],
      topUtilities: [{ state: 'ENGAGE_SHURIKEN', score: 86, reason: '持鏢等待' }],
      reactionThreat: null,
      input: makeBaseInput({ facingOverride: aimDir }),
    });
  }

  // 1b. Stage 5 Post-StepCancel Free-Move Invulnerable L-Dash (Steel 8T or Item 6T, max 2 moves)
  if (self.stepCancelPostInvulnTicks > 0 && self.stepCancelPostMovesLeft > 0 && !self.isMoving) {
    const spBudget = computeMoveSpBudget(self.sp, self.infiniteSpTicks, config.balance.fighter);
    if (spBudget.canMove && spBudget.maxTiles > 0) {
      // First priority: invincible L-dash straight through an aligned enemy!
      for (const enemy of enemies) {
        if (isFighterInvulnerable(enemy)) continue;
        const eTile = tileFromWorldPos(enemy.x, enemy.y);
        const line = hasClearCardinalLine(config.map, selfTile, eTile);
        if (line.aligned && line.clear && line.dir !== null && line.distance >= 1 && line.distance <= spBudget.maxTiles) {
          const strikeTile = findDashPassThroughTile(config, selfTile, line.dir, line.distance, spBudget.maxTiles);
          if (strikeTile) {
            brain.activeStepCancelPlan = null;
            brain.decisionCooldownTicks = profile.decisionIntervalTicks + profile.combatCooldownTicks;
            return finalizeDecision(brain, config, {
              state: 'STEP_CANCEL',
              reason: `Stage5 無敵折角衝撞(${self.stepCancelPostMovesLeft}折)`,
              targetFighterId: enemy.id,
              targetTile: strikeTile,
              plannedPath: traceCardinalGridPath(config.map, selfTile, line.dir, manhattanDistance(selfTile, strikeTile)).pathTiles,
              topUtilities: [{ state: 'STEP_CANCEL', score: 99, reason: 'Stage5無敵L衝' }],
              reactionThreat: null,
              input: makeBaseInput({ moveCommand: strikeTile, facingOverride: line.dir }),
            });
          }
        }
      }

      // Second priority (when 2 moves left and enough time): 1st L-dash lines up with primary enemy for 2nd L-dash!
      if (self.stepCancelPostMovesLeft >= 2 && self.stepCancelPostInvulnTicks >= 5 && primaryEnemy) {
        const eTile = tileFromWorldPos(primaryEnemy.x, primaryEnemy.y);
        const lineup = findCardinalLineupTile(
          config.map,
          selfTile,
          eTile,
          Math.min(spBudget.maxTiles, profile.preferredDashMaxTiles),
          false,
        );
        if (lineup) {
          return finalizeDecision(brain, config, {
            state: 'STEP_CANCEL',
            reason: `Stage5 折角卡線(${self.stepCancelPostMovesLeft}折)`,
            targetFighterId: primaryEnemy.id,
            targetTile: lineup.tile,
            plannedPath: traceCardinalGridPath(config.map, selfTile, lineup.dir, lineup.steps).pathTiles,
            topUtilities: [{ state: 'STEP_CANCEL', score: 94, reason: 'Stage5折角卡位' }],
            reactionThreat: null,
            input: makeBaseInput({ moveCommand: lineup.tile, facingOverride: lineup.dir }),
          });
        }
      }
    }
  }

  // 1c. Stage 2 Link Gap: commit the 忍走 slide move once Action 1 ends and we enter link_gap
  if (self.stepCancelPhase === 'link_gap') {
    if (self.stepCancelTarget === null) {
      const planKind = brain.activeStepCancelPlan?.kind ?? 'steel_steel';
      const slideChoice = pickBestStepCancelSlideTile(
        self,
        selfTile,
        planKind,
        primaryEnemy,
        enemies,
        config,
        profile,
      );
      if (slideChoice) {
        const slideDir = cardinalDirectionBetween(selfTile, slideChoice.tile);
        return finalizeDecision(brain, config, {
          state: 'STEP_CANCEL',
          reason: `忍走 Stage2 滑行(${planKind})`,
          targetFighterId: primaryEnemy?.id ?? null,
          targetTile: slideChoice.tile,
          plannedPath: slideChoice.path,
          topUtilities: [{ state: 'STEP_CANCEL', score: 98, reason: '發動忍走滑行' }],
          reactionThreat: null,
          input: makeBaseInput({ moveCommand: slideChoice.tile, facingOverride: slideDir }),
        });
      }
    }
    return finalizeDecision(brain, config, {
      state: 'STEP_CANCEL',
      reason: `忍走銜接空檔(${self.stepCancelTimerTicks}T)`,
      targetFighterId: primaryEnemy?.id ?? null,
      targetTile: self.stepCancelTarget,
      plannedPath: [],
      topUtilities: [{ state: 'STEP_CANCEL', score: 95, reason: '等待滑行' }],
      reactionThreat: null,
      input: IDLE_FIGHTER_INPUT,
    });
  }

  // 1d. Action 1 animation in progress: queue Action 2 if a 忍走 plan is armed
  const isMidAction1 =
    self.skillCastPhase === 'startup' ||
    self.itemCastPhase === 'startup' ||
    self.attackPhase !== 'none';

  if (isMidAction1) {
    if (brain.activeStepCancelPlan !== null && self.queuedSecondAction === null) {
      const plan = brain.activeStepCancelPlan;
      const steelSlot = findSkillSlotIndex(self, 'steel');
      const shurikenSlot = findSkillSlotIndex(self, 'coinShuriken');

      if (
        (plan.kind === 'steel_steel' || plan.kind === 'weapon_steel' || plan.kind === 'item_steel') &&
        steelSlot >= 0
      ) {
        return finalizeDecision(brain, config, {
          state: 'STEP_CANCEL',
          reason: `預約第2動:鋼鐵(${plan.kind})`,
          targetFighterId: primaryEnemy?.id ?? null,
          targetTile: plan.slideTarget,
          plannedPath: [],
          topUtilities: [{ state: 'STEP_CANCEL', score: 97, reason: '預約鋼鐵忍走' }],
          reactionThreat: null,
          input: makeBaseInput({ skillSlotCommand: steelSlot }),
        });
      }

      if (plan.kind === 'steel_shuriken' && shurikenSlot >= 0) {
        const aimDir =
          primaryEnemy !== null
            ? cardinalDirectionBetween(selfTile, tileFromWorldPos(primaryEnemy.x, primaryEnemy.y)) ?? self.facing
            : self.facing;
        brain.preferredAimDir = aimDir;
        const holdTicks = pickBotArrayElement(brain, profile.shurikenHoldMixupTicks);
        brain.shurikenReleaseTick =
          obs.tick +
          config.skills.steel.startupTicks +
          config.balance.stepCancel.slideDurationTicks +
          config.balance.stepCancel.landingVulnerableTicks +
          config.skills.coinShuriken.startupTicks +
          Math.min(6, holdTicks);
        return finalizeDecision(brain, config, {
          state: 'STEP_CANCEL',
          reason: '預約第2動:錢鏢(鋼鐵錢鏢走)',
          targetFighterId: primaryEnemy?.id ?? null,
          targetTile: plan.slideTarget,
          plannedPath: [],
          topUtilities: [{ state: 'STEP_CANCEL', score: 97, reason: '預約錢鏢忍走' }],
          reactionThreat: null,
          input: makeBaseInput({ skillSlotCommand: shurikenSlot, facingOverride: aimDir }),
        });
      }

      if (plan.kind === 'steel_item' && plan.itemSlotIndex !== null) {
        return finalizeDecision(brain, config, {
          state: 'STEP_CANCEL',
          reason: `預約第2動:${plan.itemId ?? '道具'}(鋼鐵道具走)`,
          targetFighterId: primaryEnemy?.id ?? null,
          targetTile: plan.slideTarget,
          plannedPath: [],
          topUtilities: [{ state: 'STEP_CANCEL', score: 97, reason: '預約道具忍走' }],
          reactionThreat: null,
          input: makeBaseInput({ itemSlotCommand: plan.itemSlotIndex }),
        });
      }
    }

    return finalizeDecision(brain, config, {
      state: brain.currentState,
      reason: '動作動畫執行中',
      targetFighterId: primaryEnemy?.id ?? null,
      targetTile: null,
      plannedPath: [],
      topUtilities: brain.lastTelemetry.topUtilities,
      reactionThreat: null,
      input: IDLE_FIGHTER_INPUT,
    });
  }

  // Already locked in dash / bounce / step_cancel transit / landing_gap
  if (self.isMoving || self.stepCancelPhase === 'landing_gap') {
    const faceDir =
      primaryEnemy !== null
        ? cardinalDirectionBetween(selfTile, tileFromWorldPos(primaryEnemy.x, primaryEnemy.y))
        : null;
    return finalizeDecision(brain, config, {
      state: self.moveKind === 'step_cancel' ? 'STEP_CANCEL' : brain.currentState,
      reason:
        self.moveKind === 'step_cancel'
          ? '忍走免疫滑行中'
          : self.stepCancelPhase === 'landing_gap'
            ? '忍走落地破綻'
            : '鎖定衝刺中',
      targetFighterId: primaryEnemy?.id ?? null,
      targetTile:
        self.moveTargetX !== null && self.moveTargetY !== null
          ? tileFromWorldPos(self.moveTargetX, self.moveTargetY)
          : null,
      plannedPath: brain.lastTelemetry.plannedPath,
      topUtilities: brain.lastTelemetry.topUtilities,
      reactionThreat: null,
      input: makeBaseInput({ facingOverride: self.stepCancelPhase === 'landing_gap' ? faceDir : null }),
    });
  }

  // -------------------------------------------------------------------------
  // Layer 2: Reflex Defense Layer (Incoming Coin Shuriken Deflect / Dash Intercept / Sidestep)
  // -------------------------------------------------------------------------
  const spBudget = computeMoveSpBudget(self.sp, self.infiniteSpTicks, config.balance.fighter);
  const weaponCfg = config.weapons[self.weaponId];
  const weaponReady =
    self.attackPhase === 'none' &&
    self.attackCooldownTicks === 0 &&
    canAffordWeaponAttack(self.sp, self.infiniteSpTicks, weaponCfg);
  const steelSlot = findSkillSlotIndex(self, 'steel');
  const steelCfg = config.skills.steel;
  const steelReady =
    steelSlot >= 0 &&
    (self.skillSlots[steelSlot]?.cooldownTicks ?? 1) === 0 &&
    canAffordSkillCast(self.sp, self.infiniteSpTicks, steelCfg);

  // 2a. Incoming enemy Coin Shuriken projectile reflex
  const projThreat = evaluateIncomingProjectileThreat(self, selfTile, obs.projectiles, config);
  if (projThreat !== null && !isFighterInvulnerable(self)) {
    const threatDesc = `錢鏢(${projThreat.proj.id} ETA ${projThreat.etaTicks.toFixed(1)}T)`;
    const reflex = resolveReflexRoll(
      brain,
      'projectile',
      projThreat.proj.id,
      obs.tick,
      profile.deflectAccuracy,
    );
    const reacted = obs.tick - reflex.spottedTick >= profile.reactionDelayTicks;

    if (reflex.willReact && reacted) {
      // Weapon active-frame deflect window check: swing if projectile will reach our blade around active frames
      const bladeEtaMin = Math.max(0.4, weaponCfg.startupTicks - 1.2);
      const bladeEtaMax = weaponCfg.startupTicks + weaponCfg.activeTicks + 2.5;
      if (weaponReady && projThreat.etaTicks >= bladeEtaMin && projThreat.etaTicks <= bladeEtaMax) {
        brain.decisionCooldownTicks = Math.max(
          brain.decisionCooldownTicks,
          Math.floor(profile.decisionIntervalTicks * 0.6),
        );
        return finalizeDecision(brain, config, {
          state: 'DEFEND_DEFLECT',
          reason: `揮刀彈反錢鏢(${projThreat.faceToDeflect})`,
          targetFighterId: projThreat.proj.ownerId,
          targetTile: selfTile,
          plannedPath: [],
          topUtilities: [{ state: 'DEFEND_DEFLECT', score: 120, reason: '緊急彈反來鏢' }],
          reactionThreat: threatDesc,
          input: makeBaseInput({
            facingOverride: projThreat.faceToDeflect,
            attackCommand: true,
          }),
        });
      }

      // If too close for weapon startup or weapon on CD, try Steel invuln block (destroys shuriken) or sidestep!
      if (
        profile.allowReflexSteelBlock &&
        steelReady &&
        projThreat.etaTicks <= weaponCfg.startupTicks + 1 &&
        self.sp >= steelCfg.spCost
      ) {
        return finalizeDecision(brain, config, {
          state: 'DEFEND_DEFLECT',
          reason: '鋼鐵無敵擋鏢銷毀',
          targetFighterId: projThreat.proj.ownerId,
          targetTile: selfTile,
          plannedPath: [],
          topUtilities: [{ state: 'DEFEND_DEFLECT', score: 115, reason: '鋼鐵無敵擋鏢' }],
          reactionThreat: threatDesc,
          input: makeBaseInput({
            facingOverride: projThreat.faceToDeflect,
            skillSlotCommand: steelSlot,
          }),
        });
      }

      if (profile.allowReflexEvade && spBudget.canMove && spBudget.maxTiles >= 1) {
        const evade = findBestEvasionTile(
          config.map,
          selfTile,
          projThreat.proj.dir,
          spBudget.maxTiles,
          enemyTiles,
        );
        if (evade) {
          return finalizeDecision(brain, config, {
            state: 'DEFEND_DEFLECT',
            reason: `側移閃避錢鏢(${evade.dir})`,
            targetFighterId: projThreat.proj.ownerId,
            targetTile: evade.tile,
            plannedPath: traceCardinalGridPath(config.map, selfTile, evade.dir, evade.steps).pathTiles,
            topUtilities: [{ state: 'DEFEND_DEFLECT', score: 112, reason: '垂直閃避來鏢' }],
            reactionThreat: threatDesc,
            input: makeBaseInput({ moveCommand: evade.tile, facingOverride: evade.dir }),
          });
        }
      }
    }
  }

  // 2b. Incoming enemy straight-line dash reflex (weapon head-on intercept or sidestep)
  const dashThreat = evaluateIncomingDashThreat(self, selfTile, enemies, config);
  if (dashThreat !== null && !isFighterInvulnerable(self)) {
    const threatKey = `${dashThreat.enemy.id}@${dashThreat.enemy.moveStartTick}`;
    const threatDesc = `${dashThreat.isStepCancelImmune ? '忍走衝刺' : '直線衝刺'}(${dashThreat.enemy.id} d=${dashThreat.distTiles.toFixed(1)})`;
    const reflex = resolveReflexRoll(
      brain,
      'dash',
      threatKey,
      obs.tick,
      profile.interceptAccuracy,
    );
    const reacted = obs.tick - reflex.spottedTick >= profile.reactionDelayTicks;

    if (reflex.willReact && reacted) {
      // Compute whether the enemy dash would already collide with our body BEFORE our weapon's startupTicks finish
      // (prevents Bot from blindly swinging too late and eating a "阻擋失敗破招").
      const enemyDuration = Math.max(1, dashThreat.enemy.moveDurationTicks);
      const enemyStartX = dashThreat.enemy.moveStartX ?? dashThreat.enemy.x;
      const enemyStartY = dashThreat.enemy.moveStartY ?? dashThreat.enemy.y;
      const enemyTargetX = dashThreat.enemy.moveTargetX ?? dashThreat.enemy.x;
      const enemyTargetY = dashThreat.enemy.moveTargetY ?? dashThreat.enemy.y;
      const uBeforeActive = Math.min(
        1,
        (dashThreat.enemy.moveElapsedTicks + weaponCfg.startupTicks) / enemyDuration,
      );
      const easedBeforeActive = 1 - (1 - uBeforeActive) * (1 - uBeforeActive);
      const predX = enemyStartX + (enemyTargetX - enemyStartX) * easedBeforeActive;
      const predY = enemyStartY + (enemyTargetY - enemyStartY) * easedBeforeActive;
      const { dx: ux, dy: uy } = directionToStep(dashThreat.threatAxisDir);
      const predDistToBody = (self.x - predX) * ux + (self.y - predY) * uy;
      const bladeArrivesInTime = predDistToBody > self.radius + dashThreat.enemy.radius - 0.1;

      // Never try to head-on slash an immune Stage 3 step-cancel transit or a dash that hits before startup finishes!
      if (!dashThreat.isStepCancelImmune && weaponReady && bladeArrivesInTime) {
        brain.decisionCooldownTicks = Math.max(
          brain.decisionCooldownTicks,
          Math.floor(profile.decisionIntervalTicks * 0.6),
        );
        return finalizeDecision(brain, config, {
          state: 'DEFEND_INTERCEPT',
          reason: `正面揮刀攔截(${dashThreat.faceToIntercept})`,
          targetFighterId: dashThreat.enemy.id,
          targetTile: tileFromWorldPos(dashThreat.enemy.x, dashThreat.enemy.y),
          plannedPath: [],
          topUtilities: [{ state: 'DEFEND_INTERCEPT', score: 118, reason: '正面攔截衝刺' }],
          reactionThreat: threatDesc,
          input: makeBaseInput({
            facingOverride: dashThreat.faceToIntercept,
            attackCommand: true,
          }),
        });
      }

      if (profile.allowReflexEvade && spBudget.canMove && spBudget.maxTiles >= 1) {
        const evade = findBestEvasionTile(
          config.map,
          selfTile,
          dashThreat.threatAxisDir,
          spBudget.maxTiles,
          enemyTiles,
        );
        if (evade) {
          return finalizeDecision(brain, config, {
            state: 'DEFEND_INTERCEPT',
            reason: `側移躲避衝撞(${evade.dir})`,
            targetFighterId: dashThreat.enemy.id,
            targetTile: evade.tile,
            plannedPath: traceCardinalGridPath(config.map, selfTile, evade.dir, evade.steps).pathTiles,
            topUtilities: [{ state: 'DEFEND_INTERCEPT', score: 110, reason: '垂直閃避衝撞' }],
            reactionThreat: threatDesc,
            input: makeBaseInput({ moveCommand: evade.tile, facingOverride: evade.dir }),
          });
        }
      }

      if (profile.allowReflexSteelBlock && steelReady) {
        return finalizeDecision(brain, config, {
          state: 'DEFEND_INTERCEPT',
          reason: '鋼鐵無敵硬扛衝撞',
          targetFighterId: dashThreat.enemy.id,
          targetTile: selfTile,
          plannedPath: [],
          topUtilities: [{ state: 'DEFEND_INTERCEPT', score: 108, reason: '鋼鐵無敵閃避' }],
          reactionThreat: threatDesc,
          input: makeBaseInput({
            facingOverride: dashThreat.faceToIntercept,
            skillSlotCommand: steelSlot,
          }),
        });
      }
    }
  }

  // 2c. Emergency break out of charging if an enemy suddenly threatens on an open line at close range
  const closeLineEnemy = enemies.find((e) => {
    const eTile = tileFromWorldPos(e.x, e.y);
    const line = hasClearCardinalLine(config.map, selfTile, eTile);
    return line.aligned && line.clear && line.distance <= 4 && !isFighterInvulnerable(e);
  });

  // Respect decision cadence while peacefully charging (with safe interrupt on close threat or full SP)
  if (
    self.chargePhase !== 'none' &&
    self.sp < profile.chargeStopSp &&
    closeLineEnemy === undefined &&
    brain.decisionCooldownTicks > 0
  ) {
    const faceDir =
      primaryEnemy !== null
        ? cardinalDirectionBetween(selfTile, tileFromWorldPos(primaryEnemy.x, primaryEnemy.y)) ?? self.facing
        : self.facing;
    return finalizeDecision(brain, config, {
      state: 'RECOVER_CHARGE',
      reason: `持續原地集氣(${Math.round(self.sp)}/${profile.chargeStopSp}SP)`,
      targetFighterId: primaryEnemy?.id ?? null,
      targetTile: selfTile,
      plannedPath: [],
      topUtilities: brain.lastTelemetry.topUtilities,
      reactionThreat: null,
      input: makeBaseInput({ holdInDeadzone: true, facingOverride: faceDir }),
    });
  }

  // Throttle full utility re-evaluation by difficulty decisionIntervalTicks when in neutral idle/chase
  if (brain.decisionCooldownTicks > 0 && self.chargePhase === 'none') {
    const faceDir =
      primaryEnemy !== null
        ? cardinalDirectionBetween(selfTile, tileFromWorldPos(primaryEnemy.x, primaryEnemy.y)) ?? self.facing
        : self.facing;
    return finalizeDecision(brain, config, {
      state: brain.currentState,
      reason: `決策節奏緩衝(${brain.decisionCooldownTicks}T)`,
      targetFighterId: primaryEnemy?.id ?? null,
      targetTile: brain.lastTelemetry.targetTile,
      plannedPath: brain.lastTelemetry.plannedPath,
      topUtilities: brain.lastTelemetry.topUtilities,
      reactionThreat: null,
      input: makeBaseInput({ facingOverride: faceDir }),
    });
  }

  // -------------------------------------------------------------------------
  // Layer 3: Utility Scoring State Machine
  // -------------------------------------------------------------------------
  const candidates: ScoredAction[] = [];
  const weights = profile.utilityWeights;
  const maxHp = config.balance.fighter.maxHp;
  const hpRatio = self.hp / maxHp;
  const missingHp = maxHp - self.hp;
  const hysteresis = (state: BotAiStateId): number =>
    brain.currentState === state ? profile.hysteresisBonus : 0;

  const nearestEnemyDist =
    enemies.length > 0
      ? Math.min(...enemies.map((e) => manhattanDistance(selfTile, tileFromWorldPos(e.x, e.y))))
      : 99;
  const isExposedToEnemyLine = enemies.some((e) => {
    const line = hasClearCardinalLine(config.map, selfTile, tileFromWorldPos(e.x, e.y));
    return line.aligned && line.clear && line.distance <= 6;
  });

  // --- Candidate 1: SURVIVE_HEAL (丸子 / 飯糰) ---
  if (self.itemSharedCooldownTicks === 0 && hpRatio <= profile.lowHpHealRatio) {
    const onigiriSlot = findItemSlotIndex(self, 'onigiri');
    const dangoSlot = findItemSlotIndex(self, 'dango');
    let chosenSlot = -1;
    let chosenId: ItemId | null = null;
    if (missingHp >= 45 && onigiriSlot >= 0) {
      chosenSlot = onigiriSlot;
      chosenId = 'onigiri';
    } else if (dangoSlot >= 0 && missingHp >= 15) {
      chosenSlot = dangoSlot;
      chosenId = 'dango';
    } else if (onigiriSlot >= 0 && hpRatio <= profile.criticalHpRatio) {
      chosenSlot = onigiriSlot;
      chosenId = 'onigiri';
    }

    if (chosenSlot >= 0 && chosenId !== null) {
      const urgency = hpRatio <= profile.criticalHpRatio ? 94 : 74 + (profile.lowHpHealRatio - hpRatio) * 45;
      const safetyPenalty = isExposedToEnemyLine && nearestEnemyDist <= 2 ? 12 : 0;
      const score = (urgency - safetyPenalty) * weights.heal + hysteresis('SURVIVE_HEAL');
      candidates.push({
        state: 'SURVIVE_HEAL',
        score,
        reason: `吃${config.items.catalog[chosenId].name}補血(HP:${Math.round(self.hp)})`,
        targetFighterId: null,
        targetTile: selfTile,
        plannedPath: [],
        input: makeBaseInput({ itemSlotCommand: chosenSlot }),
      });
    }
  }

  // --- Candidate 2: RECOVER_CHARGE (死區原地集氣) ---
  const wantsCharge =
    self.infiniteSpTicks === 0 &&
    (self.sp < profile.chargeStartSp || (self.chargePhase !== 'none' && self.sp < profile.chargeStopSp));
  if (wantsCharge) {
    let baseChargeScore = self.sp < config.balance.fighter.moveSpCostPerTile ? 92 : 76 + (profile.chargeStartSp - self.sp) * 0.6;
    // Penalize charging when directly exposed on an enemy's close cardinal line (risk of 破氣硬直 -15SP & 14T lock!)
    if (closeLineEnemy !== undefined) {
      baseChargeScore -= 42;
    } else if (isExposedToEnemyLine && nearestEnemyDist <= 5) {
      baseChargeScore -= 22;
    } else {
      baseChargeScore += 8; // Behind cover or safe range -> great time to charge
    }
    const faceDir =
      primaryEnemy !== null
        ? cardinalDirectionBetween(selfTile, tileFromWorldPos(primaryEnemy.x, primaryEnemy.y)) ?? self.facing
        : self.facing;
    candidates.push({
      state: 'RECOVER_CHARGE',
      score: Math.max(5, baseChargeScore) * weights.charge + hysteresis('RECOVER_CHARGE'),
      reason: `安全集氣(SP:${Math.round(self.sp)})`,
      targetFighterId: null,
      targetTile: selfTile,
      plannedPath: [],
      input: makeBaseInput({ holdInDeadzone: true, facingOverride: faceDir }),
    });
  }

  // --- Candidate 3: USE_SACRED_WATER (神水：0 SP 移動) ---
  const waterSlot = findItemSlotIndex(self, 'sacredWater');
  if (
    profile.allowSacredWater &&
    weights.sacredWater > 0 &&
    waterSlot >= 0 &&
    self.infiniteSpTicks === 0 &&
    self.itemSharedCooldownTicks === 0 &&
    (self.sp <= profile.sacredWaterSpThreshold || (nearestEnemyDist <= 6 && self.sp <= 42))
  ) {
    const baseWaterScore =
      self.sp < config.balance.fighter.moveSpCostPerTile && closeLineEnemy !== undefined
        ? 90
        : 68 + Math.max(0, profile.sacredWaterSpThreshold - self.sp) * 0.6;
    candidates.push({
      state: 'USE_SACRED_WATER',
      score: baseWaterScore * weights.sacredWater + hysteresis('USE_SACRED_WATER'),
      reason: `喝神水突破移動(SP:${Math.round(self.sp)})`,
      targetFighterId: primaryEnemy?.id ?? null,
      targetTile: selfTile,
      plannedPath: [],
      input: makeBaseInput({ itemSlotCommand: waterSlot }),
    });
  }

  // --- Candidate 4: ENGAGE_SLASH (九宮格武器近戰揮砍) ---
  if (weaponReady) {
    const slashTarget = findWeaponSlashDirection(self, selfTile, enemies, config);
    if (slashTarget) {
      candidates.push({
        state: 'ENGAGE_SLASH',
        score: slashTarget.score * weights.weaponSlash + hysteresis('ENGAGE_SLASH'),
        reason: `${weaponCfg.name}揮砍${slashTarget.isBackstab ? '背刺' : ''}(${slashTarget.dir})`,
        targetFighterId: slashTarget.target.id,
        targetTile: tileFromWorldPos(slashTarget.target.x, slashTarget.target.y),
        plannedPath: [],
        input: makeBaseInput({
          facingOverride: slashTarget.dir,
          attackCommand: true,
        }),
      });
    }
  }

  // --- Candidate 5: ENGAGE_DASH (4 方位直線衝撞) ---
  if (spBudget.canMove && spBudget.maxTiles > 0) {
    let bestDash: ScoredAction | null = null;
    for (const enemy of enemies) {
      if (isFighterInvulnerable(enemy)) continue;
      if (enemy.stepCancelPhase === 'transit') continue;
      const eTile = tileFromWorldPos(enemy.x, enemy.y);
      const line = hasClearCardinalLine(config.map, selfTile, eTile);
      if (!line.aligned || !line.clear || line.dir === null || line.distance <= 0) continue;
      if (line.distance > spBudget.maxTiles) continue;
      // Don't burn all SP on a super long non-lethal dash unless under Sacred Water
      const dashMax =
        self.infiniteSpTicks > 0 || enemy.hp <= config.balance.dashCollision.damage
          ? spBudget.maxTiles
          : Math.min(spBudget.maxTiles, profile.preferredDashMaxTiles + 2);
      if (line.distance > dashMax) continue;

      const targetTile = findDashPassThroughTile(config, selfTile, line.dir, line.distance, dashMax);
      if (!targetTile) continue;

      let baseScore = 80 - line.distance * 2.2;
      if (enemy.chargePhase === 'charging') baseScore += 18; // Punish charging with 破氣!
      if (enemy.staggerTicks > 0) baseScore += 14;
      if (enemy.skillCastPhase === 'holding') baseScore += 10;
      if (enemy.hp <= config.balance.dashCollision.damage) baseScore += 14;
      if (self.steelBuffTicks > 0) baseScore += 5;

      // Smart bots hesitate before blindly head-on dashing into an enemy facing them with blade ready
      const enemyFacingUs = enemy.facing === oppositeDirection(line.dir);
      const enemyBladeReady = enemy.attackPhase === 'none' && enemy.attackCooldownTicks === 0 && enemy.sp >= 5;
      if (enemyFacingUs && enemyBladeReady && line.distance <= 4 && brain.difficulty !== 'easy') {
        baseScore -= brain.difficulty === 'hard' ? 18 : 10;
      }

      const finalScore = Math.max(10, baseScore) * weights.combatDash + hysteresis('ENGAGE_DASH');
      if (bestDash === null || finalScore > bestDash.score) {
        const steps = manhattanDistance(selfTile, targetTile);
        bestDash = {
          state: 'ENGAGE_DASH',
          score: finalScore,
          reason: `直線衝撞 ${enemy.id}(${line.dir}·${line.distance}格)`,
          targetFighterId: enemy.id,
          targetTile,
          plannedPath: traceCardinalGridPath(config.map, selfTile, line.dir, steps).pathTiles,
          input: makeBaseInput({ moveCommand: targetTile, facingOverride: line.dir }),
        };
      }
    }
    if (bestDash) {
      candidates.push(bestDash);
    }
  }

  // --- Candidate 6: ENGAGE_SHURIKEN (錢鏢直線牽制 / 破氣) ---
  const shurikenSlot = findSkillSlotIndex(self, 'coinShuriken');
  const shurikenCfg = config.skills.coinShuriken;
  const shurikenSlotState = shurikenSlot >= 0 ? self.skillSlots[shurikenSlot] : undefined;
  const shurikenReady =
    shurikenSlot >= 0 &&
    shurikenSlotState !== undefined &&
    shurikenSlotState.cooldownTicks === 0 &&
    canAffordSkillCoins(self.coins, obs.coinCostEnabled, shurikenCfg);

  if (shurikenReady) {
    let bestShuriken: ScoredAction | null = null;
    for (const enemy of enemies) {
      if (isFighterInvulnerable(enemy)) continue;
      if (enemy.stepCancelPhase === 'transit') continue;
      const eTile = tileFromWorldPos(enemy.x, enemy.y);
      const line = hasClearCardinalLine(config.map, selfTile, eTile);
      if (!line.aligned || !line.clear || line.dir === null || line.distance < 2) continue;

      let baseScore = 76;
      if (enemy.chargePhase === 'charging') baseScore += 18; // Shuriken breaks charge!
      if (enemy.hp <= shurikenCfg.damage) baseScore += 12;
      if (line.distance >= 4) baseScore += 6;
      if (!obs.coinCostEnabled) baseScore += 6;
      if (obs.coinCostEnabled && self.coins < shurikenCfg.coinCost * 2) baseScore -= 8;

      const finalScore = baseScore * weights.shurikenPoke + hysteresis('ENGAGE_SHURIKEN');
      if (bestShuriken === null || finalScore > bestShuriken.score) {
        const holdTicks = pickBotArrayElement(brain, profile.shurikenHoldMixupTicks);
        bestShuriken = {
          state: 'ENGAGE_SHURIKEN',
          score: finalScore,
          reason: `錢鏢狙擊 ${enemy.id}(${line.dir}·${line.distance}格)`,
          targetFighterId: enemy.id,
          targetTile: eTile,
          plannedPath: traceCardinalGridPath(config.map, selfTile, line.dir, line.distance).pathTiles,
          input: makeBaseInput({
            facingOverride: line.dir,
            skillSlotCommand: shurikenSlot,
          }),
          armShurikenHoldTicks: holdTicks,
        };
      }
    }
    if (bestShuriken) {
      candidates.push(bestShuriken);
    }
  }

  // --- Candidate 7: STEP_CANCEL (基礎忍走：鋼鐵+鋼鐵+走 / 鋼鐵+錢鏢+走 / 鋼鐵+道具+走 / 揮刀+鋼鐵+走) ---
  if (
    profile.stepCancelChance > 0 &&
    weights.stepCancel > 0 &&
    brain.activeStepCancelPlan === null &&
    self.queuedSecondAction === null &&
    primaryEnemy !== null
  ) {
    const stepCancelRoll = nextBotUnitFloat(brain);
    if (stepCancelRoll < profile.stepCancelChance) {
      const distToPrimary = manhattanDistance(selfTile, tileFromWorldPos(primaryEnemy.x, primaryEnemy.y));
      const moveTileReserve = self.infiniteSpTicks > 0 ? 0 : config.balance.fighter.moveSpCostPerTile * 3;

      // Option A: Defensive 鋼鐵 + 飯糰/丸子 + 走 when hurt and pressured
      if (
        steelReady &&
        self.itemSharedCooldownTicks === 0 &&
        hpRatio <= profile.lowHpHealRatio &&
        nearestEnemyDist <= 5 &&
        self.sp >= steelCfg.spCost + moveTileReserve
      ) {
        const healSlot =
          missingHp >= 45 && findItemSlotIndex(self, 'onigiri') >= 0
            ? findItemSlotIndex(self, 'onigiri')
            : findItemSlotIndex(self, 'dango');
        if (healSlot >= 0) {
          const healId = self.itemSlots[healSlot]!.itemId;
          const score = 90 * weights.stepCancel + hysteresis('STEP_CANCEL');
          candidates.push({
            state: 'STEP_CANCEL',
            score,
            reason: `鋼鐵+${config.items.catalog[healId].name}忍走保命`,
            targetFighterId: primaryEnemy.id,
            targetTile: selfTile,
            plannedPath: [],
            input: makeBaseInput({ skillSlotCommand: steelSlot }),
            armStepCancel: {
              kind: 'steel_item',
              slideTarget: null,
              itemSlotIndex: healSlot,
              itemId: healId,
              armedTick: obs.tick,
            },
          });
        }
      }

      // Option B: Safe Poke 鋼鐵 + 錢鏢 + 走 (slides out, throws shuriken, 100% returns to origin!)
      if (
        steelReady &&
        shurikenReady &&
        distToPrimary >= 3 &&
        distToPrimary <= 10 &&
        self.sp >= steelCfg.spCost + moveTileReserve &&
        canAffordSkillCoins(self.coins, obs.coinCostEnabled, shurikenCfg)
      ) {
        const score = 84 * weights.stepCancel + hysteresis('STEP_CANCEL');
        candidates.push({
          state: 'STEP_CANCEL',
          score,
          reason: '鋼鐵+錢鏢忍走偷襲',
          targetFighterId: primaryEnemy.id,
          targetTile: tileFromWorldPos(primaryEnemy.x, primaryEnemy.y),
          plannedPath: [],
          input: makeBaseInput({ skillSlotCommand: steelSlot }),
          armStepCancel: {
            kind: 'steel_shuriken',
            slideTarget: null,
            itemSlotIndex: null,
            itemId: null,
            armedTick: obs.tick,
          },
        });
      }

      // Option C: Aggressive Double-Steel 鋼鐵 + 鋼鐵 + 走 (immune transit -> Stage 5 L-dash!)
      if (
        steelReady &&
        distToPrimary >= 2 &&
        distToPrimary <= 8 &&
        self.sp >= steelCfg.spCost * 2 + moveTileReserve
      ) {
        const score = (83 + (self.steelBuffTicks === 0 ? 6 : 0)) * weights.stepCancel + hysteresis('STEP_CANCEL');
        candidates.push({
          state: 'STEP_CANCEL',
          score,
          reason: '雙鋼鐵忍走L衝壓進',
          targetFighterId: primaryEnemy.id,
          targetTile: tileFromWorldPos(primaryEnemy.x, primaryEnemy.y),
          plannedPath: [],
          input: makeBaseInput({ skillSlotCommand: steelSlot }),
          armStepCancel: {
            kind: 'steel_steel',
            slideTarget: null,
            itemSlotIndex: null,
            itemId: null,
            armedTick: obs.tick,
          },
        });
      }

      // Option D: 揮刀 + 鋼鐵 + 走 when close to enemy and SP is mid-range
      if (
        weaponReady &&
        steelReady &&
        distToPrimary >= 2 &&
        distToPrimary <= 6 &&
        self.sp >= weaponCfg.spCost + steelCfg.spCost + moveTileReserve
      ) {
        const faceDir = cardinalDirectionBetween(selfTile, tileFromWorldPos(primaryEnemy.x, primaryEnemy.y)) ?? self.facing;
        const score = 80 * weights.stepCancel + hysteresis('STEP_CANCEL');
        candidates.push({
          state: 'STEP_CANCEL',
          score,
          reason: '揮刀+鋼鐵忍走突入',
          targetFighterId: primaryEnemy.id,
          targetTile: tileFromWorldPos(primaryEnemy.x, primaryEnemy.y),
          plannedPath: [],
          input: makeBaseInput({ attackCommand: true, facingOverride: faceDir }),
          armStepCancel: {
            kind: 'weapon_steel',
            slideTarget: null,
            itemSlotIndex: null,
            itemId: null,
            armedTick: obs.tick,
          },
        });
      }
    }
  }

  // --- Candidate 8: ENGAGE_STEEL (單開鋼鐵減傷 50%) ---
  if (
    profile.allowSteelBuff &&
    weights.steelBuff > 0 &&
    steelReady &&
    self.steelBuffTicks <= 15 &&
    self.sp >= profile.steelEngageSpMin &&
    nearestEnemyDist <= 7
  ) {
    const baseSteelScore = 68 + (hpRatio < 0.7 ? 10 : 0) + (nearestEnemyDist <= 4 ? 6 : 0);
    candidates.push({
      state: 'ENGAGE_STEEL',
      score: baseSteelScore * weights.steelBuff + hysteresis('ENGAGE_STEEL'),
      reason: `開啟鋼鐵減傷(SP:${Math.round(self.sp)})`,
      targetFighterId: primaryEnemy?.id ?? null,
      targetTile: selfTile,
      plannedPath: [],
      input: makeBaseInput({ skillSlotCommand: steelSlot }),
    });
  }

  // --- Candidate 9: SEEK_COIN (地圖搶幣 / 敵方擊殺掉幣，含順路近距離與限時掉幣高優先加權) ---
  const prevTile =
    brain.recentTiles.length >= 2 ? brain.recentTiles[brain.recentTiles.length - 2]! : null;
  const avoidTiles: TileCoord[] = prevTile ? [prevTile] : [];

  if (obs.coinCostEnabled && spBudget.canMove && spBudget.maxTiles > 0) {
    const collectiblePickups = [...obs.coinPickups]
      .filter((p) => p.active && canFighterCollectCoinPickup(self, p))
      .sort((a, b) => a.id.localeCompare(b.id));

    let bestCoinAction: ScoredAction | null = null;
    for (const pickup of collectiblePickups) {
      const bfs = findCardinalPathBFS(config.map, selfTile, pickup.tile);
      if (!bfs.reachable || bfs.distance === 0 || bfs.firstSegmentDir === null) continue;

      const straightLine = hasClearCardinalLine(config.map, selfTile, pickup.tile);
      const isOneDashGrab =
        straightLine.aligned &&
        straightLine.clear &&
        straightLine.distance <= Math.min(spBudget.maxTiles, profile.preferredDashMaxTiles + 2);
      const stepCap = isOneDashGrab
        ? Math.min(spBudget.maxTiles, Math.max(profile.preferredDashMaxTiles, straightLine.distance))
        : Math.min(spBudget.maxTiles, profile.preferredDashMaxTiles);
      const targetTile = resolveClampedCardinalDashTile(
        config.map,
        selfTile,
        bfs.firstSegmentDir,
        bfs.firstSegmentSteps,
        stepCap,
      );
      if (!targetTile) continue;

      const shurikenCost = computeSkillCoinCost(obs.coinCostEnabled, shurikenCfg);
      const needBonus =
        self.coins < shurikenCost
          ? 32
          : self.coins < profile.coinSeekThreshold
            ? 18
            : self.coins < 60
              ? 10
              : 0;
      const isKillDrop = pickup.kind === 'kill_drop';
      const dropExpiryBonus =
        isKillDrop && pickup.despawnTicks > 0 && pickup.despawnTicks <= 180 ? 12 : 0;
      const valueBonus =
        isKillDrop ? 22 + dropExpiryBonus : pickup.coins >= 30 ? 20 : 12;
      const proximityBonus =
        bfs.distance <= 3 ? 22 : bfs.distance <= 5 ? 14 : bfs.distance <= 8 ? 6 : 0;
      const oneDashBonus = isOneDashGrab ? 10 : 0;
      const backtrackPenalty =
        prevTile !== null && targetTile.x === prevTile.x && targetTile.y === prevTile.y ? 20 : 0;

      const baseCoinScore =
        56 + needBonus + valueBonus + proximityBonus + oneDashBonus - bfs.distance * 1.9 - backtrackPenalty;
      const finalScore = Math.max(8, baseCoinScore) * weights.seekCoin + hysteresis('SEEK_COIN');

      if (bestCoinAction === null || finalScore > bestCoinAction.score) {
        bestCoinAction = {
          state: 'SEEK_COIN',
          score: finalScore,
          reason: `搶幣 ${pickup.id}(+${pickup.coins}·${bfs.distance}格)`,
          targetFighterId: null,
          targetTile: pickup.tile,
          plannedPath: bfs.pathTiles,
          input: makeBaseInput({
            moveCommand: targetTile,
            facingOverride: bfs.firstSegmentDir,
          }),
        };
      }
    }
    if (bestCoinAction) {
      candidates.push(bestCoinAction);
    }
  }

  // --- Anti-Oscillation / Corner Breakout Guard ---
  // If the bot has bounced back-and-forth in a corner or tight pocket, decisively dash out toward an open lane/center!
  const selfWallAdj = countTileWallAdjacency(config.map, selfTile);
  const isCornerOscillating =
    brain.oscillationCount >= 2 || (selfWallAdj.borderWalls >= 2 && brain.oscillationCount >= 1);
  if (isCornerOscillating && spBudget.canMove && spBudget.maxTiles > 0) {
    const centerTile: TileCoord = {
      x: Math.floor(config.map.width / 2),
      y: Math.floor(config.map.height / 2),
    };
    // Prefer escaping toward a reachable active coin outside the stuck pocket, else arena center
    let escapeGoal: TileCoord = centerTile;
    if (obs.coinCostEnabled) {
      let bestDist = Infinity;
      for (const pickup of obs.coinPickups) {
        if (!pickup.active || !canFighterCollectCoinPickup(self, pickup)) continue;
        const d = manhattanDistance(selfTile, pickup.tile);
        if (d >= 3 && d < bestDist) {
          bestDist = d;
          escapeGoal = pickup.tile;
        }
      }
    }
    const escapeBfs = findCardinalPathBFS(config.map, selfTile, escapeGoal);
    if (escapeBfs.reachable && escapeBfs.firstSegmentDir !== null && escapeBfs.firstSegmentSteps > 0) {
      const escapeCap = Math.min(spBudget.maxTiles, Math.max(profile.preferredDashMaxTiles, 4));
      const escapeTile = resolveClampedCardinalDashTile(
        config.map,
        selfTile,
        escapeBfs.firstSegmentDir,
        escapeBfs.firstSegmentSteps,
        escapeCap,
      );
      if (escapeTile && (escapeTile.x !== selfTile.x || escapeTile.y !== selfTile.y)) {
        brain.oscillationCount = 0;
        brain.decisionCooldownTicks = Math.max(2, profile.decisionIntervalTicks - 1);
        return finalizeDecision(brain, config, {
          state: 'NAVIGATE_CHASE',
          reason: `脫離角落防卡死(${escapeBfs.firstSegmentDir}→${escapeTile.x},${escapeTile.y})`,
          targetFighterId: primaryEnemy?.id ?? null,
          targetTile: escapeGoal,
          plannedPath: escapeBfs.pathTiles,
          topUtilities: [{ state: 'NAVIGATE_CHASE', score: 96, reason: '脫離角落卡點' }],
          reactionThreat: null,
          input: makeBaseInput({
            moveCommand: escapeTile,
            facingOverride: escapeBfs.firstSegmentDir,
          }),
        });
      }
    }
  }

  // --- Candidate 10: SURVIVE_RETREAT (殘血無補或低技拉開至掩體後，嚴禁退入死角空轉) ---
  const noHealReady =
    self.itemSharedCooldownTicks > 0 ||
    (findItemSlotIndex(self, 'dango') < 0 && findItemSlotIndex(self, 'onigiri') < 0);
  if (
    !isCornerOscillating &&
    spBudget.canMove &&
    spBudget.maxTiles > 0 &&
    enemies.length > 0 &&
    ((hpRatio <= profile.criticalHpRatio && noHealReady) ||
      (self.sp < profile.chargeStartSp && closeLineEnemy !== undefined))
  ) {
    const retreat = findRetreatTile(
      config.map,
      selfTile,
      enemyTiles,
      spBudget.maxTiles,
      profile.preferredDashMaxTiles,
      avoidTiles,
    );
    if (retreat) {
      const baseRetreat =
        hpRatio <= profile.criticalHpRatio ? 86 : closeLineEnemy !== undefined ? 82 : 65;
      candidates.push({
        state: 'SURVIVE_RETREAT',
        score: baseRetreat * weights.retreat + hysteresis('SURVIVE_RETREAT'),
        reason: `撤退躲掩體(${retreat.dir}·${retreat.steps}格)`,
        targetFighterId: primaryEnemy?.id ?? null,
        targetTile: retreat.tile,
        plannedPath: traceCardinalGridPath(config.map, selfTile, retreat.dir, retreat.steps).pathTiles,
        input: makeBaseInput({
          moveCommand: retreat.tile,
          facingOverride: retreat.dir,
        }),
      });
    }
  }

  // --- Candidate 11: NAVIGATE_CHASE (4 方位繞牆尋路追擊 / 搶線卡位) ---
  if (primaryEnemy !== null && spBudget.canMove && spBudget.maxTiles > 0) {
    const enemyTile = tileFromWorldPos(primaryEnemy.x, primaryEnemy.y);
    const stepCap = Math.min(spBudget.maxTiles, profile.preferredDashMaxTiles);

    const alreadyAligned = hasClearCardinalLine(config.map, selfTile, enemyTile);
    // Only use 1-dash cardinal lineup when NOT already aligned (prevents backing up into corners!)
    const lineup =
      alreadyAligned.aligned && alreadyAligned.clear
        ? null
        : findCardinalLineupTile(config.map, selfTile, enemyTile, stepCap, false, avoidTiles);
    const bfs = findCardinalPathBFS(config.map, selfTile, enemyTile);

    let chosenMove: TileCoord | null = null;
    let chosenDir: Direction4 | null = null;
    let chosenPath: TileCoord[] = [];
    let moveReason = `繞牆尋路追擊 ${primaryEnemy.id}`;

    if (
      lineup !== null &&
      lineup.lineDistance <= 6 &&
      (!bfs.reachable || lineup.steps <= bfs.firstSegmentSteps + 1) &&
      !(prevTile !== null && lineup.tile.x === prevTile.x && lineup.tile.y === prevTile.y)
    ) {
      chosenMove = lineup.tile;
      chosenDir = lineup.dir;
      chosenPath = traceCardinalGridPath(config.map, selfTile, lineup.dir, lineup.steps).pathTiles;
      moveReason = `搶佔同軸攻擊線(${lineup.dir}·${lineup.steps}格)`;
    } else if (bfs.reachable && bfs.firstSegmentDir !== null && bfs.firstSegmentSteps > 0) {
      chosenMove = resolveClampedCardinalDashTile(
        config.map,
        selfTile,
        bfs.firstSegmentDir,
        bfs.firstSegmentSteps,
        stepCap,
      );
      chosenDir = bfs.firstSegmentDir;
      chosenPath = bfs.pathTiles;
      moveReason = `4方位繞牆追擊 ${primaryEnemy.id}(${bfs.distance}格)`;
    }

    if (chosenMove !== null && chosenDir !== null) {
      const backtrackPenalty =
        prevTile !== null && chosenMove.x === prevTile.x && chosenMove.y === prevTile.y ? 22 : 0;
      const distDecay = bfs.reachable ? Math.min(12, bfs.distance * 0.5) : 0;
      const chaseScore = Math.max(30, 58 - distDecay - backtrackPenalty) + hysteresis('NAVIGATE_CHASE');
      candidates.push({
        state: 'NAVIGATE_CHASE',
        score: chaseScore,
        reason: moveReason,
        targetFighterId: primaryEnemy.id,
        targetTile: enemyTile,
        plannedPath: chosenPath,
        input: makeBaseInput({
          moveCommand: chosenMove,
          facingOverride: chosenDir,
        }),
      });
    }
  }

  // Beginner/normal human-like hesitation in neutral (gives players breathing room to read & counter)
  if (
    profile.idleHesitationChance > 0 &&
    self.chargePhase === 'none' &&
    hpRatio > profile.criticalHpRatio &&
    self.sp >= config.balance.fighter.moveSpCostPerTile
  ) {
    if (nextBotUnitFloat(brain) < profile.idleHesitationChance) {
      const faceDir =
        primaryEnemy !== null
          ? cardinalDirectionBetween(selfTile, tileFromWorldPos(primaryEnemy.x, primaryEnemy.y)) ?? self.facing
          : self.facing;
      brain.decisionCooldownTicks = Math.max(2, Math.floor(profile.decisionIntervalTicks * 0.65));
      return finalizeDecision(brain, config, {
        state: 'IDLE',
        reason: '觀察停頓（給玩家破綻）',
        targetFighterId: primaryEnemy?.id ?? null,
        targetTile: null,
        plannedPath: [],
        topUtilities: [],
        reactionThreat: null,
        input: makeBaseInput({ facingOverride: faceDir }),
      });
    }
  }

  // Fallback idle/charge if zero candidates (e.g. 0 SP with no items and no enemies)
  if (candidates.length === 0) {
    const faceDir =
      primaryEnemy !== null
        ? cardinalDirectionBetween(selfTile, tileFromWorldPos(primaryEnemy.x, primaryEnemy.y)) ?? self.facing
        : self.facing;
    const shouldFallbackCharge = self.sp < config.balance.fighter.maxSp * 0.5 && self.infiniteSpTicks === 0;
    brain.decisionCooldownTicks = profile.decisionIntervalTicks;
    return finalizeDecision(brain, config, {
      state: shouldFallbackCharge ? 'RECOVER_CHARGE' : 'IDLE',
      reason: shouldFallbackCharge ? '無技保底集氣' : '場上待命',
      targetFighterId: primaryEnemy?.id ?? null,
      targetTile: null,
      plannedPath: [],
      topUtilities: [],
      reactionThreat: null,
      input: makeBaseInput({ holdInDeadzone: shouldFallbackCharge, facingOverride: faceDir }),
    });
  }

  // Deterministic sort: highest score first; tie-break by fixed state name
  candidates.sort((a, b) => {
    if (Math.abs(b.score - a.score) > 1e-6) return b.score - a.score;
    return a.state.localeCompare(b.state);
  });

  const best = candidates[0]!;
  const topUtilities: BotUtilityCandidate[] = candidates.slice(0, 3).map((c) => ({
    state: c.state,
    score: c.score,
    reason: c.reason,
  }));

  // Arm multi-tick states if selected
  if (best.armStepCancel) {
    brain.activeStepCancelPlan = { ...best.armStepCancel };
  }
  if (best.armShurikenHoldTicks !== undefined && best.armShurikenHoldTicks !== null) {
    brain.shurikenReleaseTick =
      obs.tick + config.skills.coinShuriken.startupTicks + best.armShurikenHoldTicks;
    brain.preferredAimDir = best.input.facingOverride ?? self.facing;
  }

  // Schedule next full utility decision cadence (plus extra post-attack breathing room on lower difficulties)
  const isOffensiveCommit =
    best.state === 'ENGAGE_DASH' ||
    best.state === 'ENGAGE_SLASH' ||
    best.state === 'ENGAGE_SHURIKEN';
  brain.decisionCooldownTicks =
    best.state === 'STEP_CANCEL'
      ? 0
      : Math.max(0, profile.decisionIntervalTicks - 1) +
        (isOffensiveCommit ? profile.combatCooldownTicks : 0);

  return finalizeDecision(brain, config, {
    state: best.state,
    reason: best.reason,
    targetFighterId: best.targetFighterId,
    targetTile: best.targetTile,
    plannedPath: best.plannedPath,
    topUtilities,
    reactionThreat: null,
    input: best.input,
  });
}

/**
 * Multi-bot deterministic manager (supports 1v1 sandbox, S1.5-U3 local 3v3, and S1.6 room-server backfill).
 */
export class BotManager {
  private readonly config: GameConfigBundle;
  private baseSeed: number;
  private readonly brains = new Map<string, BotBrainState>();

  constructor(config: GameConfigBundle, baseSeed = 0x51a0b101) {
    this.config = config;
    this.baseSeed = normalizePrngSeed(baseSeed);
  }

  registerBot(fighterId: string, difficulty?: BotDifficulty): BotBrainState {
    const diff = difficulty ?? this.config.botAi.defaultDifficulty;
    const brain = createBotBrain(fighterId, diff, this.baseSeed, this.config);
    this.brains.set(fighterId, brain);
    return brain;
  }

  unregisterBot(fighterId: string): void {
    this.brains.delete(fighterId);
  }

  clear(): void {
    this.brains.clear();
  }

  hasBot(fighterId: string): boolean {
    return this.brains.has(fighterId);
  }

  getBotDifficulty(fighterId: string): BotDifficulty | null {
    return this.brains.get(fighterId)?.difficulty ?? null;
  }

  setBotDifficulty(fighterId: string, difficulty: BotDifficulty): BotBrainState {
    const brain = createBotBrain(fighterId, difficulty, this.baseSeed, this.config);
    this.brains.set(fighterId, brain);
    return brain;
  }

  resetAll(newBaseSeed?: number): void {
    if (newBaseSeed !== undefined) {
      this.baseSeed = normalizePrngSeed(newBaseSeed);
    }
    const entries = Array.from(this.brains.entries()).sort(([a], [b]) => a.localeCompare(b));
    this.brains.clear();
    for (const [id, prev] of entries) {
      this.brains.set(id, createBotBrain(id, prev.difficulty, this.baseSeed, this.config));
    }
  }

  /**
   * Computes standard `FighterInput` for a single registered bot from a read-only world observation.
   */
  decideForFighter(fighterId: string, obs: BotWorldObservation): FighterInput {
    const brain = this.brains.get(fighterId);
    if (!brain) return IDLE_FIGHTER_INPUT;
    return decideBotInput(brain, obs, this.config);
  }

  /**
   * Computes standard `FighterInput` for every registered bot in deterministic ID order.
   */
  decideAll(obs: BotWorldObservation | WorldSnapshot): Record<string, FighterInput> {
    const sortedIds = Array.from(this.brains.keys()).sort((a, b) => a.localeCompare(b));
    const result: Record<string, FighterInput> = {};
    for (const id of sortedIds) {
      const brain = this.brains.get(id)!;
      result[id] = decideBotInput(brain, obs, this.config);
    }
    return result;
  }

  getTelemetry(fighterId: string): BotTelemetry | null {
    const brain = this.brains.get(fighterId);
    if (!brain) return null;
    const t = brain.lastTelemetry;
    return {
      ...t,
      targetTile: t.targetTile ? { ...t.targetTile } : null,
      plannedPath: t.plannedPath.map((p) => ({ ...p })),
      topUtilities: t.topUtilities.map((u) => ({ ...u })),
    };
  }

  getAllTelemetry(): BotTelemetry[] {
    return Array.from(this.brains.keys())
      .sort((a, b) => a.localeCompare(b))
      .map((id) => this.getTelemetry(id)!)
      .filter(Boolean);
  }
}
