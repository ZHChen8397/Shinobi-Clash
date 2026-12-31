import { describe, expect, it } from 'vitest';
import {
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  SimulationWorld,
  buildRoomSlotPreviews,
  createDefaultRoomSettings,
  formatRngSeedHex,
  generateRandomMatchSeed,
  generateRoomCode,
  isValidRoomCode,
  loadDefaultGameConfig,
  normalizeRoomCode,
  parseClientMessage,
  sanitizeFighterInput,
  type RoomPlayerState,
} from '../src/index.js';

describe('[S1.6-U1] shared-sim — 隨機 32-bit rngSeed、6 碼房號與多人協定工具', () => {
  it('generateRandomMatchSeed 與 formatRngSeedHex：應永遠產出非零 uint32、支援高熵隨機且同種子重播完全一致', () => {
    const config = loadDefaultGameConfig();

    // Zero entropy must normalize to non-zero uint32
    const normalizedZero = generateRandomMatchSeed(() => 0);
    expect(normalizedZero).toBeGreaterThan(0);
    expect(formatRngSeedHex(normalizedZero)).toMatch(/^0x[0-9A-F]{8}$/);

    // Platform CSPRNG produces diverse non-zero uint32 seeds
    const seeds = new Set<number>();
    for (let i = 0; i < 16; i += 1) {
      const s = generateRandomMatchSeed();
      expect(Number.isInteger(s)).toBe(true);
      expect(s).toBeGreaterThan(0);
      expect(s).toBeLessThanOrEqual(0xffffffff);
      seeds.add(s);
    }
    expect(seeds.size).toBeGreaterThan(10);

    // Same random seed reproduces bit-identical SimulationWorld hash & initialRngSeed snapshot
    const chosenSeed = generateRandomMatchSeed();
    const worldA = new SimulationWorld(config, { rngSeed: chosenSeed, matchMode: 'tdm_3v3' });
    const worldB = new SimulationWorld(config, { rngSeed: chosenSeed, matchMode: 'tdm_3v3' });
    expect(worldA.getInitialRngSeed()).toBe(chosenSeed);
    expect(worldA.getSnapshot().initialRngSeed).toBe(chosenSeed);

    worldA.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 2, y: 7 }, facing: 'E' });
    worldB.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 2, y: 7 }, facing: 'E' });
    for (let i = 0; i < 30; i += 1) {
      worldA.step();
      worldB.step();
    }
    expect(worldA.getStateHash()).toBe(worldB.getStateHash());
  });

  it('6 碼房間代碼工具：應僅使用無混淆字元集、自動正規化並拒收含 0/O/1/I 或長度錯誤代碼', () => {
    for (let i = 0; i < 30; i += 1) {
      const code = generateRoomCode();
      expect(code).toHaveLength(ROOM_CODE_LENGTH);
      expect(isValidRoomCode(code)).toBe(true);
      for (const ch of code) {
        expect(ROOM_CODE_ALPHABET).toContain(ch);
      }
      expect(code).not.toMatch(/[0O1I]/);
    }

    expect(normalizeRoomCode(' ab2-cd9 ')).toBe('AB2CD9');
    expect(isValidRoomCode(normalizeRoomCode(' ab2-cd9 '))).toBe(true);
    expect(isValidRoomCode('AB0CD9')).toBe(false);
    expect(isValidRoomCode('ABOCD9')).toBe(false);
    expect(isValidRoomCode('AB1CD9')).toBe(false);
    expect(isValidRoomCode('ABICD9')).toBe(false);
    expect(isValidRoomCode('SHORT')).toBe(false);
  });

  it('buildRoomSlotPreviews：應保留真人配裝與位置並自動以各隊難度 Bot 補滿至 3v3 共 6 人', () => {
    const config = loadDefaultGameConfig();
    const settings = {
      ...createDefaultRoomSettings(config),
      redBotDifficulty: 'easy' as const,
      blueBotDifficulty: 'hard' as const,
    };
    const players: RoomPlayerState[] = [
      {
        playerId: 'p_1',
        nickname: '紅影',
        team: 'red',
        slotIndex: 0,
        fighterId: 'red_1',
        weaponId: 'katana',
        itemLoadout: [
          { itemId: 'dango', count: 3 },
          { itemId: 'onigiri', count: 3 },
          { itemId: 'sacredWater', count: 5 },
        ],
        ready: true,
        isHost: true,
        connected: true,
      },
      {
        playerId: 'p_2',
        nickname: '藍刃',
        team: 'blue',
        slotIndex: 0,
        fighterId: 'blue_1',
        weaponId: 'kunai',
        itemLoadout: config.items.defaultLoadout.map((e) => ({ ...e })),
        ready: true,
        isHost: false,
        connected: true,
      },
    ];

    const slots = buildRoomSlotPreviews(config, players, settings);
    expect(slots).toHaveLength(6);
    expect(slots.filter((s) => s.team === 'red')).toHaveLength(3);
    expect(slots.filter((s) => s.team === 'blue')).toHaveLength(3);

    const humans = slots.filter((s) => s.kind === 'human');
    const bots = slots.filter((s) => s.kind === 'bot');
    expect(humans).toHaveLength(2);
    expect(bots).toHaveLength(4);

    expect(slots[0]?.fighterId).toBe('red_1');
    expect(slots[0]?.displayName).toBe('紅影');
    expect(slots[0]?.weaponId).toBe('katana');
    expect(slots[1]?.kind).toBe('bot');
    expect(slots[1]?.botDifficulty).toBe('easy');
    expect(slots[1]?.weaponId).toBe('katana');
    expect(slots[4]?.kind).toBe('bot');
    expect(slots[4]?.botDifficulty).toBe('hard');
  });

  it('parseClientMessage 與 sanitizeFighterInput：應正確驗證合法封包並過濾非法輸入', () => {
    expect(parseClientMessage('{invalid-json')).toBeNull();
    expect(parseClientMessage(JSON.stringify({ type: 'unknown_type' }))).toBeNull();
    expect(
      parseClientMessage(JSON.stringify({ type: 'room_switch_team', targetTeam: 'green' })),
    ).toBeNull();
    expect(
      parseClientMessage(JSON.stringify({ type: 'player_input', seq: -1, input: {} })),
    ).toBeNull();

    const parsed = parseClientMessage(
      JSON.stringify({
        type: 'player_input',
        seq: 42,
        clientTick: 100,
        input: {
          moveCommand: { x: 5, y: 7 },
          holdInDeadzone: false,
          facingOverride: 'E',
          attackCommand: true,
          skillSlotCommand: 0,
        },
      }),
    );
    expect(parsed?.type).toBe('player_input');
    if (parsed?.type === 'player_input') {
      expect(parsed.seq).toBe(42);
      expect(parsed.input.moveCommand).toEqual({ x: 5, y: 7 });
      expect(parsed.input.attackCommand).toBe(true);
      expect(parsed.input.skillSlotCommand).toBe(0);
    }

    // Float tile coords in moveCommand must be rejected
    expect(sanitizeFighterInput({ moveCommand: { x: 5.5, y: 7 } })).toBeNull();
  });
});
