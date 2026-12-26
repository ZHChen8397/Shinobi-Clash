import { describe, expect, it } from 'vitest';
import {
  getWeaponCadenceTicks,
  loadDefaultGameConfig,
  validateBalanceConfig,
  validateBotAiConfig,
  validateGameConfig,
  validateMapConfig,
  validateSkillsConfig,
  validateWeaponsConfig,
} from '../src/index.js';

describe('[S0.1] shared-sim — 資料驅動設定與驗證', () => {
  it('載入預設 data/*.json 設定檔：應全部通過驗證且符合 30Hz 規格', () => {
    const config = loadDefaultGameConfig();

    expect(validateGameConfig(config)).toEqual([]);
    expect(config.balance.tickRate).toBe(30);
    expect(config.balance.fighter.dashDurationTicks).toBeGreaterThan(0);
    expect(config.balance.fighter.moveSpCostPerTile).toBeGreaterThan(0);
    expect(config.balance.fighter.dragDeadzoneTiles).toBeGreaterThanOrEqual(
      config.balance.fighter.collisionRadiusTiles,
    );
    expect(config.balance.fighter.dragStartRadiusTiles).toBeGreaterThanOrEqual(
      config.balance.fighter.dragDeadzoneTiles,
    );
    expect(config.balance.fighter.zeroSpMoveFactor).toBe(0);
    expect(config.skills.coinShuriken.knockbackTiles).toBe(0);
  });

  it('比對苦無與太刀數值：應維持貼身 1 格快攻 vs 廣域 3 格橫掃且單體 DPS 與單發傷互補平衡', () => {
    const { balance, weapons } = loadDefaultGameConfig();
    const tickSec = 1 / balance.tickRate;

    const kunaiCycleSec = getWeaponCadenceTicks(weapons.kunai) * tickSec;
    const katanaCycleSec = getWeaponCadenceTicks(weapons.katana) * tickSec;

    const kunaiDps = weapons.kunai.damage / kunaiCycleSec;
    const katanaDps = weapons.katana.damage / katanaCycleSec;

    expect(weapons.kunai.hitCells).toHaveLength(1);
    expect(weapons.katana.hitCells).toHaveLength(3);
    expect(weapons.katana.widthTiles).toBeGreaterThan(weapons.kunai.widthTiles);
    expect(weapons.katana.damage).toBeGreaterThan(weapons.kunai.damage);
    expect(weapons.kunai.startupTicks).toBeLessThan(weapons.katana.startupTicks);
    // 1-tile Kunai maintains equal or slightly higher single-target DPS than 3-tile wide Katana within a fair margin
    expect(kunaiDps).toBeGreaterThanOrEqual(katanaDps - 3);
    expect(kunaiDps - katanaDps).toBeLessThanOrEqual(12);
  });

  it('驗證 arena_01 地圖設定：應完全對稱、外框封閉且點位皆位於空地', () => {
    const { map } = loadDefaultGameConfig();

    expect(validateMapConfig(map)).toEqual([]);
    expect(map.width).toBe(21);
    expect(map.height).toBe(15);
    expect(map.spawns.red).toHaveLength(3);
    expect(map.spawns.blue).toHaveLength(3);
    expect(map.coinPickups.some((p) => p.kind === 'center')).toBe(true);
    expect(map.coinPickups.filter((p) => p.kind === 'wing')).toHaveLength(2);
  });

  it('傳入異常設定（非 30Hz／非整數 Tick／錢鏢擊退／不對稱地圖）：應全部回傳驗證錯誤', () => {
    const config = loadDefaultGameConfig();

    const badBalance = structuredClone(config.balance);
    badBalance.tickRate = 60;
    expect(validateBalanceConfig(badBalance).length).toBeGreaterThan(0);

    const badDragStart = structuredClone(config.balance);
    badDragStart.fighter.dragStartRadiusTiles = 0.2;
    expect(validateBalanceConfig(badDragStart).length).toBeGreaterThan(0);

    const badDashDuration = structuredClone(config.balance);
    badDashDuration.fighter.dashDurationTicks = 0;
    expect(validateBalanceConfig(badDashDuration).length).toBeGreaterThan(0);

    const badCharge = structuredClone(config.balance);
    badCharge.charge.spRegenPerSec = 0;
    expect(validateBalanceConfig(badCharge).length).toBeGreaterThan(0);

    const badSoulGain = structuredClone(config.balance);
    badSoulGain.fighter.soulGainPerDamage = -1;
    expect(validateBalanceConfig(badSoulGain).length).toBeGreaterThan(0);

    const badDashCollision = structuredClone(config.balance);
    badDashCollision.dashCollision.damage = 0;
    expect(validateBalanceConfig(badDashCollision).length).toBeGreaterThan(0);

    const badClashWindow = structuredClone(config.balance);
    badClashWindow.dashCollision.clashWindowTicks = 10;
    expect(validateBalanceConfig(badClashWindow).length).toBeGreaterThan(0);

    const badWeapons = structuredClone(config.weapons);
    badWeapons.kunai.startupTicks = 2.5;
    expect(validateWeaponsConfig(badWeapons).length).toBeGreaterThan(0);

    const badWeaponCooldown = structuredClone(config.weapons);
    badWeaponCooldown.kunai.cooldownTicks = -1;
    expect(validateWeaponsConfig(badWeaponCooldown).length).toBeGreaterThan(0);

    const badWeaponCancel = structuredClone(config.weapons);
    badWeaponCancel.kunai.stepCancelWindowTicks = badWeaponCancel.kunai.recoveryTicks + 1;
    expect(validateWeaponsConfig(badWeaponCancel).length).toBeGreaterThan(0);

    const badWeaponCells = structuredClone(config.weapons);
    badWeaponCells.kunai.hitCells = [];
    expect(validateWeaponsConfig(badWeaponCells).length).toBeGreaterThan(0);

    const badWeaponCombat = structuredClone(config.balance);
    badWeaponCombat.weaponCombat.backstabMultiplier = 0.5;
    expect(validateBalanceConfig(badWeaponCombat).length).toBeGreaterThan(0);

    const badDeflectSpeed = structuredClone(config.balance);
    badDeflectSpeed.weaponCombat.deflectSpeedMultiplier = 0.1;
    expect(validateBalanceConfig(badDeflectSpeed).length).toBeGreaterThan(0);

    const badStepCancelGap = structuredClone(config.balance);
    badStepCancelGap.stepCancel.linkGapTicks = 0;
    expect(validateBalanceConfig(badStepCancelGap).length).toBeGreaterThan(0);

    const badStepCancelLand = structuredClone(config.balance);
    badStepCancelLand.stepCancel.landingVulnerableTicks = 0;
    expect(validateBalanceConfig(badStepCancelLand).length).toBeGreaterThan(0);

    const badShurikenReturn = structuredClone(config.balance);
    badShurikenReturn.stepCancel.shurikenReturnDurationTicks = 0;
    expect(validateBalanceConfig(badShurikenReturn).length).toBeGreaterThan(0);

    const badEconomyRadius = structuredClone(config.balance);
    badEconomyRadius.economy.pickupRadiusTiles = 0.6;
    expect(validateBalanceConfig(badEconomyRadius).length).toBeGreaterThan(0);

    const badEconomyDespawn = structuredClone(config.balance);
    badEconomyDespawn.economy.killDropDespawnTicks = 0;
    expect(validateBalanceConfig(badEconomyDespawn).length).toBeGreaterThan(0);

    const badSkills = structuredClone(config.skills);
    badSkills.coinShuriken.knockbackTiles = 1;
    expect(validateSkillsConfig(badSkills).length).toBeGreaterThan(0);

    const badShurikenJam = structuredClone(config.skills);
    badShurikenJam.coinShuriken.misfireMaxStrikes = 1;
    expect(validateSkillsConfig(badShurikenJam).length).toBeGreaterThan(0);

    const badMap = structuredClone(config.map);
    badMap.rows[2] = '#..#..#.......#.....#';
    expect(validateMapConfig(badMap).length).toBeGreaterThan(0);

    const badBotAi = structuredClone(config.botAi);
    badBotAi.difficulties.easy.decisionIntervalTicks = 1;
    badBotAi.difficulties.hard.decisionIntervalTicks = 10;
    expect(validateBotAiConfig(badBotAi).length).toBeGreaterThan(0);
  });
});
