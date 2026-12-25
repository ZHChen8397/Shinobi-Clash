import { describe, expect, it } from 'vitest';
import {
  InputMapper,
  MOUSE_BUTTON_LEFT,
  SimulationWorld,
  isTileWalkable,
  loadDefaultGameConfig,
  traceCardinalGridPath,
} from '../src/index.js';

describe('[S0.2-U3] shared-sim — 純 4 方位格線掩體阻擋', () => {
  it('向掩體後方拖曳預覽：應於掩體前最後一個空地格精準截斷並回報阻擋格座標', () => {
    const config = loadDefaultGameConfig();
    const mapper = new InputMapper({
      dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
      dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
      map: config.map,
    });

    // In arena_01, row 7 has cover '#' at (5, 7). Standing at (2, 7) and dragging East to (10, 7):
    expect(isTileWalkable(config.map, 5, 7)).toBe(false);
    mapper.setPointerWorldPosition(2.6, 7.5);
    expect(mapper.handlePointerDown(MOUSE_BUTTON_LEFT, 2.5, 7.5, true)).toBe(true);
    mapper.setPointerWorldPosition(10.5, 7.5);

    const preview = mapper.getDragPreview(2.5, 7.5, 'E');
    expect(preview).not.toBeNull();
    expect(preview?.direction).toBe('E');
    expect(preview?.blocked).toBe(true);
    expect(preview?.blockedTile).toEqual({ x: 5, y: 7 });
    expect(preview?.targetTile).toEqual({ x: 4, y: 7 });
    expect(preview?.pathTiles).toEqual([
      { x: 3, y: 7 },
      { x: 4, y: 7 },
    ]);

    // Release commits truncated target (4, 7), never crossing (5, 7)
    mapper.handlePointerUp(MOUSE_BUTTON_LEFT, 2.5, 7.5, 'E');
    const cmd = mapper.sampleInput(2.5, 7.5, 'E', false);
    expect(cmd.moveCommand).toEqual({ x: 4, y: 7 });
  });

  it('貼牆或緊鄰掩體朝阻擋方向拖曳與送出指令：應保持原地靜止且不產生穿牆或抖動', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config);
    // Standing at (4, 7), directly West of cover (5, 7)
    world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 4, y: 7 }, facing: 'S' });

    const mapper = new InputMapper({
      dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
      dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
      map: config.map,
    });

    mapper.setPointerWorldPosition(4.6, 7.5);
    mapper.handlePointerDown(MOUSE_BUTTON_LEFT, 4.5, 7.5, true);
    mapper.setPointerWorldPosition(8.5, 7.5);

    const preview = mapper.getDragPreview(4.5, 7.5, 'S');
    expect(preview?.blocked).toBe(true);
    expect(preview?.blockedTile).toEqual({ x: 5, y: 7 });
    expect(preview?.targetTile).toBeNull();
    expect(preview?.pathTiles).toEqual([]);

    // Releasing emits null moveCommand
    mapper.handlePointerUp(MOUSE_BUTTON_LEFT, 4.5, 7.5, 'S');
    expect(mapper.sampleInput(4.5, 7.5, 'S', false).moveCommand).toBeNull();

    // Even if a moveCommand straight into cover (5, 7) is injected directly into SimulationWorld,
    // the fighter must NOT move or clip into the cover tile
    world.step({
      p1: { moveCommand: { x: 8, y: 7 }, holdInDeadzone: false, facingOverride: null },
    });
    const after = world.getFighter('p1')!;
    expect(after.isMoving).toBe(false);
    expect(after.x).toBe(4.5);
    expect(after.y).toBe(7.5);
    expect(after.vx).toBe(0);
    expect(after.vy).toBe(0);
    expect(after.facing).toBe('E');
  });

  it('對模擬核心直接送出穿越掩體的遠方目標格：應由核心強制截斷於掩體前一格，絕不穿牆', () => {
    const config = loadDefaultGameConfig();
    const { dashDurationTicks } = config.balance.fighter;
    const world = new SimulationWorld(config);
    // Center tile (10, 7) has pillars North at (10, 4), South at (10, 10), East at (15, 7), West at (5, 7)
    world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 10, y: 7 }, facing: 'E' });

    // Inject North command across pillar (10, 4) to (10, 1) -> MUST stop cleanly at (10, 5)
    world.step({
      p1: { moveCommand: { x: 10, y: 1 }, holdInDeadzone: false, facingOverride: null },
    });
    expect(world.getFighter('p1')!.moveTargetX).toBe(10.5);
    expect(world.getFighter('p1')!.moveTargetY).toBe(5.5);

    for (let i = 1; i < dashDurationTicks; i += 1) {
      world.step({ p1: { moveCommand: null, holdInDeadzone: false, facingOverride: null } });
    }
    const northStopped = world.getFighter('p1')!;
    expect(northStopped.x).toBe(10.5);
    expect(northStopped.y).toBe(5.5);
    expect(northStopped.isMoving).toBe(false);

    // Inject South command across pillar (10, 10) to (10, 13) -> MUST stop cleanly at (10, 9)
    world.step({
      p1: { moveCommand: { x: 10, y: 13 }, holdInDeadzone: false, facingOverride: null },
    });
    for (let i = 1; i < dashDurationTicks; i += 1) {
      world.step({ p1: { moveCommand: null, holdInDeadzone: false, facingOverride: null } });
    }
    const southStopped = world.getFighter('p1')!;
    expect(southStopped.x).toBe(10.5);
    expect(southStopped.y).toBe(9.5);
    expect(southStopped.isMoving).toBe(false);
  });

  it('在單塊掩體四周依序沿 4 方位繞行並檢查異常出生點：應嚴格停於格心、不滑牆且禁止出生於掩體內', () => {
    const config = loadDefaultGameConfig();
    const { dashDurationTicks } = config.balance.fighter;
    const world = new SimulationWorld(config);

    // Spawning directly on cover '#' (10, 4) must be rejected
    expect(() =>
      world.spawnFighter({ id: 'bad', team: 'blue', tile: { x: 10, y: 4 } }),
    ).toThrow();

    // Walk a full rectangle around pillar (10, 4): (9, 3) -> (11, 3) -> (11, 5) -> (9, 5) -> (9, 3)
    world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 9, y: 3 }, facing: 'E' });
    const loopWaypoints = [
      { x: 11, y: 3 },
      { x: 11, y: 5 },
      { x: 9, y: 5 },
      { x: 9, y: 3 },
    ];

    for (const wp of loopWaypoints) {
      world.step({ p1: { moveCommand: wp, holdInDeadzone: false, facingOverride: null } });
      for (let i = 1; i < dashDurationTicks; i += 1) {
        world.step({ p1: { moveCommand: null, holdInDeadzone: false, facingOverride: null } });
      }
      const f = world.getFighter('p1')!;
      expect(f.x).toBe(wp.x + 0.5);
      expect(f.y).toBe(wp.y + 0.5);
      expect(f.isMoving).toBe(false);
    }

    // Raycast sanity check directly into outer border
    const westWallRay = traceCardinalGridPath(config.map, { x: 2, y: 1 }, 'W', 5);
    expect(westWallRay.targetTile).toEqual({ x: 1, y: 1 });
    expect(westWallRay.blocked).toBe(true);
    expect(westWallRay.blockedTile).toEqual({ x: 0, y: 1 });
  });
});
