import type { BotDifficulty, Direction4, ItemId, TileCoord } from '../types/config.js';
import type { FighterInput, FighterState, ProjectileState, CoinPickupState } from '../types/sim.js';

export type BotAiStateId =
  | 'IDLE'
  | 'DEFEND_DEFLECT'
  | 'DEFEND_INTERCEPT'
  | 'STEP_CANCEL'
  | 'SURVIVE_HEAL'
  | 'SURVIVE_RETREAT'
  | 'RECOVER_CHARGE'
  | 'USE_SACRED_WATER'
  | 'SEEK_COIN'
  | 'ENGAGE_SLASH'
  | 'ENGAGE_SHURIKEN'
  | 'ENGAGE_STEEL'
  | 'ENGAGE_DASH'
  | 'NAVIGATE_CHASE';

export type BotStepCancelPlanKind =
  | 'none'
  | 'steel_steel'
  | 'weapon_steel'
  | 'steel_shuriken'
  | 'steel_item'
  | 'item_steel';

export interface BotUtilityCandidate {
  state: BotAiStateId;
  score: number;
  reason: string;
}

export interface BotStepCancelPlan {
  kind: BotStepCancelPlanKind;
  /** Target tile for Stage 2->3 immune step-cancel slide (recomputed if blocked/unaffordable). */
  slideTarget: TileCoord | null;
  /** Optional item slot index when plan involves an item as Action 1 or Action 2. */
  itemSlotIndex: number | null;
  /** Optional item ID when plan involves an item. */
  itemId: ItemId | null;
  /** World tick when the plan was armed (expires safely if interrupted). */
  armedTick: number;
}

export interface BotTelemetry {
  fighterId: string;
  difficulty: BotDifficulty;
  difficultyLabel: string;
  state: BotAiStateId;
  reason: string;
  targetFighterId: string | null;
  targetTile: TileCoord | null;
  /** 4-way BFS planned tiles (visualized on arena when F3 Debug is ON). */
  plannedPath: TileCoord[];
  /** Top 3 utility candidates evaluated on the latest decision tick. */
  topUtilities: BotUtilityCandidate[];
  stepCancelPlan: BotStepCancelPlanKind;
  decisionCooldownTicks: number;
  reactionThreat: string | null;
  /** Human-readable summary of the standard FighterInput emitted on this tick (zero-cheat audit). */
  lastInputSummary: string;
}

/**
 * Pure read-only world observation passed to the Bot AI (strictly public game state, zero hidden player inputs).
 */
export interface BotWorldObservation {
  tick: number;
  coinCostEnabled: boolean;
  fighters: readonly FighterState[];
  projectiles: readonly ProjectileState[];
  coinPickups: readonly CoinPickupState[];
}

export interface BotReflexRollRecord {
  threatKey: string;
  spottedTick: number;
  willReact: boolean;
}

export interface BotBrainState {
  fighterId: string;
  difficulty: BotDifficulty;
  rngState: number;
  currentState: BotAiStateId;
  decisionCooldownTicks: number;
  /** Planned release tick while holding a Coin Shuriken to create deterministic timing mixups. */
  shurikenReleaseTick: number;
  /** Cached deterministic reaction roll per threat key so bots never re-roll every tick. */
  lastProjectileRoll: BotReflexRollRecord | null;
  lastDashRoll: BotReflexRollRecord | null;
  /** Active multi-tick 忍走 script executed strictly through standard FighterInput ticks. */
  activeStepCancelPlan: BotStepCancelPlan | null;
  /** Target direction cached when throwing held Coin Shuriken. */
  preferredAimDir: Direction4 | null;
  /** Short deterministic history of recent distinct tiles visited (used for anti-oscillation / corner escape). */
  recentTiles: TileCoord[];
  /** Consecutive A->B->A reversal count detected in recent movement decisions. */
  oscillationCount: number;
  /** Latest F3 [AI] telemetry snapshot for this bot. */
  lastTelemetry: BotTelemetry;
}

export function formatBotInputSummary(input: FighterInput): string {
  const parts: string[] = [];
  if (input.moveCommand !== null) {
    parts.push(`MOVE(${input.moveCommand.x},${input.moveCommand.y})`);
  }
  if (input.holdInDeadzone) {
    parts.push('CHARGE');
  }
  if (input.attackCommand) {
    parts.push('SLASH');
  }
  if (input.skillSlotCommand !== undefined && input.skillSlotCommand !== null) {
    parts.push(`SKILL#${input.skillSlotCommand}`);
  }
  if (input.itemSlotCommand !== undefined && input.itemSlotCommand !== null) {
    parts.push(`ITEM#${input.itemSlotCommand}`);
  }
  if (input.shurikenThrowDir !== undefined && input.shurikenThrowDir !== null) {
    parts.push(`THROW:${input.shurikenThrowDir}`);
  }
  if (input.facingOverride !== null && parts.length === 0) {
    parts.push(`FACE:${input.facingOverride}`);
  }
  return parts.length > 0 ? parts.join('+') : 'IDLE';
}

export function formatBotStateLabelZh(state: BotAiStateId): string {
  switch (state) {
    case 'IDLE':
      return '待機';
    case 'DEFEND_DEFLECT':
      return '彈反閃鏢';
    case 'DEFEND_INTERCEPT':
      return '攔截反制';
    case 'STEP_CANCEL':
      return '忍走連段';
    case 'SURVIVE_HEAL':
      return '道具補血';
    case 'SURVIVE_RETREAT':
      return '掩體撤退';
    case 'RECOVER_CHARGE':
      return '原地集氣';
    case 'USE_SACRED_WATER':
      return '飲用神水';
    case 'SEEK_COIN':
      return '地圖搶幣';
    case 'ENGAGE_SLASH':
      return '近戰揮砍';
    case 'ENGAGE_SHURIKEN':
      return '錢鏢牽制';
    case 'ENGAGE_STEEL':
      return '鋼鐵減傷';
    case 'ENGAGE_DASH':
      return '直線衝撞';
    case 'NAVIGATE_CHASE':
      return '繞牆追擊';
  }
}
