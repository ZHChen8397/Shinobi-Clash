import type { Direction4, TeamId, TileCoord } from './config.js';

export type MoveAxis = -1 | 0 | 1;

export interface FighterInput {
  moveX: MoveAxis;
  moveY: MoveAxis;
  sprint: boolean;
  facingOverride: Direction4 | null;
}

export interface FighterState {
  id: string;
  team: TeamId;
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  vx: number;
  vy: number;
  radius: number;
  facing: Direction4;
  hp: number;
  sp: number;
  soul: number;
  coins: number;
  isMoving: boolean;
  isSprinting: boolean;
}

export interface SpawnFighterParams {
  id: string;
  team: TeamId;
  tile?: TileCoord;
  x?: number;
  y?: number;
  facing?: Direction4;
}

export interface WorldSnapshot {
  tick: number;
  tickRate: number;
  mapId: string;
  fighters: FighterState[];
}

export const IDLE_FIGHTER_INPUT: Readonly<FighterInput> = Object.freeze({
  moveX: 0,
  moveY: 0,
  sprint: false,
  facingOverride: null,
});
