import Phaser from 'phaser';
import type { Direction4, GameConfigBundle } from '@shinobi-clash/shared-sim';
import {
  extractCoverTileBoxes,
  type CoverTileBox,
  type DebugOverlaySnapshot,
} from './debugOverlayModel.js';

const DIRECTIONS: readonly Direction4[] = ['N', 'S', 'E', 'W'];

function drawDashedLine(
  graphics: Phaser.GameObjects.Graphics,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  dashPx = 8,
  gapPx = 6,
): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const totalLen = Math.hypot(dx, dy);
  if (totalLen <= 0.001) return;

  const ux = dx / totalLen;
  const uy = dy / totalLen;
  let dist = 0;

  while (dist < totalLen) {
    const segEnd = Math.min(dist + dashPx, totalLen);
    graphics.lineBetween(
      x1 + ux * dist,
      y1 + uy * dist,
      x1 + ux * segEnd,
      y1 + uy * segEnd,
    );
    dist += dashPx + gapPx;
  }
}

function quadrantAngleBoundsRad(dir: Direction4): { start: number; end: number } {
  const q = Math.PI / 4;
  switch (dir) {
    case 'E':
      return { start: -q, end: q };
    case 'S':
      return { start: q, end: 3 * q };
    case 'W':
      return { start: 3 * q, end: 5 * q };
    case 'N':
      return { start: -3 * q, end: -q };
  }
}

/**
 * Phaser 3 visual renderer for the F3 Debug overlay:
 * - '#' cover & outer wall collision boxes + adjacent blocked tile highlight
 * - ±45° 4-quadrant partition lines, active quadrant wedge & N/S/E/W labels
 * - Fighter logical collision hitbox circle (collisionRadiusTiles) & occupied tile box
 * - Generous drag-start circle (1.0 tile) & deadzone circle (0.5 tile) with radius annotations
 * - Pointer vector line & color legend pill
 */
export class DebugOverlayRenderer {
  private readonly tileSizePx: number;
  private readonly coverBoxes: CoverTileBox[];

  private readonly underGraphics: Phaser.GameObjects.Graphics;
  private readonly overGraphics: Phaser.GameObjects.Graphics;
  private readonly quadrantLabels: Record<Direction4, Phaser.GameObjects.Text>;
  private readonly startRadiusLabel: Phaser.GameObjects.Text;
  private readonly deadzoneRadiusLabel: Phaser.GameObjects.Text;
  private readonly hitboxLabel: Phaser.GameObjects.Text;
  private readonly legendText: Phaser.GameObjects.Text;

  constructor(scene: Phaser.Scene, config: GameConfigBundle) {
    this.tileSizePx = config.map.tileSizePx;
    this.coverBoxes = extractCoverTileBoxes(config.map);

    this.underGraphics = scene.add.graphics().setDepth(12);
    this.overGraphics = scene.add.graphics().setDepth(22);

    this.quadrantLabels = {
      N: this.createQuadrantLabel(scene, 'N'),
      S: this.createQuadrantLabel(scene, 'S'),
      E: this.createQuadrantLabel(scene, 'E'),
      W: this.createQuadrantLabel(scene, 'W'),
    };

    this.startRadiusLabel = scene.add
      .text(0, 0, '', {
        fontFamily: 'Consolas, "Courier New", monospace',
        fontSize: '10px',
        color: '#67e8f9',
        backgroundColor: '#020617d9',
        padding: { x: 4, y: 1 },
      })
      .setOrigin(1, 1)
      .setDepth(32)
      .setVisible(false);

    this.deadzoneRadiusLabel = scene.add
      .text(0, 0, '', {
        fontFamily: 'Consolas, "Courier New", monospace',
        fontSize: '10px',
        color: '#fde047',
        backgroundColor: '#020617d9',
        padding: { x: 4, y: 1 },
      })
      .setOrigin(0, 0)
      .setDepth(32)
      .setVisible(false);

    this.hitboxLabel = scene.add
      .text(0, 0, '', {
        fontFamily: 'Consolas, "Courier New", monospace',
        fontSize: '10px',
        color: '#86efac',
        backgroundColor: '#020617d9',
        padding: { x: 4, y: 1 },
      })
      .setOrigin(1, 0)
      .setDepth(32)
      .setVisible(false);

    const canvasWidth = config.map.width * config.map.tileSizePx;
    this.legendText = scene.add
      .text(
        canvasWidth - 16,
        12,
        'F3 圖例｜綠:碰撞框  黃:死區圓  青:起拖圓  紫:±45°象限  紅:掩體框  洋紅:AI尋路',
        {
          fontFamily: 'Consolas, "Courier New", monospace',
          fontSize: '11px',
          color: '#cbd5e1',
          backgroundColor: '#020617e6',
          padding: { x: 8, y: 4 },
        },
      )
      .setOrigin(1, 0)
      .setDepth(32)
      .setVisible(false);
  }

  private createQuadrantLabel(
    scene: Phaser.Scene,
    dir: Direction4,
  ): Phaser.GameObjects.Text {
    return scene.add
      .text(0, 0, dir, {
        fontFamily: 'Consolas, "Courier New", monospace',
        fontSize: '12px',
        fontStyle: 'bold',
        color: '#c4b5fd',
        backgroundColor: '#020617cc',
        padding: { x: 5, y: 2 },
      })
      .setOrigin(0.5)
      .setDepth(32)
      .setVisible(false);
  }

  private hideAll(): void {
    this.underGraphics.clear();
    this.overGraphics.clear();
    for (const dir of DIRECTIONS) {
      this.quadrantLabels[dir].setVisible(false);
    }
    this.startRadiusLabel.setVisible(false);
    this.deadzoneRadiusLabel.setVisible(false);
    this.hitboxLabel.setVisible(false);
    this.legendText.setVisible(false);
  }

  render(enabled: boolean, snapshot: DebugOverlaySnapshot): void {
    if (!enabled) {
      this.hideAll();
      return;
    }

    const tile = this.tileSizePx;
    this.underGraphics.clear();
    this.overGraphics.clear();
    this.legendText.setVisible(true);

    // 1. Cover ('#') and outer wall collision boxes
    for (const box of this.coverBoxes) {
      const px = box.x * tile;
      const py = box.y * tile;
      if (box.isBorder) {
        this.underGraphics.lineStyle(1, 0xf43f5e, 0.35);
        this.underGraphics.strokeRect(px + 1, py + 1, tile - 2, tile - 2);
      } else {
        this.underGraphics.fillStyle(0xf43f5e, 0.14);
        this.underGraphics.fillRect(px + 1, py + 1, tile - 2, tile - 2);
        this.underGraphics.lineStyle(1.5, 0xfb7185, 0.85);
        this.underGraphics.strokeRect(px + 1, py + 1, tile - 2, tile - 2);
        // Subtle corner diagonal tick to mark solid cover
        this.underGraphics.lineStyle(1, 0xfda4af, 0.45);
        this.underGraphics.lineBetween(px + 4, py + 4, px + tile - 4, py + tile - 4);
      }
    }

    // 1b. Other fighters' collision hitboxes & occupied tiles
    for (const other of snapshot.otherFighters) {
      if (other.respawnTicks > 0) continue;
      const ox = other.logicX * tile;
      const oy = other.logicY * tile;
      const orPx = other.radius * tile;
      const boxColor =
        other.staggerTicks > 0
          ? other.staggerReason === 'intercept'
            ? 0xf59e0b
            : 0xf87171
          : other.invulnerableTicks > 0 || other.skillCastPhase === 'startup'
            ? 0x67e8f9
            : other.steelBuffTicks > 0
              ? 0x22d3ee
              : other.team === 'red'
                ? 0xfb7185
                : 0x60a5fa;
      this.underGraphics.lineStyle(1.5, boxColor, 0.7);
      this.underGraphics.strokeRect(
        other.occupiedTile.x * tile + 1,
        other.occupiedTile.y * tile + 1,
        tile - 2,
        tile - 2,
      );
      this.overGraphics.lineStyle(2, boxColor, 0.95);
      this.overGraphics.strokeCircle(ox, oy, orPx);
      if (other.staggerTicks > 0) {
        this.overGraphics.lineStyle(2, boxColor, 0.85);
        this.overGraphics.strokeCircle(ox, oy, orPx + 5);
      }
      this.overGraphics.lineStyle(1.5, boxColor, 0.9);
      this.overGraphics.lineBetween(ox - 4, oy, ox + 4, oy);
      this.overGraphics.lineBetween(ox, oy - 4, ox, oy + 4);
    }

    // 1c. Active projectiles (Coin Shuriken) swept hitbox circles & deflected halo
    for (const proj of snapshot.projectiles) {
      const px = proj.logicX * tile;
      const py = proj.logicY * tile;
      const prPx = proj.radius * tile;
      const projColor = proj.team === 'red' ? 0xfacc15 : 0x38bdf8;
      this.overGraphics.lineStyle(2, projColor, 0.95);
      this.overGraphics.strokeCircle(px, py, prPx);
      if (proj.deflectedCount > 0) {
        this.overGraphics.lineStyle(2, 0x22d3ee, 0.9);
        this.overGraphics.strokeCircle(px, py, prPx + 5);
      }
      this.overGraphics.lineStyle(1.5, 0xfef08a, 0.9);
      this.overGraphics.lineBetween(px - 3, py, px + 3, py);
      this.overGraphics.lineBetween(px, py - 3, px, py + 3);
    }

    // 1d. Map coin pickups & kill-drop coin bags collision circles
    for (const bag of snapshot.coinPickups) {
      const bx = bag.x * tile;
      const by = bag.y * tile;
      const brPx = bag.radius * tile;
      if (bag.active) {
        const bagColor =
          bag.kind === 'kill_drop'
            ? bag.eligibleTeam === 'red'
              ? 0xf87171
              : bag.eligibleTeam === 'blue'
                ? 0x60a5fa
                : 0xfb923c
            : bag.kind === 'center'
              ? 0xfacc15
              : 0xf59e0b;
        this.underGraphics.lineStyle(1.5, bagColor, 0.7);
        this.underGraphics.strokeRect(bag.tile.x * tile + 2, bag.tile.y * tile + 2, tile - 4, tile - 4);
        this.overGraphics.lineStyle(2, bagColor, 0.95);
        this.overGraphics.strokeCircle(bx, by, brPx);
      } else {
        this.underGraphics.lineStyle(1.2, 0x94a3b8, 0.5);
        this.underGraphics.strokeCircle(bx, by, brPx);
      }
    }

    // 1e. Bot AI 4-way BFS planned path & target tile markers
    for (const bot of snapshot.bots) {
      if (bot.plannedPath.length === 0) continue;
      const botBox = snapshot.otherFighters.find((f) => f.id === bot.fighterId);
      let prevX = botBox ? botBox.logicX * tile : (bot.plannedPath[0]!.x + 0.5) * tile;
      let prevY = botBox ? botBox.logicY * tile : (bot.plannedPath[0]!.y + 0.5) * tile;

      this.underGraphics.lineStyle(2, 0xe879f9, 0.85);
      for (const step of bot.plannedPath) {
        const cx = (step.x + 0.5) * tile;
        const cy = (step.y + 0.5) * tile;
        drawDashedLine(this.underGraphics, prevX, prevY, cx, cy, 6, 4);
        this.underGraphics.fillStyle(0xe879f9, 0.55);
        this.underGraphics.fillCircle(cx, cy, 3);
        prevX = cx;
        prevY = cy;
      }

      const endTile = bot.targetTile ?? bot.plannedPath[bot.plannedPath.length - 1]!;
      const ex = endTile.x * tile;
      const ey = endTile.y * tile;
      this.underGraphics.lineStyle(2, 0xf0abfc, 0.95);
      this.underGraphics.strokeRect(ex + 5, ey + 5, tile - 10, tile - 10);
    }

    const { actor, input } = snapshot;
    if (!actor || actor.respawnTicks > 0) {
      for (const dir of DIRECTIONS) {
        this.quadrantLabels[dir].setVisible(false);
      }
      this.startRadiusLabel.setVisible(false);
      this.deadzoneRadiusLabel.setVisible(false);
      this.hitboxLabel.setVisible(false);
      return;
    }

    const renderPxX = actor.renderX * tile;
    const renderPxY = actor.renderY * tile;
    const logicPxX = actor.logicX * tile;
    const logicPxY = actor.logicY * tile;

    // 2. Highlight blocked cardinal neighbor tiles immediately adjacent to the actor
    const neighborOffsets: Array<{ dir: Direction4; dx: number; dy: number }> = [
      { dir: 'N', dx: 0, dy: -1 },
      { dir: 'S', dx: 0, dy: 1 },
      { dir: 'E', dx: 1, dy: 0 },
      { dir: 'W', dx: -1, dy: 0 },
    ];
    for (const n of neighborOffsets) {
      if (!actor.adjacentWalkable[n.dir]) {
        const nx = (actor.occupiedTile.x + n.dx) * tile;
        const ny = (actor.occupiedTile.y + n.dy) * tile;
        this.underGraphics.lineStyle(2.5, 0xfb7185, 1);
        this.underGraphics.strokeRect(nx + 2, ny + 2, tile - 4, tile - 4);
      }
    }

    // 3. Active 4-quadrant sector highlight & ±45° partition lines
    const { quadrants } = actor;
    const wedgeRadiusPx = 2.8 * tile;
    const { start, end } = quadrantAngleBoundsRad(quadrants.activeQuadrant);
    this.underGraphics.fillStyle(0xa78bfa, 0.11);
    this.underGraphics.slice(renderPxX, renderPxY, wedgeRadiusPx, start, end, false);
    this.underGraphics.fillPath();

    this.underGraphics.lineStyle(1.5, 0xa78bfa, 0.65);
    drawDashedLine(
      this.underGraphics,
      quadrants.diagonalNwSe.x1 * tile,
      quadrants.diagonalNwSe.y1 * tile,
      quadrants.diagonalNwSe.x2 * tile,
      quadrants.diagonalNwSe.y2 * tile,
    );
    drawDashedLine(
      this.underGraphics,
      quadrants.diagonalNeSw.x1 * tile,
      quadrants.diagonalNeSw.y1 * tile,
      quadrants.diagonalNeSw.x2 * tile,
      quadrants.diagonalNeSw.y2 * tile,
    );

    for (const dir of DIRECTIONS) {
      const pos = quadrants.labelPositions[dir];
      const isActive = dir === quadrants.activeQuadrant;
      const label = this.quadrantLabels[dir];
      label
        .setText(isActive ? `[${dir}]` : dir)
        .setColor(isActive ? '#fef08a' : '#c4b5fd')
        .setPosition(pos.x * tile, pos.y * tile)
        .setVisible(true);
    }

    // 4. Actor's current occupied grid tile box
    const occPxX = actor.occupiedTile.x * tile;
    const occPxY = actor.occupiedTile.y * tile;
    this.underGraphics.fillStyle(0x4ade80, 0.08);
    this.underGraphics.fillRect(occPxX + 1, occPxY + 1, tile - 2, tile - 2);
    this.underGraphics.lineStyle(1.5, 0x4ade80, 0.75);
    this.underGraphics.strokeRect(occPxX + 1, occPxY + 1, tile - 2, tile - 2);

    // 4b. Weapon 9-grid attack cells during startup / active phases
    if (actor.attackPhase === 'startup' || actor.attackPhase === 'active') {
      const isActive = actor.attackPhase === 'active';
      for (const cell of actor.attackActiveTiles) {
        const cx = cell.x * tile;
        const cy = cell.y * tile;
        this.underGraphics.fillStyle(isActive ? 0xfacc15 : 0x38bdf8, isActive ? 0.22 : 0.1);
        this.underGraphics.fillRect(cx + 2, cy + 2, tile - 4, tile - 4);
        this.underGraphics.lineStyle(isActive ? 2.5 : 1.5, isActive ? 0xfef08a : 0x7dd3fc, isActive ? 0.98 : 0.7);
        this.underGraphics.strokeRect(cx + 2, cy + 2, tile - 4, tile - 4);
      }
      for (const cell of actor.attackBlockedTiles) {
        const cx = cell.x * tile;
        const cy = cell.y * tile;
        this.underGraphics.lineStyle(2, 0xf87171, 0.9);
        this.underGraphics.strokeRect(cx + 3, cy + 3, tile - 6, tile - 6);
      }
    }

    // 5. Generous drag-start circle (1.0 tile) & deadzone circle (0.5 tile)
    const startRadiusPx = actor.dragStartRadiusTiles * tile;
    const deadzoneRadiusPx = actor.dragDeadzoneTiles * tile;
    const collisionRadiusPx = actor.collisionRadiusTiles * tile;

    const startColor = input.inStartRadius ? 0x34d399 : 0x22d3ee;
    this.overGraphics.fillStyle(startColor, input.inStartRadius ? 0.08 : 0.03);
    this.overGraphics.fillCircle(renderPxX, renderPxY, startRadiusPx);
    this.overGraphics.lineStyle(2, startColor, 0.9);
    this.overGraphics.strokeCircle(renderPxX, renderPxY, startRadiusPx);

    const deadzoneColor = input.inDeadzone || actor.isHoldingDeadzone ? 0xfacc15 : 0xf59e0b;
    this.overGraphics.fillStyle(
      deadzoneColor,
      input.inDeadzone || actor.isHoldingDeadzone ? 0.2 : 0.07,
    );
    this.overGraphics.fillCircle(renderPxX, renderPxY, deadzoneRadiusPx);
    this.overGraphics.lineStyle(2, deadzoneColor, 0.95);
    this.overGraphics.strokeCircle(renderPxX, renderPxY, deadzoneRadiusPx);

    // 6. Logical 30Hz collision hitbox circle + exact center crosshair
    this.overGraphics.lineStyle(2, 0x4ade80, 1);
    this.overGraphics.strokeCircle(logicPxX, logicPxY, collisionRadiusPx);
    this.overGraphics.lineStyle(1.5, 0x4ade80, 0.95);
    this.overGraphics.lineBetween(logicPxX - 5, logicPxY, logicPxX + 5, logicPxY);
    this.overGraphics.lineBetween(logicPxX, logicPxY - 5, logicPxX, logicPxY + 5);

    // During dash, connect render-interpolated center to exact 30Hz logic tick center
    if (Math.hypot(logicPxX - renderPxX, logicPxY - renderPxY) > 0.5) {
      this.overGraphics.lineStyle(1.5, 0xf472b6, 0.9);
      this.overGraphics.lineBetween(renderPxX, renderPxY, logicPxX, logicPxY);
    }

    // 7. Pointer vector from actor center to pointer world position
    if (input.pointerWorld !== null) {
      const ptrPxX = input.pointerWorld.x * tile;
      const ptrPxY = input.pointerWorld.y * tile;
      this.overGraphics.lineStyle(1.25, 0xe2e8f0, 0.55);
      this.overGraphics.lineBetween(renderPxX, renderPxY, ptrPxX, ptrPxY);
      this.overGraphics.fillStyle(0xf8fafc, 0.95);
      this.overGraphics.fillCircle(ptrPxX, ptrPxY, 2.5);
    }

    // 8. Radius callout labels positioned along diagonal rims (avoiding N/S/E/W labels)
    const diagFactor = Math.SQRT1_2;
    this.startRadiusLabel
      .setText(`起拖 R=${actor.dragStartRadiusTiles.toFixed(2)}`)
      .setPosition(
        renderPxX - startRadiusPx * diagFactor - 2,
        renderPxY - startRadiusPx * diagFactor - 2,
      )
      .setVisible(true);

    this.deadzoneRadiusLabel
      .setText(`死區 R=${actor.dragDeadzoneTiles.toFixed(2)}`)
      .setPosition(
        renderPxX + deadzoneRadiusPx * diagFactor + 4,
        renderPxY + deadzoneRadiusPx * diagFactor + 4,
      )
      .setVisible(true);

    this.hitboxLabel
      .setText(`判定 R=${actor.collisionRadiusTiles.toFixed(2)}`)
      .setPosition(
        logicPxX - collisionRadiusPx * diagFactor - 4,
        logicPxY + collisionRadiusPx * diagFactor + 4,
      )
      .setVisible(true);
  }
}
