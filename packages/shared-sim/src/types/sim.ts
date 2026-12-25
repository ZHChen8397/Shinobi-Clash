import type { Direction4, SkillId, TeamId, TileCoord, WeaponId } from './config.js';

export type ChargePhase = 'none' | 'startup' | 'charging';
export type MoveKind = 'none' | 'dash' | 'bounce';
export type RespawnReason = 'none' | 'scatter' | 'kill';
export type StaggerReason = 'none' | 'charge_break' | 'intercept';
export type WeaponAttackPhase = 'none' | 'startup' | 'active' | 'recovery';
export type SkillCastPhase = 'none' | 'startup';

export interface SkillSlotState {
  slotIndex: number;
  skillId: SkillId;
  cooldownTicks: number;
  cooldownTotalTicks: number;
}

export interface FighterInput {
  /** Committed 4-way grid target tile emitted on drag release; ignored while already moving. */
  moveCommand: TileCoord | null;
  /** True when left mouse button is held inside the character deadzone (cancel drag / hold to charge). */
  holdInDeadzone: boolean;
  /** 4-quadrant facing derived from cursor position relative to the character (applied while stationary). */
  facingOverride: Direction4 | null;
  /** One-shot zero-latency weapon attack trigger (right-click or optional keyboard binding). */
  attackCommand?: boolean;
  /** Optional one-shot weapon switch request (kunai / katana), applied while idle. */
  weaponSwitch?: WeaponId | null;
  /** Optional one-shot skill cast request by slot index (0 = Q, 1 = W, ...). */
  skillSlotCommand?: number | null;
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
  weaponId: WeaponId;
  attackWeaponId: WeaponId | null;
  attackPhase: WeaponAttackPhase;
  attackDir: Direction4 | null;
  attackTick: number;
  attackTotalTicks: number;
  attackSpPaid: number;
  attackRefunded: boolean;
  attackStepCancelOpen: boolean;
  /** Target IDs already struck during the current swing (prevents multi-tick duplicate hits on the same target). */
  attackHitTargetIds: string[];
  /** Remaining ticks before the fighter can initiate another weapon swing (counts down after recovery while free to move). */
  attackCooldownTicks: number;
  /** Initial cooldown ticks of the last completed swing (used for smooth HUD/arc ratio display). */
  attackCooldownTotalTicks: number;
  /** Equipped ninjutsu slots with independent cooldowns (S1.3 default: [steel, steel] for Q / W). */
  skillSlots: SkillSlotState[];
  /** Current skill cast FSM phase ('startup' for Steel 8T invulnerable transformation). */
  skillCastPhase: SkillCastPhase;
  /** Slot index currently being cast, or null when idle. */
  skillCastSlotIndex: number | null;
  /** Skill ID currently being cast, or null when idle. */
  skillCastId: SkillId | null;
  /** 1-indexed elapsed tick inside the active skill cast animation. */
  skillCastTick: number;
  /** Total startup ticks of the active skill cast animation. */
  skillCastTotalTicks: number;
  /** SP paid on the current skill cast. */
  skillCastSpPaid: number;
  /** Remaining ticks of active Steel 50% damage reduction buff (0 = inactive). */
  steelBuffTicks: number;
  /** Initial duration ticks of the active Steel buff (for HUD/ring progress display). */
  steelBuffTotalTicks: number;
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
  staggerReason: StaggerReason;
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
  /** Whether hitting an actively charging target triggers full 破氣硬直 (14T + extra SP penalty) (default: true). */
  canBreakCharge?: boolean;
  /** When `canBreakCharge` is false, whether hitting a charging/startup target still cleanly interrupts charge (default: true). */
  interruptChargeOnHit?: boolean;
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
  steelMitigated: boolean;
  mitigatedDamage: number;
  soulGainedByAttacker: number;
  chargeBroken: boolean;
  chargeInterrupted: boolean;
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
  steelMitigated: boolean;
  soulGained: number;
  chargeBroken: boolean;
  extraSpPenalty: number;
  /** Non-'none' when the dash broke an enemy caught in weapon startup/recovery (阻擋失敗破招). */
  interruptedAttackPhase: WeaponAttackPhase;
  interruptedWeaponId: WeaponId | null;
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

export interface WeaponAttackStartEvent {
  type: 'weapon_attack_start';
  tick: number;
  fighterId: string;
  weaponId: WeaponId;
  dir: Direction4;
  spCost: number;
  startupTicks: number;
  activeTicks: number;
  recoveryTicks: number;
}

export interface WeaponAttackDeniedEvent {
  type: 'weapon_attack_denied';
  tick: number;
  fighterId: string;
  weaponId: WeaponId;
  reason: 'insufficient_sp';
  requiredSp: number;
  currentSp: number;
}

export interface WeaponHitEvent {
  type: 'weapon_hit';
  tick: number;
  attackerId: string;
  targetId: string;
  weaponId: WeaponId;
  dir: Direction4;
  hitTile: TileCoord;
  damageDealt: number;
  steelMitigated: boolean;
  soulGained: number;
  spRefunded: number;
  isBackstab: boolean;
  interceptedDash: boolean;
  flankGraze: boolean;
  interceptStopTile: TileCoord | null;
  interceptStaggerTicks: number;
  chargeBroken: boolean;
  chargeInterrupted: boolean;
  extraSpPenalty: number;
  remainingHp: number;
  killed: boolean;
  x: number;
  y: number;
}

export interface WeaponWallHitEvent {
  type: 'weapon_wall_hit';
  tick: number;
  fighterId: string;
  weaponId: WeaponId;
  dir: Direction4;
  blockedTiles: TileCoord[];
}

export interface SkillCastStartEvent {
  type: 'skill_cast_start';
  tick: number;
  fighterId: string;
  slotIndex: number;
  skillId: SkillId;
  spCost: number;
  startupTicks: number;
}

export interface SkillCastCompleteEvent {
  type: 'skill_cast_complete';
  tick: number;
  fighterId: string;
  slotIndex: number;
  skillId: SkillId;
  durationTicks: number;
  cooldownTicks: number;
}

export interface SkillCastDeniedEvent {
  type: 'skill_cast_denied';
  tick: number;
  fighterId: string;
  slotIndex: number;
  skillId: SkillId;
  reason: 'insufficient_sp' | 'on_cooldown' | 'recast_gap';
  requiredSp: number;
  currentSp: number;
  remainingCooldownTicks: number;
}

export type WorldEvent =
  | DashHitEvent
  | DashClashEvent
  | FighterKillEvent
  | FighterRespawnEvent
  | WeaponAttackStartEvent
  | WeaponAttackDeniedEvent
  | WeaponHitEvent
  | WeaponWallHitEvent
  | SkillCastStartEvent
  | SkillCastCompleteEvent
  | SkillCastDeniedEvent;

export interface SpawnFighterParams {
  id: string;
  team: TeamId;
  tile?: TileCoord;
  x?: number;
  y?: number;
  facing?: Direction4;
  weaponId?: WeaponId;
  skillSlots?: SkillId[];
  hp?: number;
  sp?: number;
  soul?: number;
  infiniteSpTicks?: number;
  invulnerableTicks?: number;
  steelBuffTicks?: number;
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
  attackCommand: false,
  weaponSwitch: null,
  skillSlotCommand: null,
});
