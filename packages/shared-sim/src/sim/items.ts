import type {
  BalanceConfig,
  ItemConfig,
  ItemId,
  ItemLoadoutEntry,
  ItemsConfig,
} from '../types/config.js';
import type { FighterState, ItemSlotState } from '../types/sim.js';
import { clampResource, RESOURCE_EPSILON } from './resources.js';

export interface ItemLoadoutValidationResult {
  ok: boolean;
  totalCount: number;
  totalPoints: number;
  errors: string[];
}

export interface AddItemToInventoryResult {
  added: number;
  newTotalBagCount: number;
  slotIndex: number | null;
  reason: 'ok' | 'bag_full' | 'slots_full' | 'invalid_amount';
}

export interface ApplyItemEffectResult {
  hpHealed: number;
  infiniteSpTicksGranted: number;
}

/**
 * Computes the total number of items currently carried across all slots.
 */
export function computeItemBagTotal(
  slots: readonly Pick<ItemSlotState, 'count'>[],
): number {
  let total = 0;
  for (const slot of slots) {
    total += Math.max(0, Math.trunc(slot.count));
  }
  return total;
}

/**
 * Computes the total pre-match loadout points spent by an item loadout.
 */
export function computeItemLoadoutPoints(
  loadout: readonly ItemLoadoutEntry[],
  itemsConfig: ItemsConfig,
): number {
  let total = 0;
  for (const entry of loadout) {
    const cfg = itemsConfig.catalog[entry.itemId];
    if (!cfg) continue;
    total += Math.max(0, Math.trunc(entry.count)) * cfg.loadoutPoints;
  }
  return total;
}

/**
 * Validates a pre-match custom item loadout against `maxSlots`, `maxBagCount`, and `maxLoadoutPoints`.
 * Built as a reusable pure validator for S1.5-U3 pre-match UI and S2.1 expanded item pools.
 */
export function validateItemLoadout(
  loadout: readonly ItemLoadoutEntry[],
  itemsConfig: ItemsConfig,
): ItemLoadoutValidationResult {
  const errors: string[] = [];
  let totalCount = 0;
  let totalPoints = 0;
  const seenIds = new Set<ItemId>();

  if (loadout.length > itemsConfig.maxSlots) {
    errors.push(`道具槽位數(${loadout.length}) 超過上限 ${itemsConfig.maxSlots}`);
  }

  for (const entry of loadout) {
    const cfg = itemsConfig.catalog[entry.itemId];
    if (!cfg) {
      errors.push(`未知道具 ID: ${String(entry.itemId)}`);
      continue;
    }
    if (seenIds.has(entry.itemId)) {
      errors.push(`道具 ${entry.itemId} 不可重複佔用多個槽位`);
    }
    seenIds.add(entry.itemId);

    if (!Number.isInteger(entry.count) || entry.count < 0) {
      errors.push(`道具 ${entry.itemId} 的數量必須為非負整數`);
      continue;
    }
    totalCount += entry.count;
    totalPoints += entry.count * cfg.loadoutPoints;
  }

  if (totalCount > itemsConfig.maxBagCount) {
    errors.push(`道具總攜帶數(${totalCount}) 超過背包上限 ${itemsConfig.maxBagCount}`);
  }
  if (totalPoints > itemsConfig.maxLoadoutPoints) {
    errors.push(`道具配點總計(${totalPoints}) 超過預算上限 ${itemsConfig.maxLoadoutPoints}`);
  }

  return {
    ok: errors.length === 0,
    totalCount,
    totalPoints,
    errors,
  };
}

/**
 * Builds initial runtime `ItemSlotState[]` from a custom or default pre-match loadout.
 * Throws if an explicitly supplied loadout violates bag/slot/point rules.
 */
export function createInitialItemSlots(
  itemsConfig: ItemsConfig,
  customLoadout?: readonly ItemLoadoutEntry[],
): ItemSlotState[] {
  const source = customLoadout ?? itemsConfig.defaultLoadout;
  const check = validateItemLoadout(source, itemsConfig);
  if (!check.ok) {
    throw new Error(`道具配裝不合法：\n- ${check.errors.join('\n- ')}`);
  }

  return source.map((entry, idx) => ({
    slotIndex: idx,
    itemId: entry.itemId,
    count: entry.count,
    maxCount: entry.count,
  }));
}

/**
 * Attempts to add `amount` units of `itemId` to a fighter's inventory (reserved for S2.1
 * destructible supply urns / chests). Strictly enforces `maxBagCount` (12) and `maxSlots` (5)
 * without converting overflow into coins.
 */
export function tryAddItemToInventory(
  slots: ItemSlotState[],
  itemId: ItemId,
  amount: number,
  itemsConfig: ItemsConfig,
): AddItemToInventoryResult {
  const safeAmount = Math.trunc(amount);
  const currentTotal = computeItemBagTotal(slots);
  if (!Number.isInteger(safeAmount) || safeAmount <= 0 || !itemsConfig.catalog[itemId]) {
    return {
      added: 0,
      newTotalBagCount: currentTotal,
      slotIndex: null,
      reason: 'invalid_amount',
    };
  }

  const remainingCapacity = Math.max(0, itemsConfig.maxBagCount - currentTotal);
  if (remainingCapacity <= 0) {
    return {
      added: 0,
      newTotalBagCount: currentTotal,
      slotIndex: null,
      reason: 'bag_full',
    };
  }

  const addQty = Math.min(safeAmount, remainingCapacity);
  const existing = slots.find((s) => s.itemId === itemId);
  if (existing) {
    existing.count += addQty;
    existing.maxCount = Math.max(existing.maxCount, existing.count);
    return {
      added: addQty,
      newTotalBagCount: currentTotal + addQty,
      slotIndex: existing.slotIndex,
      reason: 'ok',
    };
  }

  if (slots.length >= itemsConfig.maxSlots) {
    return {
      added: 0,
      newTotalBagCount: currentTotal,
      slotIndex: null,
      reason: 'slots_full',
    };
  }

  const nextSlotIndex = slots.length;
  slots.push({
    slotIndex: nextSlotIndex,
    itemId,
    count: addQty,
    maxCount: addQty,
  });
  return {
    added: addQty,
    newTotalBagCount: currentTotal + addQty,
    slotIndex: nextSlotIndex,
    reason: 'ok',
  };
}

/**
 * Returns true if the fighter can afford the item's SP cost (0 SP for M1 classic items).
 */
export function canAffordItemUse(sp: number, itemCfg: ItemConfig): boolean {
  if (itemCfg.spCost <= 0) return true;
  return sp + RESOURCE_EPSILON >= itemCfg.spCost;
}

/**
 * Returns true while a fighter is inside the short invulnerable consumption animation of an item (6T).
 */
export function isItemCastInvulnerable(
  fighter: Pick<FighterState, 'itemCastPhase' | 'itemCastId'>,
): boolean {
  return fighter.itemCastPhase === 'startup' && fighter.itemCastId !== null;
}

/**
 * Computes the effective shared cooldown ticks applied when an item cast completes.
 */
export function computeItemEffectiveCooldownTicks(
  itemsConfig: ItemsConfig,
  itemCfg: ItemConfig,
): number {
  return Math.max(itemsConfig.sharedCooldownTicks, itemCfg.recoveryGapTicks);
}

/**
 * Applies a consumable item's deterministic gameplay effect directly to the fighter.
 * - `heal_hp` (dango +20 HP / onigiri +60 HP): heals HP clamped to `maxHp` (allowed at full HP for 忍走 tech).
 * - `sacred_water`: sets `infiniteSpTicks = Math.max(infiniteSpTicks, durationTicks)` (180T = 6.0s).
 */
export function applyItemEffect(
  fighter: Pick<FighterState, 'hp' | 'infiniteSpTicks'>,
  itemCfg: ItemConfig,
  fighterConfig: Pick<BalanceConfig['fighter'], 'maxHp'>,
): ApplyItemEffectResult {
  if (itemCfg.effectType === 'heal_hp') {
    const prevHp = fighter.hp;
    const nextHp = clampResource(prevHp + itemCfg.healAmount, fighterConfig.maxHp);
    fighter.hp = nextHp;
    return {
      hpHealed: Math.max(0, Math.round((nextHp - prevHp) * 1000) / 1000),
      infiniteSpTicksGranted: 0,
    };
  }

  if (itemCfg.effectType === 'sacred_water') {
    const nextTicks = Math.max(fighter.infiniteSpTicks, itemCfg.durationTicks);
    fighter.infiniteSpTicks = nextTicks;
    return {
      hpHealed: 0,
      infiniteSpTicksGranted: itemCfg.durationTicks,
    };
  }

  return { hpHealed: 0, infiniteSpTicksGranted: 0 };
}
