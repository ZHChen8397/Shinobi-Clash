import Phaser from 'phaser';
import {
  FixedStepLoop,
  RateMonitor,
  SimulationWorld,
  type FighterInput,
  type GameConfigBundle,
} from '@shinobi-clash/shared-sim';

const DEMO_FIGHTER_ID = 'demo_30hz_probe';

function buildDemoProbeInput(tick: number): FighterInput {
  // Deterministic 4-second back-and-forth cycle (60 ticks E, 60 ticks W) in center corridor.
  const phase = tick % 120;
  return {
    moveX: phase < 60 ? 1 : -1,
    moveY: 0,
    sprint: false,
    facingOverride: null,
  };
}

export class BootPreviewScene extends Phaser.Scene {
  private readonly gameConfig: GameConfigBundle;
  private world!: SimulationWorld;
  private fixedLoop!: FixedStepLoop;
  private rateMonitor!: RateMonitor;

  private probeGraphics!: Phaser.GameObjects.Graphics;
  private telemetryText!: Phaser.GameObjects.Text;
  private lastAlpha = 0;
  private lastTicksExecuted = 0;

  constructor(gameConfig: GameConfigBundle) {
    super({ key: 'BootPreviewScene' });
    this.gameConfig = gameConfig;
  }

  create(): void {
    this.world = new SimulationWorld(this.gameConfig);
    this.world.spawnFighter({
      id: DEMO_FIGHTER_ID,
      team: 'red',
      tile: { x: 6, y: 7 },
      facing: 'E',
    });

    this.fixedLoop = new FixedStepLoop({
      tickRate: this.gameConfig.balance.tickRate,
      maxFrameDeltaMs: 250,
      maxStepsPerFrame: 5,
    });
    this.rateMonitor = new RateMonitor(1000);

    this.drawStaticMap();

    this.probeGraphics = this.add.graphics();
    this.probeGraphics.setDepth(20);

    this.telemetryText = this.add
      .text(16, 12, '', {
        fontFamily: 'Consolas, "Courier New", monospace',
        fontSize: '13px',
        color: '#e2e8f0',
        backgroundColor: '#0f172ae6',
        padding: { x: 10, y: 6 },
      })
      .setDepth(30);

    this.add
      .text(
        16,
        this.gameConfig.map.height * this.gameConfig.map.tileSizePx - 36,
        'S0.2-U1 驗收：30Hz 固定步長與確定性核心（青色=插值渲染 / 琥珀色虛框=原始 30Hz 步進；U2 將實作滑鼠拖曳移動）',
        {
          fontSize: '12px',
          color: '#cbd5e1',
          backgroundColor: '#0f172acc',
          padding: { x: 8, y: 4 },
        },
      )
      .setDepth(30);

    this.renderProbeAndHud(0, 0, 0);
  }

  update(time: number, delta: number): void {
    const stepResult = this.fixedLoop.advance(delta, () => {
      const input = buildDemoProbeInput(this.world.getTick());
      this.world.step({ [DEMO_FIGHTER_ID]: input });
    });

    this.lastAlpha = stepResult.alpha;
    this.lastTicksExecuted = stepResult.ticksExecuted;

    const stats = this.rateMonitor.recordFrame(time, stepResult.ticksExecuted);
    this.renderProbeAndHud(stats.simHz, stats.renderFps, this.lastAlpha);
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
      g.fillStyle(0xef4444, 0.35);
      g.fillCircle(cx, cy, tile * 0.28);
      this.add
        .text(cx, cy, '紅', { fontSize: '12px', color: '#fecaca', fontStyle: 'bold' })
        .setOrigin(0.5);
    }

    for (const spawn of map.spawns.blue) {
      const cx = (spawn.x + 0.5) * tile;
      const cy = (spawn.y + 0.5) * tile;
      g.fillStyle(0x3b82f6, 0.35);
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

  private renderProbeAndHud(simHz: number, renderFps: number, alpha: number): void {
    const tile = this.gameConfig.map.tileSizePx;
    const probe = this.world.getFighter(DEMO_FIGHTER_ID);

    this.probeGraphics.clear();
    if (probe) {
      const rawPx = probe.x * tile;
      const rawPy = probe.y * tile;
      const interpX = (probe.prevX + (probe.x - probe.prevX) * alpha) * tile;
      const interpY = (probe.prevY + (probe.y - probe.prevY) * alpha) * tile;
      const radiusPx = probe.radius * tile;

      // Raw 30Hz discrete step ghost ring
      this.probeGraphics.lineStyle(2, 0xf59e0b, 0.8);
      this.probeGraphics.strokeCircle(rawPx, rawPy, radiusPx);

      // Smoothly interpolated render position
      this.probeGraphics.fillStyle(0x38bdf8, 0.9);
      this.probeGraphics.fillCircle(interpX, interpY, radiusPx * 0.85);
      this.probeGraphics.lineStyle(2, 0xe0f2fe, 1);
      this.probeGraphics.strokeCircle(interpX, interpY, radiusPx * 0.85);

      // Facing indicator
      const dirX = probe.facing === 'E' ? 1 : probe.facing === 'W' ? -1 : 0;
      const dirY = probe.facing === 'S' ? 1 : probe.facing === 'N' ? -1 : 0;
      this.probeGraphics.lineStyle(3, 0x0f172a, 1);
      this.probeGraphics.beginPath();
      this.probeGraphics.moveTo(interpX, interpY);
      this.probeGraphics.lineTo(interpX + dirX * radiusPx * 0.75, interpY + dirY * radiusPx * 0.75);
      this.probeGraphics.strokePath();
    }

    const tick = this.world.getTick();
    const hash = this.world.getStateHash();
    this.telemetryText.setText(
      [
        `Sim: ${simHz.toFixed(1).padStart(5, ' ')} Hz (目標 ${this.world.tickRate} Hz) | Render: ${renderFps.toFixed(1).padStart(5, ' ')} FPS`,
        `Tick: #${String(tick).padStart(6, '0')} | Steps/Frame: ${this.lastTicksExecuted} | Alpha: ${alpha.toFixed(2)} | Hash: 0x${hash}`,
      ].join('\n'),
    );
  }
}
