import type { Direction4, GameConfigBundle } from '../types/config.js';
import {
  IDLE_FIGHTER_INPUT,
  type FighterInput,
  type FighterState,
  type MoveAxis,
  type SpawnFighterParams,
  type WorldSnapshot,
} from '../types/sim.js';
import { computeWorldStateHash } from './hash.js';

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function resolveMovementFacing(
  moveX: MoveAxis,
  moveY: MoveAxis,
  currentFacing: Direction4,
): Direction4 {
  if (moveX === 0 && moveY === 0) return currentFacing;
  if (moveX !== 0 && moveY === 0) return moveX > 0 ? 'E' : 'W';
  if (moveY !== 0 && moveX === 0) return moveY > 0 ? 'S' : 'N';
  if ((moveX > 0 && currentFacing === 'E') || (moveX < 0 && currentFacing === 'W')) {
    return currentFacing;
  }
  if ((moveY > 0 && currentFacing === 'S') || (moveY < 0 && currentFacing === 'N')) {
    return currentFacing;
  }
  return moveX > 0 ? 'E' : 'W';
}

function cloneFighter(fighter: FighterState): FighterState {
  return { ...fighter };
}

/**
 * Deterministic 30Hz simulation world with zero rendering or DOM dependencies.
 * All time progression occurs strictly via discrete integer ticks (`step`).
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

    const x = normalizeZero(clamp(rawX, radius, this.config.map.width - radius));
    const y = normalizeZero(clamp(rawY, radius, this.config.map.height - radius));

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
      isSprinting: false,
    };

    this.fighters.set(fighter.id, fighter);
    return cloneFighter(fighter);
  }

  resetFighterPosition(id: string, tileX: number, tileY: number, facing?: Direction4): void {
    const fighter = this.fighters.get(id);
    if (!fighter) return;
    const x = normalizeZero(clamp(tileX + 0.5, fighter.radius, this.config.map.width - fighter.radius));
    const y = normalizeZero(clamp(tileY + 0.5, fighter.radius, this.config.map.height - fighter.radius));
    fighter.x = x;
    fighter.y = y;
    fighter.prevX = x;
    fighter.prevY = y;
    fighter.vx = 0;
    fighter.vy = 0;
    fighter.isMoving = false;
    fighter.isSprinting = false;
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
    const dt = this.fixedDtSec;
    const { walkSpeedTilesPerSec, sprintSpeedTilesPerSec } = this.config.balance.fighter;
    const sortedIds = Array.from(this.fighters.keys()).sort((a, b) => a.localeCompare(b));

    for (const id of sortedIds) {
      const fighter = this.fighters.get(id);
      if (!fighter) continue;

      const input = inputsByFighter[id] ?? IDLE_FIGHTER_INPUT;
      fighter.prevX = fighter.x;
      fighter.prevY = fighter.y;

      fighter.facing =
        input.facingOverride !== null
          ? input.facingOverride
          : resolveMovementFacing(input.moveX, input.moveY, fighter.facing);

      const isMoving = input.moveX !== 0 || input.moveY !== 0;
      const isSprinting = isMoving && input.sprint;

      let desiredVx = 0;
      let desiredVy = 0;
      if (isMoving) {
        const speed = isSprinting ? sprintSpeedTilesPerSec : walkSpeedTilesPerSec;
        const norm = input.moveX !== 0 && input.moveY !== 0 ? Math.SQRT2 : 1;
        desiredVx = (input.moveX / norm) * speed;
        desiredVy = (input.moveY / norm) * speed;
      }

      const nextX = clamp(
        fighter.x + desiredVx * dt,
        fighter.radius,
        this.config.map.width - fighter.radius,
      );
      const nextY = clamp(
        fighter.y + desiredVy * dt,
        fighter.radius,
        this.config.map.height - fighter.radius,
      );

      fighter.x = normalizeZero(nextX);
      fighter.y = normalizeZero(nextY);
      fighter.vx = normalizeZero((fighter.x - fighter.prevX) * this.tickRate);
      fighter.vy = normalizeZero((fighter.y - fighter.prevY) * this.tickRate);
      fighter.isMoving = isMoving;
      fighter.isSprinting = isSprinting;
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
