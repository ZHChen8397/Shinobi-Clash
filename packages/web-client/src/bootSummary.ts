import type { GameConfigBundle } from '@shinobi-clash/shared-sim';

export interface BootSummaryItem {
  label: string;
  value: string;
}

export function buildBootSummary(config: GameConfigBundle): BootSummaryItem[] {
  const { balance, weapons, skills, items, botAi, map } = config;
  const itemDesc = items.defaultLoadout
    .map((entry) => {
      const cfg = items.catalog[entry.itemId];
      return `${cfg.name}×${entry.count}(${cfg.loadoutPoints}點)`;
    })
    .join('、');
  const botDesc = (['easy', 'normal', 'hard'] as const)
    .map((diff) => {
      const p = botAi.difficulties[diff];
      return `${p.label}(決策${p.decisionIntervalTicks}T/反應${p.reactionDelayTicks}T/彈反${Math.round(p.deflectAccuracy * 100)}%/忍走${Math.round(p.stepCancelChance * 100)}%)`;
    })
    .join('、');
  return [
    {
      label: '模擬步長 / 版本',
      value: `${balance.tickRate} Hz（${(1000 / balance.tickRate).toFixed(1)} ms/Tick）・v${balance.version}`,
    },
    {
      label: '地圖尺寸與對稱點位',
      value: `${map.name}（${map.width}×${map.height} 格・紅藍各 ${map.spawns.red.length} 出生點・${map.coinPickups.length} 刷幣點）`,
    },
    {
      label: '已載入武器（M1）',
      value: `${weapons.kunai.name}（身前 ${weapons.kunai.hitCells.length} 格 / ${weapons.kunai.damage} 傷 / ${weapons.kunai.spCost} SP）、${weapons.katana.name}（橫掃 ${weapons.katana.hitCells.length} 格 / ${weapons.katana.damage} 傷 / ${weapons.katana.spCost} SP）`,
    },
    {
      label: '已載入忍術與規則',
      value: `${skills.steel.name}（${skills.steel.spCost} SP / ${skills.steel.startupTicks}T 無敵 / ${skills.steel.recoveryGapTicks}T 空隙 / ${(skills.steel.durationTicks / balance.tickRate).toFixed(1)}s 減傷 ${Math.round(skills.steel.damageReduction * 100)}% / ${skills.steel.cooldownTicks === 0 ? '無 CD' : `CD ${(skills.steel.cooldownTicks / balance.tickRate).toFixed(0)}s`}）、${skills.coinShuriken.name}（${skills.coinShuriken.damage} 傷 / ${skills.coinShuriken.coinCost} 幣 / ${skills.coinShuriken.startupTicks}T 無敵擋鏢銷毀 / ${skills.coinShuriken.recoveryGapTicks}T 破綻 / ${skills.coinShuriken.speedTilesPerSec} 格/s 全直線・擊退 ${skills.coinShuriken.knockbackTiles}）`,
    },
    {
      label: '經典道具配裝（S1.5-U1）',
      value: `${itemDesc}（上限 ${items.maxSlots} 槽 / ${items.maxBagCount} 顆 / ${items.maxLoadoutPoints} 點・${items.sharedCooldownTicks}T 共用冷卻・移動 ${balance.fighter.moveSpCostPerTile} SP/格・神水保底 ${balance.fighter.sacredWaterMinTiles} 格）`,
    },
    {
      label: '效用狀態機 Bot AI（S1.5-U2）',
      value: `${botDesc}`,
    },
    {
      label: '本機 3v3 團隊死鬥規則（S1.5-U3）',
      value: `目標 ${balance.match.targetKills} 殺 / 正規 ${balance.match.timeLimitSeconds}s / 同分 ${balance.match.overtimeLimitSeconds}s 驟死延長賽 / 陣亡 ${balance.match.respawnTicks}T 復活（保留 1v1 沙盒切換）`,
    },
  ];
}
