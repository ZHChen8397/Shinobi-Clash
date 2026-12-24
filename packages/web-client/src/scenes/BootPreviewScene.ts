import Phaser from 'phaser';
import type { GameConfigBundle } from '@shinobi-clash/shared-sim';

export class BootPreviewScene extends Phaser.Scene {
  private readonly gameConfig: GameConfigBundle;

  constructor(gameConfig: GameConfigBundle) {
    super({ key: 'BootPreviewScene' });
    this.gameConfig = gameConfig;
  }

  create(): void {
    const { map } = this.gameConfig;
    const tile = map.tileSizePx;
    const g = this.add.graphics();

    // Draw floor & cover grid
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

    // Draw Red & Blue spawn markers
    for (const spawn of map.spawns.red) {
      const cx = (spawn.x + 0.5) * tile;
      const cy = (spawn.y + 0.5) * tile;
      g.fillStyle(0xef4444, 0.85);
      g.fillCircle(cx, cy, tile * 0.28);
      this.add.text(cx, cy, '紅', { fontSize: '13px', color: '#ffffff', fontStyle: 'bold' }).setOrigin(0.5);
    }

    for (const spawn of map.spawns.blue) {
      const cx = (spawn.x + 0.5) * tile;
      const cy = (spawn.y + 0.5) * tile;
      g.fillStyle(0x3b82f6, 0.85);
      g.fillCircle(cx, cy, tile * 0.28);
      this.add.text(cx, cy, '藍', { fontSize: '13px', color: '#ffffff', fontStyle: 'bold' }).setOrigin(0.5);
    }

    // Draw Coin pickup markers
    for (const pickup of map.coinPickups) {
      const cx = (pickup.x + 0.5) * tile;
      const cy = (pickup.y + 0.5) * tile;
      const radius = pickup.kind === 'center' ? tile * 0.26 : tile * 0.2;
      g.fillStyle(0xf59e0b, 0.9);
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

    // Top-left status hint inside canvas
    this.add.text(16, 12, 'S0.1 預覽：深灰=掩體 / 紅藍=出生點 / 黃=金幣刷新點（S0.2 將加入角色移動）', {
      fontSize: '13px',
      color: '#cbd5e1',
      backgroundColor: '#0f172acc',
      padding: { x: 8, y: 4 },
    });
  }
}
