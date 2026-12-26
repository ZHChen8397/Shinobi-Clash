import type { BaseSkillConfig, SkillId, SteelSkillConfig } from '../types/config.js';
import type { FighterState } from '../types/sim.js';
import { normalizeZero } from './resources.js';

/**
 * Default M1 skill loadout: Q = Steel (slot 0), W = Coin Shuriken (slot 1).
 * Both skills have 0 cooldown and enforce explicit vulnerable recovery gaps
 * (Steel: 2T gap / SP-gated; Coin Shuriken: 6T = 200ms gap / coin-gated + anti-macro jam).
 */
export const DEFAULT_SKILL_SLOTS: readonly SkillId[] = Object.freeze(['steel', 'coinShuriken']);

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
 * (Steel 8T vertical cyan-white light pillar transformation, or Coin Shuriken 5T draw-coin
 * invulnerability) OR Stage 5 post-忍走 free-move Steel invulnerability (`stepCancelPostInvulnTicks > 0`).
 */
export function isSkillCastInvulnerable(
  fighter: Pick<FighterState, 'skillCastPhase' | 'skillCastId'> &
    Partial<Pick<FighterState, 'stepCancelPostInvulnTicks'>>,
): boolean {
  return (
    (fighter.skillCastPhase === 'startup' &&
      (fighter.skillCastId === 'steel' || fighter.skillCastId === 'coinShuriken')) ||
    (fighter.stepCancelPostInvulnTicks ?? 0) > 0
  );
}

/**
 * Authoritative combat immunity / invulnerability check combining:
 * - Respawn protection (`invulnerableTicks > 0`)
 * - Invulnerable skill cast startup frames (Steel 8T vertical light pillar, Coin Shuriken 5T draw)
 * - Short invulnerable item consumption startup frames (6T dango/onigiri/sacredWater)
 * - Stage 5 post-忍走 free-move invulnerability (Steel 8T or Item 6T, `stepCancelPostInvulnTicks > 0`)
 * - Stage 3 忍走 transit immunity (`stepCancelPhase === 'transit'`)
 */
export function isFighterInvulnerable(
  fighter: Pick<FighterState, 'invulnerableTicks' | 'skillCastPhase' | 'skillCastId'> &
    Partial<
      Pick<
        FighterState,
        'stepCancelPhase' | 'stepCancelPostInvulnTicks' | 'itemCastPhase' | 'itemCastId'
      >
    >,
): boolean {
  return (
    fighter.invulnerableTicks > 0 ||
    isSkillCastInvulnerable(fighter) ||
    (fighter.itemCastPhase === 'startup' && fighter.itemCastId !== null && fighter.itemCastId !== undefined) ||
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
