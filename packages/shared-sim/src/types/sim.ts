import type { Direction4, TeamId, TileCoord } from './config.js';

export type ChargePhase = 'none' | 'startup' | 'charging';
export type MoveKind = 'none' | 'dash' | 'bounce';
export type RespawnReason = 'none' | 'scatter' | 'kill';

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
  moveKind: MoveKind;
  moveStartTick: number;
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
  invulnerableTicks: number;
  respawnTicks: number;
  respawnReason: RespawnReason;
  kills: number;
  deaths: number;
}

export interface ApplyHitParams {
  targetId: string;
  damage: number;
  sourceId?: string;
  /** Whether hitting an actively charging target triggers 破氣硬直 (default: true). */
  canBreakCharge?: boolean;
  /** Whether dealing actual HP damage to an enemy grants Soul to `sourceId` (default: true). */
  grantSoulToAttacker?: boolean;
  /** Whether a non-lethal hit triggers 魂飛魄散 vanish + deterministic random respawn (default: false; true for dash collision). */
  vanishOnNonLethalHit?: boolean;
  /** Ignore target's invulnerableTicks (default: false). */
  ignoreInvulnerability?: boolean;
}

export interface ApplyHitResult {
  applied: boolean;
  targetId: string;
  damageDealt: number;
  soulGainedByAttacker: number;
  chargeBroken: boolean;
  extraSpPenalty: number;
  staggerTicksApplied: number;
  killed: boolean;
  vanished: boolean;
  respawnTicksApplied: number;
  remainingHp: number;
  remainingSp: number;
}

export interface DashHitEvent {
  type: 'dash_hit';
  tick: number;
  attackerId: string;
  targetId: string;
  damageDealt: number;
  soulGained: number;
  chargeBroken: boolean;
  extraSpPenalty: number;
  remainingHp: number;
  killed: boolean;
  respawnTicks: number;
  x: number;
  y: number;
}

export interface DashClashEvent {
  type: 'dash_clash';
  tick: number;
  fighterAId: string;
  fighterBId: string;
  contactX: number;
  contactY: number;
  bounceTargetA: TileCoord;
  bounceTargetB: TileCoord;
}

export interface FighterKillEvent {
  type: 'fighter_kill';
  tick: number;
  killerId: string | null;
  killerTeam: TeamId | null;
  victimId: string;
  victimTeam: TeamId;
  teamKills: Record<TeamId, number>;
}

export interface FighterRespawnEvent {
  type: 'fighter_respawn';
  tick: number;
  fighterId: string;
  reason: 'scatter' | 'kill';
  tile: TileCoord;
}

export type WorldEvent =
  | DashHitEvent
  | DashClashEvent
  | FighterKillEvent
  | FighterRespawnEvent;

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
  invulnerableTicks?: number;
}

export interface SimulationWorldOptions {
  /** Deterministic uint32 seed for random respawn & procedural rolls. */
  rngSeed?: number;
}

export interface WorldSnapshot {
  tick: number;
  tickRate: number;
  mapId: string;
  rngState: number;
  teamKills: Record<TeamId, number>;
  fighters: FighterState[];
  events: WorldEvent[];
}

export const IDLE_FIGHTER_INPUT: Readonly<FighterInput> = Object.freeze({
  moveCommand: null,
  holdInDeadzone: false,
  facingOverride: null,
});
