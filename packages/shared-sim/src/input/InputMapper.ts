import type { Direction4, TileCoord, WeaponId } from '../types/config.js';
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

export interface MovePreviewBudget {
  /** Maximum steps allowed by current SP (undefined / Infinity = uncapped). */
  maxMoveSteps?: number;
  /** SP cost per tile for preview cost estimation. */
  spCostPerTile?: number;
}

export interface CardinalDragPreview {
  originTile: TileCoord;
  direction: Direction4;
  inDeadzone: boolean;
  targetTile: TileCoord | null;
  pathTiles: TileCoord[];
  blocked: boolean;
  blockedTile: TileCoord | null;
  spTruncated: boolean;
  spInsufficient: boolean;
  estimatedSpCost: number;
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
  maxMoveSteps?: number;
  spCostPerTile?: number;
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
    const spInsufficient =
      params.maxMoveSteps !== undefined &&
      Number.isFinite(params.maxMoveSteps) &&
      Math.trunc(params.maxMoveSteps) <= 0;
    return {
      originTile,
      direction,
      inDeadzone: true,
      targetTile: null,
      pathTiles: [],
      blocked: false,
      blockedTile: null,
      spTruncated: false,
      spInsufficient,
      estimatedSpCost: 0,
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

  let pathTiles: TileCoord[];
  let blocked: boolean;
  let blockedTile: TileCoord | null;

  if (params.map) {
    const ray = traceCardinalGridPath(params.map, originTile, direction, requestedSteps);
    pathTiles = ray.pathTiles;
    blocked = ray.blocked;
    blockedTile = ray.blockedTile;
  } else {
    // Fallback when only mapWidth/mapHeight is supplied (outer wall clamp only)
    const step = directionToStep(direction);
    pathTiles = [];
    blocked = false;
    blockedTile = null;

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
  }

  let spTruncated = false;
  let spInsufficient = false;

  if (params.maxMoveSteps !== undefined && Number.isFinite(params.maxMoveSteps)) {
    const safeMax = Math.max(0, Math.trunc(params.maxMoveSteps));
    if (safeMax === 0) {
      spInsufficient = true;
      if (pathTiles.length > 0) {
        spTruncated = true;
        pathTiles = [];
        blocked = false;
        blockedTile = null;
      }
    } else if (pathTiles.length > safeMax) {
      spTruncated = true;
      pathTiles = pathTiles.slice(0, safeMax);
      blocked = false;
      blockedTile = null;
    }
  }

  const lastTile = pathTiles.length > 0 ? (pathTiles[pathTiles.length - 1] ?? null) : null;
  const costPerTile = params.spCostPerTile ?? 0;
  const estimatedSpCost =
    costPerTile > 0 ? Math.round(pathTiles.length * costPerTile * 1000) / 1000 : 0;

  return {
    originTile,
    direction,
    inDeadzone: false,
    targetTile: lastTile ? { ...lastTile } : null,
    pathTiles,
    blocked,
    blockedTile,
    spTruncated,
    spInsufficient,
    estimatedSpCost,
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
export interface SampleInputOptions {
  /**
   * When true while `isActionLocked` is active (e.g., mid-weapon-attack before the final
   * recovery tick), preserves any queued `moveCommand` from a pre-armed drag release so
   * the dash launches with zero dead ticks as soon as recovery finishes.
   */
  retainPendingMove?: boolean;
  /**
   * When true during the final few ticks of weapon recovery or cooldown (never during
   * hard locks like moving/stagger/respawn), preserves a freshly pressed right-click so
   * consecutive swings fire cleanly on the exact ready tick without dropped clicks.
   */
  retainPendingAttack?: boolean;
  /**
   * When true during the final ticks of a short lock, preserves a freshly pressed skill slot key.
   */
  retainPendingSkill?: boolean;
  /**
   * When true during the final ticks of a short lock, preserves a freshly pressed item slot key.
   */
  retainPendingItem?: boolean;
  /**
   * When true while `isActionLocked` is active (e.g., mid-Action-1 of a 忍走 chain),
   * emits a freshly pressed skill slot key immediately so SimulationWorld can queue Action 2.
   */
  allowSkillDuringLock?: boolean;
  /**
   * When true while `isActionLocked` is active (e.g., mid-Action-1 of a 忍走 chain),
   * emits a freshly pressed item slot key immediately so SimulationWorld can queue an item as Action 2.
   */
  allowItemDuringLock?: boolean;
  /**
   * When true while `isActionLocked` is active (e.g., mid-Steel startup),
   * emits a freshly pressed weapon attack immediately so SimulationWorld can queue Weapon as Action 2.
   */
  allowAttackDuringLock?: boolean;
  /**
   * When true (e.g., on the exact completion tick of Action 1), allows emitting both
   * a moveCommand and an action command in the same tick for simultaneous Action 2 + Move links.
   */
  allowMoveWithAction?: boolean;
}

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
  private pendingAttackCommand = false;
  private pendingWeaponSwitch: WeaponId | null = null;
  private pendingSkillSlotCommand: number | null = null;
  private pendingItemSlotCommand: number | null = null;
  private pendingShurikenThrowDir: Direction4 | null = null;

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

  getQueuedMoveCommand(): TileCoord | null {
    return this.pendingMoveCommand ? { ...this.pendingMoveCommand } : null;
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
    this.pendingMoveCommand = null;
    return true;
  }

  handlePointerUp(
    button: number,
    playerX: number,
    playerY: number,
    currentFacing: Direction4,
    budget?: MovePreviewBudget,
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
      maxMoveSteps: budget?.maxMoveSteps,
      spCostPerTile: budget?.spCostPerTile,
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
    budget?: MovePreviewBudget,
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
      maxMoveSteps: budget?.maxMoveSteps,
      spCostPerTile: budget?.spCostPerTile,
    });
  }

  /**
   * Zero-latency weapon attack trigger (right-click press or optional keyboard binding).
   * Works anywhere on canvas without requiring start-radius proximity.
   * Keeps an active `dragArmed` hold intact so the player can slash while holding left-drag
   * (pre-aiming a dash outside deadzone or emergency-slashing out of deadzone charge).
   * Pass `preservePendingMove = true` when queueing Weapon as Action 2 during Action 1 of 忍走.
   */
  triggerAttack(canAttack = true, preservePendingMove = false): boolean {
    if (!canAttack) {
      return false;
    }
    if (!preservePendingMove) {
      this.pendingMoveCommand = null;
    }
    this.pendingSkillSlotCommand = null;
    this.pendingItemSlotCommand = null;
    this.pendingAttackCommand = true;
    return true;
  }

  /**
   * One-shot ninjutsu skill slot trigger (e.g., Q = slot 0, W = slot 1).
   * Cancels any active left-drag or pending move because dragging is strictly disallowed
   * during skill cast animations (drag opens only in the Stage 2 link gap between actions).
   */
  triggerSkillSlot(slotIndex: number, canCast = true): boolean {
    if (!canCast || !Number.isInteger(slotIndex) || slotIndex < 0) {
      return false;
    }
    this.dragArmed = false;
    this.pendingMoveCommand = null;
    this.pendingAttackCommand = false;
    this.pendingItemSlotCommand = null;
    this.pendingShurikenThrowDir = null;
    this.pendingSkillSlotCommand = slotIndex;
    return true;
  }

  /**
   * One-shot consumable item slot trigger (keys 1..5 -> slotIndex 0..4).
   * Cancels any active left-drag or pending move because dragging is strictly disallowed
   * during item consumption startup (drag opens in Stage 2 link gap for item 忍走).
   */
  triggerItemSlot(slotIndex: number, canUse = true): boolean {
    if (!canUse || !Number.isInteger(slotIndex) || slotIndex < 0) {
      return false;
    }
    this.dragArmed = false;
    this.pendingMoveCommand = null;
    this.pendingAttackCommand = false;
    this.pendingSkillSlotCommand = null;
    this.pendingShurikenThrowDir = null;
    this.pendingItemSlotCommand = slotIndex;
    return true;
  }

  /**
   * One-shot directional throw trigger for a held Coin Shuriken (left-click in chosen 4-way quadrant).
   * Cancels any drag/attack state so clicking to throw never starts a movement dash.
   */
  triggerShurikenThrow(dir: Direction4, canThrow = true): boolean {
    if (!canThrow) {
      return false;
    }
    this.dragArmed = false;
    this.pendingMoveCommand = null;
    this.pendingAttackCommand = false;
    this.pendingSkillSlotCommand = null;
    this.pendingItemSlotCommand = null;
    this.pendingShurikenThrowDir = dir;
    return true;
  }

  /**
   * Cancels any armed left-drag or queued move without dropping a pending skill/attack command.
   */
  cancelDrag(): void {
    this.dragArmed = false;
    this.pendingMoveCommand = null;
  }

  requestWeaponSwitch(weaponId: WeaponId): void {
    this.pendingWeaponSwitch = weaponId;
  }

  resetInput(): void {
    this.dragArmed = false;
    this.pendingMoveCommand = null;
    this.pendingAttackCommand = false;
    this.pendingWeaponSwitch = null;
    this.pendingSkillSlotCommand = null;
    this.pendingItemSlotCommand = null;
    this.pendingShurikenThrowDir = null;
  }

  sampleInput(
    playerX: number,
    playerY: number,
    currentFacing: Direction4,
    isActionLocked = false,
    options?: SampleInputOptions,
  ): FighterInput {
    let skillSlotCommand: number | null;
    if (isActionLocked) {
      if (options?.allowSkillDuringLock) {
        skillSlotCommand = this.pendingSkillSlotCommand;
        this.pendingSkillSlotCommand = null;
      } else {
        skillSlotCommand = null;
        if (!options?.retainPendingSkill) {
          this.pendingSkillSlotCommand = null;
        }
      }
    } else if (options?.retainPendingSkill) {
      skillSlotCommand = null;
    } else {
      skillSlotCommand = this.pendingSkillSlotCommand;
      this.pendingSkillSlotCommand = null;
    }

    let itemSlotCommand: number | null;
    if (isActionLocked || skillSlotCommand !== null) {
      if (isActionLocked && skillSlotCommand === null && options?.allowItemDuringLock) {
        itemSlotCommand = this.pendingItemSlotCommand;
        this.pendingItemSlotCommand = null;
      } else {
        itemSlotCommand = null;
        if (!options?.retainPendingItem) {
          this.pendingItemSlotCommand = null;
        }
      }
    } else if (options?.retainPendingItem) {
      itemSlotCommand = null;
    } else {
      itemSlotCommand = this.pendingItemSlotCommand;
      this.pendingItemSlotCommand = null;
    }

    let attackCommand: boolean;
    if (isActionLocked || skillSlotCommand !== null || itemSlotCommand !== null) {
      if (
        isActionLocked &&
        skillSlotCommand === null &&
        itemSlotCommand === null &&
        options?.allowAttackDuringLock
      ) {
        attackCommand = this.pendingAttackCommand;
        this.pendingAttackCommand = false;
      } else {
        attackCommand = false;
        if (!options?.retainPendingAttack) {
          this.pendingAttackCommand = false;
        }
      }
    } else if (options?.retainPendingAttack) {
      attackCommand = false;
    } else {
      attackCommand = this.pendingAttackCommand;
      this.pendingAttackCommand = false;
    }

    const weaponSwitch = isActionLocked ? null : this.pendingWeaponSwitch;
    this.pendingWeaponSwitch = null;

    const shurikenThrowDir = this.pendingShurikenThrowDir;
    this.pendingShurikenThrowDir = null;

    let moveCommand: TileCoord | null;
    if (isActionLocked) {
      moveCommand = null;
      if (!options?.retainPendingMove) {
        this.pendingMoveCommand = null;
      }
    } else if (
      (attackCommand || skillSlotCommand !== null || itemSlotCommand !== null) &&
      !options?.allowMoveWithAction
    ) {
      // Preserve a move queued by releasing LMB *after* RMB/Skill/Item within the same 33ms tick
      moveCommand = null;
    } else {
      moveCommand = this.pendingMoveCommand;
      this.pendingMoveCommand = null;
    }

    if (this.pointerWorld === null) {
      return {
        moveCommand,
        holdInDeadzone: false,
        facingOverride: null,
        attackCommand,
        weaponSwitch,
        skillSlotCommand,
        itemSlotCommand,
        shurikenThrowDir,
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
      !isActionLocked &&
      !attackCommand &&
      skillSlotCommand === null &&
      itemSlotCommand === null &&
      shurikenThrowDir === null &&
      moveCommand === null &&
      this.dragArmed &&
      dist <= this.dragDeadzoneTiles;

    return {
      moveCommand,
      holdInDeadzone,
      facingOverride,
      attackCommand,
      weaponSwitch,
      skillSlotCommand,
      itemSlotCommand,
      shurikenThrowDir,
    };
  }
}
