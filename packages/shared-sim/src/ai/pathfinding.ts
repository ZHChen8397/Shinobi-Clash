import type { Direction4, TileCoord } from '../types/config.js';
import {
  directionToStep,
  isTileWalkable,
  traceCardinalGridPath,
  type GridMapView,
} from '../sim/gridCollision.js';

export const CARDINAL_DIRECTIONS: readonly Direction4[] = ['N', 'E', 'S', 'W'];

export interface CardinalPathResult {
  reachable: boolean;
  /** Step-by-step 4-way walkable tiles from after `start` to `goal` (inclusive). */
  pathTiles: TileCoord[];
  /** Total Manhattan grid steps along the shortest walkable path (`Infinity` when unreachable). */
  distance: number;
  /** Direction of the first straight dash segment along the path. */
  firstSegmentDir: Direction4 | null;
  /** Length (in tiles) of the first straight dash segment before turning or arriving. */
  firstSegmentSteps: number;
  /** Terminal tile of the first straight segment (before the first turn or at goal). */
  firstSegmentEndTile: TileCoord | null;
}

export interface CardinalLineCheckResult {
  aligned: boolean;
  dir: Direction4 | null;
  distance: number;
  clear: boolean;
}

export function manhattanDistance(a: TileCoord, b: TileCoord): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

export function tileFromWorldPos(x: number, y: number): TileCoord {
  return { x: Math.floor(x), y: Math.floor(y) };
}

export function cardinalDirectionBetween(from: TileCoord, to: TileCoord): Direction4 | null {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (dx === 0 && dy === 0) return null;
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx > 0 ? 'E' : 'W';
  }
  return dy > 0 ? 'S' : 'N';
}

export function perpendicularDirections(dir: Direction4): readonly [Direction4, Direction4] {
  return dir === 'N' || dir === 'S' ? ['E', 'W'] : ['N', 'S'];
}

/**
 * Checks whether `from` and `to` lie on the same cardinal row or column
 * with an unobstructed walkable corridor (no '#' cover tiles between them).
 */
export function hasClearCardinalLine(
  map: GridMapView,
  from: TileCoord,
  to: TileCoord,
): CardinalLineCheckResult {
  if (from.x === to.x && from.y === to.y) {
    return { aligned: true, dir: null, distance: 0, clear: true };
  }
  if (from.x !== to.x && from.y !== to.y) {
    return { aligned: false, dir: null, distance: manhattanDistance(from, to), clear: false };
  }

  const dir: Direction4 =
    from.x === to.x ? (to.y > from.y ? 'S' : 'N') : to.x > from.x ? 'E' : 'W';
  const distance = manhattanDistance(from, to);
  const ray = traceCardinalGridPath(map, from, dir, distance);
  const clear = !ray.blocked && ray.pathTiles.length === distance;

  return { aligned: true, dir, distance, clear };
}

/**
 * Deterministic 4-way Breadth-First Search shortest path around '#' cover walls.
 * Uses a fixed `N -> E -> S -> W` expansion order for bit-identical replayability
 * and extracts the maximal first straight dash segment (`firstSegmentDir / Steps / EndTile`)
 * so 4-way drag-dash bots glide cleanly to corners instead of micro-stepping 1 tile at a time.
 */
export function findCardinalPathBFS(
  map: GridMapView,
  start: TileCoord,
  goal: TileCoord,
): CardinalPathResult {
  if (!isTileWalkable(map, start.x, start.y) || !isTileWalkable(map, goal.x, goal.y)) {
    return {
      reachable: false,
      pathTiles: [],
      distance: Infinity,
      firstSegmentDir: null,
      firstSegmentSteps: 0,
      firstSegmentEndTile: null,
    };
  }

  if (start.x === goal.x && start.y === goal.y) {
    return {
      reachable: true,
      pathTiles: [],
      distance: 0,
      firstSegmentDir: null,
      firstSegmentSteps: 0,
      firstSegmentEndTile: null,
    };
  }

  const width = map.width;
  const totalCells = width * map.height;
  const startIdx = start.y * width + start.x;
  const goalIdx = goal.y * width + goal.x;

  const parent = new Int32Array(totalCells);
  parent.fill(-1);
  parent[startIdx] = startIdx;

  const queue = new Int32Array(totalCells);
  let head = 0;
  let tail = 0;
  queue[tail++] = startIdx;

  let found = false;
  while (head < tail) {
    const currIdx = queue[head++]!;
    if (currIdx === goalIdx) {
      found = true;
      break;
    }
    const cx = currIdx % width;
    const cy = Math.floor(currIdx / width);

    for (const dir of CARDINAL_DIRECTIONS) {
      const { dx, dy } = directionToStep(dir);
      const nx = cx + dx;
      const ny = cy + dy;
      if (!isTileWalkable(map, nx, ny)) continue;
      const nIdx = ny * width + nx;
      if (parent[nIdx] !== -1) continue;
      parent[nIdx] = currIdx;
      queue[tail++] = nIdx;
    }
  }

  if (!found) {
    return {
      reachable: false,
      pathTiles: [],
      distance: Infinity,
      firstSegmentDir: null,
      firstSegmentSteps: 0,
      firstSegmentEndTile: null,
    };
  }

  const reversed: TileCoord[] = [];
  let traceIdx = goalIdx;
  while (traceIdx !== startIdx) {
    reversed.push({ x: traceIdx % width, y: Math.floor(traceIdx / width) });
    traceIdx = parent[traceIdx]!;
  }
  reversed.reverse();

  const firstStep = reversed[0]!;
  const firstSegmentDir = cardinalDirectionBetween(start, firstStep)!;
  const { dx: sdx, dy: sdy } = directionToStep(firstSegmentDir);

  let segSteps = 1;
  while (segSteps < reversed.length) {
    const expectedX = start.x + sdx * (segSteps + 1);
    const expectedY = start.y + sdy * (segSteps + 1);
    const nextTile = reversed[segSteps]!;
    if (nextTile.x !== expectedX || nextTile.y !== expectedY) {
      break;
    }
    segSteps += 1;
  }

  const segEnd = reversed[segSteps - 1]!;
  return {
    reachable: true,
    pathTiles: reversed,
    distance: reversed.length,
    firstSegmentDir,
    firstSegmentSteps: segSteps,
    firstSegmentEndTile: { x: segEnd.x, y: segEnd.y },
  };
}

/**
 * Computes a clamped cardinal dash target tile along `dir` given desired steps and SP/preference budget.
 */
export function resolveClampedCardinalDashTile(
  map: GridMapView,
  origin: TileCoord,
  dir: Direction4,
  desiredSteps: number,
  maxAllowedSteps: number,
): TileCoord | null {
  const steps = Math.min(Math.max(0, Math.trunc(desiredSteps)), Math.max(0, Math.trunc(maxAllowedSteps)));
  if (steps <= 0) return null;
  const ray = traceCardinalGridPath(map, origin, dir, steps);
  return ray.targetTile ? { ...ray.targetTile } : null;
}

function isMapBorderCoord(map: GridMapView, x: number, y: number): boolean {
  return x === 0 || y === 0 || x === map.width - 1 || y === map.height - 1;
}

/**
 * Counts how many outer map border walls (`borderWalls`, 0..2) vs interior cover blocks (`interiorCover`)
 * sit orthogonally adjacent to `tile`. Tiles with `borderWalls >= 2` are literal map corners (dead-ends).
 */
export function countTileWallAdjacency(
  map: GridMapView,
  tile: TileCoord,
): { borderWalls: number; interiorCover: number } {
  let borderWalls = 0;
  let interiorCover = 0;
  for (const dir of CARDINAL_DIRECTIONS) {
    const { dx, dy } = directionToStep(dir);
    const nx = tile.x + dx;
    const ny = tile.y + dy;
    if (!isTileWalkable(map, nx, ny)) {
      if (isMapBorderCoord(map, nx, ny)) {
        borderWalls += 1;
      } else {
        interiorCover += 1;
      }
    }
  }
  return { borderWalls, interiorCover };
}

function isTileInList(tile: TileCoord, list?: readonly TileCoord[]): boolean {
  if (!list || list.length === 0) return false;
  for (const t of list) {
    if (t.x === tile.x && t.y === tile.y) return true;
  }
  return false;
}

/**
 * Finds the best single-dash cardinal tile that lines up cleanly with `targetTile`
 * (same row or same column, unobstructed by '#' cover) within `maxSteps`.
 * Ideal for 4-way Shinobi Clash neutral positioning (setting up dash / Coin Shuriken lines).
 */
export function findCardinalLineupTile(
  map: GridMapView,
  origin: TileCoord,
  targetTile: TileCoord,
  maxSteps: number,
  avoidAdjacentMelee = false,
  avoidTiles?: readonly TileCoord[],
): { tile: TileCoord; dir: Direction4; steps: number; lineDistance: number } | null {
  if (maxSteps <= 0) return null;

  let best: { tile: TileCoord; dir: Direction4; steps: number; lineDistance: number; score: number } | null = null;

  for (const dir of CARDINAL_DIRECTIONS) {
    const ray = traceCardinalGridPath(map, origin, dir, maxSteps);
    for (let i = 0; i < ray.pathTiles.length; i += 1) {
      const candidate = ray.pathTiles[i]!;
      const line = hasClearCardinalLine(map, candidate, targetTile);
      if (!line.aligned || !line.clear || line.distance === 0) continue;
      if (avoidAdjacentMelee && line.distance <= 1) continue;

      const steps = i + 1;
      // Prefer moderate firing distance (2..5 tiles), avoid map dead-end corners & immediate backtrack tiles
      const idealDistPenalty = Math.abs(line.distance - 3.5) * 2.5;
      const wallAdj = countTileWallAdjacency(map, candidate);
      const cornerPenalty = wallAdj.borderWalls >= 2 ? 20 : wallAdj.borderWalls === 1 ? 4 : 0;
      const backtrackPenalty = isTileInList(candidate, avoidTiles) ? 26 : 0;
      const score = 100 - steps * 4 - idealDistPenalty - cornerPenalty - backtrackPenalty;
      if (best === null || score > best.score) {
        best = {
          tile: { ...candidate },
          dir,
          steps,
          lineDistance: line.distance,
          score,
        };
      }
    }
  }

  return best
    ? { tile: best.tile, dir: best.dir, steps: best.steps, lineDistance: best.lineDistance }
    : null;
}

/**
 * Finds the safest perpendicular sidestep tile to evade an incoming cardinal threat
 * (Coin Shuriken or straight-line enemy dash along `threatAxisDir`).
 */
export function findBestEvasionTile(
  map: GridMapView,
  origin: TileCoord,
  threatAxisDir: Direction4,
  maxSteps: number,
  enemyTiles: readonly TileCoord[],
): { tile: TileCoord; dir: Direction4; steps: number } | null {
  if (maxSteps <= 0) return null;

  const perpDirs = perpendicularDirections(threatAxisDir);
  const capSteps = Math.min(3, maxSteps);
  let best: { tile: TileCoord; dir: Direction4; steps: number; score: number } | null = null;

  for (const dir of perpDirs) {
    const ray = traceCardinalGridPath(map, origin, dir, capSteps);
    for (let i = 0; i < ray.pathTiles.length; i += 1) {
      const candidate = ray.pathTiles[i]!;
      const steps = i + 1;
      let minEnemyDist = 99;
      let exposedLines = 0;

      for (const eTile of enemyTiles) {
        const dist = manhattanDistance(candidate, eTile);
        if (dist < minEnemyDist) minEnemyDist = dist;
        const line = hasClearCardinalLine(map, candidate, eTile);
        if (line.aligned && line.clear) {
          exposedLines += 1;
        }
      }

      // Sidestepping 1-2 tiles off the axis is fast and SP-efficient; prefer stepping out of enemy lines & into cover
      const score = minEnemyDist * 6 - exposedLines * 14 - steps * 3;
      if (best === null || score > best.score) {
        best = { tile: { ...candidate }, dir, steps, score };
      }
    }
  }

  return best ? { tile: best.tile, dir: best.dir, steps: best.steps } : null;
}

/**
 * Finds a tactical retreat tile that breaks enemy cardinal sightlines (ideally behind interior '#' cover)
 * and increases distance from enemies while actively avoiding map corner dead-ends and A<->B oscillation.
 * Returns `null` if `origin` is already safely out of enemy sightlines at comfortable distance,
 * or if no candidate genuinely improves safety over staying put.
 */
export function findRetreatTile(
  map: GridMapView,
  origin: TileCoord,
  enemyTiles: readonly TileCoord[],
  maxSteps: number,
  preferredMaxSteps: number,
  avoidTiles?: readonly TileCoord[],
): { tile: TileCoord; dir: Direction4; steps: number } | null {
  const cap = Math.min(maxSteps, Math.max(1, preferredMaxSteps));
  if (cap <= 0 || enemyTiles.length === 0) return null;

  // Evaluate origin safety baseline so bots never pace back-and-forth in an already-safe corner
  let originMinDist = 99;
  let originExposed = 0;
  for (const eTile of enemyTiles) {
    const dist = manhattanDistance(origin, eTile);
    if (dist < originMinDist) originMinDist = dist;
    const line = hasClearCardinalLine(map, origin, eTile);
    if (line.aligned && line.clear) {
      originExposed += 1;
    }
  }
  const originAdj = countTileWallAdjacency(map, origin);
  const originCornerPenalty = originAdj.borderWalls >= 2 ? 24 : originAdj.borderWalls === 1 ? 6 : 0;
  const originScore =
    originMinDist * 9 -
    originExposed * 18 +
    Math.min(2, originAdj.interiorCover) * 5 -
    originCornerPenalty;

  // Already safely out of enemy sightlines, at safe distance, and not trapped in a corner -> stay & recover!
  if (originExposed === 0 && originMinDist >= 4 && originAdj.borderWalls < 2) {
    return null;
  }

  let best: { tile: TileCoord; dir: Direction4; steps: number; score: number } | null = null;

  for (const dir of CARDINAL_DIRECTIONS) {
    const ray = traceCardinalGridPath(map, origin, dir, cap);
    for (let i = 0; i < ray.pathTiles.length; i += 1) {
      const candidate = ray.pathTiles[i]!;
      const steps = i + 1;
      let minEnemyDist = 99;
      let exposedCount = 0;
      let passedThroughEnemy = false;

      for (const eTile of enemyTiles) {
        // Never dash directly onto an enemy tile when trying to retreat
        for (let j = 0; j <= i; j += 1) {
          const stepTile = ray.pathTiles[j]!;
          if (stepTile.x === eTile.x && stepTile.y === eTile.y) {
            passedThroughEnemy = true;
            break;
          }
        }
        if (passedThroughEnemy) break;

        const dist = manhattanDistance(candidate, eTile);
        if (dist < minEnemyDist) minEnemyDist = dist;
        const line = hasClearCardinalLine(map, candidate, eTile);
        if (line.aligned && line.clear) {
          exposedCount += 1;
        }
      }

      if (passedThroughEnemy) continue;

      // Reward interior '#' cover pillars while heavily penalizing map outer-border corners (dead-end traps)
      const wallAdj = countTileWallAdjacency(map, candidate);
      const cornerPenalty = wallAdj.borderWalls >= 2 ? 24 : wallAdj.borderWalls === 1 ? 6 : 0;
      const backtrackPenalty = isTileInList(candidate, avoidTiles) ? 28 : 0;

      const score =
        minEnemyDist * 9 -
        exposedCount * 18 +
        Math.min(2, wallAdj.interiorCover) * 5 -
        cornerPenalty -
        backtrackPenalty -
        steps * 2.5;
      if (best === null || score > best.score) {
        best = { tile: { ...candidate }, dir, steps, score };
      }
    }
  }

  if (best === null || best.score <= originScore + 2) {
    return null;
  }
  return { tile: best.tile, dir: best.dir, steps: best.steps };
}
