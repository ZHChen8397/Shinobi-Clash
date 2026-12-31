import Phaser from 'phaser';
import {
  BotManager,
  FixedStepLoop,
  IDLE_FIGHTER_INPUT,
  InputMapper,
  MOUSE_BUTTON_LEFT,
  MOUSE_BUTTON_RIGHT,
  RateMonitor,
  SimulationWorld,
  TDM_LOCAL_PLAYER_ID,
  buildMatchSettlementSummary,
  computeMoveSpBudget,
  createDefaultTdm3v3Setup,
  createTdm3v3Roster,
  directionToStep,
  formatBotStateLabelZh,
  formatQueuedActionLabel,
  formatStepCancelComboLabel,
  generateRandomMatchSeed,
  isFighterInvulnerable,
  oppositeDirection,
  resolveQuadrantFacing,
  resolveWeaponAttackFrame,
  resolveWeaponHitTiles,
  traceCardinalGridPath,
  type BotDifficulty,
  type BotWorldObservation,
  type CoinPickupState,
  type Direction4,
  type FighterInput,
  type FighterState,
  type GameConfigBundle,
  type ItemLoadoutEntry,
  type MatchMode,
  type MatchRosterMeta,
  type MovePreviewBudget,
  type ProjectileState,
  type Tdm3v3SetupConfig,
  type TileCoord,
  type WeaponId,
  type WorldEvent,
  type WorldSnapshot,
} from '@shinobi-clash/shared-sim';
import {
  DebugOverlayController,
  buildDebugOverlaySnapshot,
  formatCompactHudLine,
  formatDebugTelemetryLines,
} from '../debug/debugOverlayModel.js';
import { DebugOverlayRenderer } from '../debug/DebugOverlayRenderer.js';
import { DEFAULT_COMBAT_KEYBINDS, DEFAULT_SANDBOX_KEYBINDS } from '../input/keybindings.js';
import { MatchUiController } from '../ui/MatchUiController.js';
import { ResourceHud } from '../ui/ResourceHud.js';

const SANDBOX_LOCAL_PLAYER_ID = 'player_1';
const DUMMY_BLUE_ID = 'dummy_blue';
const DUMMY_INITIAL_TILE: TileCoord = { x: 2, y: 3 };
const CENTER_LANE_RED_TILE: TileCoord = { x: 7, y: 7 };
const CENTER_LANE_BLUE_TILE: TileCoord = { x: 11, y: 7 };

const BLUE_ATTACK_TELEGRAPH_TICKS = 18; // 0.6s clear telegraph before Blue launches an active dash
const BLUE_ATTACK_INTERVAL_TICKS = 75; // 2.5s cadence in auto-attack mode
const BLUE_SHURIKEN_INTERVAL_TICKS = 28; // ~0.93s cadence for Blue 尬鏢 sparring practice
const ATTACK_RETRIGGER_BUFFER_TICKS = 3; // 100ms micro-buffer at the end of recovery/cooldown for crisp consecutive swings
const HIT_STOP_NORMAL_MS = 48; // Render-only tactile freeze on regular melee hit
const HIT_STOP_HEAVY_MS = 72; // Render-only tactile freeze on backstab / head-on intercept / kill

type DummySparringMode =
  | 'idle'
  | 'bot_easy'
  | 'bot_normal'
  | 'bot_hard'
  | 'clash_0t'
  | 'late_2t'
  | 'blue_attack'
  | 'blue_slash_kunai'
  | 'blue_slash_katana'
  | 'blue_shuriken';

function botDifficultyFromMode(mode: DummySparringMode): BotDifficulty | null {
  if (mode === 'bot_easy') return 'easy';
  if (mode === 'bot_normal') return 'normal';
  if (mode === 'bot_hard') return 'hard';
  return null;
}

interface ActiveBlueTelegraph {
  startTick: number;
  fireTick: number;
  direction: Direction4;
  target: TileCoord;
  pathTiles: TileCoord[];
}

interface VisualRingEffect {
  xPx: number;
  yPx: number;
  startMs: number;
  durationMs: number;
  color: number;
  startRadiusPx: number;
  endRadiusPx: number;
  lineWidth: number;
  kind:
    | 'scatter'
    | 'clash'
    | 'respawn'
    | 'weapon_hit'
    | 'backstab'
    | 'intercept'
    | 'steel_activate'
    | 'steel_block'
    | 'step_cancel'
    | 'legacy_trigger'
    | 'shuriken_hit'
    | 'shuriken_jam'
    | 'shuriken_misfire'
    | 'coin_pickup'
    | 'coin_respawn'
    | 'coin_drop';
}

interface HitShakeEffect {
  startMs: number;
  durationMs: number;
  amplitudePx: number;
  dirX: number;
  dirY: number;
}

interface ImpactMarkEffect {
  textObj: Phaser.GameObjects.Text;
  originX: number;
  originY: number;
  startMs: number;
  durationMs: number;
}

interface WallSparkBurst {
  xPx: number;
  yPx: number;
  normalX: number;
  normalY: number;
  startMs: number;
  durationMs: number;
  angles: number[];
  lengths: number[];
}

interface ShurikenImpactCoinBurst {
  xPx: number;
  yPx: number;
  startMs: number;
  durationMs: number;
  kind: 'launch' | 'hit' | 'wall' | 'blocked_invuln' | 'deflect';
  dirX: number;
  dirY: number;
}

interface HitStopSlashGhost {
  xPx: number;
  yPx: number;
  weaponId: WeaponId;
  dir: Direction4;
  untilMs: number;
}

interface FloatingBannerEffect {
  textObj: Phaser.GameObjects.Text;
  originX: number;
  originY: number;
  startMs: number;
  durationMs: number;
}

interface PendingCounterDash {
  triggerTick: number;
  target: TileCoord;
}

function directionToUnitVector(dir: Direction4): { x: number; y: number } {
  switch (dir) {
    case 'N':
      return { x: 0, y: -1 };
    case 'S':
      return { x: 0, y: 1 };
    case 'E':
      return { x: 1, y: 0 };
    case 'W':
      return { x: -1, y: 0 };
  }
}

function directionArrowSymbol(dir: Direction4): string {
  switch (dir) {
    case 'N':
      return '↑';
    case 'S':
      return '↓';
    case 'E':
      return '→';
    case 'W':
      return '←';
  }
}

function sparringModeLabel(mode: DummySparringMode): string {
  switch (mode) {
    case 'idle':
      return '待命';
    case 'bot_easy':
      return 'AI·初忍';
    case 'bot_normal':
      return 'AI·中忍';
    case 'bot_hard':
      return 'AI·上忍';
    case 'clash_0t':
      return '0T互撞';
    case 'late_2t':
      return '藍慢2T(紅勝)';
    case 'blue_attack':
      return '藍主動衝';
    case 'blue_slash_kunai':
      return '藍連揮·苦無';
    case 'blue_slash_katana':
      return '藍連揮·太刀';
    case 'blue_shuriken':
      return '藍尬鏢';
  }
}

function nextSparringMode(mode: DummySparringMode): DummySparringMode {
  switch (mode) {
    case 'idle':
      return 'bot_easy';
    case 'bot_easy':
      return 'bot_normal';
    case 'bot_normal':
      return 'bot_hard';
    case 'bot_hard':
      return 'clash_0t';
    case 'clash_0t':
      return 'late_2t';
    case 'late_2t':
      return 'blue_attack';
    case 'blue_attack':
      return 'blue_slash_kunai';
    case 'blue_slash_kunai':
      return 'blue_slash_katana';
    case 'blue_slash_katana':
      return 'blue_shuriken';
    case 'blue_shuriken':
      return 'idle';
  }
}

export class BootPreviewScene extends Phaser.Scene {
  private readonly gameConfig: GameConfigBundle;
  private world!: SimulationWorld;
  private botManager!: BotManager;
  private fixedLoop!: FixedStepLoop;
  private rateMonitor!: RateMonitor;
  private inputMapper!: InputMapper;
  private debugController!: DebugOverlayController;
  private debugOverlay!: DebugOverlayRenderer;
  private resourceHud!: ResourceHud;
  private matchUi!: MatchUiController;
  private lastTimeMs = 0;

  private matchMode: MatchMode = 'tdm_3v3';
  private localPlayerId = TDM_LOCAL_PLAYER_ID;
  private activeTdmSetup: Tdm3v3SetupConfig;
  private rosterMeta: Record<string, MatchRosterMeta> = {};
  private matchPointAnnounced: Record<'red' | 'blue', boolean> = { red: false, blue: false };

  private coinPickupGraphics!: Phaser.GameObjects.Graphics;
  private coinPickupLabels = new Map<string, Phaser.GameObjects.Text>();
  private fighterTagLabels = new Map<string, Phaser.GameObjects.Text>();
  private localSelfTagLabel!: Phaser.GameObjects.Text;
  private previewGraphics!: Phaser.GameObjects.Graphics;
  private actorGraphics!: Phaser.GameObjects.Graphics;
  private fxGraphics!: Phaser.GameObjects.Graphics;
  private telemetryText!: Phaser.GameObjects.Text;
  private deadzoneLabel!: Phaser.GameObjects.Text;
  private targetDistanceLabel!: Phaser.GameObjects.Text;
  private respawnBannerText!: Phaser.GameObjects.Text;
  private controlsHintText!: Phaser.GameObjects.Text;
  private hitFlashUntilById = new Map<string, number>();
  private hitShakeById = new Map<string, HitShakeEffect>();
  private ringEffects: VisualRingEffect[] = [];
  private floatingBanners: FloatingBannerEffect[] = [];
  private impactMarks: ImpactMarkEffect[] = [];
  private wallSparks: WallSparkBurst[] = [];
  private shurikenBursts: ShurikenImpactCoinBurst[] = [];
  private hitStopUntilMs = 0;
  private hitStopFrozenAlpha = 0;
  private hitStopSlashGhost: HitStopSlashGhost | null = null;

  private sparringMode: DummySparringMode = 'idle';
  private dummyFacingLock: Direction4 | null = null;
  private pendingCounterDash: PendingCounterDash | null = null;
  private blueTelegraph: ActiveBlueTelegraph | null = null;
  private nextBlueAutoAttackTick = 0;
  private blueShurikenMixupIdx = 0;
  private blueShurikenReleaseAfterTick = 0;
  private lastAlpha = 0;
  private lastTicksExecuted = 0;
  private lastDroppedMs = 0;

  private onWindowPointerMove?: (event: PointerEvent) => void;
  private onWindowPointerUp?: (event: PointerEvent) => void;
  private onWindowKeyDown?: (event: KeyboardEvent) => void;
  private onWindowBlur?: () => void;
  private unbindSkillSlots?: () => void;
  private unbindItemSlots?: () => void;
  private unbindSandboxButtons?: () => void;

  constructor(gameConfig: GameConfigBundle) {
    super({ key: 'BootPreviewScene' });
    this.gameConfig = gameConfig;
    this.activeTdmSetup = createDefaultTdm3v3Setup(gameConfig);
  }

  create(): void {
    this.fixedLoop = new FixedStepLoop({
      tickRate: this.gameConfig.balance.tickRate,
      maxFrameDeltaMs: 250,
      maxStepsPerFrame: 5,
    });
    this.rateMonitor = new RateMonitor(1000);
    this.inputMapper = new InputMapper({
      dragStartRadiusTiles: this.gameConfig.balance.fighter.dragStartRadiusTiles,
      dragDeadzoneTiles: this.gameConfig.balance.fighter.dragDeadzoneTiles,
      map: this.gameConfig.map,
    });

    this.input.mouse?.disableContextMenu();
    this.drawStaticMap();

    this.debugController = new DebugOverlayController(false);
    this.debugOverlay = new DebugOverlayRenderer(this, this.gameConfig);
    this.resourceHud = new ResourceHud(this.gameConfig);

    this.coinPickupGraphics = this.add.graphics().setDepth(14);
    this.previewGraphics = this.add.graphics().setDepth(15);
    this.actorGraphics = this.add.graphics().setDepth(20);
    this.fxGraphics = this.add.graphics().setDepth(24);

    this.deadzoneLabel = this.add
      .text(0, 0, '死區：放開取消 / 持續按住集氣', {
        fontSize: '11px',
        color: '#fef08a',
        backgroundColor: '#0f172ad9',
        padding: { x: 6, y: 2 },
      })
      .setOrigin(0.5, 1)
      .setDepth(26)
      .setVisible(false);

    this.targetDistanceLabel = this.add
      .text(0, 0, '', {
        fontSize: '12px',
        fontStyle: 'bold',
        color: '#e0f2fe',
        backgroundColor: '#0c4a6ee6',
        padding: { x: 6, y: 2 },
      })
      .setOrigin(0.5, 1)
      .setDepth(26)
      .setVisible(false);

    this.localSelfTagLabel = this.add
      .text(0, 0, '你', {
        fontSize: '10px',
        fontStyle: 'bold',
        color: '#fef08a',
        backgroundColor: '#713f12ee',
        padding: { x: 4, y: 1 },
      })
      .setOrigin(0.5, 1)
      .setDepth(27)
      .setVisible(false);

    this.respawnBannerText = this.add
      .text(
        (this.gameConfig.map.width * this.gameConfig.map.tileSizePx) / 2,
        46,
        '',
        {
          fontSize: '12px',
          fontStyle: 'bold',
          color: '#e9d5ff',
          backgroundColor: '#3b0764ee',
          padding: { x: 10, y: 4 },
        },
      )
      .setOrigin(0.5, 0)
      .setDepth(34)
      .setVisible(false);

    this.telemetryText = this.add
      .text(16, 12, '', {
        fontFamily: 'Consolas, "Courier New", monospace',
        fontSize: '12px',
        color: '#e2e8f0',
        backgroundColor: '#020617e6',
        padding: { x: 10, y: 6 },
      })
      .setDepth(35);

    this.controlsHintText = this.add
      .text(
        16,
        this.gameConfig.map.height * this.gameConfig.map.tileSizePx - 36,
        '',
        {
          fontSize: '12px',
          color: '#cbd5e1',
          backgroundColor: '#0f172acc',
          padding: { x: 8, y: 4 },
        },
      )
      .setDepth(35);

    this.matchUi = new MatchUiController(this.gameConfig, {
      onStartTdm3v3: (setup) => {
        this.startTdm3v3Match(setup);
      },
      onStartSandbox: (weaponId, itemLoadout) => {
        this.startSandboxMode(weaponId, itemLoadout);
      },
      onRematchTdm3v3: () => {
        this.startTdm3v3Match(this.activeTdmSetup);
      },
    });

    this.startTdm3v3Match(this.activeTdmSetup);
    this.matchUi.openPreMatch('tdm_3v3');

    this.bindInputEvents();
    this.renderFrame(0, 0, 0);
  }

  private clearTransientFx(): void {
    this.inputMapper.resetInput();
    this.pendingCounterDash = null;
    this.blueTelegraph = null;
    this.nextBlueAutoAttackTick = 0;
    this.hitFlashUntilById.clear();
    this.hitShakeById.clear();
    this.hitStopUntilMs = 0;
    this.hitStopSlashGhost = null;
    this.ringEffects = [];
    this.wallSparks = [];
    this.shurikenBursts = [];
    for (const banner of this.floatingBanners) {
      banner.textObj.destroy();
    }
    this.floatingBanners = [];
    for (const mark of this.impactMarks) {
      mark.textObj.destroy();
    }
    this.impactMarks = [];
    for (const label of this.fighterTagLabels.values()) {
      label.destroy();
    }
    this.fighterTagLabels.clear();
    for (const label of this.coinPickupLabels.values()) {
      label.destroy();
    }
    this.coinPickupLabels.clear();
    this.matchUi?.clearKillFeed();
    this.fixedLoop?.reset();
  }

  private startTdm3v3Match(setup: Tdm3v3SetupConfig, seedOverride?: number): void {
    this.activeTdmSetup = {
      ...setup,
      playerItemLoadout: setup.playerItemLoadout.map((e) => ({ ...e })),
    };
    this.matchMode = 'tdm_3v3';
    this.localPlayerId = TDM_LOCAL_PLAYER_ID;
    this.matchPointAnnounced = { red: false, blue: false };
    this.clearTransientFx();

    const seed = seedOverride !== undefined ? seedOverride : generateRandomMatchSeed();
    this.world = new SimulationWorld(this.gameConfig, {
      rngSeed: seed,
      matchMode: 'tdm_3v3',
    });
    this.world.setCoinCostEnabled(this.activeTdmSetup.coinCostEnabled);
    this.botManager = new BotManager(this.gameConfig, seed);

    const roster = createTdm3v3Roster(this.gameConfig, this.activeTdmSetup);
    this.rosterMeta = {};
    for (const slot of roster) {
      this.world.spawnFighter({
        id: slot.id,
        team: slot.team,
        tile: slot.spawnTile,
        facing: slot.facing,
        weaponId: slot.weaponId,
        itemLoadout: slot.itemLoadout,
      });
      this.rosterMeta[slot.id] = {
        displayName: slot.displayName,
        shortTag: slot.shortTag,
        isHuman: slot.isHuman,
        botDifficulty: slot.botDifficulty,
      };
      if (!slot.isHuman && slot.botDifficulty !== null) {
        this.botManager.registerBot(slot.id, slot.botDifficulty);
      }
    }

    this.matchUi?.setActiveModeDirect('tdm_3v3', this.activeTdmSetup);
    this.refreshControlsHint();
  }

  private startSandboxMode(
    weaponId: WeaponId = this.activeTdmSetup.playerWeaponId,
    itemLoadout: ItemLoadoutEntry[] = this.activeTdmSetup.playerItemLoadout,
    seedOverride?: number,
  ): void {
    this.matchMode = 'sandbox';
    this.localPlayerId = SANDBOX_LOCAL_PLAYER_ID;
    this.dummyFacingLock = null;
    this.clearTransientFx();

    const seed = seedOverride !== undefined ? seedOverride : generateRandomMatchSeed();
    this.world = new SimulationWorld(this.gameConfig, {
      rngSeed: seed,
      matchMode: 'sandbox',
    });
    const redSpawn = this.gameConfig.map.spawns.red[1] ?? { x: 2, y: 7 };
    this.world.spawnFighter({
      id: SANDBOX_LOCAL_PLAYER_ID,
      team: 'red',
      tile: redSpawn,
      facing: 'E',
      weaponId,
      itemLoadout,
    });
    this.world.spawnFighter({
      id: DUMMY_BLUE_ID,
      team: 'blue',
      tile: DUMMY_INITIAL_TILE,
      facing: 'S',
    });
    this.rosterMeta = {
      [SANDBOX_LOCAL_PLAYER_ID]: {
        displayName: '紅忍（你）',
        shortTag: '你',
        isHuman: true,
        botDifficulty: null,
      },
      [DUMMY_BLUE_ID]: {
        displayName: '藍忍（沙盒）',
        shortTag: '藍忍',
        isHuman: false,
        botDifficulty: botDifficultyFromMode(this.sparringMode),
      },
    };
    this.botManager = new BotManager(this.gameConfig, this.world.getRngState());
    this.syncBotRegistration();
    this.matchUi?.setActiveModeDirect('sandbox');
    this.refreshControlsHint();
  }

  private refreshControlsHint(): void {
    const shurikenCfg = this.gameConfig.skills.coinShuriken;
    const econ = this.gameConfig.balance.economy;
    const costHint = this.world?.isCoinCostEnabled() ? `${shurikenCfg.coinCost}幣` : '免費';
    if (this.matchMode === 'tdm_3v3') {
      const m = this.gameConfig.balance.match;
      this.controlsHintText.setText(
        `3v3 死鬥：左鍵拖曳衝撞 / [RMB] 揮刀彈反 / [Q] 鋼鐵 / [W] 錢鏢(${costHint}) / [1–3] 道具 | 先達 ${m.targetKills} 殺或 4:00 勝出（同分 60s 驟死）| 金圈標記為你`,
      );
      this.syncSandboxToolbarLabels();
      return;
    }
    const botDiff = botDifficultyFromMode(this.sparringMode);
    const botHint = botDiff
      ? `AI 對戰中：${this.gameConfig.botAi.difficulties[botDiff].label}（標準輸入零作弊 · F3 可看 [AI] 效用與繞牆尋路）`
      : `點擊頂部「AI」或 [F4] 啟動初忍/中忍/上忍 Bot 對決`;
    this.controlsHintText.setText(
      `[W] 錢鏢(${costHint}) | [1–3] 丸子/飯糰/神水 | [RMB] 揮刀彈反 | ${botHint} | 刷幣：中+${econ.centerPickupCoins}/翼+${econ.wingPickupCoins}`,
    );
    this.syncSandboxToolbarLabels();
  }

  private syncSandboxToolbarLabels(): void {
    if (typeof document === 'undefined') return;
    const weaponBtn = document.getElementById('sandbox-btn-weapon');
    if (weaponBtn) {
      const player = this.world?.getFighter(this.localPlayerId);
      const weaponName = player ? this.gameConfig.weapons[player.weaponId].name : '苦無';
      weaponBtn.textContent = `[F2] 武器:${weaponName}`;
      weaponBtn.classList.toggle('active', player?.weaponId === 'katana');
    }
    const botBtn = document.getElementById('sandbox-btn-bot');
    if (botBtn) {
      const botDiff = botDifficultyFromMode(this.sparringMode);
      botBtn.textContent = botDiff
        ? `AI:${this.gameConfig.botAi.difficulties[botDiff].label}`
        : 'AI:關';
      botBtn.classList.toggle('active', botDiff !== null);
    }
    const modeBtn = document.getElementById('sandbox-btn-mode');
    if (modeBtn) {
      modeBtn.textContent = `[F4] 藍忍:${sparringModeLabel(this.sparringMode)}`;
      modeBtn.classList.toggle('active', this.sparringMode !== 'idle');
    }
    const faceBtn = document.getElementById('sandbox-btn-facing');
    if (faceBtn) {
      const faceTag = this.dummyFacingLock ? `鎖定${directionArrowSymbol(this.dummyFacingLock)}` : '追蹤';
      faceBtn.textContent = `[F6] 藍朝向:${faceTag}`;
      faceBtn.classList.toggle('active', this.dummyFacingLock !== null);
    }
    const coinModeBtn = document.getElementById('sandbox-btn-coin-mode');
    if (coinModeBtn && this.world) {
      const enabled = this.world.isCoinCostEnabled();
      coinModeBtn.textContent = enabled
        ? `幣制:扣${this.gameConfig.skills.coinShuriken.coinCost}幣`
        : '幣制:免費尬鏢';
      coinModeBtn.classList.toggle('active', !enabled);
    }
    const on = this.debugController.isEnabled();
    const debugBtn = document.getElementById('sandbox-btn-debug');
    if (debugBtn) {
      debugBtn.textContent = on ? '[F3] Debug:ON' : '[F3] Debug';
      debugBtn.classList.toggle('active', on);
    }
    const tdmDebugBtn = document.getElementById('tdm-btn-debug');
    if (tdmDebugBtn) {
      tdmDebugBtn.textContent = on ? '[F3] Debug:ON' : '[F3] Debug';
      tdmDebugBtn.classList.toggle('active', on);
    }
  }

  private toggleCoinCostMode(): void {
    if (this.matchMode !== 'sandbox') return;
    const next = !this.world.isCoinCostEnabled();
    this.world.setCoinCostEnabled(next);
    this.refreshControlsHint();
    const player = this.world.getFighter(this.localPlayerId);
    if (player && player.respawnTicks === 0) {
      this.spawnFloatingBanner(
        player.x,
        player.y,
        next
          ? `金幣消耗開啟（錢鏢每次 -${this.gameConfig.skills.coinShuriken.coinCost} 幣）`
          : '免費尬鏢模式開啟（錢鏢 0 幣消耗）',
        '#fef3c7',
        '#78350ff2',
        820,
      );
    }
  }

  private addSandboxCoins(): void {
    if (this.matchMode !== 'sandbox') return;
    this.world.addFighterCoins(this.localPlayerId, 60);
    this.world.addFighterCoins(DUMMY_BLUE_ID, 60);
    const player = this.world.getFighter(this.localPlayerId);
    if (player && player.respawnTicks === 0) {
      this.spawnFloatingBanner(
        player.x,
        player.y,
        `紅藍補幣 +60（紅忍目前 ${player.coins} 幣）`,
        '#fef08a',
        '#713f12f2',
        720,
      );
    }
  }

  private resetSandbox(): void {
    if (this.matchMode === 'tdm_3v3') {
      this.matchUi.hideSettlement();
      this.startTdm3v3Match(this.activeTdmSetup);
      return;
    }
    const redSpawn = this.gameConfig.map.spawns.red[1] ?? { x: 2, y: 7 };
    this.inputMapper.resetInput();
    this.pendingCounterDash = null;
    this.blueTelegraph = null;
    this.dummyFacingLock = null;
    this.nextBlueAutoAttackTick = 0;
    this.world.resetFighterPosition(this.localPlayerId, redSpawn.x, redSpawn.y, 'E', true);
    this.world.resetFighterPosition(
      DUMMY_BLUE_ID,
      DUMMY_INITIAL_TILE.x,
      DUMMY_INITIAL_TILE.y,
      'S',
      true,
    );
    this.world.resetMatchScores(true);
    this.syncBotRegistration();
    this.botManager.resetAll(this.world.getRngState());
    this.hitFlashUntilById.clear();
    this.hitShakeById.clear();
    this.hitStopUntilMs = 0;
    this.hitStopSlashGhost = null;
    this.matchUi.clearKillFeed();
    this.refreshControlsHint();
  }

  private toggleDummyFacingLock(): void {
    if (this.matchMode !== 'sandbox') return;
    const player = this.world.getFighter(this.localPlayerId);
    const dummy = this.world.getFighter(DUMMY_BLUE_ID);
    if (this.dummyFacingLock === null && player && dummy) {
      const dx = dummy.x - player.x;
      const dy = dummy.y - player.y;
      const awayDir: Direction4 =
        Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'E' : 'W') : dy >= 0 ? 'S' : 'N';
      this.dummyFacingLock = awayDir;
      this.refreshControlsHint();
      if (dummy.respawnTicks === 0) {
        this.spawnFloatingBanner(
          dummy.x,
          dummy.y,
          `藍忍鎖定背對 (${directionArrowSymbol(awayDir)}) · 可測背刺 1.25x`,
          '#ffedd5',
          '#9a3412f2',
          920,
        );
      }
    } else {
      this.dummyFacingLock = null;
      this.refreshControlsHint();
      if (dummy && dummy.respawnTicks === 0) {
        this.spawnFloatingBanner(
          dummy.x,
          dummy.y,
          '藍忍恢復自動面向玩家',
          '#bfdbfe',
          '#1e3a8af0',
          720,
        );
      }
    }
  }

  private syncBotRegistration(): void {
    const diff = botDifficultyFromMode(this.sparringMode);
    if (diff !== null) {
      this.botManager.setBotDifficulty(DUMMY_BLUE_ID, diff);
    } else {
      this.botManager.unregisterBot(DUMMY_BLUE_ID);
    }
  }

  private cycleBotDifficultyQuick(): void {
    const nextMode: DummySparringMode =
      this.sparringMode === 'bot_easy'
        ? 'bot_normal'
        : this.sparringMode === 'bot_normal'
          ? 'bot_hard'
          : this.sparringMode === 'bot_hard'
            ? 'idle'
            : 'bot_easy';
    this.sparringMode = nextMode;
    this.pendingCounterDash = null;
    this.blueTelegraph = null;
    this.dummyFacingLock = null;
    this.syncBotRegistration();
    this.refreshControlsHint();
    const dummy = this.world.getFighter(DUMMY_BLUE_ID);
    if (dummy && dummy.respawnTicks === 0) {
      const diff = botDifficultyFromMode(nextMode);
      this.spawnFloatingBanner(
        dummy.x,
        dummy.y,
        diff ? `啟用 Bot AI：${this.gameConfig.botAi.difficulties[diff].label}` : '關閉 Bot AI（藍忍待命）',
        '#f5d0fe',
        '#581c87f2',
        900,
      );
    }
  }

  private cycleDummySparringMode(): void {
    this.sparringMode = nextSparringMode(this.sparringMode);
    this.pendingCounterDash = null;
    this.blueTelegraph = null;
    this.nextBlueAutoAttackTick = this.world.getTick() + 15;
    if (botDifficultyFromMode(this.sparringMode) !== null) {
      this.dummyFacingLock = null;
    }
    this.syncBotRegistration();
    if (
      this.sparringMode === 'blue_slash_kunai' ||
      this.sparringMode === 'blue_slash_katana'
    ) {
      this.world.restoreFighterSp(DUMMY_BLUE_ID);
    }
    this.refreshControlsHint();
    const dummy = this.world.getFighter(DUMMY_BLUE_ID);
    if (dummy && dummy.respawnTicks === 0) {
      this.spawnFloatingBanner(
        dummy.x,
        dummy.y,
        `藍忍模式：${sparringModeLabel(this.sparringMode)}`,
        '#bfdbfe',
        '#1e3a8af0',
        850,
      );
    }
  }

  private triggerBlueDashNow(): void {
    if (this.matchMode !== 'sandbox') return;
    const player = this.world.getFighter(this.localPlayerId);
    const dummy = this.world.getFighter(DUMMY_BLUE_ID);
    if (player && dummy && player.respawnTicks === 0 && dummy.respawnTicks === 0) {
      this.world.restoreFighterSp(DUMMY_BLUE_ID);
      const refreshedDummy = this.world.getFighter(DUMMY_BLUE_ID)!;
      const planned = this.planBlueDashTowardPlayer(refreshedDummy, player);
      if (planned) {
        this.blueTelegraph = planned;
        this.spawnFloatingBanner(
          refreshedDummy.x,
          refreshedDummy.y,
          '藍忍蓄勢衝刺！(0.6s)',
          '#fef08a',
          '#7c2d12f2',
          600,
        );
      }
    }
  }

  private setupCenterLaneFaceoff(): void {
    if (this.matchMode !== 'sandbox') return;
    this.inputMapper.resetInput();
    this.pendingCounterDash = null;
    this.blueTelegraph = null;
    this.world.resetFighterPosition(
      this.localPlayerId,
      CENTER_LANE_RED_TILE.x,
      CENTER_LANE_RED_TILE.y,
      'E',
      false,
    );
    this.world.resetFighterPosition(
      DUMMY_BLUE_ID,
      CENTER_LANE_BLUE_TILE.x,
      CENTER_LANE_BLUE_TILE.y,
      'W',
      false,
    );
    this.world.restoreFighterSp(this.localPlayerId);
    this.world.restoreFighterSp(DUMMY_BLUE_ID);
    this.spawnFloatingBanner(9.5, 6.6, '中路對位完成！', '#fef08a', '#1e293bf0', 750);
  }

  private grantPlayerInfiniteSp(): void {
    if (this.matchMode !== 'sandbox') return;
    this.world.grantInfiniteSp(this.localPlayerId, this.gameConfig.balance.tickRate * 5);
    const player = this.world.getFighter(this.localPlayerId);
    if (player && player.respawnTicks === 0) {
      this.spawnFloatingBanner(
        player.x,
        player.y,
        '神水啟動 (5.0s)！移動免費・開技照扣 SP',
        '#cffafe',
        '#083344f2',
        780,
      );
    }
  }

  private simulateIncomingHitOnPlayer(): void {
    if (this.matchMode !== 'sandbox') return;
    const tile = this.gameConfig.map.tileSizePx;
    const before = this.world.getFighter(this.localPlayerId);
    if (!before || before.respawnTicks > 0) return;
    const wasStartup = before.chargePhase === 'startup';
    const hit = this.world.applyHit({
      targetId: this.localPlayerId,
      damage: 15,
      sourceId: DUMMY_BLUE_ID,
    });
    if (!hit.applied && isFighterInvulnerable(before)) {
      this.spawnImpactMark(before.x, before.y, '無敵', '#67e8f9', '#082f49', 420);
      this.ringEffects.push({
        xPx: before.x * tile,
        yPx: before.y * tile,
        startMs: this.lastTimeMs,
        durationMs: 320,
        color: 0x67e8f9,
        startRadiusPx: 12,
        endRadiusPx: 40,
        lineWidth: 3,
        kind: 'steel_block',
      });
      this.spawnFloatingBanner(
        before.x,
        before.y,
        before.stepCancelPhase === 'transit'
          ? '忍走移動免疫！完全閃避'
          : before.stepCancelPostInvulnTicks > 0
            ? before.stepCancelPostActionKind === 'item'
              ? '忍走第2段道具無敵！完全格擋'
              : '忍走第2段鋼鐵無敵！完全格擋'
            : before.itemCastPhase === 'startup'
              ? '道具短無敵！完全格擋'
            : before.skillCastPhase === 'startup'
              ? before.skillCastId === 'coinShuriken'
                ? '錢鏢拿鏢無敵！完全格擋'
                : '鋼鐵變身無敵！完全格擋'
              : '重生無敵！完全格擋',
        '#ecfeff',
        before.stepCancelPhase === 'transit' ? '#312e81f5' : '#0e7490f2',
        760,
      );
      return;
    }
    if (hit.applied) {
      if (hit.chargeBroken || hit.killed) {
        this.inputMapper.resetInput();
      }
      if (hit.steelMitigated) {
        this.spawnImpactMark(before.x, before.y, '防', '#38bdf8', '#082f49', 460);
        this.ringEffects.push({
          xPx: before.x * tile,
          yPx: before.y * tile,
          startMs: this.lastTimeMs,
          durationMs: 340,
          color: 0x22d3ee,
          startRadiusPx: 12,
          endRadiusPx: 38,
          lineWidth: 3,
          kind: 'steel_block',
        });
      }
      this.hitFlashUntilById.set(this.localPlayerId, this.lastTimeMs + (hit.chargeBroken ? 260 : 140));
      const steelTag = hit.steelMitigated ? ' 【鋼鐵防 -50%】' : '';
      const label = hit.killed
        ? `陣亡！-${Math.round(hit.damageDealt)} HP${steelTag}`
        : hit.chargeBroken
          ? `破氣！-${Math.round(hit.damageDealt)} HP / -${Math.round(hit.extraSpPenalty)} SP（硬直 ${hit.staggerTicksApplied}T）${steelTag}`
          : wasStartup
            ? `-${Math.round(hit.damageDealt)} HP（起手中斷）${steelTag}`
            : `-${Math.round(hit.damageDealt)} HP${steelTag}`;
      this.spawnFloatingBanner(
        before.x,
        before.y,
        label,
        hit.chargeBroken || hit.killed ? '#fef08a' : hit.steelMitigated ? '#cffafe' : '#fecaca',
        hit.chargeBroken || hit.killed ? '#991b1bf5' : hit.steelMitigated ? '#155e75f0' : '#7f1d1de6',
        hit.chargeBroken || hit.killed ? 950 : 720,
      );
    }
  }

  private triggerLocalSkillSlot(slotIndex: number): void {
    if (this.matchUi?.isBlockingInput() || this.world.getMatchState().phase === 'ended') return;
    const player = this.world.getFighter(this.localPlayerId);
    if (!player) return;
    const slot = player.skillSlots[slotIndex];
    if (!slot) return;
    // While drawing (5T) or holding a Coin Shuriken:
    // ONLY forward the SAME W slot key to SimulationWorld (throws during 'holding', or counts toward
    // 3-strike misfire during 'startup'). No other skill (like Q Steel) can cancel or chain out of W!
    if (
      player.skillCastId === 'coinShuriken' &&
      (player.skillCastPhase === 'startup' || player.skillCastPhase === 'holding')
    ) {
      if (slot.slotIndex === player.skillCastSlotIndex) {
        this.inputMapper.triggerSkillSlot(slotIndex, true);
      }
      return;
    }
    const isIdleReady =
      !player.isMoving &&
      player.staggerTicks === 0 &&
      player.respawnTicks === 0 &&
      player.attackPhase === 'none' &&
      player.skillCastPhase === 'none' &&
      player.itemCastPhase === 'none' &&
      player.stepCancelPhase === 'none';
    // Dual-action 忍走 Action 2 queueing: supports Steel (`Q+Q+走`, `揮刀+鋼鐵+走`, `道具+鋼鐵+走`) AND Coin Shuriken
    // (`鋼鐵+錢鏢+走`, `揮刀+錢鏢+走`, `道具+錢鏢+走`) without ever triggering Coin Shuriken's same-key anti-macro guard!
    const canQueueSecondAction =
      Boolean(this.gameConfig.skills[slot.skillId]?.stepCancelable) &&
      !player.isMoving &&
      player.staggerTicks === 0 &&
      player.respawnTicks === 0 &&
      player.stepCancelPhase === 'none' &&
      !player.stepCancelReturnToOrigin &&
      player.queuedSecondAction === null &&
      ((player.skillCastPhase === 'startup' && player.skillCastId === 'steel') ||
        player.itemCastPhase === 'startup' ||
        player.attackPhase !== 'none' ||
        player.stepCancelPostInvulnTicks > 0);
    this.inputMapper.triggerSkillSlot(slotIndex, isIdleReady || canQueueSecondAction);
  }

  private triggerLocalItemSlot(slotIndex: number): void {
    if (this.matchUi?.isBlockingInput() || this.world.getMatchState().phase === 'ended') return;
    const player = this.world.getFighter(this.localPlayerId);
    if (!player) return;
    const slot = player.itemSlots[slotIndex];
    if (!slot) return;
    // Coin Shuriken drawing/holding cannot chain into items (matches original 《忍豆風雲2》)
    if (
      player.skillCastId === 'coinShuriken' &&
      (player.skillCastPhase === 'startup' || player.skillCastPhase === 'holding')
    ) {
      return;
    }
    const isIdleReady =
      !player.isMoving &&
      player.staggerTicks === 0 &&
      player.respawnTicks === 0 &&
      player.attackPhase === 'none' &&
      player.skillCastPhase === 'none' &&
      player.itemCastPhase === 'none' &&
      player.stepCancelPhase === 'none' &&
      player.stepCancelPostInvulnTicks === 0;
    const canQueueSecondAction =
      Boolean(this.gameConfig.items.catalog[slot.itemId]?.stepCancelable) &&
      !player.isMoving &&
      player.staggerTicks === 0 &&
      player.respawnTicks === 0 &&
      player.stepCancelPhase === 'none' &&
      !player.stepCancelReturnToOrigin &&
      player.queuedSecondAction === null &&
      ((player.skillCastPhase === 'startup' && player.skillCastId === 'steel') ||
        player.itemCastPhase === 'startup' ||
        player.attackPhase !== 'none' ||
        player.stepCancelPostInvulnTicks > 0);
    this.inputMapper.triggerItemSlot(slotIndex, isIdleReady || canQueueSecondAction);
  }

  private refillSandboxItems(): void {
    if (this.matchMode !== 'sandbox') return;
    this.world.refillFighterItems(this.localPlayerId);
    this.world.refillFighterItems(DUMMY_BLUE_ID);
    const player = this.world.getFighter(this.localPlayerId);
    if (player) {
      this.spawnFloatingBanner(
        player.x,
        player.y,
        '道具補滿！（丸5 / 飯4 / 水3 = 12顆·19點）',
        '#d1fae5',
        '#065f46f2',
        950,
      );
    }
  }

  private toggleLocalWeapon(): void {
    if (this.matchMode !== 'sandbox') return;
    const player = this.world.getFighter(this.localPlayerId);
    if (
      !player ||
      player.respawnTicks > 0 ||
      player.staggerTicks > 0 ||
      player.isMoving ||
      player.attackPhase !== 'none' ||
      player.skillCastPhase !== 'none' ||
      player.itemCastPhase !== 'none'
    ) {
      return;
    }
    const nextWeaponId: WeaponId = player.weaponId === 'kunai' ? 'katana' : 'kunai';
    const nextCfg = this.gameConfig.weapons[nextWeaponId];
    this.inputMapper.requestWeaponSwitch(nextWeaponId);
    const weaponBtn =
      typeof document !== 'undefined' ? document.getElementById('sandbox-btn-weapon') : null;
    if (weaponBtn) {
      weaponBtn.textContent = `[F2] 武器:${nextCfg.name}`;
      weaponBtn.classList.toggle('active', nextWeaponId === 'katana');
    }
    const cadenceTicks =
      nextCfg.startupTicks +
      nextCfg.activeTicks +
      nextCfg.recoveryTicks +
      nextCfg.cooldownTicks;
    this.spawnFloatingBanner(
      player.x,
      player.y,
      `切換武器：${nextCfg.name}（${nextCfg.hitCells.length} 格 / 硬直 ${nextCfg.recoveryTicks}T / 週期 ${cadenceTicks}T / ${nextCfg.spCost} SP）`,
      nextWeaponId === 'katana' ? '#ddd6fe' : '#bae6fd',
      nextWeaponId === 'katana' ? '#312e81f2' : '#0c4a6ef2',
      780,
    );
  }

  private planBlueDashTowardPlayer(
    dummy: FighterState,
    player: FighterState,
  ): ActiveBlueTelegraph | null {
    if (dummy.respawnTicks > 0 || dummy.staggerTicks > 0 || dummy.isMoving) return null;
    const budget = computeMoveSpBudget(
      dummy.sp,
      dummy.infiniteSpTicks,
      this.gameConfig.balance.fighter,
    );
    if (!budget.canMove) return null;

    const dTile: TileCoord = { x: Math.floor(dummy.x), y: Math.floor(dummy.y) };
    const pTile: TileCoord = { x: Math.floor(player.x), y: Math.floor(player.y) };
    const diffX = pTile.x - dTile.x;
    const diffY = pTile.y - dTile.y;
    if (diffX === 0 && diffY === 0) return null;

    const primaryDir: Direction4 =
      Math.abs(diffX) >= Math.abs(diffY)
        ? diffX > 0
          ? 'E'
          : 'W'
        : diffY > 0
          ? 'S'
          : 'N';
    const primaryDist =
      primaryDir === 'E' || primaryDir === 'W' ? Math.abs(diffX) : Math.abs(diffY);
    // Overshoot 1 tile past player when aligned so Blue dashes cleanly through player
    const desiredSteps = Math.min(
      Number.isFinite(budget.maxTiles) ? budget.maxTiles : primaryDist + 1,
      primaryDist + 1,
    );
    const ray = traceCardinalGridPath(this.gameConfig.map, dTile, primaryDir, desiredSteps);
    if (!ray.targetTile) return null;

    const nowTick = this.world.getTick();
    return {
      startTick: nowTick,
      fireTick: nowTick + BLUE_ATTACK_TELEGRAPH_TICKS,
      direction: primaryDir,
      target: ray.targetTile,
      pathTiles: ray.pathTiles,
    };
  }

  private computeMatchedCounterTarget(
    player: FighterState,
    playerMoveCmd: TileCoord,
    dummy: FighterState,
  ): TileCoord | null {
    const pTileX = Math.floor(player.x);
    const pTileY = Math.floor(player.y);
    const dTileX = Math.floor(dummy.x);
    const dTileY = Math.floor(dummy.y);
    const diffX = playerMoveCmd.x - pTileX;
    const diffY = playerMoveCmd.y - pTileY;
    if (diffX === 0 && diffY === 0) return null;

    const playerDir: Direction4 =
      Math.abs(diffX) >= Math.abs(diffY)
        ? diffX > 0
          ? 'E'
          : 'W'
        : diffY > 0
          ? 'S'
          : 'N';

    if ((playerDir === 'E' || playerDir === 'W') && pTileY !== dTileY) return null;
    if ((playerDir === 'N' || playerDir === 'S') && pTileX !== dTileX) return null;

    const distToDummy =
      playerDir === 'E'
        ? dTileX - pTileX
        : playerDir === 'W'
          ? pTileX - dTileX
          : playerDir === 'S'
            ? dTileY - pTileY
            : pTileY - dTileY;
    if (distToDummy <= 0) return null;

    // Verify clear cardinal corridor without cover blocking between them
    const corridorRay = traceCardinalGridPath(
      this.gameConfig.map,
      { x: pTileX, y: pTileY },
      playerDir,
      distToDummy,
    );
    if (corridorRay.blocked || corridorRay.pathTiles.length < distToDummy) return null;

    // Match player's actual dash step length so 0T head-on clashes happen symmetrically at the midpoint
    const playerBudget = computeMoveSpBudget(
      player.sp,
      player.infiniteSpTicks,
      this.gameConfig.balance.fighter,
    );
    const requestedSteps =
      playerDir === 'E' || playerDir === 'W' ? Math.abs(diffX) : Math.abs(diffY);
    const playerEffectiveSteps = Math.min(
      requestedSteps,
      Number.isFinite(playerBudget.maxTiles) ? playerBudget.maxTiles : requestedSteps,
    );
    const playerRay = traceCardinalGridPath(
      this.gameConfig.map,
      { x: pTileX, y: pTileY },
      playerDir,
      playerEffectiveSteps,
    );
    const matchedSteps = Math.max(distToDummy, playerRay.pathTiles.length);
    const counterDir = oppositeDirection(playerDir);
    const stepVec = directionToStep(counterDir);

    return {
      x: dTileX + stepVec.dx * matchedSteps,
      y: dTileY + stepVec.dy * matchedSteps,
    };
  }

  private computeDummyInput(
    player: FighterState,
    playerInput: FighterInput,
    dummy: FighterState | undefined,
  ): FighterInput {
    // Deterministic Utility FSM Bot AI mode: strictly observes public read-only world state
    // (never reads `playerInput`, never mutates world/coins directly) and outputs standard `FighterInput`.
    if (botDifficultyFromMode(this.sparringMode) !== null && this.botManager.hasBot(DUMMY_BLUE_ID)) {
      this.blueTelegraph = null;
      this.pendingCounterDash = null;
      const obs: BotWorldObservation = {
        tick: this.world.getTick(),
        coinCostEnabled: this.world.isCoinCostEnabled(),
        fighters: this.world.getFighters(),
        projectiles: this.world.getProjectiles(),
        coinPickups: this.world.getCoinPickups(),
      };
      return this.botManager.decideForFighter(DUMMY_BLUE_ID, obs);
    }

    if (!dummy || dummy.respawnTicks > 0 || dummy.staggerTicks > 0 || dummy.isMoving) {
      if (!dummy || dummy.respawnTicks > 0 || dummy.staggerTicks > 0) {
        this.blueTelegraph = null;
      }
      return IDLE_FIGHTER_INPUT;
    }

    const currentTick = this.world.getTick();

    // Active telegraphed Blue dash (triggered by [B] or blue_attack mode)
    if (this.blueTelegraph) {
      if (currentTick >= this.blueTelegraph.fireTick) {
        const target = this.blueTelegraph.target;
        this.blueTelegraph = null;
        this.nextBlueAutoAttackTick = currentTick + BLUE_ATTACK_INTERVAL_TICKS;
        return {
          moveCommand: target,
          holdInDeadzone: false,
          facingOverride: null,
        };
      }
      return {
        moveCommand: null,
        holdInDeadzone: false,
        facingOverride: this.blueTelegraph.direction,
      };
    }

    // Auto-start telegraphed Blue dash in 'blue_attack' mode when ready
    if (
      this.sparringMode === 'blue_attack' &&
      player.respawnTicks === 0 &&
      currentTick >= this.nextBlueAutoAttackTick &&
      dummy.sp >= 32
    ) {
      const planned = this.planBlueDashTowardPlayer(dummy, player);
      if (planned) {
        this.blueTelegraph = planned;
        return {
          moveCommand: null,
          holdInDeadzone: false,
          facingOverride: planned.direction,
        };
      }
    }

    // Execute scheduled 2-tick late counter-dash if due
    if (this.pendingCounterDash && currentTick >= this.pendingCounterDash.triggerTick) {
      const target = this.pendingCounterDash.target;
      this.pendingCounterDash = null;
      return {
        moveCommand: target,
        holdInDeadzone: false,
        facingOverride: null,
      };
    }

    // Check if player just launched a dash toward dummy on this tick (clash_0t / late_2t)
    if (
      (this.sparringMode === 'clash_0t' || this.sparringMode === 'late_2t') &&
      player.respawnTicks === 0 &&
      player.staggerTicks === 0 &&
      !player.isMoving &&
      playerInput.moveCommand !== null
    ) {
      const counterTarget = this.computeMatchedCounterTarget(
        player,
        playerInput.moveCommand,
        dummy,
      );
      if (counterTarget !== null) {
        if (this.sparringMode === 'clash_0t') {
          return {
            moveCommand: counterTarget,
            holdInDeadzone: false,
            facingOverride: null,
          };
        }
        if (this.sparringMode === 'late_2t') {
          this.pendingCounterDash = {
            triggerTick: currentTick + this.gameConfig.balance.dashCollision.clashWindowTicks + 1,
            target: counterTarget,
          };
        }
      }
    }

    // Face toward player when stationary (or hold locked facing for sandbox backstab testing); recharge SP if low
    const dx = player.x - dummy.x;
    const dy = player.y - dummy.y;
    const autoFaceDir: Direction4 =
      Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'E' : 'W') : dy >= 0 ? 'S' : 'N';
    const faceDir: Direction4 = this.dummyFacingLock ?? autoFaceDir;

    // Continuous weapon slash modes for testing player getting head-on intercepted (6T) / flank-grazed
    if (
      this.sparringMode === 'blue_slash_kunai' ||
      this.sparringMode === 'blue_slash_katana'
    ) {
      const desiredWeapon: WeaponId =
        this.sparringMode === 'blue_slash_katana' ? 'katana' : 'kunai';
      const weaponCfg = this.gameConfig.weapons[desiredWeapon];
      const needCharge = dummy.sp < weaponCfg.spCost && dummy.infiniteSpTicks === 0;
      return {
        moveCommand: null,
        holdInDeadzone: needCharge,
        facingOverride: faceDir,
        attackCommand:
          !needCharge && dummy.attackPhase === 'none' && dummy.attackCooldownTicks === 0,
        weaponSwitch:
          dummy.attackPhase === 'none' && dummy.weaponId !== desiredWeapon
            ? desiredWeapon
            : null,
      };
    }

    // Periodic Coin Shuriken sparring mode with varied hold-time mixups (0T / 10T / 20T)
    if (this.sparringMode === 'blue_shuriken') {
      const shurikenSlot = dummy.skillSlots.find((s) => s.skillId === 'coinShuriken');
      if (
        shurikenSlot &&
        this.world.isCoinCostEnabled() &&
        dummy.coins < this.gameConfig.skills.coinShuriken.coinCost
      ) {
        this.world.addFighterCoins(DUMMY_BLUE_ID, 60);
      }
      if (dummy.skillCastId === 'coinShuriken' && dummy.skillCastPhase === 'holding') {
        const shouldThrowNow = currentTick >= this.blueShurikenReleaseAfterTick;
        if (shouldThrowNow) {
          this.nextBlueAutoAttackTick = currentTick + BLUE_SHURIKEN_INTERVAL_TICKS;
          return {
            moveCommand: null,
            holdInDeadzone: false,
            facingOverride: faceDir,
            shurikenThrowDir: faceDir,
          };
        }
        return {
          moveCommand: null,
          holdInDeadzone: false,
          facingOverride: faceDir,
        };
      }
      const canDrawNow =
        player.respawnTicks === 0 &&
        shurikenSlot !== undefined &&
        dummy.skillCastPhase === 'none' &&
        shurikenSlot.cooldownTicks === 0 &&
        currentTick >= this.nextBlueAutoAttackTick;
      if (canDrawNow && shurikenSlot) {
        const mixupHolds = [0, 10, 20];
        const holdTicks = mixupHolds[this.blueShurikenMixupIdx % mixupHolds.length] ?? 0;
        this.blueShurikenMixupIdx += 1;
        this.blueShurikenReleaseAfterTick =
          currentTick + this.gameConfig.skills.coinShuriken.startupTicks + holdTicks;
        return {
          moveCommand: null,
          holdInDeadzone: false,
          facingOverride: faceDir,
          skillSlotCommand: shurikenSlot.slotIndex,
        };
      }
      return {
        moveCommand: null,
        holdInDeadzone: false,
        facingOverride: faceDir,
      };
    }

    const shouldCharge = dummy.sp < 48;

    return {
      moveCommand: null,
      holdInDeadzone: shouldCharge,
      facingOverride: faceDir,
    };
  }

  private fighterSideLabel(fighterId: string): string {
    const meta = this.rosterMeta[fighterId];
    if (meta) return meta.shortTag;
    if (fighterId === this.localPlayerId) return '你';
    const f = this.world?.getFighter(fighterId);
    return f?.team === 'red' ? '紅忍' : '藍忍';
  }

  private resolveKillMethodLabel(
    victimId: string,
    killerId: string | null,
    events: readonly WorldEvent[],
  ): string {
    for (const ev of events) {
      if (ev.type === 'weapon_hit' && ev.targetId === victimId && ev.killed) {
        const wName = this.gameConfig.weapons[ev.weaponId].name;
        return ev.isBackstab ? `${wName}·背刺` : wName;
      }
      if (ev.type === 'projectile_hit' && ev.targetId === victimId && ev.killed) {
        return '錢鏢';
      }
      if (ev.type === 'dash_hit' && ev.targetId === victimId && ev.killed) {
        return '衝撞';
      }
      if (ev.type === 'shuriken_misfire' && ev.fighterId === victimId && ev.killed) {
        return '錢鏢自爆';
      }
    }
    return killerId === null ? '失手自爆' : '擊殺';
  }

  private spawnFloatingBanner(
    worldX: number,
    worldY: number,
    label: string,
    color: string,
    bgColor: string,
    durationMs = 850,
  ): void {
    const tile = this.gameConfig.map.tileSizePx;
    const originX = worldX * tile;
    const originY = worldY * tile - 22;

    // Deduplicate identical banner text emitted within 260ms near the same spot,
    // and nudge distinct overlapping banners upward so rapid events stay crisp.
    for (let i = this.floatingBanners.length - 1; i >= 0; i -= 1) {
      const existing = this.floatingBanners[i]!;
      const nearSameSpot =
        Math.abs(existing.originX - originX) < 140 && Math.abs(existing.originY - originY) < 42;
      if (
        existing.textObj.text === label &&
        this.lastTimeMs - existing.startMs < 260 &&
        nearSameSpot
      ) {
        existing.textObj.destroy();
        this.floatingBanners.splice(i, 1);
      } else if (nearSameSpot && Math.abs(existing.originY - originY) < 30) {
        existing.originY -= 26;
      }
    }

    const textObj = this.add
      .text(originX, originY, label, {
        fontSize: '13px',
        fontStyle: 'bold',
        color,
        backgroundColor: bgColor,
        padding: { x: 7, y: 3 },
      })
      .setOrigin(0.5, 1)
      .setDepth(31);

    this.floatingBanners.push({
      textObj,
      originX,
      originY,
      startMs: this.lastTimeMs,
      durationMs,
    });
  }

  private spawnImpactMark(
    worldX: number,
    worldY: number,
    symbol: string,
    color: string,
    strokeColor = '#020617',
    durationMs = 340,
  ): void {
    const tile = this.gameConfig.map.tileSizePx;
    const originX = worldX * tile;
    const originY = worldY * tile - 14;
    const textObj = this.add
      .text(originX, originY, symbol, {
        fontFamily: 'Impact, "Arial Black", sans-serif',
        fontSize: symbol.length > 1 ? '26px' : '28px',
        fontStyle: 'bold',
        color,
        stroke: strokeColor,
        strokeThickness: 5,
      })
      .setOrigin(0.5, 0.5)
      .setDepth(33);

    this.impactMarks.push({
      textObj,
      originX,
      originY,
      startMs: this.lastTimeMs,
      durationMs,
    });
  }

  private triggerHitShake(
    fighterId: string,
    dir: Direction4,
    amplitudePx: number,
    durationMs: number,
  ): void {
    const vec = directionToUnitVector(dir);
    this.hitShakeById.set(fighterId, {
      startMs: this.lastTimeMs,
      durationMs,
      amplitudePx,
      dirX: vec.x,
      dirY: vec.y,
    });
  }

  private getHitShakeOffset(fighterId: string): { dx: number; dy: number } {
    const shake = this.hitShakeById.get(fighterId);
    if (!shake) return { dx: 0, dy: 0 };
    const elapsed = this.lastTimeMs - shake.startMs;
    if (elapsed < 0 || elapsed >= shake.durationMs) {
      this.hitShakeById.delete(fighterId);
      return { dx: 0, dy: 0 };
    }
    const t = elapsed / shake.durationMs;
    const damp = (1 - t) * (1 - t);
    const wave = Math.sin(t * Math.PI * 6);
    const primary = wave * damp * shake.amplitudePx;
    const perp = Math.cos(t * Math.PI * 5) * damp * (shake.amplitudePx * 0.35);
    return {
      dx: shake.dirX * primary - shake.dirY * perp,
      dy: shake.dirY * primary + shake.dirX * perp,
    };
  }

  private spawnWallSparks(dir: Direction4, blockedTiles: readonly TileCoord[]): void {
    const tile = this.gameConfig.map.tileSizePx;
    const vec = directionToUnitVector(dir);
    const normalX = -vec.x;
    const normalY = -vec.y;
    const baseAngle = Math.atan2(normalY, normalX);
    const offsets = [-1.05, -0.72, -0.38, 0, 0.38, 0.72, 1.05];
    const lengths = [12, 17, 14, 20, 15, 18, 12];

    for (const cell of blockedTiles) {
      const edgeX = (cell.x + 0.5 + normalX * 0.48) * tile;
      const edgeY = (cell.y + 0.5 + normalY * 0.48) * tile;
      this.wallSparks.push({
        xPx: edgeX,
        yPx: edgeY,
        normalX,
        normalY,
        startMs: this.lastTimeMs,
        durationMs: 220,
        angles: offsets.map((o) => baseAngle + o),
        lengths,
      });
    }
  }

  private handleWorldEvents(snapshot: WorldSnapshot): void {
    const events = snapshot.events;
    const tile = this.gameConfig.map.tileSizePx;
    const now = this.lastTimeMs;

    for (const ev of events) {
      if (ev.type === 'weapon_hit') {
        const isHeavy = ev.isBackstab || ev.interceptedDash || ev.killed || ev.chargeBroken;
        const hitStopMs = isHeavy ? HIT_STOP_HEAVY_MS : HIT_STOP_NORMAL_MS;
        this.hitStopUntilMs = Math.max(this.hitStopUntilMs, now + hitStopMs);
        this.hitStopFrozenAlpha = this.lastAlpha;

        const attacker = this.world.getFighter(ev.attackerId);
        if (attacker) {
          this.hitStopSlashGhost = {
            xPx: attacker.x * tile,
            yPx: attacker.y * tile,
            weaponId: ev.weaponId,
            dir: ev.dir,
            untilMs: now + hitStopMs + 45,
          };
        }

        this.hitFlashUntilById.set(ev.targetId, now + (isHeavy ? 230 : 160));
        this.triggerHitShake(ev.targetId, ev.dir, isHeavy ? 6.5 : 4.5, isHeavy ? 210 : 150);

        const ringKind = ev.interceptedDash
          ? 'intercept'
          : ev.isBackstab
            ? 'backstab'
            : 'weapon_hit';
        const ringColor = ev.killed
          ? 0xef4444
          : ev.interceptedDash
            ? 0x22d3ee
            : ev.isBackstab
              ? 0xf97316
              : 0xfef08a;
        this.ringEffects.push({
          xPx: ev.x * tile,
          yPx: ev.y * tile,
          startMs: now,
          durationMs: isHeavy ? 380 : 280,
          color: ringColor,
          startRadiusPx: 8,
          endRadiusPx: isHeavy ? 46 : 34,
          lineWidth: isHeavy ? 3.5 : 2.5,
          kind: ringKind,
        });

        // Classic Shinobi Clash '!' / '!!' impact mark (or blue '防' when Steel halves damage)
        if (ev.steelMitigated) {
          this.spawnImpactMark(ev.x, ev.y, '防', '#38bdf8', '#082f49', 460);
          this.ringEffects.push({
            xPx: ev.x * tile,
            yPx: ev.y * tile,
            startMs: now,
            durationMs: 340,
            color: 0x22d3ee,
            startRadiusPx: 12,
            endRadiusPx: 38,
            lineWidth: 3,
            kind: 'steel_block',
          });
        } else {
          const markSymbol = ev.isBackstab ? '!!' : '!';
          const markColor = ev.interceptedDash
            ? '#67e8f9'
            : ev.isBackstab
              ? '#fb923c'
              : '#fef08a';
          this.spawnImpactMark(ev.x, ev.y, markSymbol, markColor, '#020617', isHeavy ? 400 : 310);
        }

        const attackerLabel = this.fighterSideLabel(ev.attackerId);
        const refundTag = ev.spRefunded > 0 ? ` +${Math.round(ev.spRefunded)}技` : '';
        const soulTag = ev.soulGained > 0 ? ` +${Math.round(ev.soulGained)}魂` : '';
        const steelTag = ev.steelMitigated ? ' 【鋼鐵防 -50%】' : '';
        const dmg = Math.round(ev.damageDealt);

        let label: string;
        let textColor = '#fef9c3';
        let bgColor = '#1e293bf2';

        if (ev.killed) {
          label = `${attackerLabel}${ev.isBackstab ? '背刺斬殺！' : '斬殺！'}-${dmg} HP${steelTag}${refundTag}${soulTag}`;
          textColor = '#fef08a';
          bgColor = '#991b1bf5';
        } else if (ev.interceptedDash) {
          const dmgText = dmg > 0 ? ` -${dmg} HP` : ' 彈退阻斷';
          label = `${attackerLabel}正面攔截！彈退截停 ${ev.interceptStaggerTicks}T${dmgText}${steelTag}${refundTag}`;
          textColor = '#cffafe';
          bgColor = '#155e75f5';
        } else if (ev.chargeBroken) {
          label = `${attackerLabel}破氣斬！-${dmg} HP / -${Math.round(ev.extraSpPenalty)} SP${steelTag}${refundTag}`;
          textColor = '#fef08a';
          bgColor = '#9a3412f5';
        } else if (ev.chargeInterrupted) {
          label = `${attackerLabel}打斷集氣！-${dmg} HP${steelTag}${refundTag}${soulTag}`;
          textColor = '#fef3c7';
          bgColor = '#78350ff2';
        } else if (ev.isBackstab) {
          label = `${attackerLabel}背刺 1.25x！-${dmg} HP${steelTag}${refundTag}${soulTag}`;
          textColor = '#ffedd5';
          bgColor = '#c2410cf5';
        } else if (ev.flankGraze) {
          label = `${attackerLabel}側翼擦過！-${dmg} HP（未中斷衝刺）${steelTag}${refundTag}`;
          textColor = '#e0f2fe';
          bgColor = '#075985f2';
        } else {
          label = `${attackerLabel}命中！-${dmg} HP${steelTag}${refundTag}${soulTag}`;
          textColor = ev.steelMitigated ? '#cffafe' : '#fef9c3';
          bgColor = ev.steelMitigated ? '#155e75f0' : '#3f3f46f0';
        }

        this.spawnFloatingBanner(ev.x, ev.y, label, textColor, bgColor, isHeavy ? 960 : 780);
      } else if (ev.type === 'weapon_wall_hit') {
        this.spawnWallSparks(ev.dir, ev.blockedTiles);
        if (ev.fighterId === this.localPlayerId) {
          const firstBlocked = ev.blockedTiles[0];
          if (firstBlocked) {
            this.spawnFloatingBanner(
              firstBlocked.x + 0.5,
              firstBlocked.y + 0.35,
              '鏘！掩體遮蔽',
              '#fde68a',
              '#451a03eb',
              520,
            );
          }
        }
      } else if (ev.type === 'dash_hit') {
        this.hitFlashUntilById.set(ev.targetId, now + 220);
        const isCounterBreak =
          ev.interruptedAttackPhase === 'startup' || ev.interruptedAttackPhase === 'recovery';
        if (isCounterBreak) {
          this.hitStopUntilMs = Math.max(this.hitStopUntilMs, now + HIT_STOP_HEAVY_MS);
          this.hitStopFrozenAlpha = this.lastAlpha;
          this.spawnImpactMark(ev.x, ev.y, '!', '#f87171', '#020617', 420);
        }
        if (ev.steelMitigated) {
          this.spawnImpactMark(ev.x, ev.y, '防', '#38bdf8', '#082f49', 480);
          this.ringEffects.push({
            xPx: ev.x * tile,
            yPx: ev.y * tile,
            startMs: now,
            durationMs: 380,
            color: 0x22d3ee,
            startRadiusPx: 14,
            endRadiusPx: 44,
            lineWidth: 3.5,
            kind: 'steel_block',
          });
        }
        this.ringEffects.push({
          xPx: ev.x * tile,
          yPx: ev.y * tile,
          startMs: now,
          durationMs: 480,
          color: ev.killed ? 0xef4444 : isCounterBreak ? 0xf97316 : 0xc084fc,
          startRadiusPx: 10,
          endRadiusPx: ev.killed ? 56 : isCounterBreak ? 52 : 44,
          lineWidth: ev.killed || isCounterBreak ? 4 : 3,
          kind: 'scatter',
        });

        const targetLabel = this.fighterSideLabel(ev.targetId);
        const soulTag = ev.soulGained > 0 ? ` +${Math.round(ev.soulGained)}魂` : '';
        const steelTag = ev.steelMitigated ? ' 【鋼鐵防 -50%】' : '';
        const label = ev.killed
          ? `擊殺！-${Math.round(ev.damageDealt)} HP${steelTag}${soulTag}`
          : ev.interruptedAttackPhase === 'startup'
            ? `${targetLabel}出手太慢！揮刀阻擋失敗 -${Math.round(ev.damageDealt)} HP${steelTag}`
            : ev.interruptedAttackPhase === 'recovery'
              ? `${targetLabel}收刀破綻！揮刀遭破招 -${Math.round(ev.damageDealt)} HP${steelTag}`
              : ev.chargeBroken
                ? `${targetLabel}破氣衝撞！-${Math.round(ev.damageDealt)} HP / -${Math.round(ev.extraSpPenalty)} SP${steelTag}`
                : `${targetLabel}魂飛魄散！-${Math.round(ev.damageDealt)} HP${steelTag}${soulTag}`;
        this.spawnFloatingBanner(
          ev.x,
          ev.y,
          label,
          ev.killed || isCounterBreak ? '#fef08a' : ev.steelMitigated ? '#cffafe' : '#f5d0fe',
          ev.killed ? '#991b1bf2' : isCounterBreak ? '#9a3412f5' : ev.steelMitigated ? '#155e75f2' : '#581c87ee',
          ev.killed || isCounterBreak ? 1100 : 880,
        );
      } else if (ev.type === 'dash_clash') {
        this.hitFlashUntilById.set(ev.fighterAId, now + 180);
        this.hitFlashUntilById.set(ev.fighterBId, now + 180);
        this.ringEffects.push({
          xPx: ev.contactX * tile,
          yPx: ev.contactY * tile,
          startMs: now,
          durationMs: 420,
          color: 0xfacc15,
          startRadiusPx: 6,
          endRadiusPx: 50,
          lineWidth: 3.5,
          kind: 'clash',
        });
        this.spawnFloatingBanner(
          ev.contactX,
          ev.contactY,
          '正面互撞！雙方彈回 1 格',
          '#fef9c3',
          '#854d0ef2',
          950,
        );
      } else if (ev.type === 'fighter_respawn') {
        const rx = ev.tile.x + 0.5;
        const ry = ev.tile.y + 0.5;
        this.ringEffects.push({
          xPx: rx * tile,
          yPx: ry * tile,
          startMs: now,
          durationMs: 460,
          color: ev.reason === 'kill' ? 0x34d399 : 0x38bdf8,
          startRadiusPx: 42,
          endRadiusPx: 14,
          lineWidth: 3,
          kind: 'respawn',
        });
        const label =
          ev.reason === 'kill'
            ? ev.minCoinsApplied
              ? `復活重生！保底補給至 ${ev.coinsAfterRespawn} 幣`
              : '復活重生！'
            : '隨機重生！';
        this.spawnFloatingBanner(
          rx,
          ry,
          label,
          ev.minCoinsApplied ? '#fef08a' : '#e0f2fe',
          ev.minCoinsApplied ? '#713f12ee' : '#0369a1e8',
          ev.minCoinsApplied ? 920 : 720,
        );
      } else if (ev.type === 'weapon_attack_denied') {
        const fighter = this.world.getFighter(ev.fighterId);
        if (fighter) {
          const weaponName = this.gameConfig.weapons[ev.weaponId].name;
          this.spawnFloatingBanner(
            fighter.x,
            fighter.y,
            `技不足！${weaponName}需 ${ev.requiredSp} SP`,
            '#fecaca',
            '#7f1d1df2',
            700,
          );
        }
      } else if (ev.type === 'skill_cast_start') {
        const fighter = this.world.getFighter(ev.fighterId);
        if (fighter) {
          this.ringEffects.push({
            xPx: fighter.x * tile,
            yPx: fighter.y * tile,
            startMs: now,
            durationMs: ev.skillId === 'coinShuriken' ? 200 : 280,
            color: ev.skillId === 'coinShuriken' ? 0xfacc15 : 0xe0f2fe,
            startRadiusPx: 6,
            endRadiusPx: ev.skillId === 'coinShuriken' ? 26 : 32,
            lineWidth: 3,
            kind: 'steel_activate',
          });
        }
      } else if (ev.type === 'skill_cast_complete') {
        const fighter = this.world.getFighter(ev.fighterId);
        if (fighter && ev.skillId === 'steel') {
          this.ringEffects.push({
            xPx: fighter.x * tile,
            yPx: fighter.y * tile,
            startMs: now,
            durationMs: 400,
            color: 0x22d3ee,
            startRadiusPx: 42,
            endRadiusPx: 14,
            lineWidth: 3.5,
            kind: 'steel_activate',
          });
          const durSec = (ev.durationTicks / this.gameConfig.balance.tickRate).toFixed(1);
          this.spawnFloatingBanner(
            fighter.x,
            fighter.y,
            `鋼鐵啟動！減傷 50% (${durSec}s)`,
            '#cffafe',
            '#0e7490f2',
            820,
          );
        }
      } else if (ev.type === 'item_use_start') {
        const fighter = this.world.getFighter(ev.fighterId);
        if (fighter) {
          const isWater = ev.itemId === 'sacredWater';
          this.ringEffects.push({
            xPx: fighter.x * tile,
            yPx: fighter.y * tile,
            startMs: now,
            durationMs: 240,
            color: isWater ? 0x38bdf8 : 0x34d399,
            startRadiusPx: 6,
            endRadiusPx: 30,
            lineWidth: 3,
            kind: 'steel_activate',
          });
        }
      } else if (ev.type === 'item_use_complete') {
        const fighter = this.world.getFighter(ev.fighterId);
        if (fighter) {
          const itemCfg = this.gameConfig.items.catalog[ev.itemId];
          const isWater = ev.itemId === 'sacredWater';
          this.ringEffects.push({
            xPx: fighter.x * tile,
            yPx: fighter.y * tile,
            startMs: now,
            durationMs: 360,
            color: isWater ? 0x22d3ee : 0x10b981,
            startRadiusPx: 36,
            endRadiusPx: 14,
            lineWidth: 3,
            kind: 'steel_activate',
          });
          const label = isWater
            ? `神水啟動！移動免費 ${(ev.infiniteSpTicksGranted / this.gameConfig.balance.tickRate).toFixed(1)}s`
            : ev.hpHealed > 0
              ? `${itemCfg.name} +${Math.round(ev.hpHealed)} HP`
              : `${itemCfg.name}（滿血）`;
          this.spawnFloatingBanner(
            fighter.x,
            fighter.y,
            label,
            isWater ? '#cffafe' : '#d1fae5',
            isWater ? '#0e7490f2' : '#065f46f2',
            780,
          );
        }
      } else if (ev.type === 'item_use_denied') {
        const fighter = this.world.getFighter(ev.fighterId);
        if (fighter && ev.fighterId === this.localPlayerId) {
          const itemName = ev.itemId ? this.gameConfig.items.catalog[ev.itemId].name : '道具';
          const text =
            ev.reason === 'out_of_stock'
              ? `${itemName}已用完！`
              : ev.reason === 'on_cooldown'
                ? `道具共用冷卻中 (${ev.remainingCooldownTicks}T)`
                : ev.reason === 'item_relay_blocked'
                  ? '道具第5段禁止再接力道具！'
                  : '無裝備道具';
          this.spawnFloatingBanner(fighter.x, fighter.y, text, '#fde68a', '#78350ff0', 640);
        }
      } else if (ev.type === 'projectile_spawn') {
        const vec = directionToUnitVector(ev.dir);
        this.shurikenBursts.push({
          xPx: (ev.x + vec.x * 0.42) * tile,
          yPx: (ev.y + vec.y * 0.42) * tile,
          startMs: now,
          durationMs: 110,
          kind: 'launch',
          dirX: vec.x,
          dirY: vec.y,
        });
      } else if (ev.type === 'projectile_hit') {
        const isHeavy = ev.killed || ev.chargeBroken;
        const vec = directionToUnitVector(ev.dir);
        this.shurikenBursts.push({
          xPx: ev.x * tile,
          yPx: ev.y * tile,
          startMs: now,
          durationMs: 240,
          kind: 'hit',
          dirX: vec.x,
          dirY: vec.y,
        });
        this.hitStopUntilMs = Math.max(
          this.hitStopUntilMs,
          now + (isHeavy ? HIT_STOP_HEAVY_MS : HIT_STOP_NORMAL_MS),
        );
        this.hitStopFrozenAlpha = this.lastAlpha;
        this.hitFlashUntilById.set(ev.targetId, now + (isHeavy ? 220 : 150));
        this.triggerHitShake(ev.targetId, ev.dir, isHeavy ? 6.5 : 4.5, isHeavy ? 210 : 150);

        this.ringEffects.push({
          xPx: ev.x * tile,
          yPx: ev.y * tile,
          startMs: now,
          durationMs: isHeavy ? 380 : 280,
          color: ev.killed ? 0xef4444 : 0xfacc15,
          startRadiusPx: 6,
          endRadiusPx: isHeavy ? 46 : 36,
          lineWidth: isHeavy ? 3.5 : 2.8,
          kind: 'shuriken_hit',
        });

        if (ev.steelMitigated) {
          this.spawnImpactMark(ev.x, ev.y, '防', '#38bdf8', '#082f49', 440);
          this.ringEffects.push({
            xPx: ev.x * tile,
            yPx: ev.y * tile,
            startMs: now,
            durationMs: 320,
            color: 0x22d3ee,
            startRadiusPx: 12,
            endRadiusPx: 36,
            lineWidth: 3,
            kind: 'steel_block',
          });
        } else {
          this.spawnImpactMark(ev.x, ev.y, '!', '#fde047', '#020617', isHeavy ? 380 : 300);
        }

        const ownerLabel = this.fighterSideLabel(ev.ownerId);
        const dmg = Math.round(ev.damageDealt);
        const soulTag = ev.soulGained > 0 ? ` +${Math.round(ev.soulGained)}魂` : '';
        const steelTag = ev.steelMitigated ? ' 【鋼鐵防 -50%】' : '';
        const label = ev.killed
          ? `${ownerLabel}錢鏢擊殺！-${dmg} HP${steelTag}${soulTag}`
          : ev.chargeBroken
            ? `${ownerLabel}錢鏢破氣！-${dmg} HP / -${Math.round(ev.extraSpPenalty)} SP${steelTag}`
            : `${ownerLabel}錢鏢命中！-${dmg} HP${steelTag}${soulTag}`;
        this.spawnFloatingBanner(
          ev.x,
          ev.y,
          label,
          ev.killed || ev.chargeBroken ? '#fef08a' : ev.steelMitigated ? '#cffafe' : '#fef3c7',
          ev.killed ? '#991b1bf5' : ev.chargeBroken ? '#9a3412f5' : ev.steelMitigated ? '#155e75f2' : '#713f12f2',
          isHeavy ? 960 : 760,
        );
      } else if (ev.type === 'projectile_destroy') {
        if (ev.reason === 'blocked_invuln') {
          this.shurikenBursts.push({
            xPx: ev.x * tile,
            yPx: ev.y * tile,
            startMs: now,
            durationMs: 260,
            kind: 'blocked_invuln',
            dirX: 0,
            dirY: -1,
          });
          this.ringEffects.push({
            xPx: ev.x * tile,
            yPx: ev.y * tile,
            startMs: now,
            durationMs: 320,
            color: 0xfef08a,
            startRadiusPx: 8,
            endRadiusPx: 42,
            lineWidth: 3.5,
            kind: 'steel_block',
          });
          this.spawnImpactMark(ev.x, ev.y, '擋!', '#fef08a', '#0c4a6e', 420);
          const blockerLabel = ev.blockedById ? this.fighterSideLabel(ev.blockedById) : '';
          this.spawnFloatingBanner(
            ev.x,
            ev.y,
            `${blockerLabel}無敵擋下！來鏢銷毀`,
            '#fef9c3',
            '#0e7490f2',
            740,
          );
        } else if (ev.reason === 'wall' && ev.hitTile !== null) {
          const hitDir: Direction4 =
            ev.hitTile.x > Math.floor(ev.x)
              ? 'E'
              : ev.hitTile.x < Math.floor(ev.x)
                ? 'W'
                : ev.hitTile.y > Math.floor(ev.y)
                  ? 'S'
                  : 'N';
          const vec = directionToUnitVector(hitDir);
          const baseAngle = Math.atan2(-vec.y, -vec.x);
          const offsets = [-1.0, -0.55, 0, 0.55, 1.0];
          this.shurikenBursts.push({
            xPx: ev.x * tile,
            yPx: ev.y * tile,
            startMs: now,
            durationMs: 220,
            kind: 'wall',
            dirX: -vec.x,
            dirY: -vec.y,
          });
          this.wallSparks.push({
            xPx: ev.x * tile,
            yPx: ev.y * tile,
            normalX: -vec.x,
            normalY: -vec.y,
            startMs: now,
            durationMs: 220,
            angles: offsets.map((o) => baseAngle + o),
            lengths: [12, 16, 20, 16, 12],
          });
        }
      } else if (ev.type === 'projectile_deflect') {
        const vec = directionToUnitVector(ev.newDir);
        this.hitStopUntilMs = Math.max(this.hitStopUntilMs, now + HIT_STOP_HEAVY_MS);
        this.hitStopFrozenAlpha = this.lastAlpha;
        const deflector = this.world.getFighter(ev.newOwnerId);
        if (deflector) {
          this.hitStopSlashGhost = {
            xPx: deflector.x * tile,
            yPx: deflector.y * tile,
            weaponId: ev.weaponId,
            dir: ev.newDir,
            untilMs: now + HIT_STOP_HEAVY_MS + 45,
          };
        }
        this.shurikenBursts.push({
          xPx: ev.x * tile,
          yPx: ev.y * tile,
          startMs: now,
          durationMs: 280,
          kind: 'deflect',
          dirX: vec.x,
          dirY: vec.y,
        });
        this.ringEffects.push({
          xPx: ev.x * tile,
          yPx: ev.y * tile,
          startMs: now,
          durationMs: 380,
          color: 0x22d3ee,
          startRadiusPx: 8,
          endRadiusPx: 48,
          lineWidth: 3.5,
          kind: 'intercept',
        });
        this.spawnImpactMark(
          ev.x,
          ev.y,
          ev.deflectedCount > 1 ? `彈×${ev.deflectedCount}` : '彈反!',
          '#67e8f9',
          '#082f49',
          440,
        );
        const deflectorLabel = this.fighterSideLabel(ev.newOwnerId);
        const weaponName = this.gameConfig.weapons[ev.weaponId].name;
        const refundTag = ev.spRefunded > 0 ? ` +${Math.round(ev.spRefunded)}技` : '';
        const chainTag = ev.deflectedCount > 1 ? ` (×${ev.deflectedCount} 連彈)` : '';
        this.spawnFloatingBanner(
          ev.x,
          ev.y,
          `${deflectorLabel}${weaponName}彈反！反擊 ${directionArrowSymbol(ev.newDir)}${chainTag}${refundTag}`,
          '#cffafe',
          '#0e7490f5',
          920,
        );
      } else if (ev.type === 'shuriken_jam') {
        const fighter = this.world.getFighter(ev.fighterId);
        if (fighter) {
          if (ev.penaltyTicks > 0) {
            this.hitFlashUntilById.set(ev.fighterId, now + 140);
            this.triggerHitShake(ev.fighterId, fighter.facing, 3.5, 130);
          }
          this.ringEffects.push({
            xPx: fighter.x * tile,
            yPx: fighter.y * tile,
            startMs: now,
            durationMs: 220,
            color: 0xf97316,
            startRadiusPx: 10,
            endRadiusPx: 28,
            lineWidth: 2.5,
            kind: 'shuriken_jam',
          });
          const label =
            ev.penaltyTicks > 0
              ? `卡拍！+${Math.round((ev.penaltyTicks / this.gameConfig.balance.tickRate) * 1000)}ms（搶按 ${ev.strikeCount}/${ev.maxStrikes}）`
              : `搶按警示 (${ev.strikeCount}/${ev.maxStrikes}) · 第${ev.maxStrikes}次自爆`;
          this.spawnFloatingBanner(
            fighter.x,
            fighter.y,
            label,
            '#ffedd5',
            '#9a3412f0',
            560,
          );
        }
      } else if (ev.type === 'shuriken_misfire') {
        this.hitFlashUntilById.set(ev.fighterId, now + 280);
        this.triggerHitShake(ev.fighterId, 'N', 7.5, 260);
        this.ringEffects.push({
          xPx: ev.x * tile,
          yPx: ev.y * tile,
          startMs: now,
          durationMs: 440,
          color: 0xef4444,
          startRadiusPx: 8,
          endRadiusPx: 54,
          lineWidth: 4,
          kind: 'shuriken_misfire',
        });
        this.ringEffects.push({
          xPx: ev.x * tile,
          yPx: ev.y * tile,
          startMs: now,
          durationMs: 320,
          color: 0xf97316,
          startRadiusPx: 6,
          endRadiusPx: 38,
          lineWidth: 3,
          kind: 'shuriken_misfire',
        });
        this.spawnImpactMark(ev.x, ev.y, '爆!', '#fb923c', '#450a0a', 480);
        const steelTag = ev.steelMitigated ? ' 【鋼鐵防 -50%】' : '';
        const label = ev.killed
          ? `失手自爆陣亡！-${Math.round(ev.selfDamageDealt)} HP${steelTag}`
          : `失手自爆！-${Math.round(ev.selfDamageDealt)} HP（硬直 ${ev.staggerTicks}T）${steelTag}`;
        this.spawnFloatingBanner(ev.x, ev.y, label, '#fef08a', '#991b1bf5', 1050);
      } else if (ev.type === 'step_cancel_queued') {
        const fighter = this.world.getFighter(ev.fighterId);
        if (fighter && ev.fighterId === this.localPlayerId) {
          const actLabel = formatQueuedActionLabel(
            ev.action,
            this.gameConfig.skills,
            this.gameConfig.weapons,
            fighter.weaponId,
          );
          const prepaidNote =
            ev.action.kind === 'skill' && ev.action.skillId === 'coinShuriken'
              ? ev.action.coinPaid > 0
                ? `已扣 ${ev.action.coinPaid} 幣`
                : '免費預約'
              : '已扣技';
          this.ringEffects.push({
            xPx: fighter.x * tile,
            yPx: fighter.y * tile,
            startMs: now,
            durationMs: 260,
            color: 0xc084fc,
            startRadiusPx: 10,
            endRadiusPx: 30,
            lineWidth: 2.5,
            kind: 'step_cancel',
          });
          this.spawnFloatingBanner(
            fighter.x,
            fighter.y,
            `預約第2動：${actLabel}（${prepaidNote} · 空檔內拖曳忍走）`,
            '#f3e8ff',
            '#3b0764f0',
            760,
          );
        }
      } else if (ev.type === 'step_cancel_start') {
        const fighter = this.world.getFighter(ev.fighterId);
        if (fighter) {
          const comboLabel =
            formatStepCancelComboLabel(ev.comboKind, fighter.stepCancelReturnToOrigin) || '忍走';
          this.ringEffects.push({
            xPx: fighter.x * tile,
            yPx: fighter.y * tile,
            startMs: now,
            durationMs: 320,
            color: 0x818cf8,
            startRadiusPx: 10,
            endRadiusPx: 38,
            lineWidth: 3,
            kind: 'step_cancel',
          });
          this.spawnFloatingBanner(
            fighter.x,
            fighter.y,
            `忍走・${comboLabel}！`,
            '#e0e7ff',
            '#312e81f2',
            640,
          );
        }
      } else if (ev.type === 'step_cancel_snapback') {
        const fx = ev.fromTile.x + 0.5;
        const fy = ev.fromTile.y + 0.5;
        this.ringEffects.push({
          xPx: fx * tile,
          yPx: fy * tile,
          startMs: now,
          durationMs: 360,
          color: 0xfacc15,
          startRadiusPx: 10,
          endRadiusPx: 42,
          lineWidth: 3,
          kind: 'step_cancel',
        });
        const label = '錢鏢忍走・100% 彈回原地！';
        this.spawnFloatingBanner(fx, fy, label, '#fef9c3', '#581c87f2', 760);
      } else if (ev.type === 'step_cancel_repel') {
        this.hitFlashUntilById.set(ev.repelledId, now + 180);
        this.ringEffects.push({
          xPx: ev.contactX * tile,
          yPx: ev.contactY * tile,
          startMs: now,
          durationMs: 400,
          color: 0x67e8f9,
          startRadiusPx: 8,
          endRadiusPx: 48,
          lineWidth: 3.5,
          kind: 'clash',
        });
        this.spawnImpactMark(ev.contactX, ev.contactY, '彈', '#67e8f9', '#1e1b4b', 400);
        const repelledLabel = this.fighterSideLabel(ev.repelledId);
        this.spawnFloatingBanner(
          ev.contactX,
          ev.contactY,
          `忍走彈開！${repelledLabel}彈回原地`,
          '#cffafe',
          '#312e81f5',
          860,
        );
      } else if (ev.type === 'step_cancel_second_action') {
        const fighter = this.world.getFighter(ev.fighterId);
        if (fighter && ev.fromRespawn && ev.executed) {
          const actLabel = formatQueuedActionLabel(
            ev.action,
            this.gameConfig.skills,
            this.gameConfig.weapons,
            fighter.weaponId,
          );
          this.ringEffects.push({
            xPx: fighter.x * tile,
            yPx: fighter.y * tile,
            startMs: now,
            durationMs: 460,
            color: 0xe879f9,
            startRadiusPx: 8,
            endRadiusPx: 48,
            lineWidth: 3.5,
            kind: 'legacy_trigger',
          });
          this.spawnFloatingBanner(
            fighter.x,
            fighter.y,
            `遺留觸發！重生自動施放「${actLabel}」`,
            '#fae8ff',
            '#581c87f5',
            960,
          );
        }
      } else if (ev.type === 'skill_cast_denied') {
        if (ev.reason === 'recast_gap' || ev.reason === 'shuriken_jam') {
          continue;
        }
        const fighter = this.world.getFighter(ev.fighterId);
        if (fighter) {
          const skillName = this.gameConfig.skills[ev.skillId].name;
          if (ev.reason === 'insufficient_coins') {
            this.spawnFloatingBanner(
              fighter.x,
              fighter.y,
              `金幣不足！${skillName}需 ${ev.requiredCoins ?? this.gameConfig.skills.coinShuriken.coinCost} 幣`,
              '#fef3c7',
              '#78350ff5',
              740,
            );
          } else if (ev.reason === 'insufficient_sp') {
            this.spawnFloatingBanner(
              fighter.x,
              fighter.y,
              `技不足！${skillName}需 ${ev.requiredSp} SP`,
              '#fecaca',
              '#7f1d1df2',
              720,
            );
          } else {
            const cdSec = (ev.remainingCooldownTicks / this.gameConfig.balance.tickRate).toFixed(1);
            this.spawnFloatingBanner(
              fighter.x,
              fighter.y,
              `${skillName}冷卻中 (${cdSec}s)`,
              '#cbd5e1',
              '#1e293bf2',
              640,
            );
          }
        }
      } else if (ev.type === 'coin_pickup_collected') {
        const isKillDrop = ev.kind === 'kill_drop';
        const isCenter = ev.kind === 'center';
        this.ringEffects.push({
          xPx: ev.x * tile,
          yPx: ev.y * tile,
          startMs: now,
          durationMs: isKillDrop || isCenter ? 400 : 320,
          color: isKillDrop ? 0xfb923c : 0xfacc15,
          startRadiusPx: 8,
          endRadiusPx: isKillDrop ? 46 : isCenter ? 42 : 34,
          lineWidth: isKillDrop || isCenter ? 3.5 : 2.5,
          kind: 'coin_pickup',
        });
        const sideLabel = this.fighterSideLabel(ev.fighterId);
        const bagLabel = isKillDrop
          ? '擊殺掉幣'
          : isCenter
            ? '中路大袋'
            : '兩翼小袋';
        this.spawnFloatingBanner(
          ev.x,
          ev.y,
          `${sideLabel}搶得${bagLabel}！+${ev.coinsGained} 幣`,
          isKillDrop ? '#ffedd5' : '#fef9c3',
          isKillDrop ? '#9a3412f2' : '#713f12f2',
          860,
        );
      } else if (ev.type === 'coin_pickup_respawn') {
        this.ringEffects.push({
          xPx: ev.x * tile,
          yPx: ev.y * tile,
          startMs: now,
          durationMs: 420,
          color: 0xfde047,
          startRadiusPx: 36,
          endRadiusPx: 12,
          lineWidth: 2.5,
          kind: 'coin_respawn',
        });
        const bagLabel = ev.kind === 'center' ? '中路大袋' : '兩翼小袋';
        this.spawnFloatingBanner(
          ev.x,
          ev.y,
          `${bagLabel}刷新 (+${ev.coins} 幣)`,
          '#fef08a',
          '#422006ee',
          760,
        );
      } else if (ev.type === 'coin_drop_spawn') {
        const teamColor = ev.eligibleTeam === 'red' ? 0xf87171 : 0x60a5fa;
        const teamText = ev.eligibleTeam === 'red' ? '紅隊' : '藍隊';
        this.ringEffects.push({
          xPx: ev.x * tile,
          yPx: ev.y * tile,
          startMs: now,
          durationMs: 420,
          color: teamColor,
          startRadiusPx: 8,
          endRadiusPx: 42,
          lineWidth: 3,
          kind: 'coin_drop',
        });
        this.spawnFloatingBanner(
          ev.x,
          ev.y,
          `擊殺掉幣！+${ev.coins} 幣（限${teamText}拾取）`,
          ev.eligibleTeam === 'red' ? '#fee2e2' : '#dbeafe',
          ev.eligibleTeam === 'red' ? '#991b1bf0' : '#1e3a8af0',
          880,
        );
      } else if (ev.type === 'coin_drop_despawn') {
        this.ringEffects.push({
          xPx: ev.x * tile,
          yPx: ev.y * tile,
          startMs: now,
          durationMs: 280,
          color: 0x94a3b8,
          startRadiusPx: 12,
          endRadiusPx: 26,
          lineWidth: 2,
          kind: 'coin_drop',
        });
      } else if (ev.type === 'fighter_kill') {
        const methodLabel = this.resolveKillMethodLabel(ev.victimId, ev.killerId, events);
        const killerName = ev.killerId ? this.fighterSideLabel(ev.killerId) : null;
        const victimName = this.fighterSideLabel(ev.victimId);
        const involvesLocalPlayer =
          ev.killerId === this.localPlayerId || ev.victimId === this.localPlayerId;
        this.matchUi?.pushKillFeed({
          killerName,
          killerTeam: ev.killerTeam,
          victimName,
          victimTeam: ev.victimTeam,
          methodLabel,
          involvesLocalPlayer,
          isSelfKill: ev.killerId === null,
        });

        // Match point callout at targetKills - 1 in 3v3 TDM
        if (this.matchMode === 'tdm_3v3' && snapshot.match.phase === 'playing') {
          const mp = Math.max(1, snapshot.match.targetKills - 1);
          if (ev.teamKills.red === mp && !this.matchPointAnnounced.red) {
            this.matchPointAnnounced.red = true;
            this.matchUi?.showAnnouncement(
              '紅隊賽末點！',
              `紅隊已達 ${mp} 殺，再拿 1 殺即刻獲勝！`,
              'matchpoint',
              2400,
            );
          } else if (ev.teamKills.blue === mp && !this.matchPointAnnounced.blue) {
            this.matchPointAnnounced.blue = true;
            this.matchUi?.showAnnouncement(
              '藍隊賽末點！',
              `藍隊已達 ${mp} 殺，全力阻止對手拿下致勝分！`,
              'matchpoint',
              2400,
            );
          }
        }
      } else if (ev.type === 'match_overtime_start') {
        const otSec = Math.round(ev.overtimeTicks / this.gameConfig.balance.tickRate);
        this.matchUi?.showAnnouncement(
          `⚡ 進入 ${otSec} 秒驟死延長賽！`,
          `雙方 ${ev.teamKills.red} : ${ev.teamKills.blue} 平手！接下來率先拿下 1 殺的隊伍即刻獲勝`,
          'overtime',
          3600,
        );
      } else if (ev.type === 'match_end') {
        this.inputMapper.resetInput();
        const summary = buildMatchSettlementSummary(snapshot, this.rosterMeta);
        this.matchUi?.showSettlement(summary);
      }
    }
  }

  private getRemainingTicksBeforeNextAttack(fighter: FighterState): number {
    if (fighter.attackPhase !== 'none' && fighter.attackWeaponId !== null) {
      const activeWeapon = this.gameConfig.weapons[fighter.attackWeaponId];
      const remainingBodyTicks = Math.max(0, fighter.attackTotalTicks - fighter.attackTick);
      return remainingBodyTicks + activeWeapon.cooldownTicks;
    }
    return fighter.attackCooldownTicks;
  }

  update(time: number, delta: number): void {
    this.lastTimeMs = time;

    const matchEnded = this.world.getMatchState().phase === 'ended';
    if (this.matchUi?.isBlockingInput() || matchEnded) {
      this.fixedLoop.reset();
      this.lastTicksExecuted = 0;
      this.lastDroppedMs = 0;
      const stats = this.rateMonitor.recordFrame(time, 0);
      this.renderFrame(stats.simHz, stats.renderFps, this.lastAlpha);
      return;
    }

    const stepResult = this.fixedLoop.advance(delta, () => {
      const player = this.world.getFighter(this.localPlayerId);
      if (!player) return;
      if (this.world.getMatchState().phase === 'ended') return;

      const isHardLocked =
        player.isMoving ||
        player.staggerTicks > 0 ||
        player.respawnTicks > 0 ||
        player.stepCancelPhase === 'landing_gap';
      const isMidAttackNotEnding =
        player.attackPhase !== 'none' && player.attackTick < player.attackTotalTicks;
      const isMidSkillCastNotEnding =
        player.skillCastPhase === 'startup' && player.skillCastTick < player.skillCastTotalTicks;
      const isMidItemCastNotEnding =
        player.itemCastPhase === 'startup' && player.itemCastTick < player.itemCastTotalTicks;
      const isWaitingLinkGap =
        player.stepCancelPhase === 'link_gap' && player.stepCancelTimerTicks > 0;
      const playerActionLocked =
        isHardLocked ||
        isMidAttackNotEnding ||
        isMidSkillCastNotEnding ||
        isMidItemCastNotEnding ||
        isWaitingLinkGap;
      const remainingBeforeAttack = this.getRemainingTicksBeforeNextAttack(player);
      const retainPendingAttack =
        !isHardLocked &&
        !isMidSkillCastNotEnding &&
        !isMidItemCastNotEnding &&
        player.skillCastPhase !== 'holding' &&
        player.stepCancelPhase === 'none' &&
        remainingBeforeAttack > 0 &&
        remainingBeforeAttack <= ATTACK_RETRIGGER_BUFFER_TICKS;

      if (player.staggerTicks > 0 || player.respawnTicks > 0) {
        if (this.inputMapper.isDragArmed()) {
          this.inputMapper.resetInput();
        }
      } else if (
        player.skillCastPhase !== 'none' ||
        player.itemCastPhase === 'startup' ||
        player.stepCancelPhase === 'landing_gap' ||
        (player.attackPhase !== 'none' && player.queuedSecondAction !== null)
      ) {
        if (this.inputMapper.isDragArmed() || this.inputMapper.getQueuedMoveCommand() !== null) {
          this.inputMapper.cancelDrag();
        }
      }
      const isMidSteelCastNotEnding =
        isMidSkillCastNotEnding && player.skillCastId === 'steel';
      const isShurikenActiveCast =
        player.skillCastId === 'coinShuriken' &&
        (player.skillCastPhase === 'startup' || player.skillCastPhase === 'holding');
      const playerInput = this.inputMapper.sampleInput(
        player.x,
        player.y,
        player.facing,
        playerActionLocked,
        {
          retainPendingMove:
            (isMidAttackNotEnding && player.queuedSecondAction === null) || isWaitingLinkGap,
          retainPendingAttack,
          allowSkillDuringLock:
            isShurikenActiveCast ||
            (!isHardLocked &&
              !player.stepCancelReturnToOrigin &&
              (isMidAttackNotEnding || isMidSteelCastNotEnding || isMidItemCastNotEnding) &&
              player.queuedSecondAction === null),
          allowItemDuringLock:
            !isHardLocked &&
            !player.stepCancelReturnToOrigin &&
            (isMidAttackNotEnding || isMidSteelCastNotEnding || isMidItemCastNotEnding) &&
            player.queuedSecondAction === null,
          allowAttackDuringLock:
            !isHardLocked &&
            !player.stepCancelReturnToOrigin &&
            (isMidSteelCastNotEnding || isMidItemCastNotEnding) &&
            player.attackCooldownTicks === 0 &&
            player.queuedSecondAction === null,
          allowMoveWithAction: false,
        },
      );

      let stepInputs: Record<string, FighterInput>;
      if (this.matchMode === 'tdm_3v3') {
        const obs: BotWorldObservation = {
          tick: this.world.getTick(),
          coinCostEnabled: this.world.isCoinCostEnabled(),
          fighters: this.world.getFighters(),
          projectiles: this.world.getProjectiles(),
          coinPickups: this.world.getCoinPickups(),
        };
        stepInputs = this.botManager.decideAll(obs);
        stepInputs[this.localPlayerId] = playerInput;
      } else {
        const dummy = this.world.getFighter(DUMMY_BLUE_ID);
        const dummyInput = this.computeDummyInput(player, playerInput, dummy);
        stepInputs = {
          [this.localPlayerId]: playerInput,
          [DUMMY_BLUE_ID]: dummyInput,
        };
      }

      const snapshot = this.world.step(stepInputs);
      if (snapshot.events.length > 0) {
        this.handleWorldEvents(snapshot);
      }
    });

    this.lastAlpha = stepResult.alpha;
    this.lastTicksExecuted = stepResult.ticksExecuted;
    this.lastDroppedMs = stepResult.droppedMs;

    const stats = this.rateMonitor.recordFrame(time, stepResult.ticksExecuted);
    this.renderFrame(stats.simHz, stats.renderFps, this.lastAlpha);
  }

  private getMovePreviewBudget(player: FighterState): MovePreviewBudget {
    const spBudget = computeMoveSpBudget(
      player.sp,
      player.infiniteSpTicks,
      this.gameConfig.balance.fighter,
    );
    return {
      maxMoveSteps: spBudget.maxTiles,
      spCostPerTile: spBudget.spCostPerTile,
    };
  }

  private updatePointerFromClientCoords(clientX: number, clientY: number): void {
    const canvas = this.game.canvas;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const tile = this.gameConfig.map.tileSizePx;
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const worldX = ((clientX - rect.left) * scaleX) / tile;
    const worldY = ((clientY - rect.top) * scaleY) / tile;
    this.inputMapper.setPointerWorldPosition(worldX, worldY);
  }

  private bindInputEvents(): void {
    const tile = this.gameConfig.map.tileSizePx;

    this.input.on('pointermove', (pointer: Phaser.Input.Pointer) => {
      this.inputMapper.setPointerWorldPosition(pointer.x / tile, pointer.y / tile);
    });

    this.input.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
      if (this.matchUi?.isBlockingInput() || this.world.getMatchState().phase === 'ended') return;
      this.inputMapper.setPointerWorldPosition(pointer.x / tile, pointer.y / tile);
      const player = this.world.getFighter(this.localPlayerId);
      if (!player) return;
      const canAttackIdle =
        !player.isMoving &&
        player.staggerTicks === 0 &&
        player.respawnTicks === 0 &&
        player.skillCastPhase === 'none' &&
        player.itemCastPhase === 'none' &&
        player.stepCancelPhase === 'none' &&
        player.stepCancelPostInvulnTicks === 0 &&
        this.getRemainingTicksBeforeNextAttack(player) <= ATTACK_RETRIGGER_BUFFER_TICKS;
      const canQueueWeaponDuringSkill =
        !player.isMoving &&
        player.staggerTicks === 0 &&
        player.respawnTicks === 0 &&
        !player.stepCancelReturnToOrigin &&
        ((player.skillCastPhase === 'startup' && player.skillCastId === 'steel') ||
          player.itemCastPhase === 'startup' ||
          player.stepCancelPostInvulnTicks > 0) &&
        player.attackCooldownTicks === 0 &&
        player.queuedSecondAction === null;
      if (pointer.button === MOUSE_BUTTON_RIGHT) {
        this.inputMapper.triggerAttack(
          canAttackIdle || canQueueWeaponDuringSkill,
          canQueueWeaponDuringSkill,
        );
        return;
      }
      // While drawing (5T startup) or holding Coin Shuriken ('holding'):
      // Single-action 錢鏢走 is prohibited, so left-clicking ANYWHERE immediately throws (or buffers throw)
      // along the chosen 4-way quadrant (and snaps back to origin if holding from a dual-action 錢鏢忍走).
      if (
        pointer.button === MOUSE_BUTTON_LEFT &&
        player.respawnTicks === 0 &&
        player.staggerTicks === 0 &&
        player.skillCastId === 'coinShuriken' &&
        (player.skillCastPhase === 'startup' || player.skillCastPhase === 'holding')
      ) {
        const throwDir = resolveQuadrantFacing(
          pointer.x / tile - player.x,
          pointer.y / tile - player.y,
          player.facing,
          0.08,
        );
        this.inputMapper.triggerShurikenThrow(throwDir, true);
        return;
      }
      // S1.2-U1 pre-drag is allowed for standalone weapon slashes, while startup animations strictly lock dragging
      // so 忍走 drags must happen inside the Stage 2 link_gap window between Action 1 and Action 2.
      const canStartDrag =
        !player.isMoving &&
        player.staggerTicks === 0 &&
        player.respawnTicks === 0 &&
        player.skillCastPhase === 'none' &&
        player.itemCastPhase === 'none' &&
        player.stepCancelPhase !== 'landing_gap' &&
        !(player.attackPhase !== 'none' && player.queuedSecondAction !== null);
      this.inputMapper.handlePointerDown(
        pointer.button,
        player.x,
        player.y,
        canStartDrag,
      );
    });

    this.input.on('pointerup', (pointer: Phaser.Input.Pointer) => {
      this.inputMapper.setPointerWorldPosition(pointer.x / tile, pointer.y / tile);
      const player = this.world.getFighter(this.localPlayerId);
      if (!player) return;
      this.inputMapper.handlePointerUp(
        pointer.button,
        player.x,
        player.y,
        player.facing,
        this.getMovePreviewBudget(player),
      );
    });

    // Keep tracking & committing cleanly even if the user drags past canvas border before releasing
    this.onWindowPointerMove = (event: PointerEvent) => {
      if (this.inputMapper.isDragArmed()) {
        this.updatePointerFromClientCoords(event.clientX, event.clientY);
      }
    };

    this.onWindowPointerUp = (event: PointerEvent) => {
      if (event.button === MOUSE_BUTTON_LEFT && this.inputMapper.isDragArmed()) {
        this.updatePointerFromClientCoords(event.clientX, event.clientY);
        const player = this.world.getFighter(this.localPlayerId);
        if (player) {
          this.inputMapper.handlePointerUp(
            MOUSE_BUTTON_LEFT,
            player.x,
            player.y,
            player.facing,
            this.getMovePreviewBudget(player),
          );
        } else {
          this.inputMapper.resetInput();
        }
      }
    };

    this.onWindowKeyDown = (event: KeyboardEvent) => {
      const debugResult = this.debugController.handleKeyEvent(event);
      if (debugResult.handled) {
        event.preventDefault();
        this.syncSandboxToolbarLabels();
        return;
      }
      if (this.matchUi?.isBlockingInput()) {
        return;
      }
      if (!event.repeat && event.code === DEFAULT_COMBAT_KEYBINDS.attackAlt) {
        if (this.world.getMatchState().phase === 'ended') return;
        event.preventDefault();
        const player = this.world.getFighter(this.localPlayerId);
        if (!player) return;
        const canActIdle =
          !player.isMoving &&
          player.staggerTicks === 0 &&
          player.respawnTicks === 0 &&
          player.skillCastPhase === 'none' &&
          player.itemCastPhase === 'none' &&
          player.stepCancelPhase === 'none' &&
          player.stepCancelPostInvulnTicks === 0 &&
          this.getRemainingTicksBeforeNextAttack(player) <= ATTACK_RETRIGGER_BUFFER_TICKS;
        const canQueueDuringSkill =
          !player.isMoving &&
          player.staggerTicks === 0 &&
          player.respawnTicks === 0 &&
          !player.stepCancelReturnToOrigin &&
          ((player.skillCastPhase === 'startup' && player.skillCastId === 'steel') ||
            player.itemCastPhase === 'startup' ||
            player.stepCancelPostInvulnTicks > 0) &&
          player.attackCooldownTicks === 0 &&
          player.queuedSecondAction === null;
        this.inputMapper.triggerAttack(
          canActIdle || canQueueDuringSkill,
          canQueueDuringSkill,
        );
        return;
      }
      if (!event.repeat && event.code === DEFAULT_COMBAT_KEYBINDS.skillSlots[0]) {
        this.triggerLocalSkillSlot(0);
        return;
      }
      if (!event.repeat && event.code === DEFAULT_COMBAT_KEYBINDS.skillSlots[1]) {
        this.triggerLocalSkillSlot(1);
        return;
      }
      if (!event.repeat) {
        const itemSlotIdx = DEFAULT_COMBAT_KEYBINDS.itemSlots.indexOf(event.code);
        if (itemSlotIdx >= 0) {
          this.triggerLocalItemSlot(itemSlotIdx);
          return;
        }
      }
      // Non-combat sandbox hotkeys (completely clear of 1-5 / Q W E R / A-F combat zone)
      if (!event.repeat && event.code === DEFAULT_SANDBOX_KEYBINDS.toggleWeapon) {
        event.preventDefault();
        this.toggleLocalWeapon();
        return;
      }
      if (!event.repeat && event.shiftKey && event.code === DEFAULT_SANDBOX_KEYBINDS.resetMatchKey) {
        event.preventDefault();
        this.resetSandbox();
        return;
      }
      if (!event.repeat && event.code === DEFAULT_SANDBOX_KEYBINDS.cycleDummyMode) {
        event.preventDefault();
        this.cycleDummySparringMode();
        return;
      }
      if (!event.repeat && event.code === DEFAULT_SANDBOX_KEYBINDS.toggleDummyFacing) {
        event.preventDefault();
        this.toggleDummyFacingLock();
        return;
      }
      if (!event.repeat && event.code === DEFAULT_SANDBOX_KEYBINDS.triggerBlueDash) {
        event.preventDefault();
        this.triggerBlueDashNow();
        return;
      }
      if (!event.repeat && event.code === DEFAULT_SANDBOX_KEYBINDS.setupFaceoff) {
        event.preventDefault();
        this.setupCenterLaneFaceoff();
        return;
      }
      if (!event.repeat && event.code === DEFAULT_SANDBOX_KEYBINDS.simulateHit) {
        event.preventDefault();
        this.simulateIncomingHitOnPlayer();
        return;
      }
      if (!event.repeat && event.code === DEFAULT_SANDBOX_KEYBINDS.grantInfiniteSp) {
        event.preventDefault();
        this.grantPlayerInfiniteSp();
        return;
      }
    };

    this.onWindowBlur = () => {
      this.inputMapper.resetInput();
    };

    window.addEventListener('pointermove', this.onWindowPointerMove);
    window.addEventListener('pointerup', this.onWindowPointerUp);
    window.addEventListener('keydown', this.onWindowKeyDown);
    window.addEventListener('blur', this.onWindowBlur);
    this.unbindSkillSlots = this.resourceHud.bindSkillSlots((slotIndex) => {
      this.triggerLocalSkillSlot(slotIndex);
    });
    this.unbindItemSlots = this.resourceHud.bindItemSlots((slotIndex) => {
      this.triggerLocalItemSlot(slotIndex);
    });

    const sandboxBindings: Array<[string, () => void]> = [
      ['sandbox-btn-to-tdm', () => this.matchUi.openPreMatch('tdm_3v3')],
      ['sandbox-btn-weapon', () => this.toggleLocalWeapon()],
      ['sandbox-btn-bot', () => this.cycleBotDifficultyQuick()],
      ['sandbox-btn-mode', () => this.cycleDummySparringMode()],
      ['sandbox-btn-facing', () => this.toggleDummyFacingLock()],
      ['sandbox-btn-blue-dash', () => this.triggerBlueDashNow()],
      ['sandbox-btn-faceoff', () => this.setupCenterLaneFaceoff()],
      ['sandbox-btn-hit', () => this.simulateIncomingHitOnPlayer()],
      ['sandbox-btn-inf-sp', () => this.grantPlayerInfiniteSp()],
      ['sandbox-btn-refill-items', () => this.refillSandboxItems()],
      ['sandbox-btn-coin-mode', () => this.toggleCoinCostMode()],
      ['sandbox-btn-add-coins', () => this.addSandboxCoins()],
      [
        'sandbox-btn-debug',
        () => {
          this.debugController.toggle();
          this.syncSandboxToolbarLabels();
        },
      ],
      ['sandbox-btn-reset', () => this.resetSandbox()],
      [
        'tdm-btn-debug',
        () => {
          this.debugController.toggle();
          this.syncSandboxToolbarLabels();
        },
      ],
      ['tdm-btn-rematch', () => this.resetSandbox()],
      ['tdm-btn-setup', () => this.matchUi.openPreMatch('tdm_3v3')],
      [
        'tdm-btn-sandbox',
        () =>
          this.startSandboxMode(
            this.activeTdmSetup.playerWeaponId,
            this.activeTdmSetup.playerItemLoadout,
          ),
      ],
    ];
    const sandboxCleanup: Array<() => void> = [];
    if (typeof document !== 'undefined') {
      for (const [id, fn] of sandboxBindings) {
        const el = document.getElementById(id) as HTMLButtonElement | null;
        if (!el) continue;
        const onClick = () => {
          fn();
          el.blur();
        };
        el.addEventListener('click', onClick);
        sandboxCleanup.push(() => el.removeEventListener('click', onClick));
      }
    }
    this.unbindSandboxButtons = () => {
      for (const fn of sandboxCleanup) {
        fn();
      }
    };
    this.syncSandboxToolbarLabels();

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.resourceHud.setDragging(false);
      this.unbindSkillSlots?.();
      this.unbindItemSlots?.();
      this.unbindSandboxButtons?.();
      this.matchUi?.destroy();
      for (const banner of this.floatingBanners) {
        banner.textObj.destroy();
      }
      this.floatingBanners = [];
      for (const mark of this.impactMarks) {
        mark.textObj.destroy();
      }
      this.impactMarks = [];
      for (const label of this.fighterTagLabels.values()) {
        label.destroy();
      }
      this.fighterTagLabels.clear();
      for (const label of this.coinPickupLabels.values()) {
        label.destroy();
      }
      this.coinPickupLabels.clear();
      if (this.onWindowPointerMove) {
        window.removeEventListener('pointermove', this.onWindowPointerMove);
      }
      if (this.onWindowPointerUp) {
        window.removeEventListener('pointerup', this.onWindowPointerUp);
      }
      if (this.onWindowKeyDown) {
        window.removeEventListener('keydown', this.onWindowKeyDown);
      }
      if (this.onWindowBlur) {
        window.removeEventListener('blur', this.onWindowBlur);
      }
    });
  }

  private drawStaticMap(): void {
    const { map } = this.gameConfig;
    const tile = map.tileSizePx;
    const g = this.add.graphics();

    for (let y = 0; y < map.height; y += 1) {
      const row = map.rows[y] ?? '';
      for (let x = 0; x < map.width; x += 1) {
        const ch = row[x];
        const px = x * tile;
        const py = y * tile;

        if (ch === '#') {
          g.fillStyle(0x334155, 1);
          g.fillRect(px + 1, py + 1, tile - 2, tile - 2);
          g.lineStyle(1, 0x475569, 1);
          g.strokeRect(px + 1, py + 1, tile - 2, tile - 2);
        } else {
          const checker = (x + y) % 2 === 0 ? 0x1e293b : 0x192334;
          g.fillStyle(checker, 1);
          g.fillRect(px, py, tile, tile);
          g.lineStyle(1, 0x263449, 0.5);
          g.strokeRect(px, py, tile, tile);
        }
      }
    }

    for (const spawn of map.spawns.red) {
      const cx = (spawn.x + 0.5) * tile;
      const cy = (spawn.y + 0.5) * tile;
      g.fillStyle(0xef4444, 0.3);
      g.fillCircle(cx, cy, tile * 0.28);
      this.add
        .text(cx, cy, '紅', { fontSize: '12px', color: '#fecaca', fontStyle: 'bold' })
        .setOrigin(0.5);
    }

    for (const spawn of map.spawns.blue) {
      const cx = (spawn.x + 0.5) * tile;
      const cy = (spawn.y + 0.5) * tile;
      g.fillStyle(0x3b82f6, 0.3);
      g.fillCircle(cx, cy, tile * 0.28);
      this.add
        .text(cx, cy, '藍', { fontSize: '12px', color: '#bfdbfe', fontStyle: 'bold' })
        .setOrigin(0.5);
    }

    for (const pickup of map.coinPickups) {
      const cx = (pickup.x + 0.5) * tile;
      const cy = (pickup.y + 0.5) * tile;
      const padR = pickup.kind === 'center' ? tile * 0.36 : tile * 0.3;
      g.fillStyle(0xf59e0b, 0.08);
      g.fillCircle(cx, cy, padR);
      g.lineStyle(1.2, 0xf59e0b, 0.3);
      g.strokeCircle(cx, cy, padR);
    }
  }

  /**
   * Renders live dynamic coin bags on the arena:
   * - Active fixed map bags: center large pouch (+30) & wing small pouches (+15) with gentle bobbing glow
   * - Respawning map sockets: radial amber progress arc + live countdown seconds
   * - Dynamic kill-drop coin bags (+40): radiant gold-orange aura, blinking in final 3 seconds before expiry
   */
  private renderCoinPickups(pickups: readonly CoinPickupState[]): void {
    const tile = this.gameConfig.map.tileSizePx;
    const tickRate = this.gameConfig.balance.tickRate;
    const now = this.lastTimeMs;

    this.coinPickupGraphics.clear();
    const seenIds = new Set<string>();

    for (let i = 0; i < pickups.length; i += 1) {
      const p = pickups[i]!;
      seenIds.add(p.id);
      const cx = p.x * tile;
      const cy = p.y * tile;

      let label = this.coinPickupLabels.get(p.id);
      if (!label) {
        label = this.add
          .text(cx, cy, '', {
            fontFamily: 'Consolas, "Microsoft JhengHei", monospace',
            fontSize: '11px',
            fontStyle: 'bold',
            color: '#1e1b4b',
          })
          .setOrigin(0.5)
          .setDepth(18);
        this.coinPickupLabels.set(p.id, label);
      }

      if (p.active) {
        const isKillDrop = p.kind === 'kill_drop';
        const isCenter = p.kind === 'center';
        const expiringSoon = isKillDrop && p.despawnTicks > 0 && p.despawnTicks <= tickRate * 3;
        const blinkAlpha = expiringSoon
          ? 0.35 + 0.65 * Math.abs(Math.sin(now * 0.025))
          : 1;
        const bob = Math.sin(now * 0.006 + i * 1.7) * 2.5;
        const drawY = cy + bob;
        const baseR = isKillDrop ? tile * 0.3 : isCenter ? tile * 0.28 : tile * 0.22;

        // Soft ground shadow
        this.coinPickupGraphics.fillStyle(0x020617, 0.45 * blinkAlpha);
        this.coinPickupGraphics.fillEllipse(cx, cy + baseR * 0.72, baseR * 1.5, baseR * 0.55);

        // Outer radiant aura (kill drops carry the eligible team's rim color so players immediately tell friend vs foe bounty!)
        const teamTint =
          p.eligibleTeam === 'red' ? 0xef4444 : p.eligibleTeam === 'blue' ? 0x3b82f6 : 0xf97316;
        const auraColor = isKillDrop ? teamTint : 0xfacc15;
        this.coinPickupGraphics.fillStyle(auraColor, (isKillDrop ? 0.28 : 0.2) * blinkAlpha);
        this.coinPickupGraphics.fillCircle(cx, drawY, baseR + 5);

        // Main coin bag body + crisp rim
        const fillColor = isKillDrop ? 0xfbbf24 : isCenter ? 0xf59e0b : 0xd97706;
        const rimColor = isKillDrop
          ? p.eligibleTeam === 'red'
            ? 0xfca5a5
            : p.eligibleTeam === 'blue'
              ? 0x93c5fd
              : 0xffedd5
          : 0xfef3c7;
        this.coinPickupGraphics.fillStyle(fillColor, 0.96 * blinkAlpha);
        this.coinPickupGraphics.fillCircle(cx, drawY, baseR);
        this.coinPickupGraphics.lineStyle(isKillDrop ? 2.8 : 2, rimColor, 0.98 * blinkAlpha);
        this.coinPickupGraphics.strokeCircle(cx, drawY, baseR);

        // Expiry ring on kill-drop bags so players know how long remains to grab
        if (isKillDrop && p.despawnTotalTicks > 0) {
          const remainRatio = Math.max(0, Math.min(1, p.despawnTicks / p.despawnTotalTicks));
          this.coinPickupGraphics.lineStyle(
            2.5,
            expiringSoon ? 0xef4444 : teamTint,
            0.92 * blinkAlpha,
          );
          this.coinPickupGraphics.beginPath();
          this.coinPickupGraphics.arc(
            cx,
            drawY,
            baseR + 4,
            -Math.PI / 2,
            -Math.PI / 2 + Math.PI * 2 * remainRatio,
            false,
          );
          this.coinPickupGraphics.strokePath();
        }

        label
          .setText(`+${p.coins}`)
          .setColor(isKillDrop ? '#450a0a' : '#1e1b4b')
          .setFontSize(isKillDrop || isCenter ? '11px' : '10px')
          .setPosition(cx, drawY)
          .setAlpha(blinkAlpha)
          .setVisible(true);
      } else {
        // Respawning fixed map pickup: dark socket + radial fill progress + seconds remaining
        const isCenter = p.kind === 'center';
        const sockR = isCenter ? tile * 0.28 : tile * 0.22;
        const elapsedRatio =
          p.respawnTotalTicks > 0
            ? Math.max(0, Math.min(1, 1 - p.respawnTicks / p.respawnTotalTicks))
            : 0;

        this.coinPickupGraphics.fillStyle(0x0f172a, 0.72);
        this.coinPickupGraphics.fillCircle(cx, cy, sockR);
        this.coinPickupGraphics.lineStyle(1.5, 0x475569, 0.75);
        this.coinPickupGraphics.strokeCircle(cx, cy, sockR);

        if (elapsedRatio > 0.01) {
          this.coinPickupGraphics.lineStyle(2.5, 0xf59e0b, 0.9);
          this.coinPickupGraphics.beginPath();
          this.coinPickupGraphics.arc(
            cx,
            cy,
            sockR + 2,
            -Math.PI / 2,
            -Math.PI / 2 + Math.PI * 2 * elapsedRatio,
            false,
          );
          this.coinPickupGraphics.strokePath();
        }

        const remSec = p.respawnTicks / tickRate;
        const secText = remSec >= 5 ? `${Math.ceil(remSec)}s` : `${remSec.toFixed(1)}s`;
        label
          .setText(secText)
          .setColor('#fcd34d')
          .setFontSize('10px')
          .setPosition(cx, cy)
          .setAlpha(0.92)
          .setVisible(true);
      }
    }

    for (const [id, label] of this.coinPickupLabels.entries()) {
      if (!seenIds.has(id)) {
        label.destroy();
        this.coinPickupLabels.delete(id);
      }
    }
  }

  /**
   * Renders Steel ninjutsu VFX faithful to the 《忍豆風雲2》 reference footage:
   * - 8T (267ms) invulnerable cast animation: initial white orb -> vertical cyan-white light pillar
   * - 4.5s (135T) active Steel buff: persistent bright cyan outer body outline + slim duration bar
   */
  private renderSteelVisuals(
    fighter: FighterState,
    interpX: number,
    interpY: number,
    alpha: number,
  ): void {
    const tile = this.gameConfig.map.tileSizePx;
    const radiusPx = fighter.radius * tile;

    // Active Steel 50% damage reduction: crisp glowing bright cyan outline around the body
    if (fighter.steelBuffTicks > 0) {
      const expiringSoon = fighter.steelBuffTicks <= this.gameConfig.balance.tickRate;
      const blinkAlpha = expiringSoon
        ? 0.35 + 0.65 * Math.abs(Math.sin(this.lastTimeMs * 0.025))
        : 0.95;

      // Outer cyan aura + sharp metallic cyan rim directly hugging silhouette
      this.actorGraphics.lineStyle(5.5, 0x06b6d4, 0.36 * blinkAlpha);
      this.actorGraphics.strokeCircle(interpX, interpY, radiusPx + 4);
      this.actorGraphics.lineStyle(2.8, 0x67e8f9, blinkAlpha);
      this.actorGraphics.strokeCircle(interpX, interpY, radiusPx + 2);

      // Compact cyan duration gauge below underfoot SP bar
      if (fighter.steelBuffTotalTicks > 0) {
        const buffRatio = Math.max(
          0,
          Math.min(1, (fighter.steelBuffTicks - alpha) / fighter.steelBuffTotalTicks),
        );
        const barW = 34;
        const barH = 3;
        const barX = interpX - barW / 2;
        const barY = interpY + radiusPx + 12;
        this.actorGraphics.fillStyle(0x020617, 0.85);
        this.actorGraphics.fillRect(barX - 1, barY - 1, barW + 2, barH + 2);
        this.actorGraphics.fillStyle(0x22d3ee, blinkAlpha);
        this.actorGraphics.fillRect(barX, barY, Math.round(barW * buffRatio), barH);
      }
    }

    // 8T (267ms) invulnerable transformation: white flash orb -> vertical cyan-white light pillar
    // Plays both during stationary Steel startup AND follows the ninja during Stage 5 free-move Steel invuln!
    const isStationarySteelCast = fighter.skillCastPhase === 'startup' && fighter.skillCastId === 'steel';
    const isPostStepSteelInvuln =
      fighter.stepCancelPostInvulnTicks > 0 && fighter.stepCancelPostActionKind === 'skill';
    if (isStationarySteelCast || isPostStepSteelInvuln) {
      const total = isStationarySteelCast
        ? Math.max(1, fighter.skillCastTotalTicks)
        : Math.max(1, fighter.stepCancelPostInvulnTotalTicks);
      const elapsedTick = isStationarySteelCast
        ? fighter.skillCastTick - 1
        : Math.max(0, total - fighter.stepCancelPostInvulnTicks);
      const t = Math.max(0, Math.min(1, (elapsedTick + alpha) / total));

      // Ground halo ring beneath the ninja
      const haloRadius = radiusPx * (1.2 + 0.35 * Math.sin(t * Math.PI));
      this.fxGraphics.fillStyle(0x22d3ee, 0.24 * (1 - t * 0.3));
      this.fxGraphics.fillCircle(interpX, interpY, haloRadius + 4);
      this.fxGraphics.lineStyle(2.5, 0xa5f3fc, 0.95);
      this.fxGraphics.strokeCircle(interpX, interpY, haloRadius);

      // Phase 1 (0%..38%): bright white energy orb condensing on character
      if (t < 0.38) {
        const orbT = t / 0.38;
        const orbRadius = radiusPx * (0.75 + 0.85 * Math.sin(orbT * Math.PI));
        this.fxGraphics.fillStyle(0xffffff, 0.72 * (1 - orbT * 0.45));
        this.fxGraphics.fillCircle(interpX, interpY, orbRadius);
        this.fxGraphics.lineStyle(3, 0x67e8f9, 0.95 * (1 - orbT * 0.3));
        this.fxGraphics.strokeCircle(interpX, interpY, orbRadius + 3);
      }

      // Phase 2 (12%..100%): vertical cyan-white light pillar enveloping the ninja
      if (t >= 0.12) {
        const colT = (t - 0.12) / 0.88;
        const envelope = Math.sin(Math.min(1, colT) * Math.PI);
        const pillarH = tile * (1.8 + 1.5 * Math.min(1, colT * 2.2));
        const outerW = radiusPx * (2.35 - 0.55 * colT);
        const coreW = outerW * 0.46;
        const topY = interpY - pillarH + radiusPx * 0.6;
        const botY = interpY + radiusPx * 0.85;
        const height = Math.max(8, botY - topY);

        // Outer cyan column
        this.fxGraphics.fillStyle(0x06b6d4, 0.34 + 0.26 * envelope);
        this.fxGraphics.fillRect(interpX - outerW / 2, topY, outerW, height);
        // Inner cyan-white beam
        this.fxGraphics.fillStyle(0x67e8f9, 0.52 + 0.28 * envelope);
        this.fxGraphics.fillRect(interpX - outerW * 0.36, topY, outerW * 0.72, height);
        // Bright white core
        this.fxGraphics.fillStyle(0xffffff, 0.78 + 0.18 * envelope);
        this.fxGraphics.fillRect(interpX - coreW / 2, topY, coreW, height);

        // Crisp vertical edge highlights
        this.fxGraphics.lineStyle(2, 0xa5f3fc, 0.9);
        this.fxGraphics.lineBetween(interpX - outerW / 2, topY, interpX - outerW / 2, botY);
        this.fxGraphics.lineBetween(interpX + outerW / 2, topY, interpX + outerW / 2, botY);

        // Rising horizontal energy bands inside the pillar
        for (let i = 0; i < 3; i += 1) {
          const bandPhase = (colT * 2.2 + i * 0.33) % 1;
          const bandY = botY - bandPhase * height;
          this.fxGraphics.lineStyle(2, 0xecfeff, 0.85 * (1 - bandPhase * 0.6));
          this.fxGraphics.lineBetween(interpX - outerW * 0.55, bandY, interpX + outerW * 0.55, bandY);
        }
      }

      // Invulnerable transformation progress arc around the ninja
      this.actorGraphics.lineStyle(3.5, 0xecfeff, 0.98);
      this.actorGraphics.beginPath();
      this.actorGraphics.arc(
        interpX,
        interpY,
        radiusPx + 7,
        -Math.PI / 2,
        -Math.PI / 2 + Math.PI * 2 * t,
        false,
      );
      this.actorGraphics.strokePath();
    }
  }

  /**
   * Renders consumable item 6T short-invulnerability aura (distinct warm emerald/gold/sky glow
   * so opponents instantly distinguish it from Steel's vertical cyan pillar) AND battlefield
   * Stage 5 L-dash remaining move pips (`●●` -> `●○` -> `○○`) for both Steel and Item Stage 5!
   */
  private renderItemAndStage5Pips(
    fighter: FighterState,
    interpX: number,
    interpY: number,
    alpha: number,
  ): void {
    const tile = this.gameConfig.map.tileSizePx;
    const radiusPx = fighter.radius * tile;

    const isStationaryItemCast = fighter.itemCastPhase === 'startup' && fighter.itemCastId !== null;
    const isPostStepItemInvuln =
      fighter.stepCancelPostInvulnTicks > 0 &&
      fighter.stepCancelPostActionKind === 'item' &&
      fighter.stepCancelPostItemId !== null;

    if (isStationaryItemCast || isPostStepItemInvuln) {
      const activeItemId = isStationaryItemCast
        ? fighter.itemCastId!
        : fighter.stepCancelPostItemId!;
      const total = isStationaryItemCast
        ? Math.max(1, fighter.itemCastTotalTicks)
        : Math.max(1, fighter.stepCancelPostInvulnTotalTicks);
      const elapsedTick = isStationaryItemCast
        ? fighter.itemCastTick - 1
        : Math.max(0, total - fighter.stepCancelPostInvulnTicks);
      const t = Math.max(0, Math.min(1, (elapsedTick + alpha) / total));

      const isWater = activeItemId === 'sacredWater';
      const primaryColor = isWater ? 0x38bdf8 : activeItemId === 'onigiri' ? 0xfbbf24 : 0x34d399;
      const rimColor = isWater ? 0xe0f2fe : 0xfef3c7;

      // Distinct warm dome halo (never a tall cyan Steel pillar)
      const haloR = radiusPx + 5 + Math.sin(t * Math.PI) * 5;
      this.fxGraphics.fillStyle(primaryColor, 0.24 * (1 - t * 0.25));
      this.fxGraphics.fillCircle(interpX, interpY, haloR);
      this.fxGraphics.lineStyle(2.5, rimColor, 0.96);
      this.fxGraphics.strokeCircle(interpX, interpY, haloR);

      // Rising sparkles around the ninja while consuming item
      for (let i = 0; i < 4; i += 1) {
        const angle = (Math.PI * 2 * i) / 4 + t * 2.4;
        const px = interpX + Math.cos(angle) * (radiusPx + 4);
        const py = interpY + Math.sin(angle) * (radiusPx * 0.55) - t * 14;
        this.fxGraphics.fillStyle(rimColor, 0.9 * (1 - t * 0.5));
        this.fxGraphics.fillCircle(px, py, 2.8);
      }

      // 6T item short-invuln progress arc
      this.actorGraphics.lineStyle(3, primaryColor, 0.98);
      this.actorGraphics.beginPath();
      this.actorGraphics.arc(
        interpX,
        interpY,
        radiusPx + 7,
        -Math.PI / 2,
        -Math.PI / 2 + Math.PI * 2 * t,
        false,
      );
      this.actorGraphics.strokePath();
    }

    // Battlefield Stage 5 L-dash remaining turns pips (●● -> ●○ -> ○○):
    // Cyan-white pips for Steel Stage 5, golden-amber pips for Item Stage 5 so all players can read state & count!
    if (fighter.stepCancelPostInvulnTicks > 0 && fighter.stepCancelPostMovesMax > 0) {
      const isItemStage5 = fighter.stepCancelPostActionKind === 'item';
      const fillColor = isItemStage5 ? 0xfbbf24 : 0x67e8f9;
      const rimColor = isItemStage5 ? 0xfef3c7 : 0xecfeff;
      const count = fighter.stepCancelPostMovesMax;
      const spacing = 11;
      const startX = interpX - ((count - 1) * spacing) / 2;
      const pipY = interpY - radiusPx - 15;

      // Dark pill backdrop for crisp contrast against any arena tile
      const bgW = count * spacing + 10;
      this.actorGraphics.fillStyle(0x020617, 0.82);
      this.actorGraphics.fillRoundedRect(interpX - bgW / 2, pipY - 6, bgW, 12, 6);
      this.actorGraphics.lineStyle(1.2, fillColor, 0.85);
      this.actorGraphics.strokeRoundedRect(interpX - bgW / 2, pipY - 6, bgW, 12, 6);

      for (let i = 0; i < count; i += 1) {
        const px = startX + i * spacing;
        const available = i < fighter.stepCancelPostMovesLeft;
        if (available) {
          this.actorGraphics.fillStyle(fillColor, 0.98);
          this.actorGraphics.fillCircle(px, pipY, 3.6);
          this.actorGraphics.lineStyle(1.2, rimColor, 0.95);
          this.actorGraphics.strokeCircle(px, pipY, 3.6);
        } else {
          this.actorGraphics.fillStyle(0x1e293b, 0.9);
          this.actorGraphics.fillCircle(px, pipY, 3.2);
          this.actorGraphics.lineStyle(1.2, 0x64748b, 0.85);
          this.actorGraphics.strokeCircle(px, pipY, 3.2);
        }
      }
    }
  }

  /**
   * Renders Coin Shuriken cast & rhythm visuals:
   * - 5T (167ms) draw-coin invulnerability: golden invuln halo + bright spinning yellow coin held in front
   * - 6T (200ms) fixed recovery gap / jam lockout: crisp amber (or pulsing orange-red when jammed) arc
   */
  private renderShurikenCastVisuals(
    fighter: FighterState,
    interpX: number,
    interpY: number,
    alpha: number,
  ): void {
    const tile = this.gameConfig.map.tileSizePx;
    const radiusPx = fighter.radius * tile;

    if (fighter.skillCastPhase === 'startup' && fighter.skillCastId === 'coinShuriken') {
      const total = Math.max(1, fighter.skillCastTotalTicks);
      const t = Math.max(0, Math.min(1, (fighter.skillCastTick - 1 + alpha) / total));
      const dir = directionToUnitVector(fighter.facing);

      // Golden draw-coin invulnerability halo
      const haloR = radiusPx + 6 + Math.sin(t * Math.PI) * 4;
      this.fxGraphics.fillStyle(0xfacc15, 0.2 * (1 - t * 0.25));
      this.fxGraphics.fillCircle(interpX, interpY, haloR);
      this.fxGraphics.lineStyle(2.5, 0xfef08a, 0.98);
      this.fxGraphics.strokeCircle(interpX, interpY, haloR);

      // Gleaming yellow coin held out in front of the ninja along facing direction
      const coinDist = radiusPx + 10 + t * 5;
      const coinX = interpX + dir.x * coinDist;
      const coinY = interpY + dir.y * coinDist;
      const coinR = 8 + Math.sin(t * Math.PI) * 2.5;
      this.fxGraphics.fillStyle(0xfde047, 0.98);
      this.fxGraphics.fillCircle(coinX, coinY, coinR);
      this.fxGraphics.lineStyle(2, 0xffffff, 0.95);
      this.fxGraphics.strokeCircle(coinX, coinY, coinR);
      // Square coin center hole
      this.fxGraphics.fillStyle(0x713f12, 0.95);
      this.fxGraphics.fillRect(coinX - 2.5, coinY - 2.5, 5, 5);

      // Invulnerable startup progress arc
      this.actorGraphics.lineStyle(3, 0xfef08a, 0.95);
      this.actorGraphics.beginPath();
      this.actorGraphics.arc(
        interpX,
        interpY,
        radiusPx + 7,
        -Math.PI / 2,
        -Math.PI / 2 + Math.PI * 2 * t,
        false,
      );
      this.actorGraphics.strokePath();
      return;
    }

    // 2. Holding phase (vulnerable, unlimited when maxHoldTicks === 0): coin held in front + 4-way aim guide
    if (fighter.skillCastPhase === 'holding' && fighter.skillCastId === 'coinShuriken') {
      const hasLimit = fighter.skillCastTotalTicks > 0;
      const remainRatio = hasLimit
        ? Math.max(
            0,
            Math.min(1, (fighter.skillCastTotalTicks - fighter.skillCastTick + 1 - alpha) / fighter.skillCastTotalTicks),
          )
        : 1;
      const dir = directionToUnitVector(fighter.facing);
      const pulse = 0.78 + 0.22 * Math.sin(this.lastTimeMs * 0.02);

      // Gleaming yellow coin held steadily in front along chosen 4-way direction
      const coinDist = radiusPx + 13;
      const coinX = interpX + dir.x * coinDist;
      const coinY = interpY + dir.y * coinDist;
      const coinR = 9 * (0.95 + 0.08 * pulse);
      this.fxGraphics.fillStyle(0xfacc15, 0.98);
      this.fxGraphics.fillCircle(coinX, coinY, coinR);
      this.fxGraphics.lineStyle(2, 0xfef9c3, 0.98);
      this.fxGraphics.strokeCircle(coinX, coinY, coinR);
      this.fxGraphics.fillStyle(0x713f12, 0.95);
      this.fxGraphics.fillRect(coinX - 2.5, coinY - 2.5, 5, 5);

      // Directional aim sightline for the local player (makes choosing 4-way throw direction crystal clear)
      if (fighter.id === this.localPlayerId) {
        const perpX = -dir.y;
        const perpY = dir.x;
        for (let seg = 0; seg < 4; seg += 1) {
          const d0 = coinDist + 10 + seg * 22;
          const d1 = d0 + 11;
          const segAlpha = (0.72 - seg * 0.14) * pulse;
          this.previewGraphics.lineStyle(2, 0xfde047, segAlpha);
          this.previewGraphics.lineBetween(
            interpX + dir.x * d0,
            interpY + dir.y * d0,
            interpX + dir.x * d1,
            interpY + dir.y * d1,
          );
        }
        const tipDist = coinDist + 96;
        const tipX = interpX + dir.x * tipDist;
        const tipY = interpY + dir.y * tipDist;
        this.previewGraphics.fillStyle(0xfef08a, 0.85 * pulse);
        this.previewGraphics.fillTriangle(
          tipX + dir.x * 8,
          tipY + dir.y * 8,
          tipX - dir.x * 4 + perpX * 6,
          tipY - dir.y * 4 + perpY * 6,
          tipX - dir.x * 4 - perpX * 6,
          tipY - dir.y * 4 - perpY * 6,
        );

        const timeSuffix = hasLimit
          ? ` (${(
              Math.max(0, fighter.skillCastTotalTicks - fighter.skillCastTick + 1) /
              this.gameConfig.balance.tickRate
            ).toFixed(1)}s)`
          : '';
        // When holding at a 忍走 landing tile, draw a golden tether & origin anchor box to show exact snapback tile
        if (fighter.stepCancelReturnToOrigin && fighter.stepCancelOriginTile !== null) {
          const oxPx = (fighter.stepCancelOriginTile.x + 0.5) * tile;
          const oyPx = (fighter.stepCancelOriginTile.y + 0.5) * tile;
          this.previewGraphics.fillStyle(0xfacc15, 0.14);
          this.previewGraphics.fillRect(
            fighter.stepCancelOriginTile.x * tile + 4,
            fighter.stepCancelOriginTile.y * tile + 4,
            tile - 8,
            tile - 8,
          );
          this.previewGraphics.lineStyle(2, 0xfde047, 0.72 * pulse);
          this.previewGraphics.strokeRect(
            fighter.stepCancelOriginTile.x * tile + 4,
            fighter.stepCancelOriginTile.y * tile + 4,
            tile - 8,
            tile - 8,
          );
          this.previewGraphics.lineStyle(1.8, 0xfacc15, 0.55 * pulse);
          this.previewGraphics.lineBetween(interpX, interpY, oxPx, oyPx);
        }
        if (!this.inputMapper.isDragArmed()) {
          const holdPrompt = fighter.stepCancelReturnToOrigin
            ? `落點持鏢(${directionArrowSymbol(fighter.facing)}) · 左鍵/[W] 丟出即彈回原位${timeSuffix}`
            : `持鏢待發(${directionArrowSymbol(fighter.facing)}) · 左鍵/[W] 丟出${timeSuffix}`;
          this.deadzoneLabel
            .setText(holdPrompt)
            .setColor('#fef08a')
            .setBackgroundColor(fighter.stepCancelReturnToOrigin ? '#581c87f2' : '#713f12f2')
            .setPosition(interpX, interpY - radiusPx - 20)
            .setVisible(true);
        }
      }

      // Steady golden aim ring (unlimited) or shrinking amber timer ring (finite maxHoldTicks)
      if (hasLimit) {
        const urgent = remainRatio < 0.25;
        this.actorGraphics.lineStyle(3, urgent ? 0xf97316 : 0xf59e0b, 0.92);
        this.actorGraphics.beginPath();
        this.actorGraphics.arc(
          interpX,
          interpY,
          radiusPx + 7,
          -Math.PI / 2,
          -Math.PI / 2 + Math.PI * 2 * remainRatio,
          false,
        );
        this.actorGraphics.strokePath();
      } else {
        this.actorGraphics.lineStyle(2.5, 0xf59e0b, 0.55 + 0.35 * pulse);
        this.actorGraphics.strokeCircle(interpX, interpY, radiusPx + 7);
      }
      return;
    }

    // Subtle post-throw 6T vulnerable gap / jam lockout arc
    const shurikenSlot = fighter.skillSlots.find((s) => s.skillId === 'coinShuriken');
    if (shurikenSlot && shurikenSlot.cooldownTicks > 0 && shurikenSlot.cooldownTotalTicks > 0) {
      const remainRatio = Math.max(
        0,
        Math.min(1, (shurikenSlot.cooldownTicks - alpha) / shurikenSlot.cooldownTotalTicks),
      );
      if (remainRatio > 0.01) {
        const isJammed = fighter.shurikenJamStrikes > 0;
        const arcColor = isJammed ? 0xf97316 : 0xf59e0b;
        const arcAlpha = isJammed ? 0.92 : 0.52;
        this.actorGraphics.lineStyle(isJammed ? 3 : 2, arcColor, arcAlpha);
        this.actorGraphics.beginPath();
        this.actorGraphics.arc(
          interpX,
          interpY,
          radiusPx + 6,
          -Math.PI / 2,
          -Math.PI / 2 + Math.PI * 2 * remainRatio,
          false,
        );
        this.actorGraphics.strokePath();
      }
    }
  }

  /**
   * Classic supersonic Coin Shuriken stealth visual:
   * Completely invisible in mid-flight during normal play — only the brief launch flick-flash
   * and the sudden golden coin re-materialization on hit / invulnerable block / wall impact are visible.
   * (Turn on [F3] Debug to inspect the exact logical projectile hitbox circles mid-flight.)
   */
  private renderProjectiles(_projectiles: readonly ProjectileState[], _alpha: number): void {
    // Intentionally empty in normal play so the projectile vanishes after launch and reappears on impact.
  }

  private renderShurikenBursts(): void {
    const now = this.lastTimeMs;
    const active: ShurikenImpactCoinBurst[] = [];

    for (const b of this.shurikenBursts) {
      const elapsed = now - b.startMs;
      if (elapsed >= b.durationMs) continue;
      active.push(b);

      const t = Math.max(0, Math.min(1, elapsed / b.durationMs));
      const fade = 1 - t;

      if (b.kind === 'launch') {
        // Brief golden flick-flash as the coin shoots out and vanishes into supersonic travel
        const flickLen = 16 + t * 28;
        this.fxGraphics.lineStyle(4 * fade, 0xfef08a, 0.9 * fade);
        this.fxGraphics.lineBetween(
          b.xPx,
          b.yPx,
          b.xPx + b.dirX * flickLen,
          b.yPx + b.dirY * flickLen,
        );
        this.fxGraphics.fillStyle(0xffffff, 0.9 * fade);
        this.fxGraphics.fillCircle(b.xPx, b.yPx, 7 * fade);
        continue;
      }

      // Dramatic re-materialization of the gleaming golden copper coin on Hit / Wall / Invuln Block / Deflect!
      const popScale = t < 0.2 ? 0.7 + (t / 0.2) * 0.65 : 1.35 - (t - 0.2) * 0.45;
      const coinR = (b.kind === 'deflect' ? 12.5 : 11) * popScale;
      const rimColor =
        b.kind === 'blocked_invuln' || b.kind === 'deflect' ? 0x67e8f9 : 0xffffff;
      const spin = t * Math.PI * 3;
      const reboundDist =
        (b.kind === 'deflect' ? 22 : b.kind === 'wall' || b.kind === 'blocked_invuln' ? 14 : 6) * t;
      const cx = b.xPx + b.dirX * reboundDist;
      const cy = b.yPx + b.dirY * reboundDist;

      // Impact flash cross
      if (t < 0.45) {
        const starR = (16 + t * 22) * (1 - t);
        this.fxGraphics.lineStyle(2.5, rimColor, (1 - t / 0.45) * 0.95);
        this.fxGraphics.lineBetween(cx - starR, cy, cx + starR, cy);
        this.fxGraphics.lineBetween(cx, cy - starR, cx, cy + starR);
      }

      // Solid golden copper coin body + square center hole suddenly appearing at contact!
      this.fxGraphics.fillStyle(0xfacc15, 0.98 * fade);
      this.fxGraphics.fillCircle(cx, cy, coinR);
      this.fxGraphics.lineStyle(2.4, rimColor, 0.98 * fade);
      this.fxGraphics.strokeCircle(cx, cy, coinR);
      // Spinning specular glint across coin face
      const gx = Math.cos(spin) * coinR * 0.7;
      const gy = Math.sin(spin) * coinR * 0.7;
      this.fxGraphics.lineStyle(1.8, 0xffffff, 0.9 * fade);
      this.fxGraphics.lineBetween(cx - gx, cy - gy, cx + gx, cy + gy);
      // Classic square copper coin center hole
      const holeHalf = Math.max(2, 3 * popScale);
      this.fxGraphics.fillStyle(0x713f12, 0.95 * fade);
      this.fxGraphics.fillRect(cx - holeHalf, cy - holeHalf, holeHalf * 2, holeHalf * 2);
    }

    this.shurikenBursts = active;
  }

  private renderWeaponFsmPreview(
    fighter: FighterState,
    interpX: number,
    interpY: number,
    alpha: number,
  ): void {
    const tile = this.gameConfig.map.tileSizePx;
    const radiusPx = fighter.radius * tile;

    if (fighter.attackPhase === 'none' || fighter.attackWeaponId === null || fighter.attackDir === null) {
      // Subtle smooth radial cooldown indicator when movement is free but weapon is on post-recovery cooldown
      if (fighter.attackCooldownTicks > 0 && fighter.attackCooldownTotalTicks > 0) {
        const remainRatio = Math.max(
          0,
          Math.min(1, (fighter.attackCooldownTicks - alpha) / fighter.attackCooldownTotalTicks),
        );
        if (remainRatio > 0.01) {
          this.actorGraphics.lineStyle(2, 0x94a3b8, 0.55);
          this.actorGraphics.beginPath();
          this.actorGraphics.arc(
            interpX,
            interpY,
            radiusPx + 4,
            -Math.PI / 2,
            -Math.PI / 2 + Math.PI * 2 * remainRatio,
            false,
          );
          this.actorGraphics.strokePath();
        }
      }
      return;
    }

    const weapon = this.gameConfig.weapons[fighter.attackWeaponId];
    const frame = resolveWeaponAttackFrame(weapon, fighter.attackTick);
    const smoothProgress = Math.max(
      0,
      Math.min(1, (frame.phaseTick - 1 + alpha) / Math.max(1, frame.phaseTotalTicks)),
    );
    const originTile: TileCoord = {
      x: Math.floor(fighter.x),
      y: Math.floor(fighter.y),
    };
    const hitTiles = resolveWeaponHitTiles(originTile, fighter.attackDir, weapon, this.gameConfig.map);
    const dir = directionToUnitVector(fighter.attackDir);
    const baseAngle = Math.atan2(dir.y, dir.x);
    const isKatana = weapon.id === 'katana';

    if (frame.phase === 'startup') {
      // Smooth sub-tick interpolated startup preview so 60/144/240Hz displays stay fluid
      const ratio = smoothProgress;
      for (const cell of hitTiles.activeTiles) {
        const cx = cell.x * tile;
        const cy = cell.y * tile;
        this.previewGraphics.fillStyle(isKatana ? 0xa78bfa : 0x38bdf8, 0.08 + 0.08 * ratio);
        this.previewGraphics.fillRect(cx + 3, cy + 3, tile - 6, tile - 6);
        this.previewGraphics.lineStyle(1.5, isKatana ? 0xc4b5fd : 0x7dd3fc, 0.45 + 0.35 * ratio);
        this.previewGraphics.strokeRect(cx + 3, cy + 3, tile - 6, tile - 6);
      }
      for (const cell of hitTiles.blockedTiles) {
        const cx = cell.x * tile;
        const cy = cell.y * tile;
        this.previewGraphics.lineStyle(1.5, 0xf87171, 0.5);
        this.previewGraphics.strokeRect(cx + 4, cy + 4, tile - 8, tile - 8);
      }

      // Blue-white startup glint (Kunai quick cross glint on front edge; Katana wind-up pull arc)
      const glintDist = isKatana ? radiusPx + 4 : tile * 0.5;
      const glintX = interpX + dir.x * glintDist;
      const glintY = interpY + dir.y * glintDist;
      const sparkLen = (isKatana ? 13 : 10) * (0.65 + 0.35 * ratio);

      this.fxGraphics.lineStyle(2.5, 0x38bdf8, 0.9);
      this.fxGraphics.strokeCircle(glintX, glintY, 4 + ratio * 5);
      this.fxGraphics.lineStyle(2.5, 0xe0f2fe, 1);
      this.fxGraphics.lineBetween(glintX - sparkLen, glintY, glintX + sparkLen, glintY);
      this.fxGraphics.lineBetween(glintX, glintY - sparkLen, glintX, glintY + sparkLen);

      if (isKatana) {
        // Katana draw-back wind-up telegraph arc
        this.fxGraphics.lineStyle(3, 0x93c5fd, 0.85);
        this.fxGraphics.beginPath();
        this.fxGraphics.arc(
          interpX,
          interpY,
          radiusPx + 9,
          baseAngle - 1.15,
          baseAngle - 1.15 + 0.9 * ratio,
          false,
        );
        this.fxGraphics.strokePath();
      }

      this.actorGraphics.lineStyle(3, 0x7dd3fc, 0.9);
      this.actorGraphics.beginPath();
      this.actorGraphics.arc(
        interpX,
        interpY,
        radiusPx + 6,
        -Math.PI / 2,
        -Math.PI / 2 + Math.PI * 2 * ratio,
        false,
      );
      this.actorGraphics.strokePath();
    } else if (frame.phase === 'active') {
      // WYSIWYG 9-grid active tiles highlight (Kunai 1-tile vs Katana 3-tile cleave)
      const fade = 1 - smoothProgress * 0.28;
      const outerColor = isKatana ? 0xfbbf24 : 0x38bdf8;
      const coreColor = 0xfef9c3;

      for (const cell of hitTiles.activeTiles) {
        const cx = cell.x * tile;
        const cy = cell.y * tile;
        this.previewGraphics.fillStyle(outerColor, 0.28 * fade);
        this.previewGraphics.fillRect(cx + 2, cy + 2, tile - 4, tile - 4);
        this.previewGraphics.lineStyle(2.5, coreColor, 0.95 * fade);
        this.previewGraphics.strokeRect(cx + 2, cy + 2, tile - 4, tile - 4);
      }

      // Blocked '#' cover cells: dark-red mark + crisp wall-clank spark preview
      for (const cell of hitTiles.blockedTiles) {
        const cx = cell.x * tile;
        const cy = cell.y * tile;
        this.previewGraphics.fillStyle(0xef4444, 0.24 * fade);
        this.previewGraphics.fillRect(cx + 2, cy + 2, tile - 4, tile - 4);
        this.previewGraphics.lineStyle(2, 0xf87171, 0.9 * fade);
        this.previewGraphics.strokeRect(cx + 2, cy + 2, tile - 4, tile - 4);

        // Spark at wall edge facing the attacker
        const sparkX = (cell.x + 0.5 - dir.x * 0.45) * tile;
        const sparkY = (cell.y + 0.5 - dir.y * 0.45) * tile;
        const sLen = 8 * fade;
        this.fxGraphics.lineStyle(2, 0xfde047, 0.95 * fade);
        this.fxGraphics.lineBetween(sparkX - sLen, sparkY - sLen, sparkX + sLen, sparkY + sLen);
        this.fxGraphics.lineBetween(sparkX + sLen, sparkY - sLen, sparkX - sLen, sparkY + sLen);
      }

      // Blade arc fitted tightly to the active 9-grid footprint (only rendered if >= 1 open cell)
      if (hitTiles.activeTiles.length > 0) {
        const arcRadius = isKatana ? tile * 1.32 : tile * 1.05;
        const spread = isKatana ? 0.92 : 0.42;
        const sweepEnd = baseAngle - spread + spread * 2 * Math.min(1, 0.45 + smoothProgress * 0.65);

        this.fxGraphics.lineStyle(isKatana ? 9 : 6, outerColor, 0.72 * fade);
        this.fxGraphics.beginPath();
        this.fxGraphics.arc(interpX, interpY, arcRadius, baseAngle - spread, sweepEnd, false);
        this.fxGraphics.strokePath();

        this.fxGraphics.lineStyle(isKatana ? 3.5 : 2.5, coreColor, 1 * fade);
        this.fxGraphics.beginPath();
        this.fxGraphics.arc(
          interpX,
          interpY,
          arcRadius + 2,
          baseAngle - spread * 0.92,
          Math.min(baseAngle + spread * 0.92, sweepEnd),
          false,
        );
        this.fxGraphics.strokePath();
      }
    } else if (frame.phase === 'recovery') {
      // Strictly NO solid slash arc during recovery (visuals stay 100% synced to active ticks!)
      const ratio = 1 - smoothProgress;
      const ringColor = fighter.attackStepCancelOpen ? 0x34d399 : 0x94a3b8;
      this.actorGraphics.lineStyle(2.5, ringColor, 0.45 + 0.4 * ratio);
      this.actorGraphics.strokeCircle(interpX, interpY, radiusPx + 5);
    }
  }

  private renderFighterTrail(fighter: FighterState, interpX: number, interpY: number, alpha: number): void {
    const tile = this.gameConfig.map.tileSizePx;
    const radiusPx = fighter.radius * tile;
    if (!fighter.isMoving || fighter.moveTargetX === null || fighter.moveTargetY === null) return;

    const isBounce = fighter.moveKind === 'bounce';
    const isStepCancel = fighter.moveKind === 'step_cancel';
    const targetTileX = Math.floor(fighter.moveTargetX);
    const targetTileY = Math.floor(fighter.moveTargetY);
    const txPx = fighter.moveTargetX * tile;
    const tyPx = fighter.moveTargetY * tile;

    const isInvulnDash = !isStepCancel && !isBounce && fighter.stepCancelPostInvulnTicks > 0;
    const isItemInvulnDash = isInvulnDash && fighter.stepCancelPostActionKind === 'item';
    const trailOuterColor = isItemInvulnDash
      ? 0xfbbf24
      : isInvulnDash
        ? 0x67e8f9
        : isStepCancel
          ? 0x818cf8
          : isBounce
            ? 0xfacc15
            : fighter.team === 'red'
              ? 0x38bdf8
              : 0x60a5fa;
    const trailCoreColor = isItemInvulnDash
      ? 0xfef3c7
      : isInvulnDash
        ? 0xffffff
        : isStepCancel
          ? 0x67e8f9
          : isBounce
            ? 0xfef9c3
            : fighter.team === 'red'
              ? 0xf97316
              : 0x38bdf8;

    this.previewGraphics.fillStyle(trailOuterColor, isStepCancel ? 0.26 : isBounce ? 0.2 : 0.22);
    this.previewGraphics.fillRect(targetTileX * tile + 2, targetTileY * tile + 2, tile - 4, tile - 4);
    this.previewGraphics.lineStyle(2, trailOuterColor, 0.9);
    this.previewGraphics.strokeRect(targetTileX * tile + 2, targetTileY * tile + 2, tile - 4, tile - 4);

    if (fighter.moveStartX !== null && fighter.moveStartY !== null) {
      const sxPx = fighter.moveStartX * tile;
      const syPx = fighter.moveStartY * tile;
      const fadeRatio =
        fighter.moveDurationTicks > 0
          ? Math.max(0.15, 1 - (fighter.moveElapsedTicks - 1 + alpha) / fighter.moveDurationTicks)
          : 0.5;
      const tailX = sxPx + (interpX - sxPx) * (1 - fadeRatio);
      const tailY = syPx + (interpY - syPx) * (1 - fadeRatio);
      this.previewGraphics.lineStyle(radiusPx * 1.15, trailOuterColor, (isStepCancel ? 0.45 : 0.35) * fadeRatio);
      this.previewGraphics.lineBetween(tailX, tailY, interpX, interpY);
      this.previewGraphics.lineStyle(4, trailCoreColor, 0.85 * fadeRatio);
      this.previewGraphics.lineBetween(tailX, tailY, interpX, interpY);

      // Phantom double afterimages during Stage 3 忍走 immune glide
      if (isStepCancel) {
        for (const frac of [0.35, 0.68]) {
          const gx = tailX + (interpX - tailX) * frac;
          const gy = tailY + (interpY - tailY) * frac;
          this.previewGraphics.fillStyle(0xa78bfa, 0.28 * frac * fadeRatio);
          this.previewGraphics.fillCircle(gx, gy, radiusPx * 0.92);
          this.previewGraphics.lineStyle(1.5, 0x67e8f9, 0.65 * frac * fadeRatio);
          this.previewGraphics.strokeCircle(gx, gy, radiusPx * 0.92);
        }
      }
    }

    this.previewGraphics.lineStyle(1.5, trailOuterColor, 0.45);
    this.previewGraphics.lineBetween(interpX, interpY, txPx, tyPx);
  }

  private getOrCreateFighterTagLabel(fighter: FighterState): Phaser.GameObjects.Text {
    let label = this.fighterTagLabels.get(fighter.id);
    if (!label) {
      const isRed = fighter.team === 'red';
      label = this.add
        .text(0, 0, '', {
          fontSize: '11px',
          fontStyle: 'bold',
          color: isRed ? '#fecdd3' : '#bfdbfe',
          backgroundColor: isRed ? '#881337e6' : '#1e3a8ae6',
          padding: { x: 5, y: 2 },
        })
        .setOrigin(0.5, 1)
        .setDepth(26)
        .setVisible(false);
      this.fighterTagLabels.set(fighter.id, label);
    }
    return label;
  }

  private renderOtherFighter(other: FighterState, alpha: number): void {
    const tile = this.gameConfig.map.tileSizePx;
    const tagLabel = this.getOrCreateFighterTagLabel(other);
    if (other.respawnTicks > 0) {
      tagLabel.setVisible(false);
      return;
    }

    const rawInterpX = (other.prevX + (other.x - other.prevX) * alpha) * tile;
    const rawInterpY = (other.prevY + (other.y - other.prevY) * alpha) * tile;
    const shake = this.getHitShakeOffset(other.id);
    const interpX = rawInterpX + shake.dx;
    const interpY = rawInterpY + shake.dy;
    const radiusPx = other.radius * tile;
    const isRedTeam = other.team === 'red';

    this.renderFighterTrail(other, interpX, interpY, alpha);

    // Draw clear red-amber telegraph lane & countdown arc when sandbox Blue dummy is about to dash
    if (this.matchMode === 'sandbox' && other.id === DUMMY_BLUE_ID && this.blueTelegraph) {
      const totalTicks = Math.max(1, this.blueTelegraph.fireTick - this.blueTelegraph.startTick);
      const elapsedTicks = Math.max(0, this.world.getTick() - this.blueTelegraph.startTick);
      const progress = Math.min(1, elapsedTicks / totalTicks);

      for (const cell of this.blueTelegraph.pathTiles) {
        this.previewGraphics.fillStyle(0xf97316, 0.14 + 0.14 * progress);
        this.previewGraphics.fillRect(cell.x * tile + 3, cell.y * tile + 3, tile - 6, tile - 6);
        this.previewGraphics.lineStyle(1.5, 0xfb923c, 0.75);
        this.previewGraphics.strokeRect(cell.x * tile + 3, cell.y * tile + 3, tile - 6, tile - 6);
      }

      this.actorGraphics.lineStyle(3.5, 0xf97316, 0.95);
      this.actorGraphics.beginPath();
      this.actorGraphics.arc(
        interpX,
        interpY,
        radiusPx + 8,
        -Math.PI / 2,
        -Math.PI / 2 + Math.PI * 2 * progress,
        false,
      );
      this.actorGraphics.strokePath();
    }

    // Status rings: step-cancel transit, invulnerability, charging, stagger
    if (other.stepCancelPhase === 'transit') {
      this.actorGraphics.lineStyle(3, 0x818cf8, 0.95);
      this.actorGraphics.strokeCircle(interpX, interpY, radiusPx + 5);
    } else if (other.invulnerableTicks > 0) {
      const blink = 0.45 + 0.55 * Math.sin(this.lastTimeMs * 0.03);
      this.actorGraphics.lineStyle(3, 0x67e8f9, blink);
      this.actorGraphics.strokeCircle(interpX, interpY, radiusPx + 5);
    } else if (other.chargePhase === 'charging') {
      const pulse = 0.55 + 0.45 * Math.sin(this.lastTimeMs * 0.018);
      this.actorGraphics.fillStyle(0xf59e0b, 0.16 * pulse);
      this.actorGraphics.fillCircle(interpX, interpY, radiusPx + 8);
      this.actorGraphics.lineStyle(2.5, 0xfbbf24, 0.9);
      this.actorGraphics.strokeCircle(interpX, interpY, radiusPx + 5);
    } else if (other.staggerTicks > 0) {
      const isIntercept = other.staggerReason === 'intercept';
      const isMisfire = other.staggerReason === 'misfire';
      const maxStagger = isIntercept
        ? this.gameConfig.balance.weaponCombat.interceptStaggerTicks
        : isMisfire
          ? this.gameConfig.skills.coinShuriken.misfireStaggerTicks
          : this.gameConfig.balance.charge.breakStaggerTicks;
      const staggerRatio = Math.max(0, Math.min(1, other.staggerTicks / Math.max(1, maxStagger)));
      const ringColor = isIntercept ? 0x22d3ee : isMisfire ? 0xf97316 : 0xf87171;
      this.actorGraphics.lineStyle(3, ringColor, 0.95);
      this.actorGraphics.strokeCircle(interpX, interpY, radiusPx + 5);
      const sBarW = 38;
      const sBarX = interpX - sBarW / 2;
      const sBarY = interpY - radiusPx - 14;
      this.actorGraphics.fillStyle(0x020617, 0.9);
      this.actorGraphics.fillRect(sBarX - 1, sBarY - 1, sBarW + 2, 6);
      this.actorGraphics.fillStyle(ringColor, 1);
      this.actorGraphics.fillRect(sBarX, sBarY, Math.round(sBarW * staggerRatio), 4);
    }

    const isFlashingHit = this.lastTimeMs < (this.hitFlashUntilById.get(other.id) ?? 0);
    const isGhostTransit = other.stepCancelPhase === 'transit';
    const bodyColor = isFlashingHit
      ? 0xfef08a
      : isGhostTransit
        ? 0x6366f1
        : isRedTeam
          ? other.moveKind === 'bounce'
            ? 0xfda4af
            : other.isMoving
              ? 0xfb7185
              : 0xe11d48
          : other.moveKind === 'bounce'
            ? 0x93c5fd
            : other.isMoving
              ? 0x0ea5e9
              : 0x3b82f6;
    const rimColor = isRedTeam ? 0xfecdd3 : 0xeff6ff;
    this.actorGraphics.fillStyle(bodyColor, isGhostTransit ? 0.65 : 0.95);
    this.actorGraphics.fillCircle(interpX, interpY, radiusPx);
    this.actorGraphics.lineStyle(2, rimColor, 1);
    this.actorGraphics.strokeCircle(interpX, interpY, radiusPx);

    // Facing chevron
    const dir = directionToUnitVector(other.facing);
    const perpX = -dir.y;
    const perpY = dir.x;
    const tipX = interpX + dir.x * (radiusPx + 8);
    const tipY = interpY + dir.y * (radiusPx + 8);
    const baseX = interpX + dir.x * (radiusPx * 0.55);
    const baseY = interpY + dir.y * (radiusPx * 0.55);
    this.actorGraphics.fillStyle(isRedTeam ? 0xffe4e6 : 0xe0f2fe, 1);
    this.actorGraphics.fillTriangle(
      tipX,
      tipY,
      baseX + perpX * 6,
      baseY + perpY * 6,
      baseX - perpX * 6,
      baseY - perpY * 6,
    );

    // Compact dual HP + SP bars directly under fighter
    const barW = 38;
    const barX = interpX - barW / 2;
    const hpBarY = interpY + radiusPx + 5;
    const spBarY = hpBarY + 6;
    const hpRatio = Math.max(0, Math.min(1, other.hp / this.gameConfig.balance.fighter.maxHp));
    const spRatio = Math.max(0, Math.min(1, other.sp / this.gameConfig.balance.fighter.maxSp));

    this.actorGraphics.fillStyle(0x020617, 0.9);
    this.actorGraphics.fillRect(barX - 1, hpBarY - 1, barW + 2, 11);
    if (hpRatio > 0) {
      const hpColor = hpRatio > 0.5 ? 0x22c55e : hpRatio > 0.25 ? 0xf59e0b : 0xef4444;
      this.actorGraphics.fillStyle(hpColor, 1);
      this.actorGraphics.fillRect(barX, hpBarY, Math.round(barW * hpRatio), 4);
    }
    if (spRatio > 0) {
      this.actorGraphics.fillStyle(0x38bdf8, 1);
      this.actorGraphics.fillRect(barX, spBarY, Math.round(barW * spRatio), 3);
    }

    const invulnTag = other.invulnerableTicks > 0 ? ' 無敵' : '';
    const staggerTag =
      other.staggerTicks > 0
        ? other.staggerReason === 'intercept'
          ? ` 攔${other.staggerTicks}T`
          : other.staggerReason === 'misfire'
            ? ` 爆${other.staggerTicks}T`
            : ` 破${other.staggerTicks}T`
        : '';
    const chargeTag = other.chargePhase === 'charging' ? ' 集氣' : '';
    const shurikenTag =
      other.skillCastId === 'coinShuriken'
        ? other.skillCastPhase === 'startup'
          ? ' 拿鏢'
          : other.skillCastPhase === 'holding'
            ? ' 持鏢!'
            : ''
        : '';

    const botTelemetry = this.botManager.getTelemetry(other.id);
    if (this.matchMode === 'tdm_3v3') {
      const shortName = this.fighterSideLabel(other.id);
      const wShort = other.weaponId === 'katana' ? '太' : '苦';
      const aiNote =
        this.debugController.isEnabled() && botTelemetry
          ? `|${formatBotStateLabelZh(botTelemetry.state)}`
          : '';
      tagLabel
        .setText(`${shortName}·${wShort}${aiNote} ${Math.round(other.hp)}${staggerTag}${chargeTag}${shurikenTag}${invulnTag}`)
        .setPosition(interpX, interpY - radiusPx - (other.staggerTicks > 0 ? 18 : 6))
        .setVisible(true);
    } else {
      const lockTag = this.dummyFacingLock ? ' 背對' : '';
      const botStateTag =
        botDifficultyFromMode(this.sparringMode) !== null && botTelemetry
          ? `|${formatBotStateLabelZh(botTelemetry.state)}`
          : '';
      tagLabel
        .setText(`藍忍[${sparringModeLabel(this.sparringMode)}${botStateTag}] ${Math.round(other.hp)}HP${staggerTag}${chargeTag}${shurikenTag}${invulnTag}${lockTag}`)
        .setPosition(interpX, interpY - radiusPx - (other.staggerTicks > 0 ? 18 : 6))
        .setVisible(true);
    }
  }

  private renderEffects(): void {
    const now = this.lastTimeMs;
    this.fxGraphics.clear();

    const activeRings: VisualRingEffect[] = [];
    for (const fx of this.ringEffects) {
      const elapsed = now - fx.startMs;
      if (elapsed >= fx.durationMs) continue;
      activeRings.push(fx);

      const t = Math.max(0, Math.min(1, elapsed / fx.durationMs));
      const radius = fx.startRadiusPx + (fx.endRadiusPx - fx.startRadiusPx) * (1 - (1 - t) * (1 - t));
      const alpha = 1 - t;
      this.fxGraphics.lineStyle(fx.lineWidth, fx.color, alpha);
      this.fxGraphics.strokeCircle(fx.xPx, fx.yPx, radius);

      if (fx.kind === 'clash' || fx.kind === 'intercept' || fx.kind === 'backstab') {
        // 4 diagonal spark rays on head-on clash / intercept / backstab
        const inner = radius * 0.55;
        const outer = radius * 1.25;
        const diag = Math.SQRT1_2;
        const rayColor =
          fx.kind === 'intercept' ? 0xa5f3fc : fx.kind === 'backstab' ? 0xfdba74 : 0xfef9c3;
        this.fxGraphics.lineStyle(2, rayColor, alpha);
        this.fxGraphics.lineBetween(fx.xPx - inner * diag, fx.yPx - inner * diag, fx.xPx - outer * diag, fx.yPx - outer * diag);
        this.fxGraphics.lineBetween(fx.xPx + inner * diag, fx.yPx - inner * diag, fx.xPx + outer * diag, fx.yPx - outer * diag);
        this.fxGraphics.lineBetween(fx.xPx - inner * diag, fx.yPx + inner * diag, fx.xPx - outer * diag, fx.yPx + outer * diag);
        this.fxGraphics.lineBetween(fx.xPx + inner * diag, fx.yPx + inner * diag, fx.xPx + outer * diag, fx.yPx + outer * diag);
      }
    }
    this.ringEffects = activeRings;

    // Render wall-clank spark bursts (weapon_wall_hit)
    const activeWallSparks: WallSparkBurst[] = [];
    for (const burst of this.wallSparks) {
      const elapsed = now - burst.startMs;
      if (elapsed >= burst.durationMs) continue;
      activeWallSparks.push(burst);

      const t = Math.max(0, Math.min(1, elapsed / burst.durationMs));
      const easeOut = 1 - (1 - t) * (1 - t);
      const fade = 1 - t;

      // Crisp metallic flash at contact point during initial 45%
      if (t < 0.45) {
        const coreAlpha = (1 - t / 0.45) * 0.95;
        this.fxGraphics.fillStyle(0xfef9c3, coreAlpha);
        this.fxGraphics.fillCircle(burst.xPx, burst.yPx, 5 * (1 - t));
      }

      for (let i = 0; i < burst.angles.length; i += 1) {
        const ang = burst.angles[i]!;
        const maxLen = burst.lengths[i] ?? 14;
        const innerDist = easeOut * maxLen * 0.65;
        const outerDist = innerDist + maxLen * (0.55 + 0.45 * (1 - t));
        const sx = burst.xPx + Math.cos(ang) * innerDist;
        const sy = burst.yPx + Math.sin(ang) * innerDist;
        const ex = burst.xPx + Math.cos(ang) * outerDist;
        const ey = burst.yPx + Math.sin(ang) * outerDist;

        this.fxGraphics.lineStyle(2.5, 0xf97316, 0.85 * fade);
        this.fxGraphics.lineBetween(sx, sy, ex, ey);
        this.fxGraphics.lineStyle(1.4, 0xfef08a, 1 * fade);
        this.fxGraphics.lineBetween(sx, sy, (sx + ex) * 0.5, (sy + ey) * 0.5);
      }
    }
    this.wallSparks = activeWallSparks;

    // Render brief Hit-Stop frozen blade flash ghost (purely visual, 30Hz sim keeps ticking)
    if (this.hitStopSlashGhost && now < this.hitStopSlashGhost.untilMs) {
      const ghost = this.hitStopSlashGhost;
      const tilePx = this.gameConfig.map.tileSizePx;
      const isKatana = ghost.weaponId === 'katana';
      const dirVec = directionToUnitVector(ghost.dir);
      const baseAngle = Math.atan2(dirVec.y, dirVec.x);
      const arcRadius = isKatana ? tilePx * 1.32 : tilePx * 1.05;
      const spread = isKatana ? 0.92 : 0.42;

      this.fxGraphics.lineStyle(isKatana ? 8 : 5.5, isKatana ? 0xfbbf24 : 0x38bdf8, 0.6);
      this.fxGraphics.beginPath();
      this.fxGraphics.arc(ghost.xPx, ghost.yPx, arcRadius, baseAngle - spread, baseAngle + spread, false);
      this.fxGraphics.strokePath();

      this.fxGraphics.lineStyle(3, 0xffffff, 0.95);
      this.fxGraphics.beginPath();
      this.fxGraphics.arc(
        ghost.xPx,
        ghost.yPx,
        arcRadius + 2,
        baseAngle - spread * 0.9,
        baseAngle + spread * 0.9,
        false,
      );
      this.fxGraphics.strokePath();
    } else {
      this.hitStopSlashGhost = null;
    }

    // Animate classic '!' / '!!' impact marks (snappy pop-in then crisp fade)
    const activeMarks: ImpactMarkEffect[] = [];
    for (const mark of this.impactMarks) {
      const elapsed = now - mark.startMs;
      if (elapsed >= mark.durationMs) {
        mark.textObj.destroy();
        continue;
      }
      activeMarks.push(mark);
      const t = Math.max(0, Math.min(1, elapsed / mark.durationMs));
      const popScale = t < 0.22 ? 0.65 + (t / 0.22) * 0.65 : 1.3 - (t - 0.22) * 0.35;
      const fade = t < 0.6 ? 1 : 1 - (t - 0.6) / 0.4;
      mark.textObj
        .setPosition(mark.originX, mark.originY - t * 18)
        .setScale(popScale)
        .setAlpha(Math.max(0, fade));
    }
    this.impactMarks = activeMarks;

    const activeBanners: FloatingBannerEffect[] = [];
    for (const banner of this.floatingBanners) {
      const elapsed = now - banner.startMs;
      if (elapsed >= banner.durationMs) {
        banner.textObj.destroy();
        continue;
      }
      activeBanners.push(banner);
      const t = Math.max(0, Math.min(1, elapsed / banner.durationMs));
      banner.textObj
        .setPosition(banner.originX, banner.originY - t * 28)
        .setAlpha(1 - t * 0.7);
    }
    this.floatingBanners = activeBanners;
  }

  private renderFrame(simHz: number, renderFps: number, alpha: number): void {
    const tile = this.gameConfig.map.tileSizePx;
    const allFighters = this.world.getFighters();
    const player = allFighters.find((f) => f.id === this.localPlayerId);
    const otherFighters = allFighters.filter((f) => f.id !== this.localPlayerId);
    const teamKills = this.world.getTeamKills();
    const matchState = this.world.getMatchState();
    const pointer = this.inputMapper.getPointerWorldPosition();
    const startRadiusTiles = this.inputMapper.getDragStartRadiusTiles();
    const deadzoneTiles = this.inputMapper.getDragDeadzoneTiles();
    const debugEnabled = this.debugController.isEnabled();

    this.previewGraphics.clear();
    this.actorGraphics.clear();
    this.deadzoneLabel.setVisible(false);
    this.targetDistanceLabel.setVisible(false);
    this.localSelfTagLabel.setVisible(false);

    // Render-only Hit-Stop freezes visual interpolation alpha briefly without pausing 30Hz simulation
    const renderAlpha = this.lastTimeMs < this.hitStopUntilMs ? this.hitStopFrozenAlpha : alpha;

    // Render all non-local fighters (5 Bots in 3v3 TDM, or 1 Blue sparring dummy in 1v1 Sandbox)
    const seenOtherIds = new Set<string>();
    for (const other of otherFighters) {
      seenOtherIds.add(other.id);
      this.renderOtherFighter(other, renderAlpha);
    }
    for (const [id, label] of this.fighterTagLabels.entries()) {
      if (!seenOtherIds.has(id)) {
        label.destroy();
        this.fighterTagLabels.delete(id);
      }
    }

    const dragPreview =
      player &&
      !player.isMoving &&
      player.staggerTicks === 0 &&
      player.respawnTicks === 0
        ? this.inputMapper.getDragPreview(
            player.x,
            player.y,
            player.facing,
            this.getMovePreviewBudget(player),
          )
        : null;
    const queuedMove =
      player &&
      (player.attackPhase !== 'none' ||
        player.skillCastPhase !== 'none' ||
        player.stepCancelPhase === 'link_gap')
        ? (player.stepCancelTarget ?? this.inputMapper.getQueuedMoveCommand())
        : null;

    if (player && player.respawnTicks === 0) {
      const playerShake = this.getHitShakeOffset(this.localPlayerId);
      const interpX = (player.prevX + (player.x - player.prevX) * renderAlpha) * tile + playerShake.dx;
      const interpY = (player.prevY + (player.y - player.prevY) * renderAlpha) * tile + playerShake.dy;
      const radiusPx = player.radius * tile;
      const startRadiusPx = startRadiusTiles * tile;
      const deadzonePx = deadzoneTiles * tile;

      // 1. Committed locked dash or clash bounce trail
      this.renderFighterTrail(player, interpX, interpY, renderAlpha);

      // 2. Live 4-way cardinal grid drag preview (before release)
      if (dragPreview && !dragPreview.inDeadzone && dragPreview.targetTile !== null) {
        for (let i = 0; i < dragPreview.pathTiles.length; i += 1) {
          const cell = dragPreview.pathTiles[i];
          if (!cell) continue;
          const isFinal = i === dragPreview.pathTiles.length - 1;
          const tileColor = isFinal && dragPreview.spTruncated ? 0xf59e0b : 0x38bdf8;
          const borderColor = isFinal && dragPreview.spTruncated ? 0xfcd34d : isFinal ? 0x7dd3fc : 0x38bdf8;
          this.previewGraphics.fillStyle(tileColor, isFinal ? 0.36 : 0.18);
          this.previewGraphics.fillRect(cell.x * tile + 2, cell.y * tile + 2, tile - 4, tile - 4);
          this.previewGraphics.lineStyle(isFinal ? 2.5 : 1.5, borderColor, isFinal ? 1 : 0.7);
          this.previewGraphics.strokeRect(cell.x * tile + 2, cell.y * tile + 2, tile - 4, tile - 4);
        }

        const targetCenterX = (dragPreview.targetTile.x + 0.5) * tile;
        const targetCenterY = (dragPreview.targetTile.y + 0.5) * tile;

        const lineColor = dragPreview.spTruncated ? 0xfcd34d : 0x7dd3fc;
        this.previewGraphics.lineStyle(2.5, lineColor, 0.9);
        this.previewGraphics.lineBetween(interpX, interpY, targetCenterX, targetCenterY);
        this.previewGraphics.fillStyle(dragPreview.spTruncated ? 0xfef08a : 0xe0f2fe, 0.95);
        this.previewGraphics.fillCircle(targetCenterX, targetCenterY, 4.5);

        if (pointer !== null) {
          this.previewGraphics.lineStyle(1, 0x94a3b8, 0.45);
          this.previewGraphics.lineBetween(pointer.x * tile, pointer.y * tile, targetCenterX, targetCenterY);
        }

        const steps = dragPreview.pathTiles.length;
        const costLabel =
          player.infiniteSpTicks > 0
            ? '神水0SP'
            : `-${Math.round(dragPreview.estimatedSpCost)} SP`;
        const suffix = dragPreview.blocked
          ? ' · 掩體截斷'
          : dragPreview.spTruncated
            ? player.infiniteSpTicks > 0
              ? ' · 神水SP距上限'
              : ' · 技上限'
            : '';
        const preDragTag =
          player.stepCancelPostInvulnTicks > 0
            ? ` · 無敵折角衝撞(餘${player.stepCancelPostMovesLeft}折)`
            : player.stepCancelPhase === 'link_gap'
              ? player.stepCancelReturnToOrigin ||
                (player.queuedSecondAction?.kind === 'skill' &&
                  player.queuedSecondAction.skillId === 'coinShuriken')
                ? ' · 錢鏢忍走(彈回原地)'
                : ' · 忍走！'
              : player.attackPhase !== 'none'
                ? ' · 收刀即衝'
                : '';
        this.targetDistanceLabel
          .setText(`${directionArrowSymbol(dragPreview.direction)} ${steps} 格 (${costLabel}${suffix}${preDragTag})`)
          .setColor(dragPreview.spTruncated ? '#fef08a' : '#e0f2fe')
          .setBackgroundColor(dragPreview.spTruncated ? '#78350fe6' : '#0c4a6ee6')
          .setPosition(targetCenterX, dragPreview.targetTile.y * tile - 4)
          .setVisible(true);
      } else if (queuedMove !== null) {
        // Queued dash released during attack recovery -> fires automatically on recovery completion tick
        const qx = (queuedMove.x + 0.5) * tile;
        const qy = (queuedMove.y + 0.5) * tile;
        this.previewGraphics.fillStyle(0x34d399, 0.28);
        this.previewGraphics.fillRect(queuedMove.x * tile + 2, queuedMove.y * tile + 2, tile - 4, tile - 4);
        this.previewGraphics.lineStyle(2.5, 0x6ee7b7, 0.95);
        this.previewGraphics.strokeRect(queuedMove.x * tile + 2, queuedMove.y * tile + 2, tile - 4, tile - 4);
        this.previewGraphics.lineStyle(2, 0x6ee7b7, 0.8);
        this.previewGraphics.lineBetween(interpX, interpY, qx, qy);
      }

      // 2a. Out-of-SP warning when dragging outside deadzone with 0 reachable tiles
      if (dragPreview && !dragPreview.inDeadzone && dragPreview.spInsufficient) {
        this.previewGraphics.lineStyle(2.5, 0xef4444, 0.95);
        this.previewGraphics.strokeCircle(interpX, interpY, radiusPx + 7);
        this.targetDistanceLabel
          .setText('技不足 · 請於死區長按集氣（或 [Shift+R] 重置）')
          .setColor('#fecaca')
          .setBackgroundColor('#7f1d1df0')
          .setPosition(interpX, interpY - startRadiusPx - 8)
          .setVisible(true);
      }

      // 2b. Red blocked-tile marker when 4-way drag hits a '#' cover or outer wall
      if (dragPreview && !dragPreview.inDeadzone && dragPreview.blocked && dragPreview.blockedTile !== null) {
        const bx = dragPreview.blockedTile.x * tile;
        const by = dragPreview.blockedTile.y * tile;
        this.previewGraphics.fillStyle(0xef4444, 0.28);
        this.previewGraphics.fillRect(bx + 2, by + 2, tile - 4, tile - 4);
        this.previewGraphics.lineStyle(2, 0xf87171, 0.95);
        this.previewGraphics.strokeRect(bx + 2, by + 2, tile - 4, tile - 4);
        const pad = 12;
        this.previewGraphics.lineStyle(2, 0xfca5a5, 0.9);
        this.previewGraphics.lineBetween(bx + pad, by + pad, bx + tile - pad, by + tile - pad);
        this.previewGraphics.lineBetween(bx + tile - pad, by + pad, bx + pad, by + tile - pad);

        if (dragPreview.targetTile === null && !dragPreview.spInsufficient) {
          this.targetDistanceLabel
            .setText('掩體阻擋')
            .setColor('#fecaca')
            .setBackgroundColor('#7f1d1de6')
            .setPosition(bx + tile * 0.5, by - 4)
            .setVisible(true);
        }
      }

      // 3. Generous drag-start ring (1.0 tile), deadzone ring (0.5 tile), charge aura & stagger lock
      const chargeCfg = this.gameConfig.balance.charge;
      if (player.staggerTicks > 0) {
        const isIntercept = player.staggerReason === 'intercept';
        const isMisfire = player.staggerReason === 'misfire';
        const maxStagger = isIntercept
          ? this.gameConfig.balance.weaponCombat.interceptStaggerTicks
          : isMisfire
            ? this.gameConfig.skills.coinShuriken.misfireStaggerTicks
            : chargeCfg.breakStaggerTicks;
        const staggerRatio = Math.max(0, Math.min(1, player.staggerTicks / Math.max(1, maxStagger)));
        const staggerColor = isIntercept ? 0x22d3ee : isMisfire ? 0xf97316 : 0xef4444;
        const flash = 0.55 + 0.45 * Math.sin(this.lastTimeMs * 0.032);
        this.actorGraphics.fillStyle(staggerColor, 0.2 * flash);
        this.actorGraphics.fillCircle(interpX, interpY, deadzonePx + 6);
        this.actorGraphics.lineStyle(3, isIntercept ? 0x67e8f9 : isMisfire ? 0xfb923c : 0xf87171, 0.95);
        this.actorGraphics.strokeCircle(interpX, interpY, deadzonePx + 4 + (1 - staggerRatio) * 6);

        const barW = 44;
        const barH = 5;
        const barX = interpX - barW / 2;
        const barY = interpY - radiusPx - 16;
        this.actorGraphics.fillStyle(0x020617, 0.9);
        this.actorGraphics.fillRect(barX - 1, barY - 1, barW + 2, barH + 2);
        this.actorGraphics.fillStyle(staggerColor, 1);
        this.actorGraphics.fillRect(barX, barY, Math.round(barW * staggerRatio), barH);

        this.deadzoneLabel
          .setText(
            isIntercept
              ? `攔截僵直！操作鎖定 (${player.staggerTicks}T)`
              : isMisfire
                ? `失手自爆！操作鎖定 (${player.staggerTicks}T)`
                : `破氣硬直！操作鎖定 (${player.staggerTicks}T)`,
          )
          .setColor(isIntercept ? '#cffafe' : isMisfire ? '#fef08a' : '#fecaca')
          .setBackgroundColor(isIntercept ? '#155e75f0' : isMisfire ? '#9a3412f5' : '#991b1bf0')
          .setPosition(interpX, barY - 4)
          .setVisible(true);
      } else if (!player.isMoving) {
        if (!debugEnabled) {
          const dragAllowedNow =
            player.skillCastPhase === 'none' &&
            player.itemCastPhase === 'none' &&
            player.stepCancelPhase !== 'landing_gap' &&
            !(player.attackPhase !== 'none' && player.queuedSecondAction !== null);
          const inStartRing = dragAllowedNow && this.inputMapper.isPointerInStartRadius(player.x, player.y);
          if (this.inputMapper.isDragArmed()) {
            this.actorGraphics.lineStyle(1.5, 0x38bdf8, 0.55);
            this.actorGraphics.strokeCircle(interpX, interpY, startRadiusPx);
          } else if (inStartRing) {
            const ringColor = player.stepCancelPhase === 'link_gap' ? 0xe879f9 : 0x38bdf8;
            this.actorGraphics.fillStyle(ringColor, 0.14);
            this.actorGraphics.fillCircle(interpX, interpY, startRadiusPx);
            this.actorGraphics.lineStyle(2, ringColor, 0.9);
            this.actorGraphics.strokeCircle(interpX, interpY, startRadiusPx);
          } else if (dragAllowedNow) {
            this.actorGraphics.lineStyle(1, 0x94a3b8, 0.3);
            this.actorGraphics.strokeCircle(interpX, interpY, startRadiusPx);
          }
        }

        if (player.chargePhase === 'charging') {
          const wave = (this.lastTimeMs * 0.004) % 1;
          const pulse = 0.6 + 0.4 * Math.sin(this.lastTimeMs * 0.018);
          this.actorGraphics.fillStyle(0xf59e0b, 0.2 * pulse);
          this.actorGraphics.fillCircle(interpX, interpY, deadzonePx + 6);
          this.actorGraphics.lineStyle(3, 0xfbbf24, 0.95);
          this.actorGraphics.strokeCircle(interpX, interpY, radiusPx + 5 + wave * 12);
          this.actorGraphics.lineStyle(2, 0x38bdf8, 0.85 * (1 - wave * 0.5));
          this.actorGraphics.strokeCircle(interpX, interpY, deadzonePx + 8 - wave * 10);

          this.deadzoneLabel
            .setText(`集氣中 +${chargeCfg.spRegenPerSec}技/s（[F9] 測破氣）`)
            .setColor('#fef3c7')
            .setBackgroundColor('#78350ff0')
            .setPosition(interpX, interpY - startRadiusPx - 6)
            .setVisible(true);
        } else if (player.chargePhase === 'startup') {
          const ratio = Math.min(1, player.chargeHoldTicks / chargeCfg.startupTicks);
          if (!debugEnabled) {
            this.actorGraphics.fillStyle(0xf59e0b, 0.18);
            this.actorGraphics.fillCircle(interpX, interpY, deadzonePx + 2);
          }
          this.actorGraphics.lineStyle(3.5, 0xfde047, 0.95);
          this.actorGraphics.beginPath();
          this.actorGraphics.arc(
            interpX,
            interpY,
            deadzonePx + 2,
            -Math.PI / 2,
            -Math.PI / 2 + Math.PI * 2 * ratio,
            false,
          );
          this.actorGraphics.strokePath();

          this.deadzoneLabel
            .setText(`聚氣起手 ${player.chargeHoldTicks}/${chargeCfg.startupTicks}T（放開取消）`)
            .setColor('#fef08a')
            .setBackgroundColor('#422006e6')
            .setPosition(interpX, interpY - startRadiusPx - 6)
            .setVisible(true);
        } else if (player.isHoldingDeadzone || dragPreview?.inDeadzone) {
          if (!debugEnabled) {
            this.actorGraphics.fillStyle(0xf59e0b, 0.24);
            this.actorGraphics.fillCircle(interpX, interpY, deadzonePx + 2);
            this.actorGraphics.lineStyle(2.5, 0xfbbf24, 0.95);
            this.actorGraphics.strokeCircle(interpX, interpY, deadzonePx + 2);
          }
          this.deadzoneLabel
            .setText('死區：放開取消 / 持續按住集氣')
            .setColor('#fef08a')
            .setBackgroundColor('#0f172ad9')
            .setPosition(interpX, interpY - startRadiusPx - 6)
            .setVisible(true);
        } else if (!debugEnabled) {
          this.actorGraphics.lineStyle(1, 0x94a3b8, 0.45);
          this.actorGraphics.strokeCircle(interpX, interpY, deadzonePx);
        }
      }

      // 4. Cursor reticle
      if (pointer !== null) {
        const px = pointer.x * tile;
        const py = pointer.y * tile;
        const reticleColor = this.inputMapper.isDragArmed() ? 0x7dd3fc : 0x38bdf8;
        this.actorGraphics.lineStyle(1.5, reticleColor, 0.8);
        this.actorGraphics.strokeCircle(px, py, this.inputMapper.isDragArmed() ? 6 : 4.5);
      }

      // 5. Ninja body
      if (player.stepCancelPhase === 'transit') {
        this.actorGraphics.lineStyle(3.5, 0x818cf8, 0.95);
        this.actorGraphics.strokeCircle(interpX, interpY, radiusPx + 6);
        this.actorGraphics.lineStyle(2, 0x67e8f9, 0.95);
        this.actorGraphics.strokeCircle(interpX, interpY, radiusPx + 3);
      } else if (player.stepCancelPhase === 'link_gap') {
        // Vivid shrinking arc for the exact 8T (267ms) Stage 2 drag window between Action 1 & Action 2
        const totalWin = Math.max(1, this.gameConfig.balance.stepCancel.windowTicks);
        const remainRatio = Math.max(0, Math.min(1, (player.stepCancelWindowTicks + 1) / totalWin));
        this.actorGraphics.lineStyle(3.5, 0xf59e0b, 0.98);
        this.actorGraphics.strokeCircle(interpX, interpY, radiusPx + 5);
        this.actorGraphics.lineStyle(4, 0xe879f9, 0.95);
        this.actorGraphics.beginPath();
        this.actorGraphics.arc(
          interpX,
          interpY,
          radiusPx + 10,
          -Math.PI / 2,
          -Math.PI / 2 + Math.PI * 2 * remainRatio,
          false,
        );
        this.actorGraphics.strokePath();
        if (!dragPreview) {
          this.deadzoneLabel
            .setText(`忍走空檔！拖曳放開 (${player.stepCancelWindowTicks + 1}T)`)
            .setColor('#fae8ff')
            .setBackgroundColor('#581c87f2')
            .setPosition(interpX, interpY - startRadiusPx - 6)
            .setVisible(true);
        }
      } else if (player.stepCancelPhase === 'landing_gap') {
        this.actorGraphics.lineStyle(3, 0xf59e0b, 0.95);
        this.actorGraphics.strokeCircle(interpX, interpY, radiusPx + 5);
      } else if (player.invulnerableTicks > 0) {
        const blink = 0.45 + 0.55 * Math.sin(this.lastTimeMs * 0.03);
        this.actorGraphics.lineStyle(3, 0x67e8f9, blink);
        this.actorGraphics.strokeCircle(interpX, interpY, radiusPx + 5);
      } else if (player.staggerTicks > 0) {
        this.actorGraphics.lineStyle(3, 0xf87171, 0.95);
        this.actorGraphics.strokeCircle(interpX, interpY, radiusPx + 4);
      } else if (player.chargePhase === 'charging') {
        this.actorGraphics.lineStyle(3, 0xfbbf24, 0.95);
        this.actorGraphics.strokeCircle(interpX, interpY, radiusPx + 4);
      } else if (player.infiniteSpTicks > 0) {
        this.actorGraphics.lineStyle(3, 0x22d3ee, 0.8);
        this.actorGraphics.strokeCircle(interpX, interpY, radiusPx + 4);
      } else if (player.lowSpWarning) {
        const pulse = 0.45 + 0.55 * Math.sin(this.lastTimeMs * 0.015);
        this.actorGraphics.lineStyle(2.5, 0xef4444, pulse);
        this.actorGraphics.strokeCircle(interpX, interpY, radiusPx + 4);
      }
      if (player.queuedSecondAction !== null && player.stepCancelPhase !== 'transit') {
        const qPulse = 0.55 + 0.45 * Math.sin(this.lastTimeMs * 0.024);
        this.actorGraphics.lineStyle(2.5, 0xe879f9, qPulse);
        this.actorGraphics.strokeCircle(interpX, interpY, radiusPx + 8);
      }
      const isFlashingHit = this.lastTimeMs < (this.hitFlashUntilById.get(this.localPlayerId) ?? 0);
      const isGhostTransit = player.stepCancelPhase === 'transit';
      const bodyColor = isFlashingHit
        ? 0xfef08a
        : isGhostTransit
          ? 0x6366f1
          : player.staggerTicks > 0
            ? 0x991b1b
            : player.moveKind === 'bounce'
              ? 0xfde047
              : player.chargePhase === 'charging'
                ? 0xf59e0b
                : player.isMoving
                  ? 0xf97316
                  : 0xef4444;
      // Distinct golden outer identity halo in 3v3 TDM so you instantly spot yourself among 6 ninjas
      if (this.matchMode === 'tdm_3v3') {
        this.actorGraphics.lineStyle(2.5, 0xfacc15, 0.95);
        this.actorGraphics.strokeCircle(interpX, interpY, radiusPx + 2.5);
      }
      this.actorGraphics.fillStyle(bodyColor, isGhostTransit ? 0.65 : 0.95);
      this.actorGraphics.fillCircle(interpX, interpY, radiusPx);
      this.actorGraphics.lineStyle(
        2,
        isGhostTransit
          ? 0xa5f3fc
          : player.staggerTicks > 0
            ? 0xfca5a5
            : this.matchMode === 'tdm_3v3'
              ? 0xfef08a
              : 0xfef2f2,
        1,
      );
      this.actorGraphics.strokeCircle(interpX, interpY, radiusPx);
      if (this.matchMode === 'tdm_3v3' && !this.deadzoneLabel.visible) {
        this.localSelfTagLabel
          .setPosition(interpX, interpY - radiusPx - 5)
          .setVisible(true);
      }

      // 5b. Compact underfoot SP gauge directly below the ninja
      const miniBarW = 34;
      const miniBarH = 4;
      const miniBarX = interpX - miniBarW / 2;
      const miniBarY = interpY + radiusPx + 6;
      const spRatio = Math.max(0, Math.min(1, player.sp / this.gameConfig.balance.fighter.maxSp));
      this.actorGraphics.fillStyle(0x020617, 0.85);
      this.actorGraphics.fillRect(miniBarX - 1, miniBarY - 1, miniBarW + 2, miniBarH + 2);
      if (spRatio > 0) {
        const miniColor =
          player.infiniteSpTicks > 0
            ? 0x22d3ee
            : player.lowSpWarning
              ? 0xef4444
              : 0x38bdf8;
        this.actorGraphics.fillStyle(miniColor, 1);
        this.actorGraphics.fillRect(miniBarX, miniBarY, Math.round(miniBarW * spRatio), miniBarH);
      }

      // 6. 4-way facing chevron
      const displayFacing =
        player.attackPhase !== 'none' && player.attackDir !== null
          ? player.attackDir
          : !player.isMoving && dragPreview
            ? dragPreview.direction
            : player.facing;
      const dir = directionToUnitVector(displayFacing);
      const perpX = -dir.y;
      const perpY = dir.x;
      const tipX = interpX + dir.x * (radiusPx + 8);
      const tipY = interpY + dir.y * (radiusPx + 8);
      const baseX = interpX + dir.x * (radiusPx * 0.55);
      const baseY = interpY + dir.y * (radiusPx * 0.55);
      const halfWidth = 6;

      this.actorGraphics.fillStyle(0xfef08a, 1);
      this.actorGraphics.fillTriangle(
        tipX,
        tipY,
        baseX + perpX * halfWidth,
        baseY + perpY * halfWidth,
        baseX - perpX * halfWidth,
        baseY - perpY * halfWidth,
      );
    }

    // 7. Respawn countdown banner when local player (or sandbox dummy) is currently vanished / dead
    const respawnNotices: string[] = [];
    if (player && player.respawnTicks > 0) {
      const sec = (player.respawnTicks / this.gameConfig.balance.tickRate).toFixed(1);
      const legacyNote =
        player.queuedSecondAction !== null
          ? `【遺留：${formatQueuedActionLabel(player.queuedSecondAction, this.gameConfig.skills, this.gameConfig.weapons, player.weaponId, this.gameConfig.items)}】`
          : '';
      const selfPrefix = this.matchMode === 'tdm_3v3' ? '你' : '紅忍';
      respawnNotices.push(
        `${selfPrefix} ${player.respawnReason === 'kill' ? '陣亡復活' : '魂飛魄散隨機重生'}：${sec}s (${player.respawnTicks}T)${legacyNote}`,
      );
    }
    if (this.matchMode === 'sandbox') {
      const dummy = otherFighters.find((f) => f.id === DUMMY_BLUE_ID);
      if (dummy && dummy.respawnTicks > 0) {
        const sec = (dummy.respawnTicks / this.gameConfig.balance.tickRate).toFixed(1);
        respawnNotices.push(
          `藍忍 ${dummy.respawnReason === 'kill' ? '陣亡復活' : '魂飛魄散隨機重生'}：${sec}s (${dummy.respawnTicks}T)`,
        );
      }
    }
    if (respawnNotices.length > 0) {
      this.respawnBannerText.setText(respawnNotices.join('  |  ')).setVisible(true);
    } else {
      this.respawnBannerText.setVisible(false);
    }

    const activeProjectiles = this.world.getProjectiles();
    const activeCoinPickups = this.world.getCoinPickups();
    const coinCostEnabled = this.world.isCoinCostEnabled();

    this.renderCoinPickups(activeCoinPickups);
    this.renderEffects();
    this.renderProjectiles(activeProjectiles, renderAlpha);
    this.renderShurikenBursts();

    // Render combat VFX (weapon arcs, Steel pillar/rim, item shield, Stage 5 pips, shuriken) for ALL active fighters
    for (const other of otherFighters) {
      if (other.respawnTicks > 0) continue;
      const shake = this.getHitShakeOffset(other.id);
      const ox = (other.prevX + (other.x - other.prevX) * renderAlpha) * tile + shake.dx;
      const oy = (other.prevY + (other.y - other.prevY) * renderAlpha) * tile + shake.dy;
      if (other.attackPhase !== 'none' || other.attackCooldownTicks > 0) {
        this.renderWeaponFsmPreview(other, ox, oy, renderAlpha);
      }
      if (
        other.skillCastPhase !== 'none' ||
        other.steelBuffTicks > 0 ||
        other.stepCancelPostInvulnTicks > 0
      ) {
        this.renderSteelVisuals(other, ox, oy, renderAlpha);
      }
      if (other.itemCastPhase !== 'none' || other.stepCancelPostInvulnTicks > 0) {
        this.renderItemAndStage5Pips(other, ox, oy, renderAlpha);
      }
      this.renderShurikenCastVisuals(other, ox, oy, renderAlpha);
    }
    if (player && player.respawnTicks === 0) {
      const playerShake = this.getHitShakeOffset(this.localPlayerId);
      const interpX = (player.prevX + (player.x - player.prevX) * renderAlpha) * tile + playerShake.dx;
      const interpY = (player.prevY + (player.y - player.prevY) * renderAlpha) * tile + playerShake.dy;
      if (player.attackPhase !== 'none' || player.attackCooldownTicks > 0) {
        this.renderWeaponFsmPreview(player, interpX, interpY, renderAlpha);
      }
      if (
        player.skillCastPhase !== 'none' ||
        player.steelBuffTicks > 0 ||
        player.stepCancelPostInvulnTicks > 0
      ) {
        this.renderSteelVisuals(player, interpX, interpY, renderAlpha);
      }
      if (player.itemCastPhase !== 'none' || player.stepCancelPostInvulnTicks > 0) {
        this.renderItemAndStage5Pips(player, interpX, interpY, renderAlpha);
      }
      this.renderShurikenCastVisuals(player, interpX, interpY, renderAlpha);
    }

    const snapshot = buildDebugOverlaySnapshot({
      config: this.gameConfig,
      fighter: player,
      otherFighters,
      projectiles: activeProjectiles,
      coinPickups: activeCoinPickups,
      bots: this.botManager.getAllTelemetry(),
      coinCostEnabled,
      teamKills,
      match: matchState,
      rngSeed: this.world.getInitialRngSeed(),
      alpha,
      simHz,
      renderFps,
      tick: this.world.getTick(),
      ticksExecuted: this.lastTicksExecuted,
      droppedMs: this.lastDroppedMs,
      stateHash: this.world.getStateHash(),
      pointer,
      dragArmed: this.inputMapper.isDragArmed(),
      dragStartRadiusTiles: startRadiusTiles,
      dragDeadzoneTiles: deadzoneTiles,
      dragPreview,
    });

    this.debugOverlay.render(debugEnabled, snapshot);
    this.resourceHud.render(
      player,
      this.lastTimeMs,
      this.inputMapper.isDragArmed(),
      teamKills,
      coinCostEnabled,
      matchState,
      allFighters,
    );
    this.telemetryText.setText(
      debugEnabled
        ? formatDebugTelemetryLines(snapshot).join('\n')
        : formatCompactHudLine(snapshot, false),
    );
  }
}
