export type Direction4 = 'N' | 'S' | 'E' | 'W';
export type TeamId = 'red' | 'blue';
export type WeaponId = 'kunai' | 'katana';
export type SkillId = 'steel' | 'coinShuriken';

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

export interface GameConfigBundle {
  balance: BalanceConfig;
  weapons: WeaponsConfigMap;
  skills: SkillsConfigMap;
  map: ArenaMapConfig;
}
