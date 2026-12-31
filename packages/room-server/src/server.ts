import { loadDefaultGameConfig, type GameConfigBundle } from '@shinobi-clash/shared-sim';

export interface ServerBootstrapInfo {
  status: 'stub';
  activeMilestone: 'M1.5';
  tickRate: number;
  mapId: string;
}

export function createServerBootstrapInfo(config: GameConfigBundle = loadDefaultGameConfig()): ServerBootstrapInfo {
  return {
    status: 'stub',
    activeMilestone: 'M1.5',
    tickRate: config.balance.tickRate,
    mapId: config.map.id,
  };
}

export * from './RoomSimulationSession.js';
export * from './RoomManager.js';
export * from './ShinobiRoomServer.js';
