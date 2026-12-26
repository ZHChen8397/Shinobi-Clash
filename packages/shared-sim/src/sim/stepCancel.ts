import type {
  Direction4,
  ItemId,
  ItemsConfig,
  SkillId,
  SkillsConfigMap,
  WeaponsConfigMap,
} from '../types/config.js';
import type { FighterState, QueuedSecondAction, StepCancelComboKind } from '../types/sim.js';
import { canAffordSkillCoins, computeSkillCoinCost } from './coinShuriken.js';
import { canAffordItemUse } from './items.js';
import { canAffordSkillCast } from './steelSkill.js';
import { canAffordWeaponAttack } from './weaponAttack.js';

export type StepCancelFirstActionKind = 'skill' | 'weapon' | 'item';

/**
 * Classifies the step-cancel combo category from Action 1 and optional Action 2.
 * Covers all 5 classic 《忍豆風雲2》 忍走 categories (including item combos in S1.5-U1).
 */
export function classifyStepCancelCombo(
  firstKind: StepCancelFirstActionKind,
  secondAction: QueuedSecondAction | null,
): StepCancelComboKind {
  if (secondAction === null) {
    return firstKind === 'weapon' ? 'weapon_step' : 'none';
  }
  if (firstKind === 'skill') {
    if (secondAction.kind === 'skill') return 'skill_skill';
    if (secondAction.kind === 'item') return 'skill_item';
    return 'skill_weapon';
  }
  if (firstKind === 'item') {
    if (secondAction.kind === 'skill') return 'item_skill';
    if (secondAction.kind === 'item') return 'item_item';
    return 'item_weapon';
  }
  // firstKind === 'weapon'
  if (secondAction.kind === 'skill') return 'weapon_skill';
  if (secondAction.kind === 'item') return 'weapon_item';
  return 'weapon_step';
}

/**
 * Returns true while a fighter is inside Stage 3 immune step-cancel transit
 * (`[忍走移動途中：免疫一般衝撞、錢鏢與武器揮砍]`).
 */
export function isStepCancelTransitImmune(
  fighter: Pick<FighterState, 'stepCancelPhase'>,
): boolean {
  return fighter.stepCancelPhase === 'transit';
}

export interface QueueSecondActionValidation {
  ok: boolean;
  reason?:
    | 'invalid_slot'
    | 'not_step_cancelable'
    | 'on_cooldown'
    | 'insufficient_sp'
    | 'insufficient_coins'
    | 'weapon_cooldown'
    | 'out_of_stock'
    | 'item_relay_blocked';
  skillId?: SkillId;
  itemId?: ItemId;
  requiredSp?: number;
  requiredCoins?: number;
  remainingCooldownTicks?: number;
}

/**
 * Validates whether a fighter can queue a ninjutsu skill slot as Action 2 of a dual-action step-cancel.
 * Supports both Steel (`Q + Q + 走`, `揮刀 + 鋼鐵 + 走`, `道具 + 鋼鐵 + 走`) and Coin Shuriken
 * (`鋼鐵 + 錢鏢 + 走`, `揮刀 + 錢鏢 + 走`, `道具 + 錢鏢 + 走`). Both have `cooldownTicks === 0` (vulnerable gaps are
 * enforced by Stage 2 `link_gap` + Stage 3 `transit` + Stage 4 `landing_gap`), while Coin Shuriken
 * also validates coin cost under `coinCostEnabled` without touching its same-key anti-macro counter.
 */
export function validateQueueSecondSkill(
  fighter: FighterState,
  slotIndex: number,
  skills: SkillsConfigMap,
  coinCostEnabled = true,
): QueueSecondActionValidation {
  const slot = fighter.skillSlots[slotIndex];
  if (!slot) {
    return { ok: false, reason: 'invalid_slot' };
  }
  const skillCfg = skills[slot.skillId];
  if (!skillCfg || !skillCfg.stepCancelable) {
    return { ok: false, reason: 'not_step_cancelable', skillId: slot.skillId };
  }
  // Allow single-slot 0-CD skills (like Steel / Coin Shuriken) to queue cleanly;
  // block multi-second cooldown skills that are actively on real cooldown.
  if (skillCfg.cooldownTicks > 0 && slot.cooldownTicks > 0) {
    return {
      ok: false,
      reason: 'on_cooldown',
      skillId: slot.skillId,
      remainingCooldownTicks: slot.cooldownTicks,
    };
  }
  if (!canAffordSkillCoins(fighter.coins, coinCostEnabled, skillCfg)) {
    return {
      ok: false,
      reason: 'insufficient_coins',
      skillId: slot.skillId,
      requiredCoins: computeSkillCoinCost(coinCostEnabled, skillCfg),
    };
  }
  if (!canAffordSkillCast(fighter.sp, fighter.infiniteSpTicks, skillCfg)) {
    return {
      ok: false,
      reason: 'insufficient_sp',
      skillId: slot.skillId,
      requiredSp: skillCfg.spCost,
    };
  }
  return { ok: true, skillId: slot.skillId };
}

/**
 * Validates whether a fighter can queue a consumable item slot as Action 2 of a dual-action step-cancel
 * (`鋼鐵+道具+走`, `揮刀+道具+走`, `道具+道具+走`).
 * - Allows `道具+道具+走` when Action 1 is a normal first-wave item startup (burning 2 finite items for 1 combo).
 * - Strictly blocks item -> item relay during Stage 5 post-step-cancel item window (`fromStage5ItemRelay = true`)
 *   so players can never infinitely chain 0-SP item combos without paying Steel SP or waiting out the 15T shared CD.
 */
export function validateQueueSecondItem(
  fighter: FighterState,
  slotIndex: number,
  itemsConfig: ItemsConfig,
  fromStage5ItemRelay = false,
): QueueSecondActionValidation {
  const slot = fighter.itemSlots[slotIndex];
  if (!slot) {
    return { ok: false, reason: 'invalid_slot' };
  }
  const itemCfg = itemsConfig.catalog[slot.itemId];
  if (!itemCfg || !itemCfg.stepCancelable) {
    return { ok: false, reason: 'not_step_cancelable', itemId: slot.itemId };
  }
  if (fromStage5ItemRelay) {
    return {
      ok: false,
      reason: 'item_relay_blocked',
      itemId: slot.itemId,
      remainingCooldownTicks: Math.max(
        fighter.itemSharedCooldownTicks,
        itemsConfig.sharedCooldownTicks,
      ),
    };
  }
  // If fighter is NOT currently casting Action 1 item (e.g., Action 1 is Steel/Weapon),
  // enforce active shared item cooldown so items cannot bypass sharedCooldownTicks via quick Steel/Weapon taps.
  if (fighter.itemCastPhase === 'none' && fighter.itemSharedCooldownTicks > 0) {
    return {
      ok: false,
      reason: 'on_cooldown',
      itemId: slot.itemId,
      remainingCooldownTicks: fighter.itemSharedCooldownTicks,
    };
  }
  if (slot.count <= 0) {
    return { ok: false, reason: 'out_of_stock', itemId: slot.itemId };
  }
  if (!canAffordItemUse(fighter.sp, itemCfg)) {
    return {
      ok: false,
      reason: 'insufficient_sp',
      itemId: slot.itemId,
      requiredSp: itemCfg.spCost,
    };
  }
  return { ok: true, itemId: slot.itemId };
}

/**
 * Validates whether a fighter can queue their equipped weapon slash as Action 2
 * (e.g., `鋼鐵 + 揮刀 + 走`, `道具 + 揮刀 + 走`). Disallowed if Action 1 is already a weapon slash or weapon is on CD.
 */
export function validateQueueSecondWeapon(
  fighter: FighterState,
  weapons: WeaponsConfigMap,
): QueueSecondActionValidation {
  if (fighter.attackPhase !== 'none') {
    return { ok: false, reason: 'weapon_cooldown' };
  }
  if (fighter.attackCooldownTicks > 0) {
    return {
      ok: false,
      reason: 'weapon_cooldown',
      remainingCooldownTicks: fighter.attackCooldownTicks,
    };
  }
  const weaponCfg = weapons[fighter.weaponId];
  if (!canAffordWeaponAttack(fighter.sp, fighter.infiniteSpTicks, weaponCfg)) {
    return {
      ok: false,
      reason: 'insufficient_sp',
      requiredSp: weaponCfg.spCost,
    };
  }
  return { ok: true };
}

/**
 * Human-readable Chinese label for a step-cancel combo kind.
 */
export function formatStepCancelComboLabel(
  kind: StepCancelComboKind,
  returnToOrigin = false,
): string {
  switch (kind) {
    case 'weapon_step':
      return '揮刀走';
    case 'shuriken_step':
      return '錢鏢走';
    case 'skill_skill':
      return returnToOrigin ? '鋼鐵錢鏢走' : '鋼鐵走';
    case 'skill_weapon':
      return '鋼鐵揮刀走';
    case 'weapon_skill':
      return returnToOrigin ? '揮刀錢鏢走' : '揮刀鋼鐵走';
    case 'skill_item':
      return '忍術道具走';
    case 'item_skill':
      return returnToOrigin ? '道具錢鏢走' : '道具忍術走';
    case 'weapon_item':
      return '揮刀道具走';
    case 'item_weapon':
      return '道具揮刀走';
    case 'item_item':
      return '雙道具走';
    case 'none':
      return '';
  }
}

/**
 * Human-readable Chinese label for a queued second action.
 */
export function formatQueuedActionLabel(
  action: QueuedSecondAction,
  skills: SkillsConfigMap,
  weapons: WeaponsConfigMap,
  equippedWeaponId: FighterState['weaponId'],
  items?: ItemsConfig,
): string {
  if (action.kind === 'skill') {
    return skills[action.skillId]?.name ?? action.skillId;
  }
  if (action.kind === 'item') {
    return items?.catalog[action.itemId]?.name ?? action.itemId;
  }
  return weapons[equippedWeaponId]?.name ?? '揮刀';
}

export function createQueuedWeaponAction(
  facing: Direction4 | null,
  spPaid: number,
): QueuedSecondAction {
  return { kind: 'weapon', facing, spPaid };
}
