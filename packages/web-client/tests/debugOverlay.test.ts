import { describe, expect, it } from 'vitest';
import {
  BotManager,
  InputMapper,
  MOUSE_BUTTON_LEFT,
  SimulationWorld,
  loadDefaultGameConfig,
} from '@shinobi-clash/shared-sim';
import {
  DebugOverlayController,
  buildDebugOverlaySnapshot,
  computeQuadrantGeometry,
  extractCoverTileBoxes,
  formatCompactHudLine,
  formatDebugTelemetryLines,
} from '../src/debug/debugOverlayModel.js';

describe('[S0.2-U4] web-client — F3 Debug 判定框與即時遙測', () => {
  it('F3 快捷鍵切換與按鍵長按防抖：應正確切換開關、忽略重複觸發且放行非 F3 按鍵', () => {
    const controller = new DebugOverlayController();
    expect(controller.isEnabled()).toBe(false);

    // Non-F3 key should not be handled
    expect(controller.handleKeyEvent({ code: 'KeyR', repeat: false })).toEqual({
      handled: false,
      enabled: false,
    });

    // First F3 press turns Debug ON
    expect(controller.handleKeyEvent({ code: 'F3', repeat: false })).toEqual({
      handled: true,
      enabled: true,
    });

    // Holding F3 (repeat: true) keeps handled=true (to prevent browser Find) without toggling off
    expect(controller.handleKeyEvent({ code: 'F3', repeat: true })).toEqual({
      handled: true,
      enabled: true,
    });
    expect(controller.isEnabled()).toBe(true);

    // Second F3 press turns Debug OFF
    expect(controller.handleKeyEvent({ code: 'F3', repeat: false })).toEqual({
      handled: true,
      enabled: false,
    });
  });

  it('±45° 4 象限分區線幾何計算：應精準通過角色中心並裁切於地圖邊界內', () => {
    const geom = computeQuadrantGeometry(2.5, 7.5, 21, 15, 'E');

    // Slope +1 through (2.5, 7.5): from (0, 5) to (10, 15)
    expect(geom.diagonalNwSe).toEqual({
      x1: 0,
      y1: 5,
      x2: 10,
      y2: 15,
    });
    // Slope -1 through (2.5, 7.5): from (0, 10) to (10, 0)
    expect(geom.diagonalNeSw).toEqual({
      x1: 0,
      y1: 10,
      x2: 10,
      y2: 0,
    });
    expect(geom.activeQuadrant).toBe('E');

    // Near top-left corner, label positions remain strictly clamped inside map bounds
    const cornerGeom = computeQuadrantGeometry(1.1, 1.1, 21, 15, 'N', 2.0);
    for (const dir of ['N', 'S', 'E', 'W'] as const) {
      expect(cornerGeom.labelPositions[dir].x).toBeGreaterThanOrEqual(0.45);
      expect(cornerGeom.labelPositions[dir].x).toBeLessThanOrEqual(20.55);
      expect(cornerGeom.labelPositions[dir].y).toBeGreaterThanOrEqual(0.45);
      expect(cornerGeom.labelPositions[dir].y).toBeLessThanOrEqual(14.55);
    }
  });

  it('掩體碰撞框擷取：應區分外牆邊界與場內掩體並與地圖 # 格數量完全一致', () => {
    const config = loadDefaultGameConfig();
    const boxes = extractCoverTileBoxes(config.map);

    const expectedTotal = config.map.rows
      .join('')
      .split('')
      .filter((ch) => ch === '#').length;
    expect(boxes).toHaveLength(expectedTotal);

    const borderTopLeft = boxes.find((b) => b.x === 0 && b.y === 0);
    const interiorCover = boxes.find((b) => b.x === 5 && b.y === 7);
    const centerNorthPillar = boxes.find((b) => b.x === 10 && b.y === 4);

    expect(borderTopLeft?.isBorder).toBe(true);
    expect(interiorCover?.isBorder).toBe(false);
    expect(centerNorthPillar?.isBorder).toBe(false);
  });

  it('即時遙測快照與判定框數據：應準確回報起拖圓、死區圓、鄰格掩體與拖曳射線截斷', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config);
    // Tile (4, 7) is directly West of interior cover '#' at (5, 7)
    world.spawnFighter({ id: 'player_1', team: 'red', tile: { x: 4, y: 7 }, facing: 'E' });

    const mapper = new InputMapper({
      dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
      dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
      map: config.map,
    });

    // 1. Pointer inside deadzone (dist = 0.2 <= 0.5)
    mapper.setPointerWorldPosition(4.7, 7.5);
    const deadzoneSnap = buildDebugOverlaySnapshot({
      config,
      fighter: world.getFighter('player_1'),
      alpha: 0.25,
      simHz: 30,
      renderFps: 60,
      tick: 12,
      ticksExecuted: 1,
      droppedMs: 0,
      stateHash: world.getStateHash(),
      pointer: mapper.getPointerWorldPosition(),
      dragArmed: false,
      dragStartRadiusTiles: mapper.getDragStartRadiusTiles(),
      dragDeadzoneTiles: mapper.getDragDeadzoneTiles(),
      dragPreview: null,
    });
    expect(deadzoneSnap.input.inDeadzone).toBe(true);
    expect(deadzoneSnap.input.inStartRadius).toBe(true);
    expect(deadzoneSnap.actor?.adjacentWalkable).toEqual({
      N: true,
      S: true,
      E: false,
      W: true,
    });
    expect(formatCompactHudLine(deadzoneSnap, false)).toContain('[F3] Debug: OFF');

    // 2. Arm drag inside start radius and pull East into cover (5, 7)
    expect(mapper.handlePointerDown(MOUSE_BUTTON_LEFT, 4.5, 7.5, true)).toBe(true);
    mapper.setPointerWorldPosition(8.5, 7.5);
    const fighter = world.getFighter('player_1')!;
    const preview = mapper.getDragPreview(fighter.x, fighter.y, fighter.facing);

    const dragSnap = buildDebugOverlaySnapshot({
      config,
      fighter,
      alpha: 0.5,
      simHz: 30,
      renderFps: 120,
      tick: 15,
      ticksExecuted: 1,
      droppedMs: 0,
      stateHash: world.getStateHash(),
      pointer: mapper.getPointerWorldPosition(),
      dragArmed: mapper.isDragArmed(),
      dragStartRadiusTiles: mapper.getDragStartRadiusTiles(),
      dragDeadzoneTiles: mapper.getDragDeadzoneTiles(),
      dragPreview: preview,
    });

    expect(dragSnap.input.inStartRadius).toBe(false);
    expect(dragSnap.input.inDeadzone).toBe(false);
    expect(dragSnap.input.dragArmed).toBe(true);

    const lines = formatDebugTelemetryLines(dragSnap);
    expect(lines).toHaveLength(13);
    expect(lines[0]).toContain('[F3 DEBUG]');
    expect(lines[12]).toContain('[MATCH]');
    expect(lines[0]).toContain('Alpha: 0.50');
    expect(lines[1]).toContain('player_1(red)');
    expect(lines[1]).toContain('HP:100/100');
    expect(lines[1]).toContain('SP:100.0/100');
    expect(lines[2]).toContain('Body R=0.38');
    expect(lines[2]).toContain('Start R=1.00');
    expect(lines[2]).toContain('Deadzone R=0.50');
    expect(lines[2]).toContain('E:#');
    expect(lines[3]).toContain('Drag: ARMED');
    expect(lines[4]).toContain('CoverBlock: YES @(5,7)');
    expect(lines[5]).toContain('[WEAPON] 苦無(kunai)');
    expect(lines[6]).toContain('[SKILL] Cast: IDLE');
    expect(lines[7]).toContain('[STEPCANCEL] Phase: IDLE');
    expect(lines[8]).toContain('[PROJ] Active: 0');
    expect(lines[9]).toContain('[ECONOMY]');
    expect(lines[10]).toContain('[ITEM]');
  });

  it('衝刺中邏輯座標與插值座標遙測：應正確計算插值位置與鎖定衝刺進度', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'player_1', team: 'red', tile: { x: 2, y: 7 }, facing: 'E' });

    // Trigger 1 tick of East dash toward (4, 7)
    world.step({
      player_1: {
        moveCommand: { x: 4, y: 7 },
        holdInDeadzone: false,
        facingOverride: null,
      },
    });

    const fighter = world.getFighter('player_1')!;
    const snap = buildDebugOverlaySnapshot({
      config,
      fighter,
      alpha: 0.5,
      simHz: 30,
      renderFps: 60,
      tick: world.getTick(),
      ticksExecuted: 1,
      droppedMs: 0,
      stateHash: world.getStateHash(),
      pointer: null,
      dragArmed: false,
      dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
      dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
      dragPreview: null,
    });

    expect(snap.actor?.isMoving).toBe(true);
    expect(snap.actor?.moveElapsedTicks).toBe(1);
    expect(snap.actor?.moveDurationTicks).toBe(config.balance.fighter.dashDurationTicks);
    expect(snap.actor?.renderX).toBeCloseTo(
      fighter.prevX + (fighter.x - fighter.prevX) * 0.5,
      6,
    );

    const lines = formatDebugTelemetryLines(snap);
    expect(lines[4]).toContain('LOCKED DASH');
    expect(lines[4]).toContain(`1/${config.balance.fighter.dashDurationTicks}T`);
  });

  it('集氣與破氣硬直狀態遙測：應於 HUD 與 F3 面板準確回報起手、集氣與硬直鎖定進度', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'player_1', team: 'red', tile: { x: 4, y: 7 }, facing: 'E', sp: 40 });

    for (let i = 0; i <= config.balance.charge.startupTicks; i += 1) {
      world.step({
        player_1: { moveCommand: null, holdInDeadzone: true, facingOverride: null },
      });
    }

    const chargingSnap = buildDebugOverlaySnapshot({
      config,
      fighter: world.getFighter('player_1'),
      alpha: 0,
      simHz: 30,
      renderFps: 60,
      tick: world.getTick(),
      ticksExecuted: 1,
      droppedMs: 0,
      stateHash: world.getStateHash(),
      pointer: { x: 4.5, y: 7.5 },
      dragArmed: true,
      dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
      dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
      dragPreview: null,
    });
    expect(chargingSnap.actor?.chargePhase).toBe('charging');
    expect(chargingSnap.actor?.stateLabel).toContain('原地集氣中');
    expect(formatCompactHudLine(chargingSnap, false)).toContain('[集氣中]');

    world.applyHit({ targetId: 'player_1', damage: 15 });
    const staggeredSnap = buildDebugOverlaySnapshot({
      config,
      fighter: world.getFighter('player_1'),
      alpha: 0,
      simHz: 30,
      renderFps: 60,
      tick: world.getTick(),
      ticksExecuted: 1,
      droppedMs: 0,
      stateHash: world.getStateHash(),
      pointer: { x: 4.5, y: 7.5 },
      dragArmed: false,
      dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
      dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
      dragPreview: null,
    });
    expect(staggeredSnap.actor?.staggerTicks).toBe(config.balance.charge.breakStaggerTicks);
    expect(staggeredSnap.actor?.stateLabel).toContain('破氣硬直');
    expect(formatCompactHudLine(staggeredSnap, false)).toContain('[破氣:14T]');
    expect(formatDebugTelemetryLines(staggeredSnap)[4]).toContain('STAGGER LOCKED');
  });

  it('衝撞退場與敵方判定框遙測：應於 F3 快照包含敵方判定框、魂飛魄散倒數與擊殺比分', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'player_1', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', sp: 100 });
    world.spawnFighter({ id: 'dummy_blue', team: 'blue', tile: { x: 8, y: 7 }, facing: 'W', hp: 100 });

    world.step({
      player_1: { moveCommand: { x: 10, y: 7 }, holdInDeadzone: false, facingOverride: null },
    });

    const snap = buildDebugOverlaySnapshot({
      config,
      fighter: world.getFighter('dummy_blue'),
      otherFighters: [world.getFighter('player_1')!],
      teamKills: world.getTeamKills(),
      alpha: 0,
      simHz: 30,
      renderFps: 60,
      tick: world.getTick(),
      ticksExecuted: 1,
      droppedMs: 0,
      stateHash: world.getStateHash(),
      pointer: null,
      dragArmed: false,
      dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
      dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
      dragPreview: null,
    });

    expect(snap.actor?.respawnReason).toBe('scatter');
    expect(snap.actor?.respawnTicks).toBe(config.balance.dashCollision.vanishRespawnTicks);
    expect(snap.otherFighters).toHaveLength(1);
    expect(snap.otherFighters[0]?.id).toBe('player_1');
    expect(formatCompactHudLine(snap, false)).toContain('[魂飛魄散:');
    expect(formatDebugTelemetryLines(snap)[4]).toContain('RESPAWNING');
  });

  it('雙武器 FSM 與揮刀走取消視窗遙測：應於 HUD 與 F3 面板準確回報武器階段、九宮格數與 StepCancel 狀態', () => {
    const config = loadDefaultGameConfig();
    const katana = config.weapons.katana;
    const katanaTotal = katana.startupTicks + katana.activeTicks + katana.recoveryTicks;
    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'player_1', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', weaponId: 'katana' });

    world.step({
      player_1: { moveCommand: null, holdInDeadzone: false, facingOverride: 'N', attackCommand: true },
    });
    const startupSnap = buildDebugOverlaySnapshot({
      config,
      fighter: world.getFighter('player_1'),
      alpha: 0,
      simHz: 30,
      renderFps: 60,
      tick: world.getTick(),
      ticksExecuted: 1,
      droppedMs: 0,
      stateHash: world.getStateHash(),
      pointer: null,
      dragArmed: false,
      dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
      dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
      dragPreview: null,
    });
    expect(startupSnap.actor?.attackPhase).toBe('startup');
    expect(startupSnap.actor?.attackStepCancelOpen).toBe(false);
    expect(startupSnap.actor?.attackActiveTiles).toHaveLength(2); // (5,6) is '#' cover, (6,6) & (7,6) are open
    expect(startupSnap.actor?.attackBlockedTiles).toHaveLength(1);
    expect(formatCompactHudLine(startupSnap, false)).toContain(`[太刀:STARTUP 1/${katana.startupTicks}T]`);
    expect(formatDebugTelemetryLines(startupSnap)[5]).toContain(
      `Phase: STARTUP (1/${katana.startupTicks}T, Total 1/${katanaTotal}T)`,
    );
    expect(formatDebugTelemetryLines(startupSnap)[5]).toContain('Cells: 2/3');

    // Advance through remaining startup + active ticks to land on recovery tick 1 (StepCancel OPEN)
    const ticksToRecoveryStart = katana.startupTicks + katana.activeTicks;
    for (let i = 0; i < ticksToRecoveryStart; i += 1) {
      world.step({ player_1: { moveCommand: null, holdInDeadzone: false, facingOverride: null } });
    }
    const recoverySnap = buildDebugOverlaySnapshot({
      config,
      fighter: world.getFighter('player_1'),
      alpha: 0,
      simHz: 30,
      renderFps: 60,
      tick: world.getTick(),
      ticksExecuted: 1,
      droppedMs: 0,
      stateHash: world.getStateHash(),
      pointer: null,
      dragArmed: false,
      dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
      dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
      dragPreview: null,
    });
    expect(recoverySnap.actor?.attackPhase).toBe('recovery');
    expect(recoverySnap.actor?.attackStepCancelOpen).toBe(true);
    expect(formatCompactHudLine(recoverySnap, false)).toContain('|SC]');
    expect(formatDebugTelemetryLines(recoverySnap)[5]).toContain('StepCancel: OPEN');
  });

  it('正面攔截僵直與武器命中返還 SP 遙測：應區分攔截僵直與破氣硬直，並於 F3 武器列顯示 Refund:YES', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'player_1', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', sp: 50, weaponId: 'kunai' });
    world.spawnFighter({ id: 'dummy_blue', team: 'blue', tile: { x: 11, y: 7 }, facing: 'W', sp: 100 });

    world.step({
      player_1: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', attackCommand: true },
    });
    world.step({});
    world.step({
      dummy_blue: { moveCommand: { x: 5, y: 7 }, holdInDeadzone: false, facingOverride: 'W' },
    });

    // Attacker perspective: Refund:YES during active tick
    const redSnap = buildDebugOverlaySnapshot({
      config,
      fighter: world.getFighter('player_1'),
      otherFighters: [world.getFighter('dummy_blue')!],
      alpha: 0,
      simHz: 30,
      renderFps: 60,
      tick: world.getTick(),
      ticksExecuted: 1,
      droppedMs: 0,
      stateHash: world.getStateHash(),
      pointer: null,
      dragArmed: false,
      dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
      dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
      dragPreview: null,
    });
    expect(redSnap.actor?.attackRefunded).toBe(true);
    expect(redSnap.otherFighters[0]?.staggerReason).toBe('intercept');
    expect(redSnap.otherFighters[0]?.staggerTicks).toBe(config.balance.weaponCombat.interceptStaggerTicks);
    expect(formatDebugTelemetryLines(redSnap)[5]).toContain('Refund:YES');

    // Intercepted defender perspective: 攔截僵直(6/6T) instead of 破氣硬直
    const blueSnap = buildDebugOverlaySnapshot({
      config,
      fighter: world.getFighter('dummy_blue'),
      alpha: 0,
      simHz: 30,
      renderFps: 60,
      tick: world.getTick(),
      ticksExecuted: 1,
      droppedMs: 0,
      stateHash: world.getStateHash(),
      pointer: null,
      dragArmed: false,
      dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
      dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
      dragPreview: null,
    });
    const expectedInterceptTicks = config.balance.weaponCombat.interceptStaggerTicks;
    expect(blueSnap.actor?.staggerReason).toBe('intercept');
    expect(blueSnap.actor?.stateLabel).toContain(`攔截僵直(${expectedInterceptTicks}/${expectedInterceptTicks}T)`);
    expect(formatCompactHudLine(blueSnap, false)).toContain(`[攔截:${expectedInterceptTicks}T]`);
    expect(formatDebugTelemetryLines(blueSnap)[4]).toContain('正面攔截僵直鎖定中');
  });

  it('鋼鐵忍術施法無敵、減傷與 2T 空隙遙測：應於精簡 HUD 與 F3 [SKILL] 列準確回報 10T 變身幀與剩餘減傷', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'player_1', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', sp: 100 });

    // Start casting Steel on single slot 0 (Q)
    world.step({
      player_1: {
        moveCommand: null,
        holdInDeadzone: false,
        facingOverride: 'E',
        skillSlotCommand: 0,
      },
    });
    const castingSnap = buildDebugOverlaySnapshot({
      config,
      fighter: world.getFighter('player_1'),
      alpha: 0,
      simHz: 30,
      renderFps: 60,
      tick: world.getTick(),
      ticksExecuted: 1,
      droppedMs: 0,
      stateHash: world.getStateHash(),
      pointer: null,
      dragArmed: false,
      dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
      dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
      dragPreview: null,
    });
    expect(castingSnap.actor?.skillCastPhase).toBe('startup');
    expect(castingSnap.actor?.skillCastId).toBe('steel');
    expect(castingSnap.actor?.stateLabel).toContain('鋼鐵變身無敵(1/8T)');
    expect(formatCompactHudLine(castingSnap, false)).toContain('[鋼鐵無敵 1/8T]');
    expect(formatDebugTelemetryLines(castingSnap)[6]).toContain('STEEL STARTUP 1/8T [INVULN]');

    // Complete 8T startup -> Steel buff active (134T left after Phase C) & 2T recast gap (1T left)
    for (let i = 0; i < 8; i += 1) {
      world.step({});
    }
    const activeSnap = buildDebugOverlaySnapshot({
      config,
      fighter: world.getFighter('player_1'),
      alpha: 0,
      simHz: 30,
      renderFps: 60,
      tick: world.getTick(),
      ticksExecuted: 1,
      droppedMs: 0,
      stateHash: world.getStateHash(),
      pointer: null,
      dragArmed: false,
      dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
      dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
      dragPreview: null,
    });
    expect(activeSnap.actor?.steelBuffTicks).toBe(134);
    expect(formatCompactHudLine(activeSnap, false)).toContain('[鋼鐵:134T]');
    const skillLine = formatDebugTelemetryLines(activeSnap)[6] ?? '';
    expect(skillLine).toContain('SteelBuff: ACTIVE 134/135T (-50%)');
    expect(skillLine).toContain('Q:steel(GAP 1T)');

    // One more tick clears the 2T gap -> Q is immediately READY (0 CD)
    world.step({});
    const readySnap = buildDebugOverlaySnapshot({
      config,
      fighter: world.getFighter('player_1'),
      alpha: 0,
      simHz: 30,
      renderFps: 60,
      tick: world.getTick(),
      ticksExecuted: 1,
      droppedMs: 0,
      stateHash: world.getStateHash(),
      pointer: null,
      dragArmed: false,
      dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
      dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
      dragPreview: null,
    });
    expect(formatDebugTelemetryLines(readySnap)[6]).toContain('Q:steel(READY)');
  });

  it('忍走 5 段時間軸與遺留第二動作遙測：應於 HUD 與 F3 [STEPCANCEL] 列準確回報銜接空檔、免疫滑行、落地破綻與遺留狀態', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'player_1', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', sp: 100 });

    const makeSnap = () =>
      buildDebugOverlaySnapshot({
        config,
        fighter: world.getFighter('player_1'),
        alpha: 0,
        simHz: 30,
        renderFps: 60,
        tick: world.getTick(),
        ticksExecuted: 1,
        droppedMs: 0,
        stateHash: world.getStateHash(),
        pointer: null,
        dragArmed: false,
        dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
        dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
        dragPreview: null,
      });

    // Tick 0: Cast Steel #1, Tick 1: Queue Steel #2 (prepays 25 SP)
    world.step({
      player_1: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', skillSlotCommand: 0 },
    });
    world.step({
      player_1: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', skillSlotCommand: 0 },
    });
    const armedSnap = makeSnap();
    expect(formatCompactHudLine(armedSnap, false)).toContain('|預約]');
    expect(formatDebugTelemetryLines(armedSnap)[7]).toContain('2nd: skill:steel(S0)');

    // Advance to Stage 2 link_gap (Tick 8)
    for (let i = 0; i < 7; i += 1) {
      world.step({});
    }
    const gapSnap = makeSnap();
    expect(gapSnap.actor?.stepCancelPhase).toBe('link_gap');
    expect(formatCompactHudLine(gapSnap, false)).toContain('[銜接空檔:');
    expect(formatDebugTelemetryLines(gapSnap)[7]).toContain('Phase: LINK_GAP [VULN]');

    // Advance 1 tick (2T min gap done), then drag-release inside 8T link_gap -> Stage 3 transit (immune!)
    world.step({});
    world.step({
      player_1: { moveCommand: { x: 9, y: 7 }, holdInDeadzone: false, facingOverride: 'E' },
    });
    const transitSnap = makeSnap();
    expect(transitSnap.actor?.stepCancelPhase).toBe('transit');
    expect(formatCompactHudLine(transitSnap, false)).toContain('[忍走免疫:鋼鐵走]');
    expect(formatDebugTelemetryLines(transitSnap)[4]).toContain('STEP-CANCEL GLIDE [IMMUNE]');
    expect(formatDebugTelemetryLines(transitSnap)[7]).toContain('Phase: TRANSIT [IMMUNE]');

    // Finish transit -> Stage 4 landing_gap (vulnerable!)
    for (let i = 1; i < config.balance.stepCancel.slideDurationTicks; i += 1) {
      world.step({});
    }
    const landSnap = makeSnap();
    expect(landSnap.actor?.stepCancelPhase).toBe('landing_gap');
    expect(formatCompactHudLine(landSnap, false)).toContain('[落地破綻:');
    expect(formatDebugTelemetryLines(landSnap)[7]).toContain('Phase: LANDING_GAP [VULN]');

    // Finish landing_gap -> Stage 5 free-move Steel invuln (8T, max 2 moves)!
    world.step({});
    world.step({});
    world.step({});
    const postSnap = makeSnap();
    expect(postSnap.actor?.stepCancelPostInvulnTicks).toBe(config.skills.steel.startupTicks - 1);
    expect(formatCompactHudLine(postSnap, false)).toContain('[鋼鐵無敵衝 ');
    expect(formatDebugTelemetryLines(postSnap)[7]).toContain('PostInvuln:');
  });

  it('錢鏢拿鏢無敵、飛行中投射物與卡拍自爆遙測：應於 HUD 與 F3 [PROJ] 列準確回報投射物與防巨集狀態', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'player_1', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', coins: 60 });

    const makeSnap = () =>
      buildDebugOverlaySnapshot({
        config,
        fighter: world.getFighter('player_1'),
        projectiles: world.getProjectiles(),
        coinCostEnabled: world.isCoinCostEnabled(),
        alpha: 0,
        simHz: 30,
        renderFps: 60,
        tick: world.getTick(),
        ticksExecuted: 1,
        droppedMs: 0,
        stateHash: world.getStateHash(),
        pointer: null,
        dragArmed: false,
        dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
        dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
        dragPreview: null,
      });

    // Tick 0: Cast Coin Shuriken (slot 1) -> 5T draw-coin invuln
    world.step({
      player_1: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', skillSlotCommand: 1 },
    });
    const castSnap = makeSnap();
    expect(formatCompactHudLine(castSnap, false)).toContain('[拿鏢無敵 1/5T]');
    expect(formatDebugTelemetryLines(castSnap)[6]).toContain('COINSHURIKEN STARTUP 1/5T [INVULN]');

    // Tick 5: Startup completes -> enters vulnerable unlimited 'holding' state!
    for (let i = 0; i < 5; i += 1) {
      world.step({});
    }
    const holdSnap = makeSnap();
    expect(formatCompactHudLine(holdSnap, false)).toContain('[持鏢待發 1T]');
    expect(formatDebugTelemetryLines(holdSnap)[6]).toContain('COINSHURIKEN HOLDING 1/INF [VULN]');

    // Tick 6: Throw East -> projectile spawns & enters 3T recovery gap (2 remaining after Phase C)
    world.step({
      player_1: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', shurikenThrowDir: 'E' },
    });
    const thrownSnap = makeSnap();
    expect(thrownSnap.projectiles).toHaveLength(1);
    expect(formatDebugTelemetryLines(thrownSnap)[6]).toContain('W:coinShuriken(GAP 2T)');
    expect(formatDebugTelemetryLines(thrownSnap)[8]).toContain('[PROJ] Active: 1');
    expect(formatDebugTelemetryLines(thrownSnap)[8]).toContain('Coins: 50 (Cost:ON)');

    // Start another draw after 3T gap and mash W 3 times during startup -> jam #1, jam #2, misfire stagger!
    world.step({});
    world.step({});
    world.step({
      player_1: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', skillSlotCommand: 1 },
    });
    world.step({
      player_1: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', skillSlotCommand: 1 },
    });
    expect(formatDebugTelemetryLines(makeSnap())[8]).toContain('ShurikenJam: 1');
    world.step({
      player_1: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', skillSlotCommand: 1 },
    });
    world.step({
      player_1: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', skillSlotCommand: 1 },
    });
    const misfireSnap = makeSnap();
    expect(misfireSnap.actor?.staggerReason).toBe('misfire');
    expect(formatCompactHudLine(misfireSnap, false)).toContain('[自爆:');
    expect(formatDebugTelemetryLines(misfireSnap)[4]).toContain('錢鏢失手自爆硬直鎖定中');
  });

  it('武器彈反投射物（DEF×1）與雙動作錢鏢忍走（ReturnOrigin）遙測：應於 HUD 與 F3 [STEPCANCEL]/[PROJ] 列準確回報', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'player_1', team: 'red', tile: { x: 4, y: 7 }, facing: 'E', weaponId: 'kunai', coins: 60 });
    world.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 10, y: 7 }, facing: 'W', weaponId: 'kunai', coins: 60 });

    const makeSnap = () =>
      buildDebugOverlaySnapshot({
        config,
        fighter: world.getFighter('player_1'),
        otherFighters: [world.getFighter('blue')!],
        projectiles: world.getProjectiles(),
        coinCostEnabled: world.isCoinCostEnabled(),
        alpha: 0,
        simHz: 30,
        renderFps: 60,
        tick: world.getTick(),
        ticksExecuted: 1,
        droppedMs: 0,
        stateHash: world.getStateHash(),
        pointer: null,
        dragArmed: false,
        dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
        dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
        dragPreview: null,
      });

    // Launch 鋼鐵+錢鏢+走 North from (4, 7) -> (4, 5) and inspect F3 [STEPCANCEL] ReturnOrigin telemetry
    world.step({
      player_1: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', skillSlotCommand: 0 },
    });
    world.step({
      player_1: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', skillSlotCommand: 1 },
    });
    for (let i = 0; i < config.skills.steel.startupTicks; i += 1) {
      world.step({});
    }
    world.step({
      player_1: { moveCommand: { x: 4, y: 5 }, holdInDeadzone: false, facingOverride: 'N' },
    });
    const scSnap = makeSnap();
    expect(scSnap.actor?.stepCancelKind).toBe('skill_skill');
    expect(scSnap.actor?.stepCancelReturnToOrigin).toBe(true);
    expect(scSnap.actor?.stepCancelOriginTile).toEqual({ x: 4, y: 7 });
    expect(formatCompactHudLine(scSnap, false)).toContain('[忍走免疫:鋼鐵錢鏢走]');
    expect(formatDebugTelemetryLines(scSnap)[7]).toContain('Kind: skill_skill');
    expect(formatDebugTelemetryLines(scSnap)[7]).toContain('ReturnOrigin: (4,7)');

    // Deflect a Blue Coin Shuriken with Kunai and verify [PROJ] reports DEF×1
    const worldDef = new SimulationWorld(config);
    worldDef.spawnFighter({ id: 'player_1', team: 'red', tile: { x: 2, y: 1 }, facing: 'E', weaponId: 'kunai' });
    worldDef.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 10, y: 1 }, facing: 'W', coins: 60 });
    worldDef.step({
      blue: { moveCommand: null, holdInDeadzone: false, facingOverride: 'W', skillSlotCommand: 1 },
    });
    for (let i = 0; i < config.skills.coinShuriken.startupTicks - 1; i += 1) {
      worldDef.step({});
    }
    worldDef.step({
      blue: { moveCommand: null, holdInDeadzone: false, facingOverride: 'W', shurikenThrowDir: 'W' },
    });
    let deflectedSnap = null;
    for (let i = 0; i < 10; i += 1) {
      const p = worldDef.getProjectiles()[0];
      const swing = p !== undefined && p.team === 'blue' && p.x <= 7.5 && worldDef.getFighter('player_1')!.attackPhase === 'none';
      const s = worldDef.step({
        player_1: swing
          ? { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', attackCommand: true }
          : { moveCommand: null, holdInDeadzone: false, facingOverride: 'E' },
      });
      if (s.events.some((e) => e.type === 'projectile_deflect')) {
        deflectedSnap = buildDebugOverlaySnapshot({
          config,
          fighter: worldDef.getFighter('player_1'),
          otherFighters: [worldDef.getFighter('blue')!],
          projectiles: worldDef.getProjectiles(),
          coinCostEnabled: worldDef.isCoinCostEnabled(),
          alpha: 0,
          simHz: 30,
          renderFps: 60,
          tick: worldDef.getTick(),
          ticksExecuted: 1,
          droppedMs: 0,
          stateHash: worldDef.getStateHash(),
          pointer: null,
          dragArmed: false,
          dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
          dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
          dragPreview: null,
        });
        break;
      }
    }
    expect(deflectedSnap).not.toBeNull();
    expect(deflectedSnap!.projectiles[0]?.deflectedCount).toBe(1);
    expect(formatDebugTelemetryLines(deflectedSnap!)[8]).toContain('DEF×1');
  });

  it('地圖金幣刷新、冷卻倒數與擊殺掉幣 [ECONOMY] 遙測：應於 F3 面板準確回報場上金幣袋、刷新冷卻與掉幣袋狀態', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'player_1', team: 'red', tile: { x: 9, y: 7 }, facing: 'E', coins: 60 });
    world.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 14, y: 7 }, facing: 'W', hp: 15, coins: 60 });

    const makeSnap = () =>
      buildDebugOverlaySnapshot({
        config,
        fighter: world.getFighter('player_1'),
        otherFighters: [world.getFighter('blue')!],
        projectiles: world.getProjectiles(),
        coinPickups: world.getCoinPickups(),
        coinCostEnabled: world.isCoinCostEnabled(),
        alpha: 0,
        simHz: 30,
        renderFps: 60,
        tick: world.getTick(),
        ticksExecuted: 1,
        droppedMs: 0,
        stateHash: world.getStateHash(),
        pointer: null,
        dragArmed: false,
        dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
        dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
        dragPreview: null,
      });

    // Initial state: 3/3 map bags active, 0 kill drops
    const initLines = formatDebugTelemetryLines(makeSnap());
    expect(initLines[9]).toContain('[ECONOMY] Cost: ON | Coins: 60 | MapBags: 3/3');
    expect(initLines[9]).toContain('center_main:+30');
    expect(initLines[9]).toContain('Drops: 0');

    // Dash East onto center_main (10, 7) to grab +30, and kill Blue to spawn +40 drop bag
    world.step({
      player_1: { moveCommand: { x: 10, y: 7 }, holdInDeadzone: false, facingOverride: 'E' },
    });
    world.applyHit({ targetId: 'blue', sourceId: 'player_1', damage: 20 });
    world.setCoinCostEnabled(false);

    const afterLines = formatDebugTelemetryLines(makeSnap());
    expect(afterLines[9]).toContain('[ECONOMY] Cost: FREE | Coins: 90 | MapBags: 2/3');
    expect(afterLines[9]).toContain(`center_main:CD ${config.balance.economy.centerPickupRespawnTicks}T`);
    expect(afterLines[9]).toContain(`Drops: 1 (drop_1:+${config.balance.economy.killDropCoins}[R]`);
  });

  it('經典道具（丸子／飯糰／神水）與 Stage 5 道具無敵折角衝撞 [ITEM] 遙測：應於 HUD 與 F3 面板準確回報庫存、共用冷卻與剩餘折角次數', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'player_1', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', hp: 50, sp: 100 });

    const makeSnap = () =>
      buildDebugOverlaySnapshot({
        config,
        fighter: world.getFighter('player_1'),
        otherFighters: [],
        projectiles: [],
        coinPickups: world.getCoinPickups(),
        coinCostEnabled: world.isCoinCostEnabled(),
        teamKills: world.getTeamKills(),
        alpha: 0,
        simHz: 30,
        renderFps: 60,
        tick: world.getTick(),
        ticksExecuted: 1,
        droppedMs: 0,
        stateHash: world.getStateHash(),
        pointer: null,
        dragArmed: false,
        dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
        dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
        dragPreview: null,
      });

    // Initial bag: 12 items (dango 5, onigiri 4, sacredWater 3)
    const initLines = formatDebugTelemetryLines(makeSnap());
    expect(initLines[10]).toContain('[ITEM] Cast: IDLE | Shared: READY | Bag: 12');
    expect(initLines[10]).toContain('[1]dango:5/5');
    expect(initLines[10]).toContain('[2]onigiri:4/4');
    expect(initLines[10]).toContain('[3]sacredWater:3/3');

    // Use slot 0 (dango) and queue slot 2 (sacredWater) for dual-item step-cancel
    world.step({ player_1: { moveCommand: null, holdInDeadzone: false, facingOverride: null, itemSlotCommand: 0 } });
    const castSnap = makeSnap();
    expect(formatCompactHudLine(castSnap, false)).toContain('[道具無敵 1/6T]');
    expect(formatDebugTelemetryLines(castSnap)[10]).toContain('Cast: DANGO 1/6T [INVULN]');

    world.step({ player_1: { moveCommand: null, holdInDeadzone: false, facingOverride: null, itemSlotCommand: 2 } });
    const queuedLines = formatDebugTelemetryLines(makeSnap());
    expect(queuedLines[7]).toContain('2nd: item:sacredWater(I2)');
    expect(queuedLines[10]).toContain('Bag: 10');

    // Finish dango startup (ticks 2..6) -> link_gap -> slide -> landing_gap -> Stage 5 sacredWater L-dash
    for (let i = 0; i < 6; i += 1) {
      world.step({});
    }
    world.step({ player_1: { moveCommand: { x: 9, y: 7 }, holdInDeadzone: false, facingOverride: 'E' } });
    for (let i = 0; i < 8; i += 1) {
      world.step({});
    }
    const stage5Snap = makeSnap();
    expect(stage5Snap.actor?.stepCancelPostActionKind).toBe('item');
    expect(stage5Snap.actor?.stepCancelPostItemId).toBe('sacredWater');
    expect(stage5Snap.actor?.stepCancelPostMovesLeft).toBe(2);
    expect(formatCompactHudLine(stage5Snap, false)).toContain('[道具無敵衝');
    expect(formatCompactHudLine(stage5Snap, false)).toContain('餘2折]');
    expect(formatDebugTelemetryLines(stage5Snap)[7]).toContain('PostInvuln: ITEM(sacredWater)');
    expect(formatDebugTelemetryLines(stage5Snap)[10]).toContain('SacredWater:');
  });

  it('效用狀態機 Bot AI [AI] 遙測：未啟用時應顯示待命提示，啟用後應準確回報難度、狀態、目標、尋路步數、前 3 效用與標準輸入摘要', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config, { rngSeed: 0x10203040 });
    world.spawnFighter({ id: 'player_1', team: 'red', tile: { x: 2, y: 7 }, facing: 'E' });
    world.spawnFighter({ id: 'dummy_blue', team: 'blue', tile: { x: 18, y: 7 }, facing: 'W', coins: 0 });

    const inactiveSnap = buildDebugOverlaySnapshot({
      config,
      fighter: world.getFighter('player_1'),
      otherFighters: [world.getFighter('dummy_blue')!],
      bots: [],
      alpha: 0,
      simHz: 30,
      renderFps: 60,
      tick: world.getTick(),
      ticksExecuted: 1,
      droppedMs: 0,
      stateHash: world.getStateHash(),
      pointer: null,
      dragArmed: false,
      dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
      dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
      dragPreview: null,
    });
    expect(formatDebugTelemetryLines(inactiveSnap)[11]).toContain('[AI] Inactive');

    const bots = new BotManager(config, 0x10203040);
    bots.registerBot('dummy_blue', 'hard');
    const obs = {
      tick: world.getTick(),
      coinCostEnabled: world.isCoinCostEnabled(),
      fighters: world.getFighters(),
      projectiles: world.getProjectiles(),
      coinPickups: world.getCoinPickups(),
    };
    const botInputs = bots.decideAll(obs);
    world.step(botInputs);

    const activeSnap = buildDebugOverlaySnapshot({
      config,
      fighter: world.getFighter('player_1'),
      otherFighters: [world.getFighter('dummy_blue')!],
      bots: bots.getAllTelemetry(),
      alpha: 0,
      simHz: 30,
      renderFps: 60,
      tick: world.getTick(),
      ticksExecuted: 1,
      droppedMs: 0,
      stateHash: world.getStateHash(),
      pointer: null,
      dragArmed: false,
      dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
      dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
      dragPreview: null,
    });
    expect(activeSnap.bots).toHaveLength(1);
    const aiLine = formatDebugTelemetryLines(activeSnap)[11] ?? '';
    expect(aiLine).toContain('[AI] dummy_blue[HARD]');
    expect(aiLine).toContain('Plan:');
    expect(aiLine).toContain('Path:');
    expect(aiLine).toContain('Top:');
    expect(aiLine).toContain('In:');
  });

  it('本機 3v3 團隊死鬥 [MATCH] 遙測：應準確回報 TDM_3V3 模式、6 人／5 Bot 編制、比分與驟死延長賽倒數', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config, {
      rngSeed: 0x33339999,
      matchMode: 'tdm_3v3',
      matchRulesOverride: { targetKills: 15, timeLimitSeconds: 1, overtimeLimitSeconds: 60 },
    });
    const redSpawns = config.map.spawns.red;
    const blueSpawns = config.map.spawns.blue;
    world.spawnFighter({ id: 'red_1', team: 'red', tile: redSpawns[1]!, facing: 'E' });
    world.spawnFighter({ id: 'red_2', team: 'red', tile: redSpawns[0]!, facing: 'E' });
    world.spawnFighter({ id: 'red_3', team: 'red', tile: redSpawns[2]!, facing: 'E' });
    world.spawnFighter({ id: 'blue_1', team: 'blue', tile: blueSpawns[1]!, facing: 'W' });
    world.spawnFighter({ id: 'blue_2', team: 'blue', tile: blueSpawns[0]!, facing: 'W' });
    world.spawnFighter({ id: 'blue_3', team: 'blue', tile: blueSpawns[2]!, facing: 'W' });

    const bots = new BotManager(config, 0x33339999);
    for (const botId of ['red_2', 'red_3', 'blue_1', 'blue_2', 'blue_3']) {
      bots.registerBot(botId, 'normal');
    }

    const playingSnap = buildDebugOverlaySnapshot({
      config,
      fighter: world.getFighter('red_1'),
      otherFighters: world.getFighters().filter((f) => f.id !== 'red_1'),
      bots: bots.getAllTelemetry(),
      teamKills: world.getTeamKills(),
      match: world.getMatchState(),
      alpha: 0,
      simHz: 30,
      renderFps: 60,
      tick: world.getTick(),
      ticksExecuted: 1,
      droppedMs: 0,
      stateHash: world.getStateHash(),
      pointer: null,
      dragArmed: false,
      dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
      dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
      dragPreview: null,
    });
    const playingLines = formatDebugTelemetryLines(playingSnap);
    const playingMatchLine = playingLines[playingLines.length - 1] ?? '';
    expect(playingMatchLine).toContain('[MATCH] Mode: TDM_3V3 | Phase: PLAYING');
    expect(playingMatchLine).toContain('Target:15');
    expect(playingMatchLine).toContain('Fighters: 6 (Bots:5)');

    // Advance 30 ticks with tied 0-0 score -> enters 60s sudden-death overtime
    for (let t = 0; t < 30; t += 1) {
      world.step();
    }
    const otSnap = buildDebugOverlaySnapshot({
      config,
      fighter: world.getFighter('red_1'),
      otherFighters: world.getFighters().filter((f) => f.id !== 'red_1'),
      bots: bots.getAllTelemetry(),
      teamKills: world.getTeamKills(),
      match: world.getMatchState(),
      alpha: 0,
      simHz: 30,
      renderFps: 60,
      tick: world.getTick(),
      ticksExecuted: 1,
      droppedMs: 0,
      stateHash: world.getStateHash(),
      pointer: null,
      dragArmed: false,
      dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
      dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
      dragPreview: null,
    });
    const otLines = formatDebugTelemetryLines(otSnap);
    const otMatchLine = otLines[otLines.length - 1] ?? '';
    expect(otMatchLine).toContain('Phase: OVERTIME');
    expect(otMatchLine).toContain('Clock: OT 01:00');
  });

  it('[S1.6-U1] F3 [MATCH] 種子遙測：應於 [MATCH] 列以 0xXXXXXXXX 格式顯示每局隨機 32-bit rngSeed', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config, {
      rngSeed: 0x0a1b2c3d,
      matchMode: 'tdm_3v3',
    });
    world.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 2, y: 7 }, facing: 'E' });

    const snap = buildDebugOverlaySnapshot({
      config,
      fighter: world.getFighter('red_1'),
      teamKills: world.getTeamKills(),
      match: world.getMatchState(),
      rngSeed: world.getInitialRngSeed(),
      alpha: 0,
      simHz: 30,
      renderFps: 60,
      tick: world.getTick(),
      ticksExecuted: 1,
      droppedMs: 0,
      stateHash: world.getStateHash(),
      pointer: null,
      dragArmed: false,
      dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
      dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
      dragPreview: null,
    });

    const lines = formatDebugTelemetryLines(snap);
    const matchLine = lines[lines.length - 1] ?? '';
    expect(matchLine).toContain('Seed: 0x0A1B2C3D');
  });
});
