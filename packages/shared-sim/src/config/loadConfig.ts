import balanceJson from '../../../../data/balance.json';
import weaponsJson from '../../../../data/weapons.json';
import skillsJson from '../../../../data/skills.json';
import itemsJson from '../../../../data/items.json';
import botAiJson from '../../../../data/botAi.json';
import arena01Json from '../../../../data/maps/arena_01.json';
import type {
  ArenaMapConfig,
  BalanceConfig,
  BotAiConfig,
  GameConfigBundle,
  ItemsConfig,
  SkillsConfigMap,
  WeaponsConfigMap,
} from '../types/config.js';
import { validateGameConfig } from './validateConfig.js';

export function loadDefaultGameConfig(): GameConfigBundle {
  const bundle: GameConfigBundle = {
    balance: balanceJson as BalanceConfig,
    weapons: weaponsJson as WeaponsConfigMap,
    skills: skillsJson as SkillsConfigMap,
    items: itemsJson as ItemsConfig,
    botAi: botAiJson as BotAiConfig,
    map: arena01Json as ArenaMapConfig,
  };

  const errors = validateGameConfig(bundle);
  if (errors.length > 0) {
    throw new Error(`遊戲設定檔驗證失敗：\n- ${errors.join('\n- ')}`);
  }

  return bundle;
}
