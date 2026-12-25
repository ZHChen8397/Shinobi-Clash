import { describe, expect, it } from 'vitest';
import {
  loadDefaultGameConfig,
  validateBalanceConfig,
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

  it('比對苦無與太刀數值：應維持快攻短距 vs 均衡長距且理論 DPS 接近公平', () => {
    const { balance, weapons } = loadDefaultGameConfig();
    const tickSec = 1 / balance.tickRate;

    const kunaiCycleSec = (weapons.kunai.startupTicks + weapons.kunai.activeTicks + weapons.kunai.recoveryTicks) * tickSec;
    const katanaCycleSec = (weapons.katana.startupTicks + weapons.katana.activeTicks + weapons.katana.recoveryTicks) * tickSec;

    const kunaiDps = weapons.kunai.damage / kunaiCycleSec;
    const katanaDps = weapons.katana.damage / katanaCycleSec;

    expect(weapons.katana.rangeTiles).toBeGreaterThan(weapons.kunai.rangeTiles);
    expect(weapons.kunai.startupTicks).toBeLessThan(weapons.katana.startupTicks);
    expect(Math.abs(kunaiDps - katanaDps)).toBeLessThan(3);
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

    const badSkills = structuredClone(config.skills);
    badSkills.coinShuriken.knockbackTiles = 1;
    expect(validateSkillsConfig(badSkills).length).toBeGreaterThan(0);

    const badMap = structuredClone(config.map);
    badMap.rows[2] = '#..#..#.......#.....#';
    expect(validateMapConfig(badMap).length).toBeGreaterThan(0);
  });
});
