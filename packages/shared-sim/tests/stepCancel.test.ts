import { describe, expect, it } from 'vitest';
import {
  IDLE_FIGHTER_INPUT,
  InputMapper,
  MOUSE_BUTTON_LEFT,
  SimulationWorld,
  getWeaponTotalTicks,
  isFighterInvulnerable,
  loadDefaultGameConfig,
  type FighterInput,
} from '../src/index.js';

describe('[S1.3-U2] shared-sim — 經典「忍走（Step-Cancel）」5 段時間軸、L 型無敵折角衝撞、神水移動免費與彈回原點', () => {
  it('單槽鋼鐵走（Q+Q+走）先扣兩次技再拉範圍＋5 段時間軸：應預扣第 2 次 25 SP、8T 空檔依剩餘 SP 截斷距離、落地進入 8T 自由無敵鋼鐵且嚴格於 8T 後結束無敵', () => {
    const config = loadDefaultGameConfig();
    const sc = config.balance.stepCancel;
    const steel = config.skills.steel;
    expect(steel.startupTicks).toBe(8);
    expect(sc.windowTicks).toBe(8);
    expect(sc.linkGapTicks).toBe(2);
    expect(sc.slideDurationTicks).toBe(6);
    expect(sc.landingVulnerableTicks).toBe(2);

    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'red', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', sp: 100 });

    // Tick 0: Stage 1 starts (Steel #1, 8T invulnerable, 100 -> 75 SP)
    world.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    expect(world.getFighter('red')!.skillCastPhase).toBe('startup');
    expect(isFighterInvulnerable(world.getFighter('red')!)).toBe(true);
    expect(world.getFighter('red')!.sp).toBe(75);

    // Tick 3: Queue Steel #2 during Steel #1 animation -> IMMEDIATELY prepays 25 SP (75 -> 50 SP)!
    world.step({});
    world.step({});
    const queueSnap = world.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    expect(
      queueSnap.events.some(
        (e) =>
          e.type === 'step_cancel_queued' &&
          e.fighterId === 'red' &&
          e.comboKind === 'skill_skill' &&
          e.action.kind === 'skill' &&
          e.action.skillId === 'steel' &&
          e.action.spPaid === 25,
      ),
    ).toBe(true);
    expect(world.getFighter('red')!.sp).toBe(50);

    // Tick 4: Sending moveCommand DURING Steel #1 animation is strictly IGNORED (cannot drag mid-animation!)
    world.step({ red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 10, y: 7 } } });
    expect(world.getFighter('red')!.stepCancelTarget).toBeNull();

    // Ticks 5..7: Remaining invulnerable startup ticks of Steel #1 (8T total: ticks 0..7)
    for (let t = 5; t <= 7; t += 1) {
      world.step({});
      const f = world.getFighter('red')!;
      expect(f.skillCastPhase).toBe('startup');
      expect(f.skillCastTick).toBe(t + 1);
      expect(isFighterInvulnerable(f)).toBe(true);
    }

    // Ticks 8..9: Stage 2 link_gap opens (min 2T vulnerable out of 8T drag window)
    world.step({});
    expect(world.getFighter('red')!.stepCancelPhase).toBe('link_gap');
    expect(isFighterInvulnerable(world.getFighter('red')!)).toBe(false);
    world.step({});
    expect(world.getFighter('red')!.stepCancelPhase).toBe('link_gap');
    expect(isFighterInvulnerable(world.getFighter('red')!)).toBe(false);

    // Tick 10 (3rd tick of 8T link_gap): Player drags 9 tiles East toward (15, 7)
    // Remaining 50 SP caps drag at floor(50 / moveSpCostPerTile) tiles!
    const spCostPerTile = config.balance.fighter.moveSpCostPerTile;
    const expectedSteps = Math.floor(50 / spCostPerTile);
    const expectedTargetX = 6 + expectedSteps;
    const expectedRemainderSp = 50 - expectedSteps * spCostPerTile;
    const launchSnap = world.step({ red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 15, y: 7 } } });
    expect(
      launchSnap.events.some(
        (e) =>
          e.type === 'step_cancel_start' &&
          e.comboKind === 'skill_skill' &&
          e.targetTile.x === expectedTargetX &&
          e.targetTile.y === 7,
      ),
    ).toBe(true);
    expect(world.getFighter('red')!.stepCancelPhase).toBe('transit');
    expect(isFighterInvulnerable(world.getFighter('red')!)).toBe(true);

    // Finish remaining 5 transit ticks (Ticks 11..15) -> snaps to target tile, enters Stage 4 landing_gap
    for (let s = 1; s < sc.slideDurationTicks; s += 1) {
      world.step({});
    }
    const landed = world.getFighter('red')!;
    expect(landed.x).toBe(expectedTargetX + 0.5);
    expect(landed.sp).toBeCloseTo(expectedRemainderSp, 6);
    expect(landed.stepCancelPhase).toBe('landing_gap');
    expect(isFighterInvulnerable(landed)).toBe(false);

    // Ticks 16..17: Stage 4 landing_gap (2T strictly vulnerable)
    for (let l = 0; l < sc.landingVulnerableTicks; l += 1) {
      world.step({});
      expect(world.getFighter('red')!.stepCancelPhase).toBe('landing_gap');
      expect(isFighterInvulnerable(world.getFighter('red')!)).toBe(false);
    }

    // Tick 18: Stage 5 auto-triggers Stage 5 free-move Steel #2 (8T invuln: ticks 18..25, 0 extra SP deducted!)
    const stage5Snap = world.step({});
    expect(
      stage5Snap.events.some(
        (e) => e.type === 'step_cancel_second_action' && e.fromRespawn === false && e.executed === true,
      ),
    ).toBe(true);
    const stage5 = world.getFighter('red')!;
    expect(stage5.stepCancelPhase).toBe('none');
    expect(stage5.stepCancelPostInvulnTicks).toBe(steel.startupTicks - 1); // 8 -> 7 after Tick 18 Phase C
    expect(stage5.stepCancelPostMovesLeft).toBe(2);
    expect(isFighterInvulnerable(stage5)).toBe(true);
    expect(stage5.steelBuffTicks).toBe(steel.durationTicks - 1);
    expect(stage5.sp).toBeCloseTo(expectedRemainderSp, 6);

    // Advance remaining 7 ticks (Ticks 19..25): invulnerable through Tick 25, then ends cleanly with 2T recast gap!
    for (let k = 0; k < steel.startupTicks - 2; k += 1) {
      world.step({});
      expect(isFighterInvulnerable(world.getFighter('red')!)).toBe(true);
    }
    const endSnap = world.step({});
    expect(endSnap.events.some((e) => e.type === 'skill_cast_complete' && e.slotIndex === 0)).toBe(true);
    const postStage5 = world.getFighter('red')!;
    expect(postStage5.stepCancelPostInvulnTicks).toBe(0);
    expect(isFighterInvulnerable(postStage5)).toBe(false);
    expect(postStage5.skillSlots[0]!.cooldownTicks).toBe(steel.recoveryGapTicks);
  });

  it('經典 L 型／Z 型忍走無敵折角衝撞（→ 忍走轉角 ↓ 無敵撞人，最多 2 次移動）與神水（移動免費、開技照扣 SP）：應穿過敵方太刀撞飛藍忍，且神水下 50 SP 鋼鐵走後 SP 歸 0 不可再開鋼鐵但仍可免費衝刺', () => {
    const config = loadDefaultGameConfig();

    // 1. Iconic L-shaped invincible step-cancel dash: Red at (6, 6) -> East (9, 6) via 忍走 -> South (9, 9) invincible L-dash through Blue at (9, 8) swinging Katana!
    const worldL = new SimulationWorld(config);
    worldL.spawnFighter({ id: 'red', team: 'red', tile: { x: 6, y: 6 }, facing: 'E', sp: 100 });
    worldL.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 9, y: 8 }, facing: 'N', weaponId: 'katana', sp: 100 });

    worldL.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } }); // Tick 0: 75 SP
    worldL.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } }); // Tick 1: 50 SP
    for (let i = 0; i < 8; i += 1) {
      worldL.step({});
    }
    // Tick 10: Red launches East 忍走 (6,6 -> 9,6, -24 SP -> 26 SP left!)
    worldL.step({ red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 9, y: 6 } } });
    // Advance remaining 5 transit ticks + 2 landing_gap ticks = 7 ticks; Blue starts Katana facing N on Tick 15 so active hits Tick 18!
    for (let i = 0; i < 4; i += 1) {
      worldL.step({});
    }
    worldL.step({ blue: { ...IDLE_FIGHTER_INPUT, attackCommand: true, facingOverride: 'N' } }); // Tick 15
    worldL.step({}); // Tick 16 (landing_gap 1/2)
    worldL.step({}); // Tick 17 (landing_gap 2/2)

    // Tick 18: Stage 5 Steel #2 begins (8T free-move invuln!) -> Red IMMEDIATELY drags South (9, 9) for L-shaped invincible dash!
    // Blue's Katana is ACTIVE facing North on (9, 7), yet Red's invincible L-dash passes right through the blade and scatters Blue!
    let lDashHitBlue = false;
    let redHurt = false;
    const sFirst = worldL.step({
      red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 9, y: 9 } },
    });
    if (sFirst.events.some((e) => e.type === 'dash_hit' && e.attackerId === 'red' && e.targetId === 'blue')) {
      lDashHitBlue = true;
    }
    if (sFirst.events.some((e) => e.type === 'weapon_hit' && e.targetId === 'red')) {
      redHurt = true;
    }
    expect(worldL.getFighter('red')!.stepCancelPostMovesLeft).toBe(1); // Used 1 of max 2 invincible moves

    for (let i = 0; i < config.balance.fighter.dashDurationTicks - 1; i += 1) {
      const s = worldL.step({});
      if (s.events.some((e) => e.type === 'dash_hit' && e.attackerId === 'red' && e.targetId === 'blue')) {
        lDashHitBlue = true;
      }
      if (s.events.some((e) => e.type === 'weapon_hit' && e.targetId === 'red')) {
        redHurt = true;
      }
    }

    expect(lDashHitBlue).toBe(true);
    expect(redHurt).toBe(false);
    expect(worldL.getFighter('red')!.hp).toBe(100);
    expect(worldL.getFighter('red')!.y).toBe(9.5);
    expect(worldL.getFighter('blue')!.respawnReason).toBe('scatter');
    expect(worldL.getFighter('blue')!.hp).toBe(100 - config.balance.dashCollision.damage);

    // 2. 神水 (infiniteSpTicks): Movement is FREE, Skills STILL cost 25 SP!
    // Example 1: 100 SP + 神水 -> Q+Q+走 -> SP drops to 50, transit & L-dash cost 0 SP!
    const worldWater1 = new SimulationWorld(config);
    worldWater1.spawnFighter({ id: 'p1', team: 'red', tile: { x: 6, y: 6 }, facing: 'E', sp: 100, infiniteSpTicks: 150 });
    worldWater1.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    worldWater1.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    expect(worldWater1.getFighter('p1')!.sp).toBe(50);
    for (let i = 0; i < 8; i += 1) {
      worldWater1.step({});
    }
    worldWater1.step({ p1: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 11, y: 6 } } }); // 5-tile 忍走: 0 SP!
    for (let i = 0; i < 7; i += 1) {
      worldWater1.step({});
    }
    worldWater1.step({ p1: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 11, y: 10 } } }); // 4-tile L-dash: 0 SP!
    for (let i = 0; i < 4; i += 1) {
      worldWater1.step({});
    }
    expect(worldWater1.getFighter('p1')!.sp).toBe(50);
    expect(worldWater1.getFighter('p1')!.x).toBe(11.5);
    expect(worldWater1.getFighter('p1')!.y).toBe(10.5);

    // Example 2: 50 SP + 神水 -> Q+Q+走 -> SP drops to 0; cannot cast Steel again, STILL CAN dash freely!
    const worldWater2 = new SimulationWorld(config);
    worldWater2.spawnFighter({ id: 'p1', team: 'red', tile: { x: 6, y: 6 }, facing: 'E', sp: 50, infiniteSpTicks: 150 });
    worldWater2.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } }); // 25 SP
    worldWater2.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } }); // 0 SP
    expect(worldWater2.getFighter('p1')!.sp).toBe(0);
    for (let i = 0; i < 8; i += 1) {
      worldWater2.step({});
    }
    worldWater2.step({ p1: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 11, y: 6 } } }); // Free 忍走 even at 0 SP!
    for (let i = 0; i < 17; i += 1) {
      worldWater2.step({});
    }
    // After Stage 5 (8T) + 2T recast_gap: trying to cast Steel at 0 SP under 神水 is DENIED with insufficient_sp, while dashing still succeeds!
    const deniedSnap = worldWater2.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    expect(deniedSnap.events.some((e) => e.type === 'skill_cast_denied' && e.reason === 'insufficient_sp')).toBe(true);
    worldWater2.step({ p1: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 11, y: 10 } } });
    expect(worldWater2.getFighter('p1')!.isMoving).toBe(true);
  });

  it('忍走移動途中（Stage 3）遭敵方衝撞應彈回對手至起衝原點（不穿過、雙方無傷），並免疫武器揮砍', () => {
    const config = loadDefaultGameConfig();

    const worldDash = new SimulationWorld(config);
    worldDash.spawnFighter({ id: 'red', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', sp: 100 });
    worldDash.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 10, y: 7 }, facing: 'W', sp: 100 });

    worldDash.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    worldDash.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    for (let i = 0; i < 8; i += 1) {
      worldDash.step({});
    }
    expect(worldDash.getFighter('red')!.stepCancelPhase).toBe('link_gap');
    expect(worldDash.getFighter('red')!.stepCancelTimerTicks).toBe(0);

    // Tick 10: Red launches 6T immune transit East (6->12) while Blue dashes West from origin (10,7) toward (6,7)
    const eventsAcrossTransit: string[] = [];
    let repelEvent = null as ReturnType<typeof worldDash.getLastEvents>[number] | null;
    const s0 = worldDash.step({
      red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 12, y: 7 } },
      blue: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 6, y: 7 } },
    });
    eventsAcrossTransit.push(...s0.events.map((e) => e.type));
    repelEvent = s0.events.find((e) => e.type === 'step_cancel_repel') ?? repelEvent;

    for (let i = 1; i < config.balance.stepCancel.slideDurationTicks; i += 1) {
      const s = worldDash.step({});
      eventsAcrossTransit.push(...s.events.map((e) => e.type));
      repelEvent = s.events.find((e) => e.type === 'step_cancel_repel') ?? repelEvent;
    }

    expect(eventsAcrossTransit).not.toContain('dash_hit');
    expect(eventsAcrossTransit).not.toContain('dash_clash');
    expect(repelEvent).not.toBeNull();
    if (repelEvent && repelEvent.type === 'step_cancel_repel') {
      expect(repelEvent.stepCancellerId).toBe('red');
      expect(repelEvent.repelledId).toBe('blue');
      expect(repelEvent.returnTile).toEqual({ x: 10, y: 7 });
    }
    expect(worldDash.getFighter('red')!.hp).toBe(100);
    expect(worldDash.getFighter('red')!.x).toBe(12.5);
    expect(worldDash.getFighter('blue')!.hp).toBe(100);
    expect(worldDash.getFighter('blue')!.x).toBe(10.5);

    // Blue's active Katana cleave against Red in Stage 3 transit -> 0 dmg, 0 stagger, 0 SP refund
    const worldBlade = new SimulationWorld(config);
    worldBlade.spawnFighter({ id: 'red', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', sp: 100 });
    worldBlade.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 9, y: 7 }, facing: 'W', weaponId: 'katana', sp: 100 });

    worldBlade.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    worldBlade.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    for (let i = 0; i < 6; i += 1) {
      worldBlade.step({});
    }
    worldBlade.step({ blue: { ...IDLE_FIGHTER_INPUT, attackCommand: true } }); // Tick 8
    worldBlade.step({}); // Tick 9 (link_gap 2/8)
    const bladeEvents: string[] = [];
    const launchBlade = worldBlade.step({ red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 11, y: 7 } } });
    bladeEvents.push(...launchBlade.events.map((e) => e.type));
    for (let i = 1; i < config.balance.stepCancel.slideDurationTicks; i += 1) {
      const s = worldBlade.step({});
      bladeEvents.push(...s.events.map((e) => e.type));
    }
    expect(bladeEvents).not.toContain('weapon_hit');
    expect(worldBlade.getFighter('red')!.hp).toBe(100);
    expect(worldBlade.getFighter('red')!.x).toBe(11.5);
    expect(worldBlade.getFighter('blue')!.attackRefunded).toBe(false);
  });

  it('單純揮刀+走（普通衝刺無免疫）vs 雙動作忍走（揮刀+鋼鐵+走、鋼鐵+揮刀+走）與第 2 段鋼鐵接力第 3 招連走：應完整打通三連走與返技', () => {
    const config = loadDefaultGameConfig();

    // A. Standalone 揮刀+走: normal dash (no step_cancel immunity)
    const w1 = new SimulationWorld(config);
    w1.spawnFighter({ id: 'red', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', weaponId: 'kunai', sp: 100 });
    w1.step({ red: { ...IDLE_FIGHTER_INPUT, attackCommand: true } });
    for (let i = 1; i < getWeaponTotalTicks(config.weapons.kunai); i += 1) {
      w1.step({});
    }
    const normalLaunch = w1.step({ red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 9, y: 7 } } });
    expect(normalLaunch.events.some((e) => e.type === 'step_cancel_start')).toBe(false);
    expect(w1.getFighter('red')!.moveKind).toBe('dash');
    expect(isFighterInvulnerable(w1.getFighter('red')!)).toBe(false);

    // B. 揮刀 + 鋼鐵 + 走 -> Stage 5 free-move Steel -> press Q (Action 3!) -> Wave-2 relay link_gap!
    const w2 = new SimulationWorld(config);
    w2.spawnFighter({ id: 'red', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', weaponId: 'katana', sp: 100 });
    w2.step({ red: { ...IDLE_FIGHTER_INPUT, attackCommand: true } }); // Tick 0: 95 SP
    w2.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } }); // Tick 1: prepay Steel -> 70 SP
    for (let i = 0; i < 6; i += 1) {
      w2.step({});
    }
    w2.step({ red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 9, y: 7 } } }); // Tick 8: 3 tiles (-24 -> 46 SP)
    for (let i = 0; i < 7; i += 1) {
      w2.step({});
    }
    w2.step({}); // Tick 16: Stage 5 Steel #2 begins (stepCancelPostInvulnTicks = 7)
    expect(w2.getFighter('red')!.stepCancelPostInvulnTicks).toBe(config.skills.steel.startupTicks - 1);

    // Tick 17: Press Q during Stage 5 (Wave-2 Action 3!) -> prepays 25 SP, locks into stationary startup!
    w2.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    const expectedSpAfterRelay =
      100 -
      config.weapons.katana.spCost -
      2 * config.skills.steel.spCost -
      3 * config.balance.fighter.moveSpCostPerTile;
    expect(w2.getFighter('red')!.sp).toBeCloseTo(expectedSpAfterRelay, 6);
    expect(w2.getFighter('red')!.queuedSecondAction?.kind).toBe('skill');
    expect(w2.getFighter('red')!.skillCastPhase).toBe('startup');
    expect(w2.getFighter('red')!.stepCancelPostInvulnTicks).toBe(0);

    // Finish remaining Steel #2 ticks -> automatically enters Wave-2 Stage 2 link_gap!
    for (let i = 0; i < 7; i += 1) {
      w2.step({});
    }
    expect(w2.getFighter('red')!.stepCancelPhase).toBe('link_gap');

    // C. 鋼鐵 + 揮刀 + 走 -> landing Kunai hits Blue & refunds prepaid 3 SP
    const w3 = new SimulationWorld(config);
    w3.spawnFighter({ id: 'red', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', weaponId: 'kunai', sp: 100 });
    w3.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 10, y: 7 }, facing: 'W', hp: 100 });
    w3.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    w3.step({ red: { ...IDLE_FIGHTER_INPUT, attackCommand: true, facingOverride: 'E' } });
    expect(w3.getFighter('red')!.sp).toBe(72);
    for (let i = 0; i < 8; i += 1) {
      w3.step({});
    }
    w3.step({ red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 9, y: 7 } } });
    for (let i = 0; i < 7; i += 1) {
      w3.step({});
    }
    w3.step({ red: { ...IDLE_FIGHTER_INPUT, facingOverride: 'E' } });
    let refundedSp = 0;
    for (let i = 0; i < 4; i += 1) {
      const s = w3.step({});
      const hitEv = s.events.find((e) => e.type === 'weapon_hit' && e.targetId === 'blue');
      if (hitEv && hitEv.type === 'weapon_hit') {
        refundedSp = hitEv.spRefunded;
      }
    }
    expect(refundedSp).toBe(config.weapons.kunai.spCost);
    expect(w3.getFighter('blue')!.hp).toBe(100 - config.weapons.kunai.damage);
  });

  it('經典遺留觸發（銜接空檔魂飛魄散／落地破綻遭擊殺，含低技殘餘）：因第 2 動已預扣 SP，重生當 Tick 應 100% 自動施放且不重複扣技', () => {
    const config = loadDefaultGameConfig();

    const wScatter = new SimulationWorld(config, { rngSeed: 4242 });
    wScatter.spawnFighter({ id: 'red', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', sp: 100, hp: 100 });
    wScatter.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 14, y: 7 }, facing: 'W', sp: 100 });

    wScatter.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    wScatter.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    for (let i = 0; i < 8; i += 1) {
      wScatter.step({});
    }
    wScatter.step({ red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 12, y: 7 } } });
    for (let i = 0; i < 5; i += 1) {
      wScatter.step({});
    }
    const expectedScatterRemSp = 50 - 6 * config.balance.fighter.moveSpCostPerTile;
    expect(wScatter.getFighter('red')!.stepCancelPhase).toBe('landing_gap');
    expect(wScatter.getFighter('red')!.sp).toBeCloseTo(expectedScatterRemSp, 6);

    const scatterSnap = wScatter.step({
      blue: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 10, y: 7 } },
    });
    expect(scatterSnap.events.some((e) => e.type === 'dash_hit' && e.targetId === 'red')).toBe(true);

    for (let i = 0; i < config.balance.dashCollision.vanishRespawnTicks - 1; i += 1) {
      wScatter.step({});
    }
    const respawnSnap = wScatter.step({});
    expect(
      respawnSnap.events.some(
        (e) => e.type === 'step_cancel_second_action' && e.fromRespawn === true && e.executed === true,
      ),
    ).toBe(true);
    expect(wScatter.getFighter('red')!.skillCastPhase).toBe('startup');
    expect(wScatter.getFighter('red')!.sp).toBeCloseTo(expectedScatterRemSp, 6);

    const wKill = new SimulationWorld(config, { rngSeed: 9001 });
    wKill.spawnFighter({ id: 'red', team: 'red', tile: { x: 8, y: 7 }, facing: 'E', sp: 100, hp: 10 });
    wKill.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 10, y: 7 }, facing: 'W', sp: 100 });

    wKill.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    wKill.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    for (let i = 0; i < 6; i += 1) {
      wKill.step({});
    }
    const killSnap = wKill.step({
      blue: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 6, y: 7 } },
    });
    expect(killSnap.events.some((e) => e.type === 'fighter_kill' && e.victimId === 'red')).toBe(true);

    for (let i = 0; i < config.balance.match.respawnTicks - 1; i += 1) {
      wKill.step({});
    }
    const reviveSnap = wKill.step({});
    expect(
      reviveSnap.events.some(
        (e) => e.type === 'step_cancel_second_action' && e.fromRespawn === true && e.executed === true,
      ),
    ).toBe(true);
    expect(wKill.getFighter('red')!.hp).toBe(100);
    expect(wKill.getFighter('red')!.sp).toBe(100);
    expect(wKill.getFighter('red')!.skillCastPhase).toBe('startup');
  });

  it('動畫途中鎖定拖曳、8T 空檔內拖曳觸發與空檔逾時原地施放：應僅於兩招空檔允許起拖放開，逾時未拖曳則原地施放已付費第 2 動', () => {
    const config = loadDefaultGameConfig();

    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', sp: 100 });
    const mapper = new InputMapper({
      dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
      dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
      map: config.map,
    });

    const stepWithMapper = () => {
      const p = world.getFighter('p1')!;
      const isHardLocked =
        p.isMoving || p.staggerTicks > 0 || p.respawnTicks > 0 || p.stepCancelPhase === 'landing_gap';
      const isMidAttackNotEnding = p.attackPhase !== 'none' && p.attackTick < p.attackTotalTicks;
      const isMidSkillNotEnding =
        p.skillCastPhase !== 'none' && p.skillCastTick < p.skillCastTotalTicks;
      const isWaitingLinkGap = p.stepCancelPhase === 'link_gap' && p.stepCancelTimerTicks > 0;
      const locked = isHardLocked || isMidAttackNotEnding || isMidSkillNotEnding || isWaitingLinkGap;
      if (p.skillCastPhase !== 'none' || p.stepCancelPhase === 'landing_gap') {
        mapper.cancelDrag();
      }
      const inp = mapper.sampleInput(p.x, p.y, p.facing, locked, {
        retainPendingMove: (isMidAttackNotEnding && p.queuedSecondAction === null) || isWaitingLinkGap,
        allowSkillDuringLock:
          !isHardLocked && (isMidAttackNotEnding || isMidSkillNotEnding) && p.queuedSecondAction === null,
        allowAttackDuringLock:
          !isHardLocked && isMidSkillNotEnding && p.attackCooldownTicks === 0 && p.queuedSecondAction === null,
      });
      return world.step({ p1: inp });
    };

    expect(mapper.triggerSkillSlot(0, true)).toBe(true);
    stepWithMapper();
    stepWithMapper();
    expect(mapper.triggerSkillSlot(0, true)).toBe(true);
    stepWithMapper();
    expect(world.getFighter('p1')!.sp).toBe(50);

    // Advance into 8T link_gap (Tick 11)
    for (let i = 0; i < 8; i += 1) {
      stepWithMapper();
    }
    const inGap = world.getFighter('p1')!;
    expect(inGap.stepCancelPhase).toBe('link_gap');
    expect(inGap.stepCancelTimerTicks).toBe(0);

    mapper.setPointerWorldPosition(6.6, 7.5);
    expect(mapper.handlePointerDown(MOUSE_BUTTON_LEFT, inGap.x, inGap.y, true)).toBe(true);
    mapper.setPointerWorldPosition(9.4, 7.5);
    expect(mapper.handlePointerUp(MOUSE_BUTTON_LEFT, inGap.x, inGap.y, 'E')).toBe(true);
    stepWithMapper();

    expect(world.getFighter('p1')!.stepCancelPhase).toBe('transit');
    for (let i = 0; i < 8; i += 1) {
      stepWithMapper();
    }
    expect(world.getFighter('p1')!.x).toBe(9.5);
    expect(world.getFighter('p1')!.stepCancelPostInvulnTicks).toBeGreaterThan(0);

    // No-drag fallback: executes prepaid Steel #2 in place as stationary startup after all 8 vulnerable ticks
    const worldNoDrag = new SimulationWorld(config);
    worldNoDrag.spawnFighter({ id: 'p1', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', sp: 100 });
    worldNoDrag.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    worldNoDrag.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    for (let i = 0; i < 6; i += 1) {
      worldNoDrag.step({});
    }
    for (let g = 0; g < config.balance.stepCancel.windowTicks; g += 1) {
      worldNoDrag.step({});
      expect(worldNoDrag.getFighter('p1')!.stepCancelPhase).toBe('link_gap');
    }
    const inPlaceSnap = worldNoDrag.step({});
    expect(inPlaceSnap.events.some((e) => e.type === 'step_cancel_second_action' && e.executed)).toBe(true);
    expect(worldNoDrag.getFighter('p1')!.skillCastPhase).toBe('startup');
    expect(worldNoDrag.getFighter('p1')!.stepCancelPostInvulnTicks).toBe(0);
    expect(worldNoDrag.getFighter('p1')!.sp).toBe(50);
  });

  it('1000 Tick 綜合忍走實戰重播確定性（含反序出生、L 型無敵折角衝撞、神水與彈回原點）：雙世界逐位元雜湊應 100% 一致', () => {
    const config = loadDefaultGameConfig();

    const runReplay = (reverseSpawn: boolean): string[] => {
      const world = new SimulationWorld(config, { rngSeed: 20261302 });
      if (reverseSpawn) {
        world.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 11, y: 7 }, facing: 'W', weaponId: 'katana' });
        world.spawnFighter({ id: 'red', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', weaponId: 'kunai' });
      } else {
        world.spawnFighter({ id: 'red', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', weaponId: 'kunai' });
        world.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 11, y: 7 }, facing: 'W', weaponId: 'katana' });
      }

      const hashes: string[] = [];
      for (let tick = 0; tick < 1000; tick += 1) {
        const mod = tick % 90;
        let redInput: FighterInput = IDLE_FIGHTER_INPUT;
        let blueInput: FighterInput = IDLE_FIGHTER_INPUT;

        if (mod === 0) {
          redInput = { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 };
        } else if (mod === 2) {
          redInput = { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 };
        } else if (mod === 10) {
          redInput = { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 10, y: 7 } };
        } else if (mod === 18) {
          // Stage 5 L-shaped invincible follow-up dash
          redInput = { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 10, y: 5 } };
        } else if (mod === 40) {
          redInput = { ...IDLE_FIGHTER_INPUT, attackCommand: true, facingOverride: 'E' };
        } else if (mod === 41) {
          redInput = { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 };
        } else if (mod === 46) {
          redInput = { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 7, y: 7 } };
        } else if (mod >= 68 && mod <= 86) {
          redInput = { ...IDLE_FIGHTER_INPUT, holdInDeadzone: true, facingOverride: 'E' };
        }

        if (mod === 10) {
          blueInput = { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 6, y: 7 } };
        } else if (mod === 45) {
          blueInput = { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 };
        } else if (mod === 47) {
          blueInput = { ...IDLE_FIGHTER_INPUT, attackCommand: true, facingOverride: 'W' };
        } else if (mod === 55) {
          blueInput = { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 11, y: 7 } };
        } else if (mod >= 72 && mod <= 88) {
          blueInput = { ...IDLE_FIGHTER_INPUT, holdInDeadzone: true, facingOverride: 'W' };
        }

        world.step({ red: redInput, blue: blueInput });
        hashes.push(world.getStateHash());
      }
      return hashes;
    };

    expect(runReplay(false)).toEqual(runReplay(true));
  });
});
