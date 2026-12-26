import type { BalanceConfig } from '../types/config.js';

export const RESOURCE_EPSILON = 1e-9;

export interface MoveSpBudget {
  /** Maximum tiles this fighter can dash right now (under 神水: max(sacredWaterMinTiles, floor(sp / moveSpCostPerTile)) at 0 SP cost). */
  maxTiles: number;
  /** True when SP is below 1 tile cost and zeroSpMoveFactor > 0 enables slow 1-tile limp movement. */
  isZeroSpLimp: boolean;
  /** Effective dash duration in ticks (stretched during zero-SP limp mode). */
  dashDurationTicks: number;
  /** SP cost per tile for this dash (0 while infiniteSpTicks > 0). */
  spCostPerTile: number;
  /** Whether the fighter can initiate a dash at all right now. */
  canMove: boolean;
}

export function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

/**
 * Deterministically clamps a resource (HP / SP / Soul) to [0, max],
 * eliminating floating-point dust near boundaries.
 */
export function clampResource(value: number, max: number): number {
  if (!Number.isFinite(value) || max <= 0) return 0;
  if (value <= RESOURCE_EPSILON) return 0;
  if (value >= max - RESOURCE_EPSILON) return normalizeZero(max);
  return normalizeZero(value);
}

/**
 * Returns true when current SP ratio is at or below `lowSpWarningRatio`.
 */
export function isLowSpWarning(
  sp: number,
  maxSp: number,
  lowSpWarningRatio: number,
): boolean {
  if (maxSp <= 0) return true;
  return sp / maxSp <= lowSpWarningRatio + RESOURCE_EPSILON;
}

/**
 * Computes how many tiles a fighter can currently dash based on SP,
 * `infiniteSpTicks` (神水: 0 SP movement cost, reach scales with current SP with a guaranteed floor `sacredWaterMinTiles`),
 * and `zeroSpMoveFactor`.
 */
export function computeMoveSpBudget(
  sp: number,
  infiniteSpTicks: number,
  fighterConfig: Pick<
    BalanceConfig['fighter'],
    'dashDurationTicks' | 'moveSpCostPerTile' | 'zeroSpMoveFactor'
  > &
    Partial<Pick<BalanceConfig['fighter'], 'sacredWaterMinTiles'>>,
): MoveSpBudget {
  const baseDuration = fighterConfig.dashDurationTicks;
  const costPerTile = fighterConfig.moveSpCostPerTile;
  const safeSp = Math.max(0, Number.isFinite(sp) ? sp : 0);
  const affordableTiles = Math.floor((safeSp + RESOURCE_EPSILON) / costPerTile);

  if (infiniteSpTicks > 0) {
    const minTiles = Math.max(1, Math.trunc(fighterConfig.sacredWaterMinTiles ?? 3));
    return {
      maxTiles: Math.max(minTiles, affordableTiles),
      isZeroSpLimp: false,
      dashDurationTicks: baseDuration,
      spCostPerTile: 0,
      canMove: true,
    };
  }

  if (affordableTiles >= 1) {
    return {
      maxTiles: affordableTiles,
      isZeroSpLimp: false,
      dashDurationTicks: baseDuration,
      spCostPerTile: costPerTile,
      canMove: true,
    };
  }

  if (fighterConfig.zeroSpMoveFactor > 0) {
    const limpDuration = Math.max(
      baseDuration,
      Math.ceil(baseDuration / fighterConfig.zeroSpMoveFactor),
    );
    return {
      maxTiles: 1,
      isZeroSpLimp: true,
      dashDurationTicks: limpDuration,
      spCostPerTile: safeSp,
      canMove: true,
    };
  }

  return {
    maxTiles: 0,
    isZeroSpLimp: false,
    dashDurationTicks: baseDuration,
    spCostPerTile: costPerTile,
    canMove: false,
  };
}
