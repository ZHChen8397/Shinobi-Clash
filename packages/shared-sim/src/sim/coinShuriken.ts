import type { BaseSkillConfig, Direction4, TileCoord } from '../types/config.js';
import { directionToStep, isTileWalkable, type GridMapView } from './gridCollision.js';
import { normalizeZero } from './resources.js';

/**
 * Returns true if the fighter has enough coins to cast the skill under the current economy toggle.
 * When `coinCostEnabled` is false (free 尬鏢 practice/mode), coin cost is waived completely.
 */
export function canAffordSkillCoins(
  coins: number,
  coinCostEnabled: boolean,
  skill: BaseSkillConfig,
): boolean {
  if (!coinCostEnabled || skill.coinCost <= 0) {
    return true;
  }
  return coins >= skill.coinCost;
}

/**
 * Computes actual integer coin cost deducted on skill cast.
 */
export function computeSkillCoinCost(
  coinCostEnabled: boolean,
  skill: BaseSkillConfig,
): number {
  if (!coinCostEnabled || skill.coinCost <= 0) {
    return 0;
  }
  return skill.coinCost;
}

export interface ProjectileWallImpact {
  /** Normalized time-of-impact along the tick's travel segment [0, 1]. */
  toi: number;
  /** Projectile center X at the exact moment its leading rim contacts the wall. */
  impactX: number;
  /** Projectile center Y at the exact moment its leading rim contacts the wall. */
  impactY: number;
  /** The solid '#' cover or outer border tile struck by the projectile. */
  hitTile: TileCoord;
}

/**
 * Analytically tests a 4-way cardinal projectile circle moving from `(prevX, prevY)` to `(nextX, nextY)`
 * against all '#' cover and outer border tiles in `map`.
 * Guarantees zero wall tunneling at any speed while allowing clean passage through narrow corridors.
 */
export function computeProjectileWallImpact(
  map: GridMapView,
  prevX: number,
  prevY: number,
  nextX: number,
  nextY: number,
  dir: Direction4,
  radius: number,
): ProjectileWallImpact | null {
  const { dx, dy } = directionToStep(dir);
  const eps = 1e-6;

  if (dx !== 0) {
    const moveDist = Math.abs(nextX - prevX);
    const minRow = Math.floor(prevY - radius + eps);
    const maxRow = Math.floor(prevY + radius - eps);

    if (dx > 0) {
      const startCol = Math.floor(prevX + radius - eps);
      const endCol = Math.floor(nextX + radius);
      for (let col = startCol; col <= endCol; col += 1) {
        for (let row = minRow; row <= maxRow; row += 1) {
          if (!isTileWalkable(map, col, row)) {
            const impactX = normalizeZero(Math.max(prevX, col - radius));
            const toi = moveDist > 1e-9 ? Math.max(0, Math.min(1, (impactX - prevX) / moveDist)) : 0;
            return {
              toi,
              impactX,
              impactY: normalizeZero(prevY),
              hitTile: { x: col, y: row },
            };
          }
        }
      }
    } else {
      const startCol = Math.floor(prevX - radius + eps);
      const endCol = Math.floor(nextX - radius);
      for (let col = startCol; col >= endCol; col -= 1) {
        for (let row = minRow; row <= maxRow; row += 1) {
          if (!isTileWalkable(map, col, row)) {
            const impactX = normalizeZero(Math.min(prevX, col + 1 + radius));
            const toi = moveDist > 1e-9 ? Math.max(0, Math.min(1, (prevX - impactX) / moveDist)) : 0;
            return {
              toi,
              impactX,
              impactY: normalizeZero(prevY),
              hitTile: { x: col, y: row },
            };
          }
        }
      }
    }
    return null;
  }

  const moveDist = Math.abs(nextY - prevY);
  const minCol = Math.floor(prevX - radius + eps);
  const maxCol = Math.floor(prevX + radius - eps);

  if (dy > 0) {
    const startRow = Math.floor(prevY + radius - eps);
    const endRow = Math.floor(nextY + radius);
    for (let row = startRow; row <= endRow; row += 1) {
      for (let col = minCol; col <= maxCol; col += 1) {
        if (!isTileWalkable(map, col, row)) {
          const impactY = normalizeZero(Math.max(prevY, row - radius));
          const toi = moveDist > 1e-9 ? Math.max(0, Math.min(1, (impactY - prevY) / moveDist)) : 0;
          return {
            toi,
            impactX: normalizeZero(prevX),
            impactY,
            hitTile: { x: col, y: row },
          };
        }
      }
    }
  } else {
    const startRow = Math.floor(prevY - radius + eps);
    const endRow = Math.floor(nextY - radius);
    for (let row = startRow; row >= endRow; row -= 1) {
      for (let col = minCol; col <= maxCol; col += 1) {
        if (!isTileWalkable(map, col, row)) {
          const impactY = normalizeZero(Math.min(prevY, row + 1 + radius));
          const toi = moveDist > 1e-9 ? Math.max(0, Math.min(1, (prevY - impactY) / moveDist)) : 0;
          return {
            toi,
            impactX: normalizeZero(prevX),
            impactY,
            hitTile: { x: col, y: row },
          };
        }
      }
    }
  }

  return null;
}
