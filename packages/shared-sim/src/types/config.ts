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
  stepCancel: {
    windowTicks: number;
    slideDurationTicks: number;
    slideSpeedTilesPerSec: number;
  };
  economy: {
    coinCostEnabled: boolean;
    startingCoins: number;
    respawnMinCoins: number;
    killDropCoins: number;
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

export interface WeaponConfig {
  id: WeaponId;
  name: string;
  role: string;
  rangeTiles: number;
  widthTiles: number;
  startupTicks: number;
  activeTicks: number;
  recoveryTicks: number;
  damage: number;
  spCost: number;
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
  durationTicks: number;
  damageReduction: number;
}

export interface CoinShurikenSkillConfig extends BaseSkillConfig {
  id: 'coinShuriken';
  type: 'projectile';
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
