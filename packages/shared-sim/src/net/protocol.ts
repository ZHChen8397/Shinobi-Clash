import type {
  BotDifficulty,
  Direction4,
  GameConfigBundle,
  ItemId,
  ItemLoadoutEntry,
  TeamId,
  TileCoord,
  WeaponId,
} from '../types/config.js';
import type { FighterInput, WorldSnapshot } from '../types/sim.js';
import { validateItemLoadout } from '../sim/items.js';
import type {
  FighterRosterSlot,
  MatchRosterMeta,
  MatchSettlementSummary,
} from '../sim/matchRules.js';
import { generateRandomMatchSeed } from '../sim/prng.js';

export const NET_PROTOCOL_VERSION = 1;
export const ROOM_CODE_LENGTH = 6;
/** Unambiguous 32-char alphabet (excludes 0/O/1/I to prevent transcription mistakes). */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const MAX_PLAYERS_PER_TEAM = 3;
export const MAX_PLAYERS_PER_ROOM = 6;
export const MAX_NICKNAME_LENGTH = 16;

export type RoomPhase = 'lobby' | 'in_match' | 'post_match';
export type TeamSlotIndex = 0 | 1 | 2;

export interface RoomSettings {
  redBotDifficulty: BotDifficulty;
  blueBotDifficulty: BotDifficulty;
  coinCostEnabled: boolean;
  targetKills: number;
  timeLimitSeconds: number;
  overtimeLimitSeconds: number;
}

export interface RoomPlayerState {
  playerId: string;
  nickname: string;
  team: TeamId;
  slotIndex: TeamSlotIndex;
  fighterId: string;
  weaponId: WeaponId;
  itemLoadout: ItemLoadoutEntry[];
  ready: boolean;
  isHost: boolean;
  connected: boolean;
}

export interface RoomSlotPreview {
  fighterId: string;
  team: TeamId;
  slotIndex: TeamSlotIndex;
  kind: 'human' | 'bot';
  playerId: string | null;
  displayName: string;
  shortTag: string;
  weaponId: WeaponId;
  itemLoadout: ItemLoadoutEntry[];
  botDifficulty: BotDifficulty | null;
  ready: boolean;
  isHost: boolean;
  connected: boolean;
  spawnTile: TileCoord;
  facing: Direction4;
}

export interface RoomStateSnapshot {
  protocolVersion: number;
  roomCode: string;
  phase: RoomPhase;
  hostPlayerId: string;
  mapId: string;
  settings: RoomSettings;
  players: RoomPlayerState[];
  slots: RoomSlotPreview[];
  activeMatchSeed: number | null;
  matchNumber: number;
}

export type RoomErrorCode =
  | 'INVALID_MESSAGE'
  | 'INVALID_ROOM_CODE'
  | 'ROOM_NOT_FOUND'
  | 'ROOM_FULL'
  | 'MATCH_ALREADY_STARTED'
  | 'TEAM_FULL'
  | 'NOT_IN_ROOM'
  | 'ALREADY_IN_ROOM'
  | 'NOT_HOST'
  | 'INVALID_LOADOUT'
  | 'INVALID_STATE';

export type ClientToServerMessage =
  | {
      type: 'hello';
      protocolVersion: number;
      nickname?: string;
    }
  | {
      type: 'room_create';
      nickname?: string;
      weaponId?: WeaponId;
      itemLoadout?: ItemLoadoutEntry[];
      settings?: Partial<RoomSettings>;
    }
  | {
      type: 'room_join';
      roomCode: string;
      nickname?: string;
      weaponId?: WeaponId;
      itemLoadout?: ItemLoadoutEntry[];
    }
  | {
      type: 'room_leave';
    }
  | {
      type: 'room_switch_team';
      targetTeam: TeamId;
    }
  | {
      type: 'room_update_loadout';
      nickname?: string;
      weaponId?: WeaponId;
      itemLoadout?: ItemLoadoutEntry[];
    }
  | {
      type: 'room_update_settings';
      settings: Partial<RoomSettings>;
    }
  | {
      type: 'room_set_ready';
      ready: boolean;
    }
  | {
      type: 'room_start_match';
    }
  | {
      type: 'room_rematch';
    }
  | {
      type: 'room_return_lobby';
    }
  | {
      type: 'player_input';
      seq: number;
      clientTick?: number;
      input: FighterInput;
    }
  | {
      type: 'ping';
      clientTimeMs: number;
    };

export type ServerToClientMessage =
  | {
      type: 'welcome';
      protocolVersion: number;
      playerId: string;
      tickRate: number;
      mapId: string;
      serverTimeMs: number;
    }
  | {
      type: 'room_state';
      room: RoomStateSnapshot;
      yourPlayerId: string;
    }
  | {
      type: 'room_left';
      reason: 'user_left' | 'kicked' | 'room_closed';
    }
  | {
      type: 'room_error';
      code: RoomErrorCode;
      message: string;
    }
  | {
      type: 'match_start';
      roomCode: string;
      matchNumber: number;
      rngSeed: number;
      rngSeedHex: string;
      tickRate: number;
      mapId: string;
      settings: RoomSettings;
      slots: RoomSlotPreview[];
      yourPlayerId: string;
      yourFighterId: string;
      initialSnapshot: WorldSnapshot;
      stateHash: string;
    }
  | {
      type: 'world_snapshot';
      roomCode: string;
      matchNumber: number;
      tick: number;
      serverTimeMs: number;
      stateHash: string;
      ackInputSeqByPlayer: Record<string, number>;
      snapshot: WorldSnapshot;
    }
  | {
      type: 'match_end';
      roomCode: string;
      matchNumber: number;
      rngSeed: number;
      tick: number;
      stateHash: string;
      summary: MatchSettlementSummary;
    }
  | {
      type: 'pong';
      clientTimeMs: number;
      serverTimeMs: number;
    };

const VALID_DIRECTIONS: ReadonlySet<string> = new Set(['N', 'S', 'E', 'W']);
const VALID_TEAMS: ReadonlySet<string> = new Set(['red', 'blue']);
const VALID_WEAPONS: ReadonlySet<string> = new Set(['kunai', 'katana']);
const VALID_BOT_DIFFS: ReadonlySet<string> = new Set(['easy', 'normal', 'hard']);
const VALID_ITEM_IDS: ReadonlySet<string> = new Set(['dango', 'onigiri', 'sacredWater']);
const ROOM_CODE_CHAR_SET: ReadonlySet<string> = new Set(ROOM_CODE_ALPHABET.split(''));

export function fighterIdForTeamSlot(team: TeamId, slotIndex: TeamSlotIndex): string {
  return `${team}_${slotIndex + 1}`;
}

export function normalizeRoomCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[\s-]+/g, '');
}

export function isValidRoomCode(code: string): boolean {
  if (code.length !== ROOM_CODE_LENGTH) return false;
  for (let i = 0; i < code.length; i += 1) {
    if (!ROOM_CODE_CHAR_SET.has(code[i] ?? '')) return false;
  }
  return true;
}

/**
 * Generates an unambiguous 6-character room code (`ROOM_CODE_ALPHABET`).
 * Accepts an optional uint32 entropy provider for deterministic unit tests.
 */
export function generateRoomCode(entropyProvider?: () => number): string {
  const chars: string[] = [];
  for (let i = 0; i < ROOM_CODE_LENGTH; i += 1) {
    const raw = entropyProvider ? entropyProvider() >>> 0 : generateRandomMatchSeed();
    const idx = raw % ROOM_CODE_ALPHABET.length;
    chars.push(ROOM_CODE_ALPHABET[idx] ?? 'A');
  }
  return chars.join('');
}

export function sanitizeNickname(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, MAX_NICKNAME_LENGTH);
  return cleaned.length > 0 ? cleaned : fallback;
}

export function createDefaultRoomSettings(config: GameConfigBundle): RoomSettings {
  return {
    redBotDifficulty: config.botAi.defaultDifficulty,
    blueBotDifficulty: config.botAi.defaultDifficulty,
    coinCostEnabled: config.balance.economy.coinCostEnabled,
    targetKills: config.balance.match.targetKills,
    timeLimitSeconds: config.balance.match.timeLimitSeconds,
    overtimeLimitSeconds: config.balance.match.overtimeLimitSeconds,
  };
}

export function sanitizeRoomSettingsPatch(
  base: RoomSettings,
  patch: Partial<RoomSettings> | undefined,
): RoomSettings {
  if (!patch || typeof patch !== 'object') {
    return { ...base };
  }
  const next: RoomSettings = { ...base };
  if (typeof patch.redBotDifficulty === 'string' && VALID_BOT_DIFFS.has(patch.redBotDifficulty)) {
    next.redBotDifficulty = patch.redBotDifficulty as BotDifficulty;
  }
  if (typeof patch.blueBotDifficulty === 'string' && VALID_BOT_DIFFS.has(patch.blueBotDifficulty)) {
    next.blueBotDifficulty = patch.blueBotDifficulty as BotDifficulty;
  }
  if (typeof patch.coinCostEnabled === 'boolean') {
    next.coinCostEnabled = patch.coinCostEnabled;
  }
  if (
    typeof patch.targetKills === 'number' &&
    Number.isInteger(patch.targetKills) &&
    patch.targetKills >= 1 &&
    patch.targetKills <= 99
  ) {
    next.targetKills = patch.targetKills;
  }
  if (
    typeof patch.timeLimitSeconds === 'number' &&
    Number.isInteger(patch.timeLimitSeconds) &&
    patch.timeLimitSeconds >= 30 &&
    patch.timeLimitSeconds <= 1800
  ) {
    next.timeLimitSeconds = patch.timeLimitSeconds;
  }
  if (
    typeof patch.overtimeLimitSeconds === 'number' &&
    Number.isInteger(patch.overtimeLimitSeconds) &&
    patch.overtimeLimitSeconds >= 10 &&
    patch.overtimeLimitSeconds <= 600
  ) {
    next.overtimeLimitSeconds = patch.overtimeLimitSeconds;
  }
  return next;
}

function getTeamSpawnForSlot(
  config: GameConfigBundle,
  team: TeamId,
  slotIndex: TeamSlotIndex,
): TileCoord {
  const spawns = config.map.spawns[team];
  // Slot 0 = center lane (index 1), Slot 1 = north lane (index 0), Slot 2 = south lane (index 2)
  const fallback: TileCoord =
    team === 'red'
      ? slotIndex === 0
        ? { x: 2, y: 7 }
        : slotIndex === 1
          ? { x: 2, y: 4 }
          : { x: 2, y: 10 }
      : slotIndex === 0
        ? { x: 18, y: 7 }
        : slotIndex === 1
          ? { x: 18, y: 4 }
          : { x: 18, y: 10 };

  const mappedIndex = slotIndex === 0 ? 1 : slotIndex === 1 ? 0 : 2;
  const tile = spawns[mappedIndex] ?? spawns[0] ?? fallback;
  return { x: tile.x, y: tile.y };
}

/**
 * Builds the 6-slot 3v3 multiplayer roster preview from the current room's human players
 * and automatically fills all remaining seats with Bots of each team's configured difficulty.
 */
export function buildRoomSlotPreviews(
  config: GameConfigBundle,
  players: readonly RoomPlayerState[],
  settings: RoomSettings,
): RoomSlotPreview[] {
  const defaultBotLoadout = config.items.defaultLoadout.map((entry) => ({ ...entry }));
  const slots: RoomSlotPreview[] = [];

  const teams: readonly TeamId[] = ['red', 'blue'];
  const slotIndices: readonly TeamSlotIndex[] = [0, 1, 2];

  for (const team of teams) {
    const botDiff = team === 'red' ? settings.redBotDifficulty : settings.blueBotDifficulty;
    const botDiffLabel = config.botAi.difficulties[botDiff].label;
    const teamZh = team === 'red' ? '紅' : '藍';
    const facing: Direction4 = team === 'red' ? 'E' : 'W';

    for (const slotIndex of slotIndices) {
      const fighterId = fighterIdForTeamSlot(team, slotIndex);
      const spawnTile = getTeamSpawnForSlot(config, team, slotIndex);
      const occupant = players.find((p) => p.team === team && p.slotIndex === slotIndex) ?? null;

      if (occupant) {
        const loadoutCheck = validateItemLoadout(occupant.itemLoadout, config.items);
        const safeLoadout = loadoutCheck.ok
          ? occupant.itemLoadout.map((e) => ({ ...e }))
          : defaultBotLoadout.map((e) => ({ ...e }));
        slots.push({
          fighterId,
          team,
          slotIndex,
          kind: 'human',
          playerId: occupant.playerId,
          displayName: occupant.nickname,
          shortTag: occupant.nickname.slice(0, 3),
          weaponId: occupant.weaponId,
          itemLoadout: safeLoadout,
          botDifficulty: null,
          ready: occupant.ready,
          isHost: occupant.isHost,
          connected: occupant.connected,
          spawnTile,
          facing,
        });
      } else {
        const num = slotIndex + 1;
        slots.push({
          fighterId,
          team,
          slotIndex,
          kind: 'bot',
          playerId: null,
          displayName: `${teamZh}忍 AI ${num}（${botDiffLabel}）`,
          shortTag: `${teamZh}${num}`,
          weaponId: slotIndex === 1 ? 'katana' : 'kunai',
          itemLoadout: defaultBotLoadout.map((e) => ({ ...e })),
          botDifficulty: botDiff,
          ready: true,
          isHost: false,
          connected: true,
          spawnTile,
          facing,
        });
      }
    }
  }

  return slots;
}

export function roomSlotsToFighterRoster(slots: readonly RoomSlotPreview[]): FighterRosterSlot[] {
  return slots.map((slot) => ({
    id: slot.fighterId,
    displayName: slot.displayName,
    shortTag: slot.shortTag,
    team: slot.team,
    isHuman: slot.kind === 'human',
    botDifficulty: slot.botDifficulty,
    weaponId: slot.weaponId,
    itemLoadout: slot.itemLoadout.map((e) => ({ ...e })),
    spawnTile: { ...slot.spawnTile },
    facing: slot.facing,
  }));
}

export function roomSlotsToMatchRosterMeta(
  slots: readonly RoomSlotPreview[],
): Record<string, MatchRosterMeta> {
  const meta: Record<string, MatchRosterMeta> = {};
  for (const slot of slots) {
    meta[slot.fighterId] = {
      displayName: slot.displayName,
      shortTag: slot.shortTag,
      isHuman: slot.kind === 'human',
      botDifficulty: slot.botDifficulty,
    };
  }
  return meta;
}

export function sanitizeItemLoadoutInput(raw: unknown): ItemLoadoutEntry[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const result: ItemLoadoutEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') return undefined;
    const obj = item as Record<string, unknown>;
    if (typeof obj.itemId !== 'string' || !VALID_ITEM_IDS.has(obj.itemId)) return undefined;
    if (typeof obj.count !== 'number' || !Number.isInteger(obj.count) || obj.count < 0) {
      return undefined;
    }
    result.push({ itemId: obj.itemId as ItemId, count: obj.count });
  }
  return result;
}

export function sanitizeFighterInput(raw: unknown): FighterInput | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  let moveCommand: TileCoord | null = null;
  if (obj.moveCommand !== null && obj.moveCommand !== undefined) {
    if (typeof obj.moveCommand !== 'object') return null;
    const mc = obj.moveCommand as Record<string, unknown>;
    if (
      typeof mc.x !== 'number' ||
      typeof mc.y !== 'number' ||
      !Number.isInteger(mc.x) ||
      !Number.isInteger(mc.y)
    ) {
      return null;
    }
    moveCommand = { x: mc.x, y: mc.y };
  }

  const holdInDeadzone = Boolean(obj.holdInDeadzone);

  let facingOverride: Direction4 | null = null;
  if (typeof obj.facingOverride === 'string' && VALID_DIRECTIONS.has(obj.facingOverride)) {
    facingOverride = obj.facingOverride as Direction4;
  }

  const attackCommand = Boolean(obj.attackCommand);

  let weaponSwitch: WeaponId | null = null;
  if (typeof obj.weaponSwitch === 'string' && VALID_WEAPONS.has(obj.weaponSwitch)) {
    weaponSwitch = obj.weaponSwitch as WeaponId;
  }

  let skillSlotCommand: number | null = null;
  if (
    typeof obj.skillSlotCommand === 'number' &&
    Number.isInteger(obj.skillSlotCommand) &&
    obj.skillSlotCommand >= 0 &&
    obj.skillSlotCommand <= 7
  ) {
    skillSlotCommand = obj.skillSlotCommand;
  }

  let itemSlotCommand: number | null = null;
  if (
    typeof obj.itemSlotCommand === 'number' &&
    Number.isInteger(obj.itemSlotCommand) &&
    obj.itemSlotCommand >= 0 &&
    obj.itemSlotCommand <= 7
  ) {
    itemSlotCommand = obj.itemSlotCommand;
  }

  let shurikenThrowDir: Direction4 | null = null;
  if (typeof obj.shurikenThrowDir === 'string' && VALID_DIRECTIONS.has(obj.shurikenThrowDir)) {
    shurikenThrowDir = obj.shurikenThrowDir as Direction4;
  }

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

/**
 * Safely parses and validates an incoming ClientToServer JSON WebSocket message.
 */
export function parseClientMessage(raw: string): ClientToServerMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== 'object') return null;
  const obj = parsed as Record<string, unknown>;
  const type = obj.type;
  if (typeof type !== 'string') return null;

  switch (type) {
    case 'hello': {
      const protocolVersion =
        typeof obj.protocolVersion === 'number' && Number.isInteger(obj.protocolVersion)
          ? obj.protocolVersion
          : NET_PROTOCOL_VERSION;
      return {
        type: 'hello',
        protocolVersion,
        nickname: typeof obj.nickname === 'string' ? obj.nickname : undefined,
      };
    }
    case 'room_create': {
      const weaponId =
        typeof obj.weaponId === 'string' && VALID_WEAPONS.has(obj.weaponId)
          ? (obj.weaponId as WeaponId)
          : undefined;
      const itemLoadout = sanitizeItemLoadoutInput(obj.itemLoadout);
      const settings =
        obj.settings && typeof obj.settings === 'object'
          ? (obj.settings as Partial<RoomSettings>)
          : undefined;
      return {
        type: 'room_create',
        nickname: typeof obj.nickname === 'string' ? obj.nickname : undefined,
        weaponId,
        itemLoadout,
        settings,
      };
    }
    case 'room_join': {
      if (typeof obj.roomCode !== 'string') return null;
      const weaponId =
        typeof obj.weaponId === 'string' && VALID_WEAPONS.has(obj.weaponId)
          ? (obj.weaponId as WeaponId)
          : undefined;
      const itemLoadout = sanitizeItemLoadoutInput(obj.itemLoadout);
      return {
        type: 'room_join',
        roomCode: obj.roomCode,
        nickname: typeof obj.nickname === 'string' ? obj.nickname : undefined,
        weaponId,
        itemLoadout,
      };
    }
    case 'room_leave':
      return { type: 'room_leave' };
    case 'room_switch_team': {
      if (typeof obj.targetTeam !== 'string' || !VALID_TEAMS.has(obj.targetTeam)) return null;
      return { type: 'room_switch_team', targetTeam: obj.targetTeam as TeamId };
    }
    case 'room_update_loadout': {
      const weaponId =
        typeof obj.weaponId === 'string' && VALID_WEAPONS.has(obj.weaponId)
          ? (obj.weaponId as WeaponId)
          : undefined;
      const itemLoadout =
        obj.itemLoadout !== undefined ? sanitizeItemLoadoutInput(obj.itemLoadout) : undefined;
      if (obj.itemLoadout !== undefined && itemLoadout === undefined) return null;
      return {
        type: 'room_update_loadout',
        nickname: typeof obj.nickname === 'string' ? obj.nickname : undefined,
        weaponId,
        itemLoadout,
      };
    }
    case 'room_update_settings': {
      if (!obj.settings || typeof obj.settings !== 'object') return null;
      return {
        type: 'room_update_settings',
        settings: obj.settings as Partial<RoomSettings>,
      };
    }
    case 'room_set_ready': {
      if (typeof obj.ready !== 'boolean') return null;
      return { type: 'room_set_ready', ready: obj.ready };
    }
    case 'room_start_match':
      return { type: 'room_start_match' };
    case 'room_rematch':
      return { type: 'room_rematch' };
    case 'room_return_lobby':
      return { type: 'room_return_lobby' };
    case 'player_input': {
      if (typeof obj.seq !== 'number' || !Number.isInteger(obj.seq) || obj.seq < 0) return null;
      const input = sanitizeFighterInput(obj.input);
      if (!input) return null;
      const clientTick =
        typeof obj.clientTick === 'number' && Number.isInteger(obj.clientTick)
          ? obj.clientTick
          : undefined;
      return {
        type: 'player_input',
        seq: obj.seq,
        clientTick,
        input,
      };
    }
    case 'ping': {
      if (typeof obj.clientTimeMs !== 'number' || !Number.isFinite(obj.clientTimeMs)) return null;
      return { type: 'ping', clientTimeMs: obj.clientTimeMs };
    }
    default:
      return null;
  }
}

/**
 * Parses an incoming ServerToClient JSON WebSocket message.
 */
export function parseServerMessage(raw: string): ServerToClientMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.type !== 'string') return null;
  return parsed as ServerToClientMessage;
}
