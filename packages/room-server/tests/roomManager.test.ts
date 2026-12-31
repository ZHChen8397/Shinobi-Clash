import { describe, expect, it } from 'vitest';
import {
  IDLE_FIGHTER_INPUT,
  loadDefaultGameConfig,
  type ServerToClientMessage,
} from '@shinobi-clash/shared-sim';
import { RoomManager } from '../src/RoomManager.js';

function createHarness(options?: {
  codes?: string[];
  seeds?: number[];
}) {
  const config = loadDefaultGameConfig();
  const inbox = new Map<string, ServerToClientMessage[]>();
  let codeIdx = 0;
  let seedIdx = 0;
  const codes = options?.codes ?? ['SHN234', 'KZN567', 'NJA892'];
  const seeds = options?.seeds ?? [0x11223344, 0x55667788, 0x99aabbcc];

  const manager = new RoomManager({
    config,
    sink: {
      sendToPlayer(playerId, message) {
        const list = inbox.get(playerId) ?? [];
        list.push(message);
        inbox.set(playerId, list);
      },
    },
    roomCodeGenerator: () => codes[codeIdx++ % codes.length]!,
    matchSeedGenerator: () => seeds[seedIdx++ % seeds.length]!,
    nowMs: () => 1_700_000_000_000,
  });

  const getMessages = (playerId: string) => inbox.get(playerId) ?? [];
  const lastOfType = <T extends ServerToClientMessage['type']>(
    playerId: string,
    type: T,
  ): Extract<ServerToClientMessage, { type: T }> | undefined => {
    const msgs = getMessages(playerId);
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      if (msgs[i]?.type === type) {
        return msgs[i] as Extract<ServerToClientMessage, { type: T }>;
      }
    }
    return undefined;
  };

  return { config, manager, inbox, getMessages, lastOfType };
}

describe('[S1.6-U1] room-server — RoomManager 6 碼開房、換隊、AI 補位與權威模擬', () => {
  it('6 碼開房、平衡分隊加入、換隊上限與房主移交：應嚴格維護 3v3 隊伍人數與權限規則', () => {
    const { manager, lastOfType } = createHarness();
    const p1 = manager.registerClient();
    const p2 = manager.registerClient();
    const p3 = manager.registerClient();
    const p4 = manager.registerClient();

    expect(lastOfType(p1, 'welcome')?.playerId).toBe(p1);

    // P1 creates room -> Red slot 0 (red_1), host
    manager.handleClientMessage(p1, { type: 'room_create', nickname: '房主紅' });
    const state1 = lastOfType(p1, 'room_state')!;
    expect(state1.room.roomCode).toBe('SHN234');
    expect(state1.room.players).toHaveLength(1);
    expect(state1.room.players[0]?.team).toBe('red');
    expect(state1.room.players[0]?.fighterId).toBe('red_1');
    expect(state1.room.slots).toHaveLength(6);
    expect(state1.room.slots.filter((s) => s.kind === 'bot')).toHaveLength(5);

    // P2 joins with lowercase/spaced code -> auto balanced to Blue slot 0 (blue_1)
    manager.handleClientMessage(p2, { type: 'room_join', roomCode: ' shn-234 ', nickname: '藍二' });
    const state2 = lastOfType(p2, 'room_state')!;
    expect(state2.room.players).toHaveLength(2);
    expect(state2.room.players.find((p) => p.playerId === p2)?.team).toBe('blue');
    expect(state2.room.players.find((p) => p.playerId === p2)?.fighterId).toBe('blue_1');

    // Non-host P2 cannot update settings or start match
    manager.handleClientMessage(p2, {
      type: 'room_update_settings',
      settings: { coinCostEnabled: false },
    });
    expect(lastOfType(p2, 'room_error')?.code).toBe('NOT_HOST');

    // P3 & P4 join -> P3 to Red, P4 to Blue; then P2 switches to Red (now Red has 3/3)
    manager.handleClientMessage(p3, { type: 'room_join', roomCode: 'SHN234' });
    manager.handleClientMessage(p4, { type: 'room_join', roomCode: 'SHN234' });
    manager.handleClientMessage(p2, { type: 'room_switch_team', targetTeam: 'red' });
    const afterSwitch = lastOfType(p1, 'room_state')!;
    expect(afterSwitch.room.players.filter((p) => p.team === 'red')).toHaveLength(3);

    // P4 tries to switch to full Red team -> TEAM_FULL
    manager.handleClientMessage(p4, { type: 'room_switch_team', targetTeam: 'red' });
    expect(lastOfType(p4, 'room_error')?.code).toBe('TEAM_FULL');

    // Loadout budget over 19 pts is rejected
    manager.handleClientMessage(p4, {
      type: 'room_update_loadout',
      itemLoadout: [{ itemId: 'onigiri', count: 10 }],
    });
    expect(lastOfType(p4, 'room_error')?.code).toBe('INVALID_LOADOUT');

    // Host P1 disconnects in lobby -> host automatically transfers to next player (P2)
    manager.handleDisconnect(p1);
    const afterHostLeft = lastOfType(p2, 'room_state')!;
    expect(afterHostLeft.room.hostPlayerId).toBe(p2);
    expect(afterHostLeft.room.players.find((p) => p.playerId === p2)?.isHost).toBe(true);
  });

  it('AI 補位開局、隨機 rngSeed 同步、單發輸入防吃招合併與對戰中斷線 AI 接管：應正確執行權威模擬', () => {
    const { manager, lastOfType } = createHarness({ seeds: [0x2468ace0, 0x13579bdf] });
    const p1 = manager.registerClient();
    const p2 = manager.registerClient();

    manager.handleClientMessage(p1, {
      type: 'room_create',
      nickname: '紅一',
      weaponId: 'katana',
      settings: { redBotDifficulty: 'easy', blueBotDifficulty: 'hard' },
    });
    manager.handleClientMessage(p2, {
      type: 'room_join',
      roomCode: 'SHN234',
      nickname: '藍一',
      weaponId: 'kunai',
    });

    manager.handleClientMessage(p1, { type: 'room_start_match' });

    const startP1 = lastOfType(p1, 'match_start')!;
    const startP2 = lastOfType(p2, 'match_start')!;
    expect(startP1.rngSeed).toBe(0x2468ace0);
    expect(startP1.rngSeedHex).toBe('0x2468ACE0');
    expect(startP2.rngSeed).toBe(startP1.rngSeed);
    expect(startP1.yourFighterId).toBe('red_1');
    expect(startP2.yourFighterId).toBe('blue_1');
    expect(startP1.slots).toHaveLength(6);
    expect(startP1.initialSnapshot.fighters).toHaveLength(6);
    expect(startP1.initialSnapshot.initialRngSeed).toBe(0x2468ace0);

    // Joining an in-match room must be rejected
    const p3 = manager.registerClient();
    manager.handleClientMessage(p3, { type: 'room_join', roomCode: 'SHN234' });
    expect(lastOfType(p3, 'room_error')?.code).toBe('MATCH_ALREADY_STARTED');

    // One-shot input latching: seq 1 sends attackCommand=true, seq 2 sends neutral facing update
    // before the tick executes; server MUST preserve the latched attackCommand!
    manager.handleClientMessage(p1, {
      type: 'player_input',
      seq: 1,
      input: {
        ...IDLE_FIGHTER_INPUT,
        facingOverride: 'E',
        attackCommand: true,
      },
    });
    manager.handleClientMessage(p1, {
      type: 'player_input',
      seq: 2,
      input: {
        ...IDLE_FIGHTER_INPUT,
        facingOverride: 'E',
        attackCommand: false,
      },
    });

    expect(manager.tickAllActiveRooms()).toBe(1);

    const snapP1 = lastOfType(p1, 'world_snapshot')!;
    const snapP2 = lastOfType(p2, 'world_snapshot')!;
    expect(snapP1.tick).toBe(1);
    expect(snapP1.stateHash).toBe(snapP2.stateHash);
    expect(snapP1.ackInputSeqByPlayer[p1]).toBe(2);

    const red1 = snapP1.snapshot.fighters.find((f) => f.id === 'red_1')!;
    expect(red1.attackPhase).toBe('startup');
    expect(red1.weaponId).toBe('katana');

    // P2 disconnects mid-match -> room stays alive, AI takes over blue_1 seamlessly
    manager.handleDisconnect(p2);
    expect(manager.getActiveRoomCount()).toBe(1);
    const blueBefore = manager
      .getRoomSession('SHN234')!
      .getLatestSnapshot()
      .fighters.find((f) => f.id === 'blue_1')!;
    for (let t = 0; t < 45; t += 1) {
      manager.tickAllActiveRooms();
    }
    const blueAfter = manager
      .getRoomSession('SHN234')!
      .getLatestSnapshot()
      .fighters.find((f) => f.id === 'blue_1')!;
    // AI takeover should actively move or act within 45 ticks (1.5s)
    const blueActed =
      blueAfter.x !== blueBefore.x ||
      blueAfter.y !== blueBefore.y ||
      blueAfter.sp !== blueBefore.sp ||
      blueAfter.facing !== blueBefore.facing;
    expect(blueActed).toBe(true);

    // Once the last human disconnects, room is automatically cleaned up
    manager.handleDisconnect(p1);
    expect(manager.getActiveRoomCount()).toBe(0);
  });

  it('對局結束結算、房主再戰換新 rngSeed 與返回大廳：應廣播 match_end 並於再戰遞增場次與種子', () => {
    const { manager, lastOfType } = createHarness({ seeds: [0x10101010, 0x20202020] });
    const p1 = manager.registerClient();

    manager.handleClientMessage(p1, {
      type: 'room_create',
      nickname: '單人開房測AI',
      settings: {
        targetKills: 15,
        timeLimitSeconds: 30,
        overtimeLimitSeconds: 10,
      },
    });
    manager.handleClientMessage(p1, { type: 'room_start_match' });

    const firstStart = lastOfType(p1, 'match_start')!;
    expect(firstStart.matchNumber).toBe(1);
    expect(firstStart.rngSeed).toBe(0x10101010);

    // Step until match ends (max regulation 30s + OT 10s = 1200 ticks + safety margin)
    let ended = false;
    for (let t = 0; t < 1250; t += 1) {
      manager.tickAllActiveRooms();
      if (lastOfType(p1, 'match_end')?.matchNumber === 1) {
        ended = true;
        break;
      }
    }
    expect(ended).toBe(true);
    const endMsg = lastOfType(p1, 'match_end')!;
    expect(endMsg.rngSeed).toBe(0x10101010);
    expect(endMsg.summary.teams.red.fighters).toHaveLength(3);
    expect(endMsg.summary.teams.blue.fighters).toHaveLength(3);
    expect(lastOfType(p1, 'room_state')?.room.phase).toBe('post_match');

    // Host triggers rematch -> fresh 32-bit rngSeed & matchNumber = 2
    manager.handleClientMessage(p1, { type: 'room_rematch' });
    const secondStart = lastOfType(p1, 'match_start')!;
    expect(secondStart.matchNumber).toBe(2);
    expect(secondStart.rngSeed).toBe(0x20202020);
    expect(secondStart.rngSeed).not.toBe(firstStart.rngSeed);

    // Host returns to lobby
    manager.handleClientMessage(p1, { type: 'room_return_lobby' });
    expect(lastOfType(p1, 'room_state')?.room.phase).toBe('lobby');
  });
});
