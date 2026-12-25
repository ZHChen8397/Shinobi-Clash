import type { Direction4, TileCoord } from '../types/config.js';

export interface GridMapView {
  width: number;
  height: number;
  rows: readonly string[];
}

export interface CardinalRayResult {
  originTile: TileCoord;
  direction: Direction4;
  requestedSteps: number;
  targetTile: TileCoord | null;
  pathTiles: TileCoord[];
  blocked: boolean;
  blockedTile: TileCoord | null;
}

export function directionToStep(direction: Direction4): { dx: number; dy: number } {
  switch (direction) {
    case 'N':
      return { dx: 0, dy: -1 };
    case 'S':
      return { dx: 0, dy: 1 };
    case 'E':
      return { dx: 1, dy: 0 };
    case 'W':
      return { dx: -1, dy: 0 };
  }
}

/**
 * Checks whether grid coordinate (x, y) is strictly inside map bounds and walkable ('.').
 */
export function isTileWalkable(map: GridMapView, x: number, y: number): boolean {
  if (!Number.isInteger(x) || !Number.isInteger(y)) return false;
  if (x < 0 || x >= map.width || y < 0 || y >= map.height) return false;
  const row = map.rows[y];
  return row !== undefined && row[x] === '.';
}

/**
 * Pure 4-directional grid raycast (no diagonal movement, no wall-sliding).
 * Marches tile-by-tile along `direction` up to `requestedSteps`, stopping cleanly
 * on the last walkable tile directly in front of any cover ('#') or map boundary.
 */
export function traceCardinalGridPath(
  map: GridMapView,
  originTile: TileCoord,
  direction: Direction4,
  requestedSteps: number,
): CardinalRayResult {
  const safeSteps = Math.max(0, Math.trunc(requestedSteps));
  const { dx, dy } = directionToStep(direction);
  const pathTiles: TileCoord[] = [];
  let blocked = false;
  let blockedTile: TileCoord | null = null;

  for (let i = 1; i <= safeSteps; i += 1) {
    const nx = originTile.x + dx * i;
    const ny = originTile.y + dy * i;
    if (!isTileWalkable(map, nx, ny)) {
      blocked = true;
      blockedTile = { x: nx, y: ny };
      break;
    }
    pathTiles.push({ x: nx, y: ny });
  }

  const lastTile = pathTiles.length > 0 ? (pathTiles[pathTiles.length - 1] ?? null) : null;

  return {
    originTile: { x: originTile.x, y: originTile.y },
    direction,
    requestedSteps: safeSteps,
    targetTile: lastTile ? { ...lastTile } : null,
    pathTiles,
    blocked,
    blockedTile,
  };
}
