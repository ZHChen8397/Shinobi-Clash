import type { Direction4, GameConfigBundle } from '../types/config.js';
import {
  IDLE_FIGHTER_INPUT,
  type FighterInput,
  type FighterState,
  type SpawnFighterParams,
  type WorldSnapshot,
} from '../types/sim.js';
import { isTileWalkable, traceCardinalGridPath } from './gridCollision.js';
import { computeWorldStateHash } from './hash.js';

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function clampInt(value: number, min: number, max: number): number {
  const rounded = Math.trunc(value);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

function cloneFighter(fighter: FighterState): FighterState {
  return { ...fighter };
}

/**
 * Deterministic 30Hz simulation world with zero rendering or DOM dependencies.
 * All time progression occurs strictly via discrete integer ticks (`step`).
 * Movement is strictly 4-directional (N / S / E / W) grid drag-and-release
 * executing a snappy fixed-duration dash (`dashDurationTicks`, ~167ms) with quadratic ease-out.
 */
export class SimulationWorld {
  readonly config: GameConfigBundle;
  readonly tickRate: number;
  readonly fixedDtSec: number;

  private tick = 0;
  private readonly fighters = new Map<string, FighterState>();

  constructor(config: GameConfigBundle) {
    this.config = config;
    this.tickRate = config.balance.tickRate;
    this.fixedDtSec = 1 / this.tickRate;
  }

  getTick(): number {
    return this.tick;
  }

  spawnFighter(params: SpawnFighterParams): FighterState {
    if (this.fighters.has(params.id)) {
      throw new Error(`Fighter "${params.id}" already exists in SimulationWorld`);
    }

    const defaultSpawn =
      params.team === 'red'
        ? (this.config.map.spawns.red[1] ?? this.config.map.spawns.red[0])
        : (this.config.map.spawns.blue[1] ?? this.config.map.spawns.blue[0]);

    const radius = this.config.balance.fighter.collisionRadiusTiles;
    const rawX =
      params.x !== undefined
        ? params.x
        : params.tile !== undefined
          ? params.tile.x + 0.5
          : (defaultSpawn?.x ?? 1) + 0.5;
    const rawY =
      params.y !== undefined
        ? params.y
        : params.tile !== undefined
          ? params.tile.y + 0.5
          : (defaultSpawn?.y ?? 1) + 0.5;

    const x = normalizeZero(clamp(rawX, 1 + radius, this.config.map.width - 1 - radius));
    const y = normalizeZero(clamp(rawY, 1 + radius, this.config.map.height - 1 - radius));
    const spawnTileX = Math.floor(x);
    const spawnTileY = Math.floor(y);
    if (!isTileWalkable(this.config.map, spawnTileX, spawnTileY)) {
      throw new Error(`Spawn tile (${spawnTileX}, ${spawnTileY}) is blocked by cover or wall`);
    }

    const fighter: FighterState = {
      id: params.id,
      team: params.team,
      x,
      y,
      prevX: x,
      prevY: y,
      vx: 0,
      vy: 0,
      radius,
      facing: params.facing ?? (params.team === 'red' ? 'E' : 'W'),
      hp: this.config.balance.fighter.maxHp,
      sp: this.config.balance.fighter.maxSp,
      soul: 0,
      coins: this.config.balance.economy.startingCoins,
      isMoving: false,
      moveDir: null,
      moveStartX: null,
      moveStartY: null,
      moveTargetX: null,
      moveTargetY: null,
      moveElapsedTicks: 0,
      moveDurationTicks: 0,
      isHoldingDeadzone: false,
    };

    this.fighters.set(fighter.id, fighter);
    return cloneFighter(fighter);
  }

  resetFighterPosition(id: string, tileX: number, tileY: number, facing?: Direction4): void {
    const fighter = this.fighters.get(id);
    if (!fighter) return;
    const minX = 1;
    const maxX = Math.max(1, this.config.map.width - 2);
    const minY = 1;
    const maxY = Math.max(1, this.config.map.height - 2);
    const x = normalizeZero(clampInt(tileX, minX, maxX) + 0.5);
    const y = normalizeZero(clampInt(tileY, minY, maxY) + 0.5);
    fighter.x = x;
    fighter.y = y;
    fighter.prevX = x;
    fighter.prevY = y;
    fighter.vx = 0;
    fighter.vy = 0;
    fighter.isMoving = false;
    fighter.moveDir = null;
    fighter.moveStartX = null;
    fighter.moveStartY = null;
    fighter.moveTargetX = null;
    fighter.moveTargetY = null;
    fighter.moveElapsedTicks = 0;
    fighter.moveDurationTicks = 0;
    fighter.isHoldingDeadzone = false;
    if (facing !== undefined) {
      fighter.facing = facing;
    }
  }

  getFighter(id: string): FighterState | undefined {
    const fighter = this.fighters.get(id);
    return fighter ? cloneFighter(fighter) : undefined;
  }

  getFighters(): FighterState[] {
    return Array.from(this.fighters.values())
      .sort((a, b) => a.id.localeCompare(b.id))
      .map(cloneFighter);
  }

  step(inputsByFighter: Readonly<Record<string, FighterInput>> = {}): WorldSnapshot {
    const dashDurationTicks = this.config.balance.fighter.dashDurationTicks;
    const minTileX = 1;
    const maxTileX = Math.max(1, this.config.map.width - 2);
    const minTileY = 1;
    const maxTileY = Math.max(1, this.config.map.height - 2);
    const sortedIds = Array.from(this.fighters.keys()).sort((a, b) => a.localeCompare(b));

    for (const id of sortedIds) {
      const fighter = this.fighters.get(id);
      if (!fighter) continue;

      const input = inputsByFighter[id] ?? IDLE_FIGHTER_INPUT;
      fighter.prevX = fighter.x;
      fighter.prevY = fighter.y;

      // Accept a new 4-way grid move command ONLY when stationary (transit is strictly locked).
      if (!fighter.isMoving && input.moveCommand !== null) {
        const curTileX = clampInt(Math.floor(fighter.x), minTileX, maxTileX);
        const curTileY = clampInt(Math.floor(fighter.y), minTileY, maxTileY);
        const rawCmdX = Number.isFinite(input.moveCommand.x)
          ? Math.round(input.moveCommand.x)
          : curTileX;
        const rawCmdY = Number.isFinite(input.moveCommand.y)
          ? Math.round(input.moveCommand.y)
          : curTileY;

        const diffX = rawCmdX - curTileX;
        const diffY = rawCmdY - curTileY;

        if (diffX !== 0 || diffY !== 0) {
          let moveDir: Direction4;
          let requestedSteps: number;

          // Enforce pure 4-way cardinal lock (diagonals are impossible even with malformed inputs)
          if (Math.abs(diffX) >= Math.abs(diffY)) {
            moveDir = diffX > 0 ? 'E' : 'W';
            requestedSteps = Math.abs(diffX);
          } else {
            moveDir = diffY > 0 ? 'S' : 'N';
            requestedSteps = Math.abs(diffY);
          }

          // Authoritative 4-way grid cover raycast (stops cleanly in front of '#' cover or border)
          const ray = traceCardinalGridPath(
            this.config.map,
            { x: curTileX, y: curTileY },
            moveDir,
            requestedSteps,
          );

          fighter.facing = moveDir;
          if (ray.targetTile !== null) {
            fighter.isMoving = true;
            fighter.moveDir = moveDir;
            fighter.moveStartX = fighter.x;
            fighter.moveStartY = fighter.y;
            fighter.moveTargetX = ray.targetTile.x + 0.5;
            fighter.moveTargetY = ray.targetTile.y + 0.5;
            fighter.moveElapsedTicks = 0;
            fighter.moveDurationTicks = dashDurationTicks;
            fighter.isHoldingDeadzone = false;
          }
        }
      }

      if (
        fighter.isMoving &&
        fighter.moveStartX !== null &&
        fighter.moveStartY !== null &&
        fighter.moveTargetX !== null &&
        fighter.moveTargetY !== null &&
        fighter.moveDurationTicks > 0
      ) {
        fighter.moveElapsedTicks += 1;

        if (fighter.moveElapsedTicks >= fighter.moveDurationTicks) {
          fighter.x = normalizeZero(fighter.moveTargetX);
          fighter.y = normalizeZero(fighter.moveTargetY);
          fighter.isMoving = false;
          fighter.moveDir = null;
          fighter.moveStartX = null;
          fighter.moveStartY = null;
          fighter.moveTargetX = null;
          fighter.moveTargetY = null;
          fighter.moveElapsedTicks = 0;
          fighter.moveDurationTicks = 0;
        } else {
          // Quadratic ease-out: bursts rapidly out of origin and snaps crisply into target tile
          const u = fighter.moveElapsedTicks / fighter.moveDurationTicks;
          const eased = 1 - (1 - u) * (1 - u);
          fighter.x = normalizeZero(
            fighter.moveStartX + (fighter.moveTargetX - fighter.moveStartX) * eased,
          );
          fighter.y = normalizeZero(
            fighter.moveStartY + (fighter.moveTargetY - fighter.moveStartY) * eased,
          );
        }

        fighter.vx = normalizeZero((fighter.x - fighter.prevX) * this.tickRate);
        fighter.vy = normalizeZero((fighter.y - fighter.prevY) * this.tickRate);
        fighter.isHoldingDeadzone = false;
      } else {
        fighter.vx = 0;
        fighter.vy = 0;
        fighter.isMoving = false;
        fighter.moveDir = null;
        fighter.moveStartX = null;
        fighter.moveStartY = null;
        fighter.moveTargetX = null;
        fighter.moveTargetY = null;
        fighter.moveElapsedTicks = 0;
        fighter.moveDurationTicks = 0;
        fighter.isHoldingDeadzone = input.holdInDeadzone;
        if (input.facingOverride !== null) {
          fighter.facing = input.facingOverride;
        }
      }
    }

    this.tick += 1;
    return this.getSnapshot();
  }

  getSnapshot(): WorldSnapshot {
    return {
      tick: this.tick,
      tickRate: this.tickRate,
      mapId: this.config.map.id,
      fighters: this.getFighters(),
    };
  }

  getStateHash(): string {
    return computeWorldStateHash(this.getSnapshot());
  }
}
