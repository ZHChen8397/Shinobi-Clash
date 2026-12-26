import { describe, expect, it } from 'vitest';
import {
  InputMapper,
  MOUSE_BUTTON_LEFT,
  MOUSE_BUTTON_RIGHT,
  SimulationWorld,
  loadDefaultGameConfig,
  resolveCardinalGridTarget,
  resolveQuadrantFacing,
} from '../src/index.js';

describe('[S0.2-U2] shared-sim — 純 4 方位格線拖曳放開與 InputMapper', () => {
  it('點擊角色寬容吸附圓外或按滑鼠右鍵：應拒絕起拖且僅更新懸停 4 象限面朝', () => {
    const mapper = new InputMapper({
      dragStartRadiusTiles: 1.0,
      dragDeadzoneTiles: 0.5,
      mapWidth: 21,
      mapHeight: 15,
    });

    // Pointer far from character at (5.5, 7.5)
    mapper.setPointerWorldPosition(10.5, 7.5);
    expect(mapper.handlePointerDown(MOUSE_BUTTON_LEFT, 5.5, 7.5, true)).toBe(false);
    expect(mapper.isDragArmed()).toBe(false);

    // Hover still updates 4-quadrant facing without emitting any moveCommand
    mapper.setPointerWorldPosition(5.5, 3.2);
    expect(mapper.sampleInput(5.5, 7.5, 'E')).toEqual({
      moveCommand: null,
      holdInDeadzone: false,
      facingOverride: 'N',
      attackCommand: false,
      weaponSwitch: null,
      skillSlotCommand: null,
      itemSlotCommand: null,
      shurikenThrowDir: null,
    });

    // Right click inside start radius is reserved for S1.2 attack and must not arm drag
    mapper.setPointerWorldPosition(5.6, 7.5);
    expect(mapper.handlePointerDown(MOUSE_BUTTON_RIGHT, 5.5, 7.5, true)).toBe(false);
    expect(mapper.isDragArmed()).toBe(false);
  });

  it('在寬容吸附圓內起拖至任意斜向座標或畫布邊界外：應依角色十字軸投影鎖定純 4 方位格線並夾限外牆', () => {
    // Character at tile (5, 7) -> center (5.5, 7.5); cursor at (9.4, 8.9) -> |dx|=3.9 > |dy|=1.4 -> East to (9, 7)
    const eastPreview = resolveCardinalGridTarget({
      originX: 5.5,
      originY: 7.5,
      pointerX: 9.4,
      pointerY: 8.9,
      deadzoneTiles: 0.5,
      mapWidth: 21,
      mapHeight: 15,
      fallbackFacing: 'E',
    });
    expect(eastPreview.direction).toBe('E');
    expect(eastPreview.inDeadzone).toBe(false);
    expect(eastPreview.targetTile).toEqual({ x: 9, y: 7 });
    expect(eastPreview.pathTiles).toEqual([
      { x: 6, y: 7 },
      { x: 7, y: 7 },
      { x: 8, y: 7 },
      { x: 9, y: 7 },
    ]);

    // Dragging past North outer wall clamps cleanly to y = 1
    const northClamped = resolveCardinalGridTarget({
      originX: 5.5,
      originY: 3.5,
      pointerX: 5.7,
      pointerY: -2.0,
      deadzoneTiles: 0.5,
      mapWidth: 21,
      mapHeight: 15,
      fallbackFacing: 'E',
    });
    expect(northClamped.direction).toBe('N');
    expect(northClamped.targetTile).toEqual({ x: 5, y: 1 });
    expect(northClamped.pathTiles).toEqual([
      { x: 5, y: 2 },
      { x: 5, y: 1 },
    ]);

    // 4-quadrant ±45° helper check
    expect(resolveQuadrantFacing(2, 0.5, 'N')).toBe('E');
    expect(resolveQuadrantFacing(-2, -1.9, 'N')).toBe('W');
    expect(resolveQuadrantFacing(0.5, 2, 'E')).toBe('S');
    expect(resolveQuadrantFacing(-0.5, -2, 'E')).toBe('N');
    expect(resolveQuadrantFacing(0.03, -0.02, 'W', 0.12)).toBe('W');
  });

  it('在死區內長按或拖回死區放開、以及失焦重置：應標記死區停步並取消移動指令', () => {
    const mapper = new InputMapper({
      dragStartRadiusTiles: 1.0,
      dragDeadzoneTiles: 0.5,
      mapWidth: 21,
      mapHeight: 15,
    });

    // Press inside forgiveness ring (0.7 tiles East of (5.5, 7.5))
    mapper.setPointerWorldPosition(6.2, 7.5);
    expect(mapper.handlePointerDown(MOUSE_BUTTON_LEFT, 5.5, 7.5, true)).toBe(true);
    expect(mapper.isDragArmed()).toBe(true);

    // Drag back inside deadzone (dist = 0.2 <= 0.5)
    mapper.setPointerWorldPosition(5.7, 7.5);
    const holding = mapper.sampleInput(5.5, 7.5, 'E', false);
    expect(holding.moveCommand).toBeNull();
    expect(holding.holdInDeadzone).toBe(true);

    // Release inside deadzone cancels move cleanly
    expect(mapper.handlePointerUp(MOUSE_BUTTON_LEFT, 5.5, 7.5, 'E')).toBe(true);
    expect(mapper.isDragArmed()).toBe(false);
    expect(mapper.sampleInput(5.5, 7.5, 'E', false).moveCommand).toBeNull();

    // Blur/reset cancels an armed drag
    mapper.setPointerWorldPosition(6.1, 7.5);
    mapper.handlePointerDown(MOUSE_BUTTON_LEFT, 5.5, 7.5, true);
    mapper.setPointerWorldPosition(9.5, 7.5);
    mapper.resetInput();
    expect(mapper.isDragArmed()).toBe(false);
    expect(mapper.sampleInput(5.5, 7.5, 'E', false).moveCommand).toBeNull();
  });

  it('放開左鍵提交移動至抵達目標格：應於固定 dashDurationTicks 內完成 4 方位緩出衝刺、途中鎖定並精準停於格心', () => {
    const config = loadDefaultGameConfig();
    const { dragStartRadiusTiles, dragDeadzoneTiles, dashDurationTicks } = config.balance.fighter;
    const world = new SimulationWorld(config);
    // Open horizontal corridor row y=3 in arena_01
    world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 2, y: 3 }, facing: 'E' });

    const mapper = new InputMapper({
      dragStartRadiusTiles,
      dragDeadzoneTiles,
      mapWidth: config.map.width,
      mapHeight: config.map.height,
    });

    // Arm drag near (2.5, 3.5), drag to (6.4, 4.2) -> cardinal East target (6, 3) (4 tiles)
    mapper.setPointerWorldPosition(2.8, 3.6);
    expect(mapper.handlePointerDown(MOUSE_BUTTON_LEFT, 2.5, 3.5, true)).toBe(true);
    mapper.setPointerWorldPosition(6.4, 4.2);

    // While still holding left button, character MUST NOT move yet (Drag-and-Release)
    const heldInput = mapper.sampleInput(2.5, 3.5, 'E', false);
    expect(heldInput.moveCommand).toBeNull();
    world.step({ p1: heldInput });
    expect(world.getFighter('p1')!.x).toBe(2.5);
    expect(world.getFighter('p1')!.y).toBe(3.5);
    expect(world.getFighter('p1')!.isMoving).toBe(false);

    // Release left button -> latches moveCommand { x: 6, y: 3 }
    expect(mapper.handlePointerUp(MOUSE_BUTTON_LEFT, 2.5, 3.5, 'E')).toBe(true);

    // Tick 1 consumes moveCommand, bursts via quadratic ease-out, and locks transit
    const commitInput = mapper.sampleInput(2.5, 3.5, 'E', false);
    expect(commitInput.moveCommand).toEqual({ x: 6, y: 3 });
    world.step({ p1: commitInput });

    const inTransit = world.getFighter('p1')!;
    const expectedTick1Progress = 1 - Math.pow(1 - 1 / dashDurationTicks, 2);
    expect(inTransit.isMoving).toBe(true);
    expect(inTransit.moveDir).toBe('E');
    expect(inTransit.x).toBeCloseTo(2.5 + 4 * expectedTick1Progress, 6);
    expect(inTransit.y).toBe(3.5); // Strict 4-way: zero Y drift
    expect(inTransit.vy).toBe(0);

    // Attempt to start a new drag or inject a conflicting South moveCommand mid-transit -> MUST be rejected!
    mapper.setPointerWorldPosition(inTransit.x, inTransit.y);
    expect(mapper.handlePointerDown(MOUSE_BUTTON_LEFT, inTransit.x, inTransit.y, !inTransit.isMoving)).toBe(false);
    world.step({
      p1: { moveCommand: { x: 3, y: 12 }, holdInDeadzone: true, facingOverride: 'N' },
    });
    const stillLocked = world.getFighter('p1')!;
    expect(stillLocked.isMoving).toBe(true);
    expect(stillLocked.moveDir).toBe('E');
    expect(stillLocked.facing).toBe('E');
    expect(stillLocked.y).toBe(3.5);
    expect(stillLocked.isHoldingDeadzone).toBe(false);

    // Step remaining ticks until arrival (total dashDurationTicks = 5; 2 already ran -> 3 more)
    for (let i = 0; i < dashDurationTicks - 2; i += 1) {
      world.step({ p1: { moveCommand: null, holdInDeadzone: false, facingOverride: null } });
    }

    const arrived = world.getFighter('p1')!;
    expect(arrived.x).toBe(6.5);
    expect(arrived.y).toBe(3.5);
    expect(arrived.isMoving).toBe(false);
    expect(arrived.moveDir).toBeNull();
    expect(arrived.moveTargetX).toBeNull();
    expect(arrived.moveTargetY).toBeNull();

    // Next idle tick has zero velocity and is unlocked for a fresh short 2-tile dash in same duration
    world.step({ p1: { moveCommand: null, holdInDeadzone: false, facingOverride: 'S' } });
    const idle = world.getFighter('p1')!;
    expect(idle.vx).toBe(0);
    expect(idle.vy).toBe(0);
    expect(idle.facing).toBe('S');

    // Short 2-tile South dash from (6, 3) -> (6, 5) also completes in exact dashDurationTicks (5 ticks ≈ 167ms)
    world.step({ p1: { moveCommand: { x: 6, y: 5 }, holdInDeadzone: false, facingOverride: null } });
    for (let i = 1; i < dashDurationTicks; i += 1) {
      expect(world.getFighter('p1')!.isMoving).toBe(true);
      world.step({ p1: { moveCommand: null, holdInDeadzone: false, facingOverride: null } });
    }
    const shortArrived = world.getFighter('p1')!;
    expect(shortArrived.x).toBe(6.5);
    expect(shortArrived.y).toBe(5.5);
    expect(shortArrived.isMoving).toBe(false);
  });

  it('對模擬核心直接傳入斜向或越界目標格：應強制投影為純 4 方位並夾限於外牆內', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config);
    // Open horizontal corridor row y=3 in arena_01
    world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 10, y: 3 }, facing: 'E' });

    // Malformed diagonal + out-of-bounds command (x=99, y=6) -> |diffX|=89 > |diffY|=3 -> East clamped to x=19, y=3
    world.step({
      p1: { moveCommand: { x: 99, y: 6 }, holdInDeadzone: false, facingOverride: null },
    });

    const f = world.getFighter('p1')!;
    expect(f.isMoving).toBe(true);
    expect(f.moveDir).toBe('E');
    expect(f.moveTargetX).toBe(19.5);
    expect(f.moveTargetY).toBe(3.5);
    expect(f.y).toBe(3.5);
    expect(f.vy).toBe(0);
  });
});
