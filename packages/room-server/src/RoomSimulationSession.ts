import {
  BotManager,
  IDLE_FIGHTER_INPUT,
  SimulationWorld,
  buildMatchSettlementSummary,
  computeWorldStateHash,
  formatRngSeedHex,
  normalizePrngSeed,
  roomSlotsToMatchRosterMeta,
  type BotDifficulty,
  type FighterInput,
  type GameConfigBundle,
  type MatchSettlementSummary,
  type RoomSettings,
  type RoomSlotPreview,
  type WorldSnapshot,
} from '@shinobi-clash/shared-sim';

interface PlayerInputChannel {
  playerId: string;
  fighterId: string;
  team: 'red' | 'blue';
  connected: boolean;
  lastAckSeq: number;
  /** Latest continuous state (deadzone hold + facing) plus latched one-shot actions for the next server tick. */
  pending: FighterInput;
}

export interface RoomTickOutput {
  tick: number;
  snapshot: WorldSnapshot;
  stateHash: string;
  ackInputSeqByPlayer: Record<string, number>;
  matchEnded: boolean;
  settlement: MatchSettlementSummary | null;
}

function createEmptyInput(): FighterInput {
  return {
    moveCommand: null,
    holdInDeadzone: false,
    facingOverride: null,
    attackCommand: false,
    weaponSwitch: null,
    skillSlotCommand: null,
    itemSlotCommand: null,
    shurikenThrowDir: null,
  };
}

/**
 * Authoritative 30Hz match session owned by `room-server` for a single 3v3 room match.
 * Combines human inputs (with one-shot command latching so inter-tick state packets never drop
 * attacks/skills/items/dash releases) and deterministic `BotManager` autofill (including live
 * AI takeover if a human disconnects mid-match).
 */
export class RoomSimulationSession {
  readonly roomCode: string;
  readonly matchNumber: number;
  readonly rngSeed: number;
  readonly rngSeedHex: string;
  readonly settings: RoomSettings;
  readonly slots: readonly RoomSlotPreview[];

  private readonly config: GameConfigBundle;
  private readonly world: SimulationWorld;
  private readonly botManager: BotManager;
  private readonly humanChannels = new Map<string, PlayerInputChannel>();
  private latestSnapshot: WorldSnapshot;
  private latestStateHash: string;
  private ended = false;
  private settlement: MatchSettlementSummary | null = null;

  constructor(params: {
    config: GameConfigBundle;
    roomCode: string;
    matchNumber: number;
    rngSeed: number;
    settings: RoomSettings;
    slots: readonly RoomSlotPreview[];
  }) {
    this.config = params.config;
    this.roomCode = params.roomCode;
    this.matchNumber = params.matchNumber;
    this.rngSeed = normalizePrngSeed(params.rngSeed);
    this.rngSeedHex = formatRngSeedHex(this.rngSeed);
    this.settings = { ...params.settings };
    this.slots = params.slots.map((slot) => ({
      ...slot,
      itemLoadout: slot.itemLoadout.map((entry) => ({ ...entry })),
      spawnTile: { ...slot.spawnTile },
    }));

    this.world = new SimulationWorld(this.config, {
      rngSeed: this.rngSeed,
      matchMode: 'tdm_3v3',
      matchRulesOverride: {
        targetKills: this.settings.targetKills,
        timeLimitSeconds: this.settings.timeLimitSeconds,
        overtimeLimitSeconds: this.settings.overtimeLimitSeconds,
      },
    });
    this.world.setCoinCostEnabled(this.settings.coinCostEnabled);

    this.botManager = new BotManager(this.config, this.rngSeed);

    for (const slot of this.slots) {
      this.world.spawnFighter({
        id: slot.fighterId,
        team: slot.team,
        tile: { ...slot.spawnTile },
        facing: slot.facing,
        weaponId: slot.weaponId,
        itemLoadout: slot.itemLoadout,
      });

      if (slot.kind === 'bot') {
        const diff: BotDifficulty =
          slot.botDifficulty ??
          (slot.team === 'red' ? this.settings.redBotDifficulty : this.settings.blueBotDifficulty);
        this.botManager.registerBot(slot.fighterId, diff);
      } else if (slot.playerId !== null) {
        this.humanChannels.set(slot.playerId, {
          playerId: slot.playerId,
          fighterId: slot.fighterId,
          team: slot.team,
          connected: slot.connected,
          lastAckSeq: 0,
          pending: createEmptyInput(),
        });
        if (!slot.connected) {
          this.activateDisconnectBotTakeover(slot.fighterId, slot.team);
        }
      }
    }

    this.latestSnapshot = this.world.getSnapshot();
    this.latestStateHash = computeWorldStateHash(this.latestSnapshot);
  }

  private activateDisconnectBotTakeover(fighterId: string, team: 'red' | 'blue'): void {
    const diff = team === 'red' ? this.settings.redBotDifficulty : this.settings.blueBotDifficulty;
    this.botManager.registerBot(fighterId, diff);
  }

  getTick(): number {
    return this.world.getTick();
  }

  getInitialSnapshot(): WorldSnapshot {
    return this.latestSnapshot;
  }

  getLatestSnapshot(): WorldSnapshot {
    return this.latestSnapshot;
  }

  getLatestStateHash(): string {
    return this.latestStateHash;
  }

  isEnded(): boolean {
    return this.ended;
  }

  getSettlement(): MatchSettlementSummary | null {
    return this.settlement;
  }

  getFighterIdForPlayer(playerId: string): string | null {
    return this.humanChannels.get(playerId)?.fighterId ?? null;
  }

  getAckInputSeqByPlayer(): Record<string, number> {
    const ack: Record<string, number> = {};
    for (const [playerId, ch] of this.humanChannels.entries()) {
      ack[playerId] = ch.lastAckSeq;
    }
    return ack;
  }

  /**
   * Queues a validated human input packet for the next authoritative tick.
   * Continuous states (`holdInDeadzone`, `facingOverride`) use the newest packet, while one-shot
   * commands (`moveCommand`, `attackCommand`, `skillSlotCommand`, `itemSlotCommand`,
   * `shurikenThrowDir`, `weaponSwitch`) are latched until consumed so rapid follow-up state packets
   * cannot accidentally drop a button press or drag release.
   */
  queuePlayerInput(playerId: string, seq: number, input: FighterInput): boolean {
    if (this.ended) return false;
    const ch = this.humanChannels.get(playerId);
    if (!ch || !ch.connected) return false;
    if (seq < ch.lastAckSeq) return false;

    ch.lastAckSeq = seq;
    ch.pending.holdInDeadzone = input.holdInDeadzone;
    ch.pending.facingOverride = input.facingOverride;

    if (input.moveCommand !== null) {
      ch.pending.moveCommand = { x: input.moveCommand.x, y: input.moveCommand.y };
    }
    if (input.attackCommand) {
      ch.pending.attackCommand = true;
    }
    if (input.weaponSwitch !== undefined && input.weaponSwitch !== null) {
      ch.pending.weaponSwitch = input.weaponSwitch;
    }
    if (input.skillSlotCommand !== undefined && input.skillSlotCommand !== null) {
      ch.pending.skillSlotCommand = input.skillSlotCommand;
    }
    if (input.itemSlotCommand !== undefined && input.itemSlotCommand !== null) {
      ch.pending.itemSlotCommand = input.itemSlotCommand;
    }
    if (input.shurikenThrowDir !== undefined && input.shurikenThrowDir !== null) {
      ch.pending.shurikenThrowDir = input.shurikenThrowDir;
    }
    return true;
  }

  /**
   * Handles mid-match disconnect / reconnect. Disconnected humans are seamlessly taken over
   * by a deterministic Bot of their team's difficulty so 3v3 never turns into a 2v3 stomp.
   */
  setPlayerConnected(playerId: string, connected: boolean): void {
    const ch = this.humanChannels.get(playerId);
    if (!ch) return;
    if (ch.connected === connected) return;
    ch.connected = connected;
    if (!connected) {
      ch.pending = createEmptyInput();
      this.activateDisconnectBotTakeover(ch.fighterId, ch.team);
    } else {
      this.botManager.unregisterBot(ch.fighterId);
    }
  }

  /**
   * Advances the authoritative simulation by exactly 1 tick (30Hz).
   */
  stepOneTick(): RoomTickOutput {
    if (this.ended) {
      return {
        tick: this.latestSnapshot.tick,
        snapshot: this.latestSnapshot,
        stateHash: this.latestStateHash,
        ackInputSeqByPlayer: this.getAckInputSeqByPlayer(),
        matchEnded: true,
        settlement: this.settlement,
      };
    }

    const inputsByFighter: Record<string, FighterInput> = {};

    // 1. Collect deterministic Bot inputs for all AI-filled slots (and disconnected takeover slots)
    const botInputs = this.botManager.decideAll(this.latestSnapshot);
    for (const [fighterId, botInput] of Object.entries(botInputs)) {
      inputsByFighter[fighterId] = botInput;
    }

    // 2. Collect connected human inputs and reset their one-shot latches
    for (const ch of this.humanChannels.values()) {
      if (!ch.connected) continue;
      inputsByFighter[ch.fighterId] = {
        moveCommand: ch.pending.moveCommand ? { ...ch.pending.moveCommand } : null,
        holdInDeadzone: ch.pending.holdInDeadzone,
        facingOverride: ch.pending.facingOverride,
        attackCommand: ch.pending.attackCommand ?? false,
        weaponSwitch: ch.pending.weaponSwitch ?? null,
        skillSlotCommand: ch.pending.skillSlotCommand ?? null,
        itemSlotCommand: ch.pending.itemSlotCommand ?? null,
        shurikenThrowDir: ch.pending.shurikenThrowDir ?? null,
      };
      // Clear one-shot actions after consumption; keep continuous hold/facing state
      ch.pending.moveCommand = null;
      ch.pending.attackCommand = false;
      ch.pending.weaponSwitch = null;
      ch.pending.skillSlotCommand = null;
      ch.pending.itemSlotCommand = null;
      ch.pending.shurikenThrowDir = null;
    }

    // Ensure every spawned fighter receives a deterministic input entry
    for (const slot of this.slots) {
      if (!inputsByFighter[slot.fighterId]) {
        inputsByFighter[slot.fighterId] = IDLE_FIGHTER_INPUT;
      }
    }

    const snapshot = this.world.step(inputsByFighter);
    const stateHash = computeWorldStateHash(snapshot);
    this.latestSnapshot = snapshot;
    this.latestStateHash = stateHash;

    if (snapshot.match.phase === 'ended') {
      this.ended = true;
      const meta = roomSlotsToMatchRosterMeta(this.slots);
      this.settlement = buildMatchSettlementSummary(snapshot, meta);
    }

    return {
      tick: snapshot.tick,
      snapshot,
      stateHash,
      ackInputSeqByPlayer: this.getAckInputSeqByPlayer(),
      matchEnded: this.ended,
      settlement: this.settlement,
    };
  }
}
