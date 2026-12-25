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
 * Note: 神水 (`infiniteSpTicks`) grants unlimited free MOVEMENT, NOT free ninjutsu casts —
 * casting skills still strictly requires and deducts `skill.spCost`.
 */
export function canAffordSkillCast(
  sp: number,
  _infiniteSpTicks: number,
  skill: BaseSkillConfig,
): boolean {
  if (skill.spCost <= 0) {
    return true;
  }
  return sp + 1e-9 >= skill.spCost;
}

/**
 * Computes actual SP cost paid when initiating a skill cast.
 * 神水 (`infiniteSpTicks`) only waives movement SP; ninjutsu casts always pay full `skill.spCost`.
 */
export function computeSkillSpCost(
  _infiniteSpTicks: number,
  skill: BaseSkillConfig,
): number {
  if (skill.spCost <= 0) {
    return 0;
  }
  return skill.spCost;
}

/**
 * Returns true while the fighter is inside an invulnerable skill cast startup animation
 * (e.g., Steel 8T vertical cyan-white light pillar transformation) OR Stage 5 post-忍走
 * free-move Steel invulnerability (`stepCancelPostInvulnTicks > 0`).
 */
export function isSkillCastInvulnerable(
  fighter: Pick<FighterState, 'skillCastPhase' | 'skillCastId'> &
    Partial<Pick<FighterState, 'stepCancelPostInvulnTicks'>>,
): boolean {
  return (
    (fighter.skillCastPhase === 'startup' && fighter.skillCastId === 'steel') ||
    (fighter.stepCancelPostInvulnTicks ?? 0) > 0
  );
}

/**
 * Authoritative combat immunity / invulnerability check combining:
 * - Respawn protection (`invulnerableTicks > 0`)
 * - Invulnerable skill cast startup frames (e.g., Steel 8T vertical light pillar)
 * - Stage 5 post-忍走 free-move Steel invulnerability (`stepCancelPostInvulnTicks > 0`)
 * - Stage 3 忍走 transit immunity (`stepCancelPhase === 'transit'`)
 */
export function isFighterInvulnerable(
  fighter: Pick<FighterState, 'invulnerableTicks' | 'skillCastPhase' | 'skillCastId'> &
    Partial<Pick<FighterState, 'stepCancelPhase' | 'stepCancelPostInvulnTicks'>>,
): boolean {
  return (
    fighter.invulnerableTicks > 0 ||
    isSkillCastInvulnerable(fighter) ||
    fighter.stepCancelPhase === 'transit'
  );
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
