import {
  MAX_PLAYERS_PER_ROOM,
  MAX_PLAYERS_PER_TEAM,
  NET_PROTOCOL_VERSION,
  buildRoomSlotPreviews,
  createDefaultRoomSettings,
  fighterIdForTeamSlot,
  generateRandomMatchSeed,
  generateRoomCode,
  isValidRoomCode,
  normalizePrngSeed,
  normalizeRoomCode,
  sanitizeNickname,
  sanitizeRoomSettingsPatch,
  validateItemLoadout,
  type ClientToServerMessage,
  type FighterInput,
  type GameConfigBundle,
  type ItemLoadoutEntry,
  type RoomErrorCode,
  type RoomPhase,
  type RoomPlayerState,
  type RoomSettings,
  type RoomStateSnapshot,
  type ServerToClientMessage,
  type TeamId,
  type TeamSlotIndex,
} from '@shinobi-clash/shared-sim';
import { RoomSimulationSession } from './RoomSimulationSession.js';

export interface RoomMessageSink {
  sendToPlayer: (playerId: string, message: ServerToClientMessage) => void;
}

export interface RoomManagerOptions {
  config: GameConfigBundle;
  sink: RoomMessageSink;
  /** Optional custom 6-char room code generator (for deterministic tests). */
  roomCodeGenerator?: () => string;
  /** Optional custom 32-bit match rngSeed generator (for deterministic tests). */
  matchSeedGenerator?: () => number;
  /** Optional clock provider in ms. */
  nowMs?: () => number;
}

interface InternalRoom {
  roomCode: string;
  phase: RoomPhase;
  hostPlayerId: string;
  settings: RoomSettings;
  players: RoomPlayerState[];
  activeMatchSeed: number | null;
  matchNumber: number;
  session: RoomSimulationSession | null;
}

interface ConnectedClientRecord {
  playerId: string;
  nickname: string;
  roomCode: string | null;
}

const TEAM_SLOT_INDICES: readonly TeamSlotIndex[] = [0, 1, 2];

/**
 * Pure authoritative room lifecycle & lobby/match coordinator for `room-server`.
 * Manages 6-char room codes, team switching (max 3 per team), loadout validation,
 * AI autofill previews, host failover, random 32-bit `rngSeed` distribution, and
 * 30Hz authoritative simulation stepping across all active rooms.
 */
export class RoomManager {
  readonly config: GameConfigBundle;
  private readonly sink: RoomMessageSink;
  private readonly roomCodeGenerator: () => string;
  private readonly matchSeedGenerator: () => number;
  private readonly nowMs: () => number;

  private nextPlayerSeq = 1;
  private readonly clients = new Map<string, ConnectedClientRecord>();
  private readonly rooms = new Map<string, InternalRoom>();

  constructor(options: RoomManagerOptions) {
    this.config = options.config;
    this.sink = options.sink;
    this.roomCodeGenerator = options.roomCodeGenerator ?? (() => generateRoomCode());
    this.matchSeedGenerator = options.matchSeedGenerator ?? (() => generateRandomMatchSeed());
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  allocatePlayerId(): string {
    return `p_${this.nextPlayerSeq++}`;
  }

  registerClient(preferredPlayerId?: string): string {
    const playerId = preferredPlayerId ?? this.allocatePlayerId();
    const defaultNick = `忍者${playerId.replace(/^p_/, '')}`;
    this.clients.set(playerId, {
      playerId,
      nickname: defaultNick,
      roomCode: null,
    });
    this.sink.sendToPlayer(playerId, {
      type: 'welcome',
      protocolVersion: NET_PROTOCOL_VERSION,
      playerId,
      tickRate: this.config.balance.tickRate,
      mapId: this.config.map.id,
      serverTimeMs: this.nowMs(),
    });
    return playerId;
  }

  getConnectedClientCount(): number {
    return this.clients.size;
  }

  getActiveRoomCount(): number {
    return this.rooms.size;
  }

  getRoomCodes(): string[] {
    return [...this.rooms.keys()];
  }

  getRoomStateSnapshot(roomCode: string): RoomStateSnapshot | null {
    const room = this.rooms.get(normalizeRoomCode(roomCode));
    if (!room) return null;
    return this.buildRoomSnapshot(room);
  }

  getRoomSession(roomCode: string): RoomSimulationSession | null {
    return this.rooms.get(normalizeRoomCode(roomCode))?.session ?? null;
  }

  handleClientMessage(playerId: string, msg: ClientToServerMessage): void {
    const client = this.clients.get(playerId);
    if (!client) return;

    switch (msg.type) {
      case 'hello': {
        if (msg.nickname !== undefined) {
          client.nickname = sanitizeNickname(msg.nickname, client.nickname);
        }
        return;
      }
      case 'ping': {
        this.sink.sendToPlayer(playerId, {
          type: 'pong',
          clientTimeMs: msg.clientTimeMs,
          serverTimeMs: this.nowMs(),
        });
        return;
      }
      case 'room_create': {
        this.handleCreateRoom(client, msg);
        return;
      }
      case 'room_join': {
        this.handleJoinRoom(client, msg);
        return;
      }
      case 'room_leave': {
        this.handleLeaveRoom(client, 'user_left');
        return;
      }
      case 'room_switch_team': {
        this.handleSwitchTeam(client, msg.targetTeam);
        return;
      }
      case 'room_update_loadout': {
        this.handleUpdateLoadout(client, msg);
        return;
      }
      case 'room_update_settings': {
        this.handleUpdateSettings(client, msg.settings);
        return;
      }
      case 'room_set_ready': {
        this.handleSetReady(client, msg.ready);
        return;
      }
      case 'room_start_match': {
        this.handleStartMatch(client, false);
        return;
      }
      case 'room_rematch': {
        this.handleStartMatch(client, true);
        return;
      }
      case 'room_return_lobby': {
        this.handleReturnLobby(client);
        return;
      }
      case 'player_input': {
        this.handlePlayerInput(client, msg.seq, msg.input);
        return;
      }
    }
  }

  handleDisconnect(playerId: string): void {
    const client = this.clients.get(playerId);
    if (!client) return;
    const roomCode = client.roomCode;
    this.clients.delete(playerId);

    if (!roomCode) return;
    const room = this.rooms.get(roomCode);
    if (!room) return;

    if (room.phase === 'in_match') {
      const player = room.players.find((p) => p.playerId === playerId);
      if (player) {
        player.connected = false;
      }
      room.session?.setPlayerConnected(playerId, false);

      const remainingConnected = room.players.filter((p) => p.connected);
      if (remainingConnected.length === 0) {
        room.session = null;
        this.rooms.delete(room.roomCode);
        return;
      }
      if (room.hostPlayerId === playerId) {
        this.transferHost(room, remainingConnected[0]!.playerId);
      }
      this.broadcastRoomState(room);
      return;
    }

    // Lobby or post_match: remove immediately
    this.removePlayerFromRoom(room, playerId);
  }

  /**
   * Advances every `in_match` room by exactly 1 authoritative simulation tick (30Hz)
   * and broadcasts `world_snapshot` (plus `match_end` + updated `room_state` on match completion).
   */
  tickAllActiveRooms(): number {
    let steppedCount = 0;
    const now = this.nowMs();

    for (const room of this.rooms.values()) {
      if (room.phase !== 'in_match' || !room.session) continue;

      const result = room.session.stepOneTick();
      steppedCount += 1;

      const snapshotMsg: ServerToClientMessage = {
        type: 'world_snapshot',
        roomCode: room.roomCode,
        matchNumber: room.matchNumber,
        tick: result.tick,
        serverTimeMs: now,
        stateHash: result.stateHash,
        ackInputSeqByPlayer: result.ackInputSeqByPlayer,
        snapshot: result.snapshot,
      };
      this.broadcastToConnectedPlayers(room, snapshotMsg);

      if (result.matchEnded && result.settlement) {
        room.phase = 'post_match';
        const endMsg: ServerToClientMessage = {
          type: 'match_end',
          roomCode: room.roomCode,
          matchNumber: room.matchNumber,
          rngSeed: room.session.rngSeed,
          tick: result.tick,
          stateHash: result.stateHash,
          summary: result.settlement,
        };
        this.broadcastToConnectedPlayers(room, endMsg);
        this.broadcastRoomState(room);
      }
    }

    return steppedCount;
  }

  private sendError(playerId: string, code: RoomErrorCode, message: string): void {
    this.sink.sendToPlayer(playerId, {
      type: 'room_error',
      code,
      message,
    });
  }

  private allocateUniqueRoomCode(): string {
    for (let attempt = 0; attempt < 64; attempt += 1) {
      const candidate = normalizeRoomCode(this.roomCodeGenerator());
      if (isValidRoomCode(candidate) && !this.rooms.has(candidate)) {
        return candidate;
      }
    }
    // Fallback to fresh CSPRNG code if custom generator collided
    for (let attempt = 0; attempt < 64; attempt += 1) {
      const candidate = generateRoomCode();
      if (!this.rooms.has(candidate)) {
        return candidate;
      }
    }
    throw new Error('Unable to allocate a unique 6-character room code.');
  }

  private findFreeSlotIndex(room: InternalRoom, team: TeamId): TeamSlotIndex | null {
    for (const slotIndex of TEAM_SLOT_INDICES) {
      const taken = room.players.some((p) => p.team === team && p.slotIndex === slotIndex);
      if (!taken) return slotIndex;
    }
    return null;
  }

  private pickAutoJoinTeam(room: InternalRoom): TeamId | null {
    const redCount = room.players.filter((p) => p.team === 'red').length;
    const blueCount = room.players.filter((p) => p.team === 'blue').length;
    if (redCount >= MAX_PLAYERS_PER_TEAM && blueCount >= MAX_PLAYERS_PER_TEAM) {
      return null;
    }
    if (redCount <= blueCount && redCount < MAX_PLAYERS_PER_TEAM) {
      return 'red';
    }
    if (blueCount < MAX_PLAYERS_PER_TEAM) {
      return 'blue';
    }
    return 'red';
  }

  private resolveValidatedLoadout(
    requested: ItemLoadoutEntry[] | undefined,
  ): { ok: true; loadout: ItemLoadoutEntry[] } | { ok: false; reason: string } {
    if (!requested) {
      return {
        ok: true,
        loadout: this.config.items.defaultLoadout.map((entry) => ({ ...entry })),
      };
    }
    const check = validateItemLoadout(requested, this.config.items);
    if (!check.ok) {
      return {
        ok: false,
        reason: check.errors.join('；') || '道具配裝超過上限（最多 12 顆／19 點）',
      };
    }
    return {
      ok: true,
      loadout: requested.map((entry) => ({ ...entry })),
    };
  }

  private handleCreateRoom(
    client: ConnectedClientRecord,
    msg: Extract<ClientToServerMessage, { type: 'room_create' }>,
  ): void {
    if (client.roomCode !== null) {
      this.sendError(client.playerId, 'ALREADY_IN_ROOM', '你已在房間內，請先離開目前房間。');
      return;
    }

    const loadoutRes = this.resolveValidatedLoadout(msg.itemLoadout);
    if (!loadoutRes.ok) {
      this.sendError(client.playerId, 'INVALID_LOADOUT', loadoutRes.reason);
      return;
    }

    const nickname = sanitizeNickname(msg.nickname, client.nickname);
    client.nickname = nickname;

    const roomCode = this.allocateUniqueRoomCode();
    const settings = sanitizeRoomSettingsPatch(
      createDefaultRoomSettings(this.config),
      msg.settings,
    );

    const hostPlayer: RoomPlayerState = {
      playerId: client.playerId,
      nickname,
      team: 'red',
      slotIndex: 0,
      fighterId: fighterIdForTeamSlot('red', 0),
      weaponId: msg.weaponId ?? 'kunai',
      itemLoadout: loadoutRes.loadout,
      ready: true,
      isHost: true,
      connected: true,
    };

    const room: InternalRoom = {
      roomCode,
      phase: 'lobby',
      hostPlayerId: client.playerId,
      settings,
      players: [hostPlayer],
      activeMatchSeed: null,
      matchNumber: 0,
      session: null,
    };

    this.rooms.set(roomCode, room);
    client.roomCode = roomCode;
    this.broadcastRoomState(room);
  }

  private handleJoinRoom(
    client: ConnectedClientRecord,
    msg: Extract<ClientToServerMessage, { type: 'room_join' }>,
  ): void {
    if (client.roomCode !== null) {
      this.sendError(client.playerId, 'ALREADY_IN_ROOM', '你已在房間內，請先離開目前房間。');
      return;
    }

    const code = normalizeRoomCode(msg.roomCode);
    if (!isValidRoomCode(code)) {
      this.sendError(client.playerId, 'INVALID_ROOM_CODE', '房間代碼格式錯誤（需為 6 碼有效代碼）。');
      return;
    }

    const room = this.rooms.get(code);
    if (!room) {
      this.sendError(client.playerId, 'ROOM_NOT_FOUND', `找不到房間 ${code}。`);
      return;
    }

    if (room.phase !== 'lobby') {
      this.sendError(client.playerId, 'MATCH_ALREADY_STARTED', `房間 ${code} 正在對戰或結算中，無法加入。`);
      return;
    }

    if (room.players.length >= MAX_PLAYERS_PER_ROOM) {
      this.sendError(client.playerId, 'ROOM_FULL', `房間 ${code} 已滿（6/6）。`);
      return;
    }

    const team = this.pickAutoJoinTeam(room);
    if (!team) {
      this.sendError(client.playerId, 'ROOM_FULL', `房間 ${code} 已滿（6/6）。`);
      return;
    }
    const slotIndex = this.findFreeSlotIndex(room, team);
    if (slotIndex === null) {
      this.sendError(client.playerId, 'ROOM_FULL', `房間 ${code} 已無可用空位。`);
      return;
    }

    const loadoutRes = this.resolveValidatedLoadout(msg.itemLoadout);
    if (!loadoutRes.ok) {
      this.sendError(client.playerId, 'INVALID_LOADOUT', loadoutRes.reason);
      return;
    }

    const nickname = sanitizeNickname(msg.nickname, client.nickname);
    client.nickname = nickname;

    const joinedPlayer: RoomPlayerState = {
      playerId: client.playerId,
      nickname,
      team,
      slotIndex,
      fighterId: fighterIdForTeamSlot(team, slotIndex),
      weaponId: msg.weaponId ?? 'kunai',
      itemLoadout: loadoutRes.loadout,
      ready: false,
      isHost: false,
      connected: true,
    };

    room.players.push(joinedPlayer);
    client.roomCode = room.roomCode;
    this.broadcastRoomState(room);
  }

  private handleLeaveRoom(
    client: ConnectedClientRecord,
    reason: 'user_left' | 'kicked' | 'room_closed',
  ): void {
    if (!client.roomCode) {
      this.sendError(client.playerId, 'NOT_IN_ROOM', '你目前不在任何房間內。');
      return;
    }

    const room = this.rooms.get(client.roomCode);
    client.roomCode = null;
    this.sink.sendToPlayer(client.playerId, {
      type: 'room_left',
      reason,
    });

    if (!room) return;

    if (room.phase === 'in_match') {
      const player = room.players.find((p) => p.playerId === client.playerId);
      if (player) {
        player.connected = false;
      }
      room.session?.setPlayerConnected(client.playerId, false);
      const remainingConnected = room.players.filter((p) => p.connected);
      if (remainingConnected.length === 0) {
        room.session = null;
        this.rooms.delete(room.roomCode);
        return;
      }
      if (room.hostPlayerId === client.playerId) {
        this.transferHost(room, remainingConnected[0]!.playerId);
      }
      this.broadcastRoomState(room);
      return;
    }

    this.removePlayerFromRoom(room, client.playerId);
  }

  private handleSwitchTeam(client: ConnectedClientRecord, targetTeam: TeamId): void {
    const room = this.requireRoom(client);
    if (!room) return;
    if (room.phase !== 'lobby') {
      this.sendError(client.playerId, 'INVALID_STATE', '對戰中無法換隊，請於大廳階段切換。');
      return;
    }
    const player = room.players.find((p) => p.playerId === client.playerId);
    if (!player) return;
    if (player.team === targetTeam) {
      this.broadcastRoomState(room);
      return;
    }

    const freeSlot = this.findFreeSlotIndex(room, targetTeam);
    if (freeSlot === null) {
      const teamZh = targetTeam === 'red' ? '紅隊' : '藍隊';
      this.sendError(client.playerId, 'TEAM_FULL', `${teamZh}已滿（3/3），無法換隊。`);
      return;
    }

    player.team = targetTeam;
    player.slotIndex = freeSlot;
    player.fighterId = fighterIdForTeamSlot(targetTeam, freeSlot);
    if (!player.isHost) {
      player.ready = false;
    }
    this.broadcastRoomState(room);
  }

  private handleUpdateLoadout(
    client: ConnectedClientRecord,
    msg: Extract<ClientToServerMessage, { type: 'room_update_loadout' }>,
  ): void {
    const room = this.requireRoom(client);
    if (!room) return;
    if (room.phase !== 'lobby') {
      this.sendError(client.playerId, 'INVALID_STATE', '對戰開始後不可修改配裝。');
      return;
    }
    const player = room.players.find((p) => p.playerId === client.playerId);
    if (!player) return;

    if (msg.itemLoadout !== undefined) {
      const loadoutRes = this.resolveValidatedLoadout(msg.itemLoadout);
      if (!loadoutRes.ok) {
        this.sendError(client.playerId, 'INVALID_LOADOUT', loadoutRes.reason);
        return;
      }
      player.itemLoadout = loadoutRes.loadout;
    }
    if (msg.weaponId !== undefined) {
      player.weaponId = msg.weaponId;
    }
    if (msg.nickname !== undefined) {
      const nick = sanitizeNickname(msg.nickname, player.nickname);
      player.nickname = nick;
      client.nickname = nick;
    }

    this.broadcastRoomState(room);
  }

  private handleUpdateSettings(
    client: ConnectedClientRecord,
    patch: Partial<RoomSettings>,
  ): void {
    const room = this.requireRoom(client);
    if (!room) return;
    if (room.hostPlayerId !== client.playerId) {
      this.sendError(client.playerId, 'NOT_HOST', '僅房主可調整房間規則與補位 AI 難度。');
      return;
    }
    if (room.phase !== 'lobby') {
      this.sendError(client.playerId, 'INVALID_STATE', '僅於大廳階段可調整房間規則。');
      return;
    }
    room.settings = sanitizeRoomSettingsPatch(room.settings, patch);
    this.broadcastRoomState(room);
  }

  private handleSetReady(client: ConnectedClientRecord, ready: boolean): void {
    const room = this.requireRoom(client);
    if (!room) return;
    if (room.phase !== 'lobby') {
      this.sendError(client.playerId, 'INVALID_STATE', '僅於大廳階段可切換準備狀態。');
      return;
    }
    const player = room.players.find((p) => p.playerId === client.playerId);
    if (!player) return;
    player.ready = Boolean(ready);
    this.broadcastRoomState(room);
  }

  private handleStartMatch(client: ConnectedClientRecord, isRematch: boolean): void {
    const room = this.requireRoom(client);
    if (!room) return;
    if (room.hostPlayerId !== client.playerId) {
      this.sendError(client.playerId, 'NOT_HOST', '僅房主可開始對戰。');
      return;
    }
    if (isRematch) {
      if (room.phase !== 'post_match') {
        this.sendError(client.playerId, 'INVALID_STATE', '目前不在結算階段，無法發起再戰。');
        return;
      }
      // Clean out any players who disconnected during the previous match
      room.players = room.players.filter((p) => p.connected);
    } else if (room.phase !== 'lobby') {
      this.sendError(client.playerId, 'INVALID_STATE', '房間已在對戰中。');
      return;
    }

    const connectedPlayers = room.players.filter((p) => p.connected);
    if (connectedPlayers.length === 0) {
      this.rooms.delete(room.roomCode);
      return;
    }

    const rngSeed = normalizePrngSeed(this.matchSeedGenerator());
    const nextMatchNumber = room.matchNumber + 1;
    const slots = buildRoomSlotPreviews(this.config, room.players, room.settings);

    const session = new RoomSimulationSession({
      config: this.config,
      roomCode: room.roomCode,
      matchNumber: nextMatchNumber,
      rngSeed,
      settings: room.settings,
      slots,
    });

    room.phase = 'in_match';
    room.matchNumber = nextMatchNumber;
    room.activeMatchSeed = session.rngSeed;
    room.session = session;

    const initialSnapshot = session.getInitialSnapshot();
    const stateHash = session.getLatestStateHash();

    for (const player of connectedPlayers) {
      this.sink.sendToPlayer(player.playerId, {
        type: 'match_start',
        roomCode: room.roomCode,
        matchNumber: room.matchNumber,
        rngSeed: session.rngSeed,
        rngSeedHex: session.rngSeedHex,
        tickRate: this.config.balance.tickRate,
        mapId: this.config.map.id,
        settings: { ...room.settings },
        slots: slots.map((s) => ({
          ...s,
          itemLoadout: s.itemLoadout.map((e) => ({ ...e })),
          spawnTile: { ...s.spawnTile },
        })),
        yourPlayerId: player.playerId,
        yourFighterId: player.fighterId,
        initialSnapshot,
        stateHash,
      });
    }

    this.broadcastRoomState(room);
  }

  private handleReturnLobby(client: ConnectedClientRecord): void {
    const room = this.requireRoom(client);
    if (!room) return;
    if (room.hostPlayerId !== client.playerId) {
      this.sendError(client.playerId, 'NOT_HOST', '僅房主可將房間切回大廳。');
      return;
    }
    if (room.phase === 'lobby') {
      this.broadcastRoomState(room);
      return;
    }

    room.session = null;
    room.phase = 'lobby';
    room.players = room.players.filter((p) => p.connected);
    for (const p of room.players) {
      p.ready = p.isHost;
    }
    if (room.players.length === 0) {
      this.rooms.delete(room.roomCode);
      return;
    }
    if (!room.players.some((p) => p.playerId === room.hostPlayerId)) {
      this.transferHost(room, room.players[0]!.playerId);
    }
    this.broadcastRoomState(room);
  }

  private handlePlayerInput(
    client: ConnectedClientRecord,
    seq: number,
    input: FighterInput,
  ): void {
    if (!client.roomCode) return;
    const room = this.rooms.get(client.roomCode);
    if (!room || room.phase !== 'in_match' || !room.session) return;
    room.session.queuePlayerInput(client.playerId, seq, input);
  }

  private requireRoom(client: ConnectedClientRecord): InternalRoom | null {
    if (!client.roomCode) {
      this.sendError(client.playerId, 'NOT_IN_ROOM', '你目前不在任何房間內。');
      return null;
    }
    const room = this.rooms.get(client.roomCode);
    if (!room) {
      client.roomCode = null;
      this.sendError(client.playerId, 'ROOM_NOT_FOUND', '房間已不存在。');
      return null;
    }
    return room;
  }

  private removePlayerFromRoom(room: InternalRoom, playerId: string): void {
    room.players = room.players.filter((p) => p.playerId !== playerId);
    if (room.players.length === 0) {
      room.session = null;
      this.rooms.delete(room.roomCode);
      return;
    }
    if (room.hostPlayerId === playerId) {
      const nextHost = room.players.find((p) => p.connected) ?? room.players[0]!;
      this.transferHost(room, nextHost.playerId);
    }
    this.broadcastRoomState(room);
  }

  private transferHost(room: InternalRoom, newHostPlayerId: string): void {
    room.hostPlayerId = newHostPlayerId;
    for (const p of room.players) {
      p.isHost = p.playerId === newHostPlayerId;
      if (p.isHost && room.phase === 'lobby') {
        p.ready = true;
      }
    }
  }

  private buildRoomSnapshot(room: InternalRoom): RoomStateSnapshot {
    const slots = buildRoomSlotPreviews(this.config, room.players, room.settings);
    return {
      protocolVersion: NET_PROTOCOL_VERSION,
      roomCode: room.roomCode,
      phase: room.phase,
      hostPlayerId: room.hostPlayerId,
      mapId: this.config.map.id,
      settings: { ...room.settings },
      players: room.players.map((p) => ({
        ...p,
        itemLoadout: p.itemLoadout.map((e) => ({ ...e })),
      })),
      slots,
      activeMatchSeed: room.activeMatchSeed,
      matchNumber: room.matchNumber,
    };
  }

  private broadcastRoomState(room: InternalRoom): void {
    const snapshot = this.buildRoomSnapshot(room);
    for (const player of room.players) {
      if (!player.connected) continue;
      this.sink.sendToPlayer(player.playerId, {
        type: 'room_state',
        room: snapshot,
        yourPlayerId: player.playerId,
      });
    }
  }

  private broadcastToConnectedPlayers(room: InternalRoom, msg: ServerToClientMessage): void {
    for (const player of room.players) {
      if (!player.connected) continue;
      this.sink.sendToPlayer(player.playerId, msg);
    }
  }
}
