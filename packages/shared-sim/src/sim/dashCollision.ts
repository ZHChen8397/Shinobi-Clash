import type { Direction4, TileCoord } from '../types/config.js';
import type { GridMapView } from './gridCollision.js';
import { pickDeterministicIndex } from './prng.js';

const SWEEP_EPSILON = 1e-12;

export function oppositeDirection(dir: Direction4): Direction4 {
  switch (dir) {
    case 'N':
      return 'S';
    case 'S':
      return 'N';
    case 'E':
      return 'W';
    case 'W':
      return 'E';
  }
}

/**
 * Continuous swept circle-vs-circle impact check over normalized tick interval s ∈ [0, 1].
 * Prevents high-speed 4-tick dashes (up to 12 tiles / 4 ticks) from tunneling past targets.
 * Returns the earliest time-of-impact `toi ∈ [0, 1]`, or `null` if no contact occurs.
 */
export function computeSweptCircleImpactTime(
  ax0: number,
  ay0: number,
  ax1: number,
  ay1: number,
  bx0: number,
  by0: number,
  bx1: number,
  by1: number,
  combinedRadius: number,
): number | null {
  if (combinedRadius <= 0) return null;

  const r0x = ax0 - bx0;
  const r0y = ay0 - by0;
  const rSumSq = combinedRadius * combinedRadius;
  const c = r0x * r0x + r0y * r0y - rSumSq;

  // Already overlapping at start of tick
  if (c <= SWEEP_EPSILON) {
    return 0;
  }

  const vx = ax1 - ax0 - (bx1 - bx0);
  const vy = ay1 - ay0 - (by1 - by0);
  const a = vx * vx + vy * vy;

  if (a <= SWEEP_EPSILON) {
    return null;
  }

  const b = r0x * vx + r0y * vy;
  // Moving apart or orthogonal from initial separation -> cannot decrease distance
  if (b >= 0) {
    return null;
  }

  const disc = b * b - a * c;
  if (disc < -SWEEP_EPSILON) {
    return null;
  }

  const sqrtDisc = Math.sqrt(Math.max(0, disc));
  const toi = (-b - sqrtDisc) / a;
  if (toi < -SWEEP_EPSILON || toi > 1 + SWEEP_EPSILON) {
    return null;
  }

  return Math.max(0, Math.min(1, toi));
}

/**
 * Collects all walkable ('.') tiles of a map in canonical row-major order.
 */
export function collectWalkableTiles(map: GridMapView): TileCoord[] {
  const tiles: TileCoord[] = [];
  for (let y = 0; y < map.height; y += 1) {
    const row = map.rows[y] ?? '';
    for (let x = 0; x < map.width; x += 1) {
      if (row[x] === '.') {
        tiles.push({ x, y });
      }
    }
  }
  return tiles;
}

export interface SelectRespawnTileParams {
  walkableTiles: readonly TileCoord[];
  occupiedTiles: readonly TileCoord[];
  enemyPositions: readonly { x: number; y: number }[];
  minEnemyDistTiles: number;
  rngState: number;
}

/**
 * Deterministically picks a random walkable respawn tile using the world's PRNG state.
 * Priority:
 *  1. Unoccupied walkable tiles at distance >= `minEnemyDistTiles` from all active enemies
 *  2. Any unoccupied walkable tile
 *  3. Any walkable tile (extreme full-board fallback)
 */
export function selectDeterministicRespawnTile(
  params: SelectRespawnTileParams,
): { tile: TileCoord; nextRngState: number } {
  const { walkableTiles, occupiedTiles, enemyPositions, minEnemyDistTiles, rngState } = params;
  if (walkableTiles.length === 0) {
    return { tile: { x: 1, y: 1 }, nextRngState: rngState >>> 0 };
  }

  const occupiedKeys = new Set<string>();
  for (const occ of occupiedTiles) {
    occupiedKeys.add(`${occ.x},${occ.y}`);
  }

  const unoccupied = walkableTiles.filter((t) => !occupiedKeys.has(`${t.x},${t.y}`));
  const minDistSq = minEnemyDistTiles * minEnemyDistTiles;

  const safePool =
    minEnemyDistTiles > 0 && enemyPositions.length > 0
      ? unoccupied.filter((t) => {
          const cx = t.x + 0.5;
          const cy = t.y + 0.5;
          for (const enemy of enemyPositions) {
            const dx = cx - enemy.x;
            const dy = cy - enemy.y;
            if (dx * dx + dy * dy < minDistSq - SWEEP_EPSILON) {
              return false;
            }
          }
          return true;
        })
      : unoccupied;

  const pool =
    safePool.length > 0 ? safePool : unoccupied.length > 0 ? unoccupied : walkableTiles;

  const { nextState, index } = pickDeterministicIndex(rngState, pool.length);
  const chosen = pool[index] ?? pool[0]!;
  return {
    tile: { x: chosen.x, y: chosen.y },
    nextRngState: nextState,
  };
}
