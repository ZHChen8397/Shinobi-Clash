import type {
  ArenaMapConfig,
  BalanceConfig,
  BotAiConfig,
  BotDifficulty,
  GameConfigBundle,
  ItemsConfig,
  SkillsConfigMap,
  TileCoord,
  WeaponsConfigMap,
} from '../types/config.js';
import { validateItemLoadout } from '../sim/items.js';

function isPositiveInt(n: number): boolean {
  return Number.isInteger(n) && n > 0;
}

function isNonNegativeInt(n: number): boolean {
  return Number.isInteger(n) && n >= 0;
}

function isWalkable(map: ArenaMapConfig, coord: TileCoord): boolean {
  if (!Number.isInteger(coord.x) || !Number.isInteger(coord.y)) return false;
  if (coord.x < 0 || coord.x >= map.width || coord.y < 0 || coord.y >= map.height) return false;
  const row = map.rows[coord.y];
  return row !== undefined && row[coord.x] === '.';
}

export function validateBalanceConfig(balance: BalanceConfig): string[] {
  const errors: string[] = [];

  if (balance.tickRate !== 30) {
    errors.push(`tickRate 必須為 30Hz，目前為 ${balance.tickRate}`);
  }
  if (balance.fighter.maxHp <= 0 || balance.fighter.maxSp <= 0 || balance.fighter.maxSoul <= 0) {
    errors.push('fighter maxHp/maxSp/maxSoul 必須大於 0');
  }
  if (balance.fighter.collisionRadiusTiles <= 0 || balance.fighter.collisionRadiusTiles >= 0.5) {
    errors.push('fighter collisionRadiusTiles 必須介於 (0, 0.5) 之間以免卡格');
  }
  if (
    balance.fighter.dragDeadzoneTiles < balance.fighter.collisionRadiusTiles ||
    balance.fighter.dragDeadzoneTiles >= 2
  ) {
    errors.push('fighter dragDeadzoneTiles 必須大於等於碰撞半徑且小於 2 格');
  }
  if (
    balance.fighter.dragStartRadiusTiles < balance.fighter.dragDeadzoneTiles ||
    balance.fighter.dragStartRadiusTiles > 2.5
  ) {
    errors.push('fighter dragStartRadiusTiles 必須大於等於死區半徑且不大於 2.5 格');
  }
  if (!isPositiveInt(balance.fighter.dashDurationTicks) || balance.fighter.dashDurationTicks > 30) {
    errors.push('fighter dashDurationTicks 必須為 1~30 之間的正整數 Tick');
  }
  if (balance.fighter.moveSpCostPerTile <= 0) {
    errors.push('必須符合原版移動即耗技（moveSpCostPerTile > 0）');
  }
  if (!isPositiveInt(balance.fighter.sacredWaterMinTiles) || balance.fighter.sacredWaterMinTiles > 12) {
    errors.push('fighter.sacredWaterMinTiles 必須為 1~12 之間的正整數格數');
  }
  if (balance.fighter.zeroSpMoveFactor < 0 || balance.fighter.zeroSpMoveFactor > 1) {
    errors.push('zeroSpMoveFactor 必須介於 0 與 1 之間');
  }
  if (balance.fighter.lowSpWarningRatio <= 0 || balance.fighter.lowSpWarningRatio >= 1) {
    errors.push('lowSpWarningRatio 必須介於 (0, 1) 之間');
  }
  if (balance.fighter.soulGainPerDamage < 0) {
    errors.push('fighter.soulGainPerDamage 不可為負數');
  }
  if (!isPositiveInt(balance.charge.startupTicks) || !isPositiveInt(balance.charge.breakStaggerTicks)) {
    errors.push('charge.startupTicks 與 breakStaggerTicks 必須為正整數 Tick');
  }
  if (
    balance.charge.spRegenPerSec <= 0 ||
    balance.charge.breakExtraSpPenalty < 0
  ) {
    errors.push('charge.spRegenPerSec 必須大於 0，breakExtraSpPenalty 不可為負數');
  }
  if (
    balance.dashCollision.damage <= 0 ||
    !isPositiveInt(balance.dashCollision.vanishRespawnTicks) ||
    !isNonNegativeInt(balance.dashCollision.clashWindowTicks) ||
    balance.dashCollision.clashWindowTicks > 6 ||
    !isPositiveInt(balance.dashCollision.clashBounceTiles) ||
    !isPositiveInt(balance.dashCollision.clashBounceDurationTicks) ||
    balance.dashCollision.respawnMinEnemyDistTiles < 0 ||
    !isNonNegativeInt(balance.dashCollision.respawnInvulnerableTicks)
  ) {
    errors.push('dashCollision 參數不合法（傷害、重生/彈回 Tick 須為正數，互撞視窗須為 0~6 整數 Tick）');
  }
  if (
    !isPositiveInt(balance.weaponCombat.interceptKnockbackTiles) ||
    balance.weaponCombat.interceptKnockbackTiles > 4 ||
    !isNonNegativeInt(balance.weaponCombat.interceptKnockbackDurationTicks) ||
    balance.weaponCombat.interceptKnockbackDurationTicks > balance.weaponCombat.interceptStaggerTicks ||
    !isPositiveInt(balance.weaponCombat.interceptStaggerTicks) ||
    balance.weaponCombat.interceptStaggerTicks > 30 ||
    !Number.isFinite(balance.weaponCombat.backstabMultiplier) ||
    balance.weaponCombat.backstabMultiplier < 1 ||
    balance.weaponCombat.backstabMultiplier > 3 ||
    !Number.isFinite(balance.weaponCombat.deflectSpeedMultiplier) ||
    balance.weaponCombat.deflectSpeedMultiplier < 0.5 ||
    balance.weaponCombat.deflectSpeedMultiplier > 2.5
  ) {
    errors.push('weaponCombat 參數不合法（interceptKnockbackTiles 須為 1~4 格、彈退時長不得大於截停僵直、interceptStaggerTicks 須為 1~30 整數 Tick，backstabMultiplier 須介於 1~3，deflectSpeedMultiplier 須介於 0.5~2.5）');
  }
  if (
    !isPositiveInt(balance.stepCancel.windowTicks) ||
    !isPositiveInt(balance.stepCancel.linkGapTicks) ||
    balance.stepCancel.linkGapTicks > 15 ||
    !isPositiveInt(balance.stepCancel.slideDurationTicks) ||
    balance.stepCancel.slideDurationTicks > 30 ||
    !isPositiveInt(balance.stepCancel.landingVulnerableTicks) ||
    balance.stepCancel.landingVulnerableTicks > 15 ||
    !isPositiveInt(balance.stepCancel.shurikenReturnDurationTicks) ||
    balance.stepCancel.shurikenReturnDurationTicks > 15
  ) {
    errors.push('stepCancel 參數不合法（windowTicks / linkGapTicks / slideDurationTicks / landingVulnerableTicks / shurikenReturnDurationTicks 須為合法正整數 Tick）');
  }
  if (
    !isNonNegativeInt(balance.economy.startingCoins) ||
    !isNonNegativeInt(balance.economy.respawnMinCoins) ||
    !isNonNegativeInt(balance.economy.killDropCoins) ||
    !isNonNegativeInt(balance.economy.centerPickupCoins) ||
    !isNonNegativeInt(balance.economy.wingPickupCoins) ||
    !isPositiveInt(balance.economy.killDropDespawnTicks) ||
    !isPositiveInt(balance.economy.centerPickupRespawnTicks) ||
    !isPositiveInt(balance.economy.wingPickupRespawnTicks) ||
    !Number.isFinite(balance.economy.pickupRadiusTiles) ||
    balance.economy.pickupRadiusTiles <= 0 ||
    balance.economy.pickupRadiusTiles >= 0.5
  ) {
    errors.push('economy 參數不合法（金幣數值須為非負整數、刷新/消失時間須為正整數 Tick、拾取半徑須介於 (0, 0.5)）');
  }
  if (
    !isPositiveInt(balance.match.targetKills) ||
    !isPositiveInt(balance.match.timeLimitSeconds) ||
    !isPositiveInt(balance.match.overtimeLimitSeconds) ||
    !isPositiveInt(balance.match.respawnTicks)
  ) {
    errors.push('match.targetKills / timeLimitSeconds / overtimeLimitSeconds / respawnTicks 必須為正整數');
  }

  return errors;
}

export function validateWeaponsConfig(weapons: WeaponsConfigMap): string[] {
  const errors: string[] = [];
  for (const [key, weapon] of Object.entries(weapons)) {
    if (weapon.id !== key) {
      errors.push(`武器 key(${key}) 與 id(${weapon.id}) 不一致`);
    }
    if (
      !isPositiveInt(weapon.startupTicks) ||
      !isPositiveInt(weapon.activeTicks) ||
      !isPositiveInt(weapon.recoveryTicks) ||
      !isNonNegativeInt(weapon.cooldownTicks)
    ) {
      errors.push(`武器 ${key} 的前搖/判定/後搖必須為正整數 Tick，且冷卻必須為非負整數 Tick`);
    }
    if (weapon.rangeTiles <= 0 || weapon.widthTiles <= 0 || weapon.damage <= 0 || weapon.spCost < 0) {
      errors.push(`武器 ${key} 的範圍/傷害/耗技數值不合法`);
    }
    if (
      !isNonNegativeInt(weapon.stepCancelWindowTicks) ||
      weapon.stepCancelWindowTicks > weapon.recoveryTicks
    ) {
      errors.push(`武器 ${key} 的 stepCancelWindowTicks 必須為 0 至 recoveryTicks 之間的整數`);
    }
    if (!Array.isArray(weapon.hitCells) || weapon.hitCells.length === 0) {
      errors.push(`武器 ${key} 必須至少定義 1 個 hitCells 攻擊格位`);
    } else {
      const seen = new Set<string>();
      for (const cell of weapon.hitCells) {
        if (!isPositiveInt(cell.forward) || !Number.isInteger(cell.lateral)) {
          errors.push(`武器 ${key} 的 hitCells 必須為正整數 forward 與整數 lateral`);
        }
        const cellKey = `${cell.forward},${cell.lateral}`;
        if (seen.has(cellKey)) {
          errors.push(`武器 ${key} 的 hitCells 含有重複格位 (${cellKey})`);
        }
        seen.add(cellKey);
      }
    }
  }
  if (
    weapons.katana.widthTiles <= weapons.kunai.widthTiles ||
    weapons.katana.hitCells.length <= weapons.kunai.hitCells.length
  ) {
    errors.push('太刀橫掃寬度與攻擊格數必須大於苦無以維持立回差異');
  }
  if (weapons.kunai.startupTicks >= weapons.katana.startupTicks) {
    errors.push('苦無前搖必須快於太刀以維持快攻定位');
  }
  return errors;
}

export function validateSkillsConfig(skills: SkillsConfigMap): string[] {
  const errors: string[] = [];
  const { steel, coinShuriken } = skills;

  if (
    !isPositiveInt(steel.startupTicks) ||
    !isPositiveInt(steel.durationTicks) ||
    !isNonNegativeInt(steel.cooldownTicks) ||
    !isNonNegativeInt(steel.recoveryGapTicks) ||
    steel.recoveryGapTicks > 30
  ) {
    errors.push('鋼鐵的起手/持續必須為正整數 Tick，冷卻與收招破綻必須為非負整數 Tick（破綻 ≤ 30T）');
  }
  if (!Number.isFinite(steel.spCost) || steel.spCost < 0) {
    errors.push('鋼鐵的耗技數值不可為負數');
  }
  if (steel.damageReduction <= 0 || steel.damageReduction >= 1) {
    errors.push('鋼鐵減傷比例必須介於 (0, 1)');
  }

  if (
    !isPositiveInt(coinShuriken.startupTicks) ||
    !isNonNegativeInt(coinShuriken.maxHoldTicks) ||
    coinShuriken.maxHoldTicks > 600 ||
    !isPositiveInt(coinShuriken.recoveryGapTicks) ||
    coinShuriken.recoveryGapTicks > 30 ||
    !isNonNegativeInt(coinShuriken.cooldownTicks) ||
    !Number.isFinite(coinShuriken.spCost) ||
    coinShuriken.spCost < 0 ||
    !isNonNegativeInt(coinShuriken.coinCost)
  ) {
    errors.push('錢鏢的起手/持鏢上限(≥0，0=無限)/收招破綻/冷卻/耗技/金幣消耗不合法');
  }
  if (
    !isNonNegativeInt(coinShuriken.jamPenaltyTicks) ||
    coinShuriken.jamPenaltyTicks > 30 ||
    !isPositiveInt(coinShuriken.misfireMaxStrikes) ||
    coinShuriken.misfireMaxStrikes < 2 ||
    !Number.isFinite(coinShuriken.misfireSelfDamage) ||
    coinShuriken.misfireSelfDamage < 0 ||
    !isPositiveInt(coinShuriken.misfireStaggerTicks) ||
    coinShuriken.misfireStaggerTicks > 60
  ) {
    errors.push('錢鏢防巨集卡拍延遲與失手自爆參數不合法');
  }
  if (coinShuriken.knockbackTiles !== 0) {
    errors.push(`規格鎖定錢鏢命中無擊退（knockbackTiles 必須為 0），目前為 ${coinShuriken.knockbackTiles}`);
  }
  if (
    !Number.isFinite(coinShuriken.rangeTiles) ||
    coinShuriken.rangeTiles < 0 ||
    coinShuriken.speedTilesPerSec <= 0 ||
    coinShuriken.projectileRadiusTiles <= 0 ||
    coinShuriken.projectileRadiusTiles >= 0.5 ||
    coinShuriken.damage <= 0
  ) {
    errors.push('錢鏢射程(≥0，0=整條直線)/速度/半徑/傷害必須合法（半徑須小於 0.5 格）');
  }

  return errors;
}

export function validateItemsConfig(items: ItemsConfig): string[] {
  const errors: string[] = [];

  if (!isPositiveInt(items.maxSlots) || items.maxSlots > 8) {
    errors.push('items.maxSlots 必須為 1~8 之間的正整數');
  }
  if (!isPositiveInt(items.maxBagCount) || items.maxBagCount > 30) {
    errors.push('items.maxBagCount 必須為 1~30 之間的正整數');
  }
  if (!isPositiveInt(items.maxLoadoutPoints)) {
    errors.push('items.maxLoadoutPoints 必須為正整數');
  }
  if (!isNonNegativeInt(items.sharedCooldownTicks) || items.sharedCooldownTicks > 180) {
    errors.push('items.sharedCooldownTicks 必須為 0~180 之間的整數 Tick');
  }
  if (!isNonNegativeInt(items.postStepCancelMaxMoves) || items.postStepCancelMaxMoves > 4) {
    errors.push('items.postStepCancelMaxMoves 必須為 0~4 之間的整數');
  }

  for (const [key, item] of Object.entries(items.catalog)) {
    if (item.id !== key) {
      errors.push(`道具 key(${key}) 與 id(${item.id}) 不一致`);
    }
    if (!isPositiveInt(item.loadoutPoints)) {
      errors.push(`道具 ${key} 的 loadoutPoints 必須為正整數`);
    }
    if (
      !isPositiveInt(item.startupTicks) ||
      item.startupTicks > 30 ||
      !isNonNegativeInt(item.recoveryGapTicks) ||
      item.recoveryGapTicks > 30
    ) {
      errors.push(`道具 ${key} 的起手/收招空隙 Tick 不合法`);
    }
    if (!Number.isFinite(item.spCost) || item.spCost < 0) {
      errors.push(`道具 ${key} 的 spCost 不可為負數`);
    }
    if (item.effectType === 'heal_hp' && item.healAmount <= 0) {
      errors.push(`回復類道具 ${key} 的 healAmount 必須大於 0`);
    }
    if (item.effectType === 'sacred_water' && !isPositiveInt(item.durationTicks)) {
      errors.push(`神水類道具 ${key} 的 durationTicks 必須為正整數 Tick`);
    }
  }

  const loadoutCheck = validateItemLoadout(items.defaultLoadout, items);
  if (!loadoutCheck.ok) {
    errors.push(...loadoutCheck.errors.map((e) => `預設道具配裝錯誤：${e}`));
  }

  return errors;
}

export function validateMapConfig(map: ArenaMapConfig): string[] {
  const errors: string[] = [];

  if (!isPositiveInt(map.width) || !isPositiveInt(map.height) || !isPositiveInt(map.tileSizePx)) {
    errors.push('地圖寬高與 tileSizePx 必須為正整數');
    return errors;
  }
  if (map.rows.length !== map.height) {
    errors.push(`地圖列數(${map.rows.length}) 與 height(${map.height}) 不符`);
    return errors;
  }

  for (let y = 0; y < map.height; y += 1) {
    const row = map.rows[y] ?? '';
    if (row.length !== map.width) {
      errors.push(`第 ${y} 列長度(${row.length}) 與 width(${map.width}) 不符`);
      continue;
    }
    for (let x = 0; x < map.width; x += 1) {
      const ch = row[x];
      if (ch !== '.' && ch !== '#') {
        errors.push(`地圖 (${x}, ${y}) 包含未知字元 "${ch}"`);
      }
      const isBorder = x === 0 || y === 0 || x === map.width - 1 || y === map.height - 1;
      if (isBorder && ch !== '#') {
        errors.push(`地圖外框 (${x}, ${y}) 必須為封閉掩體 "#"`);
      }
      const mirrorX = map.width - 1 - x;
      if (row[mirrorX] !== ch) {
        errors.push(`地圖未左右對稱：(${x}, ${y}) 與 (${mirrorX}, ${y}) 不一致`);
      }
    }
    const mirrorRow = map.rows[map.height - 1 - y];
    if (mirrorRow !== row) {
      errors.push(`地圖未上下對稱：第 ${y} 列與第 ${map.height - 1 - y} 列不一致`);
    }
  }

  if (map.spawns.red.length !== 3 || map.spawns.blue.length !== 3) {
    errors.push('3v3 地圖紅藍雙方必須各有 3 個出生點');
  }

  const occupied = new Set<string>();
  const checkPoint = (label: string, coord: TileCoord) => {
    if (!isWalkable(map, coord)) {
      errors.push(`${label} (${coord.x}, ${coord.y}) 不在可行走空地上`);
    }
    const key = `${coord.x},${coord.y}`;
    if (occupied.has(key)) {
      errors.push(`${label} (${coord.x}, ${coord.y}) 與其他點位重疊`);
    }
    occupied.add(key);
  };

  map.spawns.red.forEach((coord, idx) => {
    checkPoint(`紅隊出生點 #${idx}`, coord);
    const blue = map.spawns.blue[idx];
    if (blue && (blue.x !== map.width - 1 - coord.x || blue.y !== coord.y)) {
      errors.push(`紅藍出生點 #${idx} 未左右鏡像對稱`);
    }
  });
  map.spawns.blue.forEach((coord, idx) => checkPoint(`藍隊出生點 #${idx}`, coord));
  map.coinPickups.forEach((pickup) => checkPoint(`金幣刷新點 ${pickup.id}`, pickup));

  return errors;
}

export function validateBotAiConfig(botAi: BotAiConfig): string[] {
  const errors: string[] = [];
  const requiredDifficulties: readonly BotDifficulty[] = ['easy', 'normal', 'hard'];

  if (!requiredDifficulties.includes(botAi.defaultDifficulty)) {
    errors.push(`botAi.defaultDifficulty(${String(botAi.defaultDifficulty)}) 必須為 easy / normal / hard`);
  }

  for (const diff of requiredDifficulties) {
    const profile = botAi.difficulties[diff];
    if (!profile) {
      errors.push(`botAi.difficulties 缺少難度設定：${diff}`);
      continue;
    }
    if (profile.id !== diff) {
      errors.push(`botAi 難度 key(${diff}) 與 id(${profile.id}) 不一致`);
    }
    if (!isPositiveInt(profile.decisionIntervalTicks) || profile.decisionIntervalTicks > 60) {
      errors.push(`botAi.${diff}.decisionIntervalTicks 必須為 1~60 之間的整數 Tick`);
    }
    if (!isNonNegativeInt(profile.reactionDelayTicks) || profile.reactionDelayTicks > 30) {
      errors.push(`botAi.${diff}.reactionDelayTicks 必須為 0~30 之間的整數 Tick`);
    }
    if (!isNonNegativeInt(profile.combatCooldownTicks) || profile.combatCooldownTicks > 60) {
      errors.push(`botAi.${diff}.combatCooldownTicks 必須為 0~60 之間的整數 Tick`);
    }
    for (const [probName, val] of [
      ['idleHesitationChance', profile.idleHesitationChance],
      ['deflectAccuracy', profile.deflectAccuracy],
      ['interceptAccuracy', profile.interceptAccuracy],
      ['stepCancelChance', profile.stepCancelChance],
    ] as const) {
      if (!Number.isFinite(val) || val < 0 || val > 1) {
        errors.push(`botAi.${diff}.${probName} 必須介於 [0, 1]`);
      }
    }
    if (
      !Array.isArray(profile.shurikenHoldMixupTicks) ||
      profile.shurikenHoldMixupTicks.length === 0 ||
      profile.shurikenHoldMixupTicks.some((t) => !isNonNegativeInt(t) || t > 90)
    ) {
      errors.push(`botAi.${diff}.shurikenHoldMixupTicks 必須為非空且值介於 0~90 的整數陣列`);
    }
    if (
      !Number.isFinite(profile.criticalHpRatio) ||
      !Number.isFinite(profile.lowHpHealRatio) ||
      profile.criticalHpRatio <= 0 ||
      profile.lowHpHealRatio <= profile.criticalHpRatio ||
      profile.lowHpHealRatio >= 1
    ) {
      errors.push(`botAi.${diff} 補血血線須滿足 0 < criticalHpRatio < lowHpHealRatio < 1`);
    }
    if (
      !Number.isFinite(profile.chargeStartSp) ||
      !Number.isFinite(profile.chargeStopSp) ||
      profile.chargeStartSp < 0 ||
      profile.chargeStopSp <= profile.chargeStartSp ||
      profile.chargeStopSp > 100
    ) {
      errors.push(`botAi.${diff} 集氣門檻須滿足 0 <= chargeStartSp < chargeStopSp <= 100`);
    }
    if (!isPositiveInt(profile.preferredDashMaxTiles) || profile.preferredDashMaxTiles > 20) {
      errors.push(`botAi.${diff}.preferredDashMaxTiles 必須為 1~20 之間的正整數`);
    }
    if (!Number.isFinite(profile.hysteresisBonus) || profile.hysteresisBonus < 0) {
      errors.push(`botAi.${diff}.hysteresisBonus 不可為負數`);
    }
    for (const [wKey, wVal] of Object.entries(profile.utilityWeights)) {
      if (!Number.isFinite(wVal) || wVal < 0 || wVal > 5) {
        errors.push(`botAi.${diff}.utilityWeights.${wKey} 必須介於 [0, 5]`);
      }
    }
  }

  const easy = botAi.difficulties.easy;
  const normal = botAi.difficulties.normal;
  const hard = botAi.difficulties.hard;
  if (easy && normal && hard) {
    if (
      easy.decisionIntervalTicks < normal.decisionIntervalTicks ||
      normal.decisionIntervalTicks < hard.decisionIntervalTicks
    ) {
      errors.push('botAi 三檔難度之 decisionIntervalTicks 須維持 easy >= normal >= hard');
    }
    if (
      easy.reactionDelayTicks < normal.reactionDelayTicks ||
      normal.reactionDelayTicks < hard.reactionDelayTicks
    ) {
      errors.push('botAi 三檔難度之 reactionDelayTicks 須維持 easy >= normal >= hard');
    }
    if (
      easy.deflectAccuracy > normal.deflectAccuracy ||
      normal.deflectAccuracy > hard.deflectAccuracy
    ) {
      errors.push('botAi 三檔難度之 deflectAccuracy 須維持 easy <= normal <= hard');
    }
  }

  return errors;
}

export function validateGameConfig(bundle: GameConfigBundle): string[] {
  return [
    ...validateBalanceConfig(bundle.balance),
    ...validateWeaponsConfig(bundle.weapons),
    ...validateSkillsConfig(bundle.skills),
    ...validateItemsConfig(bundle.items),
    ...validateBotAiConfig(bundle.botAi),
    ...validateMapConfig(bundle.map),
  ];
}
