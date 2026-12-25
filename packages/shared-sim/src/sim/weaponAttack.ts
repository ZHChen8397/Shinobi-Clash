import type { Direction4, TileCoord, WeaponConfig } from '../types/config.js';
import type { WeaponAttackPhase } from '../types/sim.js';
import { directionToStep, isTileWalkable, type GridMapView } from './gridCollision.js';

export interface WeaponHitTilesResolution {
  /** Walkable grid tiles actively struck by the weapon swing. */
  activeTiles: TileCoord[];
  /** Target tiles blocked by '#' cover or outer arena walls (used for wall-spark feedback). */
  blockedTiles: TileCoord[];
}

/**
 * Resolves a weapon's data-driven `hitCells` into world-space 4-way grid tiles
 * relative to `originTile` and `dir`.
 *
 * Screen-space 4-way basis (+X East, +Y South):
 * - Forward unit vector `(fx, fy) = directionToStep(dir)`
 * - Right-hand lateral unit vector `(lx, ly) = (-fy, fx)`
 *
 * Examples around player at tile 5 (`(x, y)`):
 * - Kunai (`forward:1, lateral:0`): N→2, E→6, S→8, W→4
 * - Katana (`forward:1, lateral:-1/0/+1`): N→123, E→369, S→789, W→147
 *
 * When `map` is provided, non-walkable '#' cells (and any deeper cells behind a blocked
 * cell on the same lateral lane) are placed in `blockedTiles` instead of `activeTiles`.
 */
export function resolveWeaponHitTiles(
  originTile: TileCoord,
  dir: Direction4,
  weapon: WeaponConfig,
  map?: GridMapView,
): WeaponHitTilesResolution {
  const { dx: fx, dy: fy } = directionToStep(dir);
  const lx = -fy;
  const ly = fx;

  const sortedCells = [...weapon.hitCells].sort((a, b) =>
    a.forward !== b.forward ? a.forward - b.forward : a.lateral - b.lateral,
  );

  const activeTiles: TileCoord[] = [];
  const blockedTiles: TileCoord[] = [];
  const blockedLaterals = new Set<number>();

  for (const cell of sortedCells) {
    const tx = originTile.x + fx * cell.forward + lx * cell.lateral;
    const ty = originTile.y + fy * cell.forward + ly * cell.lateral;
    const coord: TileCoord = { x: tx, y: ty };

    if (!map) {
      activeTiles.push(coord);
      continue;
    }

    if (blockedLaterals.has(cell.lateral) || !isTileWalkable(map, tx, ty)) {
      blockedLaterals.add(cell.lateral);
      blockedTiles.push(coord);
    } else {
      activeTiles.push(coord);
    }
  }

  return { activeTiles, blockedTiles };
}

export interface WeaponAttackFrameInfo {
  phase: WeaponAttackPhase;
  /** 1-indexed tick within the current phase (0 when phase === 'none'). */
  phaseTick: number;
  /** Total ticks in the current phase (0 when phase === 'none'). */
  phaseTotalTicks: number;
  /** Total ticks of the full weapon cycle (startup + active + recovery). */
  totalTicks: number;
  /** True during the data-driven recovery window reserved for S1.3 揮刀走 step-cancel. */
  stepCancelOpen: boolean;
}

export function getWeaponTotalTicks(weapon: WeaponConfig): number {
  return weapon.startupTicks + weapon.activeTicks + weapon.recoveryTicks;
}

/**
 * Full swing-to-swing cadence in ticks (body animation + post-recovery weapon cooldown).
 */
export function getWeaponCadenceTicks(weapon: WeaponConfig): number {
  return getWeaponTotalTicks(weapon) + weapon.cooldownTicks;
}

/**
 * Resolves the deterministic weapon attack FSM phase for a 1-indexed `attackTick`.
 * - `1 .. startupTicks`: `'startup'`
 * - `startupTicks + 1 .. startupTicks + activeTicks`: `'active'`
 * - `startupTicks + activeTicks + 1 .. totalTicks`: `'recovery'`
 * - outside `[1, totalTicks]`: `'none'`
 */
export function resolveWeaponAttackFrame(
  weapon: WeaponConfig,
  attackTick: number,
): WeaponAttackFrameInfo {
  const totalTicks = getWeaponTotalTicks(weapon);
  if (!Number.isInteger(attackTick) || attackTick <= 0 || attackTick > totalTicks) {
    return {
      phase: 'none',
      phaseTick: 0,
      phaseTotalTicks: 0,
      totalTicks,
      stepCancelOpen: false,
    };
  }

  if (attackTick <= weapon.startupTicks) {
    return {
      phase: 'startup',
      phaseTick: attackTick,
      phaseTotalTicks: weapon.startupTicks,
      totalTicks,
      stepCancelOpen: false,
    };
  }

  const activeEnd = weapon.startupTicks + weapon.activeTicks;
  if (attackTick <= activeEnd) {
    return {
      phase: 'active',
      phaseTick: attackTick - weapon.startupTicks,
      phaseTotalTicks: weapon.activeTicks,
      totalTicks,
      stepCancelOpen: false,
    };
  }

  const recoveryTick = attackTick - activeEnd;
  const stepCancelOpen =
    weapon.stepCancelable &&
    weapon.stepCancelWindowTicks > 0 &&
    recoveryTick <= weapon.stepCancelWindowTicks;

  return {
    phase: 'recovery',
    phaseTick: recoveryTick,
    phaseTotalTicks: weapon.recoveryTicks,
    totalTicks,
    stepCancelOpen,
  };
}

export function canAffordWeaponAttack(
  sp: number,
  infiniteSpTicks: number,
  weapon: WeaponConfig,
): boolean {
  return infiniteSpTicks > 0 || sp + 1e-9 >= weapon.spCost;
}

export function computeWeaponAttackSpCost(
  infiniteSpTicks: number,
  weapon: WeaponConfig,
): number {
  return infiniteSpTicks > 0 ? 0 : weapon.spCost;
}
