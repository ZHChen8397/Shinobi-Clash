import type { Direction4, ItemId, ItemLoadoutEntry, SkillId, TeamId, TileCoord, WeaponId } from './config.js';

export type ChargePhase = 'none' | 'startup' | 'charging';
export type MoveKind = 'none' | 'dash' | 'bounce' | 'step_cancel';
export type RespawnReason = 'none' | 'scatter' | 'kill';
export type StaggerReason = 'none' | 'charge_break' | 'intercept' | 'misfire';
export type WeaponAttackPhase = 'none' | 'startup' | 'active' | 'recovery';
export type SkillCastPhase = 'none' | 'startup' | 'holding';
export type ItemCastPhase = 'none' | 'startup';
export type ProjectileKind = 'coin_shuriken';
export type CoinPickupKind = 'center' | 'wing' | 'kill_drop';
export type MatchMode = 'sandbox' | 'tdm_3v3';
export type MatchPhase = 'playing' | 'overtime' | 'ended';
export type MatchWinner = TeamId | 'draw' | null;
export type MatchEndReason =
  | 'none'
  | 'target_kills'
  | 'time_limit'
  | 'overtime_sudden_death'
  | 'overtime_timeout';

export interface MatchState {
  mode: MatchMode;
  phase: MatchPhase;
  targetKills: number;
  /** Total simulation ticks elapsed in active play (freezes when phase === 'ended'). */
  elapsedTicks: number;
  /** Remaining regulation ticks (e.g. 240s * 30 = 7200T); 0 during overtime or sandbox. */
  remainingTicks: number;
  /** Total regulation ticks configured for the match. */
  regulationTotalTicks: number;
  /** Remaining sudden-death overtime ticks (e.g. 60s * 30 = 1800T); 0 outside overtime. */
  overtimeRemainingTicks: number;
  /** Total sudden-death overtime ticks configured for the match. */
  overtimeTotalTicks: number;
  /** Winning team or 'draw' once phase === 'ended'; null while active. */
  winner: MatchWinner;
  /** Rule that ended the match. */
  endReason: MatchEndReason;
  /** World tick when the match ended, or null while active. */
  endedAtTick: number | null;
}
export type StepCancelPhase = 'none' | 'link_gap' | 'transit' | 'landing_gap';
export type StepCancelPostActionKind = 'none' | 'skill' | 'item';
export type StepCancelComboKind =
  | 'none'
  | 'weapon_step'
  | 'shuriken_step'
  | 'skill_skill'
  | 'skill_weapon'
  | 'weapon_skill'
  | 'skill_item'
  | 'item_skill'
  | 'weapon_item'
  | 'item_weapon'
  | 'item_item';

export type QueuedSecondAction =
  | { kind: 'skill'; slotIndex: number; skillId: SkillId; spPaid: number; coinPaid: number }
  | { kind: 'weapon'; facing: Direction4 | null; spPaid: number }
  | { kind: 'item'; slotIndex: number; itemId: ItemId; spPaid: number };

export interface SkillSlotState {
  slotIndex: number;
  skillId: SkillId;
  cooldownTicks: number;
  cooldownTotalTicks: number;
}

export interface ItemSlotState {
  slotIndex: number;
  itemId: ItemId;
  count: number;
  maxCount: number;
}

export interface ProjectileState {
  id: string;
  kind: ProjectileKind;
  ownerId: string;
  team: TeamId;
  dir: Direction4;
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  vx: number;
  vy: number;
  radius: number;
  damage: number;
  traveledTiles: number;
  maxRangeTiles: number;
  spawnTick: number;
  deflectedCount: number;
}

export interface CoinPickupState {
  id: string;
  kind: CoinPickupKind;
  tile: TileCoord;
  x: number;
  y: number;
  radius: number;
  coins: number;
  active: boolean;
  /** Remaining ticks until a fixed map pickup ('center' | 'wing') respawns (0 when active or kill_drop). */
  respawnTicks: number;
  /** Full respawn duration in ticks (used for HUD/arena progress arc). */
  respawnTotalTicks: number;
  /** Remaining ticks before an uncollected 'kill_drop' bag expires (0 for fixed map pickups). */
  despawnTicks: number;
  /** Full despawn lifetime in ticks for a 'kill_drop' bag. */
  despawnTotalTicks: number;
  /** World tick when this coin bag was spawned or last respawned. */
  spawnTick: number;
  /** Victim fighter ID for 'kill_drop' bags, or null for fixed map pickups. */
  droppedById: string | null;
  /** Team allowed to collect this bag (`null` = neutral map pickup; enemy team for 'kill_drop'). */
  eligibleTeam: TeamId | null;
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
  /** Optional one-shot consumable item use request by slot index (0 = Digit1, 1 = Digit2, ...). */
  itemSlotCommand?: number | null;
  /** Optional one-shot directional throw command for a held Coin Shuriken (left-click direction). */
  shurikenThrowDir?: Direction4 | null;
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
  /** Equipped stacked consumable item slots (keys 1-5; total bag cap 12, loadout points cap 19). */
  itemSlots: ItemSlotState[];
  /** Current consumable item use FSM phase ('startup' = 6T short invulnerable consumption animation). */
  itemCastPhase: ItemCastPhase;
  /** Item slot index currently being consumed, or null when idle. */
  itemCastSlotIndex: number | null;
  /** Item ID currently being consumed, or null when idle. */
  itemCastId: ItemId | null;
  /** 1-indexed elapsed tick inside the active item consumption animation. */
  itemCastTick: number;
  /** Total startup ticks of the active item consumption animation. */
  itemCastTotalTicks: number;
  /** True when the item's heal/buff effect was already applied on Stage 5 entry (prevents double-apply on relay). */
  itemCastEffectApplied: boolean;
  /** Cached HP healed when effect was applied on Stage 5 entry (emitted on item_use_complete). */
  itemCastAppliedHeal: number;
  /** Cached infiniteSpTicks granted when effect was applied on Stage 5 entry (emitted on item_use_complete). */
  itemCastAppliedInfSp: number;
  /** Shared cooldown in ticks across all item slots after finishing an item cast (prevents 0-SP spam & infinite item relay). */
  itemSharedCooldownTicks: number;
  /** Initial shared cooldown ticks of the last finished item cast (for HUD progress ratio). */
  itemSharedCooldownTotalTicks: number;
  /** Remaining ticks of active Steel 50% damage reduction buff (0 = inactive). */
  steelBuffTicks: number;
  /** Initial duration ticks of the active Steel buff (for HUD/ring progress display). */
  steelBuffTotalTicks: number;
  /** Consecutive premature same-key Coin Shuriken presses during its lockout round (resets to 0 when lockout expires or on misfire). */
  shurikenJamStrikes: number;
  /** Buffered throw direction latched if left-clicked during the 5T Coin Shuriken draw startup. */
  shurikenThrowBufferedDir: Direction4 | null;
  /** Current phase of the 5-stage classic 忍走 (Step-Cancel) timeline. */
  stepCancelPhase: StepCancelPhase;
  /** Active or armed 忍走 combo classification (weapon_step / skill_skill / skill_weapon / weapon_skill). */
  stepCancelKind: StepCancelComboKind;
  /** Remaining vulnerable ticks in Stage 2 (link_gap) or Stage 4 (landing_gap). */
  stepCancelTimerTicks: number;
  /** Remaining grace window ticks in Stage 2 to receive a drag-release move when Action 2 is armed. */
  stepCancelWindowTicks: number;
  /** Pre-buffered cardinal target tile latched during Action 1 or Stage 2 link_gap. */
  stepCancelTarget: TileCoord | null;
  /** Origin tile recorded when a 忍走 transit begins; used by Coin Shuriken 忍走 for 100% deterministic snapback. */
  stepCancelOriginTile: TileCoord | null;
  /** True when the active 忍走 involves Coin Shuriken and MUST 100% deterministically bounce back to `stepCancelOriginTile`. */
  stepCancelReturnToOrigin: boolean;
  /** Armed second action for dual-action 忍走; preserved across scatter/kill respawn for classic legacy trigger. */
  queuedSecondAction: QueuedSecondAction | null;
  /** Remaining ticks of Stage 5 post-忍走 free-move invulnerability (Steel 8T or Item 6T; allows L/Z invincible dash). */
  stepCancelPostInvulnTicks: number;
  /** Total ticks of the active Stage 5 free-move invulnerability (for VFX progress). */
  stepCancelPostInvulnTotalTicks: number;
  /** Whether the active Stage 5 free-move invulnerability came from 'skill' (Steel) or 'item' (dango/onigiri/sacredWater). */
  stepCancelPostActionKind: StepCancelPostActionKind;
  /** Item ID if Stage 5 free-move invulnerability came from an item, or null otherwise. */
  stepCancelPostItemId: ItemId | null;
  /** Slot index that launched the Stage 5 free-move invulnerability (for post-invuln cooldown/gap). */
  stepCancelPostSlotIndex: number | null;
  /** Remaining invincible dash starts allowed during Stage 5 free-move invulnerability (max 2). */
  stepCancelPostMovesLeft: number;
  /** Initial max moves of the active Stage 5 free-move invulnerability (for visual pips ●●). */
  stepCancelPostMovesMax: number;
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
  damageDealt: number;
  damageTaken: number;
  deflects: number;
  itemsUsed: number;
  coinsCollected: number;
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
  coinsAfterRespawn: number;
  minCoinsApplied: boolean;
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
  coinCost: number;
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
  reason: 'insufficient_sp' | 'insufficient_coins' | 'on_cooldown' | 'recast_gap' | 'shuriken_jam';
  requiredSp: number;
  currentSp: number;
  requiredCoins?: number;
  currentCoins?: number;
  remainingCooldownTicks: number;
}

export interface ItemUseStartEvent {
  type: 'item_use_start';
  tick: number;
  fighterId: string;
  slotIndex: number;
  itemId: ItemId;
  remainingCount: number;
  startupTicks: number;
}

export interface ItemUseCompleteEvent {
  type: 'item_use_complete';
  tick: number;
  fighterId: string;
  slotIndex: number;
  itemId: ItemId;
  hpHealed: number;
  infiniteSpTicksGranted: number;
  sharedCooldownTicks: number;
}

export interface ItemUseDeniedEvent {
  type: 'item_use_denied';
  tick: number;
  fighterId: string;
  slotIndex: number;
  itemId: ItemId | null;
  reason: 'empty_slot' | 'out_of_stock' | 'on_cooldown' | 'insufficient_sp' | 'item_relay_blocked';
  remainingCooldownTicks: number;
}

export interface ProjectileSpawnEvent {
  type: 'projectile_spawn';
  tick: number;
  projectileId: string;
  kind: ProjectileKind;
  ownerId: string;
  team: TeamId;
  dir: Direction4;
  x: number;
  y: number;
}

export interface ProjectileHitEvent {
  type: 'projectile_hit';
  tick: number;
  projectileId: string;
  kind: ProjectileKind;
  ownerId: string;
  targetId: string;
  dir: Direction4;
  damageDealt: number;
  steelMitigated: boolean;
  soulGained: number;
  chargeBroken: boolean;
  chargeInterrupted: boolean;
  extraSpPenalty: number;
  remainingHp: number;
  killed: boolean;
  x: number;
  y: number;
}

export interface ProjectileDestroyEvent {
  type: 'projectile_destroy';
  tick: number;
  projectileId: string;
  kind: ProjectileKind;
  ownerId: string;
  reason: 'wall' | 'range' | 'blocked_invuln';
  hitTile: TileCoord | null;
  blockedById: string | null;
  x: number;
  y: number;
}

export interface ProjectileDeflectEvent {
  type: 'projectile_deflect';
  tick: number;
  projectileId: string;
  kind: ProjectileKind;
  previousOwnerId: string;
  newOwnerId: string;
  weaponId: WeaponId;
  previousDir: Direction4;
  newDir: Direction4;
  hitTile: TileCoord;
  spRefunded: number;
  deflectedCount: number;
  x: number;
  y: number;
}

export interface ShurikenJamEvent {
  type: 'shuriken_jam';
  tick: number;
  fighterId: string;
  slotIndex: number;
  strikeCount: number;
  maxStrikes: number;
  penaltyTicks: number;
  remainingLockTicks: number;
}

export interface ShurikenMisfireEvent {
  type: 'shuriken_misfire';
  tick: number;
  fighterId: string;
  slotIndex: number;
  selfDamageDealt: number;
  steelMitigated: boolean;
  staggerTicks: number;
  killed: boolean;
  remainingHp: number;
  x: number;
  y: number;
}

export interface StepCancelQueuedEvent {
  type: 'step_cancel_queued';
  tick: number;
  fighterId: string;
  comboKind: StepCancelComboKind;
  action: QueuedSecondAction;
}

export interface StepCancelStartEvent {
  type: 'step_cancel_start';
  tick: number;
  fighterId: string;
  comboKind: StepCancelComboKind;
  dir: Direction4;
  targetTile: TileCoord;
  durationTicks: number;
  hasSecondAction: boolean;
}

export interface StepCancelSecondActionEvent {
  type: 'step_cancel_second_action';
  tick: number;
  fighterId: string;
  action: QueuedSecondAction;
  fromRespawn: boolean;
  executed: boolean;
  reason: 'ok' | 'insufficient_sp' | 'on_cooldown';
}

export interface StepCancelRepelEvent {
  type: 'step_cancel_repel';
  tick: number;
  stepCancellerId: string;
  repelledId: string;
  contactX: number;
  contactY: number;
  returnTile: TileCoord;
}

export interface StepCancelSnapbackEvent {
  type: 'step_cancel_snapback';
  tick: number;
  fighterId: string;
  comboKind: StepCancelComboKind;
  fromTile: TileCoord;
  originTile: TileCoord;
  durationTicks: number;
}

export interface CoinPickupCollectedEvent {
  type: 'coin_pickup_collected';
  tick: number;
  pickupId: string;
  kind: CoinPickupKind;
  fighterId: string;
  team: TeamId;
  coinsGained: number;
  newCoins: number;
  tile: TileCoord;
  x: number;
  y: number;
  respawnTicks: number;
}

export interface CoinPickupRespawnEvent {
  type: 'coin_pickup_respawn';
  tick: number;
  pickupId: string;
  kind: 'center' | 'wing';
  coins: number;
  tile: TileCoord;
  x: number;
  y: number;
}

export interface CoinDropSpawnEvent {
  type: 'coin_drop_spawn';
  tick: number;
  pickupId: string;
  victimId: string;
  killerId: string | null;
  eligibleTeam: TeamId;
  coins: number;
  tile: TileCoord;
  x: number;
  y: number;
  despawnTicks: number;
}

export interface CoinDropDespawnEvent {
  type: 'coin_drop_despawn';
  tick: number;
  pickupId: string;
  coins: number;
  tile: TileCoord;
  x: number;
  y: number;
}

export interface MatchOvertimeStartEvent {
  type: 'match_overtime_start';
  tick: number;
  overtimeTicks: number;
  teamKills: Record<TeamId, number>;
}

export interface MatchEndEvent {
  type: 'match_end';
  tick: number;
  winner: TeamId | 'draw';
  reason: Exclude<MatchEndReason, 'none'>;
  teamKills: Record<TeamId, number>;
  elapsedTicks: number;
  overtime: boolean;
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
  | SkillCastDeniedEvent
  | ItemUseStartEvent
  | ItemUseCompleteEvent
  | ItemUseDeniedEvent
  | ProjectileSpawnEvent
  | ProjectileHitEvent
  | ProjectileDestroyEvent
  | ProjectileDeflectEvent
  | ShurikenJamEvent
  | ShurikenMisfireEvent
  | StepCancelQueuedEvent
  | StepCancelStartEvent
  | StepCancelSecondActionEvent
  | StepCancelRepelEvent
  | StepCancelSnapbackEvent
  | CoinPickupCollectedEvent
  | CoinPickupRespawnEvent
  | CoinDropSpawnEvent
  | CoinDropDespawnEvent
  | MatchOvertimeStartEvent
  | MatchEndEvent;

export interface SpawnFighterParams {
  id: string;
  team: TeamId;
  tile?: TileCoord;
  x?: number;
  y?: number;
  facing?: Direction4;
  weaponId?: WeaponId;
  skillSlots?: SkillId[];
  /** Custom pre-match item loadout (validated against items.maxSlots / maxBagCount / maxLoadoutPoints; defaults to items.defaultLoadout). */
  itemLoadout?: readonly ItemLoadoutEntry[];
  hp?: number;
  sp?: number;
  soul?: number;
  coins?: number;
  infiniteSpTicks?: number;
  invulnerableTicks?: number;
  steelBuffTicks?: number;
}

export interface MatchRulesOverride {
  targetKills?: number;
  timeLimitSeconds?: number;
  overtimeLimitSeconds?: number;
}

export interface SimulationWorldOptions {
  /** Deterministic uint32 seed for random respawn & procedural rolls. */
  rngSeed?: number;
  /** Match rule mode ('sandbox' = endless freeplay/1v1; 'tdm_3v3' = 15 kills / 240s / 60s sudden-death OT). Default: 'sandbox'. */
  matchMode?: MatchMode;
  /** Optional match rule overrides (primarily for testing or custom rulesets). */
  matchRulesOverride?: MatchRulesOverride;
}

export interface WorldSnapshot {
  tick: number;
  tickRate: number;
  mapId: string;
  initialRngSeed: number;
  rngState: number;
  coinCostEnabled: boolean;
  nextProjectileSeq: number;
  nextCoinDropSeq: number;
  teamKills: Record<TeamId, number>;
  match: MatchState;
  fighters: FighterState[];
  projectiles: ProjectileState[];
  coinPickups: CoinPickupState[];
  events: WorldEvent[];
}

export const IDLE_FIGHTER_INPUT: Readonly<FighterInput> = Object.freeze({
  moveCommand: null,
  holdInDeadzone: false,
  facingOverride: null,
  attackCommand: false,
  weaponSwitch: null,
  skillSlotCommand: null,
  itemSlotCommand: null,
  shurikenThrowDir: null,
});
