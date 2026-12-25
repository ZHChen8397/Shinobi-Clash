import type { Direction4, SkillId, SkillsConfigMap, WeaponsConfigMap } from '../types/config.js';
import type { FighterState, QueuedSecondAction, StepCancelComboKind } from '../types/sim.js';
import { canAffordSkillCast } from './steelSkill.js';
import { canAffordWeaponAttack } from './weaponAttack.js';

export type StepCancelFirstActionKind = 'skill' | 'weapon';

/**
 * Classifies the step-cancel combo category from Action 1 and optional Action 2.
 * Structured to cleanly accommodate S1.4 (shuriken) and S1.5 (items) extensions.
 */
export function classifyStepCancelCombo(
  firstKind: StepCancelFirstActionKind,
  secondAction: QueuedSecondAction | null,
): StepCancelComboKind {
  if (secondAction === null) {
    return firstKind === 'weapon' ? 'weapon_step' : 'none';
  }
  if (firstKind === 'skill') {
    return secondAction.kind === 'skill' ? 'skill_skill' : 'skill_weapon';
  }
  return secondAction.kind === 'skill' ? 'weapon_skill' : 'weapon_step';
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
  reason?: 'invalid_slot' | 'not_step_cancelable' | 'on_cooldown' | 'insufficient_sp' | 'weapon_cooldown';
  skillId?: SkillId;
  requiredSp?: number;
  remainingCooldownTicks?: number;
}

/**
 * Validates whether a fighter can queue a ninjutsu skill slot as Action 2 of a dual-action step-cancel.
 * Allows single-slot Steel (`Q + Q + 走`) because Steel has `cooldownTicks === 0` (the 2T vulnerable
 * `recoveryGapTicks` is enforced by Stage 2 `link_gap` + Stage 3 `transit` + Stage 4 `landing_gap`).
 */
export function validateQueueSecondSkill(
  fighter: FighterState,
  slotIndex: number,
  skills: SkillsConfigMap,
): QueueSecondActionValidation {
  const slot = fighter.skillSlots[slotIndex];
  if (!slot) {
    return { ok: false, reason: 'invalid_slot' };
  }
  const skillCfg = skills[slot.skillId];
  // S1.4-U2 activates coinShuriken step-cancel (100% deterministic return-to-origin); keep U1 scoped to Steel.
  if (!skillCfg || !skillCfg.stepCancelable || slot.skillId !== 'steel') {
    return { ok: false, reason: 'not_step_cancelable', skillId: slot.skillId };
  }
  // Allow single-slot 0-CD skills (like Steel) to queue even during their own cast or recast gap;
  // block multi-second cooldown skills that are actively on real cooldown.
  if (skillCfg.cooldownTicks > 0 && slot.cooldownTicks > 0) {
    return {
      ok: false,
      reason: 'on_cooldown',
      skillId: slot.skillId,
      remainingCooldownTicks: slot.cooldownTicks,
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
 * Validates whether a fighter can queue their equipped weapon slash as Action 2
 * (e.g., `鋼鐵 + 揮刀 + 走`). Disallowed if Action 1 is already a weapon slash or weapon is on CD.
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
export function formatStepCancelComboLabel(kind: StepCancelComboKind): string {
  switch (kind) {
    case 'weapon_step':
      return '揮刀走';
    case 'skill_skill':
      return '鋼鐵走';
    case 'skill_weapon':
      return '鋼鐵揮刀走';
    case 'weapon_skill':
      return '揮刀鋼鐵走';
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
): string {
  if (action.kind === 'skill') {
    return skills[action.skillId]?.name ?? action.skillId;
  }
  return weapons[equippedWeaponId]?.name ?? '揮刀';
}

export function createQueuedWeaponAction(
  facing: Direction4 | null,
  spPaid: number,
): QueuedSecondAction {
  return { kind: 'weapon', facing, spPaid };
}
