import { describe, expect, it } from 'vitest';
import {
  InputMapper,
  MOUSE_BUTTON_LEFT,
  SimulationWorld,
  computeMoveSpBudget,
  loadDefaultGameConfig,
  type FighterInput,
} from '../src/index.js';

const HOLD_DEADZONE: FighterInput = {
  moveCommand: null,
  holdInDeadzone: true,
  facingOverride: null,
};

const IDLE_INPUT: FighterInput = {
  moveCommand: null,
  holdInDeadzone: false,
  facingOverride: null,
};

describe('[S1.1-U2] shared-sim — 死區長按原地集氣與破氣硬直', () => {
  it('在死區內持續長按超過 startupTicks：應先歷經起手期無回復，隨後僅以設定速率高速回技且不回魂並夾限於上限', () => {
    const config = loadDefaultGameConfig();
    const { tickRate } = config.balance;
    const { maxSp } = config.balance.fighter;
    const { startupTicks, spRegenPerSec } = config.balance.charge;

    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 4, y: 3 }, facing: 'E', sp: 10, soul: 0 });
    expect(world.getFighter('p1')!.lowSpWarning).toBe(true);

    // Hold inside deadzone for exact startupTicks: must stay in 'startup' with zero SP/Soul gain
    for (let t = 1; t <= startupTicks; t += 1) {
      world.step({ p1: HOLD_DEADZONE });
      const f = world.getFighter('p1')!;
      expect(f.chargePhase).toBe('startup');
      expect(f.chargeHoldTicks).toBe(t);
      expect(f.sp).toBe(10);
      expect(f.soul).toBe(0);
    }

    // Hold for 1 full second (30 ticks) of active charging: +spRegenPerSec SP and 0 Soul (charging does NOT generate Soul)
    for (let t = 0; t < tickRate; t += 1) {
      world.step({ p1: HOLD_DEADZONE });
      expect(world.getFighter('p1')!.chargePhase).toBe('charging');
    }

    const afterOneSec = world.getFighter('p1')!;
    expect(afterOneSec.chargePhase).toBe('charging');
    expect(afterOneSec.chargeHoldTicks).toBe(startupTicks + tickRate);
    expect(afterOneSec.sp).toBeCloseTo(10 + spRegenPerSec, 6); // 48 SP
    expect(afterOneSec.soul).toBe(0);
    expect(afterOneSec.lowSpWarning).toBe(false);

    // Continue charging for 6 seconds (180 ticks) -> SP clamps cleanly at 100 while Soul stays 0
    for (let t = 0; t < tickRate * 6; t += 1) {
      world.step({ p1: HOLD_DEADZONE });
    }
    const capped = world.getFighter('p1')!;
    expect(capped.sp).toBe(maxSp);
    expect(capped.soul).toBe(0);

    // Releasing deadzone hold resets charge state immediately
    world.step({ p1: IDLE_INPUT });
    const released = world.getFighter('p1')!;
    expect(released.chargePhase).toBe('none');
    expect(released.chargeHoldTicks).toBe(0);
    expect(released.isHoldingDeadzone).toBe(false);
  });

  it('透過攻擊或衝撞成功對敵造成傷害：應依實際傷害比例為攻擊方累積魂，自傷、同隊或零傷害不給魂', () => {
    const config = loadDefaultGameConfig();
    const { maxSoul, soulGainPerDamage } = config.balance.fighter;
    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 4, y: 3 }, facing: 'E', hp: 100, soul: 0 });
    world.spawnFighter({ id: 'red_2', team: 'red', tile: { x: 6, y: 3 }, facing: 'E', hp: 100, soul: 0 });
    world.spawnFighter({ id: 'blue_1', team: 'blue', tile: { x: 14, y: 3 }, facing: 'W', hp: 100, soul: 0 });

    // Enemy hit (e.g. Katana 24 dmg): red_1 gains 24 * soulGainPerDamage Soul
    const hit1 = world.applyHit({ targetId: 'blue_1', damage: 24, sourceId: 'red_1' });
    expect(hit1.damageDealt).toBe(24);
    expect(hit1.soulGainedByAttacker).toBeCloseTo(24 * soulGainPerDamage, 6);
    expect(world.getFighter('red_1')!.soul).toBeCloseTo(24 * soulGainPerDamage, 6);
    expect(world.getFighter('blue_1')!.soul).toBe(0);

    // Self-hit and friendly hit must NOT grant Soul
    const selfHit = world.applyHit({ targetId: 'red_1', damage: 10, sourceId: 'red_1' });
    expect(selfHit.soulGainedByAttacker).toBe(0);
    const friendlyHit = world.applyHit({ targetId: 'red_2', damage: 10, sourceId: 'red_1' });
    expect(friendlyHit.soulGainedByAttacker).toBe(0);

    // Zero damage hit must NOT grant Soul
    const zeroHit = world.applyHit({ targetId: 'blue_1', damage: 0, sourceId: 'red_1' });
    expect(zeroHit.soulGainedByAttacker).toBe(0);

    // Overkill damage only grants Soul for actual HP removed (76 remaining HP), never counting overkill
    const hit2 = world.applyHit({ targetId: 'blue_1', damage: 120, sourceId: 'red_1' });
    expect(hit2.damageDealt).toBe(76);
    expect(hit2.soulGainedByAttacker).toBeCloseTo(76 * soulGainPerDamage, 6);
    expect(world.getFighter('red_1')!.soul).toBeCloseTo(
      Math.min(maxSoul, 100 * soulGainPerDamage),
      6,
    );

    // Hitting a 0-HP target deals 0 actual damage -> 0 Soul
    const deadHit = world.applyHit({ targetId: 'blue_1', damage: 20, sourceId: 'red_1' });
    expect(deadHit.damageDealt).toBe(0);
    expect(deadHit.soulGainedByAttacker).toBe(0);

    // Soul strictly clamps at maxSoul (100) even after dealing massive cumulative enemy damage
    world.spawnFighter({ id: 'blue_2', team: 'blue', tile: { x: 14, y: 5 }, facing: 'W', hp: 100 });
    world.spawnFighter({ id: 'blue_3', team: 'blue', tile: { x: 14, y: 7 }, facing: 'W', hp: 100 });
    world.spawnFighter({ id: 'blue_4', team: 'blue', tile: { x: 14, y: 9 }, facing: 'W', hp: 100 });
    world.applyHit({ targetId: 'blue_2', damage: 100, sourceId: 'red_1' });
    world.applyHit({ targetId: 'blue_3', damage: 100, sourceId: 'red_1' });
    world.applyHit({ targetId: 'blue_4', damage: 100, sourceId: 'red_1' });
    expect(world.getFighter('red_1')!.soul).toBe(maxSoul);
  });

  it('SP 歸零停步後於死區長按集氣再直接拖出放開：應回技解鎖移動並順暢銜接 4 方位衝刺', () => {
    const config = loadDefaultGameConfig();
    const { dragStartRadiusTiles, dragDeadzoneTiles, dashDurationTicks, moveSpCostPerTile } =
      config.balance.fighter;
    const { startupTicks, spRegenPerSec } = config.balance.charge;
    const { tickRate } = config.balance;

    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 2, y: 3 }, facing: 'E', sp: 0 });

    const mapper = new InputMapper({
      dragStartRadiusTiles,
      dragDeadzoneTiles,
      map: config.map,
    });

    // Click inside deadzone while at 0 SP and hold through startup + enough charging ticks for exactly 2 tiles
    const chargingTicksForTwoTiles = Math.ceil(
      (2 * moveSpCostPerTile) / (spRegenPerSec / tickRate),
    );
    mapper.setPointerWorldPosition(2.55, 3.5);
    expect(mapper.handlePointerDown(MOUSE_BUTTON_LEFT, 2.5, 3.5, true)).toBe(true);

    for (let i = 0; i < startupTicks + chargingTicksForTwoTiles; i += 1) {
      const f = world.getFighter('p1')!;
      const input = mapper.sampleInput(f.x, f.y, f.facing, f.isMoving);
      expect(input.holdInDeadzone).toBe(true);
      world.step({ p1: input });
    }

    const charged = world.getFighter('p1')!;
    expect(charged.chargePhase).toBe('charging');
    expect(charged.sp).toBeCloseTo(
      (chargingTicksForTwoTiles * spRegenPerSec) / tickRate,
      6,
    );

    const budget = computeMoveSpBudget(charged.sp, charged.infiniteSpTicks, config.balance.fighter);
    expect(budget.canMove).toBe(true);
    expect(budget.maxTiles).toBe(2);

    // Drag straight out of deadzone East without releasing first -> charge stops cleanly on next tick
    mapper.setPointerWorldPosition(8.5, 3.5);
    const dragOutInput = mapper.sampleInput(charged.x, charged.y, charged.facing, charged.isMoving);
    expect(dragOutInput.holdInDeadzone).toBe(false);
    world.step({ p1: dragOutInput });
    expect(world.getFighter('p1')!.chargePhase).toBe('none');

    // Release to dash East (SP-truncated to 2 tiles -> (4, 3))
    expect(
      mapper.handlePointerUp(MOUSE_BUTTON_LEFT, charged.x, charged.y, charged.facing, {
        maxMoveSteps: budget.maxTiles,
        spCostPerTile: budget.spCostPerTile,
      }),
    ).toBe(true);

    const releaseInput = mapper.sampleInput(charged.x, charged.y, charged.facing, false);
    expect(releaseInput.moveCommand).toEqual({ x: 4, y: 3 });
    world.step({ p1: releaseInput });
    for (let i = 1; i < dashDurationTicks; i += 1) {
      world.step({ p1: IDLE_INPUT });
    }

    const arrived = world.getFighter('p1')!;
    expect(arrived.x).toBe(4.5);
    expect(arrived.isMoving).toBe(false);
    expect(arrived.sp).toBeCloseTo(charged.sp - 2 * moveSpCostPerTile, 6);
  });

  it('集氣中受擊觸發破氣硬直：應立刻額外扣 15 SP、鎖定操作精準 14 Ticks 並於結束後解鎖', () => {
    const config = loadDefaultGameConfig();
    const { startupTicks, breakStaggerTicks, breakExtraSpPenalty } = config.balance.charge;

    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 4, y: 3 }, facing: 'E', hp: 100, sp: 40 });

    // Enter active charging (startupTicks + 1)
    for (let i = 0; i <= startupTicks; i += 1) {
      world.step({ p1: HOLD_DEADZONE });
    }
    const beforeHit = world.getFighter('p1')!;
    expect(beforeHit.chargePhase).toBe('charging');
    const spBeforeHit = beforeHit.sp;

    // Incoming hit while charging triggers 破氣硬直
    const hitResult = world.applyHit({ targetId: 'p1', damage: 20, sourceId: 'enemy_1' });
    expect(hitResult.applied).toBe(true);
    expect(hitResult.damageDealt).toBe(20);
    expect(hitResult.chargeBroken).toBe(true);
    expect(hitResult.extraSpPenalty).toBe(breakExtraSpPenalty); // 15 SP
    expect(hitResult.staggerTicksApplied).toBe(breakStaggerTicks); // 14 Ticks
    expect(hitResult.remainingHp).toBe(80);
    expect(hitResult.remainingSp).toBeCloseTo(spBeforeHit - breakExtraSpPenalty, 6);

    const broken = world.getFighter('p1')!;
    expect(broken.chargePhase).toBe('none');
    expect(broken.chargeHoldTicks).toBe(0);
    expect(broken.staggerTicks).toBe(breakStaggerTicks);

    // For exact 14 ticks: moveCommand, holdInDeadzone, and facingOverride MUST all be ignored
    for (let t = 1; t <= breakStaggerTicks; t += 1) {
      world.step({
        p1: {
          moveCommand: { x: 8, y: 3 },
          holdInDeadzone: true,
          facingOverride: 'N',
        },
      });
      const locked = world.getFighter('p1')!;
      expect(locked.isMoving).toBe(false);
      expect(locked.x).toBe(4.5);
      expect(locked.facing).toBe('E'); // Facing locked during stagger
      expect(locked.chargePhase).toBe('none');
      expect(locked.chargeHoldTicks).toBe(0);
      expect(locked.staggerTicks).toBe(breakStaggerTicks - t);
    }

    // After 14 ticks, staggerTicks === 0 -> tick 15 unlocks movement & facing immediately
    expect(world.getFighter('p1')!.staggerTicks).toBe(0);
    world.step({
      p1: {
        moveCommand: { x: 6, y: 3 },
        holdInDeadzone: false,
        facingOverride: null,
      },
    });
    const unlocked = world.getFighter('p1')!;
    expect(unlocked.isMoving).toBe(true);
    expect(unlocked.moveTargetX).toBe(6.5);
  });

  it('在閒置、聚氣起手期間或已硬直時受擊：應正常扣血但不觸發破氣硬直與額外扣技，且低 SP 破氣不低於 0', () => {
    const config = loadDefaultGameConfig();
    const { startupTicks, breakStaggerTicks } = config.balance.charge;
    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 4, y: 3 }, facing: 'E', hp: 100, sp: 50 });

    // 1. Hit while idle -> HP drops, no stagger, no extra SP loss
    const idleHit = world.applyHit({ targetId: 'p1', damage: 10 });
    expect(idleHit.chargeBroken).toBe(false);
    expect(idleHit.extraSpPenalty).toBe(0);
    expect(idleHit.staggerTicksApplied).toBe(0);
    expect(world.getFighter('p1')!.hp).toBe(90);
    expect(world.getFighter('p1')!.sp).toBe(50);
    expect(world.getFighter('p1')!.staggerTicks).toBe(0);

    // 2. Hit during startup (tick 5 of 10) -> interrupts startup focus, NO 破氣硬直 or extra SP loss
    for (let i = 0; i < Math.floor(startupTicks / 2); i += 1) {
      world.step({ p1: HOLD_DEADZONE });
    }
    expect(world.getFighter('p1')!.chargePhase).toBe('startup');

    const startupHit = world.applyHit({ targetId: 'p1', damage: 10 });
    expect(startupHit.chargeBroken).toBe(false);
    expect(startupHit.extraSpPenalty).toBe(0);
    expect(startupHit.staggerTicksApplied).toBe(0);
    expect(world.getFighter('p1')!.chargePhase).toBe('none');
    expect(world.getFighter('p1')!.chargeHoldTicks).toBe(0);
    expect(world.getFighter('p1')!.staggerTicks).toBe(0);
    expect(world.getFighter('p1')!.sp).toBe(50);

    // 3. Break charge when SP < breakExtraSpPenalty (e.g. sp = 4 -> 1 charging tick ~ 5.27 SP) -> clamps cleanly to 0 SP
    world.spawnFighter({ id: 'p2', team: 'blue', tile: { x: 16, y: 3 }, facing: 'W', hp: 100, sp: 4 });
    for (let i = 0; i <= startupTicks; i += 1) {
      world.step({ p2: HOLD_DEADZONE });
    }
    const lowSpBreak = world.applyHit({ targetId: 'p2', damage: 15 });
    expect(lowSpBreak.chargeBroken).toBe(true);
    expect(lowSpBreak.remainingSp).toBe(0);
    expect(world.getFighter('p2')!.lowSpWarning).toBe(true);
    expect(world.getFighter('p2')!.staggerTicks).toBe(breakStaggerTicks);

    // 4. Hit again while already staggered -> deals HP damage without refreshing stagger or double penalty
    world.step({});
    expect(world.getFighter('p2')!.staggerTicks).toBe(breakStaggerTicks - 1);
    const secondHit = world.applyHit({ targetId: 'p2', damage: 10 });
    expect(secondHit.chargeBroken).toBe(false);
    expect(secondHit.extraSpPenalty).toBe(0);
    expect(world.getFighter('p2')!.staggerTicks).toBe(breakStaggerTicks - 1);
    expect(world.getFighter('p2')!.hp).toBe(75);
  });

  it('執行 1000 Tick 含集氣與破氣受擊的雙世界重播：應逐位元狀態雜湊完全一致', () => {
    const config = loadDefaultGameConfig();

    const runScenario = () => {
      const world = new SimulationWorld(config);
      world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 2, y: 3 }, facing: 'E', sp: 32 });

      for (let t = 0; t < 1000; t += 1) {
        const phase = t % 80;
        const moveCommand = phase === 0 ? { x: 6, y: 3 } : phase === 60 ? { x: 2, y: 3 } : null;
        const holdInDeadzone = phase >= 10 && phase < 45;

        world.step({
          p1: { moveCommand, holdInDeadzone, facingOverride: null },
        });

        // Trigger deterministic charge-break hit at phase === 28
        if (phase === 28) {
          world.applyHit({ targetId: 'p1', damage: 5, sourceId: 'bot' });
        }
        if (t > 0 && t % 240 === 0) {
          world.resetFighterPosition('p1', 2, 3, 'E', true);
        }
      }

      return world.getStateHash();
    };

    expect(runScenario()).toBe(runScenario());
  });
});
