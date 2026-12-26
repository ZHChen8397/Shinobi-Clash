import { describe, expect, it } from 'vitest';
import {
  InputMapper,
  MOUSE_BUTTON_LEFT,
  SimulationWorld,
  computeMoveSpBudget,
  loadDefaultGameConfig,
  resolveCardinalGridTarget,
} from '../src/index.js';

describe('[S1.1-U1] shared-sim — 原版體技魂資源與移動即耗技', () => {
  it('執行 4 方位衝刺移動：應隨緩出進度扣除技（SP）、抵達精準扣足格數費用並於低技觸發警示', () => {
    const config = loadDefaultGameConfig();
    const { dashDurationTicks, moveSpCostPerTile, maxHp, maxSp } = config.balance.fighter;
    const world = new SimulationWorld(config);
    // Open corridor row y = 3
    const spawned = world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 2, y: 3 }, facing: 'E' });

    expect(spawned.hp).toBe(maxHp);
    expect(spawned.sp).toBe(maxSp);
    expect(spawned.soul).toBe(0);
    expect(spawned.lowSpWarning).toBe(false);

    // Dash 5 tiles East: (2, 3) -> (7, 3), total cost = 5 * 8 = 40 SP
    world.step({ p1: { moveCommand: { x: 7, y: 3 }, holdInDeadzone: false, facingOverride: null } });

    // After tick 1, SP should already drop proportionally along the ease-out curve
    const afterTick1 = world.getFighter('p1')!;
    const expectedTick1Eased = 1 - Math.pow(1 - 1 / dashDurationTicks, 2);
    expect(afterTick1.isMoving).toBe(true);
    expect(afterTick1.sp).toBeCloseTo(maxSp - 5 * moveSpCostPerTile * expectedTick1Eased, 6);

    for (let i = 1; i < dashDurationTicks; i += 1) {
      world.step({ p1: { moveCommand: null, holdInDeadzone: false, facingOverride: null } });
    }

    const afterFirstDash = world.getFighter('p1')!;
    expect(afterFirstDash.isMoving).toBe(false);
    expect(afterFirstDash.x).toBe(7.5);
    expect(afterFirstDash.sp).toBe(maxSp - 5 * moveSpCostPerTile); // 60 SP
    expect(afterFirstDash.lowSpWarning).toBe(false);

    // Second dash 7 tiles East: (7, 3) -> (14, 3), remaining SP = 100 - 12 * 7 = 16 SP (<= 20% warning!)
    world.step({ p1: { moveCommand: { x: 14, y: 3 }, holdInDeadzone: false, facingOverride: null } });
    for (let i = 1; i < dashDurationTicks; i += 1) {
      world.step({ p1: { moveCommand: null, holdInDeadzone: false, facingOverride: null } });
    }

    const afterSecondDash = world.getFighter('p1')!;
    expect(afterSecondDash.x).toBe(14.5);
    expect(afterSecondDash.sp).toBe(maxSp - 12 * moveSpCostPerTile);
    expect(afterSecondDash.lowSpWarning).toBe(true);
  });

  it('單次拖曳超過剩餘 SP 可負擔距離或 SP 不足 1 格（zeroSpMoveFactor=0）：應雙重截斷並於技耗盡強制停步且保留死區起拖', () => {
    const config = loadDefaultGameConfig();
    const { dashDurationTicks, dragStartRadiusTiles, dragDeadzoneTiles, moveSpCostPerTile } =
      config.balance.fighter;
    const world = new SimulationWorld(config);
    // Open corridor row y = 3, start with 25 SP -> floor(25 / 8) = 3 tiles max
    world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 2, y: 3 }, facing: 'E', sp: 25 });

    const mapper = new InputMapper({
      dragStartRadiusTiles,
      dragDeadzoneTiles,
      map: config.map,
    });

    const p1 = world.getFighter('p1')!;
    const budget = computeMoveSpBudget(p1.sp, p1.infiniteSpTicks, config.balance.fighter);
    expect(budget.maxTiles).toBe(3);
    expect(budget.canMove).toBe(true);

    // Drag 10 tiles East to (12, 3) -> preview MUST truncate at 3 tiles -> (5, 3)
    mapper.setPointerWorldPosition(2.6, 3.5);
    expect(mapper.handlePointerDown(MOUSE_BUTTON_LEFT, p1.x, p1.y, true)).toBe(true);
    mapper.setPointerWorldPosition(12.5, 3.5);

    const preview = mapper.getDragPreview(p1.x, p1.y, p1.facing, {
      maxMoveSteps: budget.maxTiles,
      spCostPerTile: budget.spCostPerTile,
    });
    expect(preview?.spTruncated).toBe(true);
    expect(preview?.spInsufficient).toBe(false);
    expect(preview?.targetTile).toEqual({ x: 5, y: 3 });
    expect(preview?.pathTiles).toHaveLength(3);
    expect(preview?.estimatedSpCost).toBe(3 * moveSpCostPerTile);

    // Even if an un-truncated command { x: 18, y: 3 } is sent directly to SimulationWorld,
    // authoritative core MUST also truncate at (5, 3) and leave 1 SP
    world.step({ p1: { moveCommand: { x: 18, y: 3 }, holdInDeadzone: false, facingOverride: null } });
    for (let i = 1; i < dashDurationTicks; i += 1) {
      world.step({ p1: { moveCommand: null, holdInDeadzone: false, facingOverride: null } });
    }

    const exhausted = world.getFighter('p1')!;
    expect(exhausted.x).toBe(5.5);
    expect(exhausted.sp).toBe(25 - 3 * moveSpCostPerTile); // < 1 tile cost
    expect(exhausted.lowSpWarning).toBe(true);

    // At 1 SP (< 8 SP/tile) with zeroSpMoveFactor = 0: budget.canMove is false
    const zeroBudget = computeMoveSpBudget(
      exhausted.sp,
      exhausted.infiniteSpTicks,
      config.balance.fighter,
    );
    expect(zeroBudget.canMove).toBe(false);
    expect(zeroBudget.maxTiles).toBe(0);

    // Dragging is still armable (so player can hold in deadzone to charge in U2),
    // but dragging outside deadzone flags spInsufficient and emits no moveCommand
    mapper.resetInput();
    mapper.setPointerWorldPosition(5.55, 3.5);
    expect(mapper.handlePointerDown(MOUSE_BUTTON_LEFT, exhausted.x, exhausted.y, true)).toBe(true);
    expect(mapper.sampleInput(exhausted.x, exhausted.y, exhausted.facing, false).holdInDeadzone).toBe(
      true,
    );

    mapper.setPointerWorldPosition(9.5, 3.5);
    const blockedPreview = mapper.getDragPreview(exhausted.x, exhausted.y, exhausted.facing, {
      maxMoveSteps: zeroBudget.maxTiles,
      spCostPerTile: zeroBudget.spCostPerTile,
    });
    expect(blockedPreview?.spInsufficient).toBe(true);
    expect(blockedPreview?.targetTile).toBeNull();

    mapper.handlePointerUp(MOUSE_BUTTON_LEFT, exhausted.x, exhausted.y, exhausted.facing, {
      maxMoveSteps: zeroBudget.maxTiles,
      spCostPerTile: zeroBudget.spCostPerTile,
    });
    expect(mapper.sampleInput(exhausted.x, exhausted.y, exhausted.facing, false).moveCommand).toBeNull();

    // Direct command injection to world MUST also be rejected (forced stop), while updating facing
    world.step({ p1: { moveCommand: { x: 10, y: 3 }, holdInDeadzone: false, facingOverride: null } });
    const stillStopped = world.getFighter('p1')!;
    expect(stillStopped.isMoving).toBe(false);
    expect(stillStopped.x).toBe(5.5);
    expect(stillStopped.sp).toBe(25 - 3 * moveSpCostPerTile);
  });

  it('將 zeroSpMoveFactor 調整為正數（0.5）：SP 不足 1 格時應允許緩慢跛行 1 格並加長衝刺耗時', () => {
    const config = structuredClone(loadDefaultGameConfig());
    config.balance.fighter.zeroSpMoveFactor = 0.5;
    const baseTicks = config.balance.fighter.dashDurationTicks; // 4
    const expectedLimpTicks = Math.ceil(baseTicks / 0.5); // 8

    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 2, y: 3 }, facing: 'E', sp: 3 });

    const budget = computeMoveSpBudget(3, 0, config.balance.fighter);
    expect(budget.canMove).toBe(true);
    expect(budget.isZeroSpLimp).toBe(true);
    expect(budget.maxTiles).toBe(1);
    expect(budget.dashDurationTicks).toBe(expectedLimpTicks);

    // Attempt 6-tile East dash -> capped to 1-tile limp dash over 8 ticks
    world.step({ p1: { moveCommand: { x: 8, y: 3 }, holdInDeadzone: false, facingOverride: null } });
    const limping = world.getFighter('p1')!;
    expect(limping.isMoving).toBe(true);
    expect(limping.moveTargetX).toBe(3.5);
    expect(limping.moveDurationTicks).toBe(expectedLimpTicks);

    for (let i = 1; i < expectedLimpTicks; i += 1) {
      expect(world.getFighter('p1')!.isMoving).toBe(true);
      world.step({ p1: { moveCommand: null, holdInDeadzone: false, facingOverride: null } });
    }

    const finished = world.getFighter('p1')!;
    expect(finished.isMoving).toBe(false);
    expect(finished.x).toBe(3.5);
    expect(finished.sp).toBe(0);
  });

  it('掩體截斷與 SP 截斷同時存在：應取較短者截斷並精準區分掩體阻擋與技上限', () => {
    const config = loadDefaultGameConfig();
    // Row 7 has cover '#' at (5, 7). Standing at (2, 7) has 2 open tiles before cover: (3, 7), (4, 7).

    // Case A: SP allows 5 tiles, cover stops at 2 tiles -> cover wins
    const coverWins = resolveCardinalGridTarget({
      originX: 2.5,
      originY: 7.5,
      pointerX: 10.5,
      pointerY: 7.5,
      deadzoneTiles: 0.5,
      mapWidth: config.map.width,
      mapHeight: config.map.height,
      map: config.map,
      fallbackFacing: 'E',
      maxMoveSteps: 5,
      spCostPerTile: 8,
    });
    expect(coverWins.targetTile).toEqual({ x: 4, y: 7 });
    expect(coverWins.blocked).toBe(true);
    expect(coverWins.blockedTile).toEqual({ x: 5, y: 7 });
    expect(coverWins.spTruncated).toBe(false);
    expect(coverWins.estimatedSpCost).toBe(16);

    // Case B: SP allows only 1 tile, cover is 2 tiles away -> SP truncation wins (never reaches cover)
    const spWins = resolveCardinalGridTarget({
      originX: 2.5,
      originY: 7.5,
      pointerX: 10.5,
      pointerY: 7.5,
      deadzoneTiles: 0.5,
      mapWidth: config.map.width,
      mapHeight: config.map.height,
      map: config.map,
      fallbackFacing: 'E',
      maxMoveSteps: 1,
      spCostPerTile: 8,
    });
    expect(spWins.targetTile).toEqual({ x: 3, y: 7 });
    expect(spWins.spTruncated).toBe(true);
    expect(spWins.blocked).toBe(false);
    expect(spWins.blockedTile).toBeNull();
    expect(spWins.estimatedSpCost).toBe(8);
  });

  it('啟用神水狀態（infiniteSpTicks）：應零耗技移動且單次格數依當前 SP 決定（保底 sacredWaterMinTiles 格），時效結束後恢復耗技', () => {
    const config = loadDefaultGameConfig();
    const { dashDurationTicks, moveSpCostPerTile, sacredWaterMinTiles } = config.balance.fighter;
    const world = new SimulationWorld(config);
    // Open corridor row y = 3: start with 50 SP -> under Sacred Water, maxTiles = floor(50 / 7) = 7 tiles at 0 SP!
    world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 1, y: 3 }, facing: 'E', sp: 50 });
    world.grantInfiniteSp('p1', 12);

    const expectedReach50 = Math.max(sacredWaterMinTiles, Math.floor(50 / moveSpCostPerTile));
    world.step({ p1: { moveCommand: { x: 19, y: 3 }, holdInDeadzone: false, facingOverride: null } });
    for (let i = 1; i < dashDurationTicks; i += 1) {
      world.step({ p1: { moveCommand: null, holdInDeadzone: false, facingOverride: null } });
    }

    const across = world.getFighter('p1')!;
    expect(across.x).toBe(1 + expectedReach50 + 0.5);
    expect(across.sp).toBe(50); // Zero SP spent while infiniteSpTicks active
    expect(across.infiniteSpTicks).toBe(12 - dashDurationTicks);

    // At 0 SP under Sacred Water, guaranteed floor of sacredWaterMinTiles (3 tiles) still moves at 0 SP!
    const worldZero = new SimulationWorld(config);
    worldZero.spawnFighter({ id: 'p0', team: 'red', tile: { x: 1, y: 3 }, facing: 'E', sp: 0, infiniteSpTicks: 10 });
    worldZero.step({ p0: { moveCommand: { x: 15, y: 3 }, holdInDeadzone: false, facingOverride: null } });
    for (let i = 1; i < dashDurationTicks; i += 1) {
      worldZero.step({ p0: { moveCommand: null, holdInDeadzone: false, facingOverride: null } });
    }
    expect(worldZero.getFighter('p0')!.x).toBe(1 + sacredWaterMinTiles + 0.5);
    expect(worldZero.getFighter('p0')!.sp).toBe(0);

    // Wait for infiniteSpTicks on p1 to expire
    for (let i = 0; i < 12 - dashDurationTicks; i += 1) {
      world.step({ p1: { moveCommand: null, holdInDeadzone: false, facingOverride: null } });
    }
    expect(world.getFighter('p1')!.infiniteSpTicks).toBe(0);

    // Now SP=50 spends real SP again: 2 tiles West -> 50 - 2 * moveSpCostPerTile
    const beforeBackX = Math.floor(world.getFighter('p1')!.x);
    world.step({ p1: { moveCommand: { x: beforeBackX - 2, y: 3 }, holdInDeadzone: false, facingOverride: null } });
    for (let i = 1; i < dashDurationTicks; i += 1) {
      world.step({ p1: { moveCommand: null, holdInDeadzone: false, facingOverride: null } });
    }
    const back = world.getFighter('p1')!;
    expect(back.x).toBe(beforeBackX - 2 + 0.5);
    expect(back.sp).toBe(50 - 2 * moveSpCostPerTile);
  });

  it('資源重置與 1000 Tick 雙世界含耗技重播：應逐位元狀態雜湊完全一致', () => {
    const config = loadDefaultGameConfig();

    const runWorld = () => {
      const world = new SimulationWorld(config);
      world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 2, y: 3 }, facing: 'E' });

      for (let t = 0; t < 1000; t += 1) {
        if (t > 0 && t % 120 === 0) {
          world.resetFighterPosition('p1', 2, 3, 'E', true);
        }
        const phase = t % 30;
        const moveCommand =
          phase === 0
            ? { x: 7, y: 3 }
            : phase === 10
              ? { x: 13, y: 3 }
              : phase === 20
                ? { x: 2, y: 3 }
                : null;
        world.step({
          p1: { moveCommand, holdInDeadzone: false, facingOverride: null },
        });
      }
      return world.getStateHash();
    };

    expect(runWorld()).toBe(runWorld());
  });
});
