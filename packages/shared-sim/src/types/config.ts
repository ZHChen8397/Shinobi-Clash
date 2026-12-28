export type Direction4 = 'N' | 'S' | 'E' | 'W';
export type TeamId = 'red' | 'blue';
export type WeaponId = 'kunai' | 'katana';
export type SkillId = 'steel' | 'coinShuriken';
export type ItemId = 'dango' | 'onigiri' | 'sacredWater';
export type ItemEffectType = 'heal_hp' | 'sacred_water';
export type BotDifficulty = 'easy' | 'normal' | 'hard';

export interface TileCoord {
  x: number;
  y: number;
}

export interface BalanceConfig {
  version: string;
  tickRate: number;
  fighter: {
    maxHp: number;
    maxSp: number;
    maxSoul: number;
    collisionRadiusTiles: number;
    dragStartRadiusTiles: number;
    dragDeadzoneTiles: number;
    dashDurationTicks: number;
    moveSpCostPerTile: number;
    /** Minimum guaranteed movement tiles per dash while under 神水 (even at 0 SP). */
    sacredWaterMinTiles: number;
    zeroSpMoveFactor: number;
    lowSpWarningRatio: number;
    soulGainPerDamage: number;
  };
  charge: {
    startupTicks: number;
    spRegenPerSec: number;
    breakStaggerTicks: number;
    breakExtraSpPenalty: number;
  };
  dashCollision: {
    damage: number;
    vanishRespawnTicks: number;
    clashWindowTicks: number;
    clashBounceTiles: number;
    clashBounceDurationTicks: number;
    respawnMinEnemyDistTiles: number;
    respawnInvulnerableTicks: number;
  };
  weaponCombat: {
    /** Tiles ahead of the slashing fighter where an intercepted head-on dasher is knocked back (e.g., 2 = outside 1-tile melee range; clamps to 1 against cover). */
    interceptKnockbackTiles: number;
    /** Smooth bounce duration in ticks for the intercept knockback slide (0 = instant snap). */
    interceptKnockbackDurationTicks: number;
    /** Total action-lock stagger ticks applied when a head-on dash is intercepted by an active melee blade (includes knockback bounce ticks). */
    interceptStaggerTicks: number;
    /** Damage multiplier for weapon backstab (`attackDir === target.facing`); set 1.0 to disable. */
    backstabMultiplier: number;
    /** Speed multiplier applied when a weapon deflects an enemy projectile (default 1.0 = keeps original speed). */
    deflectSpeedMultiplier: number;
  };
  stepCancel: {
    /** Grace window in ticks after Action 1 ends to commit a step-cancel move when Action 2 is armed. */
    windowTicks: number;
    /** Mandatory vulnerable ticks in Stage 2 (雙動作銜接空檔) before immune step-cancel transit launches. */
    linkGapTicks: number;
    /** Duration in ticks of Stage 3 immune 4-way step-cancel transit glide. */
    slideDurationTicks: number;
    /** Mandatory vulnerable ticks in Stage 4 (落地短破綻) before Action 2 triggers (or control resumes). */
    landingVulnerableTicks: number;
    /** Deterministic bounce-back duration in ticks to origin tile after Coin Shuriken-related 忍走 (100% return-to-origin). */
    shurikenReturnDurationTicks: number;
    slideSpeedTilesPerSec: number;
  };
  economy: {
    coinCostEnabled: boolean;
    startingCoins: number;
    respawnMinCoins: number;
    killDropCoins: number;
    /** Lifetime in ticks before an uncollected kill-drop coin bag expires and despawns. */
    killDropDespawnTicks: number;
    /** Collision radius in tiles for coin bag pickups (< 0.5 to prevent adjacent-tile false grabs). */
    pickupRadiusTiles: number;
    centerPickupCoins: number;
    centerPickupRespawnTicks: number;
    wingPickupCoins: number;
    wingPickupRespawnTicks: number;
  };
  match: {
    targetKills: number;
    timeLimitSeconds: number;
    overtimeLimitSeconds: number;
    respawnTicks: number;
  };
}

export interface WeaponHitCellOffset {
  /** Tiles strictly ahead along `attackDir` (integer >= 1). */
  forward: number;
  /** Tiles perpendicular to `attackDir` (-1 left wing, 0 center, +1 right wing). */
  lateral: number;
}

export interface WeaponConfig {
  id: WeaponId;
  name: string;
  role: string;
  rangeTiles: number;
  widthTiles: number;
  /** Discrete 4-way grid cells covered by this weapon relative to attacker tile & facing. */
  hitCells: WeaponHitCellOffset[];
  startupTicks: number;
  activeTicks: number;
  /** Short post-swing body recovery lock (movement/turning/charging locked; S1.3 揮刀走 window sits here). */
  recoveryTicks: number;
  /** Post-recovery weapon swing cooldown (free to move/turn/charge/switch, cannot re-swing until 0). */
  cooldownTicks: number;
  damage: number;
  spCost: number;
  /** Refund the swing's spent SP in full on hitting an enemy or deflecting a projectile. */
  spRefundOnHit: boolean;
  /** Whether this weapon supports 揮刀走 step-cancel during recovery (reserved for S1.3). */
  stepCancelable: boolean;
  /** Duration in ticks at the start of recovery during which 揮刀走 step-cancel is open. */
  stepCancelWindowTicks: number;
  canDeflectProjectile: boolean;
}

export type WeaponsConfigMap = Record<WeaponId, WeaponConfig>;

export interface BaseSkillConfig {
  id: SkillId;
  name: string;
  startupTicks: number;
  stepCancelable: boolean;
  spCost: number;
  cooldownTicks: number;
  coinCost: number;
}

export interface SteelSkillConfig extends BaseSkillConfig {
  id: 'steel';
  type: 'buff';
  /** Mandatory vulnerable ticks after cast ends before Steel can re-cast (closes 0-CD infinite invuln & doubles as 忍走 link gap). */
  recoveryGapTicks: number;
  durationTicks: number;
  damageReduction: number;
}

export interface CoinShurikenSkillConfig extends BaseSkillConfig {
  id: 'coinShuriken';
  type: 'projectile';
  /** Maximum ticks a fighter can hold the drawn Coin Shuriken in hand (0 = unlimited hold until manual throw or scatter/kill). */
  maxHoldTicks: number;
  /** Fixed vulnerable post-throw recovery gap in ticks (default 3T = 100ms; no input buffer / no hold-to-repeat). */
  recoveryGapTicks: number;
  /** Extra lockout ticks added when mashing the same coinShuriken key during its recovery gap (0 = no delay extension, keeps clean 6T feel while still counting strikes toward misfire). */
  jamPenaltyTicks: number;
  /** Consecutive same-key premature presses within one lockout round that trigger classic 失手自爆 misfire (default 3). */
  misfireMaxStrikes: number;
  /** Self-damage dealt on classic 失手自爆 misfire (respects active Steel 50% mitigation, grants 0 Soul). */
  misfireSelfDamage: number;
  /** Stagger action-lock ticks applied on 失手自爆 misfire (default 15T = 500ms). */
  misfireStaggerTicks: number;
  /** Maximum travel range in tiles (0 = unlimited straight line until hitting a fighter, invulnerable block, or '#' cover/wall). */
  rangeTiles: number;
  speedTilesPerSec: number;
  projectileRadiusTiles: number;
  damage: number;
  knockbackTiles: number;
}

export interface SkillsConfigMap {
  steel: SteelSkillConfig;
  coinShuriken: CoinShurikenSkillConfig;
}

export interface ItemConfig {
  id: ItemId;
  name: string;
  shortLabel: string;
  effectType: ItemEffectType;
  /** Pre-match loadout point weight (prevents free-loadout degenerate all-onigiri stacking). */
  loadoutPoints: number;
  /** Short invulnerable startup animation in ticks (default 6T = 200ms). */
  startupTicks: number;
  /** Minimum vulnerable recovery gap in ticks if sharedCooldownTicks is ever lowered to 0. */
  recoveryGapTicks: number;
  stepCancelable: boolean;
  spCost: number;
  /** HP restored on completion for `heal_hp` items (dango = 20, onigiri = 60). */
  healAmount: number;
  /** Buff duration in ticks for `sacred_water` (180T = 6.0s free-SP movement scaled by current SP). */
  durationTicks: number;
}

export type ItemsCatalogMap = Record<ItemId, ItemConfig>;

export interface ItemLoadoutEntry {
  itemId: ItemId;
  count: number;
}

export interface ItemsConfig {
  /** Maximum distinct stacked item hotbar slots (5 slots: keys 1-5). */
  maxSlots: number;
  /** Classic 《忍豆風雲2》 total item carry limit across all slots (12 items). */
  maxBagCount: number;
  /** Maximum pre-match loadout point budget across all chosen items (default 19 pts for 5/4/3). */
  maxLoadoutPoints: number;
  /** Shared cooldown in ticks across all item slots after an item finishes (prevents 0-SP invuln spam & infinite item-only relay). */
  sharedCooldownTicks: number;
  /** Whether landing an item as Action 2 of a 忍走 opens a Stage 5 free-move invulnerable L-dash window. */
  allowPostStepCancelLDash: boolean;
  /** Maximum invincible L-dash moves allowed during Stage 5 item post-step-cancel window (default 2). */
  postStepCancelMaxMoves: number;
  defaultLoadout: ItemLoadoutEntry[];
  catalog: ItemsCatalogMap;
}

export interface CoinPickupSpawn {
  id: string;
  kind: 'center' | 'wing';
  x: number;
  y: number;
}

export interface ArenaMapConfig {
  id: string;
  name: string;
  width: number;
  height: number;
  tileSizePx: number;
  legend: {
    '.': 'floor';
    '#': 'cover';
  };
  rows: string[];
  spawns: {
    red: TileCoord[];
    blue: TileCoord[];
  };
  coinPickups: CoinPickupSpawn[];
}

export interface BotUtilityWeightsConfig {
  combatDash: number;
  weaponSlash: number;
  shurikenPoke: number;
  steelBuff: number;
  heal: number;
  sacredWater: number;
  charge: number;
  seekCoin: number;
  retreat: number;
  stepCancel: number;
}

export interface BotDifficultyConfig {
  id: BotDifficulty;
  label: string;
  /** Minimum ticks between full utility re-evaluations (higher = slower human-like decision cadence). */
  decisionIntervalTicks: number;
  /** Minimum ticks after spotting an enemy projectile or dash before triggering a reflex defense. */
  reactionDelayTicks: number;
  /** Extra breathing gap (in ticks) after an offensive action (dash / slash / shuriken) so players can punish openings. */
  combatCooldownTicks: number;
  /** Deterministic probability [0, 1] of briefly hesitating in neutral instead of acting immediately (simulates beginner observation). */
  idleHesitationChance: number;
  /** Deterministic probability [0, 1] of swinging to deflect a detected incoming Coin Shuriken. */
  deflectAccuracy: number;
  /** Deterministic probability [0, 1] of swinging to head-on intercept a detected incoming dash. */
  interceptAccuracy: number;
  /** Deterministic probability [0, 1] of initiating a classic dual-action 忍走 when conditions match. */
  stepCancelChance: number;
  /** Whether the bot may pop Steel invulnerability as a reflex defense against incoming shuriken/dashes. */
  allowReflexSteelBlock: boolean;
  /** Whether the bot may perform instant perpendicular sidestep evasion on reflex threats. */
  allowReflexEvade: boolean;
  /** Whether the bot proactively casts Steel for 50% damage reduction in neutral combat. */
  allowSteelBuff: boolean;
  /** Whether the bot proactively drinks Sacred Water for 0-SP movement. */
  allowSacredWater: boolean;
  /** Candidate hold durations (in ticks) when holding a Coin Shuriken to create timing mixups. */
  shurikenHoldMixupTicks: number[];
  /** HP ratio below which the bot considers using 丸子 / 飯糰. */
  lowHpHealRatio: number;
  /** HP ratio below which healing / retreating becomes critical priority. */
  criticalHpRatio: number;
  /** SP level below which the bot wants to hold deadzone and charge. */
  chargeStartSp: number;
  /** SP level at which the bot exits charging (hysteresis prevents rapid charge flicker). */
  chargeStopSp: number;
  /** SP level at or below which 神水 becomes attractive during combat pressure. */
  sacredWaterSpThreshold: number;
  /** Minimum SP required before casting standalone Steel for neutral engagement. */
  steelEngageSpMin: number;
  /** Coin count below which seeking map coin bags / kill drops gains strong urgency. */
  coinSeekThreshold: number;
  /** Soft cap on single non-lethal chase dash tiles so bots keep emergency SP reserves. */
  preferredDashMaxTiles: number;
  /** Score bonus given to the current active utility state to prevent tick-to-tick oscillation. */
  hysteresisBonus: number;
  utilityWeights: BotUtilityWeightsConfig;
}

export interface BotAiConfig {
  version: string;
  defaultDifficulty: BotDifficulty;
  difficulties: Record<BotDifficulty, BotDifficultyConfig>;
}

export interface GameConfigBundle {
  balance: BalanceConfig;
  weapons: WeaponsConfigMap;
  skills: SkillsConfigMap;
  items: ItemsConfig;
  botAi: BotAiConfig;
  map: ArenaMapConfig;
}
