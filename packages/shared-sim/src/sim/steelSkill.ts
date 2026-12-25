import type { BaseSkillConfig, SkillId, SteelSkillConfig } from '../types/config.js';
import type { FighterState } from '../types/sim.js';
import { normalizeZero } from './resources.js';

/**
 * Default S1.3 skill loadout: single Steel slot (Q = slot 0).
 * Steel has 0 cooldown (SP-gated like original 《忍豆風雲2》) with a mandatory 2T vulnerable
 * post-cast recovery gap, allowing authentic single-slot Q -> Q + drag 鋼鐵走 in S1.3-U2.
 */
export const DEFAULT_SKILL_SLOTS: readonly SkillId[] = Object.freeze(['steel']);

export interface SteelMitigationResult {
  finalDamage: number;
  mitigated: boolean;
  mitigatedAmount: number;
}

/**
 * Returns true if the fighter can afford the SP cost to cast the skill.
 * Under infinite SP (e.g., 神水/神酒), skill SP cost is waived.
 */
export function canAffordSkillCast(
  sp: number,
  infiniteSpTicks: number,
  skill: BaseSkillConfig,
): boolean {
  if (infiniteSpTicks > 0 || skill.spCost <= 0) {
    return true;
  }
  return sp + 1e-9 >= skill.spCost;
}

/**
 * Computes actual SP cost paid when initiating a skill cast.
 */
export function computeSkillSpCost(
  infiniteSpTicks: number,
  skill: BaseSkillConfig,
): number {
  if (infiniteSpTicks > 0 || skill.spCost <= 0) {
    return 0;
  }
  return skill.spCost;
}

/**
 * Returns true while the fighter is inside an invulnerable skill cast startup animation
 * (e.g., Steel 8T vertical cyan-white light pillar transformation).
 */
export function isSkillCastInvulnerable(
  fighter: Pick<FighterState, 'skillCastPhase' | 'skillCastId'>,
): boolean {
  return fighter.skillCastPhase === 'startup' && fighter.skillCastId === 'steel';
}

/**
 * Authoritative invulnerability check combining respawn protection and skill cast startup frames.
 */
export function isFighterInvulnerable(
  fighter: Pick<FighterState, 'invulnerableTicks' | 'skillCastPhase' | 'skillCastId'>,
): boolean {
  return fighter.invulnerableTicks > 0 || isSkillCastInvulnerable(fighter);
}

/**
 * Applies Steel's 50% damage reduction (rounded to nearest integer, minimum 1 for positive hits).
 */
export function applySteelDamageReduction(
  rawDamage: number,
  steelBuffTicks: number,
  steelCfg: SteelSkillConfig,
): SteelMitigationResult {
  if (!Number.isFinite(rawDamage) || rawDamage <= 0) {
    return { finalDamage: 0, mitigated: false, mitigatedAmount: 0 };
  }
  if (steelBuffTicks <= 0) {
    return { finalDamage: normalizeZero(rawDamage), mitigated: false, mitigatedAmount: 0 };
  }
  const finalDamage = Math.max(1, Math.round(rawDamage * (1 - steelCfg.damageReduction)));
  const mitigatedAmount = normalizeZero(Math.max(0, rawDamage - finalDamage));
  return {
    finalDamage,
    mitigated: true,
    mitigatedAmount,
  };
}
