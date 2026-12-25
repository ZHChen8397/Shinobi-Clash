import type { Direction4, TileCoord } from '../types/config.js';
import type { FighterInput } from '../types/sim.js';
import {
  directionToStep,
  traceCardinalGridPath,
  type GridMapView,
} from '../sim/gridCollision.js';

export const MOUSE_BUTTON_LEFT = 0;
export const MOUSE_BUTTON_RIGHT = 2;

export interface PointerPosition {
  x: number;
  y: number;
}

export interface InputMapperOptions {
  /** Radius in tiles around the character center where left-click can arm a drag. */
  dragStartRadiusTiles?: number;
  /** Radius in tiles around the character center where left-hold cancels drag / enters charge zone. */
  dragDeadzoneTiles?: number;
  /** Tiny inner deadzone in tiles to prevent 4-quadrant facing jitter right on center pixel. */
  facingDeadzoneTiles?: number;
  /** Arena width in tiles (used when full map grid is not supplied). */
  mapWidth?: number;
  /** Arena height in tiles (used when full map grid is not supplied). */
  mapHeight?: number;
  /** Optional arena grid for 4-way cover raycast truncation during drag preview. */
  map?: GridMapView;
}

export interface CardinalDragPreview {
  originTile: TileCoord;
  direction: Direction4;
  inDeadzone: boolean;
  targetTile: TileCoord | null;
  pathTiles: TileCoord[];
  blocked: boolean;
  blockedTile: TileCoord | null;
}

export interface ResolveCardinalGridTargetParams {
  originX: number;
  originY: number;
  pointerX: number;
  pointerY: number;
  deadzoneTiles: number;
  facingDeadzoneTiles?: number;
  mapWidth: number;
  mapHeight: number;
  map?: GridMapView;
  fallbackFacing: Direction4;
}

function clampInt(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * Resolves a vector (dx, dy) in world/screen space (+X East, +Y South)
 * into one of the 4 cardinal quadrants split along the ±45° diagonals.
 */
export function resolveQuadrantFacing(
  dx: number,
  dy: number,
  fallback: Direction4,
  deadzone = 0.05,
): Direction4 {
  if (Math.hypot(dx, dy) <= deadzone) {
    return fallback;
  }
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0 ? 'E' : 'W';
  }
  return dy >= 0 ? 'S' : 'N';
}

/**
 * Projects a pointer position onto the character's 4-way cardinal grid cross (N / S / E / W).
 * When `map` is provided, truncates the ray cleanly on the last open tile before any '#' cover or outer wall.
 */
export function resolveCardinalGridTarget(
  params: ResolveCardinalGridTargetParams,
): CardinalDragPreview {
  const width = params.map?.width ?? params.mapWidth;
  const height = params.map?.height ?? params.mapHeight;
  const minX = 1;
  const maxX = Math.max(1, width - 2);
  const minY = 1;
  const maxY = Math.max(1, height - 2);

  const originTileX = clampInt(Math.floor(params.originX), minX, maxX);
  const originTileY = clampInt(Math.floor(params.originY), minY, maxY);
  const originTile: TileCoord = { x: originTileX, y: originTileY };

  const dx = params.pointerX - params.originX;
  const dy = params.pointerY - params.originY;
  const dist = Math.hypot(dx, dy);

  const direction = resolveQuadrantFacing(
    dx,
    dy,
    params.fallbackFacing,
    params.facingDeadzoneTiles ?? 0.12,
  );

  if (dist <= params.deadzoneTiles) {
    return {
      originTile,
      direction,
      inDeadzone: true,
      targetTile: null,
      pathTiles: [],
      blocked: false,
      blockedTile: null,
    };
  }

  let requestedSteps = 1;
  switch (direction) {
    case 'E':
      requestedSteps = Math.max(1, Math.floor(params.pointerX) - originTileX);
      break;
    case 'W':
      requestedSteps = Math.max(1, originTileX - Math.floor(params.pointerX));
      break;
    case 'S':
      requestedSteps = Math.max(1, Math.floor(params.pointerY) - originTileY);
      break;
    case 'N':
      requestedSteps = Math.max(1, originTileY - Math.floor(params.pointerY));
      break;
  }

  if (params.map) {
    const ray = traceCardinalGridPath(params.map, originTile, direction, requestedSteps);
    return {
      originTile,
      direction,
      inDeadzone: false,
      targetTile: ray.targetTile,
      pathTiles: ray.pathTiles,
      blocked: ray.blocked,
      blockedTile: ray.blockedTile,
    };
  }

  // Fallback when only mapWidth/mapHeight is supplied (outer wall clamp only)
  const step = directionToStep(direction);
  const pathTiles: TileCoord[] = [];
  let blocked = false;
  let blockedTile: TileCoord | null = null;

  for (let i = 1; i <= requestedSteps; i += 1) {
    const nx = originTileX + step.dx * i;
    const ny = originTileY + step.dy * i;
    if (nx < minX || nx > maxX || ny < minY || ny > maxY) {
      blocked = true;
      blockedTile = { x: nx, y: ny };
      break;
    }
    pathTiles.push({ x: nx, y: ny });
  }

  const lastTile = pathTiles.length > 0 ? (pathTiles[pathTiles.length - 1] ?? null) : null;

  return {
    originTile,
    direction,
    inDeadzone: false,
    targetTile: lastTile ? { ...lastTile } : null,
    pathTiles,
    blocked,
    blockedTile,
  };
}

/**
 * Pure 4-directional grid Drag-and-Release input mapper (zero DOM dependency).
 * - Left-click press inside `dragStartRadiusTiles` around character arms a drag (ignored while moving).
 * - Dragging projects pointer onto character's 4-way cardinal cross (N / S / E / W), truncated at cover ('#').
 * - Left-click release outside `dragDeadzoneTiles` latches a one-shot target tile command for the next 30Hz tick.
 * - Releasing inside `dragDeadzoneTiles` cancels the move; holding inside deadzone flags `holdInDeadzone`.
 * - Pointer hover updates 4-quadrant facing when stationary.
 */
export class InputMapper {
  private readonly dragStartRadiusTiles: number;
  private readonly dragDeadzoneTiles: number;
  private readonly facingDeadzoneTiles: number;
  private readonly mapWidth: number;
  private readonly mapHeight: number;
  private readonly map?: GridMapView;

  private dragArmed = false;
  private pointerWorld: PointerPosition | null = null;
  private pendingMoveCommand: TileCoord | null = null;

  constructor(options: InputMapperOptions = {}) {
    this.dragDeadzoneTiles = options.dragDeadzoneTiles ?? 0.5;
    this.dragStartRadiusTiles = Math.max(
      this.dragDeadzoneTiles,
      options.dragStartRadiusTiles ?? 1.0,
    );
    this.facingDeadzoneTiles = options.facingDeadzoneTiles ?? 0.12;
    this.map = options.map;
    this.mapWidth = options.map?.width ?? options.mapWidth ?? 21;
    this.mapHeight = options.map?.height ?? options.mapHeight ?? 15;
  }

  getDragStartRadiusTiles(): number {
    return this.dragStartRadiusTiles;
  }

  getDragDeadzoneTiles(): number {
    return this.dragDeadzoneTiles;
  }

  isDragArmed(): boolean {
    return this.dragArmed;
  }

  setPointerWorldPosition(x: number, y: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    this.pointerWorld = { x, y };
  }

  clearPointer(): void {
    this.pointerWorld = null;
  }

  getPointerWorldPosition(): PointerPosition | null {
    return this.pointerWorld ? { ...this.pointerWorld } : null;
  }

  isPointerInStartRadius(playerX: number, playerY: number): boolean {
    if (this.pointerWorld === null) return false;
    return Math.hypot(this.pointerWorld.x - playerX, this.pointerWorld.y - playerY) <= this.dragStartRadiusTiles;
  }

  handlePointerDown(
    button: number,
    playerX: number,
    playerY: number,
    canStartDrag = true,
  ): boolean {
    if (button !== MOUSE_BUTTON_LEFT || !canStartDrag) {
      return false;
    }
    if (!this.isPointerInStartRadius(playerX, playerY)) {
      return false;
    }
    this.dragArmed = true;
    return true;
  }

  handlePointerUp(
    button: number,
    playerX: number,
    playerY: number,
    currentFacing: Direction4,
  ): boolean {
    if (button !== MOUSE_BUTTON_LEFT) {
      return false;
    }
    if (!this.dragArmed) {
      return false;
    }
    this.dragArmed = false;

    if (this.pointerWorld === null) {
      return true;
    }

    const preview = resolveCardinalGridTarget({
      originX: playerX,
      originY: playerY,
      pointerX: this.pointerWorld.x,
      pointerY: this.pointerWorld.y,
      deadzoneTiles: this.dragDeadzoneTiles,
      facingDeadzoneTiles: this.facingDeadzoneTiles,
      mapWidth: this.mapWidth,
      mapHeight: this.mapHeight,
      map: this.map,
      fallbackFacing: currentFacing,
    });

    if (!preview.inDeadzone && preview.targetTile !== null) {
      this.pendingMoveCommand = { ...preview.targetTile };
    }

    return true;
  }

  getDragPreview(
    playerX: number,
    playerY: number,
    currentFacing: Direction4,
  ): CardinalDragPreview | null {
    if (!this.dragArmed || this.pointerWorld === null) {
      return null;
    }
    return resolveCardinalGridTarget({
      originX: playerX,
      originY: playerY,
      pointerX: this.pointerWorld.x,
      pointerY: this.pointerWorld.y,
      deadzoneTiles: this.dragDeadzoneTiles,
      facingDeadzoneTiles: this.facingDeadzoneTiles,
      mapWidth: this.mapWidth,
      mapHeight: this.mapHeight,
      map: this.map,
      fallbackFacing: currentFacing,
    });
  }

  resetInput(): void {
    this.dragArmed = false;
    this.pendingMoveCommand = null;
  }

  sampleInput(
    playerX: number,
    playerY: number,
    currentFacing: Direction4,
    isMoving = false,
  ): FighterInput {
    const moveCommand = isMoving ? null : this.pendingMoveCommand;
    this.pendingMoveCommand = null;

    if (this.pointerWorld === null) {
      return {
        moveCommand,
        holdInDeadzone: false,
        facingOverride: null,
      };
    }

    const dx = this.pointerWorld.x - playerX;
    const dy = this.pointerWorld.y - playerY;
    const dist = Math.hypot(dx, dy);

    const facingOverride = resolveQuadrantFacing(
      dx,
      dy,
      currentFacing,
      this.facingDeadzoneTiles,
    );

    const holdInDeadzone =
      !isMoving && moveCommand === null && this.dragArmed && dist <= this.dragDeadzoneTiles;

    return {
      moveCommand,
      holdInDeadzone,
      facingOverride,
    };
  }
}
