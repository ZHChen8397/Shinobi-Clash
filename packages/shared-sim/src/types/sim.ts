import type { Direction4, TeamId, TileCoord } from './config.js';

export type ChargePhase = 'none' | 'startup' | 'charging';

export interface FighterInput {
  /** Committed 4-way grid target tile emitted on drag release; ignored while already moving. */
  moveCommand: TileCoord | null;
  /** True when left mouse button is held inside the character deadzone (cancel drag / hold to charge). */
  holdInDeadzone: boolean;
  /** 4-quadrant facing derived from cursor position relative to the character (applied while stationary). */
  facingOverride: Direction4 | null;
}

export interface FighterState {
  id: string;
  team: TeamId;
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  vx: number;
  vy: number;
  radius: number;
  facing: Direction4;
  hp: number;
  sp: number;
  soul: number;
  coins: number;
  lowSpWarning: boolean;
  infiniteSpTicks: number;
  isMoving: boolean;
  moveDir: Direction4 | null;
  moveStartX: number | null;
  moveStartY: number | null;
  moveTargetX: number | null;
  moveTargetY: number | null;
  moveElapsedTicks: number;
  moveDurationTicks: number;
  moveSpCostTotal: number;
  moveSpSpent: number;
  isHoldingDeadzone: boolean;
  chargePhase: ChargePhase;
  chargeHoldTicks: number;
  staggerTicks: number;
}

export interface ApplyHitParams {
  targetId: string;
  damage: number;
  sourceId?: string;
  /** Whether hitting an actively charging target triggers 破氣硬直 (default: true). */
  canBreakCharge?: boolean;
  /** Whether dealing actual HP damage to an enemy grants Soul to `sourceId` (default: true). */
  grantSoulToAttacker?: boolean;
}

export interface ApplyHitResult {
  applied: boolean;
  targetId: string;
  damageDealt: number;
  soulGainedByAttacker: number;
  chargeBroken: boolean;
  extraSpPenalty: number;
  staggerTicksApplied: number;
  remainingHp: number;
  remainingSp: number;
}

export interface SpawnFighterParams {
  id: string;
  team: TeamId;
  tile?: TileCoord;
  x?: number;
  y?: number;
  facing?: Direction4;
  hp?: number;
  sp?: number;
  soul?: number;
  infiniteSpTicks?: number;
}

export interface WorldSnapshot {
  tick: number;
  tickRate: number;
  mapId: string;
  fighters: FighterState[];
}

export const IDLE_FIGHTER_INPUT: Readonly<FighterInput> = Object.freeze({
  moveCommand: null,
  holdInDeadzone: false,
  facingOverride: null,
});
