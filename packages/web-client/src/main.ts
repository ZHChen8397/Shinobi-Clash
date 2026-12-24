import Phaser from 'phaser';
import { loadDefaultGameConfig } from '@shinobi-clash/shared-sim';
import { buildBootSummary } from './bootSummary.js';
import { BootPreviewScene } from './scenes/BootPreviewScene.js';

const config = loadDefaultGameConfig();

const summaryPanel = document.getElementById('summary-panel');
if (summaryPanel) {
  for (const item of buildBootSummary(config)) {
    const card = document.createElement('div');
    card.className = 'stat-card';

    const label = document.createElement('div');
    label.className = 'stat-label';
    label.textContent = item.label;

    const value = document.createElement('div');
    value.className = 'stat-value';
    value.textContent = item.value;

    card.append(label, value);
    summaryPanel.append(card);
  }
}

new Phaser.Game({
  type: Phaser.AUTO,
  parent: 'game-container',
  width: config.map.width * config.map.tileSizePx,
  height: config.map.height * config.map.tileSizePx,
  backgroundColor: '#0f172a',
  scene: [new BootPreviewScene(config)],
});
