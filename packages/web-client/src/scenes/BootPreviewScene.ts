import Phaser from 'phaser';
import {
  FixedStepLoop,
  InputMapper,
  MOUSE_BUTTON_LEFT,
  RateMonitor,
  SimulationWorld,
  type Direction4,
  type GameConfigBundle,
} from '@shinobi-clash/shared-sim';
import {
  DebugOverlayController,
  buildDebugOverlaySnapshot,
  formatCompactHudLine,
  formatDebugTelemetryLines,
} from '../debug/debugOverlayModel.js';
import { DebugOverlayRenderer } from '../debug/DebugOverlayRenderer.js';

const LOCAL_PLAYER_ID = 'player_1';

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

export class BootPreviewScene extends Phaser.Scene {
  private readonly gameConfig: GameConfigBundle;
  private world!: SimulationWorld;
  private fixedLoop!: FixedStepLoop;
  private rateMonitor!: RateMonitor;
  private inputMapper!: InputMapper;
  private debugController!: DebugOverlayController;
  private debugOverlay!: DebugOverlayRenderer;

  private previewGraphics!: Phaser.GameObjects.Graphics;
  private actorGraphics!: Phaser.GameObjects.Graphics;
  private telemetryText!: Phaser.GameObjects.Text;
  private deadzoneLabel!: Phaser.GameObjects.Text;
  private targetDistanceLabel!: Phaser.GameObjects.Text;
  private lastAlpha = 0;
  private lastTicksExecuted = 0;
  private lastDroppedMs = 0;

  private onWindowPointerMove?: (event: PointerEvent) => void;
  private onWindowPointerUp?: (event: PointerEvent) => void;
  private onWindowKeyDown?: (event: KeyboardEvent) => void;
  private onWindowBlur?: () => void;

  constructor(gameConfig: GameConfigBundle) {
    super({ key: 'BootPreviewScene' });
    this.gameConfig = gameConfig;
  }

  create(): void {
    this.world = new SimulationWorld(this.gameConfig);
    const spawn = this.gameConfig.map.spawns.red[1] ?? { x: 2, y: 7 };
    this.world.spawnFighter({
      id: LOCAL_PLAYER_ID,
      team: 'red',
      tile: spawn,
      facing: 'E',
    });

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

    this.previewGraphics = this.add.graphics().setDepth(15);
    this.actorGraphics = this.add.graphics().setDepth(20);

    this.deadzoneLabel = this.add
      .text(0, 0, '死區：放開取消 / 長按集氣 (S1.1)', {
        fontSize: '11px',
        color: '#fef08a',
        backgroundColor: '#0f172ad9',
        padding: { x: 6, y: 2 },
      })
      .setOrigin(0.5, 1)
      .setDepth(25)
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
      .setDepth(25)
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

    const dashTicks = this.gameConfig.balance.fighter.dashDurationTicks;
    this.add
      .text(
        16,
        this.gameConfig.map.height * this.gameConfig.map.tileSizePx - 36,
        `角色 1 格寬容圈內左鍵拖曳→放開即 4 方位 ${dashTicks}-Tick 衝刺 | 遇 # 掩體停於掩體前一格（無滑牆）| [F3] Debug 判定框與遙測 | [R] 重置`,
        {
          fontSize: '12px',
          color: '#cbd5e1',
          backgroundColor: '#0f172acc',
          padding: { x: 8, y: 4 },
        },
      )
      .setDepth(35);

    this.bindInputEvents();
    this.renderFrame(0, 0, 0);
  }

  update(time: number, delta: number): void {
    const stepResult = this.fixedLoop.advance(delta, () => {
      const player = this.world.getFighter(LOCAL_PLAYER_ID);
      if (!player) return;
      const input = this.inputMapper.sampleInput(
        player.x,
        player.y,
        player.facing,
        player.isMoving,
      );
      this.world.step({ [LOCAL_PLAYER_ID]: input });
    });

    this.lastAlpha = stepResult.alpha;
    this.lastTicksExecuted = stepResult.ticksExecuted;
    this.lastDroppedMs = stepResult.droppedMs;

    const stats = this.rateMonitor.recordFrame(time, stepResult.ticksExecuted);
    this.renderFrame(stats.simHz, stats.renderFps, this.lastAlpha);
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
    const spawn = this.gameConfig.map.spawns.red[1] ?? { x: 2, y: 7 };

    this.input.on('pointermove', (pointer: Phaser.Input.Pointer) => {
      this.inputMapper.setPointerWorldPosition(pointer.x / tile, pointer.y / tile);
    });

    this.input.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
      this.inputMapper.setPointerWorldPosition(pointer.x / tile, pointer.y / tile);
      const player = this.world.getFighter(LOCAL_PLAYER_ID);
      if (!player) return;
      this.inputMapper.handlePointerDown(
        pointer.button,
        player.x,
        player.y,
        !player.isMoving,
      );
    });

    this.input.on('pointerup', (pointer: Phaser.Input.Pointer) => {
      this.inputMapper.setPointerWorldPosition(pointer.x / tile, pointer.y / tile);
      const player = this.world.getFighter(LOCAL_PLAYER_ID);
      if (!player) return;
      this.inputMapper.handlePointerUp(pointer.button, player.x, player.y, player.facing);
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
        const player = this.world.getFighter(LOCAL_PLAYER_ID);
        if (player) {
          this.inputMapper.handlePointerUp(
            MOUSE_BUTTON_LEFT,
            player.x,
            player.y,
            player.facing,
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
        return;
      }
      if (!event.repeat && event.code === 'KeyR') {
        this.inputMapper.resetInput();
        this.world.resetFighterPosition(LOCAL_PLAYER_ID, spawn.x, spawn.y, 'E');
      }
    };

    this.onWindowBlur = () => {
      this.inputMapper.resetInput();
    };

    window.addEventListener('pointermove', this.onWindowPointerMove);
    window.addEventListener('pointerup', this.onWindowPointerUp);
    window.addEventListener('keydown', this.onWindowKeyDown);
    window.addEventListener('blur', this.onWindowBlur);

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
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
      const radius = pickup.kind === 'center' ? tile * 0.26 : tile * 0.2;
      g.fillStyle(0xf59e0b, 0.85);
      g.fillCircle(cx, cy, radius);
      g.lineStyle(2, 0xfef3c7, 1);
      g.strokeCircle(cx, cy, radius);
      this.add
        .text(cx, cy, pickup.kind === 'center' ? '幣+' : '幣', {
          fontSize: '11px',
          color: '#1e1b4b',
          fontStyle: 'bold',
        })
        .setOrigin(0.5);
    }
  }

  private renderFrame(simHz: number, renderFps: number, alpha: number): void {
    const tile = this.gameConfig.map.tileSizePx;
    const player = this.world.getFighter(LOCAL_PLAYER_ID);
    const pointer = this.inputMapper.getPointerWorldPosition();
    const startRadiusTiles = this.inputMapper.getDragStartRadiusTiles();
    const deadzoneTiles = this.inputMapper.getDragDeadzoneTiles();
    const debugEnabled = this.debugController.isEnabled();

    this.previewGraphics.clear();
    this.actorGraphics.clear();
    this.deadzoneLabel.setVisible(false);
    this.targetDistanceLabel.setVisible(false);

    const dragPreview =
      player && !player.isMoving
        ? this.inputMapper.getDragPreview(player.x, player.y, player.facing)
        : null;

    if (player) {
      const interpX = (player.prevX + (player.x - player.prevX) * alpha) * tile;
      const interpY = (player.prevY + (player.y - player.prevY) * alpha) * tile;
      const radiusPx = player.radius * tile;
      const startRadiusPx = startRadiusTiles * tile;
      const deadzonePx = deadzoneTiles * tile;

      // 1. Committed locked dash trail & target indicator while moving (~133ms cyan/orange speed streak)
      if (player.isMoving && player.moveTargetX !== null && player.moveTargetY !== null) {
        const targetTileX = Math.floor(player.moveTargetX);
        const targetTileY = Math.floor(player.moveTargetY);
        const txPx = player.moveTargetX * tile;
        const tyPx = player.moveTargetY * tile;

        this.previewGraphics.fillStyle(0x38bdf8, 0.22);
        this.previewGraphics.fillRect(targetTileX * tile + 2, targetTileY * tile + 2, tile - 4, tile - 4);
        this.previewGraphics.lineStyle(2, 0x7dd3fc, 0.9);
        this.previewGraphics.strokeRect(targetTileX * tile + 2, targetTileY * tile + 2, tile - 4, tile - 4);

        if (player.moveStartX !== null && player.moveStartY !== null) {
          const sxPx = player.moveStartX * tile;
          const syPx = player.moveStartY * tile;
          const fadeRatio =
            player.moveDurationTicks > 0
              ? Math.max(0.15, 1 - (player.moveElapsedTicks - 1 + alpha) / player.moveDurationTicks)
              : 0.5;
          // Contracting tail from origin toward ninja body (cyan aura + orange speed core)
          const tailX = sxPx + (interpX - sxPx) * (1 - fadeRatio);
          const tailY = syPx + (interpY - syPx) * (1 - fadeRatio);
          this.previewGraphics.lineStyle(radiusPx * 1.15, 0x38bdf8, 0.35 * fadeRatio);
          this.previewGraphics.lineBetween(tailX, tailY, interpX, interpY);
          this.previewGraphics.lineStyle(4, 0xf97316, 0.8 * fadeRatio);
          this.previewGraphics.lineBetween(tailX, tailY, interpX, interpY);
        }

        this.previewGraphics.lineStyle(1.5, 0x7dd3fc, 0.45);
        this.previewGraphics.lineBetween(interpX, interpY, txPx, tyPx);
      }

      // 2. Live 4-way cardinal grid drag preview (before release)
      if (dragPreview && !dragPreview.inDeadzone && dragPreview.targetTile !== null) {
        for (let i = 0; i < dragPreview.pathTiles.length; i += 1) {
          const cell = dragPreview.pathTiles[i];
          if (!cell) continue;
          const isFinal = i === dragPreview.pathTiles.length - 1;
          this.previewGraphics.fillStyle(0x38bdf8, isFinal ? 0.36 : 0.18);
          this.previewGraphics.fillRect(cell.x * tile + 2, cell.y * tile + 2, tile - 4, tile - 4);
          this.previewGraphics.lineStyle(isFinal ? 2.5 : 1.5, isFinal ? 0x7dd3fc : 0x38bdf8, isFinal ? 1 : 0.7);
          this.previewGraphics.strokeRect(cell.x * tile + 2, cell.y * tile + 2, tile - 4, tile - 4);
        }

        const targetCenterX = (dragPreview.targetTile.x + 0.5) * tile;
        const targetCenterY = (dragPreview.targetTile.y + 0.5) * tile;

        this.previewGraphics.lineStyle(2.5, 0x7dd3fc, 0.9);
        this.previewGraphics.lineBetween(interpX, interpY, targetCenterX, targetCenterY);
        this.previewGraphics.fillStyle(0xe0f2fe, 0.95);
        this.previewGraphics.fillCircle(targetCenterX, targetCenterY, 4.5);

        if (pointer !== null) {
          this.previewGraphics.lineStyle(1, 0x94a3b8, 0.45);
          this.previewGraphics.lineBetween(pointer.x * tile, pointer.y * tile, targetCenterX, targetCenterY);
        }

        const steps = dragPreview.pathTiles.length;
        const suffix = dragPreview.blocked ? ' (掩體截斷)' : '';
        this.targetDistanceLabel
          .setText(`${directionArrowSymbol(dragPreview.direction)} ${steps} 格${suffix}`)
          .setPosition(targetCenterX, dragPreview.targetTile.y * tile - 4)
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

        if (dragPreview.targetTile === null) {
          this.targetDistanceLabel
            .setText('掩體阻擋')
            .setPosition(bx + tile * 0.5, by - 4)
            .setVisible(true);
        }
      }

      // 3. Generous drag-start ring (1.0 tile) & deadzone ring (0.5 tile) when stationary
      // (When F3 Debug is ON, DebugOverlayRenderer draws full annotated rings instead)
      if (!player.isMoving) {
        if (!debugEnabled) {
          const inStartRing = this.inputMapper.isPointerInStartRadius(player.x, player.y);
          if (this.inputMapper.isDragArmed()) {
            this.actorGraphics.lineStyle(1.5, 0x38bdf8, 0.55);
            this.actorGraphics.strokeCircle(interpX, interpY, startRadiusPx);
          } else if (inStartRing) {
            this.actorGraphics.fillStyle(0x38bdf8, 0.1);
            this.actorGraphics.fillCircle(interpX, interpY, startRadiusPx);
            this.actorGraphics.lineStyle(2, 0x38bdf8, 0.85);
            this.actorGraphics.strokeCircle(interpX, interpY, startRadiusPx);
          } else {
            this.actorGraphics.lineStyle(1, 0x94a3b8, 0.3);
            this.actorGraphics.strokeCircle(interpX, interpY, startRadiusPx);
          }
        }

        if (player.isHoldingDeadzone || dragPreview?.inDeadzone) {
          if (!debugEnabled) {
            this.actorGraphics.fillStyle(0xf59e0b, 0.24);
            this.actorGraphics.fillCircle(interpX, interpY, deadzonePx + 2);
            this.actorGraphics.lineStyle(2.5, 0xfbbf24, 0.95);
            this.actorGraphics.strokeCircle(interpX, interpY, deadzonePx + 2);
          }
          this.deadzoneLabel.setPosition(interpX, interpY - startRadiusPx - 6).setVisible(true);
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
      this.actorGraphics.fillStyle(player.isMoving ? 0xf97316 : 0xef4444, 0.95);
      this.actorGraphics.fillCircle(interpX, interpY, radiusPx);
      this.actorGraphics.lineStyle(2, 0xfef2f2, 1);
      this.actorGraphics.strokeCircle(interpX, interpY, radiusPx);

      // 6. 4-way facing chevron
      const displayFacing =
        !player.isMoving && dragPreview ? dragPreview.direction : player.facing;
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

    const snapshot = buildDebugOverlaySnapshot({
      config: this.gameConfig,
      fighter: player,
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
    this.telemetryText.setText(
      debugEnabled
        ? formatDebugTelemetryLines(snapshot).join('\n')
        : formatCompactHudLine(snapshot, false),
    );
  }
}
