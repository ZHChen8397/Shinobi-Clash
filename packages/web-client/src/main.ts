/// <reference types="vite/client" />
import Phaser from 'phaser';
import { loadDefaultGameConfig } from '@shinobi-clash/shared-sim';
import { buildBootSummary } from './bootSummary.js';
import { BootPreviewScene } from './scenes/BootPreviewScene.js';

const config = loadDefaultGameConfig();

// Populate top bar static map name & match timer limit
const mapNameEl = document.getElementById('hud-map-name');
if (mapNameEl) {
  mapNameEl.textContent = `${config.map.name} (${config.map.width}×${config.map.height})`;
}

const matchTimerEl = document.getElementById('hud-match-timer');
if (matchTimerEl) {
  const totalSec = config.balance.match.timeLimitSeconds;
  const mins = Math.floor(totalSec / 60)
    .toString()
    .padStart(2, '0');
  const secs = (totalSec % 60).toString().padStart(2, '0');
  matchTimerEl.textContent = `${mins}:${secs}`;
}

// Populate collapsible S0.1 config summary drawer (clear first for clean HMR remounts)
const summaryPanel = document.getElementById('summary-panel');
if (summaryPanel) {
  summaryPanel.innerHTML = '';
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

const summaryDrawer = document.getElementById('summary-drawer');
const summaryToggle = document.getElementById('summary-toggle');
const summaryClose = document.getElementById('summary-close');

const setDrawerOpen = (open: boolean) => {
  if (!summaryDrawer || !summaryToggle) return;
  summaryDrawer.classList.toggle('open', open);
  summaryToggle.setAttribute('aria-expanded', String(open));
};

summaryToggle?.addEventListener('click', () => {
  const isOpen = summaryDrawer?.classList.contains('open') ?? false;
  setDrawerOpen(!isOpen);
});

summaryClose?.addEventListener('click', () => setDrawerOpen(false));

const onEscapeKeyDown = (event: KeyboardEvent) => {
  if (event.code === 'Escape' && summaryDrawer?.classList.contains('open')) {
    setDrawerOpen(false);
  }
};
window.addEventListener('keydown', onEscapeKeyDown);

const gameContainer = document.getElementById('game-container');
if (gameContainer) {
  gameContainer.innerHTML = '';
}

const logicalWidth = config.map.width * config.map.tileSizePx;
const logicalHeight = config.map.height * config.map.tileSizePx;

const game = new Phaser.Game({
  type: Phaser.AUTO,
  parent: 'game-container',
  width: logicalWidth,
  height: logicalHeight,
  backgroundColor: '#0f172a',
  scale: {
    mode: Phaser.Scale.FIT,
    autoCenter: Phaser.Scale.CENTER_BOTH,
    width: logicalWidth,
    height: logicalHeight,
  },
  scene: [new BootPreviewScene(config)],
});

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    window.removeEventListener('keydown', onEscapeKeyDown);
    game.destroy(true);
  });
}
