import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import {
  IDLE_FIGHTER_INPUT,
  parseServerMessage,
  type ClientToServerMessage,
  type ServerToClientMessage,
} from '@shinobi-clash/shared-sim';
import { ShinobiRoomServer } from '../src/ShinobiRoomServer.js';

class TestWsClient {
  readonly ws: WebSocket;
  readonly messages: ServerToClientMessage[] = [];
  private readonly waiters: Array<{
    predicate: (msg: ServerToClientMessage) => boolean;
    resolve: (msg: ServerToClientMessage) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('message', (data) => {
      const text = typeof data === 'string' ? data : data.toString('utf8');
      const parsed = parseServerMessage(text);
      if (!parsed) return;
      this.messages.push(parsed);
      for (let i = 0; i < this.waiters.length; i += 1) {
        const w = this.waiters[i]!;
        if (w.predicate(parsed)) {
          clearTimeout(w.timer);
          this.waiters.splice(i, 1);
          w.resolve(parsed);
          i -= 1;
        }
      }
    });
  }

  static async connect(url: string): Promise<TestWsClient> {
    const ws = new WebSocket(url);
    const client = new TestWsClient(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    return client;
  }

  send(msg: ClientToServerMessage): void {
    this.ws.send(JSON.stringify(msg));
  }

  waitFor<T extends ServerToClientMessage['type']>(
    type: T,
    extraPredicate?: (msg: Extract<ServerToClientMessage, { type: T }>) => boolean,
    timeoutMs = 3000,
  ): Promise<Extract<ServerToClientMessage, { type: T }>> {
    const pred = (msg: ServerToClientMessage): msg is Extract<ServerToClientMessage, { type: T }> =>
      msg.type === type && (!extraPredicate || extraPredicate(msg as Extract<ServerToClientMessage, { type: T }>));

    const existing = this.messages.find(pred);
    if (existing) {
      return Promise.resolve(existing);
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for message type "${type}"`));
      }, timeoutMs);
      this.waiters.push({
        predicate: pred,
        resolve: resolve as (msg: ServerToClientMessage) => void,
        reject,
        timer,
      });
    });
  }

  async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }
}

function httpGetJson(url: string): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            body: JSON.parse(raw) as Record<string, unknown>,
          });
        });
      })
      .on('error', reject);
  });
}

describe('[S1.6-U1] room-server — 原生 ws 權威房間伺服器端對端連線測試', () => {
  const activeServers: ShinobiRoomServer[] = [];
  const activeClients: TestWsClient[] = [];

  afterEach(async () => {
    while (activeClients.length > 0) {
      await activeClients.pop()!.close();
    }
    while (activeServers.length > 0) {
      await activeServers.pop()!.close();
    }
  });

  it('真實 WebSocket 雙人開房、加入、換隊、開打與權威快照同步：應雙端收到一致 stateHash 與 rngSeed', async () => {
    const server = new ShinobiRoomServer({
      host: '127.0.0.1',
      port: 0,
      autoTick: false,
      roomCodeGenerator: () => 'WST789',
      matchSeedGenerator: () => 0xabcdef12,
    });
    activeServers.push(server);
    const { port } = await server.listen();
    expect(port).toBeGreaterThan(0);

    // Health endpoint returns 200 OK JSON
    const health = await httpGetJson(`http://127.0.0.1:${port}/health`);
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('ok');
    expect(health.body.tickRate).toBe(30);
    expect(health.body.mapId).toBe('arena_01');

    const wsUrl = server.getWsUrl('127.0.0.1');
    const c1 = await TestWsClient.connect(wsUrl);
    const c2 = await TestWsClient.connect(wsUrl);
    activeClients.push(c1, c2);

    const w1 = await c1.waitFor('welcome');
    const w2 = await c2.waitFor('welcome');
    expect(w1.playerId).not.toBe(w2.playerId);

    // Ping/Pong RTT probe
    c1.send({ type: 'ping', clientTimeMs: 12345 });
    const pong = await c1.waitFor('pong');
    expect(pong.clientTimeMs).toBe(12345);

    // C1 creates room -> WST789
    c1.send({ type: 'room_create', nickname: '玩家甲', weaponId: 'kunai' });
    const r1 = await c1.waitFor('room_state', (m) => m.room.roomCode === 'WST789');
    expect(r1.room.players).toHaveLength(1);

    // C2 joins room -> auto assigned Blue
    c2.send({ type: 'room_join', roomCode: 'WST789', nickname: '玩家乙', weaponId: 'katana' });
    const r2 = await c2.waitFor('room_state', (m) => m.room.players.length === 2);
    expect(r2.room.players.find((p) => p.playerId === w2.playerId)?.team).toBe('blue');

    // C1 starts match
    c1.send({ type: 'room_start_match' });
    const [ms1, ms2] = await Promise.all([
      c1.waitFor('match_start'),
      c2.waitFor('match_start'),
    ]);
    expect(ms1.rngSeed).toBe(0xabcdef12);
    expect(ms2.rngSeed).toBe(0xabcdef12);
    expect(ms1.yourFighterId).toBe('red_1');
    expect(ms2.yourFighterId).toBe('blue_1');
    expect(ms1.stateHash).toBe(ms2.stateHash);

    // C1 submits a cardinal dash east & C2 submits a katana slash
    c1.send({
      type: 'player_input',
      seq: 1,
      input: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 4, y: 7 }, facingOverride: 'E' },
    });
    c2.send({
      type: 'player_input',
      seq: 1,
      input: { ...IDLE_FIGHTER_INPUT, attackCommand: true, facingOverride: 'W' },
    });

    // Wait briefly for loopback WS frames to arrive before stepping 1 authoritative tick
    await new Promise((r) => setTimeout(r, 30));
    expect(server.stepTick()).toBe(1);

    const [snap1, snap2] = await Promise.all([
      c1.waitFor('world_snapshot', (m) => m.tick === 1),
      c2.waitFor('world_snapshot', (m) => m.tick === 1),
    ]);
    expect(snap1.stateHash).toBe(snap2.stateHash);
    expect(snap1.ackInputSeqByPlayer[w1.playerId]).toBe(1);
    expect(snap1.ackInputSeqByPlayer[w2.playerId]).toBe(1);
    expect(snap1.snapshot.fighters.find((f) => f.id === 'red_1')?.isMoving).toBe(true);
    expect(snap1.snapshot.fighters.find((f) => f.id === 'blue_1')?.attackPhase).toBe('startup');
  });

  it('autoTick 30Hz 自主運轉：應在未手動步進下自動持續廣播遞增 tick 之權威快照', async () => {
    const server = new ShinobiRoomServer({
      host: '127.0.0.1',
      port: 0,
      autoTick: true,
    });
    activeServers.push(server);
    await server.listen();

    const c1 = await TestWsClient.connect(server.getWsUrl('127.0.0.1'));
    activeClients.push(c1);
    await c1.waitFor('welcome');

    c1.send({ type: 'room_create', nickname: '自動步進測試' });
    await c1.waitFor('room_state');
    c1.send({ type: 'room_start_match' });
    await c1.waitFor('match_start');

    // Should organically reach tick >= 3 within ~350ms at 30Hz
    const snap = await c1.waitFor('world_snapshot', (m) => m.tick >= 3, 2000);
    expect(snap.tick).toBeGreaterThanOrEqual(3);
    expect(snap.snapshot.fighters).toHaveLength(6);
  });
});
