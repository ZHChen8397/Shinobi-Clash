import type {
  BalanceConfig,
  BotDifficulty,
  Direction4,
  GameConfigBundle,
  ItemLoadoutEntry,
  TeamId,
  TileCoord,
  WeaponId,
} from '../types/config.js';
import type {
  MatchEndEvent,
  MatchEndReason,
  MatchMode,
  MatchOvertimeStartEvent,
  MatchRulesOverride,
  MatchState,
  MatchWinner,
  WorldSnapshot,
} from '../types/sim.js';
import { validateItemLoadout } from './items.js';

export const TDM_LOCAL_PLAYER_ID = 'red_1';

export interface FighterRosterSlot {
  id: string;
  displayName: string;
  shortTag: string;
  team: TeamId;
  isHuman: boolean;
  botDifficulty: BotDifficulty | null;
  weaponId: WeaponId;
  itemLoadout: ItemLoadoutEntry[];
  spawnTile: TileCoord;
  facing: Direction4;
}

export interface Tdm3v3SetupConfig {
  playerWeaponId: WeaponId;
  playerItemLoadout: ItemLoadoutEntry[];
  allyDifficulty: BotDifficulty;
  enemyDifficulty: BotDifficulty;
  coinCostEnabled: boolean;
}

export interface ItemLoadoutPreset {
  id: 'balanced' | 'sustain' | 'mobility';
  label: string;
  description: string;
  loadout: ItemLoadoutEntry[];
}

export const ITEM_LOADOUT_PRESETS: readonly ItemLoadoutPreset[] = Object.freeze([
  {
    id: 'balanced',
    label: '均衡預設 (5/4/3)',
    description: '丸子×5、飯糰×4、神水×3（12 顆 · 19 點）',
    loadout: [
      { itemId: 'dango', count: 5 },
      { itemId: 'onigiri', count: 4 },
      { itemId: 'sacredWater', count: 3 },
    ],
  },
  {
    id: 'sustain',
    label: '續戰回復 (1/6/3)',
    description: '丸子×1、飯糰×6、神水×3（10 顆 · 19 點）',
    loadout: [
      { itemId: 'dango', count: 1 },
      { itemId: 'onigiri', count: 6 },
      { itemId: 'sacredWater', count: 3 },
    ],
  },
  {
    id: 'mobility',
    label: '神水機動 (3/3/5)',
    description: '丸子×3、飯糰×3、神水×5（11 顆 · 19 點）',
    loadout: [
      { itemId: 'dango', count: 3 },
      { itemId: 'onigiri', count: 3 },
      { itemId: 'sacredWater', count: 5 },
    ],
  },
]);

export interface MatchRosterMeta {
  displayName: string;
  shortTag: string;
  isHuman: boolean;
  botDifficulty: BotDifficulty | null;
}

export interface MatchFighterStatRow {
  id: string;
  displayName: string;
  shortTag: string;
  team: TeamId;
  isHuman: boolean;
  botDifficulty: BotDifficulty | null;
  weaponId: WeaponId;
  kills: number;
  deaths: number;
  kdRatio: number;
  damageDealt: number;
  damageTaken: number;
  deflects: number;
  itemsUsed: number;
  coinsCollected: number;
  remainingCoins: number;
  mvpScore: number;
  isMvp: boolean;
}

export interface MatchTeamSummary {
  team: TeamId;
  kills: number;
  deaths: number;
  damageDealt: number;
  damageTaken: number;
  deflects: number;
  itemsUsed: number;
  coinsCollected: number;
  fighters: MatchFighterStatRow[];
}

export interface MatchSettlementSummary {
  mode: MatchMode;
  winner: MatchWinner;
  endReason: MatchEndReason;
  endReasonLabel: string;
  overtime: boolean;
  elapsedTicks: number;
  durationFormatted: string;
  targetKills: number;
  teamKills: Record<TeamId, number>;
  teams: Record<TeamId, MatchTeamSummary>;
  mvp: MatchFighterStatRow | null;
}

function positiveIntOrDefault(value: number | undefined, fallback: number): number {
  if (value !== undefined && Number.isInteger(value) && value > 0) {
    return value;
  }
  return fallback;
}

export function createInitialMatchState(
  balance: BalanceConfig,
  mode: MatchMode = 'sandbox',
  override?: MatchRulesOverride,
): MatchState {
  const tickRate = balance.tickRate;
  const targetKills = positiveIntOrDefault(override?.targetKills, balance.match.targetKills);
  const timeLimitSeconds = positiveIntOrDefault(
    override?.timeLimitSeconds,
    balance.match.timeLimitSeconds,
  );
  const overtimeLimitSeconds = positiveIntOrDefault(
    override?.overtimeLimitSeconds,
    balance.match.overtimeLimitSeconds,
  );
  const regulationTotalTicks = timeLimitSeconds * tickRate;
  const overtimeTotalTicks = overtimeLimitSeconds * tickRate;

  return {
    mode,
    phase: 'playing',
    targetKills,
    elapsedTicks: 0,
    remainingTicks: mode === 'tdm_3v3' ? regulationTotalTicks : 0,
    regulationTotalTicks,
    overtimeRemainingTicks: 0,
    overtimeTotalTicks,
    winner: null,
    endReason: 'none',
    endedAtTick: null,
  };
}

export interface MatchTickEvaluationResult {
  overtimeStarted: MatchOvertimeStartEvent | null;
  matchEnded: MatchEndEvent | null;
}

/**
 * Advances and evaluates deterministic 3v3 Team Deathmatch rules at the end of a simulation tick:
 * - Regulation (`playing`): first team to reach `targetKills` (15) wins; if both reach >= `targetKills`
 *   tied on the same tick, enters 60s sudden-death overtime. Otherwise counts down `remainingTicks` (240s);
 *   on expiry higher score wins, or tied score enters 60s sudden-death overtime.
 * - Sudden-Death Overtime (`overtime`): first team to take a lead (next kill breaks the tie) wins immediately;
 *   if `overtimeRemainingTicks` reaches 0 still tied, ends as `'draw'`.
 * - Sandbox (`mode === 'sandbox'`): never ends or triggers overtime; simply increments `elapsedTicks`.
 */
export function evaluateMatchTick(
  match: MatchState,
  teamKills: Readonly<Record<TeamId, number>>,
  tick: number,
): MatchTickEvaluationResult {
  if (match.phase === 'ended') {
    return { overtimeStarted: null, matchEnded: null };
  }

  if (match.mode === 'sandbox') {
    match.elapsedTicks += 1;
    return { overtimeStarted: null, matchEnded: null };
  }

  match.elapsedTicks += 1;
  const scoreCopy: Record<TeamId, number> = {
    red: teamKills.red,
    blue: teamKills.blue,
  };

  if (match.phase === 'playing') {
    // 1. Target kills victory check (takes precedence over timer expiry on the same tick)
    if (scoreCopy.red >= match.targetKills || scoreCopy.blue >= match.targetKills) {
      if (scoreCopy.red !== scoreCopy.blue) {
        const winner: TeamId = scoreCopy.red > scoreCopy.blue ? 'red' : 'blue';
        match.phase = 'ended';
        match.winner = winner;
        match.endReason = 'target_kills';
        match.endedAtTick = tick;
        return {
          overtimeStarted: null,
          matchEnded: {
            type: 'match_end',
            tick,
            winner,
            reason: 'target_kills',
            teamKills: scoreCopy,
            elapsedTicks: match.elapsedTicks,
            overtime: false,
          },
        };
      }
      // Rare simultaneous same-tick tie at >= targetKills -> enter sudden-death overtime
      match.phase = 'overtime';
      match.remainingTicks = 0;
      match.overtimeRemainingTicks = match.overtimeTotalTicks;
      return {
        overtimeStarted: {
          type: 'match_overtime_start',
          tick,
          overtimeTicks: match.overtimeTotalTicks,
          teamKills: scoreCopy,
        },
        matchEnded: null,
      };
    }

    // 2. Regulation countdown
    if (match.remainingTicks > 0) {
      match.remainingTicks -= 1;
    }

    if (match.remainingTicks === 0) {
      if (scoreCopy.red !== scoreCopy.blue) {
        const winner: TeamId = scoreCopy.red > scoreCopy.blue ? 'red' : 'blue';
        match.phase = 'ended';
        match.winner = winner;
        match.endReason = 'time_limit';
        match.endedAtTick = tick;
        return {
          overtimeStarted: null,
          matchEnded: {
            type: 'match_end',
            tick,
            winner,
            reason: 'time_limit',
            teamKills: scoreCopy,
            elapsedTicks: match.elapsedTicks,
            overtime: false,
          },
        };
      }

      // Tied at end of regulation -> 60s sudden-death overtime
      match.phase = 'overtime';
      match.overtimeRemainingTicks = match.overtimeTotalTicks;
      return {
        overtimeStarted: {
          type: 'match_overtime_start',
          tick,
          overtimeTicks: match.overtimeTotalTicks,
          teamKills: scoreCopy,
        },
        matchEnded: null,
      };
    }

    return { overtimeStarted: null, matchEnded: null };
  }

  // Overtime (`phase === 'overtime'`): first score separation wins immediately (sudden death)
  if (scoreCopy.red !== scoreCopy.blue) {
    const winner: TeamId = scoreCopy.red > scoreCopy.blue ? 'red' : 'blue';
    match.phase = 'ended';
    match.winner = winner;
    match.endReason = 'overtime_sudden_death';
    match.endedAtTick = tick;
    return {
      overtimeStarted: null,
      matchEnded: {
        type: 'match_end',
        tick,
        winner,
        reason: 'overtime_sudden_death',
        teamKills: scoreCopy,
        elapsedTicks: match.elapsedTicks,
        overtime: true,
      },
    };
  }

  if (match.overtimeRemainingTicks > 0) {
    match.overtimeRemainingTicks -= 1;
  }

  if (match.overtimeRemainingTicks === 0) {
    match.phase = 'ended';
    match.winner = 'draw';
    match.endReason = 'overtime_timeout';
    match.endedAtTick = tick;
    return {
      overtimeStarted: null,
      matchEnded: {
        type: 'match_end',
        tick,
        winner: 'draw',
        reason: 'overtime_timeout',
        teamKills: scoreCopy,
        elapsedTicks: match.elapsedTicks,
        overtime: true,
      },
    };
  }

  return { overtimeStarted: null, matchEnded: null };
}

export function formatTicksAsClock(ticks: number, tickRate: number): string {
  const safeRate = Math.max(1, tickRate);
  const totalSec = Math.max(0, Math.ceil(ticks / safeRate));
  const mins = Math.floor(totalSec / 60)
    .toString()
    .padStart(2, '0');
  const secs = (totalSec % 60).toString().padStart(2, '0');
  return `${mins}:${secs}`;
}

export function formatElapsedTicksAsClock(elapsedTicks: number, tickRate: number): string {
  const safeRate = Math.max(1, tickRate);
  const totalSec = Math.max(0, Math.floor(elapsedTicks / safeRate));
  const mins = Math.floor(totalSec / 60)
    .toString()
    .padStart(2, '0');
  const secs = (totalSec % 60).toString().padStart(2, '0');
  return `${mins}:${secs}`;
}

export function formatMatchEndReasonZh(reason: MatchEndReason): string {
  switch (reason) {
    case 'target_kills':
      return '率先達成目標擊殺';
    case 'time_limit':
      return '正規時間結束勝出';
    case 'overtime_sudden_death':
      return '驟死延長賽一擊致勝';
    case 'overtime_timeout':
      return '延長賽終了平手';
    case 'none':
      return '進行中';
  }
}

export function createDefaultTdm3v3Setup(config: GameConfigBundle): Tdm3v3SetupConfig {
  return {
    playerWeaponId: 'kunai',
    playerItemLoadout: config.items.defaultLoadout.map((entry) => ({ ...entry })),
    allyDifficulty: config.botAi.defaultDifficulty,
    enemyDifficulty: config.botAi.defaultDifficulty,
    coinCostEnabled: config.balance.economy.coinCostEnabled,
  };
}

/**
 * Builds the deterministic 6-fighter 3v3 roster (1 human Red leader + 2 Red Bot allies vs 3 Blue Bots)
 * aligned to the symmetric 3+3 spawns of `config.map`.
 */
export function createTdm3v3Roster(
  config: GameConfigBundle,
  setup: Tdm3v3SetupConfig,
): FighterRosterSlot[] {
  const loadoutCheck = validateItemLoadout(setup.playerItemLoadout, config.items);
  const playerLoadout = loadoutCheck.ok
    ? setup.playerItemLoadout.map((entry) => ({ ...entry }))
    : config.items.defaultLoadout.map((entry) => ({ ...entry }));
  const botDefaultLoadout = config.items.defaultLoadout.map((entry) => ({ ...entry }));

  const redSpawns = config.map.spawns.red;
  const blueSpawns = config.map.spawns.blue;
  const redCenter = redSpawns[1] ?? redSpawns[0] ?? { x: 2, y: 7 };
  const redNorth = redSpawns[0] ?? { x: 2, y: 4 };
  const redSouth = redSpawns[2] ?? { x: 2, y: 10 };
  const blueNorth = blueSpawns[0] ?? { x: 18, y: 4 };
  const blueCenter = blueSpawns[1] ?? { x: 18, y: 7 };
  const blueSouth = blueSpawns[2] ?? { x: 18, y: 10 };

  const allyLabel = config.botAi.difficulties[setup.allyDifficulty].label;
  const enemyLabel = config.botAi.difficulties[setup.enemyDifficulty].label;

  return [
    {
      id: TDM_LOCAL_PLAYER_ID,
      displayName: '你（紅隊長）',
      shortTag: '你',
      team: 'red',
      isHuman: true,
      botDifficulty: null,
      weaponId: setup.playerWeaponId,
      itemLoadout: playerLoadout,
      spawnTile: { ...redCenter },
      facing: 'E',
    },
    {
      id: 'red_2',
      displayName: `紅隊友 2（${allyLabel}）`,
      shortTag: '紅2',
      team: 'red',
      isHuman: false,
      botDifficulty: setup.allyDifficulty,
      weaponId: 'katana',
      itemLoadout: botDefaultLoadout.map((e) => ({ ...e })),
      spawnTile: { ...redNorth },
      facing: 'E',
    },
    {
      id: 'red_3',
      displayName: `紅隊友 3（${allyLabel}）`,
      shortTag: '紅3',
      team: 'red',
      isHuman: false,
      botDifficulty: setup.allyDifficulty,
      weaponId: 'kunai',
      itemLoadout: botDefaultLoadout.map((e) => ({ ...e })),
      spawnTile: { ...redSouth },
      facing: 'E',
    },
    {
      id: 'blue_1',
      displayName: `藍忍 1（${enemyLabel}）`,
      shortTag: '藍1',
      team: 'blue',
      isHuman: false,
      botDifficulty: setup.enemyDifficulty,
      weaponId: 'kunai',
      itemLoadout: botDefaultLoadout.map((e) => ({ ...e })),
      spawnTile: { ...blueCenter },
      facing: 'W',
    },
    {
      id: 'blue_2',
      displayName: `藍忍 2（${enemyLabel}）`,
      shortTag: '藍2',
      team: 'blue',
      isHuman: false,
      botDifficulty: setup.enemyDifficulty,
      weaponId: 'katana',
      itemLoadout: botDefaultLoadout.map((e) => ({ ...e })),
      spawnTile: { ...blueNorth },
      facing: 'W',
    },
    {
      id: 'blue_3',
      displayName: `藍忍 3（${enemyLabel}）`,
      shortTag: '藍3',
      team: 'blue',
      isHuman: false,
      botDifficulty: setup.enemyDifficulty,
      weaponId: 'kunai',
      itemLoadout: botDefaultLoadout.map((e) => ({ ...e })),
      spawnTile: { ...blueSouth },
      facing: 'W',
    },
  ];
}

function compareStatRows(a: MatchFighterStatRow, b: MatchFighterStatRow): number {
  if (b.kills !== a.kills) return b.kills - a.kills;
  if (b.damageDealt !== a.damageDealt) return b.damageDealt - a.damageDealt;
  if (a.deaths !== b.deaths) return a.deaths - b.deaths;
  if (b.deflects !== a.deflects) return b.deflects - a.deflects;
  return a.id.localeCompare(b.id);
}

/**
 * Computes a complete deterministic post-match settlement report (per-team totals, per-fighter K/D,
 * damage, deflects, items, coins, and deterministic MVP selection).
 */
export function buildMatchSettlementSummary(
  snapshot: WorldSnapshot,
  rosterMeta?: Readonly<Record<string, MatchRosterMeta>>,
): MatchSettlementSummary {
  const { match } = snapshot;
  const rows: MatchFighterStatRow[] = snapshot.fighters.map((f) => {
    const meta = rosterMeta?.[f.id];
    const teamBonus =
      match.winner === 'red' || match.winner === 'blue'
        ? f.team === match.winner
          ? 50
          : 0
        : 0;
    const mvpScore =
      Math.round(
        (f.kills * 100 + f.damageDealt * 0.5 + f.deflects * 35 - f.deaths * 25 + teamBonus) * 10,
      ) / 10;
    return {
      id: f.id,
      displayName: meta?.displayName ?? f.id,
      shortTag: meta?.shortTag ?? f.id,
      team: f.team,
      isHuman: meta?.isHuman ?? false,
      botDifficulty: meta?.botDifficulty ?? null,
      weaponId: f.weaponId,
      kills: f.kills,
      deaths: f.deaths,
      kdRatio: Math.round((f.kills / Math.max(1, f.deaths)) * 100) / 100,
      damageDealt: Math.round(f.damageDealt),
      damageTaken: Math.round(f.damageTaken),
      deflects: f.deflects,
      itemsUsed: f.itemsUsed,
      coinsCollected: f.coinsCollected,
      remainingCoins: f.coins,
      mvpScore,
      isMvp: false,
    };
  });

  // Deterministic MVP: highest mvpScore -> kills -> damageDealt -> fewer deaths -> id asc
  const rankedForMvp = [...rows].sort((a, b) => {
    if (b.mvpScore !== a.mvpScore) return b.mvpScore - a.mvpScore;
    return compareStatRows(a, b);
  });
  const mvpRow = rankedForMvp[0] ?? null;
  if (mvpRow) {
    mvpRow.isMvp = true;
  }

  const buildTeam = (team: TeamId): MatchTeamSummary => {
    const teamRows = rows.filter((r) => r.team === team).sort(compareStatRows);
    return {
      team,
      kills: snapshot.teamKills[team],
      deaths: teamRows.reduce((s, r) => s + r.deaths, 0),
      damageDealt: teamRows.reduce((s, r) => s + r.damageDealt, 0),
      damageTaken: teamRows.reduce((s, r) => s + r.damageTaken, 0),
      deflects: teamRows.reduce((s, r) => s + r.deflects, 0),
      itemsUsed: teamRows.reduce((s, r) => s + r.itemsUsed, 0),
      coinsCollected: teamRows.reduce((s, r) => s + r.coinsCollected, 0),
      fighters: teamRows,
    };
  };

  const overtime =
    match.endReason === 'overtime_sudden_death' ||
    match.endReason === 'overtime_timeout' ||
    match.phase === 'overtime';

  return {
    mode: match.mode,
    winner: match.winner,
    endReason: match.endReason,
    endReasonLabel: formatMatchEndReasonZh(match.endReason),
    overtime,
    elapsedTicks: match.elapsedTicks,
    durationFormatted: formatElapsedTicksAsClock(match.elapsedTicks, snapshot.tickRate),
    targetKills: match.targetKills,
    teamKills: { red: snapshot.teamKills.red, blue: snapshot.teamKills.blue },
    teams: {
      red: buildTeam('red'),
      blue: buildTeam('blue'),
    },
    mvp: mvpRow,
  };
}
