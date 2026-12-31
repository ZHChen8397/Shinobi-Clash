import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import {
  NET_PROTOCOL_VERSION,
  loadDefaultGameConfig,
  parseClientMessage,
  type GameConfigBundle,
  type ServerToClientMessage,
} from '@shinobi-clash/shared-sim';
import { RoomManager } from './RoomManager.js';

export interface ShinobiRoomServerOptions {
  /** Listening TCP port (`0` selects an ephemeral OS-assigned port for tests). Default: `8787`. */
  port?: number;
  /** Listening interface (`0.0.0.0` accepts LAN connections, `127.0.0.1` restricts to localhost). Default: `0.0.0.0`. */
  host?: string;
  /** Optional custom game config bundle (defaults to `loadDefaultGameConfig()`). */
  config?: GameConfigBundle;
  /** Whether to automatically drive active matches on a 30Hz timer loop. Default: `true`. */
  autoTick?: boolean;
  /** Optional deterministic room code generator (for tests). */
  roomCodeGenerator?: () => string;
  /** Optional deterministic 32-bit match seed generator (for tests). */
  matchSeedGenerator?: () => number;
  /** Optional clock provider in ms. */
  nowMs?: () => number;
}

export interface RoomServerHealthStatus {
  status: 'ok';
  protocolVersion: number;
  tickRate: number;
  mapId: string;
  connectedClients: number;
  activeRooms: number;
  uptimeMs: number;
}

/**
 * Native Node `http` + `ws` authoritative room server for《忍影亂鬥》Shinobi Clash (S1.6).
 * - Exposes `GET /health` for liveness & diagnostics.
 * - Upgrades WebSocket connections on the same port and routes validated JSON protocol messages
 *   into `RoomManager`.
 * - Drives all active rooms on a drift-compensated fixed 30Hz simulation loop.
 */
export class ShinobiRoomServer {
  readonly config: GameConfigBundle;
  readonly roomManager: RoomManager;

  private readonly host: string;
  private readonly requestedPort: number;
  private readonly autoTick: boolean;
  private readonly nowMs: () => number;
  private readonly startedAtMs: number;

  private readonly httpServer: http.Server;
  private readonly wss: WebSocketServer;
  private readonly socketsByPlayerId = new Map<string, WebSocket>();
  private tickTimer: ReturnType<typeof setTimeout> | null = null;
  private nextTickDueMs = 0;
  private running = false;

  constructor(options: ShinobiRoomServerOptions = {}) {
    this.config = options.config ?? loadDefaultGameConfig();
    this.host = options.host ?? '0.0.0.0';
    this.requestedPort = options.port ?? 8787;
    this.autoTick = options.autoTick ?? true;
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.startedAtMs = this.nowMs();

    this.roomManager = new RoomManager({
      config: this.config,
      sink: {
        sendToPlayer: (playerId, message) => this.sendToPlayer(playerId, message),
      },
      roomCodeGenerator: options.roomCodeGenerator,
      matchSeedGenerator: options.matchSeedGenerator,
      nowMs: this.nowMs,
    });

    this.httpServer = http.createServer((req, res) => this.handleHttpRequest(req, res));
    this.wss = new WebSocketServer({ server: this.httpServer });
    this.wss.on('connection', (socket) => this.handleWsConnection(socket));
  }

  getPort(): number {
    const addr = this.httpServer.address();
    if (addr && typeof addr === 'object') {
      return (addr as AddressInfo).port;
    }
    return this.requestedPort;
  }

  getWsUrl(hostname = '127.0.0.1'): string {
    return `ws://${hostname}:${this.getPort()}`;
  }

  getHealthStatus(): RoomServerHealthStatus {
    return {
      status: 'ok',
      protocolVersion: NET_PROTOCOL_VERSION,
      tickRate: this.config.balance.tickRate,
      mapId: this.config.map.id,
      connectedClients: this.roomManager.getConnectedClientCount(),
      activeRooms: this.roomManager.getActiveRoomCount(),
      uptimeMs: Math.max(0, this.nowMs() - this.startedAtMs),
    };
  }

  async listen(): Promise<{ host: string; port: number }> {
    if (this.running) {
      return { host: this.host, port: this.getPort() };
    }

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        this.httpServer.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        this.httpServer.off('error', onError);
        resolve();
      };
      this.httpServer.once('error', onError);
      this.httpServer.once('listening', onListening);
      this.httpServer.listen(this.requestedPort, this.host);
    });

    this.running = true;
    if (this.autoTick) {
      this.startTickLoop();
    }
    return { host: this.host, port: this.getPort() };
  }

  /**
   * Manually advances all active rooms by 1 tick (primarily for deterministic integration tests
   * with `autoTick: false`).
   */
  stepTick(): number {
    return this.roomManager.tickAllActiveRooms();
  }

  async close(): Promise<void> {
    this.running = false;
    this.stopTickLoop();

    for (const socket of this.socketsByPlayerId.values()) {
      try {
        socket.terminate();
      } catch {
        // Ignore already-closed sockets during shutdown
      }
    }
    this.socketsByPlayerId.clear();

    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });

    if (this.httpServer.listening) {
      await new Promise<void>((resolve) => {
        this.httpServer.close(() => resolve());
      });
    }
  }

  private handleHttpRequest(req: IncomingMessage, res: ServerResponse): void {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.url === '/health' || req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(this.getHealthStatus()));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Not Found' }));
  }

  private handleWsConnection(socket: WebSocket): void {
    const playerId = this.roomManager.allocatePlayerId();
    this.socketsByPlayerId.set(playerId, socket);
    this.roomManager.registerClient(playerId);

    socket.on('message', (data: RawData) => {
      const text = typeof data === 'string' ? data : data.toString('utf8');
      const parsed = parseClientMessage(text);
      if (!parsed) {
        this.sendToPlayer(playerId, {
          type: 'room_error',
          code: 'INVALID_MESSAGE',
          message: '無效的封包格式。',
        });
        return;
      }
      this.roomManager.handleClientMessage(playerId, parsed);
    });

    const onClose = () => {
      if (this.socketsByPlayerId.get(playerId) === socket) {
        this.socketsByPlayerId.delete(playerId);
      }
      this.roomManager.handleDisconnect(playerId);
    };

    socket.once('close', onClose);
    socket.once('error', () => {
      // 'close' event will follow and clean up room membership
    });
  }

  private sendToPlayer(playerId: string, message: ServerToClientMessage): void {
    const socket = this.socketsByPlayerId.get(playerId);
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    try {
      socket.send(JSON.stringify(message));
    } catch {
      // Ignore transient write errors on closing sockets
    }
  }

  private startTickLoop(): void {
    this.stopTickLoop();
    const tickIntervalMs = 1000 / Math.max(1, this.config.balance.tickRate);
    this.nextTickDueMs = this.nowMs() + tickIntervalMs;

    const scheduleNext = () => {
      if (!this.running) return;
      const now = this.nowMs();
      const delayMs = Math.max(1, Math.round(this.nextTickDueMs - now));
      this.tickTimer = setTimeout(() => {
        if (!this.running) return;
        const stepNow = this.nowMs();
        // Guard against extreme clock stalls: run at most 3 catch-up ticks per wakeup
        let catchup = 0;
        while (stepNow >= this.nextTickDueMs && catchup < 3) {
          this.roomManager.tickAllActiveRooms();
          this.nextTickDueMs += tickIntervalMs;
          catchup += 1;
        }
        if (stepNow - this.nextTickDueMs > tickIntervalMs * 4) {
          this.nextTickDueMs = stepNow + tickIntervalMs;
        }
        scheduleNext();
      }, delayMs);
    };

    scheduleNext();
  }

  private stopTickLoop(): void {
    if (this.tickTimer !== null) {
      clearTimeout(this.tickTimer);
      this.tickTimer = null;
    }
  }
}
