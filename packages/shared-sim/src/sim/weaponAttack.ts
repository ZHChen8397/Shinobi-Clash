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

const HIT_SWEEP_EPSILON = 1e-12;

function clampUnit(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function intersectSegmentAabb(
  x0: number,
  y0: number,
  dx: number,
  dy: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
): number | null {
  let tMin = 0;
  let tMax = 1;

  if (Math.abs(dx) <= HIT_SWEEP_EPSILON) {
    if (x0 < minX - HIT_SWEEP_EPSILON || x0 > maxX + HIT_SWEEP_EPSILON) return null;
  } else {
    const invD = 1 / dx;
    let t1 = (minX - x0) * invD;
    let t2 = (maxX - x0) * invD;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax + HIT_SWEEP_EPSILON) return null;
  }

  if (Math.abs(dy) <= HIT_SWEEP_EPSILON) {
    if (y0 < minY - HIT_SWEEP_EPSILON || y0 > maxY + HIT_SWEEP_EPSILON) return null;
  } else {
    const invD = 1 / dy;
    let t1 = (minY - y0) * invD;
    let t2 = (maxY - y0) * invD;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax + HIT_SWEEP_EPSILON) return null;
  }

  return clampUnit(tMin, 0, 1);
}

function intersectSegmentCircle(
  x0: number,
  y0: number,
  dx: number,
  dy: number,
  cx: number,
  cy: number,
  radius: number,
): number | null {
  const rx = x0 - cx;
  const ry = y0 - cy;
  const rSq = radius * radius;
  const c = rx * rx + ry * ry - rSq;
  if (c <= HIT_SWEEP_EPSILON) return 0;

  const a = dx * dx + dy * dy;
  if (a <= HIT_SWEEP_EPSILON) return null;

  const b = rx * dx + ry * dy;
  if (b >= 0) return null;

  const disc = b * b - a * c;
  if (disc < -HIT_SWEEP_EPSILON) return null;

  const toi = (-b - Math.sqrt(Math.max(0, disc))) / a;
  if (toi < -HIT_SWEEP_EPSILON || toi > 1 + HIT_SWEEP_EPSILON) return null;
  return clampUnit(toi, 0, 1);
}

/**
 * Exact analytical continuous swept-circle vs discrete unit tile AABB `[tileX, tileX+1] × [tileY, tileY+1]`.
 *
 * Uses the exact Minkowski sum `AABB ⊕ disk(radius)` decomposition (2 expanded AABBs + 4 corner disks):
 * - Stationary target centered on any adjacent non-target tile (distance 0.50 > R=0.38) yields zero false hits.
 * - High-speed 4-tick dashes sweeping across a tile cannot tunnel past the blade.
 * Returns the earliest time-of-impact `toi ∈ [0, 1]`, or `null` if no contact occurs.
 */
export function computeSweptCircleTileImpactTime(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  radius: number,
  tile: TileCoord,
): number | null {
  if (radius <= 0) return null;
  const minX = tile.x;
  const maxX = tile.x + 1;
  const minY = tile.y;
  const maxY = tile.y + 1;

  // Check initial overlap at s = 0
  const nearX = clampUnit(x0, minX, maxX);
  const nearY = clampUnit(y0, minY, maxY);
  const d0x = x0 - nearX;
  const d0y = y0 - nearY;
  if (d0x * d0x + d0y * d0y <= radius * radius + HIT_SWEEP_EPSILON) {
    return 0;
  }

  const dx = x1 - x0;
  const dy = y1 - y0;
  if (dx * dx + dy * dy <= HIT_SWEEP_EPSILON) {
    return null;
  }

  let bestToi: number | null = null;
  const consider = (t: number | null) => {
    if (t !== null && (bestToi === null || t < bestToi)) {
      bestToi = t;
    }
  };

  // Horizontal and vertical expanded slabs
  consider(intersectSegmentAabb(x0, y0, dx, dy, minX - radius, maxX + radius, minY, maxY));
  consider(intersectSegmentAabb(x0, y0, dx, dy, minX, maxX, minY - radius, maxY + radius));

  // Four corner disks
  consider(intersectSegmentCircle(x0, y0, dx, dy, minX, minY, radius));
  consider(intersectSegmentCircle(x0, y0, dx, dy, maxX, minY, radius));
  consider(intersectSegmentCircle(x0, y0, dx, dy, minX, maxY, radius));
  consider(intersectSegmentCircle(x0, y0, dx, dy, maxX, maxY, radius));

  return bestToi;
}

export interface WeaponUnionSweepImpact {
  toi: number;
  hitTile: TileCoord;
  impactX: number;
  impactY: number;
}

/**
 * Evaluates a continuous swept circle against the union of all walkable 9-grid weapon `activeTiles`.
 * Returns the earliest impact across the tile union, or `null` when disjoint.
 */
export function computeSweptCircleTilesUnionImpact(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  radius: number,
  activeTiles: readonly TileCoord[],
): WeaponUnionSweepImpact | null {
  let bestToi: number | null = null;
  let bestTile: TileCoord | null = null;

  for (const tile of activeTiles) {
    const toi = computeSweptCircleTileImpactTime(x0, y0, x1, y1, radius, tile);
    if (toi !== null && (bestToi === null || toi < bestToi - 1e-9)) {
      bestToi = toi;
      bestTile = tile;
    }
  }

  if (bestToi === null || bestTile === null) {
    return null;
  }

  const rawX = x0 + (x1 - x0) * bestToi;
  const rawY = y0 + (y1 - y0) * bestToi;
  return {
    toi: bestToi,
    hitTile: { x: bestTile.x, y: bestTile.y },
    impactX: Object.is(rawX, -0) ? 0 : rawX,
    impactY: Object.is(rawY, -0) ? 0 : rawY,
  };
}

/**
 * Computes weapon melee damage including Definition-1 backstab (`attackDir === targetFacing`).
 * Setting `backstabMultiplier <= 1.0` cleanly disables backstab bonus.
 */
export function computeWeaponDamage(
  baseDamage: number,
  attackDir: Direction4,
  targetFacing: Direction4,
  backstabMultiplier: number,
): { damage: number; isBackstab: boolean } {
  const isBackstab = backstabMultiplier > 1 + 1e-9 && attackDir === targetFacing;
  const damage = isBackstab ? Math.round(baseDamage * backstabMultiplier) : baseDamage;
  return { damage, isBackstab };
}
